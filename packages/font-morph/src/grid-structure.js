// One shared outline structure for a glyph in N fonts.
//
// The first font is the reference and is paired with each of the others. The
// pairings do not have to agree on the structure of the reference:
//
// - A pairing may cut a loop of the reference open (its outer contour joined
//   to a counter through a zero-width seam) because the other font has an open
//   stroke there. That cut is then made in every master: a pairing that kept
//   the loop closed walks the same path (round the outer contour, across the
//   seam, round the counter and back), with the seam drawn between the points
//   its own outlines have there, so its morph is exactly what it was.
// - A pairing may have a contour the reference lacks. Every master gets that
//   contour; where a font has nothing to draw it is a single point (no area).
// - A contour of the reference that a font lacks is a single point there.
//
// The walk round one reference contour and the counters joined to it is laid
// out on one axis `g` (arc length), cut into slots: stretches of an original
// contour between two seams, and the seams themselves. Every pairing says
// which of its own outline pieces covers which part of every slot, all the
// cut points are collected, and each master is cut at all of them.

import {
  alignContours,
  curveSource,
  locateOnCurves,
  mergeCurveAlignments,
  pieceBetween,
  pointAtArc
} from './skeleton-corners.js'

const mod = (value, total) => ((value % total) + total) % total

function pointPiece(point) {
  return [point.x, point.y, point.x, point.y, point.x, point.y, point.x, point.y]
}

function linePiece(a, b) {
  return [
    a.x, a.y,
    a.x + (b.x - a.x) / 3, a.y + (b.y - a.y) / 3,
    a.x + ((b.x - a.x) * 2) / 3, a.y + ((b.y - a.y) * 2) / 3,
    b.x, b.y
  ]
}

const lerpPoint = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

// Where a point of the reference glyph lies in the other font of a pairing:
// an affine map fitted to the matched outline points of the pairing, weighted
// towards the ones near the point (moving least squares). Used to place the
// zero-area stand-in of a contour a font lacks where that font's own strokes
// are, not where the reference's are: a stand-in left at the reference's
// position grows, in a blend, into a speck or a bite at the wrong place.
export function pairingTransfer(pairing) {
  const samples = []
  for (const pair of pairing.pairs ?? []) {
    if (!pair?.curves?.ranges) continue
    const from = pair.fromShape
    const to = pair.toShape
    for (const range of pair.curves.ranges) {
      if (range.a1 - range.a0 < 1e-9 || range.b1 - range.b0 < 1e-9) continue
      for (const f of [0, 0.5]) {
        samples.push([
          pointAtArc(from.points, from.cum, range.a0 + (range.a1 - range.a0) * f),
          pointAtArc(to.points, to.cum, range.b0 + (range.b1 - range.b0) * f)
        ])
      }
    }
  }
  if (samples.length < 3) return null
  return (at) => {
    // Weighted means, then the weighted least-squares affine part.
    let sw = 0
    let px = 0
    let py = 0
    let qx = 0
    let qy = 0
    const weights = samples.map(([p]) => {
      const d2 = (p.x - at.x) ** 2 + (p.y - at.y) ** 2
      return 1 / (d2 + 400)
    })
    samples.forEach(([p, q], i) => {
      const w = weights[i]
      sw += w
      px += w * p.x
      py += w * p.y
      qx += w * q.x
      qy += w * q.y
    })
    px /= sw
    py /= sw
    qx /= sw
    qy /= sw
    let a = 0
    let b = 0
    let c = 0
    let ux = 0
    let uy = 0
    let vx = 0
    let vy = 0
    samples.forEach(([p, q], i) => {
      const w = weights[i]
      const dx = p.x - px
      const dy = p.y - py
      const ex = q.x - qx
      const ey = q.y - qy
      a += w * dx * dx
      b += w * dx * dy
      c += w * dy * dy
      ux += w * dx * ex
      uy += w * dy * ex
      vx += w * dx * ey
      vy += w * dy * ey
    })
    const det = a * c - b * b
    const dx = at.x - px
    const dy = at.y - py
    if (!(Math.abs(det) > 1e-9 * (a * c + 1e-12))) return { x: qx + dx, y: qy + dy }
    // M = [[ux, uy], [vx, vy]] * inverse([[a, b], [b, c]])
    const i00 = c / det
    const i01 = -b / det
    const i11 = a / det
    const m00 = ux * i00 + uy * i01
    const m01 = ux * i01 + uy * i11
    const m10 = vx * i00 + vy * i01
    const m11 = vx * i01 + vy * i11
    return { x: qx + m00 * dx + m01 * dy, y: qy + m10 * dx + m11 * dy }
  }
}

