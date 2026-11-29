import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildTextInterpolator, morphFramePaths, textPath } from '../src/index.js'
import {
  alignContours,
  analyzeGlyph,
  openLoop,
  planStructure
} from '../src/skeleton-corners.js'

const rect = (x1, y1, x2, y2) => [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }]
const hole = (x1, y1, x2, y2) => [...rect(x1, y1, x2, y2)].reverse()

// "o": a square ring. "c": the same ring with its right side cut away.
const ringOuter = rect(200, 200, 800, 800)
const ringHole = hole(320, 320, 680, 680)
const cShape = [
  { x: 200, y: 200 }, { x: 800, y: 200 }, { x: 800, y: 400 }, { x: 680, y: 400 }, { x: 680, y: 320 },
  { x: 320, y: 320 }, { x: 320, y: 680 }, { x: 680, y: 680 }, { x: 680, y: 600 }, { x: 800, y: 600 },
  { x: 800, y: 800 }, { x: 200, y: 800 }
]

// Two-storey shape: two counters stacked. Its single-storey partner keeps the
// upper counter and has an open hook below (the lower loop opened on the left).
const twoStoreyOuter = rect(250, 100, 750, 900)
const upperHole = hole(350, 200, 650, 440)
const lowerHole = hole(350, 560, 650, 800)
const hookShape = [
  { x: 250, y: 100 }, { x: 750, y: 100 }, { x: 750, y: 900 }, { x: 250, y: 900 }, { x: 250, y: 740 },
  { x: 350, y: 740 }, { x: 350, y: 800 }, { x: 650, y: 800 }, { x: 650, y: 560 }, { x: 250, y: 560 }
]
const solidLower = rect(250, 100, 750, 900)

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

function pointsFromPath(pathData) {
  const values = pathData.match(/-?\d+(?:\.\d+)?/g).map(Number)
  const points = []
  for (let index = 0; index + 1 < values.length; index += 2) points.push({ x: values[index], y: values[index + 1] })
  return points
}

function inside(point, polygon) {
  let result = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i]
    const b = polygon[j]
    if ((a.y > point.y) !== (b.y > point.y) && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) result = !result
  }
  return result
}

function properCrossings(points) {
  const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
  let count = 0
  for (let first = 0; first < points.length; first += 1) {
    const a = points[first]
    const b = points[(first + 1) % points.length]
    for (let second = first + 2; second < points.length; second += 1) {
      if (first === 0 && second === points.length - 1) continue
      const c = points[second]
      const d = points[(second + 1) % points.length]
      if (cross(a, b, c) * cross(a, b, d) < -1e-6 && cross(c, d, a) * cross(c, d, b) < -1e-6) count += 1
    }
  }
  return count
}

function polygonArea(points) {
  let area = 0
  points.forEach((point, index) => {
    const next = points[(index + 1) % points.length]
    area += point.x * next.y - next.x * point.y
  })
  return Math.abs(area / 2)
}

test('centre line reports free stroke ends', () => {
  const ring = glyph([ringOuter], [ringHole])
  const open = glyph([cShape])
  assert.equal(ring.skeleton.terminals.length, 0, 'a closed ring has no stroke ends')
  assert.equal(open.skeleton.terminals.length, 2, 'the open ring ends twice')
  for (const tip of open.skeleton.terminals) {
    assert.ok(tip.point.x > 650, 'both ends sit at the opening on the right')
  }
})

test('counters are paired by where they sit in the glyph, not by their own bounding box', () => {
  const two = glyph([twoStoreyOuter], [upperHole, lowerHole])
  const one = glyph([hookShape], [upperHole])
  for (const [from, to] of [[two, one], [one, two]]) {
    const plan = planStructure(from, to)
    assert.equal(plan.holePairs.length, 1)
    assert.ok(plan.holePairs[0].fromCenter.y < 500 && plan.holePairs[0].toCenter.y < 500, 'upper counter pairs with upper counter')
    assert.equal(plan.ops.length, 1)
    assert.ok(plan.ops[0].center.y > 500, 'the lower counter is the one left over')
  }

  // Same counters in a different contour order still pair top with top.
  const shuffled = glyph([twoStoreyOuter], [lowerHole, upperHole])
  const pairs = planStructure(two, shuffled).holePairs
  assert.equal(pairs.length, 2)
  for (const pair of pairs) assert.ok(Math.abs(pair.fromCenter.y - pair.toCenter.y) < 1)
})

