'use client'

import * as React from 'react'
import { ShieldCheck } from 'lucide-react'
import { htmlToPlainText } from '@/lib/email-queries'

/**
 * Leitura segura do corpo do e-mail: o conteúdo NUNCA é interpretado como
 * markup. `bodyText` vai direto para um <pre> com wrap; se só houver
 * `bodyHtml`, ele é convertido em texto puro (tags removidas) antes de exibir.
 */
export function SafeEmailBody({
  bodyText,
  bodyHtml,
}: {
  bodyText: string | null
  bodyHtml: string | null
}) {
  const converted = React.useMemo(
    () => (bodyText == null && bodyHtml ? htmlToPlainText(bodyHtml) : null),
    [bodyText, bodyHtml],
  )
  const content = bodyText ?? converted ?? ''

  if (!content.trim()) {
    return (
      <p className="rounded-[var(--pv-radius-control)] border border-dashed border-[var(--pv-border)] px-3 py-6 text-center text-sm text-[var(--pv-muted)]">
        Esta mensagem não tem corpo legível.
      </p>
    )
  }

  return (
    <div className="space-y-2">
      {converted != null ? (
        <p className="flex items-center gap-1.5 text-[11px] text-[var(--pv-faint)]">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          Conteúdo HTML convertido para texto por segurança.
        </p>
      ) : null}
      <pre className="max-w-none whitespace-pre-wrap break-words rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/50 p-3.5 font-sans text-[13px] leading-relaxed text-[var(--pv-text)] [overflow-wrap:anywhere]">
        {content}
      </pre>
    </div>
  )
}
