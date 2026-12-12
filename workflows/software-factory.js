export const meta = {
  name: 'software-factory',
  description: 'Plan with Opus, Fable and Gemini Neon; build with Opus, Sonnet or local Qwen by task complexity; model 3D with Fable and Gemini; test every feature with Qwen and Sonnet',
  whenToUse: 'A feature or project that is worth a reviewed plan before it is built. Pass the request as text, or { request, mode } where mode is "full" (default), "plan", "build" or "preflight".',
  phases: [
    { title: 'Preflight', detail: 'check the Gemini and Qwen seats, open the run folder', model: 'haiku' },
    { title: 'Brief', detail: 'record the request and the project facts, find the big files', model: 'haiku' },
    { title: 'Digest', detail: 'Haiku reads each big file and keeps the points that matter', model: 'haiku' },
    { title: 'Plan', detail: 'Opus, Fable and Gemini Neon each write a plan' },
    { title: 'Cross-review', detail: 'each planner reviews the other two plans' },
    { title: 'Synthesize', detail: 'Fable merges the plans; Opus and Gemini Neon sign off', model: 'fable' },
    { title: 'Implement', detail: 'complex tasks: Opus. medium: Sonnet. simple: Qwen. 3D: Fable and Gemini Neon' },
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
const LIMITS = Object.assign({ planRevisions: 1, qwenRetries: 1, regressionRounds: 3, seatStrikes: 2 }, input.limits || {})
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
      kind: { type: 'string', enum: ['code', '3d'] },
      complexity: { type: 'string', enum: ['complex', 'medium', 'simple'] },
      files: strs,
      dependsOn: strs,
      acceptance: strs,
      assetName: str,
      assetOutputDir: str,
      assetBrief: str,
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
  chosen: { type: 'string', enum: ['fable', 'gemini', 'merged'] },
  files: strs,
  preview: str,
  notes: str,
}, ['ok', 'chosen', 'files', 'notes'])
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
    if (t.kind === '3d') {
      if (!ID.test(t.assetName || '')) problems.push('3D task ' + t.id + ' needs an assetName of 1-20 letters, digits, "-" or "_".')
      if (badPath(t.assetOutputDir)) problems.push('3D task ' + t.id + ' needs an assetOutputDir inside the project.')
      if (!String(t.assetBrief || '').trim()) problems.push('3D task ' + t.id + ' needs an assetBrief.')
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
  if (task.kind === '3d') return '3d'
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

const strikes = { gemini: 0, qwen: 0 }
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
// Bridges: the only way to Gemini Neon and Qwen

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

async function gemini(task, argLine, jobName, label, phaseName) {
  if (!S.seats.gemini.ok) return null
  const r = await bridge('gemini.mjs', task + ' --run ' + S.runDir + (argLine ? ' ' + argLine : ''), 'gemini-' + jobName, label, phaseName)
  seatResult('gemini', r.ok, r.detail)
  if (!r.ok) note('Gemini Neon did not deliver "' + jobName + '": ' + (r.detail || 'no detail'))
  return r
}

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

const SEAT_NAME = { opus: 'Claude Opus', fable: 'Claude Fable', gemini: 'Gemini Neon', sonnet: 'Claude Sonnet', qwen: 'Qwen' }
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
  for (const seat of ['gemini', 'qwen']) {
    const s = S.seats[seat]
    log(SEAT_NAME[seat] + ' (' + s.via + ', ' + s.model + '): ' + (s.ok ? 'ready' : 'NOT AVAILABLE. ' + s.detail))
  }
  if (!S.seats.gemini.ok) notes.push('Gemini Neon was not available, so its seat stayed empty: ' + S.seats.gemini.detail)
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
      'You prepare the brief that three planners will work from. They read it before anything else, so it must be accurate. Do not plan the work and do not change any project file.',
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
      '4. Return the facts below.',
      '',
      'For bigFiles, return only files that a planner must understand for this request, the most relevant first, at most ' + S.bigFiles.maxDigests + '. Put the number of other relevant big files that you left out in droppedBigFiles. For testCommand, return the one command that runs the whole test suite, or an empty string if the project has none.',
    ].join('\n'),
    { label: 'brief', phase: 'Brief', model: 'haiku', schema: BRIEF },
  )
  if (!brief) return { ok: false, error: 'The brief could not be written.', runDir: S.runDir }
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

  // --- Three planners, each alone -------------------------------------------
  phase('Plan')
  const claudePlanner = seat => () =>
    agent(
      [
        teamLine(),
        '',
        'You are ' + SEAT_NAME[seat] + ', one of the three planners. Your instructions are in ' + q(prompts() + '/planning.md') + '. Read them first, then the brief.',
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
    () => gemini('plan', '', 'plan', 'plan: Gemini Neon', 'Plan').then(r => (r && r.ok ? { seat: 'gemini', path: r.path, summary: '' } : null)),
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
        'You are ' + SEAT_NAME[seat] + ', one of the three planners. Review the plans of the other planners. Your instructions are in ' + q(prompts() + '/reviewing.md') + '. Read them first.',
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
  if (othersOf('gemini').length) {
    reviewers.push(() => gemini('review', '', 'review', 'review by Gemini Neon', 'Cross-review').then(r => (r && r.ok ? { seat: 'gemini', path: r.path } : null)))
  }
  const reviews = (await parallel(reviewers)).filter(Boolean)
  if (plans.length < 2) note('Only one plan was delivered, so there was little to cross-review.')
  log('Reviews written by: ' + (reviews.map(p => SEAT_NAME[p.seat]).join(', ') || 'nobody'))

  // --- Fable merges; Opus and Gemini sign off --------------------------------
  phase('Synthesize')
  const planRules = [
    'Rules for the structured plan that you return. A program reads it, so it must be exact:',
    '- Feature ids are F1, F2, ... and task ids are T1, T2, ...',
    '- Every task belongs to one feature, and every feature has at least one task and acceptance criteria that a test can check.',
    '- "files" holds the files the task creates or edits, as paths from the project root with forward slashes. Tasks that list the same file never run at the same time, so list every file a task edits.',
    '- "dependsOn" holds the ids of the tasks that must be finished first. Add a dependency only where it is real: tasks without one run in parallel.',
    '- A task is small enough for one developer to finish in one sitting. Its description must be complete by itself: the developer reads the task, not the discussion.',
    '- "complexity" decides who builds the task. complex: design across the system, concurrency, security, a hard algorithm or large unknowns (Claude Opus). medium: well-specified work across several files (Claude Sonnet). simple: a contained change in one or two files with a specification so clear that a small local model can do it without asking anything (Qwen).',
    '- "kind" is "3d" for a task that builds a 3D model, and "code" for all others. A 3D task also needs assetName (letters, digits, "-" and "_" only), assetOutputDir (a folder in the project) and assetBrief: the shape, the size in metres, the style, the materials, the triangle budget and the engine it is for, complete enough to model from. For a code task leave these three empty.',
    '- "testCommand" is the one command that runs the whole test suite. If the project has no tests yet, include a task that sets the test runner up, and give the command that will then work.',
    '- Do not add tasks that only write tests: the factory writes the tests for each feature after the build.',
  ].join('\n')
  const synthesize = (model, extra) =>
    agent(
      [
        teamLine(),
        '',
        'You hold the pen for the final plan. Three planners wrote plans and reviewed each other. Merge their work into the one plan that the team will build from.',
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
    const [opusVote, geminiVote] = await parallel([
      () =>
        agent(
          [
            teamLine(),
            '',
            'You are Claude Opus, one of the three planners. The plans and reviews have been merged into the final plan in ' + q(S.runDir + '/PLAN.md') + '. Decide whether the work can start from it.',
            '',
            'Check: Does it meet every requirement in the brief? Is there a mistake that would make the build fail or produce the wrong thing? Does every feature have acceptance criteria that a test can check? Could two tasks without a dependency between them edit the same file? Is any task graded "simple" that a small local model could not do from its description alone?',
            '',
            'The plan has no tasks that write tests, and that is correct: after the build, the factory writes the tests of every feature from its acceptance criteria. Do not block for missing test tasks.',
            '',
            'Block only for a problem that would make the result wrong. A difference of taste is not a reason to block. For each blocking problem, give the problem and the change that fixes it. Do not change any file.',
          ].join('\n'),
          { label: 'sign-off: Claude Opus', phase: 'Synthesize', model: 'opus', schema: SIGNOFF },
        ),
      () => gemini('signoff', '', 'signoff-' + (round + 1), 'sign-off: Gemini Neon', 'Synthesize'),
    ])
    const blocking = []
    if (opusVote && !opusVote.approve) for (const b of opusVote.blocking) blocking.push('Claude Opus: ' + b)
    if (geminiVote && geminiVote.ok && geminiVote.verdict === 'BLOCK') for (const b of geminiVote.blocking || []) blocking.push('Gemini Neon: ' + b)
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

const record = (task, seat, ok, extra) =>
  attribution.push(Object.assign({ taskId: task.id, title: task.title, complexity: task.kind === '3d' ? '3d' : task.complexity, seat, ok }, extra || {}))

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

  const [mine, theirs] = await parallel([
    () =>
      agent(
        [
          teamLine(),
          '',
          'You are Claude Fable, one of two 3D modellers. Gemini Neon models the same asset at the same time, alone. Afterwards the two versions are compared and the best of both becomes the final asset.',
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
    () => gemini('model3d', '--task-id ' + task.id, 'model3d-' + task.id, task.id + ' 3D Gemini Neon: ' + task.assetName, 'Implement'),
  ])
  const fableOk = Boolean(mine && mine.ok)
  const geminiOk = Boolean(theirs && theirs.ok)
  if (!fableOk && !geminiOk) {
    record(task, 'fable + gemini', false, { notes: 'neither modeller delivered a script' })
    assets.push({ taskId: task.id, name: task.assetName, ok: false, notes: 'Neither modeller delivered a working script.' })
    return
  }
  const critique = fableOk ? await gemini('review3d', '--task-id ' + task.id, 'review3d-' + task.id, task.id + ' Gemini Neon reviews Fable', 'Implement') : null

  const final = await agent(
    [
      teamLine(),
      '',
      'You are Claude Fable. Finish a 3D asset from the work of two modellers: you and Gemini Neon.',
      '',
      assetLines,
      '',
      'What exists:',
      fableOk ? '- Your version: ' + q(dir + '/fable/build.py') + (mine.rendered ? ', with its render ' + q(dir + '/fable/preview.png') : ' (not rendered)') : '- Your version: not delivered.',
      geminiOk
        ? '- The version of Gemini Neon: ' + q(theirs.script || dir + '/gemini/build.py') + (theirs.rendered ? ', with its render ' + q(theirs.preview || dir + '/gemini/preview.png') : ' (not rendered: ' + (theirs.detail || 'Blender was not available') + ')')
        : '- The version of Gemini Neon: not delivered' + (S.seats.gemini.ok ? '.' : ' (its seat is not available in this run).'),
      critique && critique.ok ? '- The review of your script by Gemini Neon: ' + q(critique.path) : '',
      '',
      'Open both renders and read both scripts. Judge them against the brief, not against each other, and judge the version of Gemini Neon as fairly as your own. Then write the final script: take the better version as the base and bring in what the other does better. Act on each point of the review that is right.',
      '',
      'The contract for the script is in ' + q(prompts() + '/blender-contract.md') + '. Save the final script as ' + q(dir + '/final/build.py') + '. ' + blenderLine,
      'Run it with the output folder ' + q(task.assetOutputDir) + ' in the project, so that ' + q(task.assetOutputDir + '/' + task.assetName + '.glb') + ' and preview.png are written there. Look at the render and correct the script until the asset matches the brief. Copy the final script to ' + q(task.assetOutputDir + '/' + task.assetName + '.build.py') + ' so that the asset can be built again. If the brief asks for another format too, export it as well.',
      '',
      'Return chosen = "fable", "gemini" or "merged" for the base you used, the files you wrote in the project, the path of the final preview, and in the notes what you took from each version and what is still weak.',
    ].join('\n'),
    { label: task.id + ' 3D final: ' + task.assetName, phase: 'Implement', model: 'fable', schema: ASSET_FINAL },
  )
  const ok = Boolean(final && final.ok)
  const seats = (fableOk ? ['fable'] : []).concat(geminiOk ? ['gemini'] : [])
  record(task, seats.join(' + '), ok, { files: final ? final.files : [], notes: final ? final.notes : 'the final pass did not finish', chosen: final ? final.chosen : null })
  if (!geminiOk) escalations.push({ taskId: task.id, from: 'gemini', to: 'fable alone', reason: theirs ? theirs.detail || 'no script' : 'the Gemini seat is not available' })
  assets.push({
    taskId: task.id,
    name: task.assetName,
    ok,
    outputDir: task.assetOutputDir,
    files: final ? final.files : [],
    preview: final ? final.preview || null : null,
    chosen: final ? final.chosen : null,
    modelledBy: seats,
    reviewedByGemini: Boolean(critique && critique.ok),
    brief: task.assetBrief,
    notes: final ? final.notes : 'The final pass did not finish.',
  })
}

const waves = schedule(plan.tasks)
log(plan.tasks.length + ' tasks in ' + waves.length + ' waves. ' + plan.tasks.map(t => t.id + '→' + laneOf(t)).join(', '))

for (let w = 0; w < waves.length; w++) {
  const wave = waves[w]
  log('Wave ' + (w + 1) + ' of ' + waves.length + ': ' + wave.map(t => t.id).join(', '))
  await parallel(
    wave.map(task => async () => {
      const lane = laneOf(task)
      if (lane === '3d') return model3d(task)
      if (task.complexity === 'simple') return implementQwen(task)
      const r = await implementClaude(task, lane)
      record(task, lane, r.done, { files: r.filesChanged, notes: r.notes })
    }),
  )
  const built = wave.filter(t => t.kind !== '3d')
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
      const only3d = tasks.every(t => t.kind === '3d')
      if (only3d) return { draft: null, why: 'a 3D feature' }
      return qwen('tests', '--feature-id ' + feature.id, 'tests-' + feature.id, feature.id + ' tests, Qwen draft', 'Test').then(r => ({
        draft: r.ok ? r : null,
        why: r.ok ? '' : r.detail || 'no detail',
      }))
    },
    (first, feature) => {
      const tasks = plan.tasks.filter(t => t.featureId === feature.id)
      const only3d = tasks.every(t => t.kind === '3d')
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
          tasks.map(t => '- ' + t.id + ': ' + t.title + ' (' + (t.kind === '3d' ? t.assetOutputDir + '/' + t.assetName + '.glb' : (t.files || []).join(', ')) + ')').join('\n'),
          '',
          only3d
            ? 'This feature is a 3D asset. If the project has a test runner, add a test that the asset file exists, is a valid binary glTF (it starts with the bytes "glTF", version 2) and is not trivially small. If the project has no test runner, return no test files and say so.'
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
if (dissent.length) followUp.push('The plan went ahead with objections that were not resolved. Tell the user what they are.')
if (failedTasks.length) followUp.push('These tasks did not finish: ' + failedTasks.map(a => a.taskId).join(', ') + '. Tell the user, and do not describe the work as complete.')

return {
  ok: regression.green && !failedTasks.length,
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
  dissent,
  notes,
  followUp,
}
