// Per-stroke correspondence of two analysed glyphs (see skeleton-corners.js).
//
//   1. decomposeStrokes()  splits every outline into parts per stroke of the
//                          centre line: its two sides, its caps and the
//                          junction regions in between.
//   2. matchStrokes()      lays the centre lines over each other (in the frame
//                          alignGlyphs placed them in) and pairs stretches of
//                          strokes, not whole branches: a branch of one glyph
//                          may be partly matched (the stem of a two-storey "a"
//                          whose arch the other glyph lacks). What is left
//                          over at a free end is a tail that retracts.
//   3. The pairing becomes outline anchors: both sides of every matched
//                          stretch correspond station by station (each stroke
//                          measured along its own length, which is a local
//                          alignment per stroke), and the outline of a tail
//                          is laid onto the cap the matched stroke ends in, or
//                          onto a short stretch where it leaves the stroke it
//                          grows from, so it retracts along its own length and
//                          tapers towards its tip instead of shrinking as a
//                          whole.
// The anchors only change which outline point corresponds to which, so every
// glyph pair keeps one fixed piece structure (variable fonts, N-master grids).

import { fitAlignment, matchBranches, normalizeToFrame, pointAtArc, unmatchedStrokeEnds } from './skeleton-corners.js'

const TAU = 0.05
// Shortest tail (share of the glyph size) that retracts: shorter unmatched
// ends are serifs, spurs and terminals, which the corner matching handles.
const TAIL_MINIMUM = 0.3

function frameScale(frame) {
  return (frame.sx + frame.sy) / 2
}

// Evenly spaced samples along every branch: position, radius, unit tangent
// (in the glyph and in its frame) and arc length along the branch.
// place = { kx, ky, ox, oy, frame }: describe the samples in another
// glyph's frame after laying this glyph over it (stroke matching only).
function branchSamples(glyph, step, place = null) {
  const frame = place?.frame ?? glyph.frame
  const scale = frameScale(frame)
  const kx = place?.kx ?? 1
  const ky = place?.ky ?? 1
  const moved = (point) => (place ? { x: kx * point.x + place.ox, y: ky * point.y + place.oy } : point)
  return glyph.skeleton.branches.map((branch) => {
    const count = Math.max(2, Math.round(branch.length / step) + 1)
    const samples = []
    let cursor = 0
    for (let index = 0; index < count; index += 1) {
      const s = count === 1 ? 0 : (branch.length * index) / (count - 1)
      while (cursor < branch.along.length - 2 && branch.along[cursor + 1] < s) cursor += 1
      const a = branch.points[cursor]
      const b = branch.points[Math.min(cursor + 1, branch.points.length - 1)]
      const span = branch.along[Math.min(cursor + 1, branch.along.length - 1)] - branch.along[cursor]
      const f = span > 0 ? Math.max(0, Math.min(1, (s - branch.along[cursor]) / span)) : 0
      const r = branch.radii[cursor] + (branch.radii[Math.min(cursor + 1, branch.radii.length - 1)] - branch.radii[cursor]) * f
      const point = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }
      samples.push({ branch: branch.id, index, s, point, r: Math.min(r, branch.radius * 1.6), norm: normalizeToFrame(moved(point), frame), rn: (Math.min(r, branch.radius * 1.6) * Math.sqrt(kx * ky)) / scale })
    }
    // Tangents over a window of about a stroke width.
    const reach = Math.max(1, Math.round(branch.radius / step))
    samples.forEach((sample, index) => {
      const before = samples[Math.max(0, index - reach)]
      const after = samples[Math.min(samples.length - 1, index + reach)]
      let tx = after.point.x - before.point.x
      let ty = after.point.y - before.point.y
      let length = Math.hypot(tx, ty) || 1
      sample.tangent = { x: tx / length, y: ty / length }
      tx = (kx * (after.point.x - before.point.x)) / frame.sx
      ty = (ky * (after.point.y - before.point.y)) / frame.sy
      length = Math.hypot(tx, ty) || 1
      sample.tangentNorm = { x: tx / length, y: ty / length }
    })
    return { branch, samples }
  })
}

// The samples of a set of lists side by side, for the nearest-sample scans.
const flatLists = new WeakMap()
function flatSamples(lists) {
  let flat = flatLists.get(lists)
  if (!flat) {
    const samples = lists.flatMap((list) => list.samples)
    flat = {
      samples,
      x: Float64Array.from(samples, (sample) => sample.point.x),
      y: Float64Array.from(samples, (sample) => sample.point.y),
      nx: Float64Array.from(samples, (sample) => sample.norm.x),
      ny: Float64Array.from(samples, (sample) => sample.norm.y)
    }
    flatLists.set(lists, flat)
  }
  return flat
}

function nearestSample(lists, norm, tangent = null, minimumAlong = 0, allowed = null) {
  const { samples, nx, ny } = flatSamples(lists)
  const count = samples.length
  const x = norm.x
  const y = norm.y
  let best = null
  let bestDistance = Infinity
  for (let index = 0; index < count; index += 1) {
    const distance = (nx[index] - x) ** 2 + (ny[index] - y) ** 2
    // The distance is the cheap test, so it goes first.
    if (!(distance < bestDistance)) continue
    const sample = samples[index]
    if (tangent && Math.abs(sample.tangentNorm.x * tangent.x + sample.tangentNorm.y * tangent.y) < minimumAlong) continue
    if (allowed && !allowed(sample)) continue
    bestDistance = distance
    best = sample
  }
  return best ? { sample: best, distance: Math.sqrt(bestDistance) } : null
}

function ringAngle(point, frame) {
  return Math.atan2((point.y - frame.cy) / frame.sy, (point.x - frame.cx) / frame.sx)
}

// Which counters every centre-line sample runs round: the hole contours its
// two sides lie on.
function labelRings(glyph, lists) {
  glyph.ringFrames = new Map()
  glyph.contours.forEach((contour, index) => {
    if (!contour.hole || contour.points.length < 3) return
    const xs = contour.points.map((point) => point.x)
    const ys = contour.points.map((point) => point.y)
    const x1 = Math.min(...xs)
    const x2 = Math.max(...xs)
    const y1 = Math.min(...ys)
    const y2 = Math.max(...ys)
    glyph.ringFrames.set(index, { cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, sx: Math.max(x2 - x1, 1e-6), sy: Math.max(y2 - y1, 1e-6) })
  })
  const anyHole = glyph.ringFrames.size > 0
  for (const list of lists) {
    for (const sample of list.samples) {
      sample.rings = []
      if (!anyHole) continue
      const normal = { x: -sample.tangent.y, y: sample.tangent.x }
      const limit = sample.r * 2.4 + (glyph.size || 1) * 0.01
      for (const sign of [1, -1]) {
        const hit = castRay(glyph, sample.point, { x: normal.x * sign, y: normal.y * sign }, limit)
        if (hit && glyph.contours[hit.contour].hole) sample.rings.push(hit.contour)
      }
      // The same counter on both sides: a stroke that pokes into the counter
      // (the inner end of the tail of a "Q"), not one that runs round it.
      sample.inside = null
      if (sample.rings.length === 2 && sample.rings[0] === sample.rings[1]) {
        sample.inside = sample.rings[0]
        sample.rings = []
      }
    }
  }
}

