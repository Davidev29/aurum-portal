import type { ContextoAcao, Desfecho, Especialista, FatosDoCaso } from '../tipos'

/**
 * Censo de erros.
 *
 * Todo erro não mapeado vira uma linha no censo com fingerprint normalizado.
 * Enquanto o fingerprint estiver aberto (sem triagem), o caso estaciona; quando
 * fechado, o caso retoma. Nunca lança: exceção de dependência vira `Desfecho`.
 */
export interface CensoErrosDeps {
  registrar: (input: { lane: string; classe: string; exemplo?: string | null }) => string
  aberto: (fingerprint: string) => boolean
}

const MINUTO = 60_000
const HORA = 60 * MINUTO

function em(agora: Date, ms: number): string {
  return new Date(agora.getTime() + ms).toISOString()
}

function erroComoTexto(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro)
}

export function criarCensoErros(deps: CensoErrosDeps): Especialista {
  return {
    id: 'censo-erros',
    versao: '1.0.0',
    podeAgir: () => true,
    async agir(fatos: FatosDoCaso, contexto: ContextoAcao): Promise<Desfecho> {
      try {
        const falha = fatos.ultimaFalha
        if (falha == null) {
          return { tipo: 'progresso', proximoEm: em(contexto.agora, HORA) }
        }

        const fingerprint = deps.registrar({
          lane: fatos.caso.tipo,
          classe: falha.classe,
          exemplo: falha.motivo,
        })

        if (deps.aberto(fingerprint)) {
          return {
            tipo: 'estacionar',
            motivo: 'censo-aberto',
            recheckEm: em(contexto.agora, HORA),
          }
        }
        return { tipo: 'progresso', proximoEm: em(contexto.agora, 5 * MINUTO) }
      } catch (erro) {
        return { tipo: 'falha', classe: 'DESCONHECIDO', erro: erroComoTexto(erro) }
      }
    },
  }
}
