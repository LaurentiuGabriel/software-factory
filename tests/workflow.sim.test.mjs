// Scenario tests: the real workflow script and the real bridges, with scripted
// Claude agents and stub CLIs. See harness.mjs.

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeWorld, runWorkflow, callsMatching, overlapped, DEFAULT_PLAN } from './harness.mjs'

const REQUEST = 'Build a small maths library with a slug helper and a crate prop.'

async function factory(options = {}, args = {}) {
  const world = await makeWorld(options)
  const run = await runWorkflow({ args: { request: REQUEST, home: world.home, ...args }, agent: world.agent })
  return { world, ...run }
}

const clone = v => structuredClone(v)
const task = (id, over) => ({
  id, featureId: 'F1', title: 'Task ' + id, description: 'Do ' + id, kind: 'code', complexity: 'medium', files: [`src/${id}.js`],
  dependsOn: [], acceptance: ['works'], assetName: '', assetOutputDir: '', assetBrief: '', ...over,
})
const planOf = tasks => ({ summary: 's', testCommand: 'node --test', features: [{ id: 'F1', title: 'One', acceptance: ['works'] }], tasks })

test('full run: every seat does its own part', async t => {
  const { world, result, errors, logs } = await factory()
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.equal(result.ok, true, JSON.stringify(result.notes))

  // Planning: Opus and Fable as Claude agents, Gemini Neon and GPT Astra through their bridges.
  assert.deepEqual(callsMatching(world, /^plan: Claude/).map(c => c.model).sort(), ['fable', 'opus'])
  assert.deepEqual(callsMatching(world, /^review by Claude/).map(c => c.model).sort(), ['fable', 'opus'])
  for (const f of ['plans/gemini.md', 'reviews/gemini.md', 'signoff/gemini.md', 'plans/codex.md', 'reviews/codex.md', 'signoff/codex.md', 'plan.json', 'PLAN.md']) {
    assert.ok(fs.existsSync(world.file(f)), f + ' should be on the blackboard')
  }
  assert.equal(callsMatching(world, /^final plan$/)[0].model, 'fable')
  assert.equal(callsMatching(world, /^sign-off: Claude Opus$/)[0].model, 'opus')
  const kinds = world.stubCalls().filter(c => c.tool === 'agy').map(c => c.kind)
  for (const k of ['plan', 'review', 'signoff', 'model3d', 'review3d']) assert.ok(kinds.includes(k), 'Gemini should have been asked for: ' + k)
  assert.ok(world.stubCalls().filter(c => c.tool === 'agy').every(c => c.model === 'gemini-4-neon-high'))
  const astra = world.stubCalls().filter(c => c.tool === 'codex')
  for (const k of ['plan', 'review', 'signoff', 'model3d', 'review3d']) assert.ok(astra.some(c => c.kind === k), 'GPT Astra should have been asked for: ' + k)
  assert.ok(astra.every(c => c.model === 'gpt-6.3-astra' && c.sandbox === 'read-only'))
  // Every planner reviews the plans of all the others, and the merge reads all four.
  const opusReview = callsMatching(world, /^review by Claude Opus$/)[0].prompt
  for (const p of ['plans/fable.md', 'plans/gemini.md', 'plans/codex.md']) assert.ok(opusReview.includes(p), p)
  assert.match(fs.readFileSync(world.file('prompts/codex-review.md'), 'utf8'), /plans\/fable\.md[\s\S]*plans\/gemini\.md[\s\S]*plans\/opus\.md/)
  const merge = callsMatching(world, /^final plan$/)[0].prompt
  assert.match(merge, /- GPT Astra: `[^`]+\/plans\/codex\.md`/)
  assert.match(merge, /- by GPT Astra: `[^`]+\/reviews\/codex\.md`/)
  // GPT Astra works in planning and 3D only: no code task, no test and no game text goes to it.
  assert.ok(result.tasks.filter(a => a.kind === 'code').every(a => !a.seat.includes('codex')))

  // Routing by complexity.
  const seatOf = id => result.tasks.find(a => a.taskId === id).seat
  assert.equal(seatOf('T1'), 'opus')
  assert.equal(seatOf('T2'), 'sonnet')
  assert.equal(seatOf('T3'), 'qwen')
  assert.equal(seatOf('T4'), 'fable + gemini + codex')
  assert.equal(callsMatching(world, /^T1 Opus: /)[0].model, 'opus')
  assert.equal(callsMatching(world, /^T2 Sonnet: /)[0].model, 'sonnet')
  assert.equal(callsMatching(world, /^T3 (Opus|Sonnet): /).length, 0, 'no Claude model may do the simple task while Qwen works')
  assert.match(fs.readFileSync(path.join(world.dir, 'src/util.js'), 'utf8'), /implement T3 by stub model ollama\/qwen3\.8-sf32k:27b/)
  assert.equal(callsMatching(world, /^T3 check Qwen$/)[0].model, 'sonnet')
  assert.deepEqual(result.escalations, [])

  // The dependent task waits for its wave.
  assert.ok(logs.some(l => /^Wave 1 of 2: T1, T3, T4$/.test(l)), logs.join('\n'))
  assert.ok(logs.some(l => /^Wave 2 of 2: T2$/.test(l)))
  assert.ok(callsMatching(world, /^T1 Opus: /)[0].end < callsMatching(world, /^T2 Sonnet: /)[0].start)

  // 3D: three modellers, Gemini Neon and GPT Astra review Fable, Fable finishes.
  assert.equal(callsMatching(world, /3D Fable: crate$/)[0].model, 'fable')
  assert.equal(callsMatching(world, /3D final: crate$/)[0].model, 'fable')
  assert.match(callsMatching(world, /3D Fable: crate$/)[0].prompt, /one of 3 3D modellers\. Gemini Neon and GPT Astra model the same asset/)
  const finish = callsMatching(world, /3D final: crate$/)[0].prompt
  assert.match(finish, /reviews\/3d-T4-gemini\.md/)
  assert.match(finish, /reviews\/3d-T4-codex\.md/)
  assert.match(finish, /The version of GPT Astra: `[^`]+\/assets\/T4\/codex\/build\.py`/)
  assert.ok(fs.existsSync(world.file('assets/T4/gemini/build.py')))
  assert.ok(fs.existsSync(world.file('assets/T4/codex/build.py')))
  assert.equal(result.assets.length, 1)
  assert.deepEqual(result.assets[0].modelledBy, ['fable', 'gemini', 'codex'])
  assert.deepEqual(result.assets[0].reviewedBy, ['gemini', 'codex'])
  assert.match(result.followUp.join('\n'), /software-factory-3d-feedback/)

  // Tests: Qwen drafts each code feature, Sonnet completes every feature.
  const drafts = world.stubCalls().filter(c => c.tool === 'opencode' && c.kind === 'tests').map(c => c.id).sort()
  assert.deepEqual(drafts, ['F1', 'F2'])
  assert.deepEqual(result.tests.map(r => [r.featureId, r.draftedBy, r.completedBy]), [['F1', 'qwen', 'sonnet'], ['F2', 'qwen', 'sonnet'], ['F3', null, 'sonnet']])
  assert.ok(callsMatching(world, / tests, Sonnet: /).every(c => c.model === 'sonnet'))
  assert.equal(result.regression.green, true)

  // The relays are Haiku and do nothing but relay.
  const relays = world.calls.filter(c => c.prompt.startsWith('You are a relay.'))
  assert.ok(relays.length > 5)
  assert.ok(relays.every(c => c.model === 'haiku' && c.effort === 'low'))

  // Qwen may edit files and nothing else.
  const permission = world.stubCalls().find(c => c.tool === 'opencode').permission
  assert.deepEqual(permission, { edit: 'allow', bash: 'deny', webfetch: 'deny', external_directory: 'deny' })
  // The larger-context variant of the model is created once.
  assert.equal(world.created.length, 1)
  assert.equal(world.created[0].parameters.num_ctx, 32768)
})

test('no task text ever reaches a command line', async t => {
  const { world, errors } = await factory()
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.ok(world.commands.length > 5)
  for (const c of world.commands) {
    assert.match(c, /^node "[^"]+\/bridges\/[a-z]+\.mjs"( [A-Za-z0-9_./:-]+)*$/, 'unexpected command: ' + c)
    assert.ok(!c.includes('maths library'), 'the request leaked into: ' + c)
  }
})

test('big files are digested by Haiku and the planners get the digests', async t => {
  const brief = {
    stack: 'js', testCommand: 'node --test', greenfield: false, involves3d: false, droppedBigFiles: 2,
    bigFiles: [{ path: 'src/huge.js', lines: 4000, why: 'holds the parser' }, { path: 'docs/spec.md', lines: 900, why: 'the rules' }, { path: 'src/other.js', lines: 800, why: 'x' }],
  }
  const { world, errors, result } = await factory({ brief, maxDigests: 2, failDigest: 'docs/spec.md' }, { mode: 'plan' })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  const digests = callsMatching(world, /^digest /)
  assert.equal(digests.length, 2, 'the limit of two digests applies')
  assert.ok(digests.every(c => c.model === 'haiku'))
  assert.match(digests[0].prompt, /Read the whole file in consecutive parts/)
  const planner = callsMatching(world, /^plan: Claude Opus$/)[0].prompt
  assert.match(planner, /`src\/huge\.js`: `\.factory\/runs\/[^`]+\/digests\/01-src-huge-js\.md`/)
  assert.ok(!planner.includes('docs-spec-md'), 'a failed digest must not be offered to the planners')
  // Nothing is dropped in silence.
  const notes = result.notes.join('\n')
  assert.match(notes, /2 more big files looked relevant/)
  assert.match(notes, /1 big files were over the digest limit/)
  assert.match(notes, /1 of 2 big files could not be digested/)
})

