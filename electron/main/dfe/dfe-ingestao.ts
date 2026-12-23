import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AppDatabase } from '../db/database'
import { chaveDfeValida } from './dfe-chave'
import {
  assertSafeXml,
  verifyDfeXmlSignature,
  type DfeSignatureOptions,
  type DfeSignedElement,
  type NfeSignatureResult,
} from './dfe-xml-security'
import {
  parseEvento,
  parseProcNFe,
  modeloFromChave,
  raizXmlDfe,
  RET_EVENTO_CSTAT_SUCESSO,
  type DfeEventoParseado,
  type DfeResumo,
} from './dfe-parser'
import { companyOwnsCnpj, loadDfeCompanyOwnership, resolveDfeOwnerCompanyId } from './dfe-ownership'
import { saveInboxRawXml, saveRawXml, type StoredXml } from './dfe-storage'
import { DFE_INBOX_PARSER_VERSION, type DfeInboxItem } from './repositories/dfe-inbox'
import * as inboxRepo from './repositories/dfe-inbox'
import * as docRepo from './repositories/dfe-documents'
import {
  absorverEventoDfe,
  type DfeEventoConfirmacao,
  type EventoDfeAbsorvido,
} from './dfe-eventos'
import { statusDeXmlCompleto } from './dfe-status-policy'
import { DFE_MAX_XML_BYTES } from './dfe-http-limits'

/**
 * PONTO ÚNICO de ingestão de XML fiscal DF-e (NF-e/NFC-e, demais modelos e
 * eventos).
 *
 * Ordem de validação (sempre a mesma, antes de qualquer gravação):
 *  1. formato: XML textual não vazio começando por `<` e chave de acesso com
 *     44 dígitos + DV módulo-11 (pré-checagem sem parse quando a chave é
 *     extraível do texto);
 *  2. limites de bytes e DOCTYPE/ENTITY (billion laughs);
 *  3. parse seguro (xmldom só depois de 1–2) e chave definitiva do parser
 *     (formato + DV de novo, agora sobre o que o parser leu);
 *  4. XMLDSig do documento E do evento (digest + RSA + validade do
 *     certificado + CNPJ do CN);
 *  5. posse: emitente (SAÍDA/importação própria), polos (distribuição) ou
 *     evento (documento da empresa; autor/emitente da chave com vínculo);
 *  6. gravação por repositório (`saveRawXml` + `docRepo.upsert`), nunca direto;
 *  7. status apenas por `dfe-status-policy` (o upsert e o `updateStatus`
 *     aplicam `resolverStatusPersistido`).
 *
 * Falha determinística nunca é silenciosa: o chamador recebe motivo + detalhe
 * e encaminha para quarentena (inbox/quarentena durável ou estado retomável).
 */

export type DfeIngestaoMotivo =
  | 'xml_vazio'
  | 'xml_grande_demais'
  | 'formato_invalido'
  | 'xml_com_doctype'
  | 'xml_com_entity'
  | 'xml_invalido'
  | 'chave_invalida'
  | 'chave_divergente'
  | 'assinatura_invalida'
  | 'emitente_divergente'
  | 'documento_de_terceiro'
  | 'nao_classificavel'

export interface DfeIngestaoFalha {
  ok: false
  motivo: DfeIngestaoMotivo
  /** Texto curto, sem chave/CNPJ completos (a chave vai no campo próprio). */
  detalhe: string
  chaveAcesso: string | null
  /** Falha determinística do XML: quarentena. (Infra não passa por aqui.) */
  quarentena: boolean
}

export interface DfeDocumentoValidado {
  ok: true
  tipo: 'documento'
  chaveAcesso: string
  modelo: string
  resumo: DfeResumo
  assinatura: NfeSignatureResult
}

export interface DfeEventoValidado {
  ok: true
  tipo: 'evento'
  chaveAcesso: string
  modelo: string
  evento: DfeEventoParseado
  assinatura: NfeSignatureResult
}

export type DfeIngestaoValidada = DfeDocumentoValidado | DfeEventoValidado

export type DfePosse = 'emitente' | 'polos' | 'evento'

