'use client'

import {
  CalendarDays,
  ClipboardCheck,
  ListChecks,
  Building2,
  FolderOpen,
  CalendarClock,
  Bot,
  ScanSearch,
} from 'lucide-react'
import dynamic from 'next/dynamic'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  loadConferenceDropzone,
  loadDepartmentsTab,
  loadGroupsTab,
  loadMatrixGrid,
  loadObligationsMonthView,
  loadObligationsTab,
  loadRobotTemplatesTab,
  warmRoute,
} from '@/lib/route-prefetch'

// Code-split por aba: o chunk de cada aba é carregado sob demanda, quando a aba
// é ativada (Radix desmonta o conteúdo inativo). Evita baixar ~7 componentes
// pesados na navegação para /obrigacoes e reduz o tempo até o primeiro frame.
const MatrixGrid = dynamic(() => loadMatrixGrid().then((m) => m.MatrixGrid), {
  loading: () => (
    <div className="py-10 text-center text-xs text-[var(--pv-muted)]">Carregando…</div>
  ),
})
const ObligationsTab = dynamic(() => loadObligationsTab().then((m) => m.ObligationsTab), {
  loading: () => (
    <div className="py-10 text-center text-xs text-[var(--pv-muted)]">Carregando…</div>
  ),
})
const DepartmentsTab = dynamic(() => loadDepartmentsTab().then((m) => m.DepartmentsTab), {
  loading: () => (
    <div className="py-10 text-center text-xs text-[var(--pv-muted)]">Carregando…</div>
  ),
})
const GroupsTab = dynamic(() => loadGroupsTab().then((m) => m.GroupsTab), {
  loading: () => (
    <div className="py-10 text-center text-xs text-[var(--pv-muted)]">Carregando…</div>
  ),
})
const ObligationsMonthView = dynamic(
  () => loadObligationsMonthView().then((m) => m.ObligationsMonthView),
  {
    loading: () => (
      <div className="py-10 text-center text-xs text-[var(--pv-muted)]">Carregando…</div>
    ),
  },
)
const ConferenceDropzone = dynamic(
  () => loadConferenceDropzone().then((m) => m.ConferenceDropzone),
  {
    loading: () => (
      <div className="py-10 text-center text-xs text-[var(--pv-muted)]">Carregando…</div>
    ),
  },
)
const RobotTemplatesTab = dynamic(() => loadRobotTemplatesTab().then((m) => m.RobotTemplatesTab), {
  loading: () => (
    <div className="py-10 text-center text-xs text-[var(--pv-muted)]">Carregando…</div>
  ),
})

export default function ObrigacoesPage() {
  return (
    <AppShell>
      <PageHeader
        eyebrow="Rotinas recorrentes"
        title="Obrigações"
        description="Conferência com reconhecimento automático pelo molde global, calendário do mês com baixa por dia, catálogo, matriz de vínculos, grupos, departamentos e avisos de vencimento. O Robô é a parametrização global de guias (última aba) — um molde serve para todos os clientes."
        icon={<ClipboardCheck className="h-6 w-6" aria-hidden="true" />}
      />

      <Tabs defaultValue="conferencia">
        <TabsList
          aria-label="Seções de obrigações"
          className="mx-auto w-fit flex-wrap"
          onMouseEnter={() => warmRoute('/obrigacoes')}
          onFocus={() => warmRoute('/obrigacoes')}
        >
          <TabsTrigger value="conferencia">
            <ScanSearch className="h-4 w-4" aria-hidden="true" />
            Área de conferência
          </TabsTrigger>
          <TabsTrigger value="obrigacoes">
            <CalendarDays className="h-4 w-4" aria-hidden="true" />
            Obrigações
          </TabsTrigger>
          <TabsTrigger value="matriz">
            <CalendarClock className="h-4 w-4" aria-hidden="true" />
            Matriz de vínculos
          </TabsTrigger>
          <TabsTrigger value="catalogo">
            <ListChecks className="h-4 w-4" aria-hidden="true" />
            Catálogo
          </TabsTrigger>
          <TabsTrigger value="departamentos">
            <Building2 className="h-4 w-4" aria-hidden="true" />
            Departamentos
          </TabsTrigger>
          <TabsTrigger value="grupos">
            <FolderOpen className="h-4 w-4" aria-hidden="true" />
            Grupos de obrigações
          </TabsTrigger>
          <TabsTrigger value="robo">
            <Bot className="h-4 w-4" aria-hidden="true" />
            Robô
          </TabsTrigger>
        </TabsList>

        <TabsContent value="conferencia">
          <ConferenceDropzone />
        </TabsContent>
        <TabsContent value="obrigacoes">
          <ObligationsMonthView />
        </TabsContent>
        <TabsContent value="matriz">
          <MatrixGrid />
        </TabsContent>
        <TabsContent value="catalogo">
          <ObligationsTab />
        </TabsContent>
        <TabsContent value="departamentos">
          <DepartmentsTab />
        </TabsContent>
        <TabsContent value="grupos">
          <GroupsTab />
        </TabsContent>
        <TabsContent value="robo">
          <RobotTemplatesTab />
        </TabsContent>
      </Tabs>
    </AppShell>
  )
}
