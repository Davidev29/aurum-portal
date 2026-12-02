import type { AppDatabase } from '../../db/database'
import type { AppSettings } from '@shared/types'
import { AppError } from '../../errors'
import { getClient } from '../../db/repositories/clients'
import * as tomadoresRepo from '../../db/repositories/nfse-tomadores'
import * as profilesRepo from '../../db/repositories/nfse-service-profiles'
import * as notesRepo from '../../db/repositories/nfse-notes'
import * as sequencesRepo from '../../db/repositories/nfse-sequences'
import * as jobsRepo from '../../db/repositories/nfse-jobs'
import { validateCompetencia } from '../domain/competencia-policy'
import { validateSerie, validateNDps } from '../domain/numbering-policy'
import { validateCpfCnpj } from '../domain/validation-policy'
import { createGateway } from '../infrastructure/sefin-adapter'
import { signDpsXml } from '../infrastructure/vault-signer'
import { buildNfseRelativePath, storeCanonicalFile } from '../infrastructure/canonical-file-store'
import { renderDanfsePdf } from '../infrastructure/danfse-renderer'
import { sha256Hex } from '../../files/storage'

export interface EmissionDeps {
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  audit: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
  vault: any
}

export interface EmitirInput {
  clientId: string
  profileId: string
  tomadorId?: string | null
  competencia: string
  dhEmi: string
  serie?: string
  ambiente?: string
  leiaute?: string
  valorServicos?: number
  discriminacao?: string
  certificateId?: string | null
}

