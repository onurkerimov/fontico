#!/usr/bin/env node
// Sweeps the design space of morphs and flags artefacts of the blends.
//
//   node scripts/detect-artifacts.mjs [--fonts DIR] [--chars '$&4'] [--jobs grid1,pair1]
//                                     [--steps 9] [--out report.json] [--compare before.json]
//                                     [--matcher deep] [--ids a,b[,c,d]] [--name custom]
//
// Jobs: four 4-font grids (9x9 cells of the two-axis design space) and three
// 2-font morphs (t = 0..100 in 9 steps). Every printable ASCII glyph by default.
// Per cell it flags:
//   fold    edges that cross, or area of winding other than 0/1, beyond what the
//           corner masters have;
//   outside thin ink (spikes, slivers, marks under 10 units across) more than 6
//           units outside the union of the corners' ink (thick ink outside it
//           is a stroke on its way between the corners);
//   seam    zero-width seams or slivers that render as a slit or hairline: the
//           coverage of the outline and of the outline with gaps and ink under 4
//           units healed differ, at 14 px per em by more than 0.03 more than at
//           the corners, or at 200 px per em by more than 0.12 in 3 or more
//           pixels more than at the corners;
//   stray   tiny or sliver contours (not the zero-area point contours) beyond the
//           corners';
//   jump    ink area off the quadratic the area of a multilinear blend follows
//           along each axis.
// Also per glyph: `corner`, the area where a corner master differs from the
// font's own outline by more than about 6 units (cut artefacts such as
// chamfers beside opened-loop cuts), ignoring differences of flattening.
//
// --ids runs one job of other fonts (named --name, "custom" by default)
// instead; a font may carry a style as the app's slots write it: inter:700,
// inter:700i (font-spec.mjs).
//
// Fonts are read from --fonts (default $FONTICO_FONTS or ~/.cache/fontico-fonts)
// as <id>.ttf and downloaded from the Google Fonts repository when missing.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import { parseFont, instanceFont, buildGlyphMasters, buildGlyphMastersGrid, defaultExportCharacters } from '../src/index.js'
import { loadFontSpec } from './font-spec.mjs'
import {
  blendPieces,
  cornerWeights,
  dilate,
  erode,
  frameFor,
  measureOutline,
  piecesFromCommands,
  rasterWinding,
  flatten,
  inkMask
} from './artifact-metrics.js'

const FONT_FILES = {
  inter: 'inter/Inter[opsz,wght].ttf',
  'playfair-display': 'playfairdisplay/PlayfairDisplay[wght].ttf',
  roboto: 'roboto/Roboto[wdth,wght].ttf',
  merriweather: 'merriweather/Merriweather[opsz,wdth,wght].ttf',
  'open-sans': 'opensans/OpenSans[wdth,wght].ttf',
  lora: 'lora/Lora[wght].ttf',
  montserrat: 'montserrat/Montserrat[wght].ttf',
  'eb-garamond': 'ebgaramond/EBGaramond[wght].ttf',
  'work-sans': 'worksans/WorkSans[wght].ttf',
  bitter: 'bitter/Bitter[wght].ttf',
  'dm-sans': 'dmsans/DMSans[opsz,wght].ttf',
  'source-serif-4': 'sourceserif4/SourceSerif4[opsz,wght].ttf',
  poppins: 'poppins/Poppins-Regular.ttf',
  'libre-baskerville': 'librebaskerville/LibreBaskerville[wght].ttf',
  oswald: 'oswald/Oswald[wght].ttf',
  'noto-serif': 'notoserif/NotoSerif[wdth,wght].ttf'
}

export const JOBS = {
  grid1: ['inter', 'playfair-display', 'roboto', 'merriweather'],
  grid2: ['open-sans', 'lora', 'montserrat', 'eb-garamond'],
  grid3: ['work-sans', 'bitter', 'dm-sans', 'source-serif-4'],
  grid4: ['poppins', 'libre-baskerville', 'oswald', 'noto-serif'],
  pair1: ['inter', 'playfair-display'],
  pair2: ['roboto', 'merriweather'],
  pair3: ['open-sans', 'lora']
}

const CATEGORIES = ['fold', 'outside', 'seam', 'stray', 'jump']

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) args[key] = true
      else {
        args[key] = next
        i += 1
      }
    }
  }
  return args
}

