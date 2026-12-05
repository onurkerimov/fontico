#!/usr/bin/env node
// Draws which outline point of one glyph goes to which point of the other,
// as the app builds the pair (buildGlyphMasters), and lists the stroke ends.
//
//   node scripts/match-debug.mjs --ids afacad-flux,noto-serif-kannada --chars Kk --out DIR
//                                [--src DIR] [--label before] [--fonts DIR]
//
//                                [--view map] [--panel 420] [--zoom x1,y1,x2,y2] [--quiet 1]
//
// Per character one PNG: both glyphs with their centre lines (branch ids,
// free ends ringed) and every corner numbered where it lands on the other
// glyph (blue: corners of the first glyph, orange: of the second, green: a
// corner paired with a corner; purple dots: stroke anchors), the paths the
// outline points take with the outline at 25 and 50 (green), and the morph
// at 15 / 30 / 50 / 70 / 85 (--view map leaves the morph out). The branches,
// matched stretches, end anchors and corner pairs are listed on stdout.
// A synthetic slant (id:o) is left out: slanted fonts are matched upright.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadPlaywright } from './playwright.mjs'
import { loadFontSpec } from './font-spec.mjs'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) args[argv[i].slice(2)] = argv[i + 1]
const fontsDir = args.fonts ?? process.env.FONTICO_FONTS ?? path.join(os.homedir(), '.cache', 'fontico-fonts')
const out = args.out ?? '.'
const label = args.label ?? ''
fs.mkdirSync(out, { recursive: true })
const src = path.resolve(args.src ?? path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'src'))
const { parseFont, instanceFont, buildGlyphMasters, blendGlyphMasters } = await import(pathToFileURL(path.join(src, 'index.js')).href)
const ids = args.ids.split(',')
// Matching is done upright (a synthetic slant is sheared back on afterwards).
const fonts = ids.map((id) => loadFontSpec(fontsDir, id.replace(/:(\d*)o$/, ':$1').replace(/:$/, ''), { parseFont, instanceFont }))
const quiet = args.quiet === '1'

const panel = Number(args.panel ?? 420)
const poly = (points, closed = false) => (points.length ? `M${points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L')}${closed ? 'Z' : ''}` : '')
const fmt = (p) => `(${p.x.toFixed(0)},${p.y.toFixed(0)})`

function nearestIndex(points, target) {
  let best = 0
  let bestDistance = Infinity
  points.forEach((point, index) => {
    const distance = (point.x - target.x) ** 2 + (point.y - target.y) ** 2
    if (distance < bestDistance) {
      bestDistance = distance
      best = index
    }
  })
  return best
}

