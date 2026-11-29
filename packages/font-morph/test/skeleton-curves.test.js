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
  curvesToPath,
  interpolateCurves
} from '../src/skeleton-corners.js'

const KAPPA = 0.5522847498

const sansI = [
  { x: 460, y: 100 }, { x: 540, y: 100 }, { x: 540, y: 900 }, { x: 460, y: 900 }
]
const serifI = [
  { x: 390, y: 100 }, { x: 610, y: 100 }, { x: 610, y: 130 }, { x: 540, y: 130 },
  { x: 540, y: 870 }, { x: 610, y: 870 }, { x: 610, y: 900 }, { x: 390, y: 900 },
  { x: 390, y: 870 }, { x: 460, y: 870 }, { x: 460, y: 130 }, { x: 390, y: 130 }
]

function line(a, b) {
  return [
    a.x, a.y,
    a.x + (b.x - a.x) / 3, a.y + (b.y - a.y) / 3,
    a.x + ((b.x - a.x) * 2) / 3, a.y + ((b.y - a.y) * 2) / 3,
    b.x, b.y
  ]
}

// Four cubic arcs, starting at the right-most point.
function ellipseCurves(cx, cy, rx, ry) {
  const kx = rx * KAPPA
  const ky = ry * KAPPA
  return [
    [cx + rx, cy, cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry],
    [cx, cy + ry, cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy],
    [cx - rx, cy, cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry],
    [cx, cy - ry, cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy]
  ]
}

// A "D": straight stem on the left, one smooth bowl made of two arcs.
function bowlCurves(left, top, bottom, reach) {
  const middle = (top + bottom) / 2
  const ry = (bottom - top) / 2
  return [
    line({ x: left, y: bottom }, { x: left, y: top }),
    [left, top, left + reach * KAPPA, top, left + reach, middle - ry * KAPPA, left + reach, middle],
    [left + reach, middle, left + reach, middle + ry * KAPPA, left + reach * KAPPA, bottom, left, bottom]
  ]
}

function pointOnCubic(curve, t) {
  const u = 1 - t
  return {
    x: u * u * u * curve[0] + 3 * u * u * t * curve[2] + 3 * u * t * t * curve[4] + t * t * t * curve[6],
    y: u * u * u * curve[1] + 3 * u * u * t * curve[3] + 3 * u * t * t * curve[5] + t * t * t * curve[7]
  }
}

function isStraight(curve) {
  const cross = (px, py) => (curve[6] - curve[0]) * (py - curve[1]) - (curve[7] - curve[1]) * (px - curve[0])
  const length = Math.hypot(curve[6] - curve[0], curve[7] - curve[1]) || 1
  return Math.abs(cross(curve[2], curve[3])) / length < 1e-6 && Math.abs(cross(curve[4], curve[5])) / length < 1e-6
}

// Mirrors what the engine hands to analyzeGlyph: a dense polyline whose
// vertices remember their source curve and curve time, plus the curves.
function contourFromCurves(curves, hole = false) {
  const points = []
  curves.forEach((curve, seg) => {
    const pieces = isStraight(curve) ? 1 : 16
    for (let piece = 0; piece < pieces; piece += 1) {
      points.push({ ...pointOnCurveStart(curve, piece / pieces), seg, t: piece / pieces })
    }
  })
  return { points, curves, hole }
}

function pointOnCurveStart(curve, t) {
  return t === 0 ? { x: curve[0], y: curve[1] } : pointOnCubic(curve, t)
}

function direction(x, y) {
  const length = Math.hypot(x, y)
  return length > 1e-9 ? { x: x / length, y: y / length } : null
}

function endDirection(piece) {
  return direction(piece[6] - piece[4], piece[7] - piece[5]) ?? direction(piece[6] - piece[0], piece[7] - piece[1])
}

function startDirection(piece) {
  return direction(piece[2] - piece[0], piece[3] - piece[1]) ?? direction(piece[6] - piece[0], piece[7] - piece[1])
}

// Turning angle in degrees at the joint before each piece.
function jointAngles(pieces) {
  return pieces.map((piece, index) => {
    const incoming = endDirection(pieces[(index - 1 + pieces.length) % pieces.length])
    const outgoing = startDirection(piece)
    if (!incoming || !outgoing) return 0
    const dot = Math.max(-1, Math.min(1, incoming.x * outgoing.x + incoming.y * outgoing.y))
    return (Math.acos(dot) * 180) / Math.PI
  })
}

function assertClosed(pieces) {
  pieces.forEach((piece, index) => {
    const previous = pieces[(index - 1 + pieces.length) % pieces.length]
    assert.ok(Math.hypot(piece[0] - previous[6], piece[1] - previous[7]) < 1e-6, `gap before piece ${index}`)
  })
}

function nearestStart(pieces, target) {
  return Math.min(...pieces.map((piece) => Math.hypot(piece[0] - target.x, piece[1] - target.y)))
}

