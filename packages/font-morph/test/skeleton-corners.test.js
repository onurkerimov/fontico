import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildTextInterpolator,
  morphFramePaths,
  pointMappingOptions,
  textPath
} from '../src/index.js'
import {
  alignContours,
  analyzeGlyph,
  buildSkeleton,
  detectCorners,
  matchFeatures,
  spanWarp
} from '../src/skeleton-corners.js'

const sansI = [
  { x: 460, y: 100 }, { x: 540, y: 100 }, { x: 540, y: 900 }, { x: 460, y: 900 }
]
// Same stem with thin feet at both ends: 12 corners instead of 4.
const serifI = [
  { x: 390, y: 100 }, { x: 610, y: 100 }, { x: 610, y: 130 }, { x: 540, y: 130 },
  { x: 540, y: 870 }, { x: 610, y: 870 }, { x: 610, y: 900 }, { x: 390, y: 900 },
  { x: 390, y: 870 }, { x: 460, y: 870 }, { x: 460, y: 130 }, { x: 390, y: 130 }
]
const lShape = [
  { x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 700 }, { x: 700, y: 700 },
  { x: 700, y: 900 }, { x: 100, y: 900 }
]

function circle(cx, cy, radius, count = 240) {
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2
    return { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius }
  })
}

function fontForContours(contours) {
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

function pointsFromLinearPath(pathData) {
  const points = []
  const pattern = /[ML]\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/g
  let match = pattern.exec(pathData)

  while (match) {
    points.push({ x: Number(match[1]), y: Number(match[2]) })
    match = pattern.exec(pathData)
  }

  return points
}

function cross(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

// Counts proper crossings between non-adjacent edges.
function properSelfIntersections(points) {
  let count = 0

  for (let first = 0; first < points.length; first += 1) {
    const a = points[first]
    const b = points[(first + 1) % points.length]

    for (let second = first + 2; second < points.length; second += 1) {
      if (first === 0 && second === points.length - 1) continue
      const c = points[second]
      const d = points[(second + 1) % points.length]
      const d1 = cross(a, b, c)
      const d2 = cross(a, b, d)
      const d3 = cross(c, d, a)
      const d4 = cross(c, d, b)
      if (d1 * d2 < -1e-9 && d3 * d4 < -1e-9) count += 1
    }
  }

  return count
}

function nearest(points, target) {
  return Math.min(...points.map((point) => Math.hypot(point.x - target.x, point.y - target.y)))
}

test('skeleton-corners mapper is offered in the UI options', () => {
  assert.ok(pointMappingOptions.some((option) => (
    option.value === 'skeleton-corners' && option.label === 'Skeleton corners'
  )))
})

test('detectCorners finds convex and concave corners and ignores smooth curves', () => {
  const rectangle = detectCorners(sansI, { size: 800 })
  const rectangleCorners = rectangle.features.filter((feature) => feature.kind === 'corner')
  assert.equal(rectangleCorners.length, 4)
  assert.ok(rectangleCorners.every((corner) => corner.convex))
  assert.ok(rectangleCorners.every((corner) => Math.abs(corner.angle - Math.PI / 2) < 0.05))
  for (const corner of sansI) {
    assert.ok(nearest(rectangleCorners.map((feature) => feature.point), corner) < 1e-6)
  }
  // "out" points away from the ink: the top-left corner looks up and left.
  const topLeft = rectangleCorners.find((corner) => corner.point.x === 460 && corner.point.y === 100)
  assert.ok(topLeft.out.x < -0.5 && topLeft.out.y < -0.5)

  const lCorners = detectCorners(lShape, { size: 800 }).features.filter((feature) => feature.kind === 'corner')
  assert.equal(lCorners.length, 6)
  assert.equal(lCorners.filter((corner) => !corner.convex).length, 1)
  const inner = lCorners.find((corner) => !corner.convex)
  assert.deepEqual({ x: inner.point.x, y: inner.point.y }, { x: 300, y: 700 })
  assert.ok(inner.out.x > 0.5 && inner.out.y < -0.5, 'concave corner should point into the notch')

  // Orientation of the polyline must not change the classification.
  const reversed = detectCorners([...lShape].reverse(), { size: 800 }).features
    .filter((feature) => feature.kind === 'corner')
  assert.equal(reversed.filter((corner) => !corner.convex).length, 1)

  const round = detectCorners(circle(500, 500, 300), { size: 600 })
  assert.equal(round.features.filter((feature) => feature.kind === 'corner').length, 0)
  assert.equal(round.features.filter((feature) => feature.kind === 'extremum').length, 4)

  // A counter (hole) flips what counts as convex for the ink.
  const holeCorners = detectCorners(sansI, { size: 800, hole: true }).features
  assert.ok(holeCorners.every((corner) => !corner.convex))
})

test('buildSkeleton thins a stem to its centre line and prunes thin serif feet', () => {
  const sans = buildSkeleton([{ points: sansI, hole: false }])
  assert.equal(sans.branches.length, 1)
  const stem = sans.branches[0]
  assert.ok(stem.points.every((point) => Math.abs(point.x - 500) < 12), 'centre line should follow the stem axis')
  assert.ok(stem.length > 600)
  assert.ok(Math.abs(stem.radius - 40) < 8, `stroke radius ${stem.radius}`)

  const serif = buildSkeleton([{ points: serifI, hole: false }])
  assert.equal(serif.branches.length, 1, 'thin feet must not become strokes of their own')
  assert.ok(serif.branches[0].points.every((point) => Math.abs(point.x - 500) < 14))

  // A ring keeps a closed centre line between the outer contour and the hole.
  const ring = buildSkeleton([
    { points: circle(500, 500, 300), hole: false },
    { points: circle(500, 500, 200), hole: true }
  ])
  assert.equal(ring.branches.length, 1)
  assert.equal(ring.branches[0].closed, true)
  for (const point of ring.branches[0].points) {
    const radius = Math.hypot(point.x - 500, point.y - 500)
    assert.ok(Math.abs(radius - 250) < 15, `ring centre line radius ${radius}`)
  }

  assert.equal(buildSkeleton([{ points: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }], hole: false }]), null)
})

