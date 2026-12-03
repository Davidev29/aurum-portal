'use client'

/**
 * Importação de perfil de serviço / tomador a partir de XML de NFS-e.
 *
 * Origem suportada: XML de nota já emitida — DPS/NFS-e do padrão nacional
 * (cTribNac, NBS, CST/cClassTrib/cIndOp, pAliq, xDescServ, valores e retenções)
 * ou XML municipal legado (alias de tags por campo). Tudo é extraído em
 * memória, no renderer: nenhum byte sai da máquina (o envio ao banco acontece
 * só se o usuário confirmar a criação do perfil/tomador).
 *
 * Estratégia de parse: regex sobre leaf-tags com prefixo de namespace opcional
 * (sem DOMParser/expansão de entidades — imune a XXE por construção, e
 * testável em ambiente node). Busca primeiro dentro da seção (serviço/tomador)
 * e cai para o documento inteiro quando a seção não existe.
 */

export type NfseXmlOrigem = 'padrao-nacional' | 'municipal' | 'desconhecida'

export interface NfseXmlServico {
  cTribNac?: string
  cTribMun?: string
  nbs?: string
  cIndOp?: string
  cst?: string
  cClassTrib?: string
  aliquotaIss?: string
  descricao?: string
  vServ?: string
  pisAliq?: string
  cofinsAliq?: string
  csllAliq?: string
  irrfAliq?: string
  inssAliq?: string
  issRetidoAliq?: string
  issRetido?: boolean
  /** Código IBGE do município de prestação do serviço (locPrest/cLocPrestacao). */
  locPrestacao?: string
}

export interface NfseXmlTomador {
  documento?: string
  nome?: string
  email?: string
  telefone?: string
  cep?: string
  logradouro?: string
  numero?: string
  complemento?: string
  bairro?: string
  municipio?: string
  cMun?: string
  uf?: string
  inscricaoMunicipal?: string
  inscricaoEstadual?: string
}

export interface NfseXmlMapeado {
  rotulo: string
  valor: string
  destino: string
  /**
   * true = enquadramento fiscal (códigos) aplicado automaticamente ao perfil.
   * false = alíquota/descrição/retenção: só referência — o usuário preenche
   * manualmente (decisão de parametrização).
   */
  auto: boolean
}

export interface NfseXmlImport {
  origem: NfseXmlOrigem
  servico: NfseXmlServico
  tomador: NfseXmlTomador
  /** Campos prontos para exibir/aplicar (só o que foi encontrado). */
  mapeados: NfseXmlMapeado[]
  /** O que não foi achado ou foi derivado (transparência para o usuário). */
  avisos: string[]
}

const MAX_XML_BYTES = 2 * 1024 * 1024

