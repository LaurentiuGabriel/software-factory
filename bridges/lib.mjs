// Shared helpers for the Software Factory bridges.
//
// The bridges are the only place where non-Claude models are called. Each one
// takes short, safe command-line flags, composes the real prompt into a file on
// the run's blackboard, calls the external CLI, validates what came back and
// prints ONE JSON receipt on stdout. The Claude "operator" agent that launches a
// bridge only relays that receipt.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

/** Folder that holds `bridges/` and `factory.config.json`. */
export const HOME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const IS_WINDOWS = process.platform === 'win32'

const DEFAULT_CONFIG = {
  gemini: { command: 'agy', model: 'gemini-4-neon-high', timeoutMinutes: 20, graceSeconds: 60 },
  codex: { command: 'codex', model: 'gpt-6.3-astra', effort: 'high', timeoutMinutes: 20 },
  qwen: {
    command: 'opencode',
    provider: 'ollama',
    model: 'qwen3.8:27b',
    ollamaUrl: 'http://127.0.0.1:11434',
    timeoutMinutes: 45,
    contextLength: 32768,
  },
  bigFiles: { minLines: 800, minBytes: 60000, maxDigests: 12 },
  elevenlabs: {
    apiUrl: 'https://api.elevenlabs.io',
    keyFile: null,
    ttsModel: 'eleven_multilingual_v2',
    outputFormat: 'mp3_44100_128',
    maxCharactersPerRun: 15000,
    allowVoiceDesign: false,
    voiceLibrary: [],
    musicModel: 'music_v2_5',
    musicFormat: 'mp3_44100_128',
    maxMusicSecondsPerRun: 600,
  },
  gameText: { rulesOff: [], allow: [] },
  threeD: {
    blender: null,
    skillName: 'text-to-3d-asset',
    skillRepo: 'https://github.com/LaurentiuGabriel/unreal-game-assets-creation-skill',
  },
}

function merge(base, over) {
  const out = { ...base }
  for (const [k, v] of Object.entries(over || {})) {
    out[k] =
      v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])
        ? merge(base[k], v)
        : v
  }
  return out
}

function readJsonIfExists(file) {
  if (!file || !fs.existsSync(file)) return null
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/**
 * Defaults, then `<home>/factory.config.json`, then the file named by the
 * SOFTWARE_FACTORY_CONFIG environment variable (used by the tests and for
 * per-machine overrides).
 */
export function loadConfig() {
  let cfg = merge(DEFAULT_CONFIG, readJsonIfExists(path.join(HOME, 'factory.config.json')))
  cfg = merge(cfg, readJsonIfExists(process.env.SOFTWARE_FACTORY_CONFIG))
  return cfg
}

/** `--key value` and bare `--flag` (true). The first bare word is the sub-command. */
export function parseArgs(argv) {
  const flags = {}
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) flags[key] = true
      else {
        flags[key] = next
        i++
      }
    } else rest.push(a)
  }
  return { flags, rest }
}

export class BridgeError extends Error {}

/** Ids come from the plan, which a model wrote. Never let one become a path or a shell word. */
export function safeId(value, what = 'id') {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(value)) {
    throw new BridgeError(`${what} must be 1-40 characters of letters, digits, "-" or "_" (got ${JSON.stringify(value)})`)
  }
  return value
}

export function safeJob(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(value)) {
    throw new BridgeError(`--job must be 1-100 characters of letters, digits, "-" or "_" (got ${JSON.stringify(value)})`)
  }
  return value
}

function realOrResolved(p) {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

/** True when `target` is `root` or is inside it, after resolving symlinks on the part that exists. */
export function isInside(root, target) {
  const r = realOrResolved(root)
  let t = path.resolve(target)
  // Resolve the deepest existing ancestor, so a symlinked parent cannot smuggle a path out.
  let probe = t
  const tail = []
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe)
    if (parent === probe) break
    tail.unshift(path.basename(probe))
    probe = parent
  }
  t = path.join(realOrResolved(probe), ...tail)
  const rel = path.relative(r, t)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

