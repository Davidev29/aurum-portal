#!/usr/bin/env node
/* global setInterval, clearInterval */
/**
 * Mede o peso real de um comando de desenvolvimento (padrão: `npm run dev`)
 * ao longo do tempo: RAM total da árvore de processos, CPU média/pico e o
 * tempo até o renderer responder. Serve como gate permanente: se o dev voltar
 * a travar a máquina, o orçamento estoura e este script sai com código 1.
 *
 * Uso:
 *   node scripts/measure-dev-load.mjs                     # mede `npm run dev` por 120 s
 *   node scripts/measure-dev-load.mjs --duration 180
 *   node scripts/measure-dev-load.mjs --cmd "npm run dev:renderer" --port 3002
 *   node scripts/measure-dev-load.mjs --json .tmp/dev-load.json
 *
 * Orçamentos padrão (override por flags):
 *   --budget-rss-mb 2600     pico de RAM somada da árvore (MB)
 *   --budget-cpu-pct 45      CPU média da máquina em % (0–100 * núcleos lógicos)
 *   --budget-ready-s 20      tempo até a porta responder HTTP
 *
 * O pico de RSS cobre a compilação inicial do Turbopack + boot do Electron
 * (medido: ~2,1 GB quente / ~2,6 GB frio, ~1,9 GB em repouso nesta máquina).
 * O que congela o Windows é CPU/IO sustentados, não esse pico transitório —
 * por isso o gate duro é CPU média + tempo de pronto, e o RSS apenas impede
 * regressão para vazamentos (o orçamento antigo era 4.500 MB).
 *
 * Notas:
 *  - Se a porta já estiver em uso, o script aborta (a medição seria contaminada
 *    pelo processo existente) a menos que --allow-running seja passado.
 *  - Sem dependências: usa PowerShell/CIM no Windows e `ps` no restante.
 *  - Amostragem a cada 3 s: o cálculo de CPU é por delta de tempo, então o
 *    intervalo maior mede igual e reduz o próprio custo do medidor.
 *  - O comando é encerrado com árvore inteira ao final (SIGTERM → kill).
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}
const has = (name) => argv.includes(`--${name}`)

const durationS = Number(flag('duration', '120'))
const port = Number(flag('port', '3002'))
const cmd = flag('cmd', 'npm run dev')
const budgetRssMb = Number(flag('budget-rss-mb', '2600'))
const budgetCpuPct = Number(flag('budget-cpu-pct', '45'))
const budgetReadyS = Number(flag('budget-ready-s', '20'))
const jsonOut = flag('json', '')
const allowRunning = has('allow-running')
const isWindows = process.platform === 'win32'
const logicalCpus = os.cpus().length
const sampleMs = 3000

function portBusy() {
  const r = spawnSync(
    isWindows ? 'powershell' : 'bash',
    isWindows
      ? [
          '-NoProfile',
          '-Command',
          `(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue) -ne $null`,
        ]
      : ['-c', `ss -ltn 2>/dev/null | grep -q ":${port} "`],
    { encoding: 'utf8' },
  )
  if (isWindows) return (r.stdout ?? '').trim().toLowerCase() === 'true'
  return r.status === 0
}

function portOwnerPid() {
  const r = spawnSync(
    isWindows ? 'powershell' : 'bash',
    isWindows
      ? [
          '-NoProfile',
          '-Command',
          `(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`,
        ]
      : [
          '-c',
          `ss -ltnp 2>/dev/null | grep ":${port} " | grep -o "pid=[0-9]*" | head -1 | cut -d= -f2`,
        ],
    { encoding: 'utf8' },
  )
  const pid = Number((r.stdout ?? '').trim())
  return Number.isInteger(pid) && pid > 0 ? pid : null
}

const attachExisting = allowRunning && portBusy()
if (!allowRunning && portBusy()) {
  console.error(
    `[measure-dev-load] A porta ${port} já está em uso. Pare o dev em execução ` +
      'ou use --allow-running para medir o stack existente.',
  )
  process.exit(2)
}

/**
 * Amostra a árvore de processos descendente do PID raiz.
 * Windows: PowerShell + CIM (WorkingSetSize e tempos de CPU). Mantido CIM em vez
 * de `Get-Process` porque o Windows PowerShell 5.1 não expõe ParentProcessId:
 * sem o mapa pai→filho a soma por árvore ficaria errada. O custo é mitigado
 * pelo intervalo de 3 s (sampleMs).
 * POSIX: ps -o pid=,ppid=,rss=,time=,pcpu=,command=
 */
