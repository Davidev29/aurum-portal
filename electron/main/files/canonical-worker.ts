import { promises as fs } from 'node:fs'
import path from 'node:path'
import { and, asc, eq, or } from 'drizzle-orm'
import { CLIENT_FOLDER_NAMES } from '../../../shared/client-folders'
import { getDepartmentRow, getObligationRow } from '../db/repositories/obligations'
import { getClient } from '../db/repositories/clients'
import { getDocumentFile, updateDocumentFile } from '../db/repositories/document-files'
import { clientFolders, documentFiles } from '../db/schema'
import type { AppDatabase } from '../db/database'
import type { FileEntry } from '../../../shared/types'
import { fileEntrySchema } from '../../../shared/contracts'
import { AppError, fileAppError } from '../errors'
import { buildCanonicalRelativePath, moveWithinRoot, sha256Hex, writeUniqueFile } from './storage'
import { markProtocolCanonicalized, recordProtocol } from '../db/repositories/protocol-records'
import { registerProtocol, type ProtocolDeps } from '../documents/protocol'
import type { FileAuditEventInput } from './audit'

export interface CanonicalWorkerDeps {
  db: AppDatabase
  getSettings: () => { filesRoot?: { path: string; rootId: string } | null }
  resource: (relativePath: string) => string
  audit: (event: FileAuditEventInput) => void
  protocol?: ProtocolDeps
  broadcast?: (channel: string, payload?: unknown) => void
  now?: () => string
}

export interface CanonicalSweepResult {
  checked: number
  moved: number
  alreadyCanonical: number
  skipped: number
  failed: Array<{ fileId: string; errorCode: string }>
}

const CANONICAL_MARKER = `\\${CLIENT_FOLDER_NAMES.departamentos}\\`.toUpperCase()