export function assertInside(root, target, what = 'path') {
  if (!isInside(root, target)) throw new BridgeError(`${what} must stay inside ${root} (got ${target})`)
  return path.resolve(target)
}

/** The run directory must be `<cwd>/.factory/runs/<id>` and must already exist. */
export function resolveRunDir(cwd, runFlag) {
  if (typeof runFlag !== 'string' || !runFlag) throw new BridgeError('--run <run directory> is required')
  const runDir = path.resolve(cwd, runFlag)
  const runsRoot = path.join(cwd, '.factory', 'runs')
  if (!isInside(runsRoot, runDir) || path.resolve(runDir) === path.resolve(runsRoot)) {
    throw new BridgeError(`--run must be a folder under ${runsRoot}`)
  }
  if (!fs.existsSync(runDir)) throw new BridgeError(`run directory does not exist: ${runDir}`)
  return runDir
}

export function loadPlan(runDir) {
  const file = path.join(runDir, 'plan.json')
  if (!fs.existsSync(file)) throw new BridgeError(`plan.json not found in ${runDir}`)
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** Same arithmetic as `checksum()` in the workflow script. Keep the two in step. */
export function checksum(text) {
  let sum = 7
  for (let i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) % 2147483647
  return { len: text.length, sum }
}

// ---------------------------------------------------------------------------
// Prompt templates

export function renderTemplate(name, vars) {
  const file = path.join(HOME, 'bridges', 'prompts', `${name}.md`)
  const raw = fs.readFileSync(file, 'utf8')
  const out = raw.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!(key in vars)) throw new BridgeError(`template ${name}.md needs a value for {{${key}}}`)
    return String(vars[key])
  })
  return out
}

/** Forward slashes, relative to cwd: the form every CLI and every model reads the same way. */
export function rel(cwd, p) {
  return path.relative(cwd, p).split(path.sep).join('/')
}

