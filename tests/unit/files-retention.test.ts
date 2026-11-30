import { describe, expect, it } from 'vitest'
import {
  FILES_METADATA_RETENTION_DAYS,
  FILES_RETENTION_DAYS,
  FILES_RETENTION_MAX_DAYS,
} from '../../shared/constants'
import { appSettingsSchema } from '../../shared/settings'
import { coerceSettings, DEFAULT_SETTINGS } from '../../shared/settings'
import {
  planPurge,
  type PurgeCandidate,
  type RetentionSettings,
} from '../../electron/main/files/retention'

const SETTINGS: RetentionSettings = {
  filesRetentionDays: FILES_RETENTION_DAYS,
  filesMetadataRetentionDays: FILES_METADATA_RETENTION_DAYS,
}
const NOW = new Date('2026-11-28T00:00:00.000Z')

function row(id: string, overrides: Partial<PurgeCandidate> = {}): PurgeCandidate {
  return {
    id,
    clientId: 'client-1',
    obligationId: 'obligation-1',
    status: 'archived',
    protocolStatus: 'none',
    archivedAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('política de retenção decidida pelo dono', () => {
  it('constantes e defaults: 90 dias de originais e 5 anos de metadados', () => {
    expect(FILES_RETENTION_DAYS).toBe(90)
    expect(FILES_METADATA_RETENTION_DAYS).toBe(1825)
    expect(FILES_RETENTION_MAX_DAYS).toBe(3650)
    expect(DEFAULT_SETTINGS.filesRetentionDays).toBe(90)
    expect(DEFAULT_SETTINGS.filesMetadataRetentionDays).toBe(1825)
    expect(appSettingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true)
    expect(
      appSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, filesRetentionDays: 0 }).success,
    ).toBe(false)
    expect(
      appSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, filesMetadataRetentionDays: 0 }).success,
    ).toBe(false)
    const coerced = coerceSettings({
      filesRetentionDays: 30,
      filesMetadataRetentionDays: 2500,
    })
    expect(coerced.filesRetentionDays).toBe(30)
    expect(coerced.filesMetadataRetentionDays).toBe(2500)
  })
})

describe('planPurge — pura, sem unlink', () => {
  it('separa originais, metadados e o que deve ser mantido', () => {
    const plan = planPurge(
      [
        row('recente', { archivedAt: '2026-11-20T00:00:00.000Z' }),
        row('limite-90', { archivedAt: '2026-08-30T00:00:00.000Z' }),
        row('91-dias', { archivedAt: '2026-08-29T00:00:00.000Z' }),
        row('antigo'),
        row('muito-antigo', { archivedAt: '2021-01-01T00:00:00.000Z' }),
        row('protocolado', { protocolStatus: 'registered' }),
        row('protocolado-prescrito', {
          protocolStatus: 'registered',
          archivedAt: '2020-01-01T00:00:00.000Z',
        }),
        row('quarentena', { status: 'quarantined' }),
        row('staged-antigo', { status: 'staged', archivedAt: null }),
        row('data-invalida', { archivedAt: 'nao-e-data', createdAt: 'nao-e-data' }),
      ],
      SETTINGS,
      NOW,
    )

    expect(plan.generatedAt).toBe('2026-11-28T00:00:00.000Z')
    expect(plan.retentionDays).toBe(90)
    expect(plan.metadataRetentionDays).toBe(1825)
    expect(plan.documents.map((entry) => entry.fileId)).toEqual([
      '91-dias',
      'antigo',
      'staged-antigo',
    ])
    expect(plan.documents.every((entry) => entry.reason === 'documents-retention')).toBe(true)
    expect(plan.metadata.map((entry) => entry.fileId)).toEqual([
      'muito-antigo',
      'protocolado-prescrito',
    ])
    expect(plan.metadata.every((entry) => entry.reason === 'metadata-retention')).toBe(true)
    expect(plan.keep.find((entry) => entry.fileId === 'recente')?.reason).toBe('within-retention')
    expect(plan.keep.find((entry) => entry.fileId === 'limite-90')?.reason).toBe('within-retention')
    expect(plan.keep.find((entry) => entry.fileId === 'protocolado')?.reason).toBe(
      'protocol-registered',
    )
    expect(plan.keep.find((entry) => entry.fileId === 'quarentena')?.reason).toBe('status-excluded')
    expect(plan.keep.find((entry) => entry.fileId === 'data-invalida')?.reason).toBe('invalid-date')
  })

  it('respeita prazos configurados pelo operador', () => {
    const plan = planPurge(
      [row('x', { archivedAt: '2026-11-01T00:00:00.000Z' })],
      { filesRetentionDays: 10, filesMetadataRetentionDays: 1825 },
      NOW,
    )
    expect(plan.documents.map((entry) => entry.fileId)).toEqual(['x'])

    const untouched = planPurge(
      [row('x', { archivedAt: '2026-11-01T00:00:00.000Z' })],
      { filesRetentionDays: 90, filesMetadataRetentionDays: 1825 },
      NOW,
    )
    expect(untouched.keep).toHaveLength(1)
  })
})
