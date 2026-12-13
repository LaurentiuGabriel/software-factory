#!/usr/bin/env node
// The Qwen seat: a local model served by Ollama, driven through opencode.
//
//   node qwen.mjs implement --run <run dir> --task-id <id>
//   node qwen.mjs fix       --run <run dir> --task-id <id>     (reads feedback/<id>.md)
//   node qwen.mjs tests     --run <run dir> --feature-id <id>
//   node qwen.mjs unload                                        (frees the GPU)
//
// opencode gives the model file tools inside the project. This bridge allows
// edits, denies shell, web and anything outside the project, and reports which
// files changed. The task text never goes on the command line.

import fs from 'node:fs'
import path from 'node:path'
import {
  loadConfig, parseArgs, resolveCommand, runProcess, resolveRunDir, loadPlan, safeId, renderTemplate, rel,
  writeFileEnsured, saveReceipt, snapshot, changedFiles, ensureOllama, ollamaTags, hasTag, tail, isMain,
  BridgeError, runBridge, finish,
} from './lib.mjs'

const SEAT = 'qwen'

/** "qwen3.8:27b" with a 32768 window becomes "qwen3.8-sf32k:27b". */
export function contextAlias(model, contextLength) {
  if (!contextLength) return model
  const i = model.lastIndexOf(':')
  const name = i === -1 ? model : model.slice(0, i)
  const tag = i === -1 ? 'latest' : model.slice(i + 1)
  return `${name}-sf${Math.round(contextLength / 1024)}k:${tag}`
}

/**
 * opencode's own prompt does not fit Ollama's default context window, and the
 * OpenAI-style endpoint has no per-request setting for it. So the bridge keeps
 * a variant of the model with a larger window. It shares the weights.
 */
