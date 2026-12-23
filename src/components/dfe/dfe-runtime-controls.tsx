'use client'

import * as React from 'react'
import { Loader2, Pause, Play, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input, Label } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import type { DfeOrquestradorControlesView } from '@/lib/dfe-api'
import {
  useDfeOrquestradorControles,
  useDfeOrquestradorDefinirModoEmpresa,
  useDfeOrquestradorPausar,
  useDfeOrquestradorRetomar,
} from '@/lib/dfe-queries'

/**
 * Mandato e kill switch do orquestrador da coleta de saída.
 *
 * Leitura do estado persistido; toda escrita passa por um diálogo de
 * confirmação com ATOR e MOTIVO (o Main audita e persiste). A pausa para o
 * worker no próximo tick: nada aqui dispara coleta nem promete efeito imediato.
 */

const MODO_LABEL: Record<string, string> = {
  off: 'Desligado',
  shadow: 'Observando (shadow)',
  on: 'Ativo',
}

type Acao =
  | { tipo: 'pausar'; escopo: 'global' | 'empresa'; companyId?: string; titulo: string }
  | { tipo: 'retomar'; escopo: 'global' | 'empresa'; companyId?: string; titulo: string }
  | { tipo: 'modo'; companyId: string; modo: 'off' | 'shadow' | 'on' | null; titulo: string }

