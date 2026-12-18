// What an outside planner does for the factory, whichever model it is: write a
// plan, review the other plans, sign the final plan off, model a 3D asset and
// review one. The Gemini Neon bridge and the GPT Astra bridge are both built on
// this file. Each brings its own `ask`: one headless round trip through its CLI.
//
// The task text never goes on the command line. The seat writes the full
// prompt to the blackboard and its CLI gets one fixed sentence that points at
// it. The reply is checked, saved where the workflow expects it, and reported
// as a single JSON receipt.

import fs from 'node:fs'
import path from 'node:path'
import {
  loadConfig, parseArgs, runProcess, resolveRunDir, loadPlan, safeId, renderTemplate, rel,
  writeFileEnsured, saveReceipt, findBlender, snapshot, changedFiles, tail, BridgeError, finish,
} from './lib.mjs'

const MAX_3D_REPAIRS = 2
const BLENDER_TIMEOUT_MS = 10 * 60 * 1000

export function context() {
  const { flags, rest } = parseArgs(process.argv.slice(2))
  const cwd = path.resolve(typeof flags.cwd === 'string' ? flags.cwd : process.cwd())
  const cfg = loadConfig()
  const runDir = resolveRunDir(cwd, flags.run)
  return { task: rest[0], flags, cwd, cfg, runDir }
}

/** The planners all follow the same written instructions; an outside seat gets them inlined. */
export function shared(name) {
  return fs.readFileSync(new URL(`./prompts/${name}.md`, import.meta.url), 'utf8').trim()
}

function listMd(dir, except = []) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter(f => f.endsWith('.md') && !except.includes(f)).sort()
}

function bullets(c, files) {
  return files.length ? files.map(f => `- ${rel(c.cwd, f)}`).join('\n') : '- (none)'
}

/**
 * A CLI can join the text of every step into the response, so a document can
 * start with a status line such as "Waiting for workspace inspection results."
 * Drop a short lead-in before the first Markdown heading.
 */
