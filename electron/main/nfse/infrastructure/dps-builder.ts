import { AppError } from '../../errors'

export const NFSE_VERSIONS = {
  leiauteVersion: '1.01',
  ntVersion: '009 v1.02',
  anexoViVersion: 'v1.04.02',
  anexoViiVersion: 'v1.03.00',
  xsdVersion: 'v1.01-20260209',
  xsdPackageHash: 'sha256:vendored-nfse-esquemas-xsd-v1-01',
} as const

export type DpsPrestador = {
  cnpj: string
  im?: string | null
  xNome: string
  cMun: string
  uf: string
  regime: string
}

export type DpsTomador =
  | {
      tipo: 'identificado'
      documento: string
      nome: string
      cMun: string
      uf: string
      cep: string
      logradouro: string
      numero: string
      complemento?: string | null
      bairro?: string | null
      municipio: string
      email?: string | null
    }
  | { tipo: 'nao_identificado' }
  | { tipo: 'exterior'; nome: string; nifExterior: string; paisISO2: string }

export interface BuildDpsInput {
  dpsId: string
  serie: string
  nDps: number
  dCompet: string
  dhEmi: string
  /** 1=Produção, 2=Homologação/Produção Restrita (tpAmb). */
  tpAmb?: '1' | '2'
  prestador: DpsPrestador
  tomador: DpsTomador
  cTribNac: string
  cTribMun?: string | null
  nbs: string
  xDesc: string
  cLocPrestacao?: string | null
  cLocEmi?: string | null
  vServ: number
  vDescIncond?: number
  vDescCond?: number
  deducao?: number
  /**
   * vBC do ISS **e** do IBS/CBS (LC 214/2025, art. 12 §2º, V):
   * vServ − desc.incond. − deduções. O ISS (próprio ou retido) e as
   * retenções (IRRF/INSS/PIS/COFINS/CSLL) NUNCA compõem esta base.
   */
  vBC: number
  pAliq: number
  vISS: number
  issRetido: boolean
  cst: string
  cClassTrib: string
  cIndOp: string
  obra?: Record<string, string | null | undefined> | null
  observacao?: string | null
  indDest?: '0' | '1' | 0 | 1
  dest?: Record<string, string | null | undefined> | null
  interm?: Record<string, string | null | undefined> | null
  subst?: { chSubstda: string; cMotivo: string } | null
  cMotivoEmisTI?: string | null
  chNFSeRej?: string | null
  comExt?: Record<string, string | null | undefined> | null
  vAjusteBCIBSCBSComExt?: number | null
  atvEvento?: Record<string, string | null | undefined> | null
}

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function digits(value: string | null | undefined): string {
  return String(value ?? '').replace(/\D/g, '')
}

function normalizeDoc(value: string | null | undefined): string {
  // Preserva alfanumérico para CNPJ alfanumérico (Ato 7/2026), mantendo compatibilidade.
  const raw = String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
  return raw
}

function mapRegimeSimples(regime: string | null | undefined): '1' | '2' | '3' {
  const r = String(regime ?? '').toUpperCase()
  if (r.includes('MEI')) return '3'
  if (r.includes('SIMPLES') || r.includes('SN')) return '1'
  return '2'
}

function renderDest(dest: Record<string, string | null | undefined> | null | undefined): string {
  if (!dest || Object.keys(dest).length === 0) return ''
  const cnpj = dest.cnpj ? '<CNPJ>' + esc(String(dest.cnpj)) + '</CNPJ>' : ''
  const cpf = !dest.cnpj && dest.cpf ? '<CPF>' + esc(String(dest.cpf)) + '</CPF>' : ''
  const nome = dest.xNome ? '<xNome>' + esc(String(dest.xNome)) + '</xNome>' : ''
  return '<dest>' + cnpj + cpf + nome + '</dest>'
}

