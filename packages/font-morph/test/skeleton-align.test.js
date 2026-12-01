import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildTextInterpolator, morphFramePaths, textPath } from '../src/index.js'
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

test('with every option off the placement is the plain frame-to-frame mapping', () => {
  const from = analyzeGlyph([{ points: tee, hole: false }])
  const to = analyzeGlyph([{ points: flagged, hole: false }])
  const frame = { ...to.frame }
  const fit = alignGlyphs(from, to, {})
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

test('aligning changes how the second glyph is described, not its outline', () => {
  const from = analyzeGlyph([{ points: tee, hole: false }])
  const to = analyzeGlyph([{ points: flagged, hole: false }])
  const outline = JSON.stringify(to.contours[0].points)
  const before = to.contours[0].features.map((feature) => ({ ...feature.skeleton.pointNorm }))
  alignGlyphs(from, to, all)
  assert.equal(JSON.stringify(to.contours[0].points), outline)
  const after = to.contours[0].features.map((feature) => feature.skeleton.pointNorm)
  assert.ok(after.some((norm, index) => Math.abs(norm.x - before[index].x) > 0.02), 'descriptors move into the aligned frame')

  // In the aligned frame the top-left corner of both glyphs is the same place.
  const corner = (glyph, point) => glyph.contours[0].features.find((feature) => (
    Math.hypot(feature.point.x - point.x, feature.point.y - point.y) < 1e-6
  )).skeleton.pointNorm
  const a = corner(from, tee[0])
  const b = corner(to, place(tee[0]))
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 0.06, `corner descriptors ${JSON.stringify(a)} vs ${JSON.stringify(b)}`)
})

test('alignment options work end to end and leave both end shapes untouched', () => {
  const from = textPath(fontFor([tee]), 'T')
  const to = textPath(fontFor([flagged]), 'T')

  for (const mapper of ['skeleton-corners', 'skeleton-curves']) {
    const plain = buildTextInterpolator(from, to, 'union', mapper)
    assert.equal(plain.debug[0].alignment.fitted, false)

    for (const align of [all, { xOffset: true }, { yScale: true }, { xScale: true, yOffset: true }]) {
      const aligned = buildTextInterpolator(from, to, 'union', mapper, { align })
      assert.equal(aligned.debug[0].alignment.fitted, true)
      for (const amount of [0, 25, 50, 75, 100]) {
        const paths = morphFramePaths(aligned.interpolate(amount))
        assert.equal(paths.length, 1)
        assert.ok(!/NaN|Infinity/.test(paths[0].fillPath))
      }
      // The matching may differ, the two source glyphs may not.
      const bounds = (pathData) => {
        const values = pathData.match(/-?\d+(?:\.\d+)?/g).map(Number)
        const xs = values.filter((_, index) => index % 2 === 0)
        const ys = values.filter((_, index) => index % 2 === 1)
        return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
      }
      for (const amount of [0, 100]) {
        const expected = bounds(morphFramePaths(plain.interpolate(amount))[0].fillPath)
        const actual = bounds(morphFramePaths(aligned.interpolate(amount))[0].fillPath)
        expected.forEach((value, index) => assert.ok(Math.abs(value - actual[index]) < 0.02))
      }
    }

    // Options are ignored by mappers that have no centre line.
    assert.doesNotThrow(() => buildTextInterpolator(from, to, 'union', 'dtw', { align: all }).interpolate(50))
  }
})

test('alignment methods fit the enabled parameters on different evidence', () => {
  const from = analyzeGlyph([{ points: tee, hole: false }])
  const base = fitAlignment(from, analyzeGlyph([{ points: flagged, hole: false }]), {})

  // Closest points (the default): only the enabled parameter moves.
  const closest = fitAlignment(from, analyzeGlyph([{ points: flagged, hole: false }]), { xOffset: true })
  assert.equal(closest.fitted, true)
  assert.equal(closest.kx, base.kx, 'scale stays where it was')
  assert.equal(closest.ky, base.ky)
  assert.equal(closest.oy, base.oy)

  // A method the engine does not know (the removed "stem" of old links
  // included) is the default one.
  for (const method of ['stem', 'no-such-method']) {
    assert.deepEqual(fitAlignment(from, analyzeGlyph([{ points: flagged, hole: false }]), { ...all, method }), fitAlignment(from, analyzeGlyph([{ points: flagged, hole: false }]), all))
  }

  // Landmarks: stroke ends and junctions, matched to their nearest partner.
  const landmarks = fitAlignment(from, analyzeGlyph([{ points: flagged, hole: false }]), { ...all, method: 'landmarks' })
  assert.equal(landmarks.fitted, true)
  assert.ok(landmarks.pairs >= 2)
  for (const value of [landmarks.kx, landmarks.ky, landmarks.ox, landmarks.oy]) assert.ok(Number.isFinite(value))

  // Every method works end to end and leaves the end shapes alone.
  const a = textPath(fontFor([tee]), 'T')
  const b = textPath(fontFor([flagged]), 'T')
  for (const method of ['closest', 'landmarks', 'iterative']) {
    const interpolator = buildTextInterpolator(a, b, 'union', 'skeleton-curves', { align: { ...all, method } })
    for (const amount of [0, 50, 100]) {
      assert.ok(!/NaN|Infinity/.test(morphFramePaths(interpolator.interpolate(amount))[0].fillPath))
    }
  }
})
