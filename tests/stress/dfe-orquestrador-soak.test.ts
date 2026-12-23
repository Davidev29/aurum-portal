import { afterEach, describe, expect, it } from 'vitest'
import type { DfeErrorClasse } from '../../electron/main/dfe/dfe-error-classification'
import type {
  ContextoAcao,
  Desfecho,
  EspecialistaId,
} from '../../electron/main/dfe/orquestrador/tipos'
import * as censoRepo from '../../electron/main/dfe/repositories/dfe-erro-censo'
import {
  comFalhasDeBanco,
  criarHarness,
  exigirLivenessSaudavel,
  medirLiveness,
  type Comportamento,
  type Harness,
} from '../helpers/dfe-orquestrador-harness'

/**
 * Soak multi-tick do orquestrador da coleta de saída.
 *
 * Diferente dos testes de dois ticks, aqui a fila roda por dezenas de ticks com
 * falhas injetadas (429, 656, captcha, sessão, certificado, janela esgotada,
 * SQLITE_BUSY, cofre bloqueado e crash com retomada) e o que se afirma é o
 * EFEITO EXTERNO no ledger: transição aplicada, terminal, estacionado com
 * motivo, limbo zero, identidade única e censo sem fingerprint duplicado.
 *
 * A política do orquestrador não é importada como oráculo: o teste só conhece
 * o contrato de domínio (estados terminais e estados possíveis).
 *
 * Escopo PROVADO aqui: I1 (liveness e materialização total), I4 (orçamento por
 * dimensão, sem concorrência real), I6/I13 (terminal write-once na projeção),
 * I8 (determinismo com relógio falso e RNG semeado) e I9 (censo como porta de
 * retomada).
 *
 * NÃO coberto por este soak (não use este arquivo como prova): I2 (exatamente
 * uma vez na ingestão), I3 (status monotônico), I7 (cobertura por duas fontes),
 * I10/I14 (segredos em todos os sinks), I11 (assinatura e posse do XML), I16
 * (cadeia de hash da evidência), a concorrência real de I12 (lease de
 * certificado entre processos) e I15 (mandato/kill switch).
 */

const MINUTO = 60_000
const HORA = 60 * MINUTO
const T0 = '2026-12-19T12:00:00.000Z'
const PASSO = 10 * MINUTO

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
})

/** Chave de acesso de 44 dígitos única por sufixo. */
function chave(n: number): string {
  return `3526111234567800019955003000001234${String(n).padStart(10, '0')}`
}

function emMinutos(contexto: ContextoAcao, minutos: number): string {
  return new Date(contexto.agora.getTime() + minutos * MINUTO).toISOString()
}

function progresso(minutos: number): Comportamento {
  return (_fatos, contexto) => ({ tipo: 'progresso', proximoEm: emMinutos(contexto, minutos) })
}

function estacionar(motivo: string, minutos: number): Comportamento {
  return (_fatos, contexto) => ({
    tipo: 'estacionar',
    motivo,
    recheckEm: emMinutos(contexto, minutos),
  })
}

function resolvido(evidencia = 'xml-verificado'): Desfecho {
  return { tipo: 'resolvido', evidencia }
}

function falha(classe: DfeErrorClasse, erro: string): Desfecho {
  return { tipo: 'falha', classe, erro }
}

function casoDaChave(harness: Harness, chaveAcesso: string) {
  return harness.casos().find((caso) => caso.chaveAcesso === chaveAcesso) ?? null
}

function contarChamadasDoCaso(harness: Harness, id: EspecialistaId, chaveAcesso: string): number {
  return harness.chamadas(id).filter((chamada) => chamada.fatos.caso.chaveAcesso === chaveAcesso)
    .length
}

