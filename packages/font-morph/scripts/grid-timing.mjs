#!/usr/bin/env node
// Times buildTextMastersGrid (what the app builds for the preview) and
// exportVariableFontGrid with four corners (2 axes) and eight (3 axes).
//
//   node scripts/grid-timing.mjs [--fonts DIR] [--text Hamburgefonstiv] [--runs 3]
//
// Corners: Inter and Playfair Display, roman / italic, at 400 / 700 (the
// eight-font cube; the four-font square is its front face, x = italic,
// y = weight). Files are read from (or downloaded into) the fonts directory.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { buildTextMastersGrid, exportVariableFontGrid, instanceFont, parseFont } from '../src/index.js'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) args[argv[i].slice(2)] = argv[i + 1]
const fontsDir = args.fonts ?? process.env.FONTICO_FONTS ?? path.join(os.homedir(), '.cache', 'fontico-fonts')
const text = args.text ?? 'Hamburgefonstiv'
const runs = Number(args.runs ?? 3)

async function load(relative) {
  const file = path.join(fontsDir, relative.replace(/[/[\],]/g, '_'))
  if (!fs.existsSync(file)) {
    const response = await fetch(`https://raw.githubusercontent.com/google/fonts/main/ofl/${relative.split('/').map(encodeURIComponent).join('/')}`)
    if (!response.ok) throw new Error(`could not download ${relative}`)
    fs.mkdirSync(fontsDir, { recursive: true })
    fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()))
  }
  const bytes = fs.readFileSync(file)
  return parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}

const sources = {
  inter: await Promise.all(['inter/Inter[opsz,wght].ttf', 'inter/Inter-Italic[opsz,wght].ttf'].map(load)),
  playfair: await Promise.all(['playfairdisplay/PlayfairDisplay[wght].ttf', 'playfairdisplay/PlayfairDisplay-Italic[wght].ttf'].map(load))
}
// Fresh instances per run, so no glyph cache carries over.
const corners = (count) => Array.from({ length: count }, (_, mask) => (
  instanceFont(sources[mask & 4 ? 'playfair' : 'inter'][mask & 1], { wght: mask & 2 ? 700 : 400 })
))

function time(fn) {
  const all = []
  for (let run = 0; run < runs; run += 1) {
    const started = performance.now()
    fn()
    all.push(performance.now() - started)
  }
  all.sort((a, b) => a - b)
  return all[Math.floor(all.length / 2)]
}

const chars = [...new Set(text)].join('')
const rows = []
for (const count of [4, 8]) {
  let flat = 0
  const preview = time(() => {
    const built = buildTextMastersGrid(corners(count), text)
    flat = built.filter((glyph) => glyph?.flat).length
  })
  const exported = time(() => exportVariableFontGrid(corners(count), { characters: chars }))
  rows.push({ corners: count, axes: count === 8 ? 3 : 2, preview, exported, flat })
}
console.log(`text "${text}" (${chars.length} distinct characters), median of ${runs} runs`)
for (const row of rows) {
  console.log(`${row.corners} corners (${row.axes} axes): preview build ${row.preview.toFixed(0)} ms, export ${row.exported.toFixed(0)} ms, ${row.flat} glyphs on axis 1 only`)
}
console.log(`8 / 4: preview x${(rows[1].preview / rows[0].preview).toFixed(2)}, export x${(rows[1].exported / rows[0].exported).toFixed(2)}`)
