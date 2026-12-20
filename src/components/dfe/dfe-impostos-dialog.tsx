'use client'

import * as React from 'react'
import { Landmark, Loader2, TriangleAlert } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList } from '@/components/ui/tabs'
import { AbaPasta } from '@/components/ui/tab-pasta'
import { useDfeDocumentImpostos } from '@/lib/dfe-queries'
import type { DfeImpostoTotalView, DfeImpostosResumoView } from '@/lib/dfe-api'

/**
 * Modal de detalhamento fiscal do documento, compacto e em abas: Geral,
 * Produtos, Frete e Tributos. Só exibe o que veio do XML; valor ausente não
 * vira zero. Resumo SEFAZ aparece como aviso, nunca como imposto inventado.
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

/** Campo compacto (rótulo pequeno + valor mono). */
function Campo({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <div className="min-w-0 rounded-md bg-[var(--pv-panel-2)] px-2 py-1.5">
      <dt className="truncate text-[10px] text-[var(--pv-faint)]" title={rotulo}>
        {rotulo}
      </dt>
      <dd
        className="truncate font-mono text-[11px] font-semibold text-[var(--pv-text)]"
        title={valor}
      >
        {valor}
      </dd>
    </div>
  )
}

function GrupoImposto({ titulo, dados }: { titulo: string; dados: Grupo | null }) {
  const entradas = React.useMemo(() => {
    if (!dados) return []
    return Object.entries(dados)
      .map(([campo, v]) => [campo, valorLegivel(campo, v)] as const)
      .filter((entrada): entrada is readonly [string, string] => entrada[1] !== null)
  }, [dados])
  if (entradas.length === 0) return null
  return (
    <div className="rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] p-2">
      <p className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
        {titulo}
      </p>
      <dl className="grid grid-cols-2 gap-1.5">
        {entradas.map(([campo, v]) => (
          <Campo key={campo} rotulo={ROTULOS[campo] ?? campo} valor={v} />
        ))}
      </dl>
    </div>
  )
}

function SecaoTotais({
  titulo,
  descricao,
  totais,
  colunas = 3,
}: {
  titulo: string
  descricao?: string
  totais: DfeImpostoTotalView[]
  colunas?: 2 | 3
}) {
  if (totais.length === 0) return null
  return (
    <section aria-label={titulo} className="space-y-1.5">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className="text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
          {titulo}
        </h3>
        {descricao && <p className="text-[10px] text-[var(--pv-muted)]">{descricao}</p>}
      </div>
      <dl
        className={`grid gap-1.5 ${colunas === 2 ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'}`}
      >
        {totais.map((t) => (
          <Campo key={t.chave} rotulo={t.rotulo} valor={moeda(t.valor) ?? t.valor} />
        ))}
      </dl>
    </section>
  )
}

const CHAVES_VALORES = ['vProd', 'vNF', 'vDesc', 'vOutro'] as const
const CHAVES_FRETE = ['vFrete', 'vSeg'] as const