export function writeFileEnsured(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

// ---------------------------------------------------------------------------
// Running external CLIs

const WINDOWS_EXTS = ['.exe', '.com', '.cmd', '.bat', '.ps1']

/**
 * Find an executable. `command` is a name ("agy"), a path, or an array whose
 * first item is the executable and whose other items are fixed leading
 * arguments (["node", "path/to/stub.mjs"]).
 * Returns { file, prefix } or null.
 */
export function resolveCommand(command) {
  const [name, ...prefix] = Array.isArray(command) ? command : [command]
  if (typeof name !== 'string' || !name) return null
  const hasDir = name.includes('/') || name.includes('\\')
  const candidates = []
  const exts = IS_WINDOWS ? (path.extname(name) ? [''] : [...WINDOWS_EXTS, '']) : ['']
  const dirs = hasDir ? [''] : [...(process.env.PATH || process.env.Path || '').split(path.delimiter), ...registryPath()].filter(Boolean)
  for (const dir of dirs) for (const ext of exts) candidates.push(hasDir ? name + ext : path.join(dir, name + ext))
  for (const file of candidates) {
    try {
      if (fs.statSync(file).isFile()) return { file: path.resolve(file), prefix }
    } catch {
      /* keep looking */
    }
  }
  return null
}

let registryPathCache = null
/**
 * On Windows a program installed after this shell started is not on its PATH
 * yet. The registry holds the PATH a new shell would get, so look there too.
 */
function registryPath() {
  if (!IS_WINDOWS) return []
  if (registryPathCache) return registryPathCache
  const dirs = []
  for (const key of ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment']) {
    try {
      const r = spawnSync('reg', ['query', key, '/v', 'Path'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
      const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(r.stdout || '')
      if (m) dirs.push(...m[1].trim().split(';').map(d => d.replace(/%([^%]+)%/g, (all, v) => process.env[v] || all)))
    } catch {
      /* no registry access: the shell PATH is all there is */
    }
  }
  registryPathCache = dirs.filter(Boolean)
  return registryPathCache
}

const UNSAFE_FOR_CMD = /["%^&|<>!\r\n]/

function spawnSpec(resolved, args) {
  const all = [...resolved.prefix, ...args]
  const ext = path.extname(resolved.file).toLowerCase()
  if (IS_WINDOWS && (ext === '.cmd' || ext === '.bat')) {
    // A batch file needs cmd.exe. Its quoting rules cannot be made safe for
    // arbitrary text, so refuse anything that is not plainly inert.
    for (const a of [resolved.file, ...all]) {
      if (UNSAFE_FOR_CMD.test(a)) throw new BridgeError(`argument is not safe to pass to a batch file: ${a}`)
    }
    const line = [resolved.file, ...all].map(a => `"${a}"`).join(' ')
    return {
      file: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${line}"`],
      options: { windowsVerbatimArguments: true },
    }
  }
  if (IS_WINDOWS && ext === '.ps1') {
    return {
      file: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resolved.file, ...all],
      options: {},
    }
  }
  return { file: resolved.file, args: all, options: {} }
}

function killTree(child) {
  if (!child.pid) return
  try {
    if (IS_WINDOWS) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    else process.kill(-child.pid, 'SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      /* already gone */
    }
  }
}

/**
 * Run a resolved command to completion. Never rejects: the result says what
 * happened. stdin is closed at once, so a CLI that waits for a keypress sees
 * end-of-file. On timeout the whole process tree is killed.
 */
export function runProcess(resolved, args, { cwd, env, timeoutMs = 60000, maxBuffer = 32 * 1024 * 1024 } = {}) {
  return new Promise(resolve => {
    const started = Date.now()
    let spec
    try {
      spec = spawnSpec(resolved, args)
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: e.message, timedOut: false, spawnError: true, durationMs: 0 })
      return
    }
    let child
    try {
      child = spawn(spec.file, spec.args, {
        cwd,
        env: { ...process.env, ...(env || {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: !IS_WINDOWS,
        windowsHide: true,
        ...spec.options,
      })
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: e.message, timedOut: false, spawnError: true, durationMs: 0 })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let done = false
    const finish = (code, extra = {}) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr, timedOut, durationMs: Date.now() - started, ...extra })
    }
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
      // If the kill does not produce a close event, do not wait for ever.
      setTimeout(() => finish(null), 5000).unref()
    }, timeoutMs)
    child.stdout.on('data', d => {
      if (stdout.length < maxBuffer) stdout += d
    })
    child.stderr.on('data', d => {
      if (stderr.length < maxBuffer) stderr += d
    })
    child.on('error', e => {
      stderr += String(e.message || e)
      finish(null, { spawnError: true })
    })
    child.on('close', code => finish(code))
    child.stdin.on('error', () => {})
    child.stdin.end()
  })
}

export function tail(text, n = 600) {
  const t = String(text || '').trim()
  return t.length > n ? '…' + t.slice(-n) : t
}

// ---------------------------------------------------------------------------
// Workspace snapshots: which files did an external model touch?

const SKIP_DIRS = new Set([
  '.git', '.factory', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target', '.next',
  '.cache', 'Binaries', 'Intermediate', 'Saved', 'DerivedDataCache',
])
const SNAPSHOT_LIMIT = 100000

export function* walk(root, { skipDirs = SKIP_DIRS } = {}) {
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) {
        if (!skipDirs.has(e.name)) stack.push(full)
      } else if (e.isFile()) yield full
    }
  }
}

export function snapshot(cwd) {
  const map = new Map()
  let truncated = false
  for (const file of walk(cwd)) {
    if (map.size >= SNAPSHOT_LIMIT) {
      truncated = true
      break
    }
    try {
      const st = fs.statSync(file)
      map.set(file, `${st.size}:${st.mtimeMs}`)
    } catch {
      /* vanished */
    }
  }
  return { map, truncated }
}

export function changedFiles(cwd, before, after) {
  const out = []
  for (const [file, sig] of after.map) if (before.map.get(file) !== sig) out.push(rel(cwd, file))
  for (const file of before.map.keys()) if (!after.map.has(file)) out.push(rel(cwd, file) + ' (deleted)')
  return out.sort()
}

// ---------------------------------------------------------------------------
// Receipts

