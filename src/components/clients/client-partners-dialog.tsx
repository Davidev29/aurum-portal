'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Link2, ShieldCheck, Trash2, UserRound } from 'lucide-react'
import type { Client } from '@shared/types'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useCertificates, useClientPartners, useInvalidate } from '@/lib/queries'
import { formatDate, formatDocumentMasked } from '@/lib/utils'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Checkbox } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { Alert } from '@/components/ui/alert'

/**
 * Modal da empresa (PJ) que concentra os sócios (PF). Um CPF vinculado aqui
 * sai da listagem principal de clientes: passa a existir só dentro da empresa.
 * Se já houver A1 de pessoa física no cofre, basta escolhê-lo; senão o operador
 * cadastra Nome + CPF e o vincula manualmente. Qualquer A1 futuro com esse
 * mesmo CPF será vinculado à empresa automaticamente.
 */
export function ClientPartnersDialog({
  open,
  onOpenChange,
  company,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  company: Client | null
}) {
  const invalidate = useInvalidate()
  const companyId = open && company?.type === 'PJ' ? company.id : undefined
  const { data: partners, isLoading } = useClientPartners(companyId)
  const { data: certificates } = useCertificates(
    open ? { documentType: 'CPF', includeHistory: true } : undefined,
  )
  const pfCertificates = (certificates ?? []).filter((item) => item.documentType === 'CPF')

  const [linking, setLinking] = React.useState(false)
  const [certificateId, setCertificateId] = React.useState('')
  const [name, setName] = React.useState('')
  const [document, setDocument] = React.useState('')
  const [consent, setConsent] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [removingId, setRemovingId] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!open) return
    setLinking(false)
    setCertificateId('')
    setName('')
    setDocument('')
    setConsent(false)
    setBusy(false)
    setRemovingId(null)
    setError(null)
  }, [open, companyId])

  const chooseCertificate = (id: string) => {
    setCertificateId(id)
    const certificate = pfCertificates.find((item) => item.id === id)
    if (certificate) {
      setName(certificate.holderName)
      setDocument(certificate.document ?? '')
    }
  }

  const submit = async () => {
    if (!company) return
    setBusy(true)
    setError(null)
    try {
      await aurumBitPortal().clients.addPartner({
        companyId: company.id,
        name: name.trim() || null,
        document: document.trim(),
        certificateId: certificateId || null,
        consent,
      })
      toast.success('Sócio vinculado à empresa. O CPF saiu da listagem principal.')
      await Promise.all([
        invalidate.clients(),
        invalidate.clientPartners(),
        invalidate.certificates(),
        invalidate.audit(),
      ])
      setLinking(false)
      setCertificateId('')
      setName('')
      setDocument('')
      setConsent(false)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    setRemovingId(id)
    setError(null)
    try {
      await aurumBitPortal().clients.removePartner(id)
      toast.success('Sócio desvinculado. O CPF voltou para a listagem principal.')
      await Promise.all([invalidate.clients(), invalidate.clientPartners(), invalidate.audit()])
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setRemovingId(null)
    }
  }

  const canSubmit =
    !busy &&
    consent &&
    document.replace(/\D+/g, '').length === 11 &&
    Boolean(name.trim() || certificateId)

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Sócios de {company?.name ?? 'empresa'}</DialogTitle>
          <DialogDescription>
            CPFs vinculados a este CNPJ ficam dentro da empresa e não aparecem na listagem principal
            de clientes. Um A1 futuro com o mesmo CPF é vinculado automaticamente a esta empresa.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {isLoading ? (
            <p className="py-6 text-center text-sm text-[var(--pv-muted)]">Carregando sócios…</p>
          ) : partners && partners.length > 0 ? (
            <div className="max-h-64 space-y-2 overflow-y-auto rounded-lg border border-[var(--pv-border)] p-2 pv-scroll">
              {partners.map((partner) => (
                <div
                  key={partner.id}
                  className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--pv-border)] p-3"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
                    <UserRound className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{partner.partnerName}</span>
                      <span className="font-mono text-xs text-[var(--pv-muted)]">
                        {formatDocumentMasked(partner.document)}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--pv-muted)]">
                      {partner.certificateLabel ? (
                        <Badge variant="success">
                          <ShieldCheck className="mr-1 h-3 w-3" /> {partner.certificateLabel}
                        </Badge>
                      ) : (
                        <span>
                          Sem A1 vinculado — o próximo importado com este CPF será associado.
                        </span>
                      )}
                      <span>Desde {formatDate(partner.createdAt)}</span>
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    title="Desvincular sócio"
                    aria-label={`Desvincular ${partner.partnerName}`}
                    disabled={busy || removingId === partner.id}
                    onClick={() => void remove(partner.id)}
                  >
                    <Trash2 className="h-4 w-4 text-[var(--pv-danger)]" />
                  </Button>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-[var(--pv-border)] p-6 text-center text-sm text-[var(--pv-muted)]">
              Nenhum sócio vinculado a esta empresa.
            </div>
          )}

          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--pv-border)] p-3.5 text-sm leading-relaxed transition-colors hover:border-brand-300 hover:bg-[var(--pv-accent-soft)] dark:hover:bg-[var(--pv-accent-soft)]">
            <Checkbox
              checked={linking}
              onCheckedChange={(checked) => setLinking(checked === true)}
              className="mt-0.5"
            />
            <span>
              <span className="font-medium">Vincular sócio</span>
              <span className="block text-xs text-[var(--pv-muted)]">
                Escolha um certificado A1 de pessoa física já instalado ou cadastre o nome e o CPF.
              </span>
            </span>
          </label>

          {linking ? (
            <div className="grid gap-4 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-4">
              <Field
                label="Certificado digital existente"
                hint="Quando o sócio já tem A1 no cofre, selecione-o: nome e CPF são preenchidos automaticamente."
              >
                <Select
                  value={certificateId}
                  onChange={(event) => chooseCertificate(event.target.value)}
                >
                  <option value="">Nenhum — cadastrar nome e CPF manualmente</option>
                  {pfCertificates.map((certificate) => (
                    <option key={certificate.id} value={certificate.id}>
                      {certificate.holderName} — {formatDocumentMasked(certificate.document ?? '')}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Nome do sócio" required>
                  <Input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="Nome completo"
                    readOnly={Boolean(certificateId)}
                    maxLength={200}
                  />
                </Field>
                <Field label="CPF" required>
                  <Input
                    value={document}
                    onChange={(event) => setDocument(event.target.value)}
                    placeholder="000.000.000-00"
                    inputMode="numeric"
                    readOnly={Boolean(certificateId)}
                    maxLength={14}
                  />
                </Field>
              </div>
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--pv-border)] p-3 text-xs leading-relaxed transition-colors hover:border-brand-300 hover:bg-[var(--pv-accent-soft)] dark:hover:bg-[var(--pv-accent-soft)]">
                <Checkbox
                  checked={consent}
                  onCheckedChange={(checked) => setConsent(checked === true)}
                  className="mt-0.5"
                />
                <span>
                  Confirmo que tenho autorização do titular para vincular este CPF como sócio da
                  empresa e usar o certificado digital em nome dela. O vínculo será auditado.
                </span>
              </label>
              {error ? (
                <Alert variant="danger" title="Não foi possível vincular">
                  {error}
                </Alert>
              ) : null}
            </div>
          ) : error ? (
            <Alert variant="danger" title="Não foi possível concluir">
              {error}
            </Alert>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            Fechar
          </Button>
          {linking ? (
            <Button onClick={() => void submit()} disabled={!canSubmit}>
              {busy ? (
                'Vinculando…'
              ) : (
                <span className="inline-flex items-center gap-1.5">
                  <Link2 className="h-4 w-4" /> Vincular sócio
                </span>
              )}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
