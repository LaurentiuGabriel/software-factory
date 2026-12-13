// The rules for game text: what the checker rejects, what it lets through,
// and that every part of the source page is accounted for.

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { lintText, lintContent, jsonStrings, decodeEscapes, watchLimit, PAGE_SECTIONS, RULE_IDS, RULES } from '../bridges/prose-rules.mjs'
import { REPO } from './harness.mjs'

const rules = (text, options) => lintText(text, options).errors.map(e => e.rule)
const notes = text => lintText(text).notes.map(e => e.rule)
const clean = (text, options) => assert.deepEqual(rules(text, options), [], text)
const fails = (text, rule, options) => assert.ok(rules(text, options).includes(rule), `"${text}" should fail ${rule}, got ${JSON.stringify(rules(text, options))}`)

test('no em dash, and nothing typed in its place', () => {
  fails('The gate opened — slowly.', 'em-dash')
  fails('The gate opened—slowly.', 'em-dash')
  fails('The gate opened – slowly.', 'en-dash')
  fails('The gate opened -- slowly.', 'double-hyphen')
  fails('The gate opened--slowly.', 'double-hyphen')
  fails('The gate opened - slowly.', 'spaced-hyphen')
  fails('Settings - Audio', 'spaced-hyphen')
  // What a dash rule must not touch.
  clean('A well-known half-truth about the ferry-man.')
  clean('Levels 3–5 unlock at dawn.')
  clean('Damage: 5 - 3 = 2')
  clean('- First item\n- Second item')
  clean('Go to the pier -> take the ferry')
})

test('a dash written as an escape is still a dash', () => {
  assert.equal(decodeEscapes('a \\u2014 b'), 'a — b')
  fails('He waited \\u2014 then ran.', 'em-dash')
  const file = '{"line": "He waited \\u2014 then ran."}'
  assert.ok(!file.includes('—'), 'the raw file holds no dash character')
  assert.deepEqual(lintContent('lines.json', file).violations.map(v => v.rule), ['em-dash'])
})

test('no closing summaries', () => {
  for (const t of ['She left. In summary, the war ended.', 'In conclusion, the king fell.', 'Overall, it went well.', 'Ultimately, she chose the sea.', 'To sum up: nothing changed.', 'All in all it was a good day.', 'In short, we lost.']) {
    fails(t, 'summary-opener')
  }
  fails('Conclusion\n\nThe end.', 'summary-heading')
  fails('## Key takeaways', 'summary-heading')
  clean('Your overall score is 5.')
  clean('The ultimate weapon is ready.')
  clean('She came to the conclusion alone.')
})

test('the four named words are rejected, and an allowed term passes', () => {
  for (const t of ['Delve into the crypt.', 'They were delving for ore.', 'A rich tapestry of sound.', 'Furthermore, the gate is shut.', 'Moreover, it is locked.']) fails(t, 'named-word')
  clean('A torn tapestry hangs in the hall.', { allow: ['tapestry'] })
  clean('A torn tapestry hangs in the hall.', { allow: [{ term: 'Tapestry', reason: 'a quest item' }] })
  fails('Moreover, a torn tapestry hangs here.', 'named-word', { allow: ['tapestry'] })
})

test('hedging phrases are rejected; a character may still doubt', () => {
  for (const t of [
    'It is important to note that the bridge is old.', "It's worth noting the bridge is old.", 'The bridge is arguably old.', 'To some extent, she agreed.',
    'Generally speaking, ferries are late.', 'It could be argued that he lied.', 'It seems that the door is shut.', 'The door is somewhat stuck.', 'It may or may not open.', 'This could potentially work.',
  ]) fails(t, 'hedge')
  clean('Maybe the bridge will hold. It might not.')
  clean('Perhaps you should leave, stranger.')
  clean('I could carry it, if you asked.')
})

test('inflated importance, advertising and borrowed authority are rejected', () => {
  fails('The tower stands as a testament to the old kings.', 'significance')
  fails('She plays a pivotal role in the war.', 'significance')
  fails('This was a crucial moment for the guild.', 'significance')
  fails('The city has a rich cultural heritage.', 'significance')
  fails('It left an indelible mark.', 'significance')
  fails('Nestled in the valley, the inn waits.', 'promo')
  fails('The inn boasts a warm hearth.', 'promo')
  fails('A breathtaking view awaits.', 'promo')
  fails('Embark on a journey of discovery.', 'promo')
  fails('Experts argue the mine is unsafe.', 'vague-authority')
  fails('It is widely believed that the mine is unsafe.', 'vague-authority')
  fails('Despite its age, the mine faces challenges.', 'challenges-formula')
  // A rumour passed on inside the world is fiction, not a weasel phrase.
  clean('Some say the mine is haunted.')
  clean('The tower is a prison. It has stood for a hundred years.')
  clean('He boasts about his catch every night.')
})

