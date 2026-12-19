import type { ContextoAcao, Especialista } from '../tipos'

/**
 * Oráculo de conciliação: compara o que a fonte independente espera
 * (`esperado`) com o que foi extraído da listagem (`extraido`) para a
 * competência.
 *
 * Nunca corrige em silêncio: extraído maior que o oráculo é falha permanente
 * (há nota sobrando ou o recorte está errado, e apagar/ajustar seria chute);
 * extraído menor reabre só a janela faltante. Nunca retorna `resolvido`: quem
 * fecha o caso é o verificador, com prova.
 *
 * `agir` nunca lança: falha da consulta vira `falha(DESCONHECIDO)`.
 */

export interface OraculoDeps {
  consultar: (input: {
    companyId: string
    modelo: string
    competencia: string
    direcao: string
  }) => Promise<{ esperado: number; extraido: number; fonte: 'indicadores' | 'listagem' } | null>
}

const MINUTO = 60_000
const HORA = 60 * MINUTO

function daquiA(contexto: ContextoAcao, ms: number): string {
  return new Date(contexto.agora.getTime() + ms).toISOString()
}

function mensagemErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro)
}

export function criarOraculoConciliacao(deps: OraculoDeps): Especialista {
  return {
    id: 'oraculo-conciliacao',
    versao: '1.0.0',
    podeAgir: () => true,
    async agir(fatos, contexto) {
      if (fatos.caso.tipo !== 'competencia') {
        return {
          tipo: 'estacionar',
          motivo: 'tipo-incorreto',
          recheckEm: daquiA(contexto, HORA),
        }
      }
      try {
        const consulta = await deps.consultar({
          companyId: fatos.caso.companyId,
          modelo: fatos.caso.modelo ?? '',
          competencia: fatos.caso.competencia ?? '',
          // Mesmo default da identidade do caso (`identidadeCaso`).
          direcao: fatos.caso.direcao ?? 'SAIDA',
        })

        if (!consulta) {
          return {
            tipo: 'aguardar',
            motivo: 'oraculo-indisponivel',
            proximoEm: daquiA(contexto, 24 * HORA),
          }
        }

        if (consulta.extraido > consulta.esperado) {
          return { tipo: 'falha', classe: 'PERMANENTE', erro: 'extraido-maior-que-oraculo' }
        }

        if (consulta.extraido < consulta.esperado) {
          return {
            tipo: 'progresso',
            motivo: 'janela-faltante',
            proximoEm: daquiA(contexto, 2 * HORA),
          }
        }

        return {
          tipo: 'progresso',
          motivo: 'oraculo-conferido',
          proximoEm: daquiA(contexto, 30 * MINUTO),
        }
      } catch (erro) {
        return { tipo: 'falha', classe: 'DESCONHECIDO', erro: mensagemErro(erro) }
      }
    },
  }
}