export function saveReceipt(runDir, name, receipt) {
  const dir = path.join(runDir, 'receipts')
  fs.mkdirSync(dir, { recursive: true })
  let n = 1
  let file
  do {
    file = path.join(dir, `${name}-${n}.json`)
    n++
  } while (fs.existsSync(file))
  fs.writeFileSync(file, JSON.stringify(receipt, null, 2))
  return file
}

/** Print the single JSON line the operator relays, then exit. */
export function finish(receipt) {
  process.stdout.write(JSON.stringify(receipt) + '\n')
  process.exit(receipt.ok ? 0 : 1)
}

/** Wrap a bridge's main(): any thrown error becomes an `ok: false` receipt, never a stack trace. */
export async function runBridge(seat, main) {
  try {
    if (process.argv.includes('--detach')) return await detach(seat)
    await main()
  } catch (e) {
    finish({ ok: false, seat, error: e instanceof BridgeError ? e.message : `${e.name || 'Error'}: ${e.message}` })
  }
}

// ---------------------------------------------------------------------------
// Ollama

export async function ollamaTags(url, timeoutMs = 4000) {
  const res = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = await res.json()
  return (body.models || []).map(m => m.name)
}

/** Reachable server, or one started here with `ollama serve`. Returns { ok, started, detail }. */
export async function ensureOllama(url, { start = true, waitMs = 45000 } = {}) {
  try {
    await ollamaTags(url)
    return { ok: true, started: false }
  } catch {
    /* not up */
  }
  let local = false
  try {
    local = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)
  } catch {
    /* a bad URL is reported as not reachable */
  }
  if (!start || !local) {
    return { ok: false, started: false, detail: `Ollama is not reachable at ${url}` + (local ? '' : '. It is on another machine: start it there, and let it listen on the network (OLLAMA_HOST=0.0.0.0).') }
  }
  const bin = resolveCommand('ollama')
  if (!bin) return { ok: false, started: false, detail: 'Ollama is not reachable and the `ollama` command is not on PATH' }
  try {
    const child = spawn(bin.file, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => {})
    child.unref()
  } catch (e) {
    return { ok: false, started: false, detail: `could not start \`ollama serve\`: ${e.message}` }
  }
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1500))
    try {
      await ollamaTags(url)
      return { ok: true, started: true }
    } catch {
      /* keep waiting */
    }
  }
  return { ok: false, started: true, detail: `started \`ollama serve\` but ${url} did not answer within ${waitMs / 1000}s` }
}

export function hasTag(tags, model) {
  return tags.includes(model) || (!model.includes(':') && tags.includes(`${model}:latest`))
}

// ---------------------------------------------------------------------------
// Blender

export function findBlender(config) {
  const configured = config?.threeD?.blender
  if (configured === false) return null // switched off: scripts are written but not run
  if (configured) return fs.existsSync(configured) ? configured : null
  const onPath = resolveCommand('blender')
  if (onPath) return onPath.file
  if (IS_WINDOWS) {
    const base = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Blender Foundation')
    try {
      const versions = fs
        .readdirSync(base)
        .filter(d => /^Blender/i.test(d))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      for (const v of versions) {
        const exe = path.join(base, v, 'blender.exe')
        if (fs.existsSync(exe)) return exe
      }
    } catch {
      /* not installed */
    }
  } else if (process.platform === 'darwin') {
    const exe = '/Applications/Blender.app/Contents/MacOS/Blender'
    if (fs.existsSync(exe)) return exe
  }
  return null
}

export function userHome() {
  return os.homedir()
}

/** True when the module at `metaUrl` is the script Node was started with. */
export function isMain(metaUrl) {
  if (!process.argv[1]) return false
  const a = path.resolve(fileURLToPath(metaUrl))
  const b = path.resolve(process.argv[1])
  return IS_WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b
}

// ---------------------------------------------------------------------------
// Detached jobs
//
// A model call can run for many minutes, longer than an agent's shell tool will
// wait. So the workflow starts every bridge with --detach: the bridge re-runs
// itself in the background, answers at once (or after a short --wait if the
// job is quick), and `job.mjs wait` collects the receipt later.

