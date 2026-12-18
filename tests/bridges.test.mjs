// Tests of the bridges: the pure helpers, and each bridge run as a real process
// against the stub CLIs and the fake Ollama of the harness.

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeWorld, runBridgeCli, DEFAULT_PLAN } from './harness.mjs'
import { safeId, safeJob, isInside, resolveRunDir, renderTemplate, checksum, hasTag, resolveCommand, BridgeError } from '../bridges/lib.mjs'
import { parseVerdict, extractScript, trimPreamble } from '../bridges/gemini.mjs'
import { contextAlias, readEvents } from '../bridges/qwen.mjs'

const RUN = '.factory/runs/r1'

async function world(options) {
  const w = await makeWorld(options)
  w.runDir = RUN
  for (const d of ['plans', 'reviews', 'feedback', 'prompts']) fs.mkdirSync(path.join(w.dir, RUN, d), { recursive: true })
  fs.writeFileSync(path.join(w.dir, RUN, 'plan.json'), JSON.stringify(DEFAULT_PLAN))
  fs.writeFileSync(path.join(w.dir, RUN, 'PLAN.md'), '# Plan\n')
  fs.writeFileSync(path.join(w.dir, RUN, 'brief.md'), '# Brief\n')
  return w
}

// ---------------------------------------------------------------------------
// Pure helpers

test('ids from a plan can never become a path or a shell word', () => {
  for (const ok of ['T1', 'F12', 'crate', 'a-b_c']) assert.equal(safeId(ok), ok)
  for (const bad of ['', '../x', 'a/b', 'a b', 'a;b', '$(x)', '-rf', 'a'.repeat(41), 'T1\n', null, 7]) {
    assert.throws(() => safeId(bad), BridgeError, JSON.stringify(bad))
  }
  assert.throws(() => safeJob('x; rm -rf /'), BridgeError)
  assert.equal(safeJob('20261211-214455-gemini-model3d-T12'), '20261211-214455-gemini-model3d-T12')
})

test('path confinement holds against "..", absolute paths and links', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-conf-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-out-'))
  t.after(() => [root, outside].forEach(d => fs.rmSync(d, { recursive: true, force: true })))
  fs.mkdirSync(path.join(root, 'a'))
  assert.equal(isInside(root, path.join(root, 'a', 'b.txt')), true)
  assert.equal(isInside(root, root), true)
  assert.equal(isInside(root, path.join(root, '..', 'x')), false)
  assert.equal(isInside(root, path.join(root, 'a', '..', '..', 'x')), false)
  assert.equal(isInside(root, outside), false)
  assert.equal(isInside(root, root + '-sibling'), false, 'a folder whose name merely starts the same is outside')
  // A link inside the root that points outside it must not smuggle a path out.
  fs.symlinkSync(outside, path.join(root, 'link'), 'junction')
  assert.equal(isInside(root, path.join(root, 'link', 'new-file.txt')), false)
})

test('the run folder must be a real folder under .factory/runs', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-run-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  fs.mkdirSync(path.join(cwd, '.factory', 'runs', 'r1'), { recursive: true })
  assert.equal(resolveRunDir(cwd, '.factory/runs/r1'), path.join(cwd, '.factory', 'runs', 'r1'))
  for (const bad of ['.factory/runs', '.factory/runs/../..', '..', '.', 'src', os.tmpdir(), '.factory/runs/missing', undefined, true]) {
    assert.throws(() => resolveRunDir(cwd, bad), BridgeError, String(bad))
  }
})

test('a template with a missing value fails; values are not expanded twice', () => {
  assert.throws(() => renderTemplate('qwen-implement', { id: 'T1' }), /needs a value for \{\{title\}\}/)
  const text = renderTemplate('seat-model3d-repair', { who: 'Gemini Neon', name: 'crate', title: 't', brief: 'b', script: 's.py', contract: 'C', error: 'KeyError: {{name}}' })
  assert.match(text, /KeyError: \{\{name\}\}/, 'text from a model must be inserted as it is')
  assert.ok(!text.includes('{{error}}'))
})

test('every template renders completely with the values its bridge supplies', () => {
  const dir = new URL('../bridges/prompts/', import.meta.url)
  const all = Object.fromEntries(
    ['who', 'render', 'brief', 'digests', 'instructions', 'plans', 'plan', 'name', 'title', 'contract', 'script', 'error', 'id', 'description', 'files', 'acceptance', 'feedback', 'testCommand', 'textFiles', 'voiceScript', 'guide', 'report'].map(k => [k, `<${k}>`]),
  )
  const templates = fs.readdirSync(dir).filter(f => /^(seat|gemini|qwen)-/.test(f))
  assert.equal(templates.length, 12)
  for (const f of templates) assert.ok(!/\{\{\w+\}\}/.test(renderTemplate(f.replace(/\.md$/, ''), all)), f)
})

test('checksum notices a single changed character', () => {
  const a = JSON.stringify(DEFAULT_PLAN)
  assert.deepEqual(checksum(a), checksum(a))
  assert.notDeepEqual(checksum(a), checksum(a.replace('T1', 'T7')))
  assert.notDeepEqual(checksum('ab'), checksum('ba'))
})

