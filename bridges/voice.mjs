#!/usr/bin/env node
// The voice seat: character voices from the ElevenLabs API.
//
//   node voice.mjs check                                   is there a key, and how much quota is left? (free)
//   node voice.mjs voices --run <run dir> --task-id <id>   list the voices of the account for casting (free)
//   node voice.mjs speak  --run <run dir> --task-id <id>   record the lines of the task's voice script (paid)
//
// `speak` records only from a voice script that passed the game-text check and
// has not changed since. It stays inside the character limit of the run and
// of the account, and it never records the same line twice: a line whose
// voice, model and text are unchanged is taken from the earlier recording.

import fs from 'node:fs'
import path from 'node:path'
import {
  loadConfig, parseArgs, resolveRunDir, loadPlan, safeId, assertInside, checksum, rel, writeFileEnsured, saveReceipt, isMain,
  BridgeError, runBridge, finish,
} from './lib.mjs'
import { findKey, requireKey, call, account, hash, extensionFor, readJson, readSpend, addSpend } from './eleven.mjs'
import { readStamps } from './prose-lint.mjs'

const SEAT = 'elevenlabs'
const VOICE_ID = /^[A-Za-z0-9]{8,64}$/
const LINE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/

function taskOf(c) {
  const id = safeId(c.flags['task-id'], '--task-id')
  const task = (loadPlan(c.runDir).tasks || []).find(t => t.id === id)
  if (!task) throw new BridgeError(`plan.json has no task ${id}`)
  if (task.kind !== 'voice') throw new BridgeError(`task ${id} is not a voice task`)
  if (!task.voiceScript) throw new BridgeError(`task ${id} names no voice script`)
  return { id, task }
}

/** Read and check the voice script. Everything in it was written by a model. */
export function loadScript(cwd, scriptPath) {
  const file = assertInside(cwd, path.resolve(cwd, scriptPath), 'voice script')
  if (!fs.existsSync(file)) throw new BridgeError(`the voice script ${scriptPath} does not exist`)
  const content = fs.readFileSync(file, 'utf8')
  let script
  try {
    script = JSON.parse(content)
  } catch (e) {
    throw new BridgeError(`the voice script is not valid JSON: ${e.message}`)
  }
  if (typeof script.outputDir !== 'string' || !script.outputDir.trim()) throw new BridgeError('the voice script needs an "outputDir"')
  const outputDir = assertInside(cwd, path.resolve(cwd, script.outputDir), 'outputDir of the voice script')
  if (!Array.isArray(script.lines) || !script.lines.length) throw new BridgeError('the voice script has no "lines"')
  const seen = new Set()
  for (const line of script.lines) {
    if (!LINE_ID.test(line.id || '')) throw new BridgeError(`line id ${JSON.stringify(line.id)} must be letters, digits, "-" or "_"`)
    if (seen.has(line.id)) throw new BridgeError(`line id ${line.id} is used twice`)
    seen.add(line.id)
    if (typeof line.character !== 'string' || !line.character.trim()) throw new BridgeError(`line ${line.id} names no character`)
    if (typeof line.text !== 'string' || !line.text.trim()) throw new BridgeError(`line ${line.id} has no text`)
  }
  const characters = [...new Set(script.lines.map(l => l.character))]
  return { file, content, script, outputDir, characters, castFile: path.join(outputDir, 'cast.json') }
}

async function check(c) {
  const found = findKey(c.cfg, c.cwd)
  if (!found) finish({ ok: false, seat: SEAT, detail: 'No ElevenLabs API key was found (ELEVENLABS_API_KEY, a .env in the project, or elevenlabs.keyFile).' })
  const a = await account(c.cfg, found.key)
  if (!a.ok) finish({ ok: false, seat: SEAT, keyFrom: found.source, detail: a.error })
  finish({
    ok: true,
    seat: SEAT,
    keyFrom: found.source,
    tier: a.tier,
    charactersLeft: a.left,
    detail: a.unknown ? 'the key is restricted and may not read the account, so the remaining quota is unknown' : `${a.left} characters left on the ${a.tier} plan`,
  })
}