test('skeleton-relative pairing matches sans corners to the serif stem ends and leaves extra serif corners unmatched', () => {
  const serif = analyzeGlyph([{ points: serifI, hole: false }])
  const sans = analyzeGlyph([{ points: sansI, hole: false }])
  const serifCorners = serif.contours[0].features
  const sansCorners = sans.contours[0].features
  assert.equal(serifCorners.length, 12)
  assert.equal(sansCorners.length, 4)

  // Every serif corner is described relative to the one stem stroke: foot
  // corners sit at an end of the stroke and far outside its radius.
  for (const corner of serifCorners) {
    assert.equal(corner.skeleton.branch, serif.skeleton.branches[0].id)
    const atEnd = corner.skeleton.t < 0.1 || corner.skeleton.t > 0.9
    assert.ok(atEnd, `corner at t=${corner.skeleton.t} should belong to a stroke end`)
  }
  const tip = serifCorners.find((corner) => corner.point.x === 390 && corner.point.y === 900)
  assert.ok(Math.hypot(tip.skeleton.offset.x, tip.skeleton.offset.y) > 2, 'foot tip lies well outside the stroke')

  const pairs = matchFeatures(sansCorners, serifCorners)
  assert.equal(pairs.length, 4)
  const expected = new Map([
    ['460,100', '390,100'],
    ['540,100', '610,100'],
    ['540,900', '610,900'],
    ['460,900', '390,900']
  ])
  for (const pair of pairs) {
    const from = sansCorners[pair.from].point
    const to = serifCorners[pair.to].point
    assert.equal(`${to.x},${to.y}`, expected.get(`${from.x},${from.y}`), `sans corner ${from.x},${from.y}`)
  }

  const aligned = alignContours(serif, 0, sans, 0, { count: 96 })
  assert.ok(aligned)
  assert.equal(aligned.anchors, 4)
  assert.equal(aligned.unmatchedFrom.length, 8)
  assert.equal(aligned.unmatchedTo.length, 0)
  assert.equal(aligned.fromPoints.length, aligned.points.length)

  // Both end shapes keep every corner exactly.
  for (const corner of serifI) assert.ok(nearest(aligned.fromPoints, corner) < 1e-6)
  for (const corner of sansI) assert.ok(nearest(aligned.points, corner) < 1e-6)

  // Unmatched serif corners collapse onto the stem side next to their matched
  // neighbour instead of travelling to an unrelated place.
  aligned.fromPoints.forEach((point, index) => {
    const isSerifCorner = serifI.some((corner) => Math.hypot(corner.x - point.x, corner.y - point.y) < 1e-6)
    if (!isSerifCorner) return
    const target = aligned.points[index]
    assert.ok(Math.abs(target.y - point.y) < 140, `corner ${point.x},${point.y} travelled to y=${target.y}`)
    assert.equal(point.x < 500, target.x < 500, `corner ${point.x},${point.y} switched stem side`)
  })

  for (const amount of [0.25, 0.5, 0.75]) {
    const frame = aligned.fromPoints.map((point, index) => ({
      x: point.x + (aligned.points[index].x - point.x) * amount,
      y: point.y + (aligned.points[index].y - point.y) * amount
    }))
    assert.equal(properSelfIntersections(frame), 0, `folded at ${amount}`)
    // Half-way the feet are half as long.
    const width = Math.max(...frame.map((point) => point.x)) - Math.min(...frame.map((point) => point.x))
    assert.ok(Math.abs(width - (220 - 140 * amount)) < 2, `width ${width} at ${amount}`)
  }
})

