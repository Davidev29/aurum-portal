'use client'

import * as React from 'react'
import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { Activity, Copy, RefreshCw, ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
import { EmitterPageFrame } from '@/components/nfse/emitter-page-frame'
import { PageHeader } from '@/components/page-header'
import { ScreenSkeleton, SectionTitle, StatCard } from '@/components/ui/primitives'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useNfseDiagnostico, useNfseDiagnosticoTestConnection } from '@/lib/nfse-queries'
import { errorMessage } from '@/lib/api'

function sevBadge(sev: string) {
  const s = String(sev).toUpperCase()
  if (s === 'FAIL') return <Badge variant="danger">FAIL</Badge>
  if (s === 'WARN') return <Badge variant="warning">WARN</Badge>
  if (s === 'PASS') return <Badge variant="success">PASS</Badge>
  return <Badge variant="secondary">PENDENTE</Badge>
}

function NfseDiagnosticoContent() {
  const sp = useSearchParams()
  const clientId = sp.get('clientId') ?? ''
  const diag = useNfseDiagnostico(clientId || null)
  const testConn = useNfseDiagnosticoTestConnection()
  const data = diag.data as any

  const copyResumo = async () => {
    if (!data) return
    const resumo = {
      checkedAt: data.checkedAt,
      ambiente: data.ambiente,
      module: data.module,
      prestador: data.prestador,
      xsd: data.xsd,
      readyForPilot: data.readyForPilot,
      blockers: data.blockers,
    }
    await navigator.clipboard.writeText(JSON.stringify(resumo, null, 2))
    toast.success('Resumo copiado')
  }

  const onTest = async () => {
    if (!clientId) return
    try {
      const res: any = await testConn.mutateAsync({ clientId })
      if (res?.ok) toast.success(res.message || 'Conectividade verificada')
      else toast.error(res?.message || 'Falha no teste de conexão')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  return (
    <EmitterPageFrame
      clientId={clientId}
      active="diagnostico"
      isLoading={diag.isLoading}
      skeleton={<ScreenSkeleton variant="detail" />}
    >
      <div className="mx-auto max-w-[1400px] space-y-6 px-6 py-6">
        <PageHeader
          eyebrow="Módulo NFS-e · Diagnóstico"
          title="Diagnóstico e readiness"
          description="Checagens técnicas para piloto: ambiente, certificado, transporte, cadastro fiscal e bloqueios. Falha é explícita; simulado não conta como prova real."
          icon={<Activity className="h-5 w-5" />}
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void diag.refetch()}
                disabled={diag.isFetching}
              >
                <RefreshCw className={`mr-2 h-4 w-4 ${diag.isFetching ? 'animate-spin' : ''}`} />{' '}
                Atualizar
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void onTest()}
                disabled={testConn.isPending || !clientId}
              >
                <ShieldAlert className="mr-2 h-4 w-4" />{' '}
                {testConn.isPending ? 'Testando...' : 'Testar conexão'}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void copyResumo()}
                disabled={!data}
              >
                <Copy className="mr-2 h-4 w-4" /> Copiar resumo
              </Button>
            </div>
          }
        />

        {diag.error ? (
          <Alert variant="danger" title="Erro ao carregar diagnóstico">
            {errorMessage(diag.error)}
          </Alert>
        ) : null}

        {data ? (
          <>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              <StatCard
                label="Módulo"
                value={data.module?.enabled ? 'Habilitado' : 'Desativado'}
                tone={data.module?.enabled ? 'success' : 'danger'}
              />
              <StatCard
                label="Ambiente efetivo"
                value={String(data.ambiente?.default ?? '—').toUpperCase()}
                tone={data.ambiente?.default === 'producao' ? 'warning' : 'brand'}
                hint={data.ambiente?.simulatedTransport ? 'Transporte simulado' : 'Transporte real'}
              />
              <StatCard
                label="Certificados válidos"
                value={String(data.certificate?.count ?? 0)}
                tone={(data.certificate?.count ?? 0) > 0 ? 'success' : 'warning'}
                hint={data.certificate?.label ?? 'Nenhum vinculado'}
              />
              <StatCard
                label="Pronto para piloto"
                value={data.readyForPilot ? 'SIM (técnico)' : 'NÃO'}
                tone={data.readyForPilot ? 'success' : 'danger'}
                hint={`${(data.blockers ?? []).length} bloqueio(s)`}
              />
            </div>

            {(data.blockers?.length ?? 0) > 0 ? (
              <section className="space-y-2">
                <SectionTitle
                  title="Bloqueios e avisos"
                  hint="Itens FAIL bloqueiam operação real; WARN exige evidência/decisão."
                />
                <div className="space-y-2">
                  {data.blockers.map((b: any, i: number) => (
                    <Alert
                      key={i}
                      variant={b.severity === 'FAIL' ? 'danger' : 'warning'}
                      title={`${b.code}`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div>{b.message}</div>
                          {b.action ? (
                            <div className="mt-1 text-xs opacity-80">Ação: {b.action}</div>
                          ) : null}
                        </div>
                        {sevBadge(b.severity)}
                      </div>
                    </Alert>
                  ))}
                </div>
              </section>
            ) : (
              <Alert variant="success" title="Sem bloqueios técnicos detectados">
                Checks automáticos básicos passaram. Isso não substitui o gate de homologação PR e
                evidências oficiais.
              </Alert>
            )}

            <div className="grid gap-4 lg:grid-cols-2">
              <section className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-surface)] p-4">
                <SectionTitle title="Ambiente e transporte" />
                <dl className="mt-3 grid gap-2 text-sm">
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">Ambiente default</dt>
                    <dd>{String(data.ambiente?.default ?? '—')}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">Transporte real</dt>
                    <dd>{data.module?.nfseRealTransportEnabled ? 'Habilitado' : 'Desabilitado'}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">Material mTLS (PFX no cofre)</dt>
                    <dd>{data.transport?.materialDisponivel ? 'Disponível' : 'AUSENTE'}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">Pronto para mTLS</dt>
                    <dd>{data.transport?.prontoParaMtls ? 'Sim' : 'Não'}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">Produção habilitada</dt>
                    <dd>{data.module?.nfseProductionEnabled ? 'Sim' : 'Não'}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">Simulado</dt>
                    <dd>{data.ambiente?.simulatedTransport ? 'Sim' : 'Não'}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">Última verificação</dt>
                    <dd>
                      {data.checkedAt ? new Date(data.checkedAt).toLocaleString('pt-BR') : '—'}
                    </dd>
                  </div>
                </dl>
              </section>

              <section className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-surface)] p-4">
                <SectionTitle title="Cadastro fiscal e XSD" />
                <dl className="mt-3 grid gap-2 text-sm">
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">cMun prestador</dt>
                    <dd>{data.prestador?.cMun ?? '—'}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">UF prestador</dt>
                    <dd>{data.prestador?.uf ?? '—'}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">IM prestador</dt>
                    <dd>{data.prestador?.inscricaoMunicipal ?? '—'}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">Leiaute</dt>
                    <dd>{data.xsd?.leiaute ?? '—'}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[var(--pv-text-muted)]">Validação XSD real</dt>
                    <dd>
                      <Badge variant="warning">Pendente integração</Badge>
                    </dd>
                  </div>
                </dl>
              </section>
            </div>
          </>
        ) : null}
      </div>
    </EmitterPageFrame>
  )
}

export default function NfseDiagnosticoPage() {
  return (
    <Suspense fallback={null}>
      <NfseDiagnosticoContent />
    </Suspense>
  )
}
