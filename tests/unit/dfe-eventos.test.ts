import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  absorverEventoDfe,
  reconciliarEventosPendentesDfe,
} from '../../electron/main/dfe/dfe-eventos'
import {
  efeitoDoEvento,
  resolverStatusPersistido,
  statusAposEvento,
} from '../../electron/main/dfe/dfe-status-policy'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as eventRepo from '../../electron/main/dfe/repositories/dfe-events'

const CNPJ = '11222333000181'

/** Chave NF-e válida no formato (UF+ano+mês+CNPJ+modelo+série+número+...). */
function chave(modelo = '55', emitente = CNPJ, numero = 1): string {
  const nn = String(numero).padStart(9, '0')
  return `35` + `2601` + emitente + modelo + `001` + nn + `1` + `00000001` + `0`
}

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-eventos-'))
  const { db, close } = createDatabase(path.join(dir, 'test.db'))
  const empresa = createClient(db, { name: 'EMPRESA EVENTOS LTDA', document: CNPJ, type: 'PJ' })
  return { db, close, empresa }
}

describe('DF-e — política de status', () => {
  it('efeito é allowlist por código: só cancelamento (110111/110112) altera', () => {
    expect(efeitoDoEvento('110111', '55')).toBe('cancelado')
    expect(efeitoDoEvento('110111', '57')).toBe('cancelado')
    expect(efeitoDoEvento('110112', '65')).toBe('cancelado')
    expect(efeitoDoEvento('110112', '55')).toBe('cancelado')
    // CT-e/MDF-e não têm o 110112 de NFC-e.
    expect(efeitoDoEvento('110112', '57')).toBeNull()
    expect(efeitoDoEvento('110110', '55')).toBeNull() // CC-e
    expect(efeitoDoEvento('210200', '55')).toBeNull() // manifestação
    expect(efeitoDoEvento('', '55')).toBeNull()
  })

  it('CANCELADO/DENEGADO são terminais', () => {
    expect(statusAposEvento('CANCELADO', 'cancelado')).toEqual({
      status: 'CANCELADO',
      mudou: false,
    })
    expect(statusAposEvento('DENEGADO', 'cancelado')).toEqual({
      status: 'DENEGADO',
      mudou: false,
    })
    expect(statusAposEvento('COMPLETO', 'cancelado')).toEqual({
      status: 'CANCELADO',
      mudou: true,
    })
    expect(statusAposEvento('RESUMO', null)).toEqual({ status: 'RESUMO', mudou: false })
  })

  it('persistência nunca regride terminal nem rebaixa para RESUMO', () => {
    expect(resolverStatusPersistido('CANCELADO', 'COMPLETO')).toBe('CANCELADO')
    expect(resolverStatusPersistido('DENEGADO', 'RESUMO')).toBe('DENEGADO')
    expect(resolverStatusPersistido('COMPLETO', 'RESUMO')).toBe('COMPLETO')
    expect(resolverStatusPersistido('AGUARDANDO_CIENCIA', 'RESUMO')).toBe('AGUARDANDO_CIENCIA')
    expect(resolverStatusPersistido('RESUMO', 'COMPLETO')).toBe('COMPLETO')
    expect(resolverStatusPersistido(null, 'RESUMO')).toBe('RESUMO')
    // Re-coleta de chaves do SIGA não pode rebaixar o que já foi baixado.
    expect(resolverStatusPersistido('COMPLETO', 'COLETANDO')).toBe('COMPLETO')
    expect(resolverStatusPersistido('RESUMO', 'COLETANDO')).toBe('RESUMO')
    expect(resolverStatusPersistido('COLETANDO', 'RESUMO')).toBe('RESUMO')
  })

  it('D1: MANIFESTADO nunca rebaixa COMPLETO e não é apagado por status desconhecido', () => {
    expect(resolverStatusPersistido('COMPLETO', 'MANIFESTADO')).toBe('COMPLETO')
    expect(resolverStatusPersistido('RESUMO', 'MANIFESTADO')).toBe('MANIFESTADO')
    expect(resolverStatusPersistido('AGUARDANDO_CIENCIA', 'MANIFESTADO')).toBe('MANIFESTADO')
    // Status fora da escala conhecida não substitui um estado conhecido.
    expect(resolverStatusPersistido('COMPLETO', 'STATUS_NOVO')).toBe('COMPLETO')
    expect(resolverStatusPersistido(null, 'STATUS_NOVO')).toBe('STATUS_NOVO')
  })
})