test('Gemini seat missing: the seat stays empty and the run says so', async t => {
  const { world, result, errors } = await factory({ noGemini: true })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.equal(result.seats.gemini.ok, false)
  assert.match(result.seats.gemini.detail, /not on PATH/)
  assert.equal(world.stubCalls().filter(c => c.tool === 'agy').length, 0)
  assert.ok(!world.commands.some(c => c.includes('gemini.mjs')), 'no Gemini bridge call when the seat is down')
  assert.match(result.notes.join('\n'), /Gemini Neon was not available/)
  // No Claude model takes the Gemini seat. The other three planners carry on.
  assert.equal(callsMatching(world, /^plan: Claude/).length, 2)
  assert.equal(callsMatching(world, /^plan: GPT Astra$/).length, 1)
  assert.equal(callsMatching(world, /Gemini/).length, 0)
  // 3D is modelled by the two that are left, and that is recorded.
  assert.equal(result.tasks.find(a => a.taskId === 'T4').seat, 'fable + codex')
  assert.deepEqual(result.escalations.map(e => [e.taskId, e.from, e.to]), [['T4', 'gemini', 'fable + codex']])
  assert.match(callsMatching(world, /3D Fable: crate$/)[0].prompt, /one of 2 3D modellers\. GPT Astra models the same asset/)
  assert.equal(result.ok, true)
})

