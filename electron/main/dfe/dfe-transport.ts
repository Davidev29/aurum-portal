import { eq } from 'drizzle-orm'
import { createMtlsFetch } from '../nfse/infrastructure/mtls-transport'
import {
  getCertificateRow,
  listCertificates,
  listCertificatesForClient,
} from '../db/repositories/certificates'
import type { Certificate } from '../../../shared/types'
import type { VaultService } from '../vault/service'
import type { AppDatabase } from '../db/database'
import { clients } from '../db/schema'
import { getSettings } from '../db/seed'
import { exportPfxFromWindowsStore } from '../certificates/windows-store'
import { isValidCNPJ } from '../../../shared/validation'

export interface DfeTransport {
  fetchImpl: typeof fetch
  certificateId: string
  /** CNPJ de 14 dígitos CONSULTADO na DistDFe (o da empresa coletada). */
  cnpj: string
  /** CNPJ do titular do certificado, quando difere do consultado (procurador). */
  holderCnpj?: string
  /** Transporte montado com o certificado da contabilidade (empresa responsável). */
  viaOffice?: boolean
  /**
   * Material PFX retido para assinatura XMLDSig de eventos (ciência).
   * Fica apenas em memória durante a sessão/sync — nunca logado ou persistido.
   */
  pfx?: Buffer
  passphrase?: string
}

function asVaultService(vault: unknown): VaultService | null {
  if (!vault || typeof vault !== 'object') return null
  const candidate = vault as Partial<VaultService>
  if (typeof candidate.openPfx !== 'function') return null
  if (typeof candidate.openPfxPassword !== 'function') return null
  return candidate as VaultService
}

export function onlyDfeDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '')
}

/** Extrai um CNPJ válido (14 dígitos, DV conferido) de um subject DN, se houver. */
export function cnpjFromSubjectDn(subjectDn: string | null | undefined): string | null {
  if (!subjectDn) return null
  // ICP-Brasil padrão: o CNPJ do titular fica em CN=<NOME>:<CNPJ> (14 dígitos).
  // NUNCA retornar o CNPJ da Autoridade Certificadora em OU=<14 dígitos> (ex.:
  // OU=44176499000168 da AC Solução Digital Múltipla) como se fosse o titular!
  const cnMatch = subjectDn.match(/(?:^|,\s*)CN=([^,]+)/i)
  if (cnMatch?.[1]) {
    const cnNormalized = cnMatch[1].replace(/[./-]/g, '')
    const cnCnpjs = cnNormalized.match(/\d{14}/g) ?? []
    for (const m of cnCnpjs) {
      if (isValidCNPJ(m)) return m
    }
    return null
  }
  const withoutOu = subjectDn.replace(/(?:^|,\s*)OU=[^,]*/gi, '')
  const normalized = withoutOu.replace(/[./-]/g, '')
  const matches = normalized.match(/\d{14}/g) ?? []
  for (const m of matches) {
    if (isValidCNPJ(m)) return m
  }
  return null
}

/**
 * CNPJ titular do certificado:
 * 1) Em certificados ICP-Brasil PJ cujo CN contém `<CPF>:<CNPJ>` (MEI/Empresário
 *    Individual, ex.: `CN=MARGARETH ROSE 01420864360:19630727000180`), o campo
 *    `document` pode ter capturado o CPF de 11 dígitos antes do CNPJ de 14 dígitos.
 *    Por isso, sempre priorizamos um CNPJ válido de 14 dígitos no CN ou no document.
 * 2) Nunca retornar um CPF (11 dígitos) como CNPJ de consulta DF-e.
 */
export function certificateCnpjOf(cert: {
  document?: string | null
  subjectDn?: string | null
}): string {
  const fromDoc = onlyDfeDigits(cert.document)
  if (fromDoc.length === 14 && isValidCNPJ(fromDoc)) return fromDoc
  const fromSubject = cnpjFromSubjectDn(cert.subjectDn)
  if (fromSubject && fromSubject.length === 14) return fromSubject
  return fromDoc.length === 14 ? fromDoc : ''
}

