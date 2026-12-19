import type { ContextoAcao, Especialista } from '../tipos'

/**
 * Reconciliador: repara a projeção do ledger contra as filas, documentos e
 * eventos. Divergência nunca é só logada; o que exige julgamento é
 * estacionado com motivo nomeado, no espírito do ADR 0022.
 *
 * `agir` nunca lança: falha de reparo vira `falha(DESCONHECIDO)`.
 */

export interface ReconciliadorDeps {
  reparar: () => Promise<{ divergencias: number; corrigidas: number; estacionadas: number }>
}

const MINUTO = 60_000
const HORA = 60 * MINUTO

function daquiA(contexto: ContextoAcao, ms: number): string {
  return new Date(contexto.agora.getTime() + ms).toISOString()
}

function mensagemErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro)
}

export function criarReconciliador(deps: ReconciliadorDeps): Especialista {
  return {
    id: 'reconciliador',
    versao: '1.0.0',
    podeAgir: () => true,
    async agir(_fatos, contexto) {
      try {
        const resultado = await deps.reparar()

        // Sobrou divergência sem correção nem estacionamento: insistir agora
        // só repetiria o mesmo reparo.
        if (resultado.divergencias > resultado.corrigidas + resultado.estacionadas) {
          return {
            tipo: 'estacionar',
            motivo: 'reconciliacao-pendente',
            recheckEm: daquiA(contexto, HORA),
          }
        }

        // Tudo contabilizado, mas algo ficou estacionado: a projeção ainda
        // difere e merece um segundo ciclo mais espaçado.
        if (resultado.estacionadas > 0) {
          return {
            tipo: 'estacionar',
            motivo: 'projecao-divergente',
            recheckEm: daquiA(contexto, 2 * HORA),
          }
        }

        return {
          tipo: 'progresso',
          motivo: 'projecao-conferida',
          proximoEm: daquiA(contexto, 15 * MINUTO),
        }
      } catch (erro) {
        return { tipo: 'falha', classe: 'DESCONHECIDO', erro: mensagemErro(erro) }
      }
    },
  }
}
