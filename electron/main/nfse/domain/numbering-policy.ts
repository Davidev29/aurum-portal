import { AppError } from '../../errors'
import { faixaDeSerie, formatarSerie as formatarSerieOficial } from '@shared/nfse-series'

/**
 * Série da DPS — faixas oficiais por canal (Anexo I v1.01; E0010 no portal).
 * Este sistema emite via API → só 00001–49999. Séries de outros canais
 * (50000 móvel, 70000 web, 80000 transcrição) são recusadas aqui antes da
 * rede, com a mesma mensagem do portal.
 */
export function validateSerie(serie: string): void {
  if (!/^\d{5}$/.test(serie)) throw new AppError('VALIDATION', 'Serie deve ter 5 digitos')
  const n = Number(serie)
  if (!Number.isInteger(n) || n < 1 || n > 89999) {
    throw new AppError(
      'VALIDATION',
      `Serie ${serie} inválida: use 5 dígitos dentro de 00001–89999 (E0010 — faixa do canal)`,
    )
  }
  const faixa = faixaDeSerie(serie)
  if (!faixa || faixa.canal !== 'api') {
    throw new AppError(
      'VALIDATION',
      `Série ${serie} fora da faixa deste sistema (E0010): ` +
        `pertence ao canal "${faixa?.descricao ?? 'desconhecido'}" (${faixa?.rotulo ?? '—'}). ` +
        'Para emissão via API, use uma série de 00001–49999 (padrão 00001).',
    )
  }
}

export function validateNDps(nDps: number | string): void {
  const n = typeof nDps === 'string' ? Number(nDps) : nDps
  if (!Number.isInteger(n) || n < 1 || n > 999999999999999) {
    throw new AppError('VALIDATION', 'nDPS fora do intervalo permitido')
  }
}

export function formatSerie(value: number): string {
  return formatarSerieOficial(value)
}
