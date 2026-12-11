import type { Metadata, Viewport } from 'next'
import './globals.css'
import { Providers } from '@/components/providers'
import { PersistentShell } from '@/components/persistent-shell'
import { APP_DISPLAY_NAME } from '@shared/constants'

export const metadata: Metadata = {
  title: APP_DISPLAY_NAME,
  description: 'Cofre de acessos e sessões isoladas para portais públicos brasileiros',
}

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f6f6f8' },
    { media: '(prefers-color-scheme: dark)', color: '#17171f' },
  ],
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        {/*
         * Anti-flash de tema:
         * aplica .dark antes da primeira pintura a partir do tema persistido
         * (localStorage `aurumbit-theme`) ou do SO.
         */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('aurumbit-theme');var d=t==='dark'||(t!=='light'&&t!=='dark'&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d)document.documentElement.classList.add('dark')}catch(e){}})();`,
          }}
        />
      </head>
      <body>
        <Providers>
          <PersistentShell>{children}</PersistentShell>
        </Providers>
      </body>
    </html>
  )
}
