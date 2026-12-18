// Checks on the workflow script that do not need to run it. The Claude Code
// workflow runtime refuses some things silently (the command just disappears
// from the menu), so they are checked here.

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO, SCRIPT, compileWorkflow } from './harness.mjs'
import { checksum } from '../bridges/lib.mjs'

const source = fs.readFileSync(SCRIPT, 'utf8')
const code = source
  .split('\n')
  .filter(l => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*'))
  .join('\n')

function metaLiteral() {
  const start = source.indexOf('export const meta = ')
  assert.equal(start, 0, '`export const meta` must be the first statement of the file')
  const open = source.indexOf('{', start)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return source.slice(open, i + 1)
  }
  throw new Error('meta is not closed')
}

test('meta is the first statement and a pure literal', () => {
  const literal = metaLiteral()
  // Evaluated with nothing in scope: a variable, a call or a spread would throw or show up here.
  const meta = new Function(`"use strict"; return (${literal})`)()
  assert.equal(meta.name, 'software-factory')
  assert.ok(meta.description.length > 20 && meta.description.length < 250)
  assert.ok(!/[`$]|\.\.\./.test(literal), 'no template strings, interpolation or spreads in meta')
  assert.ok(!/\b[a-zA-Z_]\w*\(/.test(literal.replace(/'[^']*'/g, "''")), 'no function calls in meta')
})

test('every phase the script uses is declared in meta, and the other way round', () => {
  const meta = new Function(`return (${metaLiteral()})`)()
  const declared = meta.phases.map(p => p.title)
  const used = new Set([...code.matchAll(/\bphase\('([^']+)'\)/g)].map(m => m[1]))
  for (const m of code.matchAll(/phase: '([^']+)'/g)) used.add(m[1])
  for (const m of code.matchAll(/, '(Preflight|Brief|Digest|Plan|Cross-review|Synthesize|Implement|Test|Regression)'\)/g)) used.add(m[1])
  assert.deepEqual([...used].sort(), [...declared].sort())
})

test('the script is plain JavaScript that the runtime accepts', () => {
  assert.doesNotThrow(() => compileWorkflow(), 'the script must parse as an async function body')
  for (const [re, what] of [
    [/\bDate\.now\s*\(/, 'Date.now()'],
    [/\bMath\.random\s*\(/, 'Math.random()'],
    [/\bnew Date\s*\(\s*\)/, 'new Date() without an argument'],
    [/\bimport\s*\(|^\s*import\s/m, 'import'],
    [/\brequire\s*\(/, 'require()'],
    [/\bprocess\./, 'process'],
    [/\bfetch\s*\(/, 'fetch()'],
    [/\b(setTimeout|setInterval)\s*\(/, 'timers'],
  ]) {
    assert.ok(!re.test(code), `the workflow script must not use ${what}`)
  }
})

test('only the models the factory was specified with are named', () => {
  const models = new Set([...code.matchAll(/model: '([a-z]+)'/g)].map(m => m[1]))
  const dynamic = [...code.matchAll(/for \(const model of \[([^\]]+)\]/g)].flatMap(m => m[1].match(/[a-z]+/g))
  for (const m of dynamic) models.add(m)
  for (const m of models) assert.ok(['opus', 'fable', 'sonnet', 'haiku'].includes(m), 'unexpected model: ' + m)
  // Aliases, never dated ids: "latest Opus" and "latest Fable" must stay latest.
  assert.ok(!/claude-(opus|fable|sonnet|haiku)-\d/.test(source))
})

test('every schema is an object with its required keys defined', async () => {
  const names = [...source.matchAll(/^const ([A-Z_]+) = obj\(/gm)].map(m => m[1])
  assert.ok(names.includes('PLAN') && names.includes('RELAY') && names.length >= 12)
  const body = source.slice(source.indexOf('// Schemas'), source.indexOf('// Plain functions'))
  const schemas = new Function(`${body}; return { ${names.join(', ')} }`)()
  const check = (s, where) => {
    if (s.type === 'object') {
      for (const k of s.required) assert.ok(k in s.properties, `${where}: required key ${k} is not a property`)
      for (const [k, v] of Object.entries(s.properties)) check(v, `${where}.${k}`)
    } else if (s.type === 'array') check(s.items, `${where}[]`)
  }
  for (const n of names) {
    assert.equal(schemas[n].type, 'object', n + ' must be an object at its root')
    check(schemas[n], n)
  }
})

test('the script and the bridges compute the same checksum', () => {
  const fn = /function checksum\(text\) \{[\s\S]*?\n\}/.exec(source)[0]
  const scriptChecksum = new Function(`${fn}; return checksum`)()
  for (const text of ['', '{}', JSON.stringify({ a: 'é漢字😀', b: [1, 2, 3] }), 'x'.repeat(50000)]) {
    assert.deepEqual(scriptChecksum(text), checksum(text))
  }
})

test('every prompt file that the script or a bridge names exists', () => {
  const dir = path.join(REPO, 'bridges', 'prompts')
  const named = new Set([...source.matchAll(/prompts\(\) \+ '\/([a-z0-9-]+\.md)'/g)].map(m => m[1]))
  for (const f of ['seat.mjs', 'gemini.mjs', 'codex.mjs', 'qwen.mjs']) {
    const s = fs.readFileSync(path.join(REPO, 'bridges', f), 'utf8')
    for (const m of s.matchAll(/renderTemplate\('([a-z0-9-]+)'/g)) named.add(m[1] + '.md')
    for (const m of s.matchAll(/shared\('([a-z0-9-]+)'\)/g)) named.add(m[1] + '.md')
  }
  assert.ok(named.size >= 10)
  for (const f of named) assert.ok(fs.existsSync(path.join(dir, f)), 'missing prompt file: ' + f)
})