// Nearest centre-line sample of a glyph point (glyph coordinates).
function footOf(lists, point) {
  const { samples, x, y } = flatSamples(lists)
  const count = samples.length
  const px = point.x
  const py = point.y
  let best = -1
  let bestDistance = Infinity
  for (let index = 0; index < count; index += 1) {
    const distance = (x[index] - px) ** 2 + (y[index] - py) ** 2
    if (distance < bestDistance) {
      bestDistance = distance
      best = index
    }
  }
  return best < 0 ? null : samples[best]
}

// First crossing of a ray with the outline: { contour, arc, point, distance }.
function castRay(glyph, origin, direction, limit, only = null) {
  let best = null
  let bestDistance = Infinity
  const contours = glyph.contours
  const dirX = direction.x
  const dirY = direction.y
  const originX = origin.x
  const originY = origin.y
  for (let contourIndex = 0; contourIndex < contours.length; contourIndex += 1) {
    if (only !== null && contourIndex !== only) continue
    const contour = contours[contourIndex]
    const points = contour.points
    const count = points.length
    if (count < 3) continue
    let b = points[0]
    for (let index = 0; index < count; index += 1) {
      const a = b
      b = points[index + 1 === count ? 0 : index + 1]
      const ex = b.x - a.x
      const ey = b.y - a.y
      const denominator = dirX * ey - dirY * ex
      if (Math.abs(denominator) < 1e-12) continue
      const wx = a.x - originX
      const wy = a.y - originY
      const t = (wx * ey - wy * ex) / denominator
      if (t <= 1e-9 || t > limit) continue
      const u = (wx * dirY - wy * dirX) / denominator
      if (u < 0 || u > 1) continue
      if (best && t >= bestDistance) continue
      const segment = contour.cum[index + 1] - contour.cum[index]
      bestDistance = t
      best = {
        contour: contourIndex,
        arc: contour.cum[index] + segment * u,
        point: { x: a.x + ex * u, y: a.y + ey * u },
        distance: t
      }
    }
  }
  return best
}

// ---------------------------------------------------------------------------
// Decomposition
// ---------------------------------------------------------------------------

// Splits every contour of an analysed glyph into parts: for each stroke of the
// centre line its two sides, its caps, and the junction regions in between.
// Returns one entry per contour: { samples, parts } where a sample is
// { arc, point, branch, t, side, kind } and a part is a run of samples
// { branch, kind, side, startArc, endArc, first, count }.
export function decomposeStrokes(glyph) {
  if (!glyph?.skeleton) return null
  const step = Math.max((glyph.size || 1) / 160, 1e-6)
  const lists = branchSamples(glyph, step)
  return glyph.contours.map((contour) => {
    if (!(contour.total > step * 6) || contour.points.length < 3) return { samples: [], parts: [] }
    const count = Math.max(12, Math.min(480, Math.round(contour.total / step)))
    const samples = []
    for (let index = 0; index < count; index += 1) {
      const arc = (contour.total * index) / count
      const point = pointAtArc(contour.points, contour.cum, arc)
      const foot = footOf(lists, point)
      const list = lists.find((entry) => entry.branch.id === foot.branch)
      const branch = list.branch
      const last = list.samples.length - 1
      const cross = foot.tangent.x * (point.y - foot.point.y) - foot.tangent.y * (point.x - foot.point.x)
      // Within about a stroke width of a branch end: its cap or a junction.
      const near = (end) => Math.hypot(point.x - list.samples[end].point.x, point.y - list.samples[end].point.y) < list.samples[end].r * 1.25 &&
        Math.abs(foot.s - list.samples[end].s) < branch.radius * 1.5
      let kind = 'side'
      if (!branch.closed && last > 0) {
        if (near(0)) kind = branch.terminalStart ? 'cap' : 'junction'
        else if (near(last)) kind = branch.terminalEnd ? 'cap' : 'junction'
      }
      samples.push({ arc, point, branch: foot.branch, t: branch.length > 0 ? foot.s / branch.length : 0.5, side: cross >= 0 ? 1 : -1, kind })
    }
    const key = (sample) => `${sample.branch}:${sample.kind}:${sample.kind === 'side' ? sample.side : 0}`
    const parts = []
    let start = 0
    while (start < count && key(samples[(start - 1 + count) % count]) === key(samples[start])) start += 1
    if (start === count) start = 0
    for (let offset = 0; offset < count;) {
      const first = (start + offset) % count
      let length = 1
      while (offset + length < count && key(samples[(first + length) % count]) === key(samples[first])) length += 1
      const sample = samples[first]
      parts.push({
        branch: sample.branch,
        kind: sample.kind,
        side: sample.kind === 'side' ? sample.side : 0,
        startArc: sample.arc,
        endArc: samples[(first + length - 1) % count].arc,
        first,
        count: length
      })
      offset += length
    }
    return { samples, parts }
  })
}

// ---------------------------------------------------------------------------
// Stroke matching
// ---------------------------------------------------------------------------

// For every sample of `own`, the sample of `other` it lies on (or null), then
// cleaned into runs: [{ branch, first, last, otherBranch, otherFirst, otherLast }]
// per own branch, plus the unmatched runs.
function coverRuns(own, other, ownLists, otherLists, holeMap) {
  const result = []
  const partners = new Set(holeMap.values())
  // A stretch of stroke round a counter only lies on the stroke round that
  // counter's partner; strokes round no paired counter only on each other.
  const compatibleWith = (sample) => {
    const ownPaired = sample.rings.filter((hole) => holeMap.has(hole))
    return (candidate) => {
      if (!ownPaired.length && !candidate.rings.some((hole) => partners.has(hole))) return true
      return ownPaired.some((hole) => candidate.rings.includes(holeMap.get(hole)))
    }
  }
  for (const list of ownLists) {
    const hits = list.samples.map((sample) => {
      // Round a paired counter: the stretch at the same angle round the
      // partner, each counter seen in its own box (a local alignment per
      // counter, so a bowl that fills the glyph meets a bowl in its lower half).
      const ring = sample.rings.find((hole) => holeMap.has(hole) && own.ringFrames?.has(hole))
      if (ring !== undefined) {
        const partner = holeMap.get(ring)
        const frame = other.ringFrames?.get(partner)
        if (frame) {
          const angle = ringAngle(sample.point, own.ringFrames.get(ring))
          let best = null
          let bestDifference = 0.45
          for (const candidateList of otherLists) {
            for (const candidate of candidateList.samples) {
              if (!candidate.rings.includes(partner)) continue
              let difference = Math.abs(ringAngle(candidate.point, frame) - angle)
              if (difference > Math.PI) difference = Math.PI * 2 - difference
              if (difference < bestDifference) {
                bestDifference = difference
                best = candidate
              }
            }
          }
          return best
        }
      }
      const hit = nearestSample(otherLists, sample.norm, sample.tangentNorm, 0.55, compatibleWith(sample))
      if (!hit) return null
      const reach = 0.9 * (sample.rn + hit.sample.rn) + TAU
      return hit.distance < reach ? hit.sample : null
    })
    // Runs of consecutive hits on one branch of the other glyph.
    const runs = []
    let current = null
    hits.forEach((hit, index) => {
      if (hit && current && current.otherBranch === hit.branch && Math.abs(hit.index - current.otherLast) <= 3) {
        current.last = index
        current.otherLast = hit.index
        current.hits.push(hit)
        return
      }
      if (current) runs.push(current)
      current = hit ? { first: index, last: index, otherBranch: hit.branch, otherFirst: hit.index, otherLast: hit.index, hits: [hit] } : null
    })
    if (current) runs.push(current)
    // Short runs are noise around junctions.
    const minimum = Math.max(2, Math.round((list.branch.radius * 2) / Math.max(list.samples[1]?.s ?? 1, 1e-9)))
    const kept = runs.filter((run) => run.last - run.first + 1 >= minimum || run.last - run.first + 1 === list.samples.length)
    // Whether each sample lies on or beside a stroke of the other glyph at all
    // (any direction): a stretch that does is not missing there, however
    // badly it lines up (a hairline the centre line barely follows).
    const near = list.samples.map((sample) => {
      const hit = nearestSample(otherLists, sample.norm, null, 0, compatibleWith(sample))
      return Boolean(hit && hit.distance < 1.2 * (sample.rn + hit.sample.rn) + TAU)
    })
    result.push({ list, runs: kept, near })
  }
  return result
}