test('the sign-off verdict is read strictly', () => {
  assert.deepEqual(parseVerdict('VERDICT: APPROVE\nfine'), { verdict: 'APPROVE', blocking: [] })
  assert.deepEqual(parseVerdict('Some preamble\n\nverdict: block\n- BLOCKING: no tests\n* BLOCKING: wrong path'), { verdict: 'BLOCK', blocking: ['no tests', 'wrong path'] })
  // "Approve" with a blocker listed is a block. "Block" with nothing named cannot be acted on.
  assert.equal(parseVerdict('VERDICT: APPROVE\n- BLOCKING: but this is broken').verdict, 'BLOCK')
  assert.equal(parseVerdict('VERDICT: BLOCK\nI just do not like it').verdict, null)
  assert.equal(parseVerdict('I approve of this plan.').verdict, null)
  // Real replies come decorated. An objection must not be lost to Markdown.
  assert.deepEqual(
    parseVerdict('**VERDICT: BLOCK**\n\n- `BLOCKING` **Concurrent edits in T1 and T2**: both edit src/math.js\n- **BLOCKING:** no test task'),
    { verdict: 'BLOCK', blocking: ['Concurrent edits in T1 and T2: both edit src/math.js', 'no test task'] },
  )
  assert.deepEqual(parseVerdict('## VERDICT: APPROVE\n\nBlocking issues: none found.\n- BLOCKING: none'), { verdict: 'APPROVE', blocking: [] })
  assert.deepEqual(parseVerdict('VERDICT: BLOCK\n1. BLOCKING — the plan omits F2'), { verdict: 'BLOCK', blocking: ['the plan omits F2'] })
})

test('the Blender script is taken from the reply, whatever surrounds it', () => {
  assert.equal(extractScript('Sure!\n```python\nimport bpy\nx = 1\n```\nDone.'), 'import bpy\nx = 1\n')
  assert.equal(extractScript('```\nshort\n```\n```py\nimport bpy\nlonger = True\n```'), 'import bpy\nlonger = True\n')
  assert.equal(extractScript('import bpy\nbpy.ops.mesh.primitive_cube_add()'), 'import bpy\nbpy.ops.mesh.primitive_cube_add()\n')
  assert.equal(extractScript('I would model a crate with a bevel.'), null)
})

test('a status line before the document is dropped; real content is not', () => {
  assert.equal(trimPreamble('Waiting for workspace inspection results.\n# Plan\n\nText'), '# Plan\n\nText')
  assert.equal(trimPreamble('# Plan\n\nText'), '# Plan\n\nText')
  assert.equal(trimPreamble('No heading at all.'), 'No heading at all.')
  const long = 'x'.repeat(500) + '\n# Late heading\n'
  assert.equal(trimPreamble(long), long, 'a long lead-in is content, not a status line')
})

test('the larger-context model name is derived from the base name', () => {
  assert.equal(contextAlias('qwen3.8:27b', 32768), 'qwen3.8-sf32k:27b')
  assert.equal(contextAlias('qwen3.8', 16384), 'qwen3.8-sf16k:latest')
  assert.equal(contextAlias('registry.local:5000/qwen:q4', 32768), 'registry.local:5000/qwen-sf32k:q4')
  assert.equal(contextAlias('qwen3.8:27b', 0), 'qwen3.8:27b')
  assert.equal(hasTag(['qwen3.8:latest'], 'qwen3.8'), true)
  assert.equal(hasTag(['qwen3.5:4b'], 'qwen3.8:27b'), false)
})

test('opencode events: the error, the last text and the tokens are found', () => {
  const out = [
    'banner line',
    JSON.stringify({ type: 'step_start' }),
    JSON.stringify({ type: 'text', part: { text: 'first' } }),
    '{broken json',
    JSON.stringify({ type: 'text', part: { text: 'last' } }),
    JSON.stringify({ type: 'step_finish', part: { tokens: { total: 900 } } }),
    JSON.stringify({ type: 'step_finish', part: { tokens: { total: 1500 } } }),
  ].join('\n')
  assert.deepEqual(readEvents(out), { error: '', text: 'last', tokens: 1500 })
  assert.equal(readEvents(JSON.stringify({ type: 'error', error: { name: 'APIError', data: { message: 'context too long' } } })).error, 'context too long')
})

test('a command given as [program, script] resolves; a missing one does not', () => {
  assert.deepEqual(resolveCommand([process.execPath, 'x.mjs']), { file: path.resolve(process.execPath), prefix: ['x.mjs'] })
  assert.equal(resolveCommand('this-command-does-not-exist-anywhere'), null)
  assert.ok(resolveCommand('node'), 'node is on PATH')
})

// ---------------------------------------------------------------------------
// Gemini bridge

