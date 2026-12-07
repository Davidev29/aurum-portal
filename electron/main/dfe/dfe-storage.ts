import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'

export interface StoredXml {
  relativePath: string
  hash: string
}

export function isCompleteDfeXml(xml: string): boolean {
  return /<(?:nfeProc|procNFe|NFe|cteProc|procCTe|CTe|cteOSProc|procCTeOS|CTeOS|mdfeProc|procMDFe|MDFe)\b/i.test(
    xml,
  )
}

export async function saveRawXml(
  rootPath: string,
  companyId: string,
  chaveAcesso: string,
  xml: string,
  options?: { overwriteIfComplete?: boolean },
): Promise<StoredXml> {
  if (!/^[A-Za-z0-9_-]+$/.test(chaveAcesso))
    throw new Error('chave de acesso invalida para armazenamento')
  if (typeof companyId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(companyId))
    throw new Error('companyId invalido para armazenamento')
  const dir = path.join(rootPath, 'dfe', companyId)
  await fs.mkdir(dir, { recursive: true })
  const fileName = `${chaveAcesso}.xml`
  const fullPath = path.join(dir, fileName)
  const relativePath = path.join('dfe', companyId, fileName)

  let existing: string | null = null
  try {
    existing = await fs.readFile(fullPath, 'utf8')
  } catch {
    existing = null
  }

  const allowUpgrade = options?.overwriteIfComplete !== false
  const shouldWrite =
    existing === null || (allowUpgrade && !isCompleteDfeXml(existing) && isCompleteDfeXml(xml))

  if (shouldWrite) {
    await fs.writeFile(fullPath, xml, 'utf8')
    existing = xml
  }

  const hash = createHash('sha256')
    .update(existing ?? xml)
    .digest('hex')
  return { relativePath, hash }
}

export async function readStoredXml(
  rootPath: string,
  companyId: string,
  chaveAcesso: string,
  xmlPath?: string | null,
): Promise<string | null> {
  const candidates: string[] = []
  if (xmlPath) {
    candidates.push(path.isAbsolute(xmlPath) ? xmlPath : path.join(rootPath, xmlPath))
  }
  if (/^[A-Za-z0-9_-]+$/.test(chaveAcesso) && /^[A-Za-z0-9_-]+$/.test(companyId)) {
    candidates.push(path.join(rootPath, 'dfe', companyId, `${chaveAcesso}.xml`))
  }
  for (const candidate of candidates) {
    try {
      const content = await fs.readFile(candidate, 'utf8')
      if (content && content.trim().length > 0) {
        return content
      }
    } catch {
      // tenta próximo candidato
    }
  }
  return null
}
