import { DFE_STATUS_TERMINAIS } from '../../dfe-status-policy'
import type { ContextoAcao, Desfecho, Especialista, FatosDoCaso } from '../tipos'

/**
 * Guardião de integridade do XML.
 *
 * Garante que o documento tem XML presente no disco; quando falta, devolve o
 * caso à aquisição. Documento em status fiscal terminal (CANCELADO/DENEGADO)
 * não busca XML: o verificador fecha o caso com a evidência fiscal.
 */
export interface GuardiaoDeps {
  existeArquivo: (caminho: string) => boolean
}

const MINUTO = 60_000

function em(agora: Date, ms: number): string {
  return new Date(agora.getTime() + ms).toISOString()
}

function erroComoTexto(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro)
}

export function criarGuardiaoIntegridade(deps: GuardiaoDeps): Especialista {
  return {
    id: 'guardiao-integridade',
    versao: '1.0.0',
    podeAgir: () => true,
    async agir(fatos: FatosDoCaso, contexto: ContextoAcao): Promise<Desfecho> {
      try {
        const documento = fatos.documento
        if (!documento) {
          return { tipo: 'delegar', para: 'aquisicao-xml', motivo: 'documento-ausente' }
        }

        // Status terminal fiscal tem precedência: não há XML a adquirir.
        if (DFE_STATUS_TERMINAIS.has(documento.status)) {
          return { tipo: 'progresso', proximoEm: em(contexto.agora, MINUTO) }
        }

        if (documento.xmlPath) {
          if (deps.existeArquivo(documento.xmlPath)) {
            return { tipo: 'progresso', proximoEm: em(contexto.agora, MINUTO) }
          }
          return { tipo: 'delegar', para: 'aquisicao-xml', motivo: 'xml-fora-do-disco' }
        }

        return { tipo: 'delegar', para: 'aquisicao-xml', motivo: 'xml-ausente' }
      } catch (erro) {
        return { tipo: 'falha', classe: 'DESCONHECIDO', erro: erroComoTexto(erro) }
      }
    },
  }
}
