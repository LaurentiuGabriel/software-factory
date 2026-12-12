#!/usr/bin/env node
// Installs the Software Factory into a Claude Code configuration folder.
//
//   node install.mjs --project <folder>   into <folder>/.claude  (one project, shared through its repository)
//   node install.mjs --user               into ~/.claude         (every project on this machine)
//
// Options:
//   --with-3d-skill   also clone the text-to-3d-asset skill, used when a 3D asset does not satisfy
//   --force           replace an existing factory.config.json (it is kept by default)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO = path.dirname(fileURLToPath(import.meta.url))
const HOME_LINE = /^const FACTORY_HOME = .*$/m

function parse(argv) {
  const o = { project: null, user: false, with3d: false, force: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--project') o.project = argv[++i]
    else if (a === '--user') o.user = true
    else if (a === '--with-3d-skill') o.with3d = true
    else if (a === '--force') o.force = true
    else if (a === '--help' || a === '-h') o.help = true
    else throw new Error(`unknown option ${a}`)
  }
  return o
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true })
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, e.name)
    const dst = path.join(to, e.name)
    if (e.isDirectory()) copyDir(src, dst)
    else fs.copyFileSync(src, dst)
  }
}

export function install({ project, user, with3d, force, log = console.log }) {
  if (Boolean(project) === Boolean(user)) throw new Error('choose one target: --project <folder> or --user')
  let claude
  if (user) claude = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  else {
    const root = path.resolve(project)
    if (!fs.existsSync(root)) throw new Error(`project folder does not exist: ${root}`)
    claude = path.join(root, '.claude')
  }
  const home = path.join(claude, 'software-factory')

  // 1. Bridges and configuration.
  copyDir(path.join(REPO, 'bridges'), path.join(home, 'bridges'))
  const config = path.join(home, 'factory.config.json')
  const keptConfig = fs.existsSync(config) && !force
  if (!keptConfig) fs.copyFileSync(path.join(REPO, 'factory.config.json'), config)

  // 2. The workflow. A project install finds the bridges by a path relative to
  // the project, so the folder can be committed and cloned. A user install
  // needs the absolute path.
  const script = fs.readFileSync(path.join(REPO, 'workflows', 'software-factory.js'), 'utf8')
  if (!HOME_LINE.test(script)) throw new Error('the workflow script has no FACTORY_HOME line')
  const homeForScript = user ? home.split(path.sep).join('/') : '.claude/software-factory'
  const workflow = path.join(claude, 'workflows', 'software-factory.js')
  fs.mkdirSync(path.dirname(workflow), { recursive: true })
  fs.writeFileSync(workflow, script.replace(HOME_LINE, `const FACTORY_HOME = ${JSON.stringify(homeForScript)}`))

  // 3. The skill that handles "I am not satisfied with this 3D asset".
  copyDir(path.join(REPO, 'skills'), path.join(claude, 'skills'))

  log(`Installed the Software Factory into ${claude}`)
  log(`  workflow  ${workflow}`)
  log(`  bridges   ${path.join(home, 'bridges')}`)
  log(`  config    ${config}${keptConfig ? '  (kept your existing file; --force replaces it)' : ''}`)

  // 4. Optionally, the skill that the 3D escalation hands over to.
  let skill3d = null
  if (with3d) {
    const cfg = JSON.parse(fs.readFileSync(config, 'utf8'))
    const { skillName, skillRepo } = cfg.threeD || {}
    if (!skillName || !skillRepo) throw new Error('factory.config.json has no threeD.skillName / threeD.skillRepo')
    skill3d = path.join(claude, 'skills', skillName)
    if (fs.existsSync(path.join(skill3d, 'SKILL.md'))) log(`  3D skill  ${skill3d}  (already there)`)
    else {
      const r = spawnSync('git', ['clone', '--depth', '1', skillRepo, skill3d], { stdio: 'inherit' })
      if (r.status !== 0) throw new Error(`could not clone ${skillRepo}`)
      fs.rmSync(path.join(skill3d, '.git'), { recursive: true, force: true })
      log(`  3D skill  ${skill3d}`)
      log('            Its SKILL.md holds paths from its author\'s machine. Check them before the first use.')
    }
  }

  log('')
  log('Next: open Claude Code in your project and run /reload-skills, then')
  log('  /software-factory            with your request')
  log('To see which seats work on this machine: ask for the software-factory workflow in "preflight" mode.')
  return { claude, home, workflow, config, skill3d, keptConfig }
}

const invoked = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()
if (invoked) {
  try {
    const o = parse(process.argv.slice(2))
    if (o.help || (!o.project && !o.user)) {
      console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 10).map(l => l.replace(/^\/\/ ?/, '')).join('\n'))
      process.exit(o.help ? 0 : 2)
    }
    install(o)
  } catch (e) {
    console.error(`install failed: ${e.message}`)
    process.exit(1)
  }
}