test('gemini plan: the reply is saved as the plan and a receipt is written', async t => {
  const w = await world()
  t.after(() => w.close())
  const r = await runBridgeCli(w, 'gemini.mjs', ['plan', '--run', RUN])
  assert.equal(r.code, 0)
  assert.equal(r.json.ok, true)
  assert.deepEqual([r.json.seat, r.json.via, r.json.model, r.json.path], ['gemini', 'Antigravity CLI', 'gemini-4-neon-high', RUN + '/plans/gemini.md'])
  // The stub, like the real CLI, puts a status line before the document. It must not end up in the plan.
  assert.match(fs.readFileSync(w.file('plans/gemini.md'), 'utf8'), /^# Plan by Gemini Neon/)
  // The model is kept away from the shell: one refused command would end the run with nothing.
  assert.match(w.stubCalls()[0].message, /never the terminal/)
  // The full prompt is on the blackboard, with the shared planning instructions inlined.
  const prompt = fs.readFileSync(w.file('prompts/gemini-plan.md'), 'utf8')
  assert.match(prompt, /^You are Gemini Neon, one of the planners/)
  assert.match(prompt, /# How to write your plan/)
  assert.match(prompt, /\.factory\/runs\/r1\/brief\.md/)
  assert.ok(fs.existsSync(w.file('receipts/gemini-plan-1.json')))
})

test('gemini: an empty reply, an error and a refusal are failures even with exit code 0', async t => {
  for (const [mode, re] of [['empty', /empty response/], ['error', /quota exceeded/], ['denied', /asked for a tool that print mode cannot approve/]]) {
    const w = await world({ agyMode: mode })
    t.after(() => w.close())
    const r = await runBridgeCli(w, 'gemini.mjs', ['plan', '--run', RUN])
    assert.equal(r.json.ok, false, mode)
    assert.match(r.json.detail, re)
    assert.ok(!fs.existsSync(w.file('plans/gemini.md')), 'nothing is saved as a plan when the seat failed')
  }
})

test('gemini: a planning call that edits the project fails and names the files', async t => {
  const w = await world({ agyMode: 'meddle' })
  t.after(() => w.close())
  const r = await runBridgeCli(w, 'gemini.mjs', ['plan', '--run', RUN])
  assert.equal(r.json.ok, false)
  assert.deepEqual(r.json.changed, ['src/core.js'])
  assert.match(r.json.detail, /changed project files during a read-only call: src\/core\.js/)
  assert.ok(!fs.existsSync(w.file('plans/gemini.md')))
})

test('gemini: a run that hangs is stopped and reported', async t => {
  const w = await world({ agyMode: 'hang', geminiMinutes: 0.02 })
  t.after(() => w.close())
  const started = Date.now()
  const r = await runBridgeCli(w, 'gemini.mjs', ['plan', '--run', RUN])
  assert.ok(Date.now() - started < 20000, 'the hang must be cut off by the time limit')
  assert.equal(r.json.ok, false)
  assert.match(r.json.detail, /did not finish within its time limit/)
})

test('gemini review needs other plans; sign-off returns the verdict', async t => {
  const w = await world({ agyMode: 'block' })
  t.after(() => w.close())
  const none = await runBridgeCli(w, 'gemini.mjs', ['review', '--run', RUN])
  assert.equal(none.json.ok, false)
  assert.match(none.json.error, /no other plans/)
  fs.writeFileSync(w.file('plans/opus.md'), '# Opus\n')
  const review = await runBridgeCli(w, 'gemini.mjs', ['review', '--run', RUN])
  assert.equal(review.json.ok, true)
  assert.match(fs.readFileSync(w.file('prompts/gemini-review.md'), 'utf8'), /plans\/opus\.md/)
  const sign = await runBridgeCli(w, 'gemini.mjs', ['signoff', '--run', RUN])
  assert.deepEqual([sign.json.ok, sign.json.verdict], [true, 'BLOCK'])
  assert.deepEqual(sign.json.blocking, ['Task T2 has no rollback step. Add one to its description.'])
})

test('gemini model3d: the script is saved; without Blender it is not called rendered', async t => {
  const w = await world()
  t.after(() => w.close())
  const r = await runBridgeCli(w, 'gemini.mjs', ['model3d', '--run', RUN, '--task-id', 'T4'])
  assert.deepEqual([r.json.ok, r.json.rendered, r.json.attempts], [true, false, 1])
  assert.match(r.json.detail, /not run: Blender was not found/)
  assert.match(fs.readFileSync(w.file('assets/T4/gemini/build.py'), 'utf8'), /^import bpy/)
  const prompt = fs.readFileSync(w.file('prompts/gemini-model3d-T4-1.md'), 'utf8')
  assert.match(prompt, /A 1 m wooden crate/)
  assert.match(prompt, /# The Blender script contract/)
})

test('gemini model3d: a reply without a script is retried, then reported', async t => {
  const w = await world({ agyMode: 'bad-script' })
  t.after(() => w.close())
  const r = await runBridgeCli(w, 'gemini.mjs', ['model3d', '--run', RUN, '--task-id', 'T4'])
  assert.deepEqual([r.json.ok, r.json.attempts], [false, 3])
  assert.match(r.json.detail, /no working script after 3 attempts/)
  assert.match(fs.readFileSync(w.file('prompts/gemini-model3d-T4-2.md'), 'utf8'), /did not contain a Python script/)
})

test('gemini: hostile flags are refused before anything runs', async t => {
  const w = await world()
  t.after(() => w.close())
  for (const [argv, re] of [
    [['model3d', '--run', RUN, '--task-id', '../../x'], /--task-id must be/],
    [['model3d', '--run', RUN, '--task-id', 'T1'], /not a 3D task/],
    [['model3d', '--run', RUN, '--task-id', 'T99'], /no task T99/],
    [['plan', '--run', '..'], /--run must be a folder under/],
    [['plan'], /--run <run directory> is required/],
    [['dance', '--run', RUN], /unknown task "dance"/],
  ]) {
    const r = await runBridgeCli(w, 'gemini.mjs', argv)
    assert.equal(r.code, 1)
    assert.equal(r.json.ok, false)
    assert.match(r.json.error, re)
  }
  assert.equal(w.stubCalls().length, 0, 'the CLI must not have been called')
})

// ---------------------------------------------------------------------------
// GPT Astra bridge (Codex CLI)

test('codex plan: the reply file is saved as the plan, from a read-only run', async t => {
  const w = await world()
  t.after(() => w.close())
  const r = await runBridgeCli(w, 'codex.mjs', ['plan', '--run', RUN])
  assert.equal(r.code, 0, JSON.stringify(r.json))
  assert.equal(r.json.ok, true)
  assert.deepEqual([r.json.seat, r.json.via, r.json.model, r.json.path], ['codex', 'Codex CLI', 'gpt-6.3-astra', RUN + '/plans/codex.md'])
  assert.match(fs.readFileSync(w.file('plans/codex.md'), 'utf8'), /^# Plan by GPT Astra/)
  // The CLI is held to its read-only sandbox, keeps no session, and gets the configured model and effort.
  const call = w.stubCalls()[0]
  assert.deepEqual([call.tool, call.model, call.sandbox, call.config, call.ephemeral], ['codex', 'gpt-6.3-astra', 'read-only', 'model_reasoning_effort=high', true])
  // One fixed sentence on the command line; the task is in the file it points at.
  assert.match(call.message, /^Read the file \.factory\/runs\/r1\/prompts\/codex-plan\.md and follow the instructions in it exactly\. This run is read-only/)
  assert.ok(!/["%^&|<>!]/.test(call.message), 'the sentence must be safe to pass through a Windows batch file')
  const prompt = fs.readFileSync(w.file('prompts/codex-plan.md'), 'utf8')
  assert.match(prompt, /^You are GPT Astra, one of the planners/)
  assert.match(prompt, /# How to write your plan/)
  assert.ok(fs.existsSync(w.file('prompts/codex-plan.reply.md')), 'the raw reply is kept next to its prompt')
  assert.ok(fs.existsSync(w.file('receipts/codex-plan-1.json')))
})

test('codex: no reply, an error from the CLI and a hang are failures', async t => {
  for (const [mode, re] of [['empty', /empty reply/], ['error', /codex exited 1: You have hit your usage limit/]]) {
    const w = await world({ codexMode: mode })
    t.after(() => w.close())
    const r = await runBridgeCli(w, 'codex.mjs', ['plan', '--run', RUN])
    assert.equal(r.json.ok, false, mode)
    assert.match(r.json.detail, re)
    assert.ok(!fs.existsSync(w.file('plans/codex.md')), 'nothing is saved as a plan when the seat failed')
  }
  const w = await world({ codexMode: 'hang', codexMinutes: 0.02 })
  t.after(() => w.close())
  const started = Date.now()
  const r = await runBridgeCli(w, 'codex.mjs', ['plan', '--run', RUN])
  assert.ok(Date.now() - started < 20000, 'the hang must be cut off by the time limit')
  assert.equal(r.json.ok, false)
  assert.match(r.json.detail, /did not finish within its time limit/)
})

test('codex: an old reply file is never taken for the answer of a new call', async t => {
  const w = await world({ codexMode: 'empty' })
  t.after(() => w.close())
  fs.writeFileSync(w.file('prompts/codex-plan.reply.md'), '# Plan from an earlier call\n\n' + 'x'.repeat(600))
  const r = await runBridgeCli(w, 'codex.mjs', ['plan', '--run', RUN])
  assert.equal(r.json.ok, false)
  assert.match(r.json.detail, /empty reply/)
})

test('codex: a planning call that edits the project fails and names the files', async t => {
  const w = await world({ codexMode: 'meddle' })
  t.after(() => w.close())
  const r = await runBridgeCli(w, 'codex.mjs', ['plan', '--run', RUN])
  assert.equal(r.json.ok, false)
  assert.deepEqual(r.json.changed, ['src/core.js'])
  assert.match(r.json.detail, /GPT Astra changed project files during a read-only call: src\/core\.js/)
  assert.ok(!fs.existsSync(w.file('plans/codex.md')))
})

test('codex review reads the plans of the others; sign-off returns the verdict', async t => {
  const w = await world({ codexMode: 'block' })
  t.after(() => w.close())
  const none = await runBridgeCli(w, 'codex.mjs', ['review', '--run', RUN])
  assert.match(none.json.error, /no other plans/)
  fs.writeFileSync(w.file('plans/opus.md'), '# Opus\n')
  fs.writeFileSync(w.file('plans/gemini.md'), '# Gemini\n')
  fs.writeFileSync(w.file('plans/codex.md'), '# Its own plan\n')
  const review = await runBridgeCli(w, 'codex.mjs', ['review', '--run', RUN])
  assert.deepEqual([review.json.ok, review.json.path], [true, RUN + '/reviews/codex.md'])
  const prompt = fs.readFileSync(w.file('prompts/codex-review.md'), 'utf8')
  assert.match(prompt, /plans\/opus\.md/)
  assert.match(prompt, /plans\/gemini\.md/)
  assert.ok(!prompt.includes('plans/codex.md'), 'a planner does not review its own plan')
  const sign = await runBridgeCli(w, 'codex.mjs', ['signoff', '--run', RUN])
  assert.deepEqual([sign.json.ok, sign.json.verdict], [true, 'BLOCK'])
  assert.deepEqual(sign.json.blocking, ['Feature F3 names no triangle budget a test can check. Add one to its criteria.'])
  assert.ok(fs.existsSync(w.file('signoff/codex.md')))
})

test('codex model3d: the script comes from the reply and lands in its own folder', async t => {
  const w = await world()
  t.after(() => w.close())
  const r = await runBridgeCli(w, 'codex.mjs', ['model3d', '--run', RUN, '--task-id', 'T4'])
  assert.deepEqual([r.json.ok, r.json.rendered, r.json.attempts, r.json.script], [true, false, 1, RUN + '/assets/T4/codex/build.py'])
  assert.match(fs.readFileSync(w.file('assets/T4/codex/build.py'), 'utf8'), /^import bpy/)
  const prompt = fs.readFileSync(w.file('prompts/codex-model3d-T4-1.md'), 'utf8')
  assert.match(prompt, /^You are GPT Astra\. Write a Blender Python script/)
  assert.match(prompt, /# The Blender script contract/)
  assert.equal(w.stubCalls()[0].sandbox, 'read-only', 'the bridge saves the script; the model needs no write access')

  const bad = await world({ codexMode: 'bad-script' })
  t.after(() => bad.close())
  const b = await runBridgeCli(bad, 'codex.mjs', ['model3d', '--run', RUN, '--task-id', 'T4'])
  assert.deepEqual([b.json.ok, b.json.attempts], [false, 3])
  assert.match(b.json.detail, /no working script after 3 attempts/)
})

test('codex review3d: the render of the script goes along as an image, when there is one', async t => {
  const w = await world()
  t.after(() => w.close())
  const none = await runBridgeCli(w, 'codex.mjs', ['review3d', '--run', RUN, '--task-id', 'T4'])
  assert.match(none.json.error, /no Fable script to review/)

  fs.mkdirSync(w.file('assets/T4/fable'), { recursive: true })
  fs.writeFileSync(w.file('assets/T4/fable/build.py'), 'import bpy\n')
  const blind = await runBridgeCli(w, 'codex.mjs', ['review3d', '--run', RUN, '--task-id', 'T4'])
  assert.deepEqual([blind.json.ok, blind.json.sawRender, blind.json.path], [true, false, RUN + '/reviews/3d-T4-codex.md'])
  assert.deepEqual(w.stubCalls()[0].images, [])
  assert.match(fs.readFileSync(w.file('prompts/codex-review3d-T4.md'), 'utf8'), /There is no render to look at/)

  fs.writeFileSync(w.file('assets/T4/fable/preview.png'), 'not really a picture')
  const seeing = await runBridgeCli(w, 'codex.mjs', ['review3d', '--run', RUN, '--task-id', 'T4'])
  assert.deepEqual([seeing.json.ok, seeing.json.sawRender], [true, true])
  const call = w.stubCalls()[1]
  assert.equal(call.images.length, 1)
  assert.match(call.images[0].replace(/\\/g, '/'), /assets\/T4\/fable\/preview\.png$/)
  assert.match(call.message, /The attached image belongs to those instructions/)
  assert.match(fs.readFileSync(w.file('prompts/codex-review3d-T4.md'), 'utf8'), /A render of what the script builds is attached/)

  // Gemini Neon reviews the same script without the picture.
  const neon = await runBridgeCli(w, 'gemini.mjs', ['review3d', '--run', RUN, '--task-id', 'T4'])
  assert.deepEqual([neon.json.ok, neon.json.sawRender], [true, false])
})

test('codex: hostile flags and a bad effort setting are refused', async t => {
  const w = await world()
  t.after(() => w.close())
  for (const [argv, re] of [
    [['model3d', '--run', RUN, '--task-id', '../../x'], /--task-id must be/],
    [['model3d', '--run', RUN, '--task-id', 'T1'], /not a 3D task/],
    [['plan', '--run', '..'], /--run must be a folder under/],
    [['story', '--run', RUN, '--task-id', 'T1'], /unknown task "story"/],
  ]) {
    const r = await runBridgeCli(w, 'codex.mjs', argv)
    assert.equal(r.code, 1)
    assert.match(r.json.error, re)
  }
  const cfg = JSON.parse(fs.readFileSync(w.env.SOFTWARE_FACTORY_CONFIG, 'utf8'))
  cfg.codex.effort = 'high" --dangerously-bypass-approvals-and-sandbox "'
  fs.writeFileSync(w.env.SOFTWARE_FACTORY_CONFIG, JSON.stringify(cfg))
  const r = await runBridgeCli(w, 'codex.mjs', ['plan', '--run', RUN])
  assert.equal(r.json.ok, false)
  assert.match(r.json.detail, /codex\.effort in factory\.config\.json must be one word/)
  assert.equal(w.stubCalls().length, 0, 'the CLI must not have been called')
})

// ---------------------------------------------------------------------------
// Qwen bridge

test('qwen implement: files are edited through opencode and reported', async t => {
  const w = await world()
  t.after(() => w.close())
  const r = await runBridgeCli(w, 'qwen.mjs', ['implement', '--run', RUN, '--task-id', 'T3'])
  assert.equal(r.json.ok, true, JSON.stringify(r.json))
  assert.deepEqual(r.json.filesTouched, ['src/util.js'])
  assert.deepEqual(r.json.outsidePlan, [])
  assert.deepEqual([r.json.seat, r.json.via, r.json.model, r.json.tokens], ['qwen', 'opencode + Ollama', 'ollama/qwen3.8:27b', 1234])
  const prompt = fs.readFileSync(w.file('prompts/qwen-implement-T3-1.md'), 'utf8')
  assert.match(prompt, /## Your task: T3 - Slug helper/)
  assert.match(prompt, /- src\/util\.js/)
  assert.ok(fs.existsSync(w.file('prompts/qwen-implement-T3-1.log.jsonl')), 'the transcript is kept')
  const cfg = JSON.parse(fs.readFileSync(w.file('opencode.json'), 'utf8'))
  assert.equal(cfg.provider.ollama.options.baseURL, w.env.SOFTWARE_FACTORY_CONFIG && JSON.parse(fs.readFileSync(w.env.SOFTWARE_FACTORY_CONFIG, 'utf8')).qwen.ollamaUrl + '/v1')
  assert.deepEqual(Object.keys(cfg.provider.ollama.models), ['qwen3.8-sf32k:27b'])
})

test('qwen: doing nothing, an error and a missing model are all failures', async t => {
  const noop = await world({ opencodeMode: 'noop' })
  t.after(() => noop.close())
  let r = await runBridgeCli(noop, 'qwen.mjs', ['implement', '--run', RUN, '--task-id', 'T3'])
  assert.deepEqual([r.json.ok, r.json.detail], [false, 'the model finished without changing any file'])

  const err = await world({ opencodeMode: 'error' })
  t.after(() => err.close())
  r = await runBridgeCli(err, 'qwen.mjs', ['implement', '--run', RUN, '--task-id', 'T3'])
  assert.equal(r.json.ok, false)
  assert.match(r.json.detail, /model exploded/)

  const missing = await world({ ollamaModels: ['qwen3.5:4b'] })
  t.after(() => missing.close())
  r = await runBridgeCli(missing, 'qwen.mjs', ['implement', '--run', RUN, '--task-id', 'T3'])
  assert.equal(r.json.ok, false)
  assert.match(r.json.detail, /ollama pull qwen3\.8:27b/)
  assert.equal(missing.stubCalls().length, 0)
  assert.equal(missing.created.length, 0, 'no stand-in model may be created')
})

test('qwen fix needs the reviewer file; tests are written per feature', async t => {
  const w = await world()
  t.after(() => w.close())
  let r = await runBridgeCli(w, 'qwen.mjs', ['fix', '--run', RUN, '--task-id', 'T3'])
  assert.match(r.json.error, /feedback\/T3\.md does not exist/)
  fs.writeFileSync(w.file('feedback/T3.md'), '1. slug() does not lowercase.\n')
  r = await runBridgeCli(w, 'qwen.mjs', ['fix', '--run', RUN, '--task-id', 'T3'])
  assert.equal(r.json.ok, true)
  assert.match(fs.readFileSync(w.file('prompts/qwen-fix-T3-1.md'), 'utf8'), /feedback\/T3\.md/)

  r = await runBridgeCli(w, 'qwen.mjs', ['tests', '--run', RUN, '--feature-id', 'F1'])
  assert.equal(r.json.ok, true)
  assert.deepEqual([r.json.featureId, r.json.filesTouched], ['F1', ['tests/F1.test.js']])
  const prompt = fs.readFileSync(w.file('prompts/qwen-tests-F1-1.md'), 'utf8')
  assert.match(prompt, /add\(2, 3\) returns 5/)
  assert.match(prompt, /- src\/core\.js\n- src\/api\.js/, 'the files of every task of the feature are listed')

  r = await runBridgeCli(w, 'qwen.mjs', ['implement', '--run', RUN, '--task-id', 'T4'])
  assert.match(r.json.error, /takes code tasks only/)
})

test('qwen unload frees both names of the model, and survives a stopped Ollama', async t => {
  const w = await world()
  t.after(() => w.close())
  const r = await runBridgeCli(w, 'qwen.mjs', ['unload'])
  assert.equal(r.json.ok, true)
  assert.deepEqual(w.unloaded, ['qwen3.8-sf32k:27b', 'qwen3.8:27b'])

  const cfg = JSON.parse(fs.readFileSync(w.env.SOFTWARE_FACTORY_CONFIG, 'utf8'))
  cfg.qwen.ollamaUrl = 'http://127.0.0.1:9' // nothing listens there
  fs.writeFileSync(w.env.SOFTWARE_FACTORY_CONFIG, JSON.stringify(cfg))
  const down = await runBridgeCli(w, 'qwen.mjs', ['unload'])
  assert.equal(down.json.ok, true)
  assert.match(down.json.detail, /Ollama not running|no answer/)
})

// ---------------------------------------------------------------------------
// Background jobs, preflight, scan, blackboard

test('a detached job returns at once, is joined by name and is collected later', async t => {
  const w = await world()
  t.after(() => w.close())
  const start = await runBridgeCli(w, 'qwen.mjs', ['implement', '--run', RUN, '--task-id', 'T3', '--detach', '--job', 'j1'])
  assert.deepEqual(start.json, { job: 'j1', done: false })
  const again = await runBridgeCli(w, 'qwen.mjs', ['implement', '--run', RUN, '--task-id', 'T3', '--detach', '--job', 'j1', '--wait', '30'])
  assert.equal(again.json.done, true)
  assert.equal(again.json.receipt.ok, true)
  const wait = await runBridgeCli(w, 'job.mjs', ['wait', '--job', 'j1', '--max', '5'])
  assert.deepEqual(wait.json.receipt, again.json.receipt)
  assert.equal(w.stubCalls().filter(c => c.tool === 'opencode').length, 1, 'two starts with one name ran the model once')
  assert.equal(fs.readFileSync(path.join(w.dir, '.factory', '.gitignore'), 'utf8'), '*\n')

  const unknown = await runBridgeCli(w, 'job.mjs', ['wait', '--job', 'never-started'])
  assert.deepEqual([unknown.json.done, unknown.json.receipt.ok], [true, false])
  const hostile = await runBridgeCli(w, 'job.mjs', ['wait', '--job', '../../etc'])
  assert.equal(hostile.json.receipt.ok, false)
})

test('preflight reports each seat truthfully and opens a run folder that git ignores', async t => {
  const w = await makeWorld({ ollamaModels: ['qwen3.5:4b'] })
  t.after(() => w.close())
  const r = await runBridgeCli(w, 'preflight.mjs', [])
  assert.equal(r.json.ok, true)
  assert.deepEqual([r.json.seats.gemini.ok, r.json.seats.gemini.detail], [true, 'live round trip succeeded'])
  assert.deepEqual([r.json.seats.codex.ok, r.json.seats.codex.via, r.json.seats.codex.model, r.json.seats.codex.detail], [true, 'Codex CLI', 'gpt-6.3-astra', 'live round trip succeeded'])
  assert.equal(r.json.seats.qwen.ok, false)
  assert.match(r.json.runDir, /^\.factory\/runs\/\d{8}-\d{6}$/)
  assert.ok(fs.existsSync(path.join(w.dir, r.json.runDir, 'plans')))
  assert.equal(fs.readFileSync(path.join(w.dir, '.factory', '.gitignore'), 'utf8'), '*\n')
  assert.deepEqual([r.json.threeD.blender, r.json.threeD.skillInstalled], [null, false])

  const dry = await makeWorld({ noGemini: true, noCodex: true })
  t.after(() => dry.close())
  const d = await runBridgeCli(dry, 'preflight.mjs', ['--no-run'])
  assert.deepEqual([d.json.seats.gemini.ok, d.json.seats.qwen.ok, d.json.runDir], [false, true, null])
  assert.match(d.json.seats.gemini.detail, /Google\.AntigravityCLI/)
  assert.equal(d.json.seats.codex.ok, false)
  assert.match(d.json.seats.codex.detail, /not on PATH\. Install the Codex CLI \(npm install -g @openai\/codex\)/)
  assert.ok(!fs.existsSync(path.join(dry.dir, '.factory')))
})

test('preflight: a folder that holds several repositories is flagged, and gets no run folder', async t => {
  const w = await makeWorld()
  t.after(() => w.close())
  for (const p of ['alpha', 'beta', 'gamma']) fs.mkdirSync(path.join(w.dir, p, '.git'), { recursive: true })
  const r = await runBridgeCli(w, 'preflight.mjs', ['--no-live'])
  assert.deepEqual(r.json.workspace, { projects: 3, examples: ['alpha', 'beta', 'gamma'] })
  assert.equal(r.json.runDir, null)
  assert.ok(!fs.existsSync(path.join(w.dir, '.factory')))
  const allowed = await runBridgeCli(w, 'preflight.mjs', ['--no-live', '--allow-workspace'])
  assert.match(allowed.json.runDir, /^\.factory\/runs\//)

  // One repository with nested ones (submodules, vendored code) is a project.
  const mono = await makeWorld()
  t.after(() => mono.close())
  for (const p of ['.git', 'a/.git', 'b/.git', 'c/.git']) fs.mkdirSync(path.join(mono.dir, p), { recursive: true })
  const m = await runBridgeCli(mono, 'preflight.mjs', ['--no-live', '--no-run'])
  assert.equal(m.json.workspace, null)
})

test('preflight: a model slug that agy does not list closes the seat', async t => {
  const w = await makeWorld()
  t.after(() => w.close())
  const cfg = JSON.parse(fs.readFileSync(w.env.SOFTWARE_FACTORY_CONFIG, 'utf8'))
  cfg.gemini.model = 'gemini-4-neon'
  fs.writeFileSync(w.env.SOFTWARE_FACTORY_CONFIG, JSON.stringify(cfg))
  const r = await runBridgeCli(w, 'preflight.mjs', ['--no-run'])
  assert.equal(r.json.seats.gemini.ok, false)
  assert.match(r.json.seats.gemini.detail, /"gemini-4-neon" is not in `agy models`/)
})

test('preflight: a Codex CLI that is signed out, or an account without the model, closes the seat', async t => {
  const out = await makeWorld({ codexMode: 'signed-out' })
  t.after(() => out.close())
  const r = await runBridgeCli(out, 'preflight.mjs', ['--no-run'])
  assert.equal(r.json.seats.codex.ok, false)
  assert.match(r.json.seats.codex.detail, /not signed in: run `codex login` once/)
  assert.equal(out.stubCalls().filter(c => c.tool === 'codex').length, 0)

  // Signed in, but the round trip fails: the CLI cannot list models, so this is where a wrong model shows.
  const wrong = await makeWorld({ codexMode: 'error' })
  t.after(() => wrong.close())
  const e = await runBridgeCli(wrong, 'preflight.mjs', ['--no-run'])
  assert.equal(e.json.seats.codex.ok, false)
  assert.match(e.json.seats.codex.detail, /'gpt-6\.3-astra' model is not supported/)
  assert.equal(e.json.seats.gemini.ok, true, 'one seat that fails does not touch the others')
  assert.ok(!fs.existsSync(path.join(wrong.dir, '.factory')), 'the probe leaves nothing in the project')

  const skipped = await runBridgeCli(wrong, 'preflight.mjs', ['--no-run', '--no-live'])
  assert.deepEqual([skipped.json.seats.codex.ok, skipped.json.seats.codex.detail], [true, 'CLI found and signed in (live round trip skipped)'])
})

test('scan lists big text files and leaves out binaries, lock files and dependencies', async t => {
  const w = await makeWorld()
  t.after(() => w.close())
  const put = (p, text) => {
    fs.mkdirSync(path.dirname(path.join(w.dir, p)), { recursive: true })
    fs.writeFileSync(path.join(w.dir, p), text)
  }
  put('src/huge.js', 'const x = 1\n'.repeat(60))
  put('docs/wide.md', 'y'.repeat(5000))
  put('src/small.js', 'const x = 1\n')
  put('package-lock.json', '{}\n'.repeat(500))
  put('assets/model.glb', 'z'.repeat(9000))
  put('data/blob.txt', 'a\u0000b'.repeat(3000))
  put('node_modules/dep/index.js', 'x\n'.repeat(500))
  put('.factory/runs/r0/prompt.md', 'x\n'.repeat(500))
  const r = await runBridgeCli(w, 'scan.mjs', [])
  assert.equal(r.json.ok, true)
  assert.deepEqual(r.json.bigFiles.map(f => f.path).sort(), ['docs/wide.md', 'src/huge.js'])
  assert.equal(r.json.bigFiles.find(f => f.path === 'src/huge.js').lines, 61)
})

test('blackboard sum reads only JSON inside the run folder', async t => {
  const w = await world()
  t.after(() => w.close())
  const ok = await runBridgeCli(w, 'blackboard.mjs', ['sum', '--run', RUN, '--file', 'plan.json'])
  assert.deepEqual([ok.json.len, ok.json.sum], Object.values(checksum(JSON.stringify(DEFAULT_PLAN))))
  // Pretty-printing does not change the result; a different value does.
  fs.writeFileSync(w.file('plan.json'), JSON.stringify(DEFAULT_PLAN, null, 2))
  const pretty = await runBridgeCli(w, 'blackboard.mjs', ['sum', '--run', RUN, '--file', 'plan.json'])
  assert.equal(pretty.json.sum, ok.json.sum)
  for (const [file, re] of [['../../../outside.json', /must stay inside/], ['PLAN.md', /not valid JSON/], ['nope.json', /not found/]]) {
    const r = await runBridgeCli(w, 'blackboard.mjs', ['sum', '--run', RUN, '--file', file])
    assert.equal(r.json.ok, false)
    assert.match(r.json.error, re)
  }
})
