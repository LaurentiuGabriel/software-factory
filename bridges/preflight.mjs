#!/usr/bin/env node
// Software Factory preflight.
//
//   node preflight.mjs [--cwd <project>] [--no-run] [--no-live]
//
// Checks which seats can really work on this machine, creates the run's
// blackboard folder and prints one JSON object. A seat that is not ready is
// reported as such: the workflow then leaves that seat empty and says so. It
// never swaps in another model under the same name.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  HOME, loadConfig, parseArgs, resolveCommand, runProcess, tail, ensureOllama, ollamaTags, hasTag, findBlender,
  userHome, ensureFactoryDir, runBridge, finish,
} from './lib.mjs'
import { findKey, account, call } from './eleven.mjs'
import { runCodex } from './codex.mjs'

function stamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

async function checkGemini(cfg, cwd, live) {
  const seat = { ok: false, via: 'Antigravity CLI', model: cfg.gemini.model, detail: '' }
  const cmd = resolveCommand(cfg.gemini.command)
  if (!cmd) {
    seat.detail =
      `\`${[].concat(cfg.gemini.command)[0]}\` is not on PATH. The Antigravity desktop app does not include it: ` +
      'install the Antigravity CLI (winget: Google.AntigravityCLI) and sign in once with an interactive `agy` session.'
    return seat
  }
  const models = await runProcess(cmd, ['models'], { cwd, timeoutMs: 45000 })
  if (models.timedOut) {
    seat.detail = '`agy models` did not answer within 45s'
    return seat
  }
  if (models.code !== 0) {
    seat.detail = `\`agy models\` failed: ${tail(models.stderr || models.stdout, 300)}`
    return seat
  }
  // Whole words only: "gemini-4-neon" must not pass because "gemini-4-neon-high" is listed.
  if (!models.stdout.split(/[\s"'`,()[\]]+/).includes(cfg.gemini.model)) {
    seat.detail = `model "${cfg.gemini.model}" is not in \`agy models\`. Set gemini.model in factory.config.json to a listed slug.`
    return seat
  }
  if (!live) {
    seat.ok = true
    seat.detail = 'CLI found and model listed (live round trip skipped)'
    return seat
  }
  // Print mode has a history of hanging without a terminal, so "installed" is
  // not enough: make one real round trip before the workflow relies on it.
  const probe = await runProcess(
    cmd,
    ['-p', 'Reply with exactly: OK', '--model', cfg.gemini.model, '--output-format', 'json', '--print-timeout', '90s'],
    { cwd, timeoutMs: 120000 },
  )
  let response = ''
  try {
    response = String(JSON.parse(probe.stdout).response || '')
  } catch {
    response = ''
  }
  if (probe.timedOut || !response.trim()) {
    seat.detail = probe.timedOut
      ? '`agy -p` produced nothing within 120s (known print-mode hang without a terminal)'
      : `\`agy -p\` returned no response: ${tail(probe.stderr || probe.stdout, 300)}`
    return seat
  }
  seat.ok = true
  seat.detail = 'live round trip succeeded'
  return seat
}

async function checkCodex(cfg, cwd, live) {
  const seat = { ok: false, via: 'Codex CLI', model: cfg.codex.model, detail: '' }
  const cmd = resolveCommand(cfg.codex.command)
  if (!cmd) {
    seat.detail =
      `\`${[].concat(cfg.codex.command)[0]}\` is not on PATH. Install the Codex CLI (npm install -g @openai/codex) ` +
      'and sign in once with `codex login`.'
    return seat
  }
  const login = await runProcess(cmd, ['login', 'status'], { cwd, timeoutMs: 30000 })
  if (login.timedOut) {
    seat.detail = '`codex login status` did not answer within 30s'
    return seat
  }
  if (login.code !== 0) {
    seat.detail = `the Codex CLI is not signed in: run \`codex login\` once. ${tail(login.stdout || login.stderr, 200)}`.trim()
    return seat
  }
  if (!live) {
    seat.ok = true
    seat.detail = 'CLI found and signed in (live round trip skipped)'
    return seat
  }
  // The CLI cannot list the models of an account, so one real round trip is the
  // check that this account has the model. The reply goes to a temporary file:
  // a preflight leaves nothing in the project.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-codex-'))
  let probe
  try {
    probe = await runCodex(cfg, cwd, 'Reply with exactly: OK', { replyFile: path.join(scratch, 'reply.md'), timeoutMs: 120000 })
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
  if (!probe.ok) {
    seat.detail = probe.timedOut ? '`codex exec` produced nothing within 120s' : probe.detail
    return seat
  }
  seat.ok = true
  seat.detail = 'live round trip succeeded'
  return seat
}

async function checkQwen(cfg) {
  const model = cfg.qwen.model
  const seat = { ok: false, via: 'opencode + Ollama', model: `${cfg.qwen.provider}/${model}`, detail: '' }
  const cmd = resolveCommand(cfg.qwen.command)
  if (!cmd) {
    seat.detail = `\`${[].concat(cfg.qwen.command)[0]}\` is not on PATH`
    return seat
  }
  const up = await ensureOllama(cfg.qwen.ollamaUrl)
  if (!up.ok) {
    seat.detail = up.detail
    return seat
  }
  let tags = []
  try {
    tags = await ollamaTags(cfg.qwen.ollamaUrl)
  } catch (e) {
    seat.detail = `Ollama did not list its models: ${e.message}`
    return seat
  }
  if (!hasTag(tags, model)) {
    seat.detail =
      `Ollama has no model "${model}" (it has: ${tags.join(', ') || 'none'}). Run \`ollama pull ${model}\`; ` +
      'if the pull is refused, update Ollama first.'
    return seat
  }
  seat.ok = true
  seat.detail = up.started ? 'model present (started `ollama serve`)' : 'model present'
  return seat
}

/** The ElevenLabs seat of the game studio: voices and music. Both checks are free. */
async function checkEleven(cfg, cwd, live) {
  const seat = { ok: false, via: 'ElevenLabs API', model: cfg.elevenlabs.ttsModel, detail: '' }
  const found = findKey(cfg, cwd)
  if (!found) {
    seat.detail = 'No API key. Set ELEVENLABS_API_KEY, or name a key file as elevenlabs.keyFile in factory.config.json. Needed only for the voices and the music of a game.'
    return seat
  }
  if (!live) {
    seat.ok = true
    seat.detail = `key found in ${found.source} (not checked with the server)`
    return seat
  }
  const a = await account(cfg, found.key)
  if (!a.ok) {
    seat.detail = a.error
    return seat
  }
  // Can this key list voices? If not, casting needs the voices from the settings.
  const probe = await call(cfg, found.key, 'GET', '/v2/voices?page_size=1', { timeoutMs: 20000 })
  seat.canListVoices = probe.ok
  const library = (cfg.elevenlabs.voiceLibrary || []).length
  const casting = probe.ok || !probe.scoped
    ? ''
    : library
      ? `. It may not list voices, so characters are cast from the ${library} voices in elevenlabs.voiceLibrary.`
      : '. It may not list voices and elevenlabs.voiceLibrary is empty: voice tasks will fail until the key gets the "Voices: read" permission or the library is filled.'
  seat.ok = true
  seat.charactersLeft = a.left
  seat.detail = (a.unknown
    ? `key from ${found.source}; it is a restricted key that may not read the account, so the remaining quota is unknown`
    : `key from ${found.source}; ${a.left} characters left on the ${a.tier} plan`) + casting
  return seat
}

function check3d(cfg, cwd) {
  const name = cfg.threeD.skillName
  // In the project, in the user folder, or next to wherever the factory itself is installed.
  const places = [path.join(cwd, '.claude', 'skills', name), path.join(userHome(), '.claude', 'skills', name), path.join(HOME, '..', 'skills', name)]
  const skillPath = places.find(p => fs.existsSync(path.join(p, 'SKILL.md'))) || null
  return { blender: findBlender(cfg), skillName: name, skillInstalled: Boolean(skillPath), skillPath }
}

function isGitRepo(cwd) {
  let dir = cwd
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return true
    const parent = path.dirname(dir)
    if (parent === dir) return false
    dir = parent
  }
}

/**
 * A folder that is not a repository but holds several is a workspace, not a
 * project. A run there would scan, plan across and let models edit all of them.
 */
function nestedRepos(cwd) {
  if (isGitRepo(cwd)) return []
  try {
    return fs
      .readdirSync(cwd, { withFileTypes: true })
      .filter(e => e.isDirectory() && fs.existsSync(path.join(cwd, e.name, '.git')))
      .map(e => e.name)
  } catch {
    return []
  }
}

await runBridge('preflight', async () => {
  const { flags } = parseArgs(process.argv.slice(2))
  const cwd = path.resolve(typeof flags.cwd === 'string' ? flags.cwd : process.cwd())
  const cfg = loadConfig()

  const repos = nestedRepos(cwd)
  const workspace = repos.length >= 3 ? { projects: repos.length, examples: repos.slice(0, 3) } : null

  const live = !flags['no-live']
  const [gemini, codex, qwen, elevenlabs] = await Promise.all([checkGemini(cfg, cwd, live), checkCodex(cfg, cwd, live), checkQwen(cfg), checkEleven(cfg, cwd, live)])

  let runDir = null
  let runId = null
  // No run folder in a workspace: the workflow stops there unless it is told to go on.
  if (!flags['no-run'] && (!workspace || flags['allow-workspace'])) {
    const factory = ensureFactoryDir(cwd)
    fs.mkdirSync(path.join(factory, 'runs'), { recursive: true })
    runId = stamp()
    runDir = path.join(factory, 'runs', runId)
    for (let n = 2; fs.existsSync(runDir); n++) runDir = path.join(factory, 'runs', `${runId}-${n}`)
    runId = path.basename(runDir)
    for (const sub of ['digests', 'plans', 'reviews', 'signoff', 'prompts', 'feedback', 'receipts', 'assets']) {
      fs.mkdirSync(path.join(runDir, sub), { recursive: true })
    }
  }

  finish({
    ok: true,
    home: HOME.split(path.sep).join('/'),
    cwd: cwd.split(path.sep).join('/'),
    runId,
    runDir: runDir ? `.factory/runs/${runId}` : null,
    git: isGitRepo(cwd),
    workspace,
    seats: { gemini, codex, qwen, elevenlabs },
    threeD: check3d(cfg, cwd),
    bigFiles: cfg.bigFiles,
  })
})
