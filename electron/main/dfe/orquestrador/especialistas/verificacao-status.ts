import type { DfeErrorClasse } from '../../dfe-error-classification'
import type { ContextoAcao, Especialista } from '../tipos'

/**
 * Verificação de status fiscal de uma chave já conhecida.
 *
 * A consulta em si continua no `dfe-status-runner` (consSitNFe, cota por
 * CNPJ); este especialista só a endereça por caso e traduz o veredito em
 * próximo passo. Ele NUNCA fecha o caso: quem fecha é o verificador, com o
 * hash do XML recomputado.
 */

export interface VerificacaoStatusDeps {
  processarStatus: (input: {
    companyId: string
    chaveAcesso: string
    ambiente: string
  }) => Promise<{ situacao: string; detalhe?: string } | null>
}

function em(contexto: ContextoAcao, minutos: number): string {
  return new Date(contexto.agora.getTime() + minutos * 60_000).toISOString()
}

function inferirClasse(mensagem: string): DfeErrorClasse {
  const m = (mensagem ?? '').toLowerCase()
  if (/captcha|rob[oô]/.test(m)) return 'CAPTCHA'
  if (/certificad/.test(m)) return 'CERTIFICADO'
  if (/sess|login|autentic|bearer|sso/.test(m)) return 'SESSAO'
  if (/656|consumo indevido|limite/.test(m)) return 'THROTTLE'
  return 'DESCONHECIDO'
}

export function criarVerificacaoStatus(deps: VerificacaoStatusDeps): Especialista {
  return {
    id: 'verificacao-status',
    versao: '1',
    podeAgir: (fatos) => fatos.caso.tipo === 'chave' && !!fatos.caso.chaveAcesso,
    agir: async (fatos, contexto) => {
      const chave = fatos.caso.chaveAcesso
      if (!chave) {
        return {
          tipo: 'estacionar',
          motivo: 'sem-chave',
          recheckEm: em(contexto, 60),
        }
      }
      try {
        const r = await deps.processarStatus({
          companyId: fatos.caso.companyId,
          chaveAcesso: chave,
          ambiente: fatos.caso.ambiente,
        })
        if (!r) {
          return { tipo: 'aguardar', motivo: 'status-sem-agenda', proximoEm: em(contexto, 60) }
        }
        if (r.situacao === 'autorizada') {
          return {
            tipo: 'progresso',
            motivo: 'status-autorizada',
            proximoEm: em(contexto, 24 * 60),
          }
        }
        if (
          r.situacao === 'cancelada' ||
          r.situacao === 'denegada' ||
          r.situacao === 'inexistente'
        ) {
          return {
            tipo: 'progresso',
            motivo: `status-${r.situacao}`,
            proximoEm: em(contexto, 5),
          }
        }
        if (r.situacao === 'bloqueada') {
          return {
            tipo: 'aguardar',
            motivo: r.detalhe ?? 'status-bloqueado',
            proximoEm: em(contexto, 60),
          }
        }
        if (r.situacao === 'consultando') {
          return { tipo: 'aguardar', motivo: 'status-em-consulta', proximoEm: em(contexto, 10) }
        }
        if (
          r.situacao === 'pendente' ||
          r.situacao === 'desativado' ||
          r.situacao === 'cofre-bloqueado'
        ) {
          return {
            tipo: 'aguardar',
            motivo: `status-${r.situacao}`,
            proximoEm: em(contexto, 60),
          }
        }
        return {
          tipo: 'falha',
          classe: inferirClasse(r.detalhe ?? r.situacao),
          erro: r.detalhe ?? r.situacao,
        }
      } catch (err) {
        return {
          tipo: 'falha',
          classe: 'DESCONHECIDO',
          erro: err instanceof Error ? err.message : String(err),
        }
      }
    },
  }
}