function sampleTree(rootPid) {
  if (isWindows) {
    const ps = [
      '$root=' + rootPid + ';',
      '$all=Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime;',
      '$ids=New-Object System.Collections.Generic.HashSet[int]; [void]$ids.Add($root);',
      '$changed=$true; while($changed){$changed=$false; foreach($p in $all){ if($ids.Contains([int]$p.ParentProcessId) -and -not $ids.Contains([int]$p.ProcessId)){ [void]$ids.Add([int]$p.ProcessId); $changed=$true } }};',
      '$sel=$all | Where-Object { $ids.Contains([int]$_.ProcessId) };',
      '$rss=($sel | Measure-Object WorkingSetSize -Sum).Sum;',
      '$cpu=($sel | ForEach-Object { ($_.KernelModeTime + $_.UserModeTime) } | Measure-Object -Sum).Sum;',
      '"$($sel.Count);$rss;$cpu"',
    ].join(' ')
    const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' })
    if (r.status !== 0 || !r.stdout) return null
    const [count, rss, cpu100ns] = r.stdout.trim().split(';')
    return { count: Number(count), rssBytes: Number(rss), cpuSeconds: Number(cpu100ns) / 1e7 }
  }
  const r = spawnSync('bash', ['-c', `ps -eo pid=,ppid=,rss=,cputime= --sort=pid`], {
    encoding: 'utf8',
  })
  if (r.status !== 0 || !r.stdout) return null
  const rows = r.stdout
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((cols) => cols.length >= 4)
    .map(([pid, ppid, rss, ...rest]) => ({
      pid: Number(pid),
      ppid: Number(ppid),
      rssKb: Number(rss),
      time: rest.join(' '),
    }))
  const keep = new Set([rootPid])
  let changed = true
  while (changed) {
    changed = false
    for (const row of rows) {
      if (keep.has(row.ppid) && !keep.has(row.pid)) {
        keep.add(row.pid)
        changed = true
      }
    }
  }
  const sel = rows.filter((row) => keep.has(row.pid))
  let cpuSeconds = 0
  for (const row of sel) {
    const [hms, centis = '0'] = row.time.split('.')
    const parts = hms.split(':').map(Number)
    const secs =
      parts.length === 3
        ? parts[0] * 3600 + parts[1] * 60 + parts[2]
        : parts.length === 2
          ? parts[0] * 60 + parts[1]
          : parts[0]
    cpuSeconds += secs + Number(centis) / 100
  }
  return {
    count: sel.length,
    rssBytes: sel.reduce((sum, row) => sum + row.rssKb * 1024, 0),
    cpuSeconds,
  }
}

function httpPing(timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: timeoutMs }, (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('timeout', () => {
      req.destroy()
      resolve(0)
    })
    req.on('error', () => resolve(0))
  })
}

const startedAt = Date.now()
const existingPid = attachExisting ? portOwnerPid() : null
if (attachExisting && !existingPid) {
  console.error(
    `[measure-dev-load] A porta ${port} está ocupada, mas não foi possível descobrir o PID dono.`,
  )
  process.exit(2)
}

// Modo stack existente (--allow-running): amostra a árvore do processo que já
// escuta a porta, sem subir um segundo dev. Modo normal: spawna o comando.
const child = existingPid ? null : spawn(cmd, { shell: true, stdio: 'inherit', env: process.env })
if (child && !child.pid) {
  console.error('[measure-dev-load] Falha ao iniciar o comando.')
  process.exit(1)
}
const rootPid = existingPid ?? child.pid
const cmdLabel = existingPid ? `stack existente na porta ${port}` : cmd

console.log(`[measure-dev-load] alvo: ${cmdLabel}${existingPid ? ` (PID ${existingPid})` : ''}`)
console.log(
  `[measure-dev-load] duração: ${durationS}s · porta: ${port} · núcleos lógicos: ${logicalCpus}`,
)
console.log(
  `[measure-dev-load] orçamentos: RSS pico ≤ ${budgetRssMb} MB · CPU média ≤ ${budgetCpuPct}% da máquina · pronto ≤ ${budgetReadyS}s`,
)

const samples = []
// Stack existente já está servindo: conta como pronto no instante 0.
let readyAtMs = existingPid ? 0 : null
let previousCpu = null
let previousAtMs = null
let stopped = false

