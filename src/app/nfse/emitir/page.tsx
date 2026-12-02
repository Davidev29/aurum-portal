'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { FileText, Loader2, Plus, Receipt, Save } from 'lucide-react'
import type { Client, Certificate } from '@shared/types'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useClients, useCertificates } from '@/lib/queries'
import { useNfseProfiles, useNfseTomadores, useNfseStatus } from '@/lib/nfse-queries'
import { useSearchParam } from '@/lib/hooks'
import { AppShell } from '@/components/app-shell'
import { TomadorFormDialog } from '@/components/nfse/tomador-form-dialog'
import { ProfileFormDialog } from '@/components/nfse/profile-form-dialog'
import { NfseEmitterShell } from '@/components/nfse/nfse-emitter-shell'
import { CtribNacCombobox } from '@/components/nfse/ctribnac-combobox'
import { NbsCombobox } from '@/components/nfse/nbs-combobox'
import { CindOpCombobox } from '@/components/nfse/cindop-combobox'
import { CstCombobox } from '@/components/nfse/cst-combobox'
import { CclassTribCombobox } from '@/components/nfse/cclasstrib-combobox'
import { isCclassTribOfCst } from '@shared/nfse-catalogo'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'

import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { ScreenSkeleton } from '@/components/ui/primitives'

import { Alert } from '@/components/ui/alert'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

type OpType = 'padrao' | 'obra' | 'evento' | 'exportacao'

