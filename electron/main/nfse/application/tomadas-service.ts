import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import type { AppSettings } from '@shared/types'
import { AppError } from '../../errors'
import { getClient } from '../../db/repositories/clients'
import * as coletasRepo from '../../db/repositories/nfse-collected-notes'
import {
  buildNfseRelativePath,
  storeCanonicalFile,
  type NfseDirecao,
} from '../infrastructure/canonical-file-store'
import { sha256Hex } from '../../files/storage'
import { renderDanfsePdf } from '../infrastructure/danfse-renderer'
import {
  createGateway,
  resolveRealTransportFetch,
  type SefinAmbiente,
  type TomadaConsultada,
  type TomadasFiltro,
} from '../infrastructure/sefin-adapter'

export const TOMADAS_DIRECAO: NfseDirecao = 'entradas'
export const SAIDAS_DIRECAO: NfseDirecao = 'saidas'

export interface TomadasDeps {
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  audit: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
  vault?: unknown
  /** Injeção para testes/spikes (default: `createGateway` com mTLS do cofre). */
  gatewayFactory?: (ambiente: SefinAmbiente) => {
    consultarTomadas(
      f: TomadasFiltro,
    ): Promise<{ status: number; tomadas: TomadaConsultada[]; raw?: unknown }>
  }
}

export interface BuscarTomadasInput {
  clientId: string
  /** Competência YYYY-MM — quando omitida, usa o mês corrente. */
  competencia?: string
  periodoInicio?: string
  periodoFim?: string
  limite?: number
  /** PFX do titular (opcional). Sem ele, homologação = simulado; produção = fail-closed. */
  certificateId?: string | null
  ambiente?: SefinAmbiente
}

export interface BuscarTomadasResult {
  encontradas: number
  novas: number
  atualizadas: number
  /** true quando o portal respondeu em modo simulado (sem transporte real). */
  simulado: boolean
  tomadas: ReturnType<typeof coletasRepo.listByClient>
}

function competenciaCorrente(): string {
  return new Date().toISOString().slice(0, 7)
}

function sanitizeCompetencia(value: string | null | undefined, fallback: string): string {
  if (value && /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(value)) return value
  const m = (value ?? '').match(/^(19|20)\d{2}-(0[1-9]|1[0-2])/)
  if (m) return m[0]!
  return fallback
}

function numeroParaArquivo(tomada: Pick<TomadaConsultada, 'chaveAcesso' | 'numero'>): string {
  const n = (tomada.numero ?? '').trim()
  if (n && n.length <= 60) return n
  return `tomada-${tomada.chaveAcesso.slice(-12)}`
}

function decodeBase64(input: string | null | undefined): Buffer | null {
  if (!input) return null
  try {
    const buf = Buffer.from(input, 'base64')
    if (buf.length === 0) return null
    return buf
  } catch {
    return null
  }
}

async function arquivarDocumento(
  root: string | undefined,
  clientFolder: string,
  competencia: string,
  numeroArquivo: string,
  extension: 'xml' | 'pdf',
  bytes: Buffer,
): Promise<{ relativePath: string; sha256: string } | null> {
  if (!root) return null
  const relativePath = buildNfseRelativePath({
    clientFolder,
    competencia,
    numero: numeroArquivo,
    extension,
    direcao: TOMADAS_DIRECAO,
  })
  const stored = await storeCanonicalFile(root, relativePath, bytes)
  return { relativePath: stored.relativePath, sha256: sha256Hex(bytes) }
}

/**
 * Bloco organizado das notas de serviços TOMADOS (Entradas).
 *
 * - Busca automatizada no portal nacional via `NfseGateway.consultarTomadas`.
 * - Cada tomada tem o PAR fiscal disponível: XML (documento fiscal) + PDF/DANFSe.
 *   Quando o portal entrega só o XML, o PDF auxiliar é renderizado localmente
 *   (NT 008) para que o par fique completo no acervo.
 * - Arquivamento canônico em `DEPARTAMENTOS/FISCAL/NFS-e/Entradas/ANO/COMPETENCIA/`,
 *   separado das `Saidas` (emitidas). Nunca sobrescreve.
 */
