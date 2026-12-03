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
}

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function buildDpsXml(input: BuildDpsInput): string {
  if (!/^DPS[A-Za-z0-9]{1,42}$/.test(input.dpsId))
    throw new AppError('VALIDATION', 'idDPS fora do padrao')
  const tomadorXml =
    input.tomador.tipo === 'nao_identificado'
      ? `<toma><indNaoIdentificado>1</indNaoIdentificado></toma>`
      : input.tomador.tipo === 'exterior'
        ? `<toma><xNome>${esc(input.tomador.nome)}</xNome><nifExterior>${esc(input.tomador.nifExterior)}</nifExterior><paisISO2>${esc(input.tomador.paisISO2)}</paisISO2></toma>`
        : `<toma><CNPJCPF>${esc(input.tomador.documento)}</CNPJCPF><xNome>${esc(input.tomador.nome)}</xNome><ender><cMun>${esc(input.tomador.cMun)}</cMun><UF>${esc(input.tomador.uf)}</UF><CEP>${esc(input.tomador.cep)}</CEP><xLgr>${esc(input.tomador.logradouro)}</xLgr><nro>${esc(input.tomador.numero)}</nro>${input.tomador.complemento ? `<xCpl>${esc(input.tomador.complemento)}</xCpl>` : ''}${input.tomador.bairro ? `<xBairro>${esc(input.tomador.bairro)}</xBairro>` : ''}<xMun>${esc(input.tomador.municipio)}</xMun></ender>${input.tomador.email ? `<email>${esc(input.tomador.email)}</email>` : ''}</toma>`
  const obraXml =
    input.obra && Object.keys(input.obra).length > 0
      ? `<obra>${input.obra.cno ? `<cno>${esc(String(input.obra.cno))}</cno>` : ''}${input.obra.inscricaoImobiliaria ? `<inscImob>${esc(String(input.obra.inscricaoImobiliaria))}</inscImob>` : ''}<end>${input.obra.cep ? `<CEP>${esc(String(input.obra.cep).replace(/\D/g, ''))}</CEP>` : ''}${input.obra.logradouro ? `<xLgr>${esc(String(input.obra.logradouro))}</xLgr>` : ''}${input.obra.numero ? `<nro>${esc(String(input.obra.numero))}</nro>` : ''}${input.obra.complemento ? `<xCpl>${esc(String(input.obra.complemento))}</xCpl>` : ''}${input.obra.bairro ? `<xBairro>${esc(String(input.obra.bairro))}</xBairro>` : ''}${input.obra.cidade ? `<xMun>${esc(String(input.obra.cidade))}</xMun>` : ''}${input.obra.cMun ? `<cMun>${esc(String(input.obra.cMun).replace(/\D/g, ''))}</cMun>` : ''}${input.obra.uf ? `<UF>${esc(String(input.obra.uf).toUpperCase())}</UF>` : ''}</end></obra>`
      : ''
  return `<?xml version="1.0" encoding="UTF-8"?>
<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="${NFSE_VERSIONS.leiauteVersion}">
  <infDPS Id="${esc(input.dpsId)}">
    <serie>${esc(input.serie)}</serie>
    <nDPS>${input.nDps}</nDPS>
    <dCompet>${esc(input.dCompet)}</dCompet>
    <dhEmi>${esc(input.dhEmi)}</dhEmi>
   ${input.cLocEmi ? `<cLocEmi>${esc(String(input.cLocEmi).replace(/\D/g, ''))}</cLocEmi>` : ''}
    <prest><CNPJ>${esc(input.prestador.cnpj)}</CNPJ>${input.prestador.im ? `<IM>${esc(input.prestador.im)}</IM>` : ''}<xNome>${esc(input.prestador.xNome)}</xNome><cMun>${esc(input.prestador.cMun)}</cMun><UF>${esc(input.prestador.uf)}</UF><regime>${esc(input.prestador.regime)}</regime></prest>
    ${tomadorXml}
    <serv>${input.cLocPrestacao ? `<locPrest><cLocPrestacao>${esc(String(input.cLocPrestacao).replace(/\D/g, ''))}</cLocPrestacao></locPrest>` : ''}<cTribNac>${esc(input.cTribNac)}</cTribNac>${input.cTribMun ? `<cTribMun>${esc(input.cTribMun)}</cTribMun>` : ''}<NBS>${esc(input.nbs)}</NBS><xDesc>${esc(input.xDesc)}</xDesc></serv>
    <valores><vServ>${input.vServ.toFixed(2)}</vServ><vDescIncond>${(input.vDescIncond ?? 0).toFixed(2)}</vDescIncond><vDescCond>${(input.vDescCond ?? 0).toFixed(2)}</vDescCond><vBC>${input.vBC.toFixed(2)}</vBC><pAliq>${input.pAliq.toFixed(2)}</pAliq><vISS>${input.vISS.toFixed(2)}</vISS><indRet>${input.issRetido ? 1 : 2}</indRet></valores>
    <IBSCBS><CST>${esc(input.cst)}</CST><cClassTrib>${esc(input.cClassTrib)}</cClassTrib><cIndOp>${esc(input.cIndOp)}</cIndOp></IBSCBS>
    ${obraXml}
    ${input.observacao ? `<obs>${esc(input.observacao)}</obs>` : ''}
  </infDPS>
</DPS>`
}

/** Validação estrutural mínima espelhando o XSD v1.01 + Anexo I/VI (fail-closed antes de assinar). */
export function validateDpsXmlStructure(xml: string): void {
  const required = [
    '<infDPS',
    '<serie>',
    '<nDPS>',
    '<dCompet>',
    '<dhEmi>',
    '<prest>',
    '<serv>',
    '<cTribNac>',
    '<NBS>',
    '<valores>',
    '<vServ>',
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
