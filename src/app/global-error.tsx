'use client'

import * as React from 'react'
import './globals.css'

/**
 * Última fronteira: cobre crash do próprio layout raiz, onde `error.tsx`
 * não alcança. Precisa renderizar o documento inteiro (html/body) porque
 * substitui o layout quando está ativo.
 */
export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string }
  retry: () => void
}) {
  React.useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <html lang="pt-BR">
      <body
        style={{
          display: 'flex',
          minHeight: '100vh',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: 'system-ui, sans-serif',
          padding: '2rem',
          textAlign: 'center',
        }}
      >
        <title>Algo não saiu como esperado — AurumBit Portal</title>
        <div>
          <h1 style={{ fontSize: '1.25rem', fontWeight: 700 }}>Algo não saiu como esperado</h1>
          <p style={{ marginTop: '0.5rem', opacity: 0.75 }}>
            Seus dados estão salvos. Tente de novo; se continuar, feche e abra o aplicativo.
          </p>
          <button
            type="button"
            onClick={() => retry()}
            style={{
              marginTop: '1rem',
              padding: '0.5rem 1rem',
              borderRadius: '0.5rem',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Tentar de novo
          </button>
        </div>
      </body>
    </html>
  )
}
