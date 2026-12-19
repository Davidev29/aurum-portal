'use client'

import * as React from 'react'
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
  keepPreviousData,
} from '@tanstack/react-query'
import { Toaster, toast } from 'sonner'
import { AlertTriangle, CheckCircle2, Info, Loader2, OctagonAlert } from 'lucide-react'
import { aurumBitPortal } from '@/lib/api'
import { APP_DISPLAY_NAME } from '@shared/constants'
import type { ImportProgressEvent } from '@shared/types'
import { useSettings } from '@/lib/queries'
import { attachNavClickTracker } from '@/lib/nav-perf'

// Antes da pintura no cliente (evita o "flash" de tema errado no 1º frame);
// useEffect no SSR (Next hidrata client components também no servidor).
const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect

// View Transitions API (Chromium ≥111 / Electron): dissolução cross-fade da
// janela inteira na troca de tema. Sem suporte → troca instantânea (fallback).
type DocumentWithViewTransition = Document & {
  startViewTransition?: (update: () => void) => { ready: Promise<void> }
}

function isEmitterWindow(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return new URLSearchParams(window.location.search).get('emitter') === '1'
  } catch {
    return false
  }
}

function ThemeSync({ children }: { children: React.ReactNode }) {
  const { data } = useSettings()
  const theme = data?.theme ?? 'system'
  const firstRun = React.useRef(true)

  useIsomorphicLayoutEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches)
      try {
        localStorage.setItem('aurumbit-theme', theme)
        localStorage.setItem('aurumbit-theme-resolved', dark ? 'dark' : 'light')
      } catch {
        /* storage indisponível: ignora */
      }
      root.style.colorScheme = dark ? 'dark' : 'light'
      const first = firstRun.current
      firstRun.current = false
      // Sem mudança efetiva (refetch com a mesma classe) → nunca anima.
      if (root.classList.contains('dark') === dark) return

      // Janela do emissor: troca seca SEMPRE — sem dissolve, sem "pulo".
      // Montagem, reduced-motion ou sem suporte → troca seca (comportamento atual).
      if (
        first ||
        isEmitterWindow() ||
        reducedMotion.matches ||
        !(document as DocumentWithViewTransition).startViewTransition
      ) {
        root.classList.toggle('dark', dark)
        return
      }

      // Troca de tema de fato: a janela dissolve (ver ::view-transition-* no globals.css).
      const transition = (document as DocumentWithViewTransition).startViewTransition(() => {
        root.classList.toggle('dark', dark)
      })
      // A transição pode ser abortada pelo navegador (ex.: redimensionamento
      // da janela durante o dissolve): `ready` rejeita com InvalidStateError e,
      // sem catch, vira unhandledRejection no overlay do Next. O callback de
      // update já aplicou a troca de tema — só o efeito visual é cancelado.
      transition.ready.catch(() => {
        /* dissolve abortado: tema já trocado, nada a refazer */
      })
    }

    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])

  return <>{children}</>
}

