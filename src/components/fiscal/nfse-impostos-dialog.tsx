'use client'

import * as React from 'react'
import { Landmark, Loader2, TriangleAlert } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { lerArquivoRelativo } from '@/lib/coletas-files'
import { extrairImpostosNfse, type NfseImpostosResumo } from '@/lib/nfse-impostos'

/**
 * Modal de impostos da NFS-e: lê o XML do acervo sob demanda (mesmo leitor da
 * prévia) e mostra serviço, valores, ISS, tributos federais, IBS/CBS e totais
 * aproximados em seções distribuídas, sem sanfona.
 */
export function NfseImpostosDialog({
  open,
  onOpenChange,
  xmlPath,
  chaveAcesso,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  xmlPath: string | null
  chaveAcesso: string
}) {
  const [resumo, setResumo] = React.useState<NfseImpostosResumo | null>(null)
  const [erro, setErro] = React.useState<string | null>(null)
  const [carregando, setCarregando] = React.useState(false)

  React.useEffect(() => {
    if (!open || !xmlPath) return
    let cancelado = false
    setCarregando(true)
    setErro(null)
    lerArquivoRelativo(xmlPath)
      .then((arquivo) => {
        if (cancelado) return
        const bytes = Uint8Array.from(atob(arquivo.bytesBase64), (c) => c.charCodeAt(0))
        const xml = new TextDecoder('utf-8').decode(bytes)
        setResumo(extrairImpostosNfse(xml))
      })
      .catch(() => {
        if (!cancelado) setErro('Não foi possível carregar o XML desta nota.')
      })
      .finally(() => {
        if (!cancelado) setCarregando(false)
      })
    return () => {
      cancelado = true
    }
  }, [open, xmlPath])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[92vh] max-w-3xl overflow-hidden p-0"
        aria-describedby="nfse-impostos-descricao"
      >
        <DialogHeader className="border-b border-[var(--pv-border)] px-5 py-4">
          <DialogTitle className="flex items-center gap-2 text-base">
            <Landmark className="h-4 w-4 text-[var(--pv-accent)]" />
            Impostos da NFS-e
          </DialogTitle>
          <DialogDescription id="nfse-impostos-descricao" className="text-xs">
            Lidos do XML da nota de serviço. Campo ausente não vira zero.
          </DialogDescription>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Badge variant="default">NFS-e</Badge>
            <code
              className="truncate font-mono text-[10px] text-[var(--pv-muted)]"
              title={chaveAcesso}
            >
              {chaveAcesso}
            </code>
          </div>
        </DialogHeader>

        <div className="overflow-y-auto px-5 py-4" style={{ maxHeight: 'calc(92vh - 140px)' }}>
          {!xmlPath ? (
            <p className="rounded-md border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-3 py-2 text-xs text-[var(--pv-muted)]">
              XML ainda não disponível para esta nota.
            </p>
          ) : carregando ? (
            <div
              className="flex items-center gap-2 py-6 text-xs text-[var(--pv-muted)]"
              aria-busy="true"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
              Lendo os impostos do XML…
            </div>
          ) : erro ? (
            <p className="rounded-md border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-3 py-2 text-xs text-[var(--pv-muted)]">
              {erro}
            </p>
          ) : resumo ? (
            <div className="space-y-4">
              {resumo.observacoes.map((o) => (
                <p
                  key={o}
                  className="flex items-start gap-1.5 rounded-md border border-[var(--pv-warning-border,#fcd34d)] bg-[var(--pv-warning-soft,#fffbeb)] px-2.5 py-1.5 text-[11px] text-[var(--pv-text)]"
                >
                  <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0 text-[var(--pv-warning,#b45309)]" />
                  {o}
                </p>
              ))}
              {resumo.secoes.map((secao) => (
                <section key={secao.id} aria-label={secao.titulo} className="space-y-1.5">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <h3 className="text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                      {secao.titulo}
                    </h3>
                    {secao.descricao && (
                      <p className="text-[10px] text-[var(--pv-muted)]">{secao.descricao}</p>
                    )}
                  </div>
                  <dl className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                    {secao.campos.map((campo) => (
                      <div
                        key={`${secao.id}-${campo.rotulo}`}
                        className="min-w-0 rounded-md bg-[var(--pv-panel-2)] px-2 py-1.5"
                      >
                        <dt
                          className="truncate text-[10px] text-[var(--pv-faint)]"
                          title={campo.rotulo}
                        >
                          {campo.rotulo}
                        </dt>
                        <dd
                          className="truncate font-mono text-[11.5px] font-semibold text-[var(--pv-text)]"
                          title={campo.valor}
                        >
                          {campo.valor}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
