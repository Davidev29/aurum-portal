'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowRight,
  KeyRound,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import type { AuthMethod } from '@shared/constants'
import type { Certificate, Credential, Service } from '@shared/types'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import {
  useCertificates,
  useClients,
  useCredentials,
  useInvalidate,
  useSessions,
} from '@/lib/queries'
import { cn, clientTypeLabel, formatDate, initials } from '@/lib/utils'
import { certificateEffectiveValidToOf } from '@shared/certificate-renewal'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { AuthMethodBadges } from '@/components/status-badges'

function lastChoiceKey(serviceId: string): string {
  return `aurumbit:launch:${serviceId}`
}

/**
 * Normaliza para busca: minúsculas, sem acentos/diacríticos, sem espaços nas
 * bordas. Permite correspondência parcial (substring) e total (string exata)
 * independentemente de pontuação e acentuação.
 */
function normalizeSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

/** Apenas dígitos — documentos, CPF/CNPJ e documentos de certificados. */
function digitsOnly(value: string): string {
  return value.replace(/\D+/g, '')
}

interface LastChoice {
  clientId?: string
  method?: AuthMethod
  certificateId?: string
  credentialId?: string
}

function readLastChoice(serviceId: string): LastChoice {
  try {
    return JSON.parse(localStorage.getItem(lastChoiceKey(serviceId)) ?? '{}') as LastChoice
  } catch {
    return {}
  }
}

function eligibleCertificates(certificates: Certificate[], clientId: string): Certificate[] {
  return certificates.filter(
    (certificate) =>
      certificate.status !== 'expired' &&
      certificate.status !== 'missing_windows' &&
      certificate.status !== 'chain_incomplete' &&
      (certificate.clientId === clientId ||
        certificate.clients.some((client) => client.id === clientId)),
  )
}

