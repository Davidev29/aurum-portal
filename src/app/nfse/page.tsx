'use client'

import * as React from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Download, FileText, RotateCcw, Search, Receipt } from 'lucide-react'
import type { Client } from '@shared/types'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useClients } from '@/lib/queries'
import { useNfseStatus } from '@/lib/nfse-queries'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { EmptyState } from '@/components/ui/empty-state'
import { Alert } from '@/components/ui/alert'

interface NfseNoteRow {
  id: string
  numero: string
  cliente: string
  tomador: string
  competencia: string
  estado: 'rascunho' | 'processando' | 'emitida' | 'falha' | 'substituida'
  valor: number
}

const ESTADOS = [
  { value: 'todos', label: 'Todos' },
  { value: 'rascunho', label: 'Rascunho' },
  { value: 'processando', label: 'Processando' },
  { value: 'emitida', label: 'Emitida' },
  { value: 'falha', label: 'Falha' },
  { value: 'substituida', label: 'Substituída' },
]

function estadoVariant(estado: NfseNoteRow['estado']) {
  switch (estado) {
    case 'emitida':
      return 'success' as const
    case 'falha':
      return 'danger' as const
    case 'processando':
      return 'warning' as const
    default:
      return 'secondary' as const
  }
}

export default function NfsePage() {
  const { data: clients } = useClients({ status: 'active' })
  const { isLoading: statusLoading } = useNfseStatus()
  const [search, setSearch] = React.useState('')
  const [competencia, setCompetencia] = React.useState('')
  const [clienteId, setClienteId] = React.useState('')
  const [estado, setEstado] = React.useState('todos')
  const [notes] = React.useState<NfseNoteRow[]>([])
  const [loading, setLoading] = React.useState(false)

  const filtered = React.useMemo(() => {
    return notes.filter((n) => {
      if (competencia && n.competencia !== competencia) return false
      if (clienteId && n.cliente !== clienteId) return false
      if (estado !== 'todos' && n.estado !== estado) return false
      if (search && !n.numero.includes(search) && !n.tomador.includes(search)) return false
      return true
    })
  }, [notes, competencia, clienteId, estado, search])

  const total = React.useMemo(
    () => filtered.reduce((acc, n) => acc + (n.valor || 0), 0),
    [filtered],
  )

  const exportar = async () => {
    try {
      await aurumBitPortal().nfse?.exportarLote?.({ ids: filtered.map((n) => n.id) })
      toast.success('Exportação solicitada.')
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  if (statusLoading && loading) {
    return (
      <AppShell>
        <PageHeader title="NFS-e" icon={<Receipt className="h-5 w-5" />} />
        <ScreenSkeleton variant="table" />
      </AppShell>
    )
  }

  return (
    <AppShell>
      <PageHeader
        eyebrow="Módulo NFS-e"
        title="Notas fiscais de serviço"
        description="Listagem de NFS-e emitidas, rascunhos e falhas. Filtre por competência, cliente e estado."
        icon={<Receipt className="h-5 w-5" />}
        actions={
          <>
            <Button variant="secondary" onClick={() => void exportar()}>
              <Download className="h-4 w-4" />
              Exportar lote
            </Button>
            <Link href="/nfse/emitir">
              <Button>
                <FileText className="h-4 w-4" />
                Nova emissão
              </Button>
            </Link>
          </>
        }
      />

      <div className="mb-5 flex flex-wrap gap-2 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3 shadow-[var(--pv-shadow)]">
        <div className="relative min-w-0 flex-1 basis-full sm:basis-auto">
          <Search
            className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por número ou tomador"
            className="pl-10"
            aria-label="Buscar notas"
          />
        </div>
        <Input
          type="month"
          value={competencia}
          onChange={(e) => setCompetencia(e.target.value)}
          className="w-full sm:w-[160px]"
          aria-label="Competência"
        />
        <Select
          value={clienteId}
          onChange={(e) => setClienteId(e.target.value)}
          className="w-full sm:w-[220px]"
        >
          <option value="">Todos os clientes</option>
          {(clients ?? []).map((c: Client) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select
          value={estado}
          onChange={(e) => setEstado(e.target.value)}
          className="w-full sm:w-[160px]"
        >
          {ESTADOS.map((e) => (
            <option key={e.value} value={e.value}>
              {e.label}
            </option>
          ))}
        </Select>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setLoading(false)}
          aria-label="Atualizar"
        >
          <RotateCcw className="h-4 w-4" />
        </Button>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<Receipt className="h-5 w-5" />}
          title="Nenhuma NFS-e encontrada"
          description="Ajuste os filtros ou emita uma nova nota."
          action={
            <Link href="/nfse/emitir">
              <Button>Nova emissão</Button>
            </Link>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] shadow-[var(--pv-shadow)]">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>NF</TableHead>
                <TableHead>Cliente</TableHead>
                <TableHead>Tomador</TableHead>
                <TableHead>Competência</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead className="text-right">Valor</TableHead>
                <TableHead className="w-[140px] text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((n) => (
                <TableRow key={n.id}>
                  <TableCell className="font-mono text-xs">{n.numero}</TableCell>
                  <TableCell>{n.cliente}</TableCell>
                  <TableCell>{n.tomador}</TableCell>
                  <TableCell>{n.competencia}</TableCell>
                  <TableCell>
                    <Badge variant={estadoVariant(n.estado)}>{n.estado}</Badge>
                  </TableCell>
                  <TableCell className="text-right pv-num">
                    {n.valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      <Button variant="ghost" size="icon-sm" title="PDF" aria-label="Baixar PDF">
                        <FileText className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="icon-sm" title="XML" aria-label="Baixar XML">
                        <Download className="h-4 w-4" />
                      </Button>
                      <Link href={`/nfse/reemitir/${n.id}`}>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          title="Reemitir"
                          aria-label="Reemitir nota"
                        >
                          <RotateCcw className="h-4 w-4" />
                        </Button>
                      </Link>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex items-center justify-between border-t border-[var(--pv-border)] px-4 py-3 text-sm">
            <span className="text-[var(--pv-muted)]">{filtered.length} nota(s)</span>
            <span className="pv-num font-semibold">
              Total: {total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
            </span>
          </div>
        </div>
      )}

      <Alert variant="info" className="mt-4">
        Listagem conectada ao módulo quando disponível; dados podem estar vazios até o backend NFS-e
        ser implementado.
      </Alert>
    </AppShell>
  )
}
