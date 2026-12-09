import { contextBridge, ipcRenderer } from 'electron'
import type { AurumBitPortalApi, AurumBitPortalEvents } from '../../shared/contracts'
import type { IpcResponse } from '../../shared/ipc'

async function call<T>(channel: string, payload?: unknown): Promise<T> {
  const response = (await ipcRenderer.invoke(channel, payload)) as IpcResponse<T>
  if (!response.ok) {
    const error = new Error(response.error.message)
    error.name = response.error.code
    Object.assign(error, { code: response.error.code, details: response.error.details })
    throw error
  }
  return response.value
}

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const events: AurumBitPortalEvents = {
  onSessionsChanged: (callback) => subscribe('sessions:changed', callback),
  onCertificatesChanged: (callback) => subscribe('certificates:changed', callback),
  onClientsChanged: (callback) => subscribe('clients:changed', callback),
  onCredentialsChanged: (callback) => subscribe('credentials:changed', callback),
  onClientsRefreshProgress: (callback) => subscribe('clients:refreshProgress', callback),
  onServicesChanged: (callback) => subscribe('services:changed', callback),
  onImportProgress: (callback) => subscribe('import:progress', callback),
  onDownloadProgress: (callback) => subscribe('download:progress', callback),
  onAppLocked: (callback) => subscribe('app:locked', callback),
  onSessionError: (callback) => subscribe('session:error', callback),
  onUpdateStatus: (callback) => subscribe('app:updateStatus', callback),
  onObligationsChanged: (callback) => subscribe('obligations:changed', callback),
  onNotificationsChanged: (callback) => subscribe('notifications:changed', callback),
  onWizardProgress: (callback) => subscribe('wizard:progress', callback),
  // Módulo Arquivos e Automação Documental — A3.
  onFilesChanged: (callback) => subscribe('files:changed', callback),
  onFilesProgress: (callback) => subscribe('files:progress', callback),
  onFilesFoldersProgress: (callback) => subscribe('files:foldersProgress', callback),
  onTemplatesChanged: (callback) => subscribe('templates:changed', callback),
  onFilesWatcherDetected: (callback) => subscribe('files:watcherDetected', callback),
  onObligationsDocumentsChanged: (callback) => subscribe('obligations:documentsChanged', callback),
  onMandatesChanged: (callback) => subscribe('mandates:changed', callback),
  onNfseProgress: (callback) => subscribe('nfse:progress', callback),
  onNfseChanged: (callback) => subscribe('nfse:changed', callback),
  onDfeProgress: (callback) => subscribe('dfe:progress', callback),
  onDfeChanged: (callback) => subscribe('dfe:changed', callback),
}

// Observabilidade da coleta DF-e (Frente C1): métodos aditivos do namespace
// `dfe`, tipados localmente para não alterar o contrato compartilhado.
type DfeWithObservability = AurumBitPortalApi['dfe'] & {
  collectionHealth: (input?: { companyId?: string | null }) => Promise<unknown>
  quarantine: (input?: {
    companyId?: string | null
    limit?: number
    offset?: number
  }) => Promise<unknown>
}

