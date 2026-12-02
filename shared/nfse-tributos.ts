/**
 * NFS-e — Núcleo tributário compartilhado (front + main).
 *
 * Centraliza TODAS as regras de cálculo que antes viviam espalhadas entre
 * `fiscal-values-policy.ts` (main), `emitir/page.tsx` e `tax-settings-panel.tsx`:
 *
 * - Base de cálculo do IBS/CBS (REGRA DE OURO: ISS **NÃO** compõe a base);
 * - Retenções (PIS / COFINS / CSLL / IRRF / INSS / ISS-retido) como % do bruto;
 * - As 3 sistemáticas do Simples Nacional para IBS/CBS (LC 214/2025);
 * - Formatação / parsing pt-BR e arredondamento bancário a 2 casas.
 *
 * Referências:
 * - LC 116/2003 — ISS (alíquota 2%–5%);
 * - LC 123/2006 — Simples Nacional;
 * - LC 214/2025, arts. 4º (base de cálculo), 26, 125–131 (Simples/MEI no
 *   IBS/CBS: dentro do DAS × fora do DAS no regime regular × imune/isento);
 * - Leiaute DPS v1.01 + NT 009 (CST/cClassTrib/cIndOp).
 */

export type SimplesSistematica = 'simples_das' | 'regime_regular' | 'hibrido' | 'imune_isenta'

export interface SimplesSistematicaOption {
  value: SimplesSistematica
  titulo: string
  descricao: string
  /** CST sugerido quando a sistemática é escolhida. */
  cstSugerido: string
  /** Se deve destacar valores de IBS/CBS no documento. */
  destacaIbsCbs: boolean
}

export const SIMPLES_SISTEMATICAS: SimplesSistematicaOption[] = [
  {
    value: 'simples_das',
    titulo: 'Simples Nacional — DAS (sem destaque)',
    descricao:
      'IBS/CBS recolhidos dentro do DAS. Sem destaque no documento e sem geração de crédito ao tomador. Uso geral do Simples.',
    cstSugerido: '000',
    destacaIbsCbs: false,
  },
  {
    value: 'regime_regular',
    titulo: 'Regime regular — com destaque (alíquota)',
    descricao:
      'Optante que apura IBS/CBS fora do DAS (LC 214/2025, arts. 125–131). Destaca IBS/CBS com alíquota e permite crédito ao tomador.',
    cstSugerido: '000',
    destacaIbsCbs: true,
  },
  {
    value: 'hibrido',
    titulo: 'Híbrido — CBS no DAS + IBS no regime regular',
    descricao:
      'Sistemática 2 do regApIBSCBSSN (NT 009 v1.01): CBS dentro do DAS, IBS apurado por fora com destaque.',
    cstSugerido: '000',
    destacaIbsCbs: true,
  },
  {
    value: 'imune_isenta',
    titulo: 'Imunidade / Isenção / Exportação',
    descricao:
      'Sem tributação de IBS/CBS. Exportação de serviços, imunidade ou isenção — CST 410 (ou 400 para isenção).',
    cstSugerido: '410',
    destacaIbsCbs: false,
  },
]

export function findSistematica(value: string | null | undefined): SimplesSistematicaOption | null {
  if (!value) return null
  return SIMPLES_SISTEMATICAS.find((o) => o.value === value) ?? null
}

/** Tributos tratados como RETENÇÃO informativa (não vão ao DPS v1.01). */
export type RetencaoKey = 'pis' | 'cofins' | 'csll' | 'irrf' | 'inss' | 'issRetido'

export interface RetencaoConfig {
  /** Alíquota em % (ex.: 1.5 = 1,5%). */
  aliquota: number
  /** Quando true, o valor é retido (abate o líquido). Sempre true p/ retenções. */
  retido: boolean
}

export interface CalculoRetencoesInput {
  /** Valor bruto do serviço. */
  vServ: number
  pis?: RetencaoConfig | number | null
  cofins?: RetencaoConfig | number | null
  csll?: RetencaoConfig | number | null
  irrf?: RetencaoConfig | number | null
  inss?: RetencaoConfig | number | null
  /** ISS retido na fonte (≠ ISS próprio destacado). */
  issRetido?: RetencaoConfig | number | null
}

export interface RetencaoLinha {
  key: RetencaoKey
  rotulo: string
  aliquota: number
  base: number
  valor: number
}

function asAliquota(v: RetencaoConfig | number | null | undefined): number {
  if (v == null) return 0
  const n = typeof v === 'number' ? v : v.aliquota
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** Arredonda para centavos (half-up), padrão fiscal. */
export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round((value + Number.EPSILON) * 100) / 100
}