function EventBridge() {
  const queryClient = useQueryClient()

  React.useEffect(() => {
    const api = aurumBitPortal()
    // Auditoria: vários eventos de domínio invalidam ['audit'] — coalesce em
    // ~750ms como os arquivos e só refaz queries ativas (inativas ficam stale
    // e refazem na montagem). Antes, cada evento disparava um refetch.
    let auditInvalidateTimer: number | undefined
    const invalidateAudit = () => {
      if (auditInvalidateTimer !== undefined) return
      auditInvalidateTimer = window.setTimeout(() => {
        auditInvalidateTimer = undefined
        void queryClient.invalidateQueries({ queryKey: ['audit'], refetchType: 'active' })
      }, 750)
    }
    const unsubscribers = [
      api.events.onSessionsChanged((sessions) => {
        // `services` só muda quando o CONJUNTO de sessões muda (abre/fecha):
        // loading/url/status mudam a cada navegação no portal, mas não os
        // contadores por serviço. Invalidar nesses casos refazia IPC no meio
        // da troca de menu sem nenhum dado novo para mostrar.
        const previous = queryClient.getQueryData<Array<{ id: string }>>(['sessions'])
        const previousIds = new Set((previous ?? []).map((s) => s.id))
        const nextIds = new Set((sessions ?? []).map((s) => s.id))
        const membershipChanged =
          previousIds.size !== nextIds.size || [...nextIds].some((id) => !previousIds.has(id))
        queryClient.setQueryData(['sessions'], sessions)
        // Atualiza as telas de sessao (/session/:id) imediatamente — inclusive o
        // momento da revelacao do portal quando a autenticacao chega.
        void queryClient.invalidateQueries({ queryKey: ['session'] })
        if (membershipChanged) {
          void queryClient.invalidateQueries({ queryKey: ['services'] })
        }
      }),
      api.events.onCertificatesChanged(() => {
        void queryClient.invalidateQueries({ queryKey: ['certificates'] })
        void queryClient.invalidateQueries({ queryKey: ['certificateStats'] })
        invalidateAudit()
      }),
      api.events.onClientsChanged(() => {
        void queryClient.invalidateQueries({ queryKey: ['clients'] })
        invalidateAudit()
      }),
      api.events.onCredentialsChanged(() => {
        void queryClient.invalidateQueries({ queryKey: ['credentials'] })
        invalidateAudit()
      }),
      api.events.onObligationsChanged(() => {
        void queryClient.invalidateQueries({ queryKey: ['obligations'] })
        invalidateAudit()
      }),
      api.events.onNotificationsChanged((payload) => {
        void queryClient.invalidateQueries({ queryKey: ['notifications'] })
        invalidateAudit()
        if (payload?.created && payload.created > 0) {
          toast.info(
            payload.created === 1
              ? '1 obrigação a vencer foi adicionada à central de avisos.'
              : `${payload.created} obrigações a vencer foram adicionadas à central de avisos.`,
          )
        }
      }),
      api.events.onServicesChanged(() => {
        void queryClient.invalidateQueries({ queryKey: ['services'] })
      }),
      api.events.onImportProgress((progress: ImportProgressEvent) => {
        if (progress.stage === 'done') {
          toast.success(
            `Importação concluída: ${progress.success} sucesso(s), ${progress.duplicates} duplicado(s), ${progress.errors} erro(s).`,
          )
        }
      }),
      api.events.onDownloadProgress((progress) => {
        if (progress.state === 'completed') {
          toast.success(`Download concluído: ${progress.filename}`, {
            description: progress.savePath ?? undefined,
          })
        } else if (progress.state === 'cancelled') {
          toast.error(`Download bloqueado: ${progress.filename}`, {
            description: `Arquivos executáveis e scripts não são baixados pelo ${APP_DISPLAY_NAME}.`,
          })
        } else if (progress.state === 'interrupted') {
          toast.error(`Download interrompido: ${progress.filename}`)
        }
      }),
      api.events.onSessionError((event) => {
        toast.warning(event.message, { description: 'A sessão pode exigir atenção manual.' })
        void queryClient.invalidateQueries({ queryKey: ['session'] })
        void queryClient.invalidateQueries({ queryKey: ['sessions'] })
      }),
      api.events.onAppLocked((locked) => {
        if (locked) toast.info('Sessões encerradas. O aplicativo foi bloqueado.')
      }),
      api.events.onUpdateStatus((result) => {
        if (result.status === 'available') toast.info(result.message)
      }),
    ]

    // Módulo de arquivos (opcionais até A3). Nenhuma inscrição é feita quando
    // o preload ainda não expõe os eventos — zero efeito nos fluxos atuais.
    const sessionsActive = () => {
      const sessions = queryClient.getQueryData(['sessions']) as Array<{ id: string }> | undefined
      return (sessions?.length ?? 0) > 0
    }
    const invalidateFilesNow = () => {
      void queryClient.invalidateQueries({ queryKey: ['files'] })
      void queryClient.invalidateQueries({ queryKey: ['templates'] })
      // A raiz e a flag do módulo vivem em settings: qualquer mudança de
      // arquivos pode tê-las alterado em outra tela/janela.
      void queryClient.invalidateQueries({ queryKey: ['settings'] })
    }
    // Progresso de extração em lote dispara um evento por arquivo: invalidar
    // (e refazer IPC + re-renderizar) a cada evento congela a tela durante o
    // lote. Coalesce em ~750ms — o estado final converge na mesma janela.
    let filesInvalidateTimer: number | undefined
    const invalidateFiles = () => {
      if (filesInvalidateTimer !== undefined) return
      filesInvalidateTimer = window.setTimeout(() => {
        filesInvalidateTimer = undefined
        invalidateFilesNow()
      }, 750)
    }

    if (api.events.onFilesChanged) {
      unsubscribers.push(api.events.onFilesChanged(invalidateFiles))
    }
    if (api.events.onTemplatesChanged) {
      unsubscribers.push(api.events.onTemplatesChanged(invalidateFiles))
    }
    if (api.events.onFilesProgress) {
      unsubscribers.push(
        api.events.onFilesProgress((progress) => {
          invalidateFiles()
          if (progress.stage === 'done' && !sessionsActive()) {
            toast.success('Arquivo processado e organizado.', { duration: 3000 })
          }
        }),
      )
    }
    if (api.events.onFilesFoldersProgress) {
      unsubscribers.push(api.events.onFilesFoldersProgress(invalidateFiles))
    }
    if (api.events.onFilesWatcherDetected) {
      // Sem toast: a tela de resumo de arquivos é a fonte de verdade. O
      // evento só atualiza as queries para o resumo refletir o que chegou.
      unsubscribers.push(api.events.onFilesWatcherDetected(invalidateFiles))
    }
    if (api.events.onObligationsDocumentsChanged) {
      unsubscribers.push(
        api.events.onObligationsDocumentsChanged((payload) => {
          void queryClient.invalidateQueries({
            queryKey: [
              'obligationDocuments',
              payload.clientId,
              payload.obligationId,
              payload.competence,
            ],
          })
          void queryClient.invalidateQueries({ queryKey: ['obligations'] })
        }),
      )
    }
    if (api.events.onMandatesChanged) {
      unsubscribers.push(
        api.events.onMandatesChanged(() => {
          void queryClient.invalidateQueries({ queryKey: ['mandates'] })
          void queryClient.invalidateQueries({ queryKey: ['obligationDocuments'] })
          void queryClient.invalidateQueries({ queryKey: ['obligations'] })
        }),
      )
    }
    // Módulo NFS-e: eventos do Main invalidam toda a árvore de queries ['nfse'].
    if (api.events.onNfseChanged) {
      unsubscribers.push(
        api.events.onNfseChanged(() => {
          void queryClient.invalidateQueries({ queryKey: ['nfse'] })
        }),
      )
    }
    // Módulo de e-mail: a árvore inteira vive sob ['email'] (src/lib/email-queries.ts).
    // O progresso de sync chega por pasta: coalesce em ~750ms como os arquivos.
    let emailSyncTimer: number | undefined
    const invalidateEmailSync = () => {
      if (emailSyncTimer !== undefined) return
      emailSyncTimer = window.setTimeout(() => {
        emailSyncTimer = undefined
        void queryClient.invalidateQueries({
          queryKey: ['email', 'syncStatus'],
          refetchType: 'active',
        })
      }, 750)
    }
    if (api.events.onEmailChanged) {
      unsubscribers.push(
        api.events.onEmailChanged(() => {
          void queryClient.invalidateQueries({ queryKey: ['email'] })
        }),
      )
    }
    if (api.events.onEmailOutboxChanged) {
      unsubscribers.push(
        api.events.onEmailOutboxChanged(() => {
          void queryClient.invalidateQueries({ queryKey: ['email', 'outbox'] })
          invalidateEmailSync()
        }),
      )
    }
    if (api.events.onEmailSyncProgress) {
      unsubscribers.push(api.events.onEmailSyncProgress(invalidateEmailSync))
    }

    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe()
      if (filesInvalidateTimer !== undefined) window.clearTimeout(filesInvalidateTimer)
      if (auditInvalidateTimer !== undefined) window.clearTimeout(auditInvalidateTimer)
      if (emailSyncTimer !== undefined) window.clearTimeout(emailSyncTimer)
    }
  }, [queryClient])

  return null
}

