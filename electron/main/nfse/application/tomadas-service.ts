import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AppDatabase } from '../../db/database'
import type { AppSettings } from '@shared/types'
import { AppError } from '../../errors'
import { logger } from '../../logger'
import { getClient } from '../../db/repositories/clients'
import * as certificatesRepo from '../../db/repositories/certificates'
import * as coletasRepo from '../../db/repositories/nfse-collected-notes'
import * as nsuControlRepo from '../infrastructure/nfse-nsu-control'
import {
  buildNfseRelativePath,
  parseNfseDirecaoFromPath,
  storeCanonicalFile,
  type NfseDirecao,
} from '../infrastructure/canonical-file-store'
import { classificarDirecao, type NfseDirecaoFiscal } from '../domain/direcao-policy'
import { classificarDocumentoNfseXml } from '../domain/documento-nfse'
import { resolveVerified } from '../../files/storage'
import { sha256Hex } from '../../files/storage'
import { renderDanfsePdf } from '../infrastructure/danfse-renderer'
import { normalizarTiposDocumentoNfse } from './acervo-normalizacao'
import {
  absorverEventoNfse,
  reaplicarEventosDaNota,
  reconciliarEventosPendentes,
} from './eventos-nfse'
import {
  createGateway,
  resolveRealTransportFetch,
  type NfseEventoConsultado,
  type SefinAmbiente,
  type TomadaConsultada,
  type TomadasFiltro,
} from '../infrastructure/sefin-adapter'

export const TOMADAS_DIRECAO: NfseDirecao = 'entradas'
export const SAIDAS_DIRECAO: NfseDirecao = 'saidas'

/**
 * Ambiente da coleta NFS-e: produção somente com as DUAS travas ligadas
 * (transporte real mTLS + produção). Qualquer outra combinação → homologação.
 */
export function resolverAmbienteNfse(settings: AppSettings): SefinAmbiente {
  return settings.nfseProductionEnabled === true && settings.nfseRealTransportEnabled === true
    ? 'producao'
    : 'homologacao'
}

export interface TomadasDeps {
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  audit: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
  vault?: unknown
  /** Injeção para testes/spikes (default: `createGateway` com mTLS do cofre). */
  gatewayFactory?: (ambiente: SefinAmbiente) => {
    consultarTomadas(f: TomadasFiltro): Promise<{
      status: number
      tomadas: TomadaConsultada[]
      eventos?: NfseEventoConsultado[]
      raw?: unknown
    }>
    /** DANFSe oficial do ADN (padrão nacional). Ausente em testes/spikes. */
    obterDocumento?(
      chave: string,
      formato: 'xml' | 'pdf',
    ): Promise<{ status: number; bytesBase64?: string | null; raw?: unknown }>
  }
}

export interface BuscarTomadasInput {
  clientId: string
  /** Competência YYYY-MM — quando omitida, usa o mês corrente. */
  competencia?: string
  periodoInicio?: string
  periodoFim?: string
  /**
   * Teto TOTAL de itens desta coleta (segurança, não estrutural): a coleta
   * pagina até esgotar o lote ou atingir este teto. Default 500.
   */
  limite?: number
  /**
   * NSU inicial manual (0 = desde o início do acervo). Só vale na 1ª coleta
   * sem cursor persistido: havendo linha em `nfse_nsu_control`, a coleta
   * parte do cursor e este parâmetro é ignorado.
   */
  nsu?: number
  /** PFX do titular (opcional). Sem ele, homologação = simulado; produção = fail-closed. */
  certificateId?: string | null
  ambiente?: SefinAmbiente
}

export interface BuscarTomadasResult {
  encontradas: number
  novas: number
  atualizadas: number
  /** NSU em que esta coleta efetivamente começou (cursor persistido ou manual na 1ª coleta). */
  nsuInicial: number
  /** Maior NSU persistido ao fim da coleta (cursor salvo; igual a `nsuInicial` se nada avançou). */
  nsuFinal: number
  /**
   * true quando a coleta parou pelo teto `limite` (ou pelo limitador de
   * páginas) com sinal de continuação do portal: a próxima coleta retoma
   * do cursor e continua de onde parou. false = lote esgotado
   * (semDados/resposta vazia) ou parada segura sem sinal de NSU.
   */
  hasMore: boolean
  /**
   * Itens consumidos do lote sem `ArquivoXml` (ignorados para persistência
   * de documento). O cursor avança também por eles: NSU consumido não é
   * rebuscado para sempre só por vir sem XML.
   */
  ignoradosSemXml: number
  /** XML recebido que não é NFS-e (DPS/resumo/desconhecido) e foi descartado. */
  ignoradosNaoNfse: number
  /** Eventos (cancelamento/substituição) aplicados a uma nota-pai existente. */
  eventosAplicados: number
  /** Eventos guardados aguardando a nota-pai aparecer no acervo. */
  eventosPendentes: number
  /** Eventos sem efeito conhecido (manifestação, análise fiscal) — nunca viram nota. */
  eventosIgnorados: number
  /** true quando o portal respondeu em modo simulado (sem transporte real). */
  simulado: boolean
  /** Certificado usado no mTLS (resolvido automaticamente quando não informado). */
  certificateId: string | null
  certificateLabel: string | null
  ambiente: SefinAmbiente
  /** Classificação fiscal das notas encontradas na distribuição. */
  direcoes: Record<NfseDirecaoFiscal, number>
  /** Alias aditivo de `direcoes` (mesma contagem) para consumidores novos. */
  direcaoContagens: Record<NfseDirecaoFiscal, number>
  tomadas: ReturnType<typeof coletasRepo.listByClient>
}

function competenciaCorrente(): string {
  return new Date().toISOString().slice(0, 7)
}

function sanitizeCompetencia(value: string | null | undefined, fallback: string): string {
  if (value && /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(value)) return value
  const m = (value ?? '').match(/^(19|20)\d{2}-(0[1-9]|1[0-2])/)
  if (m) return m[0]!
  return fallback
}