export function trimPreamble(text) {
  const m = /^#{1,3} \S/m.exec(text)
  return m && m.index > 0 && m.index <= 400 ? text.slice(m.index) : text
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

/**
 * Planning is read-only. Not every CLI can enforce that, so look: if a project
 * file changed while the seat planned, the call fails and names the files.
 * (Not used for 3D work, where developers edit the project meanwhile.)
 */
const READ_ONLY = new Set(['plan', 'review', 'signoff'])

/**
 * The tasks of one outside seat.
 *
 *   seat   the key of the seat: the name of its files on the blackboard ("gemini", "codex")
 *   name   what the other models call it ("Gemini Neon", "GPT Astra")
 *   via    the CLI it is reached through
 *   model  c => the model slug, for the receipt
 *   ask    (c, promptName, promptText, { images }) => { ok, response, detail, durationMs }
 *   sees   true if `ask` can hand an image to the model
 */
export function outsideSeat({ seat, name, via, model, ask, sees = false }) {
  function receipt(c, task, extra) {
    const r = { seat, task, via, model: model(c), ...extra }
    saveReceipt(c.runDir, `${seat}-${task}${extra.taskId ? '-' + extra.taskId : ''}`, r)
    return r
  }

  /** For a game, the planners also get the guide to the game studio. */
  const studio = c => (c.flags.game ? '\n\n' + shared('game-studio') : '')

  async function document(c, task, promptText, outFile, minChars, extra) {
    const before = READ_ONLY.has(task) ? snapshot(c.cwd) : null
    const a = await ask(c, task, promptText, extra)
    if (before) {
      const changed = changedFiles(c.cwd, before, snapshot(c.cwd))
      if (changed.length) {
        a.ok = false
        a.changed = changed
        a.detail = `${name} changed project files during a read-only call: ${changed.slice(0, 10).join(', ')}. Check them and undo what is wrong.`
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
    const out = path.join(c.runDir, 'plans', `${seat}.md`)
    const a = await document(
      c, 'plan',
      renderTemplate('seat-plan', { who: name, brief: rel(c.cwd, path.join(c.runDir, 'brief.md')), digests: bullets(c, digests), instructions: shared('planning') + studio(c) }),
      out, 400,
    )
    finish(receipt(c, 'plan', { ok: a.ok, path: a.ok ? rel(c.cwd, out) : null, chars: a.response.length, detail: a.detail, changed: a.changed || [], durationMs: a.durationMs }))
  }

  async function review(c) {
    const others = listMd(path.join(c.runDir, 'plans'), [`${seat}.md`]).map(f => path.join(c.runDir, 'plans', f))
    if (!others.length) throw new BridgeError('there are no other plans to review yet')
    const out = path.join(c.runDir, 'reviews', `${seat}.md`)
    const a = await document(
      c, 'review',
      renderTemplate('seat-review', { who: name, brief: rel(c.cwd, path.join(c.runDir, 'brief.md')), plans: bullets(c, others), instructions: shared('reviewing') + studio(c) }),
      out, 200,
    )
    finish(receipt(c, 'review', { ok: a.ok, path: a.ok ? rel(c.cwd, out) : null, chars: a.response.length, detail: a.detail, changed: a.changed || [], durationMs: a.durationMs }))
  }

  async function signoff(c) {
    const planFile = path.join(c.runDir, 'PLAN.md')
    if (!fs.existsSync(planFile)) throw new BridgeError('PLAN.md does not exist yet')
    const out = path.join(c.runDir, 'signoff', `${seat}.md`)
    const a = await document(
      c, 'signoff',
      renderTemplate('seat-signoff', { who: name, brief: rel(c.cwd, path.join(c.runDir, 'brief.md')), plan: rel(c.cwd, planFile) }) + studio(c),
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

  async function model3d(c) {
    const { id, task, name: asset } = task3d(c)
    const dir = path.join(c.runDir, 'assets', id, seat)
    fs.mkdirSync(dir, { recursive: true })
    const script = path.join(dir, 'build.py')
    const blender = findBlender(c.cfg)
    const contract = shared('blender-contract')
    const base = { who: name, contract, name: asset, title: task.title, brief: task.assetBrief || task.description }

    let attempts = 0
    let lastError = ''
    let durationMs = 0
    let result = null
    for (;;) {
      attempts++
      const prompt = attempts === 1
        ? renderTemplate('seat-model3d', base)
        : renderTemplate('seat-model3d-repair', { ...base, script: rel(c.cwd, script), error: lastError })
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
        const b = await runBlender(blender, script, dir, asset)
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
    const { id, task, name: asset } = task3d(c)
    const script = path.join(c.runDir, 'assets', id, 'fable', 'build.py')
    if (!fs.existsSync(script)) throw new BridgeError(`there is no Fable script to review for task ${id}`)
    // A seat that can see gets the render of the script as well: a wrong shape shows there first.
    const preview = path.join(c.runDir, 'assets', id, 'fable', 'preview.png')
    const images = sees && fs.existsSync(preview) && fs.statSync(preview).size > 0 ? [preview] : []
    const out = path.join(c.runDir, 'reviews', `3d-${id}-${seat}.md`)
    const a = await document(
      c, `review3d-${id}`,
      renderTemplate('seat-review3d', {
        who: name,
        name: asset,
        title: task.title,
        brief: task.assetBrief || task.description,
        script: rel(c.cwd, script),
        render: images.length
          ? '- A render of what the script builds is attached as an image. Judge the shape from the render, and find the cause in the script.'
          : '- There is no render to look at: judge from the script alone.',
      }),
      out, 100, { images },
    )
    finish(receipt(c, 'review3d', { ok: a.ok, taskId: id, sawRender: images.length > 0, path: a.ok ? rel(c.cwd, out) : null, detail: a.detail, durationMs: a.durationMs }))
  }

  return { receipt, document, tasks: { plan, review, signoff, model3d, review3d } }
}
