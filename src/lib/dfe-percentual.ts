'use client'

import type { FaseColeta } from './dfe-transicoes'

/**
 * Percentual REAL da coleta de uma nota, derivado de estado persistido.
 *
 * Não é uma animação: cada degrau corresponde a uma evidência do sistema.
 * 100% só existe quando o documento está COMPLETO e o XML está arquivado no
 * acervo do cliente. Falha e encerramento sem XML não viram 100% nem 0%
 * mentiroso: devolvem `pct: null` (indeterminado) com o motivo.
 */

export type TomPercentual = 'andamento' | 'espera' | 'sucesso' | 'falha' | 'neutro'

export interface EntradaPercentualColeta {
  status: string
  fase?: FaseColeta | null
  /** O XML completo está no acervo do cliente (status COMPLETO + xmlPath). */
  arquivado?: boolean
}

export interface PercentualColeta {
  /** null = sem informação confiável; nunca invente um número. */
  pct: number | null
  rotulo: string
  tom: TomPercentual
}

const ENCERRADAS_SEM_XML = new Set(['CANCELADO', 'DENEGADO'])
const AGUARDANDO_XML = new Set(['RESUMO', 'AGUARDANDO_CIENCIA'])

const POR_FASE: Record<FaseColeta, { pct: number; rotulo: string; tom: TomPercentual }> = {
  'na-fila': { pct: 10, rotulo: 'Na fila', tom: 'andamento' },
  consultando: { pct: 30, rotulo: 'Consultando SEFAZ', tom: 'andamento' },
  baixando: { pct: 70, rotulo: 'Baixando XML', tom: 'andamento' },
  aguardando: { pct: 45, rotulo: 'Aguardando XML', tom: 'espera' },
  bloqueado: { pct: 35, rotulo: 'Aguardando SEFAZ', tom: 'espera' },
  concluido: { pct: 90, rotulo: 'Finalizando vínculo', tom: 'andamento' },
  'sem-acesso': { pct: 0, rotulo: 'Sem acesso automático', tom: 'falha' },
  erro: { pct: 0, rotulo: 'Falhou', tom: 'falha' },
}

export function percentualDaColeta(input: EntradaPercentualColeta): PercentualColeta {
  const { status, fase = null, arquivado = false } = input

  // Evidência máxima: o XML está no acervo do cliente. Vale também para uma
  // nota cancelada cujo XML foi obtido: a coleta cumpriu o objetivo.
  if (arquivado) {
    return { pct: 100, rotulo: 'Arquivada na pasta do cliente', tom: 'sucesso' }
  }
  // Estados encerrados sem XML nunca chegam a 100%.
  if (ENCERRADAS_SEM_XML.has(status)) {
    return { pct: null, rotulo: 'Encerrada sem XML', tom: 'falha' }
  }
  if (fase === 'erro' || fase === 'sem-acesso') {
    return {
      pct: null,
      rotulo: fase === 'erro' ? 'Interrompida' : 'Sem acesso automático',
      tom: 'falha',
    }
  }

  let pct = status === 'COLETANDO' ? 5 : 0
  let rotulo = pct > 0 ? 'Na fila' : 'Sem informação ainda'
  let tom: TomPercentual = pct > 0 ? 'andamento' : 'neutro'

  if (status === 'COMPLETO') {
    pct = 90
    rotulo = 'XML recebido · arquivando'
    tom = 'andamento'
  } else if (AGUARDANDO_XML.has(status) && pct < 45) {
    pct = 45
    rotulo = 'Aguardando XML completo'
    tom = 'espera'
  }

  if (fase) {
    const alvo = POR_FASE[fase]
    if (alvo.pct > pct) {
      pct = alvo.pct
      rotulo = alvo.rotulo
      tom = alvo.tom
    }
  }

  if (pct === 0) return { pct: null, rotulo: 'Sem informação ainda', tom: 'neutro' }
  return { pct, rotulo, tom }
}
