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
    cuts: { from: cuts.from ?? [], to: cuts.to ?? [] },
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

// ---------------------------------------------------------------------------
// Stroke ends
// ---------------------------------------------------------------------------
//
// One rule for every end of a stroke both glyphs have, whatever ends it (a
// square or slanted cut, a round cap, a serif on one side or both, a slab)
// and whichever way the stroke runs.
//
// The end of a stroke is everything past its last plain station: the last
// place the outline still runs alongside the centre line on both sides.
// Which end goes with which comes from the stroke pairing (the two ends lie
// beyond the same matched stretch), and so do the frames they are measured
// in: each end is seen along its own stroke where that stroke was still
// matched, not along a centre line that has already turned into a serif.
//
// Round such an end the outline has five landmarks, the same five in every
// kind of end:
//   L, R    where the outline leaves the straight side of the stroke;
//   TL, TR  the tip of the end on each side: the point furthest out towards
//           the end and away from the axis together (the corner of a cut,
//           the outer corner of a serif or slab, the shoulder of a round cap);
//   M       where the axis of the stroke leaves the ink.
// Landmark goes to landmark. A plain cut has L and TL in one corner, so a
// serif (the outline between L and TL) grows out of that corner as a small
// copy of itself, sideways in every direction of stroke; a round cap has the
// quarter arc between them, which opens into the serif.
//
// The landmarks are strong anchors: the corner matching only pairs corners
// that lie between the same two of them (see alignContours), so a corner of
// a serif is never tied to a corner of another stroke.

// Room between neighbouring anchors, as a share of the outline: the
// resampling needs every span to have some length, so landmarks that share a
// corner are held this far apart.
const END_GAP = 0.006
// The outline runs alongside the centre line within this angle (25 degrees:
// tapered stems and the stair steps of a raster centre line stay inside it,
// a bracket, a cut or a cap does not).
const ALONGSIDE = Math.cos((25 * Math.PI) / 180)
// The outline has left the side of the stroke when it is this far (in half
// stroke widths) off the line the side ran along.
const DEPARTURE = 0.12