function numeroParaArquivo(tomada: Pick<TomadaConsultada, 'chaveAcesso' | 'numero'>): string {
  const n = (tomada.numero ?? '').trim()
  if (n && n.length <= 60) return n
  return `tomada-${tomada.chaveAcesso.slice(-12)}`
}

/** Converte um NSU vindo do portal/cursor (número ou dígitos) ou devolve null. */
function parseNsu(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.floor(value) : null
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim())
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** Maior NSU numérico entre os valores dados (ignora null/undefined/não numéricos). */
function maiorNsu(...valores: Array<unknown>): number | null {
  let maior: number | null = null
  for (const v of valores) {
    const n = parseNsu(v)
    if (n !== null && (maior === null || n > maior)) maior = n
  }
  return maior
}

/**
 * Maior NSU presente num lote cru (`LoteDFe`) quando o gateway injetado
 * expõe o shape do ADN em `raw` sem passar pelo adapter. O adapter real
 * já normaliza isso em `raw.ultimoNSU/maiorNSU` e no `nsu` por item.
 */
function maiorNsuDoLoteCru(raw: Record<string, unknown>): number | null {
  const lote = raw['LoteDFe'] ?? raw['loteDFe']
  if (!Array.isArray(lote)) return null
  let maior: number | null = null
  for (const item of lote as Array<Record<string, unknown>>) {
    const n = maiorNsu(item['NSU'], item['nsu'], item['Nsu'])
    if (n !== null && (maior === null || n > maior)) maior = n
  }
  return maior
}

function decodeBase64(input: string | null | undefined): Buffer | null {
  if (!input) return null
  try {
    const buf = Buffer.from(input, 'base64')
    if (buf.length === 0) return null
    return buf
  } catch {
    return null
  }
}

interface ContagemEventos {
  aplicados: number
  pendentes: number
  ignorados: number
}

/** Estados terminais (vindos de evento) nunca regridem por re-coleta da nota. */
function situacaoFinal(nova: string | null | undefined, atual: string | null | undefined): string {
  if (atual === 'cancelada' || atual === 'substituida') return atual
  return nova ?? atual ?? 'coletada'
}

async function arquivarDocumento(
  root: string | undefined,
  clientFolder: string,
  competencia: string,
  numeroArquivo: string,
  extension: 'xml' | 'pdf',
  bytes: Buffer,
  direcao: NfseDirecao = TOMADAS_DIRECAO,
): Promise<{ relativePath: string; sha256: string } | null> {
  if (!root) return null
  const relativePath = buildNfseRelativePath({
    clientFolder,
    competencia,
    numero: numeroArquivo,
    extension,
    // Notas emitidas pelo cliente vão para Saidas; indefinidas ficam em
    // Entradas (lado conservador) mas continuam sinalizadas no banco.
    direcao: direcao === 'saidas' ? SAIDAS_DIRECAO : TOMADAS_DIRECAO,
  })
  const stored = await storeCanonicalFile(root, relativePath, bytes)
  return { relativePath: stored.relativePath, sha256: sha256Hex(bytes) }
}

/**
 * Bloco organizado das notas de serviços TOMADOS (Entradas).
 *
 * - Busca automatizada no portal nacional via `NfseGateway.consultarTomadas`.
 * - Cada tomada tem o PAR fiscal disponível: XML (documento fiscal) + PDF/DANFSe.
 *   Quando o portal entrega só o XML, o PDF auxiliar é renderizado localmente
 *   (NT 008) para que o par fique completo no acervo.
 * - Arquivamento canônico em `DEPARTAMENTOS/FISCAL/NFS-e/Entradas/ANO/COMPETENCIA/`,
 *   separado das `Saidas` (emitidas). Nunca sobrescreve.
 */
