'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { FileUp, Loader2, Pencil, SlidersHorizontal } from 'lucide-react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useNfseInvalidate, useNfseTaxSettings } from '@/lib/nfse-queries'
import { SIMPLES_SISTEMATICAS } from '@shared/nfse-tributos'
import { origemRotulo, parseNfseXml, type NfseXmlImport } from '@/lib/nfse-xml-import'
import {
  findCclassTrib,
  findCindOp,
  findCst,
  isCclassTribOfCst,
  isConstrucaoCivilCode,
  normalizeCclassTrib,
  normalizeCindOp,
  normalizeCst,
  normalizeCtribNac,
  normalizeNbs,
} from '@shared/nfse-catalogo'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Field, Input, Textarea } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { CtribNacCombobox } from '@/components/nfse/ctribnac-combobox'
import { NbsCombobox } from '@/components/nfse/nbs-combobox'
import { CindOpCombobox } from '@/components/nfse/cindop-combobox'
import { CstCombobox } from '@/components/nfse/cst-combobox'
import { CclassTribCombobox } from '@/components/nfse/cclasstrib-combobox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

export interface ProfileFormValues {
  name: string
  slug: string
  cTribNac: string
  cTribMun: string
  nbs: string
  cIndOp: string
  cst: string
  cClassTrib: string
  aliquotaIss: string
  pisAliq: string
  cofinsAliq: string
  csllAliq: string
  irrfAliq: string
  inssAliq: string
  issRetidoAliq: string
  issRetidoPadrao: boolean
  descricaoPadrao: string
  validFrom: string
  construcaoCivil: boolean
  obraCno: string
  obraInscricaoImobiliaria: string
  obraCep: string
  obraLogradouro: string
  obraNumero: string
  obraComplemento: string
  obraBairro: string
  obraCidade: string
  obraCmun: string
  obraUf: string
}

/** Identificação do perfil quando o diálogo é usado para edição. */
export interface ProfileEditTarget {
  id: string
  name: string
  slug: string
}

/** Versão carregada do cadastro para preencher o formulário na edição. */
export interface ProfileVersionLike {
  id?: string
  version?: number
  validFrom?: string | null
  validTo?: string | null
  payloadJson?: Record<string, unknown> | null
}

const EMPTY: ProfileFormValues = {
  name: '',
  slug: '',
  cTribNac: '',
  cTribMun: '',
  nbs: '',
  cIndOp: '',
  cst: '',
  cClassTrib: '',
  aliquotaIss: '',
  pisAliq: '',
  cofinsAliq: '',
  csllAliq: '',
  irrfAliq: '',
  inssAliq: '',
  issRetidoAliq: '',
  issRetidoPadrao: false,
  descricaoPadrao: '',
  validFrom: new Date().toISOString().slice(0, 7),
  construcaoCivil: false,
  obraCno: '',
  obraInscricaoImobiliaria: '',
  obraCep: '',
  obraLogradouro: '',
  obraNumero: '',
  obraComplemento: '',
  obraBairro: '',
  obraCidade: '',
  obraCmun: '',
  obraUf: '',
}

function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function asText(value: unknown): string {
  return value === null || value === undefined ? '' : String(value)
}

