#!/usr/bin/env node
// Dumps the masters the detector's jobs build (every glyph of every job, at
// full precision) and prints a SHA-256 per job and of everything, so two
// versions of the engine can be checked for byte-identical output.
//
//   node scripts/dump-outlines.mjs [--fonts DIR] [--jobs grid1,pair1] [--matcher deep] [--out dump.json]

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { parseFont, buildGlyphMasters, buildGlyphMastersGrid, defaultExportCharacters } from '../src/index.js'
import { JOBS } from './detect-artifacts.mjs'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) args[argv[i].slice(2)] = argv[i + 1]
const fontsDir = args.fonts ?? process.env.FONTICO_FONTS ?? path.join(os.homedir(), '.cache', 'fontico-fonts')
const jobs = args.jobs ? args.jobs.split(',') : Object.keys(JOBS)
const options = args.matcher ? { matcher: args.matcher } : {}
const chars = defaultExportCharacters.slice(1)
const load = (id) => {
  const bytes = fs.readFileSync(path.join(fontsDir, `${id}.ttf`))
  return parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}
const all = crypto.createHash('sha256')
const dump = {}
for (const job of jobs) {
  const fonts = JOBS[job].map(load)
  const hash = crypto.createHash('sha256')
  dump[job] = {}
  for (const char of chars) {
    let masters
    try {
      masters = fonts.length === 4 ? buildGlyphMastersGrid(fonts, char, options) : buildGlyphMasters(fonts[0], fonts[1], char, options)
    } catch (error) {
      masters = { error: String(error) }
    }
    const text = JSON.stringify(masters)
    hash.update(char).update(text ?? 'null')
    all.update(char).update(text ?? 'null')
    dump[job][char] = masters
  }
  console.log(job, hash.digest('hex'))
}
console.log('all', all.digest('hex'))
if (args.out) fs.writeFileSync(args.out, JSON.stringify(dump))
