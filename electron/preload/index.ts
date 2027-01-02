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
  onNfseChanged: (callback) => subscribe('nfse:changed', callback),
  onDfeProgress: (callback) => subscribe('dfe:progress', callback),
  onDfeChanged: (callback) => subscribe('dfe:changed', callback),
  onEmailChanged: (callback) => subscribe('email:changed', callback),
  onEmailOAuthUrl: (callback) => subscribe('email:oauthUrl', callback),
  onEmailSyncProgress: (callback) => subscribe('email:syncProgress', callback),
  onEmailOutboxChanged: (callback) => subscribe('email:outboxChanged', callback),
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
    listPartnerFolderConflicts: (filter) => call('clients:listPartnerFolderConflicts', filter),
    resolvePartnerFolderConflict: (input) => call('clients:resolvePartnerFolderConflict', input),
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
    reconcile: (input) => call('obligations:reconcile', input),
    reconcileStatus: () => call('obligations:reconcileStatus'),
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
    previewDocument: (input) => call('files:previewDocument', input),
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
  recognition: {
    rankTemplates: (input) => call('recognition:rankTemplates', input),
    similarCases: (input) => call('recognition:similarCases', input),
  },
  revenue: {
    summary: (input) => call('revenue:summary', input),
    protocoledCandidates: (input) => call('revenue:protocoledCandidates', input),
    collectProtocoled: (input) => call('revenue:collectProtocoled', input),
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
    status: () => call('nfse:status'),
    coletas: {
      list: (clientId) => call('nfse:coletas:list', clientId ? { clientId } : {}),
      import: (clientId) => call('nfse:coletas:import', { clientId }),
      buscar: (input) => call('nfse:coletas:buscar', input),
      buscarTodas: (input) => call('nfse:coletas:buscarTodas', input),
      get: (id) => call('nfse:coletas:get', { id }),
      remove: (id) => call('nfse:coletas:remove', { id }),
      regenerarPdf: (id) => call('nfse:coletas:regenerarPdf', { id }),
      recuperarArquivos: (input) => call('nfse:coletas:recuperarArquivos', input),
      health: () => call('nfse:coletas:health'),
      counts: (clientId) => call('nfse:coletas:counts', clientId ? { clientId } : {}),
      events: (id) => call('nfse:coletas:events', { id }),
    },
  },
  dfe: {
    documents: {
      list: (companyId, modelo) =>
        typeof companyId === 'object' && companyId !== null
          ? call('dfe:documents:list', companyId)
          : call('dfe:documents:list', { companyId, modelo }),
      listPage: (input) => call('dfe:documents:listPage', input),
      listIds: (input) => call('dfe:documents:listIds', input),
      coletaProgresso: (input) => call('dfe:documents:coletaProgresso', input),
      coletaCandidato: (input) => call('dfe:documents:coletaCandidato', input),
      partyOptions: (input) => call('dfe:documents:partyOptions', input),
      counts: (companyId) => call('dfe:documents:counts', { companyId }),
      get: (id) => call('dfe:documents:get', { id }),
      xml: (id) => call('dfe:documents:xml', { id }),
      pdf: (id) => call('dfe:documents:pdf', { id }),
      events: (id) => call('dfe:documents:events', { id }),
      impostos: (id) => call('dfe:documents:impostos', { id }),
    },
    manifestar: (input) => call('dfe:documents:manifestar', input),
    sync: (input) => call('dfe:sync:run', input),
    syncAll: (input) => call('dfe:sync:all', input),
    nsu: (companyId, cnpj) => call('dfe:nsu:get', { companyId, cnpj }),
    workerStatus: () => call('dfe:worker:status'),
    workerRunSweep: () => call('dfe:worker:runSweep'),
    collectionHealth: (input) => call('dfe:collectionHealth:list', input),
    quarantine: (input) => call('dfe:quarantine:list', input),
    /** Retomada explícita de um item em quarentena (auditada). */
    quarantineRetomar: (input) => call('dfe:quarantine:retomar', input),
    chaves: {
      enqueue: (input) => call('dfe:chaves:enqueue', input),
      list: (input) => call('dfe:chaves:list', input),
      counts: (companyId) => call('dfe:chaves:counts', { companyId }),
      runNow: (input) => call('dfe:chaves:runNow', input),
      retry: (id) => call('dfe:chaves:retry', { id }),
      cancel: (id) => call('dfe:chaves:cancel', { id }),
    },
    relatorios: {
      options: (input) => call('dfe:relatorios:options', input),
      generate: (input) => call('dfe:relatorios:generate', input),
    },
  },
  email: {
    presets: () => call('email:presets'),
    accounts: {
      list: () => call('email:accounts:list'),
      create: (input) => call('email:accounts:create', input),
      update: (input) => call('email:accounts:update', input),
      remove: (id) => call('email:accounts:remove', { id }),
      test: (id) => call('email:accounts:test', { id }),
      testDraft: (input) => call('email:accounts:testDraft', input),
      setDefault: (id) => call('email:accounts:setDefault', { id }),
    },
    oauth: {
      googleStatus: () => call('email:oauth:googleStatus'),
      setGoogleConfig: (input) => call('email:oauth:setGoogleConfig', input),
      startGoogle: (input) => call('email:oauth:startGoogle', input),
      microsoftStatus: () => call('email:oauth:microsoftStatus'),
      setMicrosoftConfig: (input) => call('email:oauth:setMicrosoftConfig', input),
      startMicrosoft: (input) => call('email:oauth:startMicrosoft', input),
      cancel: (input) => call('email:oauth:cancel', input),
    },
    messages: {
      list: (input) => call('email:messages:list', input),
      get: (id) => call('email:messages:get', { id }),
      send: (input) => call('email:messages:send', input),
    },
    outbox: {
      list: (input) => call('email:outbox:list', input),
      retry: (id) => call('email:outbox:retry', { id }),
      cancel: (id) => call('email:outbox:cancel', { id }),
    },
    broadcasts: {
      previewAudience: (input) => call('email:broadcasts:previewAudience', input),
      create: (input) => call('email:broadcasts:create', input),
      approve: (id) => call('email:broadcasts:approve', { id }),
      start: (id) => call('email:broadcasts:start', { id }),
      pause: (id) => call('email:broadcasts:pause', { id }),
      cancel: (id) => call('email:broadcasts:cancel', { id }),
      list: () => call('email:broadcasts:list'),
      progress: (id) => call('email:broadcasts:progress', { id }),
      runBatch: (id) => call('email:broadcasts:runBatch', { id }),
    },
    schedules: {
      list: () => call('email:schedules:list'),
      create: (input) => call('email:schedules:create', input),
      update: (input) => call('email:schedules:update', input),
      toggle: (input) => call('email:schedules:toggle', input),
      remove: (id) => call('email:schedules:remove', { id }),
      runNow: (id) => call('email:schedules:runNow', { id }),
    },
    sync: {
      run: () => call('email:sync:run'),
      status: () => call('email:sync:status'),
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
