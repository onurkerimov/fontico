#!/usr/bin/env node
// Dumps what the engine builds for a fixed list of font sets, to prove that a
// change of the engine leaves its output alone, and times the builds.
//
//   node scripts/dump-masters.mjs --out DIR [--fonts DIR] [--src ../src]
//                                 [--sets grid1,pair1] [--chars 'abc']
//
// Per set it writes DIR/<set>.json: for every character the compatible masters
// (advances and the cubic pieces of every contour, every number as JavaScript
// prints it) and the blend at several points of the design space, then a few
// characters again with the skeleton alignment options on. The two-font
// sets also dump buildTextInterpolator on a few words, and every set the
// hash of its exported variable font. Two dumps of the same
// engine are byte-identical; compare with `cmp` or `shasum`.
// DIR/timings.json has the build time of each set.
//
// --src points at another copy of the engine (a checkout of an older commit).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) args[argv[i].slice(2)] = argv[i + 1]
const fontsDir = args.fonts ?? process.env.FONTICO_FONTS ?? path.join(os.homedir(), '.cache', 'fontico-fonts')
const src = path.resolve(args.src ?? path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'src'))
const out = args.out ?? '.'
fs.mkdirSync(out, { recursive: true })
const engine = await import(pathToFileURL(path.join(src, 'index.js')).href)

export const SETS = {
  grid1: ['inter', 'playfair-display', 'roboto', 'merriweather'],
  grid2: ['poppins', 'libre-baskerville', 'oswald', 'noto-serif'],
  tri1: ['inter', 'playfair-display', 'roboto'],
  pair1: ['inter', 'playfair-display'],
  pair2: ['roboto', 'merriweather']
}
const ALIGN_METHODS = ['closest', 'landmarks']
const ALIGN_CHARS = 'aegRQ&4$fy'
const WORDS = ['Hamburgefonstiv', 'Inter\nPlayfair', 'Quick & 49$']
const locations = {
  2: [[0], [0.25], [0.5], [0.75], [1]],
  3: [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1 / 3, 1 / 3, 1 / 3], [0.5, 0.25, 0.25]].map((weights) => ({ weights })),
  4: [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5], [0.25, 0.75]]
}

const loaded = new Map()
function font(id) {
  if (!loaded.has(id)) {
    const bytes = fs.readFileSync(path.join(fontsDir, `${id}.ttf`))
    loaded.set(id, engine.parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)))
  }
  return loaded.get(id)
}

const characters = [...(args.chars ?? engine.defaultExportCharacters)]
const timings = {}
const wanted = args.sets ? args.sets.split(',') : Object.keys(SETS)
for (const name of wanted) {
  const fonts = SETS[name].map(font)
  // Every set is timed cold: nothing remembered from the set before.
  if (args.warm !== 'yes') engine.clearGlyphCache?.()
  // Parsing is not part of the build time.
  for (const item of fonts) item.charToGlyph('a').getPath(0, 0, 1000)
  const dump = { set: name, fonts: SETS[name], glyphs: {}, aligned: {}, words: {} }
  const build = (char, options = {}) => {
    if (fonts.length === 2) return engine.buildGlyphMasters(fonts[0], fonts[1], char, options)
    let masters = engine.buildGlyphMastersGrid(fonts, char, options)
    let flat = false
    if (!masters) {
      // What buildTextMastersGrid and the export fall back to.
      const pair = engine.buildGlyphMasters(fonts[0], fonts[1], char, options)
      masters = pair ? { advances: fonts.map((_, index) => pair.advances[index & 1]), contours: pair.contours.map((contour) => ({ masters: fonts.map((_, index) => contour.masters[index & 1]) })) } : null
      flat = Boolean(pair)
    }
    return masters ? { ...masters, flat } : null
  }
  const started = performance.now()
  const built = characters.map((char) => build(char))
  timings[name] = { glyphs: characters.length, buildMs: Math.round(performance.now() - started) }
  // The skeleton alignment options of the app, on a few characters.
  for (const method of ALIGN_METHODS) {
    const align = { xOffset: true, yOffset: true, xScale: true, yScale: true, method }
    dump.aligned[method] = Object.fromEntries([...ALIGN_CHARS].map((char) => {
      const masters = build(char, { align })
      return [char, masters && { flat: masters.flat ?? false, advances: masters.advances, contours: masters.contours.map((contour) => contour.masters) }]
    }))
  }
  characters.forEach((char, index) => {
    const masters = built[index]
    dump.glyphs[char] = masters && {
      flat: masters.flat ?? false,
      advances: masters.advances,
      contours: masters.contours.map((contour) => contour.masters),
      blends: locations[fonts.length].map((location) => engine.blendGlyphMasters(masters, location))
    }
  })
  if (fonts.length === 2) {
    const startedWords = performance.now()
    for (const word of WORDS) {
      const interpolator = engine.buildTextInterpolator(engine.textPath(fonts[0], word), engine.textPath(fonts[1], word))
      dump.words[word] = [0, 25, 50, 75, 100].map((amount) => interpolator.interpolate(amount))
    }
    timings[name].wordsMs = Math.round(performance.now() - startedWords)
  }
  // The variable font of the set, as the app exports it.
  if (args.export !== 'no') {
    engine.clearGlyphCache?.()
    const startedExport = performance.now()
    // The font file carries the time it was made; hold the clock still.
    const now = Date.now
    Date.now = () => 1700000000000
    const exported = fonts.length === 2
      ? engine.exportVariableFont(fonts[0], fonts[1], { characters: characters.join('') })
      : engine.exportVariableFontGrid(fonts, { characters: characters.join('') })
    Date.now = now
    timings[name].exportMs = Math.round(performance.now() - startedExport)
    dump.export = {
      bytes: exported.bytes.length,
      sha256: createHash('sha256').update(exported.bytes).digest('hex'),
      glyphCount: exported.glyphCount,
      skipped: exported.skipped,
      flat: exported.flat ?? []
    }
  }
  const text = JSON.stringify(dump)
  fs.writeFileSync(path.join(out, `${name}.json`), text)
  timings[name].sha256 = createHash('sha256').update(text).digest('hex')
  console.log(name, JSON.stringify(timings[name]))
}
fs.writeFileSync(path.join(out, 'timings.json'), JSON.stringify(timings, null, 2))