test('GPT Astra seat missing: the seat stays empty and the run says so', async t => {
  const { world, result, errors } = await factory({ noCodex: true })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.equal(result.seats.codex.ok, false)
  assert.match(result.seats.codex.detail, /not on PATH/)
  assert.ok(!world.commands.some(c => c.includes('codex.mjs')), 'no Codex bridge call when the seat is down')
  assert.match(result.notes.join('\n'), /GPT Astra was not available, so its seat stayed empty/)
  assert.equal(callsMatching(world, /GPT Astra/).length, 0)
  assert.ok(!callsMatching(world, /^final plan$/)[0].prompt.includes('plans/codex.md'))
  assert.equal(result.tasks.find(a => a.taskId === 'T4').seat, 'fable + gemini')
  assert.deepEqual(result.escalations.map(e => [e.taskId, e.from, e.to]), [['T4', 'codex', 'fable + gemini']])
  assert.deepEqual(result.assets[0].reviewedBy, ['gemini'])
  assert.equal(result.ok, true)
})

test('both outside seats missing: Opus and Fable plan, and Fable models alone', async t => {
  const { world, result, errors } = await factory({ noGemini: true, noCodex: true })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.equal(callsMatching(world, /^plan: /).length, 2)
  assert.equal(callsMatching(world, /^sign-off: /).length, 1)
  assert.equal(result.tasks.find(a => a.taskId === 'T4').seat, 'fable')
  assert.deepEqual(result.escalations.map(e => [e.from, e.to]), [['gemini', 'fable alone'], ['codex', 'fable alone']])
  assert.match(callsMatching(world, /3D Fable: crate$/)[0].prompt, /You are Claude Fable, the 3D modeller of this asset\./)
  assert.equal(result.ok, true)
})

