#!/usr/bin/env node
// How far a morph between two styles of one variable font strays from the
// font's own instance half way: for every character, the area where the
// engine's blend at t and the real instance differ, as a share of the
// instance's ink.
//
//   node scripts/instance-fidelity.mjs --a inter:400 --b inter:800 --mid inter:600
//                                      [--t 0.5] [--chars 'abc'] [--fonts DIR] [--src DIR]
//
// Fonts are specs as in font-spec.mjs. With a linear design space (no
// intermediate masters or avar bends between the two) a point-for-point
// blend draws the instance exactly; a skeleton matching does not.

import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { blendPieces, flatten, frameFor, inkMask, piecesFromCommands, rasterWinding } from './artifact-metrics.js'
import { loadFontSpec } from './font-spec.mjs'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) args[argv[i].slice(2)] = argv[i + 1]
const fontsDir = args.fonts ?? process.env.FONTICO_FONTS ?? path.join(os.homedir(), '.cache', 'fontico-fonts')
const src = path.resolve(args.src ?? path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'src'))
const engine = await import(pathToFileURL(path.join(src, 'index.js')).href)
const load = (spec) => loadFontSpec(fontsDir, spec, engine)
const [a, b, mid] = [args.a, args.b, args.mid].map(load)
const t = Number(args.t ?? 0.5)
const chars = args.chars ?? engine.defaultExportCharacters.slice(1)

let sum = 0
let count = 0
const rows = []
for (const char of chars) {
  const masters = engine.buildGlyphMasters(a, b, char)
  if (!masters || !masters.contours.length) continue
  const blend = blendPieces(masters, [1 - t, t])
  const truth = piecesFromCommands(mid.charToGlyph(char).getPath(0, 0, 1000).commands)
  const frame = frameFor([blend, truth], 2)
  const inkA = inkMask(rasterWinding(flatten(blend), frame))
  const inkB = inkMask(rasterWinding(flatten(truth), frame))
  let differ = 0
  let ink = 0
  for (let i = 0; i < inkA.length; i += 1) {
    if (inkA[i] !== inkB[i]) differ += 1
    if (inkB[i]) ink += 1
  }
  const share = ink ? differ / ink : 0
  sum += share
  count += 1
  rows.push({ char, share })
}
rows.sort((x, y) => y.share - x.share)
console.log(`${args.a} -> ${args.b} at ${t} vs ${args.mid}: mean ${(100 * sum / count).toFixed(2)}% of the ink differs over ${count} glyphs`)
console.log('worst:', rows.slice(0, 10).map((row) => `${row.char} ${(100 * row.share).toFixed(1)}%`).join('  '))
