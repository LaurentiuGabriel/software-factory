#!/usr/bin/env node
// The music seat.
//
//   node music.mjs midi     --run <run dir> --task-id <id>   turn the composer's score into a MIDI file (free, offline)
//   node music.mjs generate --run <run dir> --task-id <id>   produce the audio with ElevenLabs Music (paid)
//
// The composer (Claude Fable) writes two files next to each other:
//   <dir>/<name>.score.json   the main theme as notes
//   <dir>/<name>.prompt.txt   the description of the finished piece
// `midi` needs only the score. `generate` needs the prompt and an API key. It
// stays inside the limit of seconds for the run, and it does not produce the
// same piece twice.

import fs from 'node:fs'
import path from 'node:path'
import {
  loadConfig, parseArgs, resolveRunDir, loadPlan, safeId, assertInside, rel, writeFileEnsured, saveReceipt, isMain,
  BridgeError, runBridge, finish,
} from './lib.mjs'
import { requireKey, call, hash, extensionFor, readJson, readSpend, addSpend } from './eleven.mjs'

const SEAT = 'music'
const TICKS = 480
const NOTE = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }

function piece(c) {
  const id = safeId(c.flags['task-id'], '--task-id')
  const task = (loadPlan(c.runDir).tasks || []).find(t => t.id === id)
  if (!task) throw new BridgeError(`plan.json has no task ${id}`)
  if (task.kind !== 'music') throw new BridgeError(`task ${id} is not a music task`)
  const name = safeId(task.musicName, 'musicName')
  const dir = assertInside(c.cwd, path.resolve(c.cwd, String(task.musicOutputDir || '')), 'musicOutputDir')
  return { id, task, name, dir, base: path.join(dir, name) }
}

