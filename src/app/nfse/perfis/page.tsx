'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Plus, RotateCcw, Loader2, Save, Trash2, History, Receipt } from 'lucide-react'
import type { Client } from '@shared/types'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useClients } from '@/lib/queries'
import { useNfseProfiles } from '@/lib/nfse-queries'
import { useIsEmitter, useSearchParam } from '@/lib/hooks'
import { AppShell } from '@/components/app-shell'
import { EmitterPageFrame } from '@/components/nfse/emitter-page-frame'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Field, Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { EmptyState } from '@/components/ui/empty-state'
import { Alert } from '@/components/ui/alert'

interface Profile {
  id?: string
  name?: string
  slug?: string
  status?: string
  version?: number
}

export default function NfsePerfisPage() {
  const { data: clients } = useClients({ status: 'active' })
  const queryClientId = useSearchParam('clientId') ?? ''
  const emitter = useIsEmitter()
  const [selectedClientId, setClientId] = React.useState(queryClientId)
  const clientId = queryClientId || selectedClientId
  const { data, isLoading, isError, error, refetch } = useNfseProfiles(clientId || null)
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [form, setForm] = React.useState({ name: '', slug: '' })
  const [busy, setBusy] = React.useState(false)
  const [versions, setVersions] = React.useState<unknown[]>([])

  const profiles = (data ?? []) as Profile[]
  const selected = profiles.find((p) => p.id === selectedId) ?? null

  React.useEffect(() => {
    if (selected) {
      setForm({ name: selected.name ?? '', slug: selected.slug ?? '' })
    }
  }, [selectedId]) // eslint-disable-line react-hooks/exhaustive-deps

  const loadVersions = async (profileId: string) => {
    try {
      const v = await aurumBitPortal().nfse?.profiles?.versions?.(profileId)
      setVersions(Array.isArray(v) ? v : [])
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  const create = async () => {
    if (!clientId) {
      toast.error('Selecione um cliente.')
      return
    }
    setBusy(true)
    try {
      await aurumBitPortal().nfse?.profiles?.create?.({
        clientId,
        name: form.name,
        slug: form.slug,
      })
      toast.success('Perfil criado.')
      setForm({ name: '', slug: '' })
      void refetch()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const update = async () => {
    if (!selectedId) return
    setBusy(true)
    try {
      await aurumBitPortal().nfse?.profiles?.update?.({
        id: selectedId,
        name: form.name,
        slug: form.slug,
      })
      toast.success('Perfil atualizado.')
      void refetch()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!selectedId) return
    setBusy(true)
    try {
      await aurumBitPortal().nfse?.profiles?.delete?.(selectedId)
      toast.success('Perfil removido.')
      setSelectedId(null)
      void refetch()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const body = (
    <>
      {!emitter ? (
        <PageHeader
          eyebrow="Módulo NFS-e"
          title="Perfis de serviço"
          description="Lista, editor e versões de perfis por cliente."
          icon={<Receipt className="h-5 w-5" />}
        />
      ) : null}

      {!queryClientId || !emitter ? (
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
        </div>
      ) : null}

      {!clientId ? (
        <EmptyState
          icon={<Receipt className="h-5 w-5" />}
          title="Selecione um cliente"
          description="Perfis são vinculados ao cliente prestador."
        />
      ) : isLoading ? (
        <ScreenSkeleton variant="detail" />
      ) : isError ? (
        <div
          className="rounded-2xl border border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)] p-6 text-center"
          role="alert"
        >
          <p className="text-sm font-semibold">Não foi possível carregar perfis</p>
          <p className="mx-auto mt-1 max-w-md text-xs text-[var(--pv-muted)]">
            {errorMessage(error)}
          </p>
          <Button variant="secondary" className="mt-3" onClick={() => void refetch()}>
            <RotateCcw className="h-4 w-4" /> Tentar novamente
          </Button>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
          <div className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3 shadow-[var(--pv-shadow)]">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm font-semibold">Perfis</span>
              <Button size="sm" variant="ghost" onClick={() => setSelectedId(null)}>
                <Plus className="h-4 w-4" />
              </Button>
            </div>
            <div className="space-y-1">
              {profiles.length === 0 ? (
                <p className="text-xs text-[var(--pv-muted)]">Nenhum perfil.</p>
              ) : (
                profiles.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(p.id ?? null)
                      if (p.id) void loadVersions(p.id)
                    }}
                    className={`flex w-full items-center justify-between rounded-[var(--pv-radius-control)] px-2 py-2 text-left text-sm hover:bg-[var(--pv-panel-2)] ${
                      selectedId === p.id
                        ? 'bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
                        : ''
                    }`}
                  >
                    <span className="truncate">{p.name ?? p.slug ?? '—'}</span>
                    {p.version ? <Badge variant="outline">v{p.version}</Badge> : null}
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="space-y-4">
            <div className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
              <h3 className="mb-3 text-sm font-semibold">
                {selected ? 'Editar perfil' : 'Novo perfil'}
              </h3>
              <div className="grid gap-4 sm:grid-cols-2 sm:gap-5">
                <Field label="Nome do perfil">
                  <Input
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="Consultoria mensal"
                  />
                </Field>
                <Field label="Slug" hint="Identificador único por cliente.">
                  <Input
                    value={form.slug}
                    onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value }))}
                    placeholder="consultoria-mensal"
                  />
                </Field>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {selected ? (
                  <>
                    <Button onClick={() => void update()} disabled={busy}>
                      {busy ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Save className="h-4 w-4" />
                      )}
                      Salvar
                    </Button>
                    <Button variant="destructive" onClick={() => void remove()} disabled={busy}>
                      <Trash2 className="h-4 w-4" /> Remover
                    </Button>
                  </>
                ) : (
                  <Button onClick={() => void create()} disabled={busy}>
                    {busy ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Plus className="h-4 w-4" />
                    )}
                    Criar
                  </Button>
                )}
              </div>
            </div>

            {selected ? (
              <div className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
                <div className="mb-2 flex items-center gap-2">
                  <History className="h-4 w-4" />
                  <span className="text-sm font-semibold">Versões</span>
                </div>
                {versions.length === 0 ? (
                  <p className="text-xs text-[var(--pv-muted)]">Nenhuma versão carregada.</p>
                ) : (
                  <ul className="space-y-1 text-xs">
                    {versions.map((v, idx) => (
                      <li key={idx} className="rounded bg-[var(--pv-panel-2)] px-2 py-1 font-mono">
                        {JSON.stringify(v)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}

      <Alert variant="info" className="mt-4">
        Perfis e versões delegam ao módulo NFS-e quando disponível.
      </Alert>
    </>
  )

  if (emitter) {
    return (
      <EmitterPageFrame clientId={clientId} active="perfis" isLoading={false}>
        {body}
      </EmitterPageFrame>
    )
  }

  return <AppShell>{body}</AppShell>
}
