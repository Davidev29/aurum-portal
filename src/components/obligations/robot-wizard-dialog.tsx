'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Plus,
  ReceiptText,
  Save,
  ScanSearch,
  Trash2,
} from 'lucide-react'
import { anchorsSchema } from '@shared/contracts'
import { extractPaRevenue, parseRevenueBlocks } from '@shared/revenue-declaration'
import { errorCode, errorMessage, aurumBitPortal } from '@/lib/api'
import { friendlyFileError, templatesApi } from '@/lib/files-api'
import { useTemplateCreate, useTemplateUpdate, useTemplatesList } from '@/lib/files-queries'
import { useDepartments, useObligations, useObligationsInvalidate } from '@/lib/obligations-queries'
import { AnchorEditor } from '@/components/files/anchor-editor'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { anchorKey } from '@/lib/files/anchor-geometry'
import type {
  AnchorHit,
  DocumentAnchor,
  DocumentTemplate,
  DocumentTemplateSourcePreview,
} from '@shared/types'
import type { PdfPreviewData, PickedPdfFile } from '@shared/signature'
import {
  COMPETENCE_PRESETS,
  IDENTITY_MAX,
  WIZARD_ROLE_LABEL,
  confidenceOf,
  defaultAnchorType,
  extractionStrategyForRole,
  normalizeWizardAnchors,
  parseCompetenceWizard,
  roleAvailableInStep,
  roleForNewAnchor,
  roleOfAnchor,
  revenueCollectionIssues,
  validateWizard,
  variabilityOf,
  type CompetencePreset,
  type FinalizationTarget,
  type Variability,
  type WizardRole,
  type WizardStep,
} from '@/lib/robot-wizard'

const STEPS: Array<{ id: number; label: string; hint: string }> = [
  { id: 0, label: 'Identidade', hint: 'Até 3 campos que dizem QUE documento é este' },
  {
    id: 1,
    label: 'Cliente',
    hint: 'CNPJ obrigatório; razão social opcional para validar o cadastro',
  },
  { id: 2, label: 'Competência', hint: 'O campo que diz DE QUANDO é' },
  {
    id: 3,
    label: 'Faturamento',
    hint: 'Opcional: colete receitas de PGDAS, ECF e outros documentos contábeis',
  },
  { id: 4, label: 'Finalização', hint: 'Revise e conclua; valor e barras são opcionais' },
]

const STEP_ICONS = [ScanSearch, Building2, CalendarDays, ReceiptText, CheckCircle2] as const

export interface RobotWizardDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  template?: DocumentTemplate | null
  onSaved?: (template: DocumentTemplate) => void
}

interface RoleAssign {
  anchor: DocumentAnchor
  index: number
  role: WizardRole
  hit?: AnchorHit
}

/**
 * Wizard de parametrização do Robô em 5 etapas (Fase 3 · design-taste-frontend).
 * Papel via convenção type+prefixo · fixo/variável via confidence ·
 * obrigação em coluna própria (migração v17) · sem rebrand (tokens pv-*).
 */
