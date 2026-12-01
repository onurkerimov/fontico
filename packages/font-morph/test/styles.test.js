import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  familyStyles,
  formatSlotValue,
  formatStyle,
  hasStyle,
  nearestWeight,
  parseSlotValue,
  parseStyle,
  resolveStyle,
  slantFont,
  styledFont,
  styleWeight,
  syntheticSlant
} from '../src/index.js'

// Entries as scripts/build-google-fonts-styles.mjs writes them.
const inter = { v: ['Inter[opsz,wght].ttf', 'Inter-Italic[opsz,wght].ttf'], a: { wght: [100, 900] }, w: [100, 200, 300, 400, 500, 600, 700, 800, 900], i: [100, 200, 300, 400, 500, 600, 700, 800, 900] }
const spaceMono = { w: [400, 700], i: [400, 700], s: { 400: 'SpaceMono-Regular.ttf', 700: 'SpaceMono-Bold.ttf', '400i': 'SpaceMono-Italic.ttf', '700i': 'SpaceMono-BoldItalic.ttf' } }
const recursive = { v: ['Recursive[CASL,CRSV,MONO,slnt,wght].ttf'], a: { wght: [300, 1000], slnt: [-15, 0] }, w: [300, 400, 500, 600, 700, 800, 900, 1000], i: [300, 400, 500, 600, 700, 800, 900, 1000] }
const oswald = { v: ['Oswald[wght].ttf'], a: { wght: [200, 700] }, w: [200, 300, 400, 500, 600, 700] }
const lobsterLike = { w: [300, 400], s: { 300: 'Thing-Light.ttf', 400: 'Thing-Regular.ttf' }, l: 'apache' }

test('styles and slot values round-trip, and bare ids stay the default style', () => {
  assert.deepEqual(parseStyle(''), { weight: null, italic: null })
  assert.deepEqual(parseStyle('700'), { weight: 700, italic: null })
  assert.deepEqual(parseStyle('700i'), { weight: 700, italic: 'italic' })
  assert.deepEqual(parseStyle('i'), { weight: null, italic: 'italic' })
  assert.deepEqual(parseStyle('300o'), { weight: 300, italic: 'slant' })
  assert.equal(parseStyle('bold'), null)
  for (const text of ['', '700', '700i', 'i', '300o']) assert.equal(formatStyle(parseStyle(text)), text)
  assert.deepEqual(parseSlotValue('inter'), { family: 'inter', style: { weight: null, italic: null } })
  assert.deepEqual(parseSlotValue('inter:700i'), { family: 'inter', style: { weight: 700, italic: 'italic' } })
  assert.equal(parseSlotValue('inter:heavy'), null)
  assert.equal(parseSlotValue(''), null)
  assert.equal(formatSlotValue({ family: 'inter', style: { weight: null, italic: null } }), 'inter')
  assert.equal(formatSlotValue({ family: 'roboto', style: { weight: 900, italic: 'italic' } }), 'roboto:900i')
})

test('what a family offers', () => {
  assert.deepEqual(familyStyles(inter).italicKind, 'file')
  assert.deepEqual(familyStyles(recursive).italicKind, 'axis')
  assert.equal(familyStyles(oswald).italicKind, null)
  assert.equal(familyStyles(undefined).italicKind, null)
  assert.equal(familyStyles(lobsterLike).defaultWeight, 400)
  assert.equal(familyStyles({ w: [300, 700] }).defaultWeight, 300)
  assert.equal(styleWeight(inter, parseStyle('i')), 400)
  assert.equal(styleWeight(inter, parseStyle('800i')), 800)
  assert.equal(nearestWeight([400, 700], 600), 700)
  assert.equal(nearestWeight([], 600), null)
})

test('a weight of a variable family is an instance of its variable file', () => {
  assert.deepEqual(resolveStyle(inter, parseStyle('700'), 'x.ttf'), { fileName: 'Inter[opsz,wght].ttf', license: null, location: { wght: 700 }, slant: 0 })
  // The default style is the file as it is.
  assert.deepEqual(resolveStyle(inter, parseStyle(''), 'x.ttf'), { fileName: 'Inter[opsz,wght].ttf', license: null, location: null, slant: 0 })
  // Outside the wght range: not offered.
  assert.equal(resolveStyle(oswald, parseStyle('900'), 'x.ttf'), null)
  assert.equal(resolveStyle(oswald, parseStyle('100'), 'x.ttf'), null)
})

