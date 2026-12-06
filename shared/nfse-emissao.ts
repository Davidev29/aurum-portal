/**
 * Contratos fortemente tipados do fluxo de emissão NFS-e.
 *
 * Usados pelo renderer (formulário de emissão) e pelo IPC/main (schema Zod).
 * Nenhum campo é `any`: o que vem do perfil é explícito e o que é digitado
 * pelo operador é preservado quando o perfil é aplicado.
 */

export interface NfseObraDraft {
  cno: string
  cib?: string
  inscricaoImobiliaria: string
  cep: string
  logradouro: string
  numero: string
  complemento: string
  bairro: string
  cidade: string
  cMun: string
  uf: string
}

export type NfseOperationType = 'padrao' | 'obra' | 'evento' | 'exportacao'

/** Payload versionado do perfil de tributação (salvo em `payloadJson`). */
export interface NfseProfilePayload {
  cTribNac?: string | null
  cTribMun?: string | null
  nbs?: string | null
  cIndOp?: string | null
  cst?: string | null
  cClassTrib?: string | null
  aliquotaIss?: string | number | null
  simplesSistematica?: string | null
  retencoes?: {
    pisAliq?: string | number | null
    cofinsAliq?: string | number | null
    csllAliq?: string | number | null
    irrfAliq?: string | number | null
    inssAliq?: string | number | null
    issRetidoAliq?: string | number | null
    issRetidoPadrao?: boolean | null
  } | null
  descricaoPadrao?: string | null
  construcaoCivil?: {
    cno?: string | null
    inscricaoImobiliaria?: string | null
    endereco?: {
      cep?: string | null
      logradouro?: string | null
      numero?: string | null
      complemento?: string | null
      bairro?: string | null
      cidade?: string | null
      cMun?: string | null
      uf?: string | null
    } | null
  } | null
}

/** Campos de tributação que um perfil pode preencher na emissão. */
export type NfseProfileField =
  | 'cTribNac'
  | 'cTribMun'
  | 'nbs'
  | 'cIndOp'
  | 'cst'
  | 'cClassTrib'
  | 'aliquotaIss'
  | 'descricao'
  | 'pisAliq'
  | 'cofinsAliq'
  | 'csllAliq'
  | 'irrfAliq'
  | 'inssAliq'
  | 'issRetAliq'
  | 'obra'

export interface ApplyProfileOptions {
  /** Campos já editados manualmente pelo operador NÃO são sobrescritos. */
  touched?: ReadonlySet<NfseProfileField>
}

function asString(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const text = String(value)
  return text.length > 0 ? text : null
}

/** Remove tudo que não é dígito do código IBGE do município. */
export function normalizarCMun(value: string | null | undefined): string {
  return String(value ?? '').replace(/\D/g, '')
}

/**
 * Pré-requisito mínimo para habilitar/emitar NFS-e: cMun IBGE de 7 dígitos
 * (não `0000000`) e UF com duas letras. Única fonte da regra — usada pelo
 * cadastro (renderer), pelo IPC de habilitação (main) e pela emissão.
 */
export function isPrestadorFiscalCompleto(
  cMun: string | null | undefined,
  uf: string | null | undefined,
): boolean {
  const codigo = normalizarCMun(cMun)
  const sigla = String(uf ?? '')
    .trim()
    .toUpperCase()
  return /^\d{7}$/.test(codigo) && codigo !== '0000000' && /^[A-Z]{2}$/.test(sigla)
}

/**
 * Converte o payload versionado do perfil em atualizações tipadas para o draft
 * da emissão. Somente preenche campos não tocados pelo operador.
 */
