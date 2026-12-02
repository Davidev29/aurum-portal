'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Search, Plus, Loader2, RotateCcw, Building2 } from 'lucide-react'
import type { Client } from '@shared/types'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useClients } from '@/lib/queries'
import { useNfseTomadores } from '@/lib/nfse-queries'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { EmptyState } from '@/components/ui/empty-state'
import { Alert } from '@/components/ui/alert'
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
  documento?: string
  municipio?: string
}

export default function NfseTomadoresPage() {
  const { data: clients } = useClients({ status: 'active' })
  const [clientId, setClientId] = React.useState('')
  const [search, setSearch] = React.useState('')
  const [open, setOpen] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [form, setForm] = React.useState({ nome: '', documento: '', municipio: '' })

  const { data, isLoading, isError, error, refetch } = useNfseTomadores(clientId || null)

  const tomadores = React.useMemo(() => {
    const list = (data ?? []) as Tomador[]
    const term = search.trim().toLowerCase()
    if (!term) return list
    return list.filter(
      (t) =>
        (t.nome ?? '').toLowerCase().includes(term) ||
        (t.documento ?? '').toLowerCase().includes(term),
    )
  }, [data, search])

  const submit = async () => {
    if (!clientId) {
      toast.error('Selecione um cliente.')
      return
    }
    setBusy(true)
    try {
      await aurumBitPortal().nfse?.tomadores?.create?.({
        clientId,
        nome: form.nome,
        documento: form.documento,
        municipio: form.municipio,
      })
      toast.success('Tomador cadastrado.')
      setOpen(false)
      setForm({ nome: '', documento: '', municipio: '' })
      void refetch()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AppShell>
      <PageHeader
        eyebrow="Módulo NFS-e"
        title="Tomadores"
        description="Busca e cadastro inline de tomadores por cliente."
        icon={<Building2 className="h-5 w-5" />}
        actions={
          <Button onClick={() => setOpen(true)} disabled={!clientId}>
            <Plus className="h-4 w-4" />
            Novo tomador
          </Button>
        }
      />

      <div className="mb-5 flex flex-wrap gap-2 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3 shadow-[var(--pv-shadow)]">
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
        <div className="relative min-w-0 flex-1 basis-full sm:basis-auto">
          <Search
            className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar tomador"
            className="pl-10"
            aria-label="Buscar tomador"
          />
        </div>
      </div>

      {!clientId ? (
        <EmptyState
          icon={<Building2 className="h-5 w-5" />}
          title="Selecione um cliente"
          description="Os tomadores são vinculados ao cliente prestador."
        />
      ) : isLoading ? (
        <ScreenSkeleton variant="cards" />
      ) : isError ? (
        <div
          className="rounded-2xl border border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)] p-6 text-center"
          role="alert"
        >
          <p className="text-sm font-semibold">Não foi possível carregar tomadores</p>
          <p className="mx-auto mt-1 max-w-md text-xs text-[var(--pv-muted)]">
            {errorMessage(error)}
          </p>
          <Button variant="secondary" className="mt-3" onClick={() => void refetch()}>
            <RotateCcw className="h-4 w-4" /> Tentar novamente
          </Button>
        </div>
      ) : tomadores.length === 0 ? (
        <EmptyState
          icon={<Building2 className="h-5 w-5" />}
          title="Nenhum tomador cadastrado"
          description="Cadastre o primeiro tomador para este cliente."
          action={
            <Button onClick={() => setOpen(true)}>
              <Plus className="h-4 w-4" /> Cadastrar tomador
            </Button>
          }
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {tomadores.map((t, idx) => (
            <div
              key={t.id ?? idx}
              className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{t.nome ?? '—'}</p>
                  <p className="font-mono text-xs text-[var(--pv-muted)]">{t.documento ?? '—'}</p>
                </div>
                <Badge variant="outline">Tomador</Badge>
              </div>
              {t.municipio ? (
                <p className="mt-2 text-xs text-[var(--pv-muted)]">{t.municipio}</p>
              ) : null}
            </div>
          ))}
        </div>
      )}

      <Alert variant="info" className="mt-4">
        Cadastro inline delega ao módulo NFS-e quando disponível.
      </Alert>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Novo tomador</DialogTitle>
            <DialogDescription>
              Cadastre um tomador vinculado ao cliente selecionado.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <Input
              value={form.nome}
              onChange={(e) => setForm((f) => ({ ...f, nome: e.target.value }))}
              placeholder="Nome / razão social"
              aria-label="Nome do tomador"
            />
            <Input
              value={form.documento}
              onChange={(e) => setForm((f) => ({ ...f, documento: e.target.value }))}
              placeholder="CPF/CNPJ"
              aria-label="Documento do tomador"
            />
            <Input
              value={form.municipio}
              onChange={(e) => setForm((f) => ({ ...f, municipio: e.target.value }))}
              placeholder="Município"
              aria-label="Município do tomador"
            />
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancelar
            </Button>
            <Button onClick={() => void submit()} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Salvar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  )
}
