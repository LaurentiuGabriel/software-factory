// Tests of the installer: what lands where, and that the installed copy works.

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { install } from '../install.mjs'
import { compileWorkflow, REPO } from './harness.mjs'

const tmp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-install-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const quiet = { log: () => {} }

test('project install: the workflow, the bridges and the skill land under .claude', t => {
  const project = tmp(t)
  const r = install({ project, ...quiet })
  const claude = path.join(project, '.claude')
  for (const f of [
    'workflows/software-factory.js',
    'software-factory/factory.config.json',
    'software-factory/bridges/lib.mjs',
    'software-factory/bridges/seat.mjs',
    'software-factory/bridges/gemini.mjs',
    'software-factory/bridges/codex.mjs',
    'software-factory/bridges/qwen.mjs',
    'software-factory/bridges/job.mjs',
    'software-factory/bridges/prompts/planning.md',
    'software-factory/bridges/prompts/seat-plan.md',
    'software-factory/bridges/prompts/blender-contract.md',
    'skills/software-factory-3d-feedback/SKILL.md',
    'skills/software-factory-ableton/SKILL.md',
    'software-factory/bridges/prose-lint.mjs',
    'software-factory/bridges/prose-rules.mjs',
    'software-factory/bridges/voice.mjs',
    'software-factory/bridges/music.mjs',
    'software-factory/bridges/eleven.mjs',
    'software-factory/bridges/prompts/game-writing.md',
    'software-factory/bridges/prompts/game-studio.md',
  ]) {
    assert.ok(fs.existsSync(path.join(claude, f)), 'missing ' + f)
  }
  // A project install must survive being cloned to another path.
  const script = fs.readFileSync(r.workflow, 'utf8')
  assert.match(script, /^const FACTORY_HOME = "\.claude\/software-factory"$/m)
  assert.ok(script.startsWith('export const meta = {'), 'meta must still be the first statement')
  assert.doesNotThrow(() => compileWorkflow(script))
})

test('user install: the workflow points at the absolute bridge folder', t => {
  const home = tmp(t)
  const saved = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = path.join(home, 'claude-config')
  t.after(() => (saved === undefined ? delete process.env.CLAUDE_CONFIG_DIR : (process.env.CLAUDE_CONFIG_DIR = saved)))
  const r = install({ user: true, ...quiet })
  const expected = path.join(home, 'claude-config', 'software-factory').split(path.sep).join('/')
  assert.ok(fs.readFileSync(r.workflow, 'utf8').includes(`const FACTORY_HOME = ${JSON.stringify(expected)}`))
  assert.doesNotThrow(() => compileWorkflow(fs.readFileSync(r.workflow, 'utf8')))
})

test('the installed bridges run from where they were installed', t => {
  const project = tmp(t)
  const r = install({ project, ...quiet })
  const cfg = path.join(project, 'override.json')
  fs.writeFileSync(cfg, JSON.stringify({ gemini: { command: 'agy-not-here' }, codex: { command: 'codex-not-here' }, qwen: { command: 'opencode-not-here' } }))
  const out = spawnSync(process.execPath, [path.join(r.home, 'bridges', 'preflight.mjs'), '--no-run', '--no-live'], {
    cwd: project,
    env: { ...process.env, SOFTWARE_FACTORY_CONFIG: cfg },
    encoding: 'utf8',
  })
  const receipt = JSON.parse(out.stdout.trim())
  assert.equal(receipt.ok, true)
  // Compared as real paths: on macOS the temporary folder is reached through a link.
  assert.equal(fs.realpathSync(receipt.home), fs.realpathSync(r.home))
  assert.deepEqual([receipt.seats.gemini.ok, receipt.seats.codex.ok, receipt.seats.qwen.ok], [false, false, false])
})

test('a 3D skill installed next to the factory is found from any folder', t => {
  const project = tmp(t)
  const elsewhere = tmp(t)
  const r = install({ project, ...quiet })
  const skill = path.join(r.claude, 'skills', 'text-to-3d-asset')
  fs.mkdirSync(skill, { recursive: true })
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: text-to-3d-asset\n---\n')
  const cfg = path.join(project, 'override.json')
  fs.writeFileSync(cfg, JSON.stringify({ gemini: { command: 'agy-not-here' }, codex: { command: 'codex-not-here' }, qwen: { command: 'opencode-not-here' } }))
  const out = spawnSync(process.execPath, [path.join(r.home, 'bridges', 'preflight.mjs'), '--no-run', '--no-live'], {
    cwd: elsewhere,
    env: { ...process.env, SOFTWARE_FACTORY_CONFIG: cfg },
    encoding: 'utf8',
  })
  assert.equal(JSON.parse(out.stdout.trim()).threeD.skillInstalled, true)
})

test('an edited configuration is kept on reinstall, unless --force', t => {
  const project = tmp(t)
  const first = install({ project, ...quiet })
  const edited = JSON.parse(fs.readFileSync(first.config, 'utf8'))
  edited.qwen.model = 'qwen3.8:9b'
  fs.writeFileSync(first.config, JSON.stringify(edited))
  const second = install({ project, ...quiet })
  assert.equal(second.keptConfig, true)
  assert.equal(JSON.parse(fs.readFileSync(first.config, 'utf8')).qwen.model, 'qwen3.8:9b')
  install({ project, force: true, ...quiet })
  assert.equal(JSON.parse(fs.readFileSync(first.config, 'utf8')).qwen.model, 'qwen3.8:27b')
})

test('the target must be chosen, and must exist', t => {
  assert.throws(() => install({ ...quiet }), /choose one target/)
  assert.throws(() => install({ project: tmp(t), user: true, ...quiet }), /choose one target/)
  assert.throws(() => install({ project: path.join(os.tmpdir(), 'sf-no-such-folder-xyz'), ...quiet }), /does not exist/)
})

test('the shipped configuration names the models the factory was specified with', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(REPO, 'factory.config.json'), 'utf8'))
  assert.equal(cfg.gemini.command, 'agy')
  assert.match(cfg.gemini.model, /^gemini-4-neon-/)
  assert.deepEqual([cfg.codex.command, cfg.codex.model], ['codex', 'gpt-6.3-astra'])
  assert.deepEqual([cfg.qwen.command, cfg.qwen.provider, cfg.qwen.model], ['opencode', 'ollama', 'qwen3.8:27b'])
  assert.match(cfg.threeD.skillRepo, /unreal-game-assets-creation-skill$/)
})

test('nothing in the repository carries a machine path or a secret', () => {
  const bad = /C:[\\/]+Users[\\/]|[\\/]home[\\/][a-z]+[\\/]|AppData|@gmail\.com|sk-ant-|sk_[A-Za-z0-9]{20}|ghp_[A-Za-z0-9]{20}/
  const skip = new Set(['.git', 'node_modules', '.factory'])
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(e.name)) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full)
      else if (full !== path.join(REPO, 'tests', 'install.test.mjs')) {
        const m = bad.exec(fs.readFileSync(full, 'utf8'))
        assert.equal(m, null, `${path.relative(REPO, full)} contains ${m && m[0]}`)
      }
    }
  }
  walk(REPO)
})
