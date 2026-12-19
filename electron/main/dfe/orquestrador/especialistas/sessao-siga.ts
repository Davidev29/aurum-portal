import { estadoEhTerminal } from '../tipos'
import type { ContextoAcao, Desfecho, Especialista, FatosDoCaso } from '../tipos'

/**
 * Observador da sessão SIGA.
 *
 * A sessão é RECURSO da coleta, não fim: este especialista só lê o estado da
 * sessão e devolve o próximo passo. Ele nunca abre sessão, nunca resolve
 * captcha, nunca aceita termo e nunca paga DAE. Sem sessão, a própria coleta
 * abre uma; por isso o desfecho é um progresso curto, não um estacionamento.
 * Nunca lança: exceção da dependência vira `Desfecho`.
 */
export interface SessaoSigaDeps {
  estado: (companyId: string) => Promise<{
    status: 'authenticated' | 'manual' | 'error' | 'sem-sessao'
    motivo?: string
  }>
}

const MINUTO = 60_000
const HORA = 60 * MINUTO

type EstadoSessao = Awaited<ReturnType<SessaoSigaDeps['estado']>>

function em(agora: Date, ms: number): string {
  return new Date(agora.getTime() + ms).toISOString()
}

function erroComoTexto(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro)
}

export function criarSessaoSiga(deps: SessaoSigaDeps): Especialista {
  return {
    id: 'sessao-siga',
    versao: '1',
    podeAgir(fatos: FatosDoCaso): boolean {
      return !estadoEhTerminal(fatos.caso.estado)
    },
    async agir(fatos: FatosDoCaso, contexto: ContextoAcao): Promise<Desfecho> {
      let estado: EstadoSessao
      try {
        estado = await deps.estado(fatos.caso.companyId)
      } catch (erro) {
        return { tipo: 'falha', classe: 'DESCONHECIDO', erro: erroComoTexto(erro) }
      }

      switch (estado.status) {
        case 'authenticated':
          return { tipo: 'progresso', proximoEm: em(contexto.agora, 5 * MINUTO) }
        case 'manual':
          return {
            tipo: 'estacionar',
            motivo: 'desafio-do-portal',
            recheckEm: em(contexto.agora, 24 * HORA),
          }
        case 'error': {
          const motivo = estado.motivo ?? 'erro-de-sessao'
          const classe = /certificad/i.test(motivo) ? 'CERTIFICADO' : 'SESSAO'
          return { tipo: 'falha', classe, erro: motivo }
        }
        case 'sem-sessao':
          return { tipo: 'progresso', proximoEm: em(contexto.agora, 5 * MINUTO) }
        default:
          return { tipo: 'falha', classe: 'DESCONHECIDO', erro: String(estado.status) }
      }
    },
  }
}
