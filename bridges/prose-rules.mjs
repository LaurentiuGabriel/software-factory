// The rules for text that players read: dialogue, narration, item
// descriptions, interface strings.
//
// Source: the user's own rules for the game studio, and the advice page
// "Wikipedia:Signs of AI writing". Three tiers:
//
//   error   A fixed pattern. One occurrence fails the file.
//   watch   A word that is fine once and a tell in numbers. A file fails when
//           the watch words together pass the limit for its length.
//   note    A pattern that is often right in fiction. Shown to the editor,
//           never fails the file.
//
// What no pattern can find (rule of three, analysis tacked on with "-ing",
// synonym cycling, comma-heavy dash avoidance) is in prompts/game-writing.md,
// for the model that reviews the text.

const I = 'giu'
const START = String.raw`(?:^|[.!?]["')\]]?\s+|\n\s*)`

/** @type {{ id: string, tier: 'error', re: RegExp, say: string, onlyPlain?: boolean }[]} */
export const RULES = [
  // --- Dashes, and what gets typed in their place -------------------------
  { id: 'em-dash', tier: 'error', re: /[—―]/gu, say: 'Em dash. Restate the sentence: two sentences, a comma, a colon or brackets.' },
  { id: 'en-dash', tier: 'error', re: /(?<!\d)–|–(?!\d)/gu, say: 'En dash used as a dash. Restate the sentence. (An en dash between two numbers is allowed.)' },
  { id: 'double-hyphen', tier: 'error', re: /(?<=[\p{L}\d"'!?,.])[ \t]?--+[ \t]?(?=[\p{L}"'])/gu, say: 'Two hyphens standing in for a dash. Restate the sentence.' },
  { id: 'spaced-hyphen', tier: 'error', re: /(?<=\p{L}[.!?,"']?) - (?=["']?\p{L})|(?<=\d) - (?=\p{L})|(?<=\p{L}) - (?=\d)/gu, say: 'A hyphen with spaces, standing in for a dash. Restate the sentence, or use a colon.' },

  // --- Closing summaries ---------------------------------------------------
  { id: 'summary-opener', tier: 'error', re: new RegExp(START + String.raw`(In summary|In conclusion|To sum up|To summari[sz]e|In closing|All in all|In essence|At the end of the day|When all is said and done)\b`, I), say: 'A closing summary. End on the last real thing that happens or is said.' },
  { id: 'summary-opener', tier: 'error', re: new RegExp(START + String.raw`(Overall|Ultimately|In short|To conclude)\s*[,:]`, I), say: 'A closing summary. End on the last real thing that happens or is said.' },
  { id: 'summary-heading', tier: 'error', re: /^\s*#{0,6}\s*(Conclusion|Summary|Final thoughts|Key takeaways|Takeaways)\s*:?\s*$/gimu, say: 'A concluding section. Remove it.' },

  // --- The words the user named ---------------------------------------------
  { id: 'named-word', tier: 'error', re: /\b(delv(?:e|es|ed|ing)|tapestr(?:y|ies)|furthermore|moreover)\b/giu, say: 'A word on the banned list (delve, tapestry, furthermore, moreover). Say it plainly. If "tapestry" is a real object in the game, add it to the allow list with the reason.' },

  // --- Hedging ---------------------------------------------------------------
  { id: 'hedge', tier: 'error', re: /\b(it(?:'s| is) (?:important|worth|crucial|essential) (?:to note|to remember|noting|mentioning|to mention)|it should be noted|it is worth (?:noting|mentioning)|it (?:could|can|might|may) be argued|arguably|to some extent|to a certain extent|in some ways|in a sense|generally speaking|broadly speaking|for the most part|more or less|it (?:seems|appears) (?:that|as if|as though)|may or may not|could potentially|might potentially|may potentially|somewhat|so to speak|as it were|if you will)\b/giu, say: 'Hedging. Say the thing, or cut it. A character who doubts says what they doubt.' },
  { id: 'source-hedge', tier: 'error', re: /\b(based on (?:the )?available information|while specific details are (?:limited|scarce)|not (?:widely|extensively|publicly) (?:available|documented|disclosed)|does not by itself establish|in the (?:provided|available) (?:sources|search results)|should (?:not )?be (?:treated|presented|regarded) as\b[^.!?]{0,80}\brather than)\b/giu, say: 'A disclaimer about sources. It has no place in game text.' },

  // --- Inflated importance -----------------------------------------------------
  { id: 'significance', tier: 'error', re: /\b((?:stands?|serves?|stood|served) as (?:a |an |the )?(?:testament|reminder|symbol|beacon|cornerstone)|(?:is|are|was|were) a testament|testament to|plays? (?:a |an )?(?:crucial|pivotal|vital|significant|key|central|important) role|(?:crucial|pivotal|vital|key) (?:role|moment|turning point|juncture)|(?:underscor|highlight)(?:es|ed|ing|e)? (?:its|their|his|her|the) (?:importance|significance|role)|reflects? (?:a )?broader|setting the stage for|sets the stage for|evolving landscape|ever-evolving|ever-changing landscape|indelible mark|deeply rooted|enduring legacy|lasting legacy|rich (?:cultural |historical )?(?:heritage|history|tapestry)|focal point|(?:marks?|represents?) a (?:significant |major |pivotal )?shift|has shaped (?:conversations|discussions|debates?)|part of a (?:broader|wider|larger) (?:movement|trend|story|narrative)|transformative power)\b/giu, say: 'Inflated importance. Say what the thing is or does.' },
  { id: 'promo', tier: 'error', re: /\b(nestled (?:in|within|among|between)|in the heart of|boasts? (?:a|an|the|its|some|over|more)|breathtaking|groundbreaking|world-class|state-of-the-art|cutting-edge|diverse array|wide array|plethora|myriad of|natural beauty|unparalleled|seamless(?:ly)?|game-?changing|unlock (?:the|your) (?:power|potential)|embark on (?:a|an|your) (?:journey|adventure|quest)|a journey (?:of|through) (?:self-)?discovery)\b/giu, say: 'Advertising language. Describe the thing itself.' },

  // --- Borrowed authority ---------------------------------------------------------
  { id: 'vague-authority', tier: 'error', re: /\b((?:experts?|scholars|observers|critics|historians|researchers|analysts) (?:argue|believe|say|suggest|have noted|have cited|contend|agree|maintain)|some critics argue|industry reports|it is (?:widely|generally|commonly) (?:believed|regarded|considered|accepted|thought)|is widely regarded as|studies (?:show|suggest|have shown))\b/giu, say: 'A claim handed to nobody in particular. Name who says it, or state it.' },
  { id: 'challenges-formula', tier: 'error', re: /\b(despite (?:its|their|these|his|her|the) [^.!?]{0,60}\b(?:faces?|faced|challenges)|despite these challenges|challenges and (?:legacy|opportunities)|future (?:outlook|prospects)|continues to (?:thrive|evolve|inspire|captivate|resonate))\b/giu, say: 'The "despite its challenges" formula. Say what is wrong and what happens next.' },

  // --- Left over from a chat ----------------------------------------------------------
  { id: 'chatbot', tier: 'error', re: /\b(as an? (?:AI|artificial intelligence) (?:language model|assistant|model)|as a large language model|I hope this helps|you(?:'re| are) absolutely right|would you like me to (?:elaborate|expand|explain|provide|generate|write|create|adjust|revise|continue)|let me know if you(?:'d| would)? (?:need|have|like|want) (?:any|more|further|anything|me to)|is there anything else I can|feel free to (?:reach out|let me know)|here(?:'s| is) (?:a|an|the|your) (?:revised|rewritten|polished|improved) (?:version|draft|text|line|script|dialogue|scene)|more detailed breakdown|I hope this (?:message|email|letter) finds you well)\b/giu, say: 'A sentence from a chat with an assistant. Remove it.' },
  { id: 'chatbot', tier: 'error', re: new RegExp(START + String.raw`(Certainly|Of course|Absolutely|Sure thing|Great question)!`, 'gu'), say: 'A sentence from a chat with an assistant. Remove it.' },
  { id: 'knowledge-cutoff', tier: 'error', re: /\b(as of my (?:last|latest) (?:knowledge|training) (?:update|cutoff)|up to my last training|my (?:knowledge|training) (?:cutoff|cut-off)|my training data)\b/giu, say: 'A knowledge-cutoff disclaimer. Remove it.' },
  { id: 'placeholder', tier: 'error', re: /\[(?:Your|Insert|Add|Describe|List|Enter|Placeholder|TODO|TBD)\b[^\]\n]{0,80}\]|\[[^\]\n]{1,60} (?:here|goes here)\]|\b(?:INSERT|PASTE)_[A-Z_]+|\b[Ll]orem ipsum\b|\b(?:TODO|TBD|FIXME)\b|\(if (?:applicable|available)\)|\b20\d\d-(?:XX|xx)-(?:XX|xx)\b/gu, say: 'A placeholder that was never filled in. Write the real text.' },
  { id: 'artifact', tier: 'error', re: /contentReference|oaicite|turn\d+(?:search|view|news)\d+|utm_source=|referrer=grok\.com|↩/gu, say: 'A leftover from a chatbot export. Remove it.' },

  // --- Formatting that does not belong in a string the game displays -----------------
  { id: 'markdown', tier: 'error', onlyPlain: true, re: /\*\*[^*\n]+\*\*|(?<![\w*])__[^_\n]+__(?![\w])|```|\[[^\]\n]+\]\(https?:[^)\s]+\)/gmu, say: 'Markdown in game text. The game will show the symbols. Use the markup of the game engine, or none.' },
  { id: 'emoji', tier: 'error', re: /[\u{1F300}-\u{1FAFF}\u{1F1E6}-\u{1F1FF}\u{2705}\u{2728}\u{274C}\u{2B50}]/gu, say: 'Emoji. Remove it, unless the game itself uses emoji: then add it to the allow list.' },
  { id: 'curly-quotes', tier: 'error', re: /[“”‘’]/gu, say: 'Curly quotation mark or apostrophe. Use the straight one.' },
]

/** Patterns that are shown to the editor and never fail a file. */
export const NOTES = [
  { id: 'not-just-but', re: /\bnot (?:just|only|merely|simply)\b[^.!?\n]{0,90}?(?:\bbut\b|[,;] (?:it|this|that|they|he|she)(?:'s|'re| is| are| was)\b)/giu, say: '"Not just X, but Y." State Y.' },
  { id: 'not-x-its-y', re: /\b(?:it|this|that)(?:'s| is| was)(?: not|n't) [^.!?\n,;]{1,60}[,;.] (?:it|this|that)(?:'s| is| was)\b|\bno [^.!?\n,]{1,30}, no [^.!?\n,]{1,30}, just\b/giu, say: '"It is not X, it is Y." State Y, unless a character is correcting someone.' },
  { id: 'vague-connection', re: /\b(in (?:connection|association) with|(?:widely|closely|particularly|often) associated with)\b/giu, say: 'A vague link. Say what the connection is.' },
  { id: 'ing-tail', re: /, (?:highlighting|underscoring|emphasi[sz]ing|reflecting|symboli[sz]ing|showcasing|ensuring|fostering|cementing|solidifying|demonstrating|illustrating) [^.!?\n]{3,}/giu, say: 'Analysis tacked on with "-ing". Cut it, or make it a sentence that says something.' },
  { id: 'refusal', re: /\b(I(?:'m| am) sorry,? but I (?:can(?:no|')t|am unable to)|I can(?:no|')t (?:assist|help) with (?:that|this))\b/giu, say: 'This reads like an assistant refusing a request. Keep it only if a character says it.' },
  { id: 'stiff-verb', re: /\b(utili[sz]e[sd]?|utili[sz]ing|commenc(?:e|es|ed|ing)|endeavou?r(?:s|ed|ing)?|facilitat(?:e|es|ed|ing))\b/giu, say: 'A stiff word. Use the plain one: use, start, try, help.' },
]

/**
 * Words that are tells in numbers. From the page's "AI vocabulary" lists.
 * Not here: "key", "challenge", "matters", "steady", "quietly", "practical"
 * and the like, which a game needs. The phrases that make them tells
 * ("key role", "evolving landscape") are error rules above.
 */
export const WATCH = [
  'additionally', 'align(?:s|ed|ing)? with', 'bolster(?:s|ed|ing)?', 'crucial(?:ly)?', 'deep dive', 'emphasi[sz](?:e|es|ed|ing)',
  'enduring', 'enhanc(?:e|es|ed|ing|ement)', 'foster(?:s|ed|ing)?', 'garner(?:s|ed|ing)?', 'highlight(?:s|ed|ing)',
  'interplay', 'intricate(?:ly)?', 'intricac(?:y|ies)', 'landscape', 'meticulous(?:ly)?', 'pivotal', 'robust', 'showcas(?:e|es|ed|ing)',
  'testament', 'underscor(?:e|es|ed|ing)', 'valuable', 'vibrant', 'multifaceted', 'leverag(?:e|es|ed|ing)', 'realm of',
  'notably', 'consequently', 'in addition', 'on the other hand', 'profound(?:ly)?', 'exemplif(?:y|ies|ied)', 'renowned', 'resonat(?:e|es|ed|ing)',
  'nuanced?', 'holistic', 'paradigm', 'synergy', 'elevat(?:e|es|ed|ing)', 'navigat(?:e|es|ed|ing) the', 'commitment to',
]
const WATCH_RE = new RegExp(String.raw`\b(?:${WATCH.join('|')})\b`, 'giu')

/** How many watch words a text of this length may hold before it fails. */
export function watchLimit(words) {
  return 1 + Math.floor(words / 400)
}

/**
 * Every section of "Wikipedia:Signs of AI writing", and what the factory does
 * about it. `rule`: checked here. `review`: the reviewing model checks it from
 * prompts/game-writing.md. `n/a`: about Wikipedia itself, not about prose.
 */
export const PAGE_SECTIONS = {
  'Undue emphasis on significance, legacy, and broader trends': { how: 'rule', rules: ['significance'] },
  'Claims that a topic has influenced discussions about related topics': { how: 'rule', rules: ['significance'] },
  'Undue emphasis on notability, attribution, and media coverage': { how: 'review', why: 'rare in fiction; the reviewer cuts in-world text that lists who talks about a thing' },
  'Undue emphasis on identification by primary or tertiary sources': { how: 'n/a', why: 'about citing records in an encyclopedia' },
  'Undue emphasis on online presence': { how: 'n/a', why: 'about biographies of real people' },
  'Superficial analyses': { how: 'rule', rules: ['ing-tail'], also: 'review' },
  'Vague expression of connection or association': { how: 'rule', rules: ['vague-connection'], also: 'review' },
  'Vague attributions and overgeneralization of opinions': { how: 'rule', rules: ['vague-authority'] },
  'Outline-like conclusions about challenges and future prospects': { how: 'rule', rules: ['challenges-formula'] },
  '"Awards and recognition" section': { how: 'n/a', why: 'about article structure' },
  'High density of "AI vocabulary" words': { how: 'rule', rules: ['ai-vocabulary', 'named-word'] },
  'Avoidance of basic copulatives ("is"/"are" phrases)': { how: 'rule', rules: ['significance', 'promo', 'stiff-verb'], also: 'review' },
  'Negative parallelisms': { how: 'rule', rules: ['not-just-but', 'not-x-its-y'], also: 'review' },
  'Leads treating Wikipedia lists or broad article titles as proper nouns': { how: 'n/a', why: 'about article leads' },
  'Rule of three': { how: 'review', why: 'a triad can be right; only a reader can tell a reflex from a choice' },
  'Style': { how: 'rule', rules: ['markdown', 'emoji', 'curly-quotes'], also: 'review', why: 'title case in labels follows the existing interface of the game, so the reviewer decides' },
  'Collaborative communication': { how: 'rule', rules: ['chatbot'] },
  'Hedging disclaimers about source availability and recommended usage': { how: 'rule', rules: ['hedge', 'source-hedge'] },
  'Phrasal templates and placeholder text': { how: 'rule', rules: ['placeholder'] },
  'Markup irregularities': { how: 'rule', rules: ['markdown', 'artifact'] },
  'Citations': { how: 'rule', rules: ['artifact'], why: 'only the chatbot tracking leftovers apply; game text has no citations' },
  'Comment-specific indicators': { how: 'n/a', why: 'about talk-page comments' },
  'Edit summaries': { how: 'n/a', why: 'about edit summaries' },
  'Pronounced shift in writing style': { how: 'review', why: 'one voice per character and one for the narration' },
  '"Submission statements" in AfC drafts': { how: 'n/a', why: 'about draft submissions' },
  'Pre-placed maintenance templates': { how: 'n/a', why: 'about wiki templates' },
  'Canned user pages': { how: 'n/a', why: 'about user pages' },
  'Permissions gaming': { how: 'n/a', why: 'about editor behaviour' },
  'Promotional and advertisement-like language': { how: 'rule', rules: ['promo'] },
  'Statements about knowledge cutoffs': { how: 'rule', rules: ['knowledge-cutoff'] },
  'Section summaries': { how: 'rule', rules: ['summary-opener', 'summary-heading'] },
  'Prompt refusal': { how: 'rule', rules: ['chatbot', 'refusal'] },
  'Overuse of em dashes': { how: 'rule', rules: ['em-dash', 'en-dash', 'double-hyphen', 'spaced-hyphen'], also: 'review', why: 'the reviewer also checks that commas did not simply take the place of the dashes' },
  'Abrupt cut offs': { how: 'review', why: 'a line that stops in the middle' },
  'Outdated access-date parameters': { how: 'n/a', why: 'about citations' },
  'Lexical diversity/elegant variation': { how: 'review', why: 'one name for one thing' },
}

/** The rules under which a project may allow a word. */
export const ALLOWABLE = ['named-word', 'ai-vocabulary']

/** The usable terms of an allow list: single words of three letters or more, in lower case. */
export function allowedTerms(allow) {
  return (allow || []).map(a => String(typeof a === 'string' ? a : a?.term || '').trim().toLowerCase()).filter(a => /^\p{L}{3,}$/u.test(a))
}

export const RULE_IDS = [...new Set([...RULES.map(r => r.id), ...NOTES.map(r => r.id), 'ai-vocabulary'])]

// ---------------------------------------------------------------------------

/** Turn "—" written out in a file into the character, so an escaped dash is still a dash. */
const ENTITIES = { mdash: '—', ndash: '–', horbar: '―', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’' }

/**
 * Turn a character that is written out in a file into the character itself, so
 * that a dash cannot hide: "—" in JSON or code, "&mdash;" or "&#8212;" in
 * XML and HTML.
 */
export function decodeEscapes(text) {
  return text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#x([0-9a-fA-F]{2,6});/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d{2,7});/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/g, (all, name) => ENTITIES[name] || all)
}

/** Blank out what the game fills in or interprets: {name}, %s, <b>. Length is kept, so positions still match. */
function maskTokens(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '))
    .replace(/\{[^{}\n]{0,40}\}/g, m => ' '.repeat(m.length))
    .replace(/%(?:\d+\$)?[sdif]/g, m => ' '.repeat(m.length))
    .replace(/<\/?[A-Za-z][^<>\n]{0,60}>/g, m => ' '.repeat(m.length))
}

function excerpt(text, index, length) {
  const a = Math.max(0, index - 30)
  const b = Math.min(text.length, index + length + 30)
  return (a > 0 ? '…' : '') + text.slice(a, b).replace(/\s+/g, ' ').trim() + (b < text.length ? '…' : '')
}

function countWords(text) {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) || []).length
}

/**
 * Check one piece of text. `plain` is false for Markdown documents, where
 * headings and bold are the format and not a mistake.
 * options: { off: [rule ids], allow: [terms that are legitimately in this game] }
 */
export function lintText(raw, { plain = true, off = [], allow = [] } = {}) {
  const text = maskTokens(decodeEscapes(raw))
  const allowed = allowedTerms(allow)
  // A term is one word, and it excuses only that word under the two word rules.
  // It cannot excuse a dash, a phrase or anything else.
  const isAllowed = (match, rule) => {
    if (!ALLOWABLE.includes(rule)) return false
    const w = match.toLowerCase()
    return allowed.some(a => w === a || w === a + 's' || w === a + 'es' || (a.endsWith('y') && w === a.slice(0, -1) + 'ies'))
  }
  const errors = []
  const notes = []
  const run = (list, into) => {
    for (const rule of list) {
      if (off.includes(rule.id) || (rule.onlyPlain && !plain)) continue
      rule.re.lastIndex = 0
      for (const m of text.matchAll(rule.re)) {
        const hit = m[1] ? m[0].slice(m[0].indexOf(m[1])) : m[0]
        if (isAllowed(hit.trim(), rule.id)) continue
        const index = m.index + (m[0].length - hit.length)
        into.push({ rule: rule.id, index, match: hit.trim(), excerpt: excerpt(text, index, hit.length), say: rule.say })
      }
    }
  }
  run(RULES, errors)
  run(NOTES, notes)

  const words = countWords(text)
  if (!off.includes('ai-vocabulary')) {
    const hits = [...text.matchAll(WATCH_RE)].filter(m => !isAllowed(m[0], 'ai-vocabulary'))
    const limit = watchLimit(words)
    if (hits.length > limit) {
      const counts = {}
      for (const h of hits) counts[h[0].toLowerCase()] = (counts[h[0].toLowerCase()] || 0) + 1
      const list = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([w, n]) => (n > 1 ? `${w} x${n}` : w)).join(', ')
      errors.push({
        rule: 'ai-vocabulary',
        index: hits[0].index,
        match: list,
        excerpt: excerpt(text, hits[0].index, hits[0][0].length),
        say: `${hits.length} stock words in ${words} words (the limit for this length is ${limit}): ${list}. Say these things in plain words.`,
      })
    }
  }
  errors.sort((a, b) => a.index - b.index)
  return { words, errors, notes }
}

// Keys whose values are identifiers, not text for the player.
const SKIP_KEYS = new Set([
  'id', 'key', 'uid', 'guid', 'file', 'path', 'src', 'url', 'href', 'voice', 'voice_id', 'voiceid', 'model', 'outputdir', 'castfile',
  'type', 'kind', 'tag', 'tags', 'icon', 'sprite', 'image', 'sound', 'audio', 'music', 'next', 'goto', 'target', 'condition', 'script',
  'speakerid', 'characterid', 'locale', 'lang', 'language', 'format', 'version', 'emotion', 'animation', 'event', 'trigger', 'class', 'style',
])
const LOOKS_LIKE_ID = /^(?:[a-z0-9]+(?:[_./:#-][A-Za-z0-9]+)+|https?:\/\/\S+|#[0-9a-fA-F]{3,8}|[A-Z0-9]+(?:_[A-Z0-9]+)+)$/

/** Every string a player could read in a parsed JSON value, with where it is. */
export function jsonStrings(value, where = '') {
  const out = []
  const walk = (v, at, key) => {
    if (typeof v === 'string') {
      if (key !== undefined && SKIP_KEYS.has(String(key).toLowerCase())) return
      if (!v.trim() || LOOKS_LIKE_ID.test(v.trim())) return
      out.push({ where: at || '(root)', text: v })
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`, key))
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, at ? `${at}.${k}` : k, k)
  }
  walk(value, where, undefined)
  return out
}

const CODE_FILE = /\.(js|jsx|mjs|cjs|ts|tsx|py|cs|gd|lua|cpp|cc|c|h|hpp|java|kt|rs|go|swift|rb|php|html|vue|svelte)$/i
const CODE_RULES = ['em-dash', 'en-dash', 'named-word']

/**
 * Text for the player belongs in the data files of the story tasks. This looks
 * for what slipped into code anyway: string literals of three words or more,
 * checked for dashes and the banned words only. Anything stricter would trip
 * over ordinary code.
 */
export function lintCode(name, content, options = {}) {
  if (!CODE_FILE.test(name)) return { strings: 0, violations: [] }
  const violations = []
  let strings = 0
  const off = RULE_IDS.filter(id => !CODE_RULES.includes(id)).concat(options.off || [])
  for (const m of content.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)) {
    const literal = m[1] ?? m[2] ?? m[3] ?? ''
    if (literal.trim().split(/\s+/).length < 3) continue
    strings++
    const r = lintText(literal, { ...options, off })
    for (const e of r.errors) violations.push({ rule: e.rule, where: `line ${lineOf(content, m.index)}`, match: e.match, excerpt: e.excerpt, say: 'Text for the player inside code. Move it to a text file of a story task, and refer to it by key. ' + e.say })
  }
  return { strings, violations }
}

function lineOf(text, index) {
  let line = 1
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++
  return line
}

/**
 * Check the content of one file. JSON is parsed, so that only the strings are
 * read and an escaped dash cannot hide. Everything else is read as text.
 */
export function lintContent(name, content, options = {}) {
  const lower = name.toLowerCase()
  const violations = []
  const notes = []
  let words = 0
  if (lower.endsWith('.json')) {
    let parsed
    try {
      parsed = JSON.parse(content)
    } catch (e) {
      return { words: 0, notes: [], violations: [{ rule: 'not-json', where: 'file', match: '', excerpt: '', say: `The file is not valid JSON: ${e.message}` }] }
    }
    for (const s of jsonStrings(parsed)) {
      const r = lintText(s.text, { ...options, plain: true, off: [...(options.off || []), 'ai-vocabulary'] })
      words += r.words
      for (const e of r.errors) violations.push({ rule: e.rule, where: s.where, match: e.match, excerpt: e.excerpt, say: e.say })
      for (const n of r.notes) notes.push({ rule: n.rule, where: s.where, match: n.match, excerpt: n.excerpt, say: n.say })
    }
    // The stock words are counted over the whole file: one line is too short to judge.
    const all = jsonStrings(parsed).map(s => s.text).join('\n')
    const whole = lintText(all, { ...options, off: RULES.map(r => r.id).concat(NOTES.map(r => r.id)).filter(id => id !== 'ai-vocabulary') })
    for (const e of whole.errors) violations.push({ rule: e.rule, where: 'whole file', match: e.match, excerpt: e.excerpt, say: e.say })
  } else {
    const plain = !/\.(md|markdown)$/.test(lower)
    const r = lintText(content, { ...options, plain })
    const decoded = decodeEscapes(content)
    words = r.words
    for (const e of r.errors) violations.push({ rule: e.rule, where: `line ${lineOf(decoded, e.index)}`, match: e.match, excerpt: e.excerpt, say: e.say })
    for (const n of r.notes) notes.push({ rule: n.rule, where: `line ${lineOf(decoded, n.index)}`, match: n.match, excerpt: n.excerpt, say: n.say })
  }
  return { words, violations, notes }
}