export interface ValidarXmlDfeInput {
  db: AppDatabase
  companyId: string
  xml: string
  /** Chave que o chamador já conhece (portal/chave recuperada): tem de bater. */
  chaveEsperada?: string | null
  /** Como provar posse do documento (default `polos`). */
  posse?: DfePosse
  /**
   * Em `polos`: exige que a empresa da consulta seja a dona (`consulta`,
   * default) ou aceita qualquer empresa cadastrada dona de um polo
   * (`qualquer` — distribuição roteia para a empresa dona real).
   */
  posseEmpresa?: 'consulta' | 'qualquer'
  /**
   * Exige XMLDSig mesmo em modelo sem assinatura obrigatória. Default: exige
   * para NF-e/NFC-e (55/65) e para TODO evento assinável (NF-e, CT-e, MDF-e,
   * GTV-e) — `resEvento` é resumo sem assinatura por natureza e não entra.
   * CT-e/MDF-e/GTV-e de documento continuam verificando quando a assinatura
   * está presente (nunca a ignora), mantendo o comportamento legado.
   */
  exigirAssinatura?: boolean
  /**
   * Importação LOCAL (acervo/portal): exige CNPJ no CN do certificado do
   * signatário. A cadeia ICP-Brasil não é validada em nenhum caso (o
   * certificado embutido é a âncora) — ver `dfe-xml-security`.
   */
  exigirCnpjNoCertificado?: boolean
  /** Teto de bytes (default 50 MB, o mesmo do armazenamento). */
  maxBytes?: number
}

export class DfeIngestaoError extends Error {
  readonly motivo: DfeIngestaoMotivo
  readonly chaveAcesso: string | null
  readonly detalhe: string
  constructor(falha: DfeIngestaoFalha) {
    super(`${falha.motivo}: ${falha.detalhe}`)
    this.name = 'DfeIngestaoError'
    this.motivo = falha.motivo
    this.chaveAcesso = falha.chaveAcesso
    this.detalhe = falha.detalhe
  }
}

function falha(
  motivo: DfeIngestaoMotivo,
  detalhe: string,
  chaveAcesso: string | null = null,
): DfeIngestaoFalha {
  return { ok: false, motivo, detalhe, chaveAcesso, quarentena: true }
}

function onlyDigits(v: string | null | undefined): string {
  return (v ?? '').replace(/\D/g, '')
}

/**
 * Código de quarentena do inbox para um motivo do ponto único. Mantém os
 * códigos históricos da UI (`attribution_mismatch`) para falhas de posse.
 */
export function motivoQuarentenaDfe(motivo: DfeIngestaoMotivo): string {
  if (motivo === 'documento_de_terceiro' || motivo === 'emitente_divergente') {
    return 'attribution_mismatch'
  }
  return motivo
}

/** Serviço do inbox DF-e a partir do modelo da chave/XML. */
export function servicoDoModelo(modelo: string | null | undefined): 'nfe' | 'cte' | 'mdfe' {
  const m = String(modelo ?? '')
  if (m === '57' || m === '67') return 'cte'
  if (m === '58' || m === '64') return 'mdfe'
  return 'nfe'
}

// ---------------------------------------------------------------------------
// Extração da chave SEM parse (fail-fast de formato/DV antes do xmldom)
// ---------------------------------------------------------------------------

const CHAVE_EM_TAG = /<(?:chNFe|chCTe|chCTeOS|chMDFe|chNF|chaveAcesso)>\s*(\d{44})\s*</i
const CHAVE_EM_ID_EVENTO = /\bId\s*=\s*"ID\d{6}(\d{44})\d{2}"/i
const CHAVE_EM_ID_DOC = /\bId\s*=\s*"(?:NFe|CTeOS|CTe|MDFe|GTVe)?(\d{44})"/i

/** Chave embutida no texto (melhor esforço, sem parse); null se não houver. */
export function extrairChaveDfeDoTexto(xml: string): string | null {
  const texto = xml ?? ''
  const m =
    texto.match(CHAVE_EM_TAG) ?? texto.match(CHAVE_EM_ID_EVENTO) ?? texto.match(CHAVE_EM_ID_DOC)
  return m?.[1] ?? null
}

/** Formato (44 dígitos) + DV módulo-11. Devolve a falha ou null quando válida. */
export function validarChaveDfe(chave: string | null | undefined): DfeIngestaoFalha | null {
  const d = onlyDigits(chave)
  if (!/^\d{44}$/.test(d)) {
    return falha('formato_invalido', 'chave de acesso ausente ou fora de 44 dígitos')
  }
  if (!chaveDfeValida(d)) {
    return falha('chave_invalida', 'dígito verificador (módulo-11) da chave inválido', d)
  }
  return null
}