const api: Omit<AurumBitPortalApi, 'dfe'> & { dfe: DfeWithObservability } = {
  clients: {
    list: (filter) => call('clients:list', filter),
    get: (id) => call('clients:get', { id }),
    create: (input) => call('clients:create', input),
    update: (id, input) => call('clients:update', { id, input }),
    archive: (id) => call('clients:archive', { id }),
    restore: (id) => call('clients:restore', { id }),
    exportCsv: () => call('clients:exportCsv'),
    cnpjLookup: (input) => call('clients:cnpjLookup', input),
    refreshFromBrasilApi: () => call('clients:refreshFromBrasilApi'),
    listNotes: (clientId) => call('clients:listNotes', { clientId }),
    createNote: (input) => call('clients:createNote', input),
    updateNote: (input) => call('clients:updateNote', input),
    deleteNote: (id) => call('clients:deleteNote', { id }),
    listContacts: (clientId) => call('clients:listContacts', { clientId }),
    createContact: (input) => call('clients:createContact', input),
    updateContact: (id, input) => call('clients:updateContact', { id, input }),
    deleteContact: (id) => call('clients:deleteContact', { id }),
    listPartners: (filter) => call('clients:listPartners', filter),
    addPartner: (input) => call('clients:addPartner', input),
    removePartner: (id) => call('clients:removePartner', { id }),
  },
  credentials: {
    list: (filter) => call('credentials:list', filter),
    create: (input) => call('credentials:create', input),
    update: (id, input) => call('credentials:update', { id, input }),
    delete: (id) => call('credentials:delete', { id }),
    reveal: (id) => call('credentials:reveal', { id }),
    copy: (id, field) => call('credentials:copy', { id, field }),
    copyPlain: (value) => call('credentials:copyPlain', { value }),
    generate: (options) => call('credentials:generate', options),
    setDefault: (id) => call('credentials:setDefault', { id }),
  },
  certificates: {
    list: (filter) => call('certificates:list', filter),
    get: (id) => call('certificates:get', { id }),
    details: (id) => call('certificates:details', { id }),
    pickPfxFiles: () => call('certificates:pickPfxFiles'),
    import: (input) => call('certificates:import', input),
    importBatch: (input) => call('certificates:importBatch', input),
    listWindows: () => call('certificates:listWindows'),
    importFromWindows: (input) => call('certificates:importFromWindows', input),
    install: (id) => call('certificates:install', { id }),
    uninstall: (input) => call('certificates:uninstall', input),
    test: (id) => call('certificates:test', { id }),
    linkClient: (input) => call('certificates:linkClient', input),
    unlinkClient: (input) => call('certificates:unlinkClient', input),
    stats: () => call('certificates:stats'),
    refreshAll: () => call('certificates:refreshAll'),
    exportBackup: (input) => call('certificates:exportBackup', input),
  },
  generatedArtifacts: {
    list: (filter) => call('generatedArtifacts:list', filter),
    reveal: (id) => call('generatedArtifacts:reveal', { id }),
  },
  services: {
    list: (filter) => call('services:list', filter),
    get: (id) => call('services:get', { id }),
    create: (input) => call('services:create', input),
    update: (id, input) => call('services:update', { id, input }),
    delete: (id) => call('services:delete', { id }),
    duplicate: (id) => call('services:duplicate', { id }),
    restoreBuiltins: () => call('services:restoreBuiltins'),
    fetchLogo: (id) => call('services:fetchLogo', { id }),
    uploadLogo: (id) => call('services:uploadLogo', { id }),
  },
  sessions: {
    open: (input) => call('sessions:open', input),
    focus: (sessionId) => call('sessions:focus', { sessionId }),
    close: (sessionId) => call('sessions:close', { sessionId }),
    list: () => call('sessions:list'),
    details: (sessionId) => call('sessions:details', { sessionId }),
    navigate: (sessionId, url) => call('sessions:navigate', { sessionId, url }),
    reload: (sessionId) => call('sessions:reload', { sessionId }),
    stop: (sessionId) => call('sessions:stop', { sessionId }),
    back: (sessionId) => call('sessions:back', { sessionId }),
    forward: (sessionId) => call('sessions:forward', { sessionId }),
    setZoom: (sessionId, zoomFactor) => call('sessions:setZoom', { sessionId, zoomFactor }),
    openExternal: (sessionId, url) => call('sessions:openExternal', { sessionId, url }),
    getCredentialForManual: (sessionId, credentialId, field) =>
      call('sessions:getCredentialForManual', { sessionId, credentialId, field }),
    retryRecipe: (sessionId) => call('sessions:retryRecipe', { sessionId }),
    reveal: (sessionId) => call('sessions:reveal', { sessionId }),
  },
  recipes: {
    get: (serviceId) => call('recipes:get', { serviceId }),
    save: (input) => call('recipes:save', input),
    test: (serviceId) => call('recipes:test', { serviceId }),
    reset: (serviceId) => call('recipes:reset', { serviceId }),
    reRecord: (input) => call('recipes:reRecord', input),
  },
  wizard: {
    startRecord: (input) => call('wizard:startRecord', input),
    state: (wizardId) => call('wizard:state', { wizardId }),
    finish: (wizardId) => call('wizard:finish', { wizardId }),
    cancel: (wizardId) => call('wizard:cancel', { wizardId }),
    save: (input) => call('wizard:save', input),
    discard: (wizardId) => call('wizard:discard', { wizardId }),
  },
  pdf: {
    pickFile: () => call('pdf:pickFile'),
    loadPreview: (token: string) => call('pdf:loadPreview', { token }),
    sign: (input) => call('pdf:sign', input),
    testTsa: (input) => call('pdf:testTsa', input),
    release: (token: string) => call('pdf:release', { token }),
    reveal: (input) => call('pdf:reveal', input),
  },
  settings: {
    get: () => call('settings:get'),
    set: (patch) => call('settings:set', patch),
    reset: () => call('settings:reset'),
  },
  reports: {
    savePdf: (input) => call('reports:savePdf', input),
  },
  audit: {
    list: (filter) => call('audit:list', filter),
    export: (format, filter) => call('audit:export', { format, filter }),
  },
  obligations: {
    listDepartments: () => call('obligations:departments:list'),
    createDepartment: (input) => call('obligations:departments:create', input),
    updateDepartment: (id, input) => call('obligations:departments:update', { id, input }),
    setDepartmentActive: (id, active) => call('obligations:departments:setActive', { id, active }),
    deleteDepartment: (id) => call('obligations:departments:delete', { id }),
    listObligations: (filter) => call('obligations:list', filter),
    createObligation: (input) => call('obligations:create', input),
    updateObligation: (id, input) => call('obligations:update', { id, input }),
    setObligationActive: (id, active) => call('obligations:setActive', { id, active }),
    deleteObligation: (id) => call('obligations:delete', { id }),
    listGroups: () => call('obligations:groups:list'),
    createGroup: (input) => call('obligations:groups:create', input),
    updateGroup: (id, input) => call('obligations:groups:update', { id, input }),
    deleteGroup: (id) => call('obligations:groups:delete', { id }),
    applyGroup: (input) => call('obligations:groups:apply', input),
    listLinks: () => call('obligations:links:list'),
    listLinksByClient: (clientId) => call('obligations:links:listByClient', { clientId }),
    setLink: (input) => call('obligations:links:set', input),
    updateLink: (input) => call('obligations:links:update', input),
    removeLink: (id) => call('obligations:links:remove', { id }),
    pasteLinks: (input) => call('obligations:links:paste', input),
    listMonth: (input) => call('obligations:month:list', input),
    setDelivery: (input) => call('obligations:deliveries:set', input),
    listNotifications: () => call('obligations:notifications:list'),
    markNotificationRead: (id) => call('obligations:notifications:markRead', { id }),
    markAllNotificationsRead: () => call('obligations:notifications:markAllRead'),
    clearReadNotifications: () => call('obligations:notifications:clearRead'),
    listHolidays: () => call('obligations:holidays:list'),
    addHoliday: (input) => call('obligations:holidays:add', input),
    removeHoliday: (id) => call('obligations:holidays:remove', { id }),
    // Painel "Prontos × Atenção" na visão mensal (ADR 0009 / D20).
    documents: (input) => call('obligations:documents', input),
    protocol: (input) => call('obligations:protocol', input),
    protocolBatch: (input) => call('obligations:protocolBatch', input),
  },
  files: {
    pickRoot: () => call('files:pickRoot'),
    setRoot: (input) => call('files:setRoot', input),
    list: (input) => call('files:list', input),
    reveal: (input) => call('files:reveal', input),
    rename: (input) => call('files:rename', input),
    move: (input) => call('files:move', input),
    delete: (input) => call('files:delete', input),
    restore: (input) => call('files:restore', input),
    purgePreview: () => call('files:purgePreview'),
    purge: () => call('files:purge'),
    clientFolders: (input) => call('files:clientFolders', input),
    ensureClientFolders: (input) => call('files:ensureClientFolders', input),
    attach: (input) => call('files:attach', input),
    foldersTree: () => call('files:foldersTree'),
    rootPreview: (input) => call('files:rootPreview', input),
    canonicalSweep: () => call('files:canonicalSweep'),
    canonicalPending: () => call('files:canonicalPending'),
    protocolRecords: (input) => call('files:protocolRecords', input),
    explorer: {
      list: (input) => call('files:explorer:list', input),
      createFolder: (input) => call('files:explorer:createFolder', input),
      paste: (input) => call('files:explorer:paste', input),
      rename: (input) => call('files:explorer:rename', input),
      remove: (input) => call('files:explorer:remove', input),
      reveal: (input) => call('files:explorer:reveal', input),
      read: (input) => call('files:explorer:read', input),
      stat: (input) => call('files:explorer:stat', input),
      download: (input) => call('files:explorer:download', input),
    },
  },
  templates: {
    create: (input) => call('templates:create', input),
    list: (input) => call('templates:list', input),
    get: (id) => call('templates:get', { id }),
    update: (input) => call('templates:update', input),
    delete: (input) => call('templates:delete', input),
    sourcePreview: (input) => call('templates:sourcePreview', input),
    replicate: (input) => call('templates:replicate', input),
    preview: (input) => call('templates:preview', input),
    suggestAnchors: (input) => call('templates:suggestAnchors', input),
    extractPreview: (input) => call('templates:extractPreview', input),
  },
  jobs: {
    submit: (input) => call('jobs:submit', input),
    commit: (input) => call('jobs:commit', input),
    preview: (input) => call('jobs:preview', input),
    discard: (input) => call('jobs:discard', input),
    status: (jobId) => call('jobs:status', { jobId }),
    cancel: (jobId) => call('jobs:cancel', { jobId }),
    retry: (jobId) => call('jobs:retry', { jobId }),
    upload: (input) => call('jobs:upload', input),
  },
  mandates: {
    get: (input) => call('mandates:get', input),
    upsert: (input) => call('mandates:upsert', input),
    list: (input) => call('mandates:list', input),
    deactivate: (input) => call('mandates:deactivate', input),
    getAutoProtocol: (input) => call('mandates:getAutoProtocol', input),
    setAutoProtocol: (input) => call('mandates:setAutoProtocol', input),
  },
  nfse: {
    clientsEnabled: (clientId, enabled, reason) =>
      call('nfse:clientsEnabled', { clientId, enabled, reason }),
    tomadores: {
      list: (clientId) => call('nfse:tomadores:list', { clientId }),
      create: (input) => call('nfse:tomadores:create', input),
      update: (input) => call('nfse:tomadores:update', input),
      delete: (id) => call('nfse:tomadores:delete', { id }),
    },
    profiles: {
      list: (clientId) => call('nfse:profiles:list', { clientId }),
      create: (input) => call('nfse:profiles:create', input),
      update: (input) => call('nfse:profiles:update', input),
      delete: (id) => call('nfse:profiles:delete', { id }),
      versions: (profileId) => call('nfse:profiles:versions', { profileId }),
      createVersion: (input) => call('nfse:profiles:createVersion', input),
    },
    emitir: (input: unknown) => call('nfse:emitir', input),
    preview: (input: unknown) => call('nfse:preview', input),
    reemitir: (input: unknown) => call('nfse:reemitir', input),
    cancelar: (input: unknown) => call('nfse:cancelar', input),
    registrarEvento: (input: unknown) => call('nfse:registrarEvento', input),
    consultarDps: (input: unknown) => call('nfse:consultarDps', input),
    exportarLote: (input: unknown) => call('nfse:exportarLote', input),
    fila: {
      list: () => call('nfse:fila:list'),
      retry: (id) => call('nfse:fila:retry', { id }),
      cancel: (id) => call('nfse:fila:cancel', { id }),
      status: (id) => call('nfse:fila:status', { id }),
    },
    diagnostico: {
      get: (clientId) => call('nfse:diagnostico:get', { clientId }),
      testConnection: (input) => call('nfse:diagnostico:testConnection', input),
    },
    homologacao: {
      get: (input) => call('nfse:homologacao:get', input),
      evaluate: (input) => call('nfse:homologacao:evaluate', input),
      setEvidence: (input) => call('nfse:homologacao:setEvidence', input),
    },
    paramMunicipal: {
      get: (clientId) => call('nfse:paramMunicipal:get', { clientId }),
      saveSnapshot: (input) => call('nfse:paramMunicipal:saveSnapshot', input),
      consultar: (input) => call('nfse:paramMunicipal:consultar', input),
    },
    catalogos: () => call('nfse:catalogos'),
    status: () => call('nfse:status'),
    verificarStatus: (input) => call('nfse:verificarStatus', input),
    notes: {
      listByClient: (clientId) => call('nfse:notes:listByClient', { clientId }),
      documents: (noteId) => call('nfse:notes:documents', { noteId }),
      get: (noteId) => call('nfse:notes:get', { noteId }),
      events: (noteId) => call('nfse:notes:events', { noteId }),
    },
    rejeicoes: {
      list: (clientId) => call('nfse:rejeicoes:list', { clientId }),
      get: (id) => call('nfse:rejeicoes:get', { id }),
    },
    coletas: {
      list: (clientId) => call('nfse:coletas:list', { clientId }),
      import: (clientId) => call('nfse:coletas:import', { clientId }),
      buscar: (input) => call('nfse:coletas:buscar', input),
      get: (id) => call('nfse:coletas:get', { id }),
      remove: (id) => call('nfse:coletas:remove', { id }),
      regenerarPdf: (id) => call('nfse:coletas:regenerarPdf', { id }),
    },
    dashboard: (clientId) => call('nfse:dashboard', { clientId }),
    taxSettings: {
      get: (clientId) => call('nfse:taxSettings:get', { clientId }),
      save: (input) => call('nfse:taxSettings:save', input),
    },
    windowOpen: (clientId, view) => call('nfse:window:open', { clientId, view }),
  },
  dfe: {
    documents: {
      list: (companyId, modelo) =>
        typeof companyId === 'object' && companyId !== null
          ? call('dfe:documents:list', companyId)
          : call('dfe:documents:list', { companyId, modelo }),
      listPage: (input) => call('dfe:documents:listPage', input),
      listIds: (input) => call('dfe:documents:listIds', input),
      partyOptions: (input) => call('dfe:documents:partyOptions', input),
      counts: (companyId) => call('dfe:documents:counts', { companyId }),
      get: (id) => call('dfe:documents:get', { id }),
      xml: (id) => call('dfe:documents:xml', { id }),
      pdf: (id) => call('dfe:documents:pdf', { id }),
    },
    manifestar: (input) => call('dfe:documents:manifestar', input),
    sync: (input) => call('dfe:sync:run', input),
    syncAll: (input) => call('dfe:sync:all', input),
    nsu: (companyId, cnpj) => call('dfe:nsu:get', { companyId, cnpj }),
    workerStatus: () => call('dfe:worker:status'),
    workerRunSweep: () => call('dfe:worker:runSweep'),
    collectionHealth: (input) => call('dfe:collectionHealth:list', input),
    quarantine: (input) => call('dfe:quarantine:list', input),
    saidas: {
      importar: (input) => call('dfe:saidas:importar', input),
      solicitarPortal: (input) => call('dfe:saidas:solicitarPortal', input),
      baixarPortal: (input) => call('dfe:saidas:baixarPortal', input),
    },
  },
  app: {
    info: () => call('app:info'),
    lock: () => call('app:lock'),
    unlock: () => call('app:unlock'),
    openLogs: () => call('app:openLogs'),
    checkUpdates: () => call('app:checkUpdates'),
  },
  events,
}

contextBridge.exposeInMainWorld('aurumBitPortal', api)
