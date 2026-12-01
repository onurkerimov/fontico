import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  blendSkeletonMasters,
  blendTextMasters,
  buildGlyphMastersGrid,
  buildTextMastersGrid
} from '../src/index.js'
import { skeletonMasters, skeletonSampleCount } from '../src/grid-skeleton.js'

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

function shape(advance, ...rings) {
  return {
    advance,
    commands: rings.flatMap((ring) => [...ring.map(([x, y], index) => ({ type: index ? 'L' : 'M', x, y })), { type: 'Z' }])
  }
}

const box = (x1, y1, x2, y2) => [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]
const counter = (x1, y1, x2, y2) => box(x1, y1, x2, y2).reverse()

// A stem ("l") and a ring ("o") in three fonts that differ in place, size
// and weight, so a centre line can be told apart by where it lies.
const fonts = [
  fontFor({ l: shape(300, box(100, -700, 180, 0)), o: shape(600, box(50, -500, 450, 0), counter(130, -420, 370, -80)) }),
  fontFor({ l: shape(400, box(140, -760, 300, 0)), o: shape(700, box(60, -560, 600, 0), counter(200, -440, 460, -120)) }),
  fontFor({ l: shape(260, box(90, -620, 130, 0)), o: shape(520, box(40, -460, 400, 0), counter(90, -410, 350, -50)) })
]
const stemX = [140, 220, 110]

const pathPoints = (d) => (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)

test('no debug data unless asked for', () => {
  const masters = buildGlyphMastersGrid(fonts, 'l')
  assert.ok(masters)
  assert.equal(masters.debug, undefined)
  assert.deepEqual(Object.keys(masters).sort(), ['advances', 'contours'])
})

test('grid debug: every font has its skeleton and its pairing with the reference', () => {
  const masters = buildGlyphMastersGrid(fonts, 'l', { debug: true })
  const { debug } = masters
  assert.equal(debug.reference, 0)
  assert.equal(debug.fonts.length, 3)
  assert.equal(debug.pairings[0], null)
  debug.fonts.forEach((font, index) => {
    assert.ok(font.skeleton.branches.length >= 1, `font ${index} has a centre line`)
    const xs = font.skeleton.branches.flatMap((branch) => branch.points.map((point) => point.x))
    const middle = xs.reduce((sum, x) => sum + x, 0) / xs.length
    assert.ok(Math.abs(middle - stemX[index]) < 8, `font ${index}: centre line at ${middle}, stem at ${stemX[index]}`)
  })
  for (const index of [1, 2]) {
    const pairing = debug.pairings[index]
    assert.equal(pairing.to, debug.fonts[index])
    assert.ok(Array.isArray(pairing.structure.branchPairs))
    assert.ok(Array.isArray(pairing.parts))
  }
})

test('grid debug follows a forced reference and keeps the caller\'s order', () => {
  const { debug } = buildGlyphMastersGrid(fonts, 'l', { debug: true, gridReference: 2 })
  assert.equal(debug.reference, 2)
  assert.equal(debug.pairings[2], null)
  assert.ok(debug.pairings[0] && debug.pairings[1])
  assert.equal(debug.pairings[0].from, debug.fonts[2])
  debug.fonts.forEach((font, index) => {
    const xs = font.skeleton.branches.flatMap((branch) => branch.points.map((point) => point.x))
    assert.ok(Math.abs(xs.reduce((sum, x) => sum + x, 0) / xs.length - stemX[index]) < 8)
  })
  assert.ok(debug.skeleton.length >= 1)
  debug.skeleton[0].masters.forEach((points, index) => {
    assert.ok(points.every((point) => Math.abs(point.x - stemX[index]) < 8), `master ${index} is font ${index}'s stem`)
  })
})

test('compatible centre lines blend between the fonts', () => {
  const { debug } = buildGlyphMastersGrid(fonts, 'l', { debug: true })
  assert.equal(debug.skeleton.length, 1)
  const [stroke] = debug.skeleton
  assert.equal(stroke.closed, false)
  assert.equal(stroke.masters.length, 3)
  stroke.masters.forEach((points) => assert.equal(points.length, skeletonSampleCount))
  // All masters run the same way.
  const heading = stroke.masters.map((points) => Math.sign(points[points.length - 1].y - points[0].y))
  assert.deepEqual(heading, [heading[0], heading[0], heading[0]])

  const at = (weights) => pathPoints(blendSkeletonMasters(debug.skeleton, weights))
  const own = at([0, 1, 0])
  assert.ok(Math.abs(own[0] - stroke.masters[1][0].x) < 0.06)
  assert.ok(Math.abs(own[1] - stroke.masters[1][0].y) < 0.06)
  const mixed = at([0.5, 0, 0.5])
  for (let index = 0; index < mixed.length; index += 2) {
    assert.ok(Math.abs(mixed[index] - (stemX[0] + stemX[2]) / 2) < 8, `x ${mixed[index]} lies between the two stems`)
  }
})

test('a ring gives a closed centre line in every master', () => {
  const { debug } = buildGlyphMastersGrid(fonts, 'o', { debug: true })
  const loops = debug.skeleton.filter((stroke) => stroke.closed)
  assert.equal(loops.length, 1)
  assert.ok(blendSkeletonMasters(loops, [1 / 3, 1 / 3, 1 / 3]).endsWith('Z'))
  // Turned to match: the same sample of every master lies on the same side.
  const centre = (points) => ({
    x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
    y: points.reduce((sum, point) => sum + point.y, 0) / points.length
  })
  const angles = loops[0].masters.map((points) => {
    const c = centre(points)
    return Math.atan2(points[0].y - c.y, points[0].x - c.x)
  })
  for (const angle of angles) {
    const delta = Math.abs(Math.atan2(Math.sin(angle - angles[0]), Math.cos(angle - angles[0])))
    assert.ok(delta < 0.6, `first samples ${delta} rad apart`)
  }
})

test('skeletonMasters leaves out strokes a pairing did not match and turns reversed ones', () => {
  const frame = { cx: 50, cy: 50, sx: 100, sy: 100 }
  const line = (id, x1, y1, x2, y2) => ({ id, closed: false, points: [{ x: x1, y: y1 }, { x: (x1 + x2) / 2, y: (y1 + y2) / 2 }, { x: x2, y: y2 }] })
  const from = { skeleton: { frame, branches: [line(1, 10, 0, 10, 100), line(2, 10, 50, 90, 50)] } }
  const to = { skeleton: { frame, branches: [line(7, 30, 100, 30, 0)] } }
  const strokes = skeletonMasters([{ from, to, branchPairs: [[1, 7]] }], 5)
  assert.equal(strokes.length, 1)
  assert.deepEqual(strokes[0].masters[0].map((point) => point.y), [0, 25, 50, 75, 100])
  assert.deepEqual(strokes[0].masters[1].map((point) => point.y), [0, 25, 50, 75, 100])
  assert.deepEqual(strokes[0].masters[1].map((point) => point.x), [30, 30, 30, 30, 30])
  assert.deepEqual(skeletonMasters([{ from, to: null, branchPairs: [] }]), [])
})

test('text masters carry debug per glyph and blended glyphs their place in the text', () => {
  const glyphs = buildTextMastersGrid(fonts, 'l o', { debug: true })
  assert.ok(glyphs[0].debug && glyphs[2].debug)
  const blended = blendTextMasters(glyphs, { weights: [0.2, 0.3, 0.5] })
  assert.deepEqual(blended.glyphs.map((glyph) => glyph.index), [0, 2])
  assert.equal(buildTextMastersGrid(fonts, 'l')[0].debug, undefined)
})
