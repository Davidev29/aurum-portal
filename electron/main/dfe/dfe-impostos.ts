import type { DfeDocument } from './repositories/dfe-documents'
import { parseFiscalDetails } from './dfe-pdf'

/**
 * Visão fiscal estruturada para o modal de conferência: impostos por item
 * (ICMS/ST/FCP, IPI, PIS, COFINS, IBS/CBS/IS, ISS) + totais do documento.
 *
 * Reutiliza o MESMO parser do DANFE (`parseFiscalDetails`): a tela e o PDF não
 * podem divergir. Nada é inventado: campo ausente no XML vira `null` e o
 * grupo todo desaparece quando não há nenhum valor.
 */

export interface DfeImpostoIcms {
  cst: string | null
  vBC: string | null
  pICMS: string | null
  vICMS: string | null
  vBCST: string | null
  pICMSST: string | null
  vICMSST: string | null
  vFCP: string | null
  vICMSDeson: string | null
}

export interface DfeImpostoIpi {
  cst: string | null
  vBC: string | null
  pIPI: string | null
  vIPI: string | null
}

export interface DfeImpostoPisCofins {
  cst: string | null
  vBC: string | null
  aliquota: string | null
  valor: string | null
}

export interface DfeImpostoIbsCbs {
  cClassTrib: string | null
  vBC: string | null
  pIbsUf: string | null
  vIbsUf: string | null
  pIbsMun: string | null
  vIbsMun: string | null
  pCbs: string | null
  vCbs: string | null
  pIs: string | null
  vIs: string | null
}

export interface DfeImpostoIss {
  vBC: string | null
  pAliq: string | null
  vISS: string | null
  cMunFG: string | null
  cListServ: string | null
}

export interface DfeImpostoItem {
  nItem: string
  codigo: string
  descricao: string
  ncm: string
  cfop: string
  un: string
  qtd: string
  vTotal: string
  icms: DfeImpostoIcms | null
  ipi: DfeImpostoIpi | null
  pis: DfeImpostoPisCofins | null
  cofins: DfeImpostoPisCofins | null
  ibsCbs: DfeImpostoIbsCbs | null
  iss: DfeImpostoIss | null
}

export interface DfeImpostoTotal {
  chave: string
  rotulo: string
  valor: string
  grupo: 'ICMS' | 'PIS/COFINS' | 'IBS/CBS/IS' | 'ISS' | 'Outros'
}

export interface DfeImpostosResumo {
  modelo: string
  chaveAcesso: string
  temXmlCompleto: boolean
  itens: DfeImpostoItem[]
  totais: DfeImpostoTotal[]
  observacoes: string[]
}

function limpar(v: string | null | undefined): string | null {
  const t = (v ?? '').trim()
  return t.length > 0 ? t : null
}

function algum(...valores: Array<string | null>): boolean {
  return valores.some((v) => limpar(v) !== null)
}

function tot(
  chave: string,
  rotulo: string,
  valor: string | null | undefined,
  grupo: DfeImpostoTotal['grupo'],
): DfeImpostoTotal | null {
  const v = limpar(valor)
  return v ? { chave, rotulo, valor: v, grupo } : null
}

/** Totais de ISS do grupo <ISSQNtot> (NF-e de serviço). */
function issTotais(xml: string): Partial<Record<'vServ' | 'vBC' | 'vISS', string>> | null {
  const bloco = xml.match(/<ISSQNtot\b[\s\S]*?<\/ISSQNtot>/i)?.[0]
  if (!bloco) return null
  const pegar = (nome: string) =>
    bloco.match(new RegExp(`<${nome}>([^<]+)</${nome}>`, 'i'))?.[1]?.trim()
  const out = { vServ: pegar('vServ'), vBC: pegar('vBC'), vISS: pegar('vISS') }
  return Object.values(out).some(Boolean) ? out : null
}

