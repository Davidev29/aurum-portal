import { describe, expect, it } from 'vitest'
import {
  classifySefazOutcome,
  formatOutcomeLog,
  outcomeLogPrefix,
} from '../../electron/main/dfe/dfe-sync-outcome'

describe('classificação de desfecho da coleta DF-e', () => {
  it('distingue pulo local de rejeição real 656', () => {
    const pulo = classifySefazOutcome({
      cStat: '656',
      erro: 'throttled: cooldown-1h (intervalo mínimo SEFAZ entre consultas ao mesmo CNPJ)',
    })
    expect(pulo.code).toBe('cooldown-local')
    expect(pulo.severity).toBe('info')
    expect(pulo.retry).toBe('proxima-janela')

    const rejeicao = classifySefazOutcome({ cStat: '656', erro: '656 consumo indevido' })
    expect(rejeicao.code).toBe('consumo-indevido-656')
    expect(rejeicao.severity).toBe('erro')
    expect(rejeicao.message).toContain('consumo indevido')
  })

  it('distingue backoff local de 656 real', () => {
    expect(classifySefazOutcome({ erro: 'throttled: backoff' }).code).toBe('backoff-local')
    expect(classifySefazOutcome({ cStat: '656', erro: '656 consumo indevido' }).code).toBe(
      'consumo-indevido-656',
    )
  })

  it('classifica ausência de certificado e concorrência', () => {
    expect(
      classifySefazOutcome({
        erro: 'no_certificate: Certificado A1 (e-CNPJ) nao disponivel no cofre para esta empresa',
      }).code,
    ).toBe('sem-certificado')
    expect(classifySefazOutcome({ erro: 'sync already running for this cnpj' }).code).toBe(
      'concorrencia',
    )
  })

  it('não inventa erro quando a SEFAZ responde 137 sem documentos', () => {
    const semDocs = classifySefazOutcome({ cStat: '137', qtdDocumentos: 0 })
    expect(semDocs.code).toBe('sem-documentos')
    expect(semDocs.severity).toBe('info')
    expect(semDocs.retry).toBe('nao')
    expect(semDocs.message).toContain('não tem documentos pendentes')
  })

  it('informa ausência de saídas como dado, não como erro', () => {
    const semSaidas = classifySefazOutcome({
      cStat: '138',
      qtdDocumentos: 25,
      qtdEntradas: 25,
      qtdSaidas: 0,
    })
    expect(semSaidas.code).toBe('sem-saidas-no-periodo')
    expect(semSaidas.severity).toBe('info')
    expect(semSaidas.action).toContain('não entrega a NF-e ao emitente')
    expect(semSaidas.message).toContain('via distribuição')

    const pendente = classifySefazOutcome({
      cStat: '138',
      qtdDocumentos: 25,
      qtdEntradas: 25,
      qtdSaidas: 0,
      hasMoreBatches: true,
    })
    expect(pendente.code).toBe('lote-pendente')
  })

  it('marca lote pendente como atenção com retomada imediata', () => {
    const pendente = classifySefazOutcome({ cStat: '138', qtdDocumentos: 50, hasMoreBatches: true })
    expect(pendente.code).toBe('lote-pendente')
    expect(pendente.retry).toBe('imediatamente')
  })

  it('usa o xMotivo do 656 para indicar a ação correta da NT 2014.002', () => {
    const cota = classifySefazOutcome({
      cStat: '656',
      erro: '656 consumo indevido: Rejeicao: Foram excedidas 20 consultas por hora',
    })
    expect(cota.action).toContain('20 consultas/hora')

    const sequencia = classifySefazOutcome({
      cStat: '656',
      erro: '656 consumo indevido: ultNSU informado fora de sequencia',
    })
    expect(sequencia.action).toContain('último NSU salvo')
    expect(sequencia.action).toContain('não zerar')
  })

  it('separa erro de protocolo, transporte, infraestrutura e quarentena', () => {
    expect(classifySefazOutcome({ cStat: '215', erro: 'schema' }).code).toBe('erro-protocolo')
    expect(classifySefazOutcome({ erro: 'TLS handshake failed' }).code).toBe('erro-transporte')
    expect(classifySefazOutcome({ erro: 'failed_docs' }).code).toBe('erro-infraestrutura')
    expect(classifySefazOutcome({ qtdDocumentos: 0, quarentena: 2 }).code).toBe('quarentena')
  })

  it('mantém código e mensagem estáveis no log por CNPJ', () => {
    const outcome = classifySefazOutcome({ cStat: '656', erro: '656 consumo indevido' })
    expect(outcomeLogPrefix(outcome)).toBe('[consumo-indevido-656]')
    expect(
      formatOutcomeLog({
        companyId: 'abc',
        cnpj: '20426311000124',
        outcome,
        detalhe: 'x'.repeat(400),
      }),
    ).toContain('abc/20426311000124/nfe')
  })
})
