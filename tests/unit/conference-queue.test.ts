import { describe, expect, it } from 'vitest'
import {
  canProtocolQueueItem,
  conferenceQueueBadge,
  conferenceQueueDuplicateReason,
  conferenceQueueGap,
  formatConferenceCnpj,
  groupConferenceQueue,
  isRecognizedQueueItem,
  restoreConferenceQueue,
  type ConferenceQueueItem,
} from '../../src/lib/conference-queue'

function item(overrides: Partial<ConferenceQueueItem> = {}): ConferenceQueueItem {
  return {
    id: 'item-1',
    fileName: 'guia.pdf',
    stagingPath: 'staging\\guia.pdf',
    status: 'ready',
    templateId: 'template-1',
    protocolEligible: true,
    protocolConfidence: 100,
    clientId: 'client-1',
    obligationId: 'obligation-1',
    competence: '2026-11',
    ...overrides,
  }
}

describe('fila temporária de conferência', () => {
  it('restaura itens e converte trabalhos interrompidos em prontos para reprocessar', () => {
    const restored = restoreConferenceQueue(
      JSON.stringify({
        version: 1,
        items: [
          item({ status: 'recognizing' }),
          item({
            id: 'manual',
            status: 'manual-ready',
            manualClassification: true,
            manualData: { value: '125,50', barcode: '1234567890' },
          }),
          { ...item({ id: 'sent' }), status: 'sent' },
          { ...item({ id: 'unsafe', stagingPath: '' }), status: 'staged' },
        ],
      }),
    )
    expect(restored).toHaveLength(2)
    expect(restored[0]).toMatchObject({ id: 'item-1', status: 'staged' })
    expect(restored[1]).toMatchObject({
      id: 'manual',
      status: 'manual-ready',
      manualClassification: true,
      manualData: { value: '125,50', barcode: '1234567890' },
    })
  })

  it('restaura a decisão de duplicidade pendente de protocolo (sem protocolar sozinha)', () => {
    const restored = restoreConferenceQueue(
      JSON.stringify({
        version: 1,
        items: [
          item({
            status: 'protocol-review',
            pendingProtocolFileId: 'file-1',
            duplicateDecision: 'replace',
            duplicateTargetFileId: 'file-0',
          }),
        ],
      }),
    )
    expect(restored[0]).toMatchObject({
      status: 'protocol-review',
      pendingProtocolFileId: 'file-1',
      duplicateDecision: 'replace',
      duplicateTargetFileId: 'file-0',
    })
    expect(conferenceQueueDuplicateReason(restored[0]!)).toBeNull()
  })

  it('só sinaliza duplicidade confirmada pelo Main para um arquivo já protocolado', () => {
    expect(conferenceQueueDuplicateReason(item({ fileHash: 'a'.repeat(64) }))).toBeNull()
    expect(conferenceQueueDuplicateReason(item({ backendDuplicate: true }))).toContain('idêntico')
  })

  it('só libera para protocolo em lote itens prontos, reconhecidos ou classificados manualmente', () => {
    const automated = item()
    expect(canProtocolQueueItem(automated)).toBe(true)
    expect(canProtocolQueueItem(item({ status: 'attention' }))).toBe(false)
    expect(canProtocolQueueItem(item({ backendDuplicate: true }))).toBe(false)
    const manual = item({
      status: 'manual-ready',
      templateId: '',
      manualClassification: true,
      manualData: { value: null, barcode: null },
      protocolEligible: false,
    })
    expect(canProtocolQueueItem(manual)).toBe(true)
    expect(canProtocolQueueItem({ ...manual, backendDuplicate: true })).toBe(false)
  })

  it('verde = reconhecido: pronto sem elegibilidade direta ainda entra em lote via conferência final', () => {
    // Certificado reconhecido (molde + cliente + obrigação + competência) mas com
    // direto indisponível (mandato/auto pendente): não pode exigir lápis manual,
    // deve ser selecionável para protocolar via conferência final.
    const recognizedWithoutDirect = item({
      protocolEligible: false,
      protocolConfidence: undefined,
    })
    expect(isRecognizedQueueItem(recognizedWithoutDirect)).toBe(true)
    expect(canProtocolQueueItem(recognizedWithoutDirect)).toBe(true)
    // Sem competência, não é reconhecido e não entra em lote.
    expect(isRecognizedQueueItem(item({ competence: '' }))).toBe(false)
    expect(canProtocolQueueItem(item({ competence: '' }))).toBe(false)
    // Razão social divergente bloqueia o verde.
    expect(isRecognizedQueueItem(item({ clientNameVerified: false }))).toBe(false)
    expect(canProtocolQueueItem(item({ clientNameVerified: false }))).toBe(false)
  })

  it('formata CNPJ e agrupa vários documentos sob o cliente', () => {
    const groups = groupConferenceQueue(
      [item(), item({ id: 'item-2', fileName: 'outra-guia.pdf' })],
      [{ id: 'client-1', name: 'Empresa Exemplo Ltda', document: '11222333000181' }],
    )
    expect(formatConferenceCnpj('11222333000181')).toBe('11.222.333/0001-81')
    expect(formatConferenceCnpj('')).toBe('')
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({
      clientName: 'Empresa Exemplo Ltda',
      clientDocument: '11222333000181',
    })
    expect(groups[0]?.items).toHaveLength(2)
  })

  it('“Não parametrizado” só quando NENHUM layout reconheceu o documento', () => {
    // Layout reconhecido + CNPJ lido, mas sem cliente cadastrado.
    const semCliente = item({
      status: 'attention',
      clientId: '',
      clientName: undefined,
      clientDocument: undefined,
      extractedCnpj: '11222333000181',
      clientMatchCount: 0,
      gap: 'client',
    })
    expect(conferenceQueueGap(semCliente)).toBe('client')
    expect(conferenceQueueBadge(semCliente)).toEqual({
      label: 'Cliente não identificado',
      tone: 'warning',
    })

    // Nenhum layout reconheceu: aí sim é "não parametrizado".
    const semLayout = item({ status: 'attention', templateId: '', clientId: '' })
    expect(conferenceQueueBadge(semLayout)).toEqual({
      label: 'Não parametrizado',
      tone: 'danger',
    })

    // CNPJ ambíguo tem selo próprio.
    expect(conferenceQueueBadge({ ...semCliente, clientMatchCount: 2 }).label).toBe(
      'Cliente ambíguo',
    )

    // Obrigação ausente depois do cliente identificado.
    const semObrigacao = item({ status: 'attention', obligationId: '', gap: 'obligation' })
    expect(conferenceQueueBadge(semObrigacao).label).toBe('Obrigação não identificada')

    // Competência ausente.
    const semCompetencia = item({ status: 'attention', competence: '', gap: 'competence' })
    expect(conferenceQueueBadge(semCompetencia).label).toBe('Competência não identificada')

    // Manual continua manual; duplicidade vence tudo.
    expect(
      conferenceQueueBadge(
        item({
          status: 'manual-ready',
          templateId: '',
          manualClassification: true,
          manualData: { value: null, barcode: null },
        }),
      ).label,
    ).toBe('Manual')
    expect(conferenceQueueBadge(item({ backendDuplicate: true })).label).toBe('Duplicidade')
  })

  it('persiste CNPJ lido e motivo do reconhecimento ao restaurar a fila', () => {
    const restored = restoreConferenceQueue(
      JSON.stringify({
        version: 1,
        items: [
          item({
            status: 'attention',
            clientId: '',
            extractedCnpj: '11222333000181',
            clientMatchCount: 0,
            gap: 'client',
          }),
        ],
      }),
    )
    expect(restored[0]).toMatchObject({
      extractedCnpj: '11222333000181',
      clientMatchCount: 0,
      gap: 'client',
    })

    // Payload antigo e gap inválido continuam compatíveis.
    const legacy = restoreConferenceQueue(
      JSON.stringify({ version: 1, items: [item({ gap: 'inventado' as never })] }),
    )
    expect(legacy[0]?.gap).toBeUndefined()
    expect(legacy[0]?.extractedCnpj).toBeUndefined()
  })

  it('agrupa desconhecidos pelo CNPJ lido, não um grupo por arquivo', () => {
    const groups = groupConferenceQueue(
      [
        item({ id: 'a', clientId: '', clientName: undefined, extractedCnpj: '11222333000181' }),
        item({ id: 'b', clientId: '', clientName: undefined, extractedCnpj: '11222333000181' }),
        item({ id: 'c', clientId: '', clientName: undefined }),
      ],
      [],
    )
    expect(groups).toHaveLength(2)
    const comCnpj = groups.find((group) => group.key === 'unknown-cnpj:11222333000181')
    expect(comCnpj).toMatchObject({
      clientName: 'Cliente não identificado',
      clientDocument: '11222333000181',
    })
    expect(comCnpj?.items).toHaveLength(2)
    expect(groups.find((group) => group.key === 'unknown:c')?.clientDocument).toBe('')
  })
})
