/**
 * Aquecimento de chunks por intenção (hover/foco nos links do sidebar).
 *
 * Os `import()` ficam DENTRO das funções loaders — nunca são executados na
 * importação do módulo — para que o bundle inicial não carregue os módulos
 * dinâmicos das páginas. Chamar `warmRoute(href)` apenas pede ao bundler que
 * prepare o chunk; a página continua usando `next/dynamic` com o mesmo
 * fallback de skeleton de antes.
 *
 * IMPORTANTE: as páginas montam o `next/dynamic` com ESTES MESMOS loaders.
 * Antes cada módulo era importado duas vezes (uma no `next/dynamic` da página,
 * outra aqui no prefetch), e o Turbopack emitia o mesmo caminho de chunk com
 * conteúdos diferentes por contexto de rota. Isso quebrava o Server HMR com
 * "conflicting effects for the same key" e servia chunks inválidos ao browser
 * ("Invalid or unexpected token"). Bug upstream: vercel/next.js#102210.
 * Mantenha uma única expressão `import()` por módulo ao adicionar novos alvos.
 *
 * A importação deste módulo não tem efeitos colaterais: falhas em dev (chunk
 * ainda não compilado, primeira carga, HMR) são engolidas silenciosamente.
 */
type Warmup = () => Promise<unknown>

// Loaders compartilhados entre o prefetch e o next/dynamic das páginas.
export const loadMatrixGrid = () => import('@/components/obligations/matrix-grid')
export const loadObligationsTab = () => import('@/components/obligations/obligations-tab')
export const loadDepartmentsTab = () => import('@/components/obligations/departments-tab')
export const loadGroupsTab = () => import('@/components/obligations/groups-tab')
export const loadObligationsMonthView = () =>
  import('@/components/obligations/obligations-month-view')
export const loadConferenceDropzone = () => import('@/components/obligations/conference-dropzone')
export const loadRobotTemplatesTab = () => import('@/components/obligations/robot-templates-tab')
export const loadAbaNfe = () => import('@/components/dfe/aba-nfe')
export const loadAbaNfce = () => import('@/components/dfe/aba-nfce')
export const loadAbaCte = () => import('@/components/dfe/aba-cte')
export const loadAbaMdfe = () => import('@/components/dfe/aba-mdfe')
export const loadAbaCteOs = () => import('@/components/dfe/aba-cte-os')
export const loadNfseColetasReadPanel = () => import('@/components/central/nfse-coletas-read-panel')
export const loadDiskExplorer = () => import('@/components/files/disk-explorer')
export const loadReportDocument = () => import('@/lib/pdf/report-document')

const routeWarmups: Record<string, readonly Warmup[]> = {
  '/obrigacoes': [
    loadMatrixGrid,
    loadObligationsTab,
    loadDepartmentsTab,
    loadGroupsTab,
    loadObligationsMonthView,
    loadConferenceDropzone,
    loadRobotTemplatesTab,
  ],
  '/central-notas-fiscais': [
    loadAbaNfe,
    loadAbaNfce,
    loadAbaCte,
    loadAbaMdfe,
    loadAbaCteOs,
    loadNfseColetasReadPanel,
  ],
  '/arquivos': [loadDiskExplorer],
  '/assinaturas': [() => import('qrcode'), () => import('pdfjs-dist')],
  '/clients/detail': [() => import('@/components/sessions/launch-dialog')],
  '/audit': [loadReportDocument],
  '/settings': [loadReportDocument],
}

/** Aquece os módulos dinâmicos da rota alvo. Seguro para chamar várias vezes. */
export function warmRoute(href: string): void {
  // Links podem vir com query (`/clients/detail/?id=...`) ou hash; a chave do
  // mapa é o caminho canônico, sem sufixos e sem a barra final do Next.
  const [rawPath] = href.split(/[?#]/)
  const path = (rawPath ?? '').replace(/\/$/, '') || '/'
  const warmups = routeWarmups[path]
  if (!warmups) return
  for (const warmup of warmups) {
    void Promise.resolve(warmup()).catch(() => {
      // Em dev um chunk pode ainda não existir; a navegação real tenta de novo.
    })
  }
}
