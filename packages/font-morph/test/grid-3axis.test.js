import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  blendGlyphMasters,
  blendTextMasters,
  buildGlyphMastersGrid,
  buildTextMastersGrid,
  exportVariableFont,
  exportVariableFontGrid,
  fontVariationAxes,
  instanceFont,
  namedInstances,
  parseFont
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

// Eight fonts at the corners of a cube: index bit 0 = x, bit 1 = y, bit 2 = z.
// x widens the bowl, y raises it, z moves it right: every corner differs.
const cube = Array.from({ length: 8 }, (_, mask) => {
  const x = mask & 1 ? 1 : 0
  const y = mask & 2 ? 1 : 0
  const z = mask & 4 ? 1 : 0
  return fontFor({ D: bowl(100 + 40 * z + 10 * x * y, -600 - 150 * y - 20 * x * z, 0, 260 + 140 * x + 30 * y * z, 420 + 120 * x + 50 * z + 10 * x * y * z) })
})

// The gvar tuples of glyph `index`: one array of peak coordinates per tuple.
function gvarTuples(bytes, index) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let gvar = null
  for (let k = 0; k < view.getUint16(4); k += 1) {
    const record = 12 + k * 16
    const tag = String.fromCharCode(...[0, 1, 2, 3].map((at) => view.getUint8(record + at)))
    if (tag === 'gvar') gvar = view.getUint32(record + 8)
  }
  const axisCount = view.getUint16(gvar + 4)
  const long = view.getUint16(gvar + 14) & 1
  const dataStart = gvar + view.getUint32(gvar + 16)
  const offset = long ? view.getUint32(gvar + 20 + index * 4) : view.getUint16(gvar + 20 + index * 2) * 2
  const at = dataStart + offset
  const count = view.getUint16(at) & 0x0fff
  const tuples = []
  let header = at + 4
  for (let k = 0; k < count; k += 1) {
    const flags = view.getUint16(header + 2)
    assert.ok(flags & 0x8000, 'embedded peak')
    tuples.push(Array.from({ length: axisCount }, (_, axis) => view.getInt16(header + 4 + axis * 2) / 16384))
    header += 4 + axisCount * 2
  }
  return tuples
}

test('three axes: the blend is multilinear over the eight corner masters', () => {
  const masters = buildGlyphMastersGrid(cube, 'D')
  assert.ok(masters)
  assert.equal(masters.advances.length, 8)
  for (let mask = 0; mask < 8; mask += 1) {
    const location = [0, 1, 2].map((axis) => (mask & (1 << axis) ? 1 : 0))
    const blended = blendGlyphMasters(masters, location)
    assert.equal(blended.advance, masters.advances[mask])
    const expected = box(cube[mask].charToGlyph('D').getPath().commands)
    pathBox(blended.d).forEach((value, k) => assert.ok(Math.abs(value - expected[k]) < 1, `corner ${mask}`))
  }
  // The centre is the mean of the corners.
  const middle = blendGlyphMasters(masters, [0.5, 0.5, 0.5])
  assert.ok(Math.abs(middle.advance - masters.advances.reduce((sum, value) => sum + value, 0) / 8) < 1e-9)
  // Along one edge only the two masters of that edge count.
  const edge = blendGlyphMasters(masters, [0.25, 1, 1])
  assert.ok(Math.abs(edge.advance - (0.75 * masters.advances[6] + 0.25 * masters.advances[7])) < 1e-9)
  // Text: the same through blendTextMasters.
  const text = blendTextMasters(buildTextMastersGrid(cube, 'DD'), [0.5, 0.5, 0.5])
  assert.equal(text.glyphs.length, 2)
  assert.ok(Math.abs(text.width - 2 * middle.advance) < 1e-9)
})