test('an objection from GPT Astra counts like any other, and a GPT Astra that keeps failing is closed', async t => {
  const blocked = await factory({ codexMode: 'block' }, { mode: 'plan' })
  t.after(() => blocked.world.close())
  assert.deepEqual(blocked.errors, [])
  assert.equal(blocked.world.revisions.length, 1)
  assert.match(blocked.world.revisions[0], /GPT Astra: Feature F3 names no triangle budget/)
  assert.deepEqual(blocked.result.dissent, ['GPT Astra: Feature F3 names no triangle budget a test can check. Add one to its criteria.'])

  // No reply to the plan, no reply to the review: two failures in a row close the seat before the sign-off.
  const silent = await factory({ codexMode: 'empty' }, { mode: 'plan' })
  t.after(() => silent.world.close())
  assert.deepEqual(silent.errors, [])
  assert.deepEqual(silent.world.stubCalls().filter(c => c.tool === 'codex').map(c => c.kind), ['plan', 'review'])
  assert.equal(silent.result.seats.codex.ok, false)
  const notes = silent.result.notes.join('\n')
  assert.match(notes, /GPT Astra did not deliver "plan": codex returned an empty reply/)
  assert.match(notes, /codex seat is closed/)
  assert.ok(!callsMatching(silent.world, /^final plan$/)[0].prompt.includes('plans/codex.md'), 'a plan that was not delivered is not merged')
  assert.equal(silent.result.ok, true)
})

test('Qwen model not pulled: simple tasks go to Sonnet, openly', async t => {
  const { world, result, errors } = await factory({ ollamaModels: ['qwen3.5:4b'] })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.equal(result.seats.qwen.ok, false)
  assert.match(result.seats.qwen.detail, /ollama pull qwen3\.8:27b/)
  assert.equal(world.stubCalls().filter(c => c.tool === 'opencode').length, 0)
  assert.equal(world.created.length, 0, 'it must not fall back to another local model')
  const t3 = result.tasks.find(a => a.taskId === 'T3')
  assert.equal(t3.seat, 'sonnet')
  assert.equal(t3.intended, 'qwen')
  assert.deepEqual(result.escalations.map(e => [e.taskId, e.from, e.to]), [['T3', 'qwen', 'sonnet']])
  assert.ok(result.tests.every(r => r.draftedBy === null && r.completedBy === 'sonnet'))
  assert.match(result.tests[0].noDraftBecause, /not available/)
})

test('Qwen work that fails review is corrected once, then handed to Sonnet', async t => {
  const { world, result, errors } = await factory({ check: () => ({ pass: false, problems: ['slug() does not lowercase'] }) })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  const qwen = world.stubCalls().filter(c => c.tool === 'opencode' && c.id === 'T3').map(c => c.kind)
  assert.deepEqual(qwen, ['implement', 'fix'])
  assert.equal(callsMatching(world, /^T3 check Qwen$/).length, 2)
  const rescue = callsMatching(world, /^T3 Sonnet: /)
  assert.equal(rescue.length, 1)
  assert.match(rescue[0].prompt, /first went to a small local model/)
  const t3 = result.tasks.find(a => a.taskId === 'T3')
  assert.deepEqual([t3.seat, t3.intended], ['sonnet', 'qwen'])
  assert.match(result.escalations[0].reason, /did not pass review after 2 attempts/)
})

test('Qwen work that passes on the second try stays with Qwen', async t => {
  const { world, result, errors } = await factory({ check: (id, n) => (n === 1 ? { pass: false, problems: ['x'] } : { pass: true, problems: [] }) })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  const t3 = result.tasks.find(a => a.taskId === 'T3')
  assert.deepEqual([t3.seat, t3.attempts], ['qwen', 2])
  assert.equal(callsMatching(world, /^T3 Sonnet: /).length, 0)
  assert.deepEqual(result.escalations, [])
})

