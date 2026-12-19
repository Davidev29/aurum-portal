import type { ContextoAcao, Especialista } from '../tipos'

/**
 * Verificador: a autoridade de "resolvido".
 *
 * Não confia na projeção gravada: relê o documento na fonte
 * (`lerDocumento`), recomputa o hash do XML em disco (`hashArquivo`) e só
 * resolve com prova. Quando a prova falta, devolve o caso a quem pode
 * produzi-la (aquisição do XML ou reconciliação), em vez de fechar por
 * otimismo.
 *
 * `agir` nunca lança: falha de dependência vira `falha(DESCONHECIDO)`.
 */

export interface VerificadorDeps {
  lerDocumento: (
    companyId: string,
    chaveAcesso: string,
  ) => { status: string; xmlPath: string | null; xmlHash: string | null } | null
  existeArquivo: (caminho: string) => boolean
  hashArquivo: (caminho: string) => string | null
  protocolo?: (
    companyId: string,
    chaveAcesso: string,
  ) => { cstat: string; nprot: string | null } | null
}

const HORA = 60 * 60_000

/**
 * cStat terminais de cancelamento/denegação, iguais aos conjuntos canônicos de
 * `nfe-consulta-protocolo-client.ts` (101/151/155 cancelada; 110/301/302/303
 * denegada). Duplicados de propósito: o verificador decide evidência terminal
 * sem depender do cliente de rede.
 */
const CSTAT_CANCELADA = new Set(['101', '151', '155'])
const CSTAT_DENEGADA = new Set(['110', '301', '302', '303'])

function daquiA(contexto: ContextoAcao, ms: number): string {
  return new Date(contexto.agora.getTime() + ms).toISOString()
}

function mensagemErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro)
}

export function criarVerificador(deps: VerificadorDeps): Especialista {
  return {
    id: 'verificador',
    versao: '1.0.0',
    /**
     * A política do orquestrador é quem escolhe o especialista. Aqui não há
     * pré-condição que possa impedir um caso de ter próximo passo (I1).
     */
    podeAgir: () => true,
    async agir(fatos, contexto) {
      try {
        const chaveAcesso = fatos.caso.chaveAcesso
        if (!chaveAcesso) {
          return { tipo: 'progresso', motivo: 'sem-chave', proximoEm: daquiA(contexto, HORA) }
        }

        // Relê a fonte: `fatos.documento` é projeção e o hash gravado não é
        // prova de nada.
        const documento = deps.lerDocumento(fatos.caso.companyId, chaveAcesso)
        if (!documento) {
          return { tipo: 'delegar', para: 'aquisicao-xml', motivo: 'sem-documento' }
        }

        if (documento.status === 'CANCELADO' || documento.status === 'DENEGADO') {
          const protocolo = deps.protocolo?.(fatos.caso.companyId, chaveAcesso) ?? null
          const cstat = protocolo?.cstat ?? ''
          const terminal = CSTAT_CANCELADA.has(cstat) || CSTAT_DENEGADA.has(cstat)
          if (terminal || documento.xmlPath) {
            return { tipo: 'resolvido', evidencia: 'terminal-com-evidencia' }
          }
          return { tipo: 'delegar', para: 'reconciliador', motivo: 'terminal-sem-evidencia' }
        }

        if (documento.status === 'COMPLETO') {
          if (!documento.xmlPath) {
            return { tipo: 'delegar', para: 'aquisicao-xml', motivo: 'xml-ausente' }
          }
          if (!deps.existeArquivo(documento.xmlPath)) {
            return { tipo: 'delegar', para: 'aquisicao-xml', motivo: 'arquivo-ausente' }
          }
          const hash = deps.hashArquivo(documento.xmlPath)
          if (hash === null || hash !== documento.xmlHash) {
            return { tipo: 'falha', classe: 'PERMANENTE', erro: 'hash-divergente' }
          }
          return { tipo: 'resolvido', evidencia: 'xml-verificado' }
        }

        return {
          tipo: 'progresso',
          motivo: 'status-nao-terminal',
          proximoEm: daquiA(contexto, HORA),
        }
      } catch (erro) {
        return { tipo: 'falha', classe: 'DESCONHECIDO', erro: mensagemErro(erro) }
      }
    },
  }
}