function fontForCommands(commands) {
  return {
    unitsPerEm: 1000,
    charToGlyph: () => ({ index: 1, advanceWidth: 1000, getPath: () => ({ commands }) }),
    getKerningValue: () => 0
  }
}

function commandsFromCurves(curves) {
  return [
    { type: 'M', x: curves[0][0], y: curves[0][1] },
    ...curves.map((curve) => (isStraight(curve)
      ? { type: 'L', x: curve[6], y: curve[7] }
      : { type: 'C', x1: curve[2], y1: curve[3], x2: curve[4], y2: curve[5], x: curve[6], y: curve[7] })),
    { type: 'Z' }
  ]
}

function cubicsFromPath(pathData) {
  const numbers = (text) => text.trim().split(/[\s,]+/).map(Number)
  const [moveText, ...rest] = pathData.replace(/Z\s*$/, '').split('C')
  let [x, y] = numbers(moveText.replace('M', ''))
  return rest.map((text) => {
    const values = numbers(text)
    const piece = [x, y, ...values]
    x = values[4]
    y = values[5]
    return piece
  })
}

test('skeleton-curves mapper is offered next to skeleton-corners', () => {
  assert.ok(pointMappingOptions.some((option) => (
    option.value === 'skeleton-curves' && option.label === 'Skeleton curves'
  )))
  assert.ok(pointMappingOptions.some((option) => option.value === 'skeleton-corners'))
})

test('curve output reproduces both end shapes and keeps corners as hard nodes', () => {
  const serif = analyzeGlyph([{ points: serifI, hole: false }])
  const sans = analyzeGlyph([{ points: sansI, hole: false }])
  const aligned = alignContours(serif, 0, sans, 0, { count: 96, curves: true })
  assert.ok(aligned.curves)
  const { fromCurves, toCurves, smooth } = aligned.curves
  assert.equal(fromCurves.length, toCurves.length)
  assert.equal(smooth.length, fromCurves.length)

  const start = interpolateCurves(aligned.curves, 0)
  const end = interpolateCurves(aligned.curves, 1)
  assertClosed(start)
  assertClosed(end)
  for (const corner of serifI) assert.ok(nearestStart(start, corner) < 1e-6, 'serif corner missing at t=0')
  for (const corner of sansI) assert.ok(nearestStart(end, corner) < 1e-6, 'sans corner missing at t=1')
  assert.ok(start.every(isStraight) && end.every(isStraight), 'straight outlines must stay straight')

  // No joint that is a corner in either outline may be smoothed over.
  const startAngles = jointAngles(start)
  const endAngles = jointAngles(end)
  smooth.forEach((flag, index) => {
    if (flag) assert.ok(startAngles[index] < 4 && endAngles[index] < 4, `joint ${index} is not smooth in both`)
  })

  const middle = interpolateCurves(aligned.curves, 0.5)
  assertClosed(middle)
  assert.ok(middle.every(isStraight), 'half-way between two polygons is still a polygon')
  const middleAngles = jointAngles(middle)
  // The four matched stem-end corners stay right angles all the way.
  assert.equal(middleAngles.filter((angle) => Math.abs(angle - 90) < 1).length >= 4, true)
  const xs = middle.map((piece) => piece[0])
  assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - 150) < 2, 'feet should be half as long half-way')
})

test('curve output stays smooth between two round shapes', () => {
  const round = analyzeGlyph([contourFromCurves(ellipseCurves(500, 500, 300, 300))])
  const tall = analyzeGlyph([contourFromCurves(ellipseCurves(520, 480, 180, 340))])
  const aligned = alignContours(round, 0, tall, 0, { count: 96, curves: true })
  assert.ok(aligned?.curves, 'extrema should anchor the round shapes')
  assert.ok(aligned.curves.smooth.every(Boolean), 'every joint of a round shape is smooth')

  // End shapes are the source curves themselves, not a polygon through them.
  for (const [amount, cx, cy, rx, ry] of [[0, 500, 500, 300, 300], [1, 520, 480, 180, 340]]) {
    for (const piece of interpolateCurves(aligned.curves, amount)) {
      for (const t of [0, 0.3, 0.7, 1]) {
        const point = pointOnCubic(piece, t)
        const radial = Math.hypot((point.x - cx) / rx, (point.y - cy) / ry)
        assert.ok(Math.abs(radial - 1) < 0.002, `off the source curve by ${radial - 1} at amount ${amount}`)
      }
    }
  }

  for (const amount of [0.1, 0.33, 0.5, 0.8]) {
    const pieces = interpolateCurves(aligned.curves, amount)
    assertClosed(pieces)
    assert.ok(Math.max(...jointAngles(pieces)) < 0.5, `kink of ${Math.max(...jointAngles(pieces))} degrees at ${amount}`)
    assert.ok(pieces.some((piece) => !isStraight(piece)))
    // The in-between shape is the in-between ellipse, not a faceted or lumpy one.
    const rx = 300 + (180 - 300) * amount
    const ry = 300 + (340 - 300) * amount
    const cx = 500 + 20 * amount
    const cy = 500 - 20 * amount
    for (const piece of pieces) {
      const point = pointOnCubic(piece, 0.5)
      const radial = Math.hypot((point.x - cx) / rx, (point.y - cy) / ry)
      assert.ok(Math.abs(radial - 1) < 0.02, `radial error ${radial - 1} at ${amount}`)
    }
  }

  // Neighbouring frames differ by a small step everywhere (no jitter).
  const a = interpolateCurves(aligned.curves, 0.5)
  const b = interpolateCurves(aligned.curves, 0.51)
  a.forEach((piece, index) => {
    for (let k = 0; k < 8; k += 1) assert.ok(Math.abs(piece[k] - b[index][k]) < 3)
  })
})

