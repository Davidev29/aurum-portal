import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import type { AppSettings } from '../../../../shared/types'
import type { AppDatabase } from '../../db/database'
import { listDfeLinkedCertificateCandidates } from '../dfe-transport'
import { loadDfeCompanyOwnership, companyOwnsCnpj } from '../dfe-ownership'
import { assertSafeXml, verifyNfeXmlSignature } from '../dfe-xml-security'
import { processarChaveDoCaso } from '../dfe-chave-recovery'
import { processarCompetenciasSiga } from '../dfe-siga-competencias-runner'
import { processarStatusDoCaso } from '../dfe-status-runner'
import type { SigaSessaoManager } from '../dfe-siga-sessao-fonte'
import * as censoRepo from '../repositories/dfe-erro-censo'
import * as docRepo from '../repositories/dfe-documents'
import * as statusCheckRepo from '../repositories/dfe-status-checks'
import { registrarDesconhecido } from './censo-erros'
import { criarAquisicaoXml } from './especialistas/aquisicao-xml'
import { criarCensoErros } from './especialistas/censo-erros'
import { criarColetaCompetencias } from './especialistas/coleta-competencias'
import { criarGuardiaoIntegridade } from './especialistas/guardiao-integridade'
import { criarReconciliador } from './especialistas/reconciliador'
import { criarReparadorContrato } from './especialistas/reparador-contrato'
import { criarReparadorSessao } from './especialistas/reparador-sessao'
import { criarSessaoSiga } from './especialistas/sessao-siga'
import { criarVerificacaoStatus } from './especialistas/verificacao-status'
import { criarVerificador } from './especialistas/verificador'
import { reconciliarNoBoot } from './reconciliacao-boot'
import type { Especialista } from './tipos'

/**
 * Adaptadores de produção: ligam os especialistas determinísticos às peças
 * reais do app. Nenhum adaptador decide política; só traduz I/O para o contrato
 * do especialista.
 */

export interface AdaptadoresDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  vault?: unknown
  sessions?: SigaSessaoManager
  /** Lista de sessões com clientId (SessionManager real); ausente = não localizável. */
  listarSessoes?: () => Array<{ id: string; clientId: string; status: string }>
  rootPath?: string
  broadcast?: (canal: string, payload?: unknown) => void
  audit?: (
    tipo: string,
    entidade: string,
    id: string | null,
    meta?: Record<string, unknown>,
  ) => void
  agora: () => Date
}

