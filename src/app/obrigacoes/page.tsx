'use client'

import * as React from 'react'
import {
  CalendarDays,
  ClipboardCheck,
  ListChecks,
  Building2,
  FolderOpen,
  CalendarClock,
  Bot,
} from 'lucide-react'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { MatrixGrid } from '@/components/obligations/matrix-grid'
import { ObligationsTab } from '@/components/obligations/obligations-tab'
import { DepartmentsTab } from '@/components/obligations/departments-tab'
import { GroupsTab } from '@/components/obligations/groups-tab'
import { ObligationsMonthView } from '@/components/obligations/obligations-month-view'
import { RobotDropzone } from '@/components/obligations/robot-dropzone'
import { useClients } from '@/lib/queries'
import { Select } from '@/components/ui/select'

export default function ObrigacoesPage() {
  const { data: clients } = useClients()
  const [robotClientId, setRobotClientId] = React.useState('')
  const robotClient = (clients ?? []).find((client) => client.id === robotClientId)
  return (
    <AppShell>
      <PageHeader
        eyebrow="Rotinas recorrentes"
        title="Obrigações"
        description="Calendário do mês com as obrigações de cada cliente e baixa de entregas por dia; catálogo de obrigações, matriz de vínculos, grupos, departamentos e avisos de vencimento na central de avisos."
        icon={<ClipboardCheck className="h-6 w-6" aria-hidden="true" />}
      />

      <Tabs defaultValue="obrigacoes">
        <TabsList aria-label="Seções de obrigações" className="mx-auto w-fit flex-wrap">
          <TabsTrigger value="obrigacoes">
            <CalendarDays className="h-4 w-4" aria-hidden="true" />
            Obrigações
          </TabsTrigger>
          <TabsTrigger value="robo">
            <Bot className="h-4 w-4" aria-hidden="true" />
            Robô de leitura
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
        </TabsList>

        <TabsContent value="obrigacoes">
          <ObligationsMonthView />
        </TabsContent>
        <TabsContent value="robo">
          <div className="space-y-3">
            <label className="grid max-w-md gap-1 text-xs font-bold">
              Cliente do lote
              <Select
                value={robotClientId}
                onChange={(event) => setRobotClientId(event.target.value)}
                aria-label="Cliente do lote do robô"
              >
                <option value="">Selecione o cliente…</option>
                {(clients ?? []).map((client) => (
                  <option key={client.id} value={client.id}>
                    {client.name}
                  </option>
                ))}
              </Select>
            </label>
            {robotClient ? (
              <RobotDropzone clientId={robotClient.id} clientName={robotClient.name} />
            ) : (
              <p className="rounded-xl border border-dashed p-4 text-xs text-[var(--pv-muted)]">
                Escolha o cliente para ativar a área do robô. Arraste/cole PDFs, acompanhe a fila e
                trate duplicidades (bolinha vermelha) no painel da obrigação.
              </p>
            )}
          </div>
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
      </Tabs>
    </AppShell>
  )
}
