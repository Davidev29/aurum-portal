'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { FileUp, Loader2, RefreshCw, ScanSearch, Send, Trash2 } from 'lucide-react'
import { errorMessage } from '@/lib/api'
import { friendlyFileError, jobsApi, templatesApi } from '@/lib/files-api'
import { useInvalidateFiles, useTemplatesList } from '@/lib/files-queries'
import { useClients, useSettings } from '@/lib/queries'
import { useObligations, useObligationsInvalidate } from '@/lib/obligations-queries'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { FILES_MAX_BYTES } from '@shared/constants'
import type { AnchorHit, DocumentTemplate } from '@shared/types'
import {
  extractUniqueCnpj,
  onlyDigits,
  parseCompetenceWizard,
  roleOfAnchor,
  scoreTemplateIdentity,
} from '@/lib/robot-wizard'

/**
 * Limites de estabilidade: 1 arquivo por vez na fila, poucos moldes por
 * auto-detect, checagem de tamanho antes de ler, respiro da thread no
 * base64 e cancelamento por token (remover/trocar invalida o trabalho).
 */
const FILES_PER_BATCH = 10
const AUTO_DETECT_TEMPLATES = 12

interface ConferenceItem {
  id: string
  fileName: string
  stagingPath: string
  status:
    | 'queued'
    | 'uploading'
    | 'staged'
    | 'recognizing'
    | 'attention'
    | 'ready'
    | 'sending'
    | 'sent'
    | 'failed'
  templateId: string
  templateName?: string
  confidence?: number
  clientId: string
  clientName?: string
  obligationId: string
  obligationLabel?: string
  competence: string
  errorCode?: string
  /** Progresso do auto-detect ("molde 3/12"). */
  progress?: string
}

function hitForRole(
  template: DocumentTemplate,
  hits: AnchorHit[],
  role: 'identity' | 'cnpj' | 'competence',
) {
  const anchor = template.anchors.find((item) => roleOfAnchor(item) === role)
  return anchor ? hits.find((hit) => hit.fieldName === anchor.fieldName) : undefined
}

function documentMatchScore(template: DocumentTemplate, hits: AnchorHit[]): number | null {
  if (
    template.anchors.filter((anchor) => roleOfAnchor(anchor) === 'cnpj').length !== 1 ||
    template.anchors.filter((anchor) => roleOfAnchor(anchor) === 'competence').length !== 1
  ) {
    return null
  }
  // Todo identificador configurado deve ser lido: são cumulativos, não alternativas.
  const identityConfidence = scoreTemplateIdentity(template.anchors, hits)
  if (identityConfidence === null) return null
  return (
    identityConfidence * 0.75 +
    (hits.length ? hits.reduce((sum, hit) => sum + hit.confidence, 0) / hits.length : 0) * 0.25
  )
}

/** Base64 sem congelar a thread: cede a cada ~1 MB. */
async function fileToBase64Yielding(file: File): Promise<string> {
  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  const parts: string[] = []
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunk)))
    if (i % (0x8000 * 32) === 0) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return window.btoa(parts.join(''))
}

/**
 * Área de conferência: upload livre (sem cliente prévio). O reconhecimento
 * usa os moldes GLOBAIS do Robô — um molde serve para qualquer cliente.
 * O molde fornece a obrigação; o CNPJ identifica o cliente. A pessoa só
 * confere a linha e confirma o envio — não preenche destino manualmente.
 */
