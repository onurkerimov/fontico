#!/usr/bin/env node
// Checks that exported variable fonts draw what the engine blends.
//
//   node scripts/verify-export.mjs --out DIR [--fonts DIR] [--chars '$&4Qb1g']
//                                  [--dump 'grid1|4|0,0'] (saves an overlay of that render)
//
// Builds a 2-axis font from grid1, a 1-axis font from pair1 (see
// detect-artifacts.mjs), a 1-axis wght font (Inter 400 -> 700) and a
// 3-axis cube (ital x wght x Inter -> Playfair Display, eight masters), then:
// 1. in Chromium (Playwright) loads each with FontFace, draws every character
//    with font-variation-settings at several locations (corners, the middle and
//    off-corner ones such as 25,75), draws the engine's blend of the same
//    location as a Path2D, and counts the pixels that differ;
// 2. with fontTools (python3) parses each font, instances it at the same
//    locations, and compares the instanced outlines with the engine's blend
//    (area where the two differ by more than a pixel, at 2 units per pixel).
// Exits non-zero when a location differs by more than the tolerance.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  parseFont,
  buildGlyphMasters,
  buildGlyphMastersGrid,
  blendGlyphMasters,
  exportVariableFont,
  exportVariableFontGrid,
  instanceFont
} from '../src/index.js'
import { JOBS } from './detect-artifacts.mjs'
import { erode, flatten, frameFor, inkMask, piecesFromCommands, rasterWinding } from './artifact-metrics.js'
import { loadPlaywright } from './playwright.mjs'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) args[argv[i].slice(2)] = argv[i + 1]
const fontsDir = args.fonts ?? process.env.FONTICO_FONTS ?? path.join(os.homedir(), '.cache', 'fontico-fonts')
const out = args.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'fontico-verify-'))
const chars = args.chars ?? '$&4Qb1g'
fs.mkdirSync(out, { recursive: true })

const load = (id) => {
  const bytes = fs.readFileSync(path.join(fontsDir, `${id}.ttf`))
  return parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}

// A google/fonts file, downloaded into the fonts directory on first use.
const fetched = async (relative) => {
  const file = path.join(fontsDir, relative.replace(/[/[\],]/g, '_'))
  if (!fs.existsSync(file)) {
    const response = await fetch(`https://raw.githubusercontent.com/google/fonts/main/ofl/${relative.split('/').map(encodeURIComponent).join('/')}`)
    if (!response.ok) throw new Error(`could not download ${relative}: ${response.status}`)
    fs.mkdirSync(fontsDir, { recursive: true })
    fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()))
  }
  const bytes = fs.readFileSync(file)
  return parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}
const styleFiles = {
  inter: ['inter/Inter[opsz,wght].ttf', 'inter/Inter-Italic[opsz,wght].ttf'],
  playfair: ['playfairdisplay/PlayfairDisplay[wght].ttf', 'playfairdisplay/PlayfairDisplay-Italic[wght].ttf']
}
const styleSources = {}
for (const [id, files] of Object.entries(styleFiles)) styleSources[id] = await Promise.all(files.map(fetched))