export async function buscarTomadas(
  db: AppDatabase,
  deps: TomadasDeps,
  input: BuscarTomadasInput,
): Promise<BuscarTomadasResult> {
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  if (deps.getSettings().nfseModuleEnabled !== true) {
    throw new AppError('UNAVAILABLE', 'Modulo NFS-e desativado')
  }
  if (!deps.isVaultUnlocked()) throw new AppError('FORBIDDEN', 'Cofre bloqueado')

  const client = getClient(db, input.clientId)
  if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')

  const ambiente: SefinAmbiente = input.ambiente ?? 'homologacao'
  if (ambiente === 'producao') {
    if (
      deps.getSettings().nfseRealTransportEnabled !== true ||
      deps.getSettings().nfseProductionEnabled !== true
    ) {
      throw new AppError('FORBIDDEN', 'Producao NFS-e desabilitada (fail-closed)')
    }
  }

  const tomadorDocumento = (client.document ?? '').replace(/\D/g, '')
  if (!tomadorDocumento) throw new AppError('VALIDATION', 'Cliente sem documento (tomador)')

  const gateway = deps.gatewayFactory
    ? deps.gatewayFactory(ambiente)
    : createGateway(
        ambiente,
        resolveRealTransportFetch({
          db,
          vault: deps.vault ?? null,
          certificateId: input.certificateId ?? null,
          realTransportEnabled: deps.getSettings().nfseRealTransportEnabled === true,
        }),
      )

  const filtro = {
    tomadorDocumento,
    competencia: input.competencia,
    periodoInicio: input.periodoInicio,
    periodoFim: input.periodoFim,
    limite: input.limite ?? 50,
  }
  const resposta = await gateway.consultarTomadas(filtro)
  if (resposta.status < 200 || resposta.status >= 300) {
    throw new AppError('UNAVAILABLE', `Busca de tomadas recusada: HTTP ${resposta.status}`)
  }
  const simulado =
    typeof resposta.raw === 'object' &&
    resposta.raw !== null &&
    (resposta.raw as Record<string, unknown>).simulado === true

  const root = deps.getSettings().filesRoot?.path
  let novas = 0
  let atualizadas = 0

  for (const tomada of resposta.tomadas) {
    if (!tomada.chaveAcesso || tomada.chaveAcesso.length < 20) continue
    const competencia = sanitizeCompetencia(
      tomada.competencia,
      input.competencia ?? competenciaCorrente(),
    )
    const numeroArquivo = numeroParaArquivo(tomada)
    const existente = coletasRepo.getByChave(db, input.clientId, tomada.chaveAcesso)

    const xmlBytes = decodeBase64(tomada.xmlBase64)
    const pdfBytes = decodeBase64(tomada.pdfBase64)

    let xmlPath = existente?.xmlRelativePath ?? null
    let pdfPath = existente?.pdfRelativePath ?? null
    let xmlHash = existente?.xmlSha256 ?? null
    let pdfHash = existente?.pdfSha256 ?? null

    // Completa o par: arquiva o que chegou e ainda não estava guardado.
    if (xmlBytes && !xmlPath) {
      const saved = await arquivarDocumento(
        root,
        client.name,
        competencia,
        numeroArquivo,
        'xml',
        xmlBytes,
      )
      if (saved) {
        xmlPath = saved.relativePath
        xmlHash = saved.sha256
      }
    }
    if (pdfBytes && !pdfPath) {
      const saved = await arquivarDocumento(
        root,
        client.name,
        competencia,
        numeroArquivo,
        'pdf',
        pdfBytes,
      )
      if (saved) {
        pdfPath = saved.relativePath
        pdfHash = saved.sha256
      }
    }
    // XML sem PDF: gera o DANFSe auxiliar localmente para fechar o par.
    if (xmlBytes && !pdfBytes && !pdfPath) {
      try {
        const pdfBuf = await renderDanfsePdf({
          chaveAcesso: tomada.chaveAcesso,
          xml: xmlBytes.toString('utf8'),
        })
        const saved = await arquivarDocumento(
          root,
          client.name,
          competencia,
          numeroArquivo,
          'pdf',
          pdfBuf,
        )
        if (saved) {
          pdfPath = saved.relativePath
          pdfHash = saved.sha256
        }
      } catch {
        // PDF auxiliar é melhor esforço: o XML fiscal já garante o par mínimo.
      }
    }

    const payload = {
      clientId: input.clientId,
      chaveAcesso: tomada.chaveAcesso,
      numero: tomada.numero ?? existente?.numero ?? numeroArquivo,
      competencia,
      emitenteNome: tomada.emitenteNome ?? existente?.emitenteNome ?? null,
      emitenteDocumento: tomada.emitenteDocumento ?? existente?.emitenteDocumento ?? null,
      valorCentavos: tomada.valorCentavos ?? existente?.valorCentavos ?? null,
      situacao: tomada.situacao ?? existente?.situacao ?? 'coletada',
      xmlRelativePath: xmlPath,
      pdfRelativePath: pdfPath,
      xmlSha256: xmlHash,
      pdfSha256: pdfHash,
      origem: existente?.origem ?? 'api',
    }
    if (existente) {
      coletasRepo.upsert(db, payload)
      atualizadas += 1
    } else {
      coletasRepo.upsert(db, payload)
      novas += 1
    }
  }

  const tomadas = coletasRepo.listByClient(db, input.clientId)
  deps.audit('nfse.tomadas_buscadas', 'client', input.clientId, {
    encontradas: resposta.tomadas.length,
    novas,
    atualizadas,
    simulado,
    ambiente,
    competencia: input.competencia ?? null,
  })
  return { encontradas: resposta.tomadas.length, novas, atualizadas, simulado, tomadas }
}

export interface ImportarTomadaArquivoInput {
  clientId: string
  fileName: string
  bytes: Buffer
}

