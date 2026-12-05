import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildGlyphMasters, blendGlyphMasters } from '../src/index.js'
import { analyzeGlyph, alignGlyphs } from '../src/skeleton-corners.js'
import { decomposeStrokes, matchStrokes, strokeAnchors } from '../src/stroke-match.js'

const rect = (x1, y1, x2, y2) => [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }]
const hole = (x1, y1, x2, y2) => [...rect(x1, y1, x2, y2)].reverse()

// An "L", and the same with a long arm leaving the top of its stem to the
// right (a stroke only the second glyph has).
const stem = [
  { x: 400, y: 100 }, { x: 520, y: 100 }, { x: 520, y: 780 }, { x: 900, y: 780 },
  { x: 900, y: 900 }, { x: 400, y: 900 }
]
const gamma = [
  { x: 400, y: 100 }, { x: 900, y: 100 }, { x: 900, y: 220 }, { x: 520, y: 220 }, { x: 520, y: 780 },
  { x: 900, y: 780 }, { x: 900, y: 900 }, { x: 400, y: 900 }
]

function glyph(outers, holes = []) {
  return analyzeGlyph([
    ...outers.map((points) => ({ points, hole: false })),
    ...holes.map((points) => ({ points, hole: true }))
  ])
}

function fontFor(contours) {
  const commands = contours.flatMap((points) => [
    ...points.map((point, index) => ({ type: index ? 'L' : 'M', x: point.x, y: point.y })),
    { type: 'Z' }
  ])
  return {
    unitsPerEm: 1000,
    charToGlyph: () => ({ index: 1, advanceWidth: 1000, getPath: () => ({ commands }) }),
    getKerningValue: () => 0
  }
}

test('decomposeStrokes splits an outline into sides, caps and junctions', () => {
  const t = glyph([[
    { x: 100, y: 100 }, { x: 900, y: 100 }, { x: 900, y: 220 }, { x: 560, y: 220 },
    { x: 560, y: 900 }, { x: 440, y: 900 }, { x: 440, y: 220 }, { x: 100, y: 220 }
  ]])
  const [entry] = decomposeStrokes(t)
  const kinds = new Set(entry.parts.map((part) => part.kind))
  assert.ok(kinds.has('side'))
  assert.ok(kinds.has('cap'))
  assert.ok(kinds.has('junction'))
  // Every sample belongs to exactly one part.
  assert.equal(entry.parts.reduce((sum, part) => sum + part.count, 0), entry.samples.length)
})

test('a stroke only one glyph has is a tail; the shared stem is paired', () => {
  const from = glyph([stem])
  const to = glyph([gamma])
  alignGlyphs(from, to, {})
  const match = matchStrokes(from, to)
  assert.ok(match)
  assert.equal(match.tails.from.length, 0, 'the plain stem has nothing to retract')
  assert.equal(match.tails.to.length, 1, 'the arm retracts')
  const tail = match.tails.to[0]
  assert.ok(tail.list.samples[tail.tip].point.x > 750 && tail.list.samples[tail.tip].point.y < 300, 'the tail ends at the tip of the arm')
  // The stem is paired over most of its length.
  const covered = match.from.flatMap(({ runs }) => runs).reduce((sum, run) => sum + run.last - run.first + 1, 0)
  const total = match.from.reduce((sum, { list }) => sum + list.samples.length, 0)
  assert.ok(covered > total * 0.6)

  const { anchors, stretches } = strokeAnchors(from, to, match, [[0, 0]])
  assert.ok(anchors.some((anchor) => anchor.kind === 'tail'))
  assert.equal(stretches.to.length, 1)
})

