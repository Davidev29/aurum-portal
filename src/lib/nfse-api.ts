import { aurumBitPortal } from './api'

export function nfseApi() {
  const api = aurumBitPortal()
  if (!api.nfse) throw new Error('Modulo NFS-e indisponivel no preload')
  return api.nfse
}

// Wrappers finos: delegam ao preload. Sem logica de negocio.
export const nfseStatus = () => nfseApi().status()

export const nfseColetasList = (clientId: string) => nfseApi().coletas.list(clientId)
export const nfseColetasImport = (clientId: string) => nfseApi().coletas.import(clientId)
export const nfseColetasBuscar = (input: {
  clientId: string
  competencia?: string
  periodoInicio?: string
  periodoFim?: string
  limite?: number
  nsu?: number
  certificateId?: string
  ambiente?: 'homologacao' | 'producao'
}) => nfseApi().coletas.buscar(input)
export const nfseColetasGet = (id: string) => nfseApi().coletas.get(id)
export const nfseColetasRemove = (id: string) => nfseApi().coletas.remove(id)
export const nfseColetasRegenerarPdf = (id: string) => nfseApi().coletas.regenerarPdf(id)
export const nfseColetasRecuperarArquivos = (input: {
  clientId: string
  nsu?: number
  limite?: number
  certificateId?: string
  ambiente?: 'homologacao' | 'producao'
}) => nfseApi().coletas.recuperarArquivos(input)
export const nfseColetasHealth = () => nfseApi().coletas.health()
export const nfseColetasEvents = (id: string) => nfseApi().coletas.events(id)
