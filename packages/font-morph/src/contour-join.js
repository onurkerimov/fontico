// Outer contours of one glyph that touch or nearly touch each other, where the
// other glyph draws the same strokes as one contour.
//
// Display and slab fonts often draw a letter as separate pieces that meet:
// Patua One's "k" is a stem plus an arm-and-leg chevron that stops a few units
// short of the stem. The union of the outlines keeps the two pieces apart, so
// against a font whose "k" is one contour the chevron has no partner: it grows
// out of a point and floats beside the stem all the way through the morph.
//
// The pieces are joined instead through a zero-width bridge at the contact,
// the mirror image of cutting a loop open (openLoop with join: true): the two
// outlines are walked as one, out along the bridge and back. The joined
// outline then pairs with the other glyph's single contour stroke for stroke.
//
// A join is planned as an 'open' op of planGlyphStructure with `join: true`;
// `outer` is the contour the other one (`hole`) is attached to.

import { normalizeToFrame } from './skeleton-corners.js'

// Closest points of two closed polylines: { a, b, distance } with a on the
// first, b on the second (vertex of one against edge of the other, both ways).
export function closestBetween(first, second) {
  let best = { a: first[0], b: second[0], distance: Infinity }
  const scan = (points, others, swap) => {
    for (const point of points) {
      for (let index = 0; index < others.length; index += 1) {
        const p = others[index]
        const q = others[(index + 1) % others.length]
        const dx = q.x - p.x
        const dy = q.y - p.y
        const lengthSquared = dx * dx + dy * dy
        const f = lengthSquared > 0 ? Math.max(0, Math.min(1, ((point.x - p.x) * dx + (point.y - p.y) * dy) / lengthSquared)) : 0
        const foot = { x: p.x + dx * f, y: p.y + dy * f }
        const distance = Math.hypot(foot.x - point.x, foot.y - point.y)
        if (distance < best.distance) best = swap ? { a: foot, b: { x: point.x, y: point.y }, distance } : { a: { x: point.x, y: point.y }, b: foot, distance }
      }
    }
  }
  scan(first, second, false)
  scan(second, first, true)
  return best
}

function boundsOf(points) {
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const point of points) {
    x1 = Math.min(x1, point.x)
    y1 = Math.min(y1, point.y)
    x2 = Math.max(x2, point.x)
    y2 = Math.max(y2, point.y)
  }
  return { x1, y1, x2, y2 }
}

function normalizedBounds(points, frame) {
  return boundsOf(points.map((point) => normalizeToFrame(point, frame)))
}

// Share of box a that lies inside box b.
function coveredShare(a, b) {
  const width = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1))
  const height = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))
  const area = Math.max((a.x2 - a.x1) * (a.y2 - a.y1), 1e-12)
  return (width * height) / area
}

// Joins for the outer contours of `glyph` (analyzeGlyph result) against
// `other`: [{ type: 'open', join: true, side, outer, hole, a, b, gap }].
// A pair of outer contours is joined when
// - they come within `reach` of the glyph's size of each other (they touch,
//   nearly touch, or share an edge the union kept), and
// - one outer contour of the other glyph spans both of them (in the frames
//   the two glyphs were aligned in), and
// - the glyph has more outer contours than the other one, and stops being
//   joined once it has as few: dots, accents and the parts of "%", "=" or ":"
//   stay apart (they are far apart, and the other glyph draws them apart too).
export function planContourJoins(glyph, other, side, { reach = 0.03, parents = [] } = {}) {
  const usable = (contour) => !contour.hole && contour.points.length >= 3 && contour.total > 0
  const outers = glyph.contours.map((contour, index) => ({ contour, index })).filter(({ contour }) => usable(contour))
  const otherOuters = other.contours.filter(usable)
  if (outers.length <= otherOuters.length || !otherOuters.length || !glyph.frame || !other.frame) return []

  const all = boundsOf(outers.flatMap(({ contour }) => contour.points))
  const size = Math.max(all.x2 - all.x1, all.y2 - all.y1, 1e-9)
  const otherBoxes = otherOuters.map((contour) => normalizedBounds(contour.points, other.frame))
  const boxes = new Map(outers.map(({ contour, index }) => [index, normalizedBounds(contour.points, glyph.frame)]))

  const candidates = []
  for (let i = 0; i < outers.length; i += 1) {
    for (let j = i + 1; j < outers.length; j += 1) {
      const first = outers[i]
      const second = outers[j]
      const coarse = boundsOf(first.contour.points)
      const fine = boundsOf(second.contour.points)
      const slack = reach * size
      if (coarse.x1 > fine.x2 + slack || fine.x1 > coarse.x2 + slack || coarse.y1 > fine.y2 + slack || fine.y1 > coarse.y2 + slack) continue
      const closest = closestBetween(first.contour.points, second.contour.points)
      if (closest.distance > slack) continue
      const spanned = otherBoxes.some((box) => coveredShare(boxes.get(first.index), box) > 0.5 && coveredShare(boxes.get(second.index), box) > 0.5)
      if (!spanned) continue
      // The larger piece keeps its place; the other is walked as its excursion.
      const [outer, hole, a, b] = Math.abs(first.contour.total) >= Math.abs(second.contour.total)
        ? [first, second, closest.a, closest.b]
        : [second, first, closest.b, closest.a]
      candidates.push({ outer, hole, a, b, distance: closest.distance })
    }
  }
  candidates.sort((x, y) => x.distance - y.distance)

  // Joined groups (no join may close a cycle), until the counts agree.
  const group = new Map(outers.map(({ index }) => [index, index]))
  const find = (index) => (group.get(index) === index ? index : find(group.get(index)))
  let count = outers.length
  const ops = []
  // A contour hangs off one other contour and has nothing hanging off it;
  // several may hang off one contour (`parents`: contours that already have a
  // loop of their own cut open into them).
  const attached = new Set()
  const hosts = new Set(parents)
  const free = (index) => !attached.has(index) && !hosts.has(index)
  for (const candidate of candidates) {
    if (count <= otherOuters.length) break
    if (!free(candidate.hole.index)) {
      if (!free(candidate.outer.index) || attached.has(candidate.hole.index)) continue
      ;[candidate.outer, candidate.hole, candidate.a, candidate.b] = [candidate.hole, candidate.outer, candidate.b, candidate.a]
    }
    if (attached.has(candidate.outer.index)) continue
    const rootA = find(candidate.outer.index)
    const rootB = find(candidate.hole.index)
    if (rootA === rootB) continue
    group.set(rootB, rootA)
    attached.add(candidate.hole.index)
    hosts.add(candidate.outer.index)
    count -= 1
    const gap = Math.min(size * 0.05, candidate.outer.contour.total / 6, candidate.hole.contour.total / 6)
    ops.push({ type: 'open', join: true, side, outer: candidate.outer.index, hole: candidate.hole.index, a: candidate.a, b: candidate.b, gap })
  }
  return ops
}
