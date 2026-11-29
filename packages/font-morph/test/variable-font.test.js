import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildGlyphMasters, exportVariableFont } from '../src/index.js'
import { buildVariableFont, compatibleQuadratics } from '../src/variable-font.js'

const KAPPA = 0.5522847498

function fontFor(glyphs, unitsPerEm = 1000) {
  return {
    unitsPerEm,
    ascender: 800,
    descender: -200,
    charToGlyph: (char) => {
      const commands = glyphs[char]
      return {
        index: commands ? 1 : 0,
        advanceWidth: commands?.advance ?? 500,
        getPath: () => ({ commands: commands?.commands ?? [] })
      }
    },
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

function readTables(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tables = {}
  for (let index = 0; index < view.getUint16(4); index += 1) {
    const record = 12 + index * 16
    const tag = String.fromCharCode(...bytes.subarray(record, record + 4))
    tables[tag] = { offset: view.getUint32(record + 8), length: view.getUint32(record + 12) }
  }
  return { view, tables }
}

test('cubics of all masters become quadratics with one shared structure', () => {
  const curve = [0, 0, 0, 55, 45, 100, 100, 100]
  const bigger = [0, 0, 0, 220, 180, 400, 400, 400]
  const line = [0, 0, 10, 0, 20, 0, 30, 0]
  const [a, b] = compatibleQuadratics([curve, bigger])
  assert.equal(a.length, b.length)
  assert.deepEqual(a.map((point) => point.on), b.map((point) => point.on))
  assert.ok(a.length >= 4, 'the larger master sets the number of segments')
  assert.deepEqual(a[a.length - 1], { x: 100, y: 100, on: true })
  // The quadratic stays within the tolerance of the cubic.
  const cubicAt = (c, t) => ((1 - t) ** 3) * c[0] + 3 * ((1 - t) ** 2) * t * c[2] + 3 * (1 - t) * t * t * c[4] + (t ** 3) * c[6]
  const segments = a.length / 2
  const start = { x: 0 }
  const first = { p0: start.x, c: a[0].x, p1: a[1].x }
  const quadMid = 0.25 * first.p0 + 0.5 * first.c + 0.25 * first.p1
  assert.ok(Math.abs(quadMid - cubicAt(curve, 0.5 / segments)) < 0.7)
  // Straight in every master: one on-curve point. Straight in only one: still curves in both.
  assert.deepEqual(compatibleQuadratics([line, line]), [[{ x: 30, y: 0, on: true }], [{ x: 30, y: 0, on: true }]])
  assert.equal(compatibleQuadratics([line, curve])[0][0].on, false)
})

test('buildGlyphMasters gives both fonts the same contours and pieces', () => {
  const a = fontFor({ D: bowl(100, -700, 0, 260, 420), ' ': { advance: 250, commands: [] } })
  const b = fontFor({ D: bowl(160, -1500, 0, 800, 1300), ' ': { advance: 600, commands: [] } }, 2000)
  const masters = buildGlyphMasters(a, b, 'D')
  assert.deepEqual(masters.advances, [420, 650], 'advances are scaled to one em size')
  assert.equal(masters.contours.length, 1)
  const [from, to] = masters.contours[0].masters
  assert.equal(from.length, to.length)
  assert.ok(from.length >= 3)
  assert.deepEqual(buildGlyphMasters(a, b, ' '), { advances: [250, 300], contours: [] })
  assert.equal(buildGlyphMasters(a, b, 'x'), null, 'a character either font lacks is left out')
})

test('exportVariableFont writes a TrueType variable font', () => {
  const a = fontFor({ D: bowl(100, -700, 0, 260, 420), ' ': { advance: 250, commands: [] } })
  const b = fontFor({ D: bowl(160, -1500, 0, 800, 1300), ' ': { advance: 600, commands: [] } }, 2000)
  const { bytes, glyphCount, skipped } = exportVariableFont(a, b, { characters: 'D x', familyName: 'Test Morph' })
  assert.equal(glyphCount, 3)
  assert.deepEqual(skipped, ['x'])
  const { view, tables } = readTables(bytes)
  assert.equal(view.getUint32(0), 0x00010000)
  for (const tag of ['HVAR', 'OS/2', 'STAT', 'cmap', 'fvar', 'glyf', 'gvar', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post']) {
    assert.ok(tables[tag], `${tag} table`)
    assert.equal(tables[tag].offset % 4, 0)
  }
  // Whole-file checksum.
  let sum = 0
  for (let offset = 0; offset < bytes.length; offset += 4) sum = (sum + view.getUint32(offset)) >>> 0
  assert.equal(sum, 0xb1b0afba)
  // One axis, 0..100, default 0.
  const fvar = tables.fvar.offset
  assert.equal(view.getUint16(fvar + 8), 1)
  assert.equal(String.fromCharCode(...bytes.subarray(fvar + 16, fvar + 20)), 'MRPH')
  assert.deepEqual([view.getInt32(fvar + 20), view.getInt32(fvar + 24), view.getInt32(fvar + 28)], [0, 0, 100 * 65536])
  // Three glyphs (.notdef, D, space); D has an outline and variation data.
  assert.equal(view.getUint16(tables.maxp.offset + 4), 3)
  const loca = [0, 1, 2, 3].map((index) => view.getUint32(tables.loca.offset + index * 4))
  assert.equal(loca[1] - loca[0], 0, '.notdef is empty')
  assert.ok(loca[2] - loca[1] > 20)
  assert.equal(view.getInt16(tables.glyf.offset + loca[1]), 1, 'one contour')
  const gvar = tables.gvar.offset
  const variation = [0, 1, 2, 3].map((index) => view.getUint32(gvar + 20 + index * 4))
  assert.ok(variation[2] - variation[1] > 8, 'D carries deltas')
  // Default advance is the first font's; HVAR holds the difference to the second.
  assert.equal(view.getUint16(tables.hmtx.offset + 4), 420)
  const store = tables.HVAR.offset + 20
  const dataOffset = store + view.getUint32(store + 8)
  assert.equal(view.getUint16(dataOffset), 3)
  assert.equal(view.getInt16(dataOffset + 6 + 2 + 2), 650 - 420)
})

test('two axes: four corner masters are stored as three delta sets', () => {
  const square = (x, y, size) => [[x, y, x, y, x + size, y, x + size, y], [x + size, y, x + size, y, x + size, y + size, x + size, y + size],
    [x + size, y + size, x + size, y + size, x, y + size, x, y + size], [x, y + size, x, y + size, x, y, x, y]]
  const bytes = buildVariableFont({
    axes: [{ tag: 'MRPH', name: 'Morph' }, { tag: 'BOLD', name: 'Bold' }],
    glyphs: [{
      unicode: 65,
      advances: [500, 600, 520, 700],
      contours: [{ masters: [square(0, -100, 100), square(0, -200, 200), square(10, -100, 100), square(30, -400, 400)] }]
    }]
  })
  const { view, tables } = readTables(bytes)
  assert.equal(view.getUint16(tables.fvar.offset + 8), 2)
  const gvar = tables.gvar.offset
  assert.equal(view.getUint16(gvar + 4), 2, 'gvar axis count')
  const data = gvar + view.getUint32(gvar + 16) + view.getUint32(gvar + 20 + 4)
  assert.equal(view.getUint16(data) & 0x0fff, 3, 'a tuple per axis and one for the corner')
  // Advance at the far corner is not the sum of the two axis moves: 700 - 600 - 520 + 500.
  const store = tables.HVAR.offset + 20
  const item = store + view.getUint32(store + 8)
  const deltas = [0, 1, 2].map((index) => view.getInt16(item + 6 + 6 + 6 + index * 2))
  assert.deepEqual(deltas, [100, 20, 80])
})
