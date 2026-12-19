'use client'

import * as React from 'react'
import { ChevronDown, Landmark, Loader2, TriangleAlert } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { useDfeDocumentImpostos } from '@/lib/dfe-queries'
import type { DfeImpostosResumoView } from '@/lib/dfe-api'

/**
 * Detalhamento fiscal do documento dentro do modal de prévia: totais por
 * tributo e impostos por item (ICMS/ST/FCP, IPI, PIS, COFINS, IBS/CBS/IS, ISS).
 *
 * Só exibe o que veio do XML; valor ausente não vira zero. Resumo SEFAZ
 * aparece como aviso, nunca como imposto inventado.
 */

type Grupo = Record<string, string | null>

function numero(v: string | null | undefined): number | null {
  const t = (v ?? '').trim()
  if (!t || !/^-?\d+(?:[.,]\d+)?$/.test(t)) return null
  const n = Number(t.replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

function moeda(v: string | null | undefined): string | null {
  const n = numero(v)
  if (n === null) return (v ?? '').trim() || null
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

function percentual(v: string | null | undefined): string | null {
  const n = numero(v)
  if (n === null) return (v ?? '').trim() || null
  return `${n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}%`
}

function texto(v: string | null | undefined): string | null {
  return (v ?? '').trim() || null
}

const ROTULOS: Record<string, string> = {
  cst: 'CST',
  vBC: 'Base',
  pICMS: 'Alíquota',
  vICMS: 'Valor',
  vBCST: 'Base ST',
  pICMSST: 'Alíq. ST',
  vICMSST: 'Valor ST',
  vFCP: 'FCP',
  vICMSDeson: 'Desoneração',
  pIPI: 'Alíquota',
  vIPI: 'Valor',
  aliquota: 'Alíquota',
  valor: 'Valor',
  cClassTrib: 'ClassTrib',
  pIbsUf: 'Alíq. IBS UF',
  vIbsUf: 'IBS UF',
  pIbsMun: 'Alíq. IBS Mun',
  vIbsMun: 'IBS Mun',
  pCbs: 'Alíq. CBS',
  vCbs: 'CBS',
  pIs: 'Alíq. IS',
  vIs: 'IS',
  pAliq: 'Alíquota',
  vISS: 'Valor',
  cMunFG: 'Município',
  cListServ: 'Cód. serviço',
}

const PERCENTUAIS = new Set([
  'pICMS',
  'pICMSST',
  'pIPI',
  'aliquota',
  'pIbsUf',
  'pIbsMun',
  'pCbs',
  'pIs',
  'pAliq',
])
const MONETARIOS = new Set([
  'vBC',
  'vICMS',
  'vBCST',
  'vICMSST',
  'vFCP',
  'vICMSDeson',
  'vIPI',
  'valor',
  'vIbsUf',
  'vIbsMun',
  'vCbs',
  'vIs',
  'vISS',
])

function valorLegivel(campo: string, v: string | null): string | null {
  if (PERCENTUAIS.has(campo)) return percentual(v)
  if (MONETARIOS.has(campo)) return moeda(v)
  return texto(v)
}

function GrupoImposto({ titulo, dados }: { titulo: string; dados: Grupo | null }) {
  const entradas = React.useMemo(() => {
    if (!dados) return []
    return Object.entries(dados)
      .map(([campo, v]) => [campo, valorLegivel(campo, v)] as const)
      .filter(([, v]) => v !== null)
  }, [dados])
  if (entradas.length === 0) return null
  return (
    <div className="rounded-md border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-2">
      <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
        {titulo}
      </p>
      <dl className="grid grid-cols-2 gap-x-2 gap-y-1">
        {entradas.map(([campo, v]) => (
          <div key={campo} className="min-w-0">
            <dt className="truncate text-[10px] text-[var(--pv-faint)]">
              {ROTULOS[campo] ?? campo}
            </dt>
            <dd
              className="truncate font-mono text-[11px] font-semibold text-[var(--pv-text)]"
              title={v ?? ''}
            >
              {v}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

const ORDEM_TOTAIS = ['ICMS', 'PIS/COFINS', 'IBS/CBS/IS', 'ISS', 'Outros'] as const

function Totais({ resumo }: { resumo: DfeImpostosResumoView }) {
  const porGrupo = React.useMemo(() => {
    const mapa = new Map<string, typeof resumo.totais>()
    for (const t of resumo.totais) {
      const lista = mapa.get(t.grupo) ?? []
      lista.push(t)
      mapa.set(t.grupo, lista)
    }
    return mapa
  }, [resumo.totais])
  if (resumo.totais.length === 0) return null
  return (
    <section aria-label="Totais de impostos" className="space-y-2">
      <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
        Totais do documento
      </p>
      {ORDEM_TOTAIS.filter((g) => porGrupo.has(g)).map((grupo) => (
        <div key={grupo}>
          <p className="mb-1 text-[10px] font-semibold text-[var(--pv-muted)]">{grupo}</p>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
            {porGrupo.get(grupo)!.map((t) => (
              <div key={t.chave} className="min-w-0">
                <dt className="truncate text-[10px] text-[var(--pv-faint)]">{t.rotulo}</dt>
                <dd className="truncate font-mono text-[11.5px] font-semibold text-[var(--pv-text)]">
                  {moeda(t.valor) ?? t.valor}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  )
}

export function DfeImpostosPanel({ documentId, modelo }: { documentId: string; modelo: string }) {
  const { data: resumo, isLoading, isError, error } = useDfeDocumentImpostos(documentId)

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 py-4 text-xs text-[var(--pv-muted)]" aria-busy="true">
        <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
        Lendo os impostos do XML…
      </div>
    )
  }
  if (isError || !resumo) {
    return (
      <p className="rounded-md border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-3 py-2 text-xs text-[var(--pv-muted)]">
        {(error as Error)?.message ??
          'Impostos indisponíveis para este documento (XML completo ainda não coletado).'}
      </p>
    )
  }

  return (
    <div className="space-y-3" data-modelo={modelo}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant={resumo.temXmlCompleto ? 'teal' : 'warning'}>
          {resumo.temXmlCompleto ? 'XML completo' : 'Resumo SEFAZ'}
        </Badge>
        <Badge variant="secondary">{resumo.itens.length} item(ns)</Badge>
      </div>

      {resumo.observacoes.map((o) => (
        <p
          key={o}
          className="flex items-start gap-1.5 rounded-md border border-[var(--pv-warning-border,#fcd34d)] bg-[var(--pv-warning-soft,#fffbeb)] px-2.5 py-1.5 text-[11px] text-[var(--pv-text)]"
        >
          <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0 text-[var(--pv-warning,#b45309)]" />
          {o}
        </p>
      ))}

      <Totais resumo={resumo} />

      <section aria-label="Impostos por item" className="space-y-1.5">
        <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
          Impostos por item
        </p>
        {resumo.itens.length === 0 && (
          <p className="text-[11px] text-[var(--pv-muted)]">
            Sem itens tributados neste documento.
          </p>
        )}
        {resumo.itens.map((item) => {
          const grupos: Array<[string, Grupo | null]> = [
            ['ICMS', item.icms],
            ['IPI', item.ipi],
            ['PIS', item.pis],
            ['COFINS', item.cofins],
            ['IBS/CBS/IS', item.ibsCbs],
            ['ISS', item.iss],
          ]
          const temImposto = grupos.some(([, g]) => g)
          return (
            <details
              key={`${item.nItem}-${item.codigo}`}
              className="group rounded-md border border-[var(--pv-border)] bg-[var(--pv-panel)]"
            >
              <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-2 text-xs hover:bg-[var(--pv-panel-2)]">
                <Landmark className="h-3.5 w-3.5 shrink-0 text-[var(--pv-accent)]" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-[var(--pv-text)]">
                    {item.nItem}. {item.descricao}
                  </span>
                  <span className="block truncate text-[10px] text-[var(--pv-faint)]">
                    NCM {item.ncm} · CFOP {item.cfop} · {item.qtd} {item.un}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[11px] font-bold text-[var(--pv-text)]">
                  {moeda(item.vTotal) ?? item.vTotal}
                </span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--pv-muted)] transition-transform group-open:rotate-180 motion-reduce:transition-none" />
              </summary>
              <div className="space-y-1.5 border-t border-[var(--pv-border)] p-2">
                {!temImposto && (
                  <p className="text-[11px] text-[var(--pv-muted)]">
                    Nenhum grupo de imposto destacado neste item.
                  </p>
                )}
                {grupos.map(([titulo, dados]) => (
                  <GrupoImposto key={titulo} titulo={titulo} dados={dados} />
                ))}
              </div>
            </details>
          )
        })}
      </section>
    </div>
  )
}
