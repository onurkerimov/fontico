import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildGlyphMasters, blendGlyphMasters } from '../src/index.js'
import { analyzeGlyph, alignGlyphs } from '../src/skeleton-corners.js'
import { decomposeStrokes, matchStrokes, strokeAnchors } from '../src/stroke-match.js'
import { blendPieces, flatten, countCrossings } from '../scripts/artifact-metrics.js'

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

// A stem with a foot to the left, and the same with an arm going on from the
// top of the stem to the left (the arch of a two-storey "a" over the stem of
// a one-storey one, drawn square).
const footStem = [
  { x: 400, y: 100 }, { x: 520, y: 100 }, { x: 520, y: 900 }, { x: 120, y: 900 }, { x: 120, y: 780 }, { x: 400, y: 780 }
]
const armStem = [
  { x: 120, y: 100 }, { x: 520, y: 100 }, { x: 520, y: 900 }, { x: 120, y: 900 }, { x: 120, y: 780 }, { x: 400, y: 780 },
  { x: 400, y: 220 }, { x: 120, y: 220 }
]

test('a stroke going on past the end of a stem grows out of the stem top at full thickness', () => {
  const from = glyph([footStem])
  const to = glyph([armStem])
  alignGlyphs(from, to, {})
  const match = matchStrokes(from, to)
  assert.equal(match.tails.to.length, 1, 'the arm is a tail')
  const point = (contour, arc) => {
    const s = ((arc % contour.total) + contour.total) % contour.total
    const index = contour.cum.findLastIndex((value) => value <= s)
    const a = contour.points[index % contour.points.length]
    const b = contour.points[(index + 1) % contour.points.length]
    const f = (s - contour.cum[index]) / (contour.cum[index + 1] - contour.cum[index] || 1)
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }
  }
  const tail = strokeAnchors(from, to, match, [[0, 0]]).anchors
    .filter((anchor) => anchor.kind === 'tail')
    .map((anchor) => ({ a: point(from.contours[0], anchor.fromArc), b: point(to.contours[0], anchor.toArc) }))
  const near = (p, q, reach = 2) => Math.hypot(p.x - q.x, p.y - q.y) < reach
  // Where the arm leaves the stem lands on the stem's two sides, about a
  // stroke width below its top (not on the flat top, where the arm would
  // start with no thickness)...
  for (const x of [400, 520]) {
    assert.ok(tail.some(({ a }) => Math.abs(a.x - x) < 1 && a.y > 180 && a.y < 350), `an anchor on the stem's side at x = ${x}, below its top`)
  }
  // ...and the arm's end lands on the stem's end, corner on corner.
  assert.ok(tail.some(({ a, b }) => near(a, { x: 400, y: 100 }) && near(b, { x: 120, y: 220 })), 'lower end corner')
  assert.ok(tail.some(({ a, b }) => near(a, { x: 520, y: 100 }) && near(b, { x: 120, y: 100 })), 'upper end corner')

  // In the morph, either way round: the arm is nearly as thick as the stroke
  // a quarter of the way in (measured just left of the stem), and nothing folds.
  for (const [first, second, early] of [[footStem, armStem, 0.25], [armStem, footStem, 0.75]]) {
    const masters = buildGlyphMasters(fontFor([first]), fontFor([second]), 'x')
    assert.ok(masters)
    for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
      assert.equal(countCrossings(flatten(blendPieces(masters, [1 - t, t]))), 0, `no fold at ${t}`)
    }
    const ys = []
    for (const { points } of flatten(blendPieces(masters, [1 - early, early]))) {
      const count = points.length / 2
      for (let index = 0; index < count; index += 1) {
        const next = (index + 1) % count
        const [x0, y0, x1, y1] = [points[2 * index], points[2 * index + 1], points[2 * next], points[2 * next + 1]]
        if ((x0 - 380) * (x1 - 380) < 0 && y0 < 500) ys.push(y0 + ((y1 - y0) * (380 - x0)) / (x1 - x0))
      }
    }
    assert.equal(ys.length, 2, 'the arm reaches past x = 380 a quarter of the way in')
    assert.ok(Math.abs(ys[0] - ys[1]) > 75, `the arm is thick from the start (${Math.abs(ys[0] - ys[1]).toFixed(0)} of 120)`)
  }
})

// A "y" two ways: an arm that sags and rises into the right stem, whose foot
// turns left (cup); and a "v" whose right arm runs on down into a straight
// tail (vee). The same three strokes meet at one junction in both, but the
// left arm leaves it another way, so the crotch between the two arms sits at
// the stem in one and in the middle of the glyph in the other.
const cup = [
  { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 620 }, { x: 700, y: 380 }, { x: 700, y: 100 }, { x: 800, y: 100 },
  { x: 800, y: 900 }, { x: 300, y: 900 }, { x: 300, y: 800 }, { x: 700, y: 800 }, { x: 700, y: 490 }, { x: 150, y: 750 },
  { x: 100, y: 700 }
]
const vee = [
  { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 450, y: 520 }, { x: 700, y: 100 }, { x: 800, y: 100 }, { x: 400, y: 900 },
  { x: 300, y: 900 }, { x: 426, y: 648 }
]

