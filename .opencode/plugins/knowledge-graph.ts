/**
 * Protocolo do grafo de conhecimento em toda requisição.
 *
 * - Injeta o lembrete de consulta/gravação no prompt de toda requisição.
 * - Se `knowledge/` mudou desde o último índice, regenera o grafo em
 *   segundo plano (sem bloquear a requisição).
 *
 * Carregado automaticamente de .opencode/plugins/ pelo OpenCode.
 */
import { Plugin } from '@opencode/plugin'
import { spawn } from 'node:child_process'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'

const UVX = 'C:/Users/david/AppData/Roaming/Python/Python314/Scripts/uvx.exe'
const PROJECT = 'aurumbit-portal'

const REMINDER = [
  '[grafo de conhecimento]',
  '- Antes de explorar arquivos, consulte o grafo do projeto (bm_search / bm_context).',
  '- Ao concluir a tarefa, grave o conhecimento durável (bm_write / bm_edit) e regenere o índice com `npm run knowledge:index`.',
].join('\n')

async function maxMtime(dir: string): Promise<number> {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return 0
  }
  let max = 0
  for (const entry of entries) {
    const full = path.join(dir, entry)
    try {
      const info = await stat(full)
      if (info.isDirectory()) max = Math.max(max, await maxMtime(full))
      else if (entry.endsWith('.md')) max = Math.max(max, info.mtimeMs)
    } catch {
      /* arquivo removido durante a varredura */
    }
  }
  return max
}

export default Plugin.define({
  id: 'aurumbit.knowledge-graph',
  async setup(ctx) {
    const knowledgeDir = path.join(ctx.location.directory, 'knowledge')

    const reindexIfChanged = async () => {
      try {
        const changedAt = await maxMtime(knowledgeDir)
        if (!changedAt) return
        const indexedAt = (await ctx.storage.get('indexedAt')) as number | undefined
        if (indexedAt && changedAt <= indexedAt) return
        await ctx.storage.set('indexedAt', changedAt)
        spawn(UVX, ['--python', '3.12', 'basic-memory', 'project', 'index', PROJECT], {
          cwd: ctx.location.directory,
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        }).unref()
      } catch {
        /* o grafo nunca derruba uma requisição */
      }
    }

    await ctx.session.hook('prompt', (event) => {
      event.prompt.text = `${event.prompt.text}\n\n${REMINDER}`
      void reindexIfChanged()
    })
  },
})
