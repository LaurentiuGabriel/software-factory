// The game studio: the bridges for game text, voices and music, and the
// workflow scenarios for a game. Nothing here calls a model or ElevenLabs:
// see harness.mjs.

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeWorld, runWorkflow, runBridgeCli, callsMatching, GAME_PLAN, DEFAULT_PLAN, ELEVEN_KEY } from './harness.mjs'
import { scoreToMidi, pitchOf } from '../bridges/music.mjs'
import { parseFiles } from '../bridges/gemini.mjs'
import { BridgeError, checksum } from '../bridges/lib.mjs'

const RUN = '.factory/runs/r1'
const REQUEST = 'Make a short game about a woman who misses the ferry.'
const DASH = '\u2014'

async function world(options) {
  const w = await makeWorld({ plan: GAME_PLAN, ...options })
  w.runDir = RUN
  for (const d of ['plans', 'reviews', 'prompts']) fs.mkdirSync(path.join(w.dir, RUN, d), { recursive: true })
  fs.writeFileSync(path.join(w.dir, RUN, 'plan.json'), JSON.stringify(GAME_PLAN))
  fs.writeFileSync(path.join(w.dir, RUN, 'PLAN.md'), '# Plan\n')
  fs.writeFileSync(path.join(w.dir, RUN, 'brief.md'), '# Brief\n')
  w.put = (rel, text) => {
    const full = path.join(w.dir, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, text)
  }
  w.read = rel => fs.readFileSync(path.join(w.dir, rel), 'utf8')
  w.script = (lines = [['mara_01', 'Mara', 'You are late. The ferry left at six.'], ['tom_01', 'Tom', 'Then I will wait.']]) =>
    w.put('data/voice-intro.json', JSON.stringify({
      outputDir: 'assets/audio/voice',
      characters: { Mara: { description: 'Low, dry voice.' }, Tom: { description: 'Bright voice.' } },
      lines: lines.map(([id, character, text]) => ({ id, character, text })),
    }, null, 2))
  w.cast = (cast = { Mara: { voice_id: 'voiceAAAAAAAAAAAA0001' }, Tom: { voice_id: 'voiceBBBBBBBBBBBB0002' } }) => w.put('assets/audio/voice/cast.json', JSON.stringify(cast))
  w.lint = () => runBridgeCli(w, 'prose-lint.mjs', ['--run', RUN, '--tasks', 'T1'])
  return w
}

async function factory(options = {}, args = {}) {
  const w = await makeWorld({ plan: GAME_PLAN, brief: { stack: 'JavaScript', testCommand: 'node --test', greenfield: true, involves3d: true, game: true, bigFiles: [] }, ...options })
  const run = await runWorkflow({ args: { request: REQUEST, home: w.home, ...args }, agent: w.agent })
  return { world: w, ...run }
}

/** Every file under the project and the run, to search for something that must not be there. */
function allText(dir) {
  let out = ''
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) out += allText(full)
    else out += fs.readFileSync(full, 'latin1') + '\n'
  }
  return out
}

// ---------------------------------------------------------------------------
// The game-text check

