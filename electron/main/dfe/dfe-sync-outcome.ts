/**
 * Classificação determinística de desfechos de coleta DF-e.
 *
 * Hoje o mesmo texto (`656 consumo indevido`, `backoff`, `erro`) é usado para
 * situações muito diferentes: pulo local intencional, rejeição real da SEFAZ,
 * certificado ausente e falha de transporte. Isso impede que o Worker trate
 * cada CNPJ de forma individual e que o operador entenda o que aconteceu.
 *
 * Este módulo é puro (sem DB, sem rede, sem I/O) para poder ser usado pelo
 * Worker, pelo sync em lote, pelos handlers e pelos testes.
 */

/** Código curto e estável do desfecho — seguro para logs e para a UI. */
export type DfeSefazOutcomeCode =
  | 'sucesso'
  | 'sem-documentos'
  | 'sem-saidas-no-periodo'
  | 'lote-pendente'
  | 'cooldown-local'
  | 'backoff-local'
  | 'orcamento-sessao'
  | 'consumo-indevido-656'
  | 'sem-certificado'
  | 'concorrencia'
  | 'rejeicao-sefaz'
  | 'erro-transporte'
  | 'erro-protocolo'
  | 'erro-infraestrutura'
  | 'quarentena'
  | 'erro-desconhecido'

export type DfeSefazOutcomeSeverity = 'info' | 'atencao' | 'erro'

/** Quando o CNPJ pode voltar a ser consultado. */
export type DfeSefazRetry = 'nao' | 'imediatamente' | 'proxima-janela' | 'intervencao'

export interface DfeSefazOutcome {
  code: DfeSefazOutcomeCode
  severity: DfeSefazOutcomeSeverity
  /** Mensagem pronta para o operador, em pt-BR, sem dados sensíveis. */
  message: string
  /** Ação recomendada — o que o sistema ou o escritório deve fazer. */
  action: string
  retry: DfeSefazRetry
  /** cStat informado pela SEFAZ, quando houver. */
  cStat: string | null
}

export interface ClassifySefazOutcomeInput {
  cStat?: string | null
  erro?: string | null
  qtdDocumentos?: number
  hasMoreBatches?: boolean
  quarentena?: number
  qtdEntradas?: number
  qtdSaidas?: number
  /** true quando o pulo foi decidido antes de chamar a SEFAZ (cooldown/backoff locais). */
  puloLocal?: boolean
  /** Pulo por teto de consultas da sessão — não é cooldown do CNPJ. */
  orcamentoSessao?: boolean
  /** true quando não havia certificado válido para o CNPJ consultado. */
  semCertificado?: boolean
}

function normalize(value: string | null | undefined): string {
  return (value ?? '').trim()
}

/**
 * Classifica um desfecho de coleta sem inventar sucesso e sem converter pulo
 * local em erro da SEFAZ. A ordem importa: erros locais primeiro, depois
 * cStats de rejeição, por fim contabilidade.
 */
