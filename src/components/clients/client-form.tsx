'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Loader2, ScanSearch, Banknote, Receipt, Landmark } from 'lucide-react'
import type { Client, ClientInput } from '@shared/types'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useCertificates, useInvalidate } from '@/lib/queries'
import { CertificateImportWizard } from '@/components/certificates/certificate-import-wizard'
import { useNfseTaxSettings, useNfseTaxSettingsSave } from '@/lib/nfse-queries'
import { formatDocumentPartial, onlyDigits } from '@shared/validation'
import { validateClientDraft } from '@shared/client-registration-gate'
import { isPrestadorFiscalCompleto } from '@shared/nfse-emissao'
import { centsToDigits, digitsToCents, digitsToCurrencyText } from '@shared/currency'
import { Button } from '@/components/ui/button'
import { Checkbox, Switch } from '@/components/ui/switch'
import { Field, Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'

/**
 * Formulario de cliente reaproveitado no dialog de cadastro da lista e na
 * edicao inline da tela de detalhe. Busca os dados publicos do CNPJ na
 * Brasil API para preencher os campos a partir do documento digitado.
 */
export function ClientForm({
  client,
  onSaved,
  onCancel,
  variant = 'page',
}: {
  client?: Client | null
  onSaved?: (client: Client) => void
  onCancel?: () => void
  /** 'dialog' acopla o rodape as bordas do dialog (padrao DialogFooter). */
  variant?: 'dialog' | 'page'
}) {
  const invalidate = useInvalidate()
  const [busy, setBusy] = React.useState(false)
  const [lookupBusy, setLookupBusy] = React.useState(false)
  const [type, setType] = React.useState<'PF' | 'PJ'>(client?.type ?? 'PJ')
  const [name, setName] = React.useState(client?.name ?? '')
  const [document, setDocument] = React.useState(() =>
    client?.document ? formatDocumentPartial(client.document) : '',
  )
  const [email, setEmail] = React.useState(client?.email ?? '')
  const [phone, setPhone] = React.useState(client?.phone ?? '')
  const [honorariosDigits, setHonorariosDigits] = React.useState(() =>
    centsToDigits(client?.honorariosCents ?? null),
  )
  const [tags, setTags] = React.useState(client?.tags.join(', ') ?? '')
  const [consent, setConsent] = React.useState(Boolean(client?.consentAt))
  const [nfseEnabled, setNfseEnabled] = React.useState(Boolean(client?.nfseEmissionEnabled))
  const [nfseTogglePulse, setNfseTogglePulse] = React.useState(false)
  const [certWizardOpen, setCertWizardOpen] = React.useState(false)
  const [tradeName, setTradeName] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  // Mantém o formulário sincronizado quando o cliente muda (ex.: abrir modal
  // de edição após o carregamento assíncrono), sem descartar edições em
  // andamento para o mesmo cliente.
  const lastClientIdRef = React.useRef(client?.id ?? null)
  React.useEffect(() => {
    if (client?.id === lastClientIdRef.current) return
    lastClientIdRef.current = client?.id ?? null
    setType(client?.type ?? 'PJ')
    setName(client?.name ?? '')
    setDocument(client?.document ? formatDocumentPartial(client.document) : '')
    setEmail(client?.email ?? '')
    setPhone(client?.phone ?? '')
    setHonorariosDigits(centsToDigits(client?.honorariosCents ?? null))
    setTags(client?.tags.join(', ') ?? '')
    setConsent(Boolean(client?.consentAt))
    setNfseEnabled(Boolean(client?.nfseEmissionEnabled))
    setTradeName(null)
    setError(null)
  }, [client?.id])

  // Informações tributárias (nfse_tax_settings) — preenchidas no cadastro do cliente
  // para que a emissão NFS-e foque só na nota.
  const { data: taxData } = useNfseTaxSettings(client?.id ?? null)
  const saveTax = useNfseTaxSettingsSave()
  const { data: certsData } = useCertificates(client?.id ? { clientId: client.id } : undefined)
  const [tax, setTax] = React.useState({
    regimeTributario: 'simples_nacional',
    issAliquota: '',
    simplesAnexo: '',
    simplesFaixa: '',
    simplesAliquota: '',
    simplesParcelaDeducao: '',
    simplesFatorR: '',
    simplesSistematica: 'simples_das',
    ibsAliquota: '',
    cbsAliquota: '',
    pisAliquota: '',
    cofinsAliquota: '',
    csllAliquota: '',
    irrfAliquota: '',
    inssAliquota: '',
    issRetidoPadrao: '',
    prestadorCMun: '',
    prestadorUf: '',
    prestadorInscricaoMunicipal: '',
    prestadorMunicipio: '',
    prestadorCep: '',
    prestadorLogradouro: '',
    prestadorNumero: '',
    prestadorComplemento: '',
    prestadorBairro: '',
  })
  const setTaxField = (key: keyof typeof tax, value: string) =>
    setTax((current) => ({ ...current, [key]: value }))

  React.useEffect(() => {
    if (!taxData) return
    const t = taxData as Record<string, unknown>
    setTax((current) => {
      const next = { ...current }
      for (const k of Object.keys(next) as Array<keyof typeof next>) {
        const v = t[k]
        if (v !== undefined && v !== null) next[k] = String(v)
      }
      return next
    })
  }, [taxData])

  const documentDigits = onlyDigits(document)
  // Portão local: a ação só é habilitada quando o documento é válido e
  // coerente com o tipo. O main reaplica a mesma regra antes de gravar.
  const draftGate = React.useMemo(
    () =>
      validateClientDraft({
        type,
        document,
        name,
        allowGeneratedName: type === 'PJ',
      }),
    [type, document, name],
  )
  const canLookupCnpj = draftGate.ok && type === 'PJ' && !busy

  // Pre-requisitos para habilitar a emissao de NFS-e: certificado digital
  // vinculado e valido + dados fiscais minimos (codigo do municipio + UF).
  const certsList =
    (certsData as Array<{ validTo?: string | null; status?: string }> | undefined) ?? []
  const now = new Date()
  const validCerts = certsList.filter((c) => {
    if (c.status === 'expired') return false
    if (!c.validTo) return true
    return new Date(c.validTo) >= now
  })
  const hasValidCert = validCerts.length > 0
  // Regra única compartilhada com o main (handlers) e a emissão — evita o
  // portão da tela divergir do servidor e bloquear um cadastro já completo.
  const hasTaxComplete = isPrestadorFiscalCompleto(tax.prestadorCMun, tax.prestadorUf)
  const canEnableNfse = hasValidCert && hasTaxComplete

  const handleDocumentChange = (value: string) => {
    setDocument(formatDocumentPartial(value))
  }

  /**
   * A habilitação NFS-e é independente do salvamento do cadastro: ao abrir o
   * modal, o operador já pode ligar/desligar. Para cliente existente a chamada
   * é imediata e auditada; para cliente novo, aplica-se ao salvar.
   */
  const handleNfseToggle = async (checked: boolean) => {
    if (checked && !canEnableNfse) {
      toast.error(
        'Para habilitar a emissão, vincule um certificado digital válido e preencha o código do município e a UF em Informações tributárias.',
      )
      return
    }
    setNfseEnabled(checked)
    setNfseTogglePulse(true)
    window.setTimeout(() => setNfseTogglePulse(false), 460)
    if (!client) return
    try {
      await aurumBitPortal().nfse?.clientsEnabled(
        client.id,
        checked,
        checked ? 'Habilitado no cadastro do cliente' : 'Desabilitado no cadastro do cliente',
      )
      toast.success(
        checked
          ? 'Emissor nacional habilitado para esta empresa.'
          : 'Emissão NFS-e desabilitada para esta empresa.',
      )
      await Promise.all([invalidate.clients(), invalidate.client(client.id), invalidate.audit()])
    } catch (caught) {
      setNfseEnabled(!checked)
      toast.error(errorMessage(caught))
    }
  }

  const lookupCnpj = async () => {
    if (lookupBusy || !canLookupCnpj) return
    setLookupBusy(true)
    try {
      const company = await aurumBitPortal().clients.cnpjLookup({ document })
      if (company.tradeName) setTradeName(company.tradeName)
      const filled: string[] = []
      if (!name.trim() && company.name) {
        setName(company.name)
        filled.push('razão social')
      }
      if (!phone.trim() && company.phone) {
        setPhone(company.phone)
        filled.push('telefone')
      }
      if (!email.trim() && company.email) {
        setEmail(company.email)
        filled.push('e-mail')
      }
      // Sugestão não-destrutiva de dados fiscais do prestador (NFS-e).
      if (!tax.prestadorCMun && company.codigoMunicipioIbge) {
        setTaxField('prestadorCMun', company.codigoMunicipioIbge)
        filled.push('cMun')
      }
      if (!tax.prestadorUf && company.uf) {
        setTaxField('prestadorUf', company.uf)
      }
      if (!tax.prestadorMunicipio && company.municipio) {
        setTaxField('prestadorMunicipio', company.municipio)
      }
      if (!tax.prestadorInscricaoMunicipal && company.municipalRegistration) {
        setTaxField('prestadorInscricaoMunicipal', company.municipalRegistration)
      }
      if (!tax.prestadorLogradouro && company.logradouro) {
        setTaxField('prestadorLogradouro', company.logradouro)
      }
      if (!tax.prestadorNumero && company.numero) {
        setTaxField('prestadorNumero', company.numero)
      }
      if (!tax.prestadorComplemento && company.complemento) {
        setTaxField('prestadorComplemento', company.complemento)
      }
      if (!tax.prestadorBairro && company.bairro) {
        setTaxField('prestadorBairro', company.bairro)
      }
      if (!tax.prestadorCep && company.cep) {
        setTaxField('prestadorCep', company.cep)
      }
      if (filled.length > 0) {
        toast.success(`Dados do CNPJ preenchidos: ${filled.join(', ')}.`)
      } else {
        toast.info(
          'Nenhum campo vazio para preencher. Apague o dado que deseja atualizar e busque novamente.',
        )
      }
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setLookupBusy(false)
    }
  }

  const submit = async () => {
    if (!draftGate.ok) {
      setError(draftGate.message)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const input: ClientInput = {
        type,
        name,
        document,
        email: email || null,
        phone: phone || null,
        honorariosCents: digitsToCents(honorariosDigits),
        tags: tags
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
        consent: consent || undefined,
      }
      const saved = client
        ? await aurumBitPortal().clients.update(client.id, input)
        : await aurumBitPortal().clients.create(input)
      // Cliente existente já teve o toggle aplicado na hora; aqui só tratamos
      // a habilitação escolhida durante a criação de um novo cliente.
      const nfseChanged = !client && nfseEnabled
      if (nfseChanged) {
        await aurumBitPortal().nfse?.clientsEnabled(
          saved.id,
          nfseEnabled,
          nfseEnabled ? 'Habilitado no cadastro do cliente' : 'Desabilitado no cadastro do cliente',
        )
      }
      // Persiste informações tributárias no cadastro do cliente (nfse_tax_settings),
      // para que a emissão NFS-e não exija preencher isso de novo no emissor.
      try {
        const taxPayload = Object.fromEntries(
          Object.entries({ clientId: saved.id, ...tax }).map(([k, v]) => [k, v === '' ? null : v]),
        )
        await saveTax.mutateAsync(taxPayload)
      } catch (taxErr) {
        const msg = errorMessage(taxErr)
        if (!/desativado|UNAVAILABLE/i.test(msg)) {
          toast.warning(`Cliente salvo, mas informações tributárias não foram salvas: ${msg}`)
        }
      }
      toast.success(
        nfseChanged
          ? nfseEnabled
            ? 'Cliente salvo e habilitado como emissor nacional.'
            : 'Cliente salvo e emissão NFS-e desabilitada.'
          : client
            ? 'Cliente atualizado.'
            : 'Cliente cadastrado.',
      )
      await Promise.all([invalidate.clients(), invalidate.client(saved.id), invalidate.audit()])
      onSaved?.(saved)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[150px_1fr]">
        <Field label="Tipo" required>
          <Select value={type} onChange={(event) => setType(event.target.value as 'PF' | 'PJ')}>
            <option value="PJ">Pessoa Jurídica</option>
            <option value="PF">Pessoa Física</option>
          </Select>
        </Field>
        <Field
          label={type === 'PF' ? 'Nome completo' : 'Razao social'}
          required
          hint={
            tradeName
              ? `Nome fantasia: ${tradeName}`
              : type === 'PJ'
                ? 'Deixe vazio para preencher pela busca do CNPJ.'
                : undefined
          }
        >
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={200} />
        </Field>
      </div>

      {type === 'PJ' ? (
        <div className="grid gap-4">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="CNPJ" required className="min-w-0 flex-1">
              <Input
                value={document}
                onChange={(event) => handleDocumentChange(event.target.value)}
                inputMode="numeric"
                maxLength={18}
                placeholder="00.000.000/0000-00"
              />
            </Field>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void lookupCnpj()}
              disabled={!canLookupCnpj}
              title={
                documentDigits.length === 14
                  ? 'Buscar razão social, e-mail e telefone na Brasil API'
                  : 'Digite os 14 digitos do CNPJ para buscar'
              }
            >
              {lookupBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ScanSearch className="h-4 w-4" />
              )}
              {lookupBusy ? 'Buscando…' : 'Buscar dados'}
            </Button>
          </div>
          <p className="-mt-2 text-xs text-[var(--pv-muted)]">
            Consulta os dados publicos do CNPJ na Brasil API e preenche os campos vazios. Somente o
            CNPJ digitado sai desta estação, e a busca é registrada na auditoria.
          </p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Telefone">
              <Input value={phone} onChange={(event) => setPhone(event.target.value)} />
            </Field>
            <Field label="E-mail">
              <Input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="contato@escritorio.com.br"
              />
            </Field>
          </div>
        </div>
      ) : (
        <div className="grid gap-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="CPF" required>
              <Input
                value={document}
                onChange={(event) => handleDocumentChange(event.target.value)}
                inputMode="numeric"
                maxLength={14}
                placeholder="000.000.000-00"
              />
            </Field>
            <Field label="Telefone">
              <Input value={phone} onChange={(event) => setPhone(event.target.value)} />
            </Field>
          </div>
          <Field label="E-mail">
            <Input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="contato@escritorio.com.br"
            />
          </Field>
        </div>
      )}

      {!draftGate.ok && draftGate.field === 'document' ? (
        <p role="alert" className="-mt-2 text-sm font-medium text-[var(--pv-danger)]">
          {draftGate.message}
        </p>
      ) : null}

      <Field
        label="Honorários"
        hint="Opcional. Valor em moeda (R$). Deixe vazio para não informar; apague tudo para remover o valor salvo."
      >
        <div className="relative">
          <Banknote
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]"
            aria-hidden="true"
          />
          <Input
            inputMode="numeric"
            className="pl-10 text-right tabular-nums"
            placeholder="R$ 0,00"
            value={digitsToCurrencyText(honorariosDigits)}
            onChange={(event) =>
              setHonorariosDigits(event.target.value.replace(/\D+/g, '').slice(0, 11))
            }
            aria-label="Honorários em reais"
          />
        </div>
      </Field>

      <Field label="Tags" hint="Separe por vírgula. Ex.: fiscal, folha, ativo">
        <Input value={tags} onChange={(event) => setTags(event.target.value)} />
      </Field>

      <div className="rounded-xl border border-[var(--pv-border)] bg-[var(--pv-surface)] p-4 space-y-4">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
            <Landmark className="h-4 w-4" />
          </span>
          <div>
            <p className="text-sm font-semibold">Informações tributárias</p>
            <p className="text-xs text-[var(--pv-muted)]">
              Preencha uma vez no cadastro. Quando a empresa estiver habilitada para emissão de
              NFS-e, o emissor usa esses dados automaticamente.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Regime tributário">
            <Select
              value={tax.regimeTributario}
              onChange={(e) => setTaxField('regimeTributario', e.target.value)}
            >
              <option value="simples_nacional">Simples Nacional</option>
              <option value="mei">MEI</option>
              <option value="lucro_presumido">Lucro Presumido</option>
              <option value="lucro_real">Lucro Real</option>
              <option value="imune_isento">Imune / Isento</option>
            </Select>
          </Field>
          <Field label="ISS (%)" hint="Alíquota municipal (2% a 5%).">
            <Input
              value={tax.issAliquota}
              onChange={(e) => setTaxField('issAliquota', e.target.value)}
              inputMode="decimal"
              placeholder="5,00"
            />
          </Field>
          <Field label="ISS retido padrão (%)" hint="Quando o tomador retém ISS.">
            <Input
              value={tax.issRetidoPadrao}
              onChange={(e) => setTaxField('issRetidoPadrao', e.target.value)}
              inputMode="decimal"
              placeholder="5,00"
            />
          </Field>
        </div>

        {(tax.regimeTributario === 'simples_nacional' || tax.regimeTributario === 'mei') && (
          <div className="space-y-3">
            <p className="text-xs font-medium text-[var(--pv-muted)] uppercase tracking-wide">
              Simples Nacional
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Anexo do Simples">
                <Select
                  value={tax.simplesAnexo}
                  onChange={(e) => setTaxField('simplesAnexo', e.target.value)}
                >
                  <option value="">Selecione</option>
                  <option value="I">Anexo I</option>
                  <option value="II">Anexo II</option>
                  <option value="III">Anexo III</option>
                  <option value="IV">Anexo IV</option>
                  <option value="V">Anexo V</option>
                </Select>
              </Field>
              <Field label="Faixa">
                <Select
                  value={tax.simplesFaixa}
                  onChange={(e) => setTaxField('simplesFaixa', e.target.value)}
                >
                  <option value="">Selecione</option>
                  {[1, 2, 3, 4, 5, 6].map((f) => (
                    <option key={f} value={String(f)}>
                      {f}ª faixa
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Alíquota efetiva (%)">
                <Input
                  value={tax.simplesAliquota}
                  onChange={(e) => setTaxField('simplesAliquota', e.target.value)}
                  inputMode="decimal"
                  placeholder="6,00"
                />
              </Field>
              <Field label="Parcela a deduzir (R$)">
                <Input
                  value={tax.simplesParcelaDeducao}
                  onChange={(e) => setTaxField('simplesParcelaDeducao', e.target.value)}
                  inputMode="decimal"
                  placeholder="0,00"
                />
              </Field>
              <Field label="Fator R">
                <Input
                  value={tax.simplesFatorR}
                  onChange={(e) => setTaxField('simplesFatorR', e.target.value)}
                  inputMode="decimal"
                  placeholder="0,28"
                />
              </Field>
              <Field label="Sistemática IBS/CBS">
                <Select
                  value={tax.simplesSistematica}
                  onChange={(e) => setTaxField('simplesSistematica', e.target.value)}
                >
                  <option value="simples_das">1 — DAS, sem destaque</option>
                  <option value="hibrido">2 — Híbrido</option>
                  <option value="regime_regular">3 — Regular, com destaque</option>
                  <option value="imune_isenta">Imune / isenta / exportação</option>
                </Select>
              </Field>
            </div>
          </div>
        )}

        <div className="space-y-3">
          <p className="text-xs font-medium text-[var(--pv-muted)] uppercase tracking-wide">
            Tributos federais / retenções padrão (%)
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="PIS (%)">
              <Input
                value={tax.pisAliquota}
                onChange={(e) => setTaxField('pisAliquota', e.target.value)}
                inputMode="decimal"
                placeholder="0,65"
              />
            </Field>
            <Field label="COFINS (%)">
              <Input
                value={tax.cofinsAliquota}
                onChange={(e) => setTaxField('cofinsAliquota', e.target.value)}
                inputMode="decimal"
                placeholder="3,00"
              />
            </Field>
            <Field label="CSLL (%)">
              <Input
                value={tax.csllAliquota}
                onChange={(e) => setTaxField('csllAliquota', e.target.value)}
                inputMode="decimal"
                placeholder="1,00"
              />
            </Field>
            <Field label="IRRF (%)">
              <Input
                value={tax.irrfAliquota}
                onChange={(e) => setTaxField('irrfAliquota', e.target.value)}
                inputMode="decimal"
                placeholder="1,50"
              />
            </Field>
            <Field label="INSS (%)">
              <Input
                value={tax.inssAliquota}
                onChange={(e) => setTaxField('inssAliquota', e.target.value)}
                inputMode="decimal"
                placeholder="11,00"
              />
            </Field>
          </div>
        </div>

        <div className="space-y-3">
          <p className="text-xs font-medium text-[var(--pv-muted)] uppercase tracking-wide">
            Reforma tributária / simulação
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="IBS simulado (%)">
              <Input
                value={tax.ibsAliquota}
                onChange={(e) => setTaxField('ibsAliquota', e.target.value)}
                inputMode="decimal"
                placeholder="0,10"
              />
            </Field>
            <Field label="CBS simulada (%)">
              <Input
                value={tax.cbsAliquota}
                onChange={(e) => setTaxField('cbsAliquota', e.target.value)}
                inputMode="decimal"
                placeholder="0,90"
              />
            </Field>
          </div>
        </div>

        <div className="space-y-3">
          <p className="text-xs font-medium text-[var(--pv-muted)] uppercase tracking-wide">
            Dados fiscais do prestador (emissão nacional)
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Município IBGE (cMun)" hint="Ex.: Fortaleza = 2304400">
              <Input
                value={tax.prestadorCMun}
                onChange={(e) =>
                  setTaxField('prestadorCMun', e.target.value.replace(/\D/g, '').slice(0, 7))
                }
                inputMode="numeric"
                placeholder="2304400"
              />
            </Field>
            <Field label="UF">
              <Input
                value={tax.prestadorUf}
                onChange={(e) =>
                  setTaxField('prestadorUf', e.target.value.toUpperCase().slice(0, 2))
                }
                placeholder="CE"
              />
            </Field>
            <Field label="Inscrição Municipal">
              <Input
                value={tax.prestadorInscricaoMunicipal}
                onChange={(e) => setTaxField('prestadorInscricaoMunicipal', e.target.value)}
                placeholder="IM"
              />
            </Field>
            <Field label="Município (nome)">
              <Input
                value={tax.prestadorMunicipio}
                onChange={(e) => setTaxField('prestadorMunicipio', e.target.value)}
                placeholder="Fortaleza"
              />
            </Field>
            <Field label="CEP">
              <Input
                value={tax.prestadorCep}
                onChange={(e) =>
                  setTaxField('prestadorCep', e.target.value.replace(/\D/g, '').slice(0, 8))
                }
                inputMode="numeric"
                placeholder="60000000"
              />
            </Field>
          </div>
        </div>
      </div>

      {!client ? (
        <p className="rounded-xl border border-[var(--pv-border)] bg-[var(--pv-surface)] p-3.5 text-xs text-[var(--pv-muted)]">
          Salve o cliente primeiro. Depois vincule um certificado digital e preencha os dados
          fiscais para habilitar a emissão de NFS-e.
        </p>
      ) : (
        <div className="rounded-xl border border-[var(--pv-border)] bg-[var(--pv-surface)] p-3.5 text-xs space-y-2">
          <p className="font-medium text-[var(--pv-text)]">
            Pré-requisitos para habilitar a emissão
          </p>
          <ul className="space-y-1.5">
            <li className="flex items-center justify-between gap-2">
              <span
                className={hasValidCert ? 'text-[var(--pv-success)]' : 'text-[var(--pv-danger)]'}
              >
                {hasValidCert
                  ? `Certificado digital válido vinculado (${validCerts.length})`
                  : 'Certificado digital válido vinculado — ausente'}
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setCertWizardOpen(true)}
              >
                {hasValidCert ? 'Gerenciar' : 'Importar/vincular'}
              </Button>
            </li>
            <li className={hasTaxComplete ? 'text-[var(--pv-success)]' : 'text-[var(--pv-danger)]'}>
              {hasTaxComplete
                ? 'Dados fiscais do prestador completos (município + UF)'
                : 'Dados fiscais do prestador incompletos (preencha código do município e UF acima)'}
            </li>
          </ul>
          {!canEnableNfse ? (
            <p className="text-[var(--pv-muted)]">
              A habilitação só é liberada quando todos os pré-requisitos acima estiverem atendidos.
            </p>
          ) : null}
        </div>
      )}

      <div
        className={
          nfseEnabled
            ? 'flex items-start gap-3 rounded-xl border border-[var(--pv-success-border)] bg-[var(--pv-success-soft)] p-3.5 text-sm leading-relaxed transition-all duration-300'
            : 'flex items-start gap-3 rounded-xl border border-[var(--pv-border)] p-3.5 text-sm leading-relaxed transition-all duration-300'
        }
      >
        <span
          className={
            nfseEnabled
              ? 'mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--pv-success)] text-white transition-transform duration-300'
              : 'mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--pv-panel-2)] text-[var(--pv-muted)] transition-transform duration-300'
          }
        >
          <Receipt className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="nfse-emissor-nacional" className="font-medium">
              Emissor nacional habilitado
            </label>
            <div className={nfseTogglePulse ? 'pv-star-pop' : undefined}>
              <Switch
                id="nfse-emissor-nacional"
                checked={nfseEnabled}
                disabled={!client || (!canEnableNfse && !nfseEnabled)}
                onCheckedChange={(checked) => void handleNfseToggle(checked === true)}
                aria-label="Habilitar emissão de NFS-e pelo emissor nacional"
              />
            </div>
          </div>
          <p className="mt-1 text-xs text-[var(--pv-muted)]">
            Permite emitir NFS-e para esta empresa. A alteração é registrada na auditoria e exige
            certificado A1 vinculado.
          </p>
        </div>
      </div>

      <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--pv-border)] p-3.5 text-sm leading-relaxed transition-colors hover:border-brand-300 hover:bg-[var(--pv-accent-soft)] dark:hover:bg-[var(--pv-accent-soft)]">
        <Checkbox
          checked={consent}
          onCheckedChange={(checked) => setConsent(checked === true)}
          className="mt-0.5"
        />
        <span>
          Declaro que o escritorio possui autorizacao do titular para tratar os dados e usar os
          certificados deste cliente (LGPD).
        </span>
      </label>
      {error ? (
        <p role="alert" className="text-sm font-medium text-[var(--pv-danger)]">
          {error}
        </p>
      ) : null}

      <div
        className={
          variant === 'dialog'
            ? '-mx-6 -mb-6 flex flex-col-reverse gap-2 border-t border-[var(--pv-border)] px-6 py-4 sm:flex-row sm:items-center sm:justify-end'
            : 'mt-2 flex flex-col-reverse gap-2 border-t border-[var(--pv-border)] pt-4 sm:flex-row sm:items-center sm:justify-end'
        }
      >
        {client ? (
          <CertificateImportWizard
            open={certWizardOpen}
            onOpenChange={setCertWizardOpen}
            defaultClientId={client.id}
          />
        ) : null}
        {onCancel ? (
          <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
            Cancelar
          </Button>
        ) : null}
        <Button type="submit" disabled={busy || !draftGate.ok}>
          {busy ? 'Salvando…' : client ? 'Salvar alteracoes' : 'Cadastrar cliente'}
        </Button>
      </div>
    </form>
  )
}
