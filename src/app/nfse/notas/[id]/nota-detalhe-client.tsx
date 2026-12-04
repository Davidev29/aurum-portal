'use client'

import * as React from 'react'
import { useParams, useSearchParams } from 'next/navigation'
import { Download, FileText, RefreshCw, ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
import { EmitterPageFrame } from '@/components/nfse/emitter-page-frame'
import { PageHeader } from '@/components/page-header'
import { ScreenSkeleton, SectionTitle, StatCard } from '@/components/ui/primitives'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { NfseStateBadge } from '@/components/nfse/nfse-state-badge'
import { StrongConfirmDialog } from '@/components/nfse/strong-confirm-dialog'
import {
  useNfseCancelar,
  useNfseNote,
  useNfseNoteEvents,
  useNfseRegistrarEvento,
  useNfseVerificarStatus,
} from '@/lib/nfse-queries'
import { nfseApi } from '@/lib/nfse-api'
import { filesApi } from '@/lib/files-api'
import { errorMessage } from '@/lib/api'

export default function NfseNotaDetalheClient() {
  const params = useParams<{ id?: string }>()
  const sp = useSearchParams()
  const noteId = String(params?.id ?? sp.get('id') ?? '')
  const clientId = sp.get('clientId') ?? ''
  const noteQ = useNfseNote(noteId || null)
  const eventsQ = useNfseNoteEvents(noteId || null)
  const verificar = useNfseVerificarStatus()
  const cancelar = useNfseCancelar()
  const registrarEvento = useNfseRegistrarEvento()
  const note = noteQ.data as any
  const events = ((eventsQ.data as any[]) ?? (note?.events as any[]) ?? []) as any[]

  const [cancelOpen, setCancelOpen] = React.useState(false)
  const [eventOpen, setEventOpen] = React.useState(false)
  const [cancelMotivo, setCancelMotivo] = React.useState('1')
  const [eventoTipo, setEventoTipo] = React.useState('101101')
  const [eventoPayload, setEventoPayload] = React.useState('{\n  "motivo": ""\n}')

  const baixar = async (kind: 'xml' | 'pdf') => {
    try {
      const docs: any[] = await nfseApi().notes.documents(noteId)
      const doc = docs.find((d) => String(d.kind) === kind)
      if (!doc?.relativePath) {
        toast.error(`${kind.toUpperCase()} não disponível`)
        return
      }
      await (filesApi() as any).explorer.download(doc.relativePath)
      toast.success(`${kind.toUpperCase()} baixado`)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const onVerificar = async () => {
    const chave = note?.chaveAcesso
    if (!chave) {
      toast.error('Nota sem chave de acesso.')
      return
    }
    try {
      await verificar.mutateAsync({ chaveAcesso: chave } as any)
      toast.success('Status consultado')
      await noteQ.refetch()
      await eventsQ.refetch()
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const onCancelar = async ({ reason }: { reason: string; confirmation: 'CIENTE' }) => {
    const chave = note?.chaveAcesso
    if (!chave) {
      toast.error('Nota sem chave de acesso.')
      return
    }
    try {
      await cancelar.mutateAsync({ chaveAcesso: chave, motivo: reason || cancelMotivo } as any)
      toast.success('Solicitação de cancelamento enviada')
      setCancelOpen(false)
      await noteQ.refetch()
      await eventsQ.refetch()
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const onRegistrarEvento = async ({
    reason,
    confirmation,
  }: {
    reason: string
    confirmation: 'CIENTE'
  }) => {
    const chave = note?.chaveAcesso
    if (!chave) {
      toast.error('Nota sem chave de acesso.')
      return
    }
    let payload: Record<string, unknown> = {}
    try {
      payload = JSON.parse(eventoPayload || '{}')
    } catch {
      toast.error('Payload JSON inválido.')
      return
    }
    payload.reason = reason
    payload.confirmation = confirmation
    try {
      await registrarEvento.mutateAsync({ chaveAcesso: chave, tipo: eventoTipo, payload })
      toast.success('Evento registrado/enviado')
      setEventOpen(false)
      await noteQ.refetch()
      await eventsQ.refetch()
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  return (
    <EmitterPageFrame
      clientId={clientId || String(note?.clientId ?? '')}
      active="notas"
      isLoading={noteQ.isLoading}
      skeleton={<ScreenSkeleton variant="detail" />}
    >
      <div className="mx-auto max-w-[1400px] space-y-6 px-6 py-6">
        <PageHeader
          eyebrow="Módulo NFS-e · Detalhe da nota"
          title={note ? `Nota ${note.dpsId || note.id}` : 'Detalhe da nota'}
          description="Dados principais, XML/PDF, timeline de eventos e ações sensíveis com confirmação forte."
          icon={<FileText className="h-5 w-5" />}
          actions={
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  void noteQ.refetch()
                  void eventsQ.refetch()
                }}
              >
                <RefreshCw className="mr-2 h-4 w-4" />
                Atualizar
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void onVerificar()}
                disabled={verificar.isPending || !note?.chaveAcesso}
              >
                Consultar status
              </Button>
              <Button variant="secondary" size="sm" onClick={() => void baixar('xml')}>
                <Download className="mr-2 h-4 w-4" />
                XML
              </Button>
              <Button variant="secondary" size="sm" onClick={() => void baixar('pdf')}>
                <Download className="mr-2 h-4 w-4" />
                PDF
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setEventOpen(true)}
                disabled={!note?.chaveAcesso}
              >
                Registrar evento
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={() => setCancelOpen(true)}
                disabled={!note?.chaveAcesso}
              >
                <ShieldAlert className="mr-2 h-4 w-4" />
                Cancelar
              </Button>
            </div>
          }
        />

        {noteQ.error ? (
          <Alert variant="danger" title="Erro ao carregar nota">
            {errorMessage(noteQ.error)}
          </Alert>
        ) : null}
        {!noteQ.isLoading && !note ? (
          <Alert variant="warning" title="Nota não encontrada">
            Verifique o ID da nota.
          </Alert>
        ) : null}

        {note ? (
          <>
            <div className="grid gap-3 md:grid-cols-4">
              <StatCard
                label="Situação"
                value={String(note.situacao ?? '—')}
                tone={
                  String(note.situacao) === 'emitida'
                    ? 'success'
                    : String(note.situacao) === 'rejeitada'
                      ? 'danger'
                      : 'warning'
                }
              />
              <StatCard
                label="Competência"
                value={String(note.competencia ?? note.dCompet ?? '—')}
                tone="teal"
              />
              <StatCard label="Protocolo" value={String(note.protocolo ?? '—')} tone="teal" />
              <StatCard label="Eventos" value={String(events.length)} tone="teal" />
            </div>

            <Alert variant="warning" title="NT 010 / regras de evento">
              Cancelamento/substituição dependem de regras do ambiente, tipo de evento e contrato
              oficial. O sistema bloqueia quando faltar contrato/dados; confirme antes de enviar.
              DANFSe deve ser obtido por API oficial quando disponível.
            </Alert>

            <div className="grid gap-4 lg:grid-cols-2">
              <section className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-surface)] p-4">
                <SectionTitle title="Dados principais" />
                <dl className="mt-3 grid gap-2 text-sm">
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">ID</dt>
                    <dd className="font-mono text-xs">{note.id}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">DPS</dt>
                    <dd className="font-mono text-xs">{note.dpsId}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">Chave</dt>
                    <dd className="font-mono text-xs break-all">{note.chaveAcesso ?? '—'}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">Situação</dt>
                    <dd>
                      <NfseStateBadge status={note.situacao} />
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">Emissão</dt>
                    <dd>{note.dhEmi ? new Date(note.dhEmi).toLocaleString('pt-BR') : '—'}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">Última verificação</dt>
                    <dd>
                      {note.ultimaVerificacao
                        ? new Date(note.ultimaVerificacao).toLocaleString('pt-BR')
                        : '—'}
                    </dd>
                  </div>
                </dl>
              </section>

              <section className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-surface)] p-4">
                <SectionTitle
                  title="Documentos"
                  hint="XML canônico e DANFSe/artefatos vinculados."
                />
                <div className="mt-3 space-y-2">
                  {(note.documents ?? []).length ? (
                    (note.documents ?? []).map((d: any) => (
                      <div
                        key={d.id ?? `${d.kind}-${d.relativePath}`}
                        className="flex items-center justify-between rounded-[var(--pv-radius-sm)] border border-[var(--pv-border)] bg-[var(--pv-surface-2)] px-3 py-2 text-sm"
                      >
                        <div>
                          <div className="font-medium">{String(d.kind).toUpperCase()}</div>
                          <div className="text-xs text-[var(--pv-text-muted)]">
                            {d.relativePath}
                          </div>
                        </div>
                        <Badge variant={d.canonicalized ? 'success' : 'teal'}>
                          {d.canonicalized ? 'Canônico' : 'Arquivo'}
                        </Badge>
                      </div>
                    ))
                  ) : (
                    <div className="text-sm text-[var(--pv-text-muted)]">
                      Nenhum documento vinculado.
                    </div>
                  )}
                </div>
              </section>
            </div>

            <section className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-surface)]">
              <div className="border-b border-[var(--pv-border)] px-4 py-3">
                <SectionTitle title="Timeline de eventos" />
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-[var(--pv-surface-2)] text-left text-xs uppercase tracking-wide text-[var(--pv-text-muted)]">
                    <tr>
                      <th className="px-4 py-3">Quando</th>
                      <th className="px-4 py-3">Tipo</th>
                      <th className="px-4 py-3">Seq</th>
                      <th className="px-4 py-3">Payload</th>
                    </tr>
                  </thead>
                  <tbody>
                    {events.map((ev: any) => (
                      <tr
                        key={ev.id ?? `${ev.tipo}-${ev.seq}-${ev.createdAt}`}
                        className="border-t border-[var(--pv-border)] align-top"
                      >
                        <td className="px-4 py-3 text-xs text-[var(--pv-text-muted)]">
                          {ev.createdAt ? new Date(ev.createdAt).toLocaleString('pt-BR') : '—'}
                        </td>
                        <td className="px-4 py-3">
                          <Badge variant="teal">{String(ev.tipo)}</Badge>
                        </td>
                        <td className="px-4 py-3">{String(ev.seq ?? '—')}</td>
                        <td className="px-4 py-3 text-xs text-[var(--pv-text-muted)] font-mono break-all">
                          {ev.payloadJson ? JSON.stringify(ev.payloadJson).slice(0, 180) : '—'}
                        </td>
                      </tr>
                    ))}
                    {events.length === 0 ? (
                      <tr>
                        <td
                          colSpan={4}
                          className="px-4 py-8 text-center text-[var(--pv-text-muted)]"
                        >
                          Nenhum evento registrado.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        ) : null}

        <StrongConfirmDialog
          open={cancelOpen}
          onOpenChange={setCancelOpen}
          title="Cancelar NFS-e"
          description={
            <>
              Confirme o cancelamento da nota <strong>{note?.chaveAcesso ?? noteId}</strong>. Esta
              ação é sensível e depende de aceitação do ambiente.
            </>
          }
          confirmLabel="Enviar cancelamento"
          busy={cancelar.isPending}
          onConfirm={onCancelar}
        >
          <Field label="Código do motivo">
            <Input value={cancelMotivo} onChange={(e) => setCancelMotivo(e.target.value)} />
          </Field>
        </StrongConfirmDialog>

        <StrongConfirmDialog
          open={eventOpen}
          onOpenChange={setEventOpen}
          title="Registrar evento NFSe"
          description="Envie um evento fiscal. O payload será enviado ao handler; em produção, contrato oficial deve estar validado."
          confirmLabel="Enviar evento"
          busy={registrarEvento.isPending}
          onConfirm={onRegistrarEvento}
        >
          <Field label="Tipo de evento">
            <Select
              value={eventoTipo}
              onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setEventoTipo(e.target.value)}
            >
              <option value="101101">101101 - Cancelamento</option>
              <option value="105102">105102 - Substituição</option>
              <option value="101103">101103 - Carta de correção (se aplicável)</option>
            </Select>
          </Field>
          <Field label="Payload JSON">
            <Textarea
              rows={6}
              className="font-mono text-xs"
              value={eventoPayload}
              onChange={(e) => setEventoPayload(e.target.value)}
            />
          </Field>
        </StrongConfirmDialog>
      </div>
    </EmitterPageFrame>
  )
}
