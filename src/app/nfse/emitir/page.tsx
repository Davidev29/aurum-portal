'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, ArrowRight, FileText, Loader2, Plus, Receipt, Save } from 'lucide-react'
import type { Client } from '@shared/types'
import {
  SIMPLES_SISTEMATICAS,
  baseIbsCbs,
  calcIssProprio,
  calcRetencao,
  calcRetencoes,
  formatBr,
  parseBrNumber,
  round2,
} from '@shared/nfse-tributos'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useClients } from '@/lib/queries'
import {
  useNfseProfiles,
  useNfseTomadores,
  useNfseStatus,
  useNfseTaxSettings,
} from '@/lib/nfse-queries'
import { useIsEmitter, useSearchParam } from '@/lib/hooks'
import { AppShell } from '@/components/app-shell'
import { TomadorFormDialog } from '@/components/nfse/tomador-form-dialog'
import { ProfileFormDialog } from '@/components/nfse/profile-form-dialog'
import { EmitterPageFrame } from '@/components/nfse/emitter-page-frame'
import { selectEmitterView } from '@/components/nfse/nfse-emitter-shell'
import { CtribNacCombobox } from '@/components/nfse/ctribnac-combobox'
import { NbsCombobox } from '@/components/nfse/nbs-combobox'
import { CindOpCombobox } from '@/components/nfse/cindop-combobox'
import { CstCombobox } from '@/components/nfse/cst-combobox'
import { CclassTribCombobox } from '@/components/nfse/cclasstrib-combobox'
import { MunicipioCombobox } from '@/components/nfse/municipio-combobox'
import {
  findCclassTrib,
  findCindOp,
  findCst,
  findCtribNac,
  findMunicipio,
  findNbs,
  isCclassTribOfCst,
  isConstrucaoCivilCode,
} from '@shared/nfse-catalogo'
import type {
  NfseEmissionPayload,
  NfseProfileField,
  NfseProfilePayload,
} from '@shared/nfse-emissao'
import { profileToDraftUpdates } from '@shared/nfse-emissao'
import { erroSerieForaDaFaixa, formatarSerie, isSerieApi } from '@shared/nfse-series'
import { formatDocumentMasked } from '@/lib/utils'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { Alert } from '@/components/ui/alert'
import { Field } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

type OpType = 'padrao' | 'obra' | 'evento' | 'exportacao' | 'reembolso' | 'compraGov'

const STEPS = [
  { id: 1, label: 'Contexto' },
  { id: 2, label: 'Tomador' },
  { id: 3, label: 'Serviço' },
  { id: 4, label: 'Valores' },
] as const

