import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'

export default tseslint.config(
  {
    ignores: [
      'public/**',
      'node_modules/**',
      '.next/**',
      'out/**',
      'dist-electron/**',
      'dist/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      '.preview/**',
      '.taste-skill/**',
      // ESLint flat config não lê .gitignore — tudo precisa estar aqui:
      '.playwright-cli/**',
      'build/**',
      'resources/**',
      'electron/main/nfse/infrastructure/danfse-nacional/**',
      'scripts/spike/.certs/**',
      'tests/e2e/.certs/**',
      '*.config.*',
      'next-env.d.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // ESLint 10 liga no-unused-assignment como erro no recommended; o código
    // tem atribuições intencionais (valor inicial sobrescrito em branches).
    // Fica como aviso para não bloquear o gate.
    rules: { 'no-useless-assignment': 'warn' },
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Regras novas do plugin 7.1 (React Compiler): apontam refatorações de
      // efeitos/refs, mas o padrão clássico ainda é usado em todo o app.
      // Avisam sem bloquear enquanto a migração acontece aos poucos.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/static-components': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/preserve-manual-memoization': 'warn',
      'react-hooks/incompatible-library': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        console: 'readonly',
        process: 'readonly',
        Buffer: 'readonly',
        URL: 'readonly',
        fetch: 'readonly',
      },
    },
  },
  {
    // Remotion/Three.js: os .mjs de media rodam no browser (render) e também
    // em Node (scripts de shotlist). Escopo exclusivo — nada mais é afetado.
    files: ['media/**/*.mjs'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: {
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        localStorage: 'readonly',
        fetch: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        console: 'readonly',
      },
    },
  },
)
