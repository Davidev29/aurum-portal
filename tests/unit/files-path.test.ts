import { mkdtempSync, rmSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { PathLike, Stats } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asAppError } from '../../electron/main/errors'
import {
  assertLocalRoot,
  assertNoReparsePoints,
  assertRealContained,
  assertSafeRelativePath,
  resolveContainedPath,
  resolveVerified,
  sanitizeFileName,
  sha256Hex,
  validateFilesRoot,
  withCollisionSuffix,
  writeUniqueFile,
} from '../../electron/main/files/storage'

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'aurumbit-files-path-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (error) {
    return asAppError(error).details?.code as string | undefined
  }
  return undefined
}

describe('validador de caminho relativo (D14 / F-02)', () => {
  it('aceita caminho simples com barras do Windows', () => {
    expect(assertSafeRelativePath('Cliente\\Obrigacao\\arquivo.pdf')).toBe(
      'Cliente\\Obrigacao\\arquivo.pdf',
    )
  })

  it('normaliza barras forward para backslash', () => {
    expect(assertSafeRelativePath('Cliente/Obrigacao/arquivo.pdf')).toBe(
      'Cliente\\Obrigacao\\arquivo.pdf',
    )
  })

  it('rejeita caminho vazio', () => {
    expect(() => assertSafeRelativePath('')).toThrow()
  })

  it('rejeita caminho com mais de 4096 caracteres', () => {
    expect(() => assertSafeRelativePath('a'.repeat(4097))).toThrow()
  })

  it('rejeita unidade absoluta C:\\Windows\\win.ini', () => {
    expect(codeOf(() => assertSafeRelativePath('C:\\Windows\\win.ini'))).toBe('OUTSIDE_ROOT')
  })

  it('rejeita unidade absoluta com barra forward', () => {
    expect(codeOf(() => assertSafeRelativePath('C:/Windows/win.ini'))).toBe('OUTSIDE_ROOT')
  })

  it('rejeita UNC (\\\\servidor\\compartilhamento)', () => {
    expect(codeOf(() => assertSafeRelativePath('\\\\srv\\share\\x.pdf'))).toBe('OUTSIDE_ROOT')
  })

  it('rejeita device path \\\\?\\', () => {
    expect(codeOf(() => assertSafeRelativePath('\\\\?\\C:\\x.pdf'))).toBe('OUTSIDE_ROOT')
  })

  it('rejeita traversal ..\\..\\x.pdf', () => {
    expect(codeOf(() => assertSafeRelativePath('..\\..\\x.pdf'))).toBe('OUTSIDE_ROOT')
  })

  it('rejeita traversal no meio do caminho', () => {
    expect(codeOf(() => assertSafeRelativePath('Cliente\\..\\segredo.pdf'))).toBe('OUTSIDE_ROOT')
  })

  it('rejeita segmento ponto', () => {
    expect(codeOf(() => assertSafeRelativePath('.\\arquivo.pdf'))).toBe('OUTSIDE_ROOT')
  })

  it('rejeita segmento vazio (barra dupla)', () => {
    expect(codeOf(() => assertSafeRelativePath('Cliente\\\\arquivo.pdf'))).toBe('OUTSIDE_ROOT')
  })

  it('rejeita Alternate Data Stream (arquivo.pdf:stream)', () => {
    expect(() => assertSafeRelativePath('arquivo.pdf:secret')).toThrow()
  })

  it.each(['<', '>', '"', '|', '?', '*'])('rejeita caractere proibido %s', (char) => {
    expect(() => assertSafeRelativePath(`Cliente\\a${char}b.pdf`)).toThrow()
  })

  it('rejeita caractere de controle NUL', () => {
    expect(() => assertSafeRelativePath('arquivo\u0000.pdf')).toThrow()
  })

  it.each(['con', 'PRN', 'com1', 'lpt9.pdf', 'aux.txt'])(
    'rejeita nome reservado do Windows %s',
    (name) => {
      expect(() => assertSafeRelativePath(`Cliente\\${name}`)).toThrow()
    },
  )

  it('rejeita segmento terminado em espaço', () => {
    expect(() => assertSafeRelativePath('Cliente \\arquivo.pdf')).toThrow()
  })

  it('rejeita segmento terminado em ponto', () => {
    expect(() => assertSafeRelativePath('Cliente.\\arquivo.pdf')).toThrow()
  })
})

