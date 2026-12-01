'use client'

import * as React from 'react'
import { Bot, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useTemplateDelete, useTemplatesList } from '@/lib/files-queries'
import { useObligations } from '@/lib/obligations-queries'
import { RobotWizardDialog } from './robot-wizard-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { EmptyState } from '@/components/ui/empty-state'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { roleOfAnchor } from '@/lib/robot-wizard'
import type { DocumentTemplate } from '@shared/types'

/**
 * Robô — parametrização GLOBAL de guias (última aba).
 * Um molde serve para TODOS os clientes: não há vínculo por cliente.
 * A parametrização acontece no wizard em 4 etapas
 * (identidade → CNPJ → competência → guia).
 */
export function RobotTemplatesTab() {
  const { data: templates, isLoading } = useTemplatesList(undefined)
  const { data: obligations } = useObligations({ active: 'active' })
  const [search, setSearch] = React.useState('')
  const [obligationFilter, setObligationFilter] = React.useState<string>('all')
  const [dialogOpen, setDialogOpen] = React.useState(false)
  const [editing, setEditing] = React.useState<DocumentTemplate | null>(null)
  const [pendingDelete, setPendingDelete] = React.useState<DocumentTemplate | null>(null)
  const deleteTemplate = useTemplateDelete()

  const obligationName = React.useCallback(
    (id: string | null) => {
      if (!id) return null
      const found = (obligations ?? []).find((obligation) => obligation.id === id)
      return found ? `${found.sigla} · ${found.name}` : null
    },
    [obligations],
  )

  const filtered = React.useMemo(() => {
    const needle = search.trim().toLowerCase()
    return (templates ?? [])
      .filter((template) => {
        if (obligationFilter === 'none' && template.obligationId) return false
        if (
          obligationFilter !== 'all' &&
          obligationFilter !== 'none' &&
          template.obligationId !== obligationFilter
        )
          return false
        if (!needle) return true
        return (
          template.name.toLowerCase().includes(needle) ||
          template.regime.toLowerCase().includes(needle)
        )
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
  }, [templates, search, obligationFilter])

  const openNew = (): void => {
    setEditing(null)
    setDialogOpen(true)
  }

  const openEdit = (template: DocumentTemplate): void => {
    setEditing(template)
    setDialogOpen(true)
  }

  const confirmDelete = async (): Promise<void> => {
    if (!pendingDelete) return
    try {
      const result = await deleteTemplate.mutateAsync({ id: pendingDelete.id })
      toast.success(
        result.sourceRemoved
          ? `Molde “${pendingDelete.name}” excluído.`
          : `Molde “${pendingDelete.name}” arquivado; a limpeza do source visual ficou pendente.`,
      )
      setPendingDelete(null)
    } catch {
      toast.error('Não foi possível excluir o molde. Tente novamente.')
    }
  }

  return (
    <section aria-label="Robô — parametrização global de guias" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/40 p-3">
        <Bot className="h-5 w-5 text-[var(--pv-accent)]" aria-hidden="true" />
        <p className="min-w-0 flex-1 text-xs text-[var(--pv-muted)]">
          <strong className="text-[var(--pv-text)]">Molde único, vale para todo mundo.</strong> Uma
          obrigação pode ter vários moldes (ex.: layouts diferentes por prefeitura). Não é preciso
          criar um robô por cliente.
        </p>
        <Button size="sm" onClick={openNew}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          Parametrizar guia
        </Button>
      </div>

      <div className="flex max-w-2xl flex-wrap gap-2">
        <div className="relative min-w-52 flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-faint)]"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar molde por nome ou regime…"
            aria-label="Buscar molde"
            name="robot-search"
            autoComplete="off"
            className="pl-9"
          />
        </div>
        <Select
          value={obligationFilter}
          onChange={(event) => setObligationFilter(event.target.value)}
          aria-label="Filtrar moldes por obrigação"
          className="min-w-52 flex-1"
        >
          <option value="all">Todas as obrigações</option>
          <option value="none">Sem vínculo</option>
          {(obligations ?? []).map((obligation) => (
            <option key={obligation.id} value={obligation.id}>
              {obligation.sigla} · {obligation.name}
            </option>
          ))}
        </Select>
      </div>

      {isLoading && !templates ? <ScreenSkeleton variant="list" /> : null}

      {!isLoading && filtered.length === 0 ? (
        <EmptyState
          icon={<Bot className="h-6 w-6" aria-hidden="true" />}
          title={search.trim() ? 'Nenhum molde encontrado' : 'Nenhuma guia parametrizada'}
          description={
            search.trim()
              ? 'Ajuste a busca ou parametrize uma nova guia.'
              : 'Parametrize a primeira guia em 4 etapas: marque identidade, CNPJ, competência e, se for o caso, valor + código de barras. Ela passa a reconhecer esse tipo para qualquer cliente na conferência.'
          }
        />
      ) : (
        <ul className="grid gap-2 md:grid-cols-2">
          {filtered.map((template) => {
            const linked = obligationName(template.obligationId ?? null)
            const counts = {
              identidade: 0,
              cnpj: 0,
              competencia: 0,
              pagamento: 0,
            }
            for (const anchor of template.anchors) {
              const role = roleOfAnchor(anchor)
              if (role === 'identity') counts.identidade += 1
              else if (role === 'cnpj') counts.cnpj += 1
              else if (role === 'competence') counts.competencia += 1
              else if (role === 'value' || role === 'barcode') counts.pagamento += 1
            }
            return (
              <li
                key={template.id}
                className="space-y-2 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3 transition-shadow hover:shadow-sm"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm font-bold">{template.name}</span>
                  <Badge variant="secondary">v{template.version}</Badge>
                  <Badge variant="info">{template.regime}</Badge>
                </div>
                <Badge variant={template.hasVisualSource ? 'success' : 'warning'}>
                  {template.hasVisualSource ? 'Documento visual salvo' : 'Sem documento visual'}
                </Badge>
                {linked ? (
                  <p className="text-xs font-bold text-[var(--pv-accent)]">→ {linked}</p>
                ) : (
                  <p className="text-xs text-[var(--pv-warning)]">Sem obrigação vinculada</p>
                )}
                <p className="flex flex-wrap gap-1.5 text-[11px] text-[var(--pv-muted)]">
                  <Badge variant="secondary">identidade {counts.identidade}/3</Badge>
                  <Badge variant={counts.cnpj > 0 ? 'success' : 'secondary'}>
                    CNPJ {counts.cnpj > 0 ? 'ok' : 'falta'}
                  </Badge>
                  <Badge variant={counts.competencia > 0 ? 'success' : 'secondary'}>
                    competência {counts.competencia > 0 ? 'ok' : 'falta'}
                  </Badge>
                  {counts.pagamento > 0 ? (
                    <Badge variant="secondary">guia: valor+barras</Badge>
                  ) : null}
                </p>
                <div className="flex justify-end gap-1">
                  <Button size="sm" variant="secondary" onClick={() => openEdit(template)}>
                    <Pencil className="h-4 w-4" aria-hidden="true" />
                    Editar no wizard
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => setPendingDelete(template)}
                    aria-label={`Excluir molde ${template.name}`}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    Excluir
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <RobotWizardDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        template={editing}
        onSaved={() => setDialogOpen(false)}
      />
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleteTemplate.isPending) setPendingDelete(null)
        }}
        title="Excluir parametrização?"
        description={
          <>
            O molde <strong>{pendingDelete?.name}</strong> deixará de aparecer no reconhecimento
            automático. Arquivos já processados e a trilha de auditoria serão preservados.
          </>
        }
        confirmLabel="Excluir molde"
        busy={deleteTemplate.isPending}
        onConfirm={() => void confirmDelete()}
      />
    </section>
  )
}