export function RobotWizardDialog({
  open,
  onOpenChange,
  template,
  onSaved,
}: RobotWizardDialogProps) {
  const [step, setStep] = React.useState(0)
  const [visited, setVisited] = React.useState<ReadonlySet<number>>(new Set([0]))
  const [name, setName] = React.useState(template?.name ?? '')
  const [regime, setRegime] = React.useState(template?.regime ?? 'generic')
  const [obligationId, setObligationId] = React.useState(template?.obligationId ?? '')
  const [anchors, setAnchors] = React.useState<DocumentAnchor[]>(() =>
    normalizeWizardAnchors(template?.anchors ?? []),
  )
  const [stagingPath, setStagingPath] = React.useState('')
  const [sourceStagingPath, setSourceStagingPath] = React.useState('')
  const [sourceHash, setSourceHash] = React.useState('')
  const [sourceLoading, setSourceLoading] = React.useState(false)
  const [sourceError, setSourceError] = React.useState<string | null>(null)
  const [sourcePreviewLoadedFor, setSourcePreviewLoadedFor] = React.useState<string | null>(null)
  const [loadedPdfPreview, setLoadedPdfPreview] = React.useState<PdfPreviewData | null>(null)
  const [loadedPickedPdf, setLoadedPickedPdf] = React.useState<PickedPdfFile | null>(null)
  const [loadedImageUrl, setLoadedImageUrl] = React.useState<string | null>(null)
  const [loadedImageName, setLoadedImageName] = React.useState('')
  const [competencePreset, setCompetencePreset] = React.useState<CompetencePreset>('numeric')
  const [finalizationTarget, setFinalizationTarget] = React.useState<FinalizationTarget>('value')
  const finalizationTargetRef = React.useRef<FinalizationTarget>('value')
  finalizationTargetRef.current = finalizationTarget
  const [revenueEnabled, setRevenueEnabled] = React.useState(
    template?.revenueCollectionEnabled ?? false,
  )
  const [revenueSourceLabel, setRevenueSourceLabel] = React.useState(
    template?.revenueSourceLabel ?? '',
  )
  const [hits, setHits] = React.useState<AnchorHit[]>([])
  const [selectedKey, setSelectedKey] = React.useState<string | null>(null)
  const [draftId, setDraftId] = React.useState<string>('novo')
  const [saving, setSaving] = React.useState(false)
  const [quickOpen, setQuickOpen] = React.useState(false)

  const create = useTemplateCreate()
  const update = useTemplateUpdate()
  const invalidateObligations = useObligationsInvalidate()
  const { data: obligations } = useObligations({ active: 'active' })
  const { data: departments } = useDepartments()
  const { data: allTemplates } = useTemplatesList(undefined)

  // Ref espelha a etapa no pointer-up. A classificação acontece dentro do
  // commit do gesto, não em useEffect após navegação/render.
  const stepRef = React.useRef<WizardStep>(0)
  stepRef.current = step as WizardStep

  /** Moldes já vinculados a esta obrigação (layouts de outras prefeituras, por ex.). */
  const existingForObligation = React.useMemo(
    () =>
      (allTemplates ?? []).filter(
        (item) =>
          item.obligationId && item.obligationId === obligationId && item.id !== template?.id,
      ),
    [allTemplates, obligationId, template],
  )

  React.useEffect(() => {
    if (!open) return
    stepRef.current = 0
    setStep(0)
    setVisited(new Set([0]))
    setName(template?.name ?? '')
    setRegime(template?.regime ?? 'generic')
    setObligationId(template?.obligationId ?? '')
    setAnchors(normalizeWizardAnchors(template?.anchors ?? []))
    setSourceHash('')
    setStagingPath('')
    setSourceStagingPath('')
    setHits([])
    setSelectedKey(null)
    setSourceError(null)
    setLoadedPdfPreview(null)
    setLoadedPickedPdf(null)
    setLoadedImageUrl(null)
    setLoadedImageName('')
    setSourcePreviewLoadedFor(null)
    // Rascunho fresco a cada abertura: nada de marcações de outra sessão.
    setDraftId(`${template?.id ?? 'novo'}-${Date.now()}`)
    setCompetencePreset('numeric')
    const savedRoles = (template?.anchors ?? []).map((anchor) => roleOfAnchor(anchor))
    const firstOptionalTarget: FinalizationTarget = savedRoles.includes('value')
      ? 'barcode'
      : 'value'
    setFinalizationTarget(firstOptionalTarget)
    finalizationTargetRef.current = firstOptionalTarget
    setRevenueEnabled(template?.revenueCollectionEnabled ?? false)
    setRevenueSourceLabel(template?.revenueSourceLabel ?? '')
  }, [open, template])

  /** Restaura o documento visual salvo do molde; caminhos nunca vêm do renderer. */
  React.useEffect(() => {
    if (!open) {
      setSourcePreviewLoadedFor(null)
      return
    }
    if (!template?.hasVisualSource) {
      setSourceLoading(false)
      setSourcePreviewLoadedFor(template?.id ?? 'novo')
      return
    }
    let cancelled = false
    let pdfToken: string | null = null
    let imageUrl: string | null = null
    setSourceLoading(true)
    setSourceError(null)
    void templatesApi()
      .sourcePreview({ id: template.id })
      .then(async (source: DocumentTemplateSourcePreview) => {
        if (cancelled) return
        setStagingPath(source.stagingPath)
        if (source.kind === 'pdf') {
          pdfToken = source.picked.token
          const preview = await aurumBitPortal().pdf.loadPreview(source.picked.token)
          if (cancelled) {
            await aurumBitPortal()
              .pdf.release(source.picked.token)
              .catch(() => undefined)
            return
          }
          setLoadedPickedPdf(source.picked)
          setLoadedPdfPreview(preview)
          setSourceHash(source.picked.sha256)
        } else {
          imageUrl = URL.createObjectURL(new Blob([source.data], { type: source.mimeType }))
          if (cancelled) {
            URL.revokeObjectURL(imageUrl)
            return
          }
          setLoadedImageUrl(imageUrl)
          setLoadedImageName(source.fileName)
          setSourceHash(source.sourceHash)
        }
        setSourcePreviewLoadedFor(template.id)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setSourceError(friendlyFileError(error) || errorMessage(error))
        setSourcePreviewLoadedFor(template.id)
      })
      .finally(() => {
        if (!cancelled) setSourceLoading(false)
      })
    return () => {
      cancelled = true
      if (pdfToken)
        void aurumBitPortal()
          .pdf.release(pdfToken)
          .catch(() => undefined)
      if (imageUrl) URL.revokeObjectURL(imageUrl)
    }
  }, [open, template])

  /* A prévia viva vem do AnchorEditor via onExtractPreview: 1 extração, sem duplicar. */

  const roles: RoleAssign[] = React.useMemo(
    () =>
      anchors.map((anchor, index) => ({
        anchor,
        index,
        role: roleOfAnchor(anchor),
        hit: hits.find((hit) => hit.fieldName === anchor.fieldName),
      })),
    [anchors, hits],
  )

  const byRole = React.useCallback(
    (role: WizardRole) => roles.filter((item) => item.role === role),
    [roles],
  )
  const legacyMarks = React.useMemo(
    () => roles.filter((item) => item.role === 'unassigned'),
    [roles],
  )

  const validation = React.useMemo(() => validateWizard(anchors), [anchors])
  const revenueIssues = React.useMemo(
    () => revenueCollectionIssues(revenueEnabled, byRole('revenue').length),
    [revenueEnabled, byRole],
  )
  const stepIssues =
    [validation.step1, validation.step2, validation.step3, revenueIssues, validation.step4][step] ??
    []
  const canAdvance = stepIssues.length === 0

  /* Bloqueio por etapa: marcações de outras etapas ficam visíveis, sem interação. */
  const lockedKeys = React.useMemo(() => {
    const activeStep = step as WizardStep
    return new Set(
      anchors
        // Inclusive marcações antigas sem papel: nunca recebem interação no
        // canvas; legado é limpo explicitamente na primeira etapa.
        .filter((anchor) => !roleAvailableInStep(roleOfAnchor(anchor), activeStep))
        .map((anchor) => anchorKey(anchor)),
    )
  }, [anchors, step])

  const goTo = (next: number): void => {
    stepRef.current = next as WizardStep
    setStep(next)
    setSelectedKey(null)
    setVisited((current) => new Set(current).add(next))
  }

  const mutateAnchors = (next: DocumentAnchor[]): void => {
    setAnchors(next.slice(0, 200))
  }

  /** Marca selecionada no canvas (chave estável página:campo). */
  const selected = React.useMemo(
    () => anchors.find((anchor) => anchorKey(anchor) === selectedKey) ?? null,
    [anchors, selectedKey],
  )
  const selectedHit = React.useMemo(
    () => (selected ? hits.find((hit) => hit.fieldName === selected.fieldName) : undefined),
    [selected, hits],
  )

  /** Aplica o papel sem alterar nome/geom. Papel é sempre o discriminador. */
  const applyRole = (
    anchor: DocumentAnchor,
    role: Exclude<WizardRole, 'unassigned'>,
  ): DocumentAnchor => ({
    ...anchor,
    type: defaultAnchorType(role),
    strategy: extractionStrategyForRole(role),
    pattern: undefined,
    expectedFormat:
      role === 'cnpj'
        ? 'CNPJ'
        : role === 'clientName'
          ? 'Razão social'
          : role === 'competence'
            ? (COMPETENCE_PRESETS.find((preset) => preset.id === competencePreset)
                ?.expectedFormat ?? anchor.expectedFormat)
            : anchor.expectedFormat,
  })

  /**
   * É o único caminho de criação de campo. Decide com a etapa atual e os
   * anchors do próprio editor no mesmo pointer-up; não há corrida de effects.
   */
  const classifyNewAnchor = (
    candidate: DocumentAnchor,
    currentAnchors: readonly DocumentAnchor[],
  ): DocumentAnchor | null => {
    const counts = currentAnchors.reduce(
      (acc, anchor) => {
        const role = roleOfAnchor(anchor)
        if (role !== 'unassigned') acc[role] += 1
        return acc
      },
      { identity: 0, cnpj: 0, clientName: 0, competence: 0, value: 0, barcode: 0, revenue: 0 },
    )
    const role = roleForNewAnchor(stepRef.current, counts, finalizationTargetRef.current)
    if (!role) {
      const message =
        stepRef.current === 0
          ? `Identidade aceita até ${IDENTITY_MAX} campos. Avance para a próxima etapa.`
          : stepRef.current === 1
            ? 'CNPJ e razão social já estão marcados. Remova um se quiser substituí-lo.'
            : stepRef.current === 2
              ? 'A competência já está marcada. Remova-a se quiser marcar outra.'
              : stepRef.current === 3
                ? 'A etapa de faturamento não marca campos no documento. Avance para a finalização.'
                : finalizationTargetRef.current === 'value'
                  ? 'O valor já está marcado. Selecione “Barras” para marcar o código de barras.'
                  : 'O código de barras já está marcado. Selecione “Valor” para marcar o valor.'
      toast.info(message)
      return null
    }
    if (stepRef.current === 4 && role === 'value') {
      finalizationTargetRef.current = 'barcode'
      setFinalizationTarget('barcode')
    }
    return applyRole(candidate, role)
  }

  const setVariability = (index: number, variability: Variability): void => {
    mutateAnchors(
      anchors.map((anchor, current) =>
        current === index ? { ...anchor, confidence: confidenceOf(variability) } : anchor,
      ),
    )
  }

  const removeAnchor = (index: number): void => {
    const removed = anchors[index]
    if (removed) {
      if (anchorKey(removed) === selectedKey) setSelectedKey(null)
    }
    mutateAnchors(anchors.filter((_, current) => current !== index))
  }

  const applyCompetencePreset = (preset: CompetencePreset): void => {
    setCompetencePreset(preset)
    const found = COMPETENCE_PRESETS.find((item) => item.id === preset)
    if (!found) return
    mutateAnchors(
      anchors.map((anchor) =>
        roleOfAnchor(anchor) === 'competence'
          ? {
              ...anchor,
              strategy: 'region-text',
              pattern: undefined,
              expectedFormat: found.expectedFormat,
            }
          : anchor,
      ),
    )
  }

  const save = async (): Promise<void> => {
    setSaving(true)
    try {
      const parsed = anchorsSchema.safeParse(anchors)
      if (!parsed.success) {
        toast.error('Marque ao menos uma âncora válida antes de salvar.')
        return
      }
      const unassignedCount = parsed.data.filter(
        (anchor) => roleOfAnchor(anchor) === 'unassigned',
      ).length
      if (unassignedCount > 0) {
        toast.error(
          `${unassignedCount} marcação(ões) antiga(s) ainda sem etapa. Remova e marque novamente na etapa correta.`,
        )
        return
      }
      if (sourceLoading || (template?.hasVisualSource && sourcePreviewLoadedFor !== template.id)) {
        toast.info('Aguarde o carregamento do documento visual antes de salvar.')
        return
      }
      if (template?.hasVisualSource && sourceError && !sourceStagingPath) {
        toast.error('O documento visual salvo não abriu. Importe-o novamente antes de salvar.')
        return
      }
      const forSave = parsed.data
      const hash = sourceHash || template?.layoutSignature
      if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) {
        toast.error('Importe o documento modelo para calcular a assinatura de origem.')
        return
      }
      if (!template && !sourceStagingPath) {
        toast.error('Importe o documento visual-modelo antes de criar a parametrização.')
        return
      }
      if (template && !template.hasVisualSource && !sourceStagingPath) {
        toast.error(
          'Este molde ainda não tem documento visual. Importe-o para poder reabri-lo depois.',
        )
        return
      }
      if (!name.trim()) {
        toast.error('Dê um nome ao molde (ex.: DAS, DARF, GPS).')
        return
      }
      if (!obligationId) {
        toast.error('Vincule o molde a uma obrigação.')
        return
      }
      const issues = [
        ...validation.step1,
        ...validation.step2,
        ...validation.step3,
        ...validation.step4,
        ...revenueIssues,
      ]
      if (issues.length > 0) {
        toast.error(issues[0])
        return
      }
      const result = template
        ? await update.mutateAsync({
            id: template.id,
            name: name.trim(),
            regime,
            obligationId,
            anchors: forSave,
            revenueCollectionEnabled: revenueEnabled,
            revenueSourceLabel: revenueSourceLabel.trim() || undefined,
            ...(sourceStagingPath ? { sourceStagingPath } : {}),
          })
        : await create.mutateAsync({
            name: name.trim(),
            regime,
            obligationId,
            anchors: forSave,
            sourceHash: hash,
            revenueCollectionEnabled: revenueEnabled,
            revenueSourceLabel: revenueSourceLabel.trim() || undefined,
            ...(sourceStagingPath ? { sourceStagingPath } : {}),
          })
      toast.success(
        template ? `Molde atualizado (v${result.version}).` : `Guia ${result.name} parametrizada.`,
      )
      onSaved?.(result)
      onOpenChange(false)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  const StepIcon = STEP_ICONS[step] ?? ScanSearch
  const waitingForVisualSource = Boolean(
    template?.hasVisualSource && sourcePreviewLoadedFor !== template.id,
  )

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[94vh] max-w-6xl">
          <DialogHeader>
            <DialogTitle>
              {template ? `Editar molde — ${template.name}` : 'Parametrizar nova guia'}
              {template ? (
                <Badge variant="secondary" className="ml-2">
                  v{template.version}
                </Badge>
              ) : null}
            </DialogTitle>
            <DialogDescription>
              Marque no documento; os dados lidos aparecem à direita.
            </DialogDescription>
          </DialogHeader>

          {/* Stepper */}
          <nav
            aria-label="Etapas da parametrização"
            className="flex flex-wrap items-center gap-1.5"
          >
            {STEPS.map((item, index) => {
              const Icon = STEP_ICONS[index] ?? ScanSearch
              const active = index === step
              const issues =
                [validation.step1, validation.step2, validation.step3, validation.step4][index] ??
                []
              const stateOk = issues.length === 0
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => goTo(index)}
                  aria-current={active ? 'step' : undefined}
                  className={cn(
                    'flex min-h-11 items-center gap-2 rounded-xl border px-3 py-1.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-brand-600/30',
                    active
                      ? 'border-[var(--pv-accent-solid)] bg-[var(--pv-accent-soft)]'
                      : 'border-[var(--pv-border)] bg-[var(--pv-panel)] hover:border-[var(--pv-accent)]',
                  )}
                >
                  <span
                    className={cn(
                      'flex h-7 w-7 items-center justify-center rounded-full text-xs font-extrabold',
                      active
                        ? 'bg-[var(--pv-accent-solid)] text-[var(--pv-on-accent)]'
                        : stateOk && visited.has(index)
                          ? 'bg-[var(--pv-success-soft)] text-[var(--pv-success)]'
                          : 'bg-[var(--pv-panel-2)] text-[var(--pv-muted)]',
                    )}
                    aria-hidden="true"
                  >
                    {stateOk && visited.has(index) && !active ? (
                      <CheckCircle2 className="h-4 w-4" />
                    ) : (
                      <Icon className="h-4 w-4" />
                    )}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs font-extrabold leading-tight">
                      {index + 1}. {item.label}
                    </span>
                    <span className="hidden text-[10px] text-[var(--pv-muted)] sm:block">
                      {stateOk ? 'ok' : `${issues.length} pendência(s)`}
                    </span>
                  </span>
                </button>
              )
            })}
            <span
              className="ml-auto text-[11px] font-bold tabular-nums text-[var(--pv-muted)]"
              aria-live="polite"
            >
              Etapa {step + 1} de 4 · {anchors.length} campo(s)
            </span>
          </nav>
          <div
            className="h-1.5 overflow-hidden rounded-full bg-[var(--pv-panel-2)] motion-reduce:transition-none"
            role="progressbar"
            aria-valuenow={step + 1}
            aria-valuemin={1}
            aria-valuemax={4}
            aria-label="Progresso da parametrização"
          >
            <div
              className="h-full rounded-full bg-[var(--pv-accent-solid)] transition-[width]"
              style={{ width: `${((step + 1) / 4) * 100}%` }}
            />
          </div>

          {/* Identidade da guia */}
          <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
            <label className="grid gap-1 text-xs font-bold">
              Nome da guia
              <Input
                value={name}
                maxLength={120}
                name="robot-name"
                autoComplete="off"
                onChange={(event) => setName(event.target.value)}
                placeholder="Ex.: DAS, DARF, GPS, GARE"
                aria-label="Nome da guia"
              />
            </label>
            <label className="grid gap-1 text-xs font-bold">
              Regime
              <Input
                value={regime}
                maxLength={80}
                name="robot-regime"
                autoComplete="off"
                onChange={(event) => setRegime(event.target.value)}
                aria-label="Regime do molde"
              />
            </label>
          </div>

          <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_280px]">
            {/* Esquerda: marcação */}
            <div className="min-w-0">
              {sourceLoading || waitingForVisualSource ? (
                <div className="flex h-[440px] items-center justify-center gap-2 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] text-sm text-[var(--pv-muted)] lg:h-[540px]">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Carregando documento-modelo salvo…
                </div>
              ) : (
                <AnchorEditor
                  key={draftId}
                  draftId={draftId}
                  inspectorMode="hidden"
                  lockedAnchorKeys={lockedKeys}
                  allowOverlapSelection
                  initialAnchors={anchors}
                  preview={loadedPdfPreview}
                  picked={loadedPickedPdf}
                  imageUrl={loadedImageUrl}
                  imageName={loadedImageName || undefined}
                  stagingPath={stagingPath || undefined}
                  sourceHash={sourceHash || undefined}
                  onAnchorsChange={setAnchors}
                  onExtractPreview={(result) => setHits(result.values)}
                  onCreateAnchor={classifyNewAnchor}
                  onSelectionChange={(anchor) => setSelectedKey(anchor ? anchorKey(anchor) : null)}
                  onFilePrepared={(info) => {
                    setStagingPath(info.stagingPath)
                    setSourceStagingPath(info.stagingPath)
                    setSourceHash(info.sourceHash)
                    setSourceError(null)
                  }}
                />
              )}
              {sourceError ? (
                <p className="mt-2 text-xs text-[var(--pv-warning)]" role="status">
                  Não foi possível reabrir o visual salvo: {sourceError}. Importe o documento-modelo
                  novamente para atualizar a prévia.
                </p>
              ) : null}
            </div>

            {/* Direita: painel da etapa */}
            <div className="min-w-0 space-y-2">
              <div className="flex items-center gap-1.5 px-1">
                <StepIcon className="h-4 w-4 shrink-0 text-[var(--pv-accent)]" aria-hidden="true" />
                <p className="truncate text-xs font-extrabold">
                  Etapa {step + 1} — {STEPS[step]?.label}
                </p>
              </div>

              {/* Legenda do selecionado: nunca omitida */}
              {selected && roleOfAnchor(selected) !== 'unassigned' ? (
                <div
                  className="rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] p-2"
                  aria-live="polite"
                >
                  <p className="text-[10px] font-extrabold uppercase tracking-wide text-[var(--pv-muted)]">
                    Selecionado · {WIZARD_ROLE_LABEL[roleOfAnchor(selected)]}
                  </p>
                  <p className="mt-0.5 break-words text-xs font-semibold">
                    {selectedHit ? (
                      <>
                        “{selectedHit.value.slice(0, 80)}
                        {selectedHit.value.length > 80 ? '…' : ''}”
                      </>
                    ) : (
                      <span className="text-[var(--pv-muted)]">lendo…</span>
                    )}
                  </p>
                </div>
              ) : null}

              {step === 0 ? (
                <StepIdentity
                  roles={byRole('identity')}
                  legacyMarks={legacyMarks}
                  onVariability={setVariability}
                  onRemove={removeAnchor}
                  obligationId={obligationId}
                  onObligationChange={setObligationId}
                  obligations={obligations ?? []}
                  onQuickNew={() => setQuickOpen(true)}
                  existing={existingForObligation}
                />
              ) : null}
              {step === 1 ? (
                <StepCnpj
                  roles={byRole('cnpj')}
                  rolesClientName={byRole('clientName')}
                  onVariability={setVariability}
                  onRemove={removeAnchor}
                />
              ) : null}
              {step === 2 ? (
                <StepCompetence
                  roles={byRole('competence')}
                  onRemove={removeAnchor}
                  preset={competencePreset}
                  onPreset={applyCompetencePreset}
                />
              ) : null}
              {step === 3 ? (
                <StepRevenue
                  roles={byRole('revenue')}
                  enabled={revenueEnabled}
                  onEnabledChange={setRevenueEnabled}
                  sourceLabel={revenueSourceLabel}
                  onSourceLabelChange={setRevenueSourceLabel}
                  competenceValue={byRole('competence')[0]?.hit?.value ?? ''}
                  onRemove={removeAnchor}
                />
              ) : null}
              {step === 4 ? (
                <StepGuide
                  rolesIdentity={byRole('identity')}
                  rolesCnpj={byRole('cnpj')}
                  rolesClientName={byRole('clientName')}
                  rolesCompetence={byRole('competence')}
                  rolesValue={byRole('value')}
                  rolesBarcode={byRole('barcode')}
                  legacyCount={legacyMarks.length}
                  finalizationTarget={finalizationTarget}
                  onFinalizationTargetChange={(target) => {
                    finalizationTargetRef.current = target
                    setFinalizationTarget(target)
                  }}
                  onFixLegacy={() => goTo(0)}
                  onRemove={removeAnchor}
                />
              ) : null}

              {stepIssues.length > 0 ? (
                <ul
                  className="space-y-1 rounded-lg border border-[var(--pv-warning-border)] bg-[var(--pv-warning-soft)]/40 p-2 text-[11px] font-semibold text-[var(--pv-warning)]"
                  role="alert"
                >
                  {stepIssues.map((issue) => (
                    <li key={issue} className="flex items-start gap-1">
                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                      {issue}
                    </li>
                  ))}
                </ul>
              ) : null}

              {/* Navegação da etapa — avançar fica junto da escolha */}
              <div className="flex gap-1.5">
                {step > 0 ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="min-h-11 flex-1"
                    onClick={() => goTo(step - 1)}
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    Voltar
                  </Button>
                ) : null}
                {step < STEPS.length - 1 ? (
                  <Button
                    size="sm"
                    className="min-h-11 flex-1"
                    disabled={!canAdvance}
                    onClick={() => goTo(step + 1)}
                  >
                    Avançar
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    className="min-h-11 flex-1"
                    disabled={!canAdvance || saving}
                    onClick={() => void save()}
                  >
                    {saving ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Save className="h-4 w-4" />
                    )}
                    Concluir
                  </Button>
                )}
              </div>
            </div>
          </div>

          <DialogFooter>
            <span className="mr-auto text-[11px] text-[var(--pv-faint)]">
              {anchors.length} campo(s) · molde global, vale para todos os clientes
            </span>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <QuickObligationDialog
        open={quickOpen}
        onOpenChange={setQuickOpen}
        departments={departments ?? []}
        onCreated={(id) => {
          setObligationId(id)
          invalidateObligations.all()
          setQuickOpen(false)
        }}
      />
    </>
  )
}