test('a Qwen run that changes nothing counts as a failure, and the seat closes after repeated failures', async t => {
  const tasks = ['T1', 'T2', 'T3'].map(id => task(id, { complexity: 'simple' }))
  const { world, result, errors } = await factory({ opencodeMode: 'noop', plan: planOf(tasks) })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.ok(result.tasks.every(a => a.seat === 'sonnet' && a.intended === 'qwen'))
  assert.match(result.escalations[0].reason, /without changing any file/)
  // Two failures close the seat: the third task and the test drafts do not call it again.
  assert.equal(world.stubCalls().filter(c => c.tool === 'opencode').length, 2)
  assert.equal(result.seats.qwen.ok, false)
  assert.match(result.notes.join('\n'), /qwen seat is closed/)
})

test('the local model is never asked to do two things at once', async t => {
  const tasks = ['T1', 'T2', 'T3', 'T4'].map(id => task(id, { complexity: 'simple' }))
  const { world, errors } = await factory({ plan: planOf(tasks) })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  const runs = world.stubCalls().filter(c => c.tool === 'opencode').sort((a, b) => a.t0 - b.t0)
  assert.equal(runs.length, 5, 'four tasks and one test draft')
  for (let i = 1; i < runs.length; i++) assert.ok(runs[i].t0 >= runs[i - 1].t1, 'two Qwen runs overlapped')
})

test('tasks that name the same file never run in the same wave', async t => {
  const tasks = [
    task('T1', { complexity: 'complex', files: ['src/shared.js', 'src/a.js'] }),
    task('T2', { files: ['src/b.js', 'SRC\\shared.js'] }),
    task('T3', { files: ['./src/shared.js'] }),
    task('T4', { files: ['src/free.js'] }),
  ]
  const { world, errors, logs } = await factory({ plan: planOf(tasks) })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.ok(logs.includes('Wave 1 of 3: T1, T4'), logs.join('\n'))
  assert.ok(logs.includes('Wave 2 of 3: T2'))
  assert.ok(logs.includes('Wave 3 of 3: T3'))
  const [a, b, c] = ['T1 Opus', 'T2 Sonnet', 'T3 Sonnet'].map(l => world.calls.find(x => x.label.startsWith(l)))
  assert.ok(!overlapped(a, b) && !overlapped(b, c) && !overlapped(a, c))
  // An integration check runs between the waves, before the next one starts.
  const gate1 = callsMatching(world, /^wave 1 integration$/)[0]
  assert.equal(gate1.model, 'sonnet')
  assert.ok(gate1.end < b.start)
})

test('a blocking objection sends the plan back to Fable, once', async t => {
  const { world, result, errors } = await factory({ agyMode: 'block-once' }, { mode: 'plan' })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.equal(world.revisions.length, 1)
  assert.match(world.revisions[0], /Gemini Neon: Task T2 has no rollback step/)
  assert.equal(world.calls.find(c => c.label === 'revise plan').model, 'fable')
  assert.equal(world.saves, 2, 'the revised plan is saved again before the second sign-off')
  assert.deepEqual(result.dissent, [])
  assert.equal(result.ok, true)
})

test('objections that survive the revision are reported as dissent, not hidden', async t => {
  const { world, result, errors } = await factory({ agyMode: 'block', opusVote: () => ({ approve: false, blocking: ['F2 cannot be tested'] }) }, { mode: 'plan' })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.equal(world.revisions.length, 1, 'one revision is the limit')
  assert.equal(result.dissent.length, 2)
  assert.match(result.dissent.join('\n'), /Claude Opus: F2 cannot be tested/)
  assert.match(result.notes.join('\n'), /2 objections that were not resolved/)
})

test('an inconsistent plan is sent back with the exact problems', async t => {
  const bad = clone(DEFAULT_PLAN)
  bad.tasks[1].dependsOn = ['T9']
  bad.tasks[2].featureId = 'F7'
  bad.tasks[3].assetName = '../../evil'
  const { world, result, errors } = await factory({ planQueue: [bad] }, { mode: 'plan' })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.equal(world.revisions.length, 1)
  assert.match(world.revisions[0], /Task T2 depends on the unknown task "T9"/)
  assert.match(world.revisions[0], /Task T3 names the unknown feature "F7"/)
  assert.match(world.revisions[0], /3D task T4 needs an assetName/)
  assert.match(world.revisions[0], /Feature F2 has no task/)
  assert.equal(result.ok, true)
})