async function fontPath(dir, id) {
  const file = path.join(dir, `${id}.ttf`)
  if (fs.existsSync(file)) return file
  fs.mkdirSync(dir, { recursive: true })
  const url = `https://raw.githubusercontent.com/google/fonts/main/ofl/${FONT_FILES[id].split('/').map(encodeURIComponent).join('/')}`
  const response = await fetch(url)
  if (!response.ok) throw new Error(`could not download ${id}: ${response.status}`)
  fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()))
  return file
}

function loadFont(file) {
  const bytes = fs.readFileSync(file)
  return parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}

function originalPieces(font, char) {
  const glyph = font.charToGlyph(char)
  return piecesFromCommands(glyph.getPath(0, 0, 1000).commands)
}

function fingerprint(masters) {
  if (!masters) return null
  const text = JSON.stringify(masters.contours.map((contour) => contour.masters.map((pieces) => pieces.map((piece) => piece.map((v) => Math.round(v * 100))))))
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 12)
}


// Where two masks differ by more than about three pixels across.
function deviationArea(a, b, frame) {
  const xor = new Uint8Array(a.length)
  for (let i = 0; i < a.length; i += 1) xor[i] = a[i] !== b[i] ? 1 : 0
  const core = erode(xor, frame.width, frame.height, 1)
  let count = 0
  for (let i = 0; i < core.length; i += 1) count += core[i]
  return count * frame.unit * frame.unit
}

// Thin ink (removed by an opening of radius 2) outside the allowed mask.
function thinOutsideArea(ink, allowed, frame) {
  const opened = dilate(erode(ink, frame.width, frame.height, 2), frame.width, frame.height, 2)
  let count = 0
  for (let i = 0; i < ink.length; i += 1) if (ink[i] && !opened[i] && !allowed[i]) count += 1
  return count * frame.unit * frame.unit
}

// Measures one glyph of one job. Returns a record with per-cell values and flags.
export function analyseGlyph(fonts, char, { steps = 9, unit = 2, options = {} } = {}) {
  const axes = fonts.length === 4 ? 2 : 1
  let masters
  try {
    masters = axes === 2 ? buildGlyphMastersGrid(fonts, char, options) : buildGlyphMasters(fonts[0], fonts[1], char, options)
  } catch {
    masters = null
  }
  if (!masters) return { char, built: false }
  if (!masters.contours.length) return { char, built: true, empty: true, fingerprint: fingerprint(masters) }
  const cornerCount = fonts.length
  const corners = Array.from({ length: cornerCount }, (_, mask) => blendPieces(masters, Array.from({ length: cornerCount }, (_, k) => (k === mask ? 1 : 0))))
  const originals = fonts.map((font) => originalPieces(font, char))
  const frame = frameFor([...corners, ...originals], unit)
  const cornerMeasures = corners.map((outline) => measureOutline(outline, frame))
  const originalInks = originals.map((outline) => inkMask(rasterWinding(flatten(outline), frame)))
  const union = new Uint8Array(frame.width * frame.height)
  for (const ink of originalInks) for (let i = 0; i < ink.length; i += 1) if (ink[i]) union[i] = 1
  const allowed = dilate(union, frame.width, frame.height, 3)
  const cornerDeviation = cornerMeasures.map((measure, index) => deviationArea(measure.ink, originalInks[index], frame))
  const base = {
    crossings: Math.max(...cornerMeasures.map((m) => m.crossings)),
    fold: Math.max(...cornerMeasures.map((m) => m.foldArea)),
    seam14: Math.max(...cornerMeasures.map((m) => m.seam14)),
    seam200: Math.max(...cornerMeasures.map((m) => m.seam200)),
    strays: Math.max(...cornerMeasures.map((m) => m.strays))
  }
  const locations = []
  if (axes === 2) {
    for (let j = 0; j < steps; j += 1) for (let i = 0; i < steps; i += 1) locations.push([i / (steps - 1), j / (steps - 1)])
  } else {
    for (let i = 0; i < steps; i += 1) locations.push([i / (steps - 1)])
  }
  const cells = locations.map((location) => {
    const outline = blendPieces(masters, cornerWeights(location))
    const m = measureOutline(outline, frame)
    const outside = thinOutsideArea(m.ink, allowed, frame)
    const flags = []
    if (m.crossings > base.crossings || m.foldArea > base.fold + 16) flags.push('fold')
    if (outside > 40) flags.push('outside')
    if (m.seam200 >= base.seam200 + 3 || m.seam14 > base.seam14 + 0.03) flags.push('seam')
    if (m.strays > base.strays) flags.push('stray')
    return {
      location,
      ink: m.inkArea,
      crossings: m.crossings,
      fold: m.foldArea,
      outside,
      seam14: +m.seam14.toFixed(3),
      seam200: +m.seam200.toFixed(3),
      strays: m.strays,
      flags
    }
  })
  // Area jumps: along every line of cells, the second differences of the ink
  // area should all be the same (area is quadratic along an axis).
  const meanInk = cells.reduce((sum, cell) => sum + cell.ink, 0) / cells.length
  const lines = []
  if (axes === 2) {
    for (let j = 0; j < steps; j += 1) lines.push(Array.from({ length: steps }, (_, i) => j * steps + i))
    for (let i = 0; i < steps; i += 1) lines.push(Array.from({ length: steps }, (_, j) => j * steps + i))
  } else {
    lines.push(Array.from({ length: steps }, (_, i) => i))
  }
  for (const line of lines) {
    const second = []
    for (let k = 1; k + 1 < line.length; k += 1) second.push(cells[line[k + 1]].ink - 2 * cells[line[k]].ink + cells[line[k - 1]].ink)
    const sorted = [...second].sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)]
    second.forEach((value, k) => {
      if (Math.abs(value - median) > meanInk * 0.03) {
        const cell = cells[line[k + 1]]
        if (!cell.flags.includes('jump')) cell.flags.push('jump')
      }
    })
  }
  const counts = Object.fromEntries(CATEGORIES.map((category) => [category, cells.filter((cell) => cell.flags.includes(category)).length]))
  const worst = {
    crossings: Math.max(...cells.map((c) => c.crossings)) - base.crossings,
    fold: Math.max(...cells.map((c) => c.fold)) - base.fold,
    outside: Math.max(...cells.map((c) => c.outside)),
    seam14: +(Math.max(...cells.map((c) => c.seam14)) - base.seam14).toFixed(3),
    seam200: +(Math.max(...cells.map((c) => c.seam200)) - base.seam200).toFixed(3),
    corner: Math.max(...cornerDeviation)
  }
  return {
    char,
    built: true,
    flat: false,
    fingerprint: fingerprint(masters),
    counts,
    flagged: cells.filter((cell) => cell.flags.length).length,
    worst,
    base,
    cornerDeviation,
    cells: cells.filter((cell) => cell.flags.length).map((cell) => ({ ...cell, location: cell.location.map((v) => Math.round(v * 100)) }))
  }
}