const cases = [
  {
    name: 'grid1',
    locations: [[0, 0], [100, 0], [0, 100], [100, 100], [50, 50], [25, 75], [75, 25], [10, 90]],
    build: () => {
      const fonts = JOBS.grid1.map(load)
      const exported = exportVariableFontGrid(fonts, { characters: chars })
      const masters = Object.fromEntries([...chars].map((char) => [char, buildGlyphMastersGrid(fonts, char, { unitsPerEm: 1000 })]))
      return { exported, masters, tags: ['MRPH', 'MRP2'] }
    }
  },
  {
    name: 'pair1',
    locations: [[0], [100], [25], [50], [75], [10]],
    build: () => {
      const fonts = JOBS.pair1.map(load)
      const exported = exportVariableFont(fonts[0], fonts[1], { characters: chars })
      const masters = Object.fromEntries([...chars].map((char) => [char, buildGlyphMasters(fonts[0], fonts[1], char, { unitsPerEm: 1000 })]))
      return { exported, masters, tags: ['MRPH'] }
    }
  },
  {
    // One family, Regular -> Bold, on a registered wght axis.
    name: 'weight1',
    locations: [[400], [700], [550], [475], [625]],
    toEngine: ([wght]) => [(wght - 400) / 300],
    build: () => {
      const fonts = [400, 700].map((wght) => instanceFont(styleSources.inter[0], { wght }))
      const axis = { tag: 'wght', name: 'Weight', from: 400, to: 700 }
      const exported = exportVariableFont(fonts[0], fonts[1], { characters: chars, axis })
      const masters = Object.fromEntries([...chars].map((char) => [char, buildGlyphMasters(fonts[0], fonts[1], char, { unitsPerEm: 1000 })]))
      return { exported, masters, tags: ['wght'] }
    }
  },
  {
    // Eight masters: x = ital, y = wght (400 -> 700), z = Inter -> Playfair.
    name: 'cube1',
    locations: [[0, 400, 0], [1, 700, 0], [0, 700, 100], [1, 400, 100], [0.5, 550, 50], [0.25, 625, 75], [1, 700, 100]],
    toEngine: ([ital, wght, morph]) => [ital, (wght - 400) / 300, morph / 100],
    build: () => {
      const fonts = Array.from({ length: 8 }, (_, mask) => {
        const family = styleSources[mask & 4 ? 'playfair' : 'inter']
        return instanceFont(family[mask & 1 ? 1 : 0], { wght: mask & 2 ? 700 : 400 })
      })
      const axes = [
        { tag: 'ital', name: 'Italic', from: 0, to: 1 },
        { tag: 'wght', name: 'Weight', from: 400, to: 700 },
        { tag: 'MRPH', name: 'Morph' }
      ]
      const exported = exportVariableFontGrid(fonts, { characters: chars, axes })
      const masters = Object.fromEntries([...chars].map((char) => [char, buildGlyphMastersGrid(fonts, char, { unitsPerEm: 1000 })]))
      return { exported, masters, tags: ['ital', 'wght', 'MRPH'] }
    }
  }
]
const engineLocation = (item, location) => (item.toEngine ? item.toEngine(location) : location.map((v) => v / 100))

const SIZE = 400
let failures = 0
const report = []
const { chromium } = await loadPlaywright()
const browser = await chromium.launch()
const page = await browser.newPage()