// Arc position of (curve segment, curve time) on an analysed contour: the
// inverse of locateOnCurves.
function arcLocator(shape) {
  const points = shape.points
  const count = points.length
  if (!points.every((point) => point.seg !== undefined)) {
    // A plain polygon: one straight "curve" per vertex.
    return (seg, t) => shape.cum[seg] + (shape.cum[seg + 1] - shape.cum[seg]) * t
  }
  const firstOf = new Map()
  points.forEach((point, index) => {
    if (!firstOf.has(point.seg)) firstOf.set(point.seg, index)
  })
  const segs = [...firstOf.keys()].sort((a, b) => a - b)
  return (seg, t) => {
    let index = firstOf.get(seg)
    if (index === undefined) {
      // A curve too short to keep a vertex: the next one that has one.
      const next = segs.find((candidate) => candidate > seg)
      return next === undefined ? shape.total : shape.cum[firstOf.get(next)]
    }
    if (t <= points[index].t) return shape.cum[index]
    while (index + 1 < count && points[index + 1].seg === seg && points[index + 1].t <= t) index += 1
    const next = points[(index + 1) % count]
    const nextTime = index + 1 < count && next.seg === seg && next.t > points[index].t ? next.t : 1
    const fraction = nextTime > points[index].t ? Math.min(1, (t - points[index].t) / (nextTime - points[index].t)) : 0
    return shape.cum[index] + (shape.cum[index + 1] - shape.cum[index]) * fraction
  }
}