// Every stretch of `own` that has no counterpart and ends at a free end: the
// tail of a stroke the other glyph lacks or has shorter.
// cuts: [{ point, gap, direction }] where loops of this glyph were cut open,
// with the heading of the other glyph's free end the cut mirrors.
// poking: ids of strokes that poke into a counter whose partner has nothing
// inside (they retract into the bowl whatever the other guards say).
function tailsOf(coverage, minimumStroke, lone, otherEnds, ownFrame, cuts = [], poking = new Set()) {
  const tails = []
  for (const { list, runs, near } of coverage) {
    const { branch, samples } = list
    if (branch.closed) continue
    const last = samples.length - 1
    const ends = [
      { terminal: branch.terminalStart, tip: 0, inward: 1 },
      { terminal: branch.terminalEnd, tip: last, inward: -1 }
    ]
    for (const end of ends) {
      if (!end.terminal) continue
      // The covered sample nearest to this end.
      let root = null
      for (const run of runs) {
        const candidates = end.inward > 0 ? [run.first] : [run.last]
        for (const candidate of candidates) {
          if (!root || Math.abs(candidate - end.tip) < Math.abs(root.index - end.tip)) {
            root = { index: candidate, run, otherIndex: candidate === run.first ? run.otherFirst : run.otherLast }
          }
        }
      }
      const rootIndex = root ? root.index : end.inward > 0 ? last : 0
      const length = Math.abs(samples[rootIndex].s - samples[end.tip].s)
      // A tail shorter than about a stroke width is a cap that ends a little
      // differently, not a stroke of its own.
      if (length < branch.radius * 2.5) continue
      // An arm left by cutting a loop open that heads against the free end
      // the cut mirrors: the other arm of the cut continues into that stroke
      // end (loopOpeningAnchors lays its cap there), so this one is the part
      // of the loop the other glyph does not have. It retracts however short
      // it is and whatever free end the other glyph has nearby (that end is
      // its sibling's).
      if (poking.has(branch.id) || cutArm(samples, end, branch, cuts)) {
        if (!root && !(end.inward > 0 ? !branch.terminalEnd : !branch.terminalStart)) continue
        tails.push({ branch, list, tip: end.tip, root: rootIndex, inward: end.inward, matched: root ? { otherBranch: root.run.otherBranch, otherIndex: root.otherIndex } : null, length, cut: true })
        continue
      }
      // A whole short stroke at a junction is a serif or a spur: the corner
      // matching and the span warp handle those better than a retraction.
      // So is a short unmatched end of a matched stroke: a terminal that ends
      // a little further on, or a serif the centre line runs into.
      if (length < minimumStroke) continue
      // A whole stroke only retracts when nothing like it ends nearby in the
      // other glyph (the guard of markUnmatchedStrokes): a stroke both
      // glyphs have never retracts, however far apart they sit.
      if (!root && !lone.has(branch.id)) continue
      // The other end of a fully unmatched stroke must be a junction it grows
      // from (otherwise it is a whole stroke the other glyph lacks: a dot, a
      // separate bar).
      if (!root && !(end.inward > 0 ? !branch.terminalEnd : !branch.terminalStart)) continue
      const span = Math.abs(end.tip - rootIndex) + 1
      let beside = 0
      for (let index = Math.min(end.tip, rootIndex); index <= Math.max(end.tip, rootIndex); index += 1) if (near[index]) beside += 1
      if (beside > span * 0.5) continue
      // Nor does the end of a stroke the other glyph also ends nearby (the
      // flag of a "1" against a shorter one): only the part beyond reach of
      // every free end of the other glyph is really missing there.
      // Both in the fitted placement and in the glyphs' own frames: either
      // finding an end nearby is enough to keep the stroke.
      const tipNorm = samples[end.tip].norm
      const tipFrame = normalizeToFrame(samples[end.tip].point, ownFrame)
      if (otherEnds.fitted.some((point) => Math.hypot(point.x - tipNorm.x, point.y - tipNorm.y) < 0.5)) continue
      if (otherEnds.framed.some((point) => Math.hypot(point.x - tipFrame.x, point.y - tipFrame.y) < 0.5)) continue
      tails.push({
        branch,
        list,
        tip: end.tip,
        root: rootIndex,
        inward: end.inward,
        matched: root ? { otherBranch: root.run.otherBranch, otherIndex: root.otherIndex } : null,
        length
      })
    }
  }
  return tails
}

// Whether a free end of a branch is the arm of a cut loop that heads against
// the free end of the other glyph the cut mirrors.
function cutArm(samples, end, branch, cuts) {
  if (!cuts.length || samples.length < 3) return false
  const tip = samples[end.tip].point
  const back = samples[Math.max(0, Math.min(samples.length - 1, end.tip + end.inward * Math.max(1, Math.round(samples.length / 6))))].point
  const length = Math.hypot(tip.x - back.x, tip.y - back.y) || 1
  const heading = { x: (tip.x - back.x) / length, y: (tip.y - back.y) / length }
  return cuts.some((cut) => cut.direction &&
    Math.hypot(cut.point.x - tip.x, cut.point.y - tip.y) < branch.radius * 2.5 + cut.gap &&
    heading.x * cut.direction.x + heading.y * cut.direction.y < -0.2)
}

// Free stroke ends (and pruned spurs) of a glyph, normalised: in its own
// frame, or (with `place`, for the second glyph) laid over the first glyph by
// the stroke matching's fit and normalised in the first glyph's frame.
function endsOf(glyph, place) {
  const points = [...(glyph.skeleton?.terminals ?? []).map((tip) => tip.point), ...(glyph.skeleton?.prunedTips ?? [])]
  return points.map((point) => (place
    ? normalizeToFrame({ x: place.kx * point.x + place.ox, y: place.ky * point.y + place.oy }, place.frame)
    : normalizeToFrame(point, glyph.frame)))
}