// ---------------------------------------------------------------------------
// Classificação e posse
// ---------------------------------------------------------------------------

/**
 * Raízes de EVENTO (minúsculas). A classificação é pela RAIZ: um `<evento>`
 * embutido dentro de uma NF-e não transforma o documento em evento.
 */
const RAIZES_EVENTO = new Set([
  'proceventonfe',
  'proceventocte',
  'proceventocteos',
  'proceventomdfe',
  'evento',
  'eventocte',
  'eventocteos',
  'eventomdfe',
  'envevento',
  'retevento',
  'resevento',
])

/** `resEvento` é resumo de evento emitido pela SEFAZ: sem XMLDSig por natureza. */
const RAIZES_RESUMO_EVENTO = new Set(['resevento'])

/**
 * Resumos de DOCUMENTO emitidos pela SEFAZ (`resNFe`, `resCTe`, `resMDFe`):
 * também não carregam XMLDSig. O resumo nunca é promovido a documento
 * completo; ele só alimenta a fila de completude.
 */
const RAIZES_RESUMO_DOCUMENTO = new Set(['resnfe', 'rescte', 'resmdfe'])

function classificarPorRaiz(raiz: string | null): 'documento' | 'evento' | null {
  if (!raiz) return null
  return RAIZES_EVENTO.has(raiz) ? 'evento' : 'documento'
}

/** Raízes de documento cujo inf* é alvo de assinatura (para o escopo). */
const SIGNED_DOCUMENT_ELEMENTS = new Set(['infnfe', 'infcte', 'infcteos', 'infmdfe', 'infgtve'])

