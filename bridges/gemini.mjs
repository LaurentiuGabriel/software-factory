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
// The first five tasks are the same for every outside planner and live in
// seat.mjs. This file holds the round trip through `agy`, and the story tasks,
// which only Gemini Neon has.

import fs from 'node:fs'
import path from 'node:path'
import {
  resolveCommand, runProcess, loadPlan, safeId, renderTemplate, rel,
  writeFileEnsured, assertInside, tail, isMain, BridgeError, runBridge, finish,
} from './lib.mjs'
import { context, shared, outsideSeat } from './seat.mjs'

// The tests of the bridges import these from here.
export { trimPreamble, parseVerdict, extractScript } from './seat.mjs'

const SEAT = 'gemini'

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

const neon = outsideSeat({ seat: SEAT, name: 'Gemini Neon', via: 'Antigravity CLI', model: c => c.cfg.gemini.model, ask })
const { receipt, document } = neon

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

const TASKS = { ...neon.tasks, story, storyreview, textfix }

// Only run when executed, so the tests can import the pure helpers above.
if (isMain(import.meta.url)) {
  await runBridge(SEAT, async () => {
    const c = context()
    if (!TASKS[c.task]) throw new BridgeError(`unknown task "${c.task}". Use one of: ${Object.keys(TASKS).join(', ')}`)
    await TASKS[c.task](c)
  })
}
