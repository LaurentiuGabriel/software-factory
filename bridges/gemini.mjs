#!/usr/bin/env node
// The Gemini Neon seat, through the Antigravity CLI (`agy`).
//
//   node gemini.mjs plan     --run <run dir>
//   node gemini.mjs review   --run <run dir>
//   node gemini.mjs signoff  --run <run dir>
//   node gemini.mjs model3d  --run <run dir> --task-id <id>
//   node gemini.mjs review3d --run <run dir> --task-id <id>
//   node gemini.mjs story       --run <run dir> --task-id <id>      (writes the files of a story task)
//   node gemini.mjs storyreview --run <run dir> --task-id <id>      (reviews the files Fable wrote)
//   node gemini.mjs textfix     --run <run dir> --tasks <id,id> --report <lint report>
//
// The task text never goes on the command line. The bridge writes the full
// prompt to the blackboard and hands `agy` one fixed sentence that points at
// it. It then checks the reply, saves it where the workflow expects it and
// prints a single JSON receipt.

import fs from 'node:fs'
import path from 'node:path'
import {
  loadConfig, parseArgs, resolveCommand, runProcess, resolveRunDir, loadPlan, safeId, renderTemplate, rel,
  writeFileEnsured, saveReceipt, findBlender, snapshot, changedFiles, assertInside, tail, isMain, BridgeError, runBridge, finish,
} from './lib.mjs'

const SEAT = 'gemini'
const MAX_3D_REPAIRS = 2
const BLENDER_TIMEOUT_MS = 10 * 60 * 1000

function ctx() {
  const { flags, rest } = parseArgs(process.argv.slice(2))
  const cwd = path.resolve(typeof flags.cwd === 'string' ? flags.cwd : process.cwd())
  const cfg = loadConfig()
  const runDir = resolveRunDir(cwd, flags.run)
  return { task: rest[0], flags, cwd, cfg, runDir }
}

/** One headless round trip. Returns { ok, response, detail, durationMs }. */
async function ask(c, promptName, promptText) {
  const cmd = resolveCommand(c.cfg.gemini.command)
  if (!cmd) return { ok: false, response: '', detail: 'Antigravity CLI (`agy`) is not on PATH', durationMs: 0 }
  const promptFile = writeFileEnsured(path.join(c.runDir, 'prompts', `gemini-${promptName}.md`), promptText)
  // In print mode agy cannot ask for permission. One refused shell command ends
  // the run with exit code 0 and no output at all, so the model is told to stay
  // with its file tools. Reading the project is all these tasks need.
  const message =
    `Read the file ${rel(c.cwd, promptFile)} and follow the instructions in it exactly. ` +
    'Shell commands are not available in this run: use only your tools for reading and searching files, and never the terminal. ' +
    'Your reply is the deliverable: reply with it and nothing else.'
  const minutes = Number(c.cfg.gemini.timeoutMinutes) || 20
  const res = await runProcess(
    cmd,
    ['-p', message, '--model', c.cfg.gemini.model, '--output-format', 'json', '--print-timeout', `${minutes}m`],
    // agy has its own limit (--print-timeout). The outer limit is the backstop for a run that hangs.
    { cwd: c.cwd, timeoutMs: minutes * 60 * 1000 + (Number(c.cfg.gemini.graceSeconds) || 60) * 1000 },
  )
  if (res.spawnError) return { ok: false, response: '', detail: `could not start agy: ${tail(res.stderr, 300)}`, durationMs: res.durationMs }
  if (res.timedOut) {
    return { ok: false, response: '', detail: `agy did not finish within its time limit (${minutes} minutes) and was stopped`, durationMs: res.durationMs }
  }
  // Exit code 0 is not proof of an answer: a run whose actions were refused
  // also exits 0. Trust only a non-empty response.
  let response = ''
  let envelopeError = ''
  try {
    const env = JSON.parse(res.stdout)
    response = typeof env.response === 'string' ? env.response : ''
    if (env.error) envelopeError = typeof env.error === 'string' ? env.error : JSON.stringify(env.error)
    else if (typeof env.status === 'string' && /error|fail/i.test(env.status)) envelopeError = `status ${env.status}`
  } catch {
    response = res.stdout // an older CLI that ignored --output-format
  }
  response = response.trim()
  if (!response && /auto-denied|permission/i.test(res.stderr)) {
    return { ok: false, response, detail: 'agy stopped because the model asked for a tool that print mode cannot approve (a shell command). ' + tail(res.stderr, 200), durationMs: res.durationMs }
  }
  if (envelopeError) return { ok: false, response, detail: `agy reported: ${tail(envelopeError, 300)}`, durationMs: res.durationMs }
  if (res.code !== 0) return { ok: false, response, detail: `agy exited ${res.code}: ${tail(res.stderr, 300)}`, durationMs: res.durationMs }
  if (!response) return { ok: false, response, detail: `agy returned an empty response. ${tail(res.stderr, 300)}`.trim(), durationMs: res.durationMs }
  return { ok: true, response, detail: '', durationMs: res.durationMs }
}

