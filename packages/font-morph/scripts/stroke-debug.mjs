#!/usr/bin/env node
// Draws the per-stroke pairing of one character in two fonts: both glyphs with
// their centre lines (matched stretches in the colour of their partner, tails
// red), the stroke parts of the outline, the outline anchors (numbered alike
// on both sides) and the morph at 25 / 50 / 75.
//
//   node scripts/stroke-debug.mjs --ids roboto,merriweather --char a --out file.png [--fonts DIR]
//                                 [--align xo-yo-xs-ys] [--matcher deep]

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseFont, textPath, buildTextInterpolator } from '../src/index.js'
import { loadPlaywright } from './playwright.mjs'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) args[argv[i].slice(2)] = argv[i + 1]
const fontsDir = args.fonts ?? process.env.FONTICO_FONTS ?? path.join(os.homedir(), '.cache', 'fontico-fonts')
const ids = args.ids.split(',')
const char = args.char ?? 'a'
const fonts = ids.map((id) => {
  const bytes = fs.readFileSync(path.join(fontsDir, `${id}.ttf`))
  return parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
})
const texts = fonts.map((font) => textPath(font, char))
const alignCodes = { xo: 'xOffset', yo: 'yOffset', xs: 'xScale', ys: 'yScale' }
const align = args.align ? Object.fromEntries(args.align.split('-').map((code) => [alignCodes[code], true])) : null
const options = { ...(args.strokes === 'off' ? { strokes: false } : {}), ...(align ? { align } : {}), ...(args.matcher ? { matcher: args.matcher } : {}) }
const morph = buildTextInterpolator(texts[0], texts[1], options)
const debug = morph.debug[0]
const strokes = debug?.structure?.strokes
const palette = ['#2f7bff', '#ff8a00', '#12a150', '#ff4d6d', '#8b5cf6', '#00a7b5', '#c9a100', '#d6336c', '#5c940d', '#1864ab']

const panel = 500
const poly = (points, closed = false) => points.length ? `M${points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L')}${closed ? 'Z' : ''}` : ''
function glyphPanel(analysis, side) {
  const parts = []
  for (const contour of analysis.contours) parts.push(`<path d="${poly(contour.points, true)}" fill="${contour.hole ? '#fff' : '#e4e4e4'}" stroke="#999" stroke-width="1"/>`)
  if (strokes) {
    for (const part of strokes.parts[side]) {
      const color = part.kind === 'cap' ? '#d0f' : part.kind === 'junction' ? '#000' : (part.side > 0 ? '#9cf' : '#fc9')
      parts.push(`<path d="${poly(part.points)}" fill="none" stroke="${color}" stroke-width="${part.kind === 'side' ? 3 : 4}" ${part.kind === 'junction' ? 'stroke-dasharray="1 5"' : ''}/>`)
    }
  }
  for (const branch of analysis.skeleton?.branches ?? []) parts.push(`<path d="${poly(branch.points)}" fill="none" stroke="#bbb" stroke-width="2"/>`)
  // Deep matching: pen strokes in the colour of their pair, retracting ones red
  // and dashed; numbers at the start of each stroke.
  const deep = debug?.structure?.deep
  if (deep) {
    deep.strokes[side].forEach((stroke) => {
      const pairIndex = deep.pairs.findIndex((pair) => (side === 'from' ? pair.from : pair.to) === stroke.id && !pair.secondary)
      const secondary = deep.pairs.find((pair) => (side === 'from' ? pair.from : pair.to) === stroke.id && pair.secondary)
      const color = pairIndex >= 0 ? palette[pairIndex % palette.length] : secondary ? '#888' : '#e00'
      parts.push(`<path d="${poly(stroke.points)}" fill="none" stroke="${color}" stroke-width="7" opacity="0.75" ${pairIndex < 0 ? 'stroke-dasharray="10 6"' : ''}/>`)
      const head = stroke.points[0]
      parts.push(`<circle cx="${head.x}" cy="${head.y}" r="7" fill="${color}"/><text x="${head.x + 8}" y="${head.y - 6}" font-size="22" font-family="Helvetica">${pairIndex >= 0 ? pairIndex : 'x'}</text>`)
    })
    return parts.join('')
  }
  if (strokes) {
    strokes.runs[side].forEach((run) => {
      const key = side === 'from' ? `${run.branch}-${run.otherBranch}` : `${run.otherBranch}-${run.branch}`
      const color = palette[[...key].reduce((h, c) => h * 31 + c.charCodeAt(0), 7) % palette.length]
      parts.push(`<path d="${poly(run.points)}" fill="none" stroke="${color}" stroke-width="5" opacity="0.8"/>`)
    })
    for (const tail of strokes.tails[side]) parts.push(`<path d="${poly(tail.points)}" fill="none" stroke="#e00" stroke-width="7" opacity="0.6"/>`)
    strokes.anchorPoints.forEach((anchor, index) => {
      const p = anchor[side]
      if (!p) return
      const color = anchor.kind === 'tail' ? '#e00' : palette[index % palette.length]
      parts.push(`<circle cx="${p.x}" cy="${p.y}" r="5" fill="${color}"/><text x="${p.x + 6}" y="${p.y - 4}" font-size="11" font-family="Helvetica">${index}</text>`)
    })
  }
  return parts.join('')
}