describe('soak multi-tick do orquestrador da coleta de saída', () => {
  it('falhas injetadas convergem: terminal ou estacionado com motivo, limbo zero e identidade única', async () => {
    const h = criarHarness({ agoraIso: T0 })
    cleanup = h.fechar

    // Cota de SVRS folgada isola liveness de disputa de janela; a janela tem
    // caso próprio, com a cota SEFAZ esgotada de propósito.
    h.configurarLimite('svrs', h.ip, 1000)

    const empSaudavel = h.empresa({ nome: 'ALFA SAUDÁVEL LTDA' })
    const emp429 = h.empresa({ nome: 'BETA 429 LTDA' })
    const emp656 = h.empresa({ nome: 'GAMA 656 LTDA' })
    const empCaptcha = h.empresa({ nome: 'DELTA CAPTCHA LTDA' })
    const empSessao = h.empresa({ nome: 'ÉPSILON SESSÃO LTDA' })
    const empCert = h.empresa({ nome: 'ZETA CERTIFICADO LTDA' })
    const empJanela = h.empresa({ nome: 'ETA JANELA LTDA' })
    const empBusy = h.empresa({ nome: 'TETA BUSY LTDA' })
    const empResume = h.empresa({ nome: 'IOTA RESUME LTDA' })
    const empCenso = h.empresa({ nome: 'CAPPA CENSO LTDA' })

    const chSaudavel = chave(1)
    const ch429 = chave(2)
    const ch656 = chave(3)
    const chCaptcha = chave(4)
    const chSessao = chave(5)
    const chCert = chave(6)
    const chJanela = chave(7)
    const chBusy = chave(8)
    const chResume = chave(9)
    const chCenso = chave(10)

    /** Fim do bloqueio de janela pedido pelo 656 (capturado quando ele ocorre). */
    let bloqueio656Ate = ''

    for (const [companyId, chaveAcesso] of [
      [empSaudavel, chSaudavel],
      [emp429, ch429],
      [emp656, ch656],
      [empCaptcha, chCaptcha],
      [empSessao, chSessao],
      [empCert, chCert],
      [empJanela, chJanela],
      [empBusy, chBusy],
      [empResume, chResume],
      [empCenso, chCenso],
    ] as const) {
      h.chaveJob({ companyId, chaveAcesso })
    }

    // 429 e 656: a mesma classe THROTTLE; o 656 ainda bloqueia a janela da SEFAZ
    // daquela empresa por 2 h, provando que o caso espera o bloqueio e retoma.
    h.programar('aquisicao-xml', chSaudavel, progresso(1), resolvido())
    h.programar(
      'aquisicao-xml',
      ch429,
      falha('THROTTLE', 'HTTP 429: limite de consultas'),
      progresso(1),
      resolvido(),
    )
    h.programar(
      'aquisicao-xml',
      ch656,
      (_fatos, contexto) => {
        bloqueio656Ate = new Date(contexto.agora.getTime() + 2 * HORA).toISOString()
        h.bloquear('sefaz', h.documentoDe(emp656), bloqueio656Ate)
        return falha('THROTTLE', 'cStat 656: consumo indevido')
      },
      resolvido(),
    )

    // Captcha nunca é resolvido automaticamente: estaciona com motivo.
    h.programar('aquisicao-xml', chCaptcha, falha('CAPTCHA', 'captcha no portal'))

    // Sessão e certificado quebrados: a política chama o reparador, que
    // restabelece a sessão e o caso volta a coletar.
    h.programar('aquisicao-xml', chSessao, falha('SESSAO', 'sessão expirada'), resolvido())
    h.programar('reparador-sessao', chSessao, progresso(5))
    h.programar(
      'aquisicao-xml',
      chCert,
      falha('CERTIFICADO', 'certificado A1 inválido'),
      resolvido(),
    )
    h.programar('reparador-sessao', chCert, progresso(5))

    // Janela esgotada: a cota SEFAZ da empresa é 1 e já foi consumida antes do
    // primeiro tick; o caso espera a virada da janela e então resolve.
    h.esgotarOrcamento('sefaz', h.documentoDe(empJanela), 1)
    h.programar('aquisicao-xml', chJanela, resolvido())

    // SQLITE_BUSY: o próximo `transaction` do tick falha uma vez.
    h.programar('aquisicao-xml', chBusy, resolvido())

    // Resume: primeiro progresso; depois do crash injetado o lease do "processo
    // morto" bloqueia, expira e o caso é retomado e resolvido.
    h.programar('aquisicao-xml', chResume, progresso(5), resolvido())
    let checkpointVisto = false
    h.aoChamar('aquisicao-xml', chResume, 1, (ponto) => {
      // Checkpoint rotulado: na 1ª ativação o especialista só é acordado com
      // lease válido do próprio harness e sem aborto pendente.
      expect(ponto.contexto.lease.token).toBeGreaterThan(0)
      expect(ponto.contexto.lease.dono).toBe('harness')
      expect(ponto.contexto.sinalAborto.aborted).toBe(false)
      checkpointVisto = true
    })

    // Censo: dois erros DESCONHECIDOS diferentes no texto (timestamp e UUID)
    // precisam cair no MESMO fingerprint; a triagem libera a retomada.
    h.programar(
      'aquisicao-xml',
      chCenso,
      falha(
        'DESCONHECIDO',
        'resposta inesperada 418 em 2026-12-19T12:00:00.000Z id 550e8400-e29b-41d4-a716-446655440000',
      ),
      falha(
        'DESCONHECIDO',
        'resposta inesperada 418 em 2026-12-19T18:00:00.000Z id 6ba7b810-9dad-11d1-80b4-00c04fd430c8',
      ),
      resolvido(),
    )
    h.programar('censo-erros', chCenso, estacionar('censo-aberto', 60))

    const TOTAL_TICKS = 50
    /** Tolerância do KPI de limbo: 1 tick. O default de 24 h seria vácuo no soak. */
    const TOLERANCIA_LIMBO_H = PASSO / HORA
    let crashInjetado = false
    let censoTriado = false
    let proximo429: string | null = null

    for (let i = 0; i < TOTAL_TICKS; i++) {
      if (i > 0) h.avancar(PASSO)

      // Cofre bloqueado: o worker pula o tick inteiro sem tocar no ledger.
      if (i < 2) {
        const pulado = await h.tickComCofre(false)
        expect(pulado).toMatchObject({ skipped: 'cofre-bloqueado' })
        expect(h.casos()).toHaveLength(0)
        continue
      }

      // SQLITE_BUSY no primeiro tick real: a materialização transacional falha
      // uma vez, o tick sobrevive e o tick seguinte converge.
      const dbComFalha =
        i === 2 ? comFalhasDeBanco(h.db, [{ metodo: 'transaction', vezes: 1 }]) : undefined
      const resumo = await h.tick(dbComFalha ? { db: dbComFalha } : {})
      if (i === 2) expect(resumo.erros.join(' ')).toContain('SQLITE_BUSY')

      // Limbo a cada tick com tolerância de 1 tick: nenhum caso ativo pode
      // ficar vencido além disso. (Com o horizonte padrão de 24 h a asserção
      // seria vácuo num soak de ~8 h - há um teste de controle para isso.)
      expect(h.limbo(TOLERANCIA_LIMBO_H), `tick ${i} deixou caso vencido`).toEqual([])

      if (i === 3) {
        const caso429 = h.casoDeEmpresa(emp429)[0]
        expect(caso429).toMatchObject({ estado: 'aguardando_janela' })
        expect(caso429?.motivo).toContain('THROTTLE')

        const caso656 = h.casoDeEmpresa(emp656)[0]
        expect(caso656).toMatchObject({ estado: 'aguardando_janela' })

        const casoJanela = h.casoDeEmpresa(empJanela)[0]
        expect(casoJanela?.motivo).toContain('orcamento')

        const casoCaptcha = h.casoDeEmpresa(empCaptcha)[0]
        expect(casoCaptcha).toMatchObject({ estado: 'estacionado' })
        expect(casoCaptcha?.motivo).toContain('CAPTCHA')

        // Crash entre ticks: o caso fica reivindicado e com lease de um dono
        // morto, exatamente como um processo interrompido no meio deixaria.
        const injetado = h.injetarCrash(empResume, { ttlMs: 20 * MINUTO })
        expect(injetado.casoId).toBeTruthy()
        expect(injetado.leaseExpiraEm > h.agoraIso()).toBe(true)
        crashInjetado = true
      }

      if (i === 4) {
        expect(crashInjetado).toBe(true)
        const casoResume = h.casoDeEmpresa(empResume)[0]
        expect(casoResume?.motivo).toBe('lease-ocupado')
        expect(casoResume?.estado).not.toBe('resolvido')

        // Backoff do 429: guarda o prazo para provar que não houve retry antes.
        const caso429 = h.casoDeEmpresa(emp429)[0]
        proximo429 = caso429?.proximoEm ?? null
        expect(caso429?.estado).not.toBe('resolvido')
        expect(proximo429 !== null && proximo429 > h.agoraIso()).toBe(true)
      }

      if (i === 5) {
        // Janela esgotada: espera a virada sem acordar o especialista.
        const casoJanela = h.casoDeEmpresa(empJanela)[0]
        expect(casoJanela?.estado).not.toBe('resolvido')
        expect(casoJanela?.motivo).toContain('orcamento')
        expect(contarChamadasDoCaso(h, 'aquisicao-xml', chJanela)).toBe(0)
      }

      if (i === 6) {
        // Virada da janela (1 h): só então o caso é coletado.
        expect(h.casoDeEmpresa(empJanela)[0]?.estado).toBe('resolvido')
      }

      if (i === 8) {
        // 429 ainda dentro do backoff de 1 h: sem segunda chamada, sem resolução.
        const caso429 = h.casoDeEmpresa(emp429)[0]
        expect(caso429?.estado).not.toBe('resolvido')
        expect(caso429?.proximoEm).toBe(proximo429)
        expect(contarChamadasDoCaso(h, 'aquisicao-xml', ch429)).toBe(1)
      }

      if (i === 9) {
        // 656: bloqueio de 2 h da SEFAZ. O caso espera EXATAMENTE o fim do
        // bloqueio, sem nova chamada ao especialista.
        const caso656 = h.casoDeEmpresa(emp656)[0]
        expect(caso656?.estado).not.toBe('resolvido')
        expect(caso656?.motivo).toBe('janela-bloqueada')
        expect(caso656?.proximoEm).toBe(bloqueio656Ate)
        expect(contarChamadasDoCaso(h, 'aquisicao-xml', ch656)).toBe(1)
      }

      // Triagem do censo: só depois de o caso estacionar no fingerprint aberto.
      if (!censoTriado) {
        const casoCenso = h.casoDeEmpresa(empCenso)[0]
        if (casoCenso?.motivo === 'censo-aberto') {
          const abertos = censoRepo.listar(h.db, { status: 'novo' })
          expect(abertos.length).toBeGreaterThan(0)
          for (const linha of abertos) {
            censoRepo.triar(h.db, {
              fingerprint: linha.fingerprint,
              status: 'regra-criada',
              regraRef: 'teste:418',
              agoraIso: h.agoraIso(),
            })
          }
          censoTriado = true
        }
      }
    }

    // --- Invariantes do ledger ao fim do soak -------------------------------
    const todos = h.casos()
    expect(todos).toHaveLength(10)
    for (const caso of todos) {
      const terminal = ['resolvido', 'fundido', 'cancelado'].includes(caso.estado)
      const estacionadoComMotivo = caso.estado === 'estacionado' && !!caso.motivo?.trim()
      expect(
        terminal || estacionadoComMotivo,
        `${caso.identidade} parou em ${caso.estado} (motivo: ${caso.motivo ?? 'nenhum'})`,
      ).toBe(true)
    }
    expect(h.limbo()).toEqual([])
    expect(h.identidadesDuplicadas()).toEqual([])
    expect(h.censoFingerprintsDuplicados()).toEqual([])
    expect(censoTriado).toBe(true)
    expect(checkpointVisto).toBe(true)

    // --- Efeito externo por cenário ---------------------------------------
    expect(casoDaChave(h, chCaptcha)).toMatchObject({ estado: 'estacionado' })
    expect(casoDaChave(h, chCaptcha)?.motivo).toContain('CAPTCHA')
    for (const resolvida of [
      chSaudavel,
      ch429,
      ch656,
      chSessao,
      chCert,
      chJanela,
      chBusy,
      chResume,
      chCenso,
    ]) {
      expect(casoDaChave(h, resolvida)?.estado, resolvida).toBe('resolvido')
    }

    // Censo: os dois textos distintos agruparam no mesmo fingerprint.
    // (Ocorrências é >= 2, não == 2: o registro é idempotente por fingerprint e
    // a contagem exata é detalhe do caminho de erro, não da identidade.)
    const censo = h.censo()
    expect(censo).toHaveLength(1)
    expect(censo[0]).toMatchObject({
      status: 'regra-criada',
      classe: 'DESCONHECIDO',
    })
    expect(censo[0]?.ocorrencias ?? 0).toBeGreaterThanOrEqual(2)
    expect(new Set(censo.map((linha) => linha.fingerprint)).size).toBe(censo.length)
    expect(h.chamadas('aquisicao-xml').length).toBeGreaterThanOrEqual(10)
  })

  it('cofre bloqueado no meio do loop: tick pulado sem consumir tentativa e retomada ao destravar', async () => {
    const h = criarHarness({ agoraIso: T0 })
    cleanup = h.fechar
    const empresa = h.empresa({ nome: 'COFRE LTDA' })
    const chaveCofre = chave(101)
    h.chaveJob({ companyId: empresa, chaveAcesso: chaveCofre })
    h.programar('aquisicao-xml', chaveCofre, progresso(10), resolvido())

    const primeiro = await h.tickComCofre(true)
    expect(primeiro).toMatchObject({ casos: 1, despachados: 1 })
    const antes = h.casoDeEmpresa(empresa)[0]!
    expect(antes.estado).toBe('em_coleta')

    for (let i = 0; i < 3; i++) {
      h.avancar(PASSO)
      const pulado = await h.tickComCofre(false)
      expect(pulado).toMatchObject({ skipped: 'cofre-bloqueado' })
      const agora = h.casoDeEmpresa(empresa)[0]!
      expect(agora).toMatchObject({
        estado: antes.estado,
        versao: antes.versao,
        proximoEm: antes.proximoEm,
        tentativas: antes.tentativas,
      })
    }

    await h.rodar(2, { passoMs: PASSO })
    expect(h.casoDeEmpresa(empresa)[0]?.estado).toBe('resolvido')
  })

  it('KPI de limbo: caso atrasado é detectado com tolerância de 1 tick (o horizonte padrão de 24 h seria vácuo)', async () => {
    const h = criarHarness({ agoraIso: T0 })
    cleanup = h.fechar
    const empresa = h.empresa({ nome: 'LIMBO LTDA' })
    const chaveLimbo = chave(900)
    h.chaveJob({ companyId: empresa, chaveAcesso: chaveLimbo })
    h.programar('aquisicao-xml', chaveLimbo, progresso(1), resolvido())

    await h.tick()
    h.atrasarCaso(empresa, 2 * PASSO)

    expect(h.limbo(0).map((caso) => caso.chaveAcesso)).toEqual([chaveLimbo])
    expect(h.limbo(PASSO / HORA).map((caso) => caso.chaveAcesso)).toEqual([chaveLimbo])
    // Controle negativo: o horizonte padrão não enxerga minutos de atraso,
    // então `listarLimbo(..., 24)` NÃO é prova de limbo zero num soak curto.
    expect(h.limbo(24)).toHaveLength(0)

    await h.tick()
    expect(h.limbo(PASSO / HORA)).toHaveLength(0)
    expect(h.casoDeEmpresa(empresa)[0]?.estado).toBe('resolvido')
  })

  it('soak saudável: ≥ 99% dos casos resolvem sem humano (100 casos, falhas transitórias semeadas)', async () => {
    // Capacidade acima da fila: com 25/tick os casos na fila ficam vencidos
    // entre ticks e a asserção estrita de limbo acusaria fome de fila legítima.
    const h = criarHarness({ agoraIso: T0, semente: 20261219, maxCasosPorTick: 200 })
    cleanup = h.fechar
    h.configurarLimite('svrs', h.ip, 1000)

    const TOTAL = 100
    let caoticas = 0
    for (let i = 0; i < TOTAL; i++) {
      const empresa = h.empresa({ nome: `SAUDÁVEL ${i} LTDA` })
      const chaveCaso = chave(1000 + i)
      h.chaveJob({ companyId: empresa, chaveAcesso: chaveCaso })
      const caotica = h.rng.proximo() < 0.15
      if (caotica) caoticas += 1
      if (caotica) {
        h.programar(
          'aquisicao-xml',
          chaveCaso,
          falha('THROTTLE', 'HTTP 429: limite de consultas'),
          progresso(1),
          resolvido(),
        )
      } else {
        h.programar('aquisicao-xml', chaveCaso, progresso(1), resolvido())
      }
    }
    expect(caoticas).toBeGreaterThan(0)
    expect(caoticas).toBeLessThan(TOTAL)

    await h.rodar(30, {
      passoMs: PASSO,
      aoTick: () => {
        expect(h.limbo(PASSO / HORA)).toEqual([])
      },
    })

    const metricas = medirLiveness(h.db, h.agoraIso())
    expect(metricas.total).toBe(TOTAL)
    expect(metricas.limbo).toBe(0)
    expect(metricas.estacionadosSemMotivo).toBe(0)
    expect(metricas.taxaResolucaoSemHumano).toBeGreaterThanOrEqual(0.99)
    // 0,99 toleraria 1 caso travado em silêncio: o soak saudável exige 100%.
    expect(metricas.resolvidos).toBe(TOTAL)
    expect(metricas.estacionados).toBe(0)
    expect(metricas.pendentes).toBe(0)
    expect(metricas.taxaResolucaoSemHumano).toBe(1)
    expect(() => exigirLivenessSaudavel(metricas)).not.toThrow()
    expect(h.identidadesDuplicadas()).toEqual([])
    // O caos semeado realmente gerou retrabalho: mais chamadas que casos.
    expect(h.chamadas('aquisicao-xml').length).toBeGreaterThan(TOTAL)
  })

  it('anti-greenwashing: soak que termina com tudo estacionado REPROVA no mesmo critério', async () => {
    const h = criarHarness({ agoraIso: T0 })
    cleanup = h.fechar
    const TOTAL = 10
    for (let i = 0; i < TOTAL; i++) {
      const empresa = h.empresa({ nome: `CONTROLE ${i} LTDA` })
      const chaveCaso = chave(500 + i)
      h.chaveJob({ companyId: empresa, chaveAcesso: chaveCaso })
      h.programar('aquisicao-xml', chaveCaso, estacionar('sem-fonte', 60))
    }

    await h.rodar(5, { passoMs: PASSO })

    const metricas = medirLiveness(h.db, h.agoraIso())
    expect(metricas.total).toBe(TOTAL)
    expect(metricas.estacionados).toBe(TOTAL)
    // O controle falha pelo MOTIVO certo: não há estacionado sem motivo nem
    // limbo; o que reprova é a ausência de resolução.
    expect(metricas.estacionadosSemMotivo).toBe(0)
    expect(metricas.limbo).toBe(0)
    expect(metricas.taxaResolucaoSemHumano).toBe(0)
    expect(() => exigirLivenessSaudavel(metricas)).toThrow(/taxa de resolução/)
  })
})
