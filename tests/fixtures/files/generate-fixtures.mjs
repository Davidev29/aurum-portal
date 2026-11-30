/* global Buffer, console */
/**
 * Gerador determinístico dos fixtures do módulo de arquivos (plano §10.2).
 *
 * Uso: node tests/fixtures/files/generate-fixtures.mjs
 * Nenhum documento real é usado. O PNG é montado byte a byte (IHDR/IDAT/pHYs),
 * os PDFs são gerados com pdf-lib e o PDF "criptografado" é um marcador
 * sintético com `/Encrypt` — NÃO é um PDF protegido por senha de verdade.
 */
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PDFDocument, StandardFonts } from 'pdf-lib'

const dir = path.dirname(fileURLToPath(import.meta.url))
const GENERATED_AT = '2026-11-28T00:00:00.000Z'
const sha256 = (value) => createHash('sha256').update(value).digest('hex')

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

async function pdf(kind) {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage([595, 842])
  const text = (value, x, y, size = 14) => page.drawText(value, { x, y, size, font })

  if (kind === 'anchor-basic') {
    text('PGDAS DEC', 60, 800, 12)
    text('COMPETENCIA', 60, 770, 12)
    text('11/2026', 60, 742, 18)
    text('PROTOCOLO', 60, 710, 12)
    text('123456', 60, 682, 16)
  } else if (kind === 'competence-ambiguous') {
    text('COMPETENCIA', 60, 770, 12)
    text('11/2026', 60, 742, 18)
    text('COMPETENCIA RETIFICADA', 60, 700, 12)
    text('12/2026', 60, 672, 18)
    text('PROTOCOLO', 60, 630, 12)
    text('654321', 60, 602, 16)
  } else if (kind === 'competence-missing') {
    text('RECIBO SEM PERIODO DECLARADO', 60, 770, 12)
    text('PROTOCOLO', 60, 742, 12)
    text('123456', 60, 714, 16)
  } else if (kind === 'competence-invalid') {
    text('COMPETENCIA', 60, 770, 12)
    text('13.2026', 60, 742, 18)
    text('PROTOCOLO', 60, 700, 12)
    text('123456', 60, 672, 16)
  } else if (kind === 'anchor-fullpage') {
    text('RECEITA FEDERAL - DEMONSTRATIVO ANONIMIZADO', 40, 810, 10)
    for (let row = 0; row < 18; row += 1) {
      text(
        `LINHA ${String(row + 1).padStart(2, '0')} - VALOR SIMULADO ${row * 17}`,
        40,
        770 - row * 35,
        9,
      )
    }
    text('COMPETENCIA 11.2026', 40, 90, 12)
    text('RODAPE - PROTOCOLO 123456', 40, 50, 11)
  } else if (kind === 'anchor-tiny') {
    text('X', 60, 760, 8)
    text('PAGINA INTEIRA DISPONIVEL PARA ANCORAS LIVRES', 60, 700, 10)
  } else {
    throw new Error(`PDF desconhecido: ${kind}`)
  }
  return Buffer.from(await doc.save())
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let c = 0xffffffff
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const name = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0)
  return Buffer.concat([length, name, data, crc])
}