const frames = [0.25, 0.5, 0.75].map((t) => morph.interpolate(t * 100).glyphs[0])
const width = panel * 5
const height = panel + 30
const svg = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`, '<rect width="100%" height="100%" fill="#fff"/>',
  `<text x="8" y="20" font-family="Helvetica" font-size="15">${ids.join(' → ')} "${char}" anchors ${strokes?.anchors ?? 'none'} ${args.strokes === 'off' ? '(strokes off)' : ''} ${args.matcher ? `matcher ${args.matcher}` : ''}</text>`]
const fit = `translate(0 30) scale(${panel / 1000})`
svg.push(`<g transform="${fit}">${debug ? glyphPanel(debug.from, 'from') : ''}</g>`)
svg.push(`<g transform="translate(${panel} 30) scale(${panel / 1000})">${debug ? glyphPanel(debug.to, 'to') : ''}</g>`)
frames.forEach((frame, index) => {
  svg.push(`<g transform="translate(${panel * (2 + index)} 30) scale(${panel / 1000})"><path d="${frame.fills.join(' ')} ${frame.holes.join(' ')}" fill="#000" fill-rule="nonzero"/></g>`)
  svg.push(`<text x="${panel * (2 + index) + 8}" y="${50}" font-family="Helvetica" font-size="13">${[25, 50, 75][index]}</text>`)
  // Self-crossings of the matched point rings at this amount.
  const t = [0.25, 0.5, 0.75][index]
  for (const part of debug?.parts ?? []) {
    if (!part?.fromPoints) continue
    const ring = part.fromPoints.map((p, k) => ({ x: p.x + (part.points[k].x - p.x) * t, y: p.y + (part.points[k].y - p.y) * t }))
    const n = ring.length
    for (let i = 0; i < n; i += 1) for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue
      const a = ring[i], b = ring[(i + 1) % n], c = ring[j], d = ring[(j + 1) % n]
      const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x)
      if (Math.abs(den) < 1e-12) continue
      const u = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den
      const v = ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / den
      if (u > 0 && u < 1 && v > 0 && v < 1) svg.push(`<circle cx="${panel * (2 + index) + (a.x + (b.x - a.x) * u) * panel / 1000}" cy="${30 + (a.y + (b.y - a.y) * u) * panel / 1000}" r="6" fill="none" stroke="#f00" stroke-width="2"/>`)
    }
  }
})
svg.push('</svg>')

const { chromium } = await loadPlaywright()
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setViewportSize({ width, height })
await page.setContent(`<html><body style="margin:0">${svg.join('')}</body></html>`)
await page.screenshot({ path: args.out })
await browser.close()
console.log(args.out)
