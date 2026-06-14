import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildTextInterpolator,
  morphFramePaths,
  parseFont,
  pointMappingOptions,
  textPath
} from '../src/index.js'

const fontUrls = {
  encodeSans: 'https://raw.githubusercontent.com/google/fonts/main/ofl/encodesans/EncodeSans%5Bwdth,wght%5D.ttf',
  abeezee: 'https://raw.githubusercontent.com/google/fonts/main/ofl/abeezee/ABeeZee-Regular.ttf'
}

async function loadFont(url) {
  const response = await fetch(url)
  assert.equal(response.ok, true, `Could not fetch ${url}`)
  return parseFont(await response.arrayBuffer())
}

function pointsFromLinearPath(pathData) {
  const points = []
  const pattern = /[ML](-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g
  let match = pattern.exec(pathData)

  while (match) {
    points.push({ x: Number(match[1]), y: Number(match[2]) })
    match = pattern.exec(pathData)
  }

  return points
}

function orientation(a, b, c) {
  const value = (b.y - a.y) * (c.x - b.x) - (b.x - a.x) * (c.y - b.y)
  if (Math.abs(value) < 1e-6) return 0
  return value > 0 ? 1 : 2
}

function onSegment(a, b, c) {
  return (
    b.x <= Math.max(a.x, c.x) + 1e-6 &&
    b.x + 1e-6 >= Math.min(a.x, c.x) &&
    b.y <= Math.max(a.y, c.y) + 1e-6 &&
    b.y + 1e-6 >= Math.min(a.y, c.y)
  )
}

function segmentsIntersect(a, b, c, d) {
  const o1 = orientation(a, b, c)
  const o2 = orientation(a, b, d)
  const o3 = orientation(c, d, a)
  const o4 = orientation(c, d, b)

  if (o1 !== o2 && o3 !== o4) return true
  if (o1 === 0 && onSegment(a, c, b)) return true
  if (o2 === 0 && onSegment(a, d, b)) return true
  if (o3 === 0 && onSegment(c, a, d)) return true
  if (o4 === 0 && onSegment(c, b, d)) return true
  return false
}

function nearlySamePoint(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y) < 1e-4
}

function selfIntersections(points) {
  let count = 0

  for (let aIndex = 0; aIndex < points.length; aIndex += 1) {
    const aStart = points[aIndex]
    const aEnd = points[(aIndex + 1) % points.length]

    for (let bIndex = aIndex + 1; bIndex < points.length; bIndex += 1) {
      const adjacent = (
        bIndex === aIndex ||
        bIndex === (aIndex + 1) % points.length ||
        aIndex === (bIndex + 1) % points.length
      )
      const sharesEndpoint = (
        nearlySamePoint(aStart, points[bIndex]) ||
        nearlySamePoint(aStart, points[(bIndex + 1) % points.length]) ||
        nearlySamePoint(aEnd, points[bIndex]) ||
        nearlySamePoint(aEnd, points[(bIndex + 1) % points.length])
      )

      if (!adjacent && !sharesEndpoint && segmentsIntersect(aStart, aEnd, points[bIndex], points[(bIndex + 1) % points.length])) {
        count += 1
      }
    }
  }

  return count
}

function boundsFor(points) {
  const xs = points.map((point) => point.x)
  const ys = points.map((point) => point.y)

  return {
    x1: Math.min(...xs),
    y1: Math.min(...ys),
    x2: Math.max(...xs),
    y2: Math.max(...ys)
  }
}

function assertWithinBounds(points, bounds, padding, label) {
  for (const point of points) {
    assert.ok(point.x >= bounds.x1 - padding, `${label} exceeded left bound`)
    assert.ok(point.x <= bounds.x2 + padding, `${label} exceeded right bound`)
    assert.ok(point.y >= bounds.y1 - padding, `${label} exceeded top bound`)
    assert.ok(point.y <= bounds.y2 + padding, `${label} exceeded bottom bound`)
  }
}