function headingAt(contour, arc, window) {
  const a = pointAtArc(contour.points, contour.cum, arc - window)
  const b = pointAtArc(contour.points, contour.cum, arc + window)
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
  return { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
}

// The outline either side of a centre-line sample where the stroke runs
// plainly through it (both sides on one outline, alongside), or null.
function bodyAt(glyph, lists, sample) {
  const sides = sidesAt(glyph, lists, sample)
  if (!sides.plus || !sides.minus || sides.plus.contour !== sides.minus.contour) return null
  const contour = glyph.contours[sides.plus.contour]
  const window = Math.max(sample.r * 0.3, contour.total * 0.002)
  // Both just before and just after the place: a corner within the window
  // (the outline about to turn into a cut) is not plain any more.
  for (const hit of [sides.plus, sides.minus]) {
    for (const shift of [-window / 2, window / 2]) {
      const heading = headingAt(contour, hit.arc + shift, window / 2)
      if (Math.abs(heading.x * sample.tangent.x + heading.y * sample.tangent.y) < ALONGSIDE) return null
    }
  }
  return sides
}

// The spurs a branch splits into at one of its ends when that is all it does
// there (the centre line of a slab serif forks into the two halves of the
// slab): [] at a free end, null where the stroke goes on into another.
function spursAt(glyph, branch, atStart) {
  if (atStart ? branch.terminalStart : branch.terminalEnd) return []
  if (branch.closed) return null
  const point = atStart ? branch.start : branch.end
  const reach = branch.radius * 1.5 + (glyph.skeleton.cell ?? 0) * 2
  const distance = (end) => Math.hypot(end.x - point.x, end.y - point.y)
  const spurs = glyph.skeleton.branches.filter((other) => other !== branch && Math.min(distance(other.start), distance(other.end)) <= reach)
  // The way the stroke heads into the fork, over its last two widths.
  const points = atStart ? branch.points : [...branch.points].reverse()
  const inner = points.find((candidate) => Math.hypot(candidate.x - point.x, candidate.y - point.y) >= branch.radius * 2) ?? points[points.length - 1]
  const length = Math.hypot(point.x - inner.x, point.y - inner.y) || 1
  const heading = { x: (point.x - inner.x) / length, y: (point.y - inner.y) / length }
  // A spur ends freely at its far end, is the shorter of the two, and leaves
  // to the side: one that heads on the way the stroke was going (within 45
  // degrees) is the stroke itself carrying on past a crossing (the stem of
  // a "t" above its bar), not a serif.
  const free = (spur) => {
    if (spur.closed || spur.length >= branch.length) return false
    const near = distance(spur.start) <= distance(spur.end)
    if (!(near ? spur.terminalEnd : spur.terminalStart)) return false
    const tip = near ? spur.end : spur.start
    const reachOut = Math.hypot(tip.x - point.x, tip.y - point.y) || 1
    return ((tip.x - point.x) * heading.x + (tip.y - point.y) * heading.y) / reachOut < Math.SQRT1_2
  }
  return spurs.length && spurs.every(free) ? spurs : null
}

// The branches of a glyph that are such spurs: the centre line of a serif,
// not a stroke with an end of its own.
function serifBranches(glyph) {
  const ids = new Set()
  const limit = (glyph.size || 1) * TAIL_MINIMUM
  for (const branch of glyph.skeleton.branches) {
    for (const atStart of [true, false]) {
      for (const spur of spursAt(glyph, branch, atStart) ?? []) if (spur.length <= limit) ids.add(spur.id)
    }
  }
  return ids
}

// The last plain station of a stroke before one of its ends, walking from a
// matched sample towards the end (`toward`: +1 or -1 along the samples), or
// back from it when the matched stretch already runs into the end.
// null when the stroke does not stop there, or stops further on than a
// serif or terminal reaches (that is a tail, which retracts: tailAnchors).
function endStation(glyph, lists, list, from, toward) {
  const samples = list.samples
  const branch = list.branch
  const atStart = toward < 0
  if (!spursAt(glyph, branch, atStart)) return null
  const step = samples[1] ? samples[1].s - samples[0].s : 1
  const within = (index) => index >= 0 && index < samples.length
  // The stroke as it was matched, two stroke widths back from where the
  // matched stretch stops: a centre line that turns into a serif or a foot
  // at its end runs plainly along that for a while, and is no longer it.
  const back = from - toward * Math.round((branch.radius * 4) / Math.max(step, 1e-9))
  const reference = samples[Math.max(0, Math.min(samples.length - 1, back))].tangent
  const plain = (sample) => {
    if (sample.tangent.x * reference.x + sample.tangent.y * reference.y < ALONGSIDE) return null
    const sides = bodyAt(glyph, lists, sample)
    if (!sides) return null
    // As wide as the stroke is (not the thin serif it runs into).
    const width = Math.hypot(sides.plus.point.x - sides.minus.point.x, sides.plus.point.y - sides.minus.point.y) / 2
    return width >= branch.radius * 0.6 && width <= branch.radius * 1.6 ? sides : null
  }
  let index = from
  let sides = plain(samples[index])
  if (sides) {
    while (within(index + toward)) {
      const next = plain(samples[index + toward])
      if (!next) break
      index += toward
      sides = next
    }
  } else {
    let steps = Math.ceil((branch.radius * 4) / Math.max(step, 1e-9))
    while (!sides && steps > 0 && within(index - toward)) {
      index -= toward
      steps -= 1
      sides = plain(samples[index])
    }
  }
  if (!sides) return null
  const sample = samples[index]
  // What is left of the stroke is not as long as a stroke of its own. (The
  // spurs it splits into may be: half a wide slab is, and so is half the bar
  // of a "T", which ends its stem just the same.)
  const left = atStart ? sample.s : samples[samples.length - 1].s - sample.s
  if (left > (glyph.size || 1) * TAIL_MINIMUM) return null
  // The way the stroke heads into its end: over its last two widths, which
  // evens out the wobble of a raster centre line (and the pull of a crossing
  // or of an oblique cut on its last stretch).
  const behind = samples[Math.max(0, Math.min(samples.length - 1, index - toward * Math.round((branch.radius * 4) / Math.max(step, 1e-9))))]
  const length = Math.hypot(sample.point.x - behind.point.x, sample.point.y - behind.point.y)
  const axis = length > branch.radius
    ? { x: (sample.point.x - behind.point.x) / length, y: (sample.point.y - behind.point.y) / length }
    : { x: sample.tangent.x * toward, y: sample.tangent.y * toward }
  return { sample, sides, axis, key: `${branch.id}:${atStart ? 0 : 1}` }
}

// The landmarks of an end as offsets along its outline from the side the
// outline arrives by: { contour, start, total, L, TL, M, TR, R } (see above).
function endLandmarks(glyph, station) {
  const { sample, sides, axis } = station
  const contour = glyph.contours[sides.plus.contour]
  const total = contour.total
  const radius = Math.hypot(sides.plus.point.x - sides.minus.point.x, sides.plus.point.y - sides.minus.point.y) / 2
  const window = Math.max(radius * 0.3, total * 0.002)
  const headingPlus = headingAt(contour, sides.plus.arc, window)
  // The outline arrives by the side it runs towards the end along.
  const [first, second] = headingPlus.x * axis.x + headingPlus.y * axis.y > 0 ? [sides.plus, sides.minus] : [sides.minus, sides.plus]
  const length = forwardOffset(first.arc, second.arc, total)
  if (!(length > 0) || length > total * 0.6) return null
  const along = (point) => (point.x - sample.point.x) * axis.x + (point.y - sample.point.y) * axis.y
  const across = (point) => axis.x * (point.y - sample.point.y) - axis.y * (point.x - sample.point.x)
  const sharp = new Set(contour.sharp)
  const points = [{ offset: 0, point: first.point, sharp: false }]
  contour.points.forEach((point, index) => {
    const offset = forwardOffset(first.arc, contour.cum[index], total)
    if (offset > 0 && offset < length) points.push({ offset, point, sharp: sharp.has(contour.cum[index]) })
  })
  points.push({ offset: length, point: second.point, sharp: false })
  points.sort((a, b) => a.offset - b.offset)
  for (const entry of points) {
    entry.u = along(entry.point)
    entry.v = across(entry.point)
  }
  // Where the outline leaves each side: the last point still on the line the
  // side ran along at the station.
  const departure = (hit, order) => {
    const heading = headingAt(contour, hit.arc, window)
    let last = order[0]
    for (const entry of order) {
      const off = Math.abs(heading.x * (entry.point.y - hit.point.y) - heading.y * (entry.point.x - hit.point.x))
      if (off > radius * DEPARTURE) break
      last = entry
    }
    return last
  }
  // The tip on each side is the point of the end furthest out diagonally:
  // towards the end and away from the axis to that side alike (the corner of
  // a cut, the outer corner of a serif or slab, the shoulder of a round
  // cap). Where sharp vertices are about as far out (both corners of a level
  // cut on a stroke at 45 degrees are, and every point between them), the tip
  // is the one that points most nearly that way, and no vertex is the tip of
  // both sides. Looked for round the whole end, not either side of the axis:
  // the axis of a stroke with a serif on one side leaves the ink anywhere.
  const side = Math.sign(points[0].v) || 1
  const diagonal = (sign) => {
    const x = axis.x - sign * axis.y
    const y = axis.y + sign * axis.x
    const length = Math.hypot(x, y)
    return { x: x / length, y: y / length }
  }
  for (const entry of points) {
    if (!entry.sharp) continue
    const arc = first.arc + entry.offset
    const before = headingAt(contour, arc - window / 2, window / 2)
    const after = headingAt(contour, arc + window / 2, window / 2)
    const length = Math.hypot(before.x - after.x, before.y - after.y) || 1
    entry.out = { x: (before.x - after.x) / length, y: (before.y - after.y) / length }
  }
  const facing = (entry, sign) => entry.out.x * diagonal(sign).x + entry.out.y * diagonal(sign).y
  const tip = (sign) => {
    const score = (entry) => entry.u + entry.v * sign
    let best = points[0]
    for (const entry of points) if (score(entry) > score(best)) best = entry
    let corner = null
    for (const entry of points) {
      if (!entry.sharp || score(entry) < score(best) - radius * 0.5 || facing(entry, sign) < facing(entry, -sign)) continue
      if (!corner || facing(entry, sign) > facing(corner, sign)) corner = entry
    }
    return corner ?? best
  }
  const TL = tip(side)
  const TR = tip(-side)
  // Where the outline leaves each side, no later than the tip.
  const L = { offset: Math.min(departure(first, points).offset, TL.offset) }
  const R = { offset: Math.max(departure(second, [...points].reverse()).offset, TR.offset) }
  const end = points
  // Where the axis leaves the ink between the tips (the apex of a round cap).
  let M = null
  for (let index = 0; index + 1 < end.length; index += 1) {
    const a = end[index]
    const b = end[index + 1]
    if ((a.v > 0) === (b.v > 0) || a.offset < TL.offset || b.offset > TR.offset) continue
    const f = a.v / (a.v - b.v)
    const u = a.u + (b.u - a.u) * f
    if (!M || u > M.u) M = { offset: a.offset + (b.offset - a.offset) * f, u }
  }
  return { contour: sides.plus.contour, start: first.arc, total, L: L.offset, TL: TL.offset, M: M ? M.offset : null, TR: TR.offset, R: R.offset }
}

// Whether the end of a stroke is where a loop was cut open.
function atCut(list, toward, cuts) {
  const tip = list.samples[toward < 0 ? 0 : list.samples.length - 1].point
  return cuts.some((cut) => Math.hypot(cut.point.x - tip.x, cut.point.y - tip.y) < list.branch.radius * 2.5 + cut.gap)
}

// The landmarks two ends share, as arcs on either outline: [{ name, a, b }]
// (a and b from endLandmarks), in order round the end.
function pairLandmarks(a, b) {
  const gap = { a: a.total * END_GAP, b: b.total * END_GAP }
  const apart = (end, room, i, j) => Math.abs(end[j] - end[i]) >= room
  const names = new Set(['L', 'TL', 'M', 'TR', 'R'])
  // A pointed end has one tip (or the tips lie the other way round the
  // outline: an end too odd to tell its sides apart).
  if (a.TR - a.TL < gap.a || b.TR - b.TL < gap.b) {
    names.delete('TR')
    names.delete('M')
    a.TL = (a.TL + a.TR) / 2
    b.TL = (b.TL + b.TR) / 2
  } else if (a.M === null || b.M === null || !apart(a, gap.a, 'TL', 'M') || !apart(a, gap.a, 'M', 'TR') || !apart(b, gap.b, 'TL', 'M') || !apart(b, gap.b, 'M', 'TR')) {
    names.delete('M')
  }
  // A tip in the corner the side ends in (a plain cut): the side's landmark
  // stands back from the corner, unless both ends are like that.
  for (const [side, tip, back] of [['L', 'TL', -1], ['R', 'TR', 1]]) {
    const inA = apart(a, gap.a, side, tip)
    const inB = apart(b, gap.b, side, tip)
    if (!inA && !inB) names.delete(side)
    else if (!inA) a[side] = a[tip] + back * gap.a
    else if (!inB) b[side] = b[tip] + back * gap.b
  }
  return ['L', 'TL', 'M', 'TR', 'R'].filter((name) => names.has(name)).map((name) => ({
    name,
    a: (((a.start + a[name]) % a.total) + a.total) % a.total,
    b: (((b.start + b[name]) % b.total) + b.total) % b.total
  }))
}

// Anchors at the ends of strokes both glyphs have: landmark to landmark.
function endAnchors(fromGlyph, toGlyph, match) {
  const listOf = { from: new Map(match.fromLists.map((list) => [list.branch.id, list])), to: new Map(match.toLists.map((list) => [list.branch.id, list])) }
  const glyphs = { from: fromGlyph, to: toGlyph }
  const lists = { from: match.fromLists, to: match.toLists }
  // A serif's centre line is no stroke: its ends are part of the end of the
  // stroke it grows from, and a stroke that lies along one (an arm of an "x"
  // along half the slab that ends the other glyph's arm) is not matched to it.
  const serifs = { from: serifBranches(fromGlyph), to: serifBranches(toGlyph) }
  // Every pair of ends that lie beyond the same matched stretch.
  const candidates = []
  const visit = (coverage, ownSide) => {
    const otherSide = ownSide === 'from' ? 'to' : 'from'
    for (const { list, runs } of coverage) {
      if (list.branch.closed || serifs[ownSide].has(list.branch.id)) continue
      const strokes = runs.filter((run) => !serifs[otherSide].has(run.otherBranch))
      if (!strokes.length) continue
      for (const toward of [-1, 1]) {
        // The matched stretch nearest this end.
        const run = strokes.reduce((best, candidate) => (!best || (toward < 0 ? candidate.first < best.first : candidate.last > best.last) ? candidate : best), null)
        const other = listOf[otherSide].get(run.otherBranch)
        if (!other || other.branch.closed) continue
        const ownIndex = toward < 0 ? run.first : run.last
        const partner = run.hits[ownIndex - run.first]
        if (!partner) continue
        const sample = list.samples[ownIndex]
        const same = sample.tangentNorm.x * partner.tangentNorm.x + sample.tangentNorm.y * partner.tangentNorm.y >= 0
        // Not the ends a loop cut open has: those are laid on the stroke the
        // cut mirrors (loopOpeningAnchors) or retract (tailsOf).
        if (atCut(list, toward, match.cuts[ownSide]) || atCut(other, same ? toward : -toward, match.cuts[otherSide])) continue
        const own = endStation(glyphs[ownSide], lists[ownSide], list, ownIndex, toward)
        if (!own) continue
        const theirs = endStation(glyphs[otherSide], lists[otherSide], other, partner.index, same ? toward : -toward)
        if (!theirs) continue
        const distance = Math.hypot(own.sample.norm.x - theirs.sample.norm.x, own.sample.norm.y - theirs.sample.norm.y)
        candidates.push(ownSide === 'from' ? { from: own, to: theirs, distance } : { from: theirs, to: own, distance })
      }
    }
  }
  visit(match.from, 'from')
  visit(match.to, 'to')
  // One partner per end: the nearest first.
  candidates.sort((a, b) => a.distance - b.distance)
  const used = { from: new Set(), to: new Set() }
  const anchors = []
  for (const pair of candidates) {
    if (used.from.has(pair.from.key) || used.to.has(pair.to.key)) continue
    const a = endLandmarks(fromGlyph, pair.from)
    const b = endLandmarks(toGlyph, pair.to)
    if (!a || !b) continue
    used.from.add(pair.from.key)
    used.to.add(pair.to.key)
    for (const pair of pairLandmarks(a, b)) {
      anchors.push({ fromContour: a.contour, fromArc: pair.a, toContour: b.contour, toArc: pair.b, weight: 1, strong: true, kind: 'end' })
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

// Which stroke of one glyph is which stroke of the other, stroke by stroke:
// Map(from branch id -> { to, same }) (same: the two run the same way, start
// to start). The place pairing votes with the length of its matched
// stretches, either way round, and two strokes that are each other's first
// choice are a pair. (A last stroke at a junction whose other strokes are all
// paired with those of one junction of the other glyph goes with the one
// left over there: see pairedJunctions.)
function pairStrokes(fromGlyph, toGlyph, match) {
  const votes = new Map()
  const vote = (fromId, toId, weight, forward) => {
    const key = `${fromId}:${toId}`
    const entry = votes.get(key) ?? { from: fromId, to: toId, weight: 0, forward: 0 }
    entry.weight += weight
    entry.forward += forward ? weight : -weight
    votes.set(key, entry)
  }
  const cast = (coverage, size, own) => {
    for (const { list, runs } of coverage) {
      for (const run of runs) {
        const weight = (list.samples[run.last].s - list.samples[run.first].s) / size
        const forward = run.otherLast >= run.otherFirst
        if (own === 'from') vote(list.branch.id, run.otherBranch, weight, forward)
        else vote(run.otherBranch, list.branch.id, weight, forward)
      }
    }
  }
  cast(match.from, fromGlyph.size || 1, 'from')
  cast(match.to, toGlyph.size || 1, 'to')
  const bestFrom = new Map()
  const bestTo = new Map()
  for (const entry of votes.values()) {
    if (!(entry.weight > (bestFrom.get(entry.from)?.weight ?? 0))) continue
    bestFrom.set(entry.from, entry)
  }
  for (const entry of votes.values()) {
    if (!(entry.weight > (bestTo.get(entry.to)?.weight ?? 0))) continue
    bestTo.set(entry.to, entry)
  }
  const pairs = new Map()
  const taken = new Set()
  for (const [fromId, entry] of bestFrom) {
    if (bestTo.get(entry.to) !== entry) continue
    pairs.set(fromId, { to: entry.to, same: entry.forward >= 0 })
    taken.add(entry.to)
  }
  return pairs
}

// The junctions of a glyph: [{ point, ends: [{ list, start, angle }] }], the
// stroke ends that meet there in order round it.
function junctionsOf(lists) {
  const nodes = []
  for (const list of lists) {
    const branch = list.branch
    const last = list.samples.length - 1
    if (last < 1) continue
    for (const start of [true, false]) {
      if (start ? branch.terminalStart : branch.terminalEnd) continue
      const sample = list.samples[start ? 0 : last]
      const reach = Math.max(1, Math.min(last, Math.round((branch.radius * 2) / Math.max(list.samples[1].s - list.samples[0].s, 1e-9))))
      const out = list.samples[start ? reach : last - reach]
      const end = { list, start, angle: Math.atan2(out.point.y - sample.point.y, out.point.x - sample.point.x) }
      const node = nodes.find((candidate) => Math.hypot(candidate.point.x - sample.point.x, candidate.point.y - sample.point.y) < (candidate.r + sample.r) * 0.75 + 1)
      if (node) node.ends.push(end)
      else nodes.push({ point: sample.point, r: sample.r, ends: [end] })
    }
  }
  for (const node of nodes) node.ends.sort((a, b) => a.angle - b.angle)
  return nodes.filter((node) => node.ends.length >= 3)
}

// Junctions both glyphs have: the same strokes meet there, stroke for stroke
// and in the same order round it. [{ ends: [[fromEnd, toEnd]] }]
function pairedJunctions(match, pairs, graph, sizes) {
  const fromNodes = junctionsOf(match.fromLists)
  const toNodes = junctionsOf(match.toLists)
  const result = []
  const used = new Set()
  // The order of the ends of `candidate` that the ends of `node` go to, with
  // closed strokes (both ends at the junction) taken the way round `flip`
  // says, or null when they do not all pair off in the same order round it.
  const placesOf = (node, candidate, flip) => {
    const count = node.ends.length
    let places = node.ends.map((end) => {
      const pair = pairs.get(end.list.branch.id)
      if (!pair) return -1
      const same = end.list.branch.closed ? !flip : pair.same
      return candidate.ends.findIndex((other) => other.list.branch.id === pair.to && (other.start === end.start) === same)
    })
    // One stroke left over on either side goes with the other.
    if (places.filter((place) => place < 0).length === 1) {
      const free = candidate.ends.findIndex((other, index) => !places.includes(index))
      const lone = node.ends[places.indexOf(-1)]
      const other = candidate.ends[free]
      const taken = [...pairs.values()].some((pair) => pair.to === other.list.branch.id)
      // (Never a stroke that retracts: the other glyph does not have it. And
      // never against the shape of the centre-line graph, where that pairs
      // either of the two with another stroke.)
      const retracts = match.tails.from.some((tail) => tail.branch.id === lone.list.branch.id) || match.tails.to.some((tail) => tail.branch.id === other.list.branch.id)
      const alike = (lone.start ? lone.list.branch.terminalEnd : lone.list.branch.terminalStart) === (other.start ? other.list.branch.terminalEnd : other.list.branch.terminalStart)
      const claimed = [...graph.values()].includes(other.list.branch.id)
      const agreed = graph.has(lone.list.branch.id) ? graph.get(lone.list.branch.id) === other.list.branch.id : !claimed
      // Nor two stubs, short in both glyphs: a serif or a spur and whatever
      // sits in its place (TAIL_MINIMUM, as for tails).
      const whole = lone.list.branch.length >= sizes.from * TAIL_MINIMUM || other.list.branch.length >= sizes.to * TAIL_MINIMUM
      if (!pairs.has(lone.list.branch.id) && !taken && !retracts && alike && whole && agreed && !lone.list.branch.closed && !other.list.branch.closed) {
        places = places.map((place) => (place < 0 ? free : place))
      }
    }
    if (places.some((place) => place < 0) || new Set(places).size !== count) return null
    // The same order round the junction (a turn of it, not a mirror image).
    return places.every((place, index) => (place - places[0] + count) % count === index) ? places : null
  }
  for (const node of fromNodes) {
    for (const candidate of toNodes) {
      if (used.has(candidate) || candidate.ends.length !== node.ends.length) continue
      const places = placesOf(node, candidate, false) ?? placesOf(node, candidate, true)
      if (!places) continue
      used.add(candidate)
      result.push({ ends: node.ends.map((end, index) => [end, candidate.ends[places[index]]]) })
      break
    }
  }
  return result
}

// Anchors round a junction both glyphs have (pairedJunctions): every stroke
// leaves it between the same two neighbours in both, so both sides of every
// stroke are tied to the sides of its counterpart just clear of the junction.
// The outline between two neighbouring strokes (the crotch) then goes to the
// crotch between their counterparts wherever it sits, instead of to the
// corner that happens to lie nearest, which is what makes the strokes of a
// "y" sweep through each other when the bowl of one is the arm of the other.
function crotchAnchors(fromGlyph, toGlyph, match, pairs) {
  const anchors = []
  const graph = matchBranches(fromGlyph.skeleton, toGlyph.skeleton)
  const station = (entry, start, reach) => {
    const margin = entry.branch.radius * reach
    const samples = entry.samples
    const end = samples[samples.length - 1].s
    const found = start ? samples.find((sample) => sample.s >= margin) : [...samples].reverse().find((sample) => end - sample.s >= margin)
    return found && found.s > entry.branch.radius && end - found.s > entry.branch.radius ? found : null
  }
  // The one inward corner of an outline between two arcs, if it has just one.
  const crotchOf = (contour, start, end) => {
    const length = forwardOffset(start, end, contour.total)
    const inside = contour.features.filter((feature) => feature.kind === 'corner' && !feature.convex &&
      forwardOffset(start, feature.arc, contour.total) < length)
    return inside.length === 1 ? inside[0] : null
  }
  // Which way a stroke leaves its junction, in the common frame: over three
  // stroke widths, or the stretch a stroke end is judged by if that is longer
  // (the centre line of a hairline wanders at its junctions).
  const leaving = (end, glyph) => {
    const samples = end.list.samples
    const last = samples.length - 1
    const far = Math.max(end.list.branch.radius * 3, (glyph.size || 1) * DEPARTURE)
    const reach = Math.max(1, Math.min(last, Math.round(far / Math.max(samples[1].s - samples[0].s, 1e-9))))
    const a = samples[end.start ? 0 : last].norm
    const b = samples[end.start ? reach : last - reach].norm
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
    return { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
  }
  for (const junction of pairedJunctions(match, pairs, graph, { from: fromGlyph.size || 1, to: toGlyph.size || 1 })) {
    // Strokes the place pairing lays on each other all the way into the
    // junction keep the corner matching, which is right there. This is for
    // the junction whose strokes lie differently in the two glyphs: one of
    // them leaves it more than 45 degrees another way.
    const turned = junction.ends.some(([own, other]) => {
      const a = leaving(own, fromGlyph)
      const b = leaving(other, toGlyph)
      return a.x * b.x + a.y * b.y < Math.SQRT1_2
    })
    if (!turned) continue
    const tied = []
    junction.ends.forEach(([own, other], end) => {
      for (const reach of [1.6, 2.2, 3, 4]) {
        const a = station(own.list, own.start, reach)
        const b = station(other.list, other.start, reach)
        if (!a || !b) break
        // Strokes round paired counters are paired counter by counter.
        if (a.rings.length || b.rings.length) break
        // Side +1 lies on the same hand of both strokes seen from the junction.
        const p = sidesAt(fromGlyph, match.fromLists, a)
        const q = sidesAt(toGlyph, match.toLists, b, own.start === other.start ? 1 : -1)
        if (!(p.plus && p.minus && q.plus && q.minus)) continue
        for (const [f, t] of [[p.plus, q.plus], [p.minus, q.minus]]) {
          tied.push({ end, from: f, to: t })
        }
        break
      }
    })
    // The crotch itself: where the outline between two neighbouring strokes
    // turns in one corner in both glyphs, corner on corner.
    for (const first of tied) {
      for (const second of tied) {
        if (first.end === second.end || first.from.contour !== second.from.contour || first.to.contour !== second.to.contour) continue
        const fromContour = fromGlyph.contours[first.from.contour]
        const toContour = toGlyph.contours[first.to.contour]
        const fromLength = forwardOffset(first.from.arc, second.from.arc, fromContour.total)
        const toLength = forwardOffset(first.to.arc, second.to.arc, toContour.total)
        // Neighbours: no other tied point of this junction lies between them.
        const between = (entry) => entry !== first && entry !== second && (
          (entry.from.contour === first.from.contour && forwardOffset(first.from.arc, entry.from.arc, fromContour.total) < fromLength) ||
          (entry.to.contour === first.to.contour && forwardOffset(first.to.arc, entry.to.arc, toContour.total) < toLength))
        if (tied.some(between)) continue
        const a = crotchOf(fromContour, first.from.arc, second.from.arc)
        const b = crotchOf(toContour, first.to.arc, second.to.arc)
        if (a && b) {
          anchors.push({ fromContour: first.from.contour, fromArc: a.arc, toContour: first.to.contour, toArc: b.arc, weight: 2, kind: 'junction', strong: true })
        } else {
          // No corner to go by (the strokes run into each other in a curve,
          // or one glyph has more corners there): the sides themselves.
          for (const entry of [first, second]) {
            if (entry.placed) continue
            entry.placed = true
            anchors.push({ fromContour: entry.from.contour, fromArc: entry.from.arc, toContour: entry.to.contour, toArc: entry.to.arc, weight: 2, kind: 'junction', strong: true })
          }
        }
      }
    }
  }
  return anchors
}

// Anchors where a matched stroke leaves a junction the place pairing did not
// reach: the neck of a "g" between its bowl and its lower loop sits at the
// right in one glyph and at the left in the other, so the stretches laid on
// each other by place stop short of the junction, and the corner matching
// is free to tie the crotch of one to a corner far down the other's loop
// (the bowl of one glyph then bulges into the neck of the other). Both sides
// of the two strokes are paired just clear of the junction they leave.
function junctionAnchors(fromGlyph, toGlyph, match, pairs) {
  const anchors = []
  const done = new Set()
  // Strokes that correspond by the shape of the centre-line graph too.
  // Strokes that correspond by the shape of the centre-line graph too, as
  // far as the stroke pairing has not paired them otherwise.
  const branchMap = matchBranches(fromGlyph.skeleton, toGlyph.skeleton)
  for (const [fromId, pair] of pairs) {
    for (const [key, value] of branchMap) if (value === pair.to) branchMap.delete(key)
    branchMap.set(fromId, pair.to)
  }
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

// The last plain station of a tail before its free end, walking in from the
// tip (no further than `limit`): the end of the tail as endLandmarks sees it.
function tailEndStation(glyph, lists, list, tip, limit, inward) {
  const samples = list.samples
  const branch = list.branch
  const step = Math.max(samples[1].s - samples[0].s, 1e-9)
  const back = Math.max(1, Math.round((branch.radius * 2) / step))
  for (let index = tip + inward; (limit - index) * inward > 0; index += inward) {
    const sample = samples[index]
    const sides = bodyAt(glyph, lists, sample)
    if (!sides) continue
    const width = Math.hypot(sides.plus.point.x - sides.minus.point.x, sides.plus.point.y - sides.minus.point.y) / 2
    if (width < branch.radius * 0.6 || width > branch.radius * 1.6) continue
    // The way the tail heads into its end, over its last stroke width.
    const behind = samples[Math.max(0, Math.min(samples.length - 1, index + inward * back))]
    const length = Math.hypot(sample.point.x - behind.point.x, sample.point.y - behind.point.y)
    const axis = length > branch.radius * 0.5
      ? { x: (sample.point.x - behind.point.x) / length, y: (sample.point.y - behind.point.y) / length }
      : { x: -sample.tangent.x * inward, y: -sample.tangent.y * inward }
    return { sample, sides, axis }
  }
  return null
}

// Anchors that lay the outline of a tail onto the other glyph: the two sides
// where the tail starts onto the matched stroke's cap ends (or a short stretch
// where it leaves the other stroke), its tip onto the middle of that, and
// points along both sides in between, so it retracts along its own length.
// A tail that goes on past the end of a stroke (or past the corner a stroke
// ends in) lands on that stroke's top instead: its sides on the stroke's
// sides, its end on the stroke's end (see `ends` below).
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
  let stretchLength = forwardOffset(first.arc, second.arc, contour.total)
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
  // The stroke the root was matched to may stop at a junction just past it
  // while the stroke the tail grows from goes on in another branch there:
  // the stem of a one-storey "a" whose bowl joins it at the top runs round
  // the counter, which the stroke pairing keeps apart from the stem of a
  // two-storey one, so the root is matched to the foot below the junction.
  // The tail grows out of the stroke that is there.
  if (tail.matched) {
    const matched = otherLists.find((entry) => entry.branch.id === otherRoot.branch)
    const last = matched.samples.length - 1
    const heading = { x: rootStation.tangentNorm.x * -inward, y: rootStation.tangentNorm.y * -inward }
    // Which way along the matched stroke the tail heads, and whether that
    // stroke stops at a junction within reach that way.
    const forward = otherRoot.tangentNorm.x * heading.x + otherRoot.tangentNorm.y * heading.y >= 0
    const reachOn = matched.branch.radius * 2.5
    const stopsAtJunction = !matched.branch.closed && (forward
      ? !matched.branch.terminalEnd && matched.samples[last].s - otherRoot.s <= reachOn
      : !matched.branch.terminalStart && otherRoot.s <= reachOn)
    const nearest = stopsAtJunction ? nearestSample(otherLists, rootStation.norm, rootStation.tangentNorm, 0.55) : null
    if (nearest && nearest.sample.branch !== otherRoot.branch) otherRoot = nearest.sample
  }
  const otherDirection = { x: directionNorm.x * otherGlyph.frame.sx, y: directionNorm.y * otherGlyph.frame.sy }
  const length = Math.hypot(otherDirection.x, otherDirection.y) || 1
  let unit = { x: otherDirection.x / length, y: otherDirection.y / length }
  let origin = otherRoot
  // Only the outline this one is paired with can take it.
  const partner = partnerOf.get(contourIndex)
  if (partner === undefined) return null
  // Where the stroke the tail grows from stops in the other glyph (within a
  // stroke width or so of a free end of it), the tail is that stroke going
  // on past its end: the arch of a two-storey "a" over the stem of a
  // one-storey one. It is laid on the end itself, where the stroke's own
  // axis leaves the ink, whichever way the tail heads after that; laid on
  // the side of the stroke it heads to, it would swell out of that side
  // instead of growing out of the end.
  const otherList = otherLists.find((entry) => entry.branch.id === otherRoot.branch)
  const otherLast = otherList.samples.length - 1
  const reach = otherList.branch.radius * 2.5
  const endIndex = !tail.matched ? -1
    : otherList.branch.terminalStart && otherRoot.s <= reach ? 0
      : otherList.branch.terminalEnd && otherList.samples[otherLast].s - otherRoot.s <= reach ? otherLast : -1
  const atEnd = endIndex >= 0
  if (atEnd && otherLast > 0) {
    const step = Math.max(otherList.samples[1].s - otherList.samples[0].s, 1e-9)
    const back = Math.max(1, Math.min(otherLast, Math.round((otherList.branch.radius * 2) / step)))
    const tipSample = otherList.samples[endIndex]
    const inner = otherList.samples[endIndex === 0 ? back : otherLast - back]
    const along = Math.hypot(tipSample.point.x - inner.point.x, tipSample.point.y - inner.point.y)
    if (along > 1e-9) {
      origin = tipSample
      unit = { x: (tipSample.point.x - inner.point.x) / along, y: (tipSample.point.y - inner.point.y) / along }
    }
  }
  let target = castRay(otherGlyph, origin.point, unit, origin.r * 2.5 + (otherGlyph.size || 1) * 0.02, partner) ??
    nearestOutlinePoint(otherGlyph, { x: origin.point.x + unit.x * origin.r, y: origin.point.y + unit.y * origin.r }, partner)
  if (!target) return null
  // The stroke may also stop in a corner the centre line has no end for (the
  // top of the stem of a one-storey "a" drawn as one loop with its bowl):
  // a sharp corner sticking out where the stroke heads as it reaches the
  // tail's root, within three stroke widths of it. That corner is its end.
  let cornerEnd = false
  if (!atEnd && tail.matched) {
    const step = Math.max(samples[1].s - samples[0].s, 1e-9)
    const behind = samples[Math.max(0, Math.min(samples.length - 1, root + inward * Math.round((branch.radius * 2) / step)))]
    const here = samples[root]
    const run = Math.hypot(here.point.x - behind.point.x, here.point.y - behind.point.y)
    if (run > 1e-9) {
      const heading = { x: (here.point.x - behind.point.x) / run, y: (here.point.y - behind.point.y) / run }
      let best = null
      for (const feature of otherGlyph.contours[partner].features) {
        if (feature.kind !== 'corner' || !feature.convex) continue
        const dx = feature.point.x - otherRoot.point.x
        const dy = feature.point.y - otherRoot.point.y
        const ahead = dx * heading.x + dy * heading.y
        const aside = Math.abs(heading.x * dy - heading.y * dx)
        if (ahead <= 0 || aside > otherRoot.r * 2 || ahead > otherRoot.r * 6) continue
        if (!best || ahead > best.ahead) best = { feature, ahead }
      }
      if (best) {
        cornerEnd = true
        unit = heading
        target = { contour: partner, arc: best.feature.arc, point: best.feature.point }
      }
    }
  }
  const otherContour = otherGlyph.contours[target.contour]
  // Width of the landing stretch: the cap of the other stroke when the tail
  // continues it past its end, otherwise a short stretch that makes the tail
  // taper as it retracts.
  const half = Math.min(otherContour.total * 0.08, (atEnd || cornerEnd || tail.cut ? 0.9 : 0.35) * Math.min(otherRoot.r, rootStation.r))
  let before = half
  let after = half
  if (atEnd || cornerEnd) {
    // A tail that goes on past the end of a stroke lands on the top of that
    // stroke, not on its end face alone: its two sides on the two sides of
    // the stroke, a stroke width down from the end, and its tip on the end.
    // Laid flat on the end face the tail would have no thickness to start
    // with and grow as a thin flap; this way the top of the stroke itself
    // is the tail at its shortest, as thick as the stroke, and bends over
    // and lengthens from there. Both sides reach equally far down, and no
    // further than the stroke runs free (a bowl may join just below).
    const radius = Math.min(otherRoot.r, rootStation.r)
    const depth = (point) => (target.point.x - point.x) * unit.x + (target.point.y - point.y) * unit.y
    const lateral = (point) => Math.abs(unit.x * (point.y - target.point.y) - unit.y * (point.x - target.point.x))
    const step = otherContour.total / 600
    const reachDown = (sign, limit) => {
      let offset = 0
      for (let walked = step; walked <= otherContour.total * 0.2; walked += step) {
        const point = pointAtArc(otherContour.points, otherContour.cum, target.arc + sign * walked)
        if (lateral(point) > origin.r * 1.6) break
        offset = walked
        if (depth(point) >= limit) break
      }
      return { offset, depth: depth(pointAtArc(otherContour.points, otherContour.cum, target.arc + sign * offset)) }
    }
    const common = Math.min(radius * 2, reachDown(-1, radius * 2).depth, reachDown(1, radius * 2).depth)
    if (common > radius * 0.5) {
      before = Math.max(half, reachDown(-1, common).offset)
      after = Math.max(half, reachDown(1, common).offset)
    }
  }
  if ((atEnd || cornerEnd) && before > half && after > half) {
    // A side of the tail that leaves the glyph in a crotch (the underside of
    // the arch of an "a" where it meets the bowl), landing on a side of the
    // stroke that ends in a crotch too (the bowl joining the stem just below
    // its top): crotch on crotch. The root station stands a little way in
    // from the junction, so without this the two crotches, a stroke width
    // apart from where the sides are tied, pass each other as a kink.
    const crotch = (features, total, from, sign, room) => {
      let best = null
      for (const feature of features) {
        if (feature.kind !== 'corner' || feature.convex) continue
        const away = sign > 0 ? forwardOffset(from, feature.arc, total) : forwardOffset(feature.arc, from, total)
        if (away <= room && (!best || away < best.away)) best = { arc: feature.arc, away }
      }
      return best
    }
    const ownRoom = rootStation.r * 3
    const otherRoom = otherRoot.r
    const ownFirst = crotch(contour.features, contour.total, first.arc, -1, ownRoom)
    const otherFirst = crotch(otherContour.features, otherContour.total, target.arc - before, -1, otherRoom)
    if (ownFirst && otherFirst) {
      first = { ...first, arc: ownFirst.arc }
      before += otherFirst.away
    }
    const ownSecond = crotch(contour.features, contour.total, second.arc, 1, ownRoom)
    const otherSecond = crotch(otherContour.features, otherContour.total, target.arc + after, 1, otherRoom)
    if (ownSecond && otherSecond) {
      second = { ...second, arc: ownSecond.arc }
      after += otherSecond.away
    }
    stretchLength = forwardOffset(first.arc, second.arc, contour.total)
  }
  const landing = [target.arc - before, target.arc, target.arc + after]
  // The end of the tail on the end of the stroke it goes on from. Where the
  // tail heads on much as the stroke did, landmark to landmark (endAnchors):
  // a terminal or a serif at its end starts as a small copy of itself on
  // the stroke's end. Where it turns back on itself (the arch of an "a" that
  // curls over and down), the part that has turned back starts as a small
  // copy of itself in one point of the stroke's end, the corner it turns
  // towards: laid along the end it would have to turn over as it grows,
  // which a straight blend can only do by folding through itself.
  let ends = null
  if ((atEnd || cornerEnd) && before > half && after > half) {
    const otherStation = atEnd ? tailEndStation(otherGlyph, otherLists, otherList, endIndex, endIndex === 0 ? otherLast : 0, endIndex === 0 ? 1 : -1) : null
    const b = otherStation && endLandmarks(otherGlyph, otherStation)
    const ordered = (values, limit) => values.every((value, index) => value > 0 && value < limit && (index === 0 || value > values[index - 1]))
    // A part of the tail laid in one point of the other outline.
    const squeeze = (ownArcs, arc) => {
      const gap = otherContour.total * END_GAP
      const ownAt = ownArcs.map((value) => forwardOffset(first.arc, value, contour.total)).sort((x, y) => x - y)
      const otherAt = [arc - gap, arc + gap].map((value) => forwardOffset(landing[0], value, otherContour.total))
      return ordered(ownAt, stretchLength) && ordered(otherAt, before + after) ? { ownAt, otherAt } : null
    }
    // Where the tail has turned back: heading (towards its tip, against
    // `inward`) more than 120 degrees away from the way the stroke it goes
    // on from runs into its end, seen in the other glyph's frame.
    let back = null
    for (let index = rootStation.index - inward; (index - tip) * inward > 0; index -= inward) {
      const tangent = samples[index].tangent
      const x = (-tangent.x * inward / ownGlyph.frame.sx) * otherGlyph.frame.sx
      const y = (-tangent.y * inward / ownGlyph.frame.sy) * otherGlyph.frame.sy
      if ((x * unit.x + y * unit.y) / (Math.hypot(x, y) || 1) >= -0.5) continue
      const sides = sidesAt(ownGlyph, ownLists, samples[index])
      if (sides.plus && sides.minus && sides.plus.contour === contourIndex && sides.minus.contour === contourIndex) back = { sample: samples[index], sides }
      break
    }
    if (back) {
      // The point of the stroke's end furthest out towards the turn: the
      // corner it ends in, or the landmark of its end.
      let corner = cornerEnd ? { arc: target.arc } : null
      if (!corner && b) {
        const toward = {
          x: ((back.sample.point.x - rootStation.point.x) / ownGlyph.frame.sx) * otherGlyph.frame.sx,
          y: ((back.sample.point.y - rootStation.point.y) / ownGlyph.frame.sy) * otherGlyph.frame.sy
        }
        for (const name of ['L', 'TL', 'M', 'TR', 'R']) {
          if (b[name] === null) continue
          const arc = b.start + b[name]
          const point = pointAtArc(otherContour.points, otherContour.cum, arc)
          const score = (point.x - otherStation.sample.point.x) * toward.x + (point.y - otherStation.sample.point.y) * toward.y
          if (!corner || score > corner.score) corner = { arc, score }
        }
      }
      if (corner) ends = squeeze([back.sides.plus.arc, back.sides.minus.arc], corner.arc)
    } else {
      const ownStation = tailEndStation(ownGlyph, ownLists, list, tip, rootStation.index, inward)
      const a = ownStation && endLandmarks(ownGlyph, ownStation)
      if (a && a.contour === contourIndex) {
        if (cornerEnd) {
          // A stroke that ends in a corner: the tail's end starts in it.
          ends = squeeze([a.start + a.L, a.start + a.R], target.arc)
        } else if (b) {
          const pairs = pairLandmarks(a, b)
          const ownAt = pairs.map((pair) => forwardOffset(first.arc, pair.a, contour.total))
          const otherAt = pairs.map((pair) => forwardOffset(landing[0], pair.b, otherContour.total))
          if (pairs.length >= 2 && ordered(ownAt, stretchLength) && ordered(otherAt, before + after)) ends = { ownAt, otherAt }
        }
      }
    }
  }

  const anchors = []
  const anchorAt = (ownArc, otherArc, weight) => ({
    ownContour: contourIndex,
    ownArc: ((ownArc % contour.total) + contour.total) % contour.total,
    otherContour: target.contour,
    otherArc: ((otherArc % otherContour.total) + otherContour.total) % otherContour.total,
    weight,
    kind: 'tail'
  })
  const push = (ownArc, otherArc, weight) => anchors.push(anchorAt(ownArc, otherArc, weight))
  if (ends) {
    // Root to root by way of the end's landmarks; the sides of the tail in
    // proportion along the sides of the stroke between them.
    const own = [0, ...ends.ownAt, stretchLength]
    const other = [0, ...ends.otherAt, before + after]
    const last = own.length - 1
    own.forEach((ownAt, index) => {
      const anchor = anchorAt(first.arc + ownAt, landing[0] + other[index], 3)
      anchors.push(index > 0 && index < last ? { ...anchor, strong: true } : anchor)
    })
    for (const [lo, hi] of [[0, 1], [last - 1, last]]) {
      for (const fraction of [0.25, 0.5, 0.75]) {
        anchors.push(anchorAt(first.arc + own[lo] + (own[hi] - own[lo]) * fraction, landing[0] + other[lo] + (other[hi] - other[lo]) * fraction, 2))
      }
    }
    return { anchors, stretch: { contour: contourIndex, start: first.arc, end: second.arc } }
  }
  push(first.arc, landing[0], 3)
  push(second.arc, landing[2], 3)
  const tipOffset = forwardOffset(first.arc, tipHit.arc, contour.total)
  push(tipHit.arc, landing[1], 3)
  // Points along both sides: by arc in proportion within each half.
  for (const fraction of [0.25, 0.5, 0.75]) {
    push(first.arc + tipOffset * fraction, landing[0] + before * fraction, 2)
    push(tipHit.arc + (stretchLength - tipOffset) * fraction, landing[1] + after * fraction, 2)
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
  const pairs = pairStrokes(fromGlyph, toGlyph, match)
  const anchors = [
    ...sideAnchors(fromGlyph, toGlyph, match, spacing),
    ...junctionAnchors(fromGlyph, toGlyph, match, pairs),
    ...crotchAnchors(fromGlyph, toGlyph, match, pairs),
    ...endAnchors(fromGlyph, toGlyph, match)
  ]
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
