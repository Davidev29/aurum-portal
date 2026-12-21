'use client'

import type { AppSettings, Client } from '@shared/types'
import type { ClientRevenueMonth } from '@shared/revenue-collection'
import { formatCentsToBRL } from '@shared/currency'
import { formatDocument } from '@shared/validation'
import { generateReportPdf, type GenerateReportResult, type ReportSection } from './report-document'

/**
 * Declaração de faturamento do cliente: tabela do período (sempre os últimos 12
 * meses por padrão), total, dados da empresa e campo de assinatura do contador
 * com CRC. Emitida no Modelo Timbrado do sistema (office + letterhead).
 */
export type RevenueDeclarationSettings = Pick<AppSettings, 'office' | 'letterhead'>

export interface GenerateRevenueDeclarationInput {
  client: Client
  /** Competências do período em ordem (AAAA-MM); o mês sem histórico sai "—". */
  periodMonths: string[]
  periodLabel: string
  /** Linhas consolidadas do histórico dentro do período. */
  months: ClientRevenueMonth[]
  settings: RevenueDeclarationSettings
  generatedAt?: Date
}

function formatCompetence(competence: string): string {
  return `${competence.slice(5)}/${competence.slice(0, 4)}`
}

function formatDateBr(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`
}

export function generateRevenueDeclaration(
  input: GenerateRevenueDeclarationInput,
): Promise<GenerateReportResult> {
  const generatedAt = input.generatedAt ?? new Date()
  const byCompetence = new Map(input.months.map((month) => [month.competence, month]))
  const rows = input.periodMonths.map((competence) => {
    const month = byCompetence.get(competence)
    return [formatCompetence(competence), month ? formatCentsToBRL(month.valueCentavos) : '—']
  })
  const total = input.months.reduce((sum, month) => sum + month.valueCentavos, 0)
  const companyDocument = formatDocument(input.client.document)
  const city = (input.client.municipio ?? input.settings.office.city ?? '').trim()
  const dateLine = `${city ? `${city}, ` : ''}${formatDateBr(generatedAt)}`
  const accountantName =
    input.settings.office.accountantName || input.settings.office.managerName || ''
  const accountantCrc = input.settings.office.accountantCrc || ''
  const media = input.months.length > 0 ? Math.round(total / input.months.length) : 0
  const ordered = [...input.months].sort((a, b) => a.valueCentavos - b.valueCentavos)
  const menor = ordered[0]
  const maior = ordered[ordered.length - 1]

  const resumo = [
    `Total declarado no período: ${formatCentsToBRL(total)}.`,
    `Média mensal: ${formatCentsToBRL(media)}.`,
    ...(input.months.length > 1 && maior && menor
      ? [
          `Maior faturamento: ${formatCompetence(maior.competence)} — ${formatCentsToBRL(maior.valueCentavos)}.`,
          `Menor faturamento: ${formatCompetence(menor.competence)} — ${formatCentsToBRL(menor.valueCentavos)}.`,
        ]
      : []),
  ]

  const sections: ReportSection[] = [
    {
      heading: 'Declaração de Faturamento',
      paragraphs: [
        `Declaro, para os devidos fins, que o faturamento da empresa ${input.client.name}, inscrita no documento ${companyDocument}, no período de ${input.periodLabel}, está consolidado na tabela abaixo.`,
      ],
    },
    {
      heading: 'Faturamento por competência',
      table: {
        columns: ['Competência', 'Faturamento (R$)'],
        widths: [1, 1.4],
        align: ['left', 'right'],
        rows: [...rows, ['Total do período', formatCentsToBRL(total)]],
      },
      spacingAfter: 10,
    },
    {
      heading: 'Resumo do período',
      paragraphs: resumo,
      spacingAfter: 18,
    },
    {
      heading: 'Assinaturas',
      align: 'center',
      paragraphs: [
        '____________________________________________________',
        `${input.client.name}`,
        `CNPJ/CPF: ${companyDocument}`,
        ...(input.client.municipio ? [input.client.municipio] : []),
      ],
      spacingAfter: 34,
    },
    {
      align: 'center',
      paragraphs: [
        '____________________________________________________',
        `Contador: ${accountantName || '____________________'}`,
        `CRC: ${accountantCrc || '____________________'}`,
      ],
      spacingAfter: 34,
    },
    {
      align: 'center',
      paragraphs: [dateLine],
    },
  ]

  return generateReportPdf({
    title: 'Declaracao de Faturamento',
    subtitle: 'Faturamento consolidado das declarações recebidas',
    meta: [
      `Período: ${input.periodLabel}`,
      `Cliente: ${input.client.name}`,
      `Gerado em ${formatDateBr(generatedAt)}`,
    ],
    office: input.settings.office,
    letterhead: input.settings.letterhead,
    generatedAt,
    sections,
  })
}
