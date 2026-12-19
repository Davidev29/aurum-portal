import type { ContextoAcao, Desfecho, Especialista, FatosDoCaso } from '../tipos'

/**
 * Reparador de contrato de fonte.
 *
 * O contrato divergente é registrado no censo e o caso estaciona para triagem
 * humana. Este especialista NUNCA promove contrato nem grava dado fiscal: só
 * observa, registra e agenda o recheck.
 */
export interface ReparadorContratoDeps {
  registrarCenso: (input: {
    lane: string
    cstat?: string | null
    classe: string
    exemplo?: string | null
  }) => string
}

const HORA = 60 * 60_000
const DIA = 24 * HORA

function em(agora: Date, ms: number): string {
  return new Date(agora.getTime() + ms).toISOString()
}

function erroComoTexto(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro)
}

export function criarReparadorContrato(deps: ReparadorContratoDeps): Especialista {
  return {
    id: 'reparador-contrato',
    versao: '1.0.0',
    podeAgir: () => true,
    async agir(fatos: FatosDoCaso, contexto: ContextoAcao): Promise<Desfecho> {
      try {
        const falha = fatos.ultimaFalha
        if (!falha) {
          return { tipo: 'progresso', proximoEm: em(contexto.agora, HORA) }
        }

        deps.registrarCenso({
          lane: fatos.caso.tipo,
          cstat: null,
          classe: falha.classe,
          exemplo: falha.motivo,
        })

        const cronico = fatos.caso.tentativas >= 3
        return {
          tipo: 'estacionar',
          motivo: cronico ? 'contrato-divergente-cronico' : 'contrato-divergente',
          recheckEm: em(contexto.agora, cronico ? 7 * DIA : 24 * HORA),
        }
      } catch (erro) {
        return { tipo: 'falha', classe: 'DESCONHECIDO', erro: erroComoTexto(erro) }
      }
    },
  }
}
