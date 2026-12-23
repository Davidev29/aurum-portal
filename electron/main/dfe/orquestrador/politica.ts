import {
  estadoEhTerminal,
  transicoesDe,
  type CasoEstado,
  type Despacho,
  type EspecialistaId,
  type FatosDoCaso,
  type ReservaOrcamento,
} from './tipos'

/**
 * Política pura do orquestrador: fatos do caso entram, despacho sai.
 *
 * Nada aqui lê relógio, banco, rede ou ambiente. Todo prazo nasce de
 * `fatos.agoraMs` e a mesma entrada produz sempre a mesma decisão (I8):
 * determinismo é o que torna o replay do ledger uma prova.
 */

const HORA_MS = 60 * 60_000
const LIMITE_ERRO_CRONICO = 5
const PRAZO_CAPTCHA_MS = 24 * HORA_MS
const PRAZO_SEM_FONTE_MS = 24 * HORA_MS
const PRAZO_RECURSO_TERMINAL_MS = 7 * 24 * HORA_MS

/**
 * Status de fila que já são terminais para o recurso: não há chamada externa
 * nova a fazer e o caso não pode re-despachar a cada recheck curto.
 */
const FILA_CHAVE_TERMINAL = new Set(['nao_encontrado', 'cancelado'])
const COMPETENCIA_TERMINAL = new Set(['sem-dados', 'cancelado'])

/** ISO de `agoraMs + deltaMs` sem consultar o relógio do processo. */
function isoEm(agoraMs: number, deltaMs: number): string {
  return new Date(agoraMs + deltaMs).toISOString()
}

/**
 * Reservas de orçamento que cada especialista precisa antes de agir.
 *
 * A dimensão é sempre a real (CNPJ consultado, IP do portal, certificado,
 * empresa), nunca um contador agregado: assim duas lanes não disputam a mesma
 * cota com chaves diferentes. Chave desconhecida cai no valor conservador
 * (empresa ou `ip-desconhecido`) em vez de virar cota livre.
 */
export function reservasDoAgente(agente: EspecialistaId, fatos: FatosDoCaso): ReservaOrcamento[] {
  const empresa: ReservaOrcamento = {
    dimensao: 'empresa',
    chave: fatos.caso.companyId,
    n: 1,
  }
  const certificado: ReservaOrcamento[] = fatos.certificadoId
    ? [{ dimensao: 'certificado', chave: fatos.certificadoId, n: 1 }]
    : []
  // Sem CNPJ conhecido, a empresa é a chave conservadora da cota SEFAZ/SIGA.
  const chaveCnpj = fatos.cnpjConsulta ?? fatos.caso.companyId

  switch (agente) {
    case 'coleta-competencias':
    case 'oraculo-conciliacao':
      return [
        { dimensao: 'sefaz', chave: chaveCnpj, n: 1 },
        { dimensao: 'siga', chave: chaveCnpj, n: 1 },
        ...certificado,
        empresa,
      ]
    case 'aquisicao-xml':
      return [
        { dimensao: 'svrs', chave: fatos.ipPortal ?? 'ip-desconhecido', n: 1 },
        { dimensao: 'sefaz', chave: chaveCnpj, n: 1 },
        ...certificado,
        empresa,
      ]
    case 'sessao-siga':
    case 'reparador-sessao':
      return [{ dimensao: 'siga', chave: chaveCnpj, n: 1 }, ...certificado, empresa]
    case 'verificacao-status':
      return [{ dimensao: 'sefaz', chave: chaveCnpj, n: 1 }, ...certificado, empresa]
    default:
      return [empresa]
  }
}

function executar(agente: EspecialistaId, motivo: string, fatos: FatosDoCaso): Despacho {
  return { tipo: 'executar', agente, motivo, reservas: reservasDoAgente(agente, fatos) }
}

function estacionar(motivo: string, fatos: FatosDoCaso, prazoMs: number): Despacho {
  return { tipo: 'estacionar', motivo, recheckEm: isoEm(fatos.agoraMs, prazoMs) }
}

type FatoDocumento = 'completo' | 'cancelado' | 'nenhum'

/** Normaliza o status do documento (o acervo grava em caixa alta). */
function fatoDocumento(status: string | null | undefined): FatoDocumento {
  const normalizado = (status ?? '').trim().toUpperCase()
  if (normalizado === 'COMPLETO') return 'completo'
  if (normalizado === 'CANCELADO' || normalizado === 'DENEGADO') return 'cancelado'
  return 'nenhum'
}

/** Situação terminal do veredito fiscal (consSitNFe grava no feminino). */
function statusFiscalTerminal(situacao: string | null | undefined): boolean {
  const normalizado = (situacao ?? '').trim().toLowerCase()
  return normalizado === 'cancelada' || normalizado === 'denegada'
}

/**
 * Decide o próximo passo do caso. Determinística e na ordem de precedência:
 * terminal → fato fiscal → janela → captcha → sessão → erro crônico →
 * sem fonte → despacho por tipo.
 */
