#!/usr/bin/env node
// The GPT Astra seat, through the Codex CLI (`codex exec`).
//
//   node codex.mjs plan     --run <run dir>
//   node codex.mjs review   --run <run dir>
//   node codex.mjs signoff  --run <run dir>
//   node codex.mjs model3d  --run <run dir> --task-id <id>
//   node codex.mjs review3d --run <run dir> --task-id <id>
//
// The tasks are those of every outside planner and live in seat.mjs. This file
// holds the round trip through `codex exec`.
//
// Every call runs in the read-only sandbox of the CLI: the model can read and
// search the project, and cannot change it. Its reply is the deliverable. For
// a 3D model the bridge saves the script from the reply and runs Blender
// itself, so the model needs no write access there either.

import fs from 'node:fs'
import path from 'node:path'
import { resolveCommand, runProcess, rel, writeFileEnsured, tail, isMain, BridgeError, runBridge } from './lib.mjs'
import { context, outsideSeat } from './seat.mjs'

const SEAT = 'codex'
// The effort goes on the command line, so it must be one plain word.
const EFFORT = /^[a-z]{1,20}$/

/** The last line the CLI marked as an error, or the end of what it printed. */
function problem(stderr) {
  const errors = String(stderr || '').split(/\r?\n/).filter(l => /^ERROR:/.test(l.trim()))
  return errors.length ? errors[errors.length - 1].trim().replace(/^ERROR:\s*/, '') : tail(stderr, 300)
}

/**
 * One headless round trip through `codex exec`. The CLI writes the last
 * message of the model to `replyFile`; that file is the reply.
 * Returns { ok, response, detail, timedOut, durationMs }.
 */
export async function runCodex(cfg, cwd, message, { replyFile, images = [], timeoutMs }) {
  const fail = (detail, extra = {}) => ({ ok: false, response: '', detail, timedOut: false, durationMs: 0, ...extra })
  const cmd = resolveCommand(cfg.codex.command)
  if (!cmd) return fail('Codex CLI (`codex`) is not on PATH')
  const effort = cfg.codex.effort
  if (effort && !EFFORT.test(String(effort))) return fail(`codex.effort in factory.config.json must be one word such as "high" (got ${JSON.stringify(effort)})`)
  fs.rmSync(replyFile, { force: true })
  const res = await runProcess(
    cmd,
    [
      'exec',
      '-m', cfg.codex.model,
      ...(effort ? ['-c', `model_reasoning_effort=${effort}`] : []),
      '-s', 'read-only',
      '--skip-git-repo-check',
      // No session is kept: a run of the factory leaves nothing in the user's Codex history.
      '--ephemeral',
      '--color', 'never',
      '-o', replyFile,
      ...images.flatMap(f => ['-i', f]),
      '--', message,
    ],
    { cwd, timeoutMs },
  )
  const durationMs = res.durationMs
  if (res.spawnError) return fail(`could not start codex: ${tail(res.stderr, 300)}`, { durationMs })
  if (res.timedOut) return fail('codex did not finish within its time limit and was stopped', { timedOut: true, durationMs })
  if (res.code !== 0) return fail(`codex exited ${res.code}: ${problem(res.stderr)}`, { durationMs })
  let response = ''
  try {
    response = fs.readFileSync(replyFile, 'utf8').trim()
  } catch {
    /* no reply was written */
  }
  if (!response) return fail(`codex returned an empty reply. ${problem(res.stderr)}`.trim(), { durationMs })
  return { ok: true, response, detail: '', timedOut: false, durationMs }
}

async function ask(c, promptName, promptText, { images = [] } = {}) {
  const promptFile = writeFileEnsured(path.join(c.runDir, 'prompts', `codex-${promptName}.md`), promptText)
  const message =
    `Read the file ${rel(c.cwd, promptFile)} and follow the instructions in it exactly. ` +
    'This run is read-only: read and search the project as far as you need, and do not create, change or delete any file. ' +
    (images.length ? 'The attached image belongs to those instructions. ' : '') +
    'Your reply is the deliverable: reply with it and nothing else.'
  const minutes = Number(c.cfg.codex.timeoutMinutes) || 20
  const a = await runCodex(c.cfg, c.cwd, message, {
    replyFile: path.join(c.runDir, 'prompts', `codex-${promptName}.reply.md`),
    images,
    timeoutMs: minutes * 60 * 1000,
  })
  if (a.timedOut) a.detail = `codex did not finish within its time limit (${minutes} minutes) and was stopped`
  return a
}

const astra = outsideSeat({ seat: SEAT, name: 'GPT Astra', via: 'Codex CLI', model: c => c.cfg.codex.model, ask, sees: true })
const TASKS = astra.tasks

// Only run when executed, so that preflight can import runCodex.
if (isMain(import.meta.url)) {
  await runBridge(SEAT, async () => {
    const c = context()
    if (!TASKS[c.task]) throw new BridgeError(`unknown task "${c.task}". Use one of: ${Object.keys(TASKS).join(', ')}`)
    await TASKS[c.task](c)
  })
}
