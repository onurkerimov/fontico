import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blendGlyphMasters, buildGlyphMasters, buildGlyphMastersGrid, buildTextMastersGrid, blendTextMasters, exportVariableFont, exportVariableFontGrid, triangleWeights } from '../src/index.js'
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

function polygon(points, advance) {
  return {
    advance,
    commands: [...points.map(([x, y], index) => ({ type: index ? 'L' : 'M', x, y })), { type: 'Z' }]
  }
}

function pathBox(d) {
  const values = d.match(/-?\d+(?:\.\d+)?/g).map(Number)
  const xs = values.filter((_, index) => index % 2 === 0)
  const ys = values.filter((_, index) => index % 2 === 1)
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

test('four masters share one structure although their pairings cut the reference differently', () => {
  // The reference is a smooth bowl. One master is a bowl too (few, shared
  // nodes), the others are polygons whose corners fall at other places, so
  // each pairing cuts the reference outline at its own set of points.
  const fonts = [
    fontFor({ D: bowl(100, -700, 0, 260, 420) }),
    fontFor({ D: bowl(80, -750, 0, 400, 560) }),
    fontFor({ D: polygon([[100, 0], [100, -700], [300, -620], [380, -350], [300, -80]], 450) }),
    fontFor({ D: polygon([[60, 0], [60, -760], [420, -760], [520, -500], [520, -200], [420, 0]], 640) })
  ]
  const pairCuts = fonts.slice(1).map((font) => buildGlyphMasters(fonts[0], font, 'D').contours[0].masters[0].length)
  const grid = buildGlyphMastersGrid(fonts, 'D')
  assert.ok(grid, 'the pairings merge')
  assert.equal(grid.contours.length, 1)
  const counts = grid.contours[0].masters.map((pieces) => pieces.length)
  assert.equal(new Set(counts).size, 1, `piece counts ${counts}`)
  assert.ok(counts[0] > Math.max(...pairCuts), 'the merged structure has the cuts of every pairing')

  // Every corner of the design space is that font, drawn exactly.
  const corners = [[0, 0], [1, 0], [0, 1], [1, 1]]
  corners.forEach((location, index) => {
    const own = buildGlyphMasters(fonts[index], fonts[index], 'D')
    const expected = pathBox(blendGlyphMasters(own, [0]).d)
    const actual = pathBox(blendGlyphMasters(grid, location).d)
    expected.forEach((value, k) => assert.ok(Math.abs(value - actual[k]) < 0.6, `corner ${location}: ${actual} vs ${expected}`))
    assert.ok(Math.abs(blendGlyphMasters(grid, location).advance - grid.advances[index]) < 1e-9)
  })
  // Each master's pieces join up into a closed outline.
  for (const pieces of grid.contours[0].masters) {
    pieces.forEach((piece, index) => {
      const previous = pieces[(index - 1 + pieces.length) % pieces.length]
      assert.ok(Math.hypot(piece[0] - previous[6], piece[1] - previous[7]) < 0.5)
    })
  }
  // Inside the space the blend is multilinear.
  const middle = blendGlyphMasters(grid, [0.5, 0.5])
  assert.ok(Math.abs(middle.advance - (420 + 560 + 450 + 640) / 4) < 1e-9)
  assert.ok(Math.abs(blendGlyphMasters(grid, [0.25, 0.75]).advance - (0.1875 * 420 + 0.0625 * 560 + 0.5625 * 450 + 0.1875 * 640)) < 1e-9)

  // With two fonts the grid is the pairwise result.
  const two = buildGlyphMastersGrid(fonts.slice(0, 2), 'D')
  const pairwise = buildGlyphMasters(fonts[0], fonts[1], 'D')
  for (const location of [[0], [0.4], [1]]) {
    const a = pathBox(blendGlyphMasters(two, location).d)
    const b = pathBox(blendGlyphMasters(pairwise, location).d)
    a.forEach((value, k) => assert.ok(Math.abs(value - b[k]) < 0.6))
  }
})

test('exportVariableFontGrid writes two axes and falls back per character', () => {
  const fonts = [
    fontFor({ D: bowl(100, -700, 0, 260, 420), o: bowl(100, -500, 0, 200, 400) }),
    fontFor({ D: bowl(80, -750, 0, 400, 560), o: bowl(100, -520, 0, 260, 460) }),
    fontFor({ D: polygon([[100, 0], [100, -700], [300, -620], [380, -350], [300, -80]], 450), o: bowl(90, -500, 0, 220, 410) }),
    fontFor({ D: polygon([[60, 0], [60, -760], [420, -760], [520, -500], [520, -200], [420, 0]], 640) })
  ]
  const { bytes, glyphCount, skipped, flat } = exportVariableFontGrid(fonts, { characters: 'Dox' })
  assert.equal(glyphCount, 3)
  assert.deepEqual(skipped, ['x'])
  assert.deepEqual(flat, ['o'], 'a character one corner lacks follows the first axis only')
  const { view, tables } = readTables(bytes)
  assert.equal(view.getUint16(tables.fvar.offset + 8), 2)
  let sum = 0
  for (let offset = 0; offset < bytes.length; offset += 4) sum = (sum + view.getUint32(offset)) >>> 0
  assert.equal(sum, 0xb1b0afba)
  assert.throws(() => exportVariableFontGrid(fonts.slice(0, 2)))
})

test('explicit weights blend any number of masters', () => {
  const fonts = [
    fontFor({ D: bowl(100, -700, 0, 260, 420) }),
    fontFor({ D: bowl(80, -750, 0, 400, 560) }),
    fontFor({ D: bowl(120, -600, 0, 300, 450) })
  ]
  const grid = buildGlyphMastersGrid(fonts, 'D')
  assert.ok(grid)
  assert.equal(grid.advances.length, 3)
  // Each vertex is its own font.
  for (let index = 0; index < 3; index += 1) {
    const weights = [0, 0, 0]
    weights[index] = 1
    const own = buildGlyphMasters(fonts[index], fonts[index], 'D')
    const expected = pathBox(blendGlyphMasters(own, [0]).d)
    pathBox(blendGlyphMasters(grid, { weights }).d).forEach((value, k) => assert.ok(Math.abs(value - expected[k]) < 0.6))
  }
  // Weights summing to 1 blend linearly.
  const mixed = blendGlyphMasters(grid, { weights: [0.2, 0.3, 0.5] })
  assert.ok(Math.abs(mixed.advance - (0.2 * 420 + 0.3 * 560 + 0.5 * 450)) < 1e-9)
  // With two masters { weights } matches the axis location.
  const two = buildGlyphMasters(fonts[0], fonts[1], 'D')
  assert.equal(blendGlyphMasters(two, { weights: [0.6, 0.4] }).d, blendGlyphMasters(two, [0.4]).d)
  // And the multilinear array still works on four masters.
  assert.throws(() => blendGlyphMasters(grid, { weights: [0.5, 0.5] }))

  // Barycentric weights of the triangle A (0,0), B (1,0), C (0,1).
  assert.deepEqual(triangleWeights(0, 0), [1, 0, 0])
  assert.deepEqual(triangleWeights(1, 0), [0, 1, 0])
  assert.deepEqual(triangleWeights(0, 1), [0, 0, 1])
  triangleWeights(0.25, 0.5).forEach((value, k) => assert.ok(Math.abs(value - [0.25, 0.25, 0.5][k]) < 1e-12))
  // Points outside are clamped onto it.
  triangleWeights(1, 1).forEach((value, k) => assert.ok(Math.abs(value - [0, 0.5, 0.5][k]) < 1e-12))
  assert.deepEqual(triangleWeights(-1, 0), [1, 0, 0])

  // Text of three fonts, with a character one font lacks following A -> B.
  const withO = [
    fontFor({ D: bowl(100, -700, 0, 260, 420), o: bowl(100, -500, 0, 200, 400) }),
    fontFor({ D: bowl(80, -750, 0, 400, 560), o: bowl(100, -520, 0, 260, 460) }),
    fontFor({ D: bowl(120, -600, 0, 300, 450) })
  ]
  const text = buildTextMastersGrid(withO, 'Do')
  assert.equal(text[0].advances.length, 3)
  assert.ok(text[1].flat)
  assert.deepEqual(text[1].advances, [400, 460, 400])
  const blended = blendTextMasters(text, { weights: [0, 0, 1] })
  assert.ok(Math.abs(blended.width - (450 + 400)) < 1e-9)
})

test('exportVariableFontGrid with three fonts stores no delta for the far corner', () => {
  const fonts = [
    fontFor({ D: bowl(100, -700, 0, 260, 420), o: bowl(100, -500, 0, 200, 400) }),
    fontFor({ D: bowl(80, -750, 0, 400, 560), o: bowl(100, -520, 0, 260, 460) }),
    fontFor({ D: bowl(120, -600, 0, 300, 450) })
  ]
  const { bytes, glyphCount, skipped, flat } = exportVariableFontGrid(fonts, { characters: 'Dox' })
  assert.equal(glyphCount, 3)
  assert.deepEqual(skipped, ['x'])
  assert.deepEqual(flat, ['o'])
  const { view, tables } = readTables(bytes)
  assert.equal(view.getUint16(tables.fvar.offset + 8), 2, 'two axes')
  assert.equal(view.getUint16(tables.fvar.offset + 12), 4, 'three vertices and the middle as named instances')
  // gvar: no tuple of any glyph peaks at (1, 1).
  const gvar = tables.gvar.offset
  const glyphs = view.getUint16(gvar + 12)
  const dataStart = gvar + view.getUint32(gvar + 16)
  for (let index = 0; index < glyphs; index += 1) {
    const start = view.getUint32(gvar + 20 + index * 4)
    if (view.getUint32(gvar + 20 + (index + 1) * 4) === start) continue
    const tupleCount = view.getUint16(dataStart + start) & 0x0fff
    for (let tuple = 0; tuple < tupleCount; tuple += 1) {
      const header = dataStart + start + 4 + tuple * 8
      const peak = [view.getInt16(header + 4), view.getInt16(header + 6)]
      assert.notDeepEqual(peak, [16384, 16384], `glyph ${index} has a (1, 1) tuple`)
    }
  }
  let sum = 0
  for (let offset = 0; offset < bytes.length; offset += 4) sum = (sum + view.getUint32(offset)) >>> 0
  assert.equal(sum, 0xb1b0afba)
})

test('fvar carries named instances and the name table their names', () => {
  const a = fontFor({ D: bowl(100, -700, 0, 260, 420) })
  const b = fontFor({ D: bowl(160, -750, 0, 400, 650) })
  const { bytes } = exportVariableFont(a, b, {
    characters: 'D',
    familyName: 'Alpha Beta Morph',
    instances: [{ name: 'Alpha', location: [0] }, { name: 'Half', location: [50] }, { name: 'Beta', location: [100] }]
  })
  const { view, tables } = readTables(bytes)
  const fvar = tables.fvar.offset
  assert.equal(view.getUint16(fvar + 12), 3, 'three instances')
  assert.equal(view.getUint16(fvar + 14), 8, 'instance record size for one axis')
  const first = fvar + 16 + 20
  assert.deepEqual([0, 1, 2].map((index) => view.getInt32(first + index * 8 + 4) / 65536), [0, 50, 100])
  assert.deepEqual([0, 1, 2].map((index) => view.getUint16(first + index * 8)), [257, 258, 259])
  // Names: family, the axis, and the three instances.
  const name = tables.name.offset
  const strings = name + view.getUint16(name + 4)
  const names = new Map()
  for (let index = 0; index < view.getUint16(name + 2); index += 1) {
    const record = name + 6 + index * 12
    const start = strings + view.getUint16(record + 10)
    let text = ''
    for (let k = 0; k < view.getUint16(record + 8); k += 2) text += String.fromCharCode(view.getUint16(start + k))
    names.set(view.getUint16(record + 6), text)
  }
  assert.equal(names.get(1), 'Alpha Beta Morph')
  assert.equal(names.get(256), 'Morph')
  assert.deepEqual([257, 258, 259].map((id) => names.get(id)), ['Alpha', 'Half', 'Beta'])
  // Without explicit instances there are still some.
  const plain = readTables(exportVariableFont(a, b, { characters: 'D' }).bytes)
  assert.equal(plain.view.getUint16(plain.tables.fvar.offset + 12), 3)
})