test('the morph keeps one structure and reproduces both ends', () => {
  const masters = buildGlyphMasters(fontFor([stem]), fontFor([gamma]), 'x')
  assert.ok(masters)
  for (const contour of masters.contours) assert.equal(contour.masters[0].length, contour.masters[1].length)
  // The arm grows out of the top of the stem: halfway it reaches part way.
  const { d } = blendGlyphMasters(masters, [0.5])
  const values = d.match(/-?\d+(?:\.\d+)?/g).map(Number)
  const top = []
  for (let index = 0; index + 1 < values.length; index += 2) if (values[index + 1] < 300) top.push(values[index])
  assert.ok(Math.max(...top) > 560 && Math.max(...top) < 880)
})

test('counters are paired counter by counter, whatever their place in the glyph', () => {
  // A bowl that fills the glyph against a bowl in the lower half under an arch.
  const big = glyph([rect(100, 100, 700, 900)], [hole(250, 250, 550, 750)])
  const low = glyph([rect(100, 100, 700, 900)], [hole(250, 520, 550, 780)])
  alignGlyphs(big, low, {})
  const match = matchStrokes(big, low, [[1, 1]])
  const anchors = strokeAnchors(big, low, match, [[0, 0], [1, 1]]).anchors
  const onHoles = anchors.filter((anchor) => anchor.fromContour === 1 && anchor.toContour === 1)
  assert.ok(onHoles.length >= 4, 'sides round the paired counters correspond')
})

test('analysis failures never throw', () => {
  assert.equal(matchStrokes(null, null), null)
  assert.deepEqual(strokeAnchors(null, null, null), { anchors: [], stretches: { from: [], to: [] } })
})

// A plain stem, and the same stem with a slab across its foot.
const plainStem = rect(440, 100, 560, 900)
const slabStem = [
  { x: 440, y: 100 }, { x: 560, y: 100 }, { x: 560, y: 820 }, { x: 700, y: 820 },
  { x: 700, y: 900 }, { x: 300, y: 900 }, { x: 300, y: 820 }, { x: 440, y: 820 }
]

test('a slab grows out of the corners a plain stem ends in', () => {
  const from = glyph([plainStem])
  const to = glyph([slabStem])
  alignGlyphs(from, to)
  const ends = strokeAnchors(from, to, matchStrokes(from, to), [[0, 0]]).anchors.filter((anchor) => anchor.kind === 'end')
  const point = (contour, arc) => {
    const s = ((arc % contour.total) + contour.total) % contour.total
    const index = contour.cum.findLastIndex((value) => value <= s)
    const a = contour.points[index % contour.points.length]
    const b = contour.points[(index + 1) % contour.points.length]
    const f = (s - contour.cum[index]) / (contour.cum[index + 1] - contour.cum[index] || 1)
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }
  }
  const landed = (corner) => ends
    .map((anchor) => ({ a: point(from.contours[0], anchor.fromArc), b: point(to.contours[0], anchor.toArc) }))
    .filter(({ a }) => Math.hypot(a.x - corner.x, a.y - corner.y) < 1)
    .map(({ b }) => b)
  // The stem's two foot corners go to the slab's two outer corners...
  assert.deepEqual(landed({ x: 560, y: 900 }).map((p) => [Math.round(p.x), Math.round(p.y)]), [[700, 900]])
  assert.deepEqual(landed({ x: 440, y: 900 }).map((p) => [Math.round(p.x), Math.round(p.y)]), [[300, 900]])
  // ...and where the slab leaves the stem's sides lands just above them.
  for (const side of [{ x: 560, y: 820 }, { x: 440, y: 820 }]) {
    const pair = ends
      .map((anchor) => ({ a: point(from.contours[0], anchor.fromArc), b: point(to.contours[0], anchor.toArc) }))
      .find(({ b }) => Math.hypot(b.x - side.x, b.y - side.y) < 1)
    assert.ok(pair, `the slab's start at ${side.x} is anchored`)
    assert.ok(pair.a.x === side.x && pair.a.y > 870 && pair.a.y < 900, `on the stem's side just above its corner (${pair.a.x}, ${pair.a.y})`)
  }
})