function extrairChave(texto: string): string | null {
  const m =
    texto.match(/chave[^0-9]*(\d{44})/i) ??
    texto.match(/Id[^0-9A-Z]*([0-9]{44})/) ??
    texto.match(/(\d{44})/)
  return m?.[1] ?? null
}

function extrairCompetenciaXml(texto: string): string | null {
  const m =
    texto.match(/<(?:\w+:)?(?:dCompet|competencia|Competencia|d competência)[^>]*>([^<]*)<\//i) ??
    texto.match(/<(?:\w+:)?(?:dhEmi|dhEmi Tomada)[^>]*>([^<]*)<\//i)
  const raw = m?.[1]?.trim().slice(0, 10) ?? ''
  const yyyymm = raw.match(/^(19|20)\d{2}-(0[1-9]|1[0-2])/)
  if (yyyymm) return yyyymm[0]!
  const ddmmyyyy = raw.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (ddmmyyyy) return `${ddmmyyyy[1]}-${ddmmyyyy[2]}`
  return null
}

/**
 * Importa um arquivo avulso (XML ou PDF) para as Entradas.
 * Se for XML com chave válida e ainda sem PDF, gera o DANFSe auxiliar para
 * que o par PDF+XML fique disponível no acervo.
 */
export async function importarArquivo(
  db: AppDatabase,
  deps: TomadasDeps,
  input: ImportarTomadaArquivoInput,
) {
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  if (!input.bytes || input.bytes.length === 0) throw new AppError('VALIDATION', 'Arquivo vazio')
  const client = getClient(db, input.clientId)
  if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')

  const ext = (input.fileName.split('.').pop() ?? '').toLowerCase()
  if (ext !== 'xml' && ext !== 'pdf') {
    throw new AppError('VALIDATION', 'Formato nao suportado (use XML ou PDF)')
  }
  const hash = sha256Hex(input.bytes)
  const texto = ext === 'xml' ? input.bytes.toString('utf8') : ''
  const chaveReal = ext === 'xml' ? extrairChave(texto) : null
  const situacao = chaveReal ? 'coletada' : 'rascunho_nao_fiscal'
  const competencia = sanitizeCompetencia(
    ext === 'xml' ? extrairCompetenciaXml(texto) : null,
    competenciaCorrente(),
  )
  const numeroBase = (input.fileName.replace(/\.[^.]+$/, '') || 'tomada').slice(0, 60)
  const numero = chaveReal
    ? numeroParaArquivo({ chaveAcesso: chaveReal, numero: numeroBase })
    : `rascunho-${hash.slice(0, 12)}`
  const chave =
    chaveReal ??
    `RASCUNHO-${hash.slice(0, 40).toUpperCase()}-${randomUUID().slice(0, 8).toUpperCase()}`
  const existente = chaveReal ? coletasRepo.getByChave(db, input.clientId, chaveReal) : null

  const root = deps.getSettings().filesRoot?.path
  let xmlPath = existente?.xmlRelativePath ?? null
  let pdfPath = existente?.pdfRelativePath ?? null
  let xmlHash = existente?.xmlSha256 ?? null
  let pdfHash = existente?.pdfSha256 ?? null

  const arch = await arquivarDocumento(
    root,
    client.name,
    competencia,
    numero,
    ext as 'xml' | 'pdf',
    input.bytes,
  )
  if (arch) {
    if (ext === 'xml') {
      xmlPath = arch.relativePath
      xmlHash = arch.sha256
    } else {
      pdfPath = arch.relativePath
      pdfHash = arch.sha256
    }
  }

  // Fecha o par: XML recém-importado sem PDF ganha o DANFSe auxiliar.
  if (ext === 'xml' && !pdfPath) {
    try {
      const pdfBuf = await renderDanfsePdf({ chaveAcesso: chave ?? undefined, xml: texto })
      const saved = await arquivarDocumento(root, client.name, competencia, numero, 'pdf', pdfBuf)
      if (saved) {
        pdfPath = saved.relativePath
        pdfHash = saved.sha256
      }
    } catch {
      /* melhor esforço */
    }
  }

  const created = coletasRepo.upsert(db, {
    clientId: input.clientId,
    chaveAcesso: chave,
    numero,
    competencia,
    emitenteNome: existente?.emitenteNome ?? null,
    emitenteDocumento: existente?.emitenteDocumento ?? null,
    valorCentavos: existente?.valorCentavos ?? null,
    situacao,
    xmlRelativePath: xmlPath,
    pdfRelativePath: pdfPath,
    xmlSha256: xmlHash,
    pdfSha256: pdfHash,
    origem: existente?.origem ?? 'import',
  })
  deps.audit('nfse.coleta_imported', 'nfse_collected_note', created.id, {
    clientId: input.clientId,
    kind: ext,
    situacao,
    direcao: TOMADAS_DIRECAO,
    parCompleto: Boolean(xmlPath && pdfPath),
  })
  return created
}