/** Caminho canônico contém \DEPARTAMENTOS\ e nunca está em .quarantine ou staging. */
export function isCanonicalRelativePath(relativePath: string | null | undefined): boolean {
  if (!relativePath) return false
  const normalized = relativePath.replace(/\//g, '\\').toUpperCase()
  if (normalized.startsWith('.QUARANTINE\\') || normalized.startsWith('STAGING\\')) return false
  return `\\${normalized}\\`.includes(CANONICAL_MARKER)
}

/**
 * Pendentes de arquivamento canônico: protocolados (registered/complemented),
 * OU confirmados na conferência (reviewStatus in ('confirmed','direct')) mas que
 * ainda não registraram (órfãos de builds antigos onde commit direct saiu da
 * fila sem register). Todos são arquivados, com obrigação+competência, e fora
 * da árvore DEPARTAMENTOS. Nunca inclui quarentena/deletados/staging.
 */
export function findPendingCanonicalFiles(db: AppDatabase, limit = 50): FileEntry[] {
  // Varredura em lotes ordenados (criação, id) em vez de `.all()` na tabela:
  // a memória fica limitada a um lote por vez e o resultado é o mesmo — os
  // primeiros `limit` pendentes na mesma ordem determinística, com os mesmos
  // filtros em JS (obrigação/competência/caminho canônico) aplicados por lote.
  const pending: FileEntry[] = []
  const BATCH_SIZE = 500
  for (let offset = 0; pending.length < limit; offset += BATCH_SIZE) {
    const rows = db
      .select()
      .from(documentFiles)
      .where(
        or(
          and(
            eq(documentFiles.status, 'archived'),
            or(
              eq(documentFiles.protocolStatus, 'registered'),
              eq(documentFiles.protocolStatus, 'complemented'),
              eq(documentFiles.reviewStatus, 'confirmed'),
              eq(documentFiles.reviewStatus, 'direct'),
            ),
          ),
          and(
            eq(documentFiles.status, 'quarantined'),
            or(
              eq(documentFiles.protocolStatus, 'registered'),
              eq(documentFiles.protocolStatus, 'complemented'),
            ),
          ),
        ),
      )
      .orderBy(asc(documentFiles.createdAt), asc(documentFiles.id))
      .limit(BATCH_SIZE)
      .offset(offset)
      .all()
    if (rows.length === 0) break
    for (const row of rows) {
      if (!row.obligationId || !row.competence) continue
      if (isCanonicalRelativePath(row.relativePath)) continue
      pending.push({
        id: row.id,
        clientId: row.clientId,
        obligationId: row.obligationId,
        templateId: row.templateId,
        jobId: row.jobId,
        relativePath: row.relativePath,
        storedName: row.storedName,
        competence: row.competence,
        documentType: row.documentType,
        protocolo: row.protocolo,
        manualData: row.manualData as FileEntry['manualData'],
        protocolStatus: row.protocolStatus as FileEntry['protocolStatus'],
        protocolDecision: row.protocolDecision as FileEntry['protocolDecision'],
        parentFileId: row.parentFileId,
        deliveryId: row.deliveryId,
        attentionReason: row.attentionReason as FileEntry['attentionReason'],
        autoProtocolEligible: Boolean(row.autoProtocolEligible),
        reviewStatus: row.reviewStatus as FileEntry['reviewStatus'],
        reviewedBy: row.reviewedBy,
        reviewedAt: row.reviewedAt,
        confidence: row.confidence,
        sha256: row.sha256,
        sizeBytes: row.sizeBytes,
        status: row.status as FileEntry['status'],
        archivedAt: row.archivedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      })
      if (pending.length >= limit) break
    }
    if (rows.length < BATCH_SIZE) break
  }
  return pending
}

function canonicalTargetFor(deps: CanonicalWorkerDeps, file: FileEntry): string {
  const settings = deps.getSettings()
  if (!settings.filesRoot) throw fileAppError('CONFIG_INVALID', 'Diretório raiz não configurado')
  const client = getClient(deps.db, file.clientId)
  if (!client) throw new AppError('NOT_FOUND', 'Cliente não encontrado para arquivamento')
  // Validação de salvamento: 1) CNPJ/documento do cliente; 2) razão social.
  const digits = (client.document ?? '').replace(/\D/g, '')
  if (digits.length !== 14 && digits.length !== 11) {
    throw fileAppError('VALIDATION', 'CNPJ/CPF do cliente inválido para arquivamento')
  }
  const legalName = (client.name ?? '').trim()
  if (!legalName) {
    throw fileAppError('VALIDATION', 'Razão social do cliente ausente para arquivamento')
  }
  const obligation = file.obligationId ? getObligationRow(deps.db, file.obligationId) : null
  if (!obligation) throw new AppError('NOT_FOUND', 'Obrigação não encontrada para arquivamento')
  const department = getDepartmentRow(deps.db, obligation.departmentId)
  if (!department) throw new AppError('NOT_FOUND', 'Departamento não encontrado para arquivamento')
  // Usa a pasta semeada real do cliente em client_folders (explorador lê ela).
  // Confere se a pasta semeada corresponde à razão social atual.
  const seeded = deps.db
    .select({ relativePath: clientFolders.relativePath, sourceName: clientFolders.sourceName })
    .from(clientFolders)
    .where(eq(clientFolders.clientId, client.id))
    .get()
  const folderForClient =
    seeded?.relativePath &&
    (!seeded.sourceName || seeded.sourceName.trim().toUpperCase() === legalName.toUpperCase())
      ? seeded.relativePath
      : legalName
  const ext = path.win32.extname(file.storedName) || '.pdf'
  return buildCanonicalRelativePath({
    clientFolder: folderForClient,
    departmentName: department.name,
    obligationName: obligation.name,
    competence: file.competence,
    extension: ext,
  })
}

/**
 * Autorreparo por integridade SHA-256: se o caminho antigo de um protocolo
 * registrado sumiu (ex: quarentena órfã), recupera os bytes idênticos de
 * `.quarantine`, `staging` ou `.robot-templates` dentro do filesRoot.
 */
export async function recoverBytesBySha256(
  rootPath: string,
  expectedSha256: string | null | undefined,
): Promise<Buffer | null> {
  if (!expectedSha256) return null
  const searchDirs = ['.quarantine', 'staging', '.robot-templates']
  const visit = async (dir: string, depth: number): Promise<Buffer | null> => {
    if (depth > 4) return null
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return null
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const full = path.win32.join(dir, entry.name)
      if (entry.isFile()) {
        try {
          const data = await fs.readFile(full)
          if (sha256Hex(data) === expectedSha256) return data
        } catch {
          // Segue procurando.
        }
      } else if (entry.isDirectory()) {
        const found = await visit(full, depth + 1)
        if (found) return found
      }
    }
    return null
  }
  for (const rel of searchDirs) {
    const found = await visit(path.win32.join(rootPath, rel), 0)
    if (found) return found
  }
  return null
}

