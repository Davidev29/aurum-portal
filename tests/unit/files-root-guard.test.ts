import { describe, expect, it } from 'vitest'
import { asAppError } from '../../electron/main/errors'
import {
  assertSafeFilesRootLocation,
  classifyRootRelation,
} from '../../electron/main/files/storage'

describe('guarda de troca de raiz (P1-8)', () => {
  it('classifica mesma raiz, subpasta e ancestral sem depender de caixa', () => {
    expect(classifyRootRelation('C:\\Dados\\Arquivos', 'c:\\dados\\arquivos\\')).toBe('same')
    expect(classifyRootRelation('C:\\Dados\\Arquivos', 'C:\\Dados\\Arquivos\\Sub')).toBe('inside')
    expect(classifyRootRelation('C:\\Dados\\Arquivos\\Sub', 'C:\\Dados\\Arquivos')).toBe('contains')
    expect(classifyRootRelation('C:\\Dados\\Arquivos', 'C:\\Dados\\Outro')).toBe('independent')
    // Prefixo textual NÃO é containment: "Arquivos2" não está dentro de "Arquivos".
    expect(classifyRootRelation('C:\\Dados\\Arquivos', 'C:\\Dados\\Arquivos2')).toBe('independent')
    expect(classifyRootRelation(null, 'C:\\Dados\\Arquivos')).toBe('independent')
  })

  it('recusa raiz de unidade e diretórios pessoais exatos', () => {
    expect(() => assertSafeFilesRootLocation('C:\\')).toThrow()
    expect(() => assertSafeFilesRootLocation('c:\\')).toThrow()
    expect(() => assertSafeFilesRootLocation('C:\\Users\\Fulano', ['C:\\Users\\Fulano'])).toThrow()
    expect(() =>
      assertSafeFilesRootLocation('c:\\users\\fulano\\documents', [
        'C:\\Users\\Fulano',
        'C:\\Users\\Fulano\\Documents',
      ]),
    ).toThrow()
  })

  it('aceita subpasta de trabalho e não vaza o caminho na mensagem', () => {
    expect(() =>
      assertSafeFilesRootLocation('C:\\Users\\Fulano\\Trabalho\\Arquivos', [
        'C:\\Users\\Fulano',
        'C:\\Users\\Fulano\\Documents',
      ]),
    ).not.toThrow()
    try {
      assertSafeFilesRootLocation('C:\\Users\\Fulano', ['C:\\Users\\Fulano'])
      expect.unreachable()
    } catch (error) {
      const appError = asAppError(error)
      expect(appError.userMessage).not.toContain('C:\\')
      expect(appError.userMessage).toContain('home/Documents')
    }
  })
})
