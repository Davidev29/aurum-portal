import type { AppDatabase } from '../db/database'
import { listClients } from '../db/repositories/clients'
import * as documentsRepo from './repositories/dfe-documents'
import { executarColetaSiga, type SigaXlsxFonte } from './dfe-siga-coleta'
import { listDfeLinkedCertificateCandidates, resolveDfeAnchorCnpj } from './dfe-transport'
import type { SigaChaveExtraida } from './dfe-siga-xlsx'

/**
 * Coleta automática de chaves de acesso de saída (SAÍDA/EMISSOR) do SIGA.
 *
 * Fluxo (100% por baixo dos panos, sem UI):
 *   1. por empresa elegível (PJ ativa com e-CNPJ vinculado no cofre), executar
 *      a coleta via `fonte` (falha fechada se não calibrada);
 *   2. as chaves válidas alimentam a fila do portal CE (`dfe_portal_jobs`,
 *      origem 'siga-xlsx') e criam o registro do documento com status
 *      COLETANDO (autorizada/cancelada) ou DENEGADO (denegada);
 *   3. o download no portal e a ingestão posterior atualizam o status.
 *
 * Modelos em prioridade: NF-e (55) antes de NFC-e (65).
 */

export interface SigaAutomaticaTickDeps {
  db: AppDatabase
  /** Fonte SIGA; ausente = tick registrado como não calibrado (nada roda). */
  fonte?: SigaXlsxFonte
  now?: () => number
  /** Restringe a estas empresas (disparo manual). Omitido = todas as elegíveis. */
  companyIds?: string[]
  /** Modelos consultados, em prioridade (default 55 e 65). */
  modelos?: Array<'55' | '65'>
  /** Janela de competências (AAAA-MM) repassada à fonte. */
  periodoIni?: string
  periodoFim?: string
}

export interface SigaEmpresaResumo {
  companyId: string
  enfileiradas: number
  coletando: number
  denegados: number
}

export interface SigaAutomaticaTickResult {
  empresas: number
  enfileiradas: number
  coletando: number
  denegados: number
  status: 'ok' | 'não-calibrada' | 'sem-empresas'
  /** Contagens por empresa processada (alimenta o dock da busca). */
  porEmpresa: SigaEmpresaResumo[]
}

const MODELOTIPO: Record<'55' | '65', { modelo: '55' | '65'; tipo: string }> = {
  '55': { modelo: '55', tipo: 'NF-e' },
  '65': { modelo: '65', tipo: 'NFC-e' },
}

/** Cria (ou confirma) o registro do documento para uma chave coletada. */
function registrarDocumentoPendente(
  db: AppDatabase,
  input: { companyId: string; chave: SigaChaveExtraida },
): void {
  const meta = MODELOTIPO[input.chave.modelo]
  const status =
    input.chave.situacao === 'cancelada'
      ? 'CANCELADO'
      : input.chave.situacao === 'denegada'
        ? 'DENEGADO'
        : 'COLETANDO'
  documentsRepo.upsert(db, {
    companyId: input.companyId,
    chaveAcesso: input.chave.chaveAcesso,
    modelo: meta.modelo,
    tipo: meta.tipo,
    status,
    emitenteCnpj: input.chave.emitenteCnpj,
  })
}

export async function runSigaAutomaticoTick(
  deps: SigaAutomaticaTickDeps,
): Promise<SigaAutomaticaTickResult> {
  if (!deps.fonte) {
    return {
      empresas: 0,
      enfileiradas: 0,
      coletando: 0,
      denegados: 0,
      status: 'não-calibrada',
      porEmpresa: [],
    }
  }
  const restritas = deps.companyIds ? new Set(deps.companyIds) : null
  // UF do endereço decide o portal estadual: o SIGA é da SEFAZ-CE. Empresa
  // sem UF preenchida também fica de fora (fail-closed: nunca coleta no
  // portal errado).
  const clientes = listClients(deps.db).filter(
    (c) =>
      c.type === 'PJ' &&
      c.status === 'active' &&
      (c.uf ?? '').toUpperCase() === 'CE' &&
      (c.document ?? '').replace(/\D/g, '').length === 14 &&
      (!restritas || restritas.has(c.id)),
  )
  const modelos = [...new Set(deps.modelos ?? ['55', '65'])].filter(
    (m): m is '55' | '65' => m === '55' || m === '65',
  )
  const resultado: SigaAutomaticaTickResult = {
    empresas: 0,
    enfileiradas: 0,
    coletando: 0,
    denegados: 0,
    status: 'ok',
    porEmpresa: [],
  }
  for (const cliente of clientes) {
    // Elegível: precisa de e-CNPJ vinculado no cofre (o certificado é usado
    // para entrar no SIGA e para o download no portal CE).
    if (listDfeLinkedCertificateCandidates(deps.db, cliente.id).length === 0) continue
    const anchor = resolveDfeAnchorCnpj(deps.db, cliente.id, cliente.document)
    if (!anchor) continue
    resultado.empresas += 1
    const daEmpresa: SigaEmpresaResumo = {
      companyId: cliente.id,
      enfileiradas: 0,
      coletando: 0,
      denegados: 0,
    }
    try {
      const resumo = await executarColetaSiga({
        db: deps.db,
        fonte: deps.fonte,
        companyId: cliente.id,
        cnpj: anchor,
        cnpjsPermitidos: [...new Set([anchor, (cliente.document ?? '').replace(/\D/g, '')])].filter(
          (c) => /^\d{14}$/.test(c),
        ),
        modelos,
        periodoIni: deps.periodoIni,
        periodoFim: deps.periodoFim,
      })
      for (const modeloResumo of resumo.modelos) {
        resultado.enfileiradas += modeloResumo.enfileiradas
        daEmpresa.enfileiradas += modeloResumo.enfileiradas
        for (const chave of modeloResumo.chaves) {
          if (chave.situacao === 'denegada') {
            resultado.denegados += 1
            daEmpresa.denegados += 1
          } else {
            resultado.coletando += 1
            daEmpresa.coletando += 1
          }
          registrarDocumentoPendente(deps.db, {
            companyId: cliente.id,
            chave,
          })
        }
      }
    } catch (err) {
      // Falha por empresa não derruba o tick; registrado pelo logger da
      // aplicação (mesmo padrão de skips do portal worker).
      if (err instanceof Error) {
        console.warn(`[siga-automatica] ${cliente.id}: ${err.message}`)
      }
    } finally {
      resultado.porEmpresa.push(daEmpresa)
    }
  }
  if (resultado.empresas === 0) {
    resultado.status = 'sem-empresas'
  }
  return resultado
}