function buildDpsXml(input: {
  dpsId: string
  serie: string
  nDps: number
  competencia: string
  dhEmi: string
  clientId: string
  tomadorDoc?: string | null
  profilePayload?: Record<string, unknown> | null
  valorServicos?: number
  discriminacao?: string
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.00">
  <infDPS Id="${input.dpsId}">
    <serie>${input.serie}</serie>
    <nDPS>${input.nDps}</nDPS>
    <dCompet>${input.competencia}-01</dCompet>
    <dhEmi>${input.dhEmi}</dhEmi>
    <prestador>${input.clientId}</prestador>
    <tomador>${input.tomadorDoc ?? ''}</tomador>
    <servico>${input.discriminacao ?? ''}</servico>
    <valores>${input.valorServicos ?? 0}</valores>
  </infDPS>
</DPS>`
}

export async function emitir(db: AppDatabase, deps: EmissionDeps, input: EmitirInput) {
  const settings = deps.getSettings()
  if (settings.nfseModuleEnabled !== true)
    throw new AppError('UNAVAILABLE', 'Modulo NFS-e desativado')
  if (!deps.isVaultUnlocked()) throw new AppError('FORBIDDEN', 'Cofre bloqueado')

  const client = getClient(db, input.clientId)
  if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
  if (!client.nfseEmissionEnabled)
    throw new AppError('FORBIDDEN', 'Emissao NFS-e nao habilitada para o cliente')

  // competencia
  validateCompetencia({ competencia: input.competencia, dhEmi: input.dhEmi })

  const profile = profilesRepo.getProfile(db, input.profileId)
  if (!profile) throw new AppError('NOT_FOUND', 'Perfil nao encontrado')
  if (profile.clientId !== input.clientId)
    throw new AppError('FORBIDDEN', 'Perfil nao pertence ao cliente')

  const version = profilesRepo.resolveVersionByCompetence(db, input.profileId, input.competencia)
  if (!version)
    throw new AppError('NOT_FOUND', 'Versao de perfil nao encontrada para a competencia')

  const serie = input.serie ?? '00001'
  validateSerie(serie)
  const ambiente = input.ambiente ?? 'producao'
  const leiaute = input.leiaute ?? '1.0'

  // tomador
  let tomadorDoc: string | null = null
  if (input.tomadorId) {
    const tomador = tomadoresRepo.getById(db, input.tomadorId)
    if (!tomador) throw new AppError('NOT_FOUND', 'Tomador nao encontrado')
    validateCpfCnpj(tomador.document)
    tomadorDoc = tomador.document
  }

  // allocate number
  const allocated = sequencesRepo.allocateNext(db, {
    clientId: input.clientId,
    serie,
    ambiente,
    leiaute,
  })
  validateNDps(allocated.number)

  const dpsId =
    `DPS${input.clientId.slice(0, 8)}${serie}${String(allocated.number).padStart(15, '0')}`.slice(
      0,
      45,
    )
  // validateDpsId? basic

  const xml = buildDpsXml({
    dpsId,
    serie,
    nDps: allocated.number,
    competencia: input.competencia,
    dhEmi: input.dhEmi,
    clientId: input.clientId,
    tomadorDoc,
    profilePayload: version.payloadJson,
    valorServicos: input.valorServicos,
    discriminacao: input.discriminacao,
  })

  // sign
  const signed = await signDpsXml(deps.vault, input.certificateId ?? null, xml)

  // gateway
  const gateway = createGateway()
  const response = await gateway.emitirDps(signed.signedXml, { clientId: input.clientId, dpsId })

  if (response.status < 200 || response.status >= 300) {
    throw new AppError('UNAVAILABLE', `Falha na emissao: HTTP ${response.status}`)
  }

  // store note
  const note = notesRepo.create(db, {
    dpsId,
    clientId: input.clientId,
    chaveAcesso: response.chaveAcesso ?? null,
    protocolo: response.protocolo ?? null,
    competencia: input.competencia,
    dCompet: `${input.competencia}-01`,
    dhEmi: input.dhEmi,
    situacao: 'autorizada',
    snapshotJson: { xml: signed.signedXml, response: response.raw ?? null },
  })

  // job
  const job = jobsRepo.create(db, {
    idempotencyKey: `emit:${dpsId}`,
    clientId: input.clientId,
    kind: 'nfse_emit',
    payloadHash: sha256Hex(signed.signedXml),
    leiauteVersion: leiaute,
    payloadJson: { dpsId, serie, nDps: allocated.number },
  })
  jobsRepo.complete(db, job.id, { dpsId, chaveAcesso: response.chaveAcesso ?? null })

  // canonical files
  const root = settings.filesRoot?.path
  if (root) {
    try {
      const xmlPath = buildNfseRelativePath({
        clientFolder: client.name,
        competencia: input.competencia,
        numero: allocated.number,
        extension: 'xml',
      })
      await storeCanonicalFile(root, xmlPath, Buffer.from(signed.signedXml, 'utf8'))
      notesRepo.addDocument(db, note.id, 'xml', xmlPath, sha256Hex(signed.signedXml), true)

      const pdfBuf = await renderDanfsePdf({ note, xml: signed.signedXml })
      const pdfPath = buildNfseRelativePath({
        clientFolder: client.name,
        competencia: input.competencia,
        numero: allocated.number,
        extension: 'pdf',
      })
      await storeCanonicalFile(root, pdfPath, pdfBuf)
      notesRepo.addDocument(db, note.id, 'pdf', pdfPath, sha256Hex(pdfBuf), true)
    } catch (error) {
      // fail soft for file storage? Keep note; audit
      deps.audit('nfse.file_store_failed', 'nfse_note', note.id, {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  deps.audit('nfse.emitted', 'nfse_note', note.id, {
    clientId: input.clientId,
    dpsId,
    chaveAcessoHash: response.chaveAcesso ? sha256Hex(response.chaveAcesso) : null,
  })

  return {
    note,
    job,
    dpsId,
    chaveAcesso: response.chaveAcesso ?? null,
    protocolo: response.protocolo ?? null,
  }
}

export async function preview(db: AppDatabase, deps: EmissionDeps, input: EmitirInput) {
  // build xml without persisting
  const client = getClient(db, input.clientId)
  if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
  if (!client.nfseEmissionEnabled)
    throw new AppError('FORBIDDEN', 'Emissao NFS-e nao habilitada para o cliente')
  validateCompetencia({ competencia: input.competencia, dhEmi: input.dhEmi })
  const version = profilesRepo.resolveVersionByCompetence(db, input.profileId, input.competencia)
  if (!version) throw new AppError('NOT_FOUND', 'Versao de perfil nao encontrada')
  const serie = input.serie ?? '00001'
  validateSerie(serie)
  const xml = buildDpsXml({
    dpsId: 'PREVIEW',
    serie,
    nDps: 0,
    competencia: input.competencia,
    dhEmi: input.dhEmi,
    clientId: input.clientId,
    profilePayload: version.payloadJson,
    valorServicos: input.valorServicos,
    discriminacao: input.discriminacao,
  })
  return { xml, version }
}

export async function reemitir(
  db: AppDatabase,
  deps: EmissionDeps,
  input: { noteId: string; motivo: string },
) {
  const note = notesRepo.getById(db, input.noteId)
  if (!note) throw new AppError('NOT_FOUND', 'Nota nao encontrada')
  // substitution motive
  const { validateSubstitutionMotive } = await import('../domain/substitution-policy')
  validateSubstitutionMotive(input.motivo)
  // create new note replacing
  const newNote = notesRepo.create(db, {
    dpsId: `${note.dpsId}-RE`,
    clientId: note.clientId,
    competencia: note.competencia ?? undefined,
    dCompet: note.dCompet ?? undefined,
    dhEmi: note.dhEmi ?? undefined,
    situacao: 'autorizada',
    replacesNoteId: note.id,
    snapshotJson: { reissuedFrom: note.id, motivo: input.motivo },
  })
  notesRepo.updateStatus(db, note.id, 'substituida')
  deps.audit('nfse.reissued', 'nfse_note', newNote.id, { from: note.id, motivo: input.motivo })
  return { note: newNote, replaced: note }
}
