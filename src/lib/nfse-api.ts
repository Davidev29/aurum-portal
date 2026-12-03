import { aurumBitPortal } from './api'

export function nfseApi() {
  const api = aurumBitPortal()
  if (!api.nfse) throw new Error('Modulo NFS-e indisponivel no preload')
  return api.nfse
}

// Wrappers finos (foundation): delegam ao preload. Sem logica de negocio.
export const nfseClientsEnabled = (clientId: string, enabled: boolean, reason?: string) =>
  nfseApi().clientsEnabled(clientId, enabled, reason)

export const nfseTomadoresList = (clientId: string) => nfseApi().tomadores.list(clientId)
export const nfseTomadoresCreate = (input: unknown) => nfseApi().tomadores.create(input)
export const nfseTomadoresUpdate = (input: unknown) => nfseApi().tomadores.update(input)
export const nfseTomadoresDelete = (id: string) => nfseApi().tomadores.delete(id)

export const nfseProfilesList = (clientId: string) => nfseApi().profiles.list(clientId)
export const nfseProfilesCreate = (input: unknown) => nfseApi().profiles.create(input)
export const nfseProfilesUpdate = (input: unknown) => nfseApi().profiles.update(input)
export const nfseProfilesDelete = (id: string) => nfseApi().profiles.delete(id)
export const nfseProfilesVersions = (profileId: string) => nfseApi().profiles.versions(profileId)
export const nfseProfilesCreateVersion = (input: unknown) => nfseApi().profiles.createVersion(input)

export const nfseEmitir = (input: unknown) => nfseApi().emitir(input)
export const nfsePreview = (input: unknown) => nfseApi().preview(input)
export const nfseReemitir = (input: unknown) => nfseApi().reemitir(input)
export const nfseCancelar = (input: unknown) =>
  (nfseApi() as unknown as Record<string, (v: unknown) => unknown>).cancelar?.(input)
export const nfseConsultarDps = (input: unknown) =>
  (nfseApi() as unknown as Record<string, (v: unknown) => unknown>).consultarDps?.(input)
export const nfseRegistrarEvento = (input: unknown) =>
  (nfseApi() as unknown as Record<string, (v: unknown) => unknown>).registrarEvento?.(input)
export const nfseExportarLote = (input: unknown) => nfseApi().exportarLote(input)

export const nfseFilaList = () => nfseApi().fila.list()
export const nfseFilaRetry = (id: string) => nfseApi().fila.retry(id)
export const nfseFilaCancel = (id: string) => nfseApi().fila.cancel(id)
export const nfseFilaStatus = (id: string) => nfseApi().fila.status(id)

export const nfseCatalogos = () => nfseApi().catalogos()
export const nfseStatus = () => nfseApi().status()
export const nfseVerificarStatus = (input: unknown) => nfseApi().verificarStatus(input)

export const nfseNotesByClient = (clientId: string) => nfseApi().notes.listByClient(clientId)
export const nfseDashboard = (clientId: string) => nfseApi().dashboard(clientId)
export const nfseTaxSettingsGet = (clientId: string) => nfseApi().taxSettings.get(clientId)
export const nfseTaxSettingsSave = (input: unknown) => nfseApi().taxSettings.save(input)
export const nfseWindowOpen = (clientId: string, view?: 'painel' | 'emitir') =>
  nfseApi().windowOpen(clientId, view)
export const nfseColetasList = (clientId: string) => nfseApi().coletas.list(clientId)
export const nfseColetasImport = (clientId: string) => nfseApi().coletas.import(clientId)
export const nfseColetasBuscar = (input: {
  clientId: string
  competencia?: string
  periodoInicio?: string
  periodoFim?: string
  limite?: number
  certificateId?: string
  ambiente?: 'homologacao' | 'producao'
}) => nfseApi().coletas.buscar(input)
export const nfseColetasGet = (id: string) => nfseApi().coletas.get(id)
export const nfseColetasRemove = (id: string) => nfseApi().coletas.remove(id)
export const nfseNotesDocuments = (noteId: string) => nfseApi().notes.documents(noteId)