export async function buscarTomadas(
  db: AppDatabase,
  deps: TomadasDeps,
  input: BuscarTomadasInput,
): Promise<BuscarTomadasResult> {
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  if (deps.getSettings().nfseModuleEnabled !== true) {
    throw new AppError('UNAVAILABLE', 'Modulo NFS-e desativado')
  }
  if (!deps.isVaultUnlocked()) throw new AppError('FORBIDDEN', 'Cofre bloqueado')

  const client = getClient(db, input.clientId)
  if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')

  const settings = deps.getSettings()
  const realTransport = settings.nfseRealTransportEnabled === true
  // Ambiente padrão acompanha as flags (antes a coleta sempre ia para
  // homologação mesmo com produção habilitada).
  const ambiente: SefinAmbiente = input.ambiente ?? resolverAmbienteNfse(settings)
  if (ambiente === 'producao') {
    if (!realTransport || settings.nfseProductionEnabled !== true) {
      throw new AppError('FORBIDDEN', 'Producao NFS-e desabilitada (fail-closed)')
    }
  }

  const tomadorDocumento = (client.document ?? '').replace(/\D/g, '')
  if (!tomadorDocumento) throw new AppError('VALIDATION', 'Cliente sem documento (tomador)')

  // A emissão já resolvia o certificado; a coleta não. Sem `certificateId`,
  // `resolveRealTransportFetch` devolve undefined e a busca vira simulada —
  // era exatamente o que acontecia com todas as flags ligadas.
  let certificateId = input.certificateId ?? null
  let certificateLabel: string | null = null
  if (!certificateId) {
    // Histórico incluído: renovação pode esconder um certificado A1 com PFX
    // válido atrás do certificado "atual" (ex.: Windows). A coleta precisa
    // enxergar o material mTLS disponível em toda a cadeia.
    const certs = certificatesRepo.listCertificates(db, {
      clientId: input.clientId,
      status: 'all',
      includeHistory: true,
    })
    const valid = certs.filter((c) => c.status !== 'expired')
    const escolhido =
      valid.find((c) => c.hasPfx) ?? valid[0] ?? certs.find((c) => c.hasPfx) ?? certs[0]
    if (escolhido) {
      certificateId = escolhido.id
      certificateLabel = escolhido.label ?? null
    }
    if (realTransport && !escolhido?.hasPfx) {
      throw new AppError(
        'FORBIDDEN',
        escolhido
          ? 'O certificado vinculado não tem material PFX no cofre. Importe o certificado A1 com senha para consultar as entradas via mTLS.'
          : 'Nenhum certificado A1 vinculado à empresa. Importe/vincule um certificado com PFX no cofre antes de coletar notas.',
      )
    }
  }

  let fetchImpl: typeof fetch | undefined
  if (!deps.gatewayFactory) {
    fetchImpl = resolveRealTransportFetch({
      db,
      vault: deps.vault ?? null,
      certificateId,
      realTransportEnabled: realTransport,
    })
    // Fail-closed: sem material mTLS não existe consulta real. Em produção
    // isso é erro explícito — nunca uma resposta "simulada" disfarçada de
    // coleta (o adapter sem fetch devolve lista vazia com simulado=true).
    if (ambiente === 'producao' && !fetchImpl) {
      throw new AppError(
        'FORBIDDEN',
        'Produção NFS-e sem material mTLS: vincule um certificado A1 com PFX ao cliente.',
      )
    }
  }
  const gateway = deps.gatewayFactory
    ? deps.gatewayFactory(ambiente)
    : createGateway(ambiente, fetchImpl)

  // Teto TOTAL desta coleta (segurança, não estrutural): a coleta pagina
  // até esgotar o lote ou atingir este teto. Default 500 (antes era 50, teto
  // que cortava o acervo sempre nos primeiros itens).
  const limite =
    Number.isFinite(input.limite) && (input.limite as number) > 0
      ? Math.floor(input.limite as number)
      : 500

  // Cursor persistido (v37, tabela `nfse_nsu_control`): havendo linha para
  // (cliente, ambiente, CNPJ consultado), a coleta parte dela e o NSU manual
  // da tela é ignorado; o manual só vale na 1ª coleta, sem cursor. O cursor
  // é gravado APÓS cada página persistida (ver loop de paginação abaixo),
  // então uma falha no meio não rebusca páginas boas nem pula não paginadas.
  const cursorAnterior = nsuControlRepo.get(db, input.clientId, tomadorDocumento, ambiente)
  const nsuManual = Number.isFinite(input.nsu) ? Math.max(0, Math.floor(Number(input.nsu))) : 0
  const nsuInicial = cursorAnterior ? (parseNsu(cursorAnterior.ultNsu) ?? nsuManual) : nsuManual

  const root = deps.getSettings().filesRoot?.path
  let novas = 0
  let atualizadas = 0
  const direcoes: Record<NfseDirecaoFiscal, number> = {
    entrada: 0,
    saida: 0,
    indefinida: 0,
  }

  let simulado = false
  let encontradas = 0
  let ignoradosSemXml = 0
  let ignoradosNaoNfse = 0
  const eventos: ContagemEventos = { aplicados: 0, pendentes: 0, ignorados: 0 }
  let nsuFinal = nsuInicial
  let hasMore = false

  // A mesma página pode ser reprocessada quando o cursor não avança (página
  // só de eventos/sem XML): absorve cada evento uma única vez por assinatura.
  const eventosVistos = new Set<string>()
  const consumirEventos = async (lista: NfseEventoConsultado[]): Promise<void> => {
    for (const evento of lista) {
      const assinatura = `${evento.nsu ?? ''}|${evento.idEvento ?? ''}|${evento.chaveNfse ?? ''}|${evento.tpEvento ?? ''}|${evento.sequencia ?? ''}`
      if (eventosVistos.has(assinatura)) continue
      eventosVistos.add(assinatura)
      const absorvido = await absorverEventoNfse(db, {
        clientId: input.clientId,
        clientFolder: client.name,
        evento,
        xml: decodeBase64(evento.xmlBase64),
        root: root ?? null,
        competenciaFallback: input.competencia ?? competenciaCorrente(),
      })
      if (absorvido.aplicado) eventos.aplicados += 1
      else if (absorvido.pendente) eventos.pendentes += 1
      else eventos.ignorados += 1
    }
  }

  // Persiste UMA página do lote. Itens sem ArquivoXml são ignorados para
  // persistência de documento (não criam linha fantasma sem par fiscal),
  // mas são contados em `ignoradosSemXmlPagina` — quem chama avança o
  // cursor também por eles.
  const persistirPagina = async (
    itens: TomadaConsultada[],
  ): Promise<{ ignoradosSemXml: number; ignoradosNaoNfse: number }> => {
    let ignoradosSemXmlPagina = 0
    let ignoradosNaoNfsePagina = 0
    for (const tomada of itens) {
      // Espelha o adapter real (que já filtra sem-xml e só expõe a contagem):
      // sem ArquivoXml decodificável não há persistência de documento, mas o
      // NSU é consumido — a contagem volta para o retorno e o cursor avança.
      const xmlBytes = decodeBase64(tomada.xmlBase64)
      if (!xmlBytes) {
        ignoradosSemXmlPagina += 1
        continue
      }
      // Defesa em profundidade (não confia só no adapter/gateway): evento é
      // aplicado à nota-pai e NUNCA persistido como nota; qualquer outro XML
      // que não seja NFS-e é descartado e contado.
      const documento = classificarDocumentoNfseXml(xmlBytes)
      if (documento.tipo === 'evento') {
        const detalhe = documento.evento ?? {
          idEvento: null,
          chaveNfse: null,
          tpEvento: null,
          sequencia: null,
          descricao: null,
          dataEvento: null,
          situacao: null,
        }
        await consumirEventos([{ ...detalhe, nsu: tomada.nsu ?? null }])
        continue
      }
      if (documento.tipo !== 'nfse') {
        ignoradosNaoNfsePagina += 1
        continue
      }
      if (!tomada.chaveAcesso) continue
      const competencia = sanitizeCompetencia(
        tomada.competencia,
        input.competencia ?? competenciaCorrente(),
      )
      const numeroArquivo = numeroParaArquivo(tomada)
      const existente = coletasRepo.getByChave(db, input.clientId, tomada.chaveAcesso)
      // Linha de evento/outro com a MESMA chave (colisão legada) não é a nota:
      // para o acervo/par ela conta como inexistente (o upsert reaproveita o
      // id e o tipo volta a 'nfse'). Nunca herdar o XML do evento como se
      // fosse o documento fiscal.
      const anterior =
        existente &&
        (existente.tipoDocumento === null ||
          existente.tipoDocumento === 'nfse' ||
          existente.tipoDocumento === 'indeterminado')
          ? existente
          : null

      const direcao: NfseDirecaoFiscal = classificarDirecao(client.document, tomada)
      direcoes[direcao] += 1
      const direcaoDestino: NfseDirecao = direcao === 'saida' ? 'saidas' : 'entradas'
      const caminhoAtual = anterior?.xmlRelativePath ?? anterior?.pdfRelativePath ?? null
      // Notas coletadas antes da classificação ficaram todas em Entradas.
      // Quando a direção correta é outra, regrava o par no segmento adequado.
      const precisaRealocar =
        Boolean(anterior) &&
        parseNfseDirecaoFromPath(caminhoAtual) !== null &&
        parseNfseDirecaoFromPath(caminhoAtual) !== direcaoDestino
      let pdfBytes = decodeBase64(tomada.pdfBase64)
      // Lote só entrega DANFSe se for PDF de verdade (mesma checagem do
      // download); qualquer outro conteúdo é ignorado.
      if (pdfBytes && pdfBytes.slice(0, 4).toString('ascii') !== '%PDF') pdfBytes = null
      let pdfOrigem: 'oficial' | 'auxiliar' | null = pdfBytes
        ? 'oficial'
        : (anterior?.pdfOrigem ?? null)

      let xmlPath = anterior?.xmlRelativePath ?? null
      let pdfPath = anterior?.pdfRelativePath ?? null
      let xmlHash = anterior?.xmlSha256 ?? null
      let pdfHash = anterior?.pdfSha256 ?? null

      // PDF padrão nacional: o DANFSe oficial do ADN, não o auxiliar gerado
      // localmente. Busca quando o lote não trouxe o PDF ou quando o acervo só
      // tem o auxiliar. Falha de rede não inventa documento: cai para o auxiliar.
      if (!pdfBytes || (pdfOrigem === 'oficial' && anterior?.pdfOrigem !== 'oficial')) {
        if (typeof gateway.obterDocumento === 'function') {
          try {
            const doc = await gateway.obterDocumento(tomada.chaveAcesso, 'pdf')
            if (doc.status >= 200 && doc.status < 300) {
              const oficial = decodeBase64(doc.bytesBase64)
              if (oficial && oficial.slice(0, 4).toString('ascii') === '%PDF') {
                pdfBytes = oficial
                pdfOrigem = 'oficial'
              }
            }
          } catch {
            // melhor esforço: o XML fiscal segue válido
          }
        }
      }

      // Completa o par: arquiva o que chegou, ainda não estava guardado ou
      // estava no segmento errado (classificação corrigida).
      if (xmlBytes && (!xmlPath || precisaRealocar)) {
        const saved = await arquivarDocumento(
          root,
          client.name,
          competencia,
          numeroArquivo,
          'xml',
          xmlBytes,
          direcaoDestino,
        )
        if (saved) {
          xmlPath = saved.relativePath
          xmlHash = saved.sha256
        }
      }
      if (
        pdfBytes &&
        (!pdfPath ||
          precisaRealocar ||
          (pdfOrigem === 'oficial' && anterior?.pdfOrigem !== 'oficial'))
      ) {
        const saved = await arquivarDocumento(
          root,
          client.name,
          competencia,
          numeroArquivo,
          'pdf',
          pdfBytes,
          direcaoDestino,
        )
        if (saved) {
          pdfPath = saved.relativePath
          pdfHash = saved.sha256
        }
      }
      // XML sem PDF oficial: gera o DANFSe auxiliar localmente para fechar o par.
      // Também regenera PDFs auxiliares antigos (renderer evoluído) para que o
      // acervo reflita o padrão nacional atual, não a versão "em branco".
      if (
        xmlBytes &&
        !pdfBytes &&
        (!pdfPath || precisaRealocar || anterior?.pdfOrigem === 'auxiliar')
      ) {
        try {
          const pdfBuf = await renderDanfsePdf({
            chaveAcesso: tomada.chaveAcesso,
            xml: xmlBytes.toString('utf8'),
          })
          const saved = await arquivarDocumento(
            root,
            client.name,
            competencia,
            numeroArquivo,
            'pdf',
            pdfBuf,
            direcao === 'saida' ? 'saidas' : 'entradas',
          )
          if (saved) {
            pdfPath = saved.relativePath
            pdfHash = saved.sha256
            pdfOrigem = 'auxiliar'
          }
        } catch {
          // PDF auxiliar é melhor esforço: o XML fiscal já garante o par mínimo.
        }
      }

      const payload = {
        clientId: input.clientId,
        chaveAcesso: tomada.chaveAcesso,
        numero: tomada.numero ?? anterior?.numero ?? numeroArquivo,
        competencia,
        emitenteNome: tomada.emitenteNome ?? anterior?.emitenteNome ?? null,
        emitenteDocumento: tomada.emitenteDocumento ?? anterior?.emitenteDocumento ?? null,
        valorCentavos: tomada.valorCentavos ?? anterior?.valorCentavos ?? null,
        // Cancelada/substituída é terminal: re-coleta da nota nunca regride.
        situacao: situacaoFinal(tomada.situacao, anterior?.situacao),
        xmlRelativePath: xmlPath,
        pdfRelativePath: pdfPath,
        xmlSha256: xmlHash,
        pdfSha256: pdfHash,
        direcao,
        pdfOrigem,
        origem: anterior?.origem ?? 'api',
        // Documento persistido é NFS-e por construção (evento/DPS saem
        // antes); grava o tipo para a listagem e para a normalização.
        tipoDocumento: 'nfse' as const,
      }
      if (existente) {
        coletasRepo.upsert(db, payload)
        atualizadas += 1
      } else {
        coletasRepo.upsert(db, payload)
        novas += 1
      }
    }
    return { ignoradosSemXml: ignoradosSemXmlPagina, ignoradosNaoNfse: ignoradosNaoNfsePagina }
  }

  // Paginação do lote ADN a partir do cursor `nsuAtual`: busca UMA página,
  // persiste a página, só então grava o cursor dessa página e avança.
  // Termina em `semDados`/resposta vazia (fim do lote, `hasMore=false`) ou
  // no teto total `limite` (fim com `hasMore=true`: há mais a partir do
  // cursor). O limitador de páginas é só um circuito anti-loop.
  //
  // NSU final da página (shape real inspecionado no adapter): o adapter NÃO
  // expunha NSU por item; expõe `raw.ultimoNSU`/`raw.maiorNSU` (top-level do
  // lote ADN) e, desde a frente do cursor, também `nsu` por item quando o
  // `LoteDFe` o traz. O candidato é o maior entre os sinais disponíveis.
  // Página truncada pelo teto NÃO usa o sinal top-level (é do lote inteiro,
  // avançaria por cima de itens não persistidos): sem NSU por item nos itens
  // consumidos, o cursor não avança — a próxima coleta rebusca a página e
  // deduplica por chave, o que é preferível a pular item não persistido.
  let nsuAtual = nsuInicial
  let restantes = limite
  const MAX_PAGINAS = 1000
  for (let pagina = 0; pagina < MAX_PAGINAS; pagina += 1) {
    if (restantes <= 0) {
      hasMore = true
      break
    }
    let resposta: Awaited<ReturnType<typeof gateway.consultarTomadas>>
    try {
      resposta = await gateway.consultarTomadas({
        tomadorDocumento,
        competencia: input.competencia,
        periodoInicio: input.periodoInicio,
        periodoFim: input.periodoFim,
        limite: restantes,
        nsu: nsuAtual,
        cnpjConsulta: tomadorDocumento,
      })
    } catch (err) {
      // Falha de transporte no meio da coleta: registra o erro sem avançar
      // o cursor além do já persistido (páginas boas ficam no cursor).
      const mensagem = err instanceof Error ? err.message : String(err)
      logger.warn('nfse.coleta_transporte_falhou', {
        clientId: input.clientId,
        ambiente,
        nsu: nsuAtual,
        message: mensagem.slice(0, 300),
      })
      if (cursorAnterior || nsuFinal > nsuInicial) {
        nsuControlRepo.upsert(db, {
          clientId: input.clientId,
          cnpjConsulta: tomadorDocumento,
          ambiente,
          ultNsu: String(nsuFinal),
          lastError: mensagem.slice(0, 500),
        })
      }
      throw err
    }
    if (resposta.status < 200 || resposta.status >= 300) {
      // O corpo do ADN traz o motivo real (código/mensagem): sem ele o
      // operador só via "HTTP 404" e não sabia se era fim do lote ou falha.
      const raw = (resposta.raw ?? {}) as Record<string, unknown>
      const codigo = raw.codigo ?? raw.Codigo ?? raw.CodigoErro ?? null
      const detalhe = raw.mensagem ?? raw.Mensagem ?? raw.Descricao ?? raw.descricao ?? null
      const motivo = `HTTP ${resposta.status}${codigo ? ` (${String(codigo)})` : ''}${
        detalhe ? `: ${String(detalhe).slice(0, 200)}` : ''
      }`
      logger.warn('nfse.coleta_recusada', {
        clientId: input.clientId,
        ambiente,
        nsu: nsuAtual,
        status: resposta.status,
        codigo,
        mensagem: detalhe ? String(detalhe).slice(0, 200) : null,
      })
      if (cursorAnterior || nsuFinal > nsuInicial) {
        nsuControlRepo.upsert(db, {
          clientId: input.clientId,
          cnpjConsulta: tomadorDocumento,
          ambiente,
          ultNsu: String(nsuFinal),
          lastError: `Busca de tomadas recusada: ${motivo}`,
        })
      }
      throw new AppError('UNAVAILABLE', `Busca de tomadas recusada: ${motivo}`)
    }
    const raw = (resposta.raw ?? {}) as Record<string, unknown>
    if (raw.simulado === true) simulado = true
    const itensPagina = resposta.tomadas ?? []
    const truncada = itensPagina.length > restantes
    const consumidos = truncada ? itensPagina.slice(0, restantes) : itensPagina

    const persistida = await persistirPagina(consumidos)
    // Eventos da página são aplicados à nota-pai (idempotente: um evento já
    // aplicado não duplica nada). Nunca entram no acervo de notas.
    await consumirEventos(resposta.eventos ?? [])
    encontradas += consumidos.length
    restantes -= consumidos.length
    // Sem-xml vindo filtrado pelo adapter real chega só na contagem do raw
    // (vale para a página inteira; em página truncada não dá para atribuir
    // a contagem à fatia consumida, então ela não entra). Sem-xml que
    // chega no array é contado dentro de `persistirPagina`.
    const ignoradosRaw =
      !truncada && Number.isFinite(Number(raw.ignoradosSemXml)) && raw.ignoradosSemXml !== undefined
        ? Math.max(0, Math.floor(Number(raw.ignoradosSemXml)))
        : 0
    ignoradosSemXml += ignoradosRaw + persistida.ignoradosSemXml
    const ignoradosNaoNfseRaw =
      !truncada &&
      Number.isFinite(Number(raw.ignoradosNaoNfse)) &&
      raw.ignoradosNaoNfse !== undefined
        ? Math.max(0, Math.floor(Number(raw.ignoradosNaoNfse)))
        : 0
    ignoradosNaoNfse += ignoradosNaoNfseRaw + persistida.ignoradosNaoNfse

    const maiorItemPagina = consumidos.reduce<number | null>((maior, t) => {
      const n = parseNsu(t.nsu)
      return n !== null && (maior === null || n > maior) ? n : maior
    }, null)
    const candidatoPagina = truncada
      ? maiorItemPagina
      : maiorNsu(raw.ultimoNSU, raw.MaiorNSU, raw.maiorNSU, maiorNsuDoLoteCru(raw), maiorItemPagina)

    if (candidatoPagina !== null && candidatoPagina > nsuFinal) {
      nsuControlRepo.upsert(db, {
        clientId: input.clientId,
        cnpjConsulta: tomadorDocumento,
        ambiente,
        ultNsu: String(candidatoPagina),
        lastSyncAt: new Date().toISOString(),
        lastError: null,
      })
      nsuFinal = candidatoPagina
    }

    if (raw.semDados === true) break
    if (itensPagina.length === 0) {
      // Lote só de itens sem-xml volta como lista vazia com contagem no raw:
      // havendo candidato avançando, continua paginando a partir dele.
      // Vazia sem sinal de NSU (fim do lote ou simulado) encerra aqui.
      if (
        candidatoPagina !== null &&
        candidatoPagina > nsuAtual &&
        (ignoradosRaw > 0 ||
          persistida.ignoradosSemXml > 0 ||
          ignoradosNaoNfseRaw > 0 ||
          persistida.ignoradosNaoNfse > 0 ||
          (resposta.eventos?.length ?? 0) > 0)
      ) {
        nsuAtual = candidatoPagina
        continue
      }
      break
    }
    if (truncada || restantes <= 0) {
      hasMore = true
      break
    }
    if (candidatoPagina === null || candidatoPagina <= nsuAtual) break
    nsuAtual = candidatoPagina
    if (pagina === MAX_PAGINAS - 1) hasMore = true
  }

  // Consulta concluída sem falha: limpa erro/backoff antigos do cursor. Um
  // 404 de "sem documentos" (fim do lote) não pode ficar eternamente como
  // erro no painel de saúde NFS-e. Em modo simulado não grava cursor.
  if (!simulado) {
    nsuControlRepo.upsert(db, {
      clientId: input.clientId,
      cnpjConsulta: tomadorDocumento,
      ambiente,
      ultNsu: String(nsuFinal),
      lastSyncAt: new Date().toISOString(),
      lastError: null,
      backoffUntil: null,
      errorCount: 0,
    })
  }

  // Eventos que chegaram antes da nota (ou ficaram pendentes de outra rodada):
  // agora que as notas desta coleta existem, aplica e converge o status.
  const reconciliacao = reconciliarEventosPendentes(db, 200, input.clientId)

  // Normalização do acervo legado: classifica linhas antigas lendo o XML
  // arquivado (evento/DPS deixam de aparecer como nota). Best-effort: falha
  // aqui nunca derruba a coleta.
  let normalizacao: Awaited<ReturnType<typeof normalizarTiposDocumentoNfse>> | null = null
  if (root) {
    try {
      normalizacao = await normalizarTiposDocumentoNfse(db, root, 50)
    } catch {
      /* a listagem protege o que já foi classificado; o resto tenta na próxima */
    }
  }

  const tomadas = coletasRepo.listByClient(db, input.clientId)
  deps.audit('nfse.tomadas_buscadas', 'client', input.clientId, {
    encontradas,
    novas,
    atualizadas,
    simulado,
    ambiente,
    nsuInicial,
    nsuFinal,
    hasMore,
    ignoradosSemXml,
    ignoradosNaoNfse,
    eventosAplicados: eventos.aplicados,
    eventosPendentes: eventos.pendentes,
    eventosIgnorados: eventos.ignorados,
    reconciliacaoEventos: reconciliacao,
    normalizacaoAcervo: normalizacao,
    limite,
    cursorPersistidoAnterior: Boolean(cursorAnterior),
    certificateId,
    direcoes,
    competencia: input.competencia ?? null,
  })
  return {
    encontradas,
    novas,
    atualizadas,
    nsuInicial,
    nsuFinal,
    hasMore,
    ignoradosSemXml,
    ignoradosNaoNfse,
    eventosAplicados: eventos.aplicados,
    eventosPendentes: eventos.pendentes,
    eventosIgnorados: eventos.ignorados,
    simulado,
    certificateId,
    certificateLabel,
    ambiente,
    direcoes,
    direcaoContagens: direcoes,
    tomadas,
  }
}

