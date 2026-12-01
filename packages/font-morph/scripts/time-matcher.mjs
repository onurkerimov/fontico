#!/usr/bin/env node
// Build time per glyph of the morph of two fonts, default vs deep matching
// (median and worst over the characters, after a warm-up).
//
//   node scripts/time-matcher.mjs --pairs ysabeau-office,bonbon;inter,playfair-display [--chars Kerimoving] [--align xo-yo-xs-ys]

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseFont, textPath, buildTextInterpolator } from '../src/index.js'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) args[argv[i].slice(2)] = argv[i + 1]
const fontsDir = args.fonts ?? process.env.FONTICO_FONTS ?? path.join(os.homedir(), '.cache', 'fontico-fonts')
const chars = [...(args.chars ?? 'KerimovingRkfgy&')].filter((char) => char.trim())
const alignCodes = { xo: 'xOffset', yo: 'yOffset', xs: 'xScale', ys: 'yScale' }
const align = args.align ? Object.fromEntries(args.align.split('-').map((code) => [alignCodes[code], true])) : null
const load = (id) => {
  const bytes = fs.readFileSync(path.join(fontsDir, `${id}.ttf`))
  return parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}
const stats = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  return { median: sorted[Math.floor(sorted.length / 2)], max: sorted[sorted.length - 1], mean: values.reduce((s, v) => s + v, 0) / values.length }
}
console.log('| pair | default median / max ms | deep median / max ms | deep / default (mean) |')
console.log('|---|---|---|---|')
for (const pair of args.pairs.split(';')) {
  const [a, b] = pair.split(',').map(load)
  const run = (options) => chars.map((char) => {
    const from = textPath(a, char)
    const to = textPath(b, char)
    const start = performance.now()
    buildTextInterpolator(from, to, options)
    return performance.now() - start
  })
  const base = { ...(align ? { align } : {}) }
  run(base)
  run({ ...base, matcher: 'deep' })
  const plain = stats(run(base))
  const deep = stats(run({ ...base, matcher: 'deep' }))
  console.log(`| ${pair.replace(',', ' ↔ ')} | ${plain.median.toFixed(0)} / ${plain.max.toFixed(0)} | ${deep.median.toFixed(0)} / ${deep.max.toFixed(0)} | ${(deep.mean / plain.mean).toFixed(2)}× |`)
}