test('what is left over from a chat is rejected', () => {
  fails('Certainly! Here is the scene.', 'chatbot')
  fails('I hope this helps.', 'chatbot')
  fails('Here is a revised version of the line.', 'chatbot')
  fails('As an AI language model, I cannot open doors.', 'chatbot')
  fails('As of my last knowledge update, the king lives.', 'knowledge-cutoff')
  fails('Welcome, [Your Name].', 'placeholder')
  fails('TODO: write the ending', 'placeholder')
  fails('Lorem ipsum dolor sit amet.', 'placeholder')
  fails('See contentReference[oaicite:1].', 'artifact')
  fails('https://example.org/?utm_source=chatgpt.com', 'artifact')
  // Service lines a shopkeeper might say, and the variables of a game engine.
  clean('Would you like me to repair it? Let me know if you find the key.')
  clean('Welcome, [player_name]. You have {gold} gold and %d keys. <b>Run!</b>')
  clean('Certainly not. I will not open that door.')
})

test('formatting that the game would show as symbols is rejected', () => {
  fails('Press **A** to jump.', 'markdown')
  fails('See [the map](https://example.org/map).', 'markdown')
  fails('She said “hello”.', 'curly-quotes')
  fails('It’s late.', 'curly-quotes')
  fails('You win! \u{1F389}', 'emoji')
  clean('# Act one\n\n**Mara** enters.', { plain: false })
  clean('Press A to jump. It\'s late. "Hello."')
  clean('You win! \u{1F389}', { off: ['emoji'] })
})

test('stock words are counted against the length of the text', () => {
  assert.equal(watchLimit(50), 1)
  assert.equal(watchLimit(400), 2)
  assert.equal(watchLimit(1200), 4)
  clean('The vibrant market was loud.')
  fails('The vibrant market showcases intricate wares.', 'ai-vocabulary')
  const long = 'The boat left the pier and the rain came down on the water. '.repeat(40)
  clean(long + 'It was a vibrant, robust morning.')
  fails(long + 'A vibrant, robust, pivotal, intricate, enduring morning.', 'ai-vocabulary')
  // Words a game needs are not on the list.
  clean('Find the key. This is your challenge. The landscape is flat, and it matters.')
})

test('patterns that can be right are shown as notes and do not fail the text', () => {
  assert.deepEqual(notes('It is not just a sword, but a promise.'), ['not-just-but'])
  assert.deepEqual(notes("It's not a door, it's a mouth."), ['not-x-its-y'])
  assert.deepEqual(notes('The bell rang, highlighting the hour of doom.'), ['ing-tail'])
  assert.deepEqual(notes('He utilized the lever.'), ['stiff-verb'])
  clean('It is not just a sword, but a promise. He utilized the lever.')
})

test('in a JSON file only the text for the player is read', () => {
  const data = {
    id: 'intro_scene',
    next: 'scene-two',
    sprite: 'chars/mara_idle.png',
    color: '#ff8800',
    lines: [
      { id: 'mara_01', character: 'Mara', voice_id: 'abcDEF123456', text: 'You are late — again.' },
      { id: 'tom_01', character: 'Tom', text: 'I know.' },
    ],
    title: 'The Ferry',
  }
  assert.deepEqual(jsonStrings(data).map(s => s.where), ['lines[0].character', 'lines[0].text', 'lines[1].character', 'lines[1].text', 'title'])
  const r = lintContent('scene.json', JSON.stringify(data))
  assert.deepEqual(r.violations.map(v => [v.rule, v.where]), [['em-dash', 'lines[0].text']])
  assert.deepEqual(lintContent('broken.json', '{"a": ').violations.map(v => v.rule), ['not-json'])
  // Other formats are read as text, with the line of each finding.
  assert.deepEqual(lintContent('intro.yarn', 'title: Intro\n---\nMara: You are late — again.\n===\n').violations.map(v => [v.rule, v.where]), [['em-dash', 'line 3']])
})