// shapes: the analysed contours of the reference glyph, uncut.
// pairings[k]: { pairs, grid } of buildCompoundGlyphInterpolator(reference, font k + 1).
// Returns { contours: [{ masters: [pieces per font] }] },
// or { rerun: Map(pairing index -> Map(hole -> { a, b })) } when pairings cut
// the same loop at different places and must be built again with the given
// cuts. Throws when the pairings cannot share one structure.
export function mergeGridStructure(shapes, pairings) {
  const locators = shapes.map(arcLocator)
  const masterCount = pairings.length + 1

  // --- Where the reference is cut open ------------------------------------
  const excursions = new Map()
  const rerun = new Map()
  pairings.forEach((pairing, k) => {
    const originals = pairing.grid.originals
    for (const op of pairing.grid.ops) {
      if (op.side !== 'from' || op.type !== 'open' || !op.cut) continue
      const { outer, hole } = op.cut
      const parent = outer.seam ? -1 : originals.findIndex((record) => record.contour === outer.contour)
      const child = hole.seam ? -1 : originals.findIndex((record) => record.contour === hole.contour)
      if (parent < 0 || child < 0 || child !== op.hole) throw new Error('cut cannot be traced to the reference')
      const cut = {
        hole: child,
        parent,
        alpha: mod(locators[parent](outer.seg, outer.t0), shapes[parent].total),
        beta: mod(locators[child](hole.seg, hole.t0), shapes[child].total),
        a: op.cut.a,
        b: op.cut.b
      }
      const known = excursions.get(child)
      if (!known) {
        excursions.set(child, cut)
        continue
      }
      const off = (x, y, total) => Math.min(mod(x - y, total), mod(y - x, total))
      const same = known.parent === parent &&
        off(known.alpha, cut.alpha, shapes[parent].total) < Math.max(0.5, shapes[parent].total * 0.003) &&
        off(known.beta, cut.beta, shapes[child].total) < Math.max(0.5, shapes[child].total * 0.003)
      if (!same) {
        if (!rerun.has(k)) rerun.set(k, new Map())
        rerun.get(k).set(child, { a: known.a, b: known.b })
      }
    }
  })
  if (rerun.size) return { rerun }

  // --- The walks ------------------------------------------------------------
  const attached = shapes.map(() => [])
  for (const cut of excursions.values()) attached[cut.parent].push(cut)
  const slotsOf = shapes.map(() => [])
  const seamSlots = new Map()
  const walks = []
  const walk = (contour, start, slots, depth) => {
    if (depth > shapes.length) throw new Error('seams form a cycle')
    const total = shapes[contour].total
    // A seam exactly at the start is passed last, after the whole way round.
    const stops = attached[contour]
      .map((cut) => ({ cut, offset: mod(cut.alpha - start, total) || total }))
      .sort((x, y) => x.offset - y.offset)
    let from = 0
    let entry = null
    const stretch = (to, leave) => {
      const slot = { kind: 'arc', contour, s0: start + from, s1: start + to, enter: entry, leave }
      slotsOf[contour].push(slot)
      slots.push(slot)
    }
    for (const stop of stops) {
      if (stop.offset - from < 1e-6 || (excursions.has(contour) && total - stop.offset < 1e-6)) throw new Error('two seams at one point')
      stretch(stop.offset, stop.cut.hole)
      const child = stop.cut.hole
      const A = pointAtArc(shapes[contour].points, shapes[contour].cum, stop.cut.alpha)
      const B = pointAtArc(shapes[child].points, shapes[child].cum, stop.cut.beta)
      const length = Math.max(Math.hypot(B.x - A.x, B.y - A.y), 1e-3)
      const out = { kind: 'seam', hole: child, dir: 0, from: A, to: B, length }
      const back = { kind: 'seam', hole: child, dir: 1, from: B, to: A, length }
      seamSlots.set(`${child}:0`, out)
      seamSlots.set(`${child}:1`, back)
      slots.push(out)
      walk(child, stop.cut.beta, slots, depth + 1)
      slots.push(back)
      from = stop.offset
      entry = child
    }
    if (from < total || !stops.length) stretch(total, null)
    // The first and last stretch of a contour that was entered through a
    // seam both end at that seam; an uncut contour wraps round onto itself.
    const own = slotsOf[contour]
    own[0].enter = excursions.has(contour) ? contour : (stops.length ? stops[stops.length - 1].cut.hole : null)
    own[own.length - 1].leave = own[own.length - 1].leave ?? (excursions.has(contour) ? contour : null)
  }
  shapes.forEach((shape, contour) => {
    if (excursions.has(contour)) return
    const slots = []
    const first = attached[contour].length ? Math.min(...attached[contour].map((cut) => cut.alpha)) : 0
    walk(contour, first, slots, 0)
    let g = 0
    for (const slot of slots) {
      slot.g0 = g
      g += slot.kind === 'arc' ? slot.s1 - slot.s0 : slot.length
      slot.g1 = g
      slot.items = pairings.map(() => [])
      slot.blank = pairings.map(() => null)
      slot.walk = walks.length
    }
    walks.push({ contour, slots, length: g })
  })
  if (slotsOf.some((slots) => !slots.length)) throw new Error('a contour is on no walk')

  // --- What every pairing draws along the walks -----------------------------
  const extras = []
  // Stretches only one font has: zero length on the reference.
  const inserted = pairings.map(() => [])
  let order = 0
  pairings.forEach((pairing, k) => {
    const { context, originals, matches } = pairing.grid
    const indexOfContour = (contour) => originals.findIndex((candidate) => candidate.contour === contour)
    matches.forEach((match, matchIndex) => {
      const pair = pairing.pairs[matchIndex]
      const fromIndex = context?.from?.indexOf.get(match.from)
      if (fromIndex === undefined) {
        // A contour the reference does not have.
        const toIndex = context?.to?.indexOf.get(match.to)
        if (toIndex === undefined) throw new Error('an added contour has no outline')
        extras.push({ k, hole: match.hole, glyph: context.to.analysis, index: toIndex, part: match.to, at: match.from.center })
        return
      }
      const record = context.from.records[fromIndex]
      const origin = record.contour.origin ?? null
      const covered = origin
        ? [...new Set(origin.filter((entry) => !entry.seam).map((entry) => indexOfContour(entry.contour)))]
        : [originals.indexOf(record)]
      if (covered.some((index) => index < 0)) throw new Error('a contour cannot be traced to the reference')
      // The seams this pairing really has in this outline.
      const real = new Set(origin ? origin.filter((entry) => entry.seam).map((entry) => indexOfContour(entry.seam)) : [])
      for (const hole of real) if (!excursions.has(hole)) throw new Error('unknown seam')

      if (match.to.ghost || !pair) {
        // The font has nothing here: a point (the dot the planner chose).
        if (!match.to.ghost) throw new Error('a contour has no curve mapping')
        const at = { x: match.to.center.x, y: match.to.center.y }
        for (const index of covered) for (const slot of slotsOf[index]) slot.blank[k] = at
        for (const hole of real) {
          seamSlots.get(`${hole}:0`).blank[k] = at
          seamSlots.get(`${hole}:1`).blank[k] = at
        }
        return
      }

      const from = pair.fromShape
      const to = pair.toShape
      const resolve = origin
        ? (arc) => {
            const hit = locateOnCurves(from.points, from.cum, arc)
            const entry = origin[hit.seg]
            const time = entry.t0 + (entry.t1 - entry.t0) * hit.t
            if (entry.seam) return { seam: indexOfContour(entry.seam), dir: entry.dir, f: time }
            const contour = indexOfContour(entry.contour)
            return { contour, s: locators[contour](entry.seg, time) }
          }
        : (arc) => ({ contour: covered[0], s: arc })
      const tiny = from.total * 1e-7
      let last = null
      const pending = []
      const put = (slot, g0, g1, b0, b1) => {
        const item = { g0, g1, to, b0, b1, slot, order: order += 1 }
        slot.items[k].push(item)
        last = item
      }
      for (const range of pair.curves.ranges) {
        const length = range.a1 - range.a0
        if (length < tiny) {
          if (range.b1 - range.b0 < to.total * 1e-7) continue
          const insertion = { to, b0: range.b0, b1: range.b1, after: last, order: order += 1 }
          if (!last) pending.push(insertion)
          inserted[k].push(insertion)
          continue
        }
        const middle = resolve((range.a0 + range.a1) / 2)
        const low = resolve(range.a0 + length * 1e-4)
        const high = resolve(range.a1 - length * 1e-4)
        if (middle.seam !== undefined) {
          const slot = seamSlots.get(`${middle.seam}:${middle.dir}`)
          const f0 = low.seam === middle.seam && low.dir === middle.dir ? Math.min(low.f, middle.f) : 0
          const f1 = high.seam === middle.seam && high.dir === middle.dir ? Math.max(high.f, middle.f) : 1
          put(slot, slot.g0 + f0 * slot.length, slot.g0 + f1 * slot.length, range.b0, range.b1)
          continue
        }
        const total = shapes[middle.contour].total
        let back = low.contour === middle.contour ? mod(middle.s - low.s, total) : 0
        let ahead = high.contour === middle.contour ? mod(high.s - middle.s, total) : 0
        if (back > total / 2) back = 0
        if (ahead > total / 2) ahead = 0
        const own = slotsOf[middle.contour]
        let position = -1
        let centre = 0
        own.forEach((slot, index) => {
          if (position >= 0) return
          const offset = mod(middle.s - slot.s0, total)
          if (offset <= slot.s1 - slot.s0) {
            position = index
            centre = slot.s0 + offset
          }
        })
        if (position < 0) throw new Error('a piece lies on no stretch')
        const slot = own[position]
        const u0 = centre - back
        const u1 = centre + ahead
        const span = Math.max(u1 - u0, 1e-12)
        const bAt = (u) => range.b0 + ((range.b1 - range.b0) * (u - u0)) / span
        const inside0 = Math.max(u0, slot.s0)
        const inside1 = Math.min(u1, slot.s1)
        // Past the end of the stretch: across a seam this pairing really has,
        // nothing lies there (rounding); across one it does not have, the
        // piece simply continues on the next stretch of the same contour.
        if (u0 < slot.s0 - tiny && !real.has(slot.enter)) {
          const previous = own[(position - 1 + own.length) % own.length]
          const reach = Math.min(slot.s0 - u0, previous.s1 - previous.s0)
          put(previous, previous.g1 - reach, previous.g1, bAt(slot.s0 - reach), bAt(slot.s0))
        }
        put(slot, slot.g0 + (inside0 - slot.s0), slot.g0 + (inside1 - slot.s0), bAt(inside0), bAt(inside1))
        if (u1 > slot.s1 + tiny && !real.has(slot.leave)) {
          const next = own[(position + 1) % own.length]
          const reach = Math.min(u1 - slot.s1, next.s1 - next.s0)
          put(next, next.g0, next.g0 + reach, bAt(slot.s1), bAt(slot.s1 + reach))
        }
      }
      if (!last) throw new Error('a contour has no pieces')
      for (const insertion of pending) insertion.after = last
    })
  })

  // --- Every master cut at every cut point ---------------------------------
  const sources = new Map()
  const sourceOf = (shape) => {
    if (!sources.has(shape)) sources.set(shape, curveSource(shape))
    return sources.get(shape)
  }
  const drawn = (shape, b0, b1) => (b1 - b0 < shape.total * 1e-7
    ? pointPiece(pointAtArc(shape.points, shape.cum, b0))
    : pieceBetween(sourceOf(shape), shape.cum, b0, b1))

  const contours = walks.map(({ slots, length }, walkIndex) => {
    const eps = Math.max(length * 1e-7, 1e-9)
    let cuts = [0, length]
    // A stretch only one font has: { g, k, to, b0, b1, order }.
    const only = []
    for (const slot of slots) {
      cuts.push(slot.g0, slot.g1)
      if (slot.kind === 'arc') {
        // Every node of the reference outline.
        const shape = shapes[slot.contour]
        sourceOf(shape).points.forEach((point, index) => {
          if (point.t !== 0) return
          const offset = mod(shape.cum[index] - slot.s0, shape.total)
          if (offset > 0 && offset < slot.s1 - slot.s0) cuts.push(slot.g0 + offset)
        })
      }
      pairings.forEach((_, k) => {
        const items = slot.items[k].sort((x, y) => (x.g0 + x.g1) - (y.g0 + y.g1))
        if (!items.length) return
        // The pieces must tile the slot: close the gaps and overlaps that
        // rounding (and the vertices dropped round a cut) leave.
        const bounds = [slot.g0]
        for (let index = 1; index < items.length; index += 1) {
          const joint = (items[index - 1].g1 + items[index].g0) / 2
          bounds.push(Math.min(slot.g1, Math.max(bounds[index - 1], joint)))
        }
        bounds.push(slot.g1)
        slot.items[k] = items.filter((item, index) => {
          item.g0 = bounds[index]
          item.g1 = bounds[index + 1]
          if (item.g1 - item.g0 >= eps) {
            cuts.push(item.g0, item.g1)
            return true
          }
          // Squeezed to nothing on the reference.
          item.squeezed = true
          if (item.b1 - item.b0 >= item.to.total * 1e-7) only.push({ g: item.g0, k, to: item.to, b0: item.b0, b1: item.b1, order: item.order })
          return false
        })
      })
    }
    pairings.forEach((_, k) => {
      for (const insertion of inserted[k]) {
        const after = insertion.after
        if (after.slot.walk !== walkIndex) continue
        only.push({ g: after.squeezed ? after.g0 : after.g1, k, to: insertion.to, b0: insertion.b0, b1: insertion.b1, order: insertion.order })
      }
    })
    only.sort((x, y) => x.g - y.g || x.k - y.k || x.order - y.order)

    cuts.sort((x, y) => x - y)
    const kept = []
    for (const cut of cuts) if (!kept.length || cut - kept[kept.length - 1] >= eps) kept.push(cut)
    cuts = kept
    if (length - cuts[cuts.length - 1] < eps && cuts.length > 1) cuts[cuts.length - 1] = length
    else cuts.push(length)

    // Entries are cubic pieces, or placeholders settled once the pieces
    // around them are known: { point } and { seam: [f0, f1] }.
    const masters = Array.from({ length: masterCount }, () => [])
    let nextOnly = 0
    const emitOnly = (limit) => {
      while (nextOnly < only.length && only[nextOnly].g <= limit) {
        const entry = only[nextOnly]
        nextOnly += 1
        masters[0].push({ point: true })
        pairings.forEach((_, k) => masters[k + 1].push(k === entry.k ? drawn(entry.to, entry.b0, entry.b1) : { point: true }))
      }
    }
    let slotIndex = 0
    for (let index = 0; index + 1 < cuts.length; index += 1) {
      const ga = cuts[index]
      const gb = cuts[index + 1]
      emitOnly(ga + eps)
      while (slotIndex + 1 < slots.length && slots[slotIndex].g1 < gb - eps) slotIndex += 1
      const slot = slots[slotIndex]
      const span = Math.max(slot.g1 - slot.g0, 1e-12)
      const f0 = Math.max(0, (ga - slot.g0) / span)
      const f1 = Math.min(1, (gb - slot.g0) / span)
      if (slot.kind === 'arc') {
        const shape = shapes[slot.contour]
        masters[0].push(pieceBetween(sourceOf(shape), shape.cum, slot.s0 + (ga - slot.g0), slot.s0 + (gb - slot.g0)))
      } else {
        masters[0].push(linePiece(lerpPoint(slot.from, slot.to, f0), lerpPoint(slot.from, slot.to, f1)))
      }
      pairings.forEach((_, k) => {
        const item = slot.items[k].find((candidate) => candidate.g0 <= ga + eps && candidate.g1 >= gb - eps)
        if (item) {
          const reach = (item.b1 - item.b0) / (item.g1 - item.g0)
          masters[k + 1].push(drawn(item.to, item.b0 + reach * Math.max(0, ga - item.g0), item.b0 + reach * Math.min(item.g1 - item.g0, gb - item.g0)))
        } else if (slot.items[k].length) {
          throw new Error('a piece is not covered')
        } else if (slot.blank[k]) {
          masters[k + 1].push(pointPiece(slot.blank[k]))
        } else if (slot.kind === 'seam') {
          masters[k + 1].push({ seam: [f0, f1] })
        } else {
          throw new Error('a stretch is not covered')
        }
      })
    }
    emitOnly(Infinity)

    for (const pieces of masters) {
      const count = pieces.length
      const concrete = (from, step) => {
        for (let offset = 1; offset <= count; offset += 1) {
          const piece = pieces[mod(from + step * offset, count)]
          if (Array.isArray(piece)) return piece
        }
        throw new Error('a master has no outline')
      }
      // Seams this font does not have, drawn between its own two outlines.
      const settled = pieces.map((piece, index) => {
        if (!piece.seam) return piece
        const before = concrete(index, -1)
        const after = concrete(index, 1)
        const P = { x: before[6], y: before[7] }
        const Q = { x: after[0], y: after[1] }
        return linePiece(lerpPoint(P, Q, piece.seam[0]), lerpPoint(P, Q, piece.seam[1]))
      })
      settled.forEach((piece, index) => {
        pieces[index] = piece
      })
      for (let index = 0; index < count; index += 1) {
        if (!pieces[index].point) continue
        const after = concrete(index, 1)
        pieces[index] = pointPiece({ x: after[0], y: after[1] })
      }
    }
    return { masters }
  })

  const transfers = pairings.map(pairingTransfer)
  // Reference position of a stand-in point -> its position in master m.
  const placeIn = (master, at) => (master === 0 || !transfers[master - 1] ? at : transfers[master - 1](at))
  return { contours: [...contours, ...addedContours(extras, masterCount, placeIn)] }
}

