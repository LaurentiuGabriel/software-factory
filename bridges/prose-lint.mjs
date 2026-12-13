#!/usr/bin/env node
// Checks the text that players will read against the rules in prose-rules.mjs.
//
//   node prose-lint.mjs --run <run dir> --tasks T3,T4     the text files of these tasks
//   node prose-lint.mjs --run <run dir> --all             the text files of every task
//   node prose-lint.mjs --run <run dir> --code            text for the player that slipped into the code files
//   node prose-lint.mjs --file <path> [--file <path>]     any files, outside a run
//
// Writes the full findings to <run dir>/lint/<name>.md for the editor, and
// prints one JSON receipt. A file that passes gets a stamp (a checksum of its
// content). The voice bridge records only from a file whose stamp still
// matches, so no audio is paid for from text that is about to change.

import fs from 'node:fs'
import path from 'node:path'
import {
  loadConfig, parseArgs, resolveRunDir, loadPlan, safeId, assertInside, checksum, rel, writeFileEnsured, isMain,
  BridgeError, runBridge, finish,
} from './lib.mjs'
import { lintContent, lintCode, allowedTerms } from './prose-rules.mjs'

export const ALLOW_FILE = 'software-factory.prose.json'

/** Rules switched off and terms allowed: from the factory settings and from the project's own file. */
export function lintOptions(cfg, cwd) {
  const off = [...(cfg.gameText?.rulesOff || [])]
  const allow = [...(cfg.gameText?.allow || [])]
  const file = path.join(cwd, ALLOW_FILE)
  if (fs.existsSync(file)) {
    try {
      const own = JSON.parse(fs.readFileSync(file, 'utf8'))
      off.push(...(own.off || []))
      allow.push(...(own.allow || []))
    } catch (e) {
      throw new BridgeError(`${ALLOW_FILE} is not valid JSON: ${e.message}`)
    }
  }
  return { off, allow }
}

export function stampsFile(runDir) {
  return path.join(runDir, 'text-stamps.json')
}

export function readStamps(runDir) {
  try {
    return JSON.parse(fs.readFileSync(stampsFile(runDir), 'utf8'))
  } catch {
    return {}
  }
}

function allFlags(argv, name) {
  const out = []
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${name}` && argv[i + 1] && !argv[i + 1].startsWith('--')) out.push(argv[++i])
  return out
}

if (isMain(import.meta.url)) {
  await runBridge('prose-lint', async () => {
    const argv = process.argv.slice(2)
    const { flags } = parseArgs(argv)
    const cwd = path.resolve(typeof flags.cwd === 'string' ? flags.cwd : process.cwd())
    const options = lintOptions(loadConfig(), cwd)

    let files = []
    let runDir = null
    let name = 'files'
    if (flags.run) {
      runDir = resolveRunDir(cwd, flags.run)
      const tasks = loadPlan(runDir).tasks || []
      let chosen = tasks
      if (flags.code) {
        name = 'code'
      } else if (!flags.all) {
        if (typeof flags.tasks !== 'string') throw new BridgeError('give --tasks <id,id> or --all')
        const ids = flags.tasks.split(',').map(id => safeId(id, 'task id'))
        chosen = ids.map(id => {
          const t = tasks.find(x => x.id === id)
          if (!t) throw new BridgeError(`plan.json has no task ${id}`)
          return t
        })
        name = ids.join('-').slice(0, 60)
      } else name = 'all'
      files = flags.code ? [...new Set(tasks.filter(t => t.kind === 'code').flatMap(t => t.files || []))] : [...new Set(chosen.flatMap(t => t.textFiles || []))]
    } else {
      files = allFlags(argv, 'file')
      if (!files.length) throw new BridgeError('give --run <run dir> with --tasks or --all, or one or more --file <path>')
    }

    const results = []
    const missing = []
    const stamps = runDir ? readStamps(runDir) : {}
    for (const f of files) {
      const full = assertInside(cwd, path.resolve(cwd, f), 'text file')
      const key = rel(cwd, full)
      if (!fs.existsSync(full)) {
        // A code file that a task did not create after all is not a fault of the text.
        if (flags.code) continue
        missing.push(key)
        delete stamps[key]
        continue
      }
      const content = fs.readFileSync(full, 'utf8')
      if (flags.code) {
        const c = lintCode(key, content, options)
        results.push({ file: key, words: 0, violations: c.violations, notes: [] })
        continue
      }
      const r = lintContent(key, content, options)
      results.push({ file: key, ...r })
      if (r.violations.length) delete stamps[key]
      else stamps[key] = checksum(content)
    }
    if (runDir && !flags.code) writeFileEnsured(stampsFile(runDir), JSON.stringify(stamps, null, 2))

    const total = results.reduce((n, r) => n + r.violations.length, 0)
    const ok = total === 0 && missing.length === 0

    // The report the editor reads: every finding, with the words around it and what to do.
    const lines = ['# Game text check', '']
    lines.push(ok ? 'All files pass.' : `${total} findings in ${results.filter(r => r.violations.length).length} files.${missing.length ? ` ${missing.length} files are missing.` : ''}`, '')
    for (const m of missing) lines.push(`## ${m}`, '', 'This file does not exist. The plan says it holds game text.', '')
    for (const r of results) {
      if (!r.violations.length && !r.notes.length) continue
      lines.push(`## ${r.file}`, '')
      if (r.violations.length) {
        lines.push('Must be corrected:', '')
        for (const v of r.violations) lines.push(`- ${v.where}, rule \`${v.rule}\`: "${v.excerpt}". ${v.say}`)
        lines.push('')
      }
      if (r.notes.length) {
        lines.push('Look at these. Correct each one that is a reflex and not a choice:', '')
        for (const v of r.notes) lines.push(`- ${v.where}, \`${v.rule}\`: "${v.excerpt}". ${v.say}`)
        lines.push('')
      }
    }
    let report = null
    if (runDir) {
      let n = 1
      do {
        report = path.join(runDir, 'lint', `${name}-${n++}.md`)
      } while (fs.existsSync(report))
      writeFileEnsured(report, lines.join('\n'))
    } else if (!ok) process.stderr.write(lines.join('\n') + '\n')

    finish({
      ok,
      seat: 'prose-lint',
      files: results.map(r => ({ file: r.file, words: r.words, findings: r.violations.length, notes: r.notes.length })),
      missing,
      findings: total,
      rules: [...new Set(results.flatMap(r => r.violations.map(v => v.rule)))],
      // What the project has excused. Both are shown to the user: a rule switched off is a rule not kept.
      allowed: allowedTerms(options.allow),
      rulesOff: [...new Set(options.off)],
      report: report ? rel(cwd, report) : null,
    })
  })
}