/** PNG 64×64, 8-bit grayscale, pHYs = 11811 px/m (300 dpi), ruído PRNG. */
function wornPng() {
  const width = 64
  const height = 64
  const random = mulberry32(20261128)
  const scanlines = Buffer.alloc((width + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const start = y * (width + 1)
    scanlines[start] = 0 // filtro None
    for (let x = 0; x < width; x += 1) {
      const wear = x % 9 === 0 || y % 13 === 0 ? 90 : 0
      scanlines[start + 1 + x] = Math.max(0, Math.min(255, 45 + Math.floor(random() * 150) - wear))
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 0 // grayscale
  const phys = Buffer.alloc(9)
  phys.writeUInt32BE(11811, 0)
  phys.writeUInt32BE(11811, 4)
  phys[8] = 1 // metros
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('pHYs', phys),
    pngChunk('IDAT', deflateSync(scanlines, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

/** Marcador sintético: detecta `/Encrypt`, mas NÃO é criptografia real. */
function encryptedMarkerPdf() {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>\nendobj\n',
    '4 0 obj\n<< /Filter /Standard /V 1 /R 2 /P -4 /O <00000000000000000000000000000000> /U <00000000000000000000000000000000> >>\nendobj\n',
  ]
  let body = '%PDF-1.4\n'
  const offsets = []
  for (const object of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'))
    body += object
  }
  const startxref = Buffer.byteLength(body, 'utf8')
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 4 0 R >>\nstartxref\n${startxref}\n%%EOF\n`
  return Buffer.from(body, 'utf8')
}

function anchorOverlapTemplate() {
  return {
    name: 'Sobreposicao de regiao ampla e ancora pequena',
    version: 1,
    regime: 'generic',
    anchors: [
      {
        page: 1,
        bbox: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
        fieldName: 'tabela',
        type: 'free',
        strategy: 'region-text',
        multiline: true,
        confidence: 'medium',
      },
      {
        page: 1,
        bbox: { x: 0.09, y: 0.085, width: 0.3, height: 0.04 },
        anchorText: '11/2026',
        fieldName: 'competencia',
        type: 'competence',
        strategy: 'region-text',
        multiline: true,
        expectedFormat: 'MM.AAAA',
        confidence: 'high',
      },
    ],
  }
}

const manifests = []
function record(name, bytes, origin, notes) {
  writeFileSync(path.join(dir, name), bytes)
  manifests.push({ name, sha256: sha256(bytes), origin, date: GENERATED_AT, notes })
}

const basic = await pdf('anchor-basic')
record(
  'anchor-basic.pdf',
  basic,
  'pdf-lib 1.17 / Helvetica; texto ASCII sintético',
  'Âncoras em coordenadas fixas',
)
record(
  'competence-ambiguous.pdf',
  await pdf('competence-ambiguous'),
  'pdf-lib; duas competências divergentes',
  'F-07',
)
record(
  'competence-missing.pdf',
  await pdf('competence-missing'),
  'pdf-lib; sem período declarado',
  'F-07',
)
record('competence-invalid.pdf', await pdf('competence-invalid'), 'pdf-lib; mês 13', 'F-07')
record(
  'anchor-fullpage.pdf',
  await pdf('anchor-fullpage'),
  'pdf-lib; rodapé + 18 linhas',
  'F-19, âncora de página inteira',
)
record(
  'anchor-tiny.pdf',
  await pdf('anchor-tiny'),
  'pdf-lib; 1 caractere',
  'F-19, âncora de 1 caractere',
)
record(
  'receipt-worn-300dpi.png',
  wornPng(),
  'PNG IHDR/IDAT/pHYs gerado por código, PRNG seed 20261128',
  'pHYs=11811 px/m (300 dpi)',
)
record(
  'encrypted-user-pass.pdf',
  encryptedMarkerPdf(),
  'PDF sintético com dicionário /Encrypt (marcador)',
  'NÃO é criptografia real; cobre apenas a recusa por marcador — criptografia real: NOT ASSESSED',
)
record(
  'corrupt-truncated.pdf',
  basic.subarray(0, Math.floor(basic.length / 2)),
  'corte determinístico de anchor-basic.pdf',
  'F-12',
)

const template = Buffer.from(`${JSON.stringify(anchorOverlapTemplate(), null, 2)}\n`, 'utf8')
record(
  'anchor-overlap-template.json',
  template,
  'gerado por código (overlay de âncoras)',
  'F-19, sobreposição permitida',
)

writeFileSync(
  path.join(dir, 'manifest.json'),
  `${JSON.stringify(
    {
      generatedAt: GENERATED_AT,
      generator: 'tests/fixtures/files/generate-fixtures.mjs',
      fixtures: manifests,
    },
    null,
    2,
  )}\n`,
  'utf8',
)
console.log(`fixtures geradas: ${manifests.length}`)
