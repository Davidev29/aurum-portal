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
export const nfseReemitir = (input: {
  noteId: string
  motivo: string
  xMotivo: string
  ambiente?: 'producao' | 'homologacao'
  certificateId?: string
}) => nfseApi().reemitir(input)
export const nfseCancelar = (input: {
  chaveAcesso: string
  motivo: string
  ambiente?: 'producao' | 'homologacao'
  certificateId?: string
}) => nfseApi().cancelar(input)
export const nfseConsultarDps = (input: {
  dpsId: string
  ambiente?: 'producao' | 'homologacao'
  certificateId?: string
}) => nfseApi().consultarDps(input)
export const nfseRegistrarEvento = (input: {
  chaveAcesso: string
  tipo: string
  payload?: Record<string, unknown>
  ambiente?: 'producao' | 'homologacao'
  certificateId?: string
}) => nfseApi().registrarEvento(input)
export const nfseExportarLote = (input: unknown) => nfseApi().exportarLote(input)

export const nfseFilaList = () => nfseApi().fila.list()
export const nfseFilaRetry = (id: string) => nfseApi().fila.retry(id)
export const nfseFilaCancel = (id: string) => nfseApi().fila.cancel(id)
export const nfseFilaStatus = (id: string) => nfseApi().fila.status(id)

export const nfseCatalogos = () => nfseApi().catalogos()
export const nfseStatus = () => nfseApi().status()
export const nfseVerificarStatus = (input: {
  chave?: string
  chaveAcesso?: string
  ambiente?: 'producao' | 'homologacao'
  certificateId?: string
}) => nfseApi().verificarStatus(input)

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
export const nfseColetasRegenerarPdf = (id: string) => nfseApi().coletas.regenerarPdf(id)
export const nfseNotesDocuments = (noteId: string) => nfseApi().notes.documents(noteId)
export const nfseNoteGet = (noteId: string) => nfseApi().notes.get(noteId)
export const nfseNoteEvents = (noteId: string) => nfseApi().notes.events(noteId)
export const nfseDiagnosticoGet = (clientId: string) => nfseApi().diagnostico.get(clientId)
export const nfseDiagnosticoTestConnection = (input: {
  clientId: string
  ambiente?: 'producao' | 'homologacao'
  certificateId?: string
}) => nfseApi().diagnostico.testConnection(input)
export const nfseHomologacaoGet = (input: { clientId?: string; scope?: 'global' | 'client' }) =>
  nfseApi().homologacao.get(input)
export const nfseHomologacaoEvaluate = (input: {
  clientId?: string
  scope?: 'global' | 'client'
}) => nfseApi().homologacao.evaluate(input)
export const nfseHomologacaoSetEvidence = (input: {
  clientId?: string
  scope?: 'global' | 'client'
  itemKey: string
  status: string
  responsible?: string
  evidenceNote?: string
  evidenceRef?: string
  checkedAt?: string
  observation?: string
  reason?: string
  confirmation: string
}) => nfseApi().homologacao.setEvidence(input)
export const nfseParamMunicipalGet = (clientId: string) => nfseApi().paramMunicipal.get(clientId)
export const nfseParamMunicipalSaveSnapshot = (input: {
  clientId: string
  cMun: string
  uf?: string
  municipio?: string
  source?: string
  status?: string
  payloadJson?: Record<string, unknown>
  fetchedAt?: string
  validFrom?: string
  validTo?: string
  notes?: string
  reason?: string
  confirmation: string
}) => nfseApi().paramMunicipal.saveSnapshot(input)
export const nfseParamMunicipalConsultar = (input: {
  clientId: string
  cMun: string
  uf?: string
  municipio?: string
}) => nfseApi().paramMunicipal.consultar(input)