test('skeleton-corners mapper produces valid frames end to end', () => {
  const dot = circle(500, 20, 45, 16).map((point) => ({ x: Math.round(point.x), y: Math.round(point.y) }))
  const serif = textPath(fontForContours([serifI, dot]), 'i')
  const sans = textPath(fontForContours([dot, sansI]), 'i')
  const serifCorners = pointsFromLinearPath(serif.glyphs[0].d)
  const sansCorners = pointsFromLinearPath(sans.glyphs[0].d)

  for (const mode of ['union', 'raw']) {
    const interpolator = buildTextInterpolator(serif, sans, mode, 'skeleton-corners')
    assert.equal(interpolator.diagnostics.mapper, 'skeleton-corners')
    assert.ok(interpolator.diagnostics.skeletonPartCount >= 1, 'stem should use the skeleton mapping')

    for (const amount of [0, 10, 25, 50, 75, 90, 100]) {
      const [glyph] = morphFramePaths(interpolator.interpolate(amount))
      assert.ok(glyph?.fillPath)
      assert.ok(!/NaN|Infinity/.test(glyph.fillPath))
      const fills = interpolator.interpolate(amount).glyphs[0].fills
      assert.equal(fills.length, 2)
      for (const fill of fills) {
        const ring = pointsFromLinearPath(fill)
        assert.ok(ring.length >= 3)
        assert.equal(properSelfIntersections(ring), 0, `${mode} folded at ${amount}`)
      }
    }

    const start = interpolator.interpolate(0).glyphs[0].fills.flatMap(pointsFromLinearPath)
    const end = interpolator.interpolate(100).glyphs[0].fills.flatMap(pointsFromLinearPath)
    for (const corner of serifCorners.slice(0, 12)) assert.ok(nearest(start, corner) < 0.05, `${mode} start lost a corner`)
    for (const corner of sansCorners.slice(-4)) assert.ok(nearest(end, corner) < 0.05, `${mode} end lost a corner`)
  }
})

test('skeleton-corners mapper falls back instead of throwing on degenerate input', () => {
  const tiny = [{ x: 500, y: 500 }, { x: 500.001, y: 500 }, { x: 500, y: 500.001 }]
  const blob = textPath(fontForContours([circle(500, 500, 300, 12)]), 'o')
  const speck = textPath(fontForContours([tiny]), 'o')
  const stem = textPath(fontForContours([sansI]), 'i')
  const two = textPath(fontForContours([sansI]), 'ii')

  for (const [from, to] of [[blob, speck], [speck, stem], [stem, blob], [stem, two], [two, stem]]) {
    const interpolator = buildTextInterpolator(from, to, 'union', 'skeleton-corners')
    for (const amount of [0, 50, 100]) {
      const frame = interpolator.interpolate(amount)
      const paths = morphFramePaths(frame)
      assert.ok(paths.length >= 1)
      assert.ok(paths.every((glyph) => !/NaN|Infinity/.test(glyph.fillPath)))
    }
  }
})

