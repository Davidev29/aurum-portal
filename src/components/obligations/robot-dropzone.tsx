'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Bot, Pause, Play, RotateCcw, Trash2, Upload } from 'lucide-react'
import { errorMessage } from '@/lib/api'
import { friendlyFileError, jobsApi, type FoldersTree } from '@/lib/files-api'
import { useInvalidateFiles } from '@/lib/files-queries'
import { useObligations } from '@/lib/obligations-queries'
import { useSettings } from '@/lib/queries'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { FILES_ROBOT_BATCH_MAX, FILES_ROBOT_CONCURRENCY_DEFAULT } from '@shared/constants'

interface QueuedFile {
  id: string
  file: File
  status: 'queued' | 'uploading' | 'submitted' | 'done' | 'failed' | 'dead'
  stagingPath?: string
  jobId?: string
  errorCode?: string
  attempts: number
}

interface RobotDropzoneProps {
  clientId: string
  clientName: string
  tree?: FoldersTree
  defaultObligationId?: string
  defaultCompetence?: string
}

/**
 * Seção do robô: arraste/cole documentos, leitura, classificação,
 * parametrização e protocolo com backpressure, retry e DLQ.
 */
export function RobotDropzone({
  clientId,
  clientName,
  defaultObligationId,
  defaultCompetence,
}: RobotDropzoneProps) {
  const [obligationId, setObligationId] = React.useState(defaultObligationId ?? '')
  const [competence, setCompetence] = React.useState(defaultCompetence ?? '')
  const [queue, setQueue] = React.useState<QueuedFile[]>([])
  const [running, setRunning] = React.useState(false)
  const [paused, setPaused] = React.useState(false)
  const { data: obligations } = useObligations()
  const { data: settings } = useSettings()
  const invalidate = useInvalidateFiles()
  const inputRef = React.useRef<HTMLInputElement>(null)

  const concurrency = Math.min(
    Math.max(settings?.filesRobotConcurrency ?? FILES_ROBOT_CONCURRENCY_DEFAULT, 1),
    8,
  )

  const enqueue = React.useCallback(
    (files: File[]) => {
      if (!obligationId) {
        toast.error('Escolha a obrigação antes de enviar ao robô.')
        return
      }
      const sliced = files.slice(0, FILES_ROBOT_BATCH_MAX)
      if (files.length > FILES_ROBOT_BATCH_MAX) {
        toast.warning(`Lote limitado a ${FILES_ROBOT_BATCH_MAX} arquivos por vez.`)
      }
      const mapped: QueuedFile[] = sliced.map((file) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        file,
        status: 'queued',
        attempts: 0,
      }))
      setQueue((current) => [...current, ...mapped].slice(0, FILES_ROBOT_BATCH_MAX * 2))
      toast.info(`${mapped.length} arquivo(s) na fila do robô.`)
    },
    [obligationId],
  )

  const processQueue = React.useCallback(async () => {
    if (running || paused) return
    const pending = queue.filter((item) => item.status === 'queued' || item.status === 'failed')
    if (!pending.length) return
    setRunning(true)
    try {
      // Backpressure: lotes de `concurrency` por vez.
      for (let index = 0; index < pending.length; index += concurrency) {
        if (paused) break
        const batch = pending.slice(index, index + concurrency)
        await Promise.allSettled(
          batch.map(async (item) => {
            setQueue((current) =>
              current.map((entry) =>
                entry.id === item.id ? { ...entry, status: 'uploading' } : entry,
              ),
            )
            try {
              const buffer = await item.file.arrayBuffer()
              const bytesBase64 = Buffer.from(buffer).toString('base64')
              const uploaded = await jobsApi().upload({
                fileName: item.file.name,
                bytesBase64,
              })
              setQueue((current) =>
                current.map((entry) =>
                  entry.id === item.id
                    ? { ...entry, status: 'submitted', stagingPath: uploaded.stagingPath }
                    : entry,
                ),
              )
              const prepared = await jobsApi().submit({
                kind: 'extract',
                clientId,
                obligationId,
                sourcePath: uploaded.stagingPath,
                preconfirm: true,
              })
              const jobId = 'jobId' in prepared ? (prepared.jobId as string) : null
              if (!jobId) throw new Error('JOB_SUBMIT_FAILED')
              await jobsApi().commit({
                jobId,
                mode: 'review',
                ...(competence ? { competence } : {}),
              })
              setQueue((current) =>
                current.map((entry) =>
                  entry.id === item.id ? { ...entry, status: 'done', jobId } : entry,
                ),
              )
            } catch (error) {
              const code = friendlyFileError(error) || errorMessage(error)
              setQueue((current) =>
                current.map((entry) =>
                  entry.id === item.id
                    ? {
                        ...entry,
                        status: entry.attempts + 1 >= 3 ? 'dead' : 'failed',
                        errorCode: code,
                        attempts: entry.attempts + 1,
                      }
                    : entry,
                ),
              )
            }
          }),
        )
        invalidate.all()
      }
    } finally {
      setRunning(false)
      invalidate.all()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue, running, paused, concurrency, clientId, obligationId, competence])

  React.useEffect(() => {
    if (!paused) void processQueue()
  }, [queue.length, paused, processQueue])

  const retryDead = (id: string): void => {
    setQueue((current) =>
      current.map((entry) =>
        entry.id === id ? { ...entry, status: 'queued', attempts: 0, errorCode: undefined } : entry,
      ),
    )
  }

  const clearFinished = (): void => {
    setQueue((current) => current.filter((entry) => entry.status !== 'done'))
  }

  const onDrop = (event: React.DragEvent): void => {
    event.preventDefault()
    const files = [...(event.dataTransfer.files ?? [])]
    if (files.length) void enqueue(files)
  }

  const onPaste = (event: React.ClipboardEvent): void => {
    const files = [...(event.clipboardData.files ?? [])]
    if (files.length) {
      event.preventDefault()
      void enqueue(files)
    }
  }

  const done = queue.filter((item) => item.status === 'done').length
  const failed = queue.filter((item) => item.status === 'failed').length
  const dead = queue.filter((item) => item.status === 'dead').length

  return (
    <section
      aria-label="Robô de leitura de documentos"
      className="space-y-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4"
      onPaste={onPaste}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Bot className="h-5 w-5 text-[var(--pv-accent)]" aria-hidden="true" />
        <h3 className="text-sm font-bold">Robô — arraste documentos para leitura</h3>
        <Badge variant="secondary" aria-live="polite">
          {done}/{queue.length} lidos
        </Badge>
        {failed > 0 ? <Badge variant="warning">{failed} retry</Badge> : null}
        {dead > 0 ? <Badge variant="danger">{dead} DLQ</Badge> : null}
        <div className="ml-auto flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setPaused((current) => !current)}
            aria-pressed={paused}
          >
            {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
            {paused ? 'Retomar' : 'Pausar'}
          </Button>
          <Button size="sm" variant="ghost" onClick={clearFinished}>
            Limpar concluídos
          </Button>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-xs font-bold">
          Obrigação
          <Select
            value={obligationId}
            onChange={(event) => setObligationId(event.target.value)}
            aria-label="Obrigação do lote"
          >
            <option value="">Selecione…</option>
            {(obligations ?? []).map((obligation) => (
              <option key={obligation.id} value={obligation.id}>
                {obligation.sigla} · {obligation.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="grid gap-1 text-xs font-bold">
          Competência (AAAA-MM, opcional)
          <Input
            value={competence}
            onChange={(event) => setCompetence(event.target.value)}
            placeholder="2026-01"
            aria-label="Competência do lote"
          />
        </label>
      </div>

      <div
        role="button"
        tabIndex={0}
        aria-label={`Arraste documentos de ${clientName} para leitura do robô`}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') inputRef.current?.click()
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={onDrop}
        className="cursor-pointer rounded-xl border-2 border-dashed border-[var(--pv-border-strong)] p-6 text-center transition-colors hover:border-[var(--pv-accent)] hover:bg-[var(--pv-accent-soft)]/30"
      >
        <Upload className="mx-auto h-6 w-6 text-[var(--pv-accent)]" aria-hidden="true" />
        <p className="mt-2 text-sm font-bold">Arraste PDFs aqui ou clique para escolher</p>
        <p className="text-[11px] text-[var(--pv-muted)]">
          Colar (Ctrl+V) também funciona. Concorrência {concurrency} · lote até{' '}
          {FILES_ROBOT_BATCH_MAX}. Idempotente: reenviar o mesmo arquivo não duplica.
        </p>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".pdf,.txt,.png,.jpg,.jpeg"
          className="hidden"
          aria-hidden="true"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])]
            if (files.length) void enqueue(files)
            event.target.value = ''
          }}
        />
      </div>

      {queue.length > 0 ? (
        <ul
          className="max-h-56 space-y-1.5 overflow-auto rounded-lg border border-[var(--pv-border)] p-2 pv-scroll"
          aria-live="polite"
        >
          {queue.map((item) => (
            <li
              key={item.id}
              className="flex items-center gap-2 rounded-lg border border-[var(--pv-border)] px-2 py-1.5 text-xs"
            >
              <span
                role="img"
                aria-label={
                  item.status === 'done'
                    ? 'Lido com sucesso'
                    : item.status === 'dead'
                      ? 'Falha definitiva — na fila morta'
                      : item.status === 'failed'
                        ? 'Falhou — tentará de novo'
                        : 'Na fila do robô'
                }
                title={item.errorCode ?? item.status}
                className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${item.status === 'done' ? 'bg-[var(--pv-success)]' : item.status === 'dead' ? 'bg-[var(--pv-danger)]' : item.status === 'failed' ? 'bg-[var(--pv-warning)]' : 'bg-[var(--pv-muted)]'}`}
              />
              <span className="min-w-0 flex-1 truncate font-medium">{item.file.name}</span>
              <Badge variant="secondary">{item.status}</Badge>
              {item.status === 'failed' || item.status === 'dead' ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => retryDead(item.id)}
                  aria-label={`Tentar de novo ${item.file.name}`}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  setQueue((current) => current.filter((entry) => entry.id !== item.id))
                }
                aria-label={`Remover ${item.file.name} da fila`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      <p className="text-[11px] text-[var(--pv-faint)]">
        Cliente: {clientName} · Baixa automática só com mandato + auto-protocolo; duplicidade mostra
        bolinha vermelha no painel da obrigação.
      </p>
    </section>
  )
}