/** "C4" is 60, "F#3" is 54, "Bb2" is 46. A number is taken as it is. */
export function pitchOf(note) {
  if (Number.isInteger(note)) {
    if (note < 0 || note > 127) throw new BridgeError(`pitch ${note} is outside 0-127`)
    return note
  }
  const m = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(String(note).trim())
  if (!m) throw new BridgeError(`"${note}" is not a note. Write notes as C4, F#3 or Bb2, or as a number from 0 to 127.`)
  const p = NOTE[m[1].toLowerCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (Number(m[3]) + 1) * 12
  if (p < 0 || p > 127) throw new BridgeError(`"${note}" is outside the range of MIDI`)
  return p
}

function varLen(n) {
  const bytes = [n & 0x7f]
  while ((n >>= 7)) bytes.unshift((n & 0x7f) | 0x80)
  return bytes
}

function chunk(tag, data) {
  const head = Buffer.alloc(8)
  head.write(tag, 0, 'latin1')
  head.writeUInt32BE(data.length, 4)
  return Buffer.concat([head, Buffer.from(data)])
}

/**
 * A standard MIDI file (format 1) from a score:
 * { tempo, timeSignature: [4, 4], tracks: [{ name, program, drums, notes: [{ pitch, start, duration, velocity }] }] }
 * `start` and `duration` are in beats.
 */
export function scoreToMidi(score) {
  const tempo = Number(score.tempo)
  if (!(tempo >= 20 && tempo <= 300)) throw new BridgeError('the score needs a "tempo" between 20 and 300')
  const [num, den] = Array.isArray(score.timeSignature) ? score.timeSignature : [4, 4]
  if (!Array.isArray(score.tracks) || !score.tracks.length) throw new BridgeError('the score has no "tracks"')
  if (score.tracks.length > 15) throw new BridgeError('the score has more than 15 tracks')

  const micros = Math.round(60000000 / tempo)
  const conductor = [
    0, 0xff, 0x51, 3, (micros >> 16) & 0xff, (micros >> 8) & 0xff, micros & 0xff,
    0, 0xff, 0x58, 4, num, Math.round(Math.log2(den)), 24, 8,
    0, 0xff, 0x2f, 0,
  ]
  const chunks = [chunk('MTrk', conductor)]
  let beats = 0
  let notes = 0
  let melodic = 0
  for (const track of score.tracks) {
    if (!Array.isArray(track.notes) || !track.notes.length) throw new BridgeError(`track "${track.name || '?'}" has no notes`)
    // Channel 10 (index 9) is the drum kit. Melodic tracks take the other channels in turn.
    const channel = track.drums ? 9 : melodic++ >= 9 ? melodic : melodic - 1
    const events = []
    for (const n of track.notes) {
      const pitch = pitchOf(n.pitch ?? n.note)
      const start = Number(n.start)
      const duration = Number(n.duration)
      if (!(start >= 0) || !(duration > 0)) throw new BridgeError(`a note in "${track.name || '?'}" needs "start" (0 or more) and "duration" (more than 0), in beats`)
      const velocity = Math.max(1, Math.min(127, Math.round(Number(n.velocity) || 90)))
      events.push({ tick: Math.round(start * TICKS), order: 1, bytes: [0x90 | channel, pitch, velocity] })
      events.push({ tick: Math.round((start + duration) * TICKS), order: 0, bytes: [0x80 | channel, pitch, 0] })
      beats = Math.max(beats, start + duration)
      notes++
    }
    events.sort((a, b) => a.tick - b.tick || a.order - b.order)
    const name = Buffer.from(String(track.name || 'Track').slice(0, 60), 'latin1')
    const data = [0, 0xff, 0x03, ...varLen(name.length), ...name]
    if (!track.drums) data.push(0, 0xc0 | channel, Math.max(0, Math.min(127, Math.round(Number(track.program) || 0))))
    let at = 0
    for (const e of events) {
      data.push(...varLen(e.tick - at), ...e.bytes)
      at = e.tick
    }
    data.push(0, 0xff, 0x2f, 0)
    chunks.push(chunk('MTrk', data))
  }
  const head = Buffer.alloc(6)
  head.writeUInt16BE(1, 0)
  head.writeUInt16BE(chunks.length, 2)
  head.writeUInt16BE(TICKS, 4)
  return { bytes: Buffer.concat([chunk('MThd', head), ...chunks]), tracks: score.tracks.length, notes, beats, seconds: Math.round((beats * 60) / tempo) }
}

async function midi(c) {
  const p = piece(c)
  const scoreFile = `${p.base}.score.json`
  if (!fs.existsSync(scoreFile)) throw new BridgeError(`the score ${rel(c.cwd, scoreFile)} does not exist`)
  let score
  try {
    score = JSON.parse(fs.readFileSync(scoreFile, 'utf8'))
  } catch (e) {
    throw new BridgeError(`the score is not valid JSON: ${e.message}`)
  }
  const m = scoreToMidi(score)
  const out = writeFileEnsured(`${p.base}.mid`, m.bytes)
  const r = { ok: true, seat: SEAT, task: 'midi', taskId: p.id, file: rel(c.cwd, out), tracks: m.tracks, notes: m.notes, seconds: m.seconds }
  saveReceipt(c.runDir, `music-midi-${p.id}`, r)
  finish(r)
}

async function generate(c) {
  const p = piece(c)
  const cfg = c.cfg.elevenlabs
  const done = extra => {
    const r = { seat: SEAT, task: 'generate', taskId: p.id, via: 'ElevenLabs Music', model: cfg.musicModel, ...extra }
    saveReceipt(c.runDir, `music-generate-${p.id}`, r)
    finish(r)
  }
  const promptFile = `${p.base}.prompt.txt`
  if (!fs.existsSync(promptFile)) throw new BridgeError(`the music prompt ${rel(c.cwd, promptFile)} does not exist`)
  const prompt = fs.readFileSync(promptFile, 'utf8').trim()
  if (prompt.length < 20) throw new BridgeError('the music prompt is too short to describe a piece')
  const seconds = Math.round(Number(p.task.musicSeconds) || 0)
  if (seconds < 3 || seconds > 600) throw new BridgeError('musicSeconds must be between 3 and 600')

  const format = cfg.musicFormat || 'mp3_44100_128'
  const out = `${p.base}.${extensionFor(format)}`
  const manifestFile = path.join(p.dir, 'music-manifest.json')
  const manifest = readJson(manifestFile, {})
  const h = hash(cfg.musicModel, format, seconds, prompt)
  if (manifest[p.name]?.hash === h && fs.existsSync(out) && fs.statSync(out).size > 0) {
    done({ ok: true, file: rel(c.cwd, out), seconds, cached: true, detail: 'this piece was already produced from the same prompt' })
  }

  const spent = readSpend(c.runDir).musicSeconds
  const cap = Number(cfg.maxMusicSecondsPerRun) || 0
  if (cap && spent + seconds > cap) {
    done({ ok: false, detail: `this piece is ${seconds} seconds; this run has produced ${spent} of its limit of ${cap} (elevenlabs.maxMusicSecondsPerRun). Nothing was produced.` })
  }
  const { key } = requireKey(c.cfg, c.cwd)
  const r = await call(c.cfg, key, 'POST', `/v1/music?output_format=${encodeURIComponent(format)}`, {
    body: { prompt, music_length_ms: seconds * 1000, model_id: cfg.musicModel, force_instrumental: true },
    binary: true,
    timeoutMs: 10 * 60 * 1000,
  })
  if (!r.ok) done({ ok: false, detail: r.error })
  if (!r.bytes.length) done({ ok: false, detail: 'ElevenLabs returned an empty file' })
  writeFileEnsured(out, r.bytes)
  manifest[p.name] = { hash: h, file: path.basename(out), seconds, model: cfg.musicModel }
  writeFileEnsured(manifestFile, JSON.stringify(manifest, null, 2))
  addSpend(c.runDir, { musicSeconds: seconds })
  done({ ok: true, file: rel(c.cwd, out), seconds, bytes: r.bytes.length, cached: false, detail: '' })
}

if (isMain(import.meta.url)) {
  await runBridge(SEAT, async () => {
    const { flags, rest } = parseArgs(process.argv.slice(2))
    const cwd = path.resolve(typeof flags.cwd === 'string' ? flags.cwd : process.cwd())
    const task = rest[0]
    if (task !== 'midi' && task !== 'generate') throw new BridgeError(`unknown task "${task}". Use one of: midi, generate`)
    const c = { flags, cwd, cfg: loadConfig(), runDir: resolveRunDir(cwd, flags.run) }
    await (task === 'midi' ? midi(c) : generate(c))
  })
}