function receipt(c, task, extra) {
  const r = { seat: SEAT, task, via: 'Antigravity CLI', model: c.cfg.gemini.model, ...extra }
  saveReceipt(c.runDir, `gemini-${task}${extra.taskId ? '-' + extra.taskId : ''}`, r)
  return r
}

/** The planners all follow the same written instructions; Gemini gets them inlined. */
function shared(name) {
  return fs.readFileSync(new URL(`./prompts/${name}.md`, import.meta.url), 'utf8').trim()
}

/** For a game, the planners also get the guide to the game studio. */
function studio(c) {
  return c.flags.game ? '\n\n' + shared('game-studio') : ''
}

function listMd(dir, except = []) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter(f => f.endsWith('.md') && !except.includes(f)).sort()
}

function bullets(c, files) {
  return files.length ? files.map(f => `- ${rel(c.cwd, f)}`).join('\n') : '- (none)'
}

/**
 * agy joins the text of every step into the response, so a document can start
 * with a status line such as "Waiting for workspace inspection results."
 * Drop a short lead-in before the first Markdown heading.
 */
export function trimPreamble(text) {
  const m = /^#{1,3} \S/m.exec(text)
  return m && m.index > 0 && m.index <= 400 ? text.slice(m.index) : text
}

/**
 * Planning is read-only, but print mode has nothing that enforces it. So look:
 * if a project file changed while Gemini planned, the call fails and names the
 * files. (Not used for 3D work, where developers edit the project meanwhile.)
 */
const READ_ONLY = new Set(['plan', 'review', 'signoff'])

async function document(c, task, promptText, outFile, minChars) {
  const before = READ_ONLY.has(task) ? snapshot(c.cwd) : null
  const a = await ask(c, task, promptText)
  if (before) {
    const changed = changedFiles(c.cwd, before, snapshot(c.cwd))
    if (changed.length) {
      a.ok = false
      a.changed = changed
      a.detail = `Gemini changed project files during a read-only call: ${changed.slice(0, 10).join(', ')}. Check them and undo what is wrong.`
    }
  }
  if (task !== 'signoff') a.response = trimPreamble(a.response)
  if (a.ok && a.response.length < minChars) {
    a.ok = false
    a.detail = `reply was only ${a.response.length} characters; expected a full document`
  }
  if (a.ok) writeFileEnsured(outFile, a.response + '\n')
  return a
}

async function plan(c) {
  const digests = listMd(path.join(c.runDir, 'digests')).map(f => path.join(c.runDir, 'digests', f))
  const out = path.join(c.runDir, 'plans', 'gemini.md')
  const a = await document(
    c, 'plan',
    renderTemplate('gemini-plan', { brief: rel(c.cwd, path.join(c.runDir, 'brief.md')), digests: bullets(c, digests), instructions: shared('planning') + studio(c) }),
    out, 400,
  )
  finish(receipt(c, 'plan', { ok: a.ok, path: a.ok ? rel(c.cwd, out) : null, chars: a.response.length, detail: a.detail, changed: a.changed || [], durationMs: a.durationMs }))
}

async function review(c) {
  const others = listMd(path.join(c.runDir, 'plans'), ['gemini.md']).map(f => path.join(c.runDir, 'plans', f))
  if (!others.length) throw new BridgeError('there are no other plans to review yet')
  const out = path.join(c.runDir, 'reviews', 'gemini.md')
  const a = await document(
    c, 'review',
    renderTemplate('gemini-review', { brief: rel(c.cwd, path.join(c.runDir, 'brief.md')), plans: bullets(c, others), instructions: shared('reviewing') + studio(c) }),
    out, 200,
  )
  finish(receipt(c, 'review', { ok: a.ok, path: a.ok ? rel(c.cwd, out) : null, chars: a.response.length, detail: a.detail, changed: a.changed || [], durationMs: a.durationMs }))
}