/** Autor do evento (CNPJ/CPF do infEvento do primeiro `evento`), se houver. */
export function autorEventoCnpj(xml: string): string | null {
  const bloco = xml.match(/<(?:\w+:)?evento\b[\s\S]*?<\/(?:\w+:)?evento>/i)?.[0] ?? xml
  const m = bloco.match(/<(?:\w+:)?(?:CNPJ|CPF)>\s*(\d{11,14})\s*<\//i)
  return m?.[1] ?? null
}

function polosDoResumo(resumo: DfeResumo): Array<string | null | undefined> {
  return [
    resumo.emitenteCnpj,
    resumo.destinatarioCnpj,
    resumo.tomadorCnpj,
    resumo.remetenteCnpj,
    resumo.expedidorCnpj,
    resumo.recebedorCnpj,
    resumo.proprietarioCnpj,
  ]
}

function resolverFalhaDePosse(
  db: AppDatabase,
  companyId: string,
  posse: DfePosse,
  chave: string,
  resumo: DfeResumo | null,
  posseEmpresa: 'consulta' | 'qualquer' = 'consulta',
): DfeIngestaoFalha | null {
  const ownership = loadDfeCompanyOwnership(db)
  if (posse === 'emitente') {
    if (!companyOwnsCnpj(ownership, companyId, chave.slice(6, 20))) {
      return falha(
        'emitente_divergente',
        'emitente da chave não é CNPJ do cadastro/vínculo explícito da empresa',
        chave,
      )
    }
    return null
  }
  if (posse === 'polos') {
    const owner = resolveDfeOwnerCompanyId(
      ownership,
      resumo ? polosDoResumo(resumo) : [chave.slice(6, 20)],
      companyId,
    )
    if (!owner || (posseEmpresa !== 'qualquer' && owner !== companyId)) {
      return falha(
        'documento_de_terceiro',
        'nenhum polo real do documento pertence à empresa',
        chave,
      )
    }
    return null
  }
  // Evento: documento já arquivado nesta empresa OU emitente da chave com
  // vínculo explícito. O CNPJ autodeclarado dentro do XML NÃO é prova de
  // posse (qualquer XML pode escrever qualquer autor): ele só é aceito depois
  // de a assinatura cobrir o bloco e o CNPJ do certificado bater com o autor
  // legítimo do tipo do evento (ver cnpjsEsperadosDaAssinatura).
  const doc = docRepo.getByChave(db, companyId, chave)
  if (doc) return null
  if (companyOwnsCnpj(ownership, companyId, chave.slice(6, 20))) return null
  return falha(
    'documento_de_terceiro',
    'evento sem documento na empresa e sem polo com vínculo',
    chave,
  )
}

/**
 * CNPJs aceitos no certificado do signatário.
 * - documento: sem override — a verificação usa o emitente do Id ASSINADO
 *   (nunca o do primeiro bloco global, que pode não ser o assinado);
 * - evento: o autor LEGÍTIMO pelo tipo, nunca o CNPJ autodeclarado no XML:
 *   manifestação (2102xx) = destinatário do documento; cancelamento/
 *   inutilização/demais = emitente da chave.
 * Lista vazia (destinatário desconhecido) recusa qualquer certificado com CNPJ.
 */
function cnpjsEsperadosDaAssinatura(
  db: AppDatabase,
  tipo: 'documento' | 'evento',
  chave: string,
  tpEvento: string | null,
): DfeSignatureOptions {
  if (tipo === 'documento') return {}
  if ((tpEvento ?? '').startsWith('21')) {
    const vinculado = docRepo.getByChaveAnyCompany(db, chave)
    const doc = vinculado ? docRepo.getById(db, vinculado.id) : null
    const destinatario = onlyDigits(doc?.destinatarioCnpj)
    return { expectedCnpjs: destinatario ? [destinatario] : [] }
  }
  return { expectedCnpjs: [chave.slice(6, 20)] }
}

/** Bloco DF-e (`evento*`/`retEvento*`) que contém o elemento assinado. */
function blocoEventoDoElemento(
  element: DfeSignedElement['element'],
): 'evento' | 'retevento' | null {
  let node = element.parentNode
  while (node && node.nodeType === 1) {
    const pai = node as unknown as DfeSignedElement['element']
    const local = (pai.localName || pai.nodeName.split(':').pop() || '').toLowerCase()
    if (local.startsWith('retevento')) return 'retevento'
    if (local.startsWith('evento')) return 'evento'
    node = node.parentNode
  }
  return null
}

/**
 * Subárvore verificada que o parser deve usar. Exige EXATAMENTE UMA:
 * - `infNFe/infCTe/infMDFe/infGTVe` assinado (documento);
 * - `infEvento` assinado dentro do bloco `<evento>` (nunca o do `retEvento`,
 *   que é a resposta da SEFAZ e não o evento a aplicar).
 */
function escolherEscopoAssinado(
  tipo: 'documento' | 'evento',
  assinados: DfeSignedElement[],
): DfeSignedElement | null {
  const unicos = new Map<string, DfeSignedElement>()
  for (const assinado of assinados) {
    if (tipo === 'evento') {
      if (assinado.localName !== 'infevento') continue
      if (blocoEventoDoElemento(assinado.element) !== 'evento') continue
    } else if (!SIGNED_DOCUMENT_ELEMENTS.has(assinado.localName)) {
      continue
    }
    unicos.set(`${assinado.localName}|${assinado.id}`, assinado)
  }
  return unicos.size === 1 ? ([...unicos.values()][0] ?? null) : null
}

// ---------------------------------------------------------------------------
// Porta de validação
// ---------------------------------------------------------------------------

export function validarXmlDfe(input: ValidarXmlDfeInput): DfeIngestaoValidada | DfeIngestaoFalha {
  const xml = typeof input.xml === 'string' ? input.xml : ''
  // 1. Formato + DV da chave (quando extraível sem parse).
  if (!xml.trim().startsWith('<')) {
    return falha('formato_invalido', 'conteúdo não é XML textual')
  }
  const chavePrevia = extrairChaveDfeDoTexto(xml)
  if (chavePrevia) {
    const dv = validarChaveDfe(chavePrevia)
    if (dv) return dv
  }
  // 2. Limites de bytes e DOCTYPE/ENTITY.
  const maxBytes = input.maxBytes ?? DFE_MAX_XML_BYTES
  if (Buffer.byteLength(xml, 'utf8') > maxBytes) {
    return falha('xml_grande_demais', `XML excede ${maxBytes} bytes`)
  }
  const safety = assertSafeXml(xml)
  if (!safety.ok) {
    return falha(
      safety.reason === 'doctype' ? 'xml_com_doctype' : 'xml_com_entity',
      safety.reason === 'doctype'
        ? 'XML com DOCTYPE (proibido)'
        : 'XML com ENTITY declarada (proibido)',
    )
  }
  // 3. Classificação pela RAIZ (nunca "contém <evento>") + parse inicial.
  const raiz = raizXmlDfe(xml)
  const tipo = classificarPorRaiz(raiz)
  if (!tipo) return falha('xml_invalido', 'XML ilegível (parse seguro nulo)')
  const resumoEvento = RAIZES_RESUMO_EVENTO.has(raiz ?? '')
  const resumoDocumento = tipo === 'documento' && RAIZES_RESUMO_DOCUMENTO.has(raiz ?? '')
  let evento = tipo === 'evento' ? parseEvento(xml) : null
  let resumo = tipo === 'documento' ? parseProcNFe(xml) : null
  if (tipo === 'evento' && !evento) {
    return falha('nao_classificavel', 'evento ilegível (parse nulo)')
  }
  if (tipo === 'documento' && !resumo?.chaveAcesso && !chavePrevia) {
    return falha('nao_classificavel', 'documento ilegível (parse nulo)')
  }
  // O parse inicial é só um atalho: um documento ambíguo (dois infNFe/emit)
  // pode falhar aqui e ainda ser validado pela subárvore assinada adiante.
  const chaveInicial = onlyDigits(evento?.chaveAcesso ?? resumo?.chaveAcesso ?? chavePrevia)
  const dv = validarChaveDfe(chaveInicial)
  if (dv) return dv

  // 4. XMLDSig: documento (NF-e/NFC-e sempre; demais quando presente) e
  //    evento assinável de QUALQUER modelo (CT-e/MDF-e/GTV-e inclusive).
  //    `resEvento` e os resumos de documento (`resNFe`/`resCTe`/`resMDFe`) são
  //    resumos da SEFAZ: não têm assinatura por natureza.
  const modelo = modeloFromChave(chaveInicial) || resumo?.modelo || ''
  const nfeLike = modelo === '55' || modelo === '65'
  const exigir =
    input.exigirAssinatura ?? (tipo === 'evento' ? !resumoEvento : nfeLike && !resumoDocumento)
  const temAssinatura = /<(?:\w+:)?Signature\b/.test(xml)
  const resumoNaoAssinavel = resumoEvento || resumoDocumento
  const assinatura: NfeSignatureResult = { ok: true }
  if ((exigir || temAssinatura) && !(resumoNaoAssinavel && !temAssinatura)) {
    const verificada = verifyDfeXmlSignature(xml, {
      ...cnpjsEsperadosDaAssinatura(input.db, tipo, chaveInicial, evento?.tpEvento ?? null),
      ...(input.exigirCnpjNoCertificado ? { exigirCnpjNoCertificado: true } : {}),
    })
    if (!verificada.ok) {
      return falha(
        'assinatura_invalida',
        `XMLDSig inválida (${verificada.reason ?? 'motivo desconhecido'})`,
        chaveInicial,
      )
    }
    if (temAssinatura || exigir) {
      const escopo = escolherEscopoAssinado(tipo, verificada.signed ?? [])
      if (!escopo) {
        return falha(
          'assinatura_invalida',
          'assinatura não cobre um único infNFe/infEvento do bloco',
          chaveInicial,
        )
      }
      // Amarra o PARSE à subárvore verificada: nenhum campo vem de bloco não
      // assinado (dois infNFe, evento embutido, retEvento, protNFe).
      if (tipo === 'evento') {
        evento = parseEvento(xml, escopo.element)
        if (!evento) return falha('nao_classificavel', 'evento assinado ilegível', chaveInicial)
        if (evento.blocosEvento > 1 || evento.blocosRetEvento > 1) {
          return falha(
            'nao_classificavel',
            'XML com mais de um bloco evento/retEvento',
            chaveInicial,
          )
        }
        const chaveEv = onlyDigits(evento.chaveAcesso)
        const dvEv = validarChaveDfe(chaveEv)
        if (dvEv) return dvEv
        if (input.chaveEsperada && chaveEv !== onlyDigits(input.chaveEsperada)) {
          return falha('chave_divergente', 'chave do evento diverge da chave solicitada', chaveEv)
        }
      } else {
        resumo = parseProcNFe(xml, escopo.element)
        if (!resumo?.chaveAcesso) {
          return falha('nao_classificavel', 'documento assinado ilegível', chaveInicial)
        }
        const chaveDoc = onlyDigits(resumo.chaveAcesso)
        const dvDoc = validarChaveDfe(chaveDoc)
        if (dvDoc) return dvDoc
        if (input.chaveEsperada && chaveDoc !== onlyDigits(input.chaveEsperada)) {
          return falha(
            'chave_divergente',
            'chave do documento diverge da chave solicitada',
            chaveDoc,
          )
        }
      }
    }
    return finalizarValidacao(input, tipo, evento, resumo, assinatura)
  }

  // Sem assinatura exigida nem presente.
  if (tipo === 'evento') {
    if (evento && (evento.blocosEvento > 1 || evento.blocosRetEvento > 1)) {
      return falha('nao_classificavel', 'XML com mais de um bloco evento/retEvento', chaveInicial)
    }
  } else {
    // Documento legado sem assinatura: um único bloco inf* para não ser ambíguo.
    const blocos = (xml.match(/<(?:\w+:)?(?:infNFe|infCTe|infCTeOS|infMDFe|infGTVe)\b/gi) ?? [])
      .length
    if (blocos > 1) {
      return falha(
        'nao_classificavel',
        'documento sem assinatura com mais de um bloco inf*',
        chaveInicial,
      )
    }
  }
  return finalizarValidacao(input, tipo, evento, resumo, assinatura)
}

function finalizarValidacao(
  input: ValidarXmlDfeInput,
  tipo: 'documento' | 'evento',
  evento: DfeEventoParseado | null,
  resumo: DfeResumo | null,
  assinatura: NfeSignatureResult,
): DfeIngestaoValidada | DfeIngestaoFalha {
  const chave = onlyDigits(evento?.chaveAcesso ?? resumo?.chaveAcesso)
  const dv = validarChaveDfe(chave)
  if (dv) return dv
  if (input.chaveEsperada && chave !== onlyDigits(input.chaveEsperada)) {
    return falha('chave_divergente', 'chave do XML diverge da chave solicitada', chave)
  }
  if (tipo === 'documento' && !resumo) {
    return falha('nao_classificavel', 'documento ilegível (parse nulo)', chave)
  }
  const modelo = modeloFromChave(chave) || resumo?.modelo || ''
  const posse = resolverFalhaDePosse(
    input.db,
    input.companyId,
    input.posse ?? 'polos',
    chave,
    resumo,
    input.posseEmpresa ?? 'consulta',
  )
  if (posse) return posse
  if (tipo === 'evento') {
    return {
      ok: true,
      tipo: 'evento',
      chaveAcesso: chave,
      modelo,
      evento: evento!,
      assinatura,
    }
  }
  return {
    ok: true,
    tipo: 'documento',
    chaveAcesso: chave,
    modelo,
    resumo: resumo!,
    assinatura,
  }
}

// ---------------------------------------------------------------------------
// Persistência (sempre por repositório; status pela política)
// ---------------------------------------------------------------------------

export interface PersistirDocumentoDfeInput {
  db: AppDatabase
  rootPath: string
  /** Empresa dona do documento (já resolvida por dfe-ownership no chamador). */
  companyId: string
  xml: string
  validado: DfeDocumentoValidado
  subDir: string
  fileName: string
  nsu?: string | null
  consultaCnpj?: string | null
  overwriteIfComplete?: boolean
}

export interface DocumentoDfePersistido {
  doc: docRepo.DfeDocument
  stored: StoredXml
}

/** Grava XML+hash no acervo e projeta o documento (status via política). */
export async function persistirDocumentoDfe(
  input: PersistirDocumentoDfeInput,
): Promise<DocumentoDfePersistido> {
  const { db, validado } = input
  const resumo = validado.resumo
  const chave = validado.chaveAcesso
  const stored = await saveRawXml(input.rootPath, input.companyId, chave, input.xml, {
    overwriteIfComplete: input.overwriteIfComplete ?? true,
    subDir: input.subDir,
    fileName: input.fileName,
  })
  const existing = docRepo.getByChaveRaw(db, input.companyId, chave)
  const doc = docRepo.upsert(
    db,
    {
      companyId: input.companyId,
      chaveAcesso: chave,
      modelo: resumo.modelo,
      tipo: resumo.tipo,
      nsu: input.nsu ?? existing?.nsu ?? null,
      // A política em upsert/updateStatus decide o valor efetivo: terminal
      // nunca regride e completude é monotônica.
      status: statusDeXmlCompleto(resumo.status),
      emitenteCnpj: resumo.emitenteCnpj,
      emitenteNome: resumo.emitenteNome,
      destinatarioCnpj: resumo.destinatarioCnpj,
      destinatarioNome: resumo.destinatarioNome,
      tomadorCnpj: resumo.tomadorCnpj,
      tomadorNome: resumo.tomadorNome,
      cfop: resumo.cfop,
      numero: resumo.numero,
      serie: resumo.serie,
      valorTotal: resumo.valorTotal,
      dataEmissao: resumo.dataEmissao,
      xmlPath: stored.relativePath,
      xmlHash: stored.hash,
      consultaCnpj: input.consultaCnpj ?? null,
      parserVersion: DFE_INBOX_PARSER_VERSION,
      pdfStatus: existing?.pdfStatus === 'ok' ? 'ok' : 'pendente',
      rawResumoJson: existing?.rawResumoJson ?? JSON.stringify(resumo.raw),
    },
    { fast: true },
  )
  return { doc, stored }
}

export interface IngerirEventoDfeInput extends ValidarXmlDfeInput {
  rootPath: string
  subDir: string
  fileName: string
  nsu?: string | null
  dfeDocumentId?: string | null
}

export type IngerirEventoDfeResultado =
  { ok: true; validado: DfeEventoValidado; absorvido: EventoDfeAbsorvido } | DfeIngestaoFalha

/**
 * Valida o evento pelo ponto único e o absorve (dedupe, XML uma vez, vínculo e
 * status pela política via `absorverEventoDfe`).
 */
export async function ingerirEventoDfe(
  input: IngerirEventoDfeInput,
): Promise<IngerirEventoDfeResultado> {
  const validado = validarXmlDfe(input)
  if (!validado.ok) return validado
  if (validado.tipo !== 'evento') {
    return falha('nao_classificavel', 'XML de evento esperado, documento recebido')
  }
  const ev = validado.evento
  // A5: o efeito só vale com retorno de sucesso. resEvento (resumo da SEFAZ)
  // sem cStat é tratado como confirmado para preservar o fluxo anterior.
  const confirmacao: DfeEventoConfirmacao = ev.resumo
    ? ev.retEventoCStat && !RET_EVENTO_CSTAT_SUCESSO.has(ev.retEventoCStat)
      ? 'rejeitado'
      : 'confirmado'
    : ev.retEventoCStat === null
      ? 'sem-retorno'
      : RET_EVENTO_CSTAT_SUCESSO.has(ev.retEventoCStat)
        ? 'confirmado'
        : 'rejeitado'
  const absorvido = await absorverEventoDfe(input.db, {
    chaveAcesso: ev.chaveAcesso,
    tpEvento: ev.tpEvento,
    descricao: ev.descricao,
    nsu: input.nsu ?? null,
    nSeqEvento: ev.nSeqEvento,
    dataEvento: ev.dataEvento,
    dfeDocumentId: input.dfeDocumentId ?? null,
    confirmacao,
    salvarXml: async () => {
      const stored = await saveRawXml(
        input.rootPath,
        input.companyId,
        `${ev.chaveAcesso}-ev-${ev.tpEvento}`,
        input.xml,
        { subDir: input.subDir, fileName: input.fileName },
      )
      return { relativePath: stored.relativePath, hash: stored.hash }
    },
  })
  return { ok: true, validado, absorvido }
}

// ---------------------------------------------------------------------------
// Quarentena
// ---------------------------------------------------------------------------

export interface RegistrarQuarentenaDfeInput {
  db: AppDatabase
  rootPath: string
  companyId: string
  service: string
  ambiente: string
  cnpjConsulta: string
  nsu?: string | null
  schemaName?: string | null
  xml: string
  falha: DfeIngestaoFalha
  /** Item do inbox já existente (distribuição): reusa em vez de criar outro. */
  inboxItem?: DfeInboxItem | null
}

/**
 * Falha ao registrar a quarentena (DB/disco). Carrega o caminho do XML cru de
 * fallback (quando a gravação de emergência funcionou) para que o chamador
 * possa registrar/retomar sem perder o XML em memória.
 */
export class DfeQuarentenaError extends Error {
  readonly motivo: DfeIngestaoMotivo
  readonly causa: unknown
  readonly fallbackPath: string | null
  constructor(motivo: DfeIngestaoMotivo, causa: unknown, fallbackPath: string | null) {
    const detalhe = causa instanceof Error ? causa.message : String(causa)
    super(
      `falha ao registrar quarentena (${motivo}): ${detalhe}` +
        (fallbackPath ? ` (XML preservado em ${fallbackPath})` : ''),
    )
    this.name = 'DfeQuarentenaError'
    this.motivo = motivo
    this.causa = causa
    this.fallbackPath = fallbackPath
  }
}

/**
 * Gravação de emergência do XML cru quando a quarentena durável falha: o XML
 * nunca pode ser perdido em silêncio. Caminho determinístico pelo hash.
 */
async function salvarFallbackQuarentena(
  rootPath: string,
  companyId: string,
  xml: string,
  motivo: DfeIngestaoMotivo,
): Promise<string | null> {
  try {
    const hash = createHash('sha256').update(xml).digest('hex')
    const empresa = (companyId ?? '').replace(/[^A-Za-z0-9_-]/g, '_') || 'empresa'
    const dir = path.join(rootPath, 'dfe-quarentena-fallback', empresa)
    await fs.mkdir(dir, { recursive: true })
    const alvo = path.join(
      dir,
      `${hash.slice(0, 40)}-${motivo.replace(/[^A-Za-z0-9_-]/g, '_')}.xml`,
    )
    await fs.writeFile(alvo, xml, 'utf8')
    return alvo
  } catch {
    return null
  }
}

/**
 * Registra a falha de ingestão em quarentena durável com o XML cru preservado.
 *
 * Com item de inbox (distribuição), marca o próprio item. Sem inbox (chave,
 * SVRS, status, vínculo), grava o cru num item de inbox e abre a quarentena.
 * Idempotente por (empresa, hash, motivo): repetir a mesma falha não infla a
 * fila.
 *
 * Em falha de infraestrutura (E2): grava o XML num fallback em disco (quando
 * possível) e LANÇA `DfeQuarentenaError` com o caminho do fallback. O chamador
 * decide entre retry (NSU retido) e erro visível — nunca perde o XML em
 * silêncio.
 */
export async function registrarQuarentenaDfe(
  input: RegistrarQuarentenaDfeInput,
): Promise<{ inboxItemId: string; quarantineId: string | null }> {
  try {
    if (input.inboxItem) {
      inboxRepo.markQuarantined(input.db, input.inboxItem, {
        reasonCode: input.falha.motivo,
        reasonMessage: input.falha.detalhe,
        chaveAcesso: input.falha.chaveAcesso,
      })
      return { inboxItemId: input.inboxItem.id, quarantineId: null }
    }
    const hash = createHash('sha256').update(input.xml).digest('hex')
    const existente = inboxRepo.findOpenQuarantineByHash(
      input.db,
      input.companyId,
      hash,
      input.falha.motivo,
    )
    if (existente) return { inboxItemId: existente.inboxItemId, quarantineId: existente.id }
    const stored = await saveInboxRawXml(input.rootPath, {
      companyId: input.companyId,
      service: input.service,
      ambiente: input.ambiente,
      cnpjConsulta: input.cnpjConsulta,
      nsu: input.nsu ?? null,
      xml: input.xml,
    })
    const item = inboxRepo.stage(input.db, {
      companyId: input.companyId,
      cnpjConsulta: onlyDigits(input.cnpjConsulta),
      service: input.service,
      ambiente: input.ambiente,
      nsu: input.nsu ?? null,
      schemaName: input.schemaName ?? null,
      xmlHash: stored.hash,
      xmlPath: stored.relativePath,
    })
    inboxRepo.markQuarantined(input.db, item, {
      reasonCode: input.falha.motivo,
      reasonMessage: input.falha.detalhe,
      chaveAcesso: input.falha.chaveAcesso,
    })
    const aberta = inboxRepo.findOpenQuarantineByHash(
      input.db,
      input.companyId,
      stored.hash,
      input.falha.motivo,
    )
    return { inboxItemId: item.id, quarantineId: aberta?.id ?? null }
  } catch (err) {
    const fallbackPath = await salvarFallbackQuarentena(
      input.rootPath,
      input.companyId,
      input.xml,
      input.falha.motivo,
    )
    throw new DfeQuarentenaError(input.falha.motivo, err, fallbackPath)
  }
}