/**
 * Arquiva UM arquivo no caminho canônico de forma segura:
 * idempotente (já-canônico = noop), atômica (rename, nunca sobrescreve),
 * com autorreparo por SHA-256 quando a origem órfã não existe, e auditada.
 */
export async function canonicalizeOne(
  deps: CanonicalWorkerDeps,
  fileId: string,
): Promise<{ moved: boolean; relativePath: string }> {
  const current = getDocumentFile(deps.db, fileId)
  if (!current) throw new AppError('NOT_FOUND', 'Arquivo não encontrado para arquivamento')
  const isRegistered =
    current.protocolStatus === 'registered' || current.protocolStatus === 'complemented'
  if (current.status !== 'archived' && !(current.status === 'quarantined' && isRegistered)) {
    throw new AppError('VALIDATION', 'Somente arquivos arquivados podem ser canonicalizados')
  }
  if (current.status === 'archived' && isCanonicalRelativePath(current.relativePath)) {
    return { moved: false, relativePath: current.relativePath }
  }
  if (!current.obligationId || !current.competence) {
    throw new AppError('VALIDATION', 'Arquivo sem obrigação/competência não pode ser arquivado')
  }
  const settings = deps.getSettings()
  if (!settings.filesRoot) throw fileAppError('CONFIG_INVALID', 'Diretório raiz não configurado')
  const target = canonicalTargetFor(deps, current)
  if (
    current.status === 'archived' &&
    target.toUpperCase() === current.relativePath.toUpperCase()
  ) {
    return { moved: false, relativePath: current.relativePath }
  }
  try {
    let moved: { relativePath: string; storedName: string }
    try {
      moved = await moveWithinRoot(settings.filesRoot.path, current.relativePath, target)
    } catch (moveError) {
      const recovered = await recoverBytesBySha256(settings.filesRoot.path, current.sha256)
      if (!recovered) throw moveError
      try {
        const written = await writeUniqueFile(
          settings.filesRoot.path,
          path.win32.dirname(target),
          path.win32.basename(target),
          recovered,
        )
        moved = { relativePath: written.relativePath, storedName: written.storedName }
      } finally {
        recovered.fill(0)
      }
    }
    const updated = updateDocumentFile(deps.db, current.id, {
      relativePath: moved.relativePath,
      storedName: moved.storedName,
      status: 'archived',
    })
    const parsed = fileEntrySchema.parse(updated)
    deps.audit({
      type: 'file.canonical_saved',
      entity: 'file',
      entityId: parsed.id,
      clientId: parsed.clientId,
      obligationId: parsed.obligationId,
      competence: parsed.competence,
      resource: deps.resource(parsed.relativePath),
      sha256: parsed.sha256,
      outcome: 'success',
      correlationId: current.id,
      actorType: 'system',
    })
    deps.broadcast?.('files:changed', undefined)
    return { moved: true, relativePath: parsed.relativePath }
  } catch (error) {
    void error
    deps.audit({
      type: 'file.canonical_failed',
      entity: 'file',
      entityId: current.id,
      clientId: current.clientId,
      obligationId: current.obligationId,
      competence: current.competence,
      resource: deps.resource(current.relativePath),
      sha256: current.sha256,
      outcome: 'failure',
      errorCode: 'MOVE_FAILED',
      correlationId: current.id,
      actorType: 'system',
    })
    throw error
  }
}

let sweepInFlight = false

/**
 * Varredura automatizada: move tudo que está protocolado mas fora da árvore
 * canônica. Single-flight (nunca duas varreduras juntas), tolerante a falha
 * por arquivo (um move travado — OneDrive lock — não trava os demais),
 * com auditoria por arquivo. Chamada no boot, pós-protocolo e a cada 60s.
 */