function Conteudo({ resumo }: { resumo: DfeImpostosResumoView }) {
  const porGrupo = React.useMemo(() => {
    const mapa = new Map<string, DfeImpostoTotalView[]>()
    for (const t of resumo.totais) {
      const lista = mapa.get(t.grupo) ?? []
      lista.push(t)
      mapa.set(t.grupo, lista)
    }
    return mapa
  }, [resumo.totais])
  const grupo = (g: DfeImpostoTotalView['grupo']) => porGrupo.get(g) ?? []
  const filtrar = (chaves: readonly string[]) =>
    grupo('Outros').filter((t) => chaves.includes(t.chave))
  const outrosTributos = grupo('Outros').filter(
    (t) => !CHAVES_VALORES.includes(t.chave as never) && !CHAVES_FRETE.includes(t.chave as never),
  )
  const frete = filtrar(CHAVES_FRETE)
  const valores = filtrar(CHAVES_VALORES)

  return (
    <Tabs defaultValue="geral" className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-4 pt-3">
        <TabsList className="w-full" aria-label="Seções dos impostos">
          <AbaPasta valor="geral" rotulo="Geral" />
          <AbaPasta valor="produtos" rotulo={`Produtos (${resumo.itens.length})`} />
          <AbaPasta valor="frete" rotulo="Frete" />
          <AbaPasta valor="tributos" rotulo="Tributos" />
        </TabsList>
      </div>

      <div className="pv-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        <TabsContent value="geral" className="mt-0 space-y-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={resumo.temXmlCompleto ? 'teal' : 'warning'}>
              {resumo.temXmlCompleto ? 'XML completo' : 'Resumo SEFAZ'}
            </Badge>
            <Badge variant="secondary">{resumo.itens.length} item(ns)</Badge>
            <Badge variant="secondary">{resumo.totais.length} total(is)</Badge>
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
          <SecaoTotais titulo="Valores da nota" totais={valores} />
          <SecaoTotais titulo="ICMS" totais={grupo('ICMS')} />
        </TabsContent>

        <TabsContent value="produtos" className="mt-0 space-y-2">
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
            const visiveis = grupos.filter(([, g]) => g)
            return (
              <article
                key={`${item.nItem}-${item.codigo}`}
                className="rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-2.5"
              >
                <header className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <Landmark className="h-3.5 w-3.5 shrink-0 text-[var(--pv-accent)]" aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[var(--pv-text)]">
                    {item.nItem}. {item.descricao}
                  </span>
                  <span className="shrink-0 font-mono text-[11.5px] font-bold text-[var(--pv-text)]">
                    {moeda(item.vTotal) ?? item.vTotal}
                  </span>
                </header>
                <p className="mt-0.5 text-[10px] text-[var(--pv-faint)]">
                  NCM {item.ncm || '—'} · CFOP {item.cfop || '—'} · {item.qtd} {item.un}
                  {item.codigo ? ` · Cód. ${item.codigo}` : ''}
                </p>
                {visiveis.length === 0 ? (
                  <p className="mt-1.5 text-[11px] text-[var(--pv-muted)]">
                    Nenhum grupo de imposto destacado neste item.
                  </p>
                ) : (
                  <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                    {visiveis.map(([titulo, dados]) => (
                      <GrupoImposto key={titulo} titulo={titulo} dados={dados} />
                    ))}
                  </div>
                )}
              </article>
            )
          })}
        </TabsContent>

        <TabsContent value="frete" className="mt-0 space-y-4">
          <SecaoTotais
            titulo="Frete e seguro"
            descricao="Composição do total, não tributo"
            totais={frete}
            colunas={2}
          />
          {frete.length === 0 && (
            <p className="text-[11px] text-[var(--pv-muted)]">
              O XML não destaca frete nem seguro nesta nota.
            </p>
          )}
        </TabsContent>

        <TabsContent value="tributos" className="mt-0 space-y-4">
          <SecaoTotais titulo="ICMS" totais={grupo('ICMS')} />
          <SecaoTotais titulo="PIS/COFINS" totais={grupo('PIS/COFINS')} colunas={2} />
          <SecaoTotais titulo="IBS/CBS/IS" totais={grupo('IBS/CBS/IS')} />
          <SecaoTotais titulo="ISS" totais={grupo('ISS')} />
          <SecaoTotais titulo="Outros tributos" totais={outrosTributos} />
        </TabsContent>
      </div>
    </Tabs>
  )
}

export function DfeImpostosDialog({
  open,
  onOpenChange,
  documentId,
  modelo,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  documentId: string
  modelo: string
}) {
  const { data: resumo, isLoading, isError, error } = useDfeDocumentImpostos(documentId, open)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[min(80vh,600px)] max-w-2xl flex-col gap-0 overflow-hidden p-0"
        data-modelo={modelo}
        aria-describedby="dfe-impostos-descricao"
      >
        <DialogHeader className="shrink-0 border-b border-[var(--pv-border)] px-5 py-3">
          <DialogTitle className="flex items-center gap-2 text-base">
            <Landmark className="h-4 w-4 text-[var(--pv-accent)]" />
            Impostos da nota
          </DialogTitle>
          <DialogDescription id="dfe-impostos-descricao" className="text-xs">
            Extraídos do XML, por produto e por total. Campo ausente não vira zero.
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div
            className="flex flex-1 items-center justify-center gap-2 text-xs text-[var(--pv-muted)]"
            aria-busy="true"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
            Lendo os impostos do XML…
          </div>
        ) : isError || !resumo ? (
          <p className="m-5 rounded-md border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-3 py-2 text-xs text-[var(--pv-muted)]">
            {(error as Error)?.message ??
              'Impostos indisponíveis para este documento (XML completo ainda não coletado).'}
          </p>
        ) : (
          <Conteudo resumo={resumo} />
        )}
      </DialogContent>
    </Dialog>
  )
}
