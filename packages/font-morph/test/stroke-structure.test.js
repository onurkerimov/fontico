import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeGlyph, alignGlyphs, insertStrokeAnchors } from '../src/skeleton-corners.js'
import { matchStrokes } from '../src/stroke-match.js'

const rect = (x1, y1, x2, y2) => [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }]

function glyph(outers, holes = [], overrides = {}) {
  return analyzeGlyph([
    ...outers.map((points) => ({ points, hole: false })),
    ...holes.map((points) => ({ points, hole: true }))
  ], overrides)
}

test('a stroke poking into a counter the other glyph keeps empty retracts', () => {
  // A ring with a bar rising from the bottom into its counter, against a plain ring.
  const notched = [
    { x: 250, y: 250 }, { x: 650, y: 250 }, { x: 650, y: 650 }, { x: 490, y: 650 },
    { x: 490, y: 420 }, { x: 410, y: 420 }, { x: 410, y: 650 }, { x: 250, y: 650 }
  ].reverse()
  const poked = glyph([rect(100, 100, 800, 800)], [notched])
  const plain = glyph([rect(100, 100, 800, 800)], [rect(250, 250, 650, 650).reverse()])
  alignGlyphs(poked, plain, {})
  const match = matchStrokes(poked, plain, [[1, 1]])
  assert.equal(match.tails.from.length, 1, 'the bar retracts')
  const tip = match.tails.from[0].list.samples[match.tails.from[0].tip].point
  assert.ok(tip.y < 520 && Math.abs(tip.x - 450) < 40, 'from its free end inside the counter')
  assert.equal(match.tails.to.length, 0)
})

test('the part of a stroke beyond where it crosses another stays in the centre line', () => {
  // A ring crossed at the bottom by a bar that ends inside the counter and below the ring.
  const outer = [
    { x: 200, y: 200 }, { x: 800, y: 200 }, { x: 800, y: 800 }, { x: 530, y: 800 },
    { x: 530, y: 900 }, { x: 470, y: 900 }, { x: 470, y: 800 }, { x: 200, y: 800 }
  ]
  const inner = [
    { x: 320, y: 320 }, { x: 680, y: 320 }, { x: 680, y: 680 }, { x: 530, y: 680 },
    { x: 530, y: 480 }, { x: 470, y: 480 }, { x: 470, y: 680 }, { x: 320, y: 680 }
  ].reverse()
  const crossed = glyph([outer], [inner])
  const tips = crossed.skeleton.terminals.map((tip) => tip.point)
  assert.ok(tips.some((point) => point.y < 600), 'the free end inside the counter')
  assert.ok(tips.some((point) => point.y > 820), 'and the free end below the ring')
})

test('the arm a loop cut leaves is never pruned as a spur', () => {
  // A stem on a slab whose feet are short enough to count as serifs.
  const foot = [
    { x: 440, y: 100 }, { x: 560, y: 100 }, { x: 560, y: 780 }, { x: 640, y: 780 },
    { x: 640, y: 900 }, { x: 360, y: 900 }, { x: 360, y: 780 }, { x: 440, y: 780 }
  ]
  const plain = glyph([foot])
  const kept = glyph([foot], [], { keepTips: [{ x: 640, y: 840, reach: 60 }] })
  const right = (skeleton) => skeleton.terminals.some((tip) => tip.point.x > 550 && tip.point.y > 760)
  assert.ok(!right(plain.skeleton), 'pruned as a serif')
  assert.ok(right(kept.skeleton), 'kept as the arm of a cut')
})

test('a strong stroke anchor displaces the corner anchors that cross it', () => {
  const corners = [{ fromArc: 0, toArc: 0 }, { fromArc: 50, toArc: 50 }, { fromArc: 80, toArc: 20 }]
  const merged = insertStrokeAnchors(corners, [{ fromArc: 70, toArc: 70, strong: true, kind: 'junction' }], 100, 100)
  assert.ok(merged.some((anchor) => anchor.kind === 'junction'), 'the junction anchor is kept')
  assert.ok(!merged.some((anchor) => anchor.fromArc === 80), 'the crossing corner anchor is dropped')
  assert.ok(merged.some((anchor) => anchor.fromArc === 50), 'the others stay')
  // Ordinary stroke anchors still never displace a corner anchor.
  const plain = insertStrokeAnchors(corners, [{ fromArc: 70, toArc: 70, kind: 'side' }], 100, 100)
  assert.ok(plain.some((anchor) => anchor.fromArc === 80))
})