function stripDoctype(xml: string): string {
  return xml.replace(/<!DOCTYPE[^>]*>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
}

function leafTag(tag: string): string {
  // <ns:tag ...>valor</...> — nome insensível a caixa e a prefixo.
  return `<(?:\\w+:)?${tag}\\b[^>]*>([^<]*)<\\/(?:\\w+:)?${tag}>`
}

function firstValue(scope: string, aliases: string[]): string | undefined {
  for (const alias of aliases) {
    const re = new RegExp(leafTag(alias), 'i')
    const match = re.exec(scope)
    if (match) {
      const value = (match[1] ?? '').trim()
      if (value) return value
    }
  }
  return undefined
}

function sectionXml(xml: string, names: string[]): string | undefined {
  for (const name of names) {
    const re = new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?${name}>`, 'i')
    const match = re.exec(xml)
    if (match?.[1]) return match[1]
  }
  return undefined
}

function onlyDigits(value: string | undefined): string {
  return (value ?? '').replace(/\D/g, '')
}

function toAliq(valorRetido: string | undefined, base: string | undefined): string | undefined {
  if (!valorRetido || !base) return undefined
  const v = Number(valorRetido.replace(',', '.'))
  const b = Number(base.replace(',', '.'))
  if (!Number.isFinite(v) || !Number.isFinite(b) || b <= 0 || v < 0) return undefined
  if (v === 0) return undefined
  return ((v / b) * 100).toFixed(2).replace('.', ',')
}

function detectOrigem(xml: string): NfseXmlOrigem {
  const head = xml.slice(0, 4000)
  if (/sped\.fazenda/i.test(head) || /<(?:\w+:)?dps\b/i.test(head)) return 'padrao-nacional'
  if (/<(?:\w+:)?nfse\b/i.test(xml.slice(0, 2000)) && /abrasf/i.test(head)) return 'padrao-nacional'
  if (/<(?:\w+:)?(nota|nfe|notafiscal|consulta|notas)\b/i.test(head)) return 'municipal'
  return 'desconhecida'
}

/** Alias de leaf-tags por campo (ordem = prioridade). */
const TAGS = {
  cTribNac: ['cTribNac', 'codTribNac', 'codigoTributacaoNac', 'cTrib', 'itemListaServico'],
  cTribMun: ['cTribMun', 'codTribMun', 'codigoTributacaoMun', 'codigoTributacaoMunicipio'],
  nbs: ['NBS', 'cNBS', 'codNBS', 'nbsCodigo'],
  locPrestacao: ['cLocPrestacao', 'cLocPrest'],
  cIndOp: ['cIndOp', 'codIndOp'],
  cst: ['CST', 'cstIss', 'codCst'],
  cClassTrib: ['cClassTrib', 'codClassTrib'],
  pAliqIss: ['pAliq', 'aliqIss', 'aliquotaIss', 'aliquota'],
  descricao: [
    'xDescServ',
    'Discriminacao',
    'DiscriminacaoServico',
    'descricao',
    'xDesc',
    'DescricaoServico',
  ],
  vServ: ['vServ', 'ValorServicos', 'vlServicos', 'vlServ', 'ValorServico'],
  vPis: ['vPis'],
  vCofins: ['vCofins'],
  vCsll: ['vCsll'],
  vIrrf: ['vIrrf', 'vIr', 'vRetIrrf'],
  vInss: ['vInss', 'vRetInss', 'vRetCP'],
  vIssRet: ['vIssRet', 'vIssRetido', 'vRetIss'],
  indRet: ['indRet', 'issRetido', 'retido'],
  documento: ['CNPJ', 'Cnpj', 'CPF', 'Cpf', 'CNPJCPF', 'cpfCnpj'],
  nome: ['xNome', 'RazaoSocial', 'Nome', 'nomeTomador', 'xNomeTomador'],
  email: ['Email', 'email', 'eMail'],
  telefone: ['Fone', 'Telefone', 'telefone', 'telContato'],
  cep: ['CEP', 'Cep', 'cepTomador'],
  logradouro: ['xLgr', 'Logradouro', 'Endereco', 'Rua', 'logradouroTomador'],
  numero: ['nro', 'Numero', 'numeroEndereco'],
  complemento: ['xCpl', 'Complemento', 'complementoEndereco'],
  bairro: ['xBairro', 'Bairro', 'bairroTomador'],
  municipio: ['xMun', 'Municipio', 'Cidade', 'municipioTomador'],
  cMun: ['cMun', 'CodigoMunicipio', 'codMun', 'cMunTomador'],
  uf: ['UF', 'Uf', 'Estado'],
  im: ['IM', 'InscricaoMunicipal'],
  ie: ['IE', 'InscricaoEstadual'],
} as const

/**
 * Extrai serviço + tomador de um XML de NFS-e. Nunca lança para XML inválido:
 * retorna o que achou + avisos (o formulário valida antes de salvar).
 */
export function parseNfseXml(input: string): NfseXmlImport {
  const avisos: string[] = []
  const mapeados: NfseXmlMapeado[] = []
  const servico: NfseXmlServico = {}
  const tomador: NfseXmlTomador = {}

  const raw = (input ?? '').trim()
  if (!raw)
    return { origem: 'desconhecida', servico, tomador, mapeados, avisos: ['Arquivo vazio.'] }
  if (raw.length > MAX_XML_BYTES) {
    return {
      origem: 'desconhecida',
      servico,
      tomador,
      mapeados,
      avisos: ['Arquivo acima de 2 MB — recusado por segurança.'],
    }
  }
  const xml = stripDoctype(raw)
  const origem = detectOrigem(xml)
  if (origem === 'desconhecida') {
    avisos.push(
      'Layout não reconhecido como padrão nacional nem municipal — extração por melhor esforço.',
    )
  }

  const push = (rotulo: string, valor: string | undefined, destino: string, auto = true) => {
    if (valor) mapeados.push({ rotulo, valor, destino, auto })
  }

  // ---- Serviço (prioriza a seção serv/serviço; IBS/CBS mora em IBSCBS) ----
  const secDps = sectionXml(xml, ['DPS', 'dps']) ?? xml
  const secServ =
    sectionXml(secDps, ['serv', 'Servico', 'service', 'Serv']) ??
    sectionXml(xml, ['serv', 'Servico', 'service', 'Serv']) ??
    xml
  const secIbsCbs =
    sectionXml(secDps, ['IBSCBS', 'ibscbs', 'IbsCbs']) ??
    sectionXml(xml, ['IBSCBS', 'ibscbs', 'IbsCbs'])
  const secValores =
    sectionXml(secDps, ['valores', 'Valores']) ?? sectionXml(xml, ['valores', 'Valores'])
  const cTribNac = onlyDigits(firstValue(secServ, [...TAGS.cTribNac]))
  if (cTribNac) servico.cTribNac = cTribNac
  push('cTribNac', servico.cTribNac, 'Código de tributação nacional')

  const cTribMun = firstValue(secServ, [...TAGS.cTribMun])?.trim()
  if (cTribMun) servico.cTribMun = cTribMun
  push('cTribMun', servico.cTribMun, 'Código municipal')

  const nbs = onlyDigits(firstValue(secServ, [...TAGS.nbs]))
  if (nbs) servico.nbs = nbs
  push('NBS', servico.nbs, 'NBS (9 dígitos)')

  const locPrestSec = sectionXml(secServ, ['locPrest', 'LocPrest', 'locPrestacao']) ?? secServ
  const locPrestacao = onlyDigits(firstValue(locPrestSec, [...TAGS.locPrestacao]))
  if (locPrestacao) servico.locPrestacao = locPrestacao
  push('Local da prestação', servico.locPrestacao, 'Município de prestação (IBGE)')

  const cIndOp = onlyDigits(
    firstValue(secIbsCbs ?? secServ, [...TAGS.cIndOp]) ?? firstValue(xml, [...TAGS.cIndOp]),
  )
  if (cIndOp) servico.cIndOp = cIndOp
  push('cIndOp', servico.cIndOp, 'Indicador da operação')

  const cst = onlyDigits(
    firstValue(secIbsCbs ?? secServ, [...TAGS.cst]) ?? firstValue(xml, [...TAGS.cst]),
  )
  if (cst) servico.cst = cst
  push('CST', servico.cst, 'CST do IBS/CBS')

  const cClassTrib = onlyDigits(
    firstValue(secIbsCbs ?? secServ, [...TAGS.cClassTrib]) ?? firstValue(xml, [...TAGS.cClassTrib]),
  )
  if (cClassTrib) servico.cClassTrib = cClassTrib
  push('cClassTrib', servico.cClassTrib, 'Classe tributária')

  const pAliqRaw = (
    firstValue(secServ, [...TAGS.pAliqIss]) ??
    firstValue(secValores ?? xml, [...TAGS.pAliqIss]) ??
    firstValue(xml, [...TAGS.pAliqIss])
  )?.replace(',', '.')
  if (pAliqRaw && Number.isFinite(Number(pAliqRaw))) {
    servico.aliquotaIss = Number(pAliqRaw).toFixed(2).replace('.', ',')
  }
  push(
    'Alíquota ISS',
    servico.aliquotaIss ? `${servico.aliquotaIss}%` : undefined,
    'Preenchimento manual (referência do XML)',
    false,
  )

  const descricao = firstValue(secServ, [...TAGS.descricao])
  if (descricao) servico.descricao = descricao.slice(0, 2000)
  push(
    'Descrição',
    servico.descricao
      ? `${servico.descricao.slice(0, 80)}${servico.descricao.length > 80 ? '…' : ''}`
      : undefined,
    'Preenchimento manual (referência do XML)',
    false,
  )

  const vServ =
    firstValue(secValores ?? secServ, [...TAGS.vServ]) ??
    firstValue(secServ, [...TAGS.vServ]) ??
    firstValue(xml, [...TAGS.vServ])
  if (vServ) servico.vServ = vServ

  // Retenções: alíquota direta quando houver; senão deriva de valor/base.
  const retencoes: Array<{
    chave: 'pisAliq' | 'cofinsAliq' | 'csllAliq' | 'irrfAliq' | 'inssAliq' | 'issRetidoAliq'
    tags: readonly string[]
    rotulo: string
  }> = [
    { chave: 'pisAliq', tags: TAGS.vPis, rotulo: 'PIS' },
    { chave: 'cofinsAliq', tags: TAGS.vCofins, rotulo: 'COFINS' },
    { chave: 'csllAliq', tags: TAGS.vCsll, rotulo: 'CSLL' },
    { chave: 'irrfAliq', tags: TAGS.vIrrf, rotulo: 'IRRF' },
    { chave: 'inssAliq', tags: TAGS.vInss, rotulo: 'INSS' },
    { chave: 'issRetidoAliq', tags: TAGS.vIssRet, rotulo: 'ISS retido' },
  ]
  for (const ret of retencoes) {
    const valor = firstValue(secServ, [...ret.tags]) ?? firstValue(xml, [...ret.tags])
    const aliq = toAliq(valor, vServ)
    if (aliq) {
      servico[ret.chave] = aliq
      push(
        `${ret.rotulo} (XML)`,
        `${aliq}% de ${vServ}`,
        'Preenchimento manual (referência do XML)',
        false,
      )
    }
  }
  const indRet = firstValue(secServ, [...TAGS.indRet]) ?? firstValue(xml, [...TAGS.indRet])
  if (indRet === '1' || /^true$/i.test(indRet ?? '') || /^s(im)?$/i.test(indRet ?? '')) {
    servico.issRetido = true
    push('ISS retido', 'sim (documento)', 'Reter ISS')
  } else if (servico.issRetidoAliq) {
    servico.issRetido = true
  }

  // ---- Tomador (prioriza a seção toma/tomador) ----
  const secToma =
    sectionXml(secDps, ['toma', 'Tomador', 'tomadorServico', 'TomadorServico']) ??
    sectionXml(xml, ['toma', 'Tomador', 'tomadorServico', 'TomadorServico']) ??
    xml
  const doc = onlyDigits(firstValue(secToma, [...TAGS.documento]))
  if (doc) tomador.documento = doc
  push('Documento', tomador.documento, 'CPF/CNPJ do tomador')

  const nome = firstValue(secToma, [...TAGS.nome])
  if (nome) tomador.nome = nome.slice(0, 150)
  push('Nome', tomador.nome, 'Nome do tomador')

  const email = firstValue(secToma, [...TAGS.email])
  if (email) tomador.email = email.slice(0, 254)
  push('E-mail', tomador.email, 'E-mail')

  const fone = firstValue(secToma, [...TAGS.telefone])
  if (fone) tomador.telefone = fone.slice(0, 20)

  const cep = onlyDigits(firstValue(secToma, [...TAGS.cep]))
  if (cep) tomador.cep = cep
  push('CEP', tomador.cep, 'CEP')

  const logr = firstValue(secToma, [...TAGS.logradouro])
  if (logr) tomador.logradouro = logr.slice(0, 120)
  push('Logradouro', tomador.logradouro, 'Endereço')

  const numero = firstValue(secToma, [...TAGS.numero])
  if (numero) tomador.numero = numero.slice(0, 20)

  const compl = firstValue(secToma, [...TAGS.complemento])
  if (compl) tomador.complemento = compl.slice(0, 60)

  const bairro = firstValue(secToma, [...TAGS.bairro])
  if (bairro) tomador.bairro = bairro.slice(0, 80)

  const mun = firstValue(secToma, [...TAGS.municipio])
  if (mun) tomador.municipio = mun.slice(0, 120)
  push('Município', tomador.municipio, 'Município/UF')

  const cMun = onlyDigits(firstValue(secToma, [...TAGS.cMun]))
  if (cMun) tomador.cMun = cMun

  const uf = firstValue(secToma, [...TAGS.uf])
    ?.toUpperCase()
    .slice(0, 2)
  if (uf) tomador.uf = uf

  const im = firstValue(secToma, [...TAGS.im])
  if (im) tomador.inscricaoMunicipal = im.slice(0, 30)
  const ie = firstValue(secToma, [...TAGS.ie])
  if (ie) tomador.inscricaoEstadual = ie.slice(0, 30)

  if (!servico.cTribNac && !servico.nbs && !servico.cst) {
    avisos.push(
      'Nenhum campo fiscal de serviço reconhecido (cTribNac/NBS/CST). Confira se é um XML de NFS-e/DPS.',
    )
  }
  if (!tomador.documento && !tomador.nome) {
    avisos.push('Tomador não identificado no XML — só os campos de serviço serão aproveitados.')
  }
  if (mapeados.some((m) => !m.auto)) {
    avisos.push(
      'Alíquotas, retenções e descrição NÃO são aplicados — use os valores como referência e preencha manualmente.',
    )
  }

  return { origem, servico, tomador, mapeados, avisos }
}

/** Rótulo amigável da origem detectada. */
export function origemRotulo(origem: NfseXmlOrigem): string {
  if (origem === 'padrao-nacional') return 'Padrão nacional (DPS/NFS-e)'
  if (origem === 'municipal') return 'Municipal (legado)'
  return 'Layout não reconhecido'
}
