import assert from 'node:assert/strict'
import { test } from 'node:test'
import { frameFor, measureOutline } from '../scripts/artifact-metrics.js'

const line = (a, b) => [a[0], a[1], a[0] + (b[0] - a[0]) / 3, a[1] + (b[1] - a[1]) / 3, a[0] + ((b[0] - a[0]) * 2) / 3, a[1] + ((b[1] - a[1]) * 2) / 3, b[0], b[1]]
const ring = (points) => points.map((point, index) => line(points[(index + points.length - 1) % points.length], point))

test('the detector sees a slit where seam edges do not meet, and none where they do', () => {
  // A bar cut across at x = 200 by a seam: down one side, up the other.
  const seam = (gap) => [ring([[0, 0], [200, 0], [200, 100], [200 + gap, 100], [200 + gap, 0], [400, 0], [400, 100], [0, 100]].map(([x, y]) => [x, y - 100]).reverse())]
  const closed = seam(0)
  const open = seam(3)
  const frame = frameFor([closed, open])
  const a = measureOutline(closed, frame)
  const b = measureOutline(open, frame)
  assert.equal(a.slitArea, 0)
  assert.ok(b.slitArea > 0, 'a 3-unit slit is seen')
  assert.ok(b.seam200 > a.seam200)
  assert.ok(Math.abs(a.inkArea - 40000) < 200)
})

test('the detector counts edges that cross', () => {
  const bowtie = [ring([[0, 0], [100, 100], [100, 0], [0, 100]])]
  const square = [ring([[0, 0], [100, 0], [100, 100], [0, 100]])]
  const frame = frameFor([bowtie, square])
  assert.equal(measureOutline(square, frame).crossings, 0)
  assert.equal(measureOutline(bowtie, frame).crossings, 1)
})