function renderInterm(
  interm: Record<string, string | null | undefined> | null | undefined,
): string {
  if (!interm || Object.keys(interm).length === 0) return ''
  const cnpj = interm.cnpj ? '<CNPJ>' + esc(String(interm.cnpj)) + '</CNPJ>' : ''
  const cpf = !interm.cnpj && interm.cpf ? '<CPF>' + esc(String(interm.cpf)) + '</CPF>' : ''
  const nome = interm.xNome ? '<xNome>' + esc(String(interm.xNome)) + '</xNome>' : ''
  return '<interm>' + cnpj + cpf + nome + '</interm>'
}

function renderComExt(
  comExt: Record<string, string | null | undefined> | null | undefined,
): string {
  if (!comExt || Object.keys(comExt).length === 0) return ''
  const parts: string[] = []
  if (comExt.modoPrestacao)
    parts.push('<mdPrestacao>' + esc(String(comExt.modoPrestacao)) + '</mdPrestacao>')
  if (comExt.vServMoeda)
    parts.push('<vServMoeda>' + Number(comExt.vServMoeda).toFixed(2) + '</vServMoeda>')
  if (comExt.vServ) parts.push('<vServ>' + Number(comExt.vServ).toFixed(2) + '</vServ>')
  if (comExt.nFatura) parts.push('<nFatura>' + esc(String(comExt.nFatura)) + '</nFatura>')
  if (comExt.vFatura) parts.push('<vFatura>' + Number(comExt.vFatura).toFixed(2) + '</vFatura>')
  if (comExt.nContCambio)
    parts.push('<nContCambio>' + esc(String(comExt.nContCambio)) + '</nContCambio>')
  return '<comExt>' + parts.join('') + '</comExt>'
}

