#!/usr/bin/env node
// Lists the big text files of a project, so that a cheap model reads them once
// and the planners work from its digest.
//
//   node scan.mjs [--cwd <project>]
//
// Prints { ok, filesScanned, minLines, minBytes, bigFiles: [{ path, lines, bytes }] }.

import fs from 'node:fs'
import path from 'node:path'
import { loadConfig, parseArgs, walk, rel, runBridge, finish } from './lib.mjs'

const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tga', '.psd', '.exr', '.hdr', '.svgz',
  '.mp3', '.wav', '.ogg', '.flac', '.mp4', '.mov', '.avi', '.mkv', '.webm',
  '.zip', '.gz', '.tar', '.7z', '.rar', '.jar', '.whl',
  '.exe', '.dll', '.so', '.dylib', '.pdb', '.o', '.a', '.lib', '.class', '.pyc', '.wasm', '.bin', '.dat',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.glb', '.gltf', '.fbx', '.obj', '.blend', '.stl', '.ply', '.uasset', '.umap',
  '.ttf', '.otf', '.woff', '.woff2', '.db', '.sqlite', '.safetensors', '.gguf', '.onnx', '.pt',
])
// Generated files are big but nobody plans from them.
const GENERATED = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|composer\.lock|Gemfile\.lock)$|\.min\.(js|css)$|\.map$/
const MAX_RESULTS = 200
const MAX_BYTES_TO_COUNT = 20 * 1024 * 1024

function looksBinary(file) {
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(4096)
    const n = fs.readSync(fd, buf, 0, buf.length, 0)
    return buf.subarray(0, n).includes(0)
  } finally {
    fs.closeSync(fd)
  }
}

function countLines(file) {
  const buf = fs.readFileSync(file)
  let lines = buf.length ? 1 : 0
  for (let i = 0; i < buf.length; i++) if (buf[i] === 10) lines++
  return lines
}

await runBridge('scan', async () => {
  const { flags } = parseArgs(process.argv.slice(2))
  const cwd = path.resolve(typeof flags.cwd === 'string' ? flags.cwd : process.cwd())
  const { minLines, minBytes } = loadConfig().bigFiles
  const big = []
  let filesScanned = 0
  for (const file of walk(cwd)) {
    filesScanned++
    const relPath = rel(cwd, file)
    if (BINARY_EXT.has(path.extname(file).toLowerCase()) || GENERATED.test(relPath)) continue
    let st
    try {
      st = fs.statSync(file)
    } catch {
      continue
    }
    // A file under minBytes can still pass minLines, but not if it is tiny.
    if (st.size < Math.min(minBytes, minLines * 8)) continue
    try {
      if (looksBinary(file)) continue
      const lines = st.size > MAX_BYTES_TO_COUNT ? null : countLines(file)
      if (st.size >= minBytes || (lines !== null && lines >= minLines)) big.push({ path: relPath, lines, bytes: st.size })
    } catch {
      /* unreadable: skip */
    }
  }
  big.sort((a, b) => b.bytes - a.bytes)
  finish({
    ok: true,
    filesScanned,
    minLines,
    minBytes,
    bigFiles: big.slice(0, MAX_RESULTS),
    omitted: Math.max(0, big.length - MAX_RESULTS),
  })
})
