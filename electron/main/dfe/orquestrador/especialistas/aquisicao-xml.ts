import type { DfeErrorClasse } from '../../dfe-error-classification'
import type { ContextoAcao, Desfecho, Especialista, FatosDoCaso } from '../tipos'

/**
 * Aquisição do XML de uma chave já conhecida.
 *
 * Chama o ponto injetado que escolhe a fonte e baixa (`processarChave`) e mapeia
 * o status em próximo passo. Nunca resolve captcha, aceita termo nem paga DAE:
 * captcha estaciona o caso. Nunca lança: exceção da dependência vira `Desfecho`.
 */
export interface AquisicaoXmlDeps {
  // Fronteira deliberadamente tolerante: status fora do vocabulário conhecido
  // vira falha DESCONHECIDO no `switch`, nunca exceção. O produtor tipado é
  // `ChaveDoCasoResultado` em `dfe-chave-recovery.ts`.
  processarChave: (input: {
    companyId: string
    chaveAcesso: string
  }) => Promise<{ status: string; detail?: string } | null>
}

const MINUTO = 60_000
const HORA = 60 * MINUTO
const DIA = 24 * HORA

type ResultadoAquisicao = Awaited<ReturnType<AquisicaoXmlDeps['processarChave']>>

function em(agora: Date, ms: number): string {
  return new Date(agora.getTime() + ms).toISOString()
}

function erroComoTexto(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro)
}

/**
 * Inferência de classe LOCAL deste arquivo: duplicada de propósito em vez de
 * importada de outro especialista, para que cada módulo seja independente.
 */
function inferirClasse(mensagem: string): DfeErrorClasse {
  const texto = mensagem.toLowerCase()
  if (/captcha|rob[oô]/.test(texto)) return 'CAPTCHA'
  if (/certificad/.test(texto)) return 'CERTIFICADO'
  if (/sess|login|autentic|bearer|sso/.test(texto)) return 'SESSAO'
  return 'DESCONHECIDO'
}

export function criarAquisicaoXml(deps: AquisicaoXmlDeps): Especialista {
  return {
    id: 'aquisicao-xml',
    versao: '1',
    podeAgir(fatos: FatosDoCaso): boolean {
      return fatos.caso.tipo === 'chave' && fatos.caso.chaveAcesso !== null
    },
    async agir(fatos: FatosDoCaso, contexto: ContextoAcao): Promise<Desfecho> {
      const chaveAcesso = fatos.caso.chaveAcesso
      if (fatos.caso.tipo !== 'chave' || chaveAcesso === null) {
        return {
          tipo: 'estacionar',
          motivo: 'tipo-incorreto',
          recheckEm: em(contexto.agora, HORA),
        }
      }

      let resultado: ResultadoAquisicao
      try {
        resultado = await deps.processarChave({
          companyId: fatos.caso.companyId,
          chaveAcesso,
        })
      } catch (erro) {
        const mensagem = erroComoTexto(erro)
        return { tipo: 'falha', classe: inferirClasse(mensagem), erro: mensagem }
      }

      if (resultado === null) {
        // Sem job para processar: nada de laço de 5 min reservando orçamento.
        return {
          tipo: 'aguardar',
          motivo: 'sem-resultado',
          proximoEm: em(contexto.agora, 30 * MINUTO),
        }
      }

      const { status, detail } = resultado
      switch (status) {
        case 'desativado':
          return {
            tipo: 'aguardar',
            motivo: 'modulo-desativado',
            proximoEm: em(contexto.agora, HORA),
          }
        case 'cofre-bloqueado':
          return {
            tipo: 'aguardar',
            motivo: 'cofre-bloqueado',
            proximoEm: em(contexto.agora, 30 * MINUTO),
          }
        case 'baixado':
        case 'evento':
          return { tipo: 'progresso', proximoEm: em(contexto.agora, MINUTO) }
        case 'bloqueado':
          return {
            tipo: 'aguardar',
            motivo: detail ?? 'bloqueado',
            proximoEm: em(contexto.agora, HORA),
          }
        case 'captcha':
          return {
            tipo: 'estacionar',
            motivo: 'captcha',
            recheckEm: em(contexto.agora, 24 * HORA),
          }
        case 'requer_humano':
          // Captcha real do SVRS: o job estacionou como requer_humano; o caso
          // estaciona junto, sem retry automático.
          return {
            tipo: 'estacionar',
            motivo: detail ?? 'requer-humano',
            recheckEm: em(contexto.agora, 24 * HORA),
          }
        case 'sem_acesso':
          return {
            tipo: 'aguardar',
            motivo: detail ?? 'sem_acesso',
            proximoEm: em(contexto.agora, 48 * HORA),
          }
        case 'nao_distribuivel':
          return {
            tipo: 'aguardar',
            motivo: detail ?? 'nao_distribuivel',
            proximoEm: em(contexto.agora, 72 * HORA),
          }
        case 'aguardando_ciencia':
          return {
            tipo: 'aguardar',
            motivo: detail ?? 'aguardando_ciencia',
            proximoEm: em(contexto.agora, 24 * HORA),
          }
        case 'nao_encontrado':
          return {
            tipo: 'estacionar',
            motivo: 'nao-encontrado',
            recheckEm: em(contexto.agora, 7 * DIA),
          }
        case 'erro':
          return {
            tipo: 'falha',
            classe: inferirClasse(detail ?? 'erro'),
            erro: detail ?? 'erro',
          }
        case 'cancelado':
          return {
            tipo: 'aguardar',
            motivo: 'cancelado',
            proximoEm: em(contexto.agora, 24 * HORA),
          }
        default:
          return { tipo: 'falha', classe: 'DESCONHECIDO', erro: status }
      }
    },
  }
}
