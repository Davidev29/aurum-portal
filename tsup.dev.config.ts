import { defineConfig } from 'tsup'
import { rmSync } from 'node:fs'
import path from 'node:path'

const alias = {
  '@shared': path.resolve('shared'),
}

// Config de desenvolvimento usada por `npm run dev:main` (tsup --watch).
// Mesmas entries, outDir, format, platform, externals, defines e aliases de
// tsup.config.ts, mas SEM minify e SEM sourcemap: cada save reescrevia ~27 MB
// (a maior parte em .map) dentro do OneDrive. O build de produção continua em
// tsup.config.ts e não é afetado.
//
// tsup builda os configs do array em paralelo (Promise.all) e todos compartilham
// `dist-electron` — um `clean: true` dentro de um deles poderia apagar a saída de
// outro no meio da build. A limpeza acontece aqui, uma única vez, antes de
// qualquer config buildar (o config file é carregado por completo primeiro).
// Em `--watch` NÃO limpamos: apagar `dist-electron` enquanto o Electron roda
// remove o main.cjs e os workers em uso (alvo de corrupção/erro no Windows).
if (!process.argv.includes('--watch')) {
  rmSync(path.resolve('dist-electron'), { recursive: true, force: true })
}

export default defineConfig([
  {
    entry: {
      main: 'electron/main/index.ts',
    },
    outDir: 'dist-electron',
    // Watchers chokidar do tsup não devem varrer artefatos gerados nem pastas
    // grandes: cada save em shared/ disparava 3 builds completos em paralelo.
    ignoreWatch: [
      '.next/**',
      'dist/**',
      'media/**',
      'out/**',
      'coverage/**',
      'docs/**',
      'tests/**',
      'playwright-report/**',
      'test-results/**',
    ],
    format: ['cjs'],
    platform: 'node',
    target: 'node22',
    bundle: true,
    sourcemap: false,
    splitting: false,
    outExtension: () => ({ js: '.cjs' }),
    external: ['electron', 'better-sqlite3'],
    // Mesmo define da config de produção: em dev o ramo `NODE_ENV === 'test'`
    // (autopilot e2e) permanece no bundle, mas o comportamento é idêntico ao
    // que o watch já tinha antes.
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'),
    },
    minify: false,
    esbuildOptions(options) {
      options.alias = alias
    },
  },
  {
    entry: {
      preload: 'electron/preload/index.ts',
    },
    outDir: 'dist-electron',
    // Watchers chokidar do tsup não devem varrer artefatos gerados nem pastas
    // grandes: cada save em shared/ disparava 3 builds completos em paralelo.
    ignoreWatch: [
      '.next/**',
      'dist/**',
      'media/**',
      'out/**',
      'coverage/**',
      'docs/**',
      'tests/**',
      'playwright-report/**',
      'test-results/**',
    ],
    format: ['cjs'],
    platform: 'node',
    target: 'node22',
    bundle: true,
    sourcemap: false,
    splitting: false,
    outExtension: () => ({ js: '.cjs' }),
    external: ['electron', 'better-sqlite3'],
    esbuildOptions(options) {
      options.alias = alias
    },
  },
  {
    entry: {
      'pfx-worker': 'electron/main/workers/pfx-worker.ts',
      'pdf-sign-worker': 'electron/main/workers/pdf-sign-worker.ts',
      'document-extract-worker': 'electron/main/workers/document-extract-worker.ts',
      'dfe-verify-worker': 'electron/main/workers/dfe-verify-worker.ts',
    },
    outDir: 'dist-electron',
    // Watchers chokidar do tsup não devem varrer artefatos gerados nem pastas
    // grandes: cada save em shared/ disparava 3 builds completos em paralelo.
    ignoreWatch: [
      '.next/**',
      'dist/**',
      'media/**',
      'out/**',
      'coverage/**',
      'docs/**',
      'tests/**',
      'playwright-report/**',
      'test-results/**',
    ],
    format: ['cjs'],
    platform: 'node',
    target: 'node22',
    bundle: true,
    sourcemap: false,
    splitting: false,
    outExtension: () => ({ js: '.cjs' }),
    external: ['electron', 'better-sqlite3'],
    esbuildOptions(options) {
      options.alias = alias
    },
  },
])
