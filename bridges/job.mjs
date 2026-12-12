#!/usr/bin/env node
// Collects the receipt of a bridge that was started with --detach.
//
//   node job.mjs wait --job <job id> [--max <seconds>] [--cwd <project>]
//
// Prints { job, done: true, receipt } once the bridge has finished, or
// { job, done: false } if it is still running after --max seconds (default 90).

import path from 'node:path'
import { parseArgs, safeJob, waitJob, BridgeError } from './lib.mjs'

try {
  const { flags, rest } = parseArgs(process.argv.slice(2))
  if (rest[0] !== 'wait') throw new BridgeError('usage: job.mjs wait --job <job id> [--max <seconds>]')
  const cwd = path.resolve(typeof flags.cwd === 'string' ? flags.cwd : process.cwd())
  const job = safeJob(flags.job)
  const max = Math.max(1, Math.min(540, Number(flags.max) || 90))
  const w = await waitJob(cwd, job, max)
  process.stdout.write(JSON.stringify(w.done ? { job, done: true, receipt: w.receipt } : { job, done: false }) + '\n')
} catch (e) {
  // An unknown job can never finish: report it as done-and-failed so the caller stops waiting.
  process.stdout.write(JSON.stringify({ done: true, receipt: { ok: false, detail: e.message } }) + '\n')
  process.exit(1)
}
