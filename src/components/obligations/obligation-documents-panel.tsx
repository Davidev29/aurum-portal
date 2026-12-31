'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  CheckCircle2,
  Eye,
  FileCheck2,
  FileText,
  Pencil,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react'
import { isCompetence } from '@shared/obligation-delivery'
import { errorMessage } from '@/lib/api'
import {
  ATTENTION_ACTIONS,
  ATTENTION_LABELS,
  FILES_UI_STRINGS,
  MANDATE_UI_STRINGS,
  autoProtocolLabel,
  filesApi,
  formatCompetenceBr,
  friendlyFileError,
  mandateStateLabel,
  mandateUiState,
  parseCompetenceBr,
  validateConsentAt,
  validateMandateId,
  type AttentionAction,
} from '@/lib/files-api'
import {
  useAutoProtocol,
  useDeactivateMandate,
  useDeliveryReconcileStatus,
  useMandate,
  useObligationDocuments,
  useProtocol,
  useProtocolBatch,
  useReconcileDeliveries,
  useSaveMandate,
  useSetAutoProtocol,
} from '@/lib/obligation-documents-queries'
import { useSettings } from '@/lib/queries'
import { deliveryCompetenceOf } from '@shared/obligation-delivery'
import { evidenceCountLabel } from '@shared/recognition-evidence'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { Switch } from '@/components/ui/switch'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { DocumentReviewDialog } from './document-review-dialog'
import { ProtocolViewerDialog } from './protocol-viewer-dialog'
import { ProtocolConflictDialog } from './protocol-conflict-dialog'
import { TemplateDialog } from '@/components/files/template-dialog'
import type { DeliveryReconcileReason, DocumentPanelItem, ProtocolDecision } from '@shared/types'

export interface ObligationDocumentsPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  clientId: string
  obligationId: string
  competence: string
  clientName: string
  obligationLabel: string
  dueStatusLabel?: string
}

/** Motivos da reconciliação em linguagem do operador. */
const RECONCILE_REASON_LABELS: Record<DeliveryReconcileReason, string> = {
  'missing-delivery': 'Baixa ausente no calendário',
  'delivery-link-mismatch': 'Vínculo da baixa divergente',
  'missing-protocol-record': 'Registro de protocolo ausente',
  'protocol-record-incomplete': 'Registro de protocolo incompleto',
  'legacy-delivery-month': 'Baixa antiga em mês divergente',
  'obligation-missing': 'Obrigação inexistente',
  'link-missing': 'Vínculo inativo ou ausente',
  'due-before-link': 'Vencimento anterior ao início do vínculo',
  'competence-unresolved': 'Competência sem ocorrência no mês de entrega',
}