function sheet(char) {
  const masters = buildGlyphMasters(fonts[0], fonts[1], char, { debug: true })
  const debug = masters?.debug
  const reference = debug?.reference ?? 0
  const pairing = debug?.pairings.find(Boolean)
  if (!pairing) return null
  // The pairing runs from the reference font to the other.
  const sides = reference === 0 ? ['from', 'to'] : ['to', 'from']
  const analyses = [pairing[sides[0]], pairing[sides[1]]]
  const xs = []
  const ys = []
  for (const analysis of analyses) for (const contour of analysis.contours) for (const point of contour.points) {
    xs.push(point.x)
    ys.push(point.y)
  }
  // --zoom x1,y1,x2,y2 (em units, y down) looks at one place.
  const zoom = args.zoom ? args.zoom.split(',').map(Number) : null
  const box = zoom ? { x1: zoom[0], y1: zoom[1], x2: zoom[2], y2: zoom[3] } : { x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys) }
  const scale = (panel * 0.84) / Math.max(box.x2 - box.x1, box.y2 - box.y1)
  const fit = (index) => `translate(${index * panel + panel / 2 - ((box.x1 + box.x2) / 2) * scale} ${30 + panel / 2 - ((box.y1 + box.y2) / 2) * scale}) scale(${scale})`
  const px = 1 / scale
  const strokes = pairing.structure?.strokes

  // Numbered marks: every corner of either glyph, at its ring point on both.
  const marks = []
  for (const part of pairing.parts) {
    if (!part?.fromPoints) continue
    const rings = { from: part.fromPoints, to: part.points }
    const paired = new Set()
    for (const pair of part.pairs ?? []) {
      if (pair.from.kind !== 'corner') continue
      paired.add(pair.from)
      paired.add(pair.to)
      marks.push({ color: '#0a8a3a', from: pair.from.point, to: pair.to.point, note: 'corner pair' })
    }
    for (const [side, other, shape, color] of [['from', 'to', part.fromShape, '#1667d9'], ['to', 'from', part.toShape, '#e07000']]) {
      for (const feature of shape?.features ?? []) {
        if (feature.kind !== 'corner' || paired.has(feature)) continue
        const index = nearestIndex(rings[side], feature.point)
        marks.push({ color, [side]: rings[side][index], [other]: rings[other][index], note: `${side} corner${feature.retracts ? ' (retracts)' : ''}` })
      }
    }
  }

  const glyphPanel = (analysis, side) => {
    const parts = []
    for (const contour of analysis.contours) parts.push(`<path d="${poly(contour.points, true)}" fill="${contour.hole ? '#fff' : '#e8e8e8'}" stroke="#999" stroke-width="${px}"/>`)
    for (const branch of analysis.skeleton?.branches ?? []) {
      parts.push(`<path d="${poly(branch.points)}" fill="none" stroke="#b9b9b9" stroke-width="${2 * px}"/>`)
      const mid = branch.points[Math.floor(branch.points.length / 2)]
      parts.push(`<text x="${mid.x + 3 * px}" y="${mid.y}" font-size="${10 * px}" font-family="Helvetica" fill="#777">b${branch.id}</text>`)
      if (branch.terminalStart) parts.push(`<circle cx="${branch.start.x}" cy="${branch.start.y}" r="${4 * px}" fill="none" stroke="#777" stroke-width="${px}"/>`)
      if (branch.terminalEnd) parts.push(`<circle cx="${branch.end.x}" cy="${branch.end.y}" r="${4 * px}" fill="none" stroke="#777" stroke-width="${px}"/>`)
    }
    if (strokes) {
      for (const tail of strokes.tails[side]) parts.push(`<path d="${poly(tail.points)}" fill="none" stroke="#e00" stroke-width="${4 * px}" opacity="0.5"/>`)
      strokes.anchorPoints.forEach((anchor) => {
        const p = anchor[side]
        if (p) parts.push(`<circle cx="${p.x}" cy="${p.y}" r="${2 * px}" fill="#a0a"/>`)
      })
    }
    marks.forEach((mark, index) => {
      const p = mark[side]
      if (!p) return
      parts.push(`<circle cx="${p.x}" cy="${p.y}" r="${3.2 * px}" fill="${mark.color}"/><text x="${p.x + 4 * px}" y="${p.y - 3 * px}" font-size="${11 * px}" font-family="Helvetica" fill="${mark.color}">${index}</text>`)
    })
    return parts.join('')
  }

  const amounts = args.view === 'map' ? [] : [0.15, 0.3, 0.5, 0.7, 0.85]
  const width = panel * (3 + amounts.length)
  const height = panel + 30
  const svg = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`, '<rect width="100%" height="100%" fill="#fff"/>',
    `<text x="8" y="20" font-family="Helvetica" font-size="15">${ids.join(' → ')} ${JSON.stringify(char)} ${label} — reference ${reference}, stroke anchors ${strokes?.anchors ?? 'none'}, parts ${pairing.parts.map((part) => (part ? `${part.pairs?.length ?? 0}c+${part.strokeAnchors ?? 0}s${part.rotation ? ' turn' : ''}` : 'fallback')).join(' | ')}</text>`]
  svg.push(`<g transform="${fit(0)}">${glyphPanel(analyses[0], sides[0])}</g>`)
  svg.push(`<g transform="${fit(1)}">${glyphPanel(analyses[1], sides[1])}</g>`)
  // The paths the ring points take.
  const paths = []
  for (const part of pairing.parts) {
    if (!part?.fromPoints) continue
    paths.push(`<path d="${poly(part.fromPoints, true)}" fill="none" stroke="#1667d9" stroke-width="${px}"/>`)
    paths.push(`<path d="${poly(part.points, true)}" fill="none" stroke="#e07000" stroke-width="${px}"/>`)
    part.fromPoints.forEach((point, index) => {
      const other = part.points[index]
      paths.push(`<path d="M${point.x} ${point.y}L${other.x} ${other.y}" stroke="#555" stroke-width="${0.5 * px}" opacity="0.7"/>`)
    })
    // The outline a quarter and half of the way.
    for (const t of [0.25, 0.5]) {
      paths.push(`<path d="${poly(part.fromPoints.map((point, index) => ({ x: point.x + (part.points[index].x - point.x) * t, y: point.y + (part.points[index].y - point.y) * t })), true)}" fill="none" stroke="#0a8a3a" stroke-width="${px}"/>`)
    }
  }
  svg.push(`<g transform="${fit(2)}">${paths.join('')}</g>`)
  amounts.forEach((amount, index) => {
    const { d } = blendGlyphMasters(masters, [amount])
    svg.push(`<g transform="${fit(3 + index)}"><path d="${d}" fill="#000" fill-rule="nonzero"/></g>`)
    svg.push(`<text x="${panel * (3 + index) + 8}" y="46" font-family="Helvetica" font-size="13">${Math.round(amount * 100)}</text>`)
  })
  svg.push('</svg>')

  if (!quiet) {
    console.log(`\n=== ${ids.join(' → ')} ${JSON.stringify(char)} ${label} (reference ${reference})`)
    analyses.forEach((analysis, which) => {
      console.log(` glyph ${which} (${sides[which]}): size ${analysis.size.toFixed(0)}`)
      for (const branch of analysis.skeleton?.branches ?? []) {
        console.log(`  b${branch.id} ${fmt(branch.start)}${branch.terminalStart ? '*' : ''} → ${fmt(branch.end)}${branch.terminalEnd ? '*' : ''} len ${branch.length.toFixed(0)} r ${branch.radius.toFixed(1)}${branch.closed ? ' closed' : ''}`)
      }
    })
    if (strokes) {
      for (const side of ['from', 'to']) {
        console.log(` runs ${side}: ${strokes.runs[side].map((run) => `b${run.branch}~b${run.otherBranch} ${fmt(run.points[0])}..${fmt(run.points[run.points.length - 1])}`).join('; ')}`)
        if (strokes.tails[side].length) console.log(` tails ${side}: ${strokes.tails[side].map((tail) => `b${tail.branch}`).join(' ')}`)
      }
      const kinds = {}
      for (const anchor of strokes.anchorPoints) kinds[anchor.kind] = (kinds[anchor.kind] ?? 0) + 1
      console.log(` stroke anchors: ${JSON.stringify(kinds)}`)
      for (const anchor of strokes.anchorPoints) if (anchor.kind === 'end') console.log(`   ${anchor.kind} ${fmt(anchor.from)} → ${fmt(anchor.to)}`)
    }
    marks.forEach((mark, index) => console.log(`  #${index} ${mark.note}: ${fmt(mark.from)} → ${fmt(mark.to)}`))
  }
  return { svg: svg.join(''), width, height }
}

const { chromium } = await loadPlaywright()
const browser = await chromium.launch()
const page = await browser.newPage()
for (const char of args.chars ?? 'a') {
  const made = sheet(char)
  if (!made) {
    console.log(`${char}: no pairing (direct or failed)`)
    continue
  }
  await page.setViewportSize({ width: made.width, height: made.height })
  await page.setContent(`<html><body style="margin:0">${made.svg}</body></html>`)
  const name = /[A-Z]/.test(char) ? `${char}-upper` : char
  const file = path.join(out, `${ids.join('_').replace(/:/g, '-')}-${name}${label ? `-${label}` : ''}.png`)
  await page.screenshot({ path: file })
  console.log(file)
}
await browser.close()
