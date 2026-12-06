import type { AppDatabase } from '../../db/database'
import type { AppSettings } from '@shared/types'
import { gunzipSync } from 'node:zlib'
import { AppError } from '../../errors'
import { getClient } from '../../db/repositories/clients'
import * as profilesRepo from '../../db/repositories/nfse-service-profiles'
import * as taxSettingsRepo from '../../db/repositories/nfse-tax-settings'
import * as certificatesRepo from '../../db/repositories/certificates'
import * as notesRepo from '../../db/repositories/nfse-notes'
import * as sequencesRepo from '../../db/repositories/nfse-sequences'
import { isPrestadorFiscalCompleto, normalizePortalError } from '@shared/nfse-emissao'
import * as jobsRepo from '../../db/repositories/nfse-jobs'
import { validateCompetencia } from '../domain/competencia-policy'
import { validateSerie, validateNDps } from '../domain/numbering-policy'
import { validateCpfCnpj, validateDpsId, validateEmail } from '../domain/validation-policy'
import { emitirSchema, previewSchema, type EmitirInput } from '../domain/emitir-schema'
import {
  validateFiscalEnquadramento,
  validateValores,
  validateObra,
} from '../domain/fiscal-values-policy'
import { acquireCertificateLease, releaseCertificateLease } from '../../db/repositories/nfse-leases'
import {
  createGateway,
  resolveRealTransportFetch,
  type SefinAmbiente,
} from '../infrastructure/sefin-adapter'
import { signDpsXml, buildVaultSigner } from '../infrastructure/vault-signer'
import { getCertificateRow } from '../../db/repositories/certificates'
import { buildDpsXml, validateDpsXmlStructure, NFSE_VERSIONS } from '../infrastructure/dps-builder'
import { buildNfseRelativePath, storeCanonicalFile } from '../infrastructure/canonical-file-store'
import { renderDanfsePdf } from '../infrastructure/danfse-renderer'
import { validateXmlAgainstXsd, createPythonXsdValidator } from '../infrastructure/xsd-validator'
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
  vault: unknown
}

function resolvePrestador(
  db: AppDatabase,
  client: { id?: string; document: string; name: string },
  clientId: string,
): {
  cnpj: string
  xNome: string
  cMun: string
  uf: string
  im?: string | null
  regime: string
} {
  const doc = (client.document ?? '').replace(/\D/g, '')
  const tax = taxSettingsRepo.getByClient(db, clientId)
  const cMun = (tax?.prestadorCMun ?? '').replace(/\D/g, '')
  const uf = (tax?.prestadorUf ?? '').trim().toUpperCase()
  const im = tax?.prestadorInscricaoMunicipal?.trim() || null
  const regime = tax?.regimeTributario ?? 'simples_nacional'

  // Validação idêntica à do cadastro e do IPC de habilitação.
  if (!isPrestadorFiscalCompleto(cMun, uf)) {
    throw new AppError(
      'VALIDATION',
      'Cadastro fiscal incompleto: informe o município (cMun IBGE) e UF do prestador em Configurações fiscais. Emissão bloqueada para evitar DPS inválida.',
    )
  }

  return {
    cnpj: doc,
    xNome: client.name ?? 'Prestador',
    cMun,
    uf,
    im,
    regime,
  }
}

/**
 * Guarda de competência para Fortaleza (IBGE 2304400), conforme Comunicado
 * SEFIN nº 06/2026 (republicado em 28/10/2026): ME/EPP Simples emitem no
 * Emissor Nacional a partir da competência 2026-11; demais contribuintes a
 * partir de 2026-12. Competências anteriores permanecem no emissor próprio
 * do ISS Fortaleza. A regra é aplicada apenas quando o prestador é de
 * Fortaleza; outros municípios seguem a validação normal do SNNFS-e.
 */