async function voices(c) {
  const { id, task } = taskOf(c)
  const s = loadScript(c.cwd, task.voiceScript)
  const { key } = requireKey(c.cfg, c.cwd)
  let list = []
  let from = 'the ElevenLabs account'
  let token = ''
  for (let page = 0; page < 5; page++) {
    const r = await call(c.cfg, key, 'GET', `/v2/voices?page_size=100${token ? `&next_page_token=${encodeURIComponent(token)}` : ''}`, { timeoutMs: 30000 })
    if (!r.ok && r.scoped) {
      // A restricted key may record without being allowed to list voices. Then the voices to choose from are in the settings.
      list = (c.cfg.elevenlabs.voiceLibrary || []).filter(x => x && VOICE_ID.test(x.voice_id || '')).map(x => ({ voice_id: x.voice_id, name: x.name || '', category: 'library', labels: x.labels || {}, description: x.description || '' }))
      from = 'elevenlabs.voiceLibrary in factory.config.json'
      if (!list.length) {
        finish({
          ok: false,
          seat: SEAT,
          task: 'voices',
          taskId: id,
          detail: 'This API key may not list voices. Use a key with the "Voices: read" permission, or list the voices to choose from as elevenlabs.voiceLibrary in factory.config.json: [{ "voice_id": "...", "name": "...", "description": "..." }].',
        })
      }
      break
    }
    if (!r.ok) finish({ ok: false, seat: SEAT, task: 'voices', taskId: id, detail: r.error })
    for (const v of r.json.voices || []) {
      list.push({ voice_id: v.voice_id, name: v.name || '', category: v.category || '', labels: v.labels || {}, description: v.description || '' })
    }
    if (!r.json.has_more || !r.json.next_page_token) break
    token = r.json.next_page_token
  }
  const out = writeFileEnsured(path.join(c.runDir, `voices-${id}.json`), JSON.stringify(list, null, 2))
  const cast = readJson(s.castFile, {})
  finish({
    ok: list.length > 0,
    seat: SEAT,
    task: 'voices',
    taskId: id,
    voices: list.length,
    voicesFrom: from,
    voicesFile: rel(c.cwd, out),
    castFile: rel(c.cwd, s.castFile),
    characters: s.characters,
    alreadyCast: s.characters.filter(n => cast[n]?.voice_id),
    lines: s.script.lines.length,
    textCharacters: s.script.lines.reduce((n, l) => n + l.text.length, 0),
    mayDesignVoices: Boolean(c.cfg.elevenlabs.allowVoiceDesign),
    detail: list.length ? '' : 'the account has no voices',
  })
}

/** Create a new voice from a description. It stays in the account, so it is made once and recorded in the cast. */
async function designVoice(c, key, character, description) {
  const preview = await call(c.cfg, key, 'POST', '/v1/text-to-voice/design', { body: { voice_description: description, auto_generate_text: true }, timeoutMs: 180000 })
  if (!preview.ok) return { ok: false, error: preview.error }
  const generated = preview.json.previews?.[0]?.generated_voice_id
  if (!generated) return { ok: false, error: 'Voice Design returned no preview' }
  const saved = await call(c.cfg, key, 'POST', '/v1/text-to-voice', {
    body: { voice_name: `${path.basename(c.cwd)} ${character}`.slice(0, 80), voice_description: description, generated_voice_id: generated },
    timeoutMs: 60000,
  })
  if (!saved.ok) return { ok: false, error: saved.error }
  return { ok: true, voice_id: saved.json.voice_id, name: saved.json.name || character }
}

