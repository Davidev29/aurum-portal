'use client'

import { useQuery } from '@tanstack/react-query'
import { nfseApi } from '@/lib/nfse-api'
import { baixarArquivoRelativo, lerArquivoRelativo } from '@/lib/coletas-files'
import type { ColetaRow } from '@/lib/coletas-types'

/**
 * Adaptador da aba NFS-e da Central de notas.
 *
 * SOMENTE LEITURA: lista as coletas e lê/baixa os arquivos do acervo. Nunca
 * importa, busca no ADN, remove do índice ou regenera PDFs. A escrita vive em
 * `/nfse/coletas` (`nfse-coletas-manage-panel`).
 */
export const centralNfseQueryKeys = {
  coletas: (clientId: string) => ['nfse', 'coletas', clientId] as const,
}

export function useCentralNfseColetas(clientId: string | null) {
  return useQuery({
    queryKey: centralNfseQueryKeys.coletas(clientId ?? 'todas'),
    queryFn: () => nfseApi().coletas.list(clientId ?? undefined) as Promise<ColetaRow[]>,
    staleTime: 30_000,
  })
}

export async function lerDocumentoColeta(relativePath: string) {
  return lerArquivoRelativo(relativePath)
}

export async function baixarDocumentoColeta(relativePath: string) {
  return baixarArquivoRelativo(relativePath)
}