async function ensureModel(cfg) {
  const { ollamaUrl: url, model, contextLength } = cfg.qwen
  const up = await ensureOllama(url)
  if (!up.ok) return { ok: false, detail: up.detail }
  let tags = await ollamaTags(url)
  if (!hasTag(tags, model)) {
    return {
      ok: false,
      detail: `Ollama has no model "${model}". Run \`ollama pull ${model}\`; if the pull is refused, update Ollama first.`,
    }
  }
  const alias = contextAlias(model, contextLength)
  if (alias !== model && !hasTag(tags, alias)) {
    const res = await fetch(`${url}/api/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: alias, from: model, parameters: { num_ctx: contextLength }, stream: false }),
      signal: AbortSignal.timeout(120000),
    })
    tags = await ollamaTags(url)
    if (!res.ok || !hasTag(tags, alias)) {
      return { ok: false, detail: `could not create the ${contextLength}-token variant "${alias}" (HTTP ${res.status})` }
    }
  }
  return { ok: true, alias }
}

function opencodeConfig(cfg, alias) {
  return {
    $schema: 'https://opencode.ai/config.json',
    provider: {
      [cfg.qwen.provider]: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Ollama (local)',
        options: { baseURL: `${cfg.qwen.ollamaUrl}/v1` },
        models: { [alias]: { name: `Software Factory: ${alias}` } },
      },
    },
    permission: { edit: 'allow', bash: 'deny', webfetch: 'deny', external_directory: 'deny' },
  }
}

/** Pull the error, the last text and the token count out of opencode's JSON event stream. */
export function readEvents(stdout) {
  let error = ''
  let text = ''
  let tokens = 0
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue
    let ev
    try {
      ev = JSON.parse(line)
    } catch {
      continue
    }
    if (ev.type === 'error') {
      const e = ev.error || {}
      error = e.data?.message || e.message || e.name || 'unknown error'
    } else if (ev.type === 'text' && typeof ev.part?.text === 'string') {
      text = ev.part.text
    } else if (ev.type === 'step_finish' && ev.part?.tokens?.total) {
      tokens = Math.max(tokens, ev.part.tokens.total)
    }
  }
  return { error, text, tokens }
}

function list(items) {
  return items && items.length ? items.map(x => `- ${x}`).join('\n') : '- (none stated)'
}

function taskVars(c, plan, task) {
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    files: list(task.files),
    acceptance: list(task.acceptance),
    plan: rel(c.cwd, path.join(c.runDir, 'PLAN.md')),
    brief: rel(c.cwd, path.join(c.runDir, 'brief.md')),
  }
}

function buildPrompt(c, plan) {
  if (c.task === 'tests') {
    const id = safeId(c.flags['feature-id'], '--feature-id')
    const feature = (plan.features || []).find(f => f.id === id)
    if (!feature) throw new BridgeError(`plan.json has no feature ${id}`)
    const tasks = (plan.tasks || []).filter(t => t.featureId === id)
    return {
      id,
      name: `qwen-tests-${id}`,
      allowed: null,
      text: renderTemplate('qwen-tests', {
        id,
        title: feature.title,
        acceptance: list(feature.acceptance),
        files: list([...new Set(tasks.flatMap(t => t.files || []))]),
        testCommand: plan.testCommand || '(none recorded: follow the conventions of the existing tests)',
        plan: rel(c.cwd, path.join(c.runDir, 'PLAN.md')),
      }),
    }
  }
  const id = safeId(c.flags['task-id'], '--task-id')
  const task = (plan.tasks || []).find(t => t.id === id)
  if (!task) throw new BridgeError(`plan.json has no task ${id}`)
  if (task.kind !== 'code') throw new BridgeError(`task ${id} is a ${task.kind} task; the Qwen seat takes code tasks only`)
  const vars = taskVars(c, plan, task)
  if (c.task === 'fix') {
    const feedback = path.join(c.runDir, 'feedback', `${id}.md`)
    if (!fs.existsSync(feedback)) throw new BridgeError(`feedback/${id}.md does not exist`)
    return { id, name: `qwen-fix-${id}`, allowed: task.files || [], text: renderTemplate('qwen-fix', { ...vars, feedback: rel(c.cwd, feedback) }) }
  }
  return { id, name: `qwen-implement-${id}`, allowed: task.files || [], text: renderTemplate('qwen-implement', vars) }
}

async function work(c) {
  const plan = loadPlan(c.runDir)
  const prompt = buildPrompt(c, plan)
  const idKey = c.task === 'tests' ? 'featureId' : 'taskId'
  const base = { seat: SEAT, task: c.task, [idKey]: prompt.id, via: 'opencode + Ollama', model: `${c.cfg.qwen.provider}/${c.cfg.qwen.model}` }
  const done = extra => {
    const r = { ...base, ...extra }
    saveReceipt(c.runDir, `qwen-${c.task}-${prompt.id}`, r)
    finish(r)
  }

  const cmd = resolveCommand(c.cfg.qwen.command)
  if (!cmd) done({ ok: false, detail: '`opencode` is not on PATH' })
  const model = await ensureModel(c.cfg)
  if (!model.ok) done({ ok: false, detail: model.detail })

  const configFile = writeFileEnsured(path.join(c.runDir, 'opencode.json'), JSON.stringify(opencodeConfig(c.cfg, model.alias), null, 2))
  // Number the prompt files, so a retry does not overwrite the evidence of the first try.
  let n = 1
  let promptFile
  do {
    promptFile = path.join(c.runDir, 'prompts', `${prompt.name}-${n++}.md`)
  } while (fs.existsSync(promptFile))
  writeFileEnsured(promptFile, prompt.text)

  const before = snapshot(c.cwd)
  const minutes = Number(c.cfg.qwen.timeoutMinutes) || 45
  const res = await runProcess(
    cmd,
    [
      'run', '-m', `${c.cfg.qwen.provider}/${model.alias}`, '--dir', c.cwd, '--format', 'json',
      `Read the file ${rel(c.cwd, promptFile)} and follow the instructions in it exactly.`,
    ],
    { cwd: c.cwd, env: { OPENCODE_CONFIG: configFile }, timeoutMs: minutes * 60 * 1000 },
  )
  const filesTouched = changedFiles(c.cwd, before, snapshot(c.cwd))
  const ev = readEvents(res.stdout)
  // Keep what the model said and did, next to its prompt, for whoever has to work out why a task failed.
  writeFileEnsured(promptFile.replace(/\.md$/, '.log.jsonl'), res.stdout + (res.stderr ? '\n' + JSON.stringify({ type: 'stderr', text: tail(res.stderr, 4000) }) + '\n' : ''))

  let detail = ''
  if (res.spawnError) detail = `could not start opencode: ${tail(res.stderr, 300)}`
  else if (res.timedOut) detail = `stopped after ${minutes} minutes without finishing`
  else if (ev.error) detail = `opencode reported: ${tail(ev.error, 300)}`
  else if (res.code !== 0) detail = `opencode exited ${res.code}: ${tail(res.stderr, 300)}`
  else if (!filesTouched.length) detail = 'the model finished without changing any file'

  const outsidePlan = prompt.allowed ? filesTouched.filter(f => !prompt.allowed.includes(f.replace(/ \(deleted\)$/, ''))) : []
  done({
    ok: !detail,
    detail,
    filesTouched,
    outsidePlan,
    summary: tail(ev.text, 600),
    tokens: ev.tokens,
    durationMs: res.durationMs,
  })
}

/** Ask Ollama to drop the model from memory. The 3D tools need the GPU to themselves. */
async function unload(cfg) {
  const { ollamaUrl: url, model, contextLength } = cfg.qwen
  const names = [...new Set([contextAlias(model, contextLength), model])]
  const results = []
  for (const name of names) {
    try {
      const res = await fetch(`${url}/api/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: name, keep_alive: 0 }),
        signal: AbortSignal.timeout(15000),
      })
      results.push(`${name}: ${res.ok ? 'unloaded' : 'HTTP ' + res.status}`)
    } catch (e) {
      results.push(`${name}: ${e.name === 'TimeoutError' ? 'no answer' : 'Ollama not running'}`)
    }
  }
  finish({ ok: true, seat: SEAT, task: 'unload', detail: results.join('; ') })
}

if (isMain(import.meta.url)) {
  await runBridge(SEAT, async () => {
    const { flags, rest } = parseArgs(process.argv.slice(2))
    const cfg = loadConfig()
    const task = rest[0]
    if (task === 'unload') return unload(cfg)
    if (!['implement', 'fix', 'tests'].includes(task)) {
      throw new BridgeError(`unknown task "${task}". Use one of: implement, fix, tests, unload`)
    }
    const cwd = path.resolve(typeof flags.cwd === 'string' ? flags.cwd : process.cwd())
    await work({ task, flags, cwd, cfg, runDir: resolveRunDir(cwd, flags.run) })
  })
}
