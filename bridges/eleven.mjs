// Shared code for the ElevenLabs bridges (voice.mjs and music.mjs).
//
// The API key is read here and goes nowhere else: not into a receipt, a log, a
// prompt file or an error message.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { BridgeError } from './lib.mjs'

const KEY_LINE = /^\s*(?:export\s+)?ELEVENLABS_API_KEY\s*=\s*["']?([^"'\s#]+)["']?/m

function keyFromFile(file) {
  if (!file) return null
  const full = file.startsWith('~') ? path.join(os.homedir(), file.slice(1)) : file
  try {
    const m = KEY_LINE.exec(fs.readFileSync(full, 'utf8'))
    return m ? m[1] : null
  } catch {
    return null
  }
}

/**
 * Where the key may be, in order: the environment, a `.env` in the project,
 * the key file named in factory.config.json, the key file named in the
 * course-kit settings that the user's other skills share.
 * Returns { key, source } or null. `source` is a description, never the key.
 */
export function findKey(cfg, cwd) {
  if (process.env.ELEVENLABS_API_KEY) return { key: process.env.ELEVENLABS_API_KEY, source: 'the ELEVENLABS_API_KEY environment variable' }
  const fromEnvFile = keyFromFile(path.join(cwd, '.env'))
  if (fromEnvFile) return { key: fromEnvFile, source: 'the .env file of the project' }
  const fromConfig = keyFromFile(cfg.elevenlabs?.keyFile)
  if (fromConfig) return { key: fromConfig, source: 'the key file named in factory.config.json' }
  try {
    const kit = process.env.COURSE_KIT_CONFIG || path.join(os.homedir(), '.config', 'course-kit', 'config.json')
    const fromKit = keyFromFile(JSON.parse(fs.readFileSync(kit, 'utf8')).elevenlabs?.keyFile)
    if (fromKit) return { key: fromKit, source: 'the key file named in the course-kit settings' }
  } catch {
    /* no such settings */
  }
  return null
}

export function requireKey(cfg, cwd) {
  const found = findKey(cfg, cwd)
  if (!found) {
    throw new BridgeError(
      'No ElevenLabs API key was found. Set the ELEVENLABS_API_KEY environment variable, or put the line ELEVENLABS_API_KEY=... in a file and name that file as elevenlabs.keyFile in factory.config.json.',
    )
  }
  return found
}

function scrub(text, key) {
  return String(text || '').split(key).join('[key]').slice(0, 300)
}

/**
 * One call to the API. Returns { ok, status, json | bytes, error }.
 * `error` is safe to show: the key is removed from anything the server echoes.
 */
export async function call(cfg, key, method, route, { body, binary = false, timeoutMs = 120000 } = {}) {
  const base = String(cfg.elevenlabs?.apiUrl || 'https://api.elevenlabs.io').replace(/\/$/, '')
  let res
  try {
    res = await fetch(base + route, {
      method,
      headers: { 'xi-api-key': key, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    return { ok: false, status: 0, error: e.name === 'TimeoutError' ? `no answer from ElevenLabs within ${timeoutMs / 1000}s` : `could not reach ElevenLabs: ${scrub(e.message, key)}` }
  }
  if (!res.ok) {
    let detail = ''
    let code = ''
    try {
      const j = await res.json()
      const d = j.detail
      code = (d && typeof d === 'object' && !Array.isArray(d) && d.status) || ''
      detail = typeof d === 'string' ? d : d?.message || d?.status || (Array.isArray(d) ? d.map(x => x.msg).join('; ') : JSON.stringify(j))
    } catch {
      /* no JSON body */
    }
    // A key can be valid and still not be allowed to do one thing. That is not a refused key.
    const scoped = code === 'missing_permissions'
    const hint = scoped ? '' : res.status === 401 ? ' The API key was refused.' : res.status === 429 ? ' Too many requests, or the quota is used up.' : ''
    return { ok: false, status: res.status, code, scoped, error: `ElevenLabs answered ${res.status}.${hint} ${scrub(detail, key)}`.trim() }
  }
  if (binary) return { ok: true, status: res.status, bytes: Buffer.from(await res.arrayBuffer()) }
  return { ok: true, status: res.status, json: await res.json() }
}

/** The plan and what is left of the character quota. Leaves out the e-mail address the API also returns. */
export async function account(cfg, key) {
  const r = await call(cfg, key, 'GET', '/v1/user', { timeoutMs: 20000 })
  // A restricted key often has no right to read the account. It can still record: the quota is then unknown.
  if (!r.ok && r.scoped) return { ok: true, unknown: true, tier: 'unknown', used: 0, limit: 0, left: null }
  if (!r.ok) return { ok: false, error: r.error }
  const s = r.json.subscription || {}
  const used = Number(s.character_count) || 0
  const limit = Number(s.character_limit) || 0
  return { ok: true, tier: s.tier || 'unknown', used, limit, left: Math.max(0, limit - used) }
}

export function hash(...parts) {
  return crypto.createHash('sha256').update(parts.map(p => (typeof p === 'string' ? p : JSON.stringify(p))).join('\u0000')).digest('hex').slice(0, 32)
}

export function extensionFor(format) {
  const kind = String(format || 'mp3').split('_')[0]
  return { mp3: 'mp3', wav: 'wav', opus: 'opus', pcm: 'pcm', ulaw: 'ulaw', alaw: 'alaw', auto: 'mp3' }[kind] || 'mp3'
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

/** What this run has spent so far, kept on the blackboard so that a limit holds across several calls. */
export function spendFile(runDir) {
  return path.join(runDir, 'eleven-spend.json')
}

export function readSpend(runDir) {
  return { characters: 0, musicSeconds: 0, ...readJson(spendFile(runDir), {}) }
}

export function addSpend(runDir, what) {
  const s = readSpend(runDir)
  for (const [k, v] of Object.entries(what)) s[k] = (s[k] || 0) + v
  fs.writeFileSync(spendFile(runDir), JSON.stringify(s))
  return s
}