// The pairing of the strokes of two analysed glyphs (frames already aligned).
// Returns { from: coverage, to: coverage, tails: { from, to } }.
// holePairs: [[fromContour, toContour]] counters that correspond.
// cuts: { from: [...], to: [...] } loops cut open (see tailsOf).
export function matchStrokes(fromGlyph, toGlyph, holePairs = [], cuts = {}) {
  if (!fromGlyph?.skeleton || !toGlyph?.skeleton) return null
  const size = Math.max(fromGlyph.size || 1, 1e-6)
  const fromLists = branchSamples(fromGlyph, size / 90)
  // The second glyph laid over the first by its centre line (offset and scale
  // per axis), whatever placement the corner matching was given: strokes that
  // sit in different places of their boxes (the stem of an "f" with a ball
  // terminal) still meet.
  let place = null
  try {
    const fit = fitAlignment(fromGlyph, toGlyph, { xOffset: true, yOffset: true, xScale: true, yScale: true, samples: 64 })
    if ([fit.kx, fit.ky, fit.ox, fit.oy].every(Number.isFinite) && fit.kx > 0 && fit.ky > 0) place = { ...fit, frame: fromGlyph.frame }
  } catch {
    place = null
  }
  const toLists = branchSamples(toGlyph, (toGlyph.size || size) / 90, place)
  labelRings(fromGlyph, fromLists)
  labelRings(toGlyph, toLists)
  const forward = new Map(holePairs)
  const backward = new Map(holePairs.map(([a, b]) => [b, a]))
  const from = coverRuns(fromGlyph, toGlyph, fromLists, toLists, forward)
  const to = coverRuns(toGlyph, fromGlyph, toLists, fromLists, backward)
  // Strokes that poke into a paired counter (the inner end of the tail of a
  // "Q" that crosses its bowl) where the partner counter is empty.
  const pokingInto = (ownLists, otherLists, map) => {
    const occupied = new Set(otherLists.flatMap((list) => list.samples.map((sample) => sample.inside).filter((hole) => hole !== null)))
    const result = new Set()
    for (const list of ownLists) {
      if (list.branch.closed) continue
      const inside = list.samples.filter((sample) => sample.inside !== null && map.has(sample.inside) && !occupied.has(map.get(sample.inside)))
      if (inside.length >= list.samples.length * 0.5) result.add(list.branch.id)
    }
    return result
  }
  return {
    fromLists,
    toLists,
    from,
    to,
    tails: {
      from: tailsOf(from, (fromGlyph.size || 1) * TAIL_MINIMUM, new Set(unmatchedStrokeEnds(fromGlyph, toGlyph).map((tip) => tip.branch)),
        { fitted: endsOf(toGlyph, place), framed: endsOf(toGlyph, null) }, fromGlyph.frame, cuts.from ?? [], pokingInto(fromLists, toLists, forward)),
      to: tailsOf(to, (toGlyph.size || 1) * TAIL_MINIMUM, new Set(unmatchedStrokeEnds(toGlyph, fromGlyph).map((tip) => tip.branch)),
        { fitted: endsOf(fromGlyph, null), framed: endsOf(fromGlyph, null) }, toGlyph.frame, cuts.to ?? [], pokingInto(toLists, fromLists, backward))
    }
  }
}

// ---------------------------------------------------------------------------
// Outline anchors
// ---------------------------------------------------------------------------

// Outline points either side of a centre-line sample: { plus, minus } ray hits
// (or null) that are not closer to another stroke.
function sidesAt(glyph, lists, sample, flip = 1) {
  const normal = { x: -sample.tangent.y * flip, y: sample.tangent.x * flip }
  const limit = sample.r * 2.4 + (glyph.size || 1) * 0.01
  const side = (sign) => {
    const hit = castRay(glyph, sample.point, { x: normal.x * sign, y: normal.y * sign }, limit)
    if (!hit) return null
    const foot = footOf(lists, hit.point)
    if (foot.branch !== sample.branch) return null
    return hit
  }
  return { plus: side(1), minus: side(-1) }
}

function nearestOutlinePoint(glyph, point, only = null) {
  let best = null
  glyph.contours.forEach((contour, contourIndex) => {
    if (only !== null && contourIndex !== only) return
    const points = contour.points
    for (let index = 0; index < points.length; index += 1) {
      const a = points[index]
      const b = points[(index + 1) % points.length]
      const ex = b.x - a.x
      const ey = b.y - a.y
      const length = ex * ex + ey * ey
      const u = length > 0 ? Math.max(0, Math.min(1, ((point.x - a.x) * ex + (point.y - a.y) * ey) / length)) : 0
      const x = a.x + ex * u
      const y = a.y + ey * u
      const distance = Math.hypot(x - point.x, y - point.y)
      if (!best || distance < best.distance) {
        best = { contour: contourIndex, arc: contour.cum[index] + (contour.cum[index + 1] - contour.cum[index]) * u, point: { x, y }, distance }
      }
    }
  })
  return best
}

function forwardOffset(from, to, total) {
  let offset = to - from
  if (offset < 0) offset += total
  return offset
}

// Anchors along both sides of every matched stretch of stroke.
function sideAnchors(fromGlyph, toGlyph, match, spacing) {
  const anchors = []
  const toListOf = new Map(match.toLists.map((list) => [list.branch.id, list]))
  for (const { list, runs } of match.from) {
    const step = list.samples[1] ? list.samples[1].s - list.samples[0].s : spacing
    const every = Math.max(1, Math.round(spacing / Math.max(step, 1e-9)))
    for (const run of runs) {
      const other = toListOf.get(run.otherBranch)
      if (!other) continue
      for (let index = run.first; index <= run.last; index += every) {
        const own = list.samples[index]
        const partner = run.hits[index - run.first]
        if (!partner) continue
        // Strokes paired by place keep the corner matching, which already lays
        // them on each other (and handles serifs and spurs with its span
        // warp); anchors along them only pin what is not yet pinned: strokes
        // round paired counters, which are paired counter by counter.
        if (!(own.rings.length && partner.rings.length)) continue
        // Keep clear of junctions and free ends: there the sides belong to
        // the junction or the cap.
        const clear = (sample, entry) => {
          const last = entry.samples.length - 1
          const margin = entry.branch.radius * 1.6
          return sample.s > margin && sample.s < entry.samples[last].s - margin
        }
        if (!clear(own, list) || !clear(partner, other)) continue
        // Side +1 of both strokes must face the same way: compare tangents in
        // the common frame.
        const same = own.tangentNorm.x * partner.tangentNorm.x + own.tangentNorm.y * partner.tangentNorm.y >= 0
        const a = sidesAt(fromGlyph, match.fromLists, own)
        const b = sidesAt(toGlyph, match.toLists, partner, same ? 1 : -1)
        for (const [p, q] of [[a.plus, b.plus], [a.minus, b.minus]]) {
          if (!p || !q) continue
          anchors.push({ fromContour: p.contour, fromArc: p.arc, toContour: q.contour, toArc: q.arc, weight: 1, kind: 'side' })
        }
      }
    }
  }
  return anchors
}

// Anchors at the free ends of matched strokes where one glyph ends the stroke
// without corners (a round cap) and the other with some (a serif, a square
// end). The corner matching has nothing to pair there, and the outlines
// lined up by length alone turn round each other: a slab serif grows out of
// the stem diagonally, lopsided. Instead every corner of the end is laid on
// the round outline at the same height (distance back from the end of the
// stroke) on the same side, so a serif grows sideways out of the stem: its
// top shelf out of one point of the side, its outer edge out of the side
// below that, its foot out of the cap. The ends' apexes (straight on from the
// centre line) are paired as well.
const CAP_DEPTH = 3.2
const CAP_WIDTH = 5
const CAP_GAP = 0.006

