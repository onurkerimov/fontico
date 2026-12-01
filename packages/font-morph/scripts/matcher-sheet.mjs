#!/usr/bin/env node
// Before/after sheet of the morph of a text between two fonts: one row per
// matcher (default, deep), one column per amount.
//
//   node scripts/matcher-sheet.mjs --ids tasa-orbiter,sassy-frass --text Kerimoving --out file.png
//                                  [--align xo-yo-xs-ys] [--steps 0,25,50,75,85,100]
//                                  [--matchers default,deep] [--fonts DIR] [--each] [--cell 260]
// --each: one row pair per character (each morphed on its own) instead of the
// whole text in one row.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseFont, textPath, buildTextInterpolator } from '../src/index.js'
import { loadPlaywright } from './playwright.mjs'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 1) {
  const key = argv[i].slice(2)
  if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) args[key] = true
  else args[key] = argv[(i += 1)]
}
const fontsDir = args.fonts ?? process.env.FONTICO_FONTS ?? path.join(os.homedir(), '.cache', 'fontico-fonts')
const ids = args.ids.split(',')
const text = args.text ?? 'Kerimoving'
const steps = (args.steps ?? '0,25,50,75,100').split(',').map(Number)
const matchers = (args.matchers ?? 'default,deep').split(',')
const alignCodes = { xo: 'xOffset', yo: 'yOffset', xs: 'xScale', ys: 'yScale' }
const align = args.align ? Object.fromEntries(args.align.split('-').map((code) => [alignCodes[code], true])) : null
const fonts = ids.map((id) => {
  const bytes = fs.readFileSync(path.join(fontsDir, `${id}.ttf`))
  return parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
})
const texts = args.each ? [...text].filter((char) => char.trim()) : [text]
const rows = texts.flatMap((part) => matchers.map((matcher) => ({ part, matcher })))

const cell = Number(args.cell ?? (texts.every((part) => part.length <= 2) ? 260 : 400))
const label = 150
const width = label + cell * steps.length
const height = 64 + cell * rows.length
const svg = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`, '<rect width="100%" height="100%" fill="#fff"/>',
  `<text x="8" y="24" font-family="Helvetica" font-size="18">${ids.join(' → ')} "${text}" ${args.align ? `align ${args.align}` : ''}</text>`]
steps.forEach((step, column) => svg.push(`<text x="${label + column * cell + cell / 2}" y="54" font-family="Helvetica" font-size="16" text-anchor="middle">${step}</text>`))
const timings = {}
rows.forEach(({ part, matcher }, row) => {
  const paths = fonts.map((font) => textPath(font, part))
  const start = performance.now()
  const morph = buildTextInterpolator(paths[0], paths[1], { ...(align ? { align } : {}), ...(matcher === 'default' ? {} : { matcher }) })
  timings[matcher] = (timings[matcher] ?? 0) + performance.now() - start
  svg.push(`<text x="8" y="${64 + row * cell + cell / 2}" font-family="Helvetica" font-size="18">${texts.length > 1 ? `${part} ` : ''}${matcher}</text>`)
  steps.forEach((step, column) => {
    const frame = morph.interpolate(step)
    const d = frame.glyphs.map((glyph) => `${glyph.fills.join(' ')} ${glyph.holes.join(' ')}`).join(' ')
    svg.push(`<g transform="translate(${label + column * cell} ${64 + row * cell}) scale(${cell / 1000})"><rect width="1000" height="1000" fill="none" stroke="#ddd"/><path d="${d}" fill="#000" fill-rule="nonzero"/></g>`)
  })
})
svg.push('</svg>')

const { chromium } = await loadPlaywright()
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width, height })
await page.setContent(`<html><body style="margin:0">${svg.join('')}</body></html>`)
await page.screenshot({ path: args.out })
await browser.close()
console.log(args.out, Object.entries(timings).map(([name, ms]) => `${name} ${Math.round(ms)} ms`).join(', '))
