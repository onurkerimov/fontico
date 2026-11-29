#!/usr/bin/env node
// Renders blends of a job of detect-artifacts.mjs as PNG sheets: a 5x5 grid of
// the design space per glyph (or 5 steps for a 2-font job), black on white.
//
//   node scripts/render-sheet.mjs --job grid1 --chars '$&4Qb1g' --out DIR [--fonts DIR]
//                                 [--steps 5] [--cell 180] [--label before]
//
// Needs Playwright (the global install is used when the package has none).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { parseFont, buildGlyphMasters, buildGlyphMastersGrid, blendGlyphMasters } from '../src/index.js'
import { JOBS } from './detect-artifacts.mjs'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) args[argv[i].slice(2)] = argv[i + 1]
const fontsDir = args.fonts ?? process.env.FONTICO_FONTS ?? path.join(os.homedir(), '.cache', 'fontico-fonts')
const job = args.job ?? (args.ids ? 'custom' : 'grid1')
const chars = args.chars ?? '$&4Qb1g'
const steps = Number(args.steps ?? 5)
const cell = Number(args.cell ?? 180)
const out = args.out ?? '.'
const label = args.label ?? ''
fs.mkdirSync(out, { recursive: true })

// --ids a,b[,c,d] renders fonts that are not a job.
const ids = args.ids ? args.ids.split(',') : JOBS[job]
const fonts = ids.map((id) => {
  const bytes = fs.readFileSync(path.join(fontsDir, `${id}.ttf`))
  return parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
})
const grid = fonts.length === 4

async function loadPlaywright() {
  try {
    return await import('playwright')
  } catch {
    // A global install, under this node or another nvm one.
    const candidates = [process.env.PLAYWRIGHT_MODULE, path.join(execSync('npm root -g').toString().trim(), 'playwright', 'index.mjs')]
    const nvm = path.join(os.homedir(), '.nvm', 'versions', 'node')
    if (fs.existsSync(nvm)) for (const version of fs.readdirSync(nvm)) candidates.push(path.join(nvm, version, 'lib', 'node_modules', 'playwright', 'index.mjs'))
    const found = candidates.find((candidate) => candidate && fs.existsSync(candidate))
    if (!found) throw new Error('Playwright not found: set PLAYWRIGHT_MODULE to its index.mjs')
    return import(pathToFileURL(found).href)
  }
}

function sheet(char) {
  const masters = grid ? buildGlyphMastersGrid(fonts, char) : buildGlyphMasters(fonts[0], fonts[1], char)
  const rows = grid ? steps : 1
  const width = steps * cell
  const height = rows * cell + 24
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="100%" height="100%" fill="#fff"/>`,
    `<text x="6" y="17" font-family="Helvetica" font-size="13">${job} ${ids.join(' / ')} ${JSON.stringify(char).replace(/&/g, '&amp;').replace(/</g, '&lt;')} ${label}${masters ? '' : ' (no shared structure)'}</text>`]
  if (masters && args.at) {
    // One location, large, with the outline drawn over the fill.
    const location = args.at.split(',').map((v) => Number(v) / 100)
    const { d, advance } = blendGlyphMasters(masters, location)
    const size = cell * steps
    const scale = (size * 0.8) / 1000
    const x = (size - advance * scale) / 2
    parts[0] = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size + 24}" viewBox="0 0 ${size} ${size + 24}">`
    parts.push(`<g transform="translate(${x} ${24 + size * 0.78}) scale(${scale})"><path d="${d}" fill="#000" fill-opacity="0.35"/><path d="${d}" fill="none" stroke="#e00" stroke-width="${0.6 / scale}"/></g>`)
    parts.push('</svg>')
    return { svg: parts.join(''), width: size, height: size + 24 }
  }
  if (masters) {
    for (let j = 0; j < rows; j += 1) {
      for (let i = 0; i < steps; i += 1) {
        const location = grid ? [i / (steps - 1), j / (steps - 1)] : [i / (steps - 1)]
        const { d, advance } = blendGlyphMasters(masters, location)
        const scale = (cell * 0.8) / 1000
        const x = i * cell + (cell - advance * scale) / 2
        const y = 24 + j * cell + cell * 0.78
        parts.push(`<rect x="${i * cell}" y="${24 + j * cell}" width="${cell}" height="${cell}" fill="none" stroke="#ddd"/>`)
        parts.push(`<text x="${i * cell + 4}" y="${24 + j * cell + 12}" font-family="Helvetica" font-size="10" fill="#999">${location.map((v) => Math.round(v * 100)).join(',')}</text>`)
        parts.push(`<path transform="translate(${x} ${y}) scale(${scale})" d="${d}" fill="#000" fill-rule="nonzero"/>`)
      }
    }
  }
  parts.push('</svg>')
  return { svg: parts.join(''), width, height }
}

const { chromium } = await loadPlaywright()
const browser = await chromium.launch()
const page = await browser.newPage()
const names = { $: 'dollar', '&': 'amp', '/': 'slash', '\\': 'backslash', '?': 'question', '*': 'star', '<': 'lt', '>': 'gt', '|': 'bar', ':': 'colon', '"': 'quote', '.': 'period', ' ': 'space' }
for (const char of chars) {
  const { svg, width, height } = sheet(char)
  await page.setViewportSize({ width, height })
  await page.setContent(`<html><body style="margin:0">${svg}</body></html>`)
  const name = names[char] ?? (/[A-Z]/.test(char) ? `${char}-upper` : char)
  const file = path.join(out, `${job}-${name}${args.at ? `-at${args.at.replace(',', '-')}` : ''}${label ? `-${label}` : ''}.png`)
  await page.screenshot({ path: file })
  console.log(file)
}
await browser.close()
