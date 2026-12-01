import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildGlyphMasters, blendGlyphMasters, buildTextInterpolator } from '../src/index.js'
import { analyzeGlyph, alignGlyphs } from '../src/skeleton-corners.js'
import { deepMatchGlyphs, pairPenStrokes, penStrokes, splitStroke } from '../src/deep-match.js'

const glyph = (outers, holes = []) => analyzeGlyph([
  ...outers.map((points) => ({ points, hole: false })),
  ...holes.map((points) => ({ points, hole: true }))
])

// A plus sign: two bars crossing.
const plus = [
  { x: 440, y: 100 }, { x: 560, y: 100 }, { x: 560, y: 440 }, { x: 900, y: 440 }, { x: 900, y: 560 },
  { x: 560, y: 560 }, { x: 560, y: 900 }, { x: 440, y: 900 }, { x: 440, y: 560 }, { x: 100, y: 560 },
  { x: 100, y: 440 }, { x: 440, y: 440 }
]
// The plus with its bars at other places along each other (crossing near
// the top left instead of the middle).
const offPlus = [
  { x: 240, y: 100 }, { x: 360, y: 100 }, { x: 360, y: 240 }, { x: 900, y: 240 }, { x: 900, y: 360 },
  { x: 360, y: 360 }, { x: 360, y: 900 }, { x: 240, y: 900 }, { x: 240, y: 360 }, { x: 100, y: 360 },
  { x: 100, y: 240 }, { x: 240, y: 240 }
]
// A "V" with a pointed foot: one centre line that turns back sharply.
const vee = [
  { x: 100, y: 100 }, { x: 230, y: 100 }, { x: 500, y: 700 }, { x: 770, y: 100 }, { x: 900, y: 100 },
  { x: 560, y: 900 }, { x: 440, y: 900 }
]
// An "L" and a "T".
const ell = [{ x: 300, y: 100 }, { x: 420, y: 100 }, { x: 420, y: 780 }, { x: 860, y: 780 }, { x: 860, y: 900 }, { x: 300, y: 900 }]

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

const span = (stroke) => {
  const a = stroke.points[0]
  const b = stroke.points[stroke.points.length - 1]
  return { dx: Math.abs(b.x - a.x), dy: Math.abs(b.y - a.y) }
}

test('pen strokes run straight on through a crossing', () => {
  const strokes = penStrokes(glyph([plus]))
  assert.equal(strokes.length, 2, 'two bars, not four arms')
  const kinds = strokes.map((stroke) => (span(stroke).dx > span(stroke).dy ? 'h' : 'v')).sort()
  assert.deepEqual(kinds, ['h', 'v'])
  for (const stroke of strokes) {
    assert.ok(stroke.length > 600, `each bar spans the glyph (${stroke.length})`)
    assert.ok(stroke.freeStart && stroke.freeEnd)
  }
})

test('the foot of a "V" is offered as the place to split its stroke', () => {
  const strokes = penStrokes(glyph([vee]))
  // One centre line from tip to tip (a turn of about 130 degrees, rounded by
  // the thinning): one stroke, with its foot as a candidate split.
  assert.equal(strokes.length, 1)
  const [stroke] = strokes
  assert.equal(stroke.soft.length, 1)
  const foot = stroke.points[stroke.soft[0]]
  assert.ok(foot.y > 700 && Math.abs(foot.x - 500) < 60, `split at the foot (${foot.x}, ${foot.y})`)
  const arms = splitStroke(strokes, 0, stroke.soft[0])
  assert.equal(arms.length, 2)
  assert.ok(arms[0].freeStart && !arms[0].freeEnd && !arms[1].freeStart && arms[1].freeEnd)
})

test('splitStroke cuts one stroke in two and renumbers', () => {
  const strokes = penStrokes(glyph([plus]))
  const cut = splitStroke(strokes, 0, Math.floor(strokes[0].points.length / 2))
  assert.equal(cut.length, 3)
  assert.deepEqual(cut.map((stroke) => stroke.id), [0, 1, 2])
  assert.ok(Math.abs(cut[0].length + cut[1].length - strokes[0].length) < strokes[0].length * 0.05)
})

