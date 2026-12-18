// Test harness for the Software Factory.
//
// It runs the REAL workflow script and the REAL bridges. Only three things are
// faked: the Claude agents (a function that answers by label), the three external
// CLIs (the stubs in tests/stubs) and the Ollama server (a tiny HTTP server).
// So a test here exercises the routing, the escalations, the blackboard and the
// background jobs exactly as a live run would, without calling any model.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const SCRIPT = path.join(REPO, 'workflows', 'software-factory.js')
const STUBS = path.join(REPO, 'tests', 'stubs')
const slash = p => p.split(path.sep).join('/')

export function compileWorkflow(source = fs.readFileSync(SCRIPT, 'utf8')) {
  const AsyncFunction = (async () => {}).constructor
  return new AsyncFunction(
    'agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', 'workflow',
    source.replace(/^export const meta\s*=/m, 'const meta ='),
  )
}

/** Run the workflow script with the same hooks the real runtime provides. */
export async function runWorkflow({ args, agent }) {
  const logs = []
  const phases = []
  const errors = []
  // Like the runtime: a failing branch becomes null. Unlike the runtime: keep the error, so a test can see a bug in the script.
  const guard = async fn => {
    try {
      return await fn()
    } catch (e) {
      errors.push(e)
      return null
    }
  }
  const parallel = thunks => Promise.all(thunks.map(t => guard(t)))
  const pipeline = (items, ...stages) =>
    Promise.all(
      items.map((item, i) =>
        guard(async () => {
          let v = item
          for (const stage of stages) v = await stage(v, item, i)
          return v
        }),
      ),
    )
  const budget = { total: null, spent: () => 0, remaining: () => Infinity }
  const result = await compileWorkflow()(agent, parallel, pipeline, t => phases.push(t), m => logs.push(m), args, budget, async () => {
    throw new Error('nested workflows are not used')
  })
  return { result, logs, phases, errors }
}