/**
 * Regenera o DANFSe local (padrão nacional, NT 008) a partir do XML já
 * arquivado. Usado pelo botão "Visualizar/Regenerar PDF" e para atualizar
 * PDFs auxiliares antigos sem precisar reprocessar o NSU.
 */
export async function regenerarPdfColeta(
  db: AppDatabase,
  deps: TomadasDeps,
  id: string,
): Promise<{ name: string; mime: string; bytesBase64: string; relativePath: string }> {
  const coleta = coletasRepo.getById(db, id)
  if (!coleta) throw new AppError('NOT_FOUND', 'Nota coletada não encontrada')
  if (!coleta.xmlRelativePath) throw new AppError('VALIDATION', 'XML não arquivado para esta nota')
  const root = deps.getSettings().filesRoot?.path
  if (!root) throw new AppError('UNAVAILABLE', 'Pasta de arquivos não configurada')
  const client = getClient(db, coleta.clientId)
  if (!client) throw new AppError('NOT_FOUND', 'Cliente não encontrado')
  const absolute = await resolveVerified(root, coleta.xmlRelativePath)
  const xml = await fs.readFile(absolute, 'utf8')
  // Evento/DPS/XML desconhecido não tem DANFSe: nunca fabricar um PDF de nota.
  const documento = classificarDocumentoNfseXml(xml)
  if (documento.tipo !== 'nfse') {
    throw new AppError(
      'VALIDATION',
      `XML arquivado não é uma NFS-e (${documento.raiz || documento.tipo}): não há DANFSe a regenerar.`,
    )
  }
  // `note` leva a situação para o DANFSe sair com marca d'água se cancelada.
  const pdfBuf = await renderDanfsePdf({ chaveAcesso: coleta.chaveAcesso, xml, note: coleta })
  const numero = coleta.numero ?? coleta.chaveAcesso.slice(-12)
  const competencia = coleta.competencia ?? competenciaCorrente()
  const direcao: NfseDirecao = coleta.direcao === 'saida' ? 'saidas' : 'entradas'
  const saved = await arquivarDocumento(
    root,
    client.name,
    competencia,
    numero,
    'pdf',
    pdfBuf,
    direcao,
  )
  if (!saved) throw new AppError('UNAVAILABLE', 'Falha ao arquivar PDF regenerado')
  coletasRepo.upsert(db, {
    clientId: coleta.clientId,
    chaveAcesso: coleta.chaveAcesso,
    numero: coleta.numero,
    competencia: coleta.competencia,
    emitenteNome: coleta.emitenteNome,
    emitenteDocumento: coleta.emitenteDocumento,
    valorCentavos: coleta.valorCentavos,
    situacao: coleta.situacao,
    xmlRelativePath: coleta.xmlRelativePath,
    pdfRelativePath: saved.relativePath,
    xmlSha256: coleta.xmlSha256,
    pdfSha256: saved.sha256,
    direcao: coleta.direcao,
    pdfOrigem: 'auxiliar',
    origem: coleta.origem,
  })
  deps.audit('nfse.coleta_pdf_regenerated', 'nfse_collected_note', id, {
    direcao,
    pdfOrigem: 'auxiliar',
  })
  return {
    name: path.basename(saved.relativePath),
    mime: 'application/pdf',
    bytesBase64: pdfBuf.toString('base64'),
    relativePath: saved.relativePath,
  }
}

