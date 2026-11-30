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

import { fitAlignment, normalizeToFrame, pointAtArc, unmatchedStrokeEnds } from './skeleton-corners.js'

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

function nearestSample(lists, norm, tangent = null, minimumAlong = 0, allowed = null) {
  let best = null
  let bestDistance = Infinity
  for (const list of lists) {
    for (const sample of list.samples) {
      if (allowed && !allowed(sample)) continue
      if (tangent && Math.abs(sample.tangentNorm.x * tangent.x + sample.tangentNorm.y * tangent.y) < minimumAlong) continue
      const distance = (sample.norm.x - norm.x) ** 2 + (sample.norm.y - norm.y) ** 2
      if (distance < bestDistance) {
        bestDistance = distance
        best = sample
      }
    }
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
    }
  }
}

// Nearest centre-line sample of a glyph point (glyph coordinates).
function footOf(lists, point) {
  let best = null
  let bestDistance = Infinity
  for (const list of lists) {
    for (const sample of list.samples) {
      const distance = (sample.point.x - point.x) ** 2 + (sample.point.y - point.y) ** 2
      if (distance < bestDistance) {
        bestDistance = distance
        best = sample
      }
    }
  }
  return best
}

// First crossing of a ray with the outline: { contour, arc, point, distance }.
function castRay(glyph, origin, direction, limit, only = null) {
  let best = null
  glyph.contours.forEach((contour, contourIndex) => {
    if (only !== null && contourIndex !== only) return
    const points = contour.points
    const count = points.length
    if (count < 3) return
    for (let index = 0; index < count; index += 1) {
      const a = points[index]
      const b = points[(index + 1) % count]
      const ex = b.x - a.x
      const ey = b.y - a.y
      const denominator = direction.x * ey - direction.y * ex
      if (Math.abs(denominator) < 1e-12) continue
      const wx = a.x - origin.x
      const wy = a.y - origin.y
      const t = (wx * ey - wy * ex) / denominator
      const u = (wx * direction.y - wy * direction.x) / denominator
      if (t <= 1e-9 || t > limit || u < 0 || u > 1) continue
      if (best && t >= best.distance) continue
      const segment = contour.cum[index + 1] - contour.cum[index]
      best = {
        contour: contourIndex,
        arc: contour.cum[index] + segment * u,
        point: { x: a.x + ex * u, y: a.y + ey * u },
        distance: t
      }
    }
  })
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
  const compatible = (sample, candidate) => {
    const ownPaired = sample.rings.filter((hole) => holeMap.has(hole))
    const otherPaired = candidate.rings.filter((hole) => partners.has(hole))
    if (!ownPaired.length && !otherPaired.length) return true
    return ownPaired.some((hole) => candidate.rings.includes(holeMap.get(hole)))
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
      const hit = nearestSample(otherLists, sample.norm, sample.tangentNorm, 0.55, (candidate) => compatible(sample, candidate))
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
      const hit = nearestSample(otherLists, sample.norm, null, 0, (candidate) => compatible(sample, candidate))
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
function tailsOf(coverage, minimumStroke, lone, otherEnds, ownFrame, cuts = []) {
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
      if (cutArm(samples, end, branch, cuts)) {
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
  return {
    fromLists,
    toLists,
    from,
    to,
    tails: {
      from: tailsOf(from, (fromGlyph.size || 1) * TAIL_MINIMUM, new Set(unmatchedStrokeEnds(fromGlyph, toGlyph).map((tip) => tip.branch)),
        { fitted: endsOf(toGlyph, place), framed: endsOf(toGlyph, null) }, fromGlyph.frame, cuts.from ?? []),
      to: tailsOf(to, (toGlyph.size || 1) * TAIL_MINIMUM, new Set(unmatchedStrokeEnds(toGlyph, fromGlyph).map((tip) => tip.branch)),
        { fitted: endsOf(fromGlyph, null), framed: endsOf(fromGlyph, null) }, toGlyph.frame, cuts.to ?? [])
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
  const anchors = sideAnchors(fromGlyph, toGlyph, match, spacing)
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
