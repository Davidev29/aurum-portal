import { z } from 'zod'

/** Contrato único main/front. Competência sempre AAAA-MM. */
export const competenciaSchema = z
  .string()
  .regex(/^(19|20)\d{2}-(0[1-9]|1[0-2])$/, 'Competencia invalida (AAAA-MM)')

export const serieSchema = z.string().regex(/^\d{5}$/, 'Serie deve ter 5 digitos')

export const ambienteSchema = z.enum(['producao', 'homologacao'])

export const leiauteSchema = z.enum(['1.01'])

const docSchema = z.string().min(11).max(18)

export const tomadorSchema = z.discriminatedUnion('tipo', [
  z.object({
    tipo: z.literal('identificado'),
    documento: docSchema,
    nome: z.string().min(1).max(150),
    email: z.string().email().max(254).nullish(),
    telefone: z.string().max(20).nullish(),
    cep: z.string().regex(/^\d{8}$/, 'CEP com 8 digitos'),
    logradouro: z.string().min(1).max(120),
    numero: z.string().min(1).max(20),
    complemento: z.string().max(60).nullish(),
    bairro: z.string().max(80).nullish(),
    municipio: z.string().min(1).max(120),
    cMun: z.string().regex(/^\d{7}$/, 'cMun IBGE com 7 digitos'),
    uf: z.string().regex(/^[A-Z]{2}$/, 'UF com 2 letras'),
  }),
  z.object({
    tipo: z.literal('nao_identificado'),
    nome: z.string().max(150).nullish(),
  }),
  z.object({
    tipo: z.literal('exterior'),
    nome: z.string().min(1).max(150),
    nifExterior: z.string().min(1).max(40),
    paisISO2: z.string().regex(/^[A-Z]{2}$/, 'Pais ISO2'),
    email: z.string().email().max(254).nullish(),
  }),
])

export const servicoSchema = z.object({
  cTribNac: z.string().regex(/^\d{6}$/, 'cTribNac com 6 digitos'),
  cTribMun: z.string().max(20).nullish(),
  nbs: z.string().regex(/^\d{9}$/, 'NBS com 9 digitos'),
  xDesc: z.string().min(1).max(2000),
  cLocPrestacao: z
    .string()
    .regex(/^\d{7}$/, 'cLocPrestacao com 7 digitos')
    .optional(),
})

export const valoresSchema = z.object({
  vServ: z.number().positive('vServ deve ser maior que zero'),
  vDescIncond: z.number().min(0).default(0),
  vDescCond: z.number().min(0).default(0),
  deducao: z.number().min(0).default(0),
  pAliq: z.number().min(2).max(5, 'Aliquota ISS entre 2% e 5% (LC 116)'),
  issRetido: z.boolean().default(false),
  /** Retenções informativas (% sobre o bruto) — não vão ao DPS, compõem o líquido. */
  pisAliq: z.number().min(0).max(100).nullish(),
  cofinsAliq: z.number().min(0).max(100).nullish(),
  csllAliq: z.number().min(0).max(100).nullish(),
  irrfAliq: z.number().min(0).max(100).nullish(),
  inssAliq: z.number().min(0).max(100).nullish(),
  issRetidoAliq: z.number().min(0).max(5).nullish(),
  /** Sistemática IBS/CBS do Simples (quando prestador é optante). */
  simplesSistematica: z
    .enum(['simples_das', 'regime_regular', 'hibrido', 'imune_isenta'])
    .nullish(),
  /** Alíquotas de simulação do IBS/CBS (destaque informativo na prévia). */
  pIbs: z.number().min(0).max(100).nullish(),
  pCbs: z.number().min(0).max(100).nullish(),
})

export const ibsCbsSchema = z.object({
  cst: z.string().regex(/^\d{3}$/, 'CST com 3 digitos'),
  cClassTrib: z.string().regex(/^\d{6}$/, 'cClassTrib com 6 digitos'),
  cIndOp: z.string().regex(/^\d{6}$/, 'cIndOp com 6 digitos'),
})

export const obraSchema = z.object({
  cno: z.string().min(1).max(20),
  cib: z.string().max(30).nullish(),
  inscricaoImobiliaria: z.string().max(30).nullish(),
  cep: z.string().regex(/^\d{8}$/),
  logradouro: z.string().min(1),
  numero: z.string().min(1),
  bairro: z.string().nullish(),
  cidade: z.string().min(1),
  cMun: z.string().regex(/^\d{7}$/),
  uf: z.string().regex(/^[A-Z]{2}$/),
})

export const emitirSchema = z.object({
  idempotencyKey: z.string().uuid('idempotencyKey deve ser UUID por intencao'),
  clientId: z.string().min(1),
  profileId: z.string().min(1).optional(),
  tomador: tomadorSchema,
  competencia: competenciaSchema,
  dhEmi: z.string().min(20, 'dhEmi ISO-8601 com timezone'),
  serie: serieSchema,
  ambiente: ambienteSchema.optional().default('homologacao'),
  leiaute: leiauteSchema.default('1.01'),
  servico: servicoSchema,
  valores: valoresSchema,
  ibsCbs: ibsCbsSchema,
  obra: obraSchema.nullish(),
  observacao: z.string().max(2000).nullish(),
  indDest: z
    .union([z.literal('0'), z.literal('1'), z.literal(0), z.literal(1)])
    .optional()
    .default(0),
  dest: z.record(z.string(), z.unknown()).nullish(),
  interm: z.record(z.string(), z.unknown()).nullish(),
  subst: z
    .object({ chSubstda: z.string().min(44).max(44), cMotivo: z.string().min(2).max(2) })
    .nullish(),
  cMotivoEmisTI: z.string().max(1).nullish(),
  chNFSeRej: z.string().max(44).nullish(),
  comExt: z.record(z.string(), z.unknown()).nullish(),
  vAjusteBCIBSCBSComExt: z.number().nullish(),
  certificateId: z.string().min(1).optional(),
  replacesNoteId: z.string().min(1).optional(),
})

export type EmitirInput = z.infer<typeof emitirSchema>

export const previewSchema = emitirSchema.omit({ idempotencyKey: true }).extend({
  idempotencyKey: z.string().uuid().nullish(),
})

export const reemitirSchema = z.object({
  noteId: z.string().min(1),
  motivo: z.enum([
    'erro_emissao',
    'servico_nao_prestado',
    'valor_incorreto',
    'tomador_incorreto',
    'outro',
  ]),
  xMotivo: z.string().min(4).max(500),
  /** Opcional: propaga ambiente/certificado (compat). Sem eles, mantém comportamento legado. */
  ambiente: ambienteSchema.optional(),
  certificateId: z.string().min(1).optional(),
})

export const cancelarSchema = z.object({
  chaveAcesso: z.string().min(20),
  motivo: z.string().min(4).max(500),
})
