import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blendGlyphMasters, buildGlyphMasters, buildGlyphMastersGrid } from '../src/index.js'
import { closestBetween } from '../src/contour-join.js'

function fontFor(glyphs, unitsPerEm = 1000) {
  return {
    unitsPerEm,
    ascender: 800,
    descender: -200,
    charToGlyph: (char) => {
      const commands = glyphs[char]
      return {
        index: commands ? 1 : 0,
        advanceWidth: commands?.advance ?? 600,
        getPath: () => ({ commands: commands?.commands ?? [] })
      }
    },
    getKerningValue: () => 0
  }
}

function shape(advance, ...rings) {
  return {
    advance,
    commands: rings.flatMap((ring) => [...ring.map(([x, y], index) => ({ type: index ? 'L' : 'M', x, y })), { type: 'Z' }])
  }
}

const box = (x1, y1, x2, y2) => [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]

// A "k" drawn as one contour, and one drawn as a stem plus an arm-and-leg
// chevron that stops 5 units short of it (Patua One draws its k like that).
const oneK = shape(600, [[100, -700], [180, -700], [180, -260], [400, -500], [500, -500], [280, -280], [520, 0], [420, 0], [220, -220], [180, -180], [180, 0], [100, 0]])
const splitK = shape(600, box(100, -700, 200, 0), [[205, -250], [420, -500], [530, -500], [320, -270], [540, 0], [430, 0]])

const contourCount = (d) => (d.match(/M/g) ?? []).length

test('closestBetween finds the contact of two polygons', () => {
  const points = (ring) => ring.map(([x, y]) => ({ x, y }))
  const hit = closestBetween(points(box(0, 0, 10, 10)), points([[15, 5], [30, 0], [30, 10]]))
  assert.ok(Math.abs(hit.distance - 5) < 1e-9)
  assert.deepEqual(hit.b, { x: 15, y: 5 })
  assert.equal(hit.a.x, 10)
})

test('outer contours that nearly touch are joined where the other glyph draws one contour', () => {
  for (const [from, to] of [[oneK, splitK], [splitK, oneK]]) {
    const masters = buildGlyphMasters(fontFor({ k: from }), fontFor({ k: to }), 'k', { debug: true })
    assert.ok(masters)
    // One contour, not the stem plus a chevron growing out of a point.
    assert.equal(masters.contours.length, 1)
    const ops = masters.debug.pairings[1].structure.ops
    assert.equal(ops.filter((op) => op.join).length, 1)
    for (const t of [0, 0.25, 0.5, 0.75, 1]) assert.equal(contourCount(blendGlyphMasters(masters, [t]).d), 1)
  }
})

test('without the join the chevron is a contour of its own (the old behaviour)', () => {
  const masters = buildGlyphMasters(fontFor({ k: oneK }), fontFor({ k: splitK }), 'k', { joins: false })
  assert.ok(masters)
  assert.equal(masters.contours.length, 2)
})

test('the join holds in a grid whose other fonts draw the k as one contour', () => {
  const wider = shape(640, [[90, -700], [190, -700], [190, -270], [430, -500], [540, -500], [300, -280], [560, 0], [440, 0], [230, -220], [190, -190], [190, 0], [90, 0]])
  const fonts = [fontFor({ k: oneK }), fontFor({ k: splitK }), fontFor({ k: wider }), fontFor({ k: oneK })]
  const masters = buildGlyphMastersGrid(fonts, 'k', { direct: false })
  assert.ok(masters)
  assert.equal(masters.contours.length, 1)
  for (const location of [[0, 0], [1, 0], [0.5, 0.5], [1, 1]]) assert.equal(contourCount(blendGlyphMasters(masters, location).d), 1)
})

test('far-apart pieces stay apart: the dot of an i is never joined to its stem', () => {
  const dotted = shape(300, box(100, -500, 180, 0), box(100, -700, 180, -610))
  const dotless = shape(300, [[100, -500], [180, -500], [180, 0], [140, 0], [100, 0]])
  const otherDotted = shape(300, [[90, -520], [190, -520], [190, 0], [140, 0], [90, 0]], [[140, -720], [190, -670], [140, -620], [90, -670]])
  for (const other of [dotless, otherDotted]) {
    const masters = buildGlyphMasters(fontFor({ i: dotted }), fontFor({ i: other }), 'i', { debug: true, direct: false })
    assert.ok(masters)
    assert.equal(masters.debug.pairings[1].structure.ops.filter((op) => op.join).length, 0)
  }
  // Both draw the dot apart: two contours, the dot matched with the dot.
  const masters = buildGlyphMasters(fontFor({ i: dotted }), fontFor({ i: otherDotted }), 'i', { direct: false })
  assert.equal(masters.contours.length, 2)
})
