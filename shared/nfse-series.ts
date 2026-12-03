/**
 * Faixas oficiais de série da DPS — Portal Nacional da NFS-e.
 *
 * Fontes:
 * - Anexo I (leiaute + RN da DPS/NFS-e v1.01, 09/02/2026): a série indica o
 *   CANAL de emissão; fora da faixa do canal → rejeição E0010
 *   ("A série informada na DPS não pertence à faixa definida para o tipo de
 *   emissor utilizado para a sua emissão").
 * - FAQ oficial v1.3 (06/11/2026), tema 18 (numeração de NFS-e e DPS).
 * - Guia do Emissor Público Nacional Web v1.3 (31/10/2026).
 *
 * O AurumBit emite por sistema próprio (API/Web Service) → faixa 00001–49999.
 * Séries de outros canais (móvel, web, transcrição) são recusadas pelo portal
 * com E0010 quando chegam pela API — por isso a validação é fail-closed aqui.
 */

export type CanalEmissao = 'api' | 'movel' | 'web' | 'transcricao'

export interface FaixaSerie {
  canal: CanalEmissao
  inicio: number
  fim: number
  rotulo: string
  descricao: string
}

export const FAIXAS_SERIE_DPS: FaixaSerie[] = [
  {
    canal: 'api',
    inicio: 1,
    fim: 49999,
    rotulo: '00001–49999',
    descricao: 'Aplicativo próprio / API (Web Service) — canal deste sistema',
  },
  {
    canal: 'movel',
    inicio: 50000,
    fim: 69999,
    rotulo: '50000–69999',
    descricao: 'Emissor Móvel (App oficial)',
  },
  {
    canal: 'web',
    inicio: 70000,
    fim: 79999,
    rotulo: '70000–79999',
    descricao: 'Emissor Web (Portal Nacional)',
  },
  {
    canal: 'transcricao',
    inicio: 80000,
    fim: 89999,
    rotulo: '80000–89999',
    descricao: 'Transcrição manual pela web',
  },
]

/** Série padrão para emissão via API (primeira da faixa). */
export const SERIE_PADRAO_API = '00001'

export function faixaDeSerie(serie: string): FaixaSerie | null {
  const n = Number((serie ?? '').replace(/\D/g, ''))
  if (!Number.isInteger(n)) return null
  return FAIXAS_SERIE_DPS.find((f) => n >= f.inicio && n <= f.fim) ?? null
}

/** Série válida para emissão via API (canal deste sistema). */
export function isSerieApi(serie: string): boolean {
  return faixaDeSerie(serie)?.canal === 'api'
}

/**
 * Mensagem de rejeição no padrão do portal (E0010), indicando a faixa correta
 * e — quando a série é de outro canal — qual canal ela pertence.
 */
export function erroSerieForaDaFaixa(serie: string): string {
  const faixa = faixaDeSerie(serie)
  if (!faixa) {
    return `Série ${serie} inválida: use 5 dígitos dentro de 00001–89999 (E0010 — faixa do canal)`
  }
  return (
    `Série ${serie} fora da faixa deste sistema (E0010): ` +
    `pertence ao canal "${faixa.descricao}" (${faixa.rotulo}). ` +
    `Para emissão via API, use uma série de 00001–49999 (padrão ${SERIE_PADRAO_API}).`
  )
}

export function formatarSerie(input: string | number): string {
  const digits = String(input ?? '')
    .replace(/\D/g, '')
    .slice(-5)
  if (!digits) return ''
  return digits.padStart(5, '0')
}