async function runJob(name, fontsDir, chars, steps, options = {}, ids = null) {
  if (ids) {
    const fonts = ids.map((id) => loadFontSpec(fontsDir, id, { parseFont, instanceFont }))
    return { job: name, fonts: ids, glyphs: [...chars].map((char) => analyseGlyph(fonts, char, { steps, options })) }
  }
  const files = await Promise.all(JOBS[name].map((id) => fontPath(fontsDir, id)))
  const fonts = files.map(loadFont)
  return { job: name, fonts: JOBS[name], glyphs: [...chars].map((char) => analyseGlyph(fonts, char, { steps, options })) }
}

function summarise(report) {
  const lines = []
  const total = Object.fromEntries(CATEGORIES.map((c) => [c, 0]))
  let cellsFlagged = 0
  let unbuilt = 0
  let cornerBad = 0
  const offenders = []
  for (const job of report.jobs) {
    const jobTotal = Object.fromEntries(CATEGORIES.map((c) => [c, 0]))
    let jobFlagged = 0
    for (const glyph of job.glyphs) {
      if (!glyph.built) {
        unbuilt += 1
        continue
      }
      if (glyph.empty) continue
      for (const c of CATEGORIES) {
        total[c] += glyph.counts[c]
        jobTotal[c] += glyph.counts[c]
      }
      cellsFlagged += glyph.flagged
      jobFlagged += glyph.flagged
      if (glyph.worst.corner > 60) cornerBad += 1
      offenders.push({ job: job.job, char: glyph.char, flagged: glyph.flagged, counts: glyph.counts, worst: glyph.worst })
    }
    lines.push(`${job.job.padEnd(6)} ${job.fonts.join(' / ').padEnd(58)} flagged cells ${String(jobFlagged).padStart(4)}  ${CATEGORIES.map((c) => `${c} ${jobTotal[c]}`).join('  ')}  unbuilt ${job.glyphs.filter((g) => !g.built).map((g) => g.char).join('')}`)
  }
  lines.push(`TOTAL flagged cells ${cellsFlagged}  ${CATEGORIES.map((c) => `${c} ${total[c]}`).join('  ')}  unbuilt ${unbuilt}  corner-deviation>60 ${cornerBad}`)
  offenders.sort((a, b) => b.flagged - a.flagged || b.worst.fold - a.worst.fold)
  lines.push('Worst glyphs (job char flagged-cells: per category | worst values):')
  for (const o of offenders.slice(0, 30)) {
    lines.push(`  ${o.job} ${JSON.stringify(o.char)} ${o.flagged}: ${CATEGORIES.map((c) => `${c[0]}${o.counts[c]}`).join(' ')} | cross+${o.worst.crossings} foldA+${o.worst.fold} out${o.worst.outside} s14+${o.worst.seam14} s200+${o.worst.seam200} corner${o.worst.corner}`)
  }
  return { text: lines.join('\n'), total, cellsFlagged, unbuilt, cornerBad }
}