/**
 * Toaster com o tema resolvido do app. Antes era `theme={undefined}`: o
 * Sonner assumia o tema 'light' e injetava --normal-bg:#fff, que vencia as
 * variáveis do tema escuro — toast branco com texto off-white (ilegível).
 * O CSS mantém a superfície própria (!important) como rede de segurança;
 * aqui o tema interno do Sonner acompanha o app (claro/escuro/sistema).
 */
function ThemedToaster() {
  const { data } = useSettings()
  const themeSetting = data?.theme ?? 'system'
  const [systemDark, setSystemDark] = React.useState(false)

  React.useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const sync = () => setSystemDark(media.matches)
    sync()
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])

  const resolvedTheme =
    themeSetting === 'dark' || (themeSetting === 'system' && systemDark) ? 'dark' : 'light'

  return (
    <Toaster
      position="bottom-right"
      richColors={false}
      closeButton
      expand={false}
      visibleToasts={4}
      gap={10}
      offset={20}
      theme={resolvedTheme}
      icons={{
        success: <CheckCircle2 className="h-4 w-4 text-[var(--pv-success)]" aria-hidden />,
        error: <OctagonAlert className="h-4 w-4 text-[var(--pv-danger)]" aria-hidden />,
        warning: <AlertTriangle className="h-4 w-4 text-[var(--pv-warning)]" aria-hidden />,
        info: <Info className="h-4 w-4 text-[var(--pv-accent)]" aria-hidden />,
        loading: <Loader2 className="h-4 w-4 animate-spin text-[var(--pv-accent)]" aria-hidden />,
      }}
      toastOptions={{
        duration: 4600,
        classNames: {
          toast: 'pv-toast',
          title: 'pv-toast-title',
          description: 'pv-toast-description',
          icon: 'pv-toast-icon',
          closeButton: 'pv-toast-close',
          actionButton: 'pv-toast-action',
          cancelButton: 'pv-toast-cancel',
          success: 'pv-toast--success',
          error: 'pv-toast--error',
          warning: 'pv-toast--warning',
          info: 'pv-toast--info',
          loading: 'pv-toast--loading',
        },
      }}
    />
  )
}

export function Providers({ children }: { children: React.ReactNode }) {
  React.useEffect(() => attachNavClickTracker(), [])
  const [queryClient] = React.useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: 1,
            refetchOnWindowFocus: false,
            // 30s: as telas continuam vivas via invalidação por eventos;
            // voltar a um menu não deve piscar skeleton nem refazer IPC.
            staleTime: 30_000,
            // 10min: trocar de aba no emissor mantém dados em memória.
            gcTime: 10 * 60_000,
            // Troca de menu renderiza os dados anteriores enquanto o
            // refetch acontece em silêncio — nunca "vazio por um instante".
            placeholderData: keepPreviousData,
          },
          mutations: { retry: 0 },
        },
      }),
  )

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeSync>
        <EventBridge />
        {children}
        <ThemedToaster />
      </ThemeSync>
    </QueryClientProvider>
  )
}
