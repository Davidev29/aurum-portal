/**
 * Acesso tipado aos fixtures versionados do módulo de arquivos.
 * O manifest carrega nome, SHA-256, origem e data — ver plano §10.2.
 * Nenhum fixtures de documento real é usado.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DocumentAnchor } from '../../shared/types'

export const FILES_FIXTURES_DIR = fileURLToPath(new URL('../fixtures/files/', import.meta.url))

export const FILES_FIXTURE_NAMES = [
  'anchor-basic.pdf',
  'competence-ambiguous.pdf',
  'competence-missing.pdf',
  'competence-invalid.pdf',
  'anchor-fullpage.pdf',
  'anchor-tiny.pdf',
  'receipt-worn-300dpi.png',
  'encrypted-user-pass.pdf',
  'corrupt-truncated.pdf',
  'anchor-overlap-template.json',
] as const

export type FilesFixtureName = (typeof FILES_FIXTURE_NAMES)[number]

export interface FilesFixtureEntry {
  name: string
  sha256: string
  origin: string
  date: string
  notes?: string
}

export interface FilesFixtureManifest {
  generatedAt: string
  generator: string
  fixtures: FilesFixtureEntry[]
}

export function fixturePath(name: FilesFixtureName): string {
  return path.join(FILES_FIXTURES_DIR, name)
}

export async function readFilesFixture(name: FilesFixtureName): Promise<Buffer> {
  return readFile(fixturePath(name))
}

export async function readFilesFixtureManifest(): Promise<FilesFixtureManifest> {
  const raw = await readFile(path.join(FILES_FIXTURES_DIR, 'manifest.json'), 'utf8')
  return JSON.parse(raw) as FilesFixtureManifest
}

export function sha256Of(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Confere o hash versionado — falha fecha se o fixture foi alterado. */
export async function verifyFilesFixture(name: FilesFixtureName): Promise<boolean> {
  const manifest = await readFilesFixtureManifest()
  const entry = manifest.fixtures.find((item) => item.name === name)
  if (!entry) return false
  return sha256Of(await readFilesFixture(name)) === entry.sha256.toLowerCase()
}

/** Bboxes normalizados das duas âncoras de `anchor-basic.pdf` (página 595×842). */
export const ANCHOR_BASIC_ANCHORS: DocumentAnchor[] = [
  {
    page: 1,
    bbox: { x: 0.05, y: 0.092, width: 0.45, height: 0.034 },
    anchorText: '11/2026',
    fieldName: 'competencia',
    type: 'competence',
    strategy: 'region-text',
    multiline: true,
    expectedFormat: 'MM.AAAA',
    confidence: 'high',
  },
  {
    page: 1,
    bbox: { x: 0.05, y: 0.165, width: 0.45, height: 0.032 },
    anchorText: '123456',
    fieldName: 'protocolo',
    type: 'protocol',
    strategy: 'region-text',
    multiline: true,
    confidence: 'high',
  },
]

export interface OverlapTemplateFixture {
  name: string
  version: number
  regime: string
  anchors: DocumentAnchor[]
}

export async function readOverlapTemplate(): Promise<OverlapTemplateFixture> {
  const raw = await readFilesFixture('anchor-overlap-template.json')
  return JSON.parse(raw.toString('utf8')) as OverlapTemplateFixture
}

/** Arquivo esparso de 50 MB + 1 — nunca versionado (F-11). */
export function oversizedBuffer(): Buffer {
  return Buffer.alloc(52_428_801)
}
