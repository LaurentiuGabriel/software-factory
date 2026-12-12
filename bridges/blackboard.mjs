#!/usr/bin/env node
// Checks a JSON file on the blackboard against the copy the workflow holds.
//
//   node blackboard.mjs sum --run <run dir> --file <name.json>
//
// Prints { ok, len, sum } for the file's canonical JSON text. The workflow
// computes the same two numbers from its own copy; if they differ, the file was
// not written faithfully and the run stops before any bridge reads it.

import fs from 'node:fs'
import path from 'node:path'
import { parseArgs, resolveRunDir, assertInside, checksum, BridgeError, runBridge, finish } from './lib.mjs'

await runBridge('blackboard', async () => {
  const { flags, rest } = parseArgs(process.argv.slice(2))
  if (rest[0] !== 'sum') throw new BridgeError('usage: blackboard.mjs sum --run <run dir> --file <name.json>')
  const cwd = path.resolve(typeof flags.cwd === 'string' ? flags.cwd : process.cwd())
  const runDir = resolveRunDir(cwd, flags.run)
  if (typeof flags.file !== 'string') throw new BridgeError('--file <name.json> is required')
  const file = assertInside(runDir, path.join(runDir, flags.file), '--file')
  if (!fs.existsSync(file)) throw new BridgeError(`file not found: ${flags.file}`)
  let canonical
  try {
    canonical = JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch (e) {
    throw new BridgeError(`${flags.file} is not valid JSON: ${e.message}`)
  }
  finish({ ok: true, file: flags.file, ...checksum(canonical) })
})
