export const meta = {
  name: 'software-factory',
  description: 'Plan with Opus, Fable, Gemini Neon and GPT Astra; build with Opus, Sonnet or local Qwen by task complexity; for games, a studio writes the story, models 3D, records voices and makes music; every feature gets tests',
  whenToUse: 'A feature, a project or a game that is worth a reviewed plan before it is built. Pass the request as text, or { request, mode } where mode is "full" (default), "plan", "build" or "preflight".',
  phases: [
    { title: 'Preflight', detail: 'check the Gemini, GPT Astra and Qwen seats, open the run folder', model: 'haiku' },
    { title: 'Brief', detail: 'record the request and the project facts, find the big files', model: 'haiku' },
    { title: 'Digest', detail: 'Haiku reads each big file and keeps the points that matter', model: 'haiku' },
    { title: 'Plan', detail: 'Opus, Fable, Gemini Neon and GPT Astra each write a plan' },
    { title: 'Cross-review', detail: 'each planner reviews the plans of the others' },
    { title: 'Synthesize', detail: 'Fable merges the plans; Opus, Gemini Neon and GPT Astra sign off', model: 'fable' },
    { title: 'Implement', detail: 'complex tasks: Opus. medium: Sonnet. simple: Qwen. 3D: Fable, Gemini Neon and GPT Astra' },
    { title: 'Studio', detail: 'games: story by Fable and Gemini Neon, game-text check, ElevenLabs voices, music' },
    { title: 'Test', detail: 'Qwen drafts the tests of each feature, Sonnet completes and runs them' },
    { title: 'Regression', detail: 'run the whole suite and repair until it passes', model: 'sonnet' },
  ],
}

// ---------------------------------------------------------------------------
// Settings

// Where the bridges are installed. The installer rewrites this line for a
// user-wide install; { home } in the arguments overrides it.
const FACTORY_HOME = '.claude/software-factory'

const input = typeof args === 'string' ? { request: args } : args && typeof args === 'object' && !Array.isArray(args) ? args : {}
const MODE = input.mode || 'full'
const REQUEST = String(input.request || '').trim()
const LIMITS = Object.assign({ planRevisions: 1, qwenRetries: 1, regressionRounds: 3, seatStrikes: 2, textRounds: 3 }, input.limits || {})
// The game studio. The brief turns it on when the request is a game; { studio: "game" } forces it.
let GAME = input.studio === 'game'
const WAIT_SECONDS = 540
const MAX_WAIT_ROUNDS = 40

if (!['full', 'plan', 'build', 'preflight'].includes(MODE)) {
  return { ok: false, error: 'Unknown mode "' + MODE + '". Use "full", "plan", "build" or "preflight".' }
}
if ((MODE === 'full' || MODE === 'plan') && !REQUEST) {
  return { ok: false, error: 'Tell the factory what to build: pass the request as text, or as { request: "..." }.' }
}
if (MODE === 'build' && !(input.plan && input.runDir)) {
  return { ok: false, error: 'Build mode needs { plan, runDir } from an earlier run in "plan" mode.' }
}

// Shared state of the run. Filled by preflight.
const S = { home: input.home || FACTORY_HOME, cwd: '', runId: '', runDir: '', seats: {}, threeD: {}, bigFiles: {}, workspace: null }
const attribution = []
const escalations = []
const notes = []

const q = s => '`' + s + '`'
const bullets = items => (items && items.length ? items.map(x => '- ' + x).join('\n') : '- (none)')
const note = msg => {
  notes.push(msg)
  log(msg)
}

// ---------------------------------------------------------------------------
// Schemas

const str = { type: 'string' }
const bool = { type: 'boolean' }
const strs = { type: 'array', items: str }
const obj = (properties, required) => ({ type: 'object', properties, required: required || Object.keys(properties) })

const RELAY = obj({ exitCode: { type: 'number' }, json: str }, ['json'])
const BRIEF = obj({
  stack: str,
  testCommand: str,
  greenfield: bool,
  involves3d: bool,
  game: bool,
  bigFiles: { type: 'array', items: obj({ path: str, lines: { type: 'number' }, why: str }) },
  droppedBigFiles: { type: 'number' },
}, ['stack', 'testCommand', 'greenfield', 'involves3d', 'bigFiles'])
const DIGEST = obj({ ok: bool, digestPath: str })
const DOC = obj({ path: str, summary: str })
const PLAN = obj({
  summary: str,
  testCommand: str,
  features: { type: 'array', items: obj({ id: str, title: str, acceptance: strs }) },
  tasks: {
    type: 'array',
    items: obj({
      id: str,
      featureId: str,
      title: str,
      description: str,
      kind: { type: 'string', enum: ['code', '3d', 'story', 'voice', 'music'] },
      complexity: { type: 'string', enum: ['complex', 'medium', 'simple'] },
      files: strs,
      dependsOn: strs,
      acceptance: strs,
      assetName: str,
      assetOutputDir: str,
      assetBrief: str,
      assetRoute: { type: 'string', enum: ['', 'procedural', 'generated'] },
      textFiles: strs,
      voiceScript: str,
      musicName: str,
      musicOutputDir: str,
      musicBrief: str,
      musicSeconds: { type: 'number' },
    }, ['id', 'featureId', 'title', 'description', 'kind', 'complexity', 'files', 'dependsOn', 'acceptance']),
  },
})
const SIGNOFF = obj({ approve: bool, blocking: strs, notes: str }, ['approve', 'blocking'])
const IMPL = obj({ done: bool, filesChanged: strs, notes: str })
const CHECK = obj({ pass: bool, problems: strs })
const GATE = obj({ ok: bool, ran: str, fixed: strs, summary: str }, ['ok', 'summary'])
const ASSET = obj({ ok: bool, rendered: bool, script: str, preview: str, notes: str }, ['ok', 'rendered', 'notes'])
const ASSET_FINAL = obj({
  ok: bool,
  chosen: { type: 'string', enum: ['fable', 'gemini', 'codex', 'merged'] },
  files: strs,
  preview: str,
  notes: str,
}, ['ok', 'chosen', 'files', 'notes'])
const GENERATED = obj({ ok: bool, files: strs, preview: str, notes: str }, ['ok', 'files', 'notes'])
const TESTS = obj({ testFiles: strs, passing: bool, implBugs: strs, notes: str })
const REGRESSION = obj({ green: bool, command: str, failing: strs, fixed: strs, summary: str }, ['green', 'failing', 'summary'])

// ---------------------------------------------------------------------------
// Plain functions (no agents)

function parseJson(text) {
  if (typeof text !== 'string') return null
  const t = text.trim()
  const a = t.indexOf('{')
  const b = t.lastIndexOf('}')
  if (a === -1 || b <= a) return null
  try {
    const v = JSON.parse(t.slice(a, b + 1))
    return v && typeof v === 'object' ? v : null
  } catch (e) {
    return null
  }
}

