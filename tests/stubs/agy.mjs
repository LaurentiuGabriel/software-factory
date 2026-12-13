#!/usr/bin/env node
// A stand-in for the Antigravity CLI. It answers the same flags the Gemini
// bridge uses and never calls a model. AGY_STUB_MODE selects a failure:
//   ok (default) | hang | empty | denied | error | block | block-once | bad-script | meddle | story-dirty | story-wrong-path

import fs from 'node:fs'
import path from 'node:path'

const argv = process.argv.slice(2)
const mode = process.env.AGY_STUB_MODE || 'ok'

function record(entry) {
  if (process.env.STUB_LOG) fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ tool: 'agy', ...entry }) + '\n')
}

if (argv[0] === 'models') {
  process.stdout.write(
    ['gemini-4-neon-xhigh   Gemini 4 Neon (XHigh)', 'gemini-4-neon-high    Gemini 4 Neon (High)', 'gemini-4-carbon-high  Gemini 4 Carbon (High)'].join('\n') + '\n',
  )
  process.exit(0)
}

const message = argv[argv.indexOf('-p') + 1] || ''
const envelope = (response, extra = {}) =>
  process.stdout.write(JSON.stringify({ conversation_id: 'stub', status: 'SUCCESS', response, error: null, num_turns: 1, ...extra }) + '\n')

if (/Reply with exactly: OK/.test(message)) {
  if (mode === 'hang') setInterval(() => {}, 1000)
  else {
    envelope('OK')
    process.exit(0)
  }
} else {
  const ref = /Read the file (\S+) and follow/.exec(message)
  const prompt = ref ? fs.readFileSync(ref[1], 'utf8') : message
  const kind = /Write the files of one story task/.test(prompt)
    ? 'story'
    : /Claude Fable wrote the files of a story task/.test(prompt)
      ? 'storyreview'
      : /A program checked the text files below/.test(prompt)
        ? 'textfix'
        : /VERDICT: APPROVE/.test(prompt)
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
  record({ kind, model: argv[argv.indexOf('--model') + 1], promptFile: ref ? ref[1] : null, message })

  if (mode === 'meddle') fs.appendFileSync(path.join('src', 'core.js'), '// helpful edit nobody asked for\n')

  if (mode === 'hang') {
    setInterval(() => {}, 1000)
  } else if (mode === 'error') {
    envelope('', { status: 'ERROR', error: 'quota exceeded' })
    process.exit(1)
  } else if (mode === 'empty') {
    envelope('')
    process.exit(0)
  } else if (mode === 'denied') {
    // What the real CLI does when the model asks for a shell command in print mode.
    process.stderr.write('jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.\n')
    envelope('')
    process.exit(0)
  } else {
    let response
    const bulletsUnder = heading => {
      const m = new RegExp('^## ' + heading + '\\n\\n([\\s\\S]*?)\\n\\n', 'm').exec(prompt)
      return m ? [...m[1].matchAll(/^- (\S+)$/gm)].map(x => x[1]) : []
    }
    const block = (file, content) => `=== FILE: ${file} ===\n${content}\n=== END FILE ===\n`
    if (kind === 'story') {
      const line = mode === 'story-dirty' ? 'You are late \u2014 the ferry left at six.' : 'You are late. The ferry left at six.'
      response = 'Here are the files.\n' + bulletsUnder('Files to write').map(f => {
        const target = mode === 'story-wrong-path' ? '../outside/' + f : f
        if (f.endsWith('.md')) return block(target, '# Outline\n\nMara waits at the ferry.')
        if (f.includes('voice')) return block(target, JSON.stringify({ outputDir: 'assets/audio/voice', characters: { Mara: { description: 'Low, dry voice.' } }, lines: [{ id: 'mara_01', character: 'Mara', text: line }] }, null, 2))
        return block(target, JSON.stringify({ intro: line }, null, 2))
      }).join('')
    } else if (kind === 'storyreview') {
      response = '## Lines to rewrite\n\n- data/dialogue.json, intro: "You are late." is flat. Try: "Six o\'clock, Mara. The ferry does not wait."\n\n## Keep\n\nThe ferry timetable as the spine of the scene.\n'
    } else if (kind === 'textfix') {
      response = bulletsUnder('The files').filter(f => fs.existsSync(f)).map(f => block(f, fs.readFileSync(f, 'utf8').replace(/ \u2014 /g, '. ').replace(/In summary, /g, '').trimEnd())).join('')
    } else if (kind === 'signoff') {
      let block = mode === 'block'
      if (mode === 'block-once') {
        const marker = path.join('.factory', 'agy-stub-blocked')
        block = !fs.existsSync(marker)
        if (block) fs.writeFileSync(marker, '1')
      }
      response = block
        ? 'VERDICT: BLOCK\n- BLOCKING: Task T2 has no rollback step. Add one to its description.\n\nOtherwise sound.'
        : 'VERDICT: APPROVE\n\nThe plan covers the brief.'
    } else if (kind === 'model3d' || kind === 'model3d-repair') {
      response =
        mode === 'bad-script'
          ? 'Here is a description of the model, but no code.'
          : 'Here is the script.\n\n```python\nimport bpy\nimport sys\n# stub asset\nprint("ASSET_OK 12")\n```\n'
    } else if (kind === 'review3d') {
      response = '## Shape\n\nThe lid is too thin against the brief (lines 10-14).\n\n## Take from my version\n\nUse the bevel modifier on the frame, as in my script.\n'
    } else if (kind === 'review') {
      response = '# Review by Gemini Neon\n\n## Plan of Claude Opus\n\n- Keep: the module split.\n- BLOCKING: no test command is named.\n\n## Recommendation for the merged plan\n\nUse the Opus plan as the base and bring in the error handling of the Fable plan. ' + 'x'.repeat(120) + '\n'
    } else {
      response = 'Waiting for workspace inspection results.\n# Plan by Gemini Neon\n\n## Goal\n\nBuild the thing.\n\n## Approach\n\nA small library with a thin API.\n\n## Features\n\n- F1.\n\n## Tasks\n\n- T1.\n\n## Test strategy\n\nnode --test.\n\n## Risks and open questions\n\nNone that block. ' + 'x'.repeat(300) + '\n'
    }
    envelope(response)
    process.exit(0)
  }
}