export function parseVerdict(raw) {
  // Models decorate: "**VERDICT: BLOCK**", "- `BLOCKING` **the problem**". Read through the Markdown.
  const text = raw.replace(/[*`_]/g, '')
  const m = /^[\s>#-]*VERDICT\s*:\s*(APPROVE|BLOCK)\b/im.exec(text)
  const blocking = [...text.matchAll(/^\s*(?:[-•]|\d+[.)])?\s*BLOCKING\b\s*[:—–-]?\s*(.+)$/gm)]
    .map(x => x[1].trim())
    .filter(b => !/^(none|nothing|n\/a|no (blocking )?(issues|problems))\b/i.test(b))
  if (!m) return { verdict: null, blocking }
  // "BLOCK" with nothing named is not actionable; "APPROVE" with blockers is a block.
  const verdict = blocking.length ? 'BLOCK' : m[1].toUpperCase() === 'BLOCK' ? null : 'APPROVE'
  return { verdict, blocking }
}

async function signoff(c) {
  const planFile = path.join(c.runDir, 'PLAN.md')
  if (!fs.existsSync(planFile)) throw new BridgeError('PLAN.md does not exist yet')
  const out = path.join(c.runDir, 'signoff', 'gemini.md')
  const a = await document(
    c, 'signoff',
    renderTemplate('gemini-signoff', { brief: rel(c.cwd, path.join(c.runDir, 'brief.md')), plan: rel(c.cwd, planFile) }) + studio(c),
    out, 10,
  )
  const v = a.ok ? parseVerdict(a.response) : { verdict: null, blocking: [] }
  const ok = a.ok && v.verdict !== null
  finish(receipt(c, 'signoff', {
    ok,
    verdict: v.verdict,
    blocking: v.blocking,
    path: a.ok ? rel(c.cwd, out) : null,
    detail: a.ok && !ok ? 'the reply did not contain a usable VERDICT line' : a.detail,
    durationMs: a.durationMs,
  }))
}

function task3d(c) {
  const id = safeId(c.flags['task-id'], '--task-id')
  const task = (loadPlan(c.runDir).tasks || []).find(t => t.id === id)
  if (!task) throw new BridgeError(`plan.json has no task ${id}`)
  if (task.kind !== '3d') throw new BridgeError(`task ${id} is not a 3D task`)
  return { id, task, name: safeId(task.assetName, 'assetName') }
}

/** The longest fenced block, or the whole reply if it is plainly a bare script. */
export function extractScript(text) {
  const blocks = [...text.matchAll(/```[A-Za-z0-9_+-]*[ \t]*\r?\n([\s\S]*?)```/g)].map(m => m[1])
  if (blocks.length) return blocks.sort((a, b) => b.length - a.length)[0].trim() + '\n'
  return /^\s*(import|from)\s+\w/m.test(text) && text.includes('bpy') ? text.trim() + '\n' : null
}

async function runBlender(blender, script, outDir, name) {
  const res = await runProcess(
    { file: blender, prefix: [] },
    ['--background', '--python-exit-code', '1', '--python', script, '--', '--out', outDir, '--name', name],
    { cwd: outDir, timeoutMs: BLENDER_TIMEOUT_MS },
  )
  const glb = path.join(outDir, `${name}.glb`)
  const hasGlb = fs.existsSync(glb) && fs.statSync(glb).size > 0
  const ok = !res.timedOut && res.code === 0 && hasGlb
  const log = tail(`${res.stdout}\n${res.stderr}`, 2500)
  const why = res.timedOut ? 'Blender timed out' : res.code !== 0 ? `Blender exited ${res.code}` : hasGlb ? '' : `the script did not write ${name}.glb`
  return { ok, why, log, glb, preview: path.join(outDir, 'preview.png') }
}

async function model3d(c) {
  const { id, task, name } = task3d(c)
  const dir = path.join(c.runDir, 'assets', id, SEAT)
  fs.mkdirSync(dir, { recursive: true })
  const script = path.join(dir, 'build.py')
  const blender = findBlender(c.cfg)
  const contract = shared('blender-contract')
  const base = { contract, name, title: task.title, brief: task.assetBrief || task.description }

  let attempts = 0
  let lastError = ''
  let durationMs = 0
  let result = null
  for (;;) {
    attempts++
    const prompt = attempts === 1
      ? renderTemplate('gemini-model3d', base)
      : renderTemplate('gemini-model3d-repair', { ...base, script: rel(c.cwd, script), error: lastError })
    const a = await ask(c, `model3d-${id}-${attempts}`, prompt)
    durationMs += a.durationMs
    if (!a.ok) {
      finish(receipt(c, 'model3d', { ok: false, taskId: id, attempts, detail: a.detail, durationMs }))
    }
    const code = extractScript(a.response)
    if (!code) {
      lastError = 'The reply did not contain a Python script in a fenced code block.'
    } else {
      fs.writeFileSync(script, code)
      if (!blender) {
        result = { ok: true, rendered: false, detail: 'script written but not run: Blender was not found' }
        break
      }
      const b = await runBlender(blender, script, dir, name)
      if (b.ok) {
        result = { ok: true, rendered: true, glb: rel(c.cwd, b.glb), preview: fs.existsSync(b.preview) ? rel(c.cwd, b.preview) : null, detail: '' }
        break
      }
      lastError = `${b.why}\n\n${b.log}`
    }
    if (attempts > MAX_3D_REPAIRS) {
      result = { ok: false, rendered: false, detail: `no working script after ${attempts} attempts. Last problem: ${tail(lastError, 400)}` }
      break
    }
  }
  finish(receipt(c, 'model3d', {
    taskId: id, attempts, durationMs,
    script: fs.existsSync(script) ? rel(c.cwd, script) : null,
    dir: rel(c.cwd, dir),
    ...result,
  }))
}

async function review3d(c) {
  const { id, task, name } = task3d(c)
  const script = path.join(c.runDir, 'assets', id, 'fable', 'build.py')
  if (!fs.existsSync(script)) throw new BridgeError(`there is no Fable script to review for task ${id}`)
  const out = path.join(c.runDir, 'reviews', `3d-${id}-gemini.md`)
  const a = await document(
    c, `review3d-${id}`,
    renderTemplate('gemini-review3d', { name, title: task.title, brief: task.assetBrief || task.description, script: rel(c.cwd, script) }),
    out, 100,
  )
  finish(receipt(c, 'review3d', { ok: a.ok, taskId: id, path: a.ok ? rel(c.cwd, out) : null, detail: a.detail, durationMs: a.durationMs }))
}

// ---------------------------------------------------------------------------
// The game studio: story and game text

const norm = p => String(p).replace(/\\/g, '/').replace(/^\.\//, '')

/**
 * Take the files out of a reply that uses "=== FILE: path ===" blocks. Only
 * paths in `allowed` are accepted: the model chooses the content, never the place.
 */
export function parseFiles(reply, allowed) {
  const want = new Map(allowed.map(f => [norm(f).toLowerCase(), norm(f)]))
  const files = []
  const refused = []
  for (const m of reply.matchAll(/^=== FILE: (.+?) ===[ \t]*\r?\n([\s\S]*?)\r?\n=== END FILE ===[ \t]*$/gm)) {
    const asked = norm(m[1].trim())
    const real = want.get(asked.toLowerCase())
    if (!real) refused.push(asked)
    else files.push({ path: real, content: m[2].replace(/\r\n/g, '\n') + '\n' })
  }
  return { files, refused }
}

function list(items) {
  return items && items.length ? items.map(x => `- ${x}`).join('\n') : '- (none)'
}

function storyTask(c) {
  const id = safeId(c.flags['task-id'], '--task-id')
  const task = (loadPlan(c.runDir).tasks || []).find(t => t.id === id)
  if (!task) throw new BridgeError(`plan.json has no task ${id}`)
  if (task.kind !== 'story') throw new BridgeError(`task ${id} is not a story task`)
  return { id, task }
}

/** Save the files of a reply. A JSON file that does not parse is refused: the game would not load it. */
function saveFiles(c, reply, allowed) {
  const { files, refused } = parseFiles(reply, allowed)
  const written = []
  const broken = []
  for (const f of files) {
    if (f.path.toLowerCase().endsWith('.json')) {
      try {
        JSON.parse(f.content)
      } catch (e) {
        broken.push(`${f.path}: ${e.message}`)
        continue
      }
    }
    writeFileEnsured(assertInside(c.cwd, path.resolve(c.cwd, f.path), 'file of the task'), f.content)
    written.push(f.path)
  }
  return { written, refused, broken }
}

const storyVars = (c, task) => ({
  id: task.id,
  title: task.title,
  description: task.description,
  acceptance: list(task.acceptance),
  files: list(task.files),
  brief: rel(c.cwd, path.join(c.runDir, 'brief.md')),
  plan: rel(c.cwd, path.join(c.runDir, 'PLAN.md')),
  guide: shared('game-writing'),
})

async function story(c) {
  const { id, task } = storyTask(c)
  const a = await ask(c, `story-${id}`, renderTemplate('gemini-story', { ...storyVars(c, task), textFiles: list(task.textFiles), voiceScript: shared('voice-script') }))
  if (!a.ok) finish(receipt(c, 'story', { ok: false, taskId: id, detail: a.detail, durationMs: a.durationMs }))
  const saved = saveFiles(c, a.response, task.files || [])
  const missing = (task.files || []).map(norm).filter(f => !saved.written.includes(f))
  const ok = saved.written.length > 0 && !missing.length && !saved.broken.length
  finish(receipt(c, 'story', {
    ok,
    taskId: id,
    filesWritten: saved.written,
    missing,
    refused: saved.refused,
    detail: ok ? '' : saved.broken.length ? `not valid JSON: ${saved.broken.join('; ')}` : missing.length ? `the reply did not contain: ${missing.join(', ')}` : 'the reply contained no files',
    durationMs: a.durationMs,
  }))
}

async function storyreview(c) {
  const { id, task } = storyTask(c)
  const present = (task.files || []).filter(f => fs.existsSync(path.resolve(c.cwd, f)))
  if (!present.length) throw new BridgeError(`none of the files of task ${id} exist yet`)
  const out = path.join(c.runDir, 'reviews', `story-${id}-gemini.md`)
  const a = await document(c, `storyreview-${id}`, renderTemplate('gemini-story-review', { ...storyVars(c, task), files: list(present) }), out, 100)
  finish(receipt(c, 'storyreview', { ok: a.ok, taskId: id, path: a.ok ? rel(c.cwd, out) : null, detail: a.detail, durationMs: a.durationMs }))
}

async function textfix(c) {
  if (typeof c.flags.tasks !== 'string') throw new BridgeError('--tasks <id,id> is required')
  const ids = c.flags.tasks.split(',').map(id => safeId(id, 'task id'))
  const tasks = loadPlan(c.runDir).tasks || []
  const allowed = [...new Set(ids.flatMap(id => {
    const t = tasks.find(x => x.id === id)
    if (!t) throw new BridgeError(`plan.json has no task ${id}`)
    return t.textFiles || []
  }))]
  if (typeof c.flags.report !== 'string') throw new BridgeError('--report <lint report> is required')
  const report = assertInside(c.runDir, path.resolve(c.cwd, c.flags.report), '--report')
  if (!fs.existsSync(report)) throw new BridgeError('the lint report does not exist')
  const name = `textfix-${ids.join('-').slice(0, 40)}`
  const a = await ask(c, name, renderTemplate('gemini-textfix', { report: rel(c.cwd, report), files: list(allowed), guide: shared('game-writing') }))
  if (!a.ok) finish(receipt(c, 'textfix', { ok: false, detail: a.detail, durationMs: a.durationMs }))
  const saved = saveFiles(c, a.response, allowed)
  const ok = saved.written.length > 0 && !saved.broken.length
  finish(receipt(c, 'textfix', {
    ok,
    filesWritten: saved.written,
    refused: saved.refused,
    detail: ok ? '' : saved.broken.length ? `not valid JSON: ${saved.broken.join('; ')}` : 'the reply contained no corrected file',
    durationMs: a.durationMs,
  }))
}

const TASKS = { plan, review, signoff, model3d, review3d, story, storyreview, textfix }

// Only run when executed, so the tests can import the pure helpers above.
if (isMain(import.meta.url)) {
  await runBridge(SEAT, async () => {
    const c = ctx()
    if (!TASKS[c.task]) throw new BridgeError(`unknown task "${c.task}". Use one of: ${Object.keys(TASKS).join(', ')}`)
    await TASKS[c.task](c)
  })
}
