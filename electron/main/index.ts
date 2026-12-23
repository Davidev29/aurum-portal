import {
  app,
  BrowserWindow,
  dialog,
  nativeTheme as electronNativeTheme,
  protocol,
  session as electronSession,
  type MessageBoxOptions,
} from 'electron'
import { readFile, rename as fsRename, cp as fsCp } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { APP_HOST, APP_NAME, APP_ORIGIN, APP_SCHEME } from '../../shared/constants'
import { IPC } from '../../shared/contracts'
import { createDatabase, type DatabaseContext } from './db/database'
import { seedBuiltins, getSettings, healCustomServiceRecipes } from './db/seed'
import { dedupeBuiltinServices } from './db/dedupe-services'
import { closeOrphanedSessions, countOpenSessionRows } from './db/repositories/sessions'
import { appendAuditEvent } from './db/repositories/audit'
import { SafeStorageKeyStore } from './vault/key-store'
import { verifyVaultIntegrity } from './vault/integrity'
import { VaultService } from './vault/service'
import { CertificateService } from './certificates/service'
import { SessionContextRegistry } from './sessions/context-registry'
import { SessionManager } from './sessions/manager'
import { installCertificateSelectionHandler } from './sessions/selection'
import { createCertificateTester } from './diagnostics/certificate-test'
import { TrustedContentsRegistry } from './ipc/trusted'
import { registerIpcHandlers } from './ipc/index'
import { releaseDocumentJobLeases } from './documents/automation'
import {
  createDocumentWatcherSupervisor,
  type DocumentWatcherSupervisor,
} from './documents/watcher'
import { verifyChainChunked } from './files/audit'
import { createFilesContainer, type FilesContainer } from './files/container'
import { createEmailContainer, type EmailContainer } from './email/container'
import { startPurgeScheduler } from './files/purge'
import { startObligationReminderScheduler } from './notifications/obligations-scheduler'
import { startDfeIntegrityWorker } from './dfe/dfe-integrity-worker'
import { isAppVaultUnlocked } from './app-lock-state'
import { startDfePortalWorker } from './dfe/dfe-portal-worker'
import { resolverIpPortal } from './dfe/repositories/dfe-portal-consumo'
import { startDfeSigaAutomatico } from './dfe/dfe-siga-automatica-worker'
import {
  criarMandatoRuntime,
  criarRuntimeOrquestrador,
  envolverSettingsComPausaGlobal,
  modoOrquestradorDoAmbiente,
} from './dfe/dfe-saida-status'
import { createDfeVerifyPool } from './dfe/dfe-worker-client'
import { criarEspecialistas } from './dfe/orquestrador/adaptadores'
import { criarRegistro } from './dfe/orquestrador/registro-especialistas'
import { startOrquestradorWorker } from './dfe/orquestrador/worker'
import { logger, initLogger } from './logger'
import { redactUrl } from './security/redaction'

/**
 * Migração única (11/nov/2026): a pasta de dados do antigo nome
 * (%APPDATA%\Portal Vault) é movida para a nova (%APPDATA%\AurumBit Portal),
 * preservando banco, chave do cofre, partições e logs. Roda uma única vez —
 * depois que `newDir` existir, a migração se desativa sozinha.
 */