// Contours the reference lacks. The ones several fonts have in the same place
// become one contour, matched between those fonts directly; in the reference
// and in the fonts without it the contour is a single point.
function addedContours(extras, masterCount, placeIn = (master, at) => at) {
  const groups = []
  const size = (part) => Math.max(part.bounds.x2 - part.bounds.x1, part.bounds.y2 - part.bounds.y1)
  for (const extra of extras) {
    let best = null
    for (const group of groups) {
      if (group.hole !== extra.hole || group.members.some((member) => member.k === extra.k)) continue
      const first = group.members[0]
      const distance = Math.hypot(first.part.center.x - extra.part.center.x, first.part.center.y - extra.part.center.y)
      if (distance > 0.5 * Math.max(size(first.part), size(extra.part))) continue
      if (!best || distance < best.distance) best = { group, distance }
    }
    if (best) best.group.members.push(extra)
    else groups.push({ hole: extra.hole, members: [extra] })
  }

  const contours = []
  const single = (member) => {
    const shape = member.glyph.contours[member.index]
    const pieces = curveSource(shape).curves.map((curve) => [...curve])
    if (!pieces.length) throw new Error('an added contour has no outline')
    contours.push({
      masters: Array.from({ length: masterCount }, (_, master) => {
        if (master === member.k + 1) return pieces
        const at = pointPiece(placeIn(master, member.at))
        return pieces.map(() => [...at])
      })
    })
  }
  for (const group of groups) {
    const [first, ...rest] = group.members
    const pairs = []
    const joined = [first]
    for (const member of rest) {
      const options = { count: 96, curves: true }
      const aligned = alignContours(first.glyph, first.index, member.glyph, member.index, options) ??
        alignContours(first.glyph, first.index, member.glyph, member.index, { ...options, rotation: true })
      if (aligned?.curves?.ranges?.length) {
        pairs.push({ curves: aligned.curves, fromShape: aligned.fromShape, toShape: aligned.toShape })
        joined.push(member)
      } else {
        single(member)
      }
    }
    const merged = pairs.length ? mergeCurveAlignments(pairs) : null
    if (!merged) {
      joined.forEach(single)
      continue
    }
    contours.push({
      masters: Array.from({ length: masterCount }, (_, master) => {
        const position = joined.findIndex((member) => member.k + 1 === master)
        if (position >= 0) return merged[position]
        const at = pointPiece(placeIn(master, first.at))
        return merged[0].map(() => [...at])
      })
    })
  }
  return contours
}