function compare(before, after) {
  const lines = ['Per glyph flagged cells, before -> after (changed only):']
  const index = new Map(before.jobs.flatMap((job) => job.glyphs.map((g) => [`${job.job} ${g.char}`, g])))
  let better = 0
  let worse = 0
  let changedOutlines = 0
  for (const job of after.jobs) {
    for (const glyph of job.glyphs) {
      const old = index.get(`${job.job} ${glyph.char}`)
      if (!old) continue
      const a = old.built ? (old.flagged ?? 0) : 'unbuilt'
      const b = glyph.built ? (glyph.flagged ?? 0) : 'unbuilt'
      if (old.fingerprint !== glyph.fingerprint) changedOutlines += job.job.startsWith('pair') ? 1 : 0
      if (a === b && old.fingerprint === glyph.fingerprint) continue
      if (typeof a === 'number' && typeof b === 'number') {
        if (b < a) better += 1
        if (b > a) worse += 1
      }
      const detail = (g) => (g.built && g.counts ? CATEGORIES.map((c) => `${c[0]}${g.counts[c]}`).join(' ') : '-')
      lines.push(`  ${job.job} ${JSON.stringify(glyph.char)} ${a} -> ${b}  [${detail(old)}] -> [${detail(glyph)}]${old.fingerprint !== glyph.fingerprint ? ' (outline changed)' : ''}`)
    }
  }
  lines.push(`better ${better}, worse ${worse}, 2-font glyphs with changed outlines ${changedOutlines}`)
  return lines.join('\n')
}

if (isMainThread && process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2))
  const fontsDir = args.fonts ?? process.env.FONTICO_FONTS ?? path.join(os.homedir(), '.cache', 'fontico-fonts')
  const chars = args.chars ?? defaultExportCharacters.slice(1)
  const steps = Number(args.steps ?? 9)
  const ids = typeof args.ids === 'string' ? args.ids.split(',') : null
  const jobs = ids ? [typeof args.name === 'string' ? args.name : 'custom'] : args.jobs ? args.jobs.split(',') : Object.keys(JOBS)
  // Download serially before the workers start.
  if (!ids) for (const job of jobs) for (const id of JOBS[job]) await fontPath(fontsDir, id)
  const started = Date.now()
  const results = await Promise.all(jobs.map((job) => new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { job, fontsDir, chars, steps, matcher: args.matcher ?? null, ids } })
    worker.on('message', resolve)
    worker.on('error', reject)
  })))
  const report = { createdAt: new Date().toISOString(), steps, chars, jobs: results }
  const summary = summarise(report)
  console.log(summary.text)
  console.log(`(${((Date.now() - started) / 1000).toFixed(1)} s)`)
  if (args.out) fs.writeFileSync(args.out, JSON.stringify({ ...report, summary: { total: summary.total, cellsFlagged: summary.cellsFlagged, unbuilt: summary.unbuilt } }))
  if (args.compare) console.log(compare(JSON.parse(fs.readFileSync(args.compare, 'utf8')), report))
} else if (!isMainThread) {
  const { job, fontsDir, chars, steps, matcher, ids } = workerData
  parentPort.postMessage(await runJob(job, fontsDir, chars, steps, matcher ? { matcher } : {}, ids))
}