test('strokes that meet at a junction in both glyphs are tied stroke to stroke, crotch to crotch', () => {
  const from = glyph([cup])
  const to = glyph([vee])
  alignGlyphs(from, to, {})
  const point = (contour, arc) => {
    const s = ((arc % contour.total) + contour.total) % contour.total
    const index = contour.cum.findLastIndex((value) => value <= s)
    const a = contour.points[index % contour.points.length]
    const b = contour.points[(index + 1) % contour.points.length]
    const f = (s - contour.cum[index]) / (contour.cum[index + 1] - contour.cum[index] || 1)
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }
  }
  const near = (p, q, reach = 2) => Math.hypot(p.x - q.x, p.y - q.y) < reach
  const junction = strokeAnchors(from, to, matchStrokes(from, to), [[0, 0]]).anchors
    .filter((anchor) => anchor.kind === 'junction')
    .map((anchor) => ({ a: point(from.contours[0], anchor.fromArc), b: point(to.contours[0], anchor.toArc), strong: anchor.strong }))
  // The crotch between the arms goes to the crotch between the arms (not to
  // the bottom of the cup, which merely lies nearest).
  assert.ok(junction.some(({ a, b, strong }) => strong && near(a, { x: 700, y: 380 }) && near(b, { x: 450, y: 520 })), 'crotch on crotch')

  const masters = buildGlyphMasters(fontFor([cup]), fontFor([vee]), 'x')
  assert.ok(masters)
  const [contour] = masters.contours
  let best = 0
  contour.masters[0].forEach((piece, index) => {
    if (Math.hypot(piece[0] - 700, piece[1] - 380) < Math.hypot(contour.masters[0][best][0] - 700, contour.masters[0][best][1] - 380)) best = index
  })
  assert.ok(near({ x: contour.masters[1][best][0], y: contour.masters[1][best][1] }, { x: 450, y: 520 }, 12), 'the outline point at one crotch is at the other in the second master')
  for (const t of [0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9]) {
    assert.equal(countCrossings(flatten(blendPieces(masters, [1 - t, t]))), 0, `no stroke crosses another at ${t}`)
  }
})

// The stroke pairing (the graph of strokes) of two outlines, either way round.
function strokePairing(first, second) {
  const from = glyph([first])
  const to = glyph([second])
  alignGlyphs(from, to)
  const match = matchStrokes(from, to)
  // Which stroke is which, told by where each stroke's middle lies.
  const middle = (lists, id) => {
    const { samples } = lists.find((list) => list.branch.id === id)
    const { point } = samples[samples.length >> 1]
    return `${Math.round(point.x / 20) * 20},${Math.round(point.y / 20) * 20}`
  }
  const pairs = [...match.graph.pairs].map(([id, pair]) => [middle(match.fromLists, id), middle(match.toLists, pair.to)])
  return { from, to, match, pairs }
}

test('the stroke pairing does not depend on which glyph comes first', () => {
  const forward = strokePairing(vee, cup)
  const backward = strokePairing(cup, vee)
  // Left arm, right arm and tail: all three, the same three either way.
  assert.equal(forward.pairs.length, 3)
  const key = (pairs) => pairs.map(([a, b]) => `${a}>${b}`).sort()
  assert.deepEqual(key(forward.pairs), key(backward.pairs.map(([a, b]) => [b, a])))
  // And so are the anchors round the junction.
  const anchors = ({ from, to, match }) => strokeAnchors(from, to, match, [[0, 0]]).anchors
    .filter((anchor) => anchor.kind === 'junction')
    .map((anchor) => [anchor.fromContour, Math.round(anchor.fromArc), anchor.toContour, Math.round(anchor.toArc)])
  const there = anchors(forward).map(([a, b, c, d]) => `${a}:${b}>${c}:${d}`).sort()
  const back = anchors(backward).map(([a, b, c, d]) => `${c}:${d}>${a}:${b}`).sort()
  assert.ok(there.length >= 3, 'the junction is tied')
  assert.deepEqual(there, back)
  // No stroke crosses another, whichever is first.
  for (const [first, second] of [[vee, cup], [cup, vee]]) {
    const masters = buildGlyphMasters(fontFor([first]), fontFor([second]), 'x')
    for (const t of [0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9]) {
      assert.equal(countCrossings(flatten(blendPieces(masters, [1 - t, t]))), 0, `no crossing at ${t}`)
    }
  }
})

test('strokes keep their order round a junction: a glyph is never paired with its mirror image', () => {
  // Whether the ends of a paired junction stand in the same order round it in
  // both glyphs (a turn of it), judged from the angles they leave by.
  const turned = (junction) => {
    const count = junction.ends.length
    const byAngle = (index) => [...junction.ends].sort((a, b) => a[index].angle - b[index].angle)
    const order = byAngle(1)
    const places = byAngle(0).map((pair) => order.indexOf(pair))
    return places.every((place, index) => (place - places[0] + count) % count === index)
  }
  const { match, pairs } = strokePairing(vee, cup)
  const whole = match.graph.junctions.filter((junction) => junction.complete)
  assert.equal(whole.length, 1, 'the one junction of the two glyphs is paired')
  assert.equal(whole[0].ends.length, 3)
  assert.ok(turned(whole[0]))
  // The left arm goes to the left arm (both start at the top left).
  assert.ok(pairs.some(([a, b]) => a.startsWith('2') && b.startsWith('1')) || pairs.some(([a, b]) => Number(a.split(',')[0]) < 400 && Number(b.split(',')[0]) < 400), 'left arm to left arm')

  // The same holds against the cup's mirror image, and against the vee's own:
  // whatever is paired there is paired in the order it stands in.
  const mirrored = cup.map((point) => ({ x: 900 - point.x, y: point.y })).reverse()
  const flipped = strokePairing(vee, mirrored)
  for (const junction of flipped.match.graph.junctions) {
    if (junction.ends.length >= 3) assert.ok(turned(junction), 'no junction is paired with its mirror image')
  }
  const self = strokePairing(vee, vee.map((point) => ({ x: 900 - point.x, y: point.y })).reverse())
  for (const junction of self.match.graph.junctions) {
    if (junction.ends.length >= 3) assert.ok(turned(junction), 'no junction is paired with its mirror image')
  }
})