test('curve output keeps corners crisp and bowls smooth on a mixed shape', () => {
  const narrow = analyzeGlyph([contourFromCurves(bowlCurves(300, 150, 850, 260))])
  const wide = analyzeGlyph([contourFromCurves(bowlCurves(260, 120, 880, 420))])
  const aligned = alignContours(narrow, 0, wide, 0, { count: 96, curves: true })
  assert.ok(aligned?.curves)
  assert.ok(aligned.pairs.filter((pair) => pair.from.kind === 'corner').length >= 2)

  for (const amount of [0, 0.5, 1]) {
    const pieces = interpolateCurves(aligned.curves, amount)
    assertClosed(pieces)
    const angles = jointAngles(pieces)
    const corners = angles.filter((angle) => angle > 60)
    assert.equal(corners.length, 2, `expected the two stem corners at ${amount}, got ${corners.length}`)
    assert.ok(corners.every((angle) => Math.abs(angle - 90) < 2), 'stem corners stay right angles')
    assert.ok(angles.filter((angle) => angle <= 60).every((angle) => angle < 1), `bowl kinked at ${amount}`)
  }
})

test('skeleton-curves mapper renders cubic outlines end to end', () => {
  const from = textPath(fontForCommands(commandsFromCurves(bowlCurves(300, 150, 850, 260))), 'D')
  const to = textPath(fontForCommands(commandsFromCurves(bowlCurves(260, 120, 880, 420))), 'D')

  for (const mode of ['union', 'raw']) {
    const interpolator = buildTextInterpolator(from, to, mode, 'skeleton-curves')
    assert.equal(interpolator.diagnostics.mapper, 'skeleton-curves')
    assert.equal(interpolator.diagnostics.curvePartCount, 1)
    assert.ok(interpolator.debug, 'overlay data is shared with skeleton-corners')

    for (const amount of [0, 25, 50, 75, 100]) {
      const [glyph] = morphFramePaths(interpolator.interpolate(amount))
      assert.match(glyph.fillPath, /^M[-\d. ]+( C[-\d. ]+)+ Z$/)
      assert.ok(!/NaN|Infinity/.test(glyph.fillPath))
      const pieces = cubicsFromPath(glyph.fillPath)
      assert.ok(pieces.some((piece) => !isStraight(piece)), 'bowl must be drawn with real curves')
      assert.equal(jointAngles(pieces).filter((angle) => angle > 60).length, 2)
    }

    // The polyline mapper needs many more nodes for a rougher outline.
    const polyline = buildTextInterpolator(from, to, mode, 'skeleton-corners')
    const curveNodes = cubicsFromPath(morphFramePaths(interpolator.interpolate(50))[0].fillPath).length
    const polylineNodes = (morphFramePaths(polyline.interpolate(50))[0].fillPath.match(/L/g) ?? []).length
    assert.ok(curveNodes < polylineNodes, `${curveNodes} cubic pieces vs ${polylineNodes} polyline points`)
  }
})

test('skeleton-curves falls back without throwing when no curve mapping exists', () => {
  const tiny = [{ type: 'M', x: 500, y: 500 }, { type: 'L', x: 500.001, y: 500 }, { type: 'L', x: 500, y: 500.001 }, { type: 'Z' }]
  const speck = textPath(fontForCommands(tiny), 'o')
  const bowl = textPath(fontForCommands(commandsFromCurves(bowlCurves(300, 150, 850, 260))), 'D')
  const two = textPath(fontForCommands(commandsFromCurves(bowlCurves(300, 150, 850, 260))), 'DD')

  for (const [from, to] of [[speck, bowl], [bowl, speck], [bowl, two], [two, bowl]]) {
    const interpolator = buildTextInterpolator(from, to, 'union', 'skeleton-curves')
    for (const amount of [0, 50, 100]) {
      const paths = morphFramePaths(interpolator.interpolate(amount))
      assert.ok(paths.length >= 1)
      assert.ok(paths.every((glyph) => !/NaN|Infinity/.test(glyph.fillPath)))
    }
  }

  assert.equal(curvesToPath([]), '')
})