// Whether a stroke stops at this end: a free end, or one where it only
// splits into short spurs that end freely (the centre line of a slab serif).
function endsFreely(glyph, branch, atStart) {
  if (atStart ? branch.terminalStart : branch.terminalEnd) return true
  if (branch.closed) return false
  const point = atStart ? branch.start : branch.end
  const reach = branch.radius * 1.5 + (glyph.skeleton.cell ?? 0) * 2
  const distance = (end) => Math.hypot(end.x - point.x, end.y - point.y)
  const spurs = glyph.skeleton.branches.filter((other) => other !== branch && Math.min(distance(other.start), distance(other.end)) <= reach)
  // A spur ends freely at its far end.
  return spurs.length > 0 && spurs.every((spur) => !spur.closed && spur.length <= branch.radius * CAP_WIDTH &&
    (distance(spur.start) <= distance(spur.end) ? spur.terminalEnd : spur.terminalStart))
}

// heading: the direction to use instead of the centre line's own.
function endOf(glyph, list, atStart, heading = null) {
  const samples = list.samples
  const last = samples.length - 1
  const radius = list.branch.radius
  // The stroke's own direction a little way back from the end: the centre
  // line may curl into a flag serif at the very end.
  const step = samples[1] ? samples[1].s - samples[0].s : 1
  const first = Math.min(Math.floor(last / 2), Math.round((radius * 2.5) / Math.max(step, 1e-9)))
  const at = (offset) => samples[atStart ? Math.min(offset, last) : Math.max(last - offset, 0)]
  const heads = (offset) => {
    const near = at(offset)
    const far = at(offset * 2)
    return near.tangent.x * far.tangent.x + near.tangent.y * far.tangent.y >= 0.97
  }
  // Straight: the stroke heads the same way twice as far back (a stem or a
  // diagonal arm, not the curve of a terminal).
  const straight = heads(first)
  // Where the centre line curls into a serif at the end (up an arm, then
  // along the serif to its tip), the stroke's direction is taken from
  // further back, where it runs straight.
  const back = first
  const axis = at(back)
  const sign = atStart ? -1 : 1
  const direction = heading ?? { x: axis.tangent.x * sign, y: axis.tangent.y * sign }
  const tip = { point: axis.point }
  const apex = castRay(glyph, axis.point, direction, radius * 7 + (glyph.size || 1) * 0.05)
  if (!apex) return null
  const contour = glyph.contours[apex.contour]
  // Height: distance back from the apex; lateral: signed distance from the
  // centre line. Height is measured upright (or level for a stroke within 30 degrees of
  // level): serifs are horizontal whatever the slant of the stroke they end,
  // and grow sideways out of it.
  const upright = Math.abs(direction.y) >= 0.5
  const level = upright ? { x: 0, y: Math.sign(direction.y) } : { x: Math.sign(direction.x), y: 0 }
  const lateral = (point) => direction.x * (point.y - tip.point.y) - direction.y * (point.x - tip.point.x)
  // Corners of this end only: near it, and near its apex along the outline
  // (a serif of another stroke may lie as near across the gap).
  const along = (arc) => Math.min(Math.abs(arc - apex.arc), contour.total - Math.abs(arc - apex.arc))
  // Measured from the end's furthest point that way (on a slanted stroke
  // the apex straight on lies below the top of its end).
  const reach = radius * (CAP_WIDTH + CAP_DEPTH)
  let top = apex.point.x * level.x + apex.point.y * level.y
  contour.points.forEach((point, index) => {
    if (along(contour.cum[index]) > reach || Math.abs(lateral(point)) > radius * 1.6) return
    top = Math.max(top, point.x * level.x + point.y * level.y)
  })
  const height = (point) => top - (point.x * level.x + point.y * level.y)
  const corners = contour.features.filter((feature) => feature.kind === 'corner' &&
    height(feature.point) <= radius * CAP_DEPTH && Math.abs(lateral(feature.point)) <= radius * CAP_WIDTH &&
    along(feature.arc) <= radius * (CAP_WIDTH + CAP_DEPTH) * 1.5)
  return { glyph, contour, contourIndex: apex.contour, apex, radius, direction, straight, height, lateral, along, corners }
}

// The point of an end's outline at a height on one side (sign of lateral):
// the crossing nearest the apex along the outline. null past the end's reach.
function atHeight(end, target, side) {
  const { contour } = end
  // At the very end: the outermost point of the end on that side (the
  // corner of a square end; next to the apex of a round one).
  if (target <= end.radius * 0.1) {
    let best = null
    contour.points.forEach((point, index) => {
      const lateral = end.lateral(point)
      if (end.height(point) > end.radius * 0.1 || Math.sign(lateral) !== side || Math.abs(lateral) > end.radius * 1.6) return
      if (end.along(contour.cum[index]) > end.radius * (CAP_WIDTH + CAP_DEPTH)) return
      if (!best || Math.abs(lateral) > best.lateral) best = { arc: contour.cum[index], lateral: Math.abs(lateral) }
    })
    return best ? best.arc : end.apex.arc
  }
  const points = contour.points
  const count = points.length
  let best = null
  for (let index = 0; index < count; index += 1) {
    const a = points[index]
    const b = points[(index + 1) % count]
    const ha = end.height(a)
    const hb = end.height(b)
    if ((ha - target) * (hb - target) > 0 || ha === hb) continue
    const u = (target - ha) / (hb - ha)
    const point = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }
    const lateral = end.lateral(point)
    // On the stroke's own sides only (not another stroke the line crosses).
    if (Math.sign(lateral) !== side || Math.abs(lateral) > end.radius * 1.6) continue
    const arc = contour.cum[index] + (contour.cum[index + 1] - contour.cum[index]) * u
    const along = Math.min(Math.abs(arc - end.apex.arc), contour.total - Math.abs(arc - end.apex.arc))
    if (!best || along < best.along) best = { arc, along }
  }
  return best ? best.arc : null
}

// Signed offset of an arc from another along a contour, in (-total/2, total/2].
function signedOffset(from, to, total) {
  let offset = (to - from) % total
  if (offset > total / 2) offset -= total
  if (offset <= -total / 2) offset += total
  return offset
}

// Pairs for one end of a stroke of each glyph: [{ cornered, round }] arcs,
// cornered on the end that has corners. null when both ends have corners
// (the corner matching pairs them).
// Whether an end is plain (round, square or cut): no convex corner near its
// apex that sticks out past the sides of the stroke. A hairline serif lies
// beyond a few widths of its own thin stroke, so `reach` is taken from the
// wider of the two strokes. The crotch where a stroke leaves another is
// concave and does not count.
const SPUR = 1.35
function isPlain(end, reach) {
  return !end.contour.features.some((feature) => feature.kind === 'corner' && feature.convex &&
    Math.hypot(feature.point.x - end.apex.point.x, feature.point.y - end.apex.point.y) <= reach &&
    Math.abs(end.lateral(feature.point)) > end.radius * SPUR)
}

// Whether an end has a serif: corners out past the sides of the stroke.
function hasSpurs(end) {
  return end.corners.some((corner) => Math.abs(end.lateral(corner.point)) > end.radius * SPUR)
}

// Whether an end has no convex corner at all near its apex (round).
function isRound(end, reach) {
  return !end.contour.features.some((feature) => feature.kind === 'corner' && feature.convex &&
    Math.hypot(feature.point.x - end.apex.point.x, feature.point.y - end.apex.point.y) <= reach)
}