export function ConferenceDropzone() {
  const [items, setItems] = React.useState<ConferenceItem[]>([])
  const [dragOver, setDragOver] = React.useState(false)
  const inputRef = React.useRef<HTMLInputElement>(null)
  const { data: templates } = useTemplatesList(undefined)
  const { data: clients } = useClients()
  const { data: obligations } = useObligations()
  const { data: settings } = useSettings()
  const invalidateFiles = useInvalidateFiles()
  const invalidateObligations = useObligationsInvalidate()

  /** Fila serial: 1 trabalho pesado por vez — nunca N extrações em paralelo. */
  const chainRef = React.useRef(Promise.resolve())
  /** Token por item: remover/trocar o molde invalida o trabalho em curso. */
  const runRef = React.useRef(new Map<string, number>())

  const maxBytes = settings?.filesMaxBytes ?? FILES_MAX_BYTES

  const enqueue = React.useCallback((task: () => Promise<void>): void => {
    chainRef.current = chainRef.current.then(task, task)
  }, [])

  const patch = (id: string, next: Partial<ConferenceItem>): void => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...next } : item)))
  }

  /** true se o trabalho ainda é o atual do item (não foi invalidado). */
  const isCurrent = React.useCallback(
    (id: string, run: number): boolean => runRef.current.get(id) === run,
    [],
  )

  const bumpRun = (id: string): number => {
    const next = (runRef.current.get(id) ?? 0) + 1
    runRef.current.set(id, next)
    return next
  }

  const stageFiles = (files: File[]): void => {
    if (files.length === 0) return
    if (!templates || !clients || !obligations) {
      toast.info('Aguarde o carregamento de moldes e cadastros antes de anexar.')
      return
    }
    if ((templates ?? []).length === 0) {
      toast.warning('Nenhum molde cadastrado no Robô — parametrize uma guia antes de conferir.')
    }
    const batch = files.slice(0, FILES_PER_BATCH)
    if (files.length > FILES_PER_BATCH) {
      toast.info(
        `Lote limitado a ${FILES_PER_BATCH} arquivos por vez — o restante fica para a próxima leva.`,
      )
    }
    for (const file of batch) {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
      runRef.current.set(id, 0)
      setItems((current) => [
        ...current,
        {
          id,
          fileName: file.name,
          stagingPath: '',
          status: 'queued',
          templateId: '',
          clientId: '',
          obligationId: '',
          competence: '',
        },
      ])
      enqueue(async () => {
        if (runRef.current.get(id) === undefined) return // removido antes de começar
        patch(id, { status: 'uploading' })
        try {
          if (file.size === 0) throw new Error('Arquivo vazio.')
          if (file.size > maxBytes) {
            throw new Error(
              `Arquivo de ${(file.size / 1048576).toFixed(1)} MB excede o limite de ${(maxBytes / 1048576).toFixed(0)} MB.`,
            )
          }
          const bytesBase64 = await fileToBase64Yielding(file)
          if (runRef.current.get(id) === undefined) return
          const uploaded = await jobsApi().upload({ fileName: file.name, bytesBase64 })
          if (runRef.current.get(id) === undefined) return
          patch(id, { stagingPath: uploaded.stagingPath, status: 'staged' })
          await runAutoDetect(id, uploaded.stagingPath, runRef.current.get(id) ?? 0)
        } catch (error) {
          if (runRef.current.get(id) === undefined) return
          patch(id, {
            status: 'failed',
            errorCode: friendlyFileError(error) || errorMessage(error),
          })
        }
      })
    }
  }

  const runAutoDetect = async (id: string, stagingPath: string, run: number): Promise<void> => {
    const all = templates ?? []
    if (!isCurrent(id, run)) return
    if (all.length === 0) {
      patch(id, {
        status: 'attention',
        errorCode: 'Nenhum molde está parametrizado no Robô.',
      })
      return
    }
    patch(id, { status: 'recognizing', errorCode: undefined })
    const matches: Array<{
      templateId: string
      templateName: string
      confidence: number
      hits: AnchorHit[]
      score: number
      obligationId?: string | null
    }> = []
    // Cada molde é um layout possível da guia. Avalia o lote todo para não
    // escolher o primeiro município quando há mais de um molde compatível.
    const candidates = all.slice(0, AUTO_DETECT_TEMPLATES)
    for (const [index, template] of candidates.entries()) {
      if (!isCurrent(id, run)) return
      patch(id, { progress: `molde ${index + 1}/${candidates.length}` })
      try {
        const result = await templatesApi().extractPreview({
          stagingPath,
          anchors: template.anchors,
        })
        if (!isCurrent(id, run)) return
        const identityScore = documentMatchScore(template, result.values)
        const cnpjCandidate = hitForRole(template, result.values, 'cnpj')
        const cnpjBonus = cnpjCandidate && extractUniqueCnpj(cnpjCandidate.value) ? 1000 : 0
        const score = identityScore === null ? null : identityScore + cnpjBonus
        if (score !== null) {
          matches.push({
            templateId: template.id,
            templateName: template.name,
            confidence: result.confidence,
            hits: result.values,
            score,
            obligationId: template.obligationId,
          })
        }
      } catch {
        // Molde incompatível: tenta o próximo.
      }
    }
    if (!isCurrent(id, run)) return
    matches.sort((a, b) => b.score - a.score)
    const best = matches[0] ?? null
    if (!best) {
      patch(id, {
        status: 'attention',
        progress: undefined,
        errorCode:
          all.length > candidates.length
            ? `Testei ${candidates.length} de ${all.length} moldes — nenhum confirmou todos os campos obrigatórios.`
            : 'Nenhum molde confirmou todos os campos obrigatórios.',
      })
      return
    }
    const alternate = matches[1]
    if (alternate && Math.abs(best.score - alternate.score) < 1) {
      patch(id, {
        status: 'attention',
        progress: undefined,
        templateName: 'Mais de um molde compatível',
        errorCode: `Os moldes “${best.templateName}” e “${alternate.templateName}” tiveram a mesma confiança. Acrescente um campo de identidade que diferencie os layouts.`,
      })
      return
    }
    const matchedTemplate = all.find((template) => template.id === best!.templateId)
    if (!matchedTemplate) return
    const cnpjHit = hitForRole(matchedTemplate, best.hits, 'cnpj')
    const cnpjDigits = cnpjHit ? extractUniqueCnpj(cnpjHit.value) : null
    const cnpjValid = cnpjDigits !== null
    const clientMatches = cnpjValid
      ? (clients ?? []).filter(
          (client) => client.status === 'active' && onlyDigits(client.document) === cnpjDigits,
        )
      : []
    const client = clientMatches.length === 1 ? clientMatches[0] : undefined
    const obligationId = best.obligationId ?? ''
    const obligation = (obligations ?? []).find((item) => item.id === obligationId)
    const competenceHit = hitForRole(matchedTemplate, best.hits, 'competence')
    const competence = competenceHit ? parseCompetenceWizard(competenceHit.value) : null
    let attentionReason: string | undefined
    if (!cnpjValid) {
      attentionReason =
        'O molde foi reconhecido, mas o CNPJ não foi lido ou não passou na validação.'
    } else if (clientMatches.length === 0) {
      attentionReason = 'CNPJ validado, mas não existe cliente ativo com esse documento.'
    } else if (clientMatches.length > 1) {
      attentionReason =
        'Mais de um cliente ativo usa esse CNPJ. Corrija o cadastro antes de enviar.'
    } else if (!obligationId || !obligation) {
      attentionReason = 'O molde reconhecido não tem uma obrigação ativa vinculada.'
    }
    setItems((current) =>
      current.map((item) =>
        item.id === id
          ? {
              ...item,
              status: attentionReason ? 'attention' : 'ready',
              progress: undefined,
              templateId: best!.templateId,
              templateName: best!.templateName,
              confidence: best!.confidence,
              competence: competence ?? '',
              clientId: client?.id ?? '',
              clientName: client?.name,
              obligationId,
              obligationLabel: obligation ? `${obligation.sigla} · ${obligation.name}` : undefined,
              errorCode: attentionReason,
            }
          : item,
      ),
    )
  }

  const autoDetect = (id: string, stagingPath: string): void => {
    const run = bumpRun(id)
    enqueue(() => runAutoDetect(id, stagingPath, run))
  }

  const sendToConference = (item: ConferenceItem): void => {
    if (item.status !== 'ready') return
    if (!item.clientId || !item.obligationId) {
      toast.error('O modelo precisa identificar automaticamente cliente e obrigação.')
      return
    }
    const run = bumpRun(item.id)
    patch(item.id, { status: 'sending', errorCode: undefined })
    enqueue(async () => {
      if (!isCurrent(item.id, run)) return
      try {
        const prepared = await jobsApi().submit({
          kind: 'extract',
          clientId: item.clientId,
          obligationId: item.obligationId,
          sourcePath: item.stagingPath,
          ...(item.templateId ? { templateId: item.templateId } : {}),
          preconfirm: true,
        })
        if (!isCurrent(item.id, run)) return
        const jobId = 'jobId' in prepared ? (prepared.jobId as string) : null
        if (!jobId) throw new Error('JOB_SUBMIT_FAILED')
        await jobsApi().commit({
          jobId,
          mode: 'review',
          ...(item.competence ? { competence: item.competence } : {}),
        })
        if (!isCurrent(item.id, run)) return
        patch(item.id, { status: 'sent' })
        invalidateFiles.all()
        invalidateObligations.all()
        toast.success(`${item.fileName} enviado para conferência da obrigação.`)
      } catch (error) {
        if (!isCurrent(item.id, run)) return
        patch(item.id, {
          status: 'failed',
          errorCode: friendlyFileError(error) || errorMessage(error),
        })
      }
    })
  }

  const removeItem = (id: string): void => {
    runRef.current.delete(id) // invalida qualquer trabalho em curso
    setItems((current) => current.filter((item) => item.id !== id))
  }

  const onDrop = (event: React.DragEvent): void => {
    event.preventDefault()
    setDragOver(false)
    stageFiles([...(event.dataTransfer.files ?? [])])
  }

  const onPaste = (event: React.ClipboardEvent): void => {
    const files = [...(event.clipboardData.files ?? [])]
    if (files.length > 0) {
      event.preventDefault()
      stageFiles(files)
    }
  }

  return (
    <section aria-label="Área de conferência" className="space-y-3" onPaste={onPaste}>
      <div
        role="button"
        tabIndex={0}
        aria-label="Anexar documentações para conferência — reconhecimento automático pelo molde global"
        onClick={() => inputRef.current?.click()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') inputRef.current?.click()
        }}
        onDragOver={(event) => {
          event.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        className={`cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
          dragOver
            ? 'border-[var(--pv-accent)] bg-[var(--pv-accent-soft)]/40'
            : 'border-[var(--pv-border-strong)] hover:border-[var(--pv-accent)] hover:bg-[var(--pv-accent-soft)]/30'
        }`}
      >
        <ScanSearch className="mx-auto h-6 w-6 text-[var(--pv-accent)]" aria-hidden="true" />
        <p className="mt-2 text-sm font-bold">
          Arraste guias/documentos aqui ou clique para anexar
        </p>
        <p className="text-[11px] text-[var(--pv-muted)]">
          O sistema identifica o molde, localiza o cliente pelo CNPJ e usa a obrigação vinculada ao
          molde. Os campos não precisam ser preenchidos manualmente.
        </p>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".pdf,.txt,.png,.jpg,.jpeg"
          className="hidden"
          aria-hidden="true"
          onChange={(event) => {
            stageFiles([...(event.target.files ?? [])])
            event.target.value = ''
          }}
        />
      </div>

      {items.length === 0 ? (
        <p className="rounded-xl border border-dashed p-4 text-xs text-[var(--pv-muted)]">
          Nenhum documento na fila.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)]">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="bg-[var(--pv-panel-2)] text-left text-[10px] uppercase tracking-wide text-[var(--pv-muted)]">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Documento
                </th>
                <th scope="col" className="px-3 py-2">
                  Molde
                </th>
                <th scope="col" className="px-3 py-2">
                  Cliente
                </th>
                <th scope="col" className="px-3 py-2">
                  Obrigação
                </th>
                <th scope="col" className="px-3 py-2">
                  Competência
                </th>
                <th scope="col" className="px-3 py-2">
                  Leitura
                </th>
                <th scope="col" className="px-3 py-2">
                  Ação
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--pv-border)]">
              {items.map((item) => (
                <tr key={item.id} className="align-middle">
                  <td className="max-w-64 px-3 py-2">
                    <span className="flex items-center gap-2">
                      <FileUp
                        className="h-4 w-4 shrink-0 text-[var(--pv-accent)]"
                        aria-hidden="true"
                      />
                      <span className="truncate font-semibold" title={item.fileName}>
                        {item.fileName}
                      </span>
                    </span>
                    {item.progress ? (
                      <span className="ml-6 block text-[10px] text-[var(--pv-muted)]">
                        {item.progress}
                      </span>
                    ) : null}
                  </td>
                  <td className="max-w-48 px-3 py-2 text-xs">
                    <span className="block truncate" title={item.templateName}>
                      {item.templateName ?? '—'}
                    </span>
                    {item.templateName ? (
                      <span className="text-[10px] text-[var(--pv-muted)]">vínculo global</span>
                    ) : null}
                  </td>
                  <td className="max-w-48 px-3 py-2 text-xs">
                    <span className="block truncate" title={item.clientName}>
                      {item.clientName ?? '—'}
                    </span>
                  </td>
                  <td className="max-w-48 px-3 py-2 text-xs">
                    <span className="block truncate" title={item.obligationLabel}>
                      {item.obligationLabel ?? '—'}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs tabular-nums">
                    {item.competence || '—'}
                  </td>
                  <td className="px-3 py-2">
                    {item.status === 'ready' ? (
                      <Badge variant="success">{item.confidence ?? 0}% · pronto</Badge>
                    ) : item.status === 'attention' || item.status === 'failed' ? (
                      <div className="max-w-48">
                        <Badge variant="warning">Atenção</Badge>
                        <p
                          className="mt-0.5 truncate text-[10px] text-[var(--pv-muted)]"
                          title={item.errorCode}
                        >
                          {item.errorCode ?? 'Requer atenção'}
                        </p>
                      </div>
                    ) : item.status === 'sent' ? (
                      <Badge variant="success">Enviado</Badge>
                    ) : item.status === 'recognizing' ||
                      item.status === 'uploading' ||
                      item.status === 'sending' ? (
                      <span className="flex items-center gap-1 text-[11px] text-[var(--pv-muted)]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        {item.status === 'recognizing'
                          ? 'Identificando…'
                          : item.status === 'sending'
                            ? 'Enviando…'
                            : 'Anexando…'}
                      </span>
                    ) : (
                      <Badge variant="secondary">Na fila</Badge>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <div className="flex items-center gap-1">
                      {item.status === 'ready' || item.status === 'sending' ? (
                        <Button
                          size="sm"
                          disabled={item.status === 'sending'}
                          onClick={() => sendToConference(item)}
                        >
                          {item.status === 'sending' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Send className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          {item.status === 'sending' ? 'Enviando…' : 'Enviar à conferência'}
                        </Button>
                      ) : null}
                      {(item.status === 'attention' || item.status === 'failed') &&
                      item.stagingPath ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => autoDetect(item.id, item.stagingPath)}
                          aria-label={`Reprocessar ${item.fileName}`}
                          title="Tentar reconhecimento novamente"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => removeItem(item.id)}
                        aria-label={`Remover ${item.fileName} da fila`}
                        title="Remover da fila"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