function assertFortalezaCompetencia(
  competencia: string,
  prestadorCMun: string,
  regime: string,
): void {
  if (prestadorCMun !== '2304400') return
  const simples = regime === 'simples_nacional' || regime === 'mei'
  const limite = simples ? '2026-11' : '2026-12'
  if (competencia < limite) {
    const destino = simples ? 'ME/EPP/MEI do Simples Nacional' : 'demais contribuintes'
    throw new AppError(
      'VALIDATION',
      `Fortaleza (SEFIN 06/2026): para ${destino}, competências anteriores a ${limite} devem ser emitidas no emissor próprio do ISS Fortaleza (https://iss.fortaleza.ce.gov.br/grpfor/). Ajuste a competência ou use o portal municipal para essa nota.`,
    )
  }
}

export async function emitir(db: AppDatabase, deps: EmissionDeps, rawInput: unknown) {
  const parsed = emitirSchema.safeParse(rawInput)
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 3).map((i) => {
      const path = i.path?.length ? i.path.join('.') : ''
      return path ? `${path}: ${i.message}` : i.message
    })
    throw new AppError('VALIDATION', issues.join(' | ') || 'Entrada invalida')
  }
  const input: EmitirInput = parsed.data
  const settings = deps.getSettings()
  if (settings.nfseModuleEnabled !== true)
    throw new AppError('UNAVAILABLE', 'Modulo NFS-e desativado')
  if (!deps.isVaultUnlocked()) throw new AppError('FORBIDDEN', 'Cofre bloqueado')

  const client = getClient(db, input.clientId)
  if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')

  let certificateId = input.certificateId
  if (!certificateId) {
    const certs = certificatesRepo.listCertificatesForClient(db, input.clientId)
    const valid = certs.find((c) => c.status !== 'expired') ?? certs[0]
    if (!valid)
      throw new AppError('FORBIDDEN', 'Certificado obrigatorio (nenhum vinculado ao cliente)')
    certificateId = valid.id
  }
  if (!client.nfseEmissionEnabled)
    throw new AppError('FORBIDDEN', 'Emissao NFS-e nao habilitada para o cliente')

  // Fail-closed: gateway mock em produção é bloqueado; homologação exibe SIMULADO.
  const ambiente = (input.ambiente ?? 'homologacao') as SefinAmbiente

  // Trava dupla de produção (Fase 5, sem go-live): `producao` exige AMBAS as
  // flags + certificado/mandato (validados abaixo). Rollback de 1 linha =
  // desligar qualquer uma das flags rearma o fail-closed, antes de qualquer I/O.
  if (ambiente === 'producao') {
    if (settings.nfseRealTransportEnabled !== true || settings.nfseProductionEnabled !== true) {
      throw new AppError('FORBIDDEN', 'Producao NFS-e desabilitada (fail-closed)')
    }
  }

  validateCompetencia({ competencia: input.competencia, dhEmi: input.dhEmi })
  const dCompet = `${input.competencia}-01`
  const dhDate = Date.parse(input.dhEmi)
  if (!Number.isFinite(dhDate)) throw new AppError('VALIDATION', 'dhEmi invalida')
  if (dhDate > Date.now() + 5 * 60 * 1000) throw new AppError('VALIDATION', 'dhEmi no futuro')

  let version: ReturnType<typeof profilesRepo.resolveVersionByCompetence> = null
  if (input.profileId) {
    const profile = profilesRepo.getProfile(db, input.profileId)
    if (!profile) throw new AppError('NOT_FOUND', 'Perfil nao encontrado')
    if (profile.clientId !== input.clientId)
      throw new AppError('FORBIDDEN', 'Perfil nao pertence ao cliente')
    version = profilesRepo.resolveVersionByCompetence(db, input.profileId, input.competencia)
    if (!version)
      throw new AppError('NOT_FOUND', 'Versao de perfil nao encontrada para a competencia')
  }

  validateSerie(input.serie)

  // Tomador: valida documento + endereço conforme tipo
  if (input.tomador.tipo === 'identificado') {
    validateCpfCnpj(input.tomador.documento, { allowAlfanumericCnpj: true })
    validateEmail(input.tomador.email)
  }

  // Fiscal: valores + enquadramento + obra
  const regime = version
    ? ((version.payloadJson as Record<string, unknown> | null)?.regimeTributario as
        string | undefined)
    : undefined
  const tax = taxSettingsRepo.getByClient(db, input.clientId)
  const regimeEfetivo =
    typeof regime === 'string' ? regime : (tax?.regimeTributario ?? 'simples_nacional')
  validateFiscalEnquadramento({
    cTribNac: input.servico.cTribNac,
    cTribMun: input.servico.cTribMun,
    nbs: input.servico.nbs,
    cst: input.ibsCbs.cst,
    cClassTrib: input.ibsCbs.cClassTrib,
    cIndOp: input.ibsCbs.cIndOp,
    regimeTributario: regimeEfetivo,
  })
  const { vBC, vISS, vBC_IbsCbs, retencoes } = validateValores({
    vServ: input.valores.vServ,
    vDescIncond: input.valores.vDescIncond,
    vDescCond: input.valores.vDescCond,
    deducao: input.valores.deducao,
    pAliq: input.valores.pAliq,
    issRetido: input.valores.issRetido,
    tomadorTipo: input.tomador.tipo,
    retencoes: {
      pis: input.valores.pisAliq,
      cofins: input.valores.cofinsAliq,
      csll: input.valores.csllAliq,
      irrf: input.valores.irrfAliq,
      inss: input.valores.inssAliq,
      issRetidoAliq: input.valores.issRetidoAliq,
    },
  })
  validateObra(input.servico.cTribNac, input.obra)

  // Opcao B (decisao do dono): emissao direta com o certificado digital do proprio
  // cliente. Nao ha procuracao/mandato intermediario. Estrutura de procuracao removida.
  const mandatoId: string | null = null

  // Idempotência ANTES de alocar número: mesma intenção = mesmo job/dps
  const existingJob = jobsRepo.getByIdempotencyKey(db, input.idempotencyKey)
  if (existingJob && existingJob.status === 'done') return existingJob.resultJson
  const job = jobsRepo.create(db, {
    idempotencyKey: input.idempotencyKey,
    clientId: input.clientId,
    kind: 'nfse_emit',
    leiauteVersion: NFSE_VERSIONS.leiauteVersion,
    payloadJson: {
      competencia: input.competencia,
      serie: input.serie,
      profileVersion: version?.id ?? null,
    },
  })
  const acquired = jobsRepo.acquire(db, job.id, { leaseMs: 10 * 60 * 1000 })
  if (!acquired) throw new AppError('CONFLICT', 'Job em processamento (idempotencia)')
  acquireCertificateLease(db, { certificateId: certificateId, clientId: input.clientId })

  try {
    // Concilia a numeração com o portal nacional (NSU + último número) antes
    // de alocar. Sem transporte real o gateway devolve `sequencia: null`.
    const gatewaySync = createGateway(
      ambiente,
      resolveRealTransportFetch({
        db,
        vault: deps.vault,
        certificateId,
        realTransportEnabled: settings.nfseRealTransportEnabled === true,
      }),
    )
    const seqPortal =
      typeof gatewaySync.consultarSequencia === 'function'
        ? await gatewaySync.consultarSequencia(input.serie)
        : { sequencia: null }
    if (seqPortal.sequencia) {
      const alinhamento = sequencesRepo.sincronizarComPortal(db, {
        clientId: input.clientId,
        serie: input.serie,
        ambiente,
        leiaute: NFSE_VERSIONS.leiauteVersion,
        nsu: seqPortal.sequencia.nsu,
        ultimoNumeroPortal: seqPortal.sequencia.ultimoNumero,
      })
      deps.audit('nfse.sequence_aligned', 'nfse_client', input.clientId, {
        nsu: seqPortal.sequencia.nsu,
        serie: input.serie,
        local: alinhamento.local,
        portal: alinhamento.portal,
        alinhado: alinhamento.alinhado,
      })
    }

    const allocated = sequencesRepo.allocateNext(db, {
      clientId: input.clientId,
      serie: input.serie,
      ambiente,
      leiaute: NFSE_VERSIONS.leiauteVersion,
    })
    validateNDps(allocated.number)
    const nDps = allocated.number

    const prest = resolvePrestador(
      db,
      client as unknown as { id?: string; document: string; name: string },
      input.clientId,
    )
    assertFortalezaCompetencia(input.competencia, prest.cMun, prest.regime)
    const tomadorDoc =
      input.tomador.tipo === 'identificado'
        ? String(input.tomador.documento ?? '')
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '')
        : null
    if (tomadorDoc) validateCpfCnpj(tomadorDoc, { allowAlfanumericCnpj: true })

    const prestDocDigits = String(client.document ?? '').replace(/\D/g, '')
    const tipoInsc = prestDocDigits.length === 11 ? '1' : '2'
    const doc14 = prestDocDigits.padStart(14, '0').slice(-14)
    const dpsId = `DPS${prest.cMun}${tipoInsc}${doc14}${input.serie}${String(nDps).padStart(15, '0')}`
    validateDpsId(dpsId)

    const xml = buildDpsXml({
      dpsId,
      serie: input.serie,
      nDps,
      dCompet,
      dhEmi: input.dhEmi,
      tpAmb: ambiente === 'producao' ? '1' : '2',
      prestador: prest,
      tomador:
        input.tomador.tipo === 'identificado'
          ? {
              tipo: 'identificado',
              documento: String(input.tomador.documento ?? '')
                .trim()
                .toUpperCase()
                .replace(/[^A-Z0-9]/g, ''),
              nome: input.tomador.nome,
              cMun: input.tomador.cMun,
              uf: input.tomador.uf,
              cep: input.tomador.cep,
              logradouro: input.tomador.logradouro,
              numero: input.tomador.numero,
              complemento: input.tomador.complemento,
              bairro: input.tomador.bairro,
              municipio: input.tomador.municipio,
              email: input.tomador.email,
            }
          : input.tomador.tipo === 'exterior'
            ? {
                tipo: 'exterior',
                nome: input.tomador.nome,
                nifExterior: input.tomador.nifExterior,
                paisISO2: input.tomador.paisISO2,
              }
            : { tipo: 'nao_identificado' },
      cTribNac: input.servico.cTribNac,
      cTribMun: input.servico.cTribMun,
      cLocPrestacao: input.servico.cLocPrestacao,
      nbs: input.servico.nbs,
      xDesc: input.servico.xDesc,
      vServ: input.valores.vServ,
      vDescIncond: input.valores.vDescIncond,
      vDescCond: input.valores.vDescCond,
      deducao: input.valores.deducao,
      vBC,
      pAliq: input.valores.pAliq,
      vISS,
      issRetido: input.valores.issRetido,
      cst: input.ibsCbs.cst,
      cClassTrib: input.ibsCbs.cClassTrib,
      cIndOp: input.ibsCbs.cIndOp,
      obra: input.obra as Record<string, string | null | undefined> | null,
      observacao: input.observacao,
      indDest: input.indDest,
      dest: input.dest as Record<string, string | null | undefined> | null,
      interm: input.interm as Record<string, string | null | undefined> | null,
      subst: input.subst ?? null,
      cMotivoEmisTI: input.cMotivoEmisTI ?? null,
      chNFSeRej: input.chNFSeRej ?? null,
      comExt: input.comExt as Record<string, string | null | undefined> | null,
      vAjusteBCIBSCBSComExt: input.vAjusteBCIBSCBSComExt ?? null,
    })
    validateDpsXmlStructure(xml)

    // Validação XSD: fail-closed em produção/transporte real/strict; warn em simulado sem engine real.
    const xsdResult = await validateXmlAgainstXsd(
      xml,
      {
        ambiente,
        schemaName: 'dps',
        schemaVersion: NFSE_VERSIONS.xsdVersion ?? NFSE_VERSIONS.leiauteVersion,
        schemaHash: NFSE_VERSIONS.xsdPackageHash ?? null,
      },
      {
        realValidator:
          process.env.NFSE_XSD_DISABLE === '1' ||
          process.env.VITEST === 'true' ||
          process.env.NODE_ENV === 'test'
            ? undefined
            : (createPythonXsdValidator() ?? undefined),
      },
    )
    if (!xsdResult.ok) {
      const strict =
        ambiente === 'producao' ||
        settings.nfseRealTransportEnabled === true ||
        process.env.NFSE_XSD_STRICT === '1'
      if (strict || xsdResult.validatedByRealEngine) {
        const first = xsdResult.issues[0]
        throw new AppError(
          xsdResult.validatedByRealEngine ? 'VALIDATION' : 'UNAVAILABLE',
          `Validação XSD falhou (${xsdResult.schemaName}/${xsdResult.ambiente}): ${first?.code ?? 'XSD_ERROR'} ${first?.message ?? ''}`.trim(),
        )
      }
      deps.audit('nfse.xsd_placeholder_warn', 'nfse_emission', null, {
        ambiente,
        schemaName: xsdResult.schemaName,
        engine: xsdResult.engine,
        issue: xsdResult.issues[0]?.code ?? null,
      })
    }

    // Assinatura real via cofre quando houver material PFX; caso contrário
    // (homologação sem HSM) cai para assinatura simulada explícita.
    let signer: ((xml: string) => Promise<{ signedXml: string; thumbprint: string }>) | undefined
    try {
      const row = getCertificateRow(db, certificateId)
      if (row.pfxEnc && row.pfxPasswordEnc && deps.vault) {
        signer = buildVaultSigner(deps.vault as never, {
          certificateId,
          pfxEnc: row.pfxEnc,
          passwordEnc: row.pfxPasswordEnc,
        })
      }
    } catch {
      signer = undefined
    }
    const signed = await signDpsXml(deps.vault as never, certificateId, xml, {
      ambiente,
      signer,
    })
    if (!signed.thumbprint)
      throw new AppError('UNAVAILABLE', 'Assinatura sem thumbprint (fail-closed)')

    // Transporte real (Fase 2): mTLS com o PFX do cofre quando a flag está
    // ligada; desligada (default) = simulado explícito. O lease do certificado
    // já foi adquirido acima (emissão serializada por certificado/cliente).
    const gateway = createGateway(
      ambiente,
      resolveRealTransportFetch({
        db,
        vault: deps.vault,
        certificateId: certificateId,
        realTransportEnabled: settings.nfseRealTransportEnabled === true,
      }),
    )
    // Consulta pré-retry: DPS já existe no portal?
    try {
      const pre = await gateway.consultarDps(dpsId)
      if (pre.status === 200 && pre.chaveAcesso) {
        throw new AppError('CONFLICT', 'DPS ja existe no portal (idempotencia)')
      }
    } catch (e) {
      if (e instanceof AppError && e.message.includes('ja existe')) throw e
      // rede/404 = segue para emissão
    }

    const response = await gateway.emitirDps(signed.signedXml, {
      clientId: input.clientId,
      dpsId,
      ambiente,
      idempotencyKey: input.idempotencyKey,
      thumbprint: signed.thumbprint,
    })
    if (response.status < 200 || response.status >= 300) {
      const erro = normalizePortalError({
        codigo: response.codigo ?? `HTTP_${response.status}`,
        mensagem: response.mensagem ?? `Falha na emissão: HTTP ${response.status}`,
        ...(typeof response.raw === 'object' && response.raw !== null
          ? (response.raw as Record<string, unknown>)
          : {}),
      })
      const notaRejeitada = notesRepo.create(db, {
        dpsId,
        clientId: input.clientId,
        chaveAcesso: null,
        protocolo: null,
        competencia: input.competencia,
        dCompet,
        dhEmi: input.dhEmi,
        situacao: 'rejeitada',
        situacaoEvento: 'rejeitada',
        erroNormalizado: erro as unknown as Record<string, unknown>,
        draftPayload: rawInput as Record<string, unknown>,
        replacesNoteId: input.replacesNoteId ?? null,
        snapshotJson: { dpsId, ambiente, idempotencyKey: input.idempotencyKey },
      })
      notesRepo.addEvent(
        db,
        (notaRejeitada as { id: string }).id,
        'rejeicao',
        1,
        erro as unknown as Record<string, unknown>,
      )
      deps.audit('nfse.rejected', 'nfse_note', (notaRejeitada as { id: string }).id, {
        clientId: input.clientId,
        codigo: erro.codigo,
        campo: erro.campo,
        dpsId,
      })
      throw new AppError('UNAVAILABLE', `${erro.codigo}: ${erro.mensagem}`)
    }
    if (
      response.raw &&
      typeof response.raw === 'object' &&
      (response.raw as Record<string, unknown>).simulado === true &&
      ambiente === 'producao'
    ) {
      throw new AppError('UNAVAILABLE', 'Resposta simulada em producao (fail-closed)')
    }

    const note = notesRepo.create(db, {
      dpsId,
      clientId: input.clientId,
      chaveAcesso: response.chaveAcesso ?? null,
      protocolo: response.protocolo ?? null,
      competencia: input.competencia,
      dCompet,
      dhEmi: input.dhEmi,
      situacao: ambiente === 'producao' ? 'autorizada' : 'homologada',
      draftPayload: rawInput as Record<string, unknown>,
      erroNormalizado: null,
      replacesNoteId: input.replacesNoteId ?? null,
      snapshotJson: {
        leiauteVersion: NFSE_VERSIONS.leiauteVersion,
        ntVersion: NFSE_VERSIONS.ntVersion,
        catalogVersion: `${NFSE_VERSIONS.anexoViVersion}/${NFSE_VERSIONS.anexoViiVersion}`,
        xsdPackageHash: NFSE_VERSIONS.xsdPackageHash,
        dpsId,
        vServ: input.valores.vServ,
        vBC,
        vISS,
        vBC_IbsCbs,
        retencoes,
        simplesSistematica: input.valores.simplesSistematica ?? null,
        xmlSha256: sha256Hex(signed.signedXml),
        thumbprint: signed.thumbprint,
        mandatoId: mandatoId,
        idempotencyKey: input.idempotencyKey,
      },
    })
    const noteId = (note as { id: string }).id
    const maxSeq = 0
    notesRepo.addEvent(db, noteId, 'emit', maxSeq + 1, {
      dpsId,
      chaveAcessoHash: response.chaveAcesso ? sha256Hex(response.chaveAcesso) : null,
      ambiente,
    })

    // Tenta recuperar o XML oficial da NFS-e (root <NFSe>) retornado pelo portal,
    // para que o DANFSe local seja idêntico ao padrão nacional. Cai para o DPS
    // assinado quando o portal não devolver o XML (homologação/simulado).
    const rawObj =
      typeof response.raw === 'object' && response.raw !== null
        ? (response.raw as Record<string, unknown>)
        : {}
    const nfseGzip = (rawObj.nfseXmlGZipB64 ??
      rawObj.NfseXmlGZipB64 ??
      rawObj.NFSeXmlGZipB64) as string | undefined
    let nfseXml = signed.signedXml
    if (typeof nfseGzip === 'string' && nfseGzip) {
      try {
        nfseXml = gunzipSync(Buffer.from(nfseGzip, 'base64')).toString('utf8')
      } catch {
        nfseXml = signed.signedXml
      }
    }
    const root = settings.filesRoot?.path
    if (root) {
      try {
        const xmlPath = buildNfseRelativePath({
          clientFolder: client.name,
          competencia: input.competencia,
          numero: nDps,
          extension: 'xml',
          direcao: 'saidas',
        })
        await storeCanonicalFile(root, xmlPath, Buffer.from(nfseXml, 'utf8'))
        notesRepo.addDocument(db, noteId, 'xml', xmlPath, sha256Hex(nfseXml), true)
        const pdfBuf = await renderDanfsePdf({ note, xml: nfseXml })
        const pdfPath = buildNfseRelativePath({
          clientFolder: client.name,
          competencia: input.competencia,
          numero: nDps,
          extension: 'pdf',
          direcao: 'saidas',
        })
        await storeCanonicalFile(root, pdfPath, pdfBuf)
        notesRepo.addDocument(db, noteId, 'pdf', pdfPath, sha256Hex(pdfBuf), false)
      } catch (error) {
        notesRepo.updateStatus(db, noteId, 'falha_armazenamento')
        deps.audit('nfse.file_store_failed', 'nfse_note', noteId, {
          error: error instanceof Error ? error.message : String(error),
          failClosed: true,
        })
        throw new AppError(
          'UNAVAILABLE',
          'Falha ao gravar acervo canonico (fail-closed, sem DANFSe)',
        )
      }
    }

    jobsRepo.complete(db, job.id, { noteId, dpsId, chaveAcesso: response.chaveAcesso ?? null })

    deps.audit('nfse.emitted', 'nfse_note', noteId, {
      clientId: input.clientId,
      dpsId,
      chaveAcessoHash: response.chaveAcesso ? sha256Hex(response.chaveAcesso) : null,
      mandatoId: mandatoId,
      idempotencyKey: input.idempotencyKey,
      ambiente,
    })
    releaseCertificateLease(db, certificateId, input.clientId)
    return {
      note,
      dpsId,
      chaveAcesso: response.chaveAcesso ?? null,
      protocolo: response.protocolo ?? null,
    }
  } catch (error) {
    try {
      releaseCertificateLease(db, certificateId, input.clientId)
    } catch {
      // best effort no release
    }
    jobsRepo.fail(db, job.id, error instanceof Error ? error.message : String(error))
    throw error
  }
}

