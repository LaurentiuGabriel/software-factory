#!/usr/bin/env node
// A stand-in for the Codex CLI. It answers `codex login status` and the flags
// of `codex exec` that the GPT Astra bridge uses, and never calls a model.
// CODEX_STUB_MODE selects a failure:
//   ok (default) | hang | empty | error | block | bad-script | meddle | signed-out

import fs from 'node:fs'
import path from 'node:path'

const argv = process.argv.slice(2)
const mode = process.env.CODEX_STUB_MODE || 'ok'

function record(entry) {
  if (process.env.STUB_LOG) fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ tool: 'codex', ...entry }) + '\n')
}

if (argv[0] === 'login' && argv[1] === 'status') {
  if (mode === 'signed-out') {
    process.stdout.write('Not logged in\n')
    process.exit(1)
  }
  process.stdout.write('Logged in using ChatGPT\n')
  process.exit(0)
}
if (argv[0] !== 'exec') {
  process.stderr.write('stub codex: only `exec` and `login status` are supported\n')
  process.exit(2)
}

const value = flag => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null)
const images = argv.flatMap((a, i) => (a === '-i' ? [argv[i + 1]] : []))
const message = argv[argv.indexOf('--') + 1] || ''
const replyFile = value('-o')
const reply = text => {
  if (replyFile) fs.writeFileSync(replyFile, text)
  process.stdout.write(text + '\n')
}
const call = {
  model: value('-m'),
  sandbox: value('-s'),
  config: value('-c'),
  ephemeral: argv.includes('--ephemeral'),
  images,
  message,
}

if (/Reply with exactly: OK/.test(message)) {
  if (mode === 'hang') setInterval(() => {}, 1000)
  else if (mode === 'error') {
    process.stderr.write(`ERROR: The '${call.model}' model is not supported when using Codex with a ChatGPT account.\n`)
    process.exit(1)
  } else {
    reply('OK')
    process.exit(0)
  }
} else {
  const ref = /Read the file (\S+) and follow/.exec(message)
  const prompt = ref ? fs.readFileSync(ref[1], 'utf8') : message
  const kind = /VERDICT: APPROVE/.test(prompt)
    ? 'signoff'
    : /did not work\. Correct it/.test(prompt)
      ? 'model3d-repair'
      : /Write a Blender Python script/.test(prompt)
        ? 'model3d'
        : /Another modeller/.test(prompt)
          ? 'review3d'
          : /Now review the plans/.test(prompt)
            ? 'review'
            : 'plan'
  record({ kind, promptFile: ref ? ref[1] : null, ...call })

  // The real CLI runs in a read-only sandbox. This is a CLI whose sandbox did not hold.
  if (mode === 'meddle') fs.appendFileSync(path.join('src', 'core.js'), '// helpful edit nobody asked for\n')

  if (mode === 'hang') {
    setInterval(() => {}, 1000)
  } else if (mode === 'error') {
    process.stderr.write('ERROR: You have hit your usage limit. Try again later.\n')
    process.exit(1)
  } else if (mode === 'empty') {
    // The run ended without a last message: no reply file is written.
    process.exit(0)
  } else {
    let response
    if (kind === 'signoff') {
      response = mode === 'block'
        ? 'VERDICT: BLOCK\n- BLOCKING: Feature F3 names no triangle budget a test can check. Add one to its criteria.\n\nOtherwise sound.'
        : 'VERDICT: APPROVE\n\nThe plan covers the brief.'
    } else if (kind === 'model3d' || kind === 'model3d-repair') {
      response =
        mode === 'bad-script'
          ? 'I would model the crate from six planks and a frame.'
          : '```python\nimport bpy\nimport sys\n# stub asset by GPT Astra\nprint("ASSET_OK 12")\n```\n'
    } else if (kind === 'review3d') {
      response = '## Shape\n\nThe frame is flush with the planks; the brief asks for a frame that stands proud (lines 20-31).\n\n## Take from my version\n\nBuild the frame as separate bars, as in my script.\n'
    } else if (kind === 'review') {
      response = '# Review by GPT Astra\n\n## Plan of Claude Opus\n\n- Keep: the module split.\n- SUGGESTION: name the test command.\n\n## Recommendation for the merged plan\n\nUse the Opus plan as the base and bring in the task order of the Gemini plan. ' + 'x'.repeat(120) + '\n'
    } else {
      response = '# Plan by GPT Astra\n\n## Goal\n\nBuild the thing.\n\n## Approach\n\nA small library with a thin API.\n\n## Features\n\n- F1.\n\n## Tasks\n\n- T1.\n\n## Test strategy\n\nnode --test.\n\n## Risks and open questions\n\nNone that block. ' + 'x'.repeat(300) + '\n'
    }
    reply(response)
    process.exit(0)
  }
}