/** Painel D20 — "Prontos para protocolar" × "Atenção necessária". */
export function ObligationDocumentsPanel({
  open,
  onOpenChange,
  clientId,
  obligationId,
  competence,
  clientName,
  obligationLabel,
  dueStatusLabel,
}: ObligationDocumentsPanelProps) {
  const input = React.useMemo(
    () => ({ clientId, obligationId, competence }),
    [clientId, obligationId, competence],
  )
  const { data, isLoading, isFetching } = useObligationDocuments(input, open)
  const protocol = useProtocol()
  const batch = useProtocolBatch()
  const reconcileStatus = useDeliveryReconcileStatus(open)
  const reconcile = useReconcileDeliveries()
  const reconcileReport = reconcile.data ?? reconcileStatus.data ?? null
  const { data: settings } = useSettings()
  const pair = React.useMemo(() => ({ clientId, obligationId }), [clientId, obligationId])
  const mandateQuery = useMandate(pair, open)
  const autoQuery = useAutoProtocol(pair, open)
  const saveMandate = useSaveMandate()
  const deactivateMandate = useDeactivateMandate()
  const setAutoProtocol = useSetAutoProtocol()
  const globalAutoProtocol = settings?.autoProtocolEnabledDefault ?? true

  const [reviewItem, setReviewItem] = React.useState<DocumentPanelItem | null>(null)
  const [protocolViewer, setProtocolViewer] = React.useState<DocumentPanelItem | null>(null)
  const [conflictItem, setConflictItem] = React.useState<DocumentPanelItem | null>(null)
  const [templateOpen, setTemplateOpen] = React.useState(false)
  const [batchOpen, setBatchOpen] = React.useState(false)
  const [competenceTarget, setCompetenceTarget] = React.useState<DocumentPanelItem | null>(null)
  const [competenceValue, setCompetenceValue] = React.useState('')
  const [protocolTarget, setProtocolTarget] = React.useState<DocumentPanelItem | null>(null)
  const [protocolValue, setProtocolValue] = React.useState('')
  const [reasonItem, setReasonItem] = React.useState<DocumentPanelItem | null>(null)
  const [failures, setFailures] = React.useState<Array<{ fileId: string; errorCode: string }>>([])
  const [mandateId, setMandateId] = React.useState('')
  const [finalidade, setFinalidade] = React.useState('')
  const [consentAt, setConsentAt] = React.useState('')

  const mandateState = mandateUiState(mandateQuery.data)
  const autoSetting = autoQuery.data

  React.useEffect(() => {
    if (!mandateQuery.data) {
      setMandateId('')
      setFinalidade('')
      setConsentAt('')
      return
    }
    setMandateId(mandateQuery.data.mandateId)
    setFinalidade(mandateQuery.data.finalidade ?? '')
    setConsentAt(mandateQuery.data.consentAt?.slice(0, 10) ?? '')
  }, [mandateQuery.data])

  const ready = data?.ready ?? []
  const attention = data?.attention ?? []
  const protocoled = data?.protocoled ?? []
  const conflictExisting =
    protocoled.find(
      (entry) =>
        conflictItem &&
        entry.competence === conflictItem.competence &&
        entry.protocolStatus === 'registered',
    ) ??
    protocoled.find((entry) => entry.protocolStatus === 'registered') ??
    protocoled[0] ??
    null

  const save = async () => {
    const idError = validateMandateId(mandateId)
    if (idError) {
      toast.error(idError)
      return
    }
    const dateError = validateConsentAt(consentAt)
    if (dateError) {
      toast.error(dateError)
      return
    }
    try {
      await saveMandate.mutateAsync({
        ...pair,
        mandateId: mandateId.trim(),
        finalidade: finalidade.trim() || null,
        consentAt: consentAt ? new Date(consentAt).toISOString() : null,
      })
      toast.success(`${MANDATE_UI_STRINGS.save}: mandato ativo para este par.`)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const deactivate = async () => {
    try {
      await deactivateMandate.mutateAsync(pair)
      toast.success('Mandato desativado. Novos documentos exigem conferência.')
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const toggleAutoProtocol = async (enabled: boolean) => {
    try {
      await setAutoProtocol.mutateAsync({ ...pair, enabled })
      toast.success(
        enabled
          ? 'Protocolar direto ativado para este par cliente/obligação.'
          : 'Conferência obrigatória ativada para este par.',
      )
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const doProtocol = async (
    item: DocumentPanelItem,
    decision: ProtocolDecision | 'register',
    targetFileId?: string,
  ) => {
    try {
      await protocol.mutateAsync({
        fileId: item.fileId,
        decision,
        ...(targetFileId ? { targetFileId } : {}),
      })
      toast.success(
        decision === 'register'
          ? 'Protocolo registrado em um clique. Desfazer disponível por 5 minutos.'
          : 'Decisão de protocolo registrada.',
      )
      setConflictItem(null)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const removeFromQueue = async (item: DocumentPanelItem) => {
    try {
      await filesApi().delete({ id: item.fileId })
      toast.success('Arquivo movido para quarentena — nada foi apagado do disco.', {
        duration: 5000,
        action: {
          label: FILES_UI_STRINGS.undoMove,
          onClick: () => {
            void filesApi()
              .restore({ id: item.fileId })
              .then(() => toast.success('Arquivo restaurado.'))
              .catch((error: unknown) => toast.error(errorMessage(error)))
          },
        },
      })
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const act = (action: AttentionAction, item: DocumentPanelItem) => {
    switch (action.key) {
      case 'parameterize':
        setTemplateOpen(true)
        break
      case 'chooseCompetence':
      case 'informCompetence':
        setCompetenceTarget(item)
        setCompetenceValue(formatCompetenceBr(item.competence))
        break
      case 'review':
        setReviewItem(item)
        break
      case 'discard':
      case 'removeQueue':
        void removeFromQueue(item)
        break
      case 'informProtocol':
        setProtocolTarget(item)
        setProtocolValue(item.protocolo ?? '')
        break
      case 'downloadWithoutProtocol':
        void doProtocol(item, 'keep')
        break
      case 'conflict':
        setConflictItem(item)
        break
      case 'merge':
        void doProtocol(item, 'complement')
        break
      case 'keepAsCopy':
        void doProtocol(item, 'keep')
        break
      case 'ignore':
        setConflictItem(null)
        break
      case 'viewReason':
        setReasonItem(item)
        break
    }
  }

  const confirmCompetence = async () => {
    if (!competenceTarget) return
    const typed = competenceValue.trim()
    const canonical = parseCompetenceBr(typed) ?? (isCompetence(typed) ? typed : null)
    if (!canonical) {
      toast.error('Informe a competência no formato MM.AAAA ou AAAA-MM.')
      return
    }
    try {
      await protocol.mutateAsync({
        fileId: competenceTarget.fileId,
        decision: 'register',
        competence: canonical,
      })
      setCompetenceTarget(null)
      toast.success(`Competência ${formatCompetenceBr(canonical)} registrada e protocolada.`)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const confirmProtocol = async () => {
    if (!protocolTarget || !protocolValue.trim()) return
    const typed = protocolValue.trim()
    if (typed.length < 6 || typed.length > 40 || (typed.match(/\d/g) ?? []).length < 4) {
      toast.error('Protocolo inválido — use o número oficial com ao menos 4 dígitos.')
      return
    }
    try {
      await protocol.mutateAsync({
        fileId: protocolTarget.fileId,
        decision: 'register',
        competence: protocolTarget.competence,
        protocolo: typed,
      })
      setProtocolTarget(null)
      setProtocolValue('')
      toast.success('Protocolo informado e registrado. Arquivo movido para a pasta canônica.')
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const confirmBatch = async () => {
    setFailures([])
    try {
      const result = await batch.mutateAsync({ fileIds: ready.map((item) => item.fileId) })
      if (result.failed.length > 0) {
        setFailures(result.failed)
        toast.error(`${result.failed.length} de ${ready.length} falharam — ver detalhes no painel.`)
      } else {
        toast.success(`${result.done} documento(s) protocolados.`)
      }
      setBatchOpen(false)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const runReconcile = async () => {
    try {
      const report = await reconcile.mutateAsync({ clientId, obligationId, limit: 200 })
      if (report.fixed > 0) {
        toast.success(`${report.fixed} inconsistência(s) de baixa corrigida(s) automaticamente.`)
      } else if (report.needsAttention > 0) {
        toast.warning(`${report.needsAttention} item(ns) precisam da sua atenção na conferência.`)
      } else {
        toast.success('Nenhuma inconsistência encontrada na baixa.')
      }
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          animate={false}
          className="!left-auto !top-0 !h-full !max-h-none !w-full !max-w-5xl !translate-x-0 !translate-y-0 !rounded-none !p-0"
        >
          <DialogHeader className="border-b border-[var(--pv-border)] p-5">
            <DialogTitle>Documentos da obrigação</DialogTitle>
            <DialogDescription>
              {clientName} · {obligationLabel} · competência {formatCompetenceBr(competence)} ·
              entrega {formatCompetenceBr(deliveryCompetenceOf(competence))}
              {dueStatusLabel ? ` · ${dueStatusLabel}` : ''}
            </DialogDescription>
            {data?.delivery ? (
              <p className="text-xs font-semibold text-[var(--pv-success)]">
                Baixa registrada em {new Date(data.delivery.completedAt).toLocaleString('pt-BR')}
                {data.delivery.dueDate
                  ? ` · vencimento ${data.delivery.dueDate.split('-').reverse().join('/')}`
                  : ''}
              </p>
            ) : (
              <p className="text-xs text-[var(--pv-faint)]">
                Sem baixa registrada para esta competência.
              </p>
            )}
            <p className="text-xs font-semibold text-[var(--pv-accent)]">
              {FILES_UI_STRINGS.onBehalf(clientName)}
            </p>
          </DialogHeader>

          <div className="pv-scroll min-h-0 flex-1 space-y-5 overflow-auto p-5">
            {isLoading && !data ? <ScreenSkeleton variant="list" /> : null}
            {isFetching && data ? (
              <p className="text-[11px] text-[var(--pv-faint)]" aria-live="polite">
                Atualizando documentos…
              </p>
            ) : null}

            {failures.length > 0 ? (
              <div
                role="alert"
                className="rounded-xl border border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)] p-4 text-sm"
              >
                <p className="font-bold text-[var(--pv-danger)]">
                  {failures.length} de {ready.length + failures.length} falharam — ver detalhes:
                </p>
                <ul className="mt-2 space-y-1 text-xs">
                  {failures.map((failure) => (
                    <li key={failure.fileId}>
                      <span className="font-mono">{failure.fileId}</span> · {failure.errorCode}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <section
              aria-label="Consistência da baixa"
              className="space-y-3 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/40 p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <RefreshCw
                  className={`h-4 w-4 text-[var(--pv-accent)] ${reconcile.isPending ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <h3 className="text-sm font-bold">Consistência da baixa</h3>
                {reconcileReport ? (
                  <Badge variant={reconcileReport.needsAttention > 0 ? 'warning' : 'success'}>
                    {reconcileReport.needsAttention > 0
                      ? `${reconcileReport.needsAttention} pendente(s)`
                      : 'Tudo consistente'}
                  </Badge>
                ) : null}
                <Button
                  size="sm"
                  variant="secondary"
                  className="ml-auto"
                  onClick={() => void runReconcile()}
                  disabled={reconcile.isPending}
                >
                  {reconcile.isPending ? 'Verificando…' : 'Verificar e corrigir'}
                </Button>
              </div>
              {reconcileReport ? (
                <p className="text-xs text-[var(--pv-faint)]">
                  Última verificação: {reconcileReport.checked} documento(s) ·{' '}
                  {reconcileReport.fixed} corrigido(s) · {reconcileReport.needsAttention}{' '}
                  pendente(s) · {new Date(reconcileReport.finishedAt).toLocaleString('pt-BR')}
                </p>
              ) : (
                <p className="text-xs text-[var(--pv-faint)]">
                  Nenhuma verificação executada nesta sessão.
                </p>
              )}
              {reconcileReport && reconcileReport.issues.length > 0 ? (
                <ul className="space-y-1 text-xs">
                  {reconcileReport.issues.slice(0, 5).map((issue, index) => (
                    <li
                      key={`${issue.fileId}-${issue.reason}-${index}`}
                      className={`rounded-lg border px-2.5 py-1.5 ${
                        issue.fixed
                          ? 'border-[var(--pv-success-border)] bg-[var(--pv-success-soft)]/40 text-[var(--pv-success)]'
                          : 'border-[var(--pv-warning-border)] bg-[var(--pv-warning-soft)]/40 text-[var(--pv-warning)]'
                      }`}
                    >
                      <span className="font-bold">
                        {issue.fixed ? 'Corrigido' : 'Atenção'} ·{' '}
                        {RECONCILE_REASON_LABELS[issue.reason]}
                      </span>
                      {issue.dueDate
                        ? ` · venc. ${issue.dueDate.split('-').reverse().join('/')}`
                        : ''}
                      <span className="block text-[var(--pv-muted)]">{issue.detail}</span>
                    </li>
                  ))}
                  {reconcileReport.issues.length > 5 ? (
                    <li className="text-[var(--pv-faint)]">
                      + {reconcileReport.issues.length - 5} item(ns) no relatório completo.
                    </li>
                  ) : null}
                </ul>
              ) : null}
            </section>

            <section
              aria-label={MANDATE_UI_STRINGS.title}
              className="space-y-3 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/40 p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold">{MANDATE_UI_STRINGS.title}</h3>
                <Badge
                  variant={
                    mandateState === 'active'
                      ? 'success'
                      : mandateState === 'inactive'
                        ? 'danger'
                        : 'warning'
                  }
                >
                  {mandateStateLabel(mandateState)}
                </Badge>
              </div>
              {mandateState === 'missing' ? (
                <p role="status" className="text-sm text-[var(--pv-warning)]">
                  {MANDATE_UI_STRINGS.required}
                </p>
              ) : null}
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="space-y-1 text-sm font-semibold text-[var(--pv-muted)]">
                  {MANDATE_UI_STRINGS.mandateId}
                  <Input
                    value={mandateId}
                    maxLength={200}
                    onChange={(event) => setMandateId(event.target.value)}
                    aria-label={MANDATE_UI_STRINGS.mandateId}
                  />
                </label>
                <label className="space-y-1 text-sm font-semibold text-[var(--pv-muted)]">
                  {MANDATE_UI_STRINGS.finalidade}
                  <Input
                    value={finalidade}
                    maxLength={500}
                    onChange={(event) => setFinalidade(event.target.value)}
                    aria-label={MANDATE_UI_STRINGS.finalidade}
                  />
                </label>
                <label className="space-y-1 text-sm font-semibold text-[var(--pv-muted)]">
                  {MANDATE_UI_STRINGS.consentAt}
                  <Input
                    type="date"
                    value={consentAt}
                    onChange={(event) => setConsentAt(event.target.value)}
                    aria-label={MANDATE_UI_STRINGS.consentAt}
                  />
                </label>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  className="min-h-11"
                  onClick={() => void save()}
                  disabled={saveMandate.isPending}
                >
                  {MANDATE_UI_STRINGS.save}
                </Button>
                {mandateState !== 'missing' ? (
                  <Button
                    variant="secondary"
                    className="min-h-11"
                    onClick={() => void deactivate()}
                    disabled={deactivateMandate.isPending}
                  >
                    {MANDATE_UI_STRINGS.deactivate}
                  </Button>
                ) : null}
              </div>
              <p className="text-xs text-[var(--pv-faint)]">{MANDATE_UI_STRINGS.auditNote}</p>
              <div className="flex min-h-14 items-center justify-between gap-3 rounded-lg border border-[var(--pv-border)] px-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{MANDATE_UI_STRINGS.autoProtocol}</p>
                  <p className="text-xs text-[var(--pv-muted)]">
                    {autoSetting
                      ? autoSetting.enabled
                        ? 'Ativado para este par cliente/obligação.'
                        : 'Conferência obrigatória para este par.'
                      : `${MANDATE_UI_STRINGS.inherited} (${globalAutoProtocol ? 'ativado' : 'desativado'}).`}
                  </p>
                </div>
                <Switch
                  checked={autoSetting?.enabled ?? globalAutoProtocol}
                  onCheckedChange={(checked) => void toggleAutoProtocol(checked)}
                  aria-label={MANDATE_UI_STRINGS.autoProtocol}
                />
              </div>
            </section>

            <section aria-label="Prontos para protocolar" className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-[var(--pv-success)]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-[var(--pv-success)]">
                  {FILES_UI_STRINGS.readyTitle(ready.length)}
                </h3>
                {ready.length > 0 ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="ml-auto"
                    onClick={() => setBatchOpen(true)}
                  >
                    {FILES_UI_STRINGS.protocolAll(ready.length)}
                  </Button>
                ) : null}
              </div>
              {ready.length === 0 ? (
                <p className="rounded-xl border border-dashed border-[var(--pv-border-strong)] p-4 text-xs text-[var(--pv-muted)]">
                  Nenhum documento reconhecido com segurança para esta competência.
                </p>
              ) : (
                <ul className="grid gap-2 sm:grid-cols-2">
                  {ready.map((item) => (
                    <li
                      key={item.fileId}
                      className="space-y-3 rounded-xl border border-[var(--pv-success-border)] bg-[var(--pv-success-soft)]/40 p-3"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          role="img"
                          aria-label="Documento parametrizado com sucesso"
                          title="Parametrizado com sucesso — pronto para protocolar"
                          className="inline-block h-2.5 w-2.5 rounded-full bg-[var(--pv-success)]"
                        />
                        <FileText className="h-4 w-4 text-[var(--pv-success)]" aria-hidden="true" />
                        <span className="text-sm font-bold">
                          {item.documentType ?? 'Documento'}
                        </span>
                        <Badge variant="success">{item.confidence}%</Badge>
                        {item.evidence ? (
                          <Badge
                            variant={item.evidence.status === 'review' ? 'warning' : 'success'}
                          >
                            N{item.evidence.nivel} · {evidenceCountLabel(item.evidence)}
                          </Badge>
                        ) : (
                          <Badge variant="secondary">Sem evidência</Badge>
                        )}
                        {item.manualData ? (
                          <Badge variant="secondary">
                            <Pencil className="mr-1 h-3 w-3" aria-hidden="true" />
                            Manual
                          </Badge>
                        ) : null}
                        <Badge variant="secondary">{formatCompetenceBr(item.competence)}</Badge>
                        <Badge
                          variant={
                            (autoSetting?.enabled ?? globalAutoProtocol) ? 'success' : 'warning'
                          }
                        >
                          {autoProtocolLabel(autoSetting, globalAutoProtocol)}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          className="min-h-11"
                          onClick={() => void doProtocol(item, 'register')}
                        >
                          {FILES_UI_STRINGS.protocol}
                        </Button>
                        <Button
                          className="min-h-11"
                          variant="secondary"
                          onClick={() => setReviewItem(item)}
                        >
                          Conferir
                        </Button>
                        <Button
                          className="min-h-11"
                          variant="ghost"
                          onClick={() => setReviewItem(item)}
                        >
                          Ver PDF
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-label="Atenção necessária" className="space-y-3">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-5 w-5 text-[var(--pv-warning)]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-[var(--pv-warning)]">
                  {FILES_UI_STRINGS.attentionTitle(attention.length)}
                </h3>
              </div>
              {attention.length === 0 ? (
                <p className="rounded-xl border border-dashed border-[var(--pv-border-strong)] p-4 text-xs text-[var(--pv-muted)]">
                  Nenhum documento exige decisão humana.
                </p>
              ) : (
                <ul className="grid gap-2 sm:grid-cols-2">
                  {attention.map((item) => {
                    const reason = item.manualData
                      ? null
                      : (item.attentionReason ?? 'low-confidence')
                    const action = reason ? ATTENTION_ACTIONS[reason] : null
                    const isDuplicate = reason === 'duplicate' || reason === 'protocol-exists'
                    return (
                      <li
                        key={item.fileId}
                        className={`space-y-3 rounded-xl border p-3 ${isDuplicate ? 'border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)]/30' : 'border-[var(--pv-warning-border)] bg-[var(--pv-warning-soft)]/40'}`}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          {item.manualData ? (
                            <Badge variant="secondary">
                              <Pencil className="mr-1 h-3 w-3" aria-hidden="true" />
                              Classificação manual
                            </Badge>
                          ) : isDuplicate ? (
                            <button
                              type="button"
                              role="img"
                              aria-label="Duplicidade detectada — clique para ver opções"
                              title="Duplicidade: já enviado. Clique para Sobrescrever, Complementar ou Cancelar."
                              onClick={() => setConflictItem(item)}
                              className="inline-block h-2.5 w-2.5 rounded-full bg-[var(--pv-danger)] ring-2 ring-[var(--pv-danger-border)]"
                            />
                          ) : (
                            <span
                              role="img"
                              aria-label="Atenção necessária — confiança baixa ou dado faltante"
                              title="Atenção necessária"
                              className="inline-block h-2.5 w-2.5 rounded-full bg-[var(--pv-warning)]"
                            />
                          )}
                          {reason ? (
                            <Badge variant={isDuplicate ? 'danger' : 'warning'}>
                              {ATTENTION_LABELS[reason]}
                            </Badge>
                          ) : null}
                          <span className="text-xs text-[var(--pv-muted)]">
                            {item.documentType ?? 'Documento'}
                            {item.manualData ? '' : ` · ${item.confidence}%`}
                          </span>
                        </div>
                        {item.manualData ? (
                          <div className="space-y-0.5 text-[11px] text-[var(--pv-muted)]">
                            <p>Valor: {item.manualData.value || '—'}</p>
                            {item.manualData.barcode ? (
                              <p className="break-all">
                                Código de barras: {item.manualData.barcode}
                              </p>
                            ) : null}
                          </div>
                        ) : null}
                        <div className="flex flex-wrap gap-2">
                          {item.manualData ? (
                            <>
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => setReviewItem(item)}
                              >
                                Conferir
                              </Button>
                              <Button size="sm" onClick={() => void doProtocol(item, 'register')}>
                                {FILES_UI_STRINGS.protocol}
                              </Button>
                            </>
                          ) : action ? (
                            <Button size="sm" variant="secondary" onClick={() => act(action, item)}>
                              {action.label}
                            </Button>
                          ) : null}
                          {!item.manualData && action?.secondary ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                if (reason === 'protocol-missing') void doProtocol(item, 'keep')
                                else if (reason === 'duplicate') void doProtocol(item, 'keep')
                                else if (reason === 'low-confidence') void removeFromQueue(item)
                                else if (reason === 'protocol-exists') setConflictItem(item)
                                else if (reason === 'no-template' || reason === 'template-mismatch')
                                  setReviewItem(item)
                                else setReasonItem(item)
                              }}
                            >
                              {action.secondary}
                            </Button>
                          ) : null}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>

            <section aria-label="Documentos protocolados" className="space-y-3">
              <div className="flex items-center gap-2">
                <FileCheck2 className="h-5 w-5 text-[var(--pv-success)]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-[var(--pv-success)]">
                  Protocolados ({protocoled.length})
                </h3>
              </div>
              {protocoled.length === 0 ? (
                <p className="rounded-xl border border-dashed border-[var(--pv-border-strong)] p-4 text-xs text-[var(--pv-muted)]">
                  Nenhum protocolo ativo nesta competência.
                </p>
              ) : (
                <ul className="grid gap-2 sm:grid-cols-2">
                  {protocoled.map((item) => (
                    <li
                      key={item.fileId}
                      className="rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/40 p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <FileCheck2
                              className="h-4 w-4 text-[var(--pv-success)]"
                              aria-hidden="true"
                            />
                            <span className="text-sm font-bold">
                              {item.documentType ?? 'Documento protocolado'}
                            </span>
                            <Badge variant="success">
                              {item.protocolStatus === 'complemented'
                                ? 'Complementar'
                                : 'Principal'}
                            </Badge>
                            <Badge variant="secondary">{formatCompetenceBr(item.competence)}</Badge>
                          </div>
                          <p
                            className="truncate text-xs font-medium text-[var(--pv-muted)]"
                            title={item.fileName}
                          >
                            {item.fileName}
                          </p>
                          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--pv-faint)]">
                            <span className="font-mono">
                              Protocolo {item.protocolo || 'não informado'}
                            </span>
                            <span className="font-mono">
                              Rastreio {item.traceCode ?? 'não registrado'}
                            </span>
                            <span>
                              {item.protocoledAt
                                ? new Date(item.protocoledAt).toLocaleString('pt-BR', {
                                    dateStyle: 'short',
                                    timeStyle: 'short',
                                  })
                                : 'Data não registrada'}
                            </span>
                          </p>
                        </div>
                        <Button
                          size="icon-sm"
                          variant="secondary"
                          className="shrink-0"
                          onClick={() => setProtocolViewer(item)}
                          aria-label={`Visualizar protocolo ${item.protocolo ?? ''}`.trim()}
                          title="Visualizar protocolo"
                        >
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </DialogContent>
      </Dialog>

      <ProtocolViewerDialog
        open={protocolViewer !== null}
        onOpenChange={(open) => !open && setProtocolViewer(null)}
        item={protocolViewer}
        clientName={clientName}
        obligationLabel={obligationLabel}
      />
      <DocumentReviewDialog
        open={reviewItem !== null}
        onOpenChange={(open) => !open && setReviewItem(null)}
        item={reviewItem}
        clientName={clientName}
        onSaved={() => setReviewItem(null)}
      />
      <ProtocolConflictDialog
        open={conflictItem !== null}
        onOpenChange={(open) => !open && setConflictItem(null)}
        item={conflictItem}
        existing={conflictExisting}
        busy={protocol.isPending}
        clientName={clientName}
        obligationLabel={obligationLabel}
        onDecide={(decision) =>
          conflictItem &&
          void doProtocol(
            conflictItem,
            decision,
            decision === 'replace' || decision === 'complement'
              ? (conflictExisting?.fileId ??
                  protocoled.find((entry) => entry.protocolStatus === 'registered')?.fileId)
              : undefined,
          )
        }
      />
      <TemplateDialog
        open={templateOpen}
        onOpenChange={setTemplateOpen}
        onSaved={() => {
          setTemplateOpen(false)
          toast.info('Modelo salvo — reaplique o documento para reavaliar o reconhecimento.')
        }}
      />

      <Dialog open={batchOpen} onOpenChange={setBatchOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{FILES_UI_STRINGS.protocolAll(ready.length)}</DialogTitle>
            <DialogDescription>
              Lote explícito: nenhum protocolo é registrado sem esta confirmação.
            </DialogDescription>
          </DialogHeader>
          <ul className="pv-scroll max-h-64 space-y-1 rounded-lg border border-[var(--pv-border)] p-3 text-sm">
            {ready.map((item) => (
              <li key={item.fileId} className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-[var(--pv-success)]" aria-hidden="true" />
                <span className="truncate">
                  {item.documentType ?? 'Documento'} · {formatCompetenceBr(item.competence)}
                </span>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setBatchOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={() => void confirmBatch()} disabled={batch.isPending}>
              {batch.isPending ? 'Protocolando…' : FILES_UI_STRINGS.confirmMove}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={competenceTarget !== null}
        onOpenChange={(open) => !open && setCompetenceTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Escolher competência</DialogTitle>
            <DialogDescription>{FILES_UI_STRINGS.ambiguousCompetence}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap gap-2">
            {[competence, formatCompetenceBr(competence)].map((option, index) => (
              <Button
                key={`${option}-${index}`}
                size="sm"
                variant={competenceValue === option ? 'default' : 'secondary'}
                onClick={() => setCompetenceValue(option)}
              >
                {option}
              </Button>
            ))}
          </div>
          <Input
            value={competenceValue}
            onChange={(event) => setCompetenceValue(event.target.value)}
            placeholder="MM.AAAA"
            aria-label="Competência escolhida"
          />
          <DialogFooter>
            <Button variant="secondary" onClick={() => setCompetenceTarget(null)}>
              Cancelar
            </Button>
            <Button onClick={() => void confirmCompetence()}>Confirmar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={protocolTarget !== null}
        onOpenChange={(open) => !open && setProtocolTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Informar protocolo</DialogTitle>
            <DialogDescription>
              Registre o protocolo oficial antes de dar baixa na obrigação.
            </DialogDescription>
          </DialogHeader>
          <Input
            value={protocolValue}
            onChange={(event) => setProtocolValue(event.target.value)}
            placeholder="Número do protocolo"
            aria-label="Número do protocolo"
          />
          <DialogFooter>
            <Button variant="secondary" onClick={() => setProtocolTarget(null)}>
              Cancelar
            </Button>
            <Button onClick={() => void confirmProtocol()} disabled={!protocolValue.trim()}>
              Registrar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={reasonItem !== null} onOpenChange={(open) => !open && setReasonItem(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Motivo da atenção</DialogTitle>
            <DialogDescription>
              {reasonItem?.attentionReason
                ? ATTENTION_LABELS[reasonItem.attentionReason]
                : 'Motivo não informado'}
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-[var(--pv-muted)]">
            Nada é apagado do disco; o arquivo fica na origem até uma decisão explícita.
          </p>
          <DialogFooter>
            <Button onClick={() => setReasonItem(null)}>Entendi</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
