import type { Metadata, Viewport } from 'next'
import './globals.css'
import { Providers } from '@/components/providers'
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
         * Anti-flash de tema (emissor NFS-e e janela principal):
         * aplica .dark antes da primeira pintura a partir do tema persistido
         * (localStorage `aurumbit-theme`) ou do SO. Sem isto, a janela do
         * emissor abria sempre clara e "piscava" ao hidratar.
         */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('aurumbit-theme');var d=t==='dark'||(t!=='light'&&t!=='dark'&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d)document.documentElement.classList.add('dark');if(new URLSearchParams(window.location.search).get('emitter')==='1')document.documentElement.setAttribute('data-emitter','1')}catch(e){}})();`,
          }}
        />
      </head>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  )
}
