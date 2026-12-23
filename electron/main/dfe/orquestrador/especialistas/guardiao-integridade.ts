import { DFE_STATUS_TERMINAIS } from '../../dfe-status-policy'
import type { ContextoAcao, Desfecho, Especialista, FatosDoCaso } from '../tipos'

/**
 * Guardião de integridade do XML.
 *
 * Garante que o documento tem XML presente no disco e, quando as dependências
 * reais são injetadas, prova a integridade do arquivo antes de qualquer
 * ingestão: hash recomputado igual ao gravado, parse seguro (sem
 * DOCTYPE/ENTITY), DV módulo-11 da chave, posse pelo emitente e XMLDSig.
 *
 * Documento em status fiscal terminal (CANCELADO/DENEGADO) não busca XML: o
 * verificador fecha o caso com a evidência fiscal. Sem as dependências de
 * conteúdo o guardião permanece o checador raso de existência (compatível com
 * chamadas antigas) e nunca afirma integridade que não verificou.
 */
export interface GuardiaoDeps {
  existeArquivo: (caminho: string) => boolean
  /** Lê o XML do disco; ausente = só checagem de existência. */
  lerArquivo?: (caminho: string) => string | null
  /** Hash do arquivo em disco; ausente = não compara hash. */
  hashArquivo?: (caminho: string) => string | null
  /** Recusa DOCTYPE/ENTITY antes do parse (dfe-xml-security.assertSafeXml). */
  validarSeguranca?: (xml: string) => { ok: boolean; reason?: string }
  /** Chave de acesso com DV módulo-11 válido. */
  chaveValida?: (chave: string) => boolean
  /** O emitente é polo da empresa dona do caso? */
  emitentePertence?: (companyId: string, emitenteCnpj: string) => boolean
  /** XMLDSig + validade + CNPJ do assinante (dfe-xml-security.verifyNfeXmlSignature). */
  verificarAssinatura?: (xml: string) => { ok: boolean; reason?: string; signerCnpj?: string }
}

const MINUTO = 60_000

function em(agora: Date, ms: number): string {
  return new Date(agora.getTime() + ms).toISOString()
}

function erroComoTexto(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro)
}

/**
 * DV módulo-11 da chave de acesso NF-e (43 dígitos base → 44º).
 *
 * Cópia local de propósito: o guardião é um módulo independente e não importa
 * o caminho de ingestão.
 */
export function chaveNFeDvValida(chave: string): boolean {
  if (!/^\d{44}$/.test(chave)) return false
  let soma = 0
  let peso = 2
  for (let i = 42; i >= 0; i -= 1) {
    soma += Number(chave[i]) * peso
    peso = peso === 9 ? 2 : peso + 1
  }
  const resto = soma % 11
  const dv = resto < 2 ? 0 : 11 - resto
  return dv === Number(chave[43])
}

export function criarGuardiaoIntegridade(deps: GuardiaoDeps): Especialista {
  return {
    id: 'guardiao-integridade',
    versao: '1.1.0',
    podeAgir: (fatos: FatosDoCaso) => Boolean(fatos.documento?.xmlPath),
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

        if (!documento.xmlPath) {
          return { tipo: 'delegar', para: 'aquisicao-xml', motivo: 'xml-ausente' }
        }
        if (!deps.existeArquivo(documento.xmlPath)) {
          return { tipo: 'delegar', para: 'aquisicao-xml', motivo: 'xml-fora-do-disco' }
        }

        // Daqui para baixo só com conteúdo injetado: nada de "ok" por existir.
        if (!deps.lerArquivo) {
          return { tipo: 'progresso', proximoEm: em(contexto.agora, MINUTO) }
        }
        const xml = deps.lerArquivo(documento.xmlPath)
        if (xml === null) {
          return { tipo: 'falha', classe: 'DESCONHECIDO', erro: 'xml-ilegivel' }
        }

        if (deps.validarSeguranca) {
          const seguro = deps.validarSeguranca(xml)
          if (!seguro.ok) {
            return {
              tipo: 'estacionar',
              motivo: `xml-inseguro:${seguro.reason ?? 'desconhecido'}`,
              recheckEm: em(contexto.agora, 24 * 60 * MINUTO),
            }
          }
        }

        const chave = fatos.caso.chaveAcesso
        const valida = deps.chaveValida ?? chaveNFeDvValida
        if (!chave || !valida(chave)) {
          return { tipo: 'falha', classe: 'PERMANENTE', erro: 'chave-invalida' }
        }

        if (deps.hashArquivo) {
          const hash = deps.hashArquivo(documento.xmlPath)
          if (hash === null) {
            return { tipo: 'falha', classe: 'DESCONHECIDO', erro: 'hash-indisponivel' }
          }
          if (!documento.xmlHash) {
            return { tipo: 'falha', classe: 'PERMANENTE', erro: 'hash-ausente' }
          }
          if (hash !== documento.xmlHash) {
            return { tipo: 'falha', classe: 'PERMANENTE', erro: 'hash-divergente' }
          }
        }

        // Posse: o emitente embutido na chave (posições 7–20) é polo da empresa.
        const emitente = chave.slice(6, 20)
        if (deps.emitentePertence && !deps.emitentePertence(fatos.caso.companyId, emitente)) {
          return { tipo: 'falha', classe: 'PERMANENTE', erro: 'emitente-divergente' }
        }

        if (deps.verificarAssinatura) {
          const assinatura = deps.verificarAssinatura(xml)
          if (!assinatura.ok) {
            return {
              tipo: 'falha',
              classe: 'PERMANENTE',
              erro: `xmlsig:${assinatura.reason ?? 'invalida'}`,
            }
          }
          if (
            assinatura.signerCnpj &&
            deps.emitentePertence &&
            !deps.emitentePertence(fatos.caso.companyId, assinatura.signerCnpj)
          ) {
            return { tipo: 'falha', classe: 'PERMANENTE', erro: 'assinante-divergente' }
          }
        }

        // Integridade provada: a prova final (hash + status) é do verificador.
        return { tipo: 'delegar', para: 'verificador', motivo: 'integridade-ok' }
      } catch (erro) {
        return { tipo: 'falha', classe: 'DESCONHECIDO', erro: erroComoTexto(erro) }
      }
    },
  }
}
