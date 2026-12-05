import assert from 'node:assert/strict'
import { test } from 'node:test'
import { alignGlyphs, analyzeGlyph, fitAlignment } from '../src/skeleton-corners.js'

// A "T": top bar and stem.
const tee = [
  { x: 200, y: 200 }, { x: 800, y: 200 }, { x: 800, y: 300 }, { x: 550, y: 300 },
  { x: 550, y: 900 }, { x: 450, y: 900 }, { x: 450, y: 300 }, { x: 200, y: 300 }
]
// The same T at half size somewhere else, with a long flag added at the foot
// of the stem. The flag widens the glyph, so boxes alone misjudge its place.
const place = (point) => ({ x: point.x * 0.5 + 300, y: point.y * 0.5 + 100 })
const flagged = [
  ...tee.slice(0, 4).map(place),
  place({ x: 550, y: 820 }), place({ x: 950, y: 820 }), place({ x: 950, y: 900 }),
  ...tee.slice(5).map(place)
]
const all = { xOffset: true, yOffset: true, xScale: true, yScale: true }

// Mean distance from the second glyph's centre line, laid over the first by
// `fit`, to the first glyph's centre line (ignoring the far 25%: the flag).
function overlayError(from, to, fit) {
  const target = from.skeleton.branches.flatMap((branch) => branch.points)
  const distances = to.skeleton.branches.flatMap((branch) => branch.points).map((point) => {
    const x = fit.kx * point.x + fit.ox
    const y = fit.ky * point.y + fit.oy
    return Math.min(...target.map((other) => Math.hypot(other.x - x, other.y - y)))
  }).sort((a, b) => a - b)
  const kept = distances.slice(0, Math.floor(distances.length * 0.75))
  return kept.reduce((sum, value) => sum + value, 0) / kept.length
}

// fitAlignment is how stroke matching lays one glyph over the other.

test('alignGlyphs records the plain frame-to-frame mapping and changes nothing', () => {
  const from = analyzeGlyph([{ points: tee, hole: false }])
  const to = analyzeGlyph([{ points: flagged, hole: false }])
  const frame = { ...to.frame }
  const fit = alignGlyphs(from, to)
  assert.equal(fit.fitted, false)
  assert.deepEqual(to.frame, frame, 'nothing about the glyph changes')
  assert.ok(Math.abs(fit.kx - from.frame.sx / frame.sx) < 1e-9)
  assert.ok(Math.abs(fit.ox - (from.frame.cx - fit.kx * frame.cx)) < 1e-9)
})

test('fitting on the centre lines recovers the real placement', () => {
  const from = analyzeGlyph([{ points: tee, hole: false }])
  const to = analyzeGlyph([{ points: flagged, hole: false }])
  const base = fitAlignment(from, to, {})
  const fit = fitAlignment(from, to, all)
  assert.equal(fit.fitted, true)

  // True mapping back onto the first T: x * 2 - 600, y * 2 - 200.
  assert.ok(Math.abs(base.kx - 2) > 0.3, 'the flag throws the box-based scale off')
  assert.ok(Math.abs(fit.kx - 2) < 0.15, `x scale ${fit.kx}`)
  assert.ok(Math.abs(fit.ky - 2) < 0.15, `y scale ${fit.ky}`)
  assert.ok(Math.abs(fit.ox + 600) < 60, `x offset ${fit.ox}`)
  assert.ok(Math.abs(fit.oy + 200) < 60, `y offset ${fit.oy}`)
  assert.ok(overlayError(from, to, fit) < overlayError(from, to, base) * 0.4, 'centre lines overlap much better')
})

test('each option only frees its own parameter', () => {
  const from = analyzeGlyph([{ points: tee, hole: false }])
  const to = analyzeGlyph([{ points: flagged, hole: false }])
  const base = fitAlignment(from, to, {})

  const xOffset = fitAlignment(from, to, { xOffset: true })
  assert.equal(xOffset.kx, base.kx)
  assert.equal(xOffset.ky, base.ky)
  assert.equal(xOffset.oy, base.oy)
  assert.notEqual(xOffset.ox, base.ox)

  const yScale = fitAlignment(from, to, { yScale: true })
  assert.equal(yScale.kx, base.kx)
  assert.equal(yScale.ox, base.ox)
  // Scale alone turns about the centre of the glyph's own frame.
  const centre = to.frame.cy
  assert.ok(Math.abs((yScale.ky * centre + yScale.oy) - (base.ky * centre + base.oy)) < 1e-6)

  const xBoth = fitAlignment(from, to, { xOffset: true, xScale: true })
  assert.equal(xBoth.ky, base.ky)
  assert.equal(xBoth.oy, base.oy)
  assert.ok(Math.abs(xBoth.kx - 2) < Math.abs(base.kx - 2), 'x scale moves towards the real one')
})