export async function preview(db: AppDatabase, deps: EmissionDeps, rawInput: unknown) {
  const parsed = previewSchema.safeParse(rawInput)
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 3).map((i) => {
      const path = i.path?.length ? i.path.join('.') : ''
      return path ? `${path}: ${i.message}` : i.message
    })
    throw new AppError('VALIDATION', issues.join(' | ') || 'Entrada invalida')
  }
  const input = parsed.data as EmitirInput
  const client = getClient(db, input.clientId)
  if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
  const version = input.profileId
    ? profilesRepo.resolveVersionByCompetence(db, input.profileId, input.competencia)
    : null
  // Prévia não bloqueia se a versão vigente não existir: cai para o
  // regime/cadastro da empresa. Apenas aviso (sem erro fatal).
  const regimeFromVersion = (version?.payloadJson as Record<string, unknown> | null)
    ?.regimeTributario
  const taxPrev = taxSettingsRepo.getByClient(db, input.clientId)
  const regimePreview =
    regimeFromVersion === 'imune_isento'
      ? 'imune_isento'
      : typeof regimeFromVersion === 'string'
        ? regimeFromVersion
        : (taxPrev?.regimeTributario ?? 'simples_nacional')
  const prestCMunPrev = (taxPrev?.prestadorCMun ?? '').replace(/\D/g, '')
  if (/^\d{7}$/.test(prestCMunPrev)) {
    assertFortalezaCompetencia(input.competencia, prestCMunPrev, regimePreview)
  }
  validateFiscalEnquadramento({
    cTribNac: input.servico.cTribNac,
    cTribMun: input.servico.cTribMun,
    nbs: input.servico.nbs,
    cst: input.ibsCbs.cst,
    cClassTrib: input.ibsCbs.cClassTrib,
    cIndOp: input.ibsCbs.cIndOp,
    regimeTributario: regimePreview,
  })
  const { vBC, vISS, vBC_IbsCbs, retencoes } = validateValores({
    vServ: input.valores.vServ,
    vDescIncond: input.valores.vDescIncond,
    vDescCond: input.valores.vDescCond,
    deducao: input.valores.deducao,
    pAliq: input.valores.pAliq,
    issRetido: input.valores.issRetido,
    tomadorTipo: input.tomador.tipo,
    retencoes: {
      pis: input.valores.pisAliq,
      cofins: input.valores.cofinsAliq,
      csll: input.valores.csllAliq,
      irrf: input.valores.irrfAliq,
      inss: input.valores.inssAliq,
      issRetidoAliq: input.valores.issRetidoAliq,
    },
  })
  void vBC
  void vISS
  void vBC_IbsCbs
  return {
    ok: true,
    version: version?.id ?? null,
    dCompet: `${input.competencia}-01`,
    vBC,
    vISS,
    vBC_IbsCbs,
    retencoes,
  }
}