function isUsableCertificate(cert: Certificate | undefined | null, nowMs: number): boolean {
  if (!cert?.id) return false
  if (cert.status === 'expired') return false
  if (cert.validTo) {
    const expMs = Date.parse(cert.validTo)
    if (Number.isFinite(expMs) && expMs <= nowMs) return false
  }
  if (cert.validFrom) {
    const startMs = Date.parse(cert.validFrom)
    if (Number.isFinite(startMs) && startMs > nowMs) return false
  }
  return true
}

/** Preferir o certificado mais novo (validTo decrescente) — o repo ordena crescente. */
function byNewest(certA: Certificate, certB: Certificate): number {
  const a = certA.validTo ? Date.parse(certA.validTo) : 0
  const b = certB.validTo ? Date.parse(certB.validTo) : 0
  return b - a
}

/**
 * Candidatos de certificado para uma empresa:
 * - certificados VINCULADOS (`certificate_clients` / vínculo legado) do próprio
 *   CNPJ ou de matriz/filial (mesma raiz-8) — o vínculo explícito é a
 *   autorização para compartilhar matriz/filial;
 * - e-CNPJs do cofre NÃO vinculados apenas com o **mesmo CNPJ de 14 dígitos**.
 * Raiz-8 sem vínculo explícito não autoriza nada: matriz e filial compartilham
 * os 8 primeiros dígitos e isso associava o certificado de outra empresa à
 * consulta. Deduplicados por id, sem descartar certificados diferentes da
 * mesma empresa.
 */
export function listDfeCertificateCandidates(
  db: AppDatabase,
  companyId: string,
  nowMs: number = Date.now(),
): Certificate[] {
  let clientCnpj = ''
  try {
    const clientRow = db.select().from(clients).where(eq(clients.id, companyId)).get()
    clientCnpj = onlyDfeDigits(clientRow?.document)
  } catch {
    clientCnpj = ''
  }

  let certs: Certificate[] = []
  try {
    certs = (listCertificatesForClient(db, companyId) ?? []).filter((c) =>
      isUsableCertificate(c, nowMs),
    )
  } catch {
    certs = []
  }

  // Certificado vinculado de OUTRA raiz de CNPJ não pode ser usado nesta empresa:
  // gerava consulta rejeitada (cStat 472) e notas arquivadas no cliente errado.
  // Aceita: mesmo CNPJ (14d), mesma raiz de 8 dígitos (matriz/filial com vínculo
  // explícito), ou e-CNPJ cujo titular no CN tem 14 dígitos válidos quando o
  // cliente foi cadastrado com o CPF do empresário/MEI (11d).
  certs = certs.filter((c) => {
    const certCnpj = certificateCnpjOf(c)
    if (certCnpj.length !== 14) return false
    if (clientCnpj.length === 14) {
      return certCnpj === clientCnpj || certCnpj.slice(0, 8) === clientCnpj.slice(0, 8)
    }
    return true
  })

  try {
    const cnpjDigits = clientCnpj
    if (cnpjDigits.length === 14) {
      const seenIds = new Set(certs.map((c) => c.id))
      const allCerts = listCertificates(db, { status: 'all' }) ?? []
      for (const cert of allCerts) {
        if (seenIds.has(cert.id) || !isUsableCertificate(cert, nowMs)) continue
        const certCnpj = certificateCnpjOf(cert)
        // Sem vínculo explícito, só o CNPJ exato: raiz-8 compartilhada não basta.
        if (certCnpj.length === 14 && certCnpj === cnpjDigits) {
          certs.push(cert)
          seenIds.add(cert.id)
        }
      }
    }
  } catch {
    // continua com os certificados diretamente vinculados
  }
  return certs.sort(byNewest)
}

/**
 * Candidatos realmente VINCULADOS ao cliente. Abrir sessão exige vínculo
 * cliente↔certificado (o SessionManager rejeita com FORBIDDEN), então o worker
 * e as ações manuais nunca podem escolher um e-CNPJ só por coincidência de CNPJ
 * no cofre.
 */