test('lint: clean files pass and are stamped; a fault fails the file and removes its stamp', async t => {
  const w = await world()
  t.after(() => w.close())
  w.put('data/dialogue.json', JSON.stringify({ intro: 'You are late.' }))
  w.script()
  const ok = await w.lint()
  assert.equal(ok.json.ok, true, JSON.stringify(ok.json))
  assert.deepEqual(ok.json.files.map(f => [f.file, f.findings]), [['data/dialogue.json', 0], ['data/voice-intro.json', 0]])
  const stamps = JSON.parse(w.read(RUN + '/text-stamps.json'))
  assert.deepEqual(stamps['data/voice-intro.json'], checksum(w.read('data/voice-intro.json')))

  w.script([['mara_01', 'Mara', `You are late ${DASH} again.`]])
  const bad = await w.lint()
  assert.equal(bad.json.ok, false)
  assert.equal(bad.json.findings, 1)
  assert.deepEqual(bad.json.rules, ['em-dash'])
  const after = JSON.parse(w.read(RUN + '/text-stamps.json'))
  assert.equal(after['data/voice-intro.json'], undefined, 'a file with a fault has no stamp')
  assert.ok(after['data/dialogue.json'])
  const report = w.read(bad.json.report)
  assert.match(report, /## data\/voice-intro\.json/)
  assert.match(report, /lines\[0\]\.text, rule `em-dash`/)
  assert.match(report, /Restate the sentence/)
})

test('lint: a missing text file fails; the project may allow a term or switch a rule off', async t => {
  const w = await world()
  t.after(() => w.close())
  w.put('data/dialogue.json', JSON.stringify({ intro: 'A torn tapestry hangs in the hall \u{1F3F0}' }))
  let r = await w.lint()
  assert.equal(r.json.ok, false)
  assert.deepEqual(r.json.missing, ['data/voice-intro.json'])
  assert.deepEqual(r.json.rules.sort(), ['emoji', 'named-word'])

  w.script()
  w.put('software-factory.prose.json', JSON.stringify({ allow: [{ term: 'tapestry', reason: 'a quest item' }], off: ['emoji'] }))
  r = await w.lint()
  assert.equal(r.json.ok, true)
  assert.deepEqual(r.json.allowed, ['tapestry'])
  assert.deepEqual(r.json.rulesOff, ['emoji'], 'a rule that is off is reported')

  for (const [argv, re] of [
    [['--run', RUN, '--tasks', '../x'], /task id must be/],
    [['--run', RUN, '--tasks', 'T99'], /no task T99/],
    [['--run', RUN], /give --tasks/],
    [['--file', '../../outside.txt'], /must stay inside/],
  ]) {
    const bad = await runBridgeCli(w, 'prose-lint.mjs', argv)
    assert.match(bad.json.error, re)
  }
})

test('lint --code: text for the player inside code files is reported, and stamps are left alone', async t => {
  const w = await world()
  t.after(() => w.close())
  w.put('data/dialogue.json', JSON.stringify({ intro: 'You are late.' }))
  w.script()
  await w.lint()
  const stamps = w.read(RUN + '/text-stamps.json')
  w.put('src/game.js', 'const k = "intro"\nshow("You are late ' + DASH + ' the ferry left.")\n')
  const r = await runBridgeCli(w, 'prose-lint.mjs', ['--run', RUN, '--code'])
  assert.deepEqual([r.json.ok, r.json.findings, r.json.files.map(f => f.file)], [false, 1, ['src/game.js']])
  assert.match(w.read(r.json.report), /Text for the player inside code/)
  assert.equal(w.read(RUN + '/text-stamps.json'), stamps)
  w.put('src/game.js', 'const k = "intro"\nshow(text[k])\n')
  assert.equal((await runBridgeCli(w, 'prose-lint.mjs', ['--run', RUN, '--code'])).json.ok, true)
})

// ---------------------------------------------------------------------------
// Gemini as a writer

test('files in a reply go only where the task allows', () => {
  const reply = `Sure.\n=== FILE: data/Dialogue.json ===\n{"a": 1}\n=== END FILE ===\n=== FILE: ../../evil.txt ===\nx\n=== END FILE ===\n=== FILE: ./story/outline.md ===\n# Outline\n=== END FILE ===\n`
  const r = parseFiles(reply, ['data/dialogue.json', 'story/outline.md'])
  assert.deepEqual(r.files.map(f => f.path), ['data/dialogue.json', 'story/outline.md'])
  assert.deepEqual(r.refused, ['../../evil.txt'])
  assert.equal(r.files[0].content, '{"a": 1}\n')
})

test('gemini story: writes the files of the task, with the writing guide in its prompt', async t => {
  const w = await world()
  t.after(() => w.close())
  const r = await runBridgeCli(w, 'gemini.mjs', ['story', '--run', RUN, '--task-id', 'T1'])
  assert.equal(r.json.ok, true, JSON.stringify(r.json))
  assert.deepEqual(r.json.filesWritten, GAME_PLAN.tasks[0].files)
  assert.equal(JSON.parse(w.read('data/voice-intro.json')).lines[0].character, 'Mara')
  const prompt = w.read(RUN + '/prompts/gemini-story-T1.md')
  assert.match(prompt, /# How to write the text of the game/)
  assert.match(prompt, /## Voice scripts/)
  assert.match(prompt, /- data\/voice-intro\.json/)

  const review = await runBridgeCli(w, 'gemini.mjs', ['storyreview', '--run', RUN, '--task-id', 'T1'])
  assert.equal(review.json.ok, true)
  assert.match(w.read(review.json.path), /Lines to rewrite/)
  const wrong = await runBridgeCli(w, 'gemini.mjs', ['story', '--run', RUN, '--task-id', 'T2'])
  assert.match(wrong.json.error, /not a story task/)
})

test('gemini story: a reply that aims outside the task writes nothing', async t => {
  const w = await world({ agyMode: 'story-wrong-path' })
  t.after(() => w.close())
  const r = await runBridgeCli(w, 'gemini.mjs', ['story', '--run', RUN, '--task-id', 'T1'])
  assert.equal(r.json.ok, false)
  assert.equal(r.json.refused.length, 3)
  assert.ok(!fs.existsSync(path.join(w.dir, 'data', 'dialogue.json')))
  assert.ok(!fs.existsSync(path.join(w.dir, '..', 'outside')))
})

test('gemini textfix: corrects the files the report names, and only text files of the tasks', async t => {
  const w = await world()
  t.after(() => w.close())
  w.put('data/dialogue.json', JSON.stringify({ intro: `You are late ${DASH} again.` }))
  w.script()
  const lint = await w.lint()
  assert.equal(lint.json.ok, false)
  const r = await runBridgeCli(w, 'gemini.mjs', ['textfix', '--run', RUN, '--tasks', 'T1', '--report', lint.json.report])
  assert.equal(r.json.ok, true, JSON.stringify(r.json))
  assert.ok(r.json.filesWritten.includes('data/dialogue.json'))
  assert.equal((await w.lint()).json.ok, true)
  const bad = await runBridgeCli(w, 'gemini.mjs', ['textfix', '--run', RUN, '--tasks', 'T1', '--report', '../../../etc/passwd'])
  assert.match(bad.json.error, /must stay inside/)
})

// ---------------------------------------------------------------------------
// Voices

test('voice check: no key, a full key and a restricted key', async t => {
  const none = await world()
  t.after(() => none.close())
  let r = await runBridgeCli(none, 'voice.mjs', ['check'])
  assert.equal(r.json.ok, false)
  assert.match(r.json.detail, /No ElevenLabs API key/)
  assert.equal(none.eleven.requests.length, 0)

  const full = await world({ eleven: { used: 400, limit: 1000 } })
  t.after(() => full.close())
  r = await runBridgeCli(full, 'voice.mjs', ['check'])
  assert.deepEqual([r.json.ok, r.json.charactersLeft, r.json.tier], [true, 600, 'creator'])
  assert.ok(!JSON.stringify(r.json).includes('example.org'), 'the e-mail address of the account is not passed on')

  const scoped = await world({ eleven: { scopedUser: true } })
  t.after(() => scoped.close())
  r = await runBridgeCli(scoped, 'voice.mjs', ['check'])
  assert.deepEqual([r.json.ok, r.json.charactersLeft], [true, null])
  assert.match(r.json.detail, /restricted/)
})

test('voices: listed from the account, or from the settings when the key may not list them', async t => {
  const w = await world({ eleven: true })
  t.after(() => w.close())
  w.script()
  let r = await runBridgeCli(w, 'voice.mjs', ['voices', '--run', RUN, '--task-id', 'T3'])
  assert.equal(r.json.ok, true, JSON.stringify(r.json))
  assert.deepEqual([r.json.voices, r.json.characters, r.json.alreadyCast, r.json.lines], [2, ['Mara', 'Tom'], [], 2])
  assert.equal(JSON.parse(w.read(r.json.voicesFile))[0].name, 'Dry Woman')

  const scoped = await world({ eleven: { scopedVoices: true } })
  t.after(() => scoped.close())
  scoped.script()
  r = await runBridgeCli(scoped, 'voice.mjs', ['voices', '--run', RUN, '--task-id', 'T3'])
  assert.equal(r.json.ok, false)
  assert.match(r.json.detail, /may not list voices.*voiceLibrary/)

  const library = await world({ eleven: { scopedVoices: true }, voiceLibrary: [{ voice_id: 'libraryAAAAAAAA01', name: 'My narrator', description: 'Warm.' }, { voice_id: 'bad id!' }] })
  t.after(() => library.close())
  library.script()
  r = await runBridgeCli(library, 'voice.mjs', ['voices', '--run', RUN, '--task-id', 'T3'])
  assert.deepEqual([r.json.ok, r.json.voices], [true, 1])
  assert.match(r.json.voicesFrom, /voiceLibrary/)
})

test('speak: records only text that passed the check, once, and never shows the key', async t => {
  const w = await world({ eleven: true })
  t.after(() => w.close())
  w.put('data/dialogue.json', JSON.stringify({ intro: 'You are late.' }))
  w.script()
  w.cast()
  const speak = () => runBridgeCli(w, 'voice.mjs', ['speak', '--run', RUN, '--task-id', 'T3'])

  // Not checked yet: nothing is recorded.
  let r = await speak()
  assert.equal(r.json.ok, false)
  assert.match(r.json.detail, /has not passed the game-text check/)
  assert.equal(w.eleven.tts.length, 0)

  await w.lint()
  r = await speak()
  assert.equal(r.json.ok, true, JSON.stringify(r.json))
  assert.deepEqual([r.json.lines, r.json.recorded, r.json.cached, r.json.charactersUsed], [2, 2, 0, 53])
  assert.deepEqual(w.eleven.tts.map(x => [x.voice, x.text]), [['voiceAAAAAAAAAAAA0001', 'You are late. The ferry left at six.'], ['voiceBBBBBBBBBBBB0002', 'Then I will wait.']])
  assert.equal(w.eleven.tts[0].model, 'eleven_multilingual_v2')
  assert.match(w.read('assets/audio/voice/mara_01.mp3'), /^ID3You are late/)

  // Again: everything comes from the earlier recording.
  r = await speak()
  assert.deepEqual([r.json.ok, r.json.recorded, r.json.cached], [true, 0, 2])
  assert.equal(w.eleven.tts.length, 2)

  // One line changes: it must pass the check again, and only that line is recorded.
  w.script([['mara_01', 'Mara', 'You are late. The ferry left at six.'], ['tom_01', 'Tom', 'Then I will swim.']])
  r = await speak()
  assert.match(r.json.detail, /has not passed the game-text check/)
  await w.lint()
  r = await speak()
  assert.deepEqual([r.json.ok, r.json.recorded, r.json.cached], [true, 1, 1])
  assert.equal(w.eleven.tts.at(-1).text, 'Then I will swim.')

  assert.ok(!allText(w.dir).includes(ELEVEN_KEY), 'the API key must not be in any file of the project or the run')
  assert.ok(!JSON.stringify(r.json).includes(ELEVEN_KEY))
})

test('speak: the limits hold before anything is spent', async t => {
  const capped = await world({ eleven: true, maxCharacters: 40 })
  t.after(() => capped.close())
  capped.script()
  capped.cast()
  await capped.lint()
  let r = await runBridgeCli(capped, 'voice.mjs', ['speak', '--run', RUN, '--task-id', 'T3'])
  assert.equal(r.json.ok, false)
  assert.match(r.json.detail, /need 53 characters; this run has used 0 of its limit of 40/)
  assert.equal(capped.eleven.tts.length, 0)

  const poor = await world({ eleven: { used: 990, limit: 1000 } })
  t.after(() => poor.close())
  poor.script()
  poor.cast()
  await poor.lint()
  r = await runBridgeCli(poor, 'voice.mjs', ['speak', '--run', RUN, '--task-id', 'T3'])
  assert.match(r.json.detail, /need 53 characters and the account has 10 left/)
  assert.equal(poor.eleven.tts.length, 0)

  // A restricted key cannot say what is left: the limit of the run still holds, and recording goes ahead.
  const scoped = await world({ eleven: { scopedUser: true } })
  t.after(() => scoped.close())
  scoped.script()
  scoped.cast()
  await scoped.lint()
  r = await runBridgeCli(scoped, 'voice.mjs', ['speak', '--run', RUN, '--task-id', 'T3'])
  assert.deepEqual([r.json.ok, r.json.recorded], [true, 2])
})

test('speak: a character without a voice stops it; a failed line is reported; a refused key stops at once', async t => {
  const w = await world({ eleven: true })
  t.after(() => w.close())
  w.script()
  w.cast({ Mara: { voice_id: 'voiceAAAAAAAAAAAA0001' } })
  await w.lint()
  let r = await runBridgeCli(w, 'voice.mjs', ['speak', '--run', RUN, '--task-id', 'T3'])
  assert.match(r.json.detail, /Tom has no voice/)
  w.cast({ Mara: { voice_id: '../../v1/user' }, Tom: { voice_id: 'voiceBBBBBBBBBBBB0002' } })
  r = await runBridgeCli(w, 'voice.mjs', ['speak', '--run', RUN, '--task-id', 'T3'])
  assert.match(r.json.detail, /voice id that is not valid/)
  assert.equal(w.eleven.tts.length, 0)

  const flaky = await world({ eleven: { failTts: b => b.text.startsWith('Then') } })
  t.after(() => flaky.close())
  flaky.script()
  flaky.cast()
  await flaky.lint()
  r = await runBridgeCli(flaky, 'voice.mjs', ['speak', '--run', RUN, '--task-id', 'T3'])
  assert.deepEqual([r.json.ok, r.json.recorded, r.json.failed.map(f => f.id)], [false, 1, ['tom_01']])

  const refused = await world({ eleven: { failTts: () => true, failStatus: 401 } })
  t.after(() => refused.close())
  refused.script()
  refused.cast()
  await refused.lint()
  r = await runBridgeCli(refused, 'voice.mjs', ['speak', '--run', RUN, '--task-id', 'T3'])
  assert.equal(r.json.failed.length, 1, 'after a refusal the other lines are not tried')
})

test('speak: a new voice is designed only when the settings allow it, and only once', async t => {
  const off = await world({ eleven: true })
  t.after(() => off.close())
  off.script()
  off.cast({ Mara: { design: 'Low, dry voice.' }, Tom: { voice_id: 'voiceBBBBBBBBBBBB0002' } })
  await off.lint()
  let r = await runBridgeCli(off, 'voice.mjs', ['speak', '--run', RUN, '--task-id', 'T3'])
  assert.match(r.json.detail, /allowVoiceDesign is off/)
  assert.equal(off.eleven.designed.length, 0)

  const on = await world({ eleven: true, allowVoiceDesign: true })
  t.after(() => on.close())
  on.script()
  on.cast({ Mara: { design: 'Low, dry voice.' }, Tom: { voice_id: 'voiceBBBBBBBBBBBB0002' } })
  await on.lint()
  r = await runBridgeCli(on, 'voice.mjs', ['speak', '--run', RUN, '--task-id', 'T3'])
  assert.deepEqual([r.json.ok, r.json.designed], [true, ['Mara']])
  assert.equal(JSON.parse(on.read('assets/audio/voice/cast.json')).Mara.voice_id, 'designedAAAAAAAAAA01')
  on.script([['mara_01', 'Mara', 'You are late. The ferry left at six.'], ['mara_02', 'Mara', 'Sit down.'], ['tom_01', 'Tom', 'Then I will wait.']])
  await on.lint()
  r = await runBridgeCli(on, 'voice.mjs', ['speak', '--run', RUN, '--task-id', 'T3'])
  assert.deepEqual([r.json.ok, r.json.designed, r.json.recorded], [true, [], 1])
  assert.equal(on.eleven.designed.length, 1, 'the voice is created once and then reused')
})

test('a voice script from a model is checked before it is used', async t => {
  const w = await world({ eleven: true })
  t.after(() => w.close())
  for (const [script, re] of [
    [{ outputDir: '../../elsewhere', lines: [{ id: 'a', character: 'M', text: 'x' }] }, /outputDir of the voice script must stay inside/],
    [{ outputDir: 'audio', lines: [{ id: '../a', character: 'M', text: 'x' }] }, /line id/],
    [{ outputDir: 'audio', lines: [{ id: 'a', character: 'M', text: 'x' }, { id: 'a', character: 'M', text: 'y' }] }, /used twice/],
    [{ outputDir: 'audio', lines: [] }, /no "lines"/],
    [{ outputDir: 'audio', lines: [{ id: 'a', character: 'M', text: ' ' }] }, /has no text/],
  ]) {
    w.put('data/voice-intro.json', JSON.stringify(script))
    const r = await runBridgeCli(w, 'voice.mjs', ['voices', '--run', RUN, '--task-id', 'T3'])
    assert.match(r.json.error, re)
  }
  const r = await runBridgeCli(w, 'voice.mjs', ['speak', '--run', RUN, '--task-id', 'T2'])
  assert.match(r.json.error, /not a voice task/)
})

// ---------------------------------------------------------------------------
// Music

test('a score becomes a valid MIDI file', () => {
  assert.deepEqual(['C4', 'A4', 'F#3', 'Bb2', 'C-1', 60].map(pitchOf), [60, 69, 54, 46, 0, 60])
  for (const bad of ['H4', 'C', 'C10', 200, -1]) assert.throws(() => pitchOf(bad), BridgeError)
  const m = scoreToMidi({
    tempo: 120,
    tracks: [
      { name: 'Lead', program: 73, notes: [{ pitch: 'C4', start: 0, duration: 1 }, { pitch: 'E4', start: 1, duration: 3 }] },
      { name: 'Drums', drums: true, notes: [{ pitch: 36, start: 0, duration: 0.5 }] },
    ],
  })
  assert.equal(m.bytes.subarray(0, 4).toString('latin1'), 'MThd')
  assert.equal(m.bytes.readUInt16BE(8), 1, 'format 1')
  assert.equal(m.bytes.readUInt16BE(10), 3, 'a tempo track and two tracks')
  assert.equal(m.bytes.readUInt16BE(12), 480)
  assert.deepEqual([m.notes, m.beats, m.seconds], [3, 4, 2])
  // Every track chunk says its own length, and they add up to the file.
  let at = 14
  let chunks = 0
  while (at < m.bytes.length) {
    assert.equal(m.bytes.subarray(at, at + 4).toString('latin1'), 'MTrk')
    at += 8 + m.bytes.readUInt32BE(at + 4)
    chunks++
  }
  assert.deepEqual([at, chunks], [m.bytes.length, 3])
  // The drum track is on channel 10, the lead on channel 1.
  assert.ok(m.bytes.includes(Buffer.from([0x99, 36])))
  assert.ok(m.bytes.includes(Buffer.from([0x90, 60])))
  for (const bad of [{}, { tempo: 5, tracks: [] }, { tempo: 100, tracks: [] }, { tempo: 100, tracks: [{ notes: [] }] }, { tempo: 100, tracks: [{ notes: [{ pitch: 'C4', start: -1, duration: 1 }] }] }]) {
    assert.throws(() => scoreToMidi(bad), BridgeError)
  }
})

test('music: the MIDI file needs no key; the audio stays inside the limit and is produced once', async t => {
  const w = await world({ eleven: true })
  t.after(() => w.close())
  const base = 'assets/audio/music/theme'
  let r = await runBridgeCli(w, 'music.mjs', ['midi', '--run', RUN, '--task-id', 'T4'])
  assert.match(r.json.error, /score .* does not exist/)
  w.put(base + '.score.json', JSON.stringify({ tempo: 96, tracks: [{ name: 'Lead', notes: [{ pitch: 'E4', start: 0, duration: 4 }] }] }))
  r = await runBridgeCli(w, 'music.mjs', ['midi', '--run', RUN, '--task-id', 'T4'])
  assert.deepEqual([r.json.ok, r.json.file, r.json.notes], [true, base + '.mid', 1])
  assert.equal(w.eleven.requests.length, 0)

  w.put(base + '.prompt.txt', 'A slow instrumental for accordion and low strings, 96 BPM. It loops.')
  r = await runBridgeCli(w, 'music.mjs', ['generate', '--run', RUN, '--task-id', 'T4'])
  assert.deepEqual([r.json.ok, r.json.file, r.json.seconds, r.json.cached], [true, base + '.mp3', 60, false])
  assert.deepEqual(w.eleven.music.map(m => [m.model_id, m.music_length_ms, m.force_instrumental]), [['music_v2_5', 60000, true]])
  r = await runBridgeCli(w, 'music.mjs', ['generate', '--run', RUN, '--task-id', 'T4'])
  assert.equal(r.json.cached, true)
  assert.equal(w.eleven.music.length, 1)

  // A second piece that would pass the limit of the run is refused before the call.
  const cfg = JSON.parse(fs.readFileSync(w.env.SOFTWARE_FACTORY_CONFIG, 'utf8'))
  cfg.elevenlabs.maxMusicSecondsPerRun = 100
  fs.writeFileSync(w.env.SOFTWARE_FACTORY_CONFIG, JSON.stringify(cfg))
  w.put(base + '.prompt.txt', 'A faster instrumental for accordion and low strings, 120 BPM. It loops.')
  r = await runBridgeCli(w, 'music.mjs', ['generate', '--run', RUN, '--task-id', 'T4'])
  assert.match(r.json.detail, /this run has produced 60 of its limit of 100/)
  assert.equal(w.eleven.music.length, 1)
  assert.ok(!allText(w.dir).includes(ELEVEN_KEY))
})

test('preflight reports the ElevenLabs seat', async t => {
  const off = await makeWorld()
  t.after(() => off.close())
  let r = await runBridgeCli(off, 'preflight.mjs', ['--no-run'])
  assert.equal(r.json.seats.elevenlabs.ok, false)
  assert.match(r.json.seats.elevenlabs.detail, /No API key/)
  const on = await makeWorld({ eleven: { used: 1, limit: 501 } })
  t.after(() => on.close())
  r = await runBridgeCli(on, 'preflight.mjs', ['--no-run'])
  assert.deepEqual([r.json.seats.elevenlabs.ok, r.json.seats.elevenlabs.charactersLeft, r.json.seats.elevenlabs.canListVoices], [true, 500, true])
  assert.ok(!JSON.stringify(r.json).includes(ELEVEN_KEY))

  // A restricted key: the seat says what will not work, before a run depends on it.
  const scoped = await makeWorld({ eleven: { scopedUser: true, scopedVoices: true } })
  t.after(() => scoped.close())
  r = await runBridgeCli(scoped, 'preflight.mjs', ['--no-run'])
  assert.deepEqual([r.json.seats.elevenlabs.ok, r.json.seats.elevenlabs.canListVoices], [true, false])
  assert.match(r.json.seats.elevenlabs.detail, /quota is unknown.*may not list voices and elevenlabs\.voiceLibrary is empty: voice tasks will fail/)
})

// ---------------------------------------------------------------------------
// The workflow, for a game

test('a game: story by Fable with Neon as second writer, text checked, voices and music after', async t => {
  const { world: w, result, errors, logs } = await factory({ eleven: true })
  t.after(() => w.close())
  assert.deepEqual(errors, [])
  assert.equal(result.ok, true, JSON.stringify([result.notes, result.tasks.filter(a => !a.ok)]))
  assert.ok(logs.some(l => /game studio is open/.test(l)))

  // The planners are told about the studio.
  assert.match(callsMatching(w, /^plan: Claude Opus$/)[0].prompt, /game-studio\.md/)
  assert.match(callsMatching(w, /^final plan$/)[0].prompt, /it does not contain the plot or any line of dialogue/)
  assert.match(fs.readFileSync(w.file('prompts/gemini-plan.md'), 'utf8'), /# Planning a game: the game studio/)

  // Story: Fable writes, Gemini Neon reviews, Fable revises.
  const seat = id => result.tasks.find(a => a.taskId === id)
  assert.deepEqual([seat('T1').seat, seat('T1').reviewedBy, seat('T1').revised], ['fable', 'gemini', true])
  assert.equal(callsMatching(w, /^T1 story, Fable: /)[0].model, 'fable')
  assert.equal(callsMatching(w, /^T1 story revision, Fable$/)[0].model, 'fable')
  assert.match(callsMatching(w, /^T1 story revision, Fable$/)[0].prompt, /reviews\/story-T1-gemini\.md/)
  assert.ok(w.stubCalls().some(c => c.tool === 'agy' && c.kind === 'storyreview'))

  // The code is told to leave the text alone.
  assert.match(callsMatching(w, /^T2 Sonnet: /)[0].prompt, /which the story writers own: data\/dialogue\.json, data\/voice-intro\.json/)

  // Voices: cast by Fable, recorded by ElevenLabs, after the text check of the story wave.
  assert.equal(seat('T3').seat, 'elevenlabs')
  assert.equal(callsMatching(w, /^T3 casting, Fable$/)[0].model, 'fable')
  assert.equal(w.eleven.tts.length, 2)
  const order = w.commands.map(c => (/prose-lint\.mjs.*--tasks T1/.test(c) ? 'lint' : /voice\.mjs" speak/.test(c) ? 'speak' : null)).filter(Boolean)
  assert.ok(order.indexOf('lint') !== -1 && order.indexOf('lint') < order.indexOf('speak'), order.join(','))
  assert.deepEqual([result.voices[0].lines, result.voices[0].recorded, result.voices[0].charactersUsed], [2, 2, 70])

  // Music: composed by Fable, MIDI by the bridge, audio by ElevenLabs Music.
  assert.equal(seat('T4').seat, 'fable + elevenlabs')
  assert.equal(callsMatching(w, /^T4 music, Fable: theme$/)[0].model, 'fable')
  assert.ok(fs.existsSync(path.join(w.dir, 'assets/audio/music/theme.mid')))
  assert.deepEqual([result.music[0].midi, result.music[0].audio], ['assets/audio/music/theme.mid', 'assets/audio/music/theme.mp3'])

  // The generated 3D route is not installed in this world: the asset is modelled the other way, and that is said.
  assert.equal(seat('T5').seat, 'fable + gemini + codex')
  assert.deepEqual(result.escalations.filter(e => e.taskId === 'T5').map(e => [e.from, e.to]), [['generated 3D', 'procedural 3D']])

  // The final check, and what the main session is told to do.
  assert.equal(result.gameText.clean, true)
  assert.deepEqual(result.gameText.files.map(f => f.file), ['data/dialogue.json', 'data/voice-intro.json'])
  const follow = result.followUp.join('\n')
  assert.match(follow, /software-factory-ableton/)
  assert.match(follow, /characters of their quota the run used: 70/)

  // Features without code get file checks from Sonnet, not a Qwen draft.
  assert.deepEqual(result.tests.filter(r => r.draftedBy).map(r => r.featureId), ['F2'])
  assert.match(callsMatching(w, /^F3 tests, Sonnet: /)[0].prompt, /Every line of a voice script has its audio file/)
  assert.ok(!allText(w.dir).includes(ELEVEN_KEY))
})

test('no model but Fable and Gemini Neon ever writes story or game text', async t => {
  const writers = w => w.calls.filter(c => /story|game text|casting|music, Fable/.test(c.label) && !c.prompt.startsWith('You are a relay.'))

  // Fable fails: Gemini Neon writes.
  const neon = await factory({ eleven: true, failFableStory: true })
  t.after(() => neon.world.close())
  assert.deepEqual(neon.errors, [])
  const t1 = neon.result.tasks.find(a => a.taskId === 'T1')
  assert.deepEqual([t1.seat, t1.intended, t1.ok], ['gemini', 'fable', true])
  assert.ok(neon.world.stubCalls().some(c => c.tool === 'agy' && c.kind === 'story'))
  assert.ok(writers(neon.world).every(c => c.model === 'fable'))

  // Fable fails and there is no Gemini: the task fails. Nobody else is asked.
  const nobody = await factory({ eleven: true, failFableStory: true, noGemini: true })
  t.after(() => nobody.world.close())
  assert.deepEqual(nobody.errors, [])
  const failed = nobody.result.tasks.find(a => a.taskId === 'T1')
  assert.deepEqual([failed.seat, failed.ok], ['none', false])
  assert.match(failed.notes, /No other model may write it/)
  assert.equal(nobody.result.ok, false)
  assert.ok(writers(nobody.world).every(c => c.model === 'fable'))
  assert.equal(nobody.world.stubCalls().filter(c => c.tool === 'opencode' && c.id === 'T1').length, 0)
  assert.ok(!nobody.world.calls.some(c => /^T1 (Opus|Sonnet): /.test(c.label)), 'no code model may take the story task')
  // GPT Astra is in this run, and plans it. It is not a writer: its bridge is never asked for story work.
  assert.equal(nobody.result.seats.codex.ok, true)
  assert.ok(nobody.world.commands.some(c => /codex\.mjs" plan /.test(c)))
  assert.ok(nobody.world.commands.filter(c => c.includes('codex.mjs')).every(c => /codex\.mjs" (plan|review|signoff|model3d|review3d) /.test(c)), 'GPT Astra plans and models; it never writes game text')
  // With no script, no voice is recorded.
  assert.equal(nobody.world.eleven.tts.length, 0)
  assert.equal(nobody.result.tasks.find(a => a.taskId === 'T3').ok, false)

  // A story task graded "simple" still goes to Fable, not to Qwen.
  const plan = structuredClone(GAME_PLAN)
  plan.tasks[0].complexity = 'simple'
  const simple = await factory({ eleven: true, plan })
  t.after(() => simple.world.close())
  assert.equal(simple.result.tasks.find(a => a.taskId === 'T1').seat, 'fable')
  assert.equal(simple.world.stubCalls().filter(c => c.tool === 'opencode' && c.kind === 'implement').length, 0)
})

test('text with a fault is corrected by Fable before any voice is recorded', async t => {
  const { world: w, result, errors } = await factory({ eleven: true, dirtyStory: true })
  t.after(() => w.close())
  assert.deepEqual(errors, [])
  assert.equal(result.ok, true, JSON.stringify(result.notes))
  const fix = callsMatching(w, /^game text correction 1, Fable: wave1$/)
  assert.equal(fix.length, 1)
  assert.equal(fix[0].model, 'fable')
  assert.match(fix[0].prompt, /lint\/T1-1\.md/)
  assert.deepEqual(result.gameText.checks.map(c => [c.clean, c.rounds]), [[true, 2]])
  // What was recorded is the corrected text.
  assert.ok(w.eleven.tts.length === 2 && w.eleven.tts.every(x => !x.text.includes(DASH) && !/In summary/.test(x.text)), JSON.stringify(w.eleven.tts))
  assert.match(fs.readFileSync(w.file('lint/T1-1.md'), 'utf8'), /rule `em-dash`/)
})

test('text that never passes: no voice is recorded and the run is not ok', async t => {
  const { world: w, result, errors } = await factory({ eleven: true, dirtyStory: true, neverFixText: true })
  t.after(() => w.close())
  assert.deepEqual(errors, [])
  assert.equal(result.ok, false)
  assert.equal(result.gameText.clean, false)
  assert.equal(callsMatching(w, /^game text correction \d, Fable: wave1$/).length, 3, 'three corrections are the limit')
  assert.equal(w.eleven.tts.length, 0, 'nothing is recorded from text that failed the check')
  assert.equal(result.tasks.find(a => a.taskId === 'T3').ok, false)
  assert.match(result.notes.join('\n'), /did NOT pass the check/)
  assert.match(result.followUp.join('\n'), /did not pass the writing check/)
})

test('if Fable cannot correct the text, Gemini Neon does; if neither can, it stays failed', async t => {
  const neon = await factory({ eleven: true, dirtyStory: true, failFableFix: true })
  t.after(() => neon.world.close())
  assert.deepEqual(neon.errors, [])
  assert.ok(neon.world.stubCalls().some(c => c.tool === 'agy' && c.kind === 'textfix'))
  assert.equal(neon.result.gameText.clean, true)
  assert.equal(neon.result.ok, true, JSON.stringify(neon.result.notes))

  const nobody = await factory({ eleven: true, dirtyStory: true, failFableFix: true, noGemini: true })
  t.after(() => nobody.world.close())
  assert.equal(nobody.result.gameText.clean, false)
  assert.match(nobody.result.notes.join('\n'), /neither Claude Fable nor Gemini Neon corrected the text/)
  assert.ok(!nobody.world.calls.some(c => /game text/.test(c.label) && c.model !== 'fable' && !c.prompt.startsWith('You are a relay.')))
})

test('an editor who switches a rule off instead of correcting the text does not get the text through', async t => {
  const { world: w, result, errors } = await factory({ eleven: true, dirtyStory: true, cheatFix: true })
  t.after(() => w.close())
  assert.deepEqual(errors, [])
  assert.equal(result.gameText.clean, false)
  assert.deepEqual(result.gameText.rulesOff.sort(), ['em-dash', 'summary-opener'])
  assert.match(result.notes.join('\n'), /these writing rules were switched off in software-factory\.prose\.json: em-dash, summary-opener\. Only the user may do that/)
  assert.match(result.followUp.join('\n'), /writing rules are switched off for this project/)
  assert.equal(result.ok, false)
  // The correction prompt says so in advance.
  assert.match(callsMatching(w, /^game text correction 1, Fable: wave1$/)[0].prompt, /Never add anything to its "off" list/)
})

test('text for the player that a code task wrote into code makes the run not ok', async t => {
  const codeWrites = (label, write) => {
    if (label.startsWith('T2 ')) write('src/game.js', 'export const title = "The last ferry ' + DASH + ' a short game"\n')
  }
  const { world: w, result, errors } = await factory({ eleven: true, codeWrites })
  t.after(() => w.close())
  assert.deepEqual(errors, [])
  assert.deepEqual([result.gameText.inCode.findings, result.gameText.inCode.files], [1, ['src/game.js']])
  assert.equal(result.gameText.clean, false)
  assert.equal(result.ok, false)
  assert.match(result.notes.join('\n'), /inside code files \(src\/game\.js\)/)
})

test('without an ElevenLabs key the story still gets written, and the missing audio is reported', async t => {
  const { world: w, result, errors } = await factory()
  t.after(() => w.close())
  assert.deepEqual(errors, [])
  assert.equal(w.eleven.requests.length, 0)
  const seat = id => result.tasks.find(a => a.taskId === id)
  assert.equal(seat('T1').ok, true)
  assert.deepEqual([seat('T3').ok, seat('T3').intended], [false, 'elevenlabs'])
  assert.match(seat('T3').notes, /ElevenLabs seat is not available/)
  // The music is composed and has its MIDI file, but there is no audio, and the task says so.
  assert.deepEqual([seat('T4').ok, seat('T4').seat], [false, 'fable'])
  assert.match(seat('T4').notes, /Composed, but no audio was produced/)
  assert.ok(fs.existsSync(path.join(w.dir, 'assets/audio/music/theme.mid')))
  assert.equal(result.music[0].audio, null)
  assert.equal(result.ok, false)
  assert.equal(result.gameText.clean, true)
})

test('a late change to a voice script is caught by the final check, and only the changed line is recorded again', async t => {
  let done = false
  const regressionEdits = (w, dir) => {
    if (done) return
    done = true
    const file = path.join(dir, 'data', 'voice-intro.json')
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Then I will wait for the next one.', `Then I will wait ${DASH} for the next one.`))
  }
  const { world: w, result, errors } = await factory({ eleven: true, regressionEdits })
  t.after(() => w.close())
  assert.deepEqual(errors, [])
  assert.equal(result.ok, true, JSON.stringify(result.notes))
  assert.equal(callsMatching(w, /^game text correction 1, Fable: final$/).length, 1)
  assert.equal(result.gameText.clean, true)
  // Two lines at first, then one again after the correction.
  assert.deepEqual(w.eleven.tts.map(x => x.text), ['You are late. The ferry left at six.', 'Then I will wait for the next one.', 'Then I will wait. for the next one.'])
  // The report adds up what the task recorded in the whole run: two lines, then one again.
  assert.deepEqual([result.voices.length, result.voices[0].recorded, result.voices[0].fromEarlier, result.voices[0].charactersUsed], [1, 3, 1, 105])
  assert.equal(result.tasks.filter(a => a.taskId === 'T3').length, 1, 'one entry per task in the report')
})

test('the generated 3D route waits for the graphics card and frees it first; a failure falls back', async t => {
  const installSkill = w => {
    const dir = path.join(w.dir, '.claude', 'skills', 'text-to-3d-asset')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: text-to-3d-asset\n---\n')
  }
  const w = await makeWorld({ plan: GAME_PLAN, eleven: true, brief: { stack: 'js', testCommand: 'node --test', greenfield: true, involves3d: true, game: true, bigFiles: [] } })
  t.after(() => w.close())
  installSkill(w)
  const run = await runWorkflow({ args: { request: REQUEST, home: w.home }, agent: w.agent })
  assert.deepEqual(run.errors, [])
  const gen = callsMatching(w, /^T5 3D generated, Fable: heron$/)
  assert.equal(gen.length, 1)
  assert.equal(gen[0].model, 'fable')
  assert.match(gen[0].prompt, /\.claude\/skills\/text-to-3d-asset\/SKILL\.md/)
  assert.match(gen[0].prompt, /Stop every server that you started/)
  const unload = w.calls.find(c => c.label === 'T5 free the graphics card')
  assert.ok(unload && unload.end < gen[0].start, 'the local model is unloaded before the generators start')
  assert.deepEqual(w.unloaded, ['qwen3.8-sf32k:27b', 'qwen3.8:27b'])
  assert.deepEqual(run.result.assets.map(a => [a.name, a.route, a.ok]), [['heron', 'generated', true]])
  assert.equal(callsMatching(w, /3D Fable: heron$/).length, 0, 'no Blender modelling when the generators delivered')

  const broken = await makeWorld({ plan: GAME_PLAN, eleven: true, generated3d: () => ({ ok: false, files: [], notes: 'C:/AI/HY3D2 does not exist' }), brief: { stack: 'js', testCommand: '', greenfield: true, involves3d: true, game: true, bigFiles: [] } })
  t.after(() => broken.close())
  installSkill(broken)
  const second = await runWorkflow({ args: { request: REQUEST, home: broken.home }, agent: broken.agent })
  assert.deepEqual(second.errors, [])
  assert.equal(callsMatching(broken, /3D Fable: heron$/).length, 1)
  assert.match(second.result.escalations.find(e => e.taskId === 'T5').reason, /HY3D2 does not exist/)
  assert.equal(second.result.assets[0].route, 'procedural')
})

test('a score that cannot become MIDI goes back to the composer once', async t => {
  const { world: w, result, errors } = await factory({ eleven: true, badScore: true })
  t.after(() => w.close())
  assert.deepEqual(errors, [])
  const composer = callsMatching(w, /^T4 music, Fable: theme$/)
  assert.equal(composer.length, 2)
  assert.match(composer[1].prompt, /could not be turned into a MIDI file: "H9" is not a note/)
  assert.equal(result.music[0].ok, true)
})

test('the plan rules of the studio are enforced before anything is built', async t => {
  const bad = structuredClone(GAME_PLAN)
  bad.tasks[1].textFiles = ['src/game.js'] // a code task that owns text for the player
  bad.tasks[2].dependsOn = [] // a voice task that does not wait for its script
  bad.tasks[3].musicSeconds = 5000
  bad.tasks[3].musicName = '../theme'
  bad.tasks[4].kind = 'sculpture'
  bad.tasks.push({ ...bad.tasks[2], id: 'T6', voiceScript: 'data/unowned.json', dependsOn: ['T1'] })
  bad.tasks[0].textFiles = ['data/dialogue.json', 'data/voice-intro.json', 'data/not-in-files.json']
  const { world: w, errors } = await factory({ planQueue: [bad] }, { mode: 'plan' })
  t.after(() => w.close())
  assert.deepEqual(errors, [])
  const told = w.revisions[0]
  assert.match(told, /Task T2 is a code task but lists text files\. Only story tasks own text for the player/)
  assert.match(told, /Voice task T3 must depend on T1, the story task that writes its voice script/)
  assert.match(told, /Music task T4 needs musicSeconds between 3 and 600/)
  assert.match(told, /Music task T4 needs a musicName/)
  assert.match(told, /Task T5 has the unknown kind "sculpture"/)
  assert.match(told, /Voice task T6: the voice script "data\/unowned\.json" must be a text file of a story task/)
  assert.match(told, /Task T1: text file "data\/not-in-files\.json" must also be listed in its "files"/)

  // A voice task may wait for its script through another task.
  const chain = structuredClone(GAME_PLAN)
  chain.tasks[2].dependsOn = ['T2']
  const ok = await factory({ plan: chain }, { mode: 'plan' })
  t.after(() => ok.world.close())
  assert.equal(ok.world.revisions.length, 0)
})

test('a request that is not a game never opens the studio', async t => {
  const w = await makeWorld({ plan: DEFAULT_PLAN, eleven: true })
  t.after(() => w.close())
  const run = await runWorkflow({ args: { request: 'Add CSV export.', home: w.home }, agent: w.agent })
  assert.deepEqual(run.errors, [])
  assert.equal(run.result.ok, true)
  assert.equal(w.calls.filter(c => c.phase === 'Studio').length, 0)
  assert.ok(!callsMatching(w, /^plan: Claude Opus$/)[0].prompt.includes('game-studio'))
  assert.ok(!fs.readFileSync(w.file('prompts/gemini-plan.md'), 'utf8').includes('Planning a game'))
  assert.ok(!w.commands.some(c => /prose-lint|voice\.mjs|music\.mjs/.test(c)))
  assert.deepEqual([run.result.gameText, run.result.voices, run.result.music], [null, [], []])
  assert.equal(w.eleven.tts.length + w.eleven.music.length, 0)
})