function formatarDataHora(iso: string | null | undefined): string {
  if (!iso) return '—'
  const data = new Date(iso)
  if (Number.isNaN(data.getTime())) return '—'
  return data.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function nomeDaEmpresa(dados: DfeOrquestradorControlesView | undefined, companyId: string): string {
  const empresa = dados?.empresas.find((item) => item.companyId === companyId)
  return empresa?.nome ?? companyId
}

export function DfeRuntimeControls({ enabled = true }: { enabled?: boolean }) {
  const controles = useDfeOrquestradorControles(enabled)
  const pausar = useDfeOrquestradorPausar()
  const retomar = useDfeOrquestradorRetomar()
  const definirModo = useDfeOrquestradorDefinirModoEmpresa()
  const dados = controles.data

  const [empresaId, setEmpresaId] = React.useState('')
  const [modo, setModo] = React.useState<'herdar' | 'off' | 'shadow' | 'on'>('herdar')
  const [acao, setAcao] = React.useState<Acao | null>(null)
  const [ator, setAtor] = React.useState('')
  const [motivo, setMotivo] = React.useState('')

  const empresa = dados?.empresas.find((item) => item.companyId === empresaId) ?? null
  const configuradas = (dados?.empresas ?? []).filter(
    (item) => item.modoConfigurado !== null || item.pausa !== null,
  )
  const ocupado = pausar.isPending || retomar.isPending || definirModo.isPending

  const abrir = (proxima: Acao) => {
    setAcao(proxima)
    setAtor('')
    setMotivo('')
  }

  const confirmar = async () => {
    if (!acao) return
    const requerMotivo = acao.tipo !== 'retomar'
    if (!ator.trim() || (requerMotivo && !motivo.trim())) {
      toast.error('Informe quem está agindo e o motivo.')
      return
    }
    try {
      if (acao.tipo === 'pausar') {
        await pausar.mutateAsync({
          escopo: acao.escopo,
          companyId: acao.companyId,
          motivo: motivo.trim(),
          ator: ator.trim(),
        })
        toast.success('Pausa registrada', {
          description: 'O worker para no próximo tick, sem consumir tentativa.',
        })
      } else if (acao.tipo === 'retomar') {
        await retomar.mutateAsync({
          escopo: acao.escopo,
          companyId: acao.companyId,
          ator: ator.trim(),
        })
        toast.success('Retomada registrada', {
          description: 'O worker volta a considerar os casos no próximo tick.',
        })
      } else {
        await definirModo.mutateAsync({
          companyId: acao.companyId,
          modo: acao.modo,
          motivo: motivo.trim(),
          ator: ator.trim(),
        })
        toast.success('Modo da empresa atualizado')
      }
      setAcao(null)
    } catch (erro) {
      toast.error('Falha ao gravar o controle', {
        description: erro instanceof Error ? erro.message : String(erro),
      })
    }
  }

  return (
    <section aria-label="Mandato do orquestrador" className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--pv-text)]">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
          Mandato do orquestrador
        </h3>
        {dados ? (
          <>
            <Badge variant={dados.pausaGlobal || dados.mandatoCorrompido ? 'danger' : 'success'}>
              {dados.mandatoCorrompido
                ? 'Mandato ilegível · bloqueado'
                : dados.pausaGlobal
                  ? 'Pausado'
                  : 'Em operação'}
            </Badge>
            <Badge variant="secondary">
              Modo efetivo: {MODO_LABEL[dados.modoEfetivo] ?? dados.modoEfetivo}
            </Badge>
            {dados.modoEfetivo !== dados.modoAmbiente ? (
              <Badge variant="outline">
                ambiente: {MODO_LABEL[dados.modoAmbiente] ?? dados.modoAmbiente}
              </Badge>
            ) : null}
          </>
        ) : null}
        {controles.isFetching ? (
          <Loader2
            className="h-3 w-3 animate-spin text-[var(--pv-faint)]"
            aria-label="Atualizando"
          />
        ) : null}
      </div>

      {dados?.pausaGlobal ? (
        <p className="rounded-md border border-[var(--pv-border)] px-2.5 py-1.5 text-[11px] leading-snug text-[var(--pv-muted)]">
          Pausa global por{' '}
          <strong className="text-[var(--pv-text)]">{dados.pausaGlobal.ator}</strong> em{' '}
          {formatarDataHora(dados.pausaGlobal.em)}: {dados.pausaGlobal.motivo}
        </p>
      ) : null}
      {dados?.mandatoCorrompido ? (
        <p
          role="alert"
          className="rounded-md border border-[var(--pv-danger)] px-2.5 py-1.5 text-[11px] leading-snug text-[var(--pv-danger)]"
        >
          {dados.motivoMandato ??
            'Mandato ilegível no banco: nenhuma empresa coleta até ser regravado.'}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={dados === undefined || ocupado}
          onClick={() =>
            abrir(
              dados?.pausaGlobal
                ? { tipo: 'retomar', escopo: 'global', titulo: 'Retomar o orquestrador inteiro' }
                : { tipo: 'pausar', escopo: 'global', titulo: 'Pausar o orquestrador inteiro' },
            )
          }
        >
          {dados?.pausaGlobal ? (
            <Play className="h-3.5 w-3.5" aria-hidden />
          ) : (
            <Pause className="h-3.5 w-3.5" aria-hidden />
          )}
          {dados?.pausaGlobal ? 'Retomar tudo' : 'Pausar tudo'}
        </Button>
        {dados?.pausaGlobal ? (
          <span className="text-[11px] text-[var(--pv-muted)]">
            Última atualização: {formatarDataHora(dados.atualizadoEm)}
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-end gap-1.5">
        <label className="flex min-w-[180px] flex-1 flex-col gap-1 text-[11px] text-[var(--pv-muted)]">
          Empresa
          <Select
            value={empresaId}
            onChange={(event) => {
              const id = event.target.value
              setEmpresaId(id)
              const atual = dados?.empresas.find((item) => item.companyId === id)
              setModo(
                atual?.modoConfigurado === null || atual?.modoConfigurado === undefined
                  ? 'herdar'
                  : atual.modoConfigurado,
              )
            }}
            aria-label="Empresa para pausar ou fixar o modo"
          >
            <option value="">Selecione…</option>
            {(dados?.empresas ?? []).map((item) => (
              <option key={item.companyId} value={item.companyId}>
                {item.nome ?? item.companyId}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex min-w-[140px] flex-col gap-1 text-[11px] text-[var(--pv-muted)]">
          Modo
          <Select
            value={modo}
            onChange={(event) => setModo(event.target.value as typeof modo)}
            aria-label="Modo da empresa selecionada"
            disabled={!empresaId}
          >
            <option value="herdar">Herdar do ambiente</option>
            <option value="off">Desligado</option>
            <option value="shadow">Observando (shadow)</option>
            <option value="on">Ativo</option>
          </Select>
        </label>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!empresaId || ocupado}
          onClick={() =>
            abrir({
              tipo: 'modo',
              companyId: empresaId,
              modo: modo === 'herdar' ? null : modo,
              titulo:
                modo === 'herdar'
                  ? `Limpar o modo fixado de ${nomeDaEmpresa(dados, empresaId)}`
                  : `Fixar ${nomeDaEmpresa(dados, empresaId)} em ${MODO_LABEL[modo]}`,
            })
          }
        >
          Aplicar modo
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!empresaId || ocupado}
          onClick={() =>
            abrir(
              empresa?.pausa
                ? {
                    tipo: 'retomar',
                    escopo: 'empresa',
                    companyId: empresaId,
                    titulo: `Retomar ${nomeDaEmpresa(dados, empresaId)}`,
                  }
                : {
                    tipo: 'pausar',
                    escopo: 'empresa',
                    companyId: empresaId,
                    titulo: `Pausar ${nomeDaEmpresa(dados, empresaId)}`,
                  },
            )
          }
        >
          {empresa?.pausa ? (
            <Play className="h-3.5 w-3.5" aria-hidden />
          ) : (
            <Pause className="h-3.5 w-3.5" aria-hidden />
          )}
          {empresa?.pausa ? 'Retomar empresa' : 'Pausar empresa'}
        </Button>
      </div>

      {empresa ? (
        <p className="text-[11px] leading-snug text-[var(--pv-muted)]">
          <strong className="text-[var(--pv-text)]">{empresa.nome ?? empresa.companyId}</strong> ·
          modo efetivo {MODO_LABEL[empresa.modoEfetivo] ?? empresa.modoEfetivo}
          {empresa.pausa
            ? ` · pausada por ${empresa.pausa.ator} em ${formatarDataHora(empresa.pausa.em)}: ${empresa.pausa.motivo}`
            : ' · sem pausa própria'}
          {dados?.pausaGlobal ? ' · a pausa global também vale para ela' : ''}
        </p>
      ) : null}

      {configuradas.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label="Empresas com controle de runtime">
          {configuradas.map((item) => (
            <li key={item.companyId}>
              <Badge variant={item.pausada ? 'warning' : 'outline'} className="max-w-full">
                <span className="truncate" title={item.nome ?? item.companyId}>
                  {item.nome ?? item.companyId}
                </span>
                <strong className="tabular-nums">
                  {MODO_LABEL[item.modoEfetivo] ?? item.modoEfetivo}
                  {item.pausa ? ' · pausada' : ''}
                </strong>
              </Badge>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[11px] text-[var(--pv-muted)]">
          Nenhuma empresa com pausa ou modo fixado: todas seguem o ambiente
          {dados ? ` (${MODO_LABEL[dados.modoAmbiente] ?? dados.modoAmbiente})` : ''}.
        </p>
      )}

      <Dialog open={acao !== null} onOpenChange={(aberto) => (!aberto ? setAcao(null) : null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{acao?.titulo ?? 'Confirmar controle'}</DialogTitle>
            <DialogDescription>
              A ação é auditada com ator, motivo e instante, e o worker a lê no próximo tick. Uma
              pausa não consome tentativa; nada aqui resolve captcha ou força coleta.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="runtime-ator">Quem está agindo</Label>
            <Input
              id="runtime-ator"
              value={ator}
              maxLength={120}
              onChange={(event) => setAtor(event.target.value)}
              placeholder="Nome de quem decide"
            />
            {acao?.tipo !== 'retomar' ? (
              <>
                <Label htmlFor="runtime-motivo">Motivo</Label>
                <Input
                  id="runtime-motivo"
                  value={motivo}
                  maxLength={500}
                  onChange={(event) => setMotivo(event.target.value)}
                  placeholder="Por que este controle está sendo aplicado"
                />
              </>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setAcao(null)}>
              Cancelar
            </Button>
            <Button type="button" disabled={ocupado} onClick={() => void confirmar()}>
              {ocupado ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
              Confirmar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