export function listDfeLinkedCertificateCandidates(
  db: AppDatabase,
  companyId: string,
  nowMs: number = Date.now(),
): Certificate[] {
  const linked = new Set<string>()
  try {
    for (const cert of listCertificatesForClient(db, companyId) ?? []) linked.add(cert.id)
  } catch {
    return []
  }
  return listDfeCertificateCandidates(db, companyId, nowMs).filter((cert) => linked.has(cert.id))
}

/**
 * Certificado DETERMINÍSTICO para uma operação no CNPJ-alvo (âncora).
 *
 * A sessão autentica como o titular do certificado; se ela abre com um
 * certificado de outro estabelecimento (matriz/filial, certificado renovado de
 * outro CNPJ), a seleção de contribuintes lista unidades que não são as da rota
 * e o veredito "não é contribuinte" cai sobre a empresa errada.
 *
 * Regra: o CNPJ do certificado precisa ser EXATAMENTE o CNPJ-alvo. Sem
 * correspondência exata, falha fechado (null → `certificado-ausente`,
 * classe CERTIFICADO, retomável) em vez de usar "o primeiro que expira por
 * último". O mesmo certificado é usado na sessão e na rota.
 */
export function escolherCertificadoDfe(
  db: AppDatabase,
  companyId: string,
  cnpjAlvo: string | null | undefined,
  nowMs: number = Date.now(),
): Certificate | null {
  const candidatos = listDfeLinkedCertificateCandidates(db, companyId, nowMs)
  const alvo = onlyDfeDigits(cnpjAlvo)
  if (alvo.length !== 14) return candidatos[0] ?? null
  return candidatos.find((cert) => certificateCnpjOf(cert) === alvo) ?? null
}

/**
 * CNPJ-âncora ÚNICO da empresa para cobertura/coleta: o do certificado
 * vinculado (o portal autentica por ele), senão o CNPJ de 14 dígitos do
 * cadastro. Evita linhas de cobertura duplicadas por âncoras divergentes entre
 * worker e ação manual.
 */
export function resolveDfeAnchorCnpj(
  db: AppDatabase,
  companyId: string,
  document?: string | null,
  nowMs: number = Date.now(),
): string {
  const docDigits = onlyDfeDigits(document)
  const certs = listDfeLinkedCertificateCandidates(db, companyId, nowMs)
  if (docDigits.length === 14) {
    const exato = certs.find((cert) => certificateCnpjOf(cert) === docDigits)
    if (exato) return docDigits
  }
  const doCertificado = certificateCnpjOf(certs[0] ?? {})
  if (doCertificado) return doCertificado
  return docDigits.length === 14 ? docDigits : ''
}

/**
 * Resolve TODOS os transportes mTLS utilizáveis de uma empresa — um por
 * certificado e-CNPJ válido — preservando o CNPJ do titular de cada certificado.
 * A resolução de apenas um certificado era a causa de "apenas um cliente ser
 * consultado" quando existem matriz/filial ou vários e-CNPJ no cofre.
 */
export function resolveDfeTransports(
  db: AppDatabase,
  vault: unknown,
  companyId: string,
  nowMs: number = Date.now(),
): DfeTransport[] {
  const v = asVaultService(vault)
  if (!v) return []

  const transports: DfeTransport[] = []
  const seenCertificateIds = new Set<string>()
  const seenCnpjs = new Set<string>()

  for (const c of listDfeCertificateCandidates(db, companyId, nowMs)) {
    if (!c?.id || seenCertificateIds.has(c.id)) continue
    let row
    try {
      row = getCertificateRow(db, c.id)
    } catch {
      continue
    }
    if (!row?.pfxEnc || !row?.pfxPasswordEnc) continue
    let pfx: Buffer | undefined
    let passphrase: string | undefined
    try {
      pfx = v.openPfx(row.id, row.pfxEnc)
      passphrase = v.openPfxPassword(row.id, row.pfxPasswordEnc)
    } catch {
      try {
        pfx?.fill(0)
      } catch {
        /* best-effort */
      }
      continue
    }
    if (!pfx || pfx.length === 0 || !passphrase) {
      try {
        pfx?.fill(0)
      } catch {
        /* best-effort */
      }
      continue
    }
    let fetchImpl: typeof fetch
    try {
      fetchImpl = createMtlsFetch({ pfx, passphrase })
    } catch {
      try {
        pfx.fill(0)
      } catch {
        /* best-effort */
      }
      continue
    }

    // O CNPJ consultado na SEFAZ é o do titular do certificado (pode ser filial).
    const certCnpj = certificateCnpjOf(c) || certificateCnpjOf(row)
    if (certCnpj.length !== 14 || seenCnpjs.has(certCnpj)) continue
    seenCnpjs.add(certCnpj)
    seenCertificateIds.add(c.id)
    transports.push({ fetchImpl, certificateId: row.id, cnpj: certCnpj, pfx, passphrase })
  }

  return transports
}