/**
 * Impostos destacados no bloco <imp> (CT-e/CT-e OS). A NF-e já vem por item;
 * aqui o documento de transporte tem um único grupo de ICMS.
 */
function impostosDoDocumento(xml: string): DfeImpostoTotal[] {
  const imp = xml.match(/<imp\b[\s\S]*?<\/imp>/i)?.[0] ?? ''
  if (!imp) return []
  const icms = imp.match(/<ICMS\b[\s\S]*?<\/ICMS>/i)?.[0] ?? imp
  const pegar = (nome: string) =>
    icms.match(new RegExp(`<${nome}>([^<]+)</${nome}>`, 'i'))?.[1]?.trim()
  return [
    tot('cte-cst', 'CST do ICMS', pegar('CST'), 'ICMS'),
    tot('cte-vbc', 'Base do ICMS', pegar('vBC'), 'ICMS'),
    tot('cte-picms', 'Alíquota do ICMS', pegar('pICMS'), 'ICMS'),
    tot('cte-vicms', 'Valor do ICMS', pegar('vICMS'), 'ICMS'),
    tot('cte-vicmsst', 'ICMS substituição', pegar('vICMSST'), 'ICMS'),
    tot('cte-vfcp', 'FCP', pegar('vFCP'), 'ICMS'),
    tot('cte-viss', 'ISS', imp.match(/<vISS>([^<]+)<\/vISS>/i)?.[1], 'ISS'),
  ].filter((t): t is DfeImpostoTotal => t !== null)
}

