'use client'

import * as React from 'react'

/**
 * Transições visíveis da coleta: compara a observação anterior de cada linha
 * com a atual e classifica o que mudou (avançou, foi baixada, estacionou ou
 * retomou). A primeira observação de uma linha nunca gera transição, e uma
 * transição expira sozinha para não virar ruído permanente.
 *
 * Módulo puro: não importa `dfe-api` nem IPC. O componente de status é quem
 * garante que a união abaixo cobre as fases reais do contrato.
 */

export type FaseColeta =
  | 'na-fila'
  | 'consultando'
  | 'baixando'
  | 'aguardando'
  | 'bloqueado'
  | 'concluido'
  | 'sem-acesso'
  | 'erro'

export const ROTULO_FASE: Record<FaseColeta, string> = {
  'na-fila': 'Na fila',
  consultando: 'Consultando SEFAZ',
  baixando: 'Baixando XML',
  aguardando: 'Aguardando XML',
  bloqueado: 'Aguardando SEFAZ',
  concluido: 'XML recebido',
  'sem-acesso': 'Sem acesso automático',
  erro: 'Falhou',
}

export function rotuloFase(fase: FaseColeta | null | undefined): string | null {
  return fase ? ROTULO_FASE[fase] : null
}

export interface LinhaObservada {
  id: string
  chaveAcesso: string
  status: string
  fase: FaseColeta | null
  /** Rótulo curto da nota (ex.: "NF-e 1234"); cai para o fim da chave. */
  identificacao?: string
}

export type TipoTransicao = 'avancou' | 'baixada' | 'estacionou' | 'retomou'

export interface TransicaoColeta {
  id: string
  chaveAcesso: string
  identificacao: string
  de: string
  para: string
  tipo: TipoTransicao
  em: number
}

/** Ordem do trabalho ativo; fora dele ficam espera, bloqueio e erro. */
const RANK: Partial<Record<FaseColeta, number>> = {
  'na-fila': 0,
  consultando: 1,
  baixando: 2,
  concluido: 3,
}

const LATERAL = new Set<FaseColeta>(['aguardando', 'bloqueado', 'erro', 'sem-acesso'])

function rotulo(linha: LinhaObservada): string {
  return rotuloFase(linha.fase) ?? linha.status
}

function classificar(antes: LinhaObservada, agora: LinhaObservada): TipoTransicao | null {
  const baixouAgora =
    (agora.fase === 'concluido' && antes.fase !== 'concluido') ||
    (agora.status === 'COMPLETO' && antes.status !== 'COMPLETO')
  if (baixouAgora) return 'baixada'

  const rankAntes = antes.fase ? RANK[antes.fase] : undefined
  const rankAgora = agora.fase ? RANK[agora.fase] : undefined
  if (rankAntes !== undefined && rankAgora !== undefined && rankAgora > rankAntes) {
    return 'avancou'
  }
  const antesLateral = antes.fase ? LATERAL.has(antes.fase) : false
  const agoraLateral = agora.fase ? LATERAL.has(agora.fase) : false
  if (agoraLateral && !antesLateral) return 'estacionou'
  if (!agoraLateral && antesLateral) return 'retomou'
  return null
}

export interface DeteccaoTransicoes {
  proximo: Map<string, LinhaObservada>
  transicoes: TransicaoColeta[]
}

/**
 * Função pura: recebe o mapa anterior, a lista atual e o instante. Devolve o
 * próximo mapa e as transições classificadas. `agoraMs` é injetado para o
 * resultado ser determinístico em teste.
 */
export function detectarTransicoes(
  anterior: ReadonlyMap<string, LinhaObservada>,
  atual: readonly LinhaObservada[],
  agoraMs: number,
): DeteccaoTransicoes {
  const proximo = new Map<string, LinhaObservada>()
  const transicoes: TransicaoColeta[] = []
  for (const linha of atual) {
    proximo.set(linha.id, linha)
    const antes = anterior.get(linha.id)
    if (!antes) continue
    const de = rotulo(antes)
    const para = rotulo(linha)
    if (de === para) continue
    const tipo = classificar(antes, linha)
    if (!tipo) continue
    transicoes.push({
      id: linha.id,
      chaveAcesso: linha.chaveAcesso,
      identificacao: linha.identificacao ?? linha.chaveAcesso.slice(-6),
      de,
      para,
      tipo,
      em: agoraMs,
    })
  }
  return { proximo, transicoes }
}

export interface TransicoesDaColeta {
  /** Transição ativa por id de linha (some depois do TTL). */
  porLinha: Map<string, TransicaoColeta>
  /** Transição ativa mais recente, para a faixa viva. */
  ultima: TransicaoColeta | null
  /** Quantas notas foram baixadas desde que a tabela montou. */
  baixadasNaSessao: number
}

/**
 * Observa as linhas da página e mantém as transições visíveis por `ttlMs`.
 * Sem polling próprio: roda quando as linhas ou o progresso mudam.
 */
export function useTransicoesDaColeta(
  linhas: readonly LinhaObservada[],
  ttlMs = 4_000,
): TransicoesDaColeta {
  const anteriorRef = React.useRef<Map<string, LinhaObservada>>(new Map())
  const primeiraRef = React.useRef(true)
  const [ativas, setAtivas] = React.useState<TransicaoColeta[]>([])
  const [baixadasNaSessao, setBaixadasNaSessao] = React.useState(0)

  // Assinatura estável: muda só quando status/fase de alguma linha muda.
  const assinatura = linhas
    .map((linha) => `${linha.id}:${linha.status}:${linha.fase ?? ''}`)
    .join('|')

  React.useEffect(() => {
    const { proximo, transicoes } = detectarTransicoes(anteriorRef.current, linhas, Date.now())
    anteriorRef.current = proximo
    if (primeiraRef.current) {
      primeiraRef.current = false
      return
    }
    if (transicoes.length === 0) return
    setAtivas((prev) => [...prev, ...transicoes])
    const baixadas = transicoes.filter((t) => t.tipo === 'baixada').length
    if (baixadas > 0) setBaixadasNaSessao((n) => n + baixadas)
    // `linhas` entra pela assinatura: a identidade do array muda a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assinatura])

  React.useEffect(() => {
    if (ativas.length === 0) return
    const timer = setInterval(() => {
      const agora = Date.now()
      setAtivas((prev) => prev.filter((t) => t.em + ttlMs > agora))
    }, 500)
    return () => clearInterval(timer)
  }, [ativas.length, ttlMs])

  const porLinha = React.useMemo(() => {
    const mapa = new Map<string, TransicaoColeta>()
    for (const transicao of ativas) mapa.set(transicao.id, transicao)
    return mapa
  }, [ativas])

  const ultima = ativas.length > 0 ? ativas[ativas.length - 1]! : null

  return { porLinha, ultima, baixadasNaSessao }
}