describe('resolveContainedPath / resolveVerified', () => {
  it('monta caminho absoluto dentro do root', () => {
    const resolved = resolveContainedPath(root, 'Cliente\\arquivo.pdf')
    expect(resolved).toBe(path.win32.resolve(root, 'Cliente', 'arquivo.pdf'))
  })

  it('rejeita traversal mesmo quando o alvo existe fora do root', () => {
    expect(codeOf(() => resolveContainedPath(root, '..\\fora.pdf'))).toBe('OUTSIDE_ROOT')
  })

  it('rejeita caminho absoluto disfarçado de relativo', () => {
    expect(() => resolveContainedPath(root, path.win32.resolve(root, 'x.pdf'))).toThrow()
  })

  it('usa path.relative (não startsWith) no containment real', () => {
    const realRoot = path.win32.resolve(root)
    expect(assertRealContained(realRoot, path.win32.join(realRoot, 'ok.pdf'))).toContain('ok.pdf')
    expect(codeOf(() => assertRealContained(realRoot, 'C:\\Windows\\win.ini'))).toBe('OUTSIDE_ROOT')
  })

  it('resolveVerified aceita arquivo real dentro do root', async () => {
    await fs.mkdir(path.join(root, 'Cliente'), { recursive: true })
    const file = path.join(root, 'Cliente', 'arquivo.pdf')
    await fs.writeFile(file, 'pdf')
    // CI Windows: tmpdir vem em 8.3 (RUNNER~1) e o realpath canônico difere em
    // caixa/nome longo — comparar os dois lados canonicalizados.
    const expected = await fs.realpath(file)
    await expect(resolveVerified(root, 'Cliente\\arquivo.pdf')).resolves.toBe(expected)
  })

  it('assertNoReparsePoints detecta symlink em cada componente', async () => {
    const realLstat = fs.lstat.bind(fs)
    vi.spyOn(fs, 'lstat').mockImplementation(async (target: PathLike) => {
      if (String(target).endsWith('link')) {
        return { isSymbolicLink: () => true } as unknown as Stats
      }
      return realLstat(target)
    })
    await expect(assertNoReparsePoints(root, 'link\\arquivo.pdf')).rejects.toMatchObject({
      details: { code: 'REPARSE_POINT' },
    })
  })

  it('assertNoReparsePoints permite componente ainda inexistente', async () => {
    await expect(assertNoReparsePoints(root, 'novo\\arquivo.pdf')).resolves.toBeUndefined()
  })

  it('resolveVerified falha fechado quando há reparse point', async () => {
    const realLstat = fs.lstat.bind(fs)
    vi.spyOn(fs, 'lstat').mockImplementation(async (target: PathLike) => {
      if (String(target).endsWith('junção')) {
        return { isSymbolicLink: () => true } as unknown as Stats
      }
      return realLstat(target)
    })
    await expect(resolveVerified(root, 'junção\\x.pdf')).rejects.toMatchObject({
      details: { code: 'REPARSE_POINT' },
    })
  })
})

describe('raiz local e escrita atômica', () => {
  it('assertLocalRoot recusa UNC, device path e caminho relativo', () => {
    expect(() => assertLocalRoot('\\\\srv\\share')).toThrow()
    expect(() => assertLocalRoot('\\\\?\\C:\\x')).toThrow()
    expect(() => assertLocalRoot('Cliente\\Arquivos')).toThrow()
    expect(assertLocalRoot(root)).toBe(path.win32.resolve(root))
  })

  it('validateFilesRoot grava rootId, canonicalPath e validatedAt', async () => {
    const config = await validateFilesRoot(root)
    expect(config.path).toBe(path.win32.resolve(root))
    expect(config.canonicalPath).toBeTruthy()
    expect(config.rootId).toMatch(/^[0-9a-f-]{36}$/i)
    expect(Number.isNaN(Date.parse(config.validatedAt))).toBe(false)
  })

  it('validateFilesRoot recusa arquivo em vez de diretório', async () => {
    const file = path.join(root, 'nao-e-diretorio.txt')
    await fs.writeFile(file, 'x')
    await expect(validateFilesRoot(file)).rejects.toThrow()
  })

  it('sanitizeFileName troca caracteres proibidos e preserva extensão', () => {
    expect(sanitizeFileName('a:b?c*.pdf')).toBe('a_b_c_.pdf')
    expect(sanitizeFileName('  con.pdf  ')).toBe('_con.pdf')
  })

  it('withCollisionSuffix aplica sufixo antes da extensão', () => {
    expect(withCollisionSuffix('PGDAS DEC -> 10.2026.pdf', 1)).toBe('PGDAS DEC -> 10.2026.pdf')
    expect(withCollisionSuffix('PGDAS DEC -> 10.2026.pdf', 2)).toBe('PGDAS DEC -> 10.2026 (2).pdf')
  })

  it('sha256Hex é determinístico', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('writeUniqueFile grava com wx e nunca sobrescreve', async () => {
    const first = await writeUniqueFile(root, 'Cliente\\Obrigacao', 'arquivo.pdf', Buffer.from('A'))
    const second = await writeUniqueFile(
      root,
      'Cliente\\Obrigacao',
      'arquivo.pdf',
      Buffer.from('B'),
    )
    expect(first.storedName).toBe('arquivo.pdf')
    expect(second.storedName).toBe('arquivo (2).pdf')
    expect(await fs.readFile(first.absolutePath, 'utf8')).toBe('A')
    expect(await fs.readFile(second.absolutePath, 'utf8')).toBe('B')
    expect(second.relativePath).toBe('Cliente\\Obrigacao\\arquivo (2).pdf')
  })

  it('writeUniqueFile rejeita arquivo acima do limite antes de gravar', async () => {
    await expect(
      writeUniqueFile(root, 'Cliente', 'grande.pdf', Buffer.alloc(1025), { maxBytes: 1024 }),
    ).rejects.toMatchObject({ details: { code: 'FILE_TOO_LARGE' } })
  })

  it('writeUniqueFile recusa traversal no diretório', async () => {
    await expect(writeUniqueFile(root, '..\\fora', 'x.pdf', Buffer.from('x'))).rejects.toThrow()
  })
})
