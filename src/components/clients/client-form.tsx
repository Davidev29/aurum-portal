'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Loader2, ScanSearch, Banknote } from 'lucide-react'
import type { Client, ClientInput } from '@shared/types'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useInvalidate } from '@/lib/queries'
import { formatDocumentPartial, onlyDigits } from '@shared/validation'
import { formatCep, UF_SIGLAS } from '@shared/address'
import { validateClientDraft } from '@shared/client-registration-gate'
import { centsToDigits, digitsToCents, digitsToCurrencyText } from '@shared/currency'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/switch'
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
  const [uf, setUf] = React.useState(client?.uf ?? '')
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
    setUf(client?.uf ?? '')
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

  const handleDocumentChange = (value: string) => {
    setDocument(formatDocumentPartial(value))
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
                  ? 'Buscar razão social, contato e endereço na Brasil API'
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
            Somente o CNPJ sai da estação; a consulta é auditada.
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

          <fieldset className="grid gap-4 rounded-xl border border-[var(--pv-border)] p-4">
            <legend className="px-1 text-sm font-semibold text-[var(--pv-text)]">Endereço</legend>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[160px_1fr]">
              <Field label="CEP">
                <Input
                  value={formatCep(cep)}
                  onChange={(event) => setCep(event.target.value.replace(/\D/g, '').slice(0, 8))}
                  inputMode="numeric"
                  maxLength={9}
                  placeholder="00000-000"
                  aria-label="CEP do endereço da empresa"
                />
              </Field>
              <Field
                label="UF"
                hint="Estado do endereço (ex.: CE). Decide quais portais estaduais a coleta de notas usa."
              >
                <Input
                  value={uf}
                  onChange={(event) =>
                    setUf(
                      event.target.value
                        .toUpperCase()
                        .replace(/[^A-Z]/g, '')
                        .slice(0, 2),
                    )
                  }
                  maxLength={2}
                  placeholder="CE"
                  list="client-uf-siglas"
                  aria-label="UF do endereço da empresa"
                />
                <datalist id="client-uf-siglas">
                  {UF_SIGLAS.map((sigla) => (
                    <option key={sigla} value={sigla} />
                  ))}
                </datalist>
              </Field>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_130px]">
              <Field label="Logradouro">
                <Input
                  value={logradouro}
                  onChange={(event) => setLogradouro(event.target.value)}
                  maxLength={200}
                  placeholder="Av. Paulista"
                />
              </Field>
              <Field label="Número">
                <Input
                  value={numero}
                  onChange={(event) => setNumero(event.target.value)}
                  maxLength={20}
                  placeholder="1000"
                />
              </Field>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_160px]">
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
          </fieldset>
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

      <Field label="Honorários" hint="Opcional; apagar tudo remove o valor salvo.">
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

      <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--pv-border)] p-3.5 text-sm leading-relaxed transition-colors hover:border-brand-300 hover:bg-[var(--pv-accent-soft)] dark:hover:bg-[var(--pv-accent-soft)]">
        <Checkbox
          checked={consent}
          onCheckedChange={(checked) => setConsent(checked === true)}
          className="mt-0.5"
        />
        <span>
          Declaro que o escritório possui autorização do titular para tratar os dados e usar os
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