// The serif is laid on a round end whichever way the stroke runs, and on a
// square or cut end only at the end of a straight stroke that is upright or
// slanted (stems of i, l, n; the arms of k, v, y): along curved and level
// strokes (terminals of c, j, ?, the arms of ]) the corners of either are
// better left to the corner matching.
function capPairs(cornered, round, scale) {
  if (!hasSpurs(cornered)) return null
  const reach = Math.max(round.radius, cornered.radius * scale) * CAP_WIDTH
  // (The serif's own centre line may curl into the serif; only the plain end
  // has to be straight.)
  const upright = round.straight && Math.abs(cornered.direction.y) >= 0.6 && Math.abs(round.direction.y) >= 0.6
  if (!isRound(round, reach) && !(upright && isPlain(round, reach))) return null
  const pairs = [{ cornered: cornered.apex.arc, round: round.apex.arc }]
  const total = round.contour.total
  const gap = total * CAP_GAP
  // Each side outwards from the apex, keeping the round side's order with a
  // little room between neighbours (a shelf collapses to nearly one point).
  for (const side of [1, -1]) {
    const list = cornered.corners
      .map((corner) => ({ corner, offset: signedOffset(cornered.apex.arc, corner.arc, cornered.contour.total) }))
      .filter(({ corner, offset }) => Math.sign(cornered.lateral(corner.point)) === side && offset !== 0)
      .sort((a, b) => Math.abs(a.offset) - Math.abs(b.offset))
    let reached = 0
    let direction = 0
    for (const { corner, offset } of list) {
      const arc = atHeight(round, cornered.height(corner.point) * scale, side)
      if (arc === null) continue
      let roundOffset = signedOffset(round.apex.arc, arc, total)
      // The round side runs the same way round from the apex as the cornered.
      if (!direction) direction = Math.sign(offset)
      if (Math.sign(roundOffset) !== direction) roundOffset = 0
      const magnitude = Math.max(Math.abs(roundOffset), reached + gap)
      if (magnitude > total * 0.3) break
      reached = magnitude
      pairs.push({ cornered: corner.arc, round: round.apex.arc + direction * magnitude })
    }
  }
  return pairs
}

function capAnchors(fromGlyph, toGlyph, match) {
  const anchors = []
  const toListOf = new Map(match.toLists.map((list) => [list.branch.id, list]))
  const scale = (toGlyph.size || 1) / (fromGlyph.size || 1)
  for (const { list, runs } of match.from) {
    const last = list.samples.length - 1
    const step = list.samples[1] ? list.samples[1].s - list.samples[0].s : 1
    const near = Math.max(2, Math.round((list.branch.radius * 2.5) / Math.max(step, 1e-9)))
    for (const atStart of [true, false]) {
      if (!endsFreely(fromGlyph, list.branch, atStart)) continue
      const run = runs.find((candidate) => (atStart ? candidate.first <= near : candidate.last >= last - near))
      if (!run) continue
      const partner = run.hits[atStart ? 0 : run.hits.length - 1]
      const other = toListOf.get(run.otherBranch)
      if (!partner || !other) continue
      const otherLast = other.samples.length - 1
      const otherStep = other.samples[1] ? other.samples[1].s - other.samples[0].s : 1
      const otherNear = Math.max(2, Math.round((other.branch.radius * 2.5) / Math.max(otherStep, 1e-9)))
      const otherAtStart = partner.index <= otherLast - partner.index
      if (!endsFreely(toGlyph, other.branch, otherAtStart)) continue
      if (Math.min(partner.index, otherLast - partner.index) > otherNear) continue
      // Strokes only: a dot (a stub or a point of centre line) is a blob,
      // not a stroke with ends.
      if (list.branch.length < list.branch.radius * 3 || other.branch.length < other.branch.radius * 3) continue
      let own = endOf(fromGlyph, list, atStart)
      let theirs = endOf(toGlyph, other, otherAtStart)
      if (!own || !theirs) continue
      // A serif's centre line may turn along the serif at the very end (up a
      // diagonal arm, then level to the serif's tip as its own short branch):
      // seen from there the end points the wrong way. Such a short branch
      // heads where its plain partner does.
      const short = (entry) => entry.branch.length <= entry.branch.radius * CAP_WIDTH
      if (own.direction.x * theirs.direction.x + own.direction.y * theirs.direction.y < Math.cos(Math.PI * 20 / 180)) {
        if (short(other) && own.straight && !hasSpurs(own)) theirs = endOf(toGlyph, other, otherAtStart, own.direction) ?? theirs
        else if (short(list) && theirs.straight && !hasSpurs(theirs)) own = endOf(fromGlyph, list, atStart, theirs.direction) ?? own
      }
      // The end with the serif is projected onto the plain one.
      const fromCornered = hasSpurs(own) && !hasSpurs(theirs)
      const pairs = fromCornered ? capPairs(own, theirs, scale) : capPairs(theirs, own, 1 / scale)
      if (!pairs) continue
      for (const pair of pairs) {
        anchors.push({
          fromContour: own.contourIndex,
          fromArc: fromCornered ? pair.cornered : pair.round,
          toContour: theirs.contourIndex,
          toArc: fromCornered ? pair.round : pair.cornered,
          weight: 1,
          strong: true,
          kind: 'cap'
        })
      }
    }
  }
  return anchors
}

// Whether a junction end of a stroke lies on a counter (a sample of another
// stroke round a counter nearby).
function onBowl(lists, entry, start) {
  const node = entry.samples[start ? 0 : entry.samples.length - 1].point
  const reach = entry.branch.radius * 2.5
  return lists.some((candidate) => candidate !== entry && candidate.samples.some((sample) => sample.rings.length &&
    Math.hypot(sample.point.x - node.x, sample.point.y - node.y) < reach))
}

// The stroke a junction end leaves its bowl by: the stroke itself, or a short
// neck from that junction to a junction on a counter. Returns
// { entry, start, extra } (start: the bowl end is the neck's start; extra:
// the neck's length when it is another stroke) or null.
function neckOf(lists, entry, start) {
  if (onBowl(lists, entry, start)) return { entry, start, extra: 0 }
  const node = entry.samples[start ? 0 : entry.samples.length - 1].point
  for (const candidate of lists) {
    const branch = candidate.branch
    if (candidate === entry || branch.closed || branch.terminalStart || branch.terminalEnd) continue
    if (branch.length > entry.branch.length * 0.6 || candidate.samples.some((sample) => sample.rings.length)) continue
    const first = candidate.samples[0].point
    const last = candidate.samples[candidate.samples.length - 1].point
    const reach = branch.radius * 2 + entry.branch.radius
    const atFirst = Math.hypot(first.x - node.x, first.y - node.y) < reach
    const atLast = Math.hypot(last.x - node.x, last.y - node.y) < reach
    if (atFirst === atLast) continue
    // Its other end is the junction on the bowl.
    const bowlAtStart = atLast
    if (onBowl(lists, candidate, bowlAtStart)) return { entry: candidate, start: bowlAtStart, extra: branch.length }
  }
  return null
}