export function buildDpsXml(input: BuildDpsInput): string {
  if (!/^DPS[0-9]{7}(1[0-9]{14}|2[0-9A-Z]{14})[0-9]{20}$/.test(input.dpsId))
    throw new AppError('VALIDATION', 'idDPS fora do padrao')

  const serie5 = digits(input.serie).padStart(5, '0').slice(-5)
  const nDpsElem = String(input.nDps)
  const cLocEmi = digits(input.cLocEmi || input.prestador.cMun)
  if (!/^\d{7}$/.test(cLocEmi)) {
    throw new AppError('VALIDATION', 'cLocEmi/cMun inválido (7 dígitos IBGE)')
  }

  const prestCnpj = normalizeDoc(input.prestador.cnpj)
  const opSimpNac = mapRegimeSimples(input.prestador.regime)
  const regEspTrib = '0'

  const tomaDoc = input.tomador.tipo === 'identificado' ? normalizeDoc(input.tomador.documento) : ''
  const tomaDocTag =
    tomaDoc.length === 11 ? 'CPF' : tomaDoc.length === 14 ? 'CNPJ' : tomaDoc ? 'CNPJ' : ''

  const tomadorXml =
    input.tomador.tipo === 'nao_identificado'
      ? `<toma><indNaoIdentificado>1</indNaoIdentificado></toma>`
      : input.tomador.tipo === 'exterior'
        ? `<toma><cNaoNIF>2</cNaoNIF><xNome>${esc(input.tomador.nome)}</xNome><end><endExt><cPais>${esc(input.tomador.paisISO2)}</cPais><cEndPost>00000000</cEndPost><xCidade>-</xCidade><xEstProvReg>-</xEstProvReg></endExt><xLgr>-</xLgr><nro>0</nro><xBairro>-</xBairro></end></toma>`
        : `<toma><${tomaDocTag}>${esc(tomaDoc)}</${tomaDocTag}><xNome>${esc(input.tomador.nome)}</xNome><end><endNac><cMun>${esc(digits(input.tomador.cMun))}</cMun><CEP>${esc(digits(input.tomador.cep))}</CEP></endNac><xLgr>${esc(input.tomador.logradouro)}</xLgr><nro>${esc(input.tomador.numero || 'S/N')}</nro>${input.tomador.complemento ? `<xCpl>${esc(input.tomador.complemento)}</xCpl>` : ''}<xBairro>${esc(input.tomador.bairro || '-')}</xBairro></end>${input.tomador.email ? `<email>${esc(input.tomador.email)}</email>` : ''}</toma>`

  const obraXml =
    input.obra && Object.keys(input.obra).length > 0
      ? `<obra>${input.obra.cno ? `<cno>${esc(String(input.obra.cno))}</cno>` : ''}${input.obra.inscricaoImobiliaria ? `<inscImob>${esc(String(input.obra.inscricaoImobiliaria))}</inscImob>` : ''}<end>${input.obra.cep ? `<CEP>${esc(digits(String(input.obra.cep)))}</CEP>` : ''}${input.obra.logradouro ? `<xLgr>${esc(String(input.obra.logradouro))}</xLgr>` : ''}${input.obra.numero ? `<nro>${esc(String(input.obra.numero))}</nro>` : ''}${input.obra.complemento ? `<xCpl>${esc(String(input.obra.complemento))}</xCpl>` : ''}${input.obra.bairro ? `<xBairro>${esc(String(input.obra.bairro))}</xBairro>` : ''}${input.obra.cidade ? `<xMun>${esc(String(input.obra.cidade))}</xMun>` : ''}${input.obra.cMun ? `<cMun>${esc(digits(String(input.obra.cMun)))}</cMun>` : ''}${input.obra.uf ? `<UF>${esc(String(input.obra.uf).toUpperCase())}</UF>` : ''}</end></obra>`
      : ''

  const cLocPrestacao = digits(input.cLocPrestacao || input.prestador.cMun)
  const vServ = Number(input.vServ || 0)
  const vDescIncond = Number(input.vDescIncond || 0)
  const vDescCond = Number(input.vDescCond || 0)
  const pAliq = Number(input.pAliq || 0)

  // Estrutura alinhada ao leiaute DPS v1.01 (ref. saviski/nfse-nacional-mcp + manual SEFIN).
  // CONFIRMAR NO XSD/NT: alguns grupos/campos podem variar por regime/cenário.
  const tpAmb = input.tpAmb ?? '1'
  return `<?xml version="1.0" encoding="UTF-8"?>
<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="${NFSE_VERSIONS.leiauteVersion}">
  <infDPS Id="${esc(input.dpsId)}">
    <tpAmb>${tpAmb}</tpAmb>
    <dhEmi>${esc(input.dhEmi)}</dhEmi>
    <verAplic>AurumBitPortal-1.0</verAplic>
    <serie>${esc(serie5)}</serie>
    <nDPS>${esc(nDpsElem)}</nDPS>
    <dCompet>${esc(input.dCompet)}</dCompet>
    <tpEmit>1</tpEmit>
    ${input.cMotivoEmisTI ? '<cMotivoEmisTI>' + esc(input.cMotivoEmisTI) + '</cMotivoEmisTI>' : ''}
    <finNFSe>0</finNFSe>
    ${input.chNFSeRej ? '<chNFSeRej>' + esc(input.chNFSeRej) + '</chNFSeRej>' : ''}
    <cLocEmi>${esc(cLocEmi)}</cLocEmi>
    ${input.subst ? '<subst><chSubstda>' + esc(input.subst.chSubstda) + '</chSubstda><cMotivo>' + esc(input.subst.cMotivo) + '</cMotivo></subst>' : ''}
    <prest>
      <CNPJ>${esc(prestCnpj)}</CNPJ>
      ${input.prestador.im ? `<IM>${esc(digits(input.prestador.im))}</IM>` : ''}
      <regTrib>
        <opSimpNac>${opSimpNac}</opSimpNac>
        <regEspTrib>${regEspTrib}</regEspTrib>
      </regTrib>
    </prest>
    ${tomadorXml}
    <indDest>${input.indDest === 1 || input.indDest === '1' ? '1' : '0'}</indDest>
    ${renderDest(input.dest)}
    ${renderInterm(input.interm)}
    <serv>
      <locPrest>
        <cLocPrestacao>${esc(cLocPrestacao)}</cLocPrestacao>
      </locPrest>
      <cServ>
        <cTribNac>${esc(digits(input.cTribNac))}</cTribNac>
        ${input.cTribMun ? `<cTribMun>${esc(digits(input.cTribMun))}</cTribMun>` : ''}
        <cNBS>${esc(digits(input.nbs))}</cNBS>
        <xDescServ>${esc(input.xDesc)}</xDescServ>
      </cServ>
      ${renderComExt(input.comExt)}
      ${obraXml}
      ${input.atvEvento && Object.keys(input.atvEvento).length > 0 ? `<atvEvento>${input.atvEvento.descricao ? `<desc>${esc(String(input.atvEvento.descricao))}</desc>` : ''}${input.atvEvento.dataInicio ? `<dtIni>${esc(String(input.atvEvento.dataInicio))}</dtIni>` : ''}${input.atvEvento.dataFim ? `<dtFim>${esc(String(input.atvEvento.dataFim))}</dtFim>` : ''}${input.atvEvento.id ? `<id>${esc(String(input.atvEvento.id))}</id>` : ''}</atvEvento>` : ''}
      ${input.observacao ? `<infoCompl><xInfComp>${esc(input.observacao)}</xInfComp></infoCompl>` : ''}
    </serv>
    <valores>
      <vServPrest>
        <vServ>${vServ.toFixed(2)}</vServ>
        ${vDescIncond > 0 ? `<vDescIncond>${vDescIncond.toFixed(2)}</vDescIncond>` : ''}
        ${vDescCond > 0 ? `<vDescCond>${vDescCond.toFixed(2)}</vDescCond>` : ''}
      </vServPrest>
      <trib>
        <tribMun>
          <tribISSQN>1</tribISSQN>
          <tpRetISSQN>${input.issRetido ? '1' : '2'}</tpRetISSQN>
          <pAliq>${pAliq.toFixed(2)}</pAliq>
        </tribMun>
        <totTrib>
          <indTotTrib>0</indTotTrib>
        </totTrib>
      </trib>
    </valores>
    <IBSCBS>
      <indFinal>0</indFinal>
      <cIndOp>${esc(input.cIndOp)}</cIndOp>
      <valores>
        <trib>
          <CST>${esc(input.cst)}</CST>
          <cClassTrib>${esc(input.cClassTrib)}</cClassTrib>
        </trib>
      </valores>
    </IBSCBS>
  </infDPS>
</DPS>`
}

/** Validação estrutural mínima (fail-fast local). Não substitui XSD oficial. */
export function validateDpsXmlStructure(xml: string): void {
  const required = [
    '<infDPS',
    '<tpAmb>',
    '<dhEmi>',
    '<serie>',
    '<nDPS>',
    '<dCompet>',
    '<tpEmit>',
    '<cLocEmi>',
    '<prest>',
    '<indDest>',
    '<CNPJ>',
    '<regTrib>',
    '<serv>',
    '<cServ>',
    '<cTribNac>',
    '<cNBS>',
    '<valores>',
    '<vServPrest>',
    '<vServ>',
    '<trib>',
    '<IBSCBS>',
    '<CST>',
    '<cClassTrib>',
    '<cIndOp>',
  ]
  for (const tag of required) {
    if (!xml.includes(tag))
      throw new AppError('VALIDATION', `DPS sem grupo/tag obrigatoria: ${tag}`)
  }
  if (/<prestador>|<tomador>provision|MOCK-/.test(xml)) {
    throw new AppError('VALIDATION', 'DPS com placeholder/mock — recusada')
  }
}
