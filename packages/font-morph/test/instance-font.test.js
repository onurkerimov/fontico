import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  blendGlyphMasters,
  buildGlyphMasters,
  buildGlyphMastersGrid,
  canInstanceFont,
  exportVariableFont,
  exportVariableFontGrid,
  fontVariationAxes,
  instanceFont,
  parseFont,
  triangleWeights
} from '../src/index.js'

const KAPPA = 0.5522847498

function fontFor(glyphs) {
  return {
    unitsPerEm: 1000,
    ascender: 800,
    descender: -200,
    charToGlyph: (char) => ({
      index: glyphs[char] ? 1 : 0,
      advanceWidth: glyphs[char]?.advance ?? 500,
      getPath: () => ({ commands: glyphs[char]?.commands ?? [] })
    }),
    getKerningValue: () => 0
  }
}

function bowl(left, top, bottom, reach, advance) {
  const middle = (top + bottom) / 2
  const ry = (bottom - top) / 2
  return {
    advance,
    commands: [
      { type: 'M', x: left, y: bottom }, { type: 'L', x: left, y: top },
      { type: 'C', x1: left + reach * KAPPA, y1: top, x2: left + reach, y2: middle - ry * KAPPA, x: left + reach, y: middle },
      { type: 'C', x1: left + reach, y1: middle + ry * KAPPA, x2: left + reach * KAPPA, y2: bottom, x: left, y: bottom },
      { type: 'Z' }
    ]
  }
}

const box = (commands) => {
  const xs = commands.filter((command) => command.x !== undefined).map((command) => command.x)
  const ys = commands.filter((command) => command.y !== undefined).map((command) => command.y)
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}
const pathBox = (d) => {
  const values = d.match(/-?\d+(?:\.\d+)?/g).map(Number)
  const xs = values.filter((_, index) => index % 2 === 0)
  const ys = values.filter((_, index) => index % 2 === 1)
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}
const parse = (bytes) => parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))

test('a variable font pinned on its axis draws the blend of its masters', () => {
  // A variable font made by this package is the source: its outlines at any
  // axis value are known exactly.
  const a = fontFor({ D: bowl(100, -700, 0, 260, 420) })
  const b = fontFor({ D: bowl(160, -750, 0, 400, 650) })
  const { bytes } = exportVariableFont(a, b, { characters: 'D', axis: { tag: 'wght', name: 'Weight' } })
  const font = parse(bytes)
  assert.ok(canInstanceFont(font))
  assert.deepEqual(fontVariationAxes(font).map((axis) => [axis.tag, axis.min, axis.default, axis.max]), [['wght', 0, 0, 100]])
  const masters = buildGlyphMasters(a, b, 'D')
  for (const amount of [0, 25, 50, 100]) {
    const instance = instanceFont(font, { wght: amount })
    const glyph = instance.charToGlyph('D')
    const expected = blendGlyphMasters(masters, [amount / 100])
    assert.ok(Math.abs(glyph.advanceWidth - expected.advance) <= 1, `advance at ${amount}: ${glyph.advanceWidth} vs ${expected.advance}`)
    const actual = box(glyph.getPath(0, 0, font.unitsPerEm).commands)
    pathBox(expected.d).forEach((value, index) => assert.ok(Math.abs(value - actual[index]) < 1.6, `outline at ${amount}: ${actual}`))
  }
  // Values beyond the axis are clamped; the source font is left as it was.
  assert.equal(instanceFont(font, { wght: 500 }).charToGlyph('D').advanceWidth, 650)
  assert.equal(font.charToGlyph('D').advanceWidth, 420)
  // getPath places the outline like opentype.js does.
  const moved = box(instanceFont(font, { wght: 100 }).charToGlyph('D').getPath(50, 20, 500).commands)
  const plain = box(instanceFont(font, { wght: 100 }).charToGlyph('D').getPath(0, 0, 1000).commands)
  plain.forEach((value, index) => assert.ok(Math.abs(value / 2 + (index % 2 ? 20 : 50) - moved[index]) < 1e-9))
})

test('two axes: a corner needs the deltas of both axes and of the corner tuple', () => {
  const fonts = [
    fontFor({ D: bowl(100, -700, 0, 260, 420) }),
    fontFor({ D: bowl(80, -750, 0, 400, 560) }),
    fontFor({ D: bowl(120, -600, 0, 300, 450) }),
    fontFor({ D: bowl(60, -760, 0, 520, 640) })
  ]
  const font = parse(exportVariableFontGrid(fonts, { characters: 'D' }).bytes)
  const corners = [[0, 0], [100, 0], [0, 100], [100, 100]]
  corners.forEach(([x, y], index) => {
    const glyph = instanceFont(font, { MRPH: x, MRP2: y }).charToGlyph('D')
    assert.equal(glyph.advanceWidth, [420, 560, 450, 640][index])
    const expected = box(fonts[index].charToGlyph('D').getPath().commands)
    box(glyph.getPath(0, 0, 1000).commands).forEach((value, k) => assert.ok(Math.abs(value - expected[k]) < 1.6))
  })
  const middle = instanceFont(font, { MRPH: 50, MRP2: 50 }).charToGlyph('D')
  assert.ok(Math.abs(middle.advanceWidth - (420 + 560 + 450 + 640) / 4) <= 1)
})

test('three fonts: the variable font draws the barycentric blend of its masters', () => {
  const fonts = [
    fontFor({ D: bowl(100, -700, 0, 260, 420) }),
    fontFor({ D: bowl(80, -750, 0, 400, 560) }),
    fontFor({ D: bowl(120, -600, 0, 300, 450) })
  ]
  const result = exportVariableFontGrid(fonts, { characters: 'D' })
  assert.equal(result.glyphCount, 2)
  assert.deepEqual(result.skipped, [])
  const font = parse(result.bytes)
  assert.deepEqual(fontVariationAxes(font).map((axis) => axis.tag), ['MRPH', 'MRP2'])
  const masters = buildGlyphMastersGrid(fonts, 'D')
  for (const [x, y] of [[0, 0], [100, 0], [0, 100], [50, 50], [20, 30], [33, 33]]) {
    const glyph = instanceFont(font, { MRPH: x, MRP2: y }).charToGlyph('D')
    const expected = blendGlyphMasters(masters, { weights: triangleWeights(x / 100, y / 100) })
    assert.ok(Math.abs(glyph.advanceWidth - expected.advance) <= 1, `advance at ${x},${y}: ${glyph.advanceWidth} vs ${expected.advance}`)
    const actual = box(glyph.getPath(0, 0, font.unitsPerEm).commands)
    pathBox(expected.d).forEach((value, k) => assert.ok(Math.abs(value - actual[k]) < 1.6, `outline at ${x},${y}: ${actual}`))
  }
})

test('a static font, or one not read by parseFont, is returned unchanged', () => {
  const plain = fontFor({ D: bowl(100, -700, 0, 260, 420) })
  assert.equal(instanceFont(plain, { wght: 700 }), plain)
  assert.equal(canInstanceFont(plain), false)
  assert.deepEqual(fontVariationAxes(plain), [])
})