describe('DF-e — absorção de eventos', () => {
  it('evento chega antes da nota: fica pendente, deduplica e aplica quando a nota chega', async () => {
    const { db, close, empresa } = setup()
    try {
      const k = chave()
      const salvos: string[] = []
      const salvarXml = async () => {
        salvos.push('evento.xml')
        return { relativePath: `Cliente/DEPARTAMENTOS/FISCAL/NF/EVENTOS/evento.xml`, hash: 'h1' }
      }
      const primeira = await absorverEventoDfe(db, {
        chaveAcesso: k,
        tpEvento: '110111',
        descricao: 'Cancelamento',
        nsu: '10',
        nSeqEvento: '1',
        dataEvento: '2026-11-20T10:00:00-03:00',
        salvarXml,
      })
      expect(primeira).toMatchObject({ novo: true, xmlArquivado: true, pendente: true })
      expect(docRepo.getByChaveAnyCompany(db, k)).toBeNull()

      // Reentrega do MESMO evento: sem linha nova e sem arquivo novo.
      const segunda = await absorverEventoDfe(db, {
        chaveAcesso: k,
        tpEvento: '110111',
        nsu: '11',
        nSeqEvento: '1',
        salvarXml,
      })
      expect(segunda.novo).toBe(false)
      expect(salvos).toHaveLength(1)

      const doc = docRepo.upsert(db, {
        companyId: empresa.id,
        chaveAcesso: k,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
      })
      const reconciliacao = reconciliarEventosPendentesDfe(db)
      expect(reconciliacao.aplicados).toBe(1)
      expect(docRepo.getByChave(db, empresa.id, k)?.status).toBe('CANCELADO')
      expect(eventRepo.listByChave(db, k)[0]).toMatchObject({
        status: 'aplicado',
        efeito: 'cancelado',
        dfeDocumentId: doc.id,
      })
    } finally {
      close()
    }
  })

  it('evento informativo (CC-e/manifestação) não altera o status', async () => {
    const { db, close, empresa } = setup()
    try {
      const k = chave()
      docRepo.upsert(db, {
        companyId: empresa.id,
        chaveAcesso: k,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
      })
      const r = await absorverEventoDfe(db, {
        chaveAcesso: k,
        tpEvento: '110110',
        nSeqEvento: '1',
        descricao: 'Carta de Correção',
        confirmacao: 'confirmado',
      })
      expect(r).toMatchObject({ aplicado: false, ignorado: true })
      expect(docRepo.getByChave(db, empresa.id, k)?.status).toBe('COMPLETO')
      expect(eventRepo.listByChave(db, k)[0]?.status).toBe('ignorado')
    } finally {
      close()
    }
  })

  it('cancelamento por substituição (110112) cancela NFC-e, mas não CT-e', async () => {
    const { db, close, empresa } = setup()
    try {
      const k65 = chave('65', CNPJ, 2)
      const k57 = chave('57', CNPJ, 3)
      docRepo.upsert(db, {
        companyId: empresa.id,
        chaveAcesso: k65,
        modelo: '65',
        tipo: 'NFC-e',
        status: 'COMPLETO',
      })
      docRepo.upsert(db, {
        companyId: empresa.id,
        chaveAcesso: k57,
        modelo: '57',
        tipo: 'CT-e',
        status: 'COMPLETO',
      })
      await absorverEventoDfe(db, {
        chaveAcesso: k65,
        tpEvento: '110112',
        nSeqEvento: '1',
        confirmacao: 'confirmado',
      })
      await absorverEventoDfe(db, {
        chaveAcesso: k57,
        tpEvento: '110112',
        nSeqEvento: '1',
        confirmacao: 'confirmado',
      })
      expect(docRepo.getByChave(db, empresa.id, k65)?.status).toBe('CANCELADO')
      expect(docRepo.getByChave(db, empresa.id, k57)?.status).toBe('COMPLETO')
    } finally {
      close()
    }
  })

  it('re-coleta de documento cancelado não regride o status', () => {
    const { db, close, empresa } = setup()
    try {
      const k = chave()
      docRepo.upsert(db, {
        companyId: empresa.id,
        chaveAcesso: k,
        modelo: '55',
        tipo: 'NF-e',
        status: 'CANCELADO',
      })
      docRepo.upsert(db, {
        companyId: empresa.id,
        chaveAcesso: k,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
      })
      expect(docRepo.getByChave(db, empresa.id, k)?.status).toBe('CANCELADO')
    } finally {
      close()
    }
  })
})