export async function runCanonicalSweep(
  deps: CanonicalWorkerDeps,
  limit = 50,
): Promise<CanonicalSweepResult> {
  if (sweepInFlight) {
    return { checked: 0, moved: 0, alreadyCanonical: 0, skipped: 0, failed: [] }
  }
  sweepInFlight = true
  try {
    const pending = findPendingCanonicalFiles(deps.db, limit)
    const result: CanonicalSweepResult = {
      checked: pending.length,
      moved: 0,
      alreadyCanonical: 0,
      skipped: 0,
      failed: [],
    }
    for (const file of pending) {
      if (isCanonicalRelativePath(file.relativePath)) {
        result.alreadyCanonical += 1
        continue
      }
      // Reconciliação de órfãos: confirmado na conferência mas saiu sem register
      // (build antigo). Registra e dá baixa no calendário antes de mover.
      let deliveryDueDate: string | null = null
      if (
        deps.protocol &&
        file.protocolStatus !== 'registered' &&
        file.protocolStatus !== 'complemented' &&
        file.obligationId &&
        file.competence
      ) {
        try {
          const registered = registerProtocol(deps.protocol, {
            fileId: file.id,
            decision: 'register',
            competence: file.competence,
            enforceGuardrails: false,
            actorType: 'operator',
          })
          file.protocolStatus = registered.file.protocolStatus
          file.deliveryId = registered.deliveryId ?? file.deliveryId
          deliveryDueDate = registered.deliveryDueDate
        } catch {
          // Sem vínculo ou duplicidade: move mesmo assim para não sumir da pasta;
          // a baixa poderá ser feita quando o vínculo for criado.
        }
      }
      // Backfill: garante que todo protocolado tem linha na tabela de protocolos.
      try {
        recordProtocol(deps.db, {
          fileId: file.id,
          clientId: file.clientId,
          obligationId: file.obligationId,
          competence: file.competence,
          dueDate: deliveryDueDate,
          deliveryId: file.deliveryId,
          relativePath: file.relativePath,
          storedName: file.storedName,
          sha256: file.sha256,
          origin: 'worker',
          canonicalized: false,
          engineVersion: file.evidence?.engineVersion ?? null,
        })
      } catch {
        // Registro é melhor-esforço.
      }
      try {
        const out = await canonicalizeOne(deps, file.id)
        if (out.moved) {
          result.moved += 1
          try {
            const current = getDocumentFile(deps.db, file.id)
            if (current) {
              markProtocolCanonicalized(deps.db, file.id, out.relativePath, current.storedName)
            }
          } catch {
            // Marca é melhor-esforço.
          }
        } else result.alreadyCanonical += 1
      } catch (error) {
        const appError = error as Error & { code?: string; name?: string }
        const code = String(appError?.code ?? appError?.name ?? 'MOVE_FAILED').slice(0, 80)
        // Arquivo pode ter sumido entre a listagem e o move — conta como skip.
        if (code === 'NOT_FOUND' || /não encontrado/i.test((error as Error)?.message ?? '')) {
          result.skipped += 1
          continue
        }
        result.failed.push({ fileId: file.id, errorCode: code })
      }
    }
    if (result.moved > 0) deps.broadcast?.('files:changed', undefined)
    return result
  } finally {
    sweepInFlight = false
  }
}

/** Conta pendentes sem mover — para badge "Arquivamento pendente". */
export function countPendingCanonicalFiles(db: AppDatabase): { pending: number; sample: string[] } {
  const all = db
    .select({ id: documentFiles.id, relativePath: documentFiles.relativePath })
    .from(documentFiles)
    .where(
      and(
        eq(documentFiles.status, 'archived'),
        or(
          eq(documentFiles.protocolStatus, 'registered'),
          eq(documentFiles.protocolStatus, 'complemented'),
          eq(documentFiles.reviewStatus, 'confirmed'),
          eq(documentFiles.reviewStatus, 'direct'),
        ),
      ),
    )
    .all()
  const pending = all.filter((row) => !isCanonicalRelativePath(row.relativePath))
  return { pending: pending.length, sample: pending.slice(0, 5).map((row) => row.id) }
}