// Anchors where a matched stroke leaves a junction the place pairing did not
// reach: the neck of a "g" between its bowl and its lower loop sits at the
// right in one glyph and at the left in the other, so the stretches laid on
// each other by place stop short of the junction, and the corner matching
// is free to tie the crotch of one to a corner far down the other's loop
// (the bowl of one glyph then bulges into the neck of the other). Both sides
// of the two strokes are paired just clear of the junction they leave.
function junctionAnchors(fromGlyph, toGlyph, match) {
  const anchors = []
  const done = new Set()
  // Strokes that correspond by the shape of the centre-line graph too.
  const branchMap = matchBranches(fromGlyph.skeleton, toGlyph.skeleton)
  const listOf = { from: new Map(match.fromLists.map((list) => [list.branch.id, list])), to: new Map(match.toLists.map((list) => [list.branch.id, list])) }
  const visit = (coverage, ownSide) => {
    const otherSide = ownSide === 'from' ? 'to' : 'from'
    for (const { list, runs } of coverage) {
      const branch = list.branch
      if (branch.closed || !runs.length) continue
      const last = list.samples.length - 1
      for (const atStart of [true, false]) {
        // The run nearest this end of the stroke.
        const run = runs.reduce((best, candidate) => (!best || (atStart ? candidate.first < best.first : candidate.last > best.last) ? candidate : best), null)
        const other = listOf[otherSide].get(run.otherBranch)
        if (!other || other.branch.closed) continue
        const otherLast = other.samples.length - 1
        // Which end of the other stroke lies beyond the run on the same side.
        const forward = run.otherLast >= run.otherFirst
        const otherAtStart = atStart === forward
        const ownJunction = atStart ? !branch.terminalStart : !branch.terminalEnd
        const otherJunction = otherAtStart ? !other.branch.terminalStart : !other.branch.terminalEnd
        if (!ownJunction || !otherJunction) continue
        // A stroke from the junction to a free end in both glyphs (a neck and
        // the tail or loop it carries), paired by the graph as well
        const ownFree = atStart ? branch.terminalEnd : branch.terminalStart
        const otherFree = otherAtStart ? other.branch.terminalEnd : other.branch.terminalStart
        if (!ownFree || !otherFree) continue
        const fromId = ownSide === 'from' ? branch.id : other.branch.id
        const toId = ownSide === 'from' ? other.branch.id : branch.id
        // (or left unpaired by it on both sides).
        const mapped = branchMap.has(fromId) || [...branchMap.values()].includes(toId)
        if (mapped ? branchMap.get(fromId) !== toId : false) continue
        // The junction is on a counter in both glyphs (the neck leaves a
        // bowl), or a short neck of its own leads from it to one (a closed
        // lower loop hangs from its neck at a junction of its own).
        const ownListsAll = ownSide === 'from' ? match.fromLists : match.toLists
        const otherListsAll = ownSide === 'from' ? match.toLists : match.fromLists
        const ownNeck = neckOf(ownListsAll, list, atStart)
        const otherNeck = neckOf(otherListsAll, other, otherAtStart)
        if (!ownNeck || !otherNeck) continue
        // Both whole strokes, of a like length (not a serif against a stroke).
        // Up to three times: a loop cut open where it leaves its neck is one
        // stroke with the neck, twice the tail of a one-storey "g" and more.
        const ownSize = (ownSide === 'from' ? fromGlyph : toGlyph).size || 1
        const otherSize = (ownSide === 'from' ? toGlyph : fromGlyph).size || 1
        const ratio = (other.branch.length / otherSize) / Math.max(branch.length / ownSize, 1e-9)
        if (branch.length < ownSize * TAIL_MINIMUM || other.branch.length < otherSize * TAIL_MINIMUM || ratio < 1 / 3 || ratio > 3) continue
        const ownGap = (atStart ? list.samples[run.first].s : list.samples[last].s - list.samples[run.last].s) + ownNeck.extra
        const otherEdge = atStart ? run.otherFirst : run.otherLast
        const otherGap = (otherAtStart ? other.samples[otherEdge].s : other.samples[otherLast].s - other.samples[otherEdge].s) + otherNeck.extra
        // Only where the place pairing stopped well short of the junction on
        // one side, and the two junctions sit far apart: the stroke leaves
        // its bowl at another place (not a pairing that merely frays near a
        // crossing, as in "K" or "x").
        if (Math.abs(ownGap / branch.radius - otherGap / other.branch.radius) < 4) continue
        const ownNode = ownNeck.entry.samples[ownNeck.start ? 0 : ownNeck.entry.samples.length - 1].norm
        const otherNode = otherNeck.entry.samples[otherNeck.start ? 0 : otherNeck.entry.samples.length - 1].norm
        if (Math.hypot(ownNode.x - otherNode.x, ownNode.y - otherNode.y) < 0.25) continue
        const key = ownSide === 'from'
          ? `${branch.id}:${atStart}:${other.branch.id}:${otherAtStart}`
          : `${other.branch.id}:${otherAtStart}:${branch.id}:${atStart}`
        if (done.has(key)) continue
        done.add(key)
        const station = (entry, start, reach) => {
          const margin = entry.branch.radius * reach
          const samples = entry.samples
          const end = samples[samples.length - 1].s
          const found = start ? samples.find((sample) => sample.s >= margin) : [...samples].reverse().find((sample) => end - sample.s >= margin)
          return found && found.s > entry.branch.radius && end - found.s > entry.branch.radius ? found : null
        }
        // Side +1 of both must face the same way: both strokes measured away
        // from their junction.
        const away = (entry, start) => {
          const samples = entry.samples
          const a = samples[start ? 0 : samples.length - 1].norm
          const b = samples[start ? Math.min(samples.length - 1, 3) : Math.max(0, samples.length - 4)].norm
          return { x: b.x - a.x, y: b.y - a.y }
        }
        const da = away(ownNeck.entry, ownNeck.start)
        const db = away(otherNeck.entry, otherNeck.start)
        // Tangents run along increasing arc: flipped when one stroke leaves
        // its junction at its start and the other at its end.
        const same = (da.x * db.x + da.y * db.y >= 0) === (ownNeck.start === otherNeck.start)
        const ownGlyph = ownSide === 'from' ? fromGlyph : toGlyph
        const otherGlyph = ownSide === 'from' ? toGlyph : fromGlyph
        const ownLists = ownSide === 'from' ? match.fromLists : match.toLists
        const otherLists = ownSide === 'from' ? match.toLists : match.fromLists
        // The first stations out from the junction where both sides of both
        // strokes belong to them (not to the bowl the junction is on).
        let a = null
        let b = null
        for (const reach of [1.6, 2.2, 3, 4]) {
          const own = station(ownNeck.entry, ownNeck.start, reach)
          const partner = station(otherNeck.entry, otherNeck.start, reach)
          if (!own || !partner) break
          // Strokes round paired counters are paired counter by counter.
          if (own.rings.length || partner.rings.length) break
          const p = sidesAt(ownGlyph, ownLists, own)
          const q = sidesAt(otherGlyph, otherLists, partner, same ? 1 : -1)
          if (p.plus && p.minus && q.plus && q.minus) {
            a = p
            b = q
            break
          }
        }
        if (!a) continue
        for (const [p, q] of [[a.plus, b.plus], [a.minus, b.minus]]) {
          if (!p || !q) continue
          const [f, t] = ownSide === 'from' ? [p, q] : [q, p]
          anchors.push({ fromContour: f.contour, fromArc: f.arc, toContour: t.contour, toArc: t.arc, weight: 2, kind: 'junction', strong: true })
        }
      }
    }
  }
  visit(match.from, 'from')
  visit(match.to, 'to')
  return anchors
}

