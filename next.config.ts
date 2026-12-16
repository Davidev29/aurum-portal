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
    //
    // Aviso: lazy imports duplicam o mesmo módulo em vários contextos de chunk
    // (proxy lazy, manifest do next/dynamic, chunk list). Bug conhecido do
    // Turbopack upstream (vercel/next.js#102210, PR #102217 aberto) faz o
    // Server HMR falhar com "conflicting effects for the same key" e o proxy
    // lazy de `next/dynamic` lançar "was not activated" ao navegar (Central
    // voltando para a tela inicial em loop). Confiabilidade > compilar sob
    // demanda: flags DESLIGADAS até o upstream corrigir. Se o erro voltar,
    // reinicie o dev e rode `npm run dev:clean` para limpar proxies velhos.
    turbopackLazyDynamicImports: false,
    turbopackLazyDynamicImportsSSR: false,
    // `preloadEntriesOnStart` só é lido em build/`next start`: o Next ignora o
    // flag em `next dev`, então mantê-lo aqui dava falsa sensação de otimização
    // sem reduzir um único byte do boot do dev.
  },
}

export default nextConfig
