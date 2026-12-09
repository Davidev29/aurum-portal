import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  experimental: {
    // Avisos de segurança do Next.js (ex.: builds limpas param na 1ª execução
    // até o upgrade) — mantém a política usada para corrigir a 16.4.4→16.4.6.
    agentUpgrade: 'security',
    // O app usa muitos imports dinâmicos e tem 26 rotas: em dev queremos
    // compilar só o que é pedido. Adia a compilação dos alvos de import()
    // dinâmico até o primeiro pedido do navegador (cliente) e até o primeiro
    // render no servidor (SSR), em vez de montar o grafo inteiro no start.
    turbopackLazyDynamicImports: true,
    turbopackLazyDynamicImportsSSR: true,
    // Não pré-carrega as entradas de todas as páginas na subida do servidor de
    // dev: menor pico de memória no boot, pagando a compilação sob demanda.
    preloadEntriesOnStart: false,
  },
}

export default nextConfig