// Anchors that lay the outline of a tail onto the other glyph: the two sides
// where the tail starts onto the matched stroke's cap ends (or a short stretch
// where it leaves the other stroke), its tip onto the middle of that, and
// points along both sides in between, so it retracts along its own length.
// Returns { anchors, stretches: [{ contour, start, end }] } in own terms; the
// anchors are written own -> other.
function tailAnchors(ownGlyph, otherGlyph, ownLists, otherLists, tail, partnerOf) {
  const { list, tip, root, inward } = tail
  const samples = list.samples
  const branch = list.branch
  // Root station: a little way in from the matched part (or the junction),
  // far enough that both sides belong to this stroke.
  const step = Math.max(samples[1].s - samples[0].s, 1e-9)
  let rootStation = null
  let rootSides = null
  for (let reach = 0.5; reach <= 3.01; reach += 0.5) {
    const index = root - inward * Math.round((branch.radius * reach) / step)
    if ((index - tip) * inward < 2) break
    const station = samples[index]
    const sides = sidesAt(ownGlyph, ownLists, station)
    if (sides.plus && sides.minus && sides.plus.contour === sides.minus.contour) {
      rootStation = station
      rootSides = sides
      break
    }
  }
  if (!rootStation) return null
  const contourIndex = rootSides.plus.contour
  const contour = ownGlyph.contours[contourIndex]
  const tipPoint = samples[tip].point
  const tipHit = nearestOutlinePoint(ownGlyph, {
    x: tipPoint.x + (tipPoint.x - samples[tip + inward].point.x) * 0.01,
    y: tipPoint.y + (tipPoint.y - samples[tip + inward].point.y) * 0.01
  })
  if (!tipHit || tipHit.contour !== contourIndex) return null
  // The stretch from one root side round the tip to the other, in contour order.
  let first = rootSides.plus
  let second = rootSides.minus
  if (forwardOffset(first.arc, tipHit.arc, contour.total) > forwardOffset(first.arc, second.arc, contour.total)) [first, second] = [second, first]
  const stretchLength = forwardOffset(first.arc, second.arc, contour.total)
  if (!(stretchLength > 0) || stretchLength > contour.total * 0.6) return null

  // Where it goes on the other glyph.
  const direction = {
    x: (samples[tip].point.x - rootStation.point.x),
    y: (samples[tip].point.y - rootStation.point.y)
  }
  const directionNorm = { x: direction.x / ownGlyph.frame.sx, y: direction.y / ownGlyph.frame.sy }
  let otherRoot = null
  if (tail.matched) {
    otherRoot = otherLists.find((entry) => entry.branch.id === tail.matched.otherBranch)?.samples[tail.matched.otherIndex] ?? null
  }
  if (!otherRoot) otherRoot = nearestSample(otherLists, rootStation.norm)?.sample ?? null
  if (!otherRoot) return null
  const otherDirection = { x: directionNorm.x * otherGlyph.frame.sx, y: directionNorm.y * otherGlyph.frame.sy }
  const length = Math.hypot(otherDirection.x, otherDirection.y) || 1
  const unit = { x: otherDirection.x / length, y: otherDirection.y / length }
  // Only the outline this one is paired with can take it.
  const partner = partnerOf.get(contourIndex)
  if (partner === undefined) return null
  const target = castRay(otherGlyph, otherRoot.point, unit, otherRoot.r * 2.5, partner) ??
    nearestOutlinePoint(otherGlyph, { x: otherRoot.point.x + unit.x * otherRoot.r, y: otherRoot.point.y + unit.y * otherRoot.r }, partner)
  if (!target) return null
  const otherContour = otherGlyph.contours[target.contour]
  // Width of the landing stretch: the cap of the other stroke when the tail
  // continues it past its end, otherwise a short stretch that makes the tail
  // taper as it retracts.
  const otherList = otherLists.find((entry) => entry.branch.id === otherRoot.branch)
  const otherLast = otherList.samples.length - 1
  const atEnd = tail.matched && ((otherRoot.index <= 1 && otherList.branch.terminalStart) || (otherRoot.index >= otherLast - 1 && otherList.branch.terminalEnd))
  const half = Math.min(otherContour.total * 0.08, (atEnd || tail.cut ? 0.9 : 0.35) * Math.min(otherRoot.r, rootStation.r))
  const landing = [target.arc - half, target.arc, target.arc + half]

  const anchors = []
  const push = (ownArc, otherArc, weight) => anchors.push({
    ownContour: contourIndex,
    ownArc: ((ownArc % contour.total) + contour.total) % contour.total,
    otherContour: target.contour,
    otherArc: ((otherArc % otherContour.total) + otherContour.total) % otherContour.total,
    weight,
    kind: 'tail'
  })
  push(first.arc, landing[0], 3)
  push(second.arc, landing[2], 3)
  const tipOffset = forwardOffset(first.arc, tipHit.arc, contour.total)
  push(tipHit.arc, landing[1], 3)
  // Points along both sides: by arc in proportion within each half.
  for (const fraction of [0.25, 0.5, 0.75]) {
    push(first.arc + tipOffset * fraction, landing[0] + half * fraction, 2)
    push(tipHit.arc + (stretchLength - tipOffset) * fraction, landing[1] + half * fraction, 2)
  }
  return { anchors, stretch: { contour: contourIndex, start: first.arc, end: second.arc } }
}

// Every outline anchor of the stroke pairing, own glyph = from:
// [{ fromContour, fromArc, toContour, toArc, weight, kind }], plus the
// stretches of either outline that belong to tails (whose corners must not be
// matched on their own).
export function strokeAnchors(fromGlyph, toGlyph, match, contourPairs = []) {
  const forward = new Map(contourPairs)
  const backward = new Map(contourPairs.map(([a, b]) => [b, a]))
  if (!match) return { anchors: [], stretches: { from: [], to: [] } }
  const spacing = (fromGlyph.size || 1) / 14
  const anchors = [...sideAnchors(fromGlyph, toGlyph, match, spacing), ...junctionAnchors(fromGlyph, toGlyph, match), ...capAnchors(fromGlyph, toGlyph, match)]
  const stretches = { from: [], to: [] }
  for (const tail of match.tails.from) {
    const made = tailAnchors(fromGlyph, toGlyph, match.fromLists, match.toLists, tail, forward)
    if (!made) continue
    stretches.from.push(made.stretch)
    for (const anchor of made.anchors) {
      anchors.push({ fromContour: anchor.ownContour, fromArc: anchor.ownArc, toContour: anchor.otherContour, toArc: anchor.otherArc, weight: anchor.weight, kind: 'tail' })
    }
  }
  for (const tail of match.tails.to) {
    const made = tailAnchors(toGlyph, fromGlyph, match.toLists, match.fromLists, tail, backward)
    if (!made) continue
    stretches.to.push(made.stretch)
    for (const anchor of made.anchors) {
      anchors.push({ fromContour: anchor.otherContour, fromArc: anchor.otherArc, toContour: anchor.ownContour, toArc: anchor.ownArc, weight: anchor.weight, kind: 'tail' })
    }
  }
  return { anchors, stretches }
}
