import type { DfeErrorClasse } from '../../dfe-error-classification'
import type { ContextoAcao, Desfecho, Especialista, FatosDoCaso } from '../tipos'

/**
 * Coleta de competências no SIGA.
 *
 * Pede a listagem de um único mês/modelo/direção pelo ponto injetado
 * (`processar`, que já fala com o SIGA sob lease) e traduz o resumo em próximo
 * passo: erro classificado vira `falha`, chaves novas viram `progresso`, mês
 * vazio estaciona com recheck. Nunca resolve captcha, aceita termo nem paga
 * DAE, e nunca lança: exceção da dependência vira `Desfecho`.
 */
export interface ColetaCompetenciasDeps {
  processar: (input: { companyIds: string[]; limite: number }) => Promise<{
    processados: number
    chaves: number
    erros: number
    /** Linhas adiadas pelo orçamento durável de recuperação de sessão. */
    adiadas?: number
    /** Linhas encerradas como `sem-dados` (empresa não é contribuinte no SIGA). */
    semDados?: number
    /** Próximo prazo devido devolvido pelo runner (fila/recuperação). */
    proximaEm?: string | null
    porEmpresa: Array<{ companyId: string; erro: string | null }>
  }>
}

const MINUTO = 60_000
const HORA = 60 * MINUTO

type ResumoProcessamento = Awaited<ReturnType<ColetaCompetenciasDeps['processar']>>

function em(agora: Date, ms: number): string {
  return new Date(agora.getTime() + ms).toISOString()
}

function erroComoTexto(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro)
}

/**
 * Classe de erro a partir do texto do portal/fila. É a regra pública deste
 * especialista; os demais mantêm uma cópia local de propósito, para que cada
 * módulo continue independente (sem import cruzado entre especialistas).
 */
export function classePorMensagem(mensagem: string): DfeErrorClasse {
  const texto = mensagem.toLowerCase()
  if (/captcha|rob[oô]/.test(texto)) return 'CAPTCHA'
  if (/certificad/.test(texto)) return 'CERTIFICADO'
  if (/sess|login|autentic|bearer|sso/.test(texto)) return 'SESSAO'
  return 'DESCONHECIDO'
}

export function criarColetaCompetencias(deps: ColetaCompetenciasDeps): Especialista {
  return {
    id: 'coleta-competencias',
    versao: '1',
    podeAgir(fatos: FatosDoCaso): boolean {
      return fatos.caso.tipo === 'competencia'
    },
    async agir(fatos: FatosDoCaso, contexto: ContextoAcao): Promise<Desfecho> {
      if (fatos.caso.tipo !== 'competencia') {
        return {
          tipo: 'estacionar',
          motivo: 'tipo-incorreto',
          recheckEm: em(contexto.agora, HORA),
        }
      }

      let resumo: ResumoProcessamento
      try {
        resumo = await deps.processar({ companyIds: [fatos.caso.companyId], limite: 1 })
      } catch (erro) {
        return { tipo: 'falha', classe: 'DESCONHECIDO', erro: erroComoTexto(erro) }
      }

      const empresa = resumo.porEmpresa.find((item) => item.companyId === fatos.caso.companyId)
      if (empresa?.erro != null) {
        return { tipo: 'falha', classe: classePorMensagem(empresa.erro), erro: empresa.erro }
      }

      if (resumo.chaves > 0) {
        return { tipo: 'progresso', proximoEm: em(contexto.agora, 30 * MINUTO) }
      }

      // Empresa em orçamento de recuperação: o runner não abriu sessão e
      // adiou as linhas para um prazo. O orquestrador acorda exatamente nele —
      // nunca transforma uma espera de 5 min em estacionamento de 24 h.
      if ((resumo.adiadas ?? 0) > 0) {
        const alvo = resumo.proximaEm ? Date.parse(resumo.proximaEm) : Number.NaN
        const minimo = contexto.agora.getTime() + MINUTO
        return {
          tipo: 'aguardar',
          motivo: 'recuperacao-em-espera',
          proximoEm: new Date(
            Number.isFinite(alvo) ? Math.max(alvo, minimo) : minimo,
          ).toISOString(),
        }
      }

      // Nada devido AGORA, mas há retomada agendada (linha em backoff, mês
      // parcial para amanhã ou recuperação): acorda no prazo exato, nunca
      // estaciona 24 h e perde o ciclo de 5/15/60 min.
      if (resumo.proximaEm) {
        const alvoMs = Date.parse(resumo.proximaEm)
        if (Number.isFinite(alvoMs)) {
          const minimo = contexto.agora.getTime() + MINUTO
          return {
            tipo: 'aguardar',
            motivo: 'proxima-retomada',
            proximoEm: new Date(Math.max(alvoMs, minimo)).toISOString(),
          }
        }
      }

      return {
        tipo: 'estacionar',
        motivo: 'sem-dados',
        recheckEm: em(contexto.agora, 24 * HORA),
      }
    },
  }
}