export interface ImportarTomadaArquivoInput {
  clientId: string
  fileName: string
  bytes: Buffer
}

/**
 * Chave da NFS-e nacional: 50 posições ALFANUMÉRICAS (guardrail: nunca aplicar
 * `\D`). Lê o Id do infNFSe (NFS + 50) ou o campo chNFSe.
 */
function extrairChaveNfse(texto: string): string | null {
  const doId = /<(?:\w+:)?infNFSe\b[^>]*\bId\s*=\s*"NFS([0-9A-Za-z]{50})"/i.exec(texto)?.[1]
  if (doId) return doId
  const bloco = /<(?:\w+:)?chNFSe\b[^>]*>([^<]+)</i.exec(texto)?.[1]?.trim()
  if (bloco && /^[0-9A-Za-z]{50}$/.test(bloco)) return bloco
  const idSemPrefixo =
    /<(?:\w+:)?infNFSe\b[^>]*\bId\s*=\s*"([0-9A-Za-z]{50})"/i.exec(texto)?.[1] ?? null
  return idSemPrefixo
}

function extrairCompetenciaXml(texto: string): string | null {
  const m =
    texto.match(/<(?:\w+:)?(?:dCompet|competencia|Competencia|d competência)[^>]*>([^<]*)<\//i) ??
    texto.match(/<(?:\w+:)?(?:dhEmi|dhEmi Tomada)[^>]*>([^<]*)<\//i)
  const raw = m?.[1]?.trim().slice(0, 10) ?? ''
  const yyyymm = raw.match(/^(19|20)\d{2}-(0[1-9]|1[0-2])/)
  if (yyyymm) return yyyymm[0]!
  const ddmmyyyy = raw.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (ddmmyyyy) return `${ddmmyyyy[1]}-${ddmmyyyy[2]}`
  return null
}

/**
 * Importa um arquivo avulso (XML ou PDF) para as Entradas.
 * Se for XML com chave válida e ainda sem PDF, gera o DANFSe auxiliar para
 * que o par PDF+XML fique disponível no acervo.
 */
export async function importarArquivo(
  db: AppDatabase,
  deps: TomadasDeps,
  input: ImportarTomadaArquivoInput,
) {
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  if (!input.bytes || input.bytes.length === 0) throw new AppError('VALIDATION', 'Arquivo vazio')
  const client = getClient(db, input.clientId)
  if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')

  const ext = (input.fileName.split('.').pop() ?? '').toLowerCase()
  if (ext !== 'xml' && ext !== 'pdf') {
    throw new AppError('VALIDATION', 'Formato nao suportado (use XML ou PDF)')
  }
  const hash = sha256Hex(input.bytes)
  const texto = ext === 'xml' ? input.bytes.toString('utf8') : ''

  // XML de evento (cancelamento/substituição) não é nota: aplica na nota-pai
  // quando ela existe e nunca cria linha no acervo. DPS/resumo/XML
  // desconhecido também não entra: o acervo NFS-e só aceita documento fiscal.
  if (ext === 'xml') {
    const documento = classificarDocumentoNfseXml(texto)
    if (documento.tipo === 'evento') {
      const chavePai = documento.evento?.chaveNfse
      if (!chavePai) {
        throw new AppError(
          'VALIDATION',
          'Evento de NFS-e sem a chave da nota referenciada: nada foi importado.',
        )
      }
      const pai = coletasRepo.getByChave(db, input.clientId, chavePai)
      if (!pai || pai.tipoDocumento === 'evento') {
        throw new AppError(
          'VALIDATION',
          'Evento de NFS-e não é nota fiscal e a NFS-e referenciada não está no acervo deste cliente.',
        )
      }
      const absorvido = await absorverEventoNfse(db, {
        clientId: input.clientId,
        clientFolder: client.name,
        evento: {
          ...(documento.evento ?? {
            idEvento: null,
            chaveNfse: chavePai,
            tpEvento: null,
            sequencia: null,
            descricao: null,
            dataEvento: null,
            situacao: null,
          }),
          xmlBase64: input.bytes.toString('base64'),
        },
        xml: input.bytes,
        root: deps.getSettings().filesRoot?.path ?? null,
        competenciaFallback: pai.competencia ?? competenciaCorrente(),
      })
      deps.audit('nfse.coleta_evento_importado', 'nfse_collected_note', pai.id, {
        clientId: input.clientId,
        tpEvento: documento.evento?.tpEvento ?? null,
        situacao: documento.evento?.situacao ?? null,
        aplicado: absorvido.aplicado,
        xmlArquivado: absorvido.xmlArquivado,
      })
      return coletasRepo.getByChave(db, input.clientId, chavePai)!
    }
    if (documento.tipo !== 'nfse') {
      throw new AppError(
        'VALIDATION',
        `XML não é uma NFS-e (${documento.raiz || documento.tipo}): importe o documento fiscal, não evento/DPS/resumo.`,
      )
    }
  }

  const chaveReal = ext === 'xml' ? extrairChaveNfse(texto) : null
  if (ext === 'xml' && !chaveReal) {
    throw new AppError(
      'VALIDATION',
      'XML de NFS-e sem chave de acesso legível (50 posições): nada foi importado.',
    )
  }
  const situacao = chaveReal ? 'coletada' : 'rascunho_nao_fiscal'
  const competencia = sanitizeCompetencia(
    ext === 'xml' ? extrairCompetenciaXml(texto) : null,
    competenciaCorrente(),
  )
  const numeroBase = (input.fileName.replace(/\.[^.]+$/, '') || 'tomada').slice(0, 60)
  const numero = chaveReal
    ? numeroParaArquivo({ chaveAcesso: chaveReal, numero: numeroBase })
    : `rascunho-${hash.slice(0, 12)}`
  const chave =
    chaveReal ??
    `RASCUNHO-${hash.slice(0, 40).toUpperCase()}-${randomUUID().slice(0, 8).toUpperCase()}`
  const existente = chaveReal ? coletasRepo.getByChave(db, input.clientId, chaveReal) : null
  const emitenteDocumentoXml =
    ext === 'xml'
      ? (texto.match(
          /<(?:[\w.-]+:)?(?:CNPJ|CPF)\b[^>]*>([^<]*)<\/(?:[\w.-]+:)?(?:CNPJ|CPF)>/i,
        )?.[1] ?? null)
      : null
  const direcao: NfseDirecaoFiscal =
    ext === 'xml'
      ? classificarDirecao(client.document, {
          emitenteDocumento: emitenteDocumentoXml,
          xmlBase64: input.bytes.toString('base64'),
        })
      : 'entrada' // importação manual de PDF destina-se explicitamente a Entradas

  const root = deps.getSettings().filesRoot?.path
  let xmlPath = existente?.xmlRelativePath ?? null
  let pdfPath = existente?.pdfRelativePath ?? null
  let xmlHash = existente?.xmlSha256 ?? null
  let pdfHash = existente?.pdfSha256 ?? null

  const arch = await arquivarDocumento(
    root,
    client.name,
    competencia,
    numero,
    ext as 'xml' | 'pdf',
    input.bytes,
    direcao === 'saida' ? 'saidas' : 'entradas',
  )
  if (arch) {
    if (ext === 'xml') {
      xmlPath = arch.relativePath
      xmlHash = arch.sha256
    } else {
      pdfPath = arch.relativePath
      pdfHash = arch.sha256
    }
  }

  // Fecha o par: XML recém-importado sem PDF ganha o DANFSe auxiliar.
  if (ext === 'xml' && !pdfPath) {
    try {
      const pdfBuf = await renderDanfsePdf({ chaveAcesso: chave ?? undefined, xml: texto })
      const saved = await arquivarDocumento(
        root,
        client.name,
        competencia,
        numero,
        'pdf',
        pdfBuf,
        direcao === 'saida' ? 'saidas' : 'entradas',
      )
      if (saved) {
        pdfPath = saved.relativePath
        pdfHash = saved.sha256
      }
    } catch {
      /* melhor esforço */
    }
  }

  const created = coletasRepo.upsert(db, {
    clientId: input.clientId,
    chaveAcesso: chave,
    numero,
    competencia,
    emitenteNome: existente?.emitenteNome ?? null,
    emitenteDocumento: existente?.emitenteDocumento ?? emitenteDocumentoXml,
    valorCentavos: existente?.valorCentavos ?? null,
    situacao,
    xmlRelativePath: xmlPath,
    pdfRelativePath: pdfPath,
    xmlSha256: xmlHash,
    pdfSha256: pdfHash,
    direcao,
    pdfOrigem: ext === 'xml' && pdfPath ? 'auxiliar' : null,
    origem: existente?.origem ?? 'import',
    tipoDocumento: ext === 'xml' ? ('nfse' as const) : null,
  })
  // Evento que chegou antes da nota/importação: reaplica agora (idempotente).
  reaplicarEventosDaNota(db, input.clientId, chave)
  deps.audit('nfse.coleta_imported', 'nfse_collected_note', created.id, {
    clientId: input.clientId,
    kind: ext,
    situacao,
    direcao,
    parCompleto: Boolean(xmlPath && pdfPath),
  })
  return coletasRepo.getById(db, created.id) ?? created
}
