/**
 * O segundo plano (coleta/worker) pode atualizar listas, contadores e saúde,
 * mas NUNCA os artefatos de um documento já aberto (XML/PDF/eventos): refazer
 * essas queries a cada rodada piscava e recarregava o modal de visualização
 * enquanto o usuário conferia a nota. Ao fechar e reabrir, o cache vence/do
 * staleTime normal decide a busca.
 *
 * Módulo puro (sem React/IPC) para ser testável também no projeto Electron.
 */
export function dfeQueryKeyDeveAtualizarEmSegundoPlano(queryKey: readonly unknown[]): boolean {
  if (queryKey[0] !== 'dfe') return false
  return (
    queryKey[1] !== 'document' &&
    queryKey[1] !== 'documentXml' &&
    queryKey[1] !== 'documentPdf' &&
    queryKey[1] !== 'documentEvents'
  )
}