test('a plan that stays inconsistent stops the run before anything is built', async t => {
  const cyc = planOf([task('T1', { dependsOn: ['T2'] }), task('T2', { dependsOn: ['T1'] })])
  const { world, result, errors } = await factory({ plan: cyc })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.equal(result.ok, false)
  assert.match(result.problems.join('\n'), /cycle/)
  assert.equal(world.calls.filter(c => c.phase === 'Implement').length, 0)
})

test('unsafe paths in a plan are refused', async t => {
  const plan = planOf([task('T1', { files: ['../outside.js'] }), task('T2', { files: ['C:\\Windows\\x.js'] }), task('T3', { files: ['/etc/passwd'] }), task('T4', { files: [] })])
  const { world, result } = await factory({ plan })
  t.after(() => world.close())
  assert.equal(result.ok, false)
  const p = result.problems.join('\n')
  assert.match(p, /Task T1: file "\.\.\/outside\.js"/)
  assert.match(p, /Task T2: file/)
  assert.match(p, /Task T3: file/)
  assert.match(p, /Task T4 names no files/)
})

test('a planner that fails is reported and the others carry on', async t => {
  const { world, result, errors } = await factory({ failPlanner: 'opus' }, { mode: 'plan' })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.equal(result.ok, true)
  assert.match(result.notes.join('\n'), /Claude Opus did not deliver a plan/)
  const fableReview = callsMatching(world, /^review by Claude Fable$/)[0].prompt
  assert.ok(!fableReview.includes('plans/opus.md'))
  assert.match(fableReview, /plans\/gemini\.md/)
})

test('if Fable cannot write the final plan, Opus does, and that is noted', async t => {
  const { world, result, errors } = await factory({ failSynth: 'fable' }, { mode: 'plan' })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.deepEqual(callsMatching(world, /^final plan/).map(c => c.model), ['fable', 'opus'])
  assert.match(result.notes.join('\n'), /Claude Opus wrote it/)
})

test('plan.json must match the plan exactly, or the run stops', async t => {
  const once = await factory({ corruptSaves: 1 }, { mode: 'plan' })
  t.after(() => once.world.close())
  assert.equal(once.result.ok, true, 'one bad copy is retried')
  assert.deepEqual(once.world.calls.filter(c => c.label.startsWith('save plan.json')).map(c => c.model), ['haiku', 'sonnet'])

  const always = await factory({ corruptSaves: 99 }, { mode: 'plan' })
  t.after(() => always.world.close())
  assert.equal(always.result.ok, false)
  assert.match(always.result.error, /could not be saved faithfully/)
})

test('a relay that garbles its answer cannot make a model run twice', async t => {
  // The first answer to every bridge start is unreadable. The workflow asks again.
  const seen = new Set()
  const garble = command => {
    if (!command.includes('--detach') || command.includes('preflight') || seen.has(command)) return false
    seen.add(command)
    return true
  }
  const { world, result, errors } = await factory({ garbleRelay: garble })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.equal(result.ok, true)
  const stub = world.stubCalls()
  assert.equal(stub.filter(c => c.tool === 'agy' && c.kind === 'plan').length, 1)
  assert.equal(stub.filter(c => c.tool === 'opencode' && c.kind === 'implement' && c.id === 'T3').length, 1)
})

test('a Gemini that hangs is stopped, reported, and its seat is closed', async t => {
  const { world, result, errors } = await factory({ agyMode: 'hang', geminiMinutes: 0.02 }, { mode: 'plan' })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  // The live check in preflight catches it before any planning depends on it.
  assert.equal(result.seats.gemini.ok, false)
  assert.match(result.seats.gemini.detail, /produced nothing within/)
  assert.equal(result.ok, true)
})

test('a red test suite is repaired in rounds, ends with Opus, and is never reported green', async t => {
  const { world, result, errors } = await factory({
    tests: id => ({ testFiles: [`tests/${id}.test.js`], passing: false, implBugs: ['add(2, 3) returned 6'], notes: '' }),
    regression: round => ({ green: false, command: 'node --test', failing: ['adds two numbers'], fixed: [], summary: 'still failing in round ' + round }),
  })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  const rounds = callsMatching(world, /^regression round /)
  assert.deepEqual(rounds.map(c => c.model), ['sonnet', 'sonnet', 'opus'])
  assert.match(rounds[0].prompt, /F1: add\(2, 3\) returned 6/)
  assert.match(rounds[1].prompt, /still failing in round 1/)
  assert.equal(result.ok, false)
  assert.equal(result.regression.green, false)
  assert.match(result.notes.join('\n'), /NOT green after 3 rounds/)
})