function glyphRings(frame) {
  const [glyph] = morphFramePaths(frame)
  assert.ok(glyph?.fillPath)

  return {
    outer: pointsFromLinearPath(glyph.fillPath),
    hole: glyph.holePath ? pointsFromLinearPath(glyph.holePath) : []
  }
}

function syntheticOrderPair() {
  const from = textPath({
    unitsPerEm: 1000,
    charToGlyph: () => ({
      index: 1,
      advanceWidth: 1000,
      getPath: () => ({
        commands: [
          { type: 'M', x: 90, y: 880 },
          { type: 'L', x: 135, y: 120 },
          { type: 'L', x: 500, y: 80 },
          { type: 'L', x: 890, y: 170 },
          { type: 'L', x: 835, y: 850 },
          { type: 'L', x: 525, y: 720 },
          { type: 'L', x: 250, y: 910 },
          { type: 'Z' }
        ]
      })
    }),
    getKerningValue: () => 0
  }, 'a')
  const to = textPath({
    unitsPerEm: 1000,
    charToGlyph: () => ({
      index: 1,
      advanceWidth: 1000,
      getPath: () => ({
        commands: [
          { type: 'M', x: 525, y: 720 },
          { type: 'L', x: 835, y: 850 },
          { type: 'L', x: 890, y: 170 },
          { type: 'L', x: 500, y: 80 },
          { type: 'L', x: 135, y: 120 },
          { type: 'L', x: 90, y: 880 },
          { type: 'L', x: 250, y: 910 },
          { type: 'Z' }
        ]
      })
    }),
    getKerningValue: () => 0
  }, 'a')

  return { from, to }
}

test('fit mappers are available', () => {
  assert.ok(pointMappingOptions.some((option) => option.value === 'fit-shape' && option.label === 'Fit shape'))
  assert.ok(pointMappingOptions.some((option) => option.value === 'fit-dtw' && option.label === 'Fit DTW'))
  assert.ok(pointMappingOptions.some((option) => option.value === 'dtw-winding' && option.label === 'DTW winding'))
})

test('fit mappers handle Encode Sans to ABeeZee lowercase a without folds', async () => {
  const [encodeSans, abeezee] = await Promise.all([
    loadFont(fontUrls.encodeSans),
    loadFont(fontUrls.abeezee)
  ])
  const from = textPath(encodeSans, 'a')
  const to = textPath(abeezee, 'a')

  for (const mapper of ['fit-shape', 'fit-dtw', 'dtw-winding']) {
    const interpolator = buildTextInterpolator(from, to, 'raw', mapper)
    assert.equal(interpolator.diagnostics.mapper, mapper)

    for (const amount of [0, 10, 25, 50, 75, 90, 100]) {
      const { outer, hole } = glyphRings(interpolator.interpolate(amount))
      assert.equal(selfIntersections(outer), 0, `${mapper} outer folded at ${amount}`)
      assert.equal(selfIntersections(hole), 0, `${mapper} hole folded at ${amount}`)
    }
  }
})

test('fit mappers avoid midpoint explosion when contour order differs', () => {
  const { from, to } = syntheticOrderPair()

  for (const mapper of ['fit-shape', 'fit-dtw', 'dtw-winding', 'winding-safe']) {
    const interpolator = buildTextInterpolator(from, to, 'raw', mapper)
    const start = glyphRings(interpolator.interpolate(0)).outer
    const end = glyphRings(interpolator.interpolate(100)).outer
    const middle = glyphRings(interpolator.interpolate(50)).outer
    const startBounds = boundsFor(start)
    const endBounds = boundsFor(end)
    const envelope = {
      x1: Math.min(startBounds.x1, endBounds.x1),
      y1: Math.min(startBounds.y1, endBounds.y1),
      x2: Math.max(startBounds.x2, endBounds.x2),
      y2: Math.max(startBounds.y2, endBounds.y2)
    }

    assert.equal(selfIntersections(middle), 0, `${mapper} midpoint folded`)
    assertWithinBounds(middle, envelope, 35, `${mapper} midpoint`)
  }
})