// Same arithmetic as checksum() in bridges/lib.mjs. Keep the two in step.
function checksum(text) {
  let sum = 7
  for (let i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) % 2147483647
  return { len: text.length, sum }
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/
const normPath = p => String(p).replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
const badPath = p => typeof p !== 'string' || !p.trim() || /^([A-Za-z]:|[\\/])/.test(p) || p.split(/[\\/]/).includes('..')

/**
 * Put the tasks into waves. A task waits for the tasks it depends on, and two
 * tasks that name the same file never share a wave. Returns null on a cycle.
 */
function schedule(tasks) {
  const done = new Set()
  const left = tasks.slice()
  const waves = []
  while (left.length) {
    const ready = left.filter(t => (t.dependsOn || []).every(d => done.has(d)))
    if (!ready.length) return null
    const wave = []
    const taken = new Set()
    for (const t of ready) {
      const files = (t.files || []).map(normPath)
      if (files.some(f => taken.has(f))) continue
      files.forEach(f => taken.add(f))
      wave.push(t)
    }
    for (const t of wave) {
      done.add(t.id)
      left.splice(left.indexOf(t), 1)
    }
    waves.push(wave)
  }
  return waves
}

const KINDS = ['code', '3d', 'story', 'voice', 'music']

/** True if `task` waits for the task `targetId`, directly or through other tasks. */
function dependsOn(tasks, task, targetId) {
  const seen = new Set()
  const stack = (task.dependsOn || []).slice()
  while (stack.length) {
    const id = stack.pop()
    if (id === targetId) return true
    if (seen.has(id)) continue
    seen.add(id)
    const t = tasks.find(x => x.id === id)
    if (t) stack.push(...(t.dependsOn || []))
  }
  return false
}

function validatePlan(plan) {
  const problems = []
  if (!plan || !Array.isArray(plan.features) || !Array.isArray(plan.tasks)) return ['The plan has no features or no tasks.']
  if (!plan.features.length) problems.push('The plan has no features.')
  if (!plan.tasks.length) problems.push('The plan has no tasks.')
  const featureIds = new Set()
  for (const f of plan.features) {
    if (!ID.test(f.id || '')) problems.push('Feature id ' + JSON.stringify(f.id) + ' must be 1-20 letters, digits, "-" or "_".')
    if (featureIds.has(f.id)) problems.push('Feature id ' + f.id + ' is used twice.')
    featureIds.add(f.id)
    if (!(f.acceptance || []).length) problems.push('Feature ' + f.id + ' has no acceptance criteria.')
  }
  const taskIds = new Set()
  for (const t of plan.tasks) {
    if (!ID.test(t.id || '')) problems.push('Task id ' + JSON.stringify(t.id) + ' must be 1-20 letters, digits, "-" or "_".')
    if (taskIds.has(t.id)) problems.push('Task id ' + t.id + ' is used twice.')
    taskIds.add(t.id)
  }
  for (const t of plan.tasks) {
    if (!featureIds.has(t.featureId)) problems.push('Task ' + t.id + ' names the unknown feature ' + JSON.stringify(t.featureId) + '.')
    for (const d of t.dependsOn || []) {
      if (d === t.id) problems.push('Task ' + t.id + ' depends on itself.')
      else if (!taskIds.has(d)) problems.push('Task ' + t.id + ' depends on the unknown task ' + JSON.stringify(d) + '.')
    }
    for (const f of t.files || []) if (badPath(f)) problems.push('Task ' + t.id + ': file ' + JSON.stringify(f) + ' must be a path inside the project, without "..".')
    if (!KINDS.includes(t.kind)) problems.push('Task ' + t.id + ' has the unknown kind ' + JSON.stringify(t.kind) + '.')
    const owned = (t.files || []).map(normPath)
    for (const f of t.textFiles || []) {
      if (badPath(f)) problems.push('Task ' + t.id + ': text file ' + JSON.stringify(f) + ' must be a path inside the project.')
      else if (!owned.includes(normPath(f))) problems.push('Task ' + t.id + ': text file ' + JSON.stringify(f) + ' must also be listed in its "files".')
    }
    // Text for the player is written by the story seat only: Claude Fable or Gemini Neon.
    if (t.kind !== 'story' && (t.textFiles || []).length) {
      problems.push('Task ' + t.id + ' is a ' + t.kind + ' task but lists text files. Only story tasks own text for the player: move these files to a story task, and let the code refer to the text by key.')
    }
    if (t.kind === '3d') {
      if (!ID.test(t.assetName || '')) problems.push('3D task ' + t.id + ' needs an assetName of 1-20 letters, digits, "-" or "_".')
      if (badPath(t.assetOutputDir)) problems.push('3D task ' + t.id + ' needs an assetOutputDir inside the project.')
      if (!String(t.assetBrief || '').trim()) problems.push('3D task ' + t.id + ' needs an assetBrief.')
    } else if (t.kind === 'voice') {
      if (badPath(t.voiceScript)) problems.push('Voice task ' + t.id + ' needs a voiceScript: the path of a voice script inside the project.')
      else {
        const writer = plan.tasks.find(o => o.kind === 'story' && (o.textFiles || []).map(normPath).includes(normPath(t.voiceScript)))
        if (!writer) problems.push('Voice task ' + t.id + ': the voice script ' + JSON.stringify(t.voiceScript) + ' must be a text file of a story task, so that it is written by the story seat and checked.')
        else if (!dependsOn(plan.tasks, t, writer.id)) problems.push('Voice task ' + t.id + ' must depend on ' + writer.id + ', the story task that writes its voice script.')
      }
    } else if (t.kind === 'music') {
      if (!ID.test(t.musicName || '')) problems.push('Music task ' + t.id + ' needs a musicName of 1-20 letters, digits, "-" or "_".')
      if (badPath(t.musicOutputDir)) problems.push('Music task ' + t.id + ' needs a musicOutputDir inside the project.')
      if (!String(t.musicBrief || '').trim()) problems.push('Music task ' + t.id + ' needs a musicBrief.')
      if (!(t.musicSeconds >= 3 && t.musicSeconds <= 600)) problems.push('Music task ' + t.id + ' needs musicSeconds between 3 and 600.')
    } else if (!(t.files || []).length) {
      problems.push('Task ' + t.id + ' names no files.')
    }
  }
  for (const f of plan.features) {
    if (!plan.tasks.some(t => t.featureId === f.id)) problems.push('Feature ' + f.id + ' has no task.')
  }
  if (!problems.length && !schedule(plan.tasks)) problems.push('The task dependencies form a cycle.')
  return problems
}

/** Which seat a task goes to. Qwen takes simple tasks only while its seat works. */
function laneOf(task) {
  // The kind comes first: a story task never goes to a code model, however it is graded.
  if (task.kind !== 'code') return task.kind
  if (task.complexity === 'complex') return 'opus'
  if (task.complexity === 'medium') return 'sonnet'
  return S.seats.qwen && S.seats.qwen.ok ? 'qwen' : 'sonnet'
}

// One local model, one GPU: everything for Qwen goes through this queue, one at a time.
let qwenQueue = Promise.resolve()
function qwenLane(fn) {
  const p = qwenQueue.then(fn, fn)
  qwenQueue = p.then(() => {}, () => {})
  return p
}

const strikes = { gemini: 0, codex: 0, qwen: 0 }
/** A seat that fails for its own reasons several times in a row is closed for the rest of the run. */
function seatResult(seat, ok, detail) {
  if (ok) {
    strikes[seat] = 0
    return
  }
  strikes[seat]++
  if (strikes[seat] >= LIMITS.seatStrikes && S.seats[seat] && S.seats[seat].ok) {
    S.seats[seat].ok = false
    S.seats[seat].detail = 'closed during the run after ' + strikes[seat] + ' failures in a row. Last: ' + (detail || 'no detail')
    note('The ' + seat + ' seat is closed for the rest of this run: ' + S.seats[seat].detail)
  }
}

// ---------------------------------------------------------------------------
// Bridges: the only way to Gemini Neon, GPT Astra and Qwen

/** A Haiku agent runs one command and returns the JSON line it printed. It does no work itself. */
async function relay(command, label, phaseName) {
  const prompt = [
    'You are a relay. Run one command and report exactly what it printed. Do nothing else.',
    '',
    'Run this command from the project folder, exactly as written:',
    '',
    '    ' + command,
    '',
    'Rules:',
    '- Set the timeout of your shell tool to 600000 ms. The command ends by itself in less than 10 minutes.',
    '- Do not run any other command. Do not read, create or edit files.',
    '- The command reports on work done by another program. Do not do that work, check it or repair it yourself. A report of failure is a valid result: return it as it is.',
    '- The command prints one line of JSON on stdout. Return that line in "json", copied character for character, and the exit code in "exitCode".',
    '- If it printed no JSON line, return an empty string in "json".',
  ].join('\n')
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await agent(prompt, { label: attempt ? label + ' (again)' : label, phase: phaseName, model: 'haiku', effort: 'low', schema: RELAY })
    const parsed = parseJson(r && r.json)
    if (parsed) return parsed
  }
  return null
}

/**
 * Start a bridge as a named background job and collect its receipt. The job
 * name makes the start safe to repeat: a second start with the same name
 * joins the first job. It never runs the model twice.
 */
async function bridge(file, argLine, jobName, label, phaseName) {
  const node = 'node "' + S.home + '/bridges/'
  const job = S.runId + '-' + jobName
  let r = await relay(node + file + '" ' + argLine + ' --detach --job ' + job + ' --wait 90', label, phaseName)
  for (let i = 0; i < MAX_WAIT_ROUNDS && !(r && r.done); i++) {
    r = await relay(node + 'job.mjs" wait --job ' + job + ' --max ' + WAIT_SECONDS, label + ' (waiting ' + (i + 1) + ')', phaseName)
  }
  if (r && r.done && r.receipt && typeof r.receipt === 'object') return r.receipt
  return { ok: false, detail: 'no receipt came back from the bridge' }
}

/**
 * One Qwen job, in its turn. The seat is checked when the turn comes, not when
 * the job is queued, so a seat that closed in the meantime is not called again.
 */
function qwen(task, argLine, jobName, label, phaseName) {
  return qwenLane(async () => {
    if (!S.seats.qwen.ok) return { ok: false, detail: 'the Qwen seat is not available' }
    const r = await bridge('qwen.mjs', task + ' --run ' + S.runDir + ' ' + argLine, 'qwen-' + jobName, label, phaseName)
    seatResult('qwen', r.ok, r.detail)
    return r
  })
}

/**
 * The outside planners: Gemini Neon through the Antigravity CLI and GPT Astra
 * through the Codex CLI. Both plan, review, sign off and model in 3D. A seat
 * that is not available returns null and is never replaced by another model.
 */
const OUTSIDE = ['gemini', 'codex']
async function outside(seat, task, argLine, jobName, label, phaseName) {
  if (!S.seats[seat].ok) return null
  const r = await bridge(seat + '.mjs', task + ' --run ' + S.runDir + (argLine ? ' ' + argLine : ''), seat + '-' + jobName, label, phaseName)
  seatResult(seat, r.ok, r.detail)
  if (!r.ok) note(SEAT_NAME[seat] + ' did not deliver "' + jobName + '": ' + (r.detail || 'no detail'))
  return r
}
const gemini = (task, argLine, jobName, label, phaseName) => outside('gemini', task, argLine, jobName, label, phaseName)

/** Write a JSON value to the blackboard and prove that the file matches it. */
async function persistJson(name, value, phaseName) {
  const text = JSON.stringify(value)
  const want = checksum(text)
  const file = S.runDir + '/' + name
  for (const model of ['haiku', 'sonnet']) {
    const r = await agent(
      [
        'Save one JSON document to a file, exactly as given, and then check it.',
        '',
        '1. Write the file ' + q(file) + ' with the Write tool. Its content is the single line between the markers below: every character, nothing added, nothing reformatted. The markers are not part of the content.',
        '2. Run this command from the project folder: node "' + S.home + '/bridges/blackboard.mjs" sum --run ' + S.runDir + ' --file ' + name,
        '3. Return the JSON line that the command printed in "json", copied character for character, and its exit code in "exitCode".',
        '',
        'Do nothing else.',
        '',
        '<<<JSON',
        text,
        'JSON>>>',
      ].join('\n'),
      { label: 'save ' + name + (model === 'haiku' ? '' : ' (again)'), phase: phaseName, model, effort: 'low', schema: RELAY },
    )
    const got = parseJson(r && r.json)
    if (got && got.len === want.len && got.sum === want.sum) return true
  }
  return false
}

// ---------------------------------------------------------------------------
// Prompts for the Claude seats

const SEAT_NAME = { opus: 'Claude Opus', fable: 'Claude Fable', gemini: 'Gemini Neon', codex: 'GPT Astra', sonnet: 'Claude Sonnet', qwen: 'Qwen', elevenlabs: 'ElevenLabs' }
const namesOf = seats => seats.map(x => SEAT_NAME[x]).join(' and ')
const prompts = () => S.home + '/bridges/prompts'
const teamLine = () =>
  'You are part of the Software Factory: a team of models that plans, builds and tests one request together. ' +
  'The files of this run are in ' + q(S.runDir) + '. The request and the facts about the project are in ' + q(S.runDir + '/brief.md') + '.'

function taskBlock(t) {
  return [
    'Task ' + t.id + ': ' + t.title,
    '',
    t.description,
    '',
    'Files this task owns:',
    bullets(t.files),
    '',
    'Done means:',
    bullets(t.acceptance),
  ].join('\n')
}

