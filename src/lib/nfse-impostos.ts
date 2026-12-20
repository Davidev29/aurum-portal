/**
 * Leitura dos tributos do XML da NFS-e no padrão nacional
 * (`sped.fazenda.gov.br/nfse`), usada pelo modal de visualização de impostos.
 *
 * Os caminhos seguem o XML real que o DANFSe nacional lê:
 * `infNFSe/valores/...` (ISSQN, IBS/CBS), `infDPS/valores/...` (serviço,
 * tributos municipal/federal/aproximados). Nada é inventado: campo ausente
 * fica de fora; grupo sem nenhum valor desaparece.
 */

export interface NfseImpostoCampo {
  rotulo: string
  valor: string
}

export interface NfseImpostoSecao {
  id: string
  titulo: string
  descricao?: string
  campos: NfseImpostoCampo[]
}

export interface NfseImpostosResumo {
  secoes: NfseImpostoSecao[]
  observacoes: string[]
}

type TipoCampo = 'moeda' | 'percentual' | 'texto' | 'data'
type CampoDef = readonly [rotulo: string, caminho: readonly string[], tipo?: TipoCampo]

function formatar(valor: string, tipo: TipoCampo): string {
  if (tipo === 'moeda') {
    const n = Number(valor.replace(/\./g, '').replace(',', '.'))
    if (Number.isFinite(n) && /^-?\d+(?:[.,]\d+)?$/.test(valor.trim())) {
      return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
    }
    return valor
  }
  if (tipo === 'percentual') {
    const n = Number(valor.replace(',', '.'))
    return Number.isFinite(n) ? `${n.toLocaleString('pt-BR')}%` : valor
  }
  if (tipo === 'data') {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(valor)
    return m ? `${m[3]}/${m[2]}/${m[1]}` : valor
  }
  return valor
}

/** Primeiro descendente com o `localName` dado (funciona com prefixo/namespace). */
function achar(raiz: Element | Document | null | undefined, nome: string): Element | null {
  if (!raiz) return null
  const lista = raiz.getElementsByTagName('*')
  for (let i = 0; i < lista.length; i += 1) {
    if (lista[i]?.localName === nome) return lista[i] ?? null
  }
  return null
}

/** Filho DIRETO pelo localName (evita casar um homônimo mais fundo). */
function filho(el: Element | null | undefined, nome: string): Element | null {
  if (!el) return null
  for (const c of Array.from(el.children)) {
    if (c.localName === nome) return c
  }
  return null
}

function caminho(el: Element | null | undefined, nomes: readonly string[]): Element | null {
  let atual: Element | null = el ?? null
  for (const nome of nomes) atual = filho(atual, nome)
  return atual
}

function texto(el: Element | null | undefined): string | null {
  const t = (el?.textContent ?? '').trim()
  return t || null
}

