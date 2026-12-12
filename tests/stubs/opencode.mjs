#!/usr/bin/env node
// A stand-in for `opencode run`. It reads the prompt file the Qwen bridge
// points it at and edits the files that prompt names, like a small model would.
// OPENCODE_STUB_MODE selects a failure: ok (default) | noop | error

import fs from 'node:fs'
import path from 'node:path'

const argv = process.argv.slice(2)
const mode = process.env.OPENCODE_STUB_MODE || 'ok'
const emit = ev => process.stdout.write(JSON.stringify(ev) + '\n')
const started = Date.now()

function record(entry) {
  if (process.env.STUB_LOG) fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ tool: 'opencode', ...entry }) + '\n')
}

if (argv[0] !== 'run') {
  process.stderr.write('stub opencode: only `run` is supported\n')
  process.exit(2)
}
const dir = argv[argv.indexOf('--dir') + 1]
const model = argv[argv.indexOf('-m') + 1]
const message = argv[argv.length - 1]
const ref = /Read the file (\S+) and follow/.exec(message)
const prompt = fs.readFileSync(path.join(dir, ref[1]), 'utf8')

const configFile = process.env.OPENCODE_CONFIG
const config = configFile && fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : null

// Stay busy for a moment, so that two runs at the same time would overlap in the log.
await new Promise(r => setTimeout(r, 200))

let kind = 'implement'
let id = ''
const touched = []
if (mode === 'error' || !config) {
  emit({ type: 'error', error: { name: 'APIError', data: { message: config ? 'model exploded' : 'OPENCODE_CONFIG was not set' } } })
  record({ kind: 'error', model, t0: started, t1: Date.now() })
  process.exit(1)
}

emit({ type: 'step_start', part: { type: 'step-start' } })
const feature = /^## The feature: (\S+) - /m.exec(prompt)
const task = /^## Your task: (\S+) - /m.exec(prompt)
if (feature) {
  kind = 'tests'
  id = feature[1]
  if (mode !== 'noop') touched.push(`tests/${id}.test.js`)
} else if (task) {
  kind = /reviewer found problems/.test(prompt) ? 'fix' : 'implement'
  id = task[1]
  const section = /^## Files you own\n([\s\S]*?)\n\n/m.exec(prompt)
  const files = section ? [...section[1].matchAll(/^- (\S+)$/gm)].map(m => m[1]) : []
  if (mode !== 'noop' && files[0]) touched.push(files[0])
}
for (const f of touched) {
  const full = path.join(dir, f)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.appendFileSync(full, `// ${kind} ${id} by stub model ${model}\n`)
  emit({ type: 'tool_use', part: { type: 'tool', tool: 'write', state: { status: 'completed' } } })
}
emit({ type: 'text', part: { type: 'text', text: touched.length ? `Changed ${touched.join(', ')}.` : 'Nothing to do.' } })
emit({ type: 'step_finish', part: { type: 'step-finish', reason: 'stop', tokens: { total: 1234 } } })
record({ kind, id, model, permission: config.permission, t0: started, t1: Date.now() })