test('three axes: the variable font has three axes, tuples for all seven corners, and draws the engine blend', () => {
  const result = exportVariableFontGrid(cube, { characters: 'D' })
  assert.deepEqual(result.skipped, [])
  assert.deepEqual(result.flat, [])
  const font = parse(result.bytes)
  assert.deepEqual(fontVariationAxes(font).map((axis) => [axis.tag, axis.min, axis.default, axis.max]), [
    ['MRPH', 0, 0, 100], ['MRP2', 0, 0, 100], ['MRP3', 0, 0, 100]
  ])
  // Glyph 1 is "D" (glyph 0 is .notdef): one tuple per non-empty axis set.
  const tuples = gvarTuples(result.bytes, 1)
  assert.deepEqual(tuples.map((peak) => peak.join(',')).sort(), [
    '1,0,0', '0,1,0', '1,1,0', '0,0,1', '1,0,1', '0,1,1', '1,1,1'
  ].sort())
  const masters = buildGlyphMastersGrid(cube, 'D')
  for (const location of [[0, 0, 0], [100, 100, 100], [100, 0, 100], [50, 50, 50], [20, 70, 40], [90, 10, 60]]) {
    const glyph = instanceFont(font, { MRPH: location[0], MRP2: location[1], MRP3: location[2] }).charToGlyph('D')
    const expected = blendGlyphMasters(masters, location.map((value) => value / 100))
    assert.ok(Math.abs(glyph.advanceWidth - expected.advance) <= 1, `advance at ${location}: ${glyph.advanceWidth} vs ${expected.advance}`)
    const actual = box(glyph.getPath(0, 0, font.unitsPerEm).commands)
    pathBox(expected.d).forEach((value, k) => assert.ok(Math.abs(value - actual[k]) < 1.6, `outline at ${location}: ${actual} vs ${pathBox(expected.d)}`))
  }
  assert.throws(() => exportVariableFontGrid(cube.slice(0, 5), { characters: 'D' }))
  assert.throws(() => exportVariableFontGrid(cube, { characters: 'D', axes: [{ tag: 'MRPH', name: 'a' }, { tag: 'MRP2', name: 'b' }] }))
})

test('registered axes: ital and wght with their real ranges, named instances, and a weight axis that runs down', () => {
  // x = italic (0 -> 1), y = weight (400 -> 700), z = a second family.
  const axes = [
    { tag: 'ital', name: 'Italic', from: 0, to: 1 },
    { tag: 'wght', name: 'Weight', from: 400, to: 700 },
    { tag: 'MRPH', name: 'Morph', from: 0, to: 100, ends: ['Sans', 'Serif'] }
  ]
  const instances = namedInstances(axes)
  assert.ok(instances.some((instance) => instance.name === 'Sans Bold Italic' && instance.location.join() === '1,700,0'))
  assert.ok(instances.some((instance) => instance.name === 'Serif' && instance.location.join() === '0,400,100'))
  const result = exportVariableFontGrid(cube, { characters: 'D', axes, instances })
  const font = parse(result.bytes)
  assert.deepEqual(fontVariationAxes(font).map((axis) => [axis.tag, axis.min, axis.default, axis.max]), [
    ['ital', 0, 0, 1], ['wght', 400, 400, 700], ['MRPH', 0, 0, 100]
  ])
  assert.equal(font.tables.fvar.instances.length, instances.length)
  assert.ok(font.tables.fvar.instances.some((instance) => instance.name.en === 'Sans Bold Italic'))
  assert.equal(font.tables.os2.usWeightClass, 400)
  const masters = buildGlyphMastersGrid(cube, 'D')
  for (const [ital, wght, morph] of [[1, 700, 0], [0, 550, 50], [0.5, 400, 100]]) {
    const glyph = instanceFont(font, { ital, wght, MRPH: morph }).charToGlyph('D')
    const expected = blendGlyphMasters(masters, [ital, (wght - 400) / 300, morph / 100])
    assert.ok(Math.abs(glyph.advanceWidth - expected.advance) <= 1)
    const actual = box(glyph.getPath(0, 0, 1000).commands)
    pathBox(expected.d).forEach((value, k) => assert.ok(Math.abs(value - actual[k]) < 1.6, `at ${ital},${wght},${morph}`))
  }

  // Two fonts, the first one bold: wght runs 700 (default) down to 400.
  const bold = fontFor({ D: bowl(100, -700, 0, 400, 650) })
  const regular = fontFor({ D: bowl(100, -700, 0, 260, 420) })
  const down = parse(exportVariableFont(bold, regular, { characters: 'D', axis: { tag: 'wght', name: 'Weight', from: 700, to: 400 } }).bytes)
  assert.deepEqual(fontVariationAxes(down).map((axis) => [axis.tag, axis.min, axis.default, axis.max]), [['wght', 400, 700, 700]])
  assert.equal(down.tables.os2.usWeightClass, 700)
  assert.equal(instanceFont(down, { wght: 700 }).charToGlyph('D').advanceWidth, 650)
  assert.equal(instanceFont(down, { wght: 400 }).charToGlyph('D').advanceWidth, 420)
  assert.equal(instanceFont(down, { wght: 550 }).charToGlyph('D').advanceWidth, 535)
})