export default function NfseEmitirPage() {
  const router = useRouter()
  const { data: clients } = useClients({ status: 'active' })
  const { data: certificates } = useCertificates({ includeHistory: false })
  const queryClientId = useSearchParam('clientId') ?? ''
  const emitter = useSearchParam('emitter') === '1'
  const [clientId, setClientId] = React.useState('')
  const [tomadorDialogOpen, setTomadorDialogOpen] = React.useState(false)
  const [profileDialogOpen, setProfileDialogOpen] = React.useState(false)
  const [municipio, setMunicipio] = React.useState('')
  const [competencia, setCompetencia] = React.useState('')
  const [certificadoId, setCertificadoId] = React.useState('')
  const [ambiente, setAmbiente] = React.useState('producao')

  const { data: profiles } = useNfseProfiles(clientId || null)
  const { data: tomadores } = useNfseTomadores(clientId || null)
  const { isLoading: statusLoading } = useNfseStatus()

  const [tomadorId, setTomadorId] = React.useState('')
  const [perfilId, setPerfilId] = React.useState('')
  const [cTribNac, setCTribNac] = React.useState('')
  const [cTribMun, setCTribMun] = React.useState('')
  const [nbs, setNbs] = React.useState('')
  const [cIndOp, setCIndOp] = React.useState('')
  const [cst, setCst] = React.useState('')
  const [cClassTrib, setCClassTrib] = React.useState('')
  const [descricao, setDescricao] = React.useState('')

  const [vServ, setVServ] = React.useState('')
  const [descIncond, setDescIncond] = React.useState('')
  const [deducao, setDeducao] = React.useState('')
  const [iss, setIss] = React.useState('')
  const [retIss, setRetIss] = React.useState('')
  const [inss, setInss] = React.useState('')
  const [irrf, setIrrf] = React.useState('')

  const [opType, setOpType] = React.useState<OpType>('padrao')
  const [obraCno, setObraCno] = React.useState('')
  const [eventoNome, setEventoNome] = React.useState('')
  const [comExtMoeda, setComExtMoeda] = React.useState('')

  const [previewOpen, setPreviewOpen] = React.useState(false)
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    if (queryClientId) setClientId(queryClientId)
  }, [queryClientId])

  const clienteSelecionado = React.useMemo(
    () => (clients ?? []).find((c: Client) => c.id === clientId) ?? null,
    [clients, clientId],
  )

  const clientCerts = React.useMemo(
    () => (certificates ?? []).filter((c: Certificate) => !clientId || c.clientId === clientId),
    [certificates, clientId],
  )

  const totalNota = React.useMemo(() => {
    const v = parseFloat(vServ.replace(',', '.')) || 0
    const d = parseFloat(descIncond.replace(',', '.')) || 0
    return (v - d).toFixed(2)
  }, [vServ, descIncond])

  React.useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === 'Enter') {
        e.preventDefault()
        void emitir()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const preview = async () => {
    setBusy(true)
    try {
      await aurumBitPortal().nfse?.preview?.({
        clientId,
        municipio,
        competencia,
        certificadoId,
        ambiente,
        tomadorId,
        perfilId,
        cTribNac,
        cTribMun,
        nbs,
        cIndOp,
        cst,
        cClassTrib,
        descricao,
        valores: { vServ, descIncond, deducao, iss, retIss, inss, irrf },
        opType,
      })
      setPreviewOpen(true)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const emitir = async () => {
    setBusy(true)
    try {
      await aurumBitPortal().nfse?.emitir?.({
        clientId,
        municipio,
        competencia,
        certificadoId,
        ambiente,
        tomadorId,
        perfilId,
        cTribNac,
        cTribMun,
        nbs,
        cIndOp,
        cst,
        cClassTrib,
        descricao,
        valores: { vServ, descIncond, deducao, iss, retIss, inss, irrf },
        opType,
        obra: opType === 'obra' ? { cno: obraCno } : undefined,
        evento: opType === 'evento' ? { nome: eventoNome } : undefined,
        comExt: opType === 'exportacao' ? { moeda: comExtMoeda } : undefined,
      })
      toast.success('Emissão solicitada.')
      router.push(
        emitter
          ? `/nfse/painel?clientId=${encodeURIComponent(clientId)}&emitter=1&view=notas`
          : '/nfse',
      )
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const profileList = (profiles ?? []) as Array<{ id?: string; name?: string; version?: number }>
  const tomadorList = (tomadores ?? []) as Array<{ id?: string; nome?: string; documento?: string }>

  if (statusLoading) {
    const skeleton = (
      <>
        <PageHeader title="Emissão rápida" icon={<FileText className="h-5 w-5" />} />
        <ScreenSkeleton variant="detail" />
      </>
    )
    return emitter ? (
      <NfseEmitterShell clientId={clientId} active="emitir">
        {skeleton}
      </NfseEmitterShell>
    ) : (
      <AppShell>{skeleton}</AppShell>
    )
  }

  const content = (
    <>
      {!emitter ? (
        <PageHeader
          eyebrow="Módulo NFS-e"
          title="Emissão rápida"
          description="Emita uma NFS-e com dados fiscais sugeridos. Ctrl+Enter envia."
          icon={<FileText className="h-5 w-5" />}
          actions={
            <>
              <Button variant="secondary" onClick={() => void preview()} disabled={busy}>
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <FileText className="h-4 w-4" />
                )}
                Prévia fiscal
              </Button>
              <Button onClick={() => void emitir()} disabled={busy}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                Emitir
              </Button>
            </>
          }
        />
      ) : null}

      {/* 1 contexto */}
      <section className="mb-4 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
        <h3 className="mb-3 text-sm font-semibold">① Contexto</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold">Cliente prestador</label>
            {queryClientId ? (
              <div className="flex h-11 items-center rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-3 text-sm">
                {clienteSelecionado?.name ?? 'Cliente selecionado'}
              </div>
            ) : (
              <Select value={clientId} onChange={(e) => setClientId(e.target.value)}>
                <option value="">Selecione</option>
                {(clients ?? []).map((c: Client) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Município emissor</label>
            <Input
              value={municipio}
              onChange={(e) => setMunicipio(e.target.value)}
              placeholder="3550308"
              aria-label="Município"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Competência</label>
            <Input
              type="month"
              value={competencia}
              onChange={(e) => setCompetencia(e.target.value)}
              aria-label="Competência"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Certificado</label>
            <Select value={certificadoId} onChange={(e) => setCertificadoId(e.target.value)}>
              <option value="">Selecione</option>
              {clientCerts.map((c: Certificate) => (
                <option key={c.id} value={c.id}>
                  {c.holderName ?? c.id}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Ambiente</label>
            <Select value={ambiente} onChange={(e) => setAmbiente(e.target.value)}>
              <option value="producao">Produção</option>
              <option value="homologacao">Homologação</option>
            </Select>
          </div>
        </div>
      </section>

      {/* 2 tomador */}
      <section className="mb-4 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
        <h3 className="mb-3 text-sm font-semibold">② Tomador</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold">Tomador</label>
            <div className="flex gap-2">
              <Select
                value={tomadorId}
                onChange={(e) => setTomadorId(e.target.value)}
                className="flex-1"
              >
                <option value="">Selecione</option>
                {tomadorList.map((t) => (
                  <option key={t.id} value={t.id ?? ''}>
                    {t.nome ?? t.id}
                  </option>
                ))}
              </Select>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setTomadorDialogOpen(true)}
                disabled={!clientId}
              >
                <Plus className="h-4 w-4" />
                Novo tomador
              </Button>
            </div>
          </div>
        </div>
        {!clientId ? (
          <p className="mt-2 text-xs text-[var(--pv-muted)]">
            Selecione um cliente para listar tomadores.
          </p>
        ) : tomadorList.length === 0 ? (
          <p className="mt-2 text-xs text-[var(--pv-muted)]">Nenhum tomador cadastrado.</p>
        ) : null}
      </section>

      {/* 3 serviço */}
      <section className="mb-4 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
        <h3 className="mb-3 text-sm font-semibold">③ Serviço</h3>
        <div className="mb-3 flex flex-wrap gap-2">
          {(['padrao', 'obra', 'evento', 'exportacao'] as OpType[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setOpType(t)}
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                opType === t
                  ? 'bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
                  : 'bg-[var(--pv-panel-2)] text-[var(--pv-muted)]'
              }`}
            >
              {t === 'padrao'
                ? 'Serviço padrão'
                : t === 'obra'
                  ? 'Obra'
                  : t === 'evento'
                    ? 'Evento'
                    : 'Exportação'}
            </button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold">Perfil</label>
            <div className="flex gap-2">
              <Select
                value={perfilId}
                onChange={(e) => setPerfilId(e.target.value)}
                className="flex-1"
              >
                <option value="">Selecione</option>
                {profileList.map((p) => (
                  <option key={p.id} value={p.id ?? ''}>
                    {p.name ?? p.id} {p.version ? `v${p.version}` : ''}
                  </option>
                ))}
              </Select>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setProfileDialogOpen(true)}
                disabled={!clientId}
              >
                <Plus className="h-4 w-4" />
                Novo perfil
              </Button>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">cTribNac</label>
            <CtribNacCombobox value={cTribNac} onChange={(value) => setCTribNac(value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">cTribMun</label>
            <Input
              value={cTribMun}
              onChange={(e) => setCTribMun(e.target.value)}
              placeholder="0012"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">NBS</label>
            <NbsCombobox value={nbs} onChange={(value) => setNbs(value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">cIndOp</label>
            <CindOpCombobox value={cIndOp} onChange={(value) => setCIndOp(value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">CST</label>
            <CstCombobox
              value={cst}
              onChange={(value, option) => {
                setCst(value)
                if (option && cClassTrib && !isCclassTribOfCst(cClassTrib, value)) {
                  setCClassTrib('')
                }
              }}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">cClassTrib</label>
            <CclassTribCombobox
              value={cClassTrib}
              cst={cst}
              onChange={(value, option) => {
                setCClassTrib(value)
                if (option && option.cst !== cst) {
                  setCst(option.cst)
                }
              }}
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <label className="mb-1 block text-xs font-semibold">Descrição</label>
            <Textarea
              value={descricao}
              onChange={(e) => setDescricao(e.target.value)}
              placeholder="Descrição do serviço"
            />
          </div>
        </div>

        {/* dynamic sections */}
        {opType === 'obra' ? (
          <div className="mt-3 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
            <p className="mb-2 text-xs font-semibold">Obra</p>
            <Input
              value={obraCno}
              onChange={(e) => setObraCno(e.target.value)}
              placeholder="CNO/CEI"
              aria-label="CNO/CEI"
            />
          </div>
        ) : null}
        {opType === 'evento' ? (
          <div className="mt-3 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
            <p className="mb-2 text-xs font-semibold">Evento</p>
            <Input
              value={eventoNome}
              onChange={(e) => setEventoNome(e.target.value)}
              placeholder="Nome do evento"
              aria-label="Nome do evento"
            />
          </div>
        ) : null}
        {opType === 'exportacao' ? (
          <div className="mt-3 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
            <p className="mb-2 text-xs font-semibold">Comércio exterior</p>
            <Input
              value={comExtMoeda}
              onChange={(e) => setComExtMoeda(e.target.value)}
              placeholder="Moeda"
              aria-label="Moeda"
            />
          </div>
        ) : null}
      </section>

      {/* 4 valores */}
      <section className="mb-4 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
        <h3 className="mb-3 text-sm font-semibold">④ Valores</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs font-semibold">Serviço</label>
            <Input
              value={vServ}
              onChange={(e) => setVServ(e.target.value)}
              placeholder="10000,00"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Desc. incond.</label>
            <Input
              value={descIncond}
              onChange={(e) => setDescIncond(e.target.value)}
              placeholder="0,00"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Dedução</label>
            <Input
              value={deducao}
              onChange={(e) => setDeducao(e.target.value)}
              placeholder="0,00"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">ISS</label>
            <Input value={iss} onChange={(e) => setIss(e.target.value)} placeholder="500,00" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Ret. ISS</label>
            <Input value={retIss} onChange={(e) => setRetIss(e.target.value)} placeholder="0,00" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">INSS</label>
            <Input value={inss} onChange={(e) => setInss(e.target.value)} placeholder="0,00" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">IRRF</label>
            <Input value={irrf} onChange={(e) => setIrrf(e.target.value)} placeholder="0,00" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Total da nota</label>
            <Input value={totalNota} readOnly aria-label="Total da nota" />
          </div>
        </div>
      </section>

      <p className="mb-3 text-xs text-[var(--pv-muted)]">
        Catálogo congelado exibido quando disponível. Use Ctrl+Enter para enviar.
      </p>

      <TomadorFormDialog
        open={tomadorDialogOpen}
        onOpenChange={setTomadorDialogOpen}
        clientId={clientId}
        onSaved={(tomador) => {
          setTomadorId(tomador.id)
        }}
      />
      <ProfileFormDialog
        open={profileDialogOpen}
        onOpenChange={setProfileDialogOpen}
        clientId={clientId}
        clientName={clienteSelecionado?.name}
        onSaved={(profile) => {
          setPerfilId(profile.id)
        }}
      />

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Prévia fiscal</DialogTitle>
            <DialogDescription>Confirme os dados antes de emitir.</DialogDescription>
          </DialogHeader>
          <div className="text-sm">
            <p>Cliente: {clientId || '—'}</p>
            <p>Tomador: {tomadorId || '—'}</p>
            <p>Competência: {competencia || '—'}</p>
            <p>Total: {totalNota}</p>
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setPreviewOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={() => void emitir()} disabled={busy}>
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Receipt className="h-4 w-4" />
              )}
              Emitir (Ctrl+Enter)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Alert variant="info">
        Emissão delega ao módulo NFS-e quando disponível; preview/emitir podem falhar até o backend
        ser implementado.
      </Alert>
    </>
  )

  if (emitter) {
    return (
      <NfseEmitterShell clientId={clientId} active="emitir">
        {content}
      </NfseEmitterShell>
    )
  }

  return <AppShell>{content}</AppShell>
}