/* Marcações de moldes antigos: sem etapa não podem ser reinterpretadas. */
function LegacyMarks({
  items,
  onRemove,
}: {
  items: RoleAssign[]
  onRemove: (index: number) => void
}) {
  if (items.length === 0) return null
  return (
    <section
      className="space-y-1.5 rounded-lg border border-[var(--pv-warning-border)] bg-[var(--pv-warning-soft)]/30 p-2"
      aria-label="Marcações antigas sem etapa"
    >
      <p className="text-[11px] font-bold text-[var(--pv-warning)]">
        {items.length} marcação(ões) antiga(s) sem etapa; remova e marque na etapa correta.
      </p>
      <ul className="space-y-1">
        {items.map((item) => (
          <li
            key={anchorKey(item.anchor)}
            className="flex items-center gap-1.5 rounded-md bg-[var(--pv-panel)] p-1.5"
          >
            <span className="min-w-0 flex-1 truncate text-[11px]">
              {item.hit?.value || item.anchor.fieldName}
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onRemove(item.index)}
              aria-label={`Remover marcação antiga ${item.anchor.fieldName}`}
              title="Remover para marcar novamente na etapa correta"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/* ---------------- Cartão de campo com prévia viva ---------------- */

function FieldCard({
  item,
  label,
  children,
  onRemove,
}: {
  item: RoleAssign
  /** Rótulo curto mostrado só depois que há leitura (ex.: "CNPJ", "Valor"). */
  label?: string
  children?: React.ReactNode
  onRemove: (index: number) => void
}) {
  return (
    <li className="space-y-1.5 rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] p-2">
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-bold">
          {label ?? item.anchor.fieldName}
        </span>
        <Badge
          variant={
            item.hit && item.hit.confidence >= 70 ? 'success' : item.hit ? 'warning' : 'secondary'
          }
        >
          {item.hit ? `${item.hit.confidence}%` : '—'}
        </Badge>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => onRemove(item.index)}
          aria-label={`Remover ${item.anchor.fieldName}`}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
      {item.hit ? (
        <p
          className={cn(
            'break-words rounded-md px-2 py-1 text-xs font-semibold',
            item.hit.value.trim()
              ? 'bg-[var(--pv-panel-2)]/60'
              : 'border border-[var(--pv-warning-border)] bg-[var(--pv-warning-soft)]/40 text-[var(--pv-warning)]',
          )}
          aria-live="polite"
        >
          {item.hit.value.trim()
            ? item.hit.value
            : 'Nenhum texto foi lido nesta região. Ajuste a caixa para incluir o texto do campo.'}
        </p>
      ) : null}
      {children}
    </li>
  )
}

function VariabilitySwitch({
  index,
  confidence,
  onChange,
}: {
  index: number
  confidence: DocumentAnchor['confidence']
  onChange: (index: number, variability: Variability) => void
}) {
  const current = variabilityOf(confidence)
  const options: Array<{ value: Variability; label: string }> = [
    { value: 'fixed', label: 'Fixo' },
    { value: 'variable', label: 'Variável' },
  ]
  return (
    <div className="flex items-center gap-1.5" role="group" aria-label="Campo fixo ou variável">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(index, option.value)}
          aria-pressed={current === option.value}
          className={cn(
            'flex min-h-11 flex-1 items-center justify-center rounded-lg border px-2 text-xs font-extrabold transition-colors focus-visible:ring-2 focus-visible:ring-brand-600/30 motion-reduce:transition-none',
            current === option.value
              ? option.value === 'fixed'
                ? 'border-[var(--pv-success-border)] bg-[var(--pv-success-soft)] text-[var(--pv-success)]'
                : 'border-[var(--pv-warning-border)] bg-[var(--pv-warning-soft)] text-[var(--pv-warning)]'
              : 'border-[var(--pv-border)] text-[var(--pv-muted)] hover:border-[var(--pv-border-strong)]',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

function VariableAlert() {
  return (
    <p
      className="flex items-start gap-1.5 rounded-lg border border-[var(--pv-warning-border)] bg-[var(--pv-warning-soft)]/50 px-2 py-1.5 text-[11px] font-semibold text-[var(--pv-warning)]"
      role="note"
    >
      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
      Variável: muda por documento. Sempre pede revisão.
    </p>
  )
}

/* ---------------- Etapa 1: identidade + obrigação ---------------- */

function StepIdentity({
  roles,
  legacyMarks,
  onVariability,
  onRemove,
  obligationId,
  onObligationChange,
  obligations,
  onQuickNew,
  existing,
}: {
  roles: RoleAssign[]
  legacyMarks: RoleAssign[]
  onVariability: (index: number, variability: Variability) => void
  onRemove: (index: number) => void
  obligationId: string
  onObligationChange: (id: string) => void
  obligations: Array<{ id: string; sigla: string; name: string }>
  onQuickNew: () => void
  existing: Array<{ id: string; name: string; version: number }>
}) {
  return (
    <div className="space-y-1.5">
      <div className="rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] p-2">
        <p className="mb-1 text-[10px] font-extrabold uppercase tracking-wide text-[var(--pv-muted)]">
          Obrigação
        </p>
        <span className="flex gap-1">
          <Select
            value={obligationId}
            onChange={(event) => onObligationChange(event.target.value)}
            aria-label="Obrigação vinculada ao molde"
            className="min-w-0 flex-1"
          >
            <option value="">Selecione…</option>
            {obligations.map((obligation) => (
              <option key={obligation.id} value={obligation.id}>
                {obligation.sigla} · {obligation.name}
              </option>
            ))}
          </Select>
          <Button
            size="sm"
            variant="secondary"
            onClick={onQuickNew}
            title="Criar nova obrigação"
            aria-label="Criar nova obrigação"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </Button>
        </span>
        {existing.length > 0 ? (
          <p className="mt-1.5 text-[10px] leading-snug text-[var(--pv-muted)]">
            <span className="font-extrabold text-[var(--pv-warning)]">
              {existing.length} molde(s) nesta obrigação:
            </span>{' '}
            {existing.map((item) => `${item.name} v${item.version}`).join(' · ')}
          </p>
        ) : null}
      </div>

      <ul className="space-y-1.5" aria-live="polite">
        {roles.map((item, position) => {
          const variable = variabilityOf(item.anchor.confidence) === 'variable'
          return (
            <FieldCard
              key={`${item.anchor.page}:${item.anchor.fieldName}`}
              item={item}
              label={`Identidade ${position + 1}`}
              onRemove={onRemove}
            >
              <VariabilitySwitch
                index={item.index}
                confidence={item.anchor.confidence}
                onChange={onVariability}
              />
              {variable ? <VariableAlert /> : null}
            </FieldCard>
          )
        })}
      </ul>

      <LegacyMarks items={legacyMarks} onRemove={onRemove} />
      {roles.length > 0 ? (
        <p
          className="text-right text-[10px] font-bold tabular-nums text-[var(--pv-muted)]"
          aria-live="polite"
        >
          {roles.length}/{IDENTITY_MAX}
        </p>
      ) : null}
    </div>
  )
}

/* ---------------- Etapa 2: CNPJ ---------------- */

function StepCnpj({
  roles,
  rolesClientName,
  onVariability,
  onRemove,
}: {
  roles: RoleAssign[]
  rolesClientName: RoleAssign[]
  onVariability: (index: number, variability: Variability) => void
  onRemove: (index: number) => void
}) {
  return (
    <div className="space-y-1.5">
      <ul className="space-y-1.5" aria-live="polite">
        {roles.map((item) => {
          return (
            <FieldCard
              key={`${item.anchor.page}:${item.anchor.fieldName}`}
              item={item}
              label="CNPJ"
              onRemove={onRemove}
            >
              <p className="rounded-md bg-[var(--pv-panel-2)]/60 px-2 py-1 text-[10px] text-[var(--pv-muted)]">
                Amostra do molde; o CNPJ é lido de cada documento na conferência.
              </p>
              <VariabilitySwitch
                index={item.index}
                confidence={item.anchor.confidence}
                onChange={onVariability}
              />
              <VariableAlert />
            </FieldCard>
          )
        })}
        {rolesClientName.map((item) => (
          <FieldCard
            key={`${item.anchor.page}:${item.anchor.fieldName}`}
            item={item}
            label="Razão social"
            onRemove={onRemove}
          >
            <VariabilitySwitch
              index={item.index}
              confidence={item.anchor.confidence}
              onChange={onVariability}
            />
            <VariableAlert />
          </FieldCard>
        ))}
      </ul>
      <div className="space-y-1 rounded-lg border border-dashed border-[var(--pv-border-strong)] p-3 text-center text-[11px] text-[var(--pv-muted)]">
        <p>
          {roles.length === 0
            ? 'Arraste a região obrigatória do CNPJ nesta etapa.'
            : 'CNPJ marcado. Você também pode marcar a razão social para uma validação adicional.'}
        </p>
        {rolesClientName.length === 0 ? (
          <p>Razão social opcional; se marcada, deve corresponder ao cadastro.</p>
        ) : null}
      </div>
    </div>
  )
}

/* ---------------- Etapa 3: competência ---------------- */

function StepCompetence({
  roles,
  onRemove,
  preset,
  onPreset,
}: {
  roles: RoleAssign[]
  onRemove: (index: number) => void
  preset: CompetencePreset
  onPreset: (preset: CompetencePreset) => void
}) {
  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-3 gap-1" role="group" aria-label="Formato da competência">
        {COMPETENCE_PRESETS.map((option) => (
          <button
            key={option.id}
            type="button"
            onClick={() => onPreset(option.id)}
            aria-pressed={preset === option.id}
            title={`Ex.: ${option.example}`}
            className={cn(
              'min-h-11 rounded-lg border px-1 py-1 text-center transition-colors focus-visible:ring-2 focus-visible:ring-brand-600/30 motion-reduce:transition-none',
              preset === option.id
                ? 'border-[var(--pv-accent-solid)] bg-[var(--pv-accent-soft)]'
                : 'border-[var(--pv-border)] hover:border-[var(--pv-border-strong)]',
            )}
          >
            <span className="block text-[11px] font-extrabold">{option.label}</span>
          </button>
        ))}
      </div>

      <ul className="space-y-1.5" aria-live="polite">
        {roles.map((item) => {
          const parsed = item.hit ? parseCompetenceWizard(item.hit.value) : null
          return (
            <FieldCard
              key={`${item.anchor.page}:${item.anchor.fieldName}`}
              item={item}
              label="Competência"
              onRemove={onRemove}
            >
              {item.hit ? (
                <p
                  className={cn(
                    'flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-extrabold',
                    parsed
                      ? 'bg-[var(--pv-success-soft)] text-[var(--pv-success)]'
                      : 'bg-[var(--pv-warning-soft)] text-[var(--pv-warning)]',
                  )}
                  role="status"
                >
                  {parsed ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  {parsed ? `${parsed.slice(5)}.${parsed.slice(0, 4)}` : 'mês/ano?'}
                </p>
              ) : null}
            </FieldCard>
          )
        })}
      </ul>
      {roles.length === 0 ? (
        <p className="rounded-lg border border-dashed border-[var(--pv-border-strong)] p-3 text-center text-[11px] text-[var(--pv-muted)]">
          Arraste a região da competência nesta etapa.
        </p>
      ) : null}
    </div>
  )
}

/* ---------------- Etapa 4: finalização ---------------- */

function formatBrlCentavos(centavos: number): string {
  return (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

function StepRevenue({
  roles,
  enabled,
  onEnabledChange,
  sourceLabel,
  onSourceLabelChange,
  competenceValue,
  onRemove,
}: {
  roles: RoleAssign[]
  enabled: boolean
  onEnabledChange: (value: boolean) => void
  sourceLabel: string
  onSourceLabelChange: (value: string) => void
  competenceValue: string
  onRemove: (index: number) => void
}) {
  const competence = competenceValue ? parseCompetenceWizard(competenceValue) : null
  const parsed = React.useMemo(() => {
    const text = roles
      .map((role) => role.hit?.value ?? '')
      .filter((value) => value.trim())
      .join('\n')
    return text ? parseRevenueBlocks(text.split(/\r?\n/)) : null
  }, [roles])
  const lines = React.useMemo(
    () => roles.flatMap((role) => (role.hit?.value ?? '').split(/\r?\n/)),
    [roles],
  )
  // O mês da PA pode não estar no bloco de anteriores: usa RPA/Total/Receita.
  const paRevenue = React.useMemo(
    () => (competence ? extractPaRevenue(lines, competence) : null),
    [lines, competence],
  )
  const competenceMonth =
    competence && parsed
      ? (parsed.months.find((month) => month.competence === competence) ?? null)
      : null
  const competenceValueCentavos = competenceMonth?.valueCentavos ?? paRevenue?.valueCentavos ?? null
  return (
    <section className="space-y-3 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold">Coletar faturamento das declarações</p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--pv-muted)]">
            Marque no documento o bloco de faturamento inteiro ou mês a mês. Mercado interno e
            externo são somados; retificações atualizam a competência pela diferença.
          </p>
        </div>
        <Switch
          checked={enabled}
          onCheckedChange={onEnabledChange}
          aria-label="Coletar faturamento das declarações"
        />
      </div>

      <ul className="space-y-1">
        {roles.length === 0 ? (
          <li className="rounded-lg border border-dashed border-[var(--pv-border-strong)] p-2 text-[11px] text-[var(--pv-muted)]">
            Nenhum bloco marcado. Selecione no documento a tabela de receitas (ou cada mês).
          </li>
        ) : (
          roles.map((role) => (
            <li
              key={anchorKey(role.anchor)}
              className="flex items-start justify-between gap-2 rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/40 p-2"
            >
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-wide text-[var(--pv-muted)]">
                  {role.anchor.fieldName}
                </p>
                <p className="truncate text-xs" title={role.hit?.value}>
                  {role.hit?.value || 'lendo…'}
                </p>
              </div>
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={() => onRemove(role.index)}
                aria-label={`Remover ${role.anchor.fieldName}`}
                title="Remover bloco"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </li>
          ))
        )}
      </ul>

      <div className="rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/40 p-2">
        <p className="text-[10px] font-bold uppercase tracking-wide text-[var(--pv-muted)]">
          Faturamento da competência
        </p>
        <p className="mt-0.5 text-xs font-semibold">
          {competence
            ? `Competência ${competence.slice(5)}.${competence.slice(0, 4)}`
            : 'Marque a competência na etapa anterior'}
        </p>
        <p className="text-[11px] text-[var(--pv-muted)]">
          {competenceValueCentavos !== null
            ? `${formatBrlCentavos(competenceValueCentavos)}${competenceMonth ? '' : ' (valor do PA)'}`
            : competence
              ? 'Sem valor lido para esta competência no bloco.'
              : 'Sem competência lida.'}
        </p>
        {parsed && parsed.months.length > 1 ? (
          <p className="mt-0.5 text-[10px] text-[var(--pv-faint)]">
            {parsed.months.length} meses lidos · maior {parsed.maxMonth?.competence ?? '—'} · menor{' '}
            {parsed.minMonth?.competence ?? '—'}
          </p>
        ) : null}
      </div>

      {enabled ? (
        <label className="block space-y-1 text-[11px] font-semibold text-[var(--pv-muted)]">
          Rótulo da fonte (opcional)
          <Input
            value={sourceLabel}
            onChange={(event) => onSourceLabelChange(event.target.value)}
            placeholder="ex.: PGDAS-D, ECF, DEFIS…"
            maxLength={80}
            aria-label="Rótulo da fonte de faturamento"
          />
          <span className="block text-[10px] font-normal text-[var(--pv-faint)]">
            Livre: o sistema não fixa tipos de documento. Em branco, usa o nome do molde.
          </span>
        </label>
      ) : (
        <p className="text-[11px] text-[var(--pv-faint)]">
          Desligado: nenhum campo de faturamento é exigido deste molde.
        </p>
      )}
    </section>
  )
}

function StepGuide({
  rolesIdentity,
  rolesCnpj,
  rolesClientName,
  rolesCompetence,
  rolesValue,
  rolesBarcode,
  legacyCount,
  finalizationTarget,
  onFinalizationTargetChange,
  onFixLegacy,
  onRemove,
}: {
  rolesIdentity: RoleAssign[]
  rolesCnpj: RoleAssign[]
  rolesClientName: RoleAssign[]
  rolesBarcode: RoleAssign[]
  rolesCompetence: RoleAssign[]
  rolesValue: RoleAssign[]
  legacyCount: number
  finalizationTarget: FinalizationTarget
  onFinalizationTargetChange: (target: FinalizationTarget) => void
  onFixLegacy: () => void
  onRemove: (index: number) => void
}) {
  const competence = rolesCompetence[0]
  const parsed = competence?.hit ? parseCompetenceWizard(competence.hit.value) : null
  return (
    <div className="space-y-1.5">
      <ul className="space-y-1 rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] p-2 text-[11px]">
        <li className="flex items-center justify-between gap-2">
          <span className="font-bold text-[var(--pv-muted)]">Identidade</span>
          <Badge variant={rolesIdentity.length > 0 ? 'success' : 'secondary'}>
            {rolesIdentity.length > 0 ? `${rolesIdentity.length} campo(s)` : 'falta'}
          </Badge>
        </li>
        <li className="flex items-center justify-between gap-2">
          <span className="font-bold text-[var(--pv-muted)]">CNPJ</span>
          <Badge variant={rolesCnpj.length > 0 ? 'success' : 'secondary'}>
            {rolesCnpj[0]?.hit ? rolesCnpj[0].hit.value.slice(0, 18) : 'falta'}
          </Badge>
        </li>
        <li className="flex items-center justify-between gap-2">
          <span className="font-bold text-[var(--pv-muted)]">Razão social</span>
          <Badge variant={rolesClientName.length > 0 ? 'success' : 'secondary'}>
            {rolesClientName[0]?.hit?.value.slice(0, 28) ??
              (rolesClientName.length ? 'marcada' : 'opcional')}
          </Badge>
        </li>
        <li className="flex items-center justify-between gap-2">
          <span className="font-bold text-[var(--pv-muted)]">Competência</span>
          <Badge variant={parsed ? 'success' : 'secondary'}>
            {parsed ? `${parsed.slice(5)}.${parsed.slice(0, 4)}` : 'falta'}
          </Badge>
        </li>
      </ul>

      {legacyCount > 0 ? (
        <div className="flex items-center gap-2 rounded-lg border border-[var(--pv-warning-border)] bg-[var(--pv-warning-soft)]/30 p-2">
          <p className="min-w-0 flex-1 text-[11px] text-[var(--pv-warning)]">
            Há {legacyCount} marcação(ões) antiga(s) sem etapa. Revise antes de concluir.
          </p>
          <Button size="sm" variant="secondary" onClick={onFixLegacy}>
            Revisar
          </Button>
        </div>
      ) : null}

      <div className="space-y-1">
        <p className="text-[10px] font-bold text-[var(--pv-muted)]">
          Próximo campo opcional para marcar
        </p>
        <div
          className="grid grid-cols-2 gap-1"
          role="group"
          aria-label="Tipo do próximo campo opcional"
        >
          {(
            [
              ['value', 'Valor'],
              ['barcode', 'Código de barras'],
            ] as const
          ).map(([target, label]) => {
            const alreadySet = target === 'value' ? rolesValue.length > 0 : rolesBarcode.length > 0
            return (
              <button
                key={target}
                type="button"
                disabled={alreadySet}
                aria-pressed={finalizationTarget === target}
                onClick={() => onFinalizationTargetChange(target)}
                className={cn(
                  'min-h-11 rounded-lg border px-2 text-[11px] font-bold transition-colors focus-visible:ring-2 focus-visible:ring-brand-600/30 disabled:cursor-not-allowed disabled:opacity-50',
                  finalizationTarget === target
                    ? 'border-[var(--pv-accent-solid)] bg-[var(--pv-accent-soft)]'
                    : 'border-[var(--pv-border)] hover:border-[var(--pv-border-strong)]',
                )}
              >
                {label}
                {alreadySet ? ' · marcado' : ''}
              </button>
            )
          })}
        </div>
      </div>

      <p className="text-[10px] font-extrabold uppercase tracking-wide text-[var(--pv-muted)]">
        Valor <span className="font-medium normal-case">(opcional)</span>
      </p>
      <ul className="space-y-1.5" aria-live="polite">
        {rolesValue.map((item) => (
          <FieldCard
            key={`${item.anchor.page}:${item.anchor.fieldName}`}
            item={item}
            label="Valor"
            onRemove={onRemove}
          />
        ))}
      </ul>
      {rolesValue.length === 0 ? (
        <p className="rounded-lg border border-dashed border-[var(--pv-border-strong)] p-2 text-center text-[11px] text-[var(--pv-muted)]">
          Valor opcional — arraste a região no documento.
        </p>
      ) : null}

      <p className="text-[10px] font-extrabold uppercase tracking-wide text-[var(--pv-muted)]">
        Barras <span className="font-medium normal-case">(opcional)</span>
      </p>
      <ul className="space-y-1.5" aria-live="polite">
        {rolesBarcode.map((item) => (
          <FieldCard
            key={`${item.anchor.page}:${item.anchor.fieldName}`}
            item={item}
            label="Barras"
            onRemove={onRemove}
          />
        ))}
      </ul>
      {rolesBarcode.length === 0 ? (
        <p className="rounded-lg border border-dashed border-[var(--pv-border-strong)] p-2 text-center text-[11px] text-[var(--pv-muted)]">
          Código de barras opcional — arraste a região no documento.
        </p>
      ) : null}
    </div>
  )
}

/* ---------------- Criação rápida de obrigação ---------------- */

function QuickObligationDialog({
  open,
  onOpenChange,
  departments,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  departments: Array<{ id: string; name: string }>
  onCreated: (id: string) => void
}) {
  const [name, setName] = React.useState('')
  const [sigla, setSigla] = React.useState('')
  const [departmentId, setDepartmentId] = React.useState('')
  const [diaFixo, setDiaFixo] = React.useState('10')
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!open) return
    setName('')
    setSigla('')
    setDepartmentId(departments[0]?.id ?? '')
    setDiaFixo('10')
    setError(null)
  }, [open, departments])

  const submit = async (): Promise<void> => {
    // Espaços viram hífen automaticamente (sigla não aceita espaço).
    const cleanSigla = sigla.trim().toUpperCase().replace(/\s+/g, '-')
    if (!name.trim()) {
      setError('Informe o nome da obrigação.')
      return
    }
    if (!/^[A-Z0-9./-]{1,12}$/.test(cleanSigla)) {
      setError('Sigla: 1–12 caracteres, sem espaços (letras, números, ponto, hífen, barra).')
      if (cleanSigla !== sigla.trim().toUpperCase()) setSigla(cleanSigla)
      return
    }
    if (!departmentId) {
      setError('Selecione o departamento.')
      return
    }
    const day = Number(diaFixo)
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      setError('Dia de vencimento: inteiro entre 1 e 31.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const created = await aurumBitPortal().obligations.createObligation({
        name: name.trim(),
        sigla: cleanSigla,
        description: null,
        departmentId,
        recurrence: 'mensal',
        dueRule: 'dia_fixo',
        diaFixo: day,
        diaUtil: null,
        mesReferencia: null,
        antecedenciaNotificacaoDias: 7,
        active: true,
      })
      toast.success(`Obrigação ${created.sigla} criada e vinculada ao molde.`)
      onCreated(created.id)
    } catch (cause) {
      // friendlyFileError sempre retorna string (com fallback genérico):
      // só usa quando há código de erro conhecido, senão mostra a mensagem real.
      setError(errorCode(cause) ? friendlyFileError(cause) : errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Nova obrigação</DialogTitle>
          <DialogDescription>
            Já vinculada a este molde; ajustes finos ficam no Catálogo.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <label className="grid gap-1 text-xs font-bold">
            Nome
            <Input
              value={name}
              maxLength={120}
              name="obligation-name"
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
              placeholder="Ex.: DAS Simples Nacional"
              aria-label="Nome da obrigação"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="grid gap-1 text-xs font-bold">
              Sigla
              <Input
                value={sigla}
                maxLength={12}
                name="obligation-sigla"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) =>
                  setSigla(event.target.value.toUpperCase().replace(/\s+/g, '-'))
                }
                placeholder="DAS"
                aria-label="Sigla da obrigação (sem espaços)"
                className="font-mono uppercase"
              />
              <span className="text-[10px] font-medium text-[var(--pv-faint)]">
                Sem espaços — use ponto, hífen ou barra.
              </span>
            </label>
            <label className="grid gap-1 text-xs font-bold">
              Vence dia
              <Input
                value={diaFixo}
                inputMode="numeric"
                name="obligation-due-day"
                autoComplete="off"
                onChange={(event) => setDiaFixo(event.target.value.replace(/\D+/g, '').slice(0, 2))}
                aria-label="Dia do vencimento"
              />
            </label>
          </div>
          <label className="grid gap-1 text-xs font-bold">
            Departamento
            <Select
              value={departmentId}
              onChange={(event) => setDepartmentId(event.target.value)}
              aria-label="Departamento da obrigação"
            >
              <option value="">Selecione…</option>
              {departments.map((department) => (
                <option key={department.id} value={department.id}>
                  {department.name}
                </option>
              ))}
            </Select>
          </label>
          {error ? (
            <p role="alert" className="text-xs font-bold text-[var(--pv-danger)]">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button disabled={saving} onClick={() => void submit()}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Criar e vincular
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