/** Compatibilidade: primeiro transporte válido (mantém assinatura antiga). */
export function resolveDfeTransport(
  db: AppDatabase,
  vault: unknown,
  companyId: string,
  nowMs?: number,
): DfeTransport | undefined {
  return resolveDfeTransports(db, vault, companyId, nowMs)[0]
}

// Cache de `fetch` mTLS por certificado: montar um Agent por ronda repetia o
// trabalho de CA/PFX para o mesmo certificado. A entrada expira por TTL e é
// apenas descartada (sem `fill(0)`): um Agent ainda referenciado por uma
// consulta em voo continua válido. O buffer dado ao Agent é uma CÓPIA própria
// do material exportado — assim o cache/expiração da loja do Windows nunca
// zera material em uso, e vice-versa.
interface CachedDfeFetch {
  fetchImpl: typeof fetch
  expiresAt: number
}

const DFE_FETCH_CACHE_TTL_MS = 10 * 60 * 1000
const dfeFetchCache = new Map<string, CachedDfeFetch>()

function cachedMtlsFetch(key: string, pfx: Buffer, passphrase: string): typeof fetch {
  const hit = dfeFetchCache.get(key)
  if (hit && hit.expiresAt > Date.now()) return hit.fetchImpl
  const fetchImpl = createMtlsFetch({ pfx: Buffer.from(pfx), passphrase })
  dfeFetchCache.set(key, { fetchImpl, expiresAt: Date.now() + DFE_FETCH_CACHE_TTL_MS })
  return fetchImpl
}

export interface ResolveDfeTransportsAsyncOptions {
  /** Injetável em testes; default exporta da loja do Windows via PowerShell. */
  exportWindowsPfx?: (thumbprintSha1: string) => Promise<{ pfx: Buffer; password: string }>
}

/**
 * Resolve TODOS os transportes de uma empresa incluindo certificados instalados
 * na loja do Windows SEM material PFX no cofre (caso real: 36 de 37 e-CNPJs).
 * Para esses, exporta o PFX transitoriamente via PowerShell (senha temporária,
 * arquivo apagado após a leitura) e monta o fetch mTLS. Um certificado que
 * falha (chave não-exportável, erro de PowerShell) é isolado e o próximo é tentado.
 */