async function migrateLegacyUserDataDir(): Promise<void> {
  if (process.env.AURUMBIT_USER_DATA) return
  const newDir = app.getPath('userData')
  const legacyDir = path.join(app.getPath('appData'), 'Portal Vault')
  const legacyDb = path.join(legacyDir, 'portal-vault.db')
  const newDb = path.join(newDir, 'aurumbit-portal.db')
  try {
    if (!existsSync(newDir) && existsSync(legacyDir)) {
      await fsRename(legacyDir, newDir)
      logger.info('vault.migrated', { from: legacyDir, to: newDir })
    } else if (!existsSync(newDb) && existsSync(legacyDb)) {
      // Pasta nova já existe (criada por boot anterior) mas está vazia e o
      // banco antigo está no legado: copia sem apagar a origem.
      await fsCp(legacyDb, newDb, { errorOnExist: false })
      for (const suffix of ['-wal', '-shm']) {
        if (existsSync(`${legacyDb}${suffix}`))
          await fsCp(`${legacyDb}${suffix}`, `${newDb}${suffix}`)
      }
      logger.info('vault.migrated', { from: legacyDb, to: newDb, mode: 'copy-into-new-dir' })
    } else {
      return
    }
    // Renomeia arquivos com o nome antigo dentro da nova pasta.
    const renames: Array<[string, string]> = [
      ['portal-vault.db', 'aurumbit-portal.db'],
      ['portal-vault.db-wal', 'aurumbit-portal.db-wal'],
      ['portal-vault.db-shm', 'aurumbit-portal.db-shm'],
    ]
    for (const [from, to] of renames) {
      const src = path.join(newDir, from)
      if (existsSync(src)) await fsRename(src, path.join(newDir, to))
    }
    const legacyLog = path.join(newDir, 'logs', 'portal-vault.log')
    if (existsSync(legacyLog))
      await fsRename(legacyLog, path.join(newDir, 'logs', 'aurumbit-portal.log'))
  } catch (error) {
    // Nunca impede o boot; o vault antigo permanece intacto para recuperação manual.
    logger.error('vault.migrate_failed', {
      legacyDir,
      newDir,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

const isDev = Boolean(process.env.AURUMBIT_DEV_URL)
const devUrl = process.env.AURUMBIT_DEV_URL?.replace(/\/+$/, '') ?? ''
if (process.env.AURUMBIT_USER_DATA && !app.isPackaged) {
  app.setPath('userData', path.resolve(process.env.AURUMBIT_USER_DATA))
}
const singleInstance = app.requestSingleInstanceLock()

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
])

if (!singleInstance) {
  app.quit()
} else {
  app.setName(APP_NAME)
  app.setAppUserModelId('br.com.aurumbit.desktop')
  app.on('second-instance', () => {
    const window = mainWindow
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
    }
  })

  let mainWindow: BrowserWindow | null = null
  let database: DatabaseContext | null = null
  let manager: SessionManager | null = null
  let keyStore: SafeStorageKeyStore | null = null
  let quitting = false
  let askingToClose = false
  let stopObligationReminders: (() => void) | null = null
  let stopDfeIntegrityWorkerFn: (() => Promise<void>) | null = null
  let stopDfePortalWorkerFn: (() => Promise<void>) | null = null
  let stopDfeSigaAutomaticoFn: (() => Promise<void>) | null = null
  let stopOrquestradorFn: (() => Promise<void>) | null = null
  let shutdownCompleted = false
  let documentWatcherSupervisor: DocumentWatcherSupervisor | null = null
  let stopPurgeSchedulerFn: (() => void) | null = null
  let filesContainer: FilesContainer | null = null
  let emailContainer: EmailContainer | null = null
  const trusted = new TrustedContentsRegistry()

  const buildAppUrl = (route: string): string => {
    const normalized = route.startsWith('/') ? route : `/${route}`
    if (isDev) return `${devUrl}${normalized}`
    return `${APP_ORIGIN}${normalized}`
  }

  // Cor do frame nativo = --pv-bg dos dois temas (globals.css).
  // Elimina o frame bege ('#eceae5') que destoava e causava o "pulo" claro/escuro.
  const BG_LIGHT = '#f6f6f8'
  const BG_DARK = '#17171f'
  const resolveBackgroundColor = (theme?: string | null): string => {
    if (theme === 'dark') return BG_DARK
    if (theme === 'light') return BG_LIGHT
    try {
      return electronNativeTheme.shouldUseDarkColors ? BG_DARK : BG_LIGHT
    } catch {
      return BG_LIGHT
    }
  }
  const currentTheme = (): string | null => {
    try {
      if (!database) return null
      return (getSettings(database.db).theme as string | undefined) ?? null
    } catch {
      return null
    }
  }

  const isTrustedUiUrl = (url: string): boolean => {
    try {
      const parsed = new URL(url)
      if (isDev) return parsed.origin === new URL(devUrl).origin
      return parsed.origin === APP_ORIGIN
    } catch {
      return false
    }
  }

  const broadcast = (channel: string, payload: unknown): void => {
    for (const contents of trusted.all()) {
      if (!contents.isDestroyed()) contents.send(channel, payload)
    }
  }

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault())
    contents.on('render-process-gone', (_error, details) => {
      logger.error('renderer.process_gone', {
        reason: details.reason,
        exitCode: details.exitCode,
      })
    })
  })

  app.on('child-process-gone', (_event, details) => {
    logger.warn('child_process.gone', {
      type: details.type,
      reason: details.reason,
      exitCode: details.exitCode,
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('activate', () => {
    if (!mainWindow && app.isReady()) void createMainWindow()
  })

  app.on('before-quit', (event) => {
    // C4 — Gravação Assistida: sair com gravação ativa pede confirmação.
    if (!quitting && manager?.hasActiveRecorder()) {
      const choice = dialog.showMessageBoxSync({
        type: 'warning',
        title: 'Gravação em andamento',
        message: 'Gravação em andamento será perdida. Sair mesmo assim?',
        buttons: ['Sair mesmo assim', 'Continuar gravando'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      })
      if (choice !== 0) {
        event.preventDefault()
        return
      }
    }
    if (shutdownCompleted) return
    // Encerramento em duas passagens: a 1ª defere o quit e aguarda o sweep
    // DF-e em voo + o pool encerrarem (stop aguardável); só então o banco
    // fecha — nenhum evento/escrita após o close. A 2ª passagem (app.quit
    // interno, shutdownCompleted=true) segue direto.
    event.preventDefault()
    quitting = true
    void (async () => {
      stopObligationReminders?.()
      stopObligationReminders = null
      const stopPortal = stopDfePortalWorkerFn
      stopDfePortalWorkerFn = null
      if (stopPortal) {
        await Promise.race([
          stopPortal().catch(() => undefined),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 10_000)
            timer.unref?.()
          }),
        ])
      }
      const stopSigaAutomatico = stopDfeSigaAutomaticoFn
      stopDfeSigaAutomaticoFn = null
      if (stopSigaAutomatico) {
        await Promise.race([
          stopSigaAutomatico().catch(() => undefined),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 10_000)
            timer.unref?.()
          }),
        ])
      }
      const stopOrquestrador = stopOrquestradorFn
      stopOrquestradorFn = null
      if (stopOrquestrador) {
        await Promise.race([
          stopOrquestrador().catch(() => undefined),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 10_000)
            timer.unref?.()
          }),
        ])
      }
      const stopDfe = stopDfeIntegrityWorkerFn
      stopDfeIntegrityWorkerFn = null
      if (stopDfe) {
        // Teto de segurança: encerrar nunca pode travar o quit do usuário.
        await Promise.race([
          stopDfe().catch(() => undefined),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 10_000)
            timer.unref?.()
          }),
        ])
      }
      // Watcher, retenção e workers param ANTES do banco — nenhum evento pós-close.
      documentWatcherSupervisor?.stop()
      documentWatcherSupervisor = null
      stopPurgeSchedulerFn?.()
      stopPurgeSchedulerFn = null
      emailContainer?.stop()
      emailContainer = null
      filesContainer?.cancelActiveExtractions()
      manager?.closeAll()
      database?.close()
      database = null
      keyStore?.clearCache()
      shutdownCompleted = true
      app.quit()
    })()
  })

  registerAppProtocol()

  app
    .whenReady()
    .then(async () => {
      initLogger()
      await migrateLegacyUserDataDir()
      const userData = app.getPath('userData')
      const databasePath = path.join(userData, 'aurumbit-portal.db')
      database = createDatabase(databasePath)
      closeOrphanedSessions(database.db)
      seedBuiltins(database.db)
      // Trilha aditiva (ADR 0009): a verificação da cadeia roda DEPOIS que a
      // janela abriu (verifyChainChunked, cooperativo) — ela é O(itens da
      // trilha) e nunca pode atrasar a primeira pintura. Ver o bloco
      // "deferred boot tasks" após createMainWindow.
      releaseDocumentJobLeases(database.db)
      // Portais personalizados que repetem a URL de um nativo (ex.: dois
      // "Portal do Simples Nacional") são duplicatas: consolidam-se no nativo,
      // preservando credenciais, sessões e a receita gravada de senha.
      const deduped = dedupeBuiltinServices(database.db)
      if (deduped.removed.length > 0) {
        appendAuditEvent(database.db, {
          type: 'service.deleted',
          entity: 'service',
          entityId: null,
          metadata: {
            scope: 'duplicate-portals-removed',
            removed: deduped.removed.map((item) => item.duplicateId),
            canonical: deduped.removed[0]?.canonicalId ?? null,
            credentials: deduped.migratedCredentials,
            sessions: deduped.migratedSessions,
            passwordRecipes: deduped.preservedPasswordRecipe,
          },
        })
      }
      const healedRecipes = healCustomServiceRecipes(database.db)
      if (healedRecipes > 0) {
        appendAuditEvent(database.db, {
          type: 'recipe.auto_generated',
          entity: 'recipe',
          entityId: null,
          metadata: { scope: 'custom-services-healed', count: healedRecipes },
        })
      }
      appendAuditEvent(database.db, {
        type: 'app.started',
        entity: 'app',
        metadata: {
          version: app.getVersion(),
          electron: process.versions.electron,
          orphanedSessionsClosed: countOpenSessionRows(database.db),
        },
      })

      keyStore = new SafeStorageKeyStore(userData)
      let masterKey: Buffer
      try {
        masterKey = keyStore.loadOrCreate()
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Nao foi possivel abrir o cofre local.'
        dialog.showErrorBox(
          'AurumBit Portal - cofre indisponivel',
          `${message}\n\nO aplicativo sera encerrado para proteger os dados.`,
        )
        app.quit()
        return
      }
      const vault = new VaultService(masterKey)
      // Verificação de integridade do cofre: se a chave não corresponde aos
      // segredos já armazenados, o app não abre (fail-closed com orientação).
      try {
        verifyVaultIntegrity(database.db, vault)
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Nao foi possivel validar o cofre local.'
        dialog.showErrorBox('AurumBit Portal - cofre indisponivel', message)
        logger.error('vault.integrity_blocked_boot', {
          message: error instanceof Error ? error.message : String(error),
        })
        database?.close()
        database = null
        app.quit()
        return
      }
      const registry = new SessionContextRegistry()
      const db = database.db
      // Módulo de e-mail: peer da comunicação. Criado antes do de arquivos
      // para receber o aviso de entrega registrada (flag "enviar ao cliente").
      emailContainer = createEmailContainer({
        db,
        vault,
        getSettings: () => getSettings(db),
        broadcast,
        attachmentDir: path.join(app.getPath('userData'), 'email-attachments'),
      })
      // Módulo de arquivos: container com a mesma chave mestra do cofre para o
      // HMAC de `resource`; a flag desligada mantém tudo inerte.
      filesContainer = createFilesContainer({
        db,
        getSettings: () => getSettings(db),
        broadcast,
        masterKey,
        onDeliveryRegistered: (notice) => {
          emailContainer?.enqueueDocumentNotice(notice)
        },
      })
      // Dono do ciclo de vida do watcher: o mesmo supervisor atende o boot,
      // o canal files:setRoot e settings:set (flag do módulo).
      documentWatcherSupervisor = createDocumentWatcherSupervisor(filesContainer.watcher)

      let certificateTester: ReturnType<typeof createCertificateTester> | null = null
      const certificates = new CertificateService({
        db,
        vault,
        onChanged: () => broadcast(IPC.events.certificatesChanged, null),
        onImportProgress: (progress) => broadcast(IPC.events.importProgress, progress),
        isCertificateInUse: (id) => manager?.isCertificateInUse(id) ?? false,
        testCertificate: async (id) => {
          if (!certificateTester) {
            return {
              ok: false,
              presentedThumbprintSha256: null,
              expectedThumbprintSha256: '',
              message: 'Diagnostico indisponivel neste momento.',
              testedAt: new Date().toISOString(),
            }
          }
          return certificateTester.test(id)
        },
      })

      manager = new SessionManager({
        db,
        vault,
        certificates,
        registry,
        trusted,
        preloadPath: path.join(__dirname, 'preload.cjs'),
        buildAppUrl,
        getSettings: () => getSettings(db),
        onSessionsChanged: (sessions) => broadcast(IPC.events.sessionsChanged, sessions),
        onSessionError: (event) => broadcast(IPC.events.sessionError, event),
        onDownloadProgress: (progress) => {
          broadcast(IPC.events.downloadProgress, progress)
        },
        onImportProgress: (progress) => broadcast(IPC.events.importProgress, progress),
        onWizardProgress: (progress) => broadcast(IPC.events.wizardProgress, progress),
      })

      certificateTester = createCertificateTester({ db, registry })

      installCertificateSelectionHandler({
        registry,
        audit: (event) => {
          try {
            appendAuditEvent(db, {
              type: event.type,
              entity: event.entity,
              entityId: event.entityId ?? null,
              metadata: event.metadata,
            })
          } catch (error) {
            logger.warn('certificate.selection_audit_failed', {
              message: error instanceof Error ? error.message : String(error),
            })
          }
        },
        onSelectionIssue: (sessionId, message) => manager?.onSelectionIssue(sessionId, message),
      })

      registerIpcHandlers({
        db,
        vault,
        certificates,
        sessions: manager,
        trusted,
        broadcast,
        databasePath,
        isShuttingDown: () => quitting,
        filesContainer: filesContainer ?? undefined,
        emailContainer: emailContainer ?? undefined,
        reconcileFilesWatcher: () => {
          documentWatcherSupervisor?.reconcile()
        },
        reconcileEmailWorker: () => {
          if (getSettings(db).emailModuleEnabled) emailContainer?.start()
          else emailContainer?.stop()
        },
        protectedFilesRoots: () => [app.getPath('home'), app.getPath('documents')],
      })

      // Menor privilégio: o renderer só pode ESCREVER no clipboard de forma
      // sanitizada (copiar caminhos/chaves exibidos na UI). Leitura de clipboard
      // ('clipboard-read') segue negada, e todo o resto também.
      electronSession.defaultSession.setPermissionRequestHandler((_wc, permission, callback) =>
        callback(permission === 'clipboard-sanitized-write'),
      )
      electronSession.defaultSession.setPermissionCheckHandler(
        (_wc, permission) => permission === 'clipboard-sanitized-write',
      )

      // A janela abre ANTES de qualquer trabalho de fundo: o processo
      // principal é single-thread e atende todo IPC — nada que rode em
      // segundo plano (workers, varreduras, diálogos) pode atrasar ou
      // congelar a primeira pintura. Tudo abaixo é pós-janela.
      await createMainWindow()
      installMainWindowLifecycle()

      // C4 — avisa sobre gravação interrompida por crash/kill (nada foi
      // salvo). Diálogo assíncrono e pós-janela (era showMessageBoxSync
      // antes da abertura, bloqueando o boot).
      const interrupted = manager?.interruptedRecordingIds() ?? []
      if (interrupted.length > 0) {
        const dialogOptions: MessageBoxOptions = {
          type: 'info',
          title: 'Gravação interrompida',
          message:
            'A última gravação foi interrompida antes de ser concluída. O que foi capturado não foi salvo.',
          buttons: ['Entendi'],
          noLink: true,
        }
        void (
          mainWindow && !mainWindow.isDestroyed()
            ? dialog.showMessageBox(mainWindow, dialogOptions)
            : dialog.showMessageBox(dialogOptions)
        ).catch(() => undefined)
        for (const wizardId of interrupted) {
          appendAuditEvent(db, {
            type: 'recipe.record_interrupted',
            entity: 'recipe',
            entityId: wizardId,
            metadata: {},
          })
        }
      }

      stopObligationReminders = startObligationReminderScheduler({ db, broadcast })
      // Worker de e-mail: outbox + sync IMAP enquanto o app está aberto.
      emailContainer?.start()
      if (getSettings(db).dfeModuleEnabled !== false) {
        // Orquestrador autônomo da coleta de saída: `shadow` só observa e
        // materializa; `on` despacha especialistas e assume as lanes antigas
        // (dono único do agendamento). `off` desliga tudo.
        const modoOrquestrador = modoOrquestradorDoAmbiente()
        // Kill switch em runtime: todo worker DF-e lê os settings A CADA tick,
        // então a pausa global vale no tick seguinte (sem reiniciar o app).
        const getSettingsWorkers = envolverSettingsComPausaGlobal(db, () => getSettings(db))
        // Fonte ÚNICA do estado efetivo por empresa (pausa + modo), compartilhada
        // por TODAS as lanes: portal, chave, SIGA, status e orquestrador.
        const mandato = criarMandatoRuntime({ db, modoAmbiente: modoOrquestrador })
        stopDfeIntegrityWorkerFn = startDfeIntegrityWorker({
          db,
          getSettings: getSettingsWorkers,
          isVaultUnlocked: isAppVaultUnlocked,
          broadcast,
          vault,
          ambiente: 'producao',
          runAtHour: 18,
          runAtMinute: 0,
          // Catch-up de boot adiado (a ronda é longa e roda neste processo).
          bootDelayMs: 20_000,
          // Fase CPU-local do sweep (hash/parse/PDF) em pool de worker_threads:
          // a presença do executor liga o modo 'on' (env AURUMBIT_DFE_WORKER_MODE
          // =off|shadow continua podendo desligar/degradar; falha do pool cai
          // para o caminho inline). O stop() do worker encerra o pool antes do
          // fechamento do banco no before-quit.
          verifyExecutor: createDfeVerifyPool(),
        })
        // Fila do portal da SEFAZ-CE (chaves do SIGA / 641): uma chave após a
        // outra por empresa, com lease único do certificado e sem captcha.
        stopDfePortalWorkerFn = startDfePortalWorker({
          db,
          getSettings: getSettingsWorkers,
          isVaultUnlocked: isAppVaultUnlocked,
          vault,
          broadcast,
          audit: (type, entity, entityId, metadata) => {
            try {
              appendAuditEvent(db, { type, entity, entityId, metadata: metadata ?? {} })
            } catch {
              /* auditoria nunca bloqueia o worker */
            }
          },
          bootDelayMs: 60_000,
          // Saída só por SIGA + SVRS (decisão 18/dez/2026): o portal CE com
          // captcha não é processado; a fila antiga é migrada para chaves.
          enablePortalCe: false,
          // Mesmo worker serial, mesmo A1: drena a fila de NF-e por chave
          // (DF-e) e a verificação diária de status antes de dormir. As lanes
          // ficam SEMPRE ligadas: o mandato por empresa decide quem roda
          // (`shadow` = lane antiga; `on` = orquestrador; `off`/pausa = ninguém).
          enableChaveRecovery: true,
          // Usa a janela SVRS inteira no tick em vez de 1 chave a cada 2 min:
          // a quota horária é o limite real e o lote para sozinho ao esgotá-la.
          maxChavesPerTick: 10,
          enableStatusCheck: true,
          maxStatusPerTick: 20,
          mandato,
        })
        // Coleta automática de chaves de saída (SAÍDA/EMISSOR) do SIGA:
        // por empresa elegível, baixa o XLSX analítico, enfileira as chaves
        // no portal CE e marca os documentos como COLETANDO. Sem fonte
        // calibrada este tick registra "não-calibrada" e não faz nada.
        stopDfeSigaAutomaticoFn = startDfeSigaAutomatico({
          db,
          getSettings: getSettingsWorkers,
          isVaultUnlocked: isAppVaultUnlocked,
          // Sessão SIGA invisível: autentica por certificado e executa a
          // exportação XLSX/baixa o arquivo por dentro do app, sem UI.
          sessions: manager ?? undefined,
          broadcast,
          audit: (tipo, entidade, entityId, metadata) => {
            try {
              appendAuditEvent(db, {
                type: tipo,
                entity: entidade,
                entityId,
                metadata: metadata ?? {},
              })
            } catch {
              /* auditoria nunca bloqueia o worker */
            }
          },
          bootDelayMs: 60_000,
          tickMs: 6 * 60 * 60_000,
          // Teto por tick com rotação: não saturar o SIGA com ~60 empresas.
          maxEmpresas: 6,
          rootPath: getSettings(db).filesRoot?.path,
          // O mandato por empresa decide: `on` só planeja (o orquestrador
          // executa), `shadow` planeja e executa, `off`/pausa não faz nada.
          mandato,
        })
        if (modoOrquestrador !== 'off') {
          const especialistas = criarEspecialistas({
            db,
            getSettings: () => getSettings(db),
            isVaultUnlocked: isAppVaultUnlocked,
            vault,
            sessions: manager ?? undefined,
            listarSessoes: () =>
              manager?.list().map((s) => ({
                id: s.id,
                clientId: s.clientId,
                status: s.status,
              })) ?? [],
            rootPath: getSettings(db).filesRoot?.path,
            broadcast,
            audit: (tipo, entidade, entityId, metadata) => {
              try {
                appendAuditEvent(db, {
                  type: tipo,
                  entity: entidade,
                  entityId,
                  metadata: metadata ?? {},
                })
              } catch {
                /* auditoria nunca bloqueia o worker */
              }
            },
            agora: () => new Date(),
          })
          // Mandato em runtime: pausa global por getSettings, pausa/modo por
          // empresa no gate dos especialistas e modo reavaliado a cada tick
          // pelo getter (o worker espalha `deps` a cada volta).
          const runtimeOrquestrador = criarRuntimeOrquestrador({
            db,
            modoAmbiente: modoOrquestrador,
            getSettings: () => getSettings(db),
            especialistas: criarRegistro(especialistas),
            mandato,
          })
          stopOrquestradorFn = startOrquestradorWorker({
            db,
            getSettings: runtimeOrquestrador.getSettings,
            isVaultUnlocked: isAppVaultUnlocked,
            agora: () => new Date(),
            especialistas: runtimeOrquestrador.especialistas,
            ipPortal: () => resolverIpPortal(),
            get modo(): 'shadow' | 'on' {
              return runtimeOrquestrador.modoAtual() === 'on' ? 'on' : 'shadow'
            },
            tickMs: 60_000,
            bootDelayMs: 90_000,
          })
        }
      }

      // Watcher: o supervisor decide conforme a flag e a raiz atuais (sem
      // raiz ou com o módulo desligado ele simplesmente não inicia).
      if (filesContainer) documentWatcherSupervisor?.reconcile()
      if (filesContainer && getSettings(db).filesModuleEnabled === true) {
        // Política de retenção do dono: varredura diária, primeira em ~1 min.
        stopPurgeSchedulerFn = startPurgeScheduler({
          db,
          getSettings: () => getSettings(db),
          resource: filesContainer.resource,
          audit: filesContainer.audit,
          broadcast,
          now: filesContainer.automation.now,
          onError: (error) => {
            logger.warn('files.purge_failed', {
              message: error instanceof Error ? error.message : String(error),
            })
          },
        })
      }

      // Verificação da trilha de auditoria (ADR 0009): pós-janela e em
      // lotes cooperativos — NUNCA bloqueia a abertura. Somente
      // contagens/kinds entram na auditoria — nenhum caminho ou valor.
      void verifyChainChunked(db, { isStopped: () => quitting })
        .then((chain) => {
          if (quitting || chain.ok) return
          const kinds: Record<string, number> = {}
          for (const issue of chain.issues) kinds[issue.kind] = (kinds[issue.kind] ?? 0) + 1
          appendAuditEvent(db, {
            type: 'audit.chain_invalid',
            entity: 'app',
            entityId: null,
            metadata: { checked: chain.checked, legacyCount: chain.legacyCount, kinds },
          })
          logger.warn('files.audit_chain_invalid', { checked: chain.checked, kinds })
        })
        .catch((error) => {
          // Banco recém-criado/sem tabelas da v12 não pode travar o boot.
          logger.warn('files.audit_chain_check_failed', {
            message: error instanceof Error ? error.message : String(error),
          })
        })

      // Presença de certificados no Windows (PowerShell + escrita no banco):
      // alguns segundos após a abertura, fora do caminho da primeira pintura.
      const presenceTimer = setTimeout(() => {
        if (quitting) return
        void certificates
          .refreshPresence()
          .then((records) => {
            if (records && !quitting) broadcast(IPC.events.certificatesChanged, null)
          })
          .catch((error) => {
            logger.warn('certificates.startup_presence_failed', {
              message: error instanceof Error ? error.message : String(error),
            })
          })
      }, 5_000)
      presenceTimer.unref?.()
    })
    .catch((error) => {
      logger.error('app.startup_failed', {
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack?.slice(0, 4000) : undefined,
      })
      dialog.showErrorBox(
        'AurumBit Portal',
        'Nao foi possivel iniciar o aplicativo. Consulte os logs para mais detalhes.',
      )
      app.quit()
    })

  async function createMainWindow(): Promise<void> {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show()
      mainWindow.focus()
      return
    }
    const window = new BrowserWindow({
      width: 1380,
      height: 900,
      minWidth: 768,
      minHeight: 680,
      show: false,
      title: APP_NAME,
      backgroundColor: resolveBackgroundColor(currentTheme()),
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        spellcheck: false,
        devTools: isDev,
      },
    })
    mainWindow = window
    window.setMenu(null)
    trusted.add(window.webContents)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event, url) => {
      if (!isTrustedUiUrl(url)) event.preventDefault()
    })
    window.once('ready-to-show', () => {
      if (!window.isDestroyed()) window.show()
    })
    window.on('closed', () => {
      if (mainWindow === window) mainWindow = null
    })
    await window.loadURL(buildAppUrl('/'))
  }

  function installMainWindowLifecycle(): void {
    if (!mainWindow || !database) return
    const window = mainWindow
    const db = database.db
    window.on('close', (event) => {
      if (quitting) return
      const behavior = getSettings(db).closeBehavior
      if (behavior === 'ask' && !askingToClose) {
        event.preventDefault()
        askingToClose = true
        void dialog
          .showMessageBox(window, {
            type: 'question',
            title: 'Encerrar o AurumBit Portal?',
            message: 'Todas as sessoes abertas serao encerradas.',
            detail: 'O cofre local e os cadastros permanecem salvos.',
            buttons: ['Encerrar', 'Cancelar'],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
          })
          .then((result) => {
            askingToClose = false
            if (result.response === 0) {
              quitting = true
              manager?.closeAll()
              app.quit()
            }
          })
        return
      }
      if (behavior === 'quit') {
        quitting = true
        manager?.closeAll()
      }
    })
  }

  function registerAppProtocol(): void {
    app.whenReady().then(() => {
      const root = path.resolve(process.env.AURUMBIT_WEB_ROOT ?? path.join(app.getAppPath(), 'out'))
      protocol.handle(APP_SCHEME, async (request) => {
        try {
          const url = new URL(request.url)
          if (url.hostname !== APP_HOST) return notFoundResponse()
          let relative = decodeURIComponent(url.pathname).replace(/^\/+/, '')
          if (!relative) relative = 'index.html'
          else if (relative.endsWith('/')) relative += 'index.html'
          else if (!path.extname(relative)) relative = path.join(relative, 'index.html')
          const resolved = path.resolve(root, relative)
          if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
            return new Response('Forbidden', { status: 403 })
          }
          let bytes: Buffer
          try {
            bytes = await readFile(resolved)
          } catch {
            try {
              bytes = await readFile(path.join(root, '404.html'))
            } catch {
              return notFoundResponse()
            }
          }
          return new Response(new Uint8Array(bytes), {
            status: 200,
            headers: {
              'content-type': mimeFor(resolved),
              'cache-control': resolved.endsWith('.html')
                ? 'no-store'
                : 'public, max-age=31536000, immutable',
              'x-content-type-options': 'nosniff',
              'referrer-policy': 'no-referrer',
              'content-security-policy':
                "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            },
          })
        } catch (error) {
          logger.warn('protocol.app_failed', {
            url: redactUrl(request.url),
            message: error instanceof Error ? error.message : String(error),
          })
          return notFoundResponse()
        }
      })
      logger.info('protocol.app_registered', {
        root,
        source: 'app',
        dev: isDev,
        fileUrl: pathToFileURL(root).toString(),
      })
    })
  }
}

function notFoundResponse(): Response {
  return new Response('Not found', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

function mimeFor(filePath: string): string {
  return MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}