export function criarEspecialistas(deps: AdaptadoresDeps): Especialista[] {
  const agoraIso = () => deps.agora().toISOString()
  const sessoesDaEmpresa = (companyId: string) =>
    (deps.listarSessoes?.() ?? []).filter((s) => s.clientId === companyId)
  const hashArquivo = (caminho: string): string | null => {
    try {
      return createHash('sha256').update(readFileSync(caminho)).digest('hex')
    } catch {
      return null
    }
  }

  const registrarCenso = (input: {
    lane: string
    cstat?: string | null
    classe: string
    exemplo?: string | null
  }): string =>
    registrarDesconhecido(deps.db, {
      lane: input.lane,
      cstat: input.cstat ?? null,
      corpo: input.exemplo ?? null,
      classe: input.classe,
      agoraIso: agoraIso(),
    })

  return [
    criarColetaCompetencias({
      processar: async ({ companyIds, limite }) => {
        const r = await processarCompetenciasSiga(
          {
            db: deps.db,
            sessions: deps.sessions,
            limite,
            rootPath: deps.rootPath,
            now: () => deps.agora().getTime(),
            broadcast: deps.broadcast,
            audit: deps.audit,
          },
          { companyIds, limite },
        )
        return {
          processados: r.processados,
          chaves: r.chaves,
          erros: r.erros,
          adiadas: r.adiadas,
          semDados: r.semDados,
          proximaEm: r.proximaEm,
          porEmpresa: r.porEmpresa.map((e) => ({ companyId: e.companyId, erro: e.erro })),
        }
      },
    }),
    criarAquisicaoXml({
      processarChave: (input) =>
        processarChaveDoCaso(
          {
            db: deps.db,
            getSettings: deps.getSettings,
            isVaultUnlocked: deps.isVaultUnlocked,
            vault: deps.vault,
            broadcast: deps.broadcast,
            audit: deps.audit,
            now: () => deps.agora().getTime(),
            rootPath: deps.rootPath,
          },
          input,
        ),
    }),
    criarSessaoSiga({
      estado: async (companyId) => {
        const sessao = sessoesDaEmpresa(companyId)[0]
        if (!sessao) return { status: 'sem-sessao' }
        if (sessao.status === 'authenticated') return { status: 'authenticated' }
        if (sessao.status === 'manual') return { status: 'manual', motivo: 'desafio do portal' }
        if (sessao.status === 'error') return { status: 'error', motivo: 'sessão em erro' }
        return { status: 'sem-sessao' }
      },
    }),
    criarReparadorSessao({
      certificados: (companyId) => {
        const lista = listDfeLinkedCertificateCandidates(deps.db, companyId)
        return { total: lista.length, validos: lista.length }
      },
      limparParticao: async (companyId) => {
        const sessao = sessoesDaEmpresa(companyId)[0]
        if (!sessao || !deps.sessions?.limparArmazenamento) return false
        await deps.sessions.limparArmazenamento(sessao.id)
        return true
      },
    }),
    criarReparadorContrato({ registrarCenso }),
    criarCensoErros({
      registrar: (input) =>
        registrarCenso({ lane: input.lane, classe: input.classe, exemplo: input.exemplo }),
      aberto: (fingerprint) => censoRepo.get(deps.db, fingerprint)?.status === 'novo',
    }),
    criarGuardiaoIntegridade({
      existeArquivo: (caminho) => existsSync(caminho),
      lerArquivo: (caminho) => {
        try {
          const xml = readFileSync(caminho, 'utf8')
          // Teto de memória do guardião: XML fiscal não chega perto disso.
          return xml.length > 20_000_000 ? null : xml
        } catch {
          return null
        }
      },
      hashArquivo,
      validarSeguranca: (xml) => assertSafeXml(xml),
      emitentePertence: (companyId, emitenteCnpj) =>
        companyOwnsCnpj(loadDfeCompanyOwnership(deps.db), companyId, emitenteCnpj),
      verificarAssinatura: (xml) => verifyNfeXmlSignature(xml),
    }),
    criarReconciliador({
      reparar: async () => {
        const r = reconciliarNoBoot(deps.db, agoraIso())
        return {
          divergencias: r.divergencias,
          corrigidas: r.corrigidas,
          estacionadas: r.estacionadas,
        }
      },
    }),
    criarVerificacaoStatus({
      processarStatus: (input) =>
        processarStatusDoCaso(
          {
            db: deps.db,
            getSettings: deps.getSettings,
            isVaultUnlocked: deps.isVaultUnlocked,
            vault: deps.vault,
            now: () => deps.agora().getTime(),
            rootPath: deps.rootPath,
          },
          input,
        ),
    }),
    criarVerificador({
      lerDocumento: (companyId, chaveAcesso) => {
        const doc = docRepo.getByChave(deps.db, companyId, chaveAcesso)
        if (!doc) return null
        return {
          status: doc.status,
          xmlPath: doc.xmlPath ?? null,
          xmlHash: doc.xmlHash ?? null,
        }
      },
      existeArquivo: (caminho) => existsSync(caminho),
      hashArquivo,
      // Prova terminal: cStat/nProt persistidos pela consulta de situação.
      protocolo: (companyId, chaveAcesso) => {
        const check = statusCheckRepo.getPorChave(deps.db, companyId, chaveAcesso)
        if (!check) return null
        return { cstat: check.cstat ?? '', nprot: check.nprot ?? null }
      },
    }),
  ]
}
