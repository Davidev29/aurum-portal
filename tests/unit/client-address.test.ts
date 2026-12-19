import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import {
  createClient,
  getClient,
  listClients,
  updateClient,
} from '../../electron/main/db/repositories/clients'
import { clientInputSchema, clientUpdateSchema } from '../../shared/contracts'
import {
  formatAddressLine,
  formatCep,
  formatCityLine,
  formatStreetLine,
  normalizeCep,
  normalizeUf,
} from '../../shared/address'

const CNPJ = '11222333000181'

describe('cliente — endereço', () => {
  it('grava e lê o endereço completo, normalizando CEP e UF', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PJ',
        name: 'Empresa Endereçada LTDA',
        document: CNPJ,
        uf: 'ce',
        cep: '60.000-000',
        logradouro: 'Av. Paulista',
        numero: '1000',
        complemento: 'Sala 2',
        bairro: 'Centro',
        municipio: 'Fortaleza',
        codigoMunicipioIbge: '2304400',
      })
      expect(client.uf).toBe('CE')
      expect(client.cep).toBe('60000000')

      const fetched = getClient(db, client.id)
      expect(fetched).toMatchObject({
        uf: 'CE',
        cep: '60000000',
        logradouro: 'Av. Paulista',
        numero: '1000',
        complemento: 'Sala 2',
        bairro: 'Centro',
        municipio: 'Fortaleza',
        codigoMunicipioIbge: '2304400',
      })
      expect(listClients(db, { status: 'all' }).find((c) => c.id === client.id)).toMatchObject({
        uf: 'CE',
        municipio: 'Fortaleza',
      })
    } finally {
      close()
    }
  })

  it('update preserva (undefined), substitui e limpa (null) os campos do endereço', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PJ',
        name: 'Empresa Editável LTDA',
        document: CNPJ,
        uf: 'CE',
        cep: '60000000',
        logradouro: 'Rua A',
        municipio: 'Fortaleza',
      })

      // undefined mantém o valor atual
      const kept = updateClient(db, client.id, { name: 'Empresa Editável II' })
      expect(kept.uf).toBe('CE')
      expect(kept.cep).toBe('60000000')
      expect(kept.logradouro).toBe('Rua A')
      expect(kept.municipio).toBe('Fortaleza')

      // novo valor substitui (UF normalizada em maiúsculas)
      const replaced = updateClient(db, client.id, {
        uf: 'sp',
        cep: '01310-100',
        logradouro: 'Av. Paulista',
        municipio: 'São Paulo',
        codigoMunicipioIbge: '3550308',
      })
      expect(replaced.uf).toBe('SP')
      expect(replaced.cep).toBe('01310100')
      expect(replaced.logradouro).toBe('Av. Paulista')
      expect(replaced.codigoMunicipioIbge).toBe('3550308')

      // null limpa
      const cleared = updateClient(db, client.id, { uf: null, cep: null, municipio: null })
      expect(cleared.uf).toBeNull()
      expect(cleared.cep).toBeNull()
      expect(cleared.municipio).toBeNull()
      expect(cleared.logradouro).toBe('Av. Paulista')
    } finally {
      close()
    }
  })

  it('contrato rejeita CEP e código IBGE inválidos, e aceita máscara no CEP', () => {
    expect(() => clientInputSchema.parse({ document: CNPJ, cep: '123' })).toThrow()
    expect(() => clientUpdateSchema.parse({ codigoMunicipioIbge: '123' })).toThrow()
    expect(clientInputSchema.parse({ document: CNPJ, cep: '60.000-000' }).cep).toBe('60.000-000')
  })
})

describe('formatação do endereço', () => {
  it('normaliza CEP e UF para armazenamento', () => {
    expect(normalizeCep('60.000-000')).toBe('60000000')
    expect(normalizeCep('123')).toBeNull()
    expect(normalizeCep('')).toBeNull()
    expect(normalizeUf('ce')).toBe('CE')
    expect(normalizeUf('')).toBeNull()
    expect(normalizeUf('C1')).toBeNull()
  })

  it('monta as linhas de exibição', () => {
    const address = {
      cep: '60000000',
      logradouro: 'Av. Paulista',
      numero: '1000',
      complemento: 'Sala 2',
      bairro: 'Centro',
      municipio: 'Fortaleza',
      uf: 'CE',
    }
    expect(formatCep(address.cep)).toBe('60000-000')
    expect(formatStreetLine(address)).toBe('Av. Paulista, 1000 · Sala 2')
    expect(formatCityLine(address)).toBe('Fortaleza/CE')
    expect(formatAddressLine(address)).toBe(
      'Av. Paulista, 1000 · Sala 2 · Centro · Fortaleza/CE · CEP 60000-000',
    )
  })

  it('devolve null quando não há endereço', () => {
    expect(formatStreetLine({})).toBeNull()
    expect(formatCityLine({})).toBeNull()
    expect(formatAddressLine({})).toBeNull()
    expect(formatCep(null)).toBe('')
  })
})
