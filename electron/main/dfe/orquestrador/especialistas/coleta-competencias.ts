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

      return {
        tipo: 'estacionar',
        motivo: 'sem-dados',
        recheckEm: em(contexto.agora, 24 * HORA),
      }
    },
  }
}