test('a task that does not finish makes the run not ok', async t => {
  const { world, result, errors } = await factory({ implement: label => ({ done: !label.startsWith('T2'), filesChanged: [], notes: 'blocked' }) })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.equal(result.ok, false)
  assert.match(result.followUp.join('\n'), /These tasks did not finish: T2/)
})

test('plan mode stops after the plan; build mode builds that plan', async t => {
  const planned = await factory({}, { mode: 'plan' })
  t.after(() => planned.world.close())
  assert.deepEqual(planned.errors, [])
  assert.equal(planned.result.mode, 'plan')
  assert.equal(planned.world.calls.filter(c => c.phase === 'Implement' || c.phase === 'Test').length, 0)
  assert.deepEqual(planned.result.plan, DEFAULT_PLAN)

  // Build in the same project, from the result of the plan run.
  const world = planned.world
  const before = world.calls.length
  const built = await runWorkflow({ args: { mode: 'build', home: world.home, runDir: planned.result.runDir, plan: planned.result.plan }, agent: world.agent })
  assert.deepEqual(built.errors, [])
  assert.equal(built.result.ok, true, JSON.stringify(built.result))
  assert.equal(built.result.runDir, planned.result.runDir)
  const labels = world.calls.slice(before).map(c => c.label)
  assert.ok(!labels.some(l => l.startsWith('plan: ') || l.startsWith('final plan')), 'build mode must not plan again')
  assert.ok(labels.some(l => l.startsWith('T1 Opus: ')))
  assert.equal(fs.readdirSync(path.join(world.dir, '.factory', 'runs')).length, 1, 'build mode reuses the run folder')
})

test('preflight mode reports the seats and touches nothing', async t => {
  const { world, result, errors } = await factory({ noGemini: true }, { mode: 'preflight' })
  t.after(() => world.close())
  assert.deepEqual(errors, [])
  assert.equal(result.ok, true)
  assert.equal(result.seats.gemini.ok, false)
  assert.equal(result.seats.qwen.ok, true)
  assert.equal(world.calls.length, 1)
  assert.ok(!fs.existsSync(path.join(world.dir, '.factory')), 'preflight mode must leave no file behind')
})

test('a workspace of many projects is refused, unless the user insists', async t => {
  const world = await makeWorld()
  t.after(() => world.close())
  for (const p of ['alpha', 'beta', 'gamma']) fs.mkdirSync(path.join(world.dir, p, '.git'), { recursive: true })
  const refused = await runWorkflow({ args: { request: REQUEST, home: world.home }, agent: world.agent })
  assert.deepEqual(refused.errors, [])
  assert.equal(refused.result.ok, false)
  assert.match(refused.result.error, /is not one project: it holds 3 separate repositories \(alpha, beta, gamma/)
  assert.ok(world.calls.every(c => c.phase === 'Preflight'), 'nothing but preflight may run')
  assert.ok(!fs.existsSync(path.join(world.dir, '.factory', 'runs')))

  const insisted = await runWorkflow({ args: { request: REQUEST, home: world.home, mode: 'plan', allowWorkspace: true }, agent: world.agent })
  assert.deepEqual(insisted.errors, [])
  assert.equal(insisted.result.ok, true)
})

test('bad arguments are refused before any agent runs', async () => {
  const noop = async () => {
    throw new Error('no agent should run')
  }
  for (const [args, re] of [
    [undefined, /Tell the factory what to build/],
    ['   ', /Tell the factory what to build/],
    [{ request: 'x', mode: 'ship-it' }, /Unknown mode/],
    [{ mode: 'build' }, /needs \{ plan, runDir \}/],
  ]) {
    const { result } = await runWorkflow({ args, agent: noop })
    assert.equal(result.ok, false)
    assert.match(result.error, re)
  }
})

test('missing bridges give an instruction, not a crash', async t => {
  const world = await makeWorld()
  t.after(() => world.close())
  const { result } = await runWorkflow({ args: { request: REQUEST, home: world.dir + '/nowhere' }, agent: world.agent })
  assert.equal(result.ok, false)
  assert.match(result.error, /node install\.mjs/)
})
