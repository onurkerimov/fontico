#!/usr/bin/env node
// Renders the structure-change evaluation cases (2-font pairs at t = 0, 25,
// 50, 75, 100) as one PNG per case group, one row per case, and times the
// build and per-frame blend.
//
//   node scripts/eval-cases.mjs --out DIR [--fonts DIR] [--src ../src] [--label after]
//                               [--compare DIR_WITH_BEFORE_JSON]
//
// --src points at another copy of the engine (a checkout of an older commit)
// to render "before" with the same script.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadPlaywright } from './playwright.mjs'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) args[argv[i].slice(2)] = argv[i + 1]
const fontsDir = args.fonts ?? process.env.FONTICO_FONTS ?? path.join(os.homedir(), '.cache', 'fontico-fonts')
const src = path.resolve(args.src ?? path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'src'))
const out = args.out ?? '.'
const label = args.label ?? ''
fs.mkdirSync(out, { recursive: true })
const { parseFont, buildGlyphMasters, blendGlyphMasters } = await import(pathToFileURL(path.join(src, 'index.js')).href)

export const CASES = {
  g: [['epunda-sans', 'tiro-gurmukhi'], ['noto-sans-newa', 'libre-bodoni'], ['inter', 'playfair-display'], ['roboto', 'merriweather']],
  a: [['sulphur-point', 'sree-krushnadevaraya'], ['comfortaa', 'merriweather'], ['comfortaa', 'roboto']],
  r: [['glory', 'kurale'], ['noto-sans-new-tai-lue', 'suwannaphum'], ['noto-sans-new-tai-lue', 'padyakke-expanded-one']],
  i: [['noto-sans-new-tai-lue', 'suwannaphum'], ['noto-sans-new-tai-lue', 'padyakke-expanded-one']],
  $: [['inter', 'playfair-display'], ['roboto', 'merriweather'], ['inter', 'merriweather'], ['roboto', 'playfair-display']],
  '&': [['inter', 'playfair-display'], ['roboto', 'merriweather'], ['inter', 'merriweather'], ['roboto', 'playfair-display']],
  Q: [['inter', 'playfair-display'], ['roboto', 'merriweather'], ['inter', 'merriweather'], ['roboto', 'playfair-display']],
  word: [['inter', 'playfair-display'], ['roboto', 'merriweather']]
}
const WORD = 'Hamburgefonstiv'
const steps = [0, 0.25, 0.5, 0.75, 1]
const fontCache = new Map()
function font(id) {
  if (!fontCache.has(id)) {
    const bytes = fs.readFileSync(path.join(fontsDir, `${id}.ttf`))
    fontCache.set(id, parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)))
  }
  return fontCache.get(id)
}

const timing = { builds: [], blends: [] }
function masters(a, b, char) {
  const start = performance.now()
  const built = buildGlyphMasters(font(a), font(b), char)
  timing.builds.push(performance.now() - start)
  return built
}
function blend(built, t) {
  const start = performance.now()
  const result = blendGlyphMasters(built, [t])
  timing.blends.push(performance.now() - start)
  return result
}

const cell = 150
function sheet(group) {
  const rows = CASES[group]
  const word = group === 'word'
  const width = word ? 900 : 5 * cell
  const rowHeight = word ? cell * 0.7 : cell
  const height = rows.length * (word ? rowHeight * 5 : rowHeight) + 24
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`, '<rect width="100%" height="100%" fill="#fff"/>',
    `<text x="6" y="17" font-family="Helvetica" font-size="13">${group === '&' ? '&amp;' : group} ${label}</text>`]
  let y = 24
  for (const [a, b] of rows) {
    if (word) {
      const glyphs = [...WORD].map((char) => masters(a, b, char))
      for (const t of steps) {
        const scale = (rowHeight * 0.7) / 1000
        let x = 8
        parts.push(`<text x="4" y="${y + 11}" font-family="Helvetica" font-size="10" fill="#999">${a} / ${b} ${t * 100}</text>`)
        for (const built of glyphs) {
          if (!built) { x += 300 * scale; continue }
          const { d, advance } = blend(built, t)
          parts.push(`<path transform="translate(${x} ${y + rowHeight * 0.8}) scale(${scale})" d="${d}" fill="#000"/>`)
          x += advance * scale
        }
        y += rowHeight
      }
      continue
    }
    const built = masters(a, b, group)
    steps.forEach((t, i) => {
      parts.push(`<rect x="${i * cell}" y="${y}" width="${cell}" height="${cell}" fill="none" stroke="#ddd"/>`)
      parts.push(`<text x="${i * cell + 3}" y="${y + 11}" font-family="Helvetica" font-size="9" fill="#999">${i === 0 ? a : i === 4 ? b : ''} ${t * 100}</text>`)
      if (!built) return
      const { d, advance } = blend(built, t)
      const scale = (cell * 0.62) / 1000
      parts.push(`<path transform="translate(${i * cell + (cell - advance * scale) / 2} ${y + cell * 0.74}) scale(${scale})" d="${d}" fill="#000"/>`)
    })
    y += cell
  }
  parts.push('</svg>')
  return { svg: parts.join(''), width, height }
}

const only = args.groups ? args.groups.split(',') : Object.keys(CASES)
const { chromium } = await loadPlaywright()
const browser = await chromium.launch()
const page = await browser.newPage()
const names = { $: 'dollar', '&': 'amp' }
for (const group of only) {
  const { svg, width, height } = sheet(group)
  await page.setViewportSize({ width: Math.ceil(width), height: Math.ceil(height) })
  await page.setContent(`<html><body style="margin:0">${svg}</body></html>`)
  const name = names[group] ?? (/[A-Z]/.test(group) ? `${group}-upper` : group)
  const file = path.join(out, `cases-${name}${label ? `-${label}` : ''}.png`)
  await page.screenshot({ path: file })
  console.log(file)
}
await browser.close()
const stat = (values) => {
  const sorted = [...values].sort((x, y) => x - y)
  return { n: values.length, mean: +(values.reduce((s, v) => s + v, 0) / values.length).toFixed(2), p95: +sorted[Math.floor(sorted.length * 0.95)].toFixed(2), max: +sorted[sorted.length - 1].toFixed(2) }
}
console.log('build ms per glyph', JSON.stringify(stat(timing.builds)))
console.log('blend ms per glyph', JSON.stringify(stat(timing.blends)))