export function escolherDespacho(fatos: FatosDoCaso): Despacho {
  // 1. Caso terminal nunca despacha: o sistema não reabre (I13).
  if (estadoEhTerminal(fatos.caso.estado)) {
    return { tipo: 'resolver', motivo: 'estado-terminal' }
  }

  // 2. Fato fiscal terminal encerra a coleta. COMPLETO sem XML é a exceção:
  //    o documento existe, mas o arquivo ainda é devido. Quem fecha é o
  //    verificador (recomputa hash do disco); a política só o convoca.
  const documento = fatoDocumento(fatos.documento?.status)
  if (documento === 'cancelado' || statusFiscalTerminal(fatos.statusCheck?.situacao)) {
    return executar('verificador', 'status-terminal', fatos)
  }
  if (documento === 'completo') {
    if (!fatos.documento?.xmlPath) {
      return executar('aquisicao-xml', 'completo-sem-xml', fatos)
    }
    // O guardião de integridade roda UMA vez por documento completo; depois a
    // prova final é do verificador. Sem esse marcador o guardião se chamaria
    // para sempre (o documento não muda entre ativações).
    if (fatos.ultimaAcao?.agente === 'guardiao-integridade') {
      return executar('verificador', 'documento-completo', fatos)
    }
    return executar('guardiao-integridade', 'integridade-pendente', fatos)
  }

  // 3. Janela bloqueada: aguarda exatamente até o fim do bloqueio.
  const bloqueadoAte = fatos.janela.bloqueadoAte
  if (bloqueadoAte) {
    const bloqueadoMs = Date.parse(bloqueadoAte)
    if (Number.isFinite(bloqueadoMs) && bloqueadoMs > fatos.agoraMs) {
      return { tipo: 'aguardar', motivo: 'janela-bloqueada', proximoEm: bloqueadoAte }
    }
  }

  // 4. Captcha nunca é resolvido automaticamente: estaciona e recheca amanhã.
  if (fatos.ultimaFalha?.classe === 'CAPTCHA') {
    return estacionar('captcha', fatos, PRAZO_CAPTCHA_MS)
  }

  // 5. Sessão ou certificado quebrados pedem reparo, não nova coleta.
  if (fatos.ultimaFalha?.classe === 'SESSAO' || fatos.ultimaFalha?.classe === 'CERTIFICADO') {
    return executar(
      'reparador-sessao',
      fatos.ultimaFalha.classe === 'SESSAO' ? 'falha-sessao' : 'falha-certificado',
      fatos,
    )
  }

  // 6. Fila que estourou tentativas indica contrato com a fonte quebrado.
  if (
    (fatos.filaChave?.attempts ?? 0) >= LIMITE_ERRO_CRONICO ||
    (fatos.competencia?.attempts ?? 0) >= LIMITE_ERRO_CRONICO
  ) {
    return executar('reparador-contrato', 'erro-cronico', fatos)
  }

  // 6.1 Erro desconhecido com censo aberto: o censo registra e exige triagem
  //     antes de insistir no mesmo caminho.
  if (fatos.ultimaFalha?.classe === 'DESCONHECIDO' && fatos.censoAberto > 0) {
    return executar('censo-erros', 'censo-aberto', fatos)
  }

  // 7. Sem documento, fila ou status não há insumo para especialista algum:
  //    estaciona com prazo em vez de acordar um agente de mãos vazias. Esta
  //    guarda vem antes do despacho genérico para o ramo ser alcançável.
  if (!fatos.documento && !fatos.filaChave && !fatos.competencia && !fatos.statusCheck) {
    return estacionar('sem-fonte', fatos, PRAZO_SEM_FONTE_MS)
  }

  // 8. Status fiscal vencido de documento já conhecido: confirma a situação
  //    antes de insistir no XML. Quando o XML falta, a aquisição tem prioridade.
  if (fatos.caso.tipo === 'chave' && fatos.documento && fatos.statusCheck) {
    const proxima = fatos.statusCheck.proximaConsultaAt
    if (!proxima || Date.parse(proxima) <= fatos.agoraMs) {
      return executar('verificacao-status', 'status-vencido', fatos)
    }
  }

  // 9. Recurso de fila já terminal: nenhuma chamada externa nova é possível e
  //    reservar orçamento para re-despachar seria desperdício infinito. Um
  //    recheck longo mantém o caso vivo para quando o recurso for reaberto.
  if (fatos.filaChave && FILA_CHAVE_TERMINAL.has(fatos.filaChave.status)) {
    return estacionar(`fila-terminal:${fatos.filaChave.status}`, fatos, PRAZO_RECURSO_TERMINAL_MS)
  }
  if (fatos.competencia && COMPETENCIA_TERMINAL.has(fatos.competencia.status)) {
    return estacionar(
      `competencia-terminal:${fatos.competencia.status}`,
      fatos,
      PRAZO_RECURSO_TERMINAL_MS,
    )
  }

  // 10. Há fonte: competência lista chaves; chave adquire o XML.
  if (fatos.caso.tipo === 'competencia') {
    return executar('coleta-competencias', 'competencia-ativa', fatos)
  }
  return executar('aquisicao-xml', 'chave-ativa', fatos)
}

/**
 * Menor caminho de transições válidas entre dois estados (BFS com vizinhos em
 * ordem alfabética, portanto determinístico). `null` = inalcançável.
 *
 * A máquina de estados é a única fonte das arestas: quem caminha não inventa
 * transição, apenas aplica as que `podeTransitar` permite.
 */
export function caminhoDeTransicoes(de: CasoEstado, para: CasoEstado): CasoEstado[] | null {
  if (de === para) return []
  const visitados = new Set<CasoEstado>([de])
  const fila: CasoEstado[][] = [[de]]
  while (fila.length > 0) {
    const caminho = fila.shift()
    if (!caminho) break
    const atual = caminho[caminho.length - 1]
    if (atual === undefined) continue
    for (const vizinho of [...transicoesDe(atual)].sort()) {
      if (visitados.has(vizinho)) continue
      const novo = [...caminho, vizinho]
      if (vizinho === para) return novo.slice(1)
      visitados.add(vizinho)
      fila.push(novo)
    }
  }
  return null
}