export async function resolveDfeTransportsAsync(
  db: AppDatabase,
  vault: unknown,
  companyId: string,
  nowMs: number = Date.now(),
  options?: ResolveDfeTransportsAsyncOptions,
): Promise<DfeTransport[]> {
  // Exportação simples (rápida e suficiente para a Distribuição DF-e);
  // BuildChain tornava cada exportação lenta (construção de cadeia com rede).
  const v = asVaultService(vault)
  const transports: DfeTransport[] = []
  const seenCertificateIds = new Set<string>()
  const seenCnpjs = new Set<string>()

  // Procurador: certificado da contabilidade (empresa responsável pelo
  // sistema, Configurações → Escritório). Entra DEPOIS dos próprios/vinculados
  // da empresa: quem tem certificado continua usando o dele; sem o dele, a
  // consulta sai com o certificado da contabilidade, mas consultando o CNPJ
  // do cliente (a SEFAZ autoriza pelo vínculo de procuração na distribuição).
  const candidates = listDfeCertificateCandidates(db, companyId, nowMs)
  const officeIds = new Set<string>()
  let clientCnpj = ''
  try {
    const company = db.select().from(clients).where(eq(clients.id, companyId)).get()
    clientCnpj = onlyDfeDigits(company?.document)
    const officeCertificateId = getSettings(db).officeCertificateId
    if (officeCertificateId && !candidates.some((cert) => cert.id === officeCertificateId)) {
      const office = listCertificates(db, {}).find((cert) => cert.id === officeCertificateId)
      if (office && isUsableCertificate(office, nowMs)) {
        candidates.push(office)
        officeIds.add(office.id)
      }
    }
  } catch {
    // Settings/certificados ilegíveis: segue só com os candidatos da empresa.
  }

  for (const c of candidates) {
    if (!c?.id || seenCertificateIds.has(c.id)) continue
    let row
    try {
      row = getCertificateRow(db, c.id)
    } catch {
      continue
    }
    if (!row) continue
    const certCnpj = certificateCnpjOf(c) || certificateCnpjOf(row)
    if (certCnpj.length !== 14 || seenCnpjs.has(certCnpj)) continue

    // Caminho A: PFX no cofre (fluxo síncrono existente).
    if (v && row.pfxEnc && row.pfxPasswordEnc) {
      let pfx: Buffer | undefined
      try {
        pfx = v.openPfx(row.id, row.pfxEnc)
        const passphrase = v.openPfxPassword(row.id, row.pfxPasswordEnc)
        if (pfx && pfx.length > 0 && passphrase) {
          const fetchImpl = createMtlsFetch({ pfx, passphrase })
          seenCnpjs.add(certCnpj)
          seenCertificateIds.add(c.id)
          const viaOffice = officeIds.has(c.id)
          transports.push({
            fetchImpl,
            certificateId: row.id,
            cnpj: viaOffice && clientCnpj.length === 14 ? clientCnpj : certCnpj,
            holderCnpj: certCnpj,
            viaOffice: viaOffice || undefined,
            pfx,
            passphrase,
          })
          continue
        }
      } catch {
        try {
          pfx?.fill(0)
        } catch {
          /* best-effort */
        }
        // cai para o caminho B (loja do Windows) se houver thumbprint
      }
    }

    // Caminho B: certificado instalado na loja do Windows (sem PFX no cofre).
    const thumbprint = (row.thumbprintSha1 ?? '').trim()
    if (thumbprint) {
      try {
        // Exportação cacheada por certificado+validade na loja do Windows:
        // rondas sucessivas reutilizam o material por alguns minutos em vez
        // de redisparar `powershell.exe` por certificado a cada ronda.
        const exported = options?.exportWindowsPfx
          ? await options.exportWindowsPfx(thumbprint)
          : await exportPfxFromWindowsStore(thumbprint, {
              cacheKey: `${row.id}|${certCnpj}|${row.validTo ?? ''}`,
            })
        if (!exported?.pfx?.length || !exported.password) continue
        const fetchImpl = cachedMtlsFetch(
          `${thumbprint}|${certCnpj}|${row.validTo ?? ''}`,
          exported.pfx,
          exported.password,
        )
        seenCnpjs.add(certCnpj)
        seenCertificateIds.add(c.id)
        const viaOffice = officeIds.has(c.id)
        transports.push({
          fetchImpl,
          certificateId: row.id,
          cnpj: viaOffice && clientCnpj.length === 14 ? clientCnpj : certCnpj,
          holderCnpj: certCnpj,
          viaOffice: viaOffice || undefined,
          // Cópia própria: o buffer do cache pode ser zerado na expiração sem
          // afetar o material retido para assinatura XMLDSig desta ronda.
          pfx: Buffer.from(exported.pfx),
          passphrase: exported.password,
        })
      } catch {
        // chave não-exportável / PowerShell indisponível: isola e segue
        continue
      }
    }
  }
  return transports
}