test('pen strokes pair by direction and place, whatever order they were found in', () => {
  const from = glyph([plus])
  const to = glyph([offPlus])
  alignGlyphs(from, to, {})
  const a = penStrokes(from)
  const b = penStrokes(to)
  const [best] = pairPenStrokes(a, b, from.frame, to.frame)
  assert.equal(best.pairs.filter((pair) => !pair.secondary).length, 2)
  for (const pair of best.pairs) {
    const own = span(a[pair.from])
    const other = span(b[pair.to])
    assert.equal(own.dx > own.dy, other.dx > other.dy, 'horizontal with horizontal')
  }
})

test('deepMatchGlyphs aligns every contour pair it is given', () => {
  const from = glyph([plus])
  const to = glyph([offPlus])
  alignGlyphs(from, to, {})
  const deep = deepMatchGlyphs(from, to, [[0, 0]])
  assert.ok(deep)
  const aligned = deep.alignments.get('0:0')
  assert.ok(aligned)
  assert.equal(aligned.fromPoints.length, aligned.points.length)
  assert.ok(aligned.curves.fromCurves.length === aligned.curves.toCurves.length)
  // The tip of each bar lands on the tip of the same bar.
  const tip = (points, pick) => points.reduce((best, point) => (pick(point) > pick(best) ? point : best))
  const right = aligned.fromPoints.indexOf(tip(aligned.fromPoints, (point) => point.x))
  assert.ok(aligned.points[right].x > 800, 'right tip goes to the right tip')
  const bottom = aligned.fromPoints.indexOf(tip(aligned.fromPoints, (point) => point.y))
  assert.ok(aligned.points[bottom].y > 800, 'bottom tip goes to the bottom tip')
})

test('matcher deep builds compatible masters whose ends are the two glyphs', () => {
  const masters = buildGlyphMasters(fontFor([plus]), fontFor([offPlus]), 'x', { matcher: 'deep', direct: false })
  assert.ok(masters)
  for (const contour of masters.contours) assert.equal(contour.masters[0].length, contour.masters[1].length)
  const start = blendGlyphMasters(masters, [0]).d
  const end = blendGlyphMasters(masters, [1]).d
  assert.ok(start.length && end.length)
  const numbers = (d) => [...d.matchAll(/-?\d+(\.\d+)?/g)].map((match) => Number(match[0]))
  const xs = (d) => numbers(d).filter((_, index) => index % 2 === 0)
  // The second glyph's vertical bar sits further left.
  assert.ok(Math.min(...xs(end)) <= Math.min(...xs(start)) + 1)
})

test('without the option the output is the default matching', () => {
  const plain = buildGlyphMasters(fontFor([ell]), fontFor([vee]), 'x')
  const explicit = buildGlyphMasters(fontFor([ell]), fontFor([vee]), 'x', { matcher: 'default' })
  assert.equal(JSON.stringify(explicit), JSON.stringify(plain))
  const deep = buildGlyphMasters(fontFor([ell]), fontFor([vee]), 'x', { matcher: 'deep' })
  assert.ok(deep)
})

test('buildTextInterpolator exposes the pen strokes of the deep matching', () => {
  const text = (points) => ({ glyphs: [{ d: points.map((point, index) => `${index ? 'L' : 'M'}${point.x} ${point.y}`).join(' ') + 'Z' }] })
  // Two plus signs drawn with the same twelve points would be blended point
  // for point (direct-match.js); this is about the deep matching.
  const morph = buildTextInterpolator(text(plus), text(offPlus), { matcher: 'deep', direct: false })
  const deep = morph.debug[0].structure.deep
  assert.ok(deep)
  assert.equal(deep.strokes.from.length, 2)
  assert.ok(deep.pairs.length >= 2)
  const plain = buildTextInterpolator(text(plus), text(offPlus), { direct: false })
  assert.equal(plain.debug[0].structure.deep, undefined)
})