export function ensureFactoryDir(cwd) {
  const factory = path.join(cwd, '.factory')
  fs.mkdirSync(factory, { recursive: true })
  // The blackboard holds prompts, drafts and receipts. It must never be committed.
  const ignore = path.join(factory, '.gitignore')
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n')
  return factory
}

function jobsDir(cwd) {
  const dir = path.join(ensureFactoryDir(cwd), 'jobs')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

function lastJsonLine(file) {
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const lines = text.split(/\r?\n/).filter(l => l.trim().startsWith('{'))
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const v = JSON.parse(lines[i])
      if (v && typeof v === 'object') return v
    } catch {
      /* not the receipt */
    }
  }
  return null
}

/** Wait up to maxSeconds for a job's receipt. Returns { done, receipt }. */
export async function waitJob(cwd, job, maxSeconds) {
  const dir = jobsDir(cwd)
  const metaFile = path.join(dir, `${job}.json`)
  if (!fs.existsSync(metaFile)) throw new BridgeError(`unknown job ${job}`)
  const out = path.join(dir, `${job}.out`)
  const deadline = Date.now() + maxSeconds * 1000
  for (;;) {
    const receipt = lastJsonLine(out)
    if (receipt) return { done: true, receipt }
    // Read the record each time: while a job is starting it still names the starter.
    let meta = {}
    try {
      meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
    } catch {
      /* being rewritten: look again on the next pass */
    }
    if (meta.pid && !meta.starting && !isAlive(meta.pid)) {
      // Give the file system a moment, then look once more before calling it a crash.
      await new Promise(r => setTimeout(r, 500))
      const late = lastJsonLine(out)
      if (late) return { done: true, receipt: late }
      let err = ''
      try {
        err = fs.readFileSync(path.join(dir, `${job}.err`), 'utf8')
      } catch {
        /* none */
      }
      return { done: true, receipt: { ok: false, seat: meta.seat, detail: `the bridge process ended without a receipt. ${tail(err, 300)}`.trim() } }
    }
    if (Date.now() >= deadline) return { done: false }
    await new Promise(r => setTimeout(r, 250))
  }
}

async function detach(seat) {
  const argv = process.argv.slice(2)
  const { flags } = parseArgs(argv)
  const cwd = path.resolve(typeof flags.cwd === 'string' ? flags.cwd : process.cwd())
  const waitSeconds = Math.max(0, Math.min(540, Number(flags.wait) || 0))
  // Strip --detach, --wait <n> and --job <name>; everything else goes to the background run unchanged.
  const forwarded = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--detach') continue
    if (argv[i] === '--wait' || argv[i] === '--job') {
      if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) i++
      continue
    }
    forwarded.push(argv[i])
  }
  const dir = jobsDir(cwd)
  const named = typeof flags.job === 'string'
  const job = named ? safeJob(flags.job) : `${seat}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const metaFile = path.join(dir, `${job}.json`)
  // A named job starts once. Asking again joins the job that is already
  // there, so a repeated start can never run the model a second time.
  let claimed = false
  try {
    fs.writeFileSync(metaFile, JSON.stringify({ seat, pid: process.pid, starting: true }), { flag: 'wx' })
    claimed = true
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }
  if (claimed) {
    const out = fs.openSync(path.join(dir, `${job}.out`), 'w')
    const err = fs.openSync(path.join(dir, `${job}.err`), 'w')
    const child = spawn(process.execPath, [process.argv[1], ...forwarded], {
      cwd: process.cwd(),
      detached: true,
      stdio: ['ignore', out, err],
      windowsHide: true,
    })
    fs.writeFileSync(metaFile, JSON.stringify({ seat, pid: child.pid, argv: forwarded, started: new Date().toISOString() }))
    child.unref()
    fs.closeSync(out)
    fs.closeSync(err)
  }
  const w = waitSeconds ? await waitJob(cwd, job, waitSeconds) : { done: false }
  process.stdout.write(JSON.stringify(w.done ? { job, done: true, receipt: w.receipt } : { job, done: false }) + '\n')
  process.exit(0)
}