/** Converte a última versão salva + a identificação do perfil em valores do form. */
function formFromProfile(
  profile: ProfileEditTarget,
  version: ProfileVersionLike | null,
): ProfileFormValues {
  const payload = asRecord(version?.payloadJson)
  const retencoes = asRecord(payload.retencoes)
  const obra = asRecord(payload.construcaoCivil)
  const endereco = asRecord(obra.endereco)
  return {
    ...EMPTY,
    name: profile.name ?? '',
    slug: profile.slug ?? '',
    validFrom: String(version?.validFrom ?? '').slice(0, 7) || EMPTY.validFrom,
    cTribNac: asText(payload.cTribNac),
    cTribMun: asText(payload.cTribMun),
    nbs: asText(payload.nbs),
    cIndOp: asText(payload.cIndOp),
    cst: asText(payload.cst),
    cClassTrib: asText(payload.cClassTrib),
    aliquotaIss: asText(payload.aliquotaIss),
    pisAliq: asText(retencoes.pisAliq),
    cofinsAliq: asText(retencoes.cofinsAliq),
    csllAliq: asText(retencoes.csllAliq),
    irrfAliq: asText(retencoes.irrfAliq),
    inssAliq: asText(retencoes.inssAliq),
    issRetidoAliq: asText(retencoes.issRetidoAliq),
    issRetidoPadrao: retencoes.issRetidoPadrao === true,
    descricaoPadrao: asText(payload.descricaoPadrao),
    construcaoCivil: Boolean(payload.construcaoCivil),
    obraCno: asText(obra.cno),
    obraInscricaoImobiliaria: asText(obra.inscricaoImobiliaria),
    obraCep: asText(endereco.cep),
    obraLogradouro: asText(endereco.logradouro),
    obraNumero: asText(endereco.numero),
    obraComplemento: asText(endereco.complemento),
    obraBairro: asText(endereco.bairro),
    obraCidade: asText(endereco.cidade),
    obraCmun: asText(endereco.cMun),
    obraUf: asText(endereco.uf),
  }
}

