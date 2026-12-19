import type { ContextoAcao, Desfecho, Especialista, FatosDoCaso } from '../tipos'

/**
 * Reparador de sessão SIGA.
 *
 * Determinístico e sem efeito colateral próprio: só consulta o certificado da
 * empresa e, quando o caso permite, pede a limpeza da partição pelo ponto único
 * injetado (com lease, fora daqui). Nunca abre sessão, nunca resolve captcha e
 * nunca lança: exceção de dependência vira `Desfecho`.
 */
export interface ReparadorSessaoDeps {
  certificados: (companyId: string) => { total: number; validos: number }
  limparParticao?: (companyId: string) => Promise<boolean>
}

const MINUTO = 60_000
const HORA = 60 * MINUTO

function em(agora: Date, ms: number): string {
  return new Date(agora.getTime() + ms).toISOString()
}

function erroComoTexto(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro)
}

export function criarReparadorSessao(deps: ReparadorSessaoDeps): Especialista {
  return {
    id: 'reparador-sessao',
    versao: '1.0.0',
    podeAgir: () => true,
    async agir(fatos: FatosDoCaso, contexto: ContextoAcao): Promise<Desfecho> {
      try {
        const companyId = fatos.caso.companyId
        const certificado = deps.certificados(companyId)
        if (certificado.validos === 0) {
          return {
            tipo: 'estacionar',
            motivo: 'certificado-ausente',
            recheckEm: em(contexto.agora, 24 * HORA),
          }
        }

        const falhaDeSessao = fatos.ultimaFalha?.classe === 'SESSAO'
        if (falhaDeSessao && deps.limparParticao && fatos.caso.tentativas < 2) {
          let limpa = false
          try {
            limpa = await deps.limparParticao(companyId)
          } catch {
            // A limpeza em si pode falhar (lease perdido, partição em uso):
            // o caso estaciona, nunca propaga a exceção.
            limpa = false
          }
          if (limpa) {
            return {
              tipo: 'progresso',
              proximoEm: em(contexto.agora, 5 * MINUTO),
              motivo: 'particao-limpa',
            }
          }
          return {
            tipo: 'estacionar',
            motivo: 'particao-nao-limpa',
            recheckEm: em(contexto.agora, 6 * HORA),
          }
        }

        return {
          tipo: 'estacionar',
          motivo: 'sessao-exige-atencao',
          recheckEm: em(contexto.agora, 24 * HORA),
        }
      } catch (erro) {
        return { tipo: 'falha', classe: 'DESCONHECIDO', erro: erroComoTexto(erro) }
      }
    },
  }
}