function run(file, argv, { cwd, env }) {
  return new Promise(resolve => {
    const child = spawn(file, argv, { cwd, env, windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', d => (stdout += d))
    child.stderr.on('data', d => (stderr += d))
    child.on('close', code => resolve({ code, stdout, stderr }))
  })
}

/** Run one bridge directly, as the tests of the bridges do. */
export async function runBridgeCli(world, file, argv) {
  const r = await run(process.execPath, [path.join(REPO, 'bridges', file), ...argv], { cwd: world.dir, env: world.env })
  const line = r.stdout.trim().split(/\r?\n/).filter(Boolean).pop() || ''
  let json = null
  try {
    json = JSON.parse(line)
  } catch {
    /* not JSON */
  }
  return { ...r, json }
}

function tokenize(command) {
  return [...command.matchAll(/"([^"]*)"|(\S+)/g)].map(m => (m[1] !== undefined ? m[1] : m[2]))
}

export const DEFAULT_PLAN = {
  summary: 'A small library with one 3D prop.',
  testCommand: 'node --test',
  features: [
    { id: 'F1', title: 'Core API', acceptance: ['add(2, 3) returns 5'] },
    { id: 'F2', title: 'Helpers', acceptance: ['slug("A b") returns "a-b"'] },
    { id: 'F3', title: 'Crate prop', acceptance: ['assets/crate/crate.glb exists'] },
  ],
  tasks: [
    { id: 'T1', featureId: 'F1', title: 'Design the core', description: 'Write the core.', kind: 'code', complexity: 'complex', files: ['src/core.js'], dependsOn: [], acceptance: ['core exports add'], assetName: '', assetOutputDir: '', assetBrief: '' },
    { id: 'T2', featureId: 'F1', title: 'Expose the API', description: 'Write the API.', kind: 'code', complexity: 'medium', files: ['src/api.js'], dependsOn: ['T1'], acceptance: ['api re-exports add'], assetName: '', assetOutputDir: '', assetBrief: '' },
    { id: 'T3', featureId: 'F2', title: 'Slug helper', description: 'Write slug().', kind: 'code', complexity: 'simple', files: ['src/util.js'], dependsOn: [], acceptance: ['slug lowercases'], assetName: '', assetOutputDir: '', assetBrief: '' },
    { id: 'T4', featureId: 'F3', title: 'Model the crate', description: 'A wooden crate.', kind: '3d', complexity: 'medium', files: [], dependsOn: [], acceptance: ['a cube-like crate'], assetName: 'crate', assetOutputDir: 'assets/crate', assetBrief: 'A 1 m wooden crate with a metal frame, game-ready, under 2000 triangles.' },
  ],
}

const blank = { assetName: '', assetOutputDir: '', assetBrief: '' }
export const GAME_PLAN = {
  summary: 'A short ferry game with a story, one voice scene, a theme and a creature.',
  testCommand: 'node --test',
  features: [
    { id: 'F1', title: 'Story', acceptance: ['data/dialogue.json has a line for every scene'] },
    { id: 'F2', title: 'The game', acceptance: ['the game shows the intro line'] },
    { id: 'F3', title: 'Voices', acceptance: ['every line of the intro has audio'] },
    { id: 'F4', title: 'Theme music', acceptance: ['a theme exists'] },
    { id: 'F5', title: 'The heron', acceptance: ['assets/heron/heron.glb exists'] },
  ],
  tasks: [
    { id: 'T1', featureId: 'F1', title: 'Write the story', description: 'Write the outline, the dialogue and the voice script of the intro.', kind: 'story', complexity: 'medium', files: ['story/outline.md', 'data/dialogue.json', 'data/voice-intro.json'], textFiles: ['data/dialogue.json', 'data/voice-intro.json'], dependsOn: [], acceptance: ['three scenes'], ...blank },
    { id: 'T2', featureId: 'F2', title: 'Show the dialogue', description: 'Show lines from data/dialogue.json by key.', kind: 'code', complexity: 'medium', files: ['src/game.js'], dependsOn: ['T1'], acceptance: ['reads the text by key'], ...blank },
    { id: 'T3', featureId: 'F3', title: 'Record the intro', description: 'Record the intro lines.', kind: 'voice', complexity: 'simple', files: [], voiceScript: 'data/voice-intro.json', dependsOn: ['T1'], acceptance: ['all lines recorded'], ...blank },
    { id: 'T4', featureId: 'F4', title: 'Title theme', description: 'The title theme.', kind: 'music', complexity: 'simple', files: [], musicName: 'theme', musicOutputDir: 'assets/audio/music', musicSeconds: 60, musicBrief: 'Slow, grey morning on the water. Accordion and low strings. Loops.', dependsOn: [], acceptance: ['a 60 second loop'], ...blank },
    { id: 'T5', featureId: 'F5', title: 'Model the heron', description: 'A heron.', kind: '3d', complexity: 'medium', files: [], dependsOn: [], acceptance: ['a standing heron'], assetName: 'heron', assetOutputDir: 'assets/heron', assetBrief: 'A grey heron standing on one leg, low poly, 1 m tall.', assetRoute: 'generated' },
  ],
}

export const ELEVEN_KEY = 'sf-test-key-not-a-real-one'
const CLEAN_LINES = ['You are late. The ferry left at six.', 'Then I will wait for the next one.']
const DIRTY_LINES = ['You are late \u2014 the ferry left at six.', 'In summary, I will wait.']

/**
 * A temporary project, a fake Ollama, stub CLIs and a scripted set of Claude
 * agents. Options tune the world; `world.calls` records every agent call.
 */
export async function makeWorld(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-test-'))
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src', 'core.js'), 'export const add = (a, b) => a + b\n')

  const models = new Set(options.ollamaModels || ['qwen3.8:27b'])
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', d => (body += d))
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [...models].map(name => ({ name })) }))
      if (req.url === '/api/create') {
        const b = JSON.parse(body)
        models.add(b.model)
        world.created.push(b)
        return res.end(JSON.stringify({ status: 'success' }))
      }
      if (req.url === '/api/generate') {
        world.unloaded.push(JSON.parse(body).model)
        return res.end(JSON.stringify({ done: true }))
      }
      res.statusCode = 404
      res.end('{}')
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const port = server.address().port

  // A fake ElevenLabs. It records every request, so a test can count what was paid for.
  const el = { requests: [], tts: [], music: [], designed: [], used: 0, ...(typeof options.eleven === 'object' ? options.eleven : {}) }
  const eleven = http.createServer((req, res) => {
    let body = ''
    req.on('data', d => (body += d))
    req.on('end', () => {
      const url = new URL(req.url, 'http://x')
      el.requests.push(req.method + ' ' + url.pathname)
      const json = (code, v) => {
        res.statusCode = code
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(v))
      }
      const denied = what => json(401, { detail: { status: 'missing_permissions', message: `The API key you used is missing the permission ${what} to execute this operation.` } })
      if (req.headers['xi-api-key'] !== ELEVEN_KEY) return json(401, { detail: { status: 'invalid_api_key', message: 'Invalid API key' } })
      if (url.pathname === '/v1/user') {
        if (el.scopedUser) return denied('user_read')
        return json(200, { email: 'someone@example.org', subscription: { tier: 'creator', character_count: el.used, character_limit: el.limit ?? 100000 } })
      }
      if (url.pathname === '/v2/voices') {
        if (el.scopedVoices) return denied('voices_read')
        return json(200, {
          voices: [
            { voice_id: 'voiceAAAAAAAAAAAA0001', name: 'Dry Woman', category: 'premade', labels: { gender: 'female', age: 'middle aged' }, description: 'Low and dry.' },
            { voice_id: 'voiceBBBBBBBBBBBB0002', name: 'Young Man', category: 'premade', labels: { gender: 'male', age: 'young' }, description: 'Bright.' },
          ],
          has_more: false,
          total_count: 2,
          next_page_token: null,
        })
      }
      const tts = /^\/v1\/text-to-speech\/([A-Za-z0-9]+)$/.exec(url.pathname)
      if (tts && req.method === 'POST') {
        const b = JSON.parse(body)
        if (el.failTts && el.failTts(b, el)) return json(el.failStatus || 500, { detail: { status: 'boom', message: 'synthesis failed' } })
        el.tts.push({ voice: tts[1], text: b.text, model: b.model_id, format: url.searchParams.get('output_format') })
        el.used += b.text.length
        res.setHeader('content-type', 'audio/mpeg')
        return res.end(Buffer.from('ID3' + b.text))
      }
      if (url.pathname === '/v1/music' && req.method === 'POST') {
        const b = JSON.parse(body)
        el.music.push(b)
        res.setHeader('content-type', 'audio/mpeg')
        return res.end(Buffer.from('ID3music' + b.prompt.slice(0, 20)))
      }
      if (url.pathname === '/v1/text-to-voice/design') return json(200, { previews: [{ generated_voice_id: 'genAAAAAAAAAAAAAAAA01', audio_base_64: '' }], text: 'x' })
      if (url.pathname === '/v1/text-to-voice') {
        el.designed.push(JSON.parse(body))
        return json(200, { voice_id: 'designedAAAAAAAAAA01', name: JSON.parse(body).voice_name })
      }
      json(404, { detail: 'not found' })
    })
  })
  await new Promise(r => eleven.listen(0, '127.0.0.1', r))
  const elevenPort = eleven.address().port

  const config = {
    gemini: {
      command: options.noGemini ? 'agy-is-not-installed-here' : [process.execPath, path.join(STUBS, 'agy.mjs')],
      model: 'gemini-4-neon-high',
      timeoutMinutes: options.geminiMinutes || 1,
      graceSeconds: 2,
    },
    codex: {
      command: options.noCodex ? 'codex-is-not-installed-here' : [process.execPath, path.join(STUBS, 'codex.mjs')],
      model: 'gpt-6.3-astra',
      effort: 'high',
      timeoutMinutes: options.codexMinutes || 1,
    },
    qwen: {
      command: [process.execPath, path.join(STUBS, 'opencode.mjs')],
      provider: 'ollama',
      model: 'qwen3.8:27b',
      ollamaUrl: `http://127.0.0.1:${port}`,
      timeoutMinutes: 1,
      contextLength: 32768,
    },
    elevenlabs: { apiUrl: `http://127.0.0.1:${elevenPort}`, maxCharactersPerRun: options.maxCharacters ?? 15000, maxMusicSecondsPerRun: 600, allowVoiceDesign: Boolean(options.allowVoiceDesign), voiceLibrary: options.voiceLibrary || [] },
    bigFiles: { minLines: 50, minBytes: 4000, maxDigests: options.maxDigests || 12 },
    threeD: { blender: false, skillName: 'text-to-3d-asset' },
  }
  const configFile = path.join(dir, '..', path.basename(dir) + '.config.json')
  fs.writeFileSync(configFile, JSON.stringify(config))
  const stubLog = path.join(dir, '..', path.basename(dir) + '.stubs.jsonl')
  fs.writeFileSync(stubLog, '')
  const fakeHome = path.join(dir, '..', path.basename(dir) + '.home')
  fs.mkdirSync(fakeHome, { recursive: true })

  const world = {
    dir,
    home: slash(REPO),
    env: {
      ...process.env,
      // An empty home folder: what is installed for the real user must not change a test result.
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      // No key from the machine that runs the tests. A test turns the ElevenLabs seat on with { eleven: true }.
      ELEVENLABS_API_KEY: options.eleven ? ELEVEN_KEY : '',
      COURSE_KIT_CONFIG: path.join(fakeHome, 'no-course-kit.json'),
      SOFTWARE_FACTORY_CONFIG: configFile,
      STUB_LOG: stubLog,
      AGY_STUB_MODE: options.agyMode || 'ok',
      CODEX_STUB_MODE: options.codexMode || 'ok',
      OPENCODE_STUB_MODE: options.opencodeMode || 'ok',
    },
    calls: [],
    commands: [],
    created: [],
    unloaded: [],
    eleven: el,
    storyWrites: 0,
    revisions: [],
    saves: 0,
    runDir: null,
    plan: options.plan || DEFAULT_PLAN,
    planQueue: (options.planQueue || []).slice(),
    brief: options.brief || { stack: 'JavaScript (ES modules)', testCommand: 'node --test', greenfield: false, involves3d: true, bigFiles: [], droppedBigFiles: 0 },
    stubCalls: () => fs.readFileSync(stubLog, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)),
    file: (...parts) => path.join(dir, world.runDir || '', ...parts),
    async close() {
      await new Promise(r => server.close(r))
      await new Promise(r => eleven.close(r))
      for (const p of [dir, configFile, stubLog, fakeHome]) fs.rmSync(p, { recursive: true, force: true })
    },
  }

  const write = (relPath, text) => {
    const full = path.join(dir, relPath)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, text)
  }
  const tick = '`'
  const quoted = (prompt, re) => {
    const m = re.exec(prompt)
    if (!m) throw new Error('the prompt does not name the expected path: ' + re)
    return m[1]
  }

  async function relay(prompt) {
    const line = prompt.split('\n').find(l => l.startsWith('    node "'))
    if (!line) throw new Error('relay prompt without a command')
    const command = line.trim()
    world.commands.push(command)
    const tokens = tokenize(command)
    const r = await run(process.execPath, tokens.slice(1), { cwd: dir, env: world.env })
    const last = r.stdout.trim().split(/\r?\n/).filter(Boolean).pop() || ''
    try {
      const parsed = JSON.parse(last)
      const receipt = parsed.receipt || parsed
      if (receipt && receipt.runDir && receipt.seats) world.runDir = receipt.runDir
    } catch {
      /* the workflow deals with it */
    }
    if (options.garbleRelay && options.garbleRelay(command, world)) return { exitCode: r.code, json: 'not json at all' }
    return { exitCode: r.code, json: last }
  }

  async function save(prompt) {
    world.saves++
    const file = quoted(prompt, new RegExp('Write the file ' + tick + '([^' + tick + ']+)' + tick))
    let text = prompt.slice(prompt.indexOf('<<<JSON\n') + 8, prompt.lastIndexOf('\nJSON>>>'))
    if (options.corruptSaves && world.saves <= options.corruptSaves) text = text.replace('"summary"', '"sumary"')
    write(file, text)
    if (!world.runDir) world.runDir = file.split('/').slice(0, 3).join('/')
    const command = /from the project folder: (node .*)$/m.exec(prompt)[1]
    const r = await run(process.execPath, tokenize(command).slice(1), { cwd: dir, env: world.env })
    return { exitCode: r.code, json: r.stdout.trim() }
  }

  const answer = async (prompt, opts) => {
    const L = opts.label || ''
    if (prompt.startsWith('You are a relay.')) return relay(prompt)
    if (prompt.startsWith('Save one JSON document')) return save(prompt)
    if (L === 'brief') {
      write(world.runDir + '/brief.md', '# Brief\n')
      return world.brief
    }
    if (L.startsWith('digest ')) {
      const digestPath = quoted(prompt, new RegExp('Then write ' + tick + '([^' + tick + ']+)' + tick))
      if (options.failDigest && prompt.includes(options.failDigest)) return { ok: false, digestPath }
      write(digestPath, '# Digest\n')
      return { ok: true, digestPath }
    }
    if (L.startsWith('plan: ')) {
      if (options.failPlanner === opts.model) return null
      write(`${world.runDir}/plans/${opts.model}.md`, `# Plan by ${opts.model}\n`)
      return { path: `${world.runDir}/plans/${opts.model}.md`, summary: 'A plan.' }
    }
    if (L.startsWith('review by ')) {
      write(`${world.runDir}/reviews/${opts.model}.md`, `# Review by ${opts.model}\n`)
      return { path: `${world.runDir}/reviews/${opts.model}.md`, summary: 'A review.' }
    }
    if (L.startsWith('final plan')) {
      if (options.failSynth === opts.model) return null
      write(world.runDir + '/PLAN.md', '# Final plan\n')
      return structuredClone(world.planQueue.length ? world.planQueue.shift() : world.plan)
    }
    if (L === 'revise plan') {
      world.revisions.push(prompt)
      return structuredClone(world.planQueue.length ? world.planQueue.shift() : world.plan)
    }
    if (L.startsWith('sign-off')) return options.opusVote ? options.opusVote(world) : { approve: true, blocking: [] }
    if (L.endsWith(' check Qwen')) {
      const id = L.split(' ')[0]
      const n = world.calls.filter(c => c.label === L).length
      const verdict = options.check ? options.check(id, n) : { pass: true, problems: [] }
      if (verdict && !verdict.pass) write(`${world.runDir}/feedback/${id}.md`, '1. Wrong.\n')
      return verdict
    }
    if (L.includes(' 3D Fable: ')) {
      if (options.failFable3d) return { ok: false, rendered: false, notes: 'could not model it' }
      const id = L.split(' ')[0]
      write(`${world.runDir}/assets/${id}/fable/build.py`, 'import bpy\n')
      return { ok: true, rendered: false, script: `${world.runDir}/assets/${id}/fable/build.py`, preview: '', notes: 'not run' }
    }
    if (L.includes(' 3D final: ')) return { ok: true, chosen: 'merged', files: ['assets/crate/crate.glb'], preview: 'assets/crate/preview.png', notes: 'merged' }
    if (L.startsWith('regression round ') && options.regressionEdits) options.regressionEdits(world, dir)
    if (/^wave \d+ integration$/.test(L)) return options.gate ? options.gate(L) : { ok: true, ran: 'node --check', fixed: [], summary: 'holds together' }
    if (L.includes(' tests, Sonnet: ')) {
      const id = L.split(' ')[0]
      return options.tests ? options.tests(id, prompt) : { testFiles: [`tests/${id}.test.js`], passing: true, implBugs: [], notes: '' }
    }
    if (L.startsWith('regression round ')) {
      const round = Number(L.split(' ')[2])
      return options.regression ? options.regression(round) : { green: true, command: 'node --test', failing: [], fixed: [], summary: 'all pass' }
    }
    // --- The game studio ---
    const taskOf = () => world.plan.tasks.find(t => t.id === L.split(' ')[0])
    const storyFile = (f, lines) => {
      if (f.endsWith('.md')) return '# Outline\n\nMara waits at the ferry.\n'
      if (f.includes('voice')) {
        return JSON.stringify({
          outputDir: 'assets/audio/voice',
          characters: { Mara: { description: 'Woman in her forties. Low, dry voice.' }, Tom: { description: 'Young man. Bright voice.' } },
          lines: [{ id: 'mara_01', character: 'Mara', text: lines[0] }, { id: 'tom_01', character: 'Tom', text: lines[1] }],
        }, null, 2)
      }
      return JSON.stringify({ intro: lines[0], reply: lines[1] }, null, 2)
    }
    if (/ story, Fable: /.test(L)) {
      if (options.failFableStory) return null
      world.storyWrites++
      const t = taskOf()
      const lines = options.dirtyStory ? DIRTY_LINES : CLEAN_LINES
      for (const f of t.files) write(f, storyFile(f, lines))
      return { done: true, filesChanged: t.files, notes: '' }
    }
    if (/ story revision, Fable$/.test(L)) return { done: true, filesChanged: [], notes: 'kept' }
    if (/^game text correction \d+, Fable: /.test(L)) {
      if (options.failFableFix) return null
      // An editor who switches the rule off instead of correcting the text.
      if (options.cheatFix) write('software-factory.prose.json', JSON.stringify({ allow: [{ term: 'summary', reason: 'x' }], off: ['em-dash', 'summary-opener'] }))
      else if (!options.neverFixText) {
        for (const t of world.plan.tasks.filter(x => x.kind === 'story')) {
          for (const f of t.textFiles || []) {
            const full = path.join(dir, f)
            if (!fs.existsSync(full)) continue
            fs.writeFileSync(full, fs.readFileSync(full, 'utf8').replace(/ \u2014 /g, '. ').replace(/\u2014/g, ', ').replace(/In summary, /g, ''))
          }
        }
      }
      return { done: true, filesChanged: [], notes: '' }
    }
    if (/ casting, Fable$/.test(L)) {
      if (options.failCasting) return null
      const castFile = quoted(prompt, new RegExp('Write ' + tick + '([^' + tick + ']+)' + tick + ', a JSON object'))
      const voicesFile = quoted(prompt, new RegExp('listed in ' + tick + '([^' + tick + ']+)' + tick))
      const script = JSON.parse(fs.readFileSync(path.join(dir, taskOf().voiceScript), 'utf8'))
      const available = JSON.parse(fs.readFileSync(path.join(dir, voicesFile), 'utf8'))
      const cast = fs.existsSync(path.join(dir, castFile)) ? JSON.parse(fs.readFileSync(path.join(dir, castFile), 'utf8')) : {}
      Object.keys(script.characters).forEach((name, i) => {
        if (cast[name]) return
        cast[name] = options.designFor === name ? { design: script.characters[name].description } : { voice_id: available[i % available.length].voice_id, name: available[i % available.length].name, why: 'fits' }
      })
      write(castFile, JSON.stringify(cast, null, 2))
      return { done: true, filesChanged: [castFile], notes: '' }
    }
    if (/ music, Fable: /.test(L)) {
      if (options.failComposer) return null
      const t = taskOf()
      const base = t.musicOutputDir + '/' + t.musicName
      const fixing = prompt.includes('could not be turned into a MIDI file')
      const score = options.badScore && !fixing ? { tempo: 96, tracks: [{ name: 'Lead', notes: [{ pitch: 'H9', start: 0, duration: 1 }] }] } : { tempo: 96, tracks: [{ name: 'Lead', program: 21, notes: [{ pitch: 'E4', start: 0, duration: 2 }, { pitch: 'G4', start: 2, duration: 2 }] }] }
      write(base + '.score.json', JSON.stringify(score))
      write(base + '.prompt.txt', 'A slow instrumental for accordion and low strings, 96 BPM, in E minor. It loops without a seam.')
      return { done: true, filesChanged: [base + '.score.json', base + '.prompt.txt'], notes: '' }
    }
    if (/ 3D generated, Fable: /.test(L)) {
      return options.generated3d ? options.generated3d(world) : { ok: true, files: ['assets/heron/heron.glb'], preview: 'assets/heron/preview.png', notes: 'generated' }
    }
    if (/^\S+ (Opus|Sonnet): /.test(L)) {
      if (options.codeWrites) options.codeWrites(L, write)
      return options.implement ? options.implement(L, prompt) : { done: true, filesChanged: [], notes: '' }
    }
    throw new Error('the workflow called an agent the test world does not know: ' + JSON.stringify(L))
  }

  let seq = 0
  world.agent = async (prompt, opts = {}) => {
    const call = { label: opts.label || '', model: opts.model || null, phase: opts.phase || null, effort: opts.effort || null, schema: Boolean(opts.schema), prompt, start: seq++, end: null }
    world.calls.push(call)
    try {
      return await answer(prompt, opts)
    } finally {
      call.end = seq++
    }
  }
  return world
}

/** The calls whose label matches, in order. */
export function callsMatching(world, re) {
  return world.calls.filter(c => re.test(c.label))
}

/** True if two recorded calls were running at the same time. */
export function overlapped(a, b) {
  return a.start < b.end && b.start < a.end
}