test('a loop whose partner is an open stroke opens at the matching side', () => {
  const two = glyph([twoStoreyOuter], [upperHole, lowerHole])
  const one = glyph([hookShape], [upperHole])
  const [op] = planStructure(two, one).ops
  assert.equal(op.type, 'open')
  assert.equal(op.side, 'from')
  // The hook is open on the left, so the cut crosses the left wall of the loop.
  assert.ok(op.a.x <= 251 && op.b.x >= 349 && op.b.x <= 351, `cut from x=${op.a.x} to x=${op.b.x}`)
  assert.ok(op.a.y > 560 && op.a.y < 800)

  const merged = openLoop(two.contours[0], two.contours[op.hole], op.a, op.b, op.gap)
  const drawn = merged.points.map((point) => ({ x: point.dx ?? point.x, y: point.dy ?? point.y }))
  // Joining the counter through a zero-width cut draws exactly the same ink.
  assert.ok(Math.abs(polygonArea(drawn) - (polygonArea(twoStoreyOuter) - polygonArea(lowerHole))) < 1)
  assert.equal(properCrossings(drawn), 0)

  // Analysed with the cut held open, the lower loop is an open stroke now.
  const opened = analyzeGlyph([merged, { points: upperHole, hole: true }])
  assert.equal(opened.contours.length, 2)
  assert.ok(opened.skeleton.terminals.length >= 1)
  assert.ok(Math.abs(polygonArea(opened.contours[0].points) - polygonArea(drawn)) < 1, 'but it is drawn closed')

  const aligned = alignContours(opened, 0, one, 0, { count: 96, curves: true })
  assert.ok(aligned, 'the opened outline matches the hook outline')
  assert.ok(aligned.curves)
  for (const amount of [0.25, 0.5, 0.75]) {
    const frame = aligned.fromPoints.map((point, index) => ({
      x: point.x + (aligned.points[index].x - point.x) * amount,
      y: point.y + (aligned.points[index].y - point.y) * amount
    }))
    assert.equal(properCrossings(frame), 0, `folded at ${amount}`)
  }
})

test('a counter with no partner and no opening shrinks to a point inside the other glyph', () => {
  const two = glyph([twoStoreyOuter], [upperHole, lowerHole])
  const solid = glyph([solidLower], [upperHole])
  const plan = planStructure(two, solid)
  assert.equal(plan.holePairs.length, 1)
  const [op] = plan.ops
  assert.equal(op.type, 'point')
  assert.ok(inside(op.target, solidLower) && !inside(op.target, upperHole), 'target must be inside the ink')
  assert.ok(op.target.y > 440, 'and on the side of the glyph the counter belongs to')
})

test('ring to open ring: the counter opens instead of floating', () => {
  const ring = textPath(fontFor([ringOuter, ringHole]), 'o')
  const open = textPath(fontFor([cShape]), 'o')

  for (const mapper of ['skeleton-corners', 'skeleton-curves']) {
    for (const [from, to] of [[ring, open], [open, ring]]) {
      const interpolator = buildTextInterpolator(from, to, 'union', mapper)
      const [structure] = interpolator.debug.map((glyph) => glyph.structure)
      assert.equal(structure.ops.length, 1)
      assert.equal(structure.ops[0].type, 'open')
      assert.ok(structure.branchPairs.length >= 1)

      // At the ring's own end the uncut ring is shown: outline plus counter.
      const closed = interpolator.interpolate(from === ring ? 0 : 100).glyphs[0]
      assert.equal(closed.fills.length, 1)
      assert.equal(closed.holes.length, 1)
      const areas = []
      for (const amount of [10, 25, 50, 75, 90]) {
        const frame = interpolator.interpolate(amount)
        assert.equal(frame.glyphs[0].fills.length, 1, 'one outline')
        assert.equal(frame.glyphs[0].holes.length, 0, 'and no separate counter left to float')
        const [glyph] = morphFramePaths(frame)
        assert.ok(!/NaN|Infinity/.test(glyph.fillPath))
        if (mapper === 'skeleton-corners') {
          const points = pointsFromPath(glyph.fillPath)
          assert.equal(properCrossings(points), 0, `${mapper} folded at ${amount}`)
          areas.push(polygonArea(points))
        }
      }
      if (mapper === 'skeleton-corners') {
        // The ink lost to the opening grows steadily with the amount of "c".
        const inkAt = (amount) => polygonArea(pointsFromPath(morphFramePaths(interpolator.interpolate(amount))[0].fillPath))
        const startInk = inkAt(1)
        const endInk = inkAt(99)
        const shrinking = from === ring ? areas : [...areas].reverse()
        for (let index = 1; index < shrinking.length; index += 1) {
          assert.ok(shrinking[index] < shrinking[index - 1], 'the opening widens as the mix moves to the open shape')
        }
        assert.ok(Math.abs(startInk - endInk) > 1000, 'the two end shapes differ by the opening')
        assert.ok(
          Math.abs(areas[2] - (startInk + endInk) / 2) < Math.abs(startInk - endInk) * 0.25,
          `half-way ink ${areas[2]} between ${startInk} and ${endInk}`
        )
      }
    }
  }
})

test('hole count mismatch keeps the extra counter inside the ink', () => {
  const two = textPath(fontFor([twoStoreyOuter, upperHole, lowerHole]), 'B')
  const one = textPath(fontFor([solidLower, upperHole]), 'B')
  const interpolator = buildTextInterpolator(two, one, 'union', 'skeleton-corners')

  for (const amount of [10, 50, 90]) {
    const frame = interpolator.interpolate(amount).glyphs[0]
    assert.equal(frame.fills.length, 1)
    assert.equal(frame.holes.length, 2)
    const outer = pointsFromPath(frame.fills[0])
    const holes = frame.holes.map(pointsFromPath)
    for (const points of holes) {
      assert.ok(points.every((point) => inside(point, outer) || Math.min(...outer.map((o) => Math.hypot(o.x - point.x, o.y - point.y))) < 1))
    }
    // The matched upper counter stays up, the extra one stays below it.
    const centers = holes.map((points) => points.reduce((sum, point) => sum + point.y, 0) / points.length).sort((a, b) => a - b)
    assert.ok(centers[0] < 400 && centers[1] > 500, `counter centres at ${centers}`)
  }
})