const killTree = () => {
  if (stopped) return
  stopped = true
  if (!child?.pid) return // stack existente: nunca mata processo do usuário
  if (isWindows) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      child.kill('SIGTERM')
    }
  }
}

process.on('SIGINT', () => {
  killTree()
  process.exit(130)
})
child?.on('exit', (code) => {
  if (!stopped && code !== null) {
    console.log(`[measure-dev-load] comando saiu antes do fim (código ${code}).`)
    finalize()
    process.exit(1)
  }
})

const timer = setInterval(() => {
  const elapsedMs = Date.now() - startedAt
  const snap = sampleTree(rootPid)
  if (!snap) return
  let cpuPct = null
  if (previousCpu !== null) {
    const dt = (elapsedMs - previousAtMs) / 1000
    const dcpu = snap.cpuSeconds - previousCpu
    cpuPct = (dcpu / dt / logicalCpus) * 100
  }
  previousCpu = snap.cpuSeconds
  previousAtMs = elapsedMs
  samples.push({
    t: Math.round(elapsedMs / 1000),
    rssMb: Math.round(snap.rssBytes / 1024 / 1024),
    procs: snap.count,
    cpuPct: cpuPct === null ? null : Math.round(cpuPct * 10) / 10,
  })
  if (elapsedMs >= durationS * 1000) {
    clearInterval(timer)
    finalize()
  }
}, sampleMs)

const pingTimer = existingPid
  ? null
  : setInterval(async () => {
      if (readyAtMs !== null) return
      const status = await httpPing()
      if (status > 0) {
        readyAtMs = Date.now() - startedAt
        console.log(
          `[measure-dev-load] renderer respondeu HTTP ${status} em ${(readyAtMs / 1000).toFixed(1)}s`,
        )
      }
    }, 1000)

function finalize() {
  if (pingTimer) clearInterval(pingTimer)
  clearInterval(timer)
  const rssValues = samples.map((s) => s.rssMb)
  const cpuValues = samples.map((s) => s.cpuPct).filter((v) => v !== null)
  const peakRss = rssValues.length ? Math.max(...rssValues) : 0
  const avgCpu = cpuValues.length ? cpuValues.reduce((a, b) => a + b, 0) / cpuValues.length : 0
  const peakCpu = cpuValues.length ? Math.max(...cpuValues) : 0
  const readyS = readyAtMs === null ? null : readyAtMs / 1000

  const failures = []
  if (peakRss > budgetRssMb) failures.push(`RSS pico ${peakRss} MB > ${budgetRssMb} MB`)
  if (avgCpu > budgetCpuPct) failures.push(`CPU média ${avgCpu.toFixed(1)}% > ${budgetCpuPct}%`)
  if (readyS === null) failures.push(`renderer não respondeu na porta ${port}`)
  else if (readyS > budgetReadyS)
    failures.push(`pronto em ${readyS.toFixed(1)}s > ${budgetReadyS}s`)

  const summary = {
    cmd: cmdLabel,
    durationS,
    port,
    logicalCpus,
    readyS,
    peakRssMb: peakRss,
    avgCpuPct: Math.round(avgCpu * 10) / 10,
    peakCpuPct: Math.round(peakCpu * 10) / 10,
    maxProcs: samples.length ? Math.max(...samples.map((s) => s.procs)) : 0,
    samples,
    budgets: { rssMb: budgetRssMb, cpuPct: budgetCpuPct, readyS: budgetReadyS },
    failures,
  }

  console.log('')
  console.log('[measure-dev-load] resumo')
  console.log(`  pronto para uso : ${readyS === null ? 'NUNCA' : `${readyS.toFixed(1)}s`}`)
  console.log(`  RSS pico        : ${peakRss} MB (${summary.maxProcs} processos no pico)`)
  console.log(`  CPU média/pico  : ${summary.avgCpuPct}% / ${summary.peakCpuPct}%`)
  if (failures.length) {
    console.error('[measure-dev-load] ORÇAMENTO ESTOURADO:')
    for (const failure of failures) console.error(`  - ${failure}`)
  } else {
    console.log('[measure-dev-load] dentro do orçamento.')
  }

  if (jsonOut) {
    mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true })
    writeFileSync(path.resolve(jsonOut), JSON.stringify(summary, null, 2))
    console.log(`[measure-dev-load] amostras salvas em ${jsonOut}`)
  }

  killTree()
  process.exit(failures.length ? 1 : 0)
}