export async function reemitir(
  db: AppDatabase,
  deps: EmissionDeps,
  rawInput: {
    noteId: string
    motivo: string
    xMotivo: string
    ambiente?: 'producao' | 'homologacao'
    certificateId?: string
  },
) {
  const { validateSubstitutionMotive } = await import('../domain/substitution-policy')
  validateSubstitutionMotive(rawInput.motivo)
  if (!rawInput.xMotivo || rawInput.xMotivo.trim().length < 4) {
    throw new AppError('VALIDATION', 'xMotivo obrigatorio (4-500 chars)')
  }
  const note = notesRepo.getById(db, rawInput.noteId)
  if (!note) throw new AppError('NOT_FOUND', 'Nota nao encontrada')
  if (!note.chaveAcesso) throw new AppError('CONFLICT', 'Nota sem chave nao pode ser substituida')
  // Substituição = evento no portal + nova DPS (nova emissão). Aqui registramos a intenção auditada;
  // a nova DPS deve ser emitida via emitir() com replacesNoteId vinculado, nunca dpsId + "-RE".
  // GAP F0+2: fluxo completo Anexo II não implementado. Propagamos ambiente/cert quando fornecidos
  // (compat); sem certificateId, mantém simulado em homologação e fail-closed em produção.
  const ambiente = rawInput.ambiente ?? 'homologacao'
  const fetchImpl = resolveRealTransportFetch({
    db,
    vault: deps.vault ?? null,
    certificateId: rawInput.certificateId ?? null,
    realTransportEnabled: deps.getSettings().nfseRealTransportEnabled === true,
  })
  if (ambiente === 'producao' && !fetchImpl) {
    throw new AppError(
      'UNAVAILABLE',
      'Reemissao/substituicao em producao requer transporte mTLS (certificado + nfseRealTransportEnabled). Fluxo completo Anexo II nao implementado neste handler.',
    )
  }
  const gateway = createGateway(ambiente, fetchImpl)
  const evt = await gateway.registrarEvento(note.chaveAcesso, '105102', {
    motivo: rawInput.motivo,
    xMotivo: rawInput.xMotivo,
  })
  if (evt.status < 200 || evt.status >= 300)
    throw new AppError('UNAVAILABLE', 'Evento de substituicao recusado')
  const seq = 1
  try {
    notesRepo.addEvent(db, note.id, '105102', seq, {
      motivo: rawInput.motivo,
      xMotivo: rawInput.xMotivo,
    })
  } catch {
    const events = notesRepo.listByClient(db, note.clientId)
    void events
  }
  deps.audit('nfse.substituicao_solicitada', 'nfse_note', note.id, { motivo: rawInput.motivo })
  return { note, evento: evt }
}