for (const item of cases) {
  const { exported, masters, tags } = item.build()
  const file = path.join(out, `${item.name}.ttf`)
  fs.writeFileSync(file, exported.bytes)
  report.push(`${item.name}: ${file} (${exported.glyphCount} glyphs, skipped ${JSON.stringify(exported.skipped)}, flat ${JSON.stringify(exported.flat ?? [])})`)

  // --- 1. The browser ----------------------------------------------------------
  const jobs = []
  for (const char of chars) {
    if (!masters[char] || (exported.flat ?? []).includes(char)) continue
    for (const location of item.locations) {
      const { d } = blendGlyphMasters(masters[char], engineLocation(item, location))
      jobs.push({ char, location, d, dump: args.dump === `${item.name}|${char}|${location.join(',')}` })
    }
  }
  const base64 = Buffer.from(exported.bytes).toString('base64')
  await page.setContent('<html><body></body></html>')
  const results = await page.evaluate(async ({ base64, jobs, tags, SIZE }) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    const face = new FontFace('Verify', bytes)
    await face.load()
    document.fonts.add(face)
    const canvas = document.createElement('canvas')
    canvas.width = SIZE
    canvas.height = SIZE
    document.body.appendChild(canvas)
    const context = canvas.getContext('2d')
    const draw = (paint) => {
      context.fillStyle = '#fff'
      context.fillRect(0, 0, SIZE, SIZE)
      context.fillStyle = '#000'
      paint()
      return context.getImageData(0, 0, SIZE, SIZE).data
    }
    const scale = (SIZE * 0.6) / 1000
    const baseline = SIZE * 0.8
    const x0 = SIZE * 0.15
    const out = []
    for (const job of jobs) {
      canvas.style.fontVariationSettings = job.location.map((v, i) => `"${tags[i]}" ${v}`).join(', ')
      const settings = job.location.map((v, i) => `"${tags[i]}" ${v}`).join(', ')
      document.body.style.fontVariationSettings = settings
      canvas.style.fontVariationSettings = settings
      // Canvas text takes its variations from the canvas element's style.
      const text = draw(() => {
        context.font = `${1000 * scale}px Verify`
        context.fillText(job.char, x0, baseline)
      })
      // The browser may snap text by up to half a pixel: the engine's outline
      // is drawn at small offsets and the best match counts.
      let differ = Infinity
      let ink = 0
      let engine = null
      for (const [ox, oy] of [[0, 0], [0, -0.5], [0, 0.5], [-0.5, 0], [0.5, 0], [0, -1], [0, 1]]) {
        const drawn = draw(() => {
          context.setTransform(scale, 0, 0, scale, x0 + ox, baseline + oy)
          context.fill(new Path2D(job.d))
          context.setTransform(1, 0, 0, 1, 0, 0)
        })
        let count = 0
        let dark = 0
        for (let i = 0; i < text.length; i += 4) {
          if (drawn[i] < 128) dark += 1
          if (Math.abs(text[i] - drawn[i]) > 128) count += 1
        }
        if (count < differ) {
          differ = count
          ink = dark
          engine = drawn
        }
      }
      let image = null
      if (job.dump) {
        // Text in red, engine in blue: black where both draw.
        const both = context.createImageData(SIZE, SIZE)
        for (let i = 0; i < text.length; i += 4) {
          both.data[i] = engine[i]
          both.data[i + 1] = Math.max(text[i], engine[i])
          both.data[i + 2] = text[i]
          both.data[i + 3] = 255
        }
        context.putImageData(both, 0, 0)
        image = canvas.toDataURL('image/png')
      }
      out.push({ char: job.char, location: job.location, differ, ink, image })
    }
    return out
  }, { base64, jobs, tags, SIZE })
  // Text and paths are antialiased (and snapped) differently, so even a corner,
  // whose outline is the font's own, differs along its edges. An in-between
  // location must not differ more than the corners of the same character do.
  const isCorner = (location) => engineLocation(item, location).every((v) => v === 0 || v === 1)
  const allowance = (char) => {
    const corners = results.filter((r) => r.char === char && isCorner(r.location)).map((r) => r.differ)
    return Math.max(...corners) * 1.5 + 30
  }
  let mismatched = 0
  for (const r of results) {
    if (r.image) {
      const dump = path.join(out, `diff-${item.name}-${r.location.join('-')}.png`)
      fs.writeFileSync(dump, Buffer.from(r.image.split(',')[1], 'base64'))
      report.push(`  overlay (text red, engine blue): ${dump}`)
    }
    const bad = r.differ > allowance(r.char)
    if (bad) {
      failures += 1
      mismatched += 1
    }
    if (bad || args.verbose) report.push(`  browser ${item.name} ${JSON.stringify(r.char)} @${r.location}: ${r.differ} px differ of ${r.ink} (allowed ${allowance(r.char)})${bad ? '  <-- MISMATCH' : ''}`)
  }
  const offCorner = results.filter((r) => !isCorner(r.location))
  report.push(`  browser ${item.name}: ${results.length} renders, ${mismatched} mismatched; edge pixels differing off the corners: worst ${Math.max(...offCorner.map((r) => r.differ))}, at the corners: worst ${Math.max(...results.filter((r) => isCorner(r.location)).map((r) => r.differ))}`)

  // --- 2. fontTools ----------------------------------------------------------------
  const script = `
import json, sys
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools.pens.recordingPen import RecordingPen
path, tags, locations, chars = sys.argv[1], json.loads(sys.argv[2]), json.loads(sys.argv[3]), sys.argv[4]
font = TTFont(path)
for table in ['glyf', 'gvar', 'fvar', 'cmap', 'hmtx', 'name']:
    font[table]
cmap = font.getBestCmap()
out = {}
for location in locations:
    inst = instancer.instantiateVariableFont(TTFont(path), dict(zip(tags, location)))
    gs = inst.getGlyphSet()
    for char in chars:
        name = cmap.get(ord(char))
        if name is None:
            continue
        pen = RecordingPen()
        gs[name].draw(pen)
        out[char + '|' + ','.join(str(v) for v in location)] = pen.value
print(json.dumps(out))
`
  const scriptFile = path.join(out, 'instance.py')
  fs.writeFileSync(scriptFile, script)
  const instanced = JSON.parse(execFileSync('python3', [scriptFile, file, JSON.stringify(tags), JSON.stringify(item.locations), chars], { maxBuffer: 1 << 28 }).toString())
  let worst = 0
  let checked = 0
  for (const char of chars) {
    if (!masters[char] || (exported.flat ?? []).includes(char)) continue
    for (const location of item.locations) {
      const recorded = instanced[`${char}|${location.join(',')}`]
      if (!recorded) continue
      // RecordingPen -> opentype-like commands, y flipped to y down.
      const commands = []
      for (const [op, pts] of recorded) {
        const p = pts.map(([x, y]) => ({ x, y: -y }))
        if (op === 'moveTo') commands.push({ type: 'M', ...p[0] })
        else if (op === 'lineTo') commands.push({ type: 'L', ...p[0] })
        else if (op === 'qCurveTo') {
          // Implied on-curve points between consecutive off-curve points.
          for (let i = 0; i < p.length - 1; i += 1) {
            const end = i === p.length - 2 ? p[i + 1] : { x: (p[i].x + p[i + 1].x) / 2, y: (p[i].y + p[i + 1].y) / 2 }
            commands.push({ type: 'Q', x1: p[i].x, y1: p[i].y, x: end.x, y: end.y })
          }
        } else if (op === 'curveTo') commands.push({ type: 'C', x1: p[0].x, y1: p[0].y, x2: p[1].x, y2: p[1].y, x: p[2].x, y: p[2].y })
        else if (op === 'closePath' || op === 'endPath') commands.push({ type: 'Z' })
      }
      const fontPieces = piecesFromCommands(commands)
      const blend = blendGlyphMasters(masters[char], engineLocation(item, location))
      const enginePieces = piecesFromCommands(svgCommands(blend.d))
      const frame = frameFor([fontPieces, enginePieces], 2)
      const a = inkMask(rasterWinding(flatten(fontPieces), frame))
      const b = inkMask(rasterWinding(flatten(enginePieces), frame))
      const xor = new Uint8Array(a.length)
      for (let i = 0; i < a.length; i += 1) xor[i] = a[i] !== b[i] ? 1 : 0
      const core = erode(xor, frame.width, frame.height, 1)
      let count = 0
      for (const v of core) count += v
      const area = count * 4
      worst = Math.max(worst, area)
      checked += 1
      if (area > 40) {
        failures += 1
        report.push(`  fontTools ${item.name} ${JSON.stringify(char)} @${location}: instanced outline differs from the engine over ${area} units^2  <-- MISMATCH`)
      }
    }
  }
  report.push(`  fontTools ${item.name}: parsed, instanced ${item.locations.length} locations, ${checked} outlines compared, worst difference ${worst} units^2 (more than 2 units away)`)
}
await browser.close()
console.log(report.join('\n'))
console.log(failures ? `${failures} mismatches` : 'all match')
process.exit(failures ? 1 : 0)

// Path data of blendGlyphMasters (M / C / Z, absolute) as commands.
function svgCommands(d) {
  const commands = []
  const tokens = d.match(/[MCZ]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? []
  let i = 0
  while (i < tokens.length) {
    const op = tokens[i++]
    const n = () => Number(tokens[i++])
    if (op === 'M') commands.push({ type: 'M', x: n(), y: n() })
    else if (op === 'C') commands.push({ type: 'C', x1: n(), y1: n(), x2: n(), y2: n(), x: n(), y: n() })
    else if (op === 'Z') commands.push({ type: 'Z' })
  }
  return commands
}