function secoes(inf: Element | null, dps: Element | null): NfseImpostoSecao[] {
  const defs: Array<{ id: string; titulo: string; descricao?: string; campos: CampoDef[] }> = [
    {
      id: 'servico',
      titulo: 'Serviço',
      descricao: 'Identificação do serviço prestado',
      campos: [
        ['Descrição', ['serv', 'cServ', 'xDescServ']],
        ['Código nacional', ['serv', 'cServ', 'cTribNac']],
        ['NBS', ['serv', 'cServ', 'cNBS']],
        ['Competência', ['dCompet'], 'data'],
        ['Município de incidência', ['serv', 'cServ', 'cMun']],
      ],
    },
    {
      id: 'valores',
      titulo: 'Valores da nota',
      descricao: 'Composição do valor do serviço',
      campos: [
        ['Valor do serviço', ['valores', 'vServPrest', 'vServ'], 'moeda'],
        ['Desconto incondicional', ['valores', 'vDescCondIncond', 'vDescIncond'], 'moeda'],
        ['Desconto condicional', ['valores', 'vDescCondIncond', 'vDescCond'], 'moeda'],
        ['Base do ISSQN', ['valores', 'vBC'], 'moeda'],
        ['Alíquota aplicada', ['valores', 'pAliqAplic'], 'percentual'],
        ['ISS apurado', ['valores', 'vISSQN'], 'moeda'],
        ['Total de retenções', ['valores', 'vTotalRet'], 'moeda'],
        ['Valor líquido', ['valores', 'vLiq'], 'moeda'],
      ],
    },
    {
      id: 'iss',
      titulo: 'ISS (tributação municipal)',
      descricao: 'Grupo tribMun do XML',
      campos: [
        ['Tipo de tributação', ['valores', 'trib', 'tribMun', 'tribISSQN']],
        ['Imunidade', ['valores', 'trib', 'tribMun', 'tpImunidade']],
        ['Suspensão', ['valores', 'trib', 'tribMun', 'exigSusp', 'tpSusp']],
        ['Processo', ['valores', 'trib', 'tribMun', 'exigSusp', 'nProcesso']],
        ['Benefício municipal', ['valores', 'trib', 'tribMun', 'BM', 'vRedBCBM'], 'moeda'],
        ['Retenção do ISSQN', ['valores', 'trib', 'tribMun', 'tpRetISSQN']],
      ],
    },
    {
      id: 'federais',
      titulo: 'Tributos federais',
      descricao: 'Grupo tribFed do XML',
      campos: [
        ['IRRF', ['valores', 'trib', 'tribFed', 'vRetIRRF'], 'moeda'],
        ['Contribuição previdenciária', ['valores', 'trib', 'tribFed', 'vRetCP'], 'moeda'],
        ['CSLL', ['valores', 'trib', 'tribFed', 'vRetCSLL'], 'moeda'],
        ['PIS', ['valores', 'trib', 'tribFed', 'piscofins', 'vPis'], 'moeda'],
        ['COFINS', ['valores', 'trib', 'tribFed', 'piscofins', 'vCofins'], 'moeda'],
        ['Retenção PIS/COFINS', ['valores', 'trib', 'tribFed', 'piscofins', 'tpRetPisCofins']],
      ],
    },
    {
      id: 'ibs-cbs',
      titulo: 'IBS / CBS',
      descricao: 'Reforma tributária: valores do infNFSe',
      campos: [
        ['Base IBS/CBS', ['IBSCBS', 'valores', 'vBC'], 'moeda'],
        ['Alíquota IBS UF', ['IBSCBS', 'valores', 'uf', 'pIBSUF'], 'percentual'],
        ['IBS UF', ['IBSCBS', 'totCIBS', 'gIBS', 'gIBSUFTot', 'vIBSUF'], 'moeda'],
        ['Alíquota IBS Município', ['IBSCBS', 'valores', 'mun', 'pIBSMun'], 'percentual'],
        ['IBS Município', ['IBSCBS', 'totCIBS', 'gIBS', 'gIBSMunTot', 'vIBSMun'], 'moeda'],
        ['Alíquota CBS', ['IBSCBS', 'valores', 'fed', 'pCBS'], 'percentual'],
        ['CBS', ['IBSCBS', 'totCIBS', 'gCBS', 'vCBS'], 'moeda'],
      ],
    },
    {
      id: 'aproximados',
      titulo: 'Totais aproximados',
      descricao: 'Lei 12.741/2012 informada no XML',
      campos: [
        ['Federais', ['valores', 'trib', 'totTrib', 'vTotTrib', 'vTotTribFed'], 'moeda'],
        ['Estaduais', ['valores', 'trib', 'totTrib', 'vTotTrib', 'vTotTribEst'], 'moeda'],
        ['Municipais', ['valores', 'trib', 'totTrib', 'vTotTrib', 'vTotTribMun'], 'moeda'],
        ['% Federal', ['valores', 'trib', 'totTrib', 'pTotTrib', 'pTotTribFed'], 'percentual'],
        ['% Estadual', ['valores', 'trib', 'totTrib', 'pTotTrib', 'pTotTribEst'], 'percentual'],
        ['% Municipal', ['valores', 'trib', 'totTrib', 'pTotTrib', 'pTotTribMun'], 'percentual'],
      ],
    },
  ]

  const saida: NfseImpostoSecao[] = []
  for (const def of defs) {
    const campos: NfseImpostoCampo[] = []
    for (const [rotulo, caminhoCampo, tipo = 'texto'] of def.campos) {
      const bruto = texto(caminho(inf, caminhoCampo)) ?? texto(caminho(dps, caminhoCampo)) ?? null
      if (bruto === null) continue
      campos.push({ rotulo, valor: formatar(bruto, tipo) })
    }
    if (campos.length > 0)
      saida.push({ id: def.id, titulo: def.titulo, descricao: def.descricao, campos })
  }
  return saida
}

/** Extrai as seções de tributos do XML da NFS-e (nunca lança). */
export function extrairImpostosNfse(xml: string): NfseImpostosResumo {
  const observacoes: string[] = []
  const conteudo = (xml ?? '').trim()
  if (!conteudo) {
    return { secoes: [], observacoes: ['XML da nota não disponível para este documento.'] }
  }
  let doc: Document
  try {
    doc = new DOMParser().parseFromString(conteudo, 'application/xml')
  } catch {
    return { secoes: [], observacoes: ['Não foi possível ler o XML da nota.'] }
  }
  if (doc.getElementsByTagName('parsererror').length > 0) {
    return { secoes: [], observacoes: ['O XML da nota está malformado.'] }
  }
  const inf = achar(doc, 'infNFSe')
  if (!inf) {
    return {
      secoes: [],
      observacoes: ['O XML não é uma NFS-e (sem infNFSe).'],
    }
  }
  const dps = achar(inf, 'infDPS')
  const secoesLidas = secoes(inf, dps)
  if (!secoesLidas.some((s) => s.id === 'valores' || s.id === 'iss')) {
    observacoes.push('O XML não traz o grupo de valores do ISSQN.')
  }
  if (secoesLidas.length === 0) {
    observacoes.push('Nenhum grupo de tributo encontrado no XML desta nota.')
  }
  return { secoes: secoesLidas, observacoes }
}
