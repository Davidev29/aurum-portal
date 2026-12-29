'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  Banknote,
  Check,
  CircleAlert,
  IdCard,
  Loader2,
  Lock,
  MapPin,
  Phone,
  ScanSearch,
  ShieldCheck,
  UserPlus,
} from 'lucide-react'
import type { Client, ClientInput } from '@shared/types'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useInvalidate } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { formatDocumentPartial, onlyDigits } from '@shared/validation'
import { formatCep, UF_SIGLAS } from '@shared/address'
import { validateClientDraft } from '@shared/client-registration-gate'
import { centsToDigits, digitsToCents, digitsToCurrencyText } from '@shared/currency'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/switch'
import { Field, Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'

/** Título discreto de seção do formulário, com ícone e descrição curta opcional. */
function FormSection({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: typeof IdCard
  title: string
  description?: string
  children: React.ReactNode
}) {
  return (
    <section aria-label={title} className="grid gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--pv-muted)]">
          <Icon
            className="h-3.5 w-3.5 shrink-0 text-brand-600 dark:text-brand-300"
            aria-hidden="true"
          />
          {title}
        </h3>
        {description ? (
          <p className="text-[11px] leading-snug text-[var(--pv-muted)]">{description}</p>
        ) : null}
      </div>
      {children}
    </section>
  )
}

/**
 * Formulário de cliente reaproveitado no dialog de cadastro da lista e na
 * edição da tela de detalhe. Busca os dados públicos do CNPJ na Brasil API
 * para preencher os campos a partir do documento digitado.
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
  /** 'dialog' usa corpo rolável e rodapé fixos dentro do modal. */
  variant?: 'dialog' | 'page'
}) {
  const isDialog = variant === 'dialog'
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
  const [uf, setUf] = React.useState((client?.uf ?? '').toUpperCase())
  const [cep, setCep] = React.useState(client?.cep ?? '')
  const [logradouro, setLogradouro] = React.useState(client?.logradouro ?? '')
  const [numero, setNumero] = React.useState(client?.numero ?? '')
  const [complemento, setComplemento] = React.useState(client?.complemento ?? '')
  const [bairro, setBairro] = React.useState(client?.bairro ?? '')
  const [municipio, setMunicipio] = React.useState(client?.municipio ?? '')
  const [codigoMunicipioIbge, setCodigoMunicipioIbge] = React.useState(
    client?.codigoMunicipioIbge ?? '',
  )
  const [honorariosDigits, setHonorariosDigits] = React.useState(() =>
    centsToDigits(client?.honorariosCents ?? null),
  )
  const [tags, setTags] = React.useState(client?.tags.join(', ') ?? '')
  const [consent, setConsent] = React.useState(Boolean(client?.consentAt))
  const [tradeName, setTradeName] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [documentTouched, setDocumentTouched] = React.useState(false)
  const [nameTouched, setNameTouched] = React.useState(false)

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
    setUf((client?.uf ?? '').toUpperCase())
    setCep(client?.cep ?? '')
    setLogradouro(client?.logradouro ?? '')
    setNumero(client?.numero ?? '')
    setComplemento(client?.complemento ?? '')
    setBairro(client?.bairro ?? '')
    setMunicipio(client?.municipio ?? '')
    setCodigoMunicipioIbge(client?.codigoMunicipioIbge ?? '')
    setHonorariosDigits(centsToDigits(client?.honorariosCents ?? null))
    setTags(client?.tags.join(', ') ?? '')
    setConsent(Boolean(client?.consentAt))
    setTradeName(null)
    setError(null)
    setDocumentTouched(false)
    setNameTouched(false)
  }, [client?.id])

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
  const documentGateError =
    documentTouched && !draftGate.ok && draftGate.field === 'document' ? draftGate.message : null
  const nameGateError =
    nameTouched && !draftGate.ok && draftGate.field === 'name' ? draftGate.message : null
  const ufOptions = UF_SIGLAS as readonly string[]
  const ufForaDaLista = Boolean(uf) && !ufOptions.includes(uf)

  const handleDocumentChange = (value: string) => {
    const next = formatDocumentPartial(value)
    if (next !== document) setTradeName(null)
    setDocument(next)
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
      if (!uf.trim() && company.uf) {
        setUf(company.uf.toUpperCase().slice(0, 2))
        filled.push('UF')
      }
      if (!cep && company.cep) {
        setCep(company.cep)
        filled.push('CEP')
      }
      if (!logradouro.trim() && company.logradouro) {
        setLogradouro(company.logradouro)
        filled.push('logradouro')
      }
      if (!numero.trim() && company.numero) {
        setNumero(company.numero)
        filled.push('número')
      }
      if (!complemento.trim() && company.complemento) {
        setComplemento(company.complemento)
        filled.push('complemento')
      }
      if (!bairro.trim() && company.bairro) {
        setBairro(company.bairro)
        filled.push('bairro')
      }
      if (!municipio.trim() && company.municipio) {
        setMunicipio(company.municipio)
        filled.push('município')
      }
      if (!codigoMunicipioIbge.trim() && company.codigoMunicipioIbge) {
        setCodigoMunicipioIbge(company.codigoMunicipioIbge)
        filled.push('código IBGE')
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
        uf: uf || null,
        cep: cep || null,
        logradouro: logradouro.trim() || null,
        numero: numero.trim() || null,
        complemento: complemento.trim() || null,
        bairro: bairro.trim() || null,
        municipio: municipio.trim() || null,
        codigoMunicipioIbge: codigoMunicipioIbge.trim() || null,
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
      toast.success(client ? 'Cliente atualizado.' : 'Cliente cadastrado.')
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
      className={isDialog ? 'flex min-h-0 flex-1 flex-col' : 'grid gap-6'}
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div
        className={
          isDialog
            ? 'pv-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6'
            : undefined
        }
      >
        <div className="grid gap-6">
          {/* ---------------- Identificação ---------------- */}
          <FormSection icon={IdCard} title="Identificação">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[190px_minmax(0,1fr)]">
              <Field label="Tipo" required>
                <Select
                  value={type}
                  onChange={(event) => {
                    setType(event.target.value as 'PF' | 'PJ')
                    setDocumentTouched(false)
                  }}
                >
                  <option value="PJ">Pessoa Jurídica</option>
                  <option value="PF">Pessoa Física</option>
                </Select>
              </Field>

              {type === 'PJ' ? (
                <div className="grid content-start gap-2">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                    <Field label="CNPJ" required>
                      <Input
                        value={document}
                        onChange={(event) => handleDocumentChange(event.target.value)}
                        onBlur={() => setDocumentTouched(true)}
                        inputMode="numeric"
                        maxLength={18}
                        placeholder="00.000.000/0000-00"
                        autoFocus={!client}
                        aria-invalid={documentGateError ? true : undefined}
                        className={cn(
                          'font-mono tracking-tight',
                          documentGateError &&
                            'border-[var(--pv-danger)] focus-visible:border-[var(--pv-danger)]',
                        )}
                      />
                    </Field>
                    <Button
                      type="button"
                      variant="secondary"
                      className="h-10 min-w-[140px] px-3.5"
                      onClick={() => void lookupCnpj()}
                      disabled={!canLookupCnpj}
                      aria-busy={lookupBusy}
                      title={
                        documentDigits.length === 14
                          ? 'Buscar razão social, contato e endereço na Brasil API'
                          : 'Digite os 14 dígitos do CNPJ para buscar'
                      }
                    >
                      {lookupBusy ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <ScanSearch className="h-4 w-4" aria-hidden="true" />
                      )}
                      {lookupBusy ? 'Buscando…' : 'Buscar dados'}
                    </Button>
                  </div>
                  {documentGateError ? (
                    <p role="alert" className="pv-error pv-anim-slide-up">
                      {documentGateError}
                    </p>
                  ) : (
                    <p className="flex items-start gap-1.5 text-xs leading-snug text-[var(--pv-muted)]">
                      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      Somente o CNPJ sai da estação; a consulta é auditada.
                    </p>
                  )}
                </div>
              ) : (
                <div className="grid content-start gap-2">
                  <Field label="CPF" required>
                    <Input
                      value={document}
                      onChange={(event) => handleDocumentChange(event.target.value)}
                      onBlur={() => setDocumentTouched(true)}
                      inputMode="numeric"
                      maxLength={14}
                      placeholder="000.000.000-00"
                      autoFocus={!client}
                      aria-invalid={documentGateError ? true : undefined}
                      className={cn(
                        'font-mono tracking-tight',
                        documentGateError &&
                          'border-[var(--pv-danger)] focus-visible:border-[var(--pv-danger)]',
                      )}
                    />
                  </Field>
                  {documentGateError ? (
                    <p role="alert" className="pv-error pv-anim-slide-up">
                      {documentGateError}
                    </p>
                  ) : null}
                </div>
              )}
            </div>

            <Field
              label={type === 'PF' ? 'Nome completo' : 'Razão social'}
              required
              hint={
                tradeName
                  ? `Nome fantasia: ${tradeName}`
                  : type === 'PJ'
                    ? 'Deixe vazio para a busca do CNPJ preencher automaticamente.'
                    : undefined
              }
              error={nameGateError}
            >
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                onBlur={() => setNameTouched(true)}
                maxLength={200}
                placeholder={type === 'PJ' ? 'Nome empresarial' : 'Nome do titular'}
              />
            </Field>
          </FormSection>

          {/* ---------------- Contato ---------------- */}
          <FormSection icon={Phone} title="Contato">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Telefone">
                <Input
                  type="tel"
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  placeholder="(00) 00000-0000"
                />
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
          </FormSection>

          {/* ---------------- Endereço (PJ) ---------------- */}
          {type === 'PJ' ? (
            <FormSection
              icon={MapPin}
              title="Endereço"
              description="A UF define quais portais estaduais a coleta de notas usa."
            >
              <div className="grid gap-3.5 rounded-2xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-4">
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-[150px_104px_minmax(0,1fr)]">
                  <Field label="CEP">
                    <Input
                      value={formatCep(cep)}
                      onChange={(event) =>
                        setCep(event.target.value.replace(/\D/g, '').slice(0, 8))
                      }
                      inputMode="numeric"
                      maxLength={9}
                      placeholder="00000-000"
                    />
                  </Field>
                  <Field label="UF">
                    <Select value={uf} onChange={(event) => setUf(event.target.value)}>
                      <option value="">—</option>
                      {ufForaDaLista ? <option value={uf}>{uf}</option> : null}
                      {UF_SIGLAS.map((sigla) => (
                        <option key={sigla} value={sigla}>
                          {sigla}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Logradouro">
                    <Input
                      value={logradouro}
                      onChange={(event) => setLogradouro(event.target.value)}
                      maxLength={200}
                      placeholder="Av. Paulista"
                    />
                  </Field>
                </div>
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-[130px_minmax(0,1fr)_minmax(0,1fr)]">
                  <Field label="Número">
                    <Input
                      value={numero}
                      onChange={(event) => setNumero(event.target.value)}
                      maxLength={20}
                      placeholder="1000"
                    />
                  </Field>
                  <Field label="Complemento">
                    <Input
                      value={complemento}
                      onChange={(event) => setComplemento(event.target.value)}
                      maxLength={120}
                      placeholder="Sala 2"
                    />
                  </Field>
                  <Field label="Bairro">
                    <Input
                      value={bairro}
                      onChange={(event) => setBairro(event.target.value)}
                      maxLength={120}
                      placeholder="Centro"
                    />
                  </Field>
                </div>
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-[minmax(0,1fr)_170px]">
                  <Field label="Município">
                    <Input
                      value={municipio}
                      onChange={(event) => setMunicipio(event.target.value)}
                      maxLength={120}
                      placeholder="Fortaleza"
                    />
                  </Field>
                  <Field label="Código IBGE" hint="7 dígitos (opcional).">
                    <Input
                      value={codigoMunicipioIbge}
                      onChange={(event) =>
                        setCodigoMunicipioIbge(event.target.value.replace(/\D/g, '').slice(0, 7))
                      }
                      inputMode="numeric"
                      maxLength={7}
                      placeholder="2304400"
                    />
                  </Field>
                </div>
              </div>
            </FormSection>
          ) : null}

          {/* ---------------- Honorários e tags ---------------- */}
          <FormSection icon={Banknote} title="Honorários e tags">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[220px_minmax(0,1fr)]">
              <Field
                label="Honorários"
                htmlFor="client-honorarios"
                hint="Opcional. Apague tudo para remover o valor."
              >
                <div className="relative">
                  <Banknote
                    className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]"
                    aria-hidden="true"
                  />
                  <Input
                    id="client-honorarios"
                    inputMode="numeric"
                    className="pl-10 text-right tabular-nums"
                    placeholder="R$ 0,00"
                    value={digitsToCurrencyText(honorariosDigits)}
                    onChange={(event) =>
                      setHonorariosDigits(event.target.value.replace(/\D+/g, '').slice(0, 11))
                    }
                  />
                </div>
              </Field>
              <Field label="Tags" hint="Separe por vírgula. Ex.: fiscal, folha, ativo.">
                <Input
                  value={tags}
                  onChange={(event) => setTags(event.target.value)}
                  placeholder="fiscal, folha, ativo"
                />
              </Field>
            </div>
          </FormSection>

          {/* ---------------- Consentimento LGPD ---------------- */}
          <label
            className={cn(
              'flex cursor-pointer items-start gap-3 rounded-2xl border p-4 text-sm leading-relaxed transition-colors',
              consent
                ? 'border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)]'
                : 'border-[var(--pv-border)] hover:border-brand-300 hover:bg-[var(--pv-accent-soft)]',
            )}
          >
            <Checkbox
              checked={consent}
              onCheckedChange={(checked) => setConsent(checked === true)}
              className="mt-0.5"
            />
            <span className="min-w-0">
              <span className="flex items-center gap-2 text-sm font-semibold text-[var(--pv-text)]">
                <ShieldCheck
                  className="h-4 w-4 shrink-0 text-brand-600 dark:text-brand-300"
                  aria-hidden="true"
                />
                Autorização do titular (LGPD)
              </span>
              <span className="mt-1 block text-xs leading-relaxed text-[var(--pv-muted)]">
                Declaro que o escritório possui autorização do titular para tratar os dados e usar
                os certificados deste cliente.
              </span>
            </span>
          </label>
        </div>
      </div>

      {/* ---------------- Rodapé de ações ---------------- */}
      <div
        className={
          isDialog
            ? 'shrink-0 border-t border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-5 py-4 sm:px-6'
            : 'border-t border-[var(--pv-border)] pt-4'
        }
      >
        <div className="grid gap-3">
          {error ? (
            <div
              role="alert"
              className="pv-anim-slide-up flex items-start gap-2 rounded-xl border border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)] px-3 py-2 text-xs font-medium leading-snug text-[var(--pv-danger)]"
            >
              <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-[var(--pv-muted)]">
              <span aria-hidden="true" className="font-bold text-[var(--pv-danger)]">
                *
              </span>{' '}
              Campos obrigatórios
            </p>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
              {onCancel ? (
                <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
                  Cancelar
                </Button>
              ) : null}
              <Button type="submit" disabled={busy || !draftGate.ok}>
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : client ? (
                  <Check className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                )}
                {busy ? 'Salvando…' : client ? 'Salvar alterações' : 'Cadastrar cliente'}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </form>
  )
}