export default function NfseEmitirPage() {
  const router = useRouter()
  const { data: clients } = useClients({ status: 'active' })
  const queryClientId = useSearchParam('clientId') ?? ''
  const reprocessarId = useSearchParam('reprocessar') ?? ''
  const emitter = useIsEmitter()
  const [selectedClientId, setClientId] = React.useState(queryClientId)
  const clientId = queryClientId || selectedClientId
  const [tomadorDialogOpen, setTomadorDialogOpen] = React.useState(false)
  const [profileDialogOpen, setProfileDialogOpen] = React.useState(false)
  const [competencia, setCompetencia] = React.useState(() => {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  })
  const [dhEmiFixo] = React.useState(() => new Date().toISOString())
  const [locPrestacao, setLocPrestacao] = React.useState('')
  const [obraCno, setObraCno] = React.useState('')
  const [obraCib, setObraCib] = React.useState('')
  const [obraInscricaoImobiliaria, setObraInscricaoImobiliaria] = React.useState('')
  const [obraCep, setObraCep] = React.useState('')
  const [obraLogradouro, setObraLogradouro] = React.useState('')
  const [obraNumero, setObraNumero] = React.useState('')
  const [obraComplemento, setObraComplemento] = React.useState('')
  const [obraBairro, setObraBairro] = React.useState('')
  const [obraCidade, setObraCidade] = React.useState('')
  const [obraCmun, setObraCmun] = React.useState('')
  const [obraUf, setObraUf] = React.useState('')

  const { data: profiles } = useNfseProfiles(clientId || null)
  const { data: tomadores } = useNfseTomadores(clientId || null)
  const { data: taxSettings } = useNfseTaxSettings(clientId || null)
  const { data: nfseStatusRaw, isLoading: statusLoading } = useNfseStatus()
  const nfseStatus = nfseStatusRaw as
    { simulado?: boolean; ambienteDefault?: string; realTransportEnabled?: boolean } | undefined

  const [tomadorId, setTomadorId] = React.useState('')
  const [tomadorTipo, setTomadorTipo] = React.useState<
    'identificado' | 'nao_identificado' | 'exterior'
  >('identificado')
  const [tomadorExterior, setTomadorExterior] = React.useState({
    nome: '',
    nifExterior: '',
    paisISO2: '',
    email: '',
  })
  const [perfilId, setPerfilId] = React.useState('')
  const [touched, setTouched] = React.useState<ReadonlySet<NfseProfileField>>(new Set())
  const [cTribNac, setCTribNac] = React.useState('')
  const [cTribMun, setCTribMun] = React.useState('')
  const [nbs, setNbs] = React.useState('')
  const [cIndOp, setCIndOp] = React.useState('')
  const [cst, setCst] = React.useState('')
  const [cClassTrib, setCClassTrib] = React.useState('')
  const [descricao, setDescricao] = React.useState('')
  const [serie, setSerie] = React.useState('00001')
  const [observacao, setObservacao] = React.useState('')

  const [vServ, setVServ] = React.useState('')
  const [descIncond, setDescIncond] = React.useState('')
  const [deducao, setDeducao] = React.useState('')
  const [aliquotaIss, setAliquotaIss] = React.useState('')
  const [issRetido, setIssRetido] = React.useState(false)
  const [pisAliq, setPisAliq] = React.useState('')
  const [cofinsAliq, setCofinsAliq] = React.useState('')
  const [csllAliq, setCsllAliq] = React.useState('')
  const [irrfAliq, setIrrfAliq] = React.useState('')
  const [inssAliq, setInssAliq] = React.useState('')
  const [issRetAliq, setIssRetAliq] = React.useState('')
  const [pIbs, setPIbs] = React.useState('')
  const [pCbs, setPCbs] = React.useState('')
  const [vAjusteBC, setVAjusteBC] = React.useState('')
  const [ufIbs, setUfIbs] = React.useState('')
  const [munIbs, setMunIbs] = React.useState('')
  const [fedIbs, setFedIbs] = React.useState('')

  const [opType, setOpType] = React.useState<OpType>('padrao')
  const [eventoNome, setEventoNome] = React.useState('')
  const [eventoDtIni, setEventoDtIni] = React.useState('')
  const [eventoDtFim, setEventoDtFim] = React.useState('')
  const [eventoId, setEventoId] = React.useState('')
  const [eventoCep, setEventoCep] = React.useState('')
  const [eventoLogradouro, setEventoLogradouro] = React.useState('')
  const [eventoNumero, setEventoNumero] = React.useState('')
  const [eventoCidade, setEventoCidade] = React.useState('')
  const [eventoCmun, setEventoCmun] = React.useState('')
  const [eventoUf, setEventoUf] = React.useState('')

  const [comExtModo, setComExtModo] = React.useState('')
  const [comExtVinculo, setComExtVinculo] = React.useState('')
  const [comExtMoeda, setComExtMoeda] = React.useState('')
  const [comExtValorMoeda, setComExtValorMoeda] = React.useState('')
  const [comExtMecanismo, setComExtMecanismo] = React.useState('')
  const [comExtDI, setComExtDI] = React.useState('')
  const [comExtRE, setComExtRE] = React.useState('')
  const [comExtMDIC, setComExtMDIC] = React.useState('')

  const [reembolsoValor, setReembolsoValor] = React.useState('')
  const [compraGov, setCompraGov] = React.useState(false)

  const [servicoExterior, setServicoExterior] = React.useState(false)
  const [temIntermediario, setTemIntermediario] = React.useState(false)
  const [indDest, setIndDest] = React.useState<'0' | '1'>('0')
  const [destDoc, setDestDoc] = React.useState('')
  const [destNome, setDestNome] = React.useState('')
  const [intermDoc, setIntermDoc] = React.useState('')
  const [intermNome, setIntermNome] = React.useState('')
  const [substChave, setSubstChave] = React.useState('')
  const [substMotivo, setSubstMotivo] = React.useState('')
  const [cMotivoEmisTI, setCMotivoEmisTI] = React.useState('')
  const [chNFSeRej, setChNFSeRej] = React.useState('')

  const [activeStep, setActiveStep] = React.useState(1)
  const [previewOpen, setPreviewOpen] = React.useState(false)
  const [previewQr, setPreviewQr] = React.useState<string | null>(null)
  const [previewChave, setPreviewChave] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  /** Uma intenção de emissão = uma chave. Reenvios reaproveitam o mesmo job. */
  const idempotencyRef = React.useRef<string | null>(null)
  const nextIdempotencyKey = () => {
    if (!idempotencyRef.current) idempotencyRef.current = crypto.randomUUID()
    return idempotencyRef.current
  }

  React.useEffect(() => {
    if (queryClientId) setClientId(queryClientId)
  }, [queryClientId])

  React.useEffect(() => {
    if (!reprocessarId) return
    try {
      const raw = sessionStorage.getItem(`nfse:reprocessar:${reprocessarId}`)
      if (!raw) return
      const draft = JSON.parse(raw) as Record<string, unknown>
      idempotencyRef.current = null // nova intenção (reprocessamento)
      const servico = (draft.servico ?? {}) as Record<string, unknown>
      const valores = (draft.valores ?? {}) as Record<string, unknown>
      const ibsCbs = (draft.ibsCbs ?? {}) as Record<string, unknown>
      const tomador = (draft.tomador ?? {}) as Record<string, unknown>
      const obra = (draft.obra ?? {}) as Record<string, unknown>
      const str = (v: unknown) => (v == null ? '' : String(v))
      if (servico.cTribNac) setCTribNac(str(servico.cTribNac))
      if (servico.cTribMun) setCTribMun(str(servico.cTribMun))
      if (servico.nbs) setNbs(str(servico.nbs))
      if (ibsCbs.cIndOp) setCIndOp(str(ibsCbs.cIndOp))
      if (ibsCbs.cst) setCst(str(ibsCbs.cst))
      if (ibsCbs.cClassTrib) setCClassTrib(str(ibsCbs.cClassTrib))
      if (servico.xDesc) setDescricao(str(servico.xDesc))
      if (servico.cLocPrestacao) setLocPrestacao(str(servico.cLocPrestacao))
      if (draft.competencia) setCompetencia(str(draft.competencia))
      if (valores.vServ) setVServ(str(valores.vServ).replace('.', ','))
      if (valores.pAliq) setAliquotaIss(str(valores.pAliq).replace('.', ','))
      if (valores.pisAliq) setPisAliq(str(valores.pisAliq).replace('.', ','))
      if (valores.cofinsAliq) setCofinsAliq(str(valores.cofinsAliq).replace('.', ','))
      if (valores.csllAliq) setCsllAliq(str(valores.csllAliq).replace('.', ','))
      if (valores.irrfAliq) setIrrfAliq(str(valores.irrfAliq).replace('.', ','))
      if (valores.inssAliq) setInssAliq(str(valores.inssAliq).replace('.', ','))
      setIssRetido(Boolean(valores.issRetido))
      if (obra.cno) {
        setOpType('obra')
        setObraCno(str(obra.cno))
        setObraInscricaoImobiliaria(str(obra.inscricaoImobiliaria))
        setObraCep(str(obra.cep))
        setObraLogradouro(str(obra.logradouro))
        setObraNumero(str(obra.numero))
        setObraComplemento(str(obra.complemento))
        setObraBairro(str(obra.bairro))
        setObraCidade(str(obra.cidade))
        setObraCmun(str(obra.cMun))
        setObraUf(str(obra.uf))
      }
      const doc = str(tomador.documento).replace(/\D/g, '')
      const found = (tomadores ?? []).find((t) =>
        doc && String((t as Record<string, unknown>).document ?? '').replace(/\D/g, '') === doc
          ? true
          : false,
      ) as { id?: string } | undefined
      if (found?.id) setTomadorId(found.id)
      if (draft.profileId) setPerfilId(str(draft.profileId))
      toast.info('Nota rejeitada reaberta — corrija os campos destacados e reemita.')
      sessionStorage.removeItem(`nfse:reprocessar:${reprocessarId}`)
    } catch {
      toast.info('Não foi possível restaurar o rascunho desta nota.')
    }
  }, [reprocessarId, tomadores])

  React.useEffect(() => {
    if (isConstrucaoCivilCode(cTribNac)) {
      setOpType('obra')
    }
  }, [cTribNac])

  React.useEffect(() => {
    const t = taxSettings as Record<string, string | null> | undefined
    if (!t) return
    // Local de prestação padrão = município do prestador já cadastrado. Sem
    // isso a emissão era bloqueada por um campo que o operador não sabia que
    // precisava preencher (mensagem genérica de "campos não preenchidos").
    if (t.prestadorCMun && !locPrestacao) {
      setLocPrestacao(String(t.prestadorCMun).replace(/\D/g, '').slice(0, 7))
    }
    if (t.issAliquota && !aliquotaIss) setAliquotaIss(String(t.issAliquota).replace('.', ','))
    if (t.pisAliquota && !pisAliq) setPisAliq(String(t.pisAliquota).replace('.', ','))
    if (t.cofinsAliquota && !cofinsAliq) setCofinsAliq(String(t.cofinsAliquota).replace('.', ','))
    if (t.csllAliquota && !csllAliq) setCsllAliq(String(t.csllAliquota).replace('.', ','))
    if (t.irrfAliquota && !irrfAliq) setIrrfAliq(String(t.irrfAliquota).replace('.', ','))
    if (t.inssAliquota && !inssAliq) setInssAliq(String(t.inssAliquota).replace('.', ','))
    if (t.ibsAliquota && !pIbs) setPIbs(String(t.ibsAliquota).replace('.', ','))
    if (t.cbsAliquota && !pCbs) setPCbs(String(t.cbsAliquota).replace('.', ','))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taxSettings])

  const mark = (field: NfseProfileField) => setTouched((current) => new Set(current).add(field))

  const aplicarPerfil = async (profileId: string) => {
    setPerfilId(profileId)
    if (!profileId) return
    try {
      const versions = (await aurumBitPortal().nfse?.profiles?.versions?.(profileId)) as Array<{
        payloadJson?: Record<string, unknown> | null
        validFrom?: string | null
        validTo?: string | null
      }>
      const vigente =
        versions?.find((v) => {
          const from = v.validFrom?.slice(0, 7)
          const to = v.validTo?.slice(0, 7)
          return (!from || from <= competencia) && (!to || to >= competencia)
        }) ?? versions?.[0]
      const latest = vigente?.payloadJson as NfseProfilePayload | undefined
      if (!latest) return
      const updates = profileToDraftUpdates(latest, { touched })
      const f = updates.fields
      if (f.cTribNac) setCTribNac(f.cTribNac)
      if (f.cTribMun) setCTribMun(f.cTribMun)
      if (f.nbs) setNbs(f.nbs)
      if (f.cIndOp) setCIndOp(f.cIndOp)
      if (f.cst) setCst(f.cst)
      if (f.cClassTrib) setCClassTrib(f.cClassTrib)
      if (f.aliquotaIss) setAliquotaIss(f.aliquotaIss)
      if (f.descricao) setDescricao(f.descricao)
      if (f.pisAliq) setPisAliq(f.pisAliq)
      if (f.cofinsAliq) setCofinsAliq(f.cofinsAliq)
      if (f.csllAliq) setCsllAliq(f.csllAliq)
      if (f.irrfAliq) setIrrfAliq(f.irrfAliq)
      if (f.inssAliq) setInssAliq(f.inssAliq)
      if (f.issRetAliq) setIssRetAliq(f.issRetAliq)
      if (updates.issRetido !== null && updates.issRetido !== undefined) {
        setIssRetido(updates.issRetido)
      }
      if (updates.obra) {
        const o = updates.obra
        setOpType('obra')
        setObraCno(o.cno)
        setObraInscricaoImobiliaria(o.inscricaoImobiliaria)
        setObraCep(o.cep)
        setObraLogradouro(o.logradouro)
        setObraNumero(o.numero)
        setObraComplemento(o.complemento)
        setObraBairro(o.bairro)
        setObraCidade(o.cidade)
        setObraCmun(o.cMun)
        setObraUf(o.uf)
      } else if (!touched.has('obra')) {
        setOpType('padrao')
        setObraCno('')
        setObraCib('')
        setObraInscricaoImobiliaria('')
        setObraCep('')
        setObraLogradouro('')
        setObraNumero('')
        setObraComplemento('')
        setObraBairro('')
        setObraCidade('')
        setObraCmun('')
        setObraUf('')
      }
      toast.success('Perfil aplicado — confira os tributos.')
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  const clienteSelecionado = React.useMemo(
    () => (clients ?? []).find((c: Client) => c.id === clientId) ?? null,
    [clients, clientId],
  )

  const nVServ = parseBrNumber(vServ)
  const nDesc = parseBrNumber(descIncond)
  const nDed = parseBrNumber(deducao)
  const nPIss = parseBrNumber(aliquotaIss)
  const vBC = round2(Math.max(0, nVServ - nDesc - nDed))
  const vISS = calcIssProprio(vBC, nPIss)
  const vBaseIbsCbs = baseIbsCbs({ vServ: nVServ, vDescIncond: nDesc, deducao: nDed })
  const ret = calcRetencoes({
    vServ: nVServ,
    pis: parseBrNumber(pisAliq),
    cofins: parseBrNumber(cofinsAliq),
    csll: parseBrNumber(csllAliq),
    irrf: parseBrNumber(irrfAliq),
    inss: parseBrNumber(inssAliq),
    issRetido: issRetido ? parseBrNumber(issRetAliq || aliquotaIss) : 0,
  })
  const totalNota = round2(nVServ - nDesc)
  const nPIbs = parseBrNumber(pIbs)
  const nPCbs = parseBrNumber(pCbs)
  const vIbsEst = calcRetencao(vBaseIbsCbs, nPIbs)
  const vCbsEst = calcRetencao(vBaseIbsCbs, nPCbs)
  const sistematicaEmpresa =
    (taxSettings as { simplesSistematica?: string | null } | undefined)?.simplesSistematica ||
    'simples_das'
  const sistInfo = SIMPLES_SISTEMATICAS.find((s) => s.value === sistematicaEmpresa)

  const tomadorNome = React.useMemo(() => {
    if (tomadorTipo === 'exterior') return tomadorExterior.nome
    const list = (tomadores ?? []) as Array<{ id?: string; nome?: string; name?: string }>
    const t = list.find((x) => x.id === tomadorId)
    return t?.nome ?? t?.name ?? ''
  }, [tomadores, tomadorId, tomadorTipo, tomadorExterior.nome])

  const ctribNacInfo = React.useMemo(() => findCtribNac(cTribNac), [cTribNac])
  const nbsInfo = React.useMemo(() => findNbs(nbs), [nbs])
  const cstInfo = React.useMemo(() => findCst(cst), [cst])
  const cClassTribInfo = React.useMemo(() => findCclassTrib(cClassTrib), [cClassTrib])
  const cIndOpInfo = React.useMemo(() => findCindOp(cIndOp), [cIndOp])
  const locPrestInfo = React.useMemo(() => findMunicipio(locPrestacao), [locPrestacao])

  const stepProgress = !clientId
    ? 1
    : !tomadorId && tomadorTipo === 'identificado'
      ? 2
      : !descricao || !cTribNac
        ? 3
        : 4

  const serieNormalizada = formatarSerie(serie)
  const serieOk = isSerieApi(serieNormalizada)
  const erroSerie =
    serie.trim() && !serieOk ? erroSerieForaDaFaixa(serieNormalizada || serie) : null
  const nbsDigits = nbs.replace(/\D/g, '')
  const cstDigits = cst.replace(/\D/g, '')
  const cClassDigits = cClassTrib.replace(/\D/g, '')
  const cIndOpDigits = cIndOp.replace(/\D/g, '')
  const tomadorRecord = (tomadores ?? []).find((x: any) => (x.id ?? x.id) === tomadorId) as any
  const tomadorCmunOk =
    tomadorTipo !== 'identificado' ||
    String(tomadorRecord?.cMun ?? '').replace(/\D/g, '').length === 7
  const isValid = Boolean(
    clientId &&
    (tomadorTipo !== 'identificado' || tomadorId) &&
    (tomadorTipo !== 'exterior' ||
      (tomadorExterior.nome && tomadorExterior.nifExterior && tomadorExterior.paisISO2)) &&
    tomadorCmunOk &&
    descricao &&
    cTribNac &&
    nbsDigits.length === 9 &&
    cstDigits.length === 3 &&
    cClassDigits.length === 6 &&
    cIndOpDigits.length === 6 &&
    nVServ > 0 &&
    serieOk &&
    locPrestacao.replace(/\D/g, '').length === 7,
  )

  const previewChaveGerada = React.useMemo(() => {
    const cMun = (locPrestacao || '0000000').replace(/\D/g, '').padStart(7, '0').slice(0, 7)
    const dh = (competencia || '').replace(/\D/g, '').slice(0, 6).padEnd(6, '0')
    const doc = (clienteSelecionado?.document ?? '')
      .replace(/\D/g, '')
      .padStart(14, '0')
      .slice(0, 14)
    const ser = (serieNormalizada || '00001').replace(/\D/g, '').padStart(5, '0').slice(0, 5)
    const num = '0000000000'
    const tipo = '1'
    const cod = '00'
    const base = `${cMun}${dh}${doc}${ser}${num}${tipo}${cod}`
    return base.padEnd(50, '0').slice(0, 50)
  }, [locPrestacao, competencia, clienteSelecionado?.document, serieNormalizada])

  const buildPayload = (): NfseEmissionPayload => {
    const tomadorList = (tomadores ?? []) as Array<Record<string, unknown>>
    const t = tomadorList.find((x) => (x.id as string) === tomadorId) as
      Record<string, unknown> | undefined
    let tomador: NfseEmissionPayload['tomador']
    if (tomadorTipo === 'exterior') {
      tomador = {
        tipo: 'exterior' as const,
        nome: tomadorExterior.nome,
        nifExterior: tomadorExterior.nifExterior,
        paisISO2: tomadorExterior.paisISO2,
        email: tomadorExterior.email || null,
      }
    } else if (tomadorTipo === 'nao_identificado') {
      tomador = { tipo: 'nao_identificado' as const }
    } else {
      const doc = String(t?.document ?? t?.documento ?? '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
      const nome = String(t?.name ?? t?.nome ?? '').trim() || 'Tomador'
      const email = (t?.email as string) || null
      tomador =
        doc.length >= 11
          ? {
              tipo: 'identificado' as const,
              documento: doc,
              nome,
              email,
              telefone: ((t?.phone as string) || null) as string | null,
              cep: (String(t?.cep ?? '').replace(/\D/g, '') || '00000000') as string,
              logradouro: (String(t?.logradouro ?? 'Não informado') || 'Não informado') as string,
              numero: (String(t?.numero ?? 'S/N') || 'S/N') as string,
              complemento: ((t?.complemento as string) || null) as string | null,
              bairro: ((t?.bairro as string) || null) as string | null,
              municipio: (String(t?.municipio ?? 'Não informado') || 'Não informado') as string,
              cMun: (String(t?.cMun ?? '').replace(/\D/g, '') || '0000000') as string,
              uf: (String(t?.uf ?? 'SP').toUpperCase() || 'SP') as string,
            }
          : { tipo: 'nao_identificado' as const }
    }
    const comExt =
      opType === 'exportacao'
        ? {
            modoPrestacao: comExtModo || null,
            vinculo: comExtVinculo || null,
            moeda: comExtMoeda || null,
            valorMoeda: parseBrNumber(comExtValorMoeda) || null,
            mecanismoApoio: comExtMecanismo || null,
            di: comExtDI || null,
            re: comExtRE || null,
            mdic: comExtMDIC || null,
          }
        : null
    const dest =
      servicoExterior && indDest === '1' && (destDoc || destNome)
        ? { documento: destDoc || null, nome: destNome || null }
        : null
    const interm =
      temIntermediario && (intermDoc || intermNome)
        ? { documento: intermDoc || null, nome: intermNome || null }
        : null
    const subst =
      servicoExterior && substChave && substMotivo
        ? { chSubstda: substChave, cMotivo: substMotivo }
        : null
    return {
      idempotencyKey: nextIdempotencyKey(),
      clientId,
      profileId: perfilId || undefined,
      tomador,
      competencia,
      dhEmi: new Date().toISOString(),
      serie: serieNormalizada,
      servico: {
        cTribNac: cTribNac.replace(/\D/g, ''),
        cTribMun: cTribMun.trim() || null,
        nbs: nbs.replace(/\D/g, ''),
        xDesc: descricao.trim(),
        cLocPrestacao: locPrestacao.replace(/\D/g, '') || null,
      },
      valores: {
        vServ: nVServ,
        vDescIncond: nDesc,
        vDescCond: 0,
        deducao: nDed,
        pAliq: nPIss,
        issRetido,
        pisAliq: parseBrNumber(pisAliq) || null,
        cofinsAliq: parseBrNumber(cofinsAliq) || null,
        csllAliq: parseBrNumber(csllAliq) || null,
        irrfAliq: parseBrNumber(irrfAliq) || null,
        inssAliq: parseBrNumber(inssAliq) || null,
        issRetidoAliq: issRetido ? parseBrNumber(issRetAliq || aliquotaIss) || null : null,
        simplesSistematica: sistematicaEmpresa as
          'simples_das' | 'regime_regular' | 'hibrido' | 'imune_isenta',
        pIbs: nPIbs || null,
        pCbs: nPCbs || null,
      },
      ibsCbs: {
        cst: cst.replace(/\D/g, ''),
        cClassTrib: cClassTrib.replace(/\D/g, ''),
        cIndOp: cIndOp.replace(/\D/g, ''),
      },
      obra:
        opType === 'obra' || isConstrucaoCivilCode(cTribNac)
          ? {
              cno: obraCno.trim() || null,
              cib: obraCib.trim() || null,
              inscricaoImobiliaria: obraInscricaoImobiliaria.trim() || null,
              cep: obraCep.replace(/\D/g, '') || null,
              logradouro: obraLogradouro.trim() || null,
              numero: obraNumero.trim() || null,
              complemento: obraComplemento.trim() || null,
              bairro: obraBairro.trim() || null,
              cidade: obraCidade.trim() || null,
              cMun: obraCmun.replace(/\D/g, '') || null,
              uf: obraUf.trim().toUpperCase() || null,
            }
          : null,
      observacao: observacao.trim() || (tomadorNome ? `Tomador: ${tomadorNome}` : null),
      indDest: servicoExterior && indDest === '1' ? 1 : 0,
      dest,
      interm,
      subst,
      cMotivoEmisTI: servicoExterior ? cMotivoEmisTI.trim() || null : null,
      chNFSeRej: servicoExterior ? chNFSeRej.trim() || null : null,
      comExt,
      vAjusteBCIBSCBSComExt: servicoExterior ? parseBrNumber(vAjusteBC) || null : null,
    }
  }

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
      if (!clientId) {
        toast.error('Selecione o cliente prestador.')
        return
      }
      if (!descricao.trim()) {
        toast.error('Preencha a descrição do serviço.')
        return
      }
      if (cTribNac.replace(/\D/g, '').length !== 6) {
        toast.error('Selecione o código de tributação nacional (cTribNac).')
        return
      }
      if (nbs.replace(/\D/g, '').length !== 9) {
        toast.error('Selecione o NBS (9 dígitos).')
        return
      }
      if (cstDigits.length !== 3 || cClassDigits.length !== 6 || cIndOpDigits.length !== 6) {
        toast.error('Selecione CST (3), cClassTrib (6) e cIndOp (6) na aba Serviço.')
        return
      }
      if (!(nPIss >= 2 && nPIss <= 5)) {
        toast.error('Informe a alíquota do ISS entre 2% e 5%.')
        return
      }
      if (locPrestacao.replace(/\D/g, '').length !== 7) {
        toast.error('Informe o local da prestação (cMun IBGE, 7 dígitos).')
        return
      }
      if (!(nVServ > 0)) {
        toast.error('Informe o valor do serviço.')
        return
      }
      if (opType === 'obra' || isConstrucaoCivilCode(cTribNac)) {
        if (!obraCno.trim()) {
          toast.error('Informe o código da obra (CNO/CEI).')
          return
        }
        if (!obraCidade.trim()) {
          toast.error('Informe a cidade da obra.')
          return
        }
        if (obraCmun.replace(/\D/g, '').length !== 7) {
          toast.error('Informe o município da obra (cMun IBGE, 7 dígitos).')
          return
        }
        if (!obraUf.trim() || obraUf.trim().length !== 2) {
          toast.error('Informe a UF da obra.')
          return
        }
      }
      await aurumBitPortal().nfse?.preview?.(buildPayload())
      const chave = previewChaveGerada
      setPreviewChave(chave)
      try {
        const { toDataURL: qrcodeToDataURL } = await import('qrcode')
        const qr = await qrcodeToDataURL(`https://www.nfse.gov.br/ConsultaPublica?chave=${chave}`, {
          width: 104,
          margin: 1,
          errorCorrectionLevel: 'M',
        })
        setPreviewQr(qr)
      } catch {
        setPreviewQr(null)
      }
      setPreviewOpen(true)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const emitir = async () => {
    if (opType === 'obra' || isConstrucaoCivilCode(cTribNac)) {
      if (!obraCno.trim()) {
        toast.error('Informe o código da obra (CNO/CEI).')
        return
      }
      if (!obraCidade.trim()) {
        toast.error('Informe a cidade da obra.')
        return
      }
      if (obraCmun.replace(/\D/g, '').length !== 7) {
        toast.error('Informe o município da obra (cMun IBGE, 7 dígitos).')
        return
      }
      if (!obraUf.trim() || obraUf.trim().length !== 2) {
        toast.error('Informe a UF da obra.')
        return
      }
    }
    if (!isValid) {
      if (!serieOk) {
        toast.error(erroSerie ?? 'Série fora da faixa da API (E0010): use 00001–49999.')
        return
      }
      // Mensagem acionável: antes dizia "certificado" mesmo sendo um campo do
      // formulário que faltava, o que levava o operador a procurar erro errado.
      const faltando: string[] = []
      if (!clientId) faltando.push('cliente prestador')
      if (tomadorTipo === 'identificado' && !tomadorId) faltando.push('tomador')
      if (
        tomadorTipo === 'exterior' &&
        !(tomadorExterior.nome && tomadorExterior.nifExterior && tomadorExterior.paisISO2)
      ) {
        faltando.push('tomador exterior (nome, NIF e país)')
      }
      if (!tomadorCmunOk) faltando.push('município do tomador')
      if (!descricao) faltando.push('descrição do serviço')
      if (!cTribNac) faltando.push('cTribNac')
      if (nbsDigits.length !== 9) faltando.push('NBS')
      if (cstDigits.length !== 3 || cClassDigits.length !== 6 || cIndOpDigits.length !== 6) {
        faltando.push('CST / cClassTrib / cIndOp')
      }
      if (!(nPIss >= 2 && nPIss <= 5)) faltando.push('alíquota do ISS (2% a 5%)')
      if (!(nVServ > 0)) faltando.push('valor do serviço')
      if (locPrestacao.replace(/\D/g, '').length !== 7) faltando.push('local da prestação')
      toast.error(`Preencha: ${faltando.join(', ') || 'campos obrigatórios'}.`)
      return
    }
    setBusy(true)
    try {
      await aurumBitPortal().nfse?.emitir?.(buildPayload())
      idempotencyRef.current = null // emissão concluída: próximo clique = nova nota
      toast.success('Emissão solicitada.')
      if (emitter) {
        selectEmitterView('notas', clientId)
      } else {
        router.push('/nfse')
      }
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const profileList = (profiles ?? []) as Array<{ id?: string; name?: string; version?: number }>
  const tomadorList = (tomadores ?? []) as Array<{
    id?: string
    nome?: string
    name?: string
    documento?: string
    document?: string
  }>

  if (statusLoading) {
    const skeleton = (
      <>
        <PageHeader title="Emissão rápida" icon={<FileText className="h-5 w-5" />} />
        <ScreenSkeleton variant="detail" />
      </>
    )
    return emitter ? (
      <EmitterPageFrame clientId={clientId} active="emitir" isLoading>
        {skeleton}
      </EmitterPageFrame>
    ) : (
      <AppShell>{skeleton}</AppShell>
    )
  }

  const goNext = () => setActiveStep((s) => Math.min(4, s + 1))
  const goPrev = () => setActiveStep((s) => Math.max(1, s - 1))

  const stepper = (
    <ol
      className="pv-stagger mb-4 flex flex-wrap items-center gap-2"
      aria-label="Progresso da emissão"
    >
      {STEPS.map((s) => {
        const done = stepProgress > s.id
        const active = activeStep === s.id
        return (
          <li key={s.id}>
            <button
              type="button"
              onClick={() => {
                if (s.id <= stepProgress + 1) setActiveStep(s.id)
              }}
              aria-current={active ? 'step' : undefined}
              className={`pv-step pv-step-liquid rounded-full px-3 py-1 text-xs font-semibold transition-all duration-200 ${
                active
                  ? 'bg-[var(--pv-accent-solid)] text-[var(--pv-on-accent)] shadow-[var(--pv-shadow)]'
                  : done
                    ? 'bg-[var(--pv-success-soft)] text-[var(--pv-success)] ring-1 ring-inset ring-[var(--pv-success-border)]'
                    : 'bg-[var(--pv-panel-2)] text-[var(--pv-muted)]'
              }`}
            >
              <span
                key={`${activeStep}-${s.id}`}
                className="pv-step-wave"
                style={{ animationDelay: `${s.id * 70}ms` }}
                aria-hidden="true"
              />
              <span className="relative z-10">
                {s.id}. {s.label}
                {done ? ' ✓' : ''}
              </span>
            </button>
          </li>
        )
      })}
    </ol>
  )

  const resumo = (
    <aside aria-live="polite" className="space-y-3 lg:sticky lg:top-4">
      <div className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
        <div className="pv-eyebrow mb-2">Resumo da nota</div>
        <dl className="space-y-1.5 text-[13px]">
          <div className="flex justify-between gap-2">
            <dt className="text-[var(--pv-muted)]">Prestador</dt>
            <dd className="truncate font-semibold">{clienteSelecionado?.name ?? '—'}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-[var(--pv-muted)]">Tomador</dt>
            <dd className="truncate font-semibold">{tomadorNome || '—'}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-[var(--pv-muted)]">Competência</dt>
            <dd className="pv-num font-semibold">{competencia || '—'}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-[var(--pv-muted)]">Local prestação</dt>
            <dd className="truncate font-semibold">
              {locPrestInfo ? `${locPrestInfo.municipio}/${locPrestInfo.uf}` : locPrestacao || '—'}
            </dd>
          </div>
          <div className="border-t border-[var(--pv-border-subtle)] pt-2">
            <dt className="text-[var(--pv-muted)]">Serviço</dt>
            <dd className="font-semibold leading-snug">
              {ctribNacInfo?.description ?? (descricao ? descricao.slice(0, 80) : '—')}
            </dd>
            <dd className="mt-0.5 font-mono text-[11px] text-[var(--pv-muted)]">
              cTribNac {ctribNacInfo?.formatted ?? cTribNac ?? '—'}
            </dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-[var(--pv-muted)]">NBS</dt>
            <dd className="text-right font-mono text-[11px]">
              {nbsInfo ? nbsInfo.codigoFormatado : nbs || '—'}
            </dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-[var(--pv-muted)]">CST / cClassTrib</dt>
            <dd className="text-right font-mono text-[11px]">
              {cst || '—'} / {cClassTrib || '—'}
            </dd>
          </div>
          <div className="flex justify-between gap-2 border-t border-[var(--pv-border-subtle)] pt-2">
            <dt className="text-[var(--pv-muted)]">Total</dt>
            <dd className="pv-num text-[18px] font-semibold tracking-tight">
              R$ {formatBr(totalNota)}
            </dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-[var(--pv-muted)]">Líquido (após retenções)</dt>
            <dd className="pv-num font-semibold">R$ {formatBr(ret.liquido)}</dd>
          </div>
        </dl>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="rounded-[var(--pv-radius-control)] bg-[var(--pv-accent-soft)] px-3 py-2 ring-1 ring-inset ring-[var(--pv-accent-soft-border)]">
            <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--pv-accent)]">
              IBS{nPIbs ? ` ${formatBr(nPIbs)}%` : ''}
            </div>
            <div className="pv-num text-sm font-semibold">R$ {formatBr(vIbsEst)}</div>
          </div>
          <div className="rounded-[var(--pv-radius-control)] bg-[var(--pv-accent-soft)] px-3 py-2 ring-1 ring-inset ring-[var(--pv-accent-soft-border)]">
            <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--pv-accent)]">
              CBS{nPCbs ? ` ${formatBr(nPCbs)}%` : ''}
            </div>
            <div className="pv-num text-sm font-semibold">R$ {formatBr(vCbsEst)}</div>
          </div>
        </div>
        <div className="mt-3 flex gap-2">
          <Button
            variant="secondary"
            className="flex-1"
            onClick={() => void preview()}
            disabled={busy}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
            Prévia
          </Button>
          <Button className="flex-1" onClick={() => void emitir()} disabled={busy || !isValid}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Emitir
          </Button>
        </div>
        <p className="mt-1 text-[11px] text-[var(--pv-faint)]">Ctrl+Enter emite.</p>
      </div>
    </aside>
  )

  const content = (
    <>
      {!emitter ? (
        <PageHeader
          eyebrow="Módulo NFS-e"
          title="Emissão rápida"
          description="Emita uma NFS-e com tributos calculados automaticamente. Ctrl+Enter envia."
          icon={<FileText className="h-5 w-5" />}
          actions={
            <>
              {nfseStatus ? (
                <span
                  className={`rounded-full px-2 py-1 text-xs font-medium ${
                    nfseStatus.simulado
                      ? 'bg-amber-100 text-amber-800'
                      : nfseStatus.ambienteDefault === 'producao'
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-sky-100 text-sky-800'
                  }`}
                >
                  {nfseStatus.ambienteDefault === 'producao' ? 'Produção' : 'Homologação'}
                  {nfseStatus.simulado ? ' (simulado)' : ''}
                </span>
              ) : null}
              <Button variant="secondary" onClick={() => void preview()} disabled={busy}>
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <FileText className="h-4 w-4" />
                )}
                Prévia fiscal
              </Button>
              <Button onClick={() => void emitir()} disabled={busy || !isValid}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                Emitir
              </Button>
            </>
          }
        />
      ) : null}

      {stepper}

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0">
          <div
            key={activeStep}
            className="pv-anim-fade-up space-y-4 transition-all duration-300 ease-out"
          >
            {activeStep === 1 ? (
              <section className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
                <p className="pv-eyebrow">Passo 1 de 4</p>
                <h3 className="mb-3 text-sm font-bold">① Contexto</h3>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <Field label="Cliente prestador">
                    {queryClientId ? (
                      <div className="flex h-10 items-center rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-3 text-sm">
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
                  </Field>
                  <div>
                    <Field label="Data de emissão" hint="Fixa — sempre a data atual.">
                      <Input
                        value={new Date(dhEmiFixo).toLocaleDateString('pt-BR')}
                        readOnly
                        disabled
                        aria-label="Data de emissão"
                      />
                    </Field>
                  </div>
                  <div>
                    <Field label="Competência">
                      <Input
                        type="month"
                        value={competencia}
                        onChange={(e) => setCompetencia(e.target.value)}
                        aria-label="Competência"
                      />
                    </Field>
                  </div>
                  <div>
                    <Field
                      label="Local da prestação"
                      hint="Município onde o serviço é prestado. Sugestões ao digitar cidade/estado."
                    >
                      <MunicipioCombobox
                        value={locPrestacao}
                        onChange={(value) => setLocPrestacao(value.replace(/\D/g, '').slice(0, 7))}
                        aria-label="Local da prestação"
                      />
                    </Field>
                  </div>
                  <div>
                    <Field
                      label="Série"
                      hint="API: 00001–49999. Outros canais (móvel/web/transcrição) são recusados com E0010."
                      error={!serieOk && serie.trim() ? erroSerie : null}
                    >
                      <div className="flex items-stretch gap-2">
                        <Input
                          value={serie}
                          onChange={(e) => setSerie(e.target.value.replace(/\D/g, '').slice(0, 5))}
                          maxLength={5}
                          inputMode="numeric"
                          placeholder="00001"
                          className="min-w-0 flex-1 font-mono"
                          aria-label="Série da DPS"
                        />
                        <span
                          className={`inline-flex h-10 shrink-0 items-center rounded-[var(--pv-radius-control)] border px-2.5 text-xs font-bold ${
                            serieOk
                              ? 'border-[var(--pv-success-border)] bg-[var(--pv-success-soft)] text-[var(--pv-success)]'
                              : 'border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)] text-[var(--pv-danger)]'
                          }`}
                          title={
                            serieOk ? 'Faixa API (00001–49999)' : (erroSerie ?? 'Série inválida')
                          }
                        >
                          {serieOk ? 'API ✓' : 'E0010'}
                        </span>
                      </div>
                    </Field>
                  </div>
                  <div>
                    <Field label="Ambiente">
                      <Select
                        value={
                          nfseStatus?.ambienteDefault === 'producao' ? 'producao' : 'homologacao'
                        }
                        onChange={() => {}}
                      >
                        <option value="homologacao">Homologação</option>
                        <option value="producao">Produção</option>
                      </Select>
                    </Field>
                  </div>
                </div>
              </section>
            ) : null}

            {activeStep === 2 ? (
              <section className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
                <p className="pv-eyebrow">Passo 2 de 4</p>
                <h3 className="mb-3 text-sm font-bold">② Tomador</h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Tipo de tomador">
                    <Select
                      value={tomadorTipo}
                      onChange={(e) =>
                        setTomadorTipo(
                          e.target.value as 'identificado' | 'nao_identificado' | 'exterior',
                        )
                      }
                    >
                      <option value="identificado">Identificado (CPF/CNPJ)</option>
                      <option value="nao_identificado">Não identificado</option>
                      <option value="exterior">Exterior</option>
                    </Select>
                  </Field>
                  {tomadorTipo === 'identificado' ? (
                    <Field label="Tomador">
                      <div className="flex items-stretch gap-2">
                        <Select
                          value={tomadorId}
                          onChange={(e) => setTomadorId(e.target.value)}
                          className="min-w-0 flex-1"
                        >
                          <option value="">Selecione</option>
                          {tomadorList.map((t) => (
                            <option key={t.id} value={t.id ?? ''}>
                              {(t.nome ?? t.name ?? t.id) as string}
                            </option>
                          ))}
                        </Select>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => setTomadorDialogOpen(true)}
                          disabled={!clientId}
                          className="h-10 shrink-0"
                        >
                          <Plus className="h-4 w-4" />
                          Novo tomador
                        </Button>
                      </div>
                    </Field>
                  ) : null}
                </div>
                {tomadorTipo === 'exterior' ? (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <Field label="Nome do tomador (exterior)">
                      <Input
                        value={tomadorExterior.nome}
                        onChange={(e) =>
                          setTomadorExterior((s) => ({ ...s, nome: e.target.value }))
                        }
                        placeholder="Foreign Co"
                      />
                    </Field>
                    <Field label="NIF exterior">
                      <Input
                        value={tomadorExterior.nifExterior}
                        onChange={(e) =>
                          setTomadorExterior((s) => ({ ...s, nifExterior: e.target.value }))
                        }
                        placeholder="12345"
                      />
                    </Field>
                    <Field label="País (ISO2)">
                      <Input
                        value={tomadorExterior.paisISO2}
                        onChange={(e) =>
                          setTomadorExterior((s) => ({
                            ...s,
                            paisISO2: e.target.value.toUpperCase().slice(0, 2),
                          }))
                        }
                        placeholder="US"
                        maxLength={2}
                      />
                    </Field>
                    <Field label="E-mail">
                      <Input
                        value={tomadorExterior.email}
                        onChange={(e) =>
                          setTomadorExterior((s) => ({ ...s, email: e.target.value }))
                        }
                        placeholder="t@t.com"
                      />
                    </Field>
                  </div>
                ) : null}
                {!clientId ? (
                  <p className="mt-2 text-xs text-[var(--pv-muted)]">
                    Selecione um cliente para listar tomadores.
                  </p>
                ) : tomadorTipo === 'identificado' && tomadorList.length === 0 ? (
                  <p className="mt-2 text-xs text-[var(--pv-muted)]">Nenhum tomador cadastrado.</p>
                ) : null}
                <div className="mt-4 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
                  <div className="pv-eyebrow mb-3">Exterior e intermediário</div>
                  <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={servicoExterior}
                        onChange={(e) => {
                          const on = e.target.checked
                          setServicoExterior(on)
                          if (!on) {
                            setIndDest('0')
                            setDestDoc('')
                            setDestNome('')
                            setCMotivoEmisTI('')
                            setChNFSeRej('')
                            setSubstChave('')
                            setSubstMotivo('')
                          }
                        }}
                        className="h-5 w-5 shrink-0 accent-[var(--pv-accent-solid)]"
                        aria-label="Serviço para o exterior"
                      />
                      <span className="text-sm font-semibold">Serviço para o exterior</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={temIntermediario}
                        onChange={(e) => {
                          const on = e.target.checked
                          setTemIntermediario(on)
                          if (!on) {
                            setIntermDoc('')
                            setIntermNome('')
                          }
                        }}
                        className="h-5 w-5 shrink-0 accent-[var(--pv-accent-solid)]"
                        aria-label="Informar intermediário"
                      />
                      <span className="text-sm font-semibold">Informar intermediário</span>
                    </label>
                  </div>

                  {servicoExterior ? (
                    <div className="pv-anim-fade-up mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      <Field label="indDest">
                        <Select
                          value={indDest}
                          onChange={(e) => setIndDest(e.target.value as '0' | '1')}
                        >
                          <option value="0">0 — mesmo município</option>
                          <option value="1">1 — outro município/exterior</option>
                        </Select>
                      </Field>
                      <Field label="Destinatário (doc)">
                        <Input
                          value={destDoc}
                          onChange={(e) => setDestDoc(e.target.value)}
                          placeholder="CNPJ/CPF"
                        />
                      </Field>
                      <Field label="Destinatário (nome)">
                        <Input value={destNome} onChange={(e) => setDestNome(e.target.value)} />
                      </Field>
                      <Field label="Motivo emis. TI">
                        <Input
                          value={cMotivoEmisTI}
                          onChange={(e) => setCMotivoEmisTI(e.target.value.slice(0, 1))}
                          maxLength={1}
                        />
                      </Field>
                      <Field label="Chave NFSe rejeitada">
                        <Input
                          value={chNFSeRej}
                          onChange={(e) => setChNFSeRej(e.target.value)}
                          placeholder="44 dígitos"
                        />
                      </Field>
                      <Field label="Subst. — chave (44)">
                        <Input value={substChave} onChange={(e) => setSubstChave(e.target.value)} />
                      </Field>
                      <Field label="Subst. — motivo (2)">
                        <Input
                          value={substMotivo}
                          onChange={(e) => setSubstMotivo(e.target.value.slice(0, 2))}
                          maxLength={2}
                        />
                      </Field>
                    </div>
                  ) : null}

                  {temIntermediario ? (
                    <div className="pv-anim-fade-up mt-3 grid gap-3 sm:grid-cols-2">
                      <Field label="Intermediário (doc)">
                        <Input
                          value={intermDoc}
                          onChange={(e) => setIntermDoc(e.target.value)}
                          placeholder="CNPJ/CPF"
                        />
                      </Field>
                      <Field label="Intermediário (nome)">
                        <Input value={intermNome} onChange={(e) => setIntermNome(e.target.value)} />
                      </Field>
                    </div>
                  ) : null}

                  {!servicoExterior && !temIntermediario ? (
                    <p className="mt-3 text-xs text-[var(--pv-muted)]">
                      Marque uma flag acima para revelar os campos correspondentes.
                    </p>
                  ) : null}
                </div>
              </section>
            ) : null}

            {activeStep === 3 ? (
              <section className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
                <p className="pv-eyebrow">Passo 3 de 4</p>
                <h3 className="mb-3 text-sm font-bold">③ Serviço e IBS/CBS</h3>
                <div
                  className="mb-3 flex flex-wrap gap-2"
                  role="group"
                  aria-label="Tipo de operação"
                >
                  {(
                    [
                      { key: 'padrao', label: 'Serviço padrão' },
                      { key: 'obra', label: 'Obra' },
                      { key: 'evento', label: 'Evento' },
                      { key: 'exportacao', label: 'Exportação' },
                      { key: 'reembolso', label: 'Reembolso/repasse' },
                      { key: 'compraGov', label: 'Compra governamental' },
                    ] as { key: OpType; label: string }[]
                  ).map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      aria-pressed={opType === t.key}
                      onClick={() => setOpType(t.key)}
                      className={`pv-pressable rounded-full px-3 py-1 text-xs font-semibold transition-colors duration-150 ${
                        opType === t.key
                          ? 'bg-[var(--pv-accent-soft)] text-[var(--pv-accent)] ring-1 ring-inset ring-[var(--pv-accent-soft-border)]'
                          : 'bg-[var(--pv-panel-2)] text-[var(--pv-muted)]'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <Field label="Perfil">
                    <div className="flex items-stretch gap-2">
                      <Select
                        value={perfilId}
                        onChange={(e) => void aplicarPerfil(e.target.value)}
                        className="min-w-0 flex-1"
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
                        className="h-10 shrink-0"
                      >
                        <Plus className="h-4 w-4" />
                        Novo perfil
                      </Button>
                    </div>
                  </Field>
                  <Field label="cTribNac">
                    <CtribNacCombobox
                      value={cTribNac}
                      onChange={(value) => {
                        setCTribNac(value)
                        mark('cTribNac')
                      }}
                    />
                  </Field>
                  <Field label="cTribMun">
                    <Input
                      value={cTribMun}
                      onChange={(e) => {
                        setCTribMun(e.target.value)
                        mark('cTribMun')
                      }}
                      placeholder="0012"
                    />
                  </Field>
                  <Field label="NBS">
                    <NbsCombobox
                      value={nbs}
                      onChange={(value) => {
                        setNbs(value)
                        mark('nbs')
                      }}
                    />
                  </Field>
                  <Field label="cIndOp">
                    <CindOpCombobox
                      value={cIndOp}
                      onChange={(value) => {
                        setCIndOp(value)
                        mark('cIndOp')
                      }}
                    />
                  </Field>
                  <Field label="CST">
                    <CstCombobox
                      value={cst}
                      onChange={(value, option) => {
                        setCst(value)
                        mark('cst')
                        if (option && cClassTrib && !isCclassTribOfCst(cClassTrib, value)) {
                          setCClassTrib('')
                        }
                      }}
                    />
                  </Field>
                  <Field label="cClassTrib">
                    <CclassTribCombobox
                      value={cClassTrib}
                      cst={cst}
                      onChange={(value, option) => {
                        setCClassTrib(value)
                        mark('cClassTrib')
                        if (option && option.cst !== cst) {
                          setCst(option.cst)
                        }
                      }}
                    />
                  </Field>

                  {ctribNacInfo || nbsInfo || cClassTribInfo || cstInfo || cIndOpInfo ? (
                    <div className="sm:col-span-2 lg:col-span-3 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
                      <div className="pv-eyebrow mb-2">Dados fiscais selecionados</div>
                      <dl className="grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2">
                        <div>
                          <dt className="text-[var(--pv-muted)]">Serviço (cTribNac)</dt>
                          <dd className="font-medium">
                            {ctribNacInfo
                              ? `${ctribNacInfo.formatted} — ${ctribNacInfo.description}`
                              : cTribNac || '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[var(--pv-muted)]">NBS</dt>
                          <dd className="font-medium">
                            {nbsInfo
                              ? `${nbsInfo.codigoFormatado} — ${nbsInfo.descricao}`
                              : nbs || '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[var(--pv-muted)]">CST / cClassTrib</dt>
                          <dd className="font-medium">
                            {cstInfo ? `${cstInfo.codigo} — ${cstInfo.descricao}` : cst || '—'}
                            {cClassTribInfo
                              ? ` / ${cClassTribInfo.codigo} — ${cClassTribInfo.descricao}`
                              : cClassTrib
                                ? ` / ${cClassTrib}`
                                : ''}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[var(--pv-muted)]">Operação (cIndOp)</dt>
                          <dd className="font-medium">
                            {cIndOpInfo
                              ? `${cIndOpInfo.codigo} — ${cIndOpInfo.nome}`
                              : cIndOp || '—'}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  ) : null}

                  <div className="sm:col-span-2 lg:col-span-3">
                    <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)]/40 p-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold uppercase tracking-wide text-[var(--pv-muted)]">
                          Sistemática herdada da empresa
                        </span>
                        <Badge variant="outline">{sistInfo?.titulo ?? 'Simples Nacional'}</Badge>
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-[var(--pv-muted)]">
                        {sistInfo?.descricao ??
                          'Definida no cadastro da empresa (Alíquotas e regime).'}
                      </p>
                    </div>
                  </div>
                  <div className="sm:col-span-2 lg:col-span-3">
                    <Field label="Descrição">
                      <Textarea
                        value={descricao}
                        onChange={(e) => {
                          setDescricao(e.target.value)
                          mark('descricao')
                        }}
                        placeholder="Descrição do serviço"
                      />
                    </Field>
                  </div>
                  <div className="sm:col-span-2 lg:col-span-3">
                    <Field label="Observação (xOutInf)">
                      <Textarea
                        value={observacao}
                        onChange={(e) => setObservacao(e.target.value)}
                        placeholder="Observações da nota (até 2000 caracteres)"
                      />
                    </Field>
                  </div>
                </div>

                <div key={opType} className="pv-anim-slide-up mt-3">
                  {opType === 'obra' || isConstrucaoCivilCode(cTribNac) ? (
                    <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
                      <p className="mb-2 text-xs font-semibold">Obra (construção civil)</p>
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        <Field label="Código da obra (CNO/CEI)">
                          <Input
                            value={obraCno}
                            onChange={(e) => setObraCno(e.target.value)}
                            placeholder="CNO/CEI"
                          />
                        </Field>
                        <Field label="CIB (código imobiliário)">
                          <Input
                            value={obraCib}
                            onChange={(e) => setObraCib(e.target.value)}
                            placeholder="CIB"
                          />
                        </Field>
                        <Field label="Inscrição imobiliária">
                          <Input
                            value={obraInscricaoImobiliaria}
                            onChange={(e) => setObraInscricaoImobiliaria(e.target.value)}
                          />
                        </Field>
                        <Field label="CEP da obra">
                          <Input
                            value={obraCep}
                            onChange={(e) =>
                              setObraCep(e.target.value.replace(/\D/g, '').slice(0, 8))
                            }
                            inputMode="numeric"
                            maxLength={8}
                          />
                        </Field>
                        <Field label="Logradouro">
                          <Input
                            value={obraLogradouro}
                            onChange={(e) => setObraLogradouro(e.target.value)}
                          />
                        </Field>
                        <Field label="Número">
                          <Input
                            value={obraNumero}
                            onChange={(e) => setObraNumero(e.target.value)}
                          />
                        </Field>
                        <Field label="Complemento">
                          <Input
                            value={obraComplemento}
                            onChange={(e) => setObraComplemento(e.target.value)}
                          />
                        </Field>
                        <Field label="Bairro">
                          <Input
                            value={obraBairro}
                            onChange={(e) => setObraBairro(e.target.value)}
                          />
                        </Field>
                        <Field label="Cidade">
                          <Input
                            value={obraCidade}
                            onChange={(e) => setObraCidade(e.target.value)}
                          />
                        </Field>
                        <Field label="cMun (IBGE)">
                          <Input
                            value={obraCmun}
                            onChange={(e) =>
                              setObraCmun(e.target.value.replace(/\D/g, '').slice(0, 7))
                            }
                            inputMode="numeric"
                            maxLength={7}
                          />
                        </Field>
                        <Field label="UF">
                          <Input
                            value={obraUf}
                            onChange={(e) => setObraUf(e.target.value.toUpperCase().slice(0, 2))}
                            maxLength={2}
                          />
                        </Field>
                      </div>
                    </div>
                  ) : null}

                  {opType === 'evento' ? (
                    <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
                      <p className="mb-2 text-xs font-semibold">Atividade de evento</p>
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        <Field label="Nome do evento">
                          <Input
                            value={eventoNome}
                            onChange={(e) => setEventoNome(e.target.value)}
                            placeholder="Nome do evento"
                          />
                        </Field>
                        <Field label="Data início">
                          <Input
                            type="date"
                            value={eventoDtIni}
                            onChange={(e) => setEventoDtIni(e.target.value)}
                          />
                        </Field>
                        <Field label="Data fim">
                          <Input
                            type="date"
                            value={eventoDtFim}
                            onChange={(e) => setEventoDtFim(e.target.value)}
                          />
                        </Field>
                        <Field label="ID atividade (idAtvEvt)">
                          <Input value={eventoId} onChange={(e) => setEventoId(e.target.value)} />
                        </Field>
                        <Field label="CEP">
                          <Input
                            value={eventoCep}
                            onChange={(e) =>
                              setEventoCep(e.target.value.replace(/\D/g, '').slice(0, 8))
                            }
                          />
                        </Field>
                        <Field label="Logradouro">
                          <Input
                            value={eventoLogradouro}
                            onChange={(e) => setEventoLogradouro(e.target.value)}
                          />
                        </Field>
                        <Field label="Número">
                          <Input
                            value={eventoNumero}
                            onChange={(e) => setEventoNumero(e.target.value)}
                          />
                        </Field>
                        <Field label="Cidade">
                          <Input
                            value={eventoCidade}
                            onChange={(e) => setEventoCidade(e.target.value)}
                          />
                        </Field>
                        <Field label="cMun (IBGE)">
                          <Input
                            value={eventoCmun}
                            onChange={(e) =>
                              setEventoCmun(e.target.value.replace(/\D/g, '').slice(0, 7))
                            }
                          />
                        </Field>
                        <Field label="UF">
                          <Input
                            value={eventoUf}
                            onChange={(e) => setEventoUf(e.target.value.toUpperCase().slice(0, 2))}
                            maxLength={2}
                          />
                        </Field>
                      </div>
                    </div>
                  ) : null}

                  {opType === 'exportacao' ? (
                    <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
                      <p className="mb-2 text-xs font-semibold">Comércio exterior</p>
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        <Field label="Modo de prestação">
                          <Input
                            value={comExtModo}
                            onChange={(e) => setComExtModo(e.target.value)}
                            placeholder="0/1/2/3"
                          />
                        </Field>
                        <Field label="Vínculo">
                          <Input
                            value={comExtVinculo}
                            onChange={(e) => setComExtVinculo(e.target.value)}
                          />
                        </Field>
                        <Field label="Moeda">
                          <Input
                            value={comExtMoeda}
                            onChange={(e) => setComExtMoeda(e.target.value)}
                            placeholder="USD"
                          />
                        </Field>
                        <Field label="Valor em moeda">
                          <Input
                            value={comExtValorMoeda}
                            onChange={(e) => setComExtValorMoeda(e.target.value)}
                            placeholder="0,00"
                          />
                        </Field>
                        <Field label="Mecanismo de apoio">
                          <Input
                            value={comExtMecanismo}
                            onChange={(e) => setComExtMecanismo(e.target.value)}
                          />
                        </Field>
                        <Field label="DI">
                          <Input value={comExtDI} onChange={(e) => setComExtDI(e.target.value)} />
                        </Field>
                        <Field label="RE">
                          <Input value={comExtRE} onChange={(e) => setComExtRE(e.target.value)} />
                        </Field>
                        <Field label="MDIC">
                          <Input
                            value={comExtMDIC}
                            onChange={(e) => setComExtMDIC(e.target.value)}
                          />
                        </Field>
                      </div>
                    </div>
                  ) : null}

                  {opType === 'reembolso' ? (
                    <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
                      <p className="mb-2 text-xs font-semibold">Reembolso / repasse (gReeRepRes)</p>
                      <Field label="Valor de reembolso/repasse (R$)">
                        <Input
                          value={reembolsoValor}
                          onChange={(e) => setReembolsoValor(e.target.value)}
                          placeholder="0,00"
                        />
                      </Field>
                    </div>
                  ) : null}

                  {opType === 'compraGov' ? (
                    <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
                      <p className="mb-2 text-xs font-semibold">
                        Compra governamental (gTribCompraGov)
                      </p>
                      <label className="flex cursor-pointer items-center gap-3">
                        <input
                          type="checkbox"
                          checked={compraGov}
                          onChange={(e) => setCompraGov(e.target.checked)}
                          className="h-5 w-5 shrink-0 accent-[var(--pv-accent-solid)]"
                        />
                        <span className="text-sm">Operação de compra governamental</span>
                      </label>
                    </div>
                  ) : null}

                  <div className="sm:col-span-2 lg:col-span-3">
                    <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)]/40 p-3">
                      <div className="pv-eyebrow mb-2">IBS/CBS — ajustes e localização</div>
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <Field label="vAjusteBC (IBS/CBS)">
                          <Input
                            value={vAjusteBC}
                            onChange={(e) => setVAjusteBC(e.target.value)}
                            placeholder="0,00"
                          />
                        </Field>
                        <Field label="UF (IBS/CBS)">
                          <Input
                            value={ufIbs}
                            onChange={(e) => setUfIbs(e.target.value.toUpperCase().slice(0, 2))}
                            maxLength={2}
                          />
                        </Field>
                        <Field label="Município (IBS/CBS)">
                          <Input value={munIbs} onChange={(e) => setMunIbs(e.target.value)} />
                        </Field>
                        <Field label="Federação (IBS/CBS)">
                          <Input value={fedIbs} onChange={(e) => setFedIbs(e.target.value)} />
                        </Field>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            ) : null}

            {activeStep === 4 ? (
              <section className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
                <p className="pv-eyebrow">Passo 4 de 4</p>
                <h3 className="mb-1 text-sm font-bold">④ Valores e retenções</h3>
                <p className="mb-3 text-xs text-[var(--pv-muted)]">
                  Retenções calculadas sobre o valor bruto. O ISS não compõe a base do IBS/CBS.
                </p>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <Field label="Serviço (R$)" required>
                      <Input
                        value={vServ}
                        onChange={(e) => setVServ(e.target.value)}
                        placeholder="10.000,00"
                        inputMode="decimal"
                      />
                    </Field>
                  </div>
                  <div>
                    <Field label="Desc. incond. (R$)">
                      <Input
                        value={descIncond}
                        onChange={(e) => setDescIncond(e.target.value)}
                        placeholder="0,00"
                        inputMode="decimal"
                      />
                    </Field>
                  </div>
                  <div>
                    <Field label="Dedução (R$)">
                      <Input
                        value={deducao}
                        onChange={(e) => setDeducao(e.target.value)}
                        placeholder="0,00"
                        inputMode="decimal"
                      />
                    </Field>
                  </div>
                  <div>
                    <Field label="Alíquota ISS (%)" hint="2–5%.">
                      <Input
                        value={aliquotaIss}
                        onChange={(e) => {
                          setAliquotaIss(e.target.value)
                          mark('aliquotaIss')
                        }}
                        placeholder="5,00"
                        inputMode="decimal"
                      />
                    </Field>
                  </div>
                </div>

                <div className="mt-3 grid gap-3 rounded-[var(--pv-radius-control)] border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)]/40 p-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <span className="mb-1 block text-xs font-semibold">Base ISS/IBS/CBS</span>
                    <span className="pv-num block text-sm font-semibold">R$ {formatBr(vBC)}</span>
                    <span className="text-[11px] text-[var(--pv-muted)]">
                      vServ − desc − dedução
                    </span>
                  </div>
                  <div>
                    <span className="mb-1 block text-xs font-semibold">ISS próprio</span>
                    <span className="pv-num block text-sm font-semibold">R$ {formatBr(vISS)}</span>
                    <span className="text-[11px] text-[var(--pv-muted)]">Fora da base IBS/CBS</span>
                  </div>
                  <div>
                    <span className="mb-1 block text-xs font-semibold">IBS estimado</span>
                    <span className="pv-num block text-sm font-semibold">
                      R$ {formatBr(vIbsEst)}
                    </span>
                    <span className="text-[11px] text-[var(--pv-muted)]">Base × alíquota</span>
                  </div>
                  <div>
                    <span className="mb-1 block text-xs font-semibold">CBS estimada</span>
                    <span className="pv-num block text-sm font-semibold">
                      R$ {formatBr(vCbsEst)}
                    </span>
                    <span className="text-[11px] text-[var(--pv-muted)]">Base × alíquota</span>
                  </div>
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <Field
                      label="PIS (%)"
                      hint={`R$ ${formatBr(calcRetencao(nVServ, parseBrNumber(pisAliq)))}`}
                    >
                      <Input
                        value={pisAliq}
                        onChange={(e) => {
                          setPisAliq(e.target.value)
                          mark('pisAliq')
                        }}
                        placeholder="0,65"
                        inputMode="decimal"
                      />
                    </Field>
                  </div>
                  <div>
                    <Field
                      label="COFINS (%)"
                      hint={`R$ ${formatBr(calcRetencao(nVServ, parseBrNumber(cofinsAliq)))}`}
                    >
                      <Input
                        value={cofinsAliq}
                        onChange={(e) => {
                          setCofinsAliq(e.target.value)
                          mark('cofinsAliq')
                        }}
                        placeholder="3,00"
                        inputMode="decimal"
                      />
                    </Field>
                  </div>
                  <div>
                    <Field
                      label="CSLL (%)"
                      hint={`R$ ${formatBr(calcRetencao(nVServ, parseBrNumber(csllAliq)))}`}
                    >
                      <Input
                        value={csllAliq}
                        onChange={(e) => {
                          setCsllAliq(e.target.value)
                          mark('csllAliq')
                        }}
                        placeholder="1,00"
                        inputMode="decimal"
                      />
                    </Field>
                  </div>
                  <div>
                    <Field
                      label="IRRF (%)"
                      hint={`R$ ${formatBr(calcRetencao(nVServ, parseBrNumber(irrfAliq)))}`}
                    >
                      <Input
                        value={irrfAliq}
                        onChange={(e) => {
                          setIrrfAliq(e.target.value)
                          mark('irrfAliq')
                        }}
                        placeholder="1,50"
                        inputMode="decimal"
                      />
                    </Field>
                  </div>
                  <div>
                    <Field
                      label="INSS (%)"
                      hint={`R$ ${formatBr(calcRetencao(nVServ, parseBrNumber(inssAliq)))}`}
                    >
                      <Input
                        value={inssAliq}
                        onChange={(e) => {
                          setInssAliq(e.target.value)
                          mark('inssAliq')
                        }}
                        placeholder="11,00"
                        inputMode="decimal"
                      />
                    </Field>
                  </div>
                  <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
                    <label className="flex cursor-pointer items-center justify-between gap-3">
                      <span className="text-sm font-semibold">Reter ISS na fonte</span>
                      <input
                        type="checkbox"
                        checked={issRetido}
                        onChange={(e) => {
                          const on = e.target.checked
                          setIssRetido(on)
                          if (on && !issRetAliq && aliquotaIss) setIssRetAliq(aliquotaIss)
                        }}
                        className="h-5 w-5 shrink-0 accent-[var(--pv-accent-solid)]"
                        aria-label="Reter ISS na fonte"
                      />
                    </label>
                    {issRetido ? (
                      <div className="pv-anim-fade-up mt-3">
                        <Field
                          label="ISS retido (%)"
                          hint={`R$ ${formatBr(calcRetencao(nVServ, parseBrNumber(issRetAliq || aliquotaIss)))} sobre o bruto`}
                        >
                          <div className="flex items-stretch gap-2">
                            <Input
                              value={issRetAliq}
                              onChange={(e) => {
                                setIssRetAliq(e.target.value)
                                mark('issRetAliq')
                              }}
                              placeholder={aliquotaIss || '5,00'}
                              inputMode="decimal"
                              className="min-w-0 flex-1"
                            />
                          </div>
                        </Field>
                        <button
                          type="button"
                          onClick={() => setIssRetAliq(aliquotaIss)}
                          disabled={!aliquotaIss}
                          className="mt-2 text-xs font-semibold text-[var(--pv-accent)] hover:underline disabled:opacity-50"
                        >
                          Usar alíquota do ISS ({aliquotaIss || '—'}%)
                        </button>
                      </div>
                    ) : (
                      <p className="mt-2 text-xs leading-relaxed text-[var(--pv-muted)]">
                        ISS próprio de R$ {formatBr(vISS)} recolhido pelo prestador. Preencher a
                        alíquota acima não retém — ative a chave para reter.
                      </p>
                    )}
                  </div>
                  <div>
                    <Field label="IBS sim. (%)">
                      <Input
                        value={pIbs}
                        onChange={(e) => setPIbs(e.target.value)}
                        placeholder="0,10"
                        inputMode="decimal"
                      />
                    </Field>
                  </div>
                  <div>
                    <Field label="CBS sim. (%)">
                      <Input
                        value={pCbs}
                        onChange={(e) => setPCbs(e.target.value)}
                        placeholder="0,90"
                        inputMode="decimal"
                      />
                    </Field>
                  </div>
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-3" aria-live="polite">
                  <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--pv-muted)]">
                      Total da nota
                    </div>
                    <div className="pv-num text-lg font-bold">R$ {formatBr(totalNota)}</div>
                  </div>
                  <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--pv-muted)]">
                      Total retido
                    </div>
                    <div className="pv-num text-lg font-bold">R$ {formatBr(ret.totalRetido)}</div>
                  </div>
                  <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] p-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--pv-accent)]">
                      Valor líquido
                    </div>
                    <div className="pv-num text-lg font-bold">R$ {formatBr(ret.liquido)}</div>
                  </div>
                </div>
              </section>
            ) : null}

            <div className="flex items-center justify-between gap-2 pt-2">
              <Button variant="secondary" onClick={goPrev} disabled={activeStep === 1}>
                <ArrowLeft className="h-4 w-4" />
                Voltar
              </Button>
              <div className="flex gap-2">
                {activeStep < 4 ? (
                  <Button onClick={goNext}>
                    Próximo
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
        {resumo}
      </div>

      <p className="mb-3 mt-3 text-xs text-[var(--pv-muted)]">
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
          void aplicarPerfil(profile.id)
        }}
      />

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="flex max-h-[92vh] max-w-4xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="shrink-0 border-b border-[var(--pv-border)] px-5 py-4 pr-14 sm:px-6 sm:py-5">
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle>Prévia da NFS-e</DialogTitle>
              <span className="rounded-full border border-[var(--pv-warning-border)] bg-[var(--pv-warning-soft)] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--pv-warning)]">
                Sem valor fiscal
              </span>
            </div>
            <DialogDescription>
              {clienteSelecionado ? (
                <>
                  Emissão em nome de <strong>{clienteSelecionado.name}</strong>.{' '}
                </>
              ) : null}
              Prévia para conferência livre — sem valor fiscal.
            </DialogDescription>
          </DialogHeader>

          <div className="pv-scroll flex-1 overflow-y-auto overscroll-contain px-5 py-5 text-sm sm:px-6 sm:py-6">
            <div className="mb-4 grid gap-4 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-4 sm:grid-cols-[1fr_auto]">
              <div className="min-w-0">
                <div className="pv-eyebrow mb-1">Chave de acesso (prévia)</div>
                <p className="font-mono text-[12px] leading-relaxed tracking-[0.08em] text-[var(--pv-text)] break-all">
                  {previewChave || previewChaveGerada}
                </p>
                <p className="mt-2 text-[11px] text-[var(--pv-muted)]">
                  Chave ilustrativa para conferência. A chave oficial será gerada na autorização.
                </p>
              </div>
              <div className="flex flex-col items-center justify-center">
                {previewQr ? (
                  <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-white p-1.5">
                    <img
                      src={previewQr}
                      alt="QR Code da prévia da NFS-e"
                      width={104}
                      height={104}
                      className="h-[104px] w-[104px]"
                    />
                  </div>
                ) : (
                  <div className="flex h-[104px] w-[104px] items-center justify-center rounded-[var(--pv-radius-control)] border border-dashed border-[var(--pv-border)] text-[10px] text-[var(--pv-muted)]">
                    QR indisponível
                  </div>
                )}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4">
                <div className="pv-eyebrow mb-2">Prestador</div>
                <p className="font-semibold">{clienteSelecionado?.name ?? '—'}</p>
                <p className="font-mono text-xs text-[var(--pv-muted)]">
                  {clienteSelecionado ? formatDocumentMasked(clienteSelecionado.document) : '—'}
                </p>
                <div className="mt-3 border-t border-[var(--pv-border-subtle)] pt-3">
                  <div className="pv-eyebrow mb-1">Tomador</div>
                  <p className="font-semibold">{tomadorNome || '—'}</p>
                  {tomadorTipo === 'exterior' ? (
                    <p className="text-xs text-[var(--pv-muted)]">
                      {tomadorExterior.nifExterior} · {tomadorExterior.paisISO2}
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4">
                <div className="pv-eyebrow mb-2">Serviço prestado</div>
                <p className="font-semibold leading-snug">
                  {ctribNacInfo?.description ?? (descricao || '—')}
                </p>
                <p className="mt-1 text-xs text-[var(--pv-muted)] line-clamp-2">
                  {descricao || '—'}
                </p>
                <dl className="mt-3 space-y-1.5 text-xs">
                  <div className="flex justify-between gap-3">
                    <dt className="text-[var(--pv-muted)]">cTribNac</dt>
                    <dd className="text-right font-mono">
                      {ctribNacInfo
                        ? `${ctribNacInfo.formatted} — ${ctribNacInfo.description.slice(0, 60)}${ctribNacInfo.description.length > 60 ? '…' : ''}`
                        : cTribNac || '—'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-[var(--pv-muted)]">NBS</dt>
                    <dd className="text-right font-mono">
                      {nbsInfo
                        ? `${nbsInfo.codigoFormatado} — ${nbsInfo.descricao.slice(0, 50)}${nbsInfo.descricao.length > 50 ? '…' : ''}`
                        : nbs || '—'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-[var(--pv-muted)]">CST / cClassTrib</dt>
                    <dd className="text-right font-mono">
                      {cst || '—'} / {cClassTrib || '—'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-[var(--pv-muted)]">Operação</dt>
                    <dd className="text-right">
                      {cIndOpInfo ? `${cIndOpInfo.codigo} — ${cIndOpInfo.nome}` : cIndOp || '—'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-[var(--pv-muted)]">Local prestação</dt>
                    <dd className="text-right">
                      {locPrestInfo
                        ? `${locPrestInfo.municipio}/${locPrestInfo.uf} (${locPrestInfo.code})`
                        : locPrestacao || '—'}
                    </dd>
                  </div>
                  {opType !== 'padrao' ? (
                    <div className="flex justify-between gap-3">
                      <dt className="text-[var(--pv-muted)]">Tipo de operação</dt>
                      <dd className="text-right font-semibold">{opType}</dd>
                    </div>
                  ) : null}
                </dl>
              </div>
            </div>

            <div className="mt-4 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4">
              <div className="pv-eyebrow mb-3">Valores e tributos</div>
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="rounded-[var(--pv-radius-control)] bg-[var(--pv-panel-2)] p-3">
                  <div className="text-[11px] uppercase tracking-wide text-[var(--pv-muted)]">
                    Valor serviço
                  </div>
                  <div className="pv-num text-lg font-bold">R$ {formatBr(nVServ)}</div>
                </div>
                <div className="rounded-[var(--pv-radius-control)] bg-[var(--pv-panel-2)] p-3">
                  <div className="text-[11px] uppercase tracking-wide text-[var(--pv-muted)]">
                    Base de cálculo
                  </div>
                  <div className="pv-num text-lg font-bold">R$ {formatBr(vBC)}</div>
                  <div className="text-[11px] text-[var(--pv-muted)]">ISS {formatBr(nPIss)}%</div>
                </div>
                <div className="rounded-[var(--pv-radius-control)] bg-[var(--pv-panel-2)] p-3">
                  <div className="text-[11px] uppercase tracking-wide text-[var(--pv-muted)]">
                    ISS
                  </div>
                  <div className="pv-num text-lg font-bold">R$ {formatBr(vISS)}</div>
                  <div className="text-[11px] text-[var(--pv-muted)]">
                    {issRetido ? 'Retido na fonte' : 'Apurado'}
                  </div>
                </div>
                <div className="rounded-[var(--pv-radius-control)] bg-[var(--pv-accent-soft)] p-3 ring-1 ring-inset ring-[var(--pv-accent-soft-border)]">
                  <div className="text-[11px] uppercase tracking-wide text-[var(--pv-accent)]">
                    Valor líquido
                  </div>
                  <div className="pv-num text-lg font-bold">R$ {formatBr(ret.liquido)}</div>
                  <div className="text-[11px] text-[var(--pv-muted)]">Após retenções</div>
                </div>
              </div>
            </div>
          </div>

          <DialogFooter className="mx-0 mb-0 shrink-0 gap-2 border-t border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-5 py-3 sm:px-6 sm:py-4">
            <p className="mr-auto hidden pr-4 text-xs leading-relaxed text-[var(--pv-muted)] sm:block">
              Prévia para conferência. Confirme os dados antes de emitir. Ctrl+Enter emite.
            </p>
            <Button variant="secondary" onClick={() => setPreviewOpen(false)} className="h-10 px-4">
              Cancelar
            </Button>
            <Button onClick={() => void emitir()} disabled={busy} className="h-10 px-4">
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
      <EmitterPageFrame clientId={clientId} active="emitir" isLoading={false}>
        {content}
      </EmitterPageFrame>
    )
  }

  return <AppShell>{content}</AppShell>
}