/**
 * Base de cálculo do IBS/CBS.
 *
 * REGRA DE OURO (LC 214/2025, art. 4º): a base é o valor da operação
 * (vServ − descontos incondicionados − deduções admitidas). Desconto
 * CONDICIONADO não reduz a base (informativo, como no ISS).
 * ISS, INSS, IRRF, PIS, COFINS e CSLL **NUNCA** entram nem saem da base —
 * são tributos/retenções paralelas. Em particular: **ISS NÃO SOMA (e nem
 * subtrai) a base do IBS/CBS**.
 */
export function baseIbsCbs(input: {
  vServ: number
  vDescIncond?: number
  vDescCond?: number
  deducao?: number
}): number {
  const vServ = Number(input.vServ) || 0
  const d1 = Number(input.vDescIncond) || 0
  const ded = Number(input.deducao) || 0
  return round2(Math.max(0, vServ - d1 - ded))
}

/** Base das retenções: por padrão, o VALOR BRUTO do serviço. */
export function baseRetencao(vServ: number, override?: number | null): number {
  if (override != null && Number.isFinite(override) && (override as number) >= 0) {
    return round2(override as number)
  }
  return round2(vServ)
}

/** valor = base × alíquota% (arredondado a centavos). */
export function calcRetencao(base: number, aliquotaPct: number): number {
  if (!Number.isFinite(base) || !Number.isFinite(aliquotaPct) || aliquotaPct <= 0 || base <= 0)
    return 0
  return round2((base * aliquotaPct) / 100)
}

const ROTULOS: Record<RetencaoKey, string> = {
  pis: 'PIS',
  cofins: 'COFINS',
  csll: 'CSLL',
  irrf: 'IRRF',
  inss: 'INSS',
  issRetido: 'ISS retido',
}

/** Calcula todas as retenções a partir do bruto. */
export function calcRetencoes(input: CalculoRetencoesInput): {
  linhas: RetencaoLinha[]
  totalRetido: number
  liquido: number
} {
  const vServ = round2(input.vServ)
  const entries: Array<[RetencaoKey, RetencaoConfig | number | null | undefined]> = [
    ['pis', input.pis],
    ['cofins', input.cofins],
    ['csll', input.csll],
    ['irrf', input.irrf],
    ['inss', input.inss],
    ['issRetido', input.issRetido],
  ]
  const linhas: RetencaoLinha[] = entries.map(([key, cfg]) => {
    const aliquota = asAliquota(cfg)
    const base = baseRetencao(vServ)
    return { key, rotulo: ROTULOS[key], aliquota, base, valor: calcRetencao(base, aliquota) }
  })
  const totalRetido = round2(linhas.reduce((acc, l) => acc + l.valor, 0))
  return { linhas, totalRetido, liquido: round2(vServ - totalRetido) }
}

/** ISS próprio: vBC × alíquota (2%–5%, LC 116/2003). */
export function calcIssProprio(vBC: number, aliquotaPct: number): number {
  return calcRetencao(vBC, aliquotaPct)
}

export function isIssAliquotaValida(pAliq: number): boolean {
  return Number.isFinite(pAliq) && pAliq >= 2 && pAliq <= 5
}

/** Total da nota (valor cheio, antes das retenções) = vServ − desc. incond. */
export function totalNota(vServ: number, descIncond: number): number {
  return round2((Number(vServ) || 0) - (Number(descIncond) || 0))
}

/** Parsing tolerante pt-BR: "10.000,50" | "10000.50" | "6,00" → number. */
export function parseBrNumber(input: string | number | null | undefined): number {
  if (typeof input === 'number') return Number.isFinite(input) ? input : 0
  if (!input) return 0
  const s = String(input).trim()
  if (!s) return 0
  // "10.000,50" → remove milhares, troca vírgula; "10000.50" mantém.
  const normalized = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s
  const n = Number(normalized.replace(/[^0-9.-]/g, ''))
  return Number.isFinite(n) ? n : 0
}

/** Formata número no padrão exibido (2 casas, pt-BR). */
export function formatBr(value: number, fractionDigits = 2): string {
  if (!Number.isFinite(value)) return (0).toFixed(fractionDigits).replace('.', ',')
  return value.toLocaleString('pt-BR', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  })
}

/** Alíquotas de referência das retenções federais (para placeholder/sugestão). */
export const RETENCAO_REFERENCIA: Record<RetencaoKey, { aliquota: number; nota: string }> = {
  pis: { aliquota: 0.65, nota: 'PIS/PASEP — retenção típica 0,65% (lucro presumido/real)' },
  cofins: { aliquota: 3, nota: 'COFINS — retenção típica 3% (cumulativo)' },
  csll: { aliquota: 1, nota: 'CSLL — retenção típica 1% sobre serviços' },
  irrf: { aliquota: 1.5, nota: 'IRRF — 1,5% regra geral p/ serviços (há exceções 1% / 4,8%)' },
  inss: {
    aliquota: 11,
    nota: 'INSS — 11% sobre mão de obra (cessão/empreitada, quando aplicável)',
  },
  issRetido: { aliquota: 5, nota: 'ISS retido — alíquota do município (2%–5%)' },
}