/** Extrai a visão fiscal de um documento a partir do XML. */
export function extrairImpostos(doc: DfeDocument, xml: string): DfeImpostosResumo {
  const d = parseFiscalDetails(doc, xml)
  const observacoes: string[] = []
  const modelo = String(doc.modelo ?? '')

  const itens: DfeImpostoItem[] = d.itens.map((i) => ({
    nItem: i.nItem,
    codigo: i.codigo,
    descricao: i.descricao,
    ncm: i.ncm,
    cfop: i.cfop,
    un: i.un,
    qtd: i.qtd,
    vTotal: i.vTotal,
    icms: algum(i.vBC, i.vICMS, i.cst, i.vBCST, i.vICMSST, i.vFCP)
      ? {
          cst: limpar(i.cst),
          vBC: limpar(i.vBC),
          pICMS: limpar(i.pICMS),
          vICMS: limpar(i.vICMS),
          vBCST: limpar(i.vBCST),
          pICMSST: limpar(i.pICMSST),
          vICMSST: limpar(i.vICMSST),
          vFCP: limpar(i.vFCP),
          vICMSDeson: limpar(i.vICMSDeson),
        }
      : null,
    ipi: algum(i.vIPI, i.pIpi)
      ? { cst: null, vBC: null, pIPI: limpar(i.pIpi), vIPI: limpar(i.vIPI) }
      : null,
    pis: algum(i.cstPis, i.vBCPis, i.pPis, i.vPis)
      ? {
          cst: limpar(i.cstPis),
          vBC: limpar(i.vBCPis),
          aliquota: limpar(i.pPis),
          valor: limpar(i.vPis),
        }
      : null,
    cofins: algum(i.cstCofins, i.vBCCofins, i.pCofins, i.vCofins)
      ? {
          cst: limpar(i.cstCofins),
          vBC: limpar(i.vBCCofins),
          aliquota: limpar(i.pCofins),
          valor: limpar(i.vCofins),
        }
      : null,
    ibsCbs: algum(i.bcIbsCbs, i.vIbsUf, i.vIbsMun, i.vCbs, i.vIs)
      ? {
          cClassTrib: limpar(i.cClassTrib),
          vBC: limpar(i.bcIbsCbs),
          pIbsUf: limpar(i.aliqIbsUf),
          vIbsUf: limpar(i.vIbsUf),
          pIbsMun: limpar(i.aliqIbsMun),
          vIbsMun: limpar(i.vIbsMun),
          pCbs: limpar(i.aliqCbs),
          vCbs: limpar(i.vCbs),
          pIs: limpar(i.aliqIs),
          vIs: limpar(i.vIs),
        }
      : null,
    iss: algum(i.vBCIss, i.pIss, i.vIss)
      ? {
          vBC: limpar(i.vBCIss),
          pAliq: limpar(i.pIss),
          vISS: limpar(i.vIss),
          cMunFG: limpar(i.cMunFG),
          cListServ: limpar(i.cListServ),
        }
      : null,
  }))

  const t = d.totais
  const ibs = d.totaisIbs
  const iss = issTotais(xml)
  const totais: DfeImpostoTotal[] = [
    tot('vProd', 'Valor dos produtos/serviços', t.vProd, 'Outros'),
    tot('vFrete', 'Frete', t.vFrete, 'Outros'),
    tot('vSeg', 'Seguro', t.vSeg, 'Outros'),
    tot('vDesc', 'Desconto', t.vDesc, 'Outros'),
    tot('vOutro', 'Outras despesas', t.vOutro, 'Outros'),
    tot('vNF', 'Valor total da nota', t.vNF, 'Outros'),
    tot('vBC', 'Base do ICMS', t.vBC, 'ICMS'),
    tot('vICMS', 'ICMS', t.vICMS, 'ICMS'),
    tot('vBCST', 'Base do ICMS-ST', t.vBCST, 'ICMS'),
    tot('vST', 'ICMS substituição', t.vST, 'ICMS'),
    tot('vFCP', 'FCP', t.vFCP, 'ICMS'),
    tot('vFCPST', 'FCP substituição', t.vFCPST, 'ICMS'),
    tot('vIPI', 'IPI', t.vIPI, 'Outros'),
    tot('vPIS', 'PIS', t.vPIS, 'PIS/COFINS'),
    tot('vCOFINS', 'COFINS', t.vCOFINS, 'PIS/COFINS'),
    tot('iss-vServ', 'Serviços (ISS)', iss?.vServ, 'ISS'),
    tot('iss-vBC', 'Base do ISS', iss?.vBC, 'ISS'),
    tot('iss-vISS', 'ISS', iss?.vISS, 'ISS'),
    tot('ibs-vBC', 'Base IBS/CBS', ibs?.vBCIBSCBS, 'IBS/CBS/IS'),
    tot('ibs-vIBSUF', 'IBS estadual', ibs?.vIBSUF, 'IBS/CBS/IS'),
    tot('ibs-vIBSMun', 'IBS municipal', ibs?.vIBSMun, 'IBS/CBS/IS'),
    tot('ibs-vCBS', 'CBS', ibs?.vCBS, 'IBS/CBS/IS'),
    tot('ibs-vIS', 'Imposto seletivo', ibs?.vIS, 'IBS/CBS/IS'),
    tot('ibs-vIBSMono', 'IBS monofásico', ibs?.vIBSMono, 'IBS/CBS/IS'),
    tot('ibs-vCBSMono', 'CBS monofásico', ibs?.vCBSMono, 'IBS/CBS/IS'),
    ...impostosDoDocumento(xml),
  ].filter((x): x is DfeImpostoTotal => x !== null)

  if (!d.isCompleteXml) {
    observacoes.push('Documento em resumo: os impostos por item só aparecem com o XML completo.')
  }
  if (modelo === '58') {
    observacoes.push('MDF-e não destaca impostos: é documento de manifesto/transporte.')
  }
  if (itens.length === 0 && totais.length === 0) {
    observacoes.push('Nenhum grupo de imposto encontrado no XML deste documento.')
  }

  return {
    modelo,
    chaveAcesso: doc.chaveAcesso,
    temXmlCompleto: d.isCompleteXml,
    itens,
    totais,
    observacoes,
  }
}