export function profileToDraftUpdates(
  profile: NfseProfilePayload,
  options: ApplyProfileOptions = {},
): {
  fields: Partial<
    Record<
      | 'cTribNac'
      | 'cTribMun'
      | 'nbs'
      | 'cIndOp'
      | 'cst'
      | 'cClassTrib'
      | 'aliquotaIss'
      | 'descricao'
      | 'pisAliq'
      | 'cofinsAliq'
      | 'csllAliq'
      | 'irrfAliq'
      | 'inssAliq'
      | 'issRetAliq',
      string
    >
  >
  issRetido: boolean | null
  obra: NfseObraDraft | null
} {
  const touched = options.touched ?? new Set<NfseProfileField>()
  const fields: Record<string, string> = {}
  const put = (field: NfseProfileField, value: string | number | null | undefined) => {
    if (touched.has(field)) return
    const text = asString(value)
    if (text !== null) fields[field] = text
  }

  put('cTribNac', profile.cTribNac)
  put('cTribMun', profile.cTribMun)
  put('nbs', profile.nbs)
  put('cIndOp', profile.cIndOp)
  put('cst', profile.cst)
  put('cClassTrib', profile.cClassTrib)
  put('aliquotaIss', profile.aliquotaIss)
  put('descricao', profile.descricaoPadrao)
  put('pisAliq', profile.retencoes?.pisAliq)
  put('cofinsAliq', profile.retencoes?.cofinsAliq)
  put('csllAliq', profile.retencoes?.csllAliq)
  put('irrfAliq', profile.retencoes?.irrfAliq)
  put('inssAliq', profile.retencoes?.inssAliq)
  put('issRetAliq', profile.retencoes?.issRetidoAliq)

  const issRetido = touched.has('issRetAliq') ? null : Boolean(profile.retencoes?.issRetidoPadrao)

  let obra: NfseObraDraft | null = null
  if (!touched.has('obra') && profile.construcaoCivil) {
    const cc = profile.construcaoCivil
    const end = cc.endereco
    obra = {
      cno: asString(cc.cno) ?? '',
      inscricaoImobiliaria: asString(cc.inscricaoImobiliaria) ?? '',
      cep: asString(end?.cep) ?? '',
      logradouro: asString(end?.logradouro) ?? '',
      numero: asString(end?.numero) ?? '',
      complemento: asString(end?.complemento) ?? '',
      bairro: asString(end?.bairro) ?? '',
      cidade: asString(end?.cidade) ?? '',
      cMun: asString(end?.cMun) ?? '',
      uf: asString(end?.uf) ?? '',
    }
  }

  return { fields, issRetido, obra }
}

/** Erro normalizado do portal — usado pela central de rejeições. */
export interface NfseRejectionError {
  codigo: string
  mensagem: string
  campo: string | null
  detalhes?: Record<string, string | number | boolean | null>
}

export function normalizePortalError(raw: unknown): NfseRejectionError {
  if (typeof raw === 'string') {
    return { codigo: 'ERRO_PORTAL', mensagem: raw, campo: null }
  }
  const obj = (raw ?? {}) as Record<string, unknown>
  const codigo = String(obj.codigo ?? obj.code ?? obj.cStat ?? 'ERRO_PORTAL')
  const mensagem = String(obj.mensagem ?? obj.message ?? obj.xMotivo ?? 'Falha na emissão NFS-e')
  const campo = obj.campo ?? obj.field ?? null
  return {
    codigo,
    mensagem,
    campo: campo === null || campo === undefined ? null : String(campo),
    detalhes: (obj.detalhes ?? obj.details) as
      Record<string, string | number | boolean | null> | undefined,
  }
}

/** Payload fortemente tipado enviado ao IPC de emissão/prévia. */
export interface NfseEmissionPayload {
  idempotencyKey: string
  clientId: string
  profileId?: string | null
  tomador:
    | {
        tipo: 'identificado'
        documento: string
        nome: string
        email?: string | null
        telefone?: string | null
        cep: string
        logradouro: string
        numero: string
        complemento?: string | null
        bairro?: string | null
        municipio: string
        cMun: string
        uf: string
      }
    | { tipo: 'nao_identificado' }
    | {
        tipo: 'exterior'
        nome: string
        nifExterior: string
        paisISO2: string
        email?: string | null
      }
  competencia: string
  dhEmi: string
  serie: string
  servico: {
    cTribNac: string
    cTribMun?: string | null
    nbs: string
    xDesc: string
    cLocPrestacao?: string | null
  }
  valores: {
    vServ: number
    vDescIncond: number
    vDescCond: number
    deducao: number
    pAliq: number
    issRetido: boolean
    pisAliq?: number | null
    cofinsAliq?: number | null
    csllAliq?: number | null
    irrfAliq?: number | null
    inssAliq?: number | null
    issRetidoAliq?: number | null
    simplesSistematica: 'simples_das' | 'regime_regular' | 'hibrido' | 'imune_isenta'
    pIbs?: number | null
    pCbs?: number | null
  }
  ibsCbs: { cst: string; cClassTrib: string; cIndOp: string }
  obra?: {
    cno?: string | null
    cib?: string | null
    inscricaoImobiliaria?: string | null
    cep?: string | null
    logradouro?: string | null
    numero?: string | null
    complemento?: string | null
    bairro?: string | null
    cidade?: string | null
    cMun?: string | null
    uf?: string | null
  } | null
  observacao?: string | null
  certificateId?: string | null
  indDest?: 0 | 1 | '0' | '1'
  dest?: Record<string, unknown> | null
  interm?: Record<string, unknown> | null
  subst?: { chSubstda: string; cMotivo: string } | null
  cMotivoEmisTI?: string | null
  chNFSeRej?: string | null
  comExt?: Record<string, unknown> | null
  vAjusteBCIBSCBSComExt?: number | null
}