export function ProfileFormDialog({
  open,
  onOpenChange,
  clientId,
  clientName,
  profile,
  version,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  clientId: string
  clientName?: string
  /** Quando informado, o diálogo edita este perfil em vez de criar um novo. */
  profile?: ProfileEditTarget | null
  /** Última versão do perfil — usada para preencher o formulário na edição. */
  version?: ProfileVersionLike | null
  onSaved?: (profile: { id: string; name: string }) => void
}) {
  const invalidate = useNfseInvalidate()
  const { data: taxSettings } = useNfseTaxSettings(open ? clientId : null)
  const [form, setForm] = React.useState<ProfileFormValues>(EMPTY)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [xmlPreview, setXmlPreview] = React.useState<NfseXmlImport | null>(null)
  const [xmlBusy, setXmlBusy] = React.useState(false)
  const xmlInputRef = React.useRef<HTMLInputElement>(null)

  // Sistemática IBS/CBS herdada do cadastro da empresa (aba "Alíquotas e
  // regime"). O perfil NÃO pergunta: só exibe e grava o valor herdado.
  const sistematicaEmpresa =
    (taxSettings as { simplesSistematica?: string | null } | undefined)?.simplesSistematica ||
    'simples_das'
  const sistematicaInfo =
    SIMPLES_SISTEMATICAS.find((s) => s.value === sistematicaEmpresa) ?? SIMPLES_SISTEMATICAS[0]!

  React.useEffect(() => {
    setError(null)
    setXmlPreview(null)
    if (!open) {
      setForm(EMPTY)
      return
    }
    setForm(profile ? formFromProfile(profile, version ?? null) : EMPTY)
    // profile/version são recriados a cada render; as chaves estáveis são os ids.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, profile?.id, version?.id])

  const set = <K extends keyof ProfileFormValues>(key: K, value: ProfileFormValues[K]) =>
    setForm((current) => ({ ...current, [key]: value }))

  const cIndOpDetail = form.cIndOp.length === 6 ? findCindOp(form.cIndOp) : null
  const cstDetail = form.cst.length === 3 ? findCst(form.cst) : null
  const cClassTribDetail = form.cClassTrib.length === 6 ? findCclassTrib(form.cClassTrib) : null
  const cstMismatch =
    form.cst.length === 3 &&
    form.cClassTrib.length === 6 &&
    !isCclassTribOfCst(form.cClassTrib, form.cst)

  const importarXml = async (file: File) => {
    if (file.size > 2 * 1024 * 1024) {
      setError('XML acima de 2 MB — recusado por segurança.')
      return
    }
    setXmlBusy(true)
    try {
      const text = await file.text()
      const parsed = parseNfseXml(text)
      setXmlPreview(parsed)
      if (!parsed.mapeados.length) {
        setError('Nenhum campo aproveitável encontrado neste XML.')
      }
    } catch {
      setError('Não foi possível ler o XML.')
    } finally {
      setXmlBusy(false)
      if (xmlInputRef.current) xmlInputRef.current.value = ''
    }
  }

  const aplicarXml = () => {
    const xml = xmlPreview
    if (!xml) return
    // Parametrização automática restrita ao enquadramento fiscal (códigos).
    // Alíquotas, retenções e descrição são escolha manual — o XML serve de referência.
    const s = xml.servico
    if (s.cTribNac) {
      set('cTribNac', s.cTribNac)
      if (/^07/.test(s.cTribNac.replace(/\D/g, ''))) set('construcaoCivil', true)
    }
    if (s.cTribMun) set('cTribMun', s.cTribMun)
    if (s.nbs) set('nbs', s.nbs)
    if (s.cIndOp) set('cIndOp', s.cIndOp)
    if (s.cst) set('cst', s.cst)
    if (s.cClassTrib) set('cClassTrib', s.cClassTrib)
    setXmlPreview(null)
    toast.success('Enquadramento fiscal aplicado — alíquotas e descrição são manuais.')
  }

  const submit = async () => {
    if (!form.name.trim()) {
      setError('Informe o nome do perfil.')
      return
    }
    if (!normalizeCtribNac(form.cTribNac)) {
      setError('Informe o código de tributação nacional (cTribNac).')
      return
    }
    if (form.cIndOp && normalizeCindOp(form.cIndOp).length !== 6) {
      setError('cIndOp deve ter 6 dígitos.')
      return
    }
    if (form.cst && normalizeCst(form.cst).length !== 3) {
      setError('CST deve ter 3 dígitos.')
      return
    }
    if (form.cClassTrib && normalizeCclassTrib(form.cClassTrib).length !== 6) {
      setError('cClassTrib deve ter 6 dígitos.')
      return
    }
    if (form.cst && form.cClassTrib && !isCclassTribOfCst(form.cClassTrib, form.cst)) {
      setError(`cClassTrib ${form.cClassTrib} não pertence ao CST ${form.cst}.`)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const name = form.name.trim()
      const slug = form.slug.trim() || slugify(name)
      const validFrom = `${form.validFrom || new Date().toISOString().slice(0, 7)}-01`
      const payloadJson = {
        cTribNac: normalizeCtribNac(form.cTribNac),
        cTribMun: form.cTribMun.trim() || null,
        nbs: normalizeNbs(form.nbs) || null,
        cIndOp: normalizeCindOp(form.cIndOp) || null,
        cst: normalizeCst(form.cst) || null,
        cClassTrib: normalizeCclassTrib(form.cClassTrib) || null,
        aliquotaIss: form.aliquotaIss.trim() || null,
        simplesSistematica: sistematicaEmpresa,
        regimeTributario:
          (taxSettings as { regimeTributario?: string | null } | undefined)?.regimeTributario ??
          'simples_nacional',
        retencoes: {
          pisAliq: form.pisAliq.trim() || null,
          cofinsAliq: form.cofinsAliq.trim() || null,
          csllAliq: form.csllAliq.trim() || null,
          irrfAliq: form.irrfAliq.trim() || null,
          inssAliq: form.inssAliq.trim() || null,
          issRetidoAliq: form.issRetidoAliq.trim() || null,
          issRetidoPadrao: form.issRetidoPadrao,
        },
        descricaoPadrao: form.descricaoPadrao.trim() || null,
        construcaoCivil: form.construcaoCivil
          ? {
              cno: form.obraCno.trim() || null,
              inscricaoImobiliaria: form.obraInscricaoImobiliaria.trim() || null,
              endereco: {
                cep: form.obraCep.trim() || null,
                logradouro: form.obraLogradouro.trim() || null,
                numero: form.obraNumero.trim() || null,
                complemento: form.obraComplemento.trim() || null,
                bairro: form.obraBairro.trim() || null,
                cidade: form.obraCidade.trim() || null,
                cMun: form.obraCmun.replace(/\D/g, '') || null,
                uf: form.obraUf.trim() || null,
              },
            }
          : null,
      }

      if (profile) {
        // Edição preserva o histórico: identificação é atualizada e uma nova
        // versão é registrada com a vigência informada.
        await aurumBitPortal().nfse?.profiles?.update?.({ id: profile.id, name, slug })
        await aurumBitPortal().nfse?.profiles?.createVersion?.({
          profileId: profile.id,
          validFrom,
          payloadJson,
        })
        toast.success('Perfil atualizado e nova versão registrada.')
        await invalidate()
        onSaved?.({ id: profile.id, name })
      } else {
        const created = (await aurumBitPortal().nfse?.profiles?.create?.({
          clientId,
          name,
          slug,
        })) as { id?: string; name?: string } | undefined
        if (!created?.id) throw new Error('Perfil criado sem identificador.')
        await aurumBitPortal().nfse?.profiles?.createVersion?.({
          profileId: created.id,
          validFrom,
          payloadJson,
        })
        toast.success('Perfil de serviço criado com a versão vigente.')
        await invalidate()
        onSaved?.({ id: created.id, name: created.name ?? name })
      }
      onOpenChange(false)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] max-w-3xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b border-[var(--pv-border)] px-5 py-4 pr-14 sm:px-6 sm:py-5">
          <DialogTitle className="flex items-center gap-2">
            {profile ? (
              <Pencil className="h-4 w-4" aria-hidden="true" />
            ) : (
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            )}
            {profile ? 'Editar perfil de serviço' : 'Novo perfil de serviço'}
          </DialogTitle>
          <DialogDescription>
            {clientName ? (
              <>
                Você está parametrizando em nome de <strong>{clientName}</strong>.{' '}
              </>
            ) : null}
            {profile
              ? 'A edição preserva o histórico: uma nova versão é registrada com a vigência informada.'
              : 'Esta criação será registrada com seu usuário e horário.'}
          </DialogDescription>
        </DialogHeader>

        <div className="pv-scroll flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6 sm:py-6">
          <form
            id="nfse-profile-form"
            className="grid gap-6"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            {error ? (
              <p
                role="alert"
                className="rounded-[var(--pv-radius-control)] border border-[var(--pv-danger)] bg-[var(--pv-danger)]/5 p-3 text-sm font-medium text-[var(--pv-danger)]"
              >
                {error}
              </p>
            ) : null}

            <div className="rounded-[var(--pv-radius-panel)] border border-dashed border-[var(--pv-border-strong)] bg-[var(--pv-panel-2)]/50 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold">Preencher a partir de XML</p>
                  <p className="mt-0.5 text-xs leading-relaxed text-[var(--pv-muted)]">
                    Anexe o XML de uma nota já emitida: o perfil herda o enquadramento fiscal
                    (cTribNac, NBS, CST/cClassTrib/cIndOp). Alíquotas e descrição você escolhe
                    manualmente. Nada sai da máquina até você salvar.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => xmlInputRef.current?.click()}
                  disabled={xmlBusy}
                  className="h-10 shrink-0 px-4"
                >
                  {xmlBusy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <FileUp className="h-4 w-4" />
                  )}
                  Escolher XML
                </Button>
                <input
                  ref={xmlInputRef}
                  type="file"
                  accept=".xml,text/xml"
                  className="sr-only"
                  aria-label="Escolher XML de NFS-e"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) void importarXml(f)
                  }}
                />
              </div>
              {xmlPreview ? (
                <div className="pv-anim-fade-up mt-4 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold uppercase tracking-wide text-[var(--pv-muted)]">
                      Origem
                    </span>
                    <Badge variant="outline">{origemRotulo(xmlPreview.origem)}</Badge>
                    <span className="pv-num text-xs text-[var(--pv-muted)]">
                      {xmlPreview.mapeados.filter((m) => m.auto).length} aplicado(s) ·{' '}
                      {xmlPreview.mapeados.filter((m) => !m.auto).length} manual(is)
                    </span>
                  </div>
                  {xmlPreview.mapeados.some((m) => m.auto) ? (
                    <>
                      <p className="mt-2 text-[11px] font-bold uppercase tracking-wide text-[var(--pv-success)]">
                        Aplicados ao perfil
                      </p>
                      <dl className="mt-1 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
                        {xmlPreview.mapeados
                          .filter((m) => m.auto)
                          .map((m, i) => (
                            <div key={i} className="flex min-w-0 justify-between gap-2">
                              <dt className="shrink-0 text-[var(--pv-muted)]">{m.rotulo}</dt>
                              <dd className="truncate font-semibold" title={m.valor}>
                                {m.valor}
                              </dd>
                            </div>
                          ))}
                      </dl>
                    </>
                  ) : null}
                  {xmlPreview.mapeados.some((m) => !m.auto) ? (
                    <>
                      <p className="mt-2 text-[11px] font-bold uppercase tracking-wide text-[var(--pv-muted)]">
                        Referência — preencher manualmente
                      </p>
                      <dl className="mt-1 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
                        {xmlPreview.mapeados
                          .filter((m) => !m.auto && m.rotulo !== 'Descrição')
                          .slice(0, 8)
                          .map((m, i) => (
                            <div key={i} className="flex min-w-0 justify-between gap-2">
                              <dt className="shrink-0 text-[var(--pv-muted)]">{m.rotulo}</dt>
                              <dd className="truncate font-semibold" title={m.valor}>
                                {m.valor}
                              </dd>
                            </div>
                          ))}
                      </dl>
                    </>
                  ) : null}
                  {xmlPreview.avisos.map((a, i) => (
                    <p key={i} className="mt-1.5 text-xs leading-relaxed text-[var(--pv-warning)]">
                      {a}
                    </p>
                  ))}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      className="h-9"
                      onClick={aplicarXml}
                      disabled={!xmlPreview.mapeados.some((m) => m.auto)}
                    >
                      Aplicar códigos fiscais
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="h-9"
                      onClick={() => setXmlPreview(null)}
                    >
                      Descartar
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>

            <section
              aria-labelledby="nfse-perfil-ident"
              className="rounded-[var(--pv-radius-panel)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-5 sm:p-6"
            >
              <h3 id="nfse-perfil-ident" className="text-sm font-bold">
                01 — Identificação
              </h3>
              <p className="mt-1 text-xs text-[var(--pv-muted)]">
                Nome, slug e vigência do perfil.
              </p>
              <div className="mt-4 grid gap-4 sm:grid-cols-2 sm:gap-5">
                <Field label="Nome do perfil" required>
                  <Input
                    value={form.name}
                    onChange={(event) => set('name', event.target.value)}
                    placeholder="Consultoria fiscal mensal"
                    autoFocus
                  />
                </Field>
                <Field label="Slug" hint="Gerado automaticamente se vazio.">
                  <Input
                    value={form.slug}
                    onChange={(event) => set('slug', event.target.value)}
                    placeholder="consultoria-fiscal"
                  />
                </Field>
                <Field label="Vigência a partir de" hint="Competência (AAAA-MM).">
                  <Input
                    type="month"
                    value={form.validFrom}
                    onChange={(event) => set('validFrom', event.target.value)}
                  />
                </Field>
                <Field label="Alíquota ISS (%)">
                  <Input
                    value={form.aliquotaIss}
                    onChange={(event) => set('aliquotaIss', event.target.value)}
                    inputMode="decimal"
                    placeholder="5,00"
                  />
                </Field>
              </div>
            </section>

            <section
              aria-labelledby="nfse-perfil-enq"
              className="rounded-[var(--pv-radius-panel)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-5 sm:p-6"
            >
              <h3 id="nfse-perfil-enq" className="text-sm font-bold">
                02 — Enquadramento fiscal
              </h3>
              <p className="mt-1 text-xs text-[var(--pv-muted)]">
                cTribNac, cTribMun e NBS usados na emissão municipal.
              </p>
              <div className="mt-4 grid gap-4 sm:grid-cols-2 sm:gap-5">
                <div className="sm:col-span-2">
                  <Field
                    label="cTribNac"
                    required
                    hint="Sugestão conforme digita; auto-formatado no padrão 00.00.00."
                  >
                    <CtribNacCombobox
                      value={form.cTribNac}
                      onChange={(value, option) => {
                        set('cTribNac', value)
                        if (option?.construcaoCivil || isConstrucaoCivilCode(value)) {
                          set('construcaoCivil', true)
                        }
                      }}
                      aria-label="Código de tributação nacional"
                    />
                  </Field>
                </div>
                <Field label="cTribMun" hint="Código municipal, quando houver.">
                  <Input
                    value={form.cTribMun}
                    onChange={(event) => set('cTribMun', event.target.value)}
                    placeholder="0012"
                  />
                </Field>
                <Field label="NBS" hint="NBS 2.0, 9 dígitos; sugestão conforme digita.">
                  <NbsCombobox value={form.nbs} onChange={(value) => set('nbs', value)} />
                </Field>
              </div>
            </section>

            <section
              aria-labelledby="nfse-perfil-ibs"
              className="rounded-[var(--pv-radius-panel)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-5 sm:p-6"
            >
              <h3 id="nfse-perfil-ibs" className="text-sm font-bold">
                03 — IBS / CBS
              </h3>
              <p className="mt-1 text-xs text-[var(--pv-muted)]">
                cIndOp, CST e cClassTrib da reforma tributária. O cClassTrib é filtrado pelo CST
                quando preenchido.
              </p>
              <div className="mt-4 grid gap-4 sm:grid-cols-2 sm:gap-5">
                <div className="sm:col-span-2">
                  <Field
                    label="cIndOp"
                    hint="Indicador da operação (6 dígitos, sem máscara). Sugestão conforme digita."
                  >
                    <CindOpCombobox
                      value={form.cIndOp}
                      onChange={(value) => set('cIndOp', value)}
                      aria-label="Código indicador da operação"
                    />
                  </Field>
                  {cIndOpDetail ? (
                    <p className="mt-2 text-xs leading-relaxed text-[var(--pv-muted)]">
                      {cIndOpDetail.nome} · {cIndOpDetail.dispositivoLegal}
                    </p>
                  ) : null}
                </div>
                <div>
                  <Field label="CST" hint="3 dígitos.">
                    <CstCombobox
                      value={form.cst}
                      onChange={(value, option) => {
                        set('cst', value)
                        if (
                          option &&
                          form.cClassTrib &&
                          !isCclassTribOfCst(form.cClassTrib, value)
                        ) {
                          set('cClassTrib', '')
                        }
                      }}
                      aria-label="Código de situação tributária"
                    />
                  </Field>
                  {cstDetail ? (
                    <p className="mt-2 text-xs text-[var(--pv-muted)]">{cstDetail.descricao}</p>
                  ) : null}
                </div>
                <div>
                  <Field label="cClassTrib" hint="6 dígitos; filtrado pelo CST quando preenchido.">
                    <CclassTribCombobox
                      value={form.cClassTrib}
                      cst={form.cst}
                      onChange={(value, option) => {
                        set('cClassTrib', value)
                        if (option && option.cst !== form.cst) {
                          set('cst', option.cst)
                        }
                      }}
                      aria-label="Código de classificação tributária"
                    />
                  </Field>
                  {cClassTribDetail ? (
                    <p className="mt-2 text-xs text-[var(--pv-muted)]">
                      CST {cClassTribDetail.cst} · {cClassTribDetail.descricaoCst}
                    </p>
                  ) : null}
                </div>
              </div>
              {cstMismatch ? (
                <p role="alert" className="mt-3 text-xs font-medium text-[var(--pv-danger)]">
                  cClassTrib {form.cClassTrib} não pertence ao CST {form.cst}.
                </p>
              ) : null}
            </section>

            <section
              aria-labelledby="nfse-perfil-desc"
              className="rounded-[var(--pv-radius-panel)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-5 sm:p-6"
            >
              <h3 id="nfse-perfil-desc" className="text-sm font-bold">
                04 — Descrição e sistemática IBS/CBS
              </h3>
              <p className="mt-1 text-xs text-[var(--pv-muted)]">
                Texto padrão + sistemática herdada da empresa (aba Alíquotas e regime).
              </p>
              <div className="mt-4 grid gap-4 sm:grid-cols-2 sm:gap-5">
                <div className="sm:col-span-2">
                  <Field label="Descrição padrão do serviço">
                    <Textarea
                      value={form.descricaoPadrao}
                      onChange={(event) => set('descricaoPadrao', event.target.value)}
                      placeholder="Assessoria tributária mensal — competência …"
                    />
                  </Field>
                </div>
                <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)]/40 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold uppercase tracking-wide text-[var(--pv-muted)]">
                      Sistemática herdada da empresa
                    </span>
                    <Badge variant="outline">{sistematicaInfo.titulo}</Badge>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--pv-muted)]">
                    {sistematicaInfo.descricao} Para trocar, ajuste na aba Tributária do cadastro da
                    empresa — o perfil acompanha automaticamente.
                  </p>
                </div>
              </div>
            </section>

            <section
              aria-labelledby="nfse-perfil-obra"
              className="rounded-[var(--pv-radius-panel)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-5 sm:p-6"
            >
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <h3 id="nfse-perfil-obra" className="text-sm font-bold">
                    05 — Obra
                  </h3>
                  <p className="mt-1 text-xs text-[var(--pv-muted)]">
                    Ative quando o serviço for de obra (cTribNac 07.x). Preencha os dados exigidos
                    pelo portal.
                  </p>
                </div>
                <Switch
                  checked={form.construcaoCivil}
                  onCheckedChange={(checked) => set('construcaoCivil', checked === true)}
                  aria-label="Indicar serviço de construção civil"
                  aria-controls="nfse-obra-fields"
                  aria-expanded={form.construcaoCivil}
                  className="shrink-0"
                />
              </div>

              {form.construcaoCivil ? (
                <div id="nfse-obra-fields" className="mt-4 grid gap-4 sm:grid-cols-2 sm:gap-5">
                  <Field label="Código de obra (CNO/CEI)">
                    <Input
                      value={form.obraCno}
                      onChange={(event) => set('obraCno', event.target.value)}
                      placeholder="Cadastro Nacional de Obras"
                    />
                  </Field>
                  <Field label="Inscrição imobiliária">
                    <Input
                      value={form.obraInscricaoImobiliaria}
                      onChange={(event) => set('obraInscricaoImobiliaria', event.target.value)}
                      placeholder="Conforme documentação da prefeitura"
                    />
                  </Field>
                  <Field label="CEP da obra">
                    <Input
                      value={form.obraCep}
                      onChange={(event) => set('obraCep', event.target.value)}
                      inputMode="numeric"
                      maxLength={9}
                      placeholder="00000-000"
                    />
                  </Field>
                  <Field label="Logradouro">
                    <Input
                      value={form.obraLogradouro}
                      onChange={(event) => set('obraLogradouro', event.target.value)}
                      placeholder="Rua / avenida"
                    />
                  </Field>
                  <Field label="Número">
                    <Input
                      value={form.obraNumero}
                      onChange={(event) => set('obraNumero', event.target.value)}
                    />
                  </Field>
                  <Field label="Complemento">
                    <Input
                      value={form.obraComplemento}
                      onChange={(event) => set('obraComplemento', event.target.value)}
                    />
                  </Field>
                  <Field label="Bairro">
                    <Input
                      value={form.obraBairro}
                      onChange={(event) => set('obraBairro', event.target.value)}
                    />
                  </Field>
                  <Field label="Cidade">
                    <Input
                      value={form.obraCidade}
                      onChange={(event) => set('obraCidade', event.target.value)}
                    />
                  </Field>
                  <Field label="cMun (IBGE)">
                    <Input
                      value={form.obraCmun}
                      onChange={(event) =>
                        set('obraCmun', event.target.value.replace(/\D/g, '').slice(0, 7))
                      }
                      inputMode="numeric"
                      maxLength={7}
                    />
                  </Field>
                  <div>
                    <Field label="UF">
                      <Input
                        value={form.obraUf}
                        onChange={(event) => set('obraUf', event.target.value.toUpperCase())}
                        maxLength={2}
                        placeholder="SP"
                      />
                    </Field>
                  </div>
                </div>
              ) : null}
            </section>

            <section
              aria-labelledby="nfse-perfil-ret"
              className="rounded-[var(--pv-radius-panel)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-5 sm:p-6"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <h3 id="nfse-perfil-ret" className="text-sm font-bold">
                    06 — ISS e retenções
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--pv-muted)]">
                    A alíquota do ISS é parametrizada na seção 01. Aqui você define se o ISS é
                    retido na fonte e as demais retenções (% sobre o bruto). PIS/COFINS próprios são
                    informativos; IRRF, INSS, CSLL e ISS retido abatem o líquido.
                  </p>
                </div>
              </div>

              <div className="mt-4 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-4">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold">Reter ISS na fonte</p>
                    <p className="mt-0.5 text-xs text-[var(--pv-muted)]">
                      {form.issRetidoPadrao
                        ? 'O emissor calculará o ISS retido sobre o bruto em cada nota.'
                        : 'Padrão: ISS próprio, recolhido pelo prestador. Ative para retenção.'}
                    </p>
                  </div>
                  <Switch
                    checked={form.issRetidoPadrao}
                    onCheckedChange={(checked) => {
                      const on = checked === true
                      set('issRetidoPadrao', on)
                      if (on && !form.issRetidoAliq && form.aliquotaIss) {
                        set('issRetidoAliq', form.aliquotaIss)
                      }
                    }}
                    aria-label="Reter ISS na fonte por padrão neste perfil"
                    className="shrink-0"
                  />
                </div>
                {form.issRetidoPadrao ? (
                  <div className="pv-anim-fade-up mt-4 grid gap-4 sm:grid-cols-2 sm:gap-5">
                    <Field label="ISS retido (%)" hint="Alíquota do município (2–5).">
                      <Input
                        value={form.issRetidoAliq}
                        onChange={(event) => set('issRetidoAliq', event.target.value)}
                        inputMode="decimal"
                        placeholder="5,00"
                      />
                    </Field>
                    <div className="flex items-end pb-1">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="h-10"
                        onClick={() => set('issRetidoAliq', form.aliquotaIss)}
                        disabled={!form.aliquotaIss}
                        title="Copiar a alíquota do ISS próprio (seção 01)"
                      >
                        Usar alíquota do perfil
                        {form.aliquotaIss ? ` (${form.aliquotaIss}%)` : ''}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3">
                <Field label="PIS (%)" hint="Típico 0,65.">
                  <Input
                    value={form.pisAliq}
                    onChange={(event) => set('pisAliq', event.target.value)}
                    inputMode="decimal"
                    placeholder="0,65"
                  />
                </Field>
                <Field label="COFINS (%)" hint="Típico 3,00.">
                  <Input
                    value={form.cofinsAliq}
                    onChange={(event) => set('cofinsAliq', event.target.value)}
                    inputMode="decimal"
                    placeholder="3,00"
                  />
                </Field>
                <Field label="CSLL (%)" hint="Típico 1,00.">
                  <Input
                    value={form.csllAliq}
                    onChange={(event) => set('csllAliq', event.target.value)}
                    inputMode="decimal"
                    placeholder="1,00"
                  />
                </Field>
                <Field label="IRRF (%)" hint="1,5% geral; 1% limpeza/segurança.">
                  <Input
                    value={form.irrfAliq}
                    onChange={(event) => set('irrfAliq', event.target.value)}
                    inputMode="decimal"
                    placeholder="1,50"
                  />
                </Field>
                <Field label="INSS (%)" hint="11% cessão/empreitada.">
                  <Input
                    value={form.inssAliq}
                    onChange={(event) => set('inssAliq', event.target.value)}
                    inputMode="decimal"
                    placeholder="11,00"
                  />
                </Field>
              </div>
            </section>
          </form>
        </div>

        <DialogFooter className="sticky bottom-0 mx-0 mb-0 shrink-0 gap-3 border-t border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-6 py-5 sm:items-center">
          <span className="mr-auto hidden pr-4 text-xs leading-relaxed text-[var(--pv-muted)] sm:block">
            {profile
              ? 'A edição gera uma nova versão; o histórico é mantido.'
              : 'Esta criação gera a versão vigente.'}
          </span>
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            className="h-10 px-4"
          >
            Cancelar
          </Button>
          <Button type="submit" form="nfse-profile-form" disabled={busy} className="h-10 px-4">
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : profile ? (
              <Pencil className="h-4 w-4" aria-hidden="true" />
            ) : (
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            )}
            {profile ? 'Salvar alterações' : 'Criar perfil'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
