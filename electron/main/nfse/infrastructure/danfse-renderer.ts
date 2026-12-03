import { AppError } from '../../errors'

export async function renderDanfsePdf(_input: Record<string, unknown>): Promise<Buffer> {
  // Stub: gera um PDF minimo (placeholder). Substituir por renderizador real.
  const content = '%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n'
  const buf = Buffer.from(content, 'utf8')
  if (buf.length === 0) throw new AppError('UNAVAILABLE', 'Falha ao renderizar DANFSE')
  return buf
}
