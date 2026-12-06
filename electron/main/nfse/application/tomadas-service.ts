import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AppDatabase } from '../../db/database'
import type { AppSettings } from '@shared/types'
import { AppError } from '../../errors'
import { getClient } from '../../db/repositories/clients'
import * as certificatesRepo from '../../db/repositories/certificates'
import * as coletasRepo from '../../db/repositories/nfse-collected-notes'
import {
  buildNfseRelativePath,
  parseNfseDirecaoFromPath,
  storeCanonicalFile,
  type NfseDirecao,
} from '../infrastructure/canonical-file-store'
import { classificarDirecao, type NfseDirecaoFiscal } from '../domain/direcao-policy'
import { resolveVerified } from '../../files/storage'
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
    /** DANFSe oficial do ADN (padrão nacional). Ausente em testes/spikes. */
    obterDocumento?(
      chave: string,
      formato: 'xml' | 'pdf',
    ): Promise<{ status: number; bytesBase64?: string | null; raw?: unknown }>
  }
}

export interface BuscarTomadasInput {
  clientId: string
  /** Competência YYYY-MM — quando omitida, usa o mês corrente. */
  competencia?: string
  periodoInicio?: string
  periodoFim?: string
  limite?: number
  /** NSU inicial do ADN Contribuintes (0 = desde o início do acervo). */
  nsu?: number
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
  /** Certificado usado no mTLS (resolvido automaticamente quando não informado). */
  certificateId: string | null
  certificateLabel: string | null
  ambiente: SefinAmbiente
  /** Classificação fiscal das notas encontradas na distribuição. */
  direcoes: Record<NfseDirecaoFiscal, number>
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
  direcao: NfseDirecao = TOMADAS_DIRECAO,
): Promise<{ relativePath: string; sha256: string } | null> {
  if (!root) return null
  const relativePath = buildNfseRelativePath({
    clientFolder,
    competencia,
    numero: numeroArquivo,
    extension,
    // Notas emitidas pelo cliente vão para Saidas; indefinidas ficam em
    // Entradas (lado conservador) mas continuam sinalizadas no banco.
    direcao: direcao === 'saidas' ? SAIDAS_DIRECAO : TOMADAS_DIRECAO,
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

  const settings = deps.getSettings()
  const realTransport = settings.nfseRealTransportEnabled === true
  // Ambiente padrão acompanha as flags (antes a coleta sempre ia para
  // homologação mesmo com produção habilitada).
  const ambiente: SefinAmbiente =
    input.ambiente ??
    (settings.nfseProductionEnabled === true && realTransport ? 'producao' : 'homologacao')
  if (ambiente === 'producao') {
    if (!realTransport || settings.nfseProductionEnabled !== true) {
      throw new AppError('FORBIDDEN', 'Producao NFS-e desabilitada (fail-closed)')
    }
  }

  const tomadorDocumento = (client.document ?? '').replace(/\D/g, '')
  if (!tomadorDocumento) throw new AppError('VALIDATION', 'Cliente sem documento (tomador)')

  // A emissão já resolvia o certificado; a coleta não. Sem `certificateId`,
  // `resolveRealTransportFetch` devolve undefined e a busca vira simulada —
  // era exatamente o que acontecia com todas as flags ligadas.
  let certificateId = input.certificateId ?? null
  let certificateLabel: string | null = null
  if (!certificateId) {
    const certs = certificatesRepo.listCertificatesForClient(db, input.clientId)
    const valid = certs.filter((c) => c.status !== 'expired')
    const escolhido =
      valid.find((c) => c.hasPfx) ?? valid[0] ?? certs.find((c) => c.hasPfx) ?? certs[0]
    if (escolhido) {
      certificateId = escolhido.id
      certificateLabel = escolhido.label ?? null
    }
    if (realTransport && !escolhido?.hasPfx) {
      throw new AppError(
        'FORBIDDEN',
        escolhido
          ? 'O certificado vinculado não tem material PFX no cofre. Importe o certificado A1 com senha para consultar as entradas via mTLS.'
          : 'Nenhum certificado A1 vinculado à empresa. Importe/vincule um certificado com PFX no cofre antes de coletar notas.',
      )
    }
  }

  const gateway = deps.gatewayFactory
    ? deps.gatewayFactory(ambiente)
    : createGateway(
        ambiente,
        resolveRealTransportFetch({
          db,
          vault: deps.vault ?? null,
          certificateId,
          realTransportEnabled: realTransport,
        }),
      )

  const limite = input.limite ?? 50
  const nsuInicial = Number.isFinite(input.nsu) ? Math.max(0, Number(input.nsu ?? 0)) : 0
  let nsuAtual = nsuInicial
  const todas: TomadaConsultada[] = []
  let simulado = false
  // O ADN devolve lotes a partir de um NSU; percorre as páginas até esgotar
  // (ou atingir o limite) em vez de depender de um endpoint único de "tomadas".
  for (let pagina = 0; pagina < 20; pagina += 1) {
    const resposta = await gateway.consultarTomadas({
      tomadorDocumento,
      competencia: input.competencia,
      periodoInicio: input.periodoInicio,
      periodoFim: input.periodoFim,
      limite,
      nsu: nsuAtual,
      cnpjConsulta: tomadorDocumento,
    })
    if (resposta.status < 200 || resposta.status >= 300) {
      throw new AppError('UNAVAILABLE', `Busca de tomadas recusada: HTTP ${resposta.status}`)
    }
    const raw = (resposta.raw ?? {}) as Record<string, unknown>
    if (raw.simulado === true) simulado = true
    todas.push(...resposta.tomadas)
    const proximoNsu = Number(raw.ultimoNSU ?? raw.MaiorNSU ?? raw.maiorNSU)
    if (
      raw.semDados === true ||
      resposta.tomadas.length === 0 ||
      todas.length >= limite ||
      !Number.isFinite(proximoNsu) ||
      proximoNsu <= nsuAtual
    ) {
      break
    }
    nsuAtual = proximoNsu
  }

  const root = deps.getSettings().filesRoot?.path
  let novas = 0
  let atualizadas = 0
  const direcoes: Record<NfseDirecaoFiscal, number> = {
    entrada: 0,
    saida: 0,
    indefinida: 0,
  }

  for (const tomada of todas.slice(0, limite)) {
    if (!tomada.chaveAcesso || tomada.chaveAcesso.length < 20) continue
    const competencia = sanitizeCompetencia(
      tomada.competencia,
      input.competencia ?? competenciaCorrente(),
    )
    const numeroArquivo = numeroParaArquivo(tomada)
    const existente = coletasRepo.getByChave(db, input.clientId, tomada.chaveAcesso)

    const direcao: NfseDirecaoFiscal = classificarDirecao(client.document, tomada)
    direcoes[direcao] += 1
    const direcaoDestino: NfseDirecao = direcao === 'saida' ? 'saidas' : 'entradas'
    const caminhoAtual = existente?.xmlRelativePath ?? existente?.pdfRelativePath ?? null
    // Notas coletadas antes da classificação ficaram todas em Entradas.
    // Quando a direção correta é outra, regrava o par no segmento adequado.
    const precisaRealocar =
      Boolean(existente) &&
      parseNfseDirecaoFromPath(caminhoAtual) !== null &&
      parseNfseDirecaoFromPath(caminhoAtual) !== direcaoDestino
    const xmlBytes = decodeBase64(tomada.xmlBase64)
    let pdfBytes = decodeBase64(tomada.pdfBase64)
    let pdfOrigem: 'oficial' | 'auxiliar' | null = pdfBytes
      ? 'oficial'
      : (existente?.pdfOrigem ?? null)

    let xmlPath = existente?.xmlRelativePath ?? null
    let pdfPath = existente?.pdfRelativePath ?? null
    let xmlHash = existente?.xmlSha256 ?? null
    let pdfHash = existente?.pdfSha256 ?? null

    // PDF padrão nacional: o DANFSe oficial do ADN, não o auxiliar gerado
    // localmente. Busca quando o lote não trouxe o PDF ou quando o acervo só
    // tem o auxiliar. Falha de rede não inventa documento: cai para o auxiliar.
    if (!pdfBytes || (pdfOrigem === 'oficial' && existente?.pdfOrigem !== 'oficial')) {
      if (typeof gateway.obterDocumento === 'function') {
        try {
          const doc = await gateway.obterDocumento(tomada.chaveAcesso, 'pdf')
          if (doc.status >= 200 && doc.status < 300) {
            const oficial = decodeBase64(doc.bytesBase64)
            if (oficial && oficial.slice(0, 4).toString('ascii') === '%PDF') {
              pdfBytes = oficial
              pdfOrigem = 'oficial'
            }
          }
        } catch {
          // melhor esforço: o XML fiscal segue válido
        }
      }
    }

    // Completa o par: arquiva o que chegou, ainda não estava guardado ou
    // estava no segmento errado (classificação corrigida).
    if (xmlBytes && (!xmlPath || precisaRealocar)) {
      const saved = await arquivarDocumento(
        root,
        client.name,
        competencia,
        numeroArquivo,
        'xml',
        xmlBytes,
        direcaoDestino,
      )
      if (saved) {
        xmlPath = saved.relativePath
        xmlHash = saved.sha256
      }
    }
    if (
      pdfBytes &&
      (!pdfPath ||
        precisaRealocar ||
        (pdfOrigem === 'oficial' && existente?.pdfOrigem !== 'oficial'))
    ) {
      const saved = await arquivarDocumento(
        root,
        client.name,
        competencia,
        numeroArquivo,
        'pdf',
        pdfBytes,
        direcaoDestino,
      )
      if (saved) {
        pdfPath = saved.relativePath
        pdfHash = saved.sha256
      }
    }
    // XML sem PDF oficial: gera o DANFSe auxiliar localmente para fechar o par.
    // Também regenera PDFs auxiliares antigos (renderer evoluído) para que o
    // acervo reflita o padrão nacional atual, não a versão "em branco".
    if (
      xmlBytes &&
      !pdfBytes &&
      (!pdfPath || precisaRealocar || existente?.pdfOrigem === 'auxiliar')
    ) {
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
          direcao === 'saida' ? 'saidas' : 'entradas',
        )
        if (saved) {
          pdfPath = saved.relativePath
          pdfHash = saved.sha256
          pdfOrigem = 'auxiliar'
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
      direcao,
      pdfOrigem,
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
  const encontradas = todas.length
  deps.audit('nfse.tomadas_buscadas', 'client', input.clientId, {
    encontradas,
    novas,
    atualizadas,
    simulado,
    ambiente,
    nsuInicial,
    nsuFinal: nsuAtual,
    certificateId,
    direcoes,
    competencia: input.competencia ?? null,
  })
  return {
    encontradas,
    novas,
    atualizadas,
    simulado,
    certificateId,
    certificateLabel,
    ambiente,
    direcoes,
    tomadas,
  }
}

/**
 * Regenera o DANFSe local (padrão nacional, NT 008) a partir do XML já
 * arquivado. Usado pelo botão "Visualizar/Regenerar PDF" e para atualizar
 * PDFs auxiliares antigos sem precisar reprocessar o NSU.
 */
export async function regenerarPdfColeta(
  db: AppDatabase,
  deps: TomadasDeps,
  id: string,
): Promise<{ name: string; mime: string; bytesBase64: string; relativePath: string }> {
  const coleta = coletasRepo.getById(db, id)
  if (!coleta) throw new AppError('NOT_FOUND', 'Nota coletada não encontrada')
  if (!coleta.xmlRelativePath) throw new AppError('VALIDATION', 'XML não arquivado para esta nota')
  const root = deps.getSettings().filesRoot?.path
  if (!root) throw new AppError('UNAVAILABLE', 'Pasta de arquivos não configurada')
  const client = getClient(db, coleta.clientId)
  if (!client) throw new AppError('NOT_FOUND', 'Cliente não encontrado')
  const absolute = await resolveVerified(root, coleta.xmlRelativePath)
  const xml = await fs.readFile(absolute, 'utf8')
  const pdfBuf = await renderDanfsePdf({ chaveAcesso: coleta.chaveAcesso, xml })
  const numero = coleta.numero ?? coleta.chaveAcesso.slice(-12)
  const competencia = coleta.competencia ?? competenciaCorrente()
  const direcao: NfseDirecao = coleta.direcao === 'saida' ? 'saidas' : 'entradas'
  const saved = await arquivarDocumento(
    root,
    client.name,
    competencia,
    numero,
    'pdf',
    pdfBuf,
    direcao,
  )
  if (!saved) throw new AppError('UNAVAILABLE', 'Falha ao arquivar PDF regenerado')
  coletasRepo.upsert(db, {
    clientId: coleta.clientId,
    chaveAcesso: coleta.chaveAcesso,
    numero: coleta.numero,
    competencia: coleta.competencia,
    emitenteNome: coleta.emitenteNome,
    emitenteDocumento: coleta.emitenteDocumento,
    valorCentavos: coleta.valorCentavos,
    situacao: coleta.situacao,
    xmlRelativePath: coleta.xmlRelativePath,
    pdfRelativePath: saved.relativePath,
    xmlSha256: coleta.xmlSha256,
    pdfSha256: saved.sha256,
    direcao: coleta.direcao,
    pdfOrigem: 'auxiliar',
    origem: coleta.origem,
  })
  deps.audit('nfse.coleta_pdf_regenerated', 'nfse_collected_note', id, {
    direcao,
    pdfOrigem: 'auxiliar',
  })
  return {
    name: path.basename(saved.relativePath),
    mime: 'application/pdf',
    bytesBase64: pdfBuf.toString('base64'),
    relativePath: saved.relativePath,
  }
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
  const emitenteDocumentoXml =
    ext === 'xml'
      ? (texto.match(
          /<(?:[\w.-]+:)?(?:CNPJ|CPF)\b[^>]*>([^<]*)<\/(?:[\w.-]+:)?(?:CNPJ|CPF)>/i,
        )?.[1] ?? null)
      : null
  const direcao: NfseDirecaoFiscal =
    ext === 'xml'
      ? classificarDirecao(client.document, {
          emitenteDocumento: emitenteDocumentoXml,
          xmlBase64: input.bytes.toString('base64'),
        })
      : 'entrada' // importação manual de PDF destina-se explicitamente a Entradas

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
    direcao === 'saida' ? 'saidas' : 'entradas',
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
      const saved = await arquivarDocumento(
        root,
        client.name,
        competencia,
        numero,
        'pdf',
        pdfBuf,
        direcao === 'saida' ? 'saidas' : 'entradas',
      )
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
    emitenteDocumento: existente?.emitenteDocumento ?? emitenteDocumentoXml,
    valorCentavos: existente?.valorCentavos ?? null,
    situacao,
    xmlRelativePath: xmlPath,
    pdfRelativePath: pdfPath,
    xmlSha256: xmlHash,
    pdfSha256: pdfHash,
    direcao,
    pdfOrigem: ext === 'xml' && pdfPath ? 'auxiliar' : null,
    origem: existente?.origem ?? 'import',
  })
  deps.audit('nfse.coleta_imported', 'nfse_collected_note', created.id, {
    clientId: input.clientId,
    kind: ext,
    situacao,
    direcao,
    parCompleto: Boolean(xmlPath && pdfPath),
  })
  return created
}