test('italic: an italic file, a static italic, or the ital / slnt axis', () => {
  assert.deepEqual(resolveStyle(inter, parseStyle('700i'), 'x.ttf'), { fileName: 'Inter-Italic[opsz,wght].ttf', license: null, location: { wght: 700 }, slant: 0 })
  assert.deepEqual(resolveStyle(inter, parseStyle('i'), 'x.ttf'), { fileName: 'Inter-Italic[opsz,wght].ttf', license: null, location: null, slant: 0 })
  assert.deepEqual(resolveStyle(spaceMono, parseStyle('700i'), 'x.ttf'), { fileName: 'SpaceMono-BoldItalic.ttf', license: null, location: null, slant: 0 })
  assert.deepEqual(resolveStyle(spaceMono, parseStyle('i'), 'x.ttf'), { fileName: 'SpaceMono-Italic.ttf', license: null, location: null, slant: 0 })
  assert.deepEqual(resolveStyle(recursive, parseStyle('600i'), 'x.ttf'), { fileName: 'Recursive[CASL,CRSV,MONO,slnt,wght].ttf', license: null, location: { slnt: -15, wght: 600 }, slant: 0 })
  const italAxis = { v: ['Thing[ital,wght].ttf'], a: { wght: [100, 900], ital: [0, 1] }, w: [400, 700], i: [400, 700] }
  assert.deepEqual(resolveStyle(italAxis, parseStyle('i'), 'x.ttf').location, { ital: 1 })
  // No italic: not offered, so nothing fakes one...
  assert.equal(resolveStyle(oswald, parseStyle('i'), 'x.ttf'), null)
  assert.equal(hasStyle(oswald, parseStyle('i')), false)
  assert.equal(resolveStyle(undefined, parseStyle('i'), 'x.ttf'), null)
  // ...unless the synthetic slant is asked for.
  assert.deepEqual(resolveStyle(oswald, parseStyle('500o'), 'x.ttf'), { fileName: 'Oswald[wght].ttf', license: null, location: { wght: 500 }, slant: syntheticSlant })
  assert.deepEqual(resolveStyle(undefined, parseStyle('o'), 'Plain-Regular.ttf'), { fileName: 'Plain-Regular.ttf', license: null, location: null, slant: syntheticSlant })
})

test('a weight of a static family is its own file; a family with one file has its default only', () => {
  assert.deepEqual(resolveStyle(spaceMono, parseStyle('700'), 'SpaceMono-Regular.ttf').fileName, 'SpaceMono-Bold.ttf')
  assert.equal(resolveStyle(spaceMono, parseStyle('500'), 'SpaceMono-Regular.ttf'), null)
  assert.deepEqual(resolveStyle(lobsterLike, parseStyle('300'), 'Thing-Regular.ttf'), { fileName: 'Thing-Light.ttf', license: 'apache', location: null, slant: 0 })
  assert.deepEqual(resolveStyle(undefined, parseStyle(''), 'Abel-Regular.ttf').fileName, 'Abel-Regular.ttf')
  assert.deepEqual(resolveStyle(undefined, parseStyle('400'), 'Abel-Regular.ttf').fileName, 'Abel-Regular.ttf')
  assert.equal(resolveStyle(undefined, parseStyle('700'), 'Abel-Regular.ttf'), null)
})

test('the synthetic slant shears outlines about the baseline and keeps advances', () => {
  const square = {
    unitsPerEm: 1000,
    ascender: 800,
    descender: -200,
    charToGlyph: () => ({
      index: 1,
      advanceWidth: 600,
      getPath: (x = 0, y = 0) => ({ commands: [
        { type: 'M', x: x + 100, y }, { type: 'L', x: x + 100, y: y - 700 },
        { type: 'C', x1: x + 200, y1: y - 700, x2: x + 300, y2: y - 700, x: x + 400, y: y - 700 }, { type: 'Z' }
      ] })
    }),
    getKerningValue: () => 0
  }
  const font = slantFont(square, 10)
  const glyph = font.charToGlyph('H')
  assert.equal(glyph.advanceWidth, 600)
  const [base, top, curve] = glyph.getPath(50, 900, 1000).commands
  const k = Math.tan((10 * Math.PI) / 180)
  assert.equal(base.x, 150)
  assert.ok(Math.abs(top.x - (150 + 700 * k)) < 1e-9)
  assert.ok(Math.abs(curve.x1 - (250 + 700 * k)) < 1e-9)
  assert.equal(font.slantOf, square)
  // styledFont: no location and no slant is the font itself.
  assert.equal(styledFont(square, { location: null, slant: 0 }), square)
  assert.equal(styledFont(square, { location: null, slant: 12 }).slant, 12)
})
