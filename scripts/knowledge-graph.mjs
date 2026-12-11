#!/usr/bin/env node
/**
 * Ponte de linha de comando para o grafo de conhecimento do projeto.
 *
 * Uso:
 *   node scripts/knowledge-graph.mjs index            # regenera o índice
 *   node scripts/knowledge-graph.mjs search "cofre"  # busca semântica
 *   node scripts/knowledge-graph.mjs status           # estado do projeto
 *
 * O grafo vive em knowledge/ e é servido pelo MCP basic-memory
 * (projeto aurumbit-portal). O índice fica em ~/.basic-memory.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const PROJECT = 'aurumbit-portal'
const UVX_CANDIDATES = [
  process.env.UVX_PATH,
  'C:/Users/david/AppData/Roaming/Python/Python314/Scripts/uvx.exe',
  'uvx',
].filter(Boolean)

function resolveUvx() {
  for (const candidate of UVX_CANDIDATES) {
    if (candidate === 'uvx') return candidate // deixa o PATH resolver
    if (existsSync(candidate)) return candidate
  }
  return 'uvx'
}

const [action = 'index', ...rest] = process.argv.slice(2)
const uvx = resolveUvx()
const base = ['--python', '3.12', 'basic-memory']

const commands = {
  index: (project = PROJECT) => [...base, 'project', 'index', project],
  status: (project = PROJECT) => [...base, 'project', 'info', project],
  search: (query = '') => [...base, 'grep', query, '--semantic'],
}

if (!(action in commands)) {
  console.error(`Ação desconhecida: ${action}. Use: index | search <consulta> | status`)
  process.exit(2)
}

const args = commands[action](...rest)
const result = spawnSync(uvx, args, { stdio: 'inherit', shell: false })

if (result.error) {
  console.error(
    `Falha ao executar uvx (${uvx}). Instale com: python -m pip install --user uv\n` +
      result.error.message,
  )
  process.exit(1)
}
process.exit(result.status ?? 1)
