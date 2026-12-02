import { AppError } from '../../errors'
import { findCclassTrib, findCindOp, findCst } from '@shared/nfse-catalogo'
import { normalizeCtribNac, normalizeNbs } from '@shared/nfse-catalogo'
import {
  baseIbsCbs as sharedBaseIbsCbs,
  calcRetencoes,
  parseBrNumber,
  round2,
} from '@shared/nfse-tributos'

export interface FiscalEnquadramento {
  cTribNac: string
  cTribMun?: string | null
  nbs: string
  cst: string
  cClassTrib: string
  cIndOp: string
  regimeTributario: string
}

/** Simples Nacional só admite CST 000/200/410 (recorte NFS-e); imunidade exige 410. */
const SIMPLES_CST = new Set(['000', '200', '410'])

export function validateFiscalEnquadramento(input: FiscalEnquadramento): void {
  const cTribNac = (input.cTribNac ?? '').replace(/\D/g, '')
  if (cTribNac.length !== 6) throw new AppError('VALIDATION', 'cTribNac com 6 digitos')
  const nbs = normalizeNbs(input.nbs ?? '')
  if (nbs.length !== 9) throw new AppError('VALIDATION', 'NBS com 9 digitos (Anexo B v1.01)')

  const cst = findCst(input.cst)
  if (!cst) throw new AppError('VALIDATION', `CST inexistente: ${input.cst}`)
  const cClass = findCclassTrib(input.cClassTrib, { cst: input.cst })
  if (!cClass)
    throw new AppError(
      'VALIDATION',
      `cClassTrib ${input.cClassTrib} nao pertence ao CST ${input.cst}`,
    )
  const cIndOp = findCindOp(input.cIndOp)
  if (!cIndOp) throw new AppError('VALIDATION', `cIndOp inexistente: ${input.cIndOp}`)
  if (!cIndOp.servico) {
    throw new AppError('VALIDATION', `cIndOp ${input.cIndOp} nao e de servico (NFS-e)`)
  }
  if (input.regimeTributario === 'simples_nacional' || input.regimeTributario === 'mei') {
    if (!SIMPLES_CST.has(input.cst)) {
      throw new AppError('VALIDATION', `CST ${input.cst} incompativel com Simples/MEI`)
    }
  }
  if (input.regimeTributario === 'imune_isento' && input.cst !== '410') {
    throw new AppError('VALIDATION', 'Imunidade/isencao exige CST 410')
  }
  void normalizeCtribNac
}

export function validateValores(input: {
  vServ: number
  vDescIncond?: number
  vDescCond?: number
  deducao?: number
  pAliq: number
  issRetido: boolean
  tomadorTipo: string
  /** Retenções informativas (% sobre o bruto). Não alteram vBC/vISS. */
  retencoes?: {
    pis?: number | null
    cofins?: number | null
    csll?: number | null
    irrf?: number | null
    inss?: number | null
    issRetidoAliq?: number | null
  } | null
}): { vBC: number; vISS: number; vBC_IbsCbs: number; retencoes: ReturnType<typeof calcRetencoes> } {
  const {
    vServ,
    vDescIncond = 0,
    vDescCond = 0,
    deducao = 0,
    pAliq,
    issRetido,
    tomadorTipo,
  } = input
  if (!Number.isFinite(vServ) || vServ <= 0)
    throw new AppError('VALIDATION', 'vServ deve ser maior que zero')
  for (const [k, v] of Object.entries({ vDescIncond, vDescCond, deducao }) as Array<
    [string, number]
  >) {
    if (!Number.isFinite(v) || v < 0) throw new AppError('VALIDATION', `${k} invalido`)
  }
  if (vDescIncond + deducao > vServ) {
    throw new AppError('VALIDATION', 'Desconto incondicionado + deducao nao pode exceder vServ')
  }
  if (!Number.isFinite(pAliq) || pAliq < 2 || pAliq > 5) {
    throw new AppError('VALIDATION', 'Aliquota ISS entre 2% e 5% (LC 116)')
  }
  if (issRetido && tomadorTipo === 'nao_identificado') {
    throw new AppError('VALIDATION', 'ISS retido exige tomador identificado')
  }
  if (issRetido && tomadorTipo === 'exterior') {
    throw new AppError('VALIDATION', 'ISS retido nao se aplica a tomador no exterior')
  }
  // vBC do ISS: vServ − desc. incondicionado − deduções (desc. condicionado NÃO reduz).
  const vBC = Math.round((vServ - vDescIncond - deducao) * 100) / 100
  const vISS = Math.round(((vBC * pAliq) / 100) * 100) / 100
  // REGRA DE OURO (LC 214/2025, art. 12 §2º, V): a base do IBS/CBS é a mesma
  // do ISS **antes** do ISS — o ISS (próprio ou retido) NUNCA soma nem subtrai
  // a base. Retenções (IRRF/INSS/PIS/COFINS/CSLL) também não alteram a base.
  const vBC_IbsCbs = sharedBaseIbsCbs({ vServ, vDescIncond, vDescCond, deducao })
  const r = input.retencoes ?? {}
  const retencoes = calcRetencoes({
    vServ,
    pis: parseBrNumber((r.pis ?? 0) as number),
    cofins: parseBrNumber((r.cofins ?? 0) as number),
    csll: parseBrNumber((r.csll ?? 0) as number),
    irrf: parseBrNumber((r.irrf ?? 0) as number),
    inss: parseBrNumber((r.inss ?? 0) as number),
    issRetido: issRetido ? parseBrNumber((r.issRetidoAliq ?? pAliq) as number) : 0,
  })
  void round2
  return { vBC, vISS, vBC_IbsCbs, retencoes }
}

/** Construção civil 07.x exige obra. */
export function validateObra(cTribNac: string, obra: unknown): void {
  const isObra = cTribNac.replace(/\D/g, '').startsWith('07')
  if (isObra && !obra) throw new AppError('VALIDATION', 'cTribNac 07.x exige dados da obra')
}