function developerRules() {
  return [
    'Rules:',
    '- Other developers are working on other tasks in the same folder at the same time. Create and edit the files this task owns. If the task cannot be done without a change to another existing file, make the smallest change that works and name it in your notes.',
    '- Read the code around your files first, and follow its style and its names.',
    '- Write complete, working code: no placeholders and nothing left for later.',
    '- Do not write the tests for this task. The test phase writes them from the criteria above. You may run the code, the build or a type check to see that your work holds.',
    '- Do not commit, and do not touch ' + q('.factory') + '.',
    '',
    'Return done = true only if every criterion is met. Put anything unfinished, any change outside your files and any doubt in the notes.',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// Preflight

phase('Preflight')
{
  const reuse = MODE === 'build'
  // In preflight mode the check runs in the foreground and leaves no file behind.
  const r = await relay(
    'node "' + S.home + '/bridges/preflight.mjs"' + (MODE === 'preflight' ? ' --no-run' : ' --detach --wait 100' + (reuse ? ' --no-run' : '') + (input.allowWorkspace ? ' --allow-workspace' : '')),
    'check seats',
    'Preflight',
  )
  let pre = r && r.done ? r.receipt : r && r.seats ? r : null
  for (let i = 0; !pre && r && r.job && i < 3; i++) {
    const w = await relay('node "' + S.home + '/bridges/job.mjs" wait --job ' + r.job + ' --max 100', 'check seats (waiting ' + (i + 1) + ')', 'Preflight')
    if (w && w.done) pre = w.receipt
  }
  if (!pre || !pre.ok || !pre.seats) {
    return {
      ok: false,
      error:
        'Preflight did not run. The bridges were expected in "' + S.home + '/bridges". Install them with `node install.mjs` from the software-factory repository, or pass { home: "<folder that holds bridges/>" }.',
      detail: pre && pre.detail ? pre.detail : null,
    }
  }
  if (pre.workspace && !input.allowWorkspace && MODE !== 'preflight') {
    return {
      ok: false,
      error:
        'This folder (' + pre.cwd + ') is not one project: it holds ' + pre.workspace.projects + ' separate repositories (' + pre.workspace.examples.join(', ') + ', ...). ' +
        'The factory would plan across all of them and let its models edit them. Start Claude Code inside the project you want to work on and run the workflow there. ' +
        'To run here anyway, pass { allowWorkspace: true }.',
    }
  }
  S.workspace = pre.workspace || null
  S.home = pre.home
  S.cwd = pre.cwd
  S.seats = pre.seats
  S.threeD = pre.threeD || {}
  S.bigFiles = pre.bigFiles || { maxDigests: 12 }
  S.runDir = reuse ? String(input.runDir).replace(/\\/g, '/').replace(/\/$/, '') : pre.runDir
  S.runId = reuse ? S.runDir.split('/').pop() : pre.runId
  if (!S.seats.elevenlabs) S.seats.elevenlabs = { ok: false, via: 'ElevenLabs API', model: '', detail: 'not checked' }
  // Bridges from before the GPT Astra seat do not report it.
  if (!S.seats.codex) S.seats.codex = { ok: false, via: 'Codex CLI', model: '', detail: 'not checked: the installed bridges are older than this workflow. Run the installer again.' }
  for (const seat of ['gemini', 'codex', 'qwen', 'elevenlabs']) {
    const s = S.seats[seat]
    log(SEAT_NAME[seat] + ' (' + s.via + ', ' + s.model + '): ' + (s.ok ? 'ready' : 'NOT AVAILABLE. ' + s.detail))
  }
  for (const seat of OUTSIDE) if (!S.seats[seat].ok) notes.push(SEAT_NAME[seat] + ' was not available, so its seat stayed empty: ' + S.seats[seat].detail)
  if (!S.seats.qwen.ok) notes.push('Qwen was not available, so its work went to Sonnet: ' + S.seats.qwen.detail)
}

if (MODE === 'preflight') {
  return { ok: true, mode: MODE, home: S.home, project: S.cwd, workspace: S.workspace, seats: S.seats, threeD: S.threeD }
}

// ---------------------------------------------------------------------------
// Plan

let plan = null
let dissent = []

if (MODE !== 'build') {
  phase('Brief')
  const brief = await agent(
    [
      'You prepare the brief that the planners will work from. They read it before anything else, so it must be accurate. Do not plan the work and do not change any project file.',
      '',
      'The request, in the words of the user:',
      '',
      '<request>',
      REQUEST,
      '</request>',
      '',
      'Steps:',
      '1. Run this command from the project folder. It lists the big text files of the project as JSON: node "' + S.home + '/bridges/scan.mjs"',
      '2. Look at the project: the top-level layout, the README, the manifest files, how the tests are run. Do not read a file from the big-file list in full; search inside it if you must.',
      '3. Write ' + q(S.runDir + '/brief.md') + ' with these sections:',
      '   - Request: the text above, word for word.',
      '   - Project: what it is, the languages and frameworks, the layout. For an empty folder, say that this is a new project.',
      '   - Build and test: the commands you found, or "none found".',
      '   - Conventions and constraints: rules from the README or other project documents that the work must respect.',
      '   - Big files: the files from the list that matter for this request, with their line counts. Say that their digests are in ' + q(S.runDir + '/digests/') + '.',
      '   - 3D work: whether the request needs a 3D model, and which.',
      '   - Game: whether the request is to make or extend a video game, and what the game needs besides code: a story, 3D assets, voices, music.',
      '4. Return the facts below. Return game = true only for a video game.',
      '',
      'For bigFiles, return only files that a planner must understand for this request, the most relevant first, at most ' + S.bigFiles.maxDigests + '. Put the number of other relevant big files that you left out in droppedBigFiles. For testCommand, return the one command that runs the whole test suite, or an empty string if the project has none.',
    ].join('\n'),
    { label: 'brief', phase: 'Brief', model: 'haiku', schema: BRIEF },
  )
  if (!brief) return { ok: false, error: 'The brief could not be written.', runDir: S.runDir }
  GAME = GAME || Boolean(brief.game)
  if (GAME) log('This is a game: the game studio is open (story, 3D, voices, music).')
  // The planners of a game also read the studio guide. The outside planners get it through their bridges.
  const studioLine = GAME ? ' This request is for a game: read ' + q(prompts() + '/game-studio.md') + ' as well. It says how the factory makes the story, the 3D assets, the voices and the music, and how to plan them.' : ''
  const gameFlag = GAME ? '--game' : ''
  if (brief.droppedBigFiles) note(brief.droppedBigFiles + ' more big files looked relevant but were not digested (limit ' + S.bigFiles.maxDigests + ').')

  phase('Digest')
  const bigFiles = brief.bigFiles.slice(0, S.bigFiles.maxDigests)
  if (brief.bigFiles.length > bigFiles.length) note((brief.bigFiles.length - bigFiles.length) + ' big files were over the digest limit and were not digested.')
  const digests = (
    await pipeline(bigFiles, (f, _f, i) => {
      const digestPath = S.runDir + '/digests/' + String(i + 1).padStart(2, '0') + '-' + f.path.replace(/[^A-Za-z0-9]+/g, '-').slice(-60) + '.md'
      return agent(
        [
          'Read one big file from start to end and write a digest of it. The planners of a software project will not read the file: they will plan from your digest. What you leave out, they will not know.',
          '',
          'The file: ' + q(f.path) + (f.lines ? ' (' + f.lines + ' lines)' : ''),
          'Why it matters: ' + (f.why || 'it is relevant to the request'),
          '',
          'The request the planners are working on:',
          '',
          '<request>',
          REQUEST,
          '</request>',
          '',
          'Read the whole file in consecutive parts. Do not skip a part and do not stop early. Then write ' + q(digestPath) + ' with these sections:',
          '- What this file is: two or three sentences.',
          '- Map: its sections, classes and functions, each with its line range.',
          '- What matters for the request: the parts that the request touches, with line ranges, exact names and signatures.',
          '- Rules and traps: what a change must not break, and what is easy to get wrong here.',
          '- Safe to ignore: the parts a planner does not need.',
          '',
          'Copy names exactly. Where you are not sure, say so; do not guess. Keep the digest under 150 lines. Change no other file.',
        ].join('\n'),
        { label: 'digest ' + f.path.split('/').pop(), phase: 'Digest', model: 'haiku', schema: DIGEST },
      ).then(d => (d && d.ok ? { path: f.path, digestPath } : null))
    })
  ).filter(Boolean)
  if (digests.length < bigFiles.length) note((bigFiles.length - digests.length) + ' of ' + bigFiles.length + ' big files could not be digested.')
  const digestList = digests.length
    ? 'Digests of the big files. Plan from these; do not read the big files whole:\n' + digests.map(d => '- ' + q(d.path) + ': ' + q(d.digestPath)).join('\n')
    : 'No big files needed a digest.'

  // --- Four planners, each alone --------------------------------------------
  phase('Plan')
  const claudePlanner = seat => () =>
    agent(
      [
        teamLine(),
        '',
        'You are ' + SEAT_NAME[seat] + ', one of the planners. Your instructions are in ' + q(prompts() + '/planning.md') + '. Read them first, then the brief.' + studioLine,
        '',
        digestList,
        '',
        'Write your plan to ' + q(S.runDir + '/plans/' + seat + '.md') + '. That is the only file you may create. Do not read the other files in ' + q(S.runDir + '/plans') + ': each planner works alone at this stage.',
        '',
        'Return the path of your plan and a summary of your approach in three sentences.',
      ].join('\n'),
      { label: 'plan: ' + SEAT_NAME[seat], phase: 'Plan', model: seat, schema: DOC },
    ).then(d => (d ? { seat, path: S.runDir + '/plans/' + seat + '.md', summary: d.summary } : null))
  const drafted = await parallel([
    claudePlanner('opus'),
    claudePlanner('fable'),
    ...OUTSIDE.map(seat => () => outside(seat, 'plan', gameFlag, 'plan', 'plan: ' + SEAT_NAME[seat], 'Plan').then(r => (r && r.ok ? { seat, path: r.path, summary: '' } : null))),
  ])
  const plans = drafted.filter(Boolean)
  for (const seat of ['opus', 'fable']) if (!plans.some(p => p.seat === seat)) note(SEAT_NAME[seat] + ' did not deliver a plan.')
  if (!plans.length) return { ok: false, error: 'No planner delivered a plan.', runDir: S.runDir, seats: S.seats, notes }
  log('Plans written by: ' + plans.map(p => SEAT_NAME[p.seat]).join(', '))

  // --- Each planner reviews the other plans ---------------------------------
  phase('Cross-review')
  const othersOf = seat => plans.filter(p => p.seat !== seat)
  const claudeReviewer = seat => () =>
    agent(
      [
        teamLine(),
        '',
        'You are ' + SEAT_NAME[seat] + ', one of the planners. Review the plans of the other planners. Your instructions are in ' + q(prompts() + '/reviewing.md') + '. Read them first.' + studioLine,
        '',
        'The plans to review:',
        othersOf(seat).map(p => '- ' + SEAT_NAME[p.seat] + ': ' + q(p.path)).join('\n'),
        '',
        digestList,
        '',
        'Write your review to ' + q(S.runDir + '/reviews/' + seat + '.md') + '. That is the only file you may create.',
        '',
        'Return the path of your review and its main conclusion in three sentences.',
      ].join('\n'),
      { label: 'review by ' + SEAT_NAME[seat], phase: 'Cross-review', model: seat, schema: DOC },
    ).then(d => (d ? { seat, path: S.runDir + '/reviews/' + seat + '.md' } : null))
  const reviewers = []
  for (const seat of ['opus', 'fable']) if (othersOf(seat).length) reviewers.push(claudeReviewer(seat))
  for (const seat of OUTSIDE) {
    if (othersOf(seat).length) reviewers.push(() => outside(seat, 'review', gameFlag, 'review', 'review by ' + SEAT_NAME[seat], 'Cross-review').then(r => (r && r.ok ? { seat, path: r.path } : null)))
  }
  const reviews = (await parallel(reviewers)).filter(Boolean)
  if (plans.length < 2) note('Only one plan was delivered, so there was little to cross-review.')
  log('Reviews written by: ' + (reviews.map(p => SEAT_NAME[p.seat]).join(', ') || 'nobody'))

  // --- Fable merges; Opus, Gemini Neon and GPT Astra sign off ----------------
  phase('Synthesize')
  const planRules = [
    'Rules for the structured plan that you return. A program reads it, so it must be exact:',
    '- Feature ids are F1, F2, ... and task ids are T1, T2, ...',
    '- Every task belongs to one feature, and every feature has at least one task and acceptance criteria that a test can check.',
    '- "files" holds the files the task creates or edits, as paths from the project root with forward slashes. Tasks that list the same file never run at the same time, so list every file a task edits.',
    '- "dependsOn" holds the ids of the tasks that must be finished first. Add a dependency only where it is real: tasks without one run in parallel.',
    '- A task is small enough for one developer to finish in one sitting. Its description must be complete by itself: the developer reads the task, not the discussion.',
    '- "complexity" decides who builds the task. complex: design across the system, concurrency, security, a hard algorithm or large unknowns (Claude Opus). medium: well-specified work across several files (Claude Sonnet). simple: a contained change in one or two files with a specification so clear that a small local model can do it without asking anything (Qwen).',
    '- "kind" decides who does the task, before its complexity. "code": the software. "3d": a 3D model. "story": the storyline and every text the player reads or hears. "voice": recorded voice lines. "music": a piece of music. Use "story", "voice" and "music" only for a game.',
    '- A 3D task also needs assetName (letters, digits, "-" and "_" only), assetOutputDir (a folder in the project) and assetBrief: the shape, the size in metres, the style, the materials, the triangle budget and the engine it is for, complete enough to model from. Give assetRoute: "procedural" for a Blender script (hard surfaces, simple shapes), or "generated" for the local image-to-3D generators (creatures, characters, organic shapes). Its "files" stays empty.',
    '- A story task lists every file it writes in "files". In "textFiles" it lists those of them that hold text for the player: dialogue, interface strings, voice scripts. A design document such as a story outline is in "files" only. Only story tasks may have "textFiles": all text for the player is in data files that story tasks own, and code refers to it by key.',
    '- A voice task gives "voiceScript": the path of a voice script that a story task lists in its "textFiles". It depends on that story task. Its "files" stays empty.',
    '- A music task gives musicName (letters, digits, "-" and "_" only), musicOutputDir, musicSeconds (3 to 600) and musicBrief: where the piece plays, the mood, the instruments, the tempo, whether it loops. Its "files" stays empty.',
    '- Leave the fields of the other kinds empty.',
    '- "testCommand" is the one command that runs the whole test suite. If the project has no tests yet, include a task that sets the test runner up, and give the command that will then work.',
    '- Do not add tasks that only write tests: the factory writes the tests for each feature after the build.',
  ].join('\n')
  const synthesize = (model, extra) =>
    agent(
      [
        teamLine(),
        '',
        'You hold the pen for the final plan. The planners wrote plans and reviewed each other. Merge their work into the one plan that the team will build from.',
        '',
        'The plans:',
        plans.map(p => '- ' + SEAT_NAME[p.seat] + ': ' + q(p.path)).join('\n'),
        '',
        'The reviews:',
        reviews.length ? reviews.map(p => '- by ' + SEAT_NAME[p.seat] + ': ' + q(p.path)).join('\n') : '- (none were delivered)',
        '',
        digestList,
        '',
        'How to merge:',
        '- Read everything above, and check claims against the project where the planners disagree.',
        '- Decide every point that a review marks as BLOCKING: accept it, or reject it with your reason.',
        '- Choose the strongest plan as the base and bring in the better parts of the others. Do not average them.',
        '',
        GAME ? 'This is a game. The kinds of task and the rules for story, 3D, voice and music are in ' + q(prompts() + '/game-studio.md') + '. Read it. The plan says what story must exist; it does not contain the plot or any line of dialogue.\n' : '',
        'Write the final plan to ' + q(S.runDir + '/PLAN.md') + ', with the six headings from ' + q(prompts() + '/planning.md') + ' and a seventh, "Decisions on the reviews", that lists each blocking point and what you decided. Create no other file.',
        '',
        'Then return the same plan as structured data.',
        '',
        planRules,
        extra || '',
      ].join('\n'),
      { label: 'final plan' + (model === 'fable' ? '' : ' (' + SEAT_NAME[model] + ')'), phase: 'Synthesize', model, schema: PLAN },
    )
  plan = await synthesize('fable')
  if (!plan) {
    note('Claude Fable did not deliver the final plan, so Claude Opus wrote it.')
    plan = await synthesize('opus')
  }
  if (!plan) return { ok: false, error: 'The final plan could not be written.', runDir: S.runDir, seats: S.seats, notes }

  const revise = (reason, problems) =>
    agent(
      [
        teamLine(),
        '',
        'You wrote the final plan in ' + q(S.runDir + '/PLAN.md') + '. ' + reason,
        '',
        bullets(problems),
        '',
        'Correct the plan. Change only what these points need. Update ' + q(S.runDir + '/PLAN.md') + ', then return the complete corrected plan as structured data: all features and all tasks, not only the ones you changed.',
        '',
        'This is the structured plan you returned before:',
        '',
        JSON.stringify(plan),
        '',
        planRules,
      ].join('\n'),
      { label: 'revise plan', phase: 'Synthesize', model: 'fable', schema: PLAN },
    )

  for (let i = 0, problems = validatePlan(plan); problems.length; i++, problems = validatePlan(plan)) {
    if (i >= 2) return { ok: false, error: 'The final plan is not consistent.', problems, runDir: S.runDir, notes }
    log('The plan has ' + problems.length + ' consistency problems; sending it back.')
    plan = (await revise('A program checked the structured plan and found that it is not consistent:', problems)) || plan
  }

  for (let round = 0; ; round++) {
    if (!(await persistJson('plan.json', plan, 'Synthesize'))) {
      return { ok: false, error: 'plan.json could not be saved faithfully to the run folder.', runDir: S.runDir, notes }
    }
    const [opusVote, ...outsideVotes] = await parallel([
      () =>
        agent(
          [
            teamLine(),
            '',
            'You are Claude Opus, one of the planners. The plans and reviews have been merged into the final plan in ' + q(S.runDir + '/PLAN.md') + '. Decide whether the work can start from it.',
            '',
            'Check: Does it meet every requirement in the brief? Is there a mistake that would make the build fail or produce the wrong thing? Does every feature have acceptance criteria that a test can check? Could two tasks without a dependency between them edit the same file? Is any task graded "simple" that a small local model could not do from its description alone?',
            '',
            GAME ? 'This is a game. The rules for its story, 3D, voice and music tasks are in ' + q(prompts() + '/game-studio.md') + '. Block if a code task would contain text for the player, if a voice task does not depend on the story task that writes its script, or if the plan itself writes plot or dialogue.\n' : '',
            'The plan has no tasks that write tests, and that is correct: after the build, the factory writes the tests of every feature from its acceptance criteria. Do not block for missing test tasks.',
            '',
            'Block only for a problem that would make the result wrong. A difference of taste is not a reason to block. For each blocking problem, give the problem and the change that fixes it. Do not change any file.',
          ].join('\n'),
          { label: 'sign-off: Claude Opus', phase: 'Synthesize', model: 'opus', schema: SIGNOFF },
        ),
      ...OUTSIDE.map(seat => () => outside(seat, 'signoff', gameFlag, 'signoff-' + (round + 1), 'sign-off: ' + SEAT_NAME[seat], 'Synthesize')),
    ])
    const blocking = []
    if (opusVote && !opusVote.approve) for (const b of opusVote.blocking) blocking.push('Claude Opus: ' + b)
    OUTSIDE.forEach((seat, i) => {
      const vote = outsideVotes[i]
      if (vote && vote.ok && vote.verdict === 'BLOCK') for (const b of vote.blocking || []) blocking.push(SEAT_NAME[seat] + ': ' + b)
    })
    if (!opusVote) note('Claude Opus did not give a sign-off in round ' + (round + 1) + '.')
    if (!blocking.length) {
      log('The plan is signed off.')
      break
    }
    if (round >= LIMITS.planRevisions) {
      dissent = blocking
      note('The plan goes ahead with ' + blocking.length + ' objections that were not resolved. They are listed under "dissent".')
      break
    }
    log(blocking.length + ' blocking objections; Fable revises the plan.')
    const revised = await revise('The other planners reviewed it and will not sign it off until these points are settled. Accept each one, or keep your plan and add your reason to "Decisions on the reviews":', blocking)
    if (revised && !validatePlan(revised).length) plan = revised
    else {
      dissent = blocking
      note('The revision of the plan failed, so the plan goes ahead as it was, with ' + blocking.length + ' open objections.')
      break
    }
  }
} else {
  plan = input.plan
  const problems = validatePlan(plan)
  if (problems.length) return { ok: false, error: 'The plan passed to build mode is not consistent.', problems }
  if (!(await persistJson('plan.json', plan, 'Preflight'))) {
    return { ok: false, error: 'plan.json could not be saved to ' + S.runDir + '. Does that run folder exist?' }
  }
}

if (MODE === 'plan') {
  return {
    ok: true,
    mode: MODE,
    runDir: S.runDir,
    planPath: S.runDir + '/PLAN.md',
    plan,
    dissent,
    seats: S.seats,
    notes,
    next: 'Show the user ' + S.runDir + '/PLAN.md. To build it, run this workflow again with { mode: "build", runDir, plan } taken from this result.',
  }
}

// ---------------------------------------------------------------------------
// Implement

phase('Implement')
const planPath = S.runDir + '/PLAN.md'
const assets = []

const record = (task, seat, ok, extra) => {
  const at = attribution.findIndex(a => a.taskId === task.id)
  if (at !== -1) attribution.splice(at, 1)
  attribution.push(Object.assign({ taskId: task.id, title: task.title, kind: task.kind, complexity: task.kind === 'code' ? task.complexity : task.kind, seat, ok }, extra || {}))
}

// Text for the player belongs to the story seat. Everyone else is told to leave it alone.
const storyTasks = plan.tasks.filter(t => t.kind === 'story')
const textFiles = [...new Set(storyTasks.flatMap(t => t.textFiles || []))]
const handsOffText = () =>
  textFiles.length
    ? '- The text for the player is in these files, which the story writers own: ' + textFiles.join(', ') + '. Read them, and refer to the text by its key. Do not edit them and do not put a sentence for the player in code. If a text is missing or wrong, say so in your notes.'
    : ''

async function implementClaude(task, seat, extra) {
  const r = await agent(
    [
      teamLine(),
      '',
      'You are the developer for one task of the plan in ' + q(planPath) + '. Read the parts of the plan that concern your task, then do it.',
      '',
      taskBlock(task),
      '',
      extra || '',
      developerRules(),
      handsOffText(),
    ].join('\n'),
    { label: task.id + ' ' + SEAT_NAME[seat].replace('Claude ', '') + ': ' + task.title, phase: 'Implement', model: seat, schema: IMPL },
  )
  return r || { done: false, filesChanged: [], notes: 'the agent did not finish' }
}

async function implementQwen(task) {
  const escalate = async reason => {
    escalations.push({ taskId: task.id, from: 'qwen', to: 'sonnet', reason })
    log(task.id + ': handed from Qwen to Sonnet. ' + reason)
    const r = await implementClaude(
      task,
      'sonnet',
      'This task first went to a small local model. ' + reason + ' Its partial work may be in the files. Read what is there, keep what is right and finish the task properly.' +
        ' If ' + q(S.runDir + '/feedback/' + task.id + '.md') + ' exists, it holds the findings of the reviewer.\n',
    )
    record(task, 'sonnet', r.done, { intended: 'qwen', escalated: reason, files: r.filesChanged, notes: r.notes })
  }
  let receipt = await qwen('implement', '--task-id ' + task.id, 'impl-' + task.id, task.id + ' Qwen: ' + task.title, 'Implement')
  for (let attempt = 0; ; attempt++) {
    if (!receipt.ok) return escalate('Qwen did not do it: ' + (receipt.detail || 'no detail') + '.')
    const check = await agent(
      [
        teamLine(),
        '',
        'A small local model (Qwen) did the task below. Check its work. You are the reviewer: do not correct anything yourself.',
        '',
        taskBlock(task),
        '',
        'Files that changed while it worked:',
        bullets(receipt.filesTouched),
        receipt.outsidePlan && receipt.outsidePlan.length ? '\nOf these, the task does not own: ' + receipt.outsidePlan.join(', ') + '. Check that these changes are needed and harmless.' : '',
        '',
        'Read the files. Run a build, a type check or the code itself where that is quick. Be strict about correctness and completeness: a missed criterion, a placeholder, code that cannot run, or a change that breaks another part of the project is a failure. Be lenient about style.',
        '',
        'If the work passes, return pass = true. If not, write ' + q(S.runDir + '/feedback/' + task.id + '.md') + ' for the developer: a numbered list where each item names the file and line, what is wrong and what is required. Then return pass = false with the same problems. Create no other file.',
      ].join('\n'),
      { label: task.id + ' check Qwen', phase: 'Implement', model: 'sonnet', schema: CHECK },
    )
    if (check && check.pass) {
      record(task, 'qwen', true, { files: receipt.filesTouched, checkedBy: 'sonnet', attempts: attempt + 1 })
      return
    }
    if (!check) return escalate('Its work could not be checked.')
    if (attempt >= LIMITS.qwenRetries) return escalate('Its work did not pass review after ' + (attempt + 1) + ' attempts: ' + check.problems.slice(0, 3).join(' | '))
    receipt = await qwen('fix', '--task-id ' + task.id, 'fix-' + task.id + '-' + (attempt + 1), task.id + ' Qwen correction ' + (attempt + 1), 'Implement')
  }
}

async function model3d(task) {
  const dir = S.runDir + '/assets/' + task.id
  const blender = S.threeD.blender
  const assetLines = [
    'The asset:',
    '- Name: ' + task.assetName,
    '- Task: ' + task.title,
    '- Brief: ' + task.assetBrief,
    '- Done means:',
    bullets(task.acceptance),
  ].join('\n')
  const blenderLine = blender
    ? 'Blender is installed at "' + blender + '". Run your script with the command from the contract.'
    : 'Blender was not found on this machine, so the script cannot be run here. Write it with extra care and say in your notes that it has not been run.'

  // Who else models this asset: the outside seats that work at this moment.
  const others = OUTSIDE.filter(seat => S.seats[seat].ok)
  const [mine, ...theirs] = await parallel([
    () =>
      agent(
        [
          teamLine(),
          '',
          others.length
            ? 'You are Claude Fable, one of ' + (others.length + 1) + ' 3D modellers. ' + namesOf(others) + (others.length > 1 ? ' model' : ' models') + ' the same asset at the same time, each alone. Afterwards the versions are compared and the best of them becomes the final asset.'
            : 'You are Claude Fable, the 3D modeller of this asset.',
          '',
          assetLines,
          '',
          'Write a Blender Python script that builds this asset. The contract for the script is in ' + q(prompts() + '/blender-contract.md') + '. Read it first and follow it exactly.',
          '',
          'Save the script as ' + q(dir + '/fable/build.py') + ' and use ' + q(dir + '/fable') + ' as its output folder. ' + blenderLine,
          '',
          'When the script has run, open preview.png and look at it. Compare what you see with the brief: the proportions, the silhouette, the parts, the materials. Improve the script and render again until the asset matches the brief, up to four rounds. Create files only in ' + q(dir + '/fable') + '.',
          '',
          'Return ok = true if the script is complete, rendered = true if Blender ran it without an error, the paths of the script and the preview, and in the notes what you built and what is still weak.',
        ].join('\n'),
        { label: task.id + ' 3D Fable: ' + task.assetName, phase: 'Implement', model: 'fable', schema: ASSET },
      ),
    ...OUTSIDE.map(seat => () => outside(seat, 'model3d', '--task-id ' + task.id, 'model3d-' + task.id, task.id + ' 3D ' + SEAT_NAME[seat] + ': ' + task.assetName, 'Implement')),
  ])
  const fableOk = Boolean(mine && mine.ok)
  const delivered = OUTSIDE.filter((seat, i) => theirs[i] && theirs[i].ok)
  const versionOf = seat => theirs[OUTSIDE.indexOf(seat)]
  if (!fableOk && !delivered.length) {
    record(task, ['fable'].concat(others).join(' + '), false, { notes: 'no modeller delivered a script' })
    assets.push({ taskId: task.id, name: task.assetName, ok: false, notes: 'No modeller delivered a working script.' })
    return
  }
  // The other modellers review the script of Fable. GPT Astra is also shown its render.
  const critiques = fableOk
    ? await parallel(OUTSIDE.map(seat => () => outside(seat, 'review3d', '--task-id ' + task.id, 'review3d-' + task.id, task.id + ' ' + SEAT_NAME[seat] + ' reviews Fable', 'Implement')))
    : []
  const reviewedBy = OUTSIDE.filter((seat, i) => critiques[i] && critiques[i].ok)

  const final = await agent(
    [
      teamLine(),
      '',
      'You are Claude Fable. Finish a 3D asset from the work of its modellers: you, ' + namesOf(OUTSIDE) + '.',
      '',
      assetLines,
      '',
      'What exists:',
      fableOk ? '- Your version: ' + q(dir + '/fable/build.py') + (mine.rendered ? ', with its render ' + q(dir + '/fable/preview.png') : ' (not rendered)') : '- Your version: not delivered.',
      OUTSIDE.map(seat => {
        const v = versionOf(seat)
        return v && v.ok
          ? '- The version of ' + SEAT_NAME[seat] + ': ' + q(v.script || dir + '/' + seat + '/build.py') + (v.rendered ? ', with its render ' + q(v.preview || dir + '/' + seat + '/preview.png') : ' (not rendered: ' + (v.detail || 'Blender was not available') + ')')
          : '- The version of ' + SEAT_NAME[seat] + ': not delivered' + (S.seats[seat].ok ? '.' : ' (its seat is not available in this run).')
      }).join('\n'),
      reviewedBy.map(seat => '- The review of your script by ' + SEAT_NAME[seat] + ': ' + q(critiques[OUTSIDE.indexOf(seat)].path)).join('\n'),
      '',
      'Open every render and read every script. Judge them against the brief, not against each other, and judge the versions of the other modellers as fairly as your own. Then write the final script: take the best version as the base and bring in what the others do better. Act on each point of the reviews that is right.',
      '',
      'The contract for the script is in ' + q(prompts() + '/blender-contract.md') + '. Save the final script as ' + q(dir + '/final/build.py') + '. ' + blenderLine,
      'Run it with the output folder ' + q(task.assetOutputDir) + ' in the project, so that ' + q(task.assetOutputDir + '/' + task.assetName + '.glb') + ' and preview.png are written there. Look at the render and correct the script until the asset matches the brief. Copy the final script to ' + q(task.assetOutputDir + '/' + task.assetName + '.build.py') + ' so that the asset can be built again. If the brief asks for another format too, export it as well.',
      '',
      'Return chosen = "fable", "gemini" (Gemini Neon), "codex" (GPT Astra) or "merged" for the base you used, the files you wrote in the project, the path of the final preview, and in the notes what you took from each version and what is still weak.',
    ].join('\n'),
    { label: task.id + ' 3D final: ' + task.assetName, phase: 'Implement', model: 'fable', schema: ASSET_FINAL },
  )
  const ok = Boolean(final && final.ok)
  const seats = (fableOk ? ['fable'] : []).concat(delivered)
  record(task, seats.join(' + '), ok, { files: final ? final.files : [], notes: final ? final.notes : 'the final pass did not finish', chosen: final ? final.chosen : null })
  // A modeller that did not deliver leaves the asset to the ones that did.
  const left = seats.length > 1 ? seats.join(' + ') : seats[0] + ' alone'
  for (const seat of OUTSIDE) {
    if (delivered.includes(seat)) continue
    const v = versionOf(seat)
    escalations.push({ taskId: task.id, from: seat, to: left, reason: v ? v.detail || 'no script' : 'the ' + SEAT_NAME[seat] + ' seat is not available' })
  }
  assets.push({
    taskId: task.id,
    name: task.assetName,
    route: 'procedural',
    ok,
    outputDir: task.assetOutputDir,
    files: final ? final.files : [],
    preview: final ? final.preview || null : null,
    chosen: final ? final.chosen : null,
    modelledBy: seats,
    reviewedBy,
    reviewedByGemini: reviewedBy.includes('gemini'),
    brief: task.assetBrief,
    notes: final ? final.notes : 'The final pass did not finish.',
  })
}

// ---------------------------------------------------------------------------
// The game studio: story, game text, voices, music, generated 3D

const gates = []
const voices = []
const music = []
const guide = () => q(prompts() + '/game-writing.md')

// One ElevenLabs account: its calls go one at a time.
let elevenQueue = Promise.resolve()
function elevenLane(fn) {
  const p = elevenQueue.then(fn, fn)
  elevenQueue = p.then(() => {}, () => {})
  return p
}

/**
 * The story seat. Claude Fable writes, Gemini Neon reviews, Fable revises. If
 * Fable does not deliver, Gemini Neon writes. No other model ever takes it: if
 * both fail, the task fails.
 */
async function writeStory(task) {
  const texts = task.textFiles || []
  const first = await agent(
    [
      teamLine(),
      '',
      'You are Claude Fable, the writer of this game. Write the files of one story task. The story and every word the player reads or hears are the work of the story writers: no other model in the team writes them.',
      '',
      taskBlock(task),
      '',
      texts.length ? 'Of these files, the player reads or hears the text in:\n' + bullets(texts) : 'None of these files is shown to the player: they are for the team.',
      '',
      'Before you write:',
      '- Read the writing guide ' + guide() + '. A program checks every text file against it and rejects a file with a single fault. The guide also says what a reviewer will check.',
      '- If one of your files is a voice script, read ' + q(prompts() + '/voice-script.md') + ' for its form.',
      '- Read the parts of the plan in ' + q(planPath) + ' about the story and about what the other tasks need from it. Code will refer to your text by key, so use the keys and the structure the plan gives.',
      '- Read the story files that already exist in the project, and stay consistent with them.',
      '',
      'Rules:',
      '- Create and edit only the files of this task. A JSON file must be valid JSON.',
      '- Write the real text, complete. No placeholders and nothing left for later.',
      '- Do not commit, and do not touch ' + q('.factory') + '.',
      '',
      'Return done = true only if every file is written and every criterion is met, the files you wrote, and in the notes anything another task must know.',
    ].join('\n'),
    { label: task.id + ' story, Fable: ' + task.title, phase: 'Studio', model: 'fable', schema: IMPL },
  )

  if (first && first.done) {
    const review = await gemini('storyreview', '--task-id ' + task.id, 'storyreview-' + task.id, task.id + ' story review, Gemini Neon', 'Studio')
    const reviewed = Boolean(review && review.ok)
    const second = await agent(
      [
        teamLine(),
        '',
        'You are Claude Fable, the writer of this game. You wrote the files of this story task:',
        '',
        taskBlock(task),
        '',
        reviewed
          ? 'Gemini Neon, the second writer, reviewed them. The review is in ' + q(review.path) + '. Read it. Act on every point that is right. Where you keep your version, know why.'
          : 'No second writer was available to review them. So read them again as an editor who did not write them.',
        '',
        'Then go through every text file line by line against the writing guide ' + guide() + ', above all the part "What a reviewer checks". Rewrite each line that fails it. Restate the sentence: do not swap one mark for another or one stock word for its synonym.',
        '',
        'Edit only the files of this task, keep every key and structure, and keep JSON valid. Return done = true when the files are final, the files you changed, and what you changed in the notes.',
      ].join('\n'),
      { label: task.id + ' story revision, Fable', phase: 'Studio', model: 'fable', schema: IMPL },
    )
    if (!reviewed) escalations.push({ taskId: task.id, from: 'gemini', to: 'fable alone', reason: review ? review.detail || 'no review' : 'the Gemini seat is not available' })
    record(task, 'fable', true, { reviewedBy: reviewed ? 'gemini' : null, revised: Boolean(second && second.done), files: first.filesChanged, notes: first.notes })
    return
  }

  // Fable did not deliver. The only other writer is Gemini Neon.
  const r = await gemini('story', '--task-id ' + task.id, 'story-' + task.id, task.id + ' story, Gemini Neon: ' + task.title, 'Studio')
  if (r && r.ok) {
    escalations.push({ taskId: task.id, from: 'fable', to: 'gemini', reason: 'Claude Fable did not deliver the story files' })
    record(task, 'gemini', true, { intended: 'fable', files: r.filesWritten })
    return
  }
  record(task, 'none', false, {
    intended: 'fable',
    notes: 'Neither Claude Fable nor Gemini Neon delivered the story' + (r && r.detail ? ' (' + r.detail + ')' : '') + '. No other model may write it, so the task is not done.',
  })
}

/**
 * Check game text with the program, and have the story seat correct it until
 * it passes. Returns { clean, rounds, lint, why }.
 */
async function textGate(tasks, name) {
  const ids = tasks.map(t => t.id).join(',')
  const files = [...new Set(tasks.flatMap(t => t.textFiles || []))]
  // The rules that were off at the first look. A rule that goes off later was not switched off by the user.
  let firstRulesOff = null
  const out = r => Object.assign(r, { firstRulesOff: firstRulesOff || [] })
  for (let round = 1; ; round++) {
    const lint = await bridge('prose-lint.mjs', '--run ' + S.runDir + ' --tasks ' + ids, 'lint-' + name + '-' + round, 'game text check, ' + name + (round > 1 ? ' (after correction ' + (round - 1) + ')' : ''), 'Studio')
    if (firstRulesOff === null) firstRulesOff = lint.rulesOff || []
    if (lint.ok) return out({ clean: true, rounds: round, lint })
    if (!lint.report) return out({ clean: false, rounds: round, lint, why: lint.detail || lint.error || 'the check did not run' })
    if (round > LIMITS.textRounds) return out({ clean: false, rounds: round, lint, why: (lint.findings || 0) + ' findings remain after ' + LIMITS.textRounds + ' corrections' })
    log('Game text, ' + name + ': ' + (lint.findings || 0) + ' findings' + ((lint.missing || []).length ? ', ' + lint.missing.length + ' files missing' : '') + '. The story seat corrects them.')
    const fixed = await agent(
      [
        teamLine(),
        '',
        'You are Claude Fable, the editor of the text of this game. A program checked the text files and found faults. Its report is in ' + q(lint.report) + '. Read it: it lists each fault, where it is, and what to do.',
        '',
        'The text files:',
        bullets(files),
        '',
        'How to correct:',
        '- Correct every fault under "Must be corrected". For each point under "Look at these", decide: correct it if it is a reflex and not a choice.',
        '- Restate the sentence. Do not swap one mark for another or one stock word for its synonym: the fault is in the shape of the sentence. The writing guide is ' + guide() + '.',
        '- Change nothing else. Keep every key, id and structure. Keep the meaning, and the voice of each character.',
        '- If a single word the report rejects names a real thing in the world of the game, such as a tapestry that hangs in a hall, you may allow that word for this project. Add it to "allow" in ' + q('software-factory.prose.json') + ' in the project folder, in the form the guide shows, with the reason. That file excuses single words only. Never add anything to its "off" list: only the user switches a rule off, and the run reports that list.',
        '- If the report says a file is missing, do not invent it. Say so in your notes.',
        '',
        'Return done = true when you have corrected the files, the files you changed, and notes.',
      ].join('\n'),
      { label: 'game text correction ' + round + ', Fable: ' + name, phase: 'Studio', model: 'fable', schema: IMPL },
    )
    if (fixed && fixed.done) continue
    // Fable did not do it. The only other hand allowed on game text is Gemini Neon.
    const g = await gemini('textfix', '--tasks ' + ids + ' --report ' + lint.report, 'textfix-' + name + '-' + round, 'game text correction ' + round + ', Gemini Neon: ' + name, 'Studio')
    if (!(g && g.ok)) return out({ clean: false, rounds: round, lint, why: 'neither Claude Fable nor Gemini Neon corrected the text' })
  }
}

/** Voice lines from the ElevenLabs API. Fable casts; the bridge records. */
async function recordVoices(task, again) {
  const eleven = S.seats.elevenlabs
  if (!eleven.ok) {
    record(task, 'none', false, { intended: 'elevenlabs', notes: 'No voices were recorded: the ElevenLabs seat is not available. ' + eleven.detail })
    return
  }
  const suffix = again ? '-' + again : ''
  await elevenLane(async () => {
    const list = await bridge('voice.mjs', 'voices --run ' + S.runDir + ' --task-id ' + task.id, 'voices-' + task.id + suffix, task.id + ' voices: who is available', 'Studio')
    if (!list.ok) {
      record(task, 'elevenlabs', false, { notes: 'The voices could not be listed: ' + (list.detail || list.error || 'no detail') })
      return
    }
    const uncast = (list.characters || []).filter(c => !(list.alreadyCast || []).includes(c))
    if (uncast.length) {
      const cast = await agent(
        [
          teamLine(),
          '',
          'You are Claude Fable, the casting director of this game. Give every speaking character a voice.',
          '',
          'The voice script is ' + q(task.voiceScript) + '. Its "characters" part describes the voice of each character. Read it, and read some lines of each character.',
          'The voices you can choose from are listed in ' + q(list.voicesFile) + ' (' + list.voices + ' voices, from ' + (list.voicesFrom || 'the account') + '): each has a voice_id, a name, labels and a description.',
          '',
          'Write ' + q(list.castFile) + ', a JSON object with one entry for each character:',
          '',
          '    { "Mara": { "voice_id": "<the voice_id from the list>", "name": "<the name of that voice>", "why": "<one sentence>" } }',
          '',
          'Rules:',
          '- These characters still need a voice: ' + uncast.join(', ') + '. Keep the entries that are already in the file exactly as they are.',
          '- Match age, sex, pitch, accent and manner to the description. Give two characters who talk to each other voices that are easy to tell apart. Use one voice for one character.',
          '- Use only voice ids from the list. Copy them exactly.',
          list.mayDesignVoices
            ? '- If no voice in the list fits a character, you may ask for a new voice: give that character { "design": "<a description of the voice: age, sex, pitch, pace, accent, manner>" } and no voice_id. A designed voice costs credits and stays in the account, so do this only where it matters.'
            : '- If no voice fits well, take the closest and say so in "why".',
          '- Create no other file.',
          '',
          'Return done = true when every character has an entry, the file you wrote, and notes.',
        ].join('\n'),
        { label: task.id + ' casting, Fable', phase: 'Studio', model: 'fable', schema: IMPL },
      )
      if (!(cast && cast.done)) {
        record(task, 'elevenlabs', false, { notes: 'The characters could not be cast, so nothing was recorded.' })
        return
      }
    }
    const r = await bridge('voice.mjs', 'speak --run ' + S.runDir + ' --task-id ' + task.id, 'speak-' + task.id + suffix, task.id + ' voices: record', 'Studio')
    record(task, 'elevenlabs', Boolean(r.ok), { castBy: 'fable', lines: r.lines, recorded: r.recorded, fromEarlier: r.cached, charactersUsed: r.charactersUsed, notes: r.detail || r.error || '' })
    // A task can be recorded twice in a run (again after the final check). The totals add up.
    const at = voices.findIndex(v => v.taskId === task.id)
    const earlier = at === -1 ? { recorded: 0, charactersUsed: 0, designed: [] } : voices.splice(at, 1)[0]
    voices.push({ taskId: task.id, ok: Boolean(r.ok), script: task.voiceScript, outputDir: r.outputDir || null, castFile: r.castFile || list.castFile, lines: r.lines || 0, recorded: earlier.recorded + (r.recorded || 0), fromEarlier: r.cached || 0, charactersUsed: earlier.charactersUsed + (r.charactersUsed || 0), designed: earlier.designed.concat(r.designed || []), notes: r.detail || r.error || '' })
  })
}

/** A piece of music. Fable composes a score and a description; the bridge writes the MIDI and, with ElevenLabs, the audio. */
async function makeMusic(task) {
  const base = task.musicOutputDir + '/' + task.musicName
  const compose = extra =>
    agent(
      [
        teamLine(),
        '',
        'You are Claude Fable, the composer of this game. Write one piece of music.',
        '',
        'The piece: ' + task.musicName + ' (' + task.title + '), ' + task.musicSeconds + ' seconds.',
        'The brief: ' + task.musicBrief,
        'Done means:',
        bullets(task.acceptance),
        '',
        'Read the parts of the plan in ' + q(planPath) + ' about the story and the mood of the game, and the story files if they exist.',
        '',
        'Write two files.',
        '',
        '1. ' + q(base + '.score.json') + ': the main theme of the piece as notes, in this form:',
        '',
        '    { "tempo": 96, "timeSignature": [4, 4], "tracks": [',
        '      { "name": "Lead", "program": 73, "notes": [{ "pitch": "E4", "start": 0, "duration": 1.5, "velocity": 90 }] },',
        '      { "name": "Drums", "drums": true, "notes": [{ "pitch": 36, "start": 0, "duration": 0.25 }] }',
        '    ] }',
        '',
        '   "start" and "duration" are in beats. "pitch" is a note name such as C4, F#3 or Bb2, or a MIDI number. "program" is the General MIDI instrument, 0 to 127. A drum track has "drums": true and uses the General MIDI drum notes. Write 8 to 32 bars for two to five tracks: a melody, a bass, harmony, and drums if the piece has them. Write real music with a shape: a phrase, an answer, a turn. It becomes a MIDI file that a musician can open in Ableton Live or any other music program.',
        '',
        '2. ' + q(base + '.prompt.txt') + ': a description of the finished piece for a music generator, in plain text, under 1,500 characters. Give the genre, the mood, the instruments, the tempo in BPM, the key, how the piece develops over its ' + task.musicSeconds + ' seconds, and whether it must loop without a seam. It is instrumental. Do not name any artist, band, song or game.',
        '',
        extra || '',
        'Create only these two files. Return done = true when both are written, the files, and notes.',
      ].join('\n'),
      { label: task.id + ' music, Fable: ' + task.musicName, phase: 'Studio', model: 'fable', schema: IMPL },
    )
  let composed = await compose()
  if (!(composed && composed.done)) {
    record(task, 'fable', false, { notes: 'The piece was not composed.' })
    music.push({ taskId: task.id, name: task.musicName, ok: false, notes: 'The piece was not composed.' })
    return
  }
  let midi = await bridge('music.mjs', 'midi --run ' + S.runDir + ' --task-id ' + task.id, 'midi-' + task.id, task.id + ' music: write the MIDI file', 'Studio')
  if (!midi.ok) {
    composed = await compose('You wrote this score before, and it could not be turned into a MIDI file: ' + (midi.error || midi.detail || 'unknown fault') + ' Correct the score.\n')
    midi = await bridge('music.mjs', 'midi --run ' + S.runDir + ' --task-id ' + task.id, 'midi-' + task.id + '-2', task.id + ' music: write the MIDI file again', 'Studio')
  }
  let audio = null
  if (S.seats.elevenlabs.ok) {
    audio = await elevenLane(() => bridge('music.mjs', 'generate --run ' + S.runDir + ' --task-id ' + task.id, 'music-' + task.id, task.id + ' music: produce the audio', 'Studio'))
  }
  const produced = Boolean(audio && audio.ok)
  const why = produced ? '' : audio ? audio.detail || audio.error || 'no detail' : 'the ElevenLabs seat is not available: ' + S.seats.elevenlabs.detail
  record(task, produced ? 'fable + elevenlabs' : 'fable', Boolean(midi.ok) && produced, {
    files: [base + '.score.json', base + '.prompt.txt'].concat(midi.ok ? [midi.file] : [], produced ? [audio.file] : []),
    notes: produced ? '' : 'Composed, but no audio was produced: ' + why,
  })
  music.push({ taskId: task.id, name: task.musicName, ok: Boolean(midi.ok) && produced, score: base + '.score.json', midi: midi.ok ? midi.file : null, audio: produced ? audio.file : null, seconds: task.musicSeconds, notes: produced ? '' : 'No audio: ' + why })
}

/**
 * A 3D asset from the local image and 3D generators, by the text-to-3d-asset
 * skill. The generators need the graphics card to themselves, so this waits in
 * the same queue as the local Qwen model. If it cannot be done here, the asset
 * is made by the procedural route.
 */
async function generate3d(task) {
  const fallBack = reason => {
    escalations.push({ taskId: task.id, from: 'generated 3D', to: 'procedural 3D', reason })
    log(task.id + ': the generated route did not work (' + reason + '). The modellers build it with Blender.')
    return model3d(task)
  }
  if (!S.threeD.skillInstalled || !S.threeD.skillPath) return fallBack('the ' + (S.threeD.skillName || 'text-to-3d-asset') + ' skill is not installed')
  const skill = String(S.threeD.skillPath).replace(/\\/g, '/')
  const r = await qwenLane(async () => {
    await relay('node "' + S.home + '/bridges/qwen.mjs" unload', task.id + ' free the graphics card', 'Implement')
    return agent(
      [
        teamLine(),
        '',
        'You are Claude Fable. Make one 3D asset with the local generators of this machine: a text prompt becomes an image, and the image becomes a textured 3D mesh.',
        '',
        'The asset:',
        '- Name: ' + task.assetName,
        '- Task: ' + task.title,
        '- Brief: ' + task.assetBrief,
        '- Done means:',
        bullets(task.acceptance),
        '',
        'The procedure is the skill in ' + q(skill + '/SKILL.md') + '. Read it and the scripts in ' + q(skill + '/scripts') + ', and follow it.',
        '',
        'Rules:',
        '- Write the image prompt from the brief: one object, centred, on a plain white background, in even studio light, seen whole.',
        '- The skill names folders and programs on the machine it was written for. Check that each one exists before you use it. If one is missing, stop and return ok = false with its path. Do not look for a replacement and do not install anything.',
        '- Obey the rule of the skill that only one generator is loaded at a time. Stop every server that you started before you return, also when you fail.',
        '- Look at the image before you make the mesh, and at the mesh before you accept it. Make the image again if it does not match the brief. Stop after three attempts.',
        '- Do the Unreal Engine stage only if this project is an Unreal project and the brief asks for it.',
        '- Put the textured model at ' + q(task.assetOutputDir + '/' + task.assetName + '.glb') + ' and keep the source image next to it as ' + q(task.assetName + '.source.png') + '.' + (S.threeD.blender ? ' Render a preview of the model to ' + q(task.assetOutputDir + '/preview.png') + ' with Blender ("' + S.threeD.blender + '").' : ''),
        '',
        'Return ok = true only if the model file exists and matches the brief, the files you wrote in the project, the path of the preview, and in the notes what you made and what is still weak.',
      ].join('\n'),
      { label: task.id + ' 3D generated, Fable: ' + task.assetName, phase: 'Implement', model: 'fable', schema: GENERATED },
    )
  })
  if (!(r && r.ok)) return fallBack(r ? r.notes || 'the generators did not deliver' : 'the agent did not finish')
  record(task, 'fable + local generators', true, { files: r.files, notes: r.notes })
  assets.push({ taskId: task.id, name: task.assetName, route: 'generated', ok: true, outputDir: task.assetOutputDir, files: r.files, preview: r.preview || null, modelledBy: ['local generators'], brief: task.assetBrief, notes: r.notes })
}

const waves = schedule(plan.tasks)
log(plan.tasks.length + ' tasks in ' + waves.length + ' waves. ' + plan.tasks.map(t => t.id + '→' + laneOf(t)).join(', '))

for (let w = 0; w < waves.length; w++) {
  const wave = waves[w]
  log('Wave ' + (w + 1) + ' of ' + waves.length + ': ' + wave.map(t => t.id).join(', '))
  await parallel(
    wave.map(task => async () => {
      const lane = laneOf(task)
      if (lane === '3d') return task.assetRoute === 'generated' ? generate3d(task) : model3d(task)
      if (lane === 'story') return writeStory(task)
      if (lane === 'voice') return recordVoices(task)
      if (lane === 'music') return makeMusic(task)
      if (task.complexity === 'simple') return implementQwen(task)
      const r = await implementClaude(task, lane)
      record(task, lane, r.done, { files: r.filesChanged, notes: r.notes })
    }),
  )
  // Text that was written in this wave is checked before anything records or ships it.
  const written = wave.filter(t => t.kind === 'story' && (t.textFiles || []).length && attribution.some(a => a.taskId === t.id && a.ok))
  if (written.length) {
    const gate = await textGate(written, 'wave' + (w + 1))
    gates.push({ wave: w + 1, tasks: written.map(t => t.id), clean: gate.clean, rounds: gate.rounds, report: gate.lint.report || null, rulesOff: gate.firstRulesOff || [] })
    if (!gate.clean) note('The game text of wave ' + (w + 1) + ' did NOT pass the check: ' + (gate.why || (gate.lint.findings || 0) + ' findings remain') + '. Report: ' + (gate.lint.report || 'none') + '.')
  }
  const built = wave.filter(t => t.kind === 'code')
  if (!built.length) continue
  // The tasks of a wave were written side by side. Make them fit before the next wave builds on them.
  const gate = await agent(
    [
      teamLine(),
      '',
      'Wave ' + (w + 1) + ' of ' + waves.length + ' of the build is finished. These tasks were done at the same time by different developers:',
      built.map(t => '- ' + t.id + ': ' + t.title + ' (' + (t.files || []).join(', ') + ')').join('\n'),
      '',
      'Check that the project still holds together. Run what the project has: the build, the type check, the linter' + (plan.testCommand ? ', and the tests (' + q(plan.testCommand) + ') if they exist yet' : '') + '.',
      'Correct only what broke where these tasks meet: imports, names, signatures, shared configuration. Do not add features, do not write new tests and do not redo a task. The plan is in ' + q(planPath) + '.',
      handsOffText(),
      '',
      'Return ok = true if the project holds together now, what you ran, what you corrected, and a short summary. Name any task that looks unfinished.',
    ].join('\n'),
    { label: 'wave ' + (w + 1) + ' integration', phase: 'Implement', model: 'sonnet', schema: GATE },
  )
  if (!gate || !gate.ok) note('Wave ' + (w + 1) + ' did not integrate cleanly: ' + (gate ? gate.summary : 'the integration check did not finish') + '.')
}

// ---------------------------------------------------------------------------
// Tests for every feature

phase('Test')
const featureResults = (
  await pipeline(
    plan.features,
    feature => {
      const tasks = plan.tasks.filter(t => t.featureId === feature.id)
      // A feature without code (assets, story, audio) gets checks of its files, written by Sonnet alone.
      if (tasks.every(t => t.kind !== 'code')) return { draft: null, why: 'a feature without code' }
      return qwen('tests', '--feature-id ' + feature.id, 'tests-' + feature.id, feature.id + ' tests, Qwen draft', 'Test').then(r => ({
        draft: r.ok ? r : null,
        why: r.ok ? '' : r.detail || 'no detail',
      }))
    },
    (first, feature) => {
      const tasks = plan.tasks.filter(t => t.featureId === feature.id)
      const noCode = tasks.every(t => t.kind !== 'code')
      const produces = t =>
        t.kind === '3d' ? t.assetOutputDir + '/' + t.assetName + '.glb'
          : t.kind === 'voice' ? 'the audio of every line in ' + t.voiceScript
            : t.kind === 'music' ? t.musicOutputDir + '/' + t.musicName + ' (.mid and audio)'
              : (t.files || []).join(', ')
      const draftLine = first.draft
        ? 'A small local model (Qwen) wrote a first draft of the tests. Files it wrote:\n' + bullets(first.draft.filesTouched) + '\nTreat the draft as a start: it has not been run, and it may test the wrong thing.'
        : 'There is no draft from Qwen for this feature (' + first.why + '). Write the tests from the start.'
      return agent(
        [
          teamLine(),
          '',
          'You own the tests of one feature. They are what stops a later change from breaking it, so they must be right and complete.',
          '',
          'Feature ' + feature.id + ': ' + feature.title,
          '',
          'The feature works if all of this is true:',
          bullets(feature.acceptance),
          '',
          'It was built by these tasks:',
          tasks.map(t => '- ' + t.id + ' (' + t.kind + '): ' + t.title + ' (' + produces(t) + ')').join('\n'),
          '',
          noCode
            ? 'This feature has no code: it consists of files that other tasks made. If the project has a test runner, add tests that those files exist and are sound. A 3D model is a valid binary glTF (it starts with the bytes "glTF", version 2) and is not trivially small. A text file parses, and holds every key and line the plan promises. Every line of a voice script has its audio file, and the file is not empty. A music file exists and is not empty. Do not test the wording of any text. If a file is missing, report it in implBugs and do not create it. If the project has no test runner, return no test files and say so.'
            : draftLine,
          '',
          'What to do:',
          '1. Read the criteria, then the code. Write the tests from the criteria: a test that only repeats what the code does cannot find a mistake in it.',
          '2. Correct tests that are wrong. Add what is missing: at least one test for each criterion, then the edge cases and the failure paths.',
          '3. Run the tests of this feature' + (plan.testCommand ? ' (the whole suite runs with ' + q(plan.testCommand) + ')' : '') + ' and get your own mistakes out of them.',
          '',
          'Rules:',
          '- Create and edit test files, fixtures and test configuration only. Follow the test conventions of the project. Other developers are writing the tests of other features at the same time: keep to the files of this feature.',
          '- If a test fails because the code is wrong, keep the test as it is and do not change the code. Report it in implBugs with the name of the test and what you saw. The next stage repairs the code.',
          '- No test may depend on the network, the clock or the order of the tests.',
          handsOffText(),
          '',
          'Return the test files, passing = true only if every test of this feature passed in your last run, the suspected bugs in the code, and notes.',
        ].join('\n'),
        { label: feature.id + ' tests, Sonnet: ' + feature.title, phase: 'Test', model: 'sonnet', schema: TESTS },
      ).then(r => ({
        featureId: feature.id,
        title: feature.title,
        draftedBy: first.draft ? 'qwen' : null,
        noDraftBecause: first.draft ? null : first.why,
        completedBy: r ? 'sonnet' : null,
        testFiles: r ? r.testFiles : [],
        passing: Boolean(r && r.passing),
        implBugs: r ? r.implBugs : [],
        notes: r ? r.notes : 'the test author did not finish',
      }))
    },
  )
).filter(Boolean)
const untested = plan.features.filter(f => !featureResults.some(r => r.featureId === f.id && r.testFiles.length))
if (untested.length) note('No tests were written for: ' + untested.map(f => f.id + ' ' + f.title).join('; ') + '.')

// ---------------------------------------------------------------------------
// Regression: the whole suite, until it passes

phase('Regression')
let regression = { green: false, failing: [], summary: 'not run', rounds: 0 }
const suspected = featureResults.flatMap(r => r.implBugs.map(b => r.featureId + ': ' + b))
for (let round = 1; round <= LIMITS.regressionRounds; round++) {
  const last = round === LIMITS.regressionRounds && round > 1
  const r = await agent(
    [
      teamLine(),
      '',
      'Every task of the plan in ' + q(planPath) + ' is built and every feature has tests. Make the whole test suite pass.',
      '',
      plan.testCommand ? 'Run the whole suite: ' + q(plan.testCommand) : 'The plan records no test command. Find how the tests of this project are run, and run all of them.',
      '',
      round === 1
        ? 'The test authors suspect these mistakes in the code:\n' + bullets(suspected)
        : 'This is round ' + round + '. After the last round these tests still failed:\n' + bullets(regression.failing) + '\nWhat was reported: ' + regression.summary,
      '',
      'Rules:',
      '- Repair the code, not the tests. You may change a test only where it contradicts the acceptance criteria in the plan; name each such test and give the reason.',
      '- Never delete, skip or weaken a test to make the suite pass.',
      '- Find the cause of each failure before you change anything. A repair must not break another feature: run the whole suite again after your changes.',
      handsOffText(),
      '',
      'Return green = true only if you ran the whole suite and saw every test pass in your last run. Return the command you ran, the tests that still fail, what you repaired, and a short summary.',
    ].join('\n'),
    { label: 'regression round ' + round + (last ? ' (Opus)' : ''), phase: 'Regression', model: last ? 'opus' : 'sonnet', schema: REGRESSION },
  )
  regression = r ? Object.assign({}, r, { rounds: round }) : Object.assign({}, regression, { rounds: round, summary: 'the regression agent did not finish' })
  if (regression.green) break
  log('Round ' + round + ': ' + (regression.failing.length || 'some') + ' tests still fail.')
}
if (!regression.green) note('The test suite is NOT green after ' + regression.rounds + ' rounds: ' + regression.summary)

// ---------------------------------------------------------------------------
// Game text: the last word
//
// Every text file is checked once more, after all the repairs. If this check
// changes a voice script, its lines are recorded again; unchanged lines are
// taken from the earlier recording and cost nothing.

let gameText = null
const checked = storyTasks.filter(t => (t.textFiles || []).length && attribution.some(a => a.taskId === t.id && a.ok))
if (checked.length) {
  phase('Studio')
  const last = await textGate(checked, 'final')
  gameText = {
    clean: last.clean,
    files: last.lint.files || [],
    findings: last.lint.findings || 0,
    report: last.lint.report || null,
    allowedTerms: last.lint.allowed || [],
    checks: gates,
  }
  if (!last.clean) note('The game text does NOT pass the final check: ' + (last.why || gameText.findings + ' findings') + '. Report: ' + (gameText.report || 'none') + '.')

  // A rule that was switched off during the run was switched off by a model, not by the user.
  gameText.rulesOff = last.lint.rulesOff || []
  const before = gates.length ? gates[0].rulesOff || [] : gameText.rulesOff
  const added = gameText.rulesOff.filter(r => !before.includes(r))
  if (added.length) {
    gameText.clean = false
    note('During the run, these writing rules were switched off in software-factory.prose.json: ' + added.join(', ') + '. Only the user may do that, so the game text counts as NOT checked.')
  }

  // Text for the player that a code task wrote into code.
  const inCode = await bridge('prose-lint.mjs', '--run ' + S.runDir + ' --code', 'lint-code', 'game text check, code files', 'Studio')
  gameText.inCode = { findings: inCode.findings || 0, files: (inCode.files || []).filter(f => f.findings).map(f => f.file), report: inCode.report || null }
  if (gameText.inCode.findings) {
    gameText.clean = false
    note('Text for the player with faults is inside code files (' + gameText.inCode.files.join(', ') + '). It must move to a text file of a story task. Report: ' + gameText.inCode.report + '.')
  }

  // The audio must match the text as it stands now. Lines that did not change
  // come from the earlier recording and cost nothing; a script that no longer
  // passes the check is not recorded at all.
  const again = plan.tasks.filter(t => t.kind === 'voice' && attribution.some(a => a.taskId === t.id && a.ok))
  if (again.length) log('Checking the voice recordings against the final text.')
  for (const t of again) await recordVoices(t, 'final')
}

// ---------------------------------------------------------------------------
// Result

const failedTasks = attribution.filter(a => !a.ok)
const followUp = []
if (assets.length) {
  followUp.push(
    'This run made ' + assets.length + ' 3D asset(s). Show the user each preview image and ask whether they are satisfied with it. ' +
      'For each asset they are not satisfied with, use the skill "software-factory-3d-feedback": it frees the GPU and hands the asset to the "' +
      (S.threeD.skillName || 'text-to-3d-asset') + '" skill' + (S.threeD.skillInstalled ? '.' : ', which is NOT installed yet (run `node install.mjs --with-3d-skill` from the software-factory repository).'),
  )
}
if (gameText && !gameText.clean) {
  followUp.push('The text of the game did not pass the writing check. Show the user the report ' + (gameText.report || '') + ' and do not describe the game text as finished.')
}
if (gameText && gameText.rulesOff && gameText.rulesOff.length) {
  followUp.push('These writing rules are switched off for this project in software-factory.prose.json or in the settings: ' + gameText.rulesOff.join(', ') + '. Tell the user: text was not checked against them.')
}
if (gameText && gameText.inCode && gameText.inCode.findings) {
  followUp.push('Code files hold text for the player that breaks the writing rules: ' + gameText.inCode.files.join(', ') + '. Show the user the report ' + gameText.inCode.report + '.')
}
if (gameText && gameText.allowedTerms.length) {
  followUp.push('These terms were allowed past the writing rules for this project, in software-factory.prose.json: ' + gameText.allowedTerms.join(', ') + '. Tell the user, so that they can object.')
}
if (voices.some(v => v.designed && v.designed.length)) {
  followUp.push('New voices were created in the ElevenLabs account for: ' + voices.flatMap(v => v.designed).join(', ') + '. Tell the user: the voices stay in the account.')
}
if (music.length) {
  const silent = music.filter(m => !m.audio)
  followUp.push(
    'This run composed ' + music.length + ' piece(s) of music. Each has a score and a MIDI file' + (silent.length ? '; ' + silent.length + ' have no audio (' + silent.map(m => m.name).join(', ') + ')' : ', and audio from ElevenLabs Music') + '. ' +
      'If the user wants to produce a piece in Ableton Live, or is not satisfied with the audio, use the skill "software-factory-ableton". Play nothing to the user without asking: tell them where the files are.',
  )
}
if (voices.length) followUp.push('Voice lines were recorded with ElevenLabs. Tell the user how many characters of their quota the run used: ' + voices.reduce((n, v) => n + v.charactersUsed, 0) + '.')
if (dissent.length) followUp.push('The plan went ahead with objections that were not resolved. Tell the user what they are.')
if (failedTasks.length) followUp.push('These tasks did not finish: ' + failedTasks.map(a => a.taskId).join(', ') + '. Tell the user, and do not describe the work as complete.')

return {
  ok: regression.green && !failedTasks.length && (!gameText || gameText.clean),
  mode: MODE,
  runDir: S.runDir,
  planPath,
  summary: plan.summary,
  seats: S.seats,
  tasks: attribution,
  escalations,
  tests: featureResults,
  regression,
  assets,
  gameText,
  voices,
  music,
  dissent,
  notes,
  followUp,
}
