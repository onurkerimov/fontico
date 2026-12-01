// Centre lines of the fonts of a grid, made compatible: the strokes (skeleton
// branches) of the reference that every pairing matched to a stroke of the
// other font, each resampled to the same number of points running the same
// way. Blending them with the weights of the masters gives a centre line for
// any point of the design space without analysing the blended outline.

import { normalizeToFrame } from './skeleton-corners.js'

export const skeletonSampleCount = 24

// `count` points evenly spaced along a polyline (round it when closed).
function resample(points, closed, count) {
  const ring = closed ? [...points, points[0]] : points
  const lengths = [0]
  for (let index = 1; index < ring.length; index += 1) {
    lengths.push(lengths[index - 1] + Math.hypot(ring[index].x - ring[index - 1].x, ring[index].y - ring[index - 1].y))
  }
  const total = lengths[lengths.length - 1]
  if (!(total > 0)) return Array.from({ length: count }, () => ({ x: ring[0].x, y: ring[0].y }))
  let segment = 0
  return Array.from({ length: count }, (_, sample) => {
    const target = total * (closed ? sample / count : sample / (count - 1))
    while (segment < ring.length - 2 && lengths[segment + 1] < target) segment += 1
    const span = lengths[segment + 1] - lengths[segment]
    const t = span > 0 ? Math.min(1, (target - lengths[segment]) / span) : 0
    return {
      x: ring[segment].x + (ring[segment + 1].x - ring[segment].x) * t,
      y: ring[segment].y + (ring[segment + 1].y - ring[segment].y) * t
    }
  })
}

// The order of `points` (reversed and, for a loop, turned) that lies closest
// to `target`, each seen in its own glyph's frame.
function orientTo(points, frame, target, targetFrame, closed) {
  const count = points.length
  const own = points.map((point) => normalizeToFrame(point, frame))
  const goal = target.map((point) => normalizeToFrame(point, targetFrame))
  let best = null
  let bestCost = Infinity
  for (const reversed of [false, true]) {
    for (let shift = 0; shift < (closed ? count : 1); shift += 1) {
      const at = (index) => {
        const turned = (index + shift) % count
        return reversed ? count - 1 - turned : turned
      }
      let cost = 0
      for (let index = 0; index < count && cost < bestCost; index += 1) {
        const point = own[at(index)]
        cost += (point.x - goal[index].x) ** 2 + (point.y - goal[index].y) ** 2
      }
      if (cost < bestCost) {
        bestCost = cost
        best = at
      }
    }
  }
  return points.map((_, index) => points[best(index)])
}

// The stroke of `skeleton` that is the given stroke of another analysis of
// the same glyph (a pairing that cut a loop open analyses the reference
// again, and its strokes get new ids).
function sameBranch(skeleton, branch, samples, tolerance) {
  let best = null
  let bestCost = tolerance
  for (const candidate of skeleton.branches) {
    if (candidate.closed !== branch.closed || candidate.points.length < 2) continue
    const own = resample(candidate.points, candidate.closed, samples.length)
    const turned = orientTo(own, skeleton.frame, samples, skeleton.frame, candidate.closed)
    const cost = Math.max(...turned.map((point, index) => Math.hypot(point.x - samples[index].x, point.y - samples[index].y)))
    if (cost < bestCost) {
      bestCost = cost
      best = candidate
    }
  }
  return best
}

// pairings: one per font other than the reference, each { from, to,
// branchPairs } with the two analysed glyphs (analyzeGlyph) and the matched
// strokes as [fromId, toId]. Returns [{ closed, masters }], masters[0] the
// reference's points and masters[k + 1] those of pairings[k]; strokes that
// some pairing left unmatched are not included.
export function skeletonMasters(pairings, count = skeletonSampleCount) {
  const reference = pairings[0]?.from?.skeleton
  if (!reference || pairings.some((pairing) => !pairing?.from?.skeleton || !pairing.to?.skeleton)) return []
  const result = []
  for (const branch of reference.branches) {
    if (branch.points.length < 2) continue
    const samples = resample(branch.points, branch.closed, count)
    const masters = [samples]
    for (const pairing of pairings) {
      const from = pairing.from.skeleton
      const own = from === reference
        ? branch
        : sameBranch(from, branch, samples, Math.hypot(reference.frame.sx, reference.frame.sy) * 0.03)
      const pair = own ? (pairing.branchPairs ?? []).find(([fromId]) => fromId === own.id) : null
      const other = pair ? pairing.to.skeleton.branches.find((candidate) => candidate.id === pair[1]) : null
      if (!other || other.closed !== branch.closed || other.points.length < 2) break
      masters.push(orientTo(resample(other.points, other.closed, count), pairing.to.skeleton.frame, samples, reference.frame, branch.closed))
    }
    if (masters.length === pairings.length + 1) result.push({ closed: branch.closed, masters })
  }
  return result
}

// The centre line at given master weights, as path data: a smooth curve
// through the blended points of every stroke.
export function blendSkeletonMasters(strokes, weights) {
  let d = ''
  for (const stroke of strokes ?? []) {
    const points = stroke.masters[0].map((_, index) => {
      let x = 0
      let y = 0
      stroke.masters.forEach((master, at) => {
        x += master[index].x * weights[at]
        y += master[index].y * weights[at]
      })
      return { x, y }
    })
    d += smoothPath(points, stroke.closed)
  }
  return d
}

const number = (value) => Number(value.toFixed(1))

// Catmull-Rom through the points, written as cubic Béziers.
function smoothPath(points, closed) {
  const count = points.length
  if (count < 2) return ''
  const at = (index) => (closed ? points[(index + count) % count] : points[Math.min(Math.max(index, 0), count - 1)])
  let d = `M${number(points[0].x)} ${number(points[0].y)}`
  for (let index = 0; index < (closed ? count : count - 1); index += 1) {
    const [p0, p1, p2, p3] = [at(index - 1), at(index), at(index + 1), at(index + 2)]
    d += `C${number(p1.x + (p2.x - p0.x) / 6)} ${number(p1.y + (p2.y - p0.y) / 6)} ` +
      `${number(p2.x - (p3.x - p1.x) / 6)} ${number(p2.y - (p3.y - p1.y) / 6)} ${number(p2.x)} ${number(p2.y)}`
  }
  return closed ? `${d}Z` : d
}