export function LaunchDialog({
  open,
  onOpenChange,
  service,
  presetClientId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  service: Service | null
  presetClientId?: string
}) {
  const invalidate = useInvalidate()
  // includeHistory: um certificado renovado (mesmo CPF/CNPJ) não pode ocultar o
  // anterior vinculado ao cliente — a colapse de renovação da listagem padrão
  // apagava o vínculo e o cliente sumia do fluxo mesmo com credencial/certificado válido.
  const clientsQuery = useClients({ status: 'active' })
  const certificatesQuery = useCertificates({ includeHistory: true })
  // Credenciais só fazem sentido com um serviço aberto; sem serviço o diálogo
  // fica montado mas desabilitado (nunca busca o cofre inteiro).
  const credentialsQuery = useCredentials(service ? { serviceId: service.id } : undefined, {
    enabled: Boolean(service),
  })
  const { data: sessions } = useSessions()
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [search, setSearch] = React.useState('')
  const [clientId, setClientId] = React.useState('')
  const [method, setMethod] = React.useState<AuthMethod>('certificate')
  const [certificateId, setCertificateId] = React.useState('')
  const [credentialId, setCredentialId] = React.useState('')
  const [forceNew, setForceNew] = React.useState(false)

  React.useEffect(() => {
    if (!open || !service) return
    const last = readLastChoice(service.id)
    // Prefere o método lembrado se o serviço o aceita; senão usa o padrão do
    // serviço, e por fim o primeiro método aceito — nunca um método que o
    // serviço não oferece.
    const rememberedMethod =
      last.method && service.authMethods.includes(last.method) ? last.method : null
    const nextMethod =
      rememberedMethod ??
      (service.authMethods.includes(service.defaultAuth)
        ? service.defaultAuth
        : (service.authMethods[0] ?? 'certificate'))
    setMethod(nextMethod)
    setSearch('')
    setError(null)
    setForceNew(false)
    const preferredClient = presetClientId ?? last.clientId ?? ''
    setClientId(preferredClient)
    setCertificateId(last.certificateId ?? '')
    setCredentialId(last.credentialId ?? '')
  }, [open, service, presetClientId])

  const clients = clientsQuery.data
  const certificates = certificatesQuery.data
  const credentials = credentialsQuery.data

  const isLoading =
    Boolean(service) &&
    (clientsQuery.isPending ||
      certificatesQuery.isPending ||
      (Boolean(service) && credentialsQuery.isPending))
  const loadError = clientsQuery.error ?? certificatesQuery.error ?? credentialsQuery.error ?? null
  const isError = Boolean(loadError)
  const isRefetching =
    clientsQuery.isFetching || certificatesQuery.isFetching || credentialsQuery.isFetching
  const retryAll = () => {
    void Promise.all([
      clientsQuery.refetch(),
      certificatesQuery.refetch(),
      credentialsQuery.refetch(),
    ])
  }

  const allCertificates = React.useMemo(() => certificates ?? [], [certificates])
  const allCredentials = React.useMemo(() => credentials ?? [], [credentials])
  const activeClients = React.useMemo(() => clients ?? [], [clients])

  // Seleção lembrada (ou pré-selecionada) que aponta para um cliente que não
  // está mais ativo (arquivado/excluído) é descartada em silêncio, em vez de
  // travar o diálogo com um cliente invisível selecionado.
  React.useEffect(() => {
    if (!open || clientsQuery.isPending || !clientId) return
    if (activeClients.some((client) => client.id === clientId)) return
    setClientId('')
    setCertificateId('')
    setCredentialId('')
  }, [open, clientsQuery.isPending, clientId, activeClients])

  // Clientes que têm certificado vinculado, mas nenhum utilizável agora
  // (vencido, ausente no Windows ou cadeia incompleta) — explica o estado
  // vazio sem depender de o usuário abrir a lista de certificados.
  const blockedLinkedCount = React.useMemo(() => {
    if (method !== 'certificate') return 0
    return activeClients.filter((client) => {
      const hasLinked = allCertificates.some(
        (certificate) =>
          certificate.clientId === client.id ||
          certificate.clients.some((link) => link.id === client.id),
      )
      return hasLinked && eligibleCertificates(allCertificates, client.id).length === 0
    }).length
  }, [activeClients, allCertificates, method])

  const eligibleClientIds = React.useMemo(() => {
    const ids = new Set<string>()
    if (!service) return ids
    for (const client of activeClients) {
      if (method === 'certificate') {
        if (eligibleCertificates(allCertificates, client.id).length > 0) ids.add(client.id)
      } else if (allCredentials.some((credential) => credential.clientId === client.id)) {
        ids.add(client.id)
      }
    }
    return ids
  }, [activeClients, allCertificates, allCredentials, method, service])

  const filteredClients = React.useMemo(() => {
    const query = normalizeSearch(search)
    const queryDigits = digitsOnly(query)
    return activeClients
      .filter((client) => eligibleClientIds.has(client.id))
      .filter((client) => {
        if (!query) return true
        if (normalizeSearch(client.name).includes(query)) return true
        if (queryDigits && digitsOnly(client.document).includes(queryDigits)) return true
        if (client.tags.some((tag) => normalizeSearch(tag).includes(query))) return true
        // Permite achar o cliente pelos dados do certificado exibido na tela.
        const linkedCertificates = eligibleCertificates(allCertificates, client.id)
        if (
          linkedCertificates.some(
            (certificate) =>
              normalizeSearch(certificate.label).includes(query) ||
              normalizeSearch(certificate.holderName).includes(query) ||
              (queryDigits && digitsOnly(certificate.document ?? '').includes(queryDigits)),
          )
        ) {
          return true
        }
        // Credenciais (método senha): rótulo e usuário.
        return allCredentials.some(
          (credential) =>
            credential.clientId === client.id &&
            (normalizeSearch(credential.label).includes(query) ||
              normalizeSearch(credential.username).includes(query)),
        )
      })
  }, [activeClients, allCertificates, allCredentials, eligibleClientIds, search])

  const clientCertificates = React.useMemo(
    () => (clientId ? eligibleCertificates(allCertificates, clientId) : []),
    [clientId, allCertificates],
  )
  const clientCredentials = React.useMemo(
    () => (clientId ? allCredentials.filter((credential) => credential.clientId === clientId) : []),
    [clientId, allCredentials],
  )

  React.useEffect(() => {
    if (!open || !clientId) return
    if (method !== 'certificate') return
    if (clientCertificates.some((certificate) => certificate.id === certificateId)) return
    const last = service ? readLastChoice(service.id) : {}
    const remembered = clientCertificates.find(
      (certificate) => certificate.id === last.certificateId,
    )
    setCertificateId(remembered?.id ?? clientCertificates[0]?.id ?? '')
  }, [open, clientId, method, clientCertificates, certificateId, service])

  React.useEffect(() => {
    if (!open || !clientId) return
    if (method !== 'password') return
    if (clientCredentials.some((credential) => credential.id === credentialId)) return
    // Prefere a credencial lembrada para este serviço (paridade com o efeito
    // de certificado); antes, o "remembered" buscava por `credentialId` — um
    // id que acabara de ser invalidado — e nunca encontrava nada.
    const last = service ? readLastChoice(service.id) : {}
    const remembered = clientCredentials.find((credential) => credential.id === last.credentialId)
    const preferred =
      remembered ??
      clientCredentials.find((credential) => credential.isDefault) ??
      clientCredentials[0]
    setCredentialId(preferred?.id ?? '')
  }, [open, clientId, method, clientCredentials, credentialId, service])

  const selectedClient = activeClients.find((client) => client.id === clientId) ?? null
  const selectedCertificate = clientCertificates.find((cert) => cert.id === certificateId) ?? null
  const selectedCredential = clientCredentials.find((cred) => cred.id === credentialId) ?? null
  const openSession = sessions?.find(
    (session) =>
      session.serviceId === service?.id &&
      session.clientId === clientId &&
      session.authMethod === method &&
      (!certificateId || session.certificateId === certificateId),
  )

  const canOpen =
    Boolean(service && selectedClient) &&
    (method === 'certificate' ? Boolean(selectedCertificate) : Boolean(selectedCredential))

  const submit = async () => {
    if (!service || !selectedClient) return
    setBusy(true)
    setError(null)
    try {
      const result = await aurumBitPortal().sessions.open({
        serviceId: service.id,
        clientId: selectedClient.id,
        authMethod: method,
        certificateId: method === 'certificate' ? certificateId : null,
        credentialId: method === 'password' ? credentialId : null,
        forceNew,
      })
      try {
        localStorage.setItem(
          lastChoiceKey(service.id),
          JSON.stringify({
            clientId: selectedClient.id,
            method,
            certificateId,
            credentialId,
          } satisfies LastChoice),
        )
      } catch {
        // Preferencia local e opcional.
      }
      toast.success(result.reused ? 'Sessão existente focada.' : 'Sessão aberta em janela isolada.')
      await Promise.all([invalidate.sessions(), invalidate.services()])
      onOpenChange(false)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(92vh,760px)] max-w-2xl flex-col overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b border-[var(--pv-border)] px-6 py-4">
          <DialogTitle>Abrir {service?.name ?? 'portal'}</DialogTitle>
          <DialogDescription>Escolha o cliente e o certificado da sessão.</DialogDescription>
        </DialogHeader>

        {!service ? null : (
          <div className="pv-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5">
            <div className="grid gap-4">
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3 text-sm">
                <span className="text-[var(--pv-muted)]">Autenticação aceita:</span>
                <AuthMethodBadges methods={service.authMethods} />
              </div>

              {service.authMethods.length === 2 ? (
                <div
                  role="radiogroup"
                  aria-label="Método de autenticação"
                  className="grid grid-cols-2 gap-2"
                >
                  {(
                    [
                      { value: 'certificate', label: 'Certificado A1', icon: ShieldCheck },
                      { value: 'password', label: 'Login e senha', icon: KeyRound },
                    ] as const
                  ).map(({ value, label, icon: Icon }) => {
                    const selected = method === value
                    return (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => {
                          setMethod(value)
                          setClientId('')
                          setCertificateId('')
                          setCredentialId('')
                        }}
                        className={cn(
                          'pv-pressable flex h-11 items-center justify-center gap-2 rounded-xl border text-sm font-medium',
                          selected
                            ? 'border-brand-600 bg-[var(--pv-accent-soft)] text-brand-700 shadow-sm ring-2 ring-brand-500/40 dark:text-brand-200'
                            : 'border-[var(--pv-border)] text-[var(--pv-muted)] hover:border-brand-300 hover:text-[var(--pv-text)]',
                        )}
                      >
                        <Icon className="h-4 w-4" aria-hidden="true" />
                        {label}
                      </button>
                    )
                  })}
                </div>
              ) : null}

              <div className="relative">
                <Search
                  className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]"
                  aria-hidden="true"
                />
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Buscar cliente por nome, CPF/CNPJ, tag ou certificado…"
                  className="pl-10"
                  autoFocus
                  aria-label="Buscar cliente por nome, documento, tag ou certificado"
                />
              </div>

              {isLoading ? (
                <div
                  className="space-y-1.5 rounded-lg border border-[var(--pv-border)] p-2"
                  aria-busy="true"
                  aria-label="Carregando clientes, certificados e credenciais"
                >
                  {[0, 1, 2, 3].map((index) => (
                    <div
                      key={index}
                      className="flex animate-pulse items-center gap-3 rounded-xl px-3 py-3"
                    >
                      <div className="h-9 w-9 shrink-0 rounded-full bg-[var(--pv-panel-2)]" />
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="h-3.5 w-2/5 rounded bg-[var(--pv-panel-2)]" />
                        <div className="h-3 w-3/5 rounded bg-[var(--pv-panel-2)]" />
                      </div>
                      <div className="h-5 w-14 shrink-0 rounded-full bg-[var(--pv-panel-2)]" />
                    </div>
                  ))}
                </div>
              ) : isError ? (
                <div
                  className="rounded-xl border border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)] p-5 text-center"
                  role="alert"
                >
                  <AlertTriangle
                    className="mx-auto h-5 w-5 text-[var(--pv-danger)]"
                    aria-hidden="true"
                  />
                  <p className="mt-2 text-sm font-semibold">
                    Não foi possível carregar os dados do cofre
                  </p>
                  <p className="mx-auto mt-1 max-w-md text-xs text-[var(--pv-muted)]">
                    {loadError ? errorMessage(loadError) : 'Falha desconhecida.'} Tente novamente —
                    nenhuma credencial foi alterada.
                  </p>
                  <Button
                    variant="secondary"
                    className="mt-3"
                    onClick={retryAll}
                    disabled={isRefetching}
                  >
                    <RefreshCw
                      className={cn('h-4 w-4', isRefetching && 'animate-spin')}
                      aria-hidden="true"
                    />
                    {isRefetching ? 'Tentando novamente…' : 'Tentar novamente'}
                  </Button>
                </div>
              ) : (
                <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-lg border border-[var(--pv-border)] p-2 pv-scroll">
                  {filteredClients.length === 0 ? (
                    <div className="p-6 text-center text-sm text-[var(--pv-muted)]">
                      {search.trim() ? (
                        <>Nenhum cliente corresponde à busca “{search.trim()}”.</>
                      ) : method === 'certificate' ? (
                        <>
                          Nenhum cliente ativo possui certificado válido vinculado.{' '}
                          {blockedLinkedCount > 0
                            ? `${blockedLinkedCount} cliente(s) têm certificado vinculado, mas vencido, ausente no Windows ou com cadeia incompleta. Renove o certificado ou reinstale-o.`
                            : 'Importe um certificado A1 e vincule ao cliente.'}
                        </>
                      ) : (
                        'Nenhum cliente ativo possui credencial cadastrada para este serviço. Cadastre uma credencial.'
                      )}
                    </div>
                  ) : (
                    filteredClients.map((client) => {
                      const selected = client.id === clientId
                      const certCount =
                        method === 'certificate'
                          ? eligibleCertificates(allCertificates, client.id).length
                          : 0
                      const credCount =
                        method === 'password'
                          ? allCredentials.filter((credential) => credential.clientId === client.id)
                              .length
                          : 0
                      return (
                        <button
                          key={client.id}
                          type="button"
                          onClick={() => {
                            setClientId(client.id)
                            setCertificateId('')
                            setCredentialId('')
                          }}
                          className={cn(
                            'pv-pressable flex w-full items-center gap-3 rounded-xl border px-3 py-3 text-left',
                            selected
                              ? 'border-brand-600 bg-[var(--pv-accent-soft)] ring-2 ring-brand-500/40'
                              : 'border-transparent hover:border-[var(--pv-border)] hover:bg-[var(--pv-accent-soft)] dark:hover:bg-[var(--pv-accent-soft)]',
                          )}
                          aria-pressed={selected}
                        >
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--pv-panel-2)] text-xs font-semibold text-[var(--pv-muted)] dark:bg-[var(--pv-panel-2)] dark:text-[var(--pv-text)]">
                            {initials(client.name)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium">{client.name}</div>
                            <div className="text-xs text-[var(--pv-muted)]">
                              {clientTypeLabel(client.type)} • {client.document}
                            </div>
                          </div>
                          <Badge variant="outline">
                            {method === 'certificate' ? `${certCount} cert.` : `${credCount} cred.`}
                          </Badge>
                        </button>
                      )
                    })
                  )}
                </div>
              )}

              {selectedClient && method === 'certificate' && clientCertificates.length > 0 ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <ShieldCheck className="h-4 w-4 text-[var(--pv-accent)]" />
                    Certificado para {selectedClient.name}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {clientCertificates.map((certificate) => (
                      <button
                        key={certificate.id}
                        type="button"
                        onClick={() => setCertificateId(certificate.id)}
                        className={cn(
                          'pv-pressable rounded-xl border p-3.5 text-left',
                          certificateId === certificate.id
                            ? 'border-brand-600 bg-[var(--pv-accent-soft)] ring-2 ring-brand-500/40'
                            : 'border-[var(--pv-border)] hover:border-brand-300 hover:bg-[var(--pv-accent-soft)] dark:hover:bg-[var(--pv-accent-soft)]',
                        )}
                        aria-pressed={certificateId === certificate.id}
                      >
                        <div className="truncate text-sm font-medium">{certificate.label}</div>
                        <div className="mt-0.5 truncate text-xs text-[var(--pv-muted)]">
                          {certificate.holderName}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <Badge variant={certificate.installed ? 'success' : 'secondary'}>
                            {certificate.installed ? 'Instalado' : 'No cofre'}
                          </Badge>
                          {certificate.status === 'expiring' ? (
                            <Badge
                              variant={certificate.daysUntilExpiry <= 7 ? 'danger' : 'warning'}
                              title={`Vence em ${certificate.daysUntilExpiry} dia(s) — renove antes que expire`}
                            >
                              {certificate.daysUntilExpiry <= 0
                                ? 'Vence hoje'
                                : `Vence em ${certificate.daysUntilExpiry}d`}
                            </Badge>
                          ) : null}
                          <span className="text-[11px] text-[var(--pv-muted)]">
                            até {formatDate(certificateEffectiveValidToOf(certificate))}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                  {selectedCertificate && !selectedCertificate.installed ? (
                    <p className="text-[11px] text-[var(--pv-muted)]">
                      Será instalado no Windows ao abrir a sessão.
                    </p>
                  ) : null}
                </div>
              ) : null}

              {selectedClient && method === 'password' ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <KeyRound className="h-4 w-4 text-[var(--pv-accent)]" />
                    Credencial para {selectedClient.name}
                  </div>
                  {clientCredentials.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-[var(--pv-border)] p-4 text-sm text-[var(--pv-muted)]">
                      Nenhuma credencial cadastrada para este cliente neste serviço.
                    </p>
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {clientCredentials.map((credential: Credential) => (
                        <button
                          key={credential.id}
                          type="button"
                          onClick={() => setCredentialId(credential.id)}
                          className={cn(
                            'pv-pressable rounded-xl border p-3.5 text-left',
                            credentialId === credential.id
                              ? 'border-brand-600 bg-[var(--pv-accent-soft)] ring-2 ring-brand-500/40'
                              : 'border-[var(--pv-border)] hover:border-brand-300 hover:bg-[var(--pv-accent-soft)] dark:hover:bg-[var(--pv-accent-soft)]',
                          )}
                          aria-pressed={credentialId === credential.id}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-medium">{credential.label}</span>
                            {credential.isDefault ? <Badge variant="success">Padrao</Badge> : null}
                          </div>
                          <div className="mt-0.5 truncate text-xs text-[var(--pv-muted)]">
                            {credential.username}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}

              <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-[var(--pv-border)] p-3 text-sm transition-colors hover:border-brand-300 hover:bg-[var(--pv-accent-soft)] dark:hover:bg-[var(--pv-accent-soft)]">
                <Checkbox
                  checked={forceNew}
                  onCheckedChange={(checked) => setForceNew(checked === true)}
                />
                Abrir nova sessão mesmo que já exista uma igual
              </label>

              {openSession && !forceNew ? (
                <div className="flex items-center gap-2 rounded-lg border border-[var(--pv-success-border)] bg-[var(--pv-success-soft)] p-3 text-xs text-[var(--pv-success)] dark:border-[var(--pv-success-border)] dark:bg-[var(--pv-success-soft)] dark:text-[var(--pv-success)]">
                  <Sparkles className="h-4 w-4" />
                  Já existe sessão deste cliente; abrir foca a janela.
                </div>
              ) : null}

              {error ? (
                <p role="alert" className="text-sm font-medium text-[var(--pv-danger)]">
                  {error}
                </p>
              ) : null}
            </div>
          </div>
        )}

        <DialogFooter className="shrink-0 sm:items-center sm:justify-between">
          <p className="text-xs text-[var(--pv-muted)]">
            Certificado selecionado explicitamente no handshake TLS.
          </p>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancelar
            </Button>
            <Button onClick={() => void submit()} disabled={busy || !canOpen}>
              {busy ? 'Abrindo…' : 'Abrir portal'}
              <ArrowRight className="h-4 w-4" />
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