test('every section of the source page is a rule, a reviewer check or marked as not applicable', () => {
  // The sections of "Wikipedia:Signs of AI writing" that describe a sign.
  const sections = [
    'Undue emphasis on significance, legacy, and broader trends', 'Claims that a topic has influenced discussions about related topics',
    'Undue emphasis on notability, attribution, and media coverage', 'Undue emphasis on identification by primary or tertiary sources', 'Undue emphasis on online presence',
    'Superficial analyses', 'Vague expression of connection or association', 'Vague attributions and overgeneralization of opinions',
    'Outline-like conclusions about challenges and future prospects', '"Awards and recognition" section', 'High density of "AI vocabulary" words',
    'Avoidance of basic copulatives ("is"/"are" phrases)', 'Negative parallelisms', 'Leads treating Wikipedia lists or broad article titles as proper nouns', 'Rule of three', 'Style',
    'Collaborative communication', 'Hedging disclaimers about source availability and recommended usage', 'Phrasal templates and placeholder text', 'Markup irregularities', 'Citations',
    'Comment-specific indicators', 'Edit summaries', 'Pronounced shift in writing style', '"Submission statements" in AfC drafts', 'Pre-placed maintenance templates', 'Canned user pages',
    'Permissions gaming', 'Promotional and advertisement-like language', 'Statements about knowledge cutoffs', 'Section summaries', 'Prompt refusal', 'Overuse of em dashes', 'Abrupt cut offs',
    'Outdated access-date parameters', 'Lexical diversity/elegant variation',
  ]
  assert.deepEqual(Object.keys(PAGE_SECTIONS).sort(), [...sections].sort())
  const guide = fs.readFileSync(path.join(REPO, 'bridges', 'prompts', 'game-writing.md'), 'utf8')
  for (const [name, s] of Object.entries(PAGE_SECTIONS)) {
    assert.ok(['rule', 'review', 'n/a'].includes(s.how), name)
    if (s.how === 'rule') for (const id of s.rules) assert.ok(RULE_IDS.includes(id), `${name}: unknown rule ${id}`)
    else assert.ok(s.why, `${name}: say why`)
  }
  // What only a reviewer can judge is in the guide the reviewer reads.
  for (const phrase of ['Threes by reflex', 'One name for one thing', 'Commas where the dashes were', 'A line that stops in the middle', 'Title case', 'Analysis tacked on']) {
    assert.ok(guide.includes(phrase), 'the writing guide should cover: ' + phrase)
  }
  assert.ok(RULES.every(r => r.say && r.re.flags.includes('g')))
})

test('the factory keeps its own rule about dashes', () => {
  const dash = /[—―]/
  const check = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) check(full)
      else if (/\.(md|txt)$/.test(e.name)) assert.ok(!dash.test(fs.readFileSync(full, 'utf8')), `${path.relative(REPO, full)} contains an em dash`)
    }
  }
  check(path.join(REPO, 'bridges', 'prompts'))
  check(path.join(REPO, 'skills'))
  for (const f of ['README.md', 'INSTALL.md']) assert.ok(!dash.test(fs.readFileSync(path.join(REPO, f), 'utf8')), `${f} contains an em dash`)
})

test('an allowed term excuses one word, never a dash or a phrase', () => {
  fails('He waited — then ran.', 'em-dash', { allow: ['—', '-', 'waited', { term: ' — ' }] })
  fails('In summary, we lost.', 'summary-opener', { allow: ['summary', 'in summary'] })
  fails('It is arguably old.', 'hedge', { allow: ['arguably'] })
  fails('A rich tapestry of sound.', 'significance', { allow: ['tapestry'] })
  clean('A torn tapestry hangs here, beside two older tapestries.', { allow: ['tapestry'] })
  clean('The vibrant, vibrant market sells vibrant cloth.', { allow: [{ term: 'vibrant', reason: 'the name of a dye in this world' }] })
  fails('Delve deep.', 'named-word', { allow: ['de', 'd'] })
})

test('a dash written as an entity is still a dash; an XML comment is not text', () => {
  for (const t of ['He waited &mdash; then ran.', 'He waited &#8212; then ran.', 'He waited &#x2014; then ran.']) fails(t, 'em-dash')
  fails('He waited &ndash; then ran.', 'en-dash')
  fails('She said &ldquo;no&rdquo;.', 'curly-quotes')
  clean('Levels 3&ndash;5 unlock at dawn. Fish &amp; chips.')
  const xml = '<resources>\n  <!-- main menu -- top level -->\n  <string name="play">Play now</string>\n  <string name="late">You are late &#8212; again.</string>\n</resources>\n'
  assert.deepEqual(lintContent('strings.xml', xml).violations.map(v => [v.rule, v.where]), [['em-dash', 'line 4']])
})

test('lines a character could say are not taken for an assistant', () => {
  clean("I'm sorry, but I can't let you pass.")
  clean('As an AI, I do not sleep.')
  clean('Here is your updated map.')
  clean('Feel free to ask the innkeeper.')
  assert.deepEqual(notes("I'm sorry, but I can't let you pass."), ['refusal'])
  fails('As an AI language model, I cannot open doors.', 'chatbot')
  fails('Here is a revised version of the scene.', 'chatbot')
})

test('text for the player inside code is found; ordinary code is left alone', async () => {
  const { lintCode } = await import('../bridges/prose-rules.mjs')
  const code = [
    'const flag = "--force"',
    'const id = "tapestry"',
    'show("You are late — the ferry left.")',
    'log(`use --force to continue the build`)',
    "say('Delve into the crypt, friend.')",
    'const range = "pages 3–5 of the log"',
    '// a comment — with a dash is not a string',
  ].join('\n')
  assert.deepEqual(lintCode('src/game.js', code).violations.map(v => [v.rule, v.where]), [['em-dash', 'line 3'], ['named-word', 'line 5']])
  assert.match(lintCode('src/game.js', code).violations[0].say, /Move it to a text file of a story task/)
  assert.deepEqual(lintCode('notes.txt', code).violations, [], 'only code files are read this way')
})