async function speak(c) {
  const { id, task } = taskOf(c)
  const s = loadScript(c.cwd, task.voiceScript)
  const done = extra => {
    const r = { seat: SEAT, task: 'speak', taskId: id, via: 'ElevenLabs API', model: c.cfg.elevenlabs.ttsModel, ...extra }
    saveReceipt(c.runDir, `voice-speak-${id}`, r)
    finish(r)
  }

  // 1. Only text that passed the check, and has not changed since.
  const stamp = readStamps(c.runDir)[rel(c.cwd, s.file)]
  const now = checksum(s.content)
  if (!stamp || stamp.len !== now.len || stamp.sum !== now.sum) {
    done({ ok: false, detail: `the voice script ${rel(c.cwd, s.file)} has not passed the game-text check in its present form. Nothing was recorded.` })
  }

  const { key } = requireKey(c.cfg, c.cwd)
  const cfg = c.cfg.elevenlabs
  const format = cfg.outputFormat || 'mp3_44100_128'
  const ext = extensionFor(format)

  // 2. Every character needs a voice.
  const cast = readJson(s.castFile, {})
  const designed = []
  for (const name of s.characters) {
    const entry = cast[name]
    if (entry?.voice_id) {
      if (!VOICE_ID.test(entry.voice_id)) done({ ok: false, detail: `the cast gives ${name} a voice id that is not valid` })
      continue
    }
    if (entry?.design && cfg.allowVoiceDesign) {
      const v = await designVoice(c, key, name, String(entry.design))
      if (!v.ok) done({ ok: false, detail: `could not design a voice for ${name}: ${v.error}`, designed })
      cast[name] = { ...entry, voice_id: v.voice_id, name: v.name, designed: true }
      writeFileEnsured(s.castFile, JSON.stringify(cast, null, 2))
      designed.push(name)
      continue
    }
    done({
      ok: false,
      detail: entry?.design
        ? `${name} asks for a designed voice, but elevenlabs.allowVoiceDesign is off`
        : `${name} has no voice in ${rel(c.cwd, s.castFile)}`,
    })
  }

  // 3. What is new? A line with the same voice, model, settings and text is already recorded.
  const manifestFile = path.join(s.outputDir, 'voice-manifest.json')
  const manifest = readJson(manifestFile, {})
  const todo = []
  const cached = []
  for (const line of s.script.lines) {
    const voice = cast[line.character]
    const h = hash(voice.voice_id, cfg.ttsModel, voice.settings || null, format, line.text)
    const file = path.join(s.outputDir, `${line.id}.${ext}`)
    if (manifest[line.id]?.hash === h && fs.existsSync(file) && fs.statSync(file).size > 0) cached.push(line.id)
    else todo.push({ line, voice, h, file })
  }

  // 4. Stay inside the limits before spending anything.
  const need = todo.reduce((n, t) => n + t.line.text.length, 0)
  const spent = readSpend(c.runDir).characters
  const cap = Number(cfg.maxCharactersPerRun) || 0
  if (cap && spent + need > cap) {
    done({ ok: false, detail: `these lines need ${need} characters; this run has used ${spent} of its limit of ${cap} (elevenlabs.maxCharactersPerRun). Nothing was recorded.`, cached: cached.length })
  }
  if (need) {
    const a = await account(c.cfg, key)
    if (!a.ok) done({ ok: false, detail: a.error })
    if (!a.unknown && a.left < need) done({ ok: false, detail: `these lines need ${need} characters and the account has ${a.left} left. Nothing was recorded.`, cached: cached.length })
  }

  // 5. Record, one line at a time. Each result is written down at once, so a stop loses nothing.
  const failed = []
  let used = 0
  let recorded = 0
  for (const t of todo) {
    const r = await call(c.cfg, key, 'POST', `/v1/text-to-speech/${t.voice.voice_id}?output_format=${encodeURIComponent(format)}`, {
      body: { text: t.line.text, model_id: cfg.ttsModel, ...(t.voice.settings ? { voice_settings: t.voice.settings } : {}) },
      binary: true,
    })
    if (!r.ok || !r.bytes.length) {
      failed.push({ id: t.line.id, why: r.ok ? 'empty audio' : r.error })
      // A refused key, a missing permission or an empty quota will not get better on the next line.
      if (r.status === 401 || r.status === 429 || r.scoped) break
      continue
    }
    writeFileEnsured(t.file, r.bytes)
    manifest[t.line.id] = { hash: t.h, file: path.basename(t.file), character: t.line.character, voice_id: t.voice.voice_id, characters: t.line.text.length }
    writeFileEnsured(manifestFile, JSON.stringify(manifest, null, 2))
    addSpend(c.runDir, { characters: t.line.text.length })
    used += t.line.text.length
    recorded++
  }
  done({
    ok: failed.length === 0 && recorded + cached.length === s.script.lines.length,
    lines: s.script.lines.length,
    recorded,
    cached: cached.length,
    failed,
    charactersUsed: used,
    designed,
    outputDir: rel(c.cwd, s.outputDir),
    castFile: rel(c.cwd, s.castFile),
    detail: failed.length ? `${failed.length} lines were not recorded. First: ${failed[0].id}: ${failed[0].why}` : '',
  })
}

if (isMain(import.meta.url)) {
  await runBridge(SEAT, async () => {
    const { flags, rest } = parseArgs(process.argv.slice(2))
    const cwd = path.resolve(typeof flags.cwd === 'string' ? flags.cwd : process.cwd())
    const cfg = loadConfig()
    const task = rest[0]
    if (task === 'check') return check({ flags, cwd, cfg })
    if (task !== 'voices' && task !== 'speak') throw new BridgeError(`unknown task "${task}". Use one of: check, voices, speak`)
    const c = { flags, cwd, cfg, runDir: resolveRunDir(cwd, flags.run) }
    await (task === 'voices' ? voices(c) : speak(c))
  })
}