export function classifySefazOutcome(input: ClassifySefazOutcomeInput): DfeSefazOutcome {
  const cStat = normalize(input.cStat) || null
  const erro = normalize(input.erro)
  const lower = erro.toLocaleLowerCase('pt-BR')
  const documentos = input.qtdDocumentos ?? 0
  const quarentena = input.quarentena ?? 0

  const outcome = (
    code: DfeSefazOutcomeCode,
    severity: DfeSefazOutcomeSeverity,
    message: string,
    action: string,
    retry: DfeSefazRetry,
  ): DfeSefazOutcome => ({ code, severity, message, action, retry, cStat })

  if (input.semCertificado || lower.startsWith('no_certificate')) {
    return outcome(
      'sem-certificado',
      'erro',
      'Não há certificado digital válido para este CNPJ.',
      'Vincule um e-CNPJ ativo ao cliente no cofre e refaça a consulta.',
      'intervencao',
    )
  }

  if (input.orcamentoSessao || lower.startsWith('session-limit')) {
    return outcome(
      'orcamento-sessao',
      'atencao',
      'Consulta adiada: o teto de consultas desta sessão foi atingido.',
      'O CNPJ não foi consultado; a coleta retoma na próxima ronda sem perder o cursor.',
      'proxima-janela',
    )
  }

  if (lower.includes('sync already running')) {
    return outcome(
      'concorrencia',
      'atencao',
      'Já existe uma consulta em andamento para este CNPJ.',
      'Aguardar a consulta atual terminar; o resultado será reaproveitado.',
      'proxima-janela',
    )
  }

  if (lower.startsWith('throttled: backoff') || lower === 'backoff') {
    return outcome(
      'backoff-local',
      'atencao',
      'Consulta adiada: o CNPJ está em backoff após rejeição anterior da SEFAZ.',
      'Aguardar o fim do backoff; a retomada é automática.',
      'proxima-janela',
    )
  }

  if (lower.startsWith('throttled: cooldown') || input.puloLocal) {
    return outcome(
      'cooldown-local',
      'info',
      'Consulta adiada pelo intervalo mínimo entre consultas ao mesmo CNPJ.',
      'Nenhuma ação: a próxima janela já está agendada.',
      'proxima-janela',
    )
  }

  if (cStat === '656' || lower.includes('656')) {
    // O xMotivo discrimina as regras da NT 2014.002. A ação correta muda:
    // zerar NSU quando o problema é sequência agrava o bloqueio.
    let acao =
      'Suspender novas consultas deste CNPJ até expirar o backoff; não reenviar manualmente.'
    if (/20 consultas|limite de consultas|consultas por hora/.test(lower)) {
      acao =
        'Excedeu o limite de 20 consultas/hora deste CNPJ: suspender inclusive consultas por chave até o backoff expirar.'
    } else if (/ultnsu|fora de sequ|sequ.ncia/.test(lower)) {
      acao =
        'NSU enviado fora de sequência: retomar exatamente do último NSU salvo; não zerar o cursor nem reenviar manualmente.'
    } else if (/1 hora|intervalo m.nimo|antes de 1 hora/.test(lower)) {
      acao =
        'Consulta repetida dentro de 1 hora: aguardar a janela; o worker retoma automaticamente.'
    }
    return outcome(
      'consumo-indevido-656',
      'erro',
      'A SEFAZ rejeitou a consulta por consumo indevido (cStat 656).',
      acao,
      'proxima-janela',
    )
  }

  if (cStat === '215' || cStat === '225' || lower.includes('schema')) {
    return outcome(
      'erro-protocolo',
      'erro',
      `A SEFAZ rejeitou o envelope da consulta (cStat ${cStat ?? 'sem-código'}).`,
      'Verificar cUFAutor, tpAmb e o schema do XML enviado antes de repetir.',
      'intervencao',
    )
  }

  if (lower.includes('tls') || lower.includes('certificate') || lower.includes('ssl')) {
    return outcome(
      'erro-transporte',
      'erro',
      'Falha de TLS/mTLS ao abrir a conexão com a SEFAZ.',
      'Conferir validade e cadeia do certificado; a consulta será retentada na próxima janela.',
      'proxima-janela',
    )
  }

  if (lower.includes('failed_docs') || lower.includes('infra') || lower.includes('disk')) {
    return outcome(
      'erro-infraestrutura',
      'erro',
      'A SEFAZ respondeu, mas falhou o armazenamento local dos documentos.',
      'Verificar disco e cofre; os NSUs não avançaram e a coleta será retomada.',
      'imediatamente',
    )
  }

  if (erro) {
    return outcome(
      'erro-desconhecido',
      'erro',
      'A consulta falhou por um motivo não classificado.',
      'Consultar o log detalhado do Worker (dfe.worker.sync_errors) antes de repetir.',
      'proxima-janela',
    )
  }

  if (quarentena > 0 && documentos === 0) {
    return outcome(
      'quarentena',
      'atencao',
      'Os documentos recebidos foram isolados em quarentena por não pertencer ao CNPJ consultado.',
      'Nenhum NSU perdido: revisar a quarentena apenas se o documento pertencer à empresa.',
      'nao',
    )
  }

  if (
    documentos > 0 &&
    !input.hasMoreBatches &&
    (input.qtdEntradas ?? 0) > 0 &&
    (input.qtdSaidas ?? 0) === 0
  ) {
    return outcome(
      'sem-saidas-no-periodo',
      'info',
      `Nenhuma nota de saída localizada via distribuição (${input.qtdEntradas} entrada(s)).`,
      'Esperado: a distribuição nacional não entrega a NF-e ao emitente (NT 2014.002). Para compor as SAÍDAS, colete os XMLs emitidos no portal SEFAZ/DT-e ou importe os arquivos na Central DF-e (Notas emitidas).',
      'nao',
    )
  }

  if (input.hasMoreBatches) {
    return outcome(
      'lote-pendente',
      'atencao',
      'A SEFAZ ainda tem lotes pendentes para este CNPJ.',
      'Continuar drenando na próxima ronda pelo último NSU salvo.',
      'imediatamente',
    )
  }

  if (documentos === 0) {
    return outcome(
      'sem-documentos',
      'info',
      cStat === '137'
        ? 'A SEFAZ não tem documentos pendentes para este CNPJ.'
        : 'Nenhum documento novo foi localizado nesta consulta.',
      'Nenhuma ação: a ausência de documento é resultado válido da SEFAZ.',
      'nao',
    )
  }

  return outcome(
    'sucesso',
    'info',
    'Documentos coletados com sucesso nesta consulta.',
    'Nenhuma ação.',
    'nao',
  )
}

/** Prefixo estável usado na trilha (`dfe_sync_logs.erro`) para rastrear o desfecho. */
export function outcomeLogPrefix(outcome: DfeSefazOutcome): string {
  return `[${outcome.code}]`
}

/**
 * Texto curto para o log/resumo da ronda, identificando empresa e CNPJ
 * individualmente e nunca misturando pulos locais com erros reais.
 */
export function formatOutcomeLog(args: {
  companyId: string
  cnpj: string
  servico?: string
  outcome: DfeSefazOutcome
  detalhe?: string
}): string {
  const { companyId, cnpj, servico = 'nfe', outcome, detalhe } = args
  const suffix = detalhe ? `: ${detalhe.slice(0, 180)}` : ''
  return `${outcomeLogPrefix(outcome)} ${companyId}/${cnpj}/${servico}: ${outcome.message}${suffix}`
}
