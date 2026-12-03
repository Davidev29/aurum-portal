'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  Search,
  Plus,
  Loader2,
  RotateCcw,
  Building2,
  Upload,
  Download,
  FileSpreadsheet,
} from 'lucide-react'
import type { Client } from '@shared/types'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useClients } from '@/lib/queries'
import { useNfseTomadores, useNfseInvalidate } from '@/lib/nfse-queries'
import { formatDocumentMasked } from '@/lib/utils'
import { AppShell } from '@/components/app-shell'
import { EmitterPageFrame } from '@/components/nfse/emitter-page-frame'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { EmptyState } from '@/components/ui/empty-state'
import { Alert } from '@/components/ui/alert'
import { TomadorFormDialog } from '@/components/nfse/tomador-form-dialog'
import {
  parseTomadoresCsv,
  modeloTomadoresCsv,
  type TomadorLoteResultado,
} from '@/lib/tomadores-batch'
import { useIsEmitter, useSearchParam } from '@/lib/hooks'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

interface Tomador {
  id?: string
  nome?: string
  name?: string
  documento?: string
  document?: string
  municipio?: string
  email?: string | null
}

export default function NfseTomadoresPage() {
  const { data: clients } = useClients({ status: 'active' })
  const queryClientId = useSearchParam('clientId') ?? ''
  const emitter = useIsEmitter()
  const [selectedClientId, setClientId] = React.useState(queryClientId)
  const clientId = queryClientId || selectedClientId
  const [search, setSearch] = React.useState('')
  const deferredSearch = React.useDeferredValue(search)
  const [open, setOpen] = React.useState(false)
  const [batchOpen, setBatchOpen] = React.useState(false)
  const [batchBusy, setBatchBusy] = React.useState(false)
  const [batchResult, setBatchResult] = React.useState<TomadorLoteResultado | null>(null)
  const invalidate = useNfseInvalidate()

  React.useEffect(() => {
    if (queryClientId) setClientId(queryClientId)
  }, [queryClientId])

  const { data, isLoading, isError, error, refetch } = useNfseTomadores(clientId || null)

  const tomadores = React.useMemo(() => {
    const list = (data ?? []) as Tomador[]
    const term = deferredSearch.trim().toLowerCase()
    if (!term) return list
    return list.filter((t) => {
      const nome = (t.nome ?? t.name ?? '').toLowerCase()
      const doc = (t.documento ?? t.document ?? '').toLowerCase()
      return nome.includes(term) || doc.includes(term)
    })
  }, [data, deferredSearch])

  const downloadModelo = () => {
    const blob = new Blob([modeloTomadoresCsv()], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'modelo-tomadores.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  const importarArquivo = async (file: File) => {
    if (!clientId) {
      toast.error('Selecione um cliente.')
      return
    }
    setBatchBusy(true)
    setBatchResult(null)
    try {
      const text = await file.text()
      const linhas = parseTomadoresCsv(text)
      if (!linhas.length) {
        toast.error('Planilha sem linhas válidas. Baixe o modelo.')
        return
      }
      const resultado: TomadorLoteResultado = {
        total: linhas.length,
        criados: 0,
        duplicados: 0,
        falhas: 0,
        detalhes: [],
      }
      for (const linha of linhas) {
        try {
          await aurumBitPortal().nfse?.tomadores?.create?.({
            clientId,
            document: linha.documento,
            name: linha.nome,
            email: linha.email || null,
            phone: linha.telefone || null,
            cep: linha.cep || null,
            logradouro: linha.logradouro || null,
            numero: linha.numero || null,
            complemento: linha.complemento || null,
            bairro: linha.bairro || null,
            municipio: linha.municipio || null,
            cMun: linha.cMun || null,
            uf: linha.uf || null,
            observacao: linha.observacao || null,
          })
          resultado.criados += 1
          resultado.detalhes.push({
            linha: linha.linha,
            documento: linha.documento,
            status: 'criado',
          })
        } catch (err) {
          const msg = errorMessage(err)
          if (/ja cadastrado/i.test(msg)) {
            resultado.duplicados += 1
            resultado.detalhes.push({
              linha: linha.linha,
              documento: linha.documento,
              status: 'duplicado',
              erro: msg,
            })
          } else {
            resultado.falhas += 1
            resultado.detalhes.push({
              linha: linha.linha,
              documento: linha.documento,
              status: 'falha',
              erro: msg,
            })
          }
        }
      }
      setBatchResult(resultado)
      await invalidate()
      toast.success(
        `Lote processado: ${resultado.criados} criado(s), ${resultado.duplicados} duplicado(s), ${resultado.falhas} falha(s).`,
      )
      void refetch()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBatchBusy(false)
    }
  }

  const body = (
    <>
      {!emitter ? (
        <PageHeader
          eyebrow="Módulo NFS-e"
          title="Tomadores"
          description="Cadastro completo, busca e importação em lote (CNPJ via BrasilAPI ou planilha)."
          icon={<Building2 className="h-5 w-5" />}
          actions={
            <>
              <Button variant="secondary" onClick={() => setBatchOpen(true)} disabled={!clientId}>
                <Upload className="h-4 w-4" />
                Importar lote
              </Button>
              <Button onClick={() => setOpen(true)} disabled={!clientId}>
                <Plus className="h-4 w-4" />
                Novo tomador
              </Button>
            </>
          }
        />
      ) : null}

      <div
        role="search"
        className="mb-3 flex flex-wrap gap-2 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3 shadow-[var(--pv-shadow)]"
      >
        {!queryClientId || !emitter ? (
          <Select
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            className="w-full sm:w-[260px]"
          >
            <option value="">Selecione o cliente</option>
            {(clients ?? []).map((c: Client) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        ) : null}
        <div className="relative min-w-0 flex-1 basis-full sm:basis-auto">
          <Search
            className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por nome ou documento…"
            className="pl-10"
            aria-label="Buscar tomador"
          />
        </div>
        <Badge variant="outline" className="pv-num">
          {tomadores.length} resultado(s)
        </Badge>
      </div>
      <p className="mb-3 text-xs text-[var(--pv-muted)]" aria-live="polite" aria-atomic="true">
        {clientId
          ? `${tomadores.length} tomador(es)${deferredSearch ? ` para “${deferredSearch}”` : ''}.`
          : 'Selecione um cliente para listar.'}
      </p>

      {!clientId ? (
        <EmptyState
          icon={<Building2 className="h-5 w-5" />}
          title="Selecione um cliente"
          description="Os tomadores são vinculados ao cliente prestador."
        />
      ) : isLoading ? (
        <ScreenSkeleton variant="cards" />
      ) : isError ? (
        <Alert
          variant="danger"
          action={
            <Button variant="secondary" size="sm" onClick={() => void refetch()}>
              <RotateCcw className="h-4 w-4" /> Tentar novamente
            </Button>
          }
        >
          Não foi possível carregar tomadores: {errorMessage(error)}
        </Alert>
      ) : tomadores.length === 0 ? (
        <EmptyState
          icon={<Building2 className="h-5 w-5" />}
          title="Nenhum tomador cadastrado"
          description="Cadastre manualmente, busque o CNPJ na BrasilAPI ou importe uma planilha em lote."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => setOpen(true)}>
                <Plus className="h-4 w-4" /> Cadastrar tomador
              </Button>
              <Button variant="secondary" onClick={() => setBatchOpen(true)}>
                <Upload className="h-4 w-4" /> Importar lote
              </Button>
            </div>
          }
        />
      ) : (
        <div className="pv-stagger grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {tomadores.map((t, idx) => (
            <div
              key={t.id ?? idx}
              className="pv-lift rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{t.nome ?? t.name ?? '—'}</p>
                  <p className="pv-num font-mono text-xs text-[var(--pv-muted)]">
                    {formatDocumentMasked((t.documento ?? t.document ?? '') as string)}
                  </p>
                </div>
                <Badge variant="outline">Tomador</Badge>
              </div>
              {t.municipio ? (
                <p className="mt-2 text-xs text-[var(--pv-muted)]">{t.municipio}</p>
              ) : null}
              {t.email ? (
                <p className="mt-1 truncate text-xs text-[var(--pv-muted)]">{t.email}</p>
              ) : null}
            </div>
          ))}
        </div>
      )}

      <Alert variant="info" className="mt-4">
        CNPJ preenche endereço via BrasilAPI (opt-in, best-effort). Planilha: baixe o modelo no
        diálogo de lote — cabeçalhos em português, até 5.000 linhas, relatório linha-a-linha.
      </Alert>

      <TomadorFormDialog
        open={open}
        onOpenChange={setOpen}
        clientId={clientId}
        onSaved={() => void refetch()}
      />

      <Dialog open={batchOpen} onOpenChange={setBatchOpen}>
        <DialogContent
          className="flex max-h-[88vh] max-w-2xl flex-col gap-0 overflow-hidden p-0"
          animate={!batchBusy}
        >
          <DialogHeader className="shrink-0 border-b border-[var(--pv-border)] px-5 py-4 pr-14 sm:px-6 sm:py-5">
            <DialogTitle className="flex items-center gap-2">
              <FileSpreadsheet className="h-4 w-4" />
              Importar tomadores em lote
            </DialogTitle>
            <DialogDescription>
              Planilha CSV (ponto-e-vírgula) com cabeçalhos em português — ou um CNPJ por vez via
              BrasilAPI no cadastro manual.
            </DialogDescription>
          </DialogHeader>
          <div className="pv-scroll grid flex-1 gap-4 overflow-y-auto overscroll-contain px-5 py-5 sm:gap-5 sm:px-6 sm:py-6">
            <div className="flex flex-wrap items-stretch gap-2">
              <Button variant="secondary" onClick={downloadModelo} className="h-10 px-4">
                <Download className="h-4 w-4" /> Baixar modelo CSV
              </Button>
              <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-4 text-sm font-semibold">
                <Upload className="h-4 w-4" />
                {batchBusy ? 'Processando…' : 'Escolher planilha'}
                <input
                  type="file"
                  accept=".csv,.txt"
                  className="sr-only"
                  disabled={batchBusy || !clientId}
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) void importarArquivo(f)
                    e.target.value = ''
                  }}
                />
              </label>
            </div>
            {!clientId ? (
              <p className="text-xs text-[var(--pv-muted)]">
                Selecione um cliente antes de importar.
              </p>
            ) : null}
            {batchResult ? (
              <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3 text-sm">
                <p className="font-semibold">
                  {batchResult.total} linha(s): {batchResult.criados} criada(s) ·{' '}
                  {batchResult.duplicados} duplicada(s) · {batchResult.falhas} falha(s)
                </p>
                <div className="pv-scroll mt-2 max-h-56 overflow-auto">
                  <ul className="space-y-1 font-mono text-xs">
                    {batchResult.detalhes.slice(0, 200).map((d, i) => (
                      <li key={i}>
                        L{d.linha} {d.documento} — {d.status}
                        {d.erro ? ` (${d.erro})` : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : null}
          </div>
          <DialogFooter className="mx-0 mb-0 shrink-0 gap-2 border-t border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-5 py-3 sm:px-6 sm:py-4">
            <p className="mr-auto hidden pr-4 text-xs leading-relaxed text-[var(--pv-muted)] sm:block">
              Baixe o modelo — até 5.000 linhas, relatório linha-a-linha.
            </p>
            <Button
              variant="secondary"
              onClick={() => setBatchOpen(false)}
              disabled={batchBusy}
              className="h-10 px-4"
            >
              {batchBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )

  if (emitter) {
    return (
      <EmitterPageFrame clientId={clientId} active="tomadores" isLoading={false}>
        {body}
      </EmitterPageFrame>
    )
  }
  return <AppShell>{body}</AppShell>
}
