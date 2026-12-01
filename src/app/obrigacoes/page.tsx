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
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { MatrixGrid } from '@/components/obligations/matrix-grid'
import { ObligationsTab } from '@/components/obligations/obligations-tab'
import { DepartmentsTab } from '@/components/obligations/departments-tab'
import { GroupsTab } from '@/components/obligations/groups-tab'
import { ObligationsMonthView } from '@/components/obligations/obligations-month-view'
import { ConferenceDropzone } from '@/components/obligations/conference-dropzone'
import { RobotTemplatesTab } from '@/components/obligations/robot-templates-tab'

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
        <TabsList aria-label="Seções de obrigações" className="mx-auto w-fit flex-wrap">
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