test('a slab serif shrinks as a slab instead of flaring the stem into a wedge', () => {
  const stem = [{ x: 460, y: 100 }, { x: 540, y: 100 }, { x: 540, y: 900 }, { x: 460, y: 900 }]
  const slab = [
    { x: 460, y: 100 }, { x: 540, y: 100 }, { x: 540, y: 780 }, { x: 620, y: 780 },
    { x: 620, y: 900 }, { x: 380, y: 900 }, { x: 380, y: 780 }, { x: 460, y: 780 }
  ]
  const from = analyzeGlyph([{ points: slab, hole: false }])
  const to = analyzeGlyph([{ points: stem, hole: false }])
  const aligned = alignContours(from, 0, to, 0, { count: 96 })
  assert.equal(aligned.anchors, 4)

  // The top edge of each foot has no counterpart on the plain stem: it is
  // collapsed onto one point of the stem side, at the height of the foot.
  aligned.fromPoints.forEach((point, index) => {
    if (Math.abs(point.y - 780) > 1e-6 || Math.abs(point.x - 500) < 40 - 1e-6) return
    const target = aligned.points[index]
    assert.ok(Math.abs(target.y - 780) < 25, `foot top at x=${point.x} lands at y=${target.y}`)
  })

  for (const amount of [0.25, 0.5, 0.75]) {
    const frame = aligned.fromPoints.map((point, index) => ({
      x: point.x + (aligned.points[index].x - point.x) * amount,
      y: point.y + (aligned.points[index].y - point.y) * amount
    }))
    assert.equal(properSelfIntersections(frame), 0)
    // Every edge of the in-between shape is still (nearly) upright or level.
    frame.forEach((point, index) => {
      const next = frame[(index + 1) % frame.length]
      const dx = Math.abs(next.x - point.x)
      const dy = Math.abs(next.y - point.y)
      if (Math.hypot(dx, dy) < 4) return
      assert.ok(Math.min(dx, dy) / Math.max(dx, dy) < 0.2, `slanted edge ${point.x},${point.y} -> ${next.x},${next.y} at ${amount}`)
    })
    const width = Math.max(...frame.map((point) => point.x)) - Math.min(...frame.map((point) => point.x))
    assert.ok(Math.abs(width - (240 - 160 * amount)) < 2, `foot width ${width} at ${amount}`)
  }
})

test('spanWarp leaves matching spans alone and collapses a one-sided detour', () => {
  const stem = [{ x: 460, y: 100 }, { x: 540, y: 100 }, { x: 540, y: 900 }, { x: 460, y: 900 }]
  const slab = [
    { x: 460, y: 100 }, { x: 540, y: 100 }, { x: 540, y: 780 }, { x: 620, y: 780 },
    { x: 620, y: 900 }, { x: 380, y: 900 }, { x: 380, y: 780 }, { x: 460, y: 780 }
  ]
  const plain = analyzeGlyph([{ points: stem, hole: false }]).contours[0]
  const footed = analyzeGlyph([{ points: slab, hole: false }]).contours[0]

  // Right side, top corner to bottom corner: 800 long on the stem,
  // 680 + 80 + 120 on the slab serif.
  const same = spanWarp(plain, 80, 800, plain, 80, 800)
  assert.deepEqual(same.a, [0, 1])
  assert.deepEqual(same.b, [0, 1])

  const warp = spanWarp(footed, 80, 880, plain, 80, 800)
  assert.ok(warp.a.length > 2, 'the foot top edge is a detour')
  const flat = warp.a.findIndex((value, index) => index > 0 && warp.b[index] === warp.b[index - 1] && value > warp.a[index - 1])
  assert.ok(flat > 0)
  // The collapsed stretch is exactly the level edge between the two corners.
  assert.ok(Math.abs(warp.a[flat - 1] - 680 / 880) < 1e-9)
  assert.ok(Math.abs(warp.a[flat] - 760 / 880) < 1e-9)
  for (let index = 1; index < warp.a.length; index += 1) {
    assert.ok(warp.a[index] >= warp.a[index - 1] && warp.b[index] >= warp.b[index - 1], 'monotone')
  }
})
