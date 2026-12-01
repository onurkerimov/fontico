// Deep matching (opt-in, options.matcher = 'deep'): a correspondence of two
// analysed glyphs (see skeleton-corners.js) for shapes far from the usual
// serif and sans forms — script, handwriting and display letters whose
// strokes loop, cross and overlap.
//
//   1. penStrokes()     splits each centre line into the strokes a pen would
//                       draw: through every junction a stroke goes on along
//                       the straightest way, so a stroke that crosses another
//                       (the arm of a script "K" crossing its leg, a loop that
//                       crosses itself) stays one stroke.
//   2. pairPenStrokes() pairs the strokes of the two glyphs globally (an
//                       optimal assignment) by shape, place, direction and
//                       length, each pair laid on each other by dynamic time
//                       warping along their length. A stroke without a partner
//                       retracts into the junction it grows from; one close to
//                       an already paired stroke rides along on it.
//   3. alignOutlines()  turns the pairing into a correspondence of the
//                       outlines: every outline point predicts where it lands
//                       on the other glyph (same stroke, same place along it,
//                       same side) and a cyclic dynamic time warping of the two
//                       outlines picks the order-preserving correspondence that
//                       agrees best with those predictions, both ways.
//   4. A few pairings (the best one and its neighbours) are tried, and the one
//      whose blends at 25 / 50 / 75 % fold least is kept.
//
// The result is a set of outline anchors per pair of contours, used in place
// of the corner anchors (resampleByAnchors / resampleCurvesByAnchors), so the
// output keeps the usual piece structure (variable fonts, N-master grids).

import { normalizeToFrame, pointAtArc, resampleByAnchors, resampleCurvesByAnchors } from './skeleton-corners.js'

const PATH_SAMPLES = 32
// What cutting one stroke in two at a soft turn costs the pairing.
const SPLIT_COST = 0.05
// How much straighter than a right angle a stroke must run on through a
// junction (cosine of the largest turn).
const CONTINUE = 0.5

// ---------------------------------------------------------------------------
// Pen strokes
// ---------------------------------------------------------------------------

function polylineAt(points, along, s) {
  let index = 0
  while (index < along.length - 2 && along[index + 1] < s) index += 1
  const a = points[index]
  const b = points[Math.min(index + 1, points.length - 1)]
  const span = along[Math.min(index + 1, along.length - 1)] - along[index]
  const f = span > 0 ? Math.max(0, Math.min(1, (s - along[index]) / span)) : 0
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, index, f }
}

function unit(x, y) {
  const length = Math.hypot(x, y) || 1
  return { x: x / length, y: y / length }
}

// Strokes of a glyph's centre line as a pen would draw them.
// Returns [{ id, closed, points, radii, cum, length, tangents, freeStart,
// freeEnd, branches }], each resampled evenly.
export function penStrokes(glyph) {
  const skeleton = glyph?.skeleton
  if (!skeleton?.branches?.length) return []
  const size = Math.max(glyph.size || 1, 1e-6)
  const cell = skeleton.cell || size / 100
  const branches = skeleton.branches.filter((branch) => branch.points.length >= 2 && branch.length > 0)
  const byId = new Map(branches.map((branch) => [branch.id, branch]))

  // Graph nodes: branch ends that meet.
  const parent = new Map()
  const find = (key) => {
    while (parent.get(key) !== key) {
      parent.set(key, parent.get(parent.get(key)))
      key = parent.get(key)
    }
    return key
  }
  const union = (a, b) => parent.set(find(a), find(b))
  const ends = []
  for (const branch of branches) {
    if (branch.closed) continue
    for (const side of [0, 1]) {
      const key = `${branch.id}:${side}`
      parent.set(key, key)
      ends.push({ key, branch, side, point: side ? branch.end : branch.start, terminal: side ? branch.terminalEnd : branch.terminalStart })
    }
  }
  const reach = cell * 3
  for (let i = 0; i < ends.length; i += 1) {
    for (let j = i + 1; j < ends.length; j += 1) {
      if (ends[i].terminal || ends[j].terminal) continue
      if (Math.hypot(ends[i].point.x - ends[j].point.x, ends[i].point.y - ends[j].point.y) < reach) union(ends[i].key, ends[j].key)
    }
  }
  // Short links between two junctions (two three-way junctions where strokes
  // cross) and short spurs are folded into the junction.
  const skipped = new Set()
  for (const branch of branches) {
    if (branch.closed) continue
    const short = branch.length < branch.radius * 2.2
    if (!short) continue
    if (!branch.terminalStart && !branch.terminalEnd) {
      union(`${branch.id}:0`, `${branch.id}:1`)
      skipped.add(branch.id)
    } else if ((branch.terminalStart !== branch.terminalEnd) && branch.length < branch.radius * 1.5) {
      skipped.add(branch.id)
    }
  }

  // Direction each branch leaves its end by (pointing away from the junction).
  const away = (branch, side) => {
    const length = branch.length
    const near = Math.min(branch.radius, length * 0.25)
    const far = Math.min(branch.radius * 4, length * 0.6)
    const a = polylineAt(branch.points, branch.along, side ? length - near : near)
    const b = polylineAt(branch.points, branch.along, side ? length - far : far)
    return unit(b.x - a.x, b.y - a.y)
  }
  const nodes = new Map()
  for (const end of ends) {
    if (skipped.has(end.branch.id) || end.terminal) continue
    const node = find(end.key)
    if (!nodes.has(node)) nodes.set(node, [])
    nodes.get(node).push({ ...end, direction: away(end.branch, end.side) })
  }
  // Through every junction, the straightest continuations first.
  const partner = new Map()
  for (const list of nodes.values()) {
    const candidates = []
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const dot = list[i].direction.x * list[j].direction.x + list[i].direction.y * list[j].direction.y
        if (dot < -CONTINUE) candidates.push({ a: list[i], b: list[j], dot })
      }
    }
    candidates.sort((p, q) => p.dot - q.dot)
    for (const { a, b } of candidates) {
      if (partner.has(a.key) || partner.has(b.key)) continue
      partner.set(a.key, b)
      partner.set(b.key, a)
    }
  }

  const visited = new Set()
  const chains = []
  const walk = (branch, side) => {
    const chain = []
    let current = { branch, side }
    while (current && !visited.has(current.branch.id)) {
      visited.add(current.branch.id)
      chain.push({ branch: current.branch, forward: current.side === 0 })
      const next = partner.get(`${current.branch.id}:${1 - current.side}`)
      current = next ? { branch: next.branch, side: next.side } : null
    }
    return chain
  }
  const usable = branches.filter((branch) => !skipped.has(branch.id))
  for (const branch of usable) {
    if (branch.closed || visited.has(branch.id)) continue
    for (const side of [0, 1]) {
      if (visited.has(branch.id)) break
      if (!partner.has(`${branch.id}:${side}`)) {
        const chain = walk(branch, side)
        if (chain.length) chains.push({ chain, closed: false })
      }
    }
  }
  for (const branch of usable) {
    if (visited.has(branch.id)) continue
    if (branch.closed) {
      visited.add(branch.id)
      chains.push({ chain: [{ branch, forward: true }], closed: true })
      continue
    }
    const chain = walk(branch, 0)
    if (chain.length) chains.push({ chain, closed: true })
  }

  const step = size / 150
  const strokes = []
  for (const { chain, closed } of chains) {
    const points = []
    const radii = []
    for (const { branch, forward } of chain) {
      const order = branch.points.map((_, index) => (forward ? index : branch.points.length - 1 - index))
      for (const index of order) {
        const point = branch.points[index]
        const last = points[points.length - 1]
        if (last && Math.hypot(last.x - point.x, last.y - point.y) < 1e-9) continue
        points.push(point)
        radii.push(Math.min(branch.radii[index], branch.radius * 1.6))
      }
    }
    if (points.length < 2) {
      points.push({ ...points[0] })
      radii.push(radii[0])
    }
    const radius = chain.reduce((sum, entry) => sum + entry.branch.radius * entry.branch.length, 0) / Math.max(chain.reduce((sum, entry) => sum + entry.branch.length, 0), 1e-9)
    const first = chain[0]
    const last = chain[chain.length - 1]
    const whole = makeStroke(points, radii, radius, step, closed)
    const meta = {
      branches: chain.map((entry) => entry.branch.id),
      freeStart: !closed && (first.forward ? first.branch.terminalStart : first.branch.terminalEnd),
      freeEnd: !closed && (last.forward ? last.branch.terminalEnd : last.branch.terminalStart)
    }
    // A pen that turns back sharply (the foot of a "v", the cusp where a
    // script "r" goes down and up again) draws two strokes, junction or not.
    const cusps = closed ? [] : cuspsOf(whole, radius, -0.5)
    const bounds = [0, ...cusps, whole.points.length - 1]
    for (let k = 0; k < bounds.length - 1; k += 1) {
      const piece = cusps.length
        ? makeStroke(whole.points.slice(bounds[k], bounds[k + 1] + 1), whole.radii.slice(bounds[k], bounds[k + 1] + 1), radius, step, false)
        : whole
      // Softer turns where the pen may also have started a new stroke: tried
      // as splits by the pairing (see splitStroke).
      const soft = piece.closed ? [] : cuspsOf(piece, radius, 0.2)
      strokes.push({ ...piece, branches: meta.branches, freeStart: k === 0 && meta.freeStart, freeEnd: k === bounds.length - 2 && meta.freeEnd, cusp: cusps.length > 0, soft, step })
    }
  }
  return strokes.map((stroke, id) => ({ ...stroke, id }))
}

// The strokes with one of them cut in two at sample `at`.
export function splitStroke(strokes, id, at) {
  const stroke = strokes[id]
  const pieces = [[0, at], [at, stroke.points.length - 1]].map(([first, last], k) => ({
    ...makeStroke(stroke.points.slice(first, last + 1), stroke.radii.slice(first, last + 1), stroke.radius, stroke.step, false),
    branches: stroke.branches,
    freeStart: k === 0 && stroke.freeStart,
    freeEnd: k === 1 && stroke.freeEnd,
    cusp: true,
    soft: [],
    step: stroke.step
  }))
  return [...strokes.slice(0, id), ...pieces, ...strokes.slice(id + 1)].map((entry, index) => ({ ...entry, id: index }))
}

// A polyline resampled evenly, with tangents over about a stroke width.
function makeStroke(points, radii, radius, step, closed) {
  const along = [0]
  for (let index = 1; index < points.length; index += 1) along.push(along[index - 1] + Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y))
  const length = along[along.length - 1]
  const count = Math.max(2, Math.round(length / step) + 1)
  const samples = []
  const sampleRadii = []
  for (let index = 0; index < count; index += 1) {
    const at = polylineAt(points, along, (length * index) / (count - 1))
    samples.push({ x: at.x, y: at.y })
    sampleRadii.push(radii[at.index] + ((radii[Math.min(at.index + 1, radii.length - 1)] - radii[at.index]) * at.f))
  }
  const window = Math.max(1, Math.round(radius / Math.max(length / (count - 1), 1e-9)))
  const tangents = samples.map((_, index) => {
    const before = samples[Math.max(0, index - window)]
    const after = samples[Math.min(count - 1, index + window)]
    return unit(after.x - before.x, after.y - before.y)
  })
  return { closed, points: samples, radii: sampleRadii, radius, length, tangents }
}

// Sample indices where a stroke turns by more than acos(threshold) (about
// 120 degrees: turns back) within a few stroke widths, at least a few stroke widths from its ends and
// from each other.
function cuspsOf(stroke, radius, threshold) {
  const count = stroke.points.length
  const spacing = stroke.length / Math.max(count - 1, 1)
  const window = Math.max(2, Math.round((radius * 3.2) / Math.max(spacing, 1e-9)))
  const margin = Math.max(window, Math.round((radius * 3) / Math.max(spacing, 1e-9)))
  const turns = stroke.points.map((point, index) => {
    if (index < margin || index > count - 1 - margin) return 1
    const before = stroke.points[index - window]
    const after = stroke.points[index + window]
    const a = unit(point.x - before.x, point.y - before.y)
    const b = unit(after.x - point.x, after.y - point.y)
    return a.x * b.x + a.y * b.y
  })
  const cusps = []
  for (let index = margin; index <= count - 1 - margin; index += 1) {
    if (turns[index] > threshold) continue
    let low = true
    for (let k = Math.max(0, index - window); k <= Math.min(count - 1, index + window); k += 1) if (turns[k] < turns[index]) low = false
    if (!low) continue
    if (cusps.length && index - cusps[cusps.length - 1] < margin) continue
    cusps.push(index)
  }
  return cusps
}

// ---------------------------------------------------------------------------
// Pairing pen strokes
// ---------------------------------------------------------------------------

function resampleIndices(count, wanted) {
  return Array.from({ length: wanted }, (_, index) => Math.round(((count - 1) * index) / (wanted - 1)))
}

// Normalised samples of a stroke: positions and tangents in the glyph frame.
function strokeSignature(stroke, frame) {
  const picks = resampleIndices(stroke.points.length, PATH_SAMPLES)
  return picks.map((index) => {
    const point = normalizeToFrame(stroke.points[index], frame)
    const tangent = unit(stroke.tangents[index].x / frame.sx, stroke.tangents[index].y / frame.sy)
    return { x: point.x, y: point.y, tx: tangent.x, ty: tangent.y }
  })
}

// Dynamic time warping of two short sequences with both ends fixed. Returns
// { cost (mean per step), map: for each index of a, the matched index of b }.
function warpSequences(a, b, cellCost) {
  const n = a.length
  const m = b.length
  const D = new Float64Array(n * m).fill(Infinity)
  const move = new Uint8Array(n * m)
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < m; j += 1) {
      const c = cellCost(a[i], b[j])
      if (!i && !j) {
        D[0] = c
        continue
      }
      let best = Infinity
      let from = 0
      if (i && j && D[(i - 1) * m + j - 1] < best) { best = D[(i - 1) * m + j - 1]; from = 1 }
      if (i && D[(i - 1) * m + j] + 1e-3 < best) { best = D[(i - 1) * m + j] + 1e-3; from = 2 }
      if (j && D[i * m + j - 1] + 1e-3 < best) { best = D[i * m + j - 1] + 1e-3; from = 3 }
      D[i * m + j] = best + c
      move[i * m + j] = from
    }
  }
  const map = new Array(n).fill(0)
  const counts = new Array(n).fill(0)
  let i = n - 1
  let j = m - 1
  let steps = 0
  while (true) {
    map[i] += j
    counts[i] += 1
    steps += 1
    const from = move[i * m + j]
    if (!from) break
    if (from === 1) { i -= 1; j -= 1 } else if (from === 2) i -= 1
    else j -= 1
  }
  return { cost: D[n * m - 1] / steps, map: map.map((value, index) => value / counts[index] / (m - 1)) }
}

function signatureCost(p, q) {
  const distance = Math.hypot(p.x - q.x, p.y - q.y)
  const turn = (1 - (p.tx * q.tx + p.ty * q.ty)) / 2
  return distance + 0.25 * turn
}

function reversedSignature(signature) {
  return [...signature].reverse().map((sample) => ({ ...sample, tx: -sample.tx, ty: -sample.ty }))
}

function frameSize(frame) {
  return (frame.sx + frame.sy) / 2
}

// Cost of laying stroke a onto stroke b (both ways round, and every start of
// a closed stroke). Returns { cost, reversed, shift, map }.
function strokePairCost(a, b, sa, sb, frameA, frameB) {
  let best = null
  const lengthA = a.length / frameSize(frameA)
  const lengthB = b.length / frameSize(frameB)
  const lengthCost = 0.12 * Math.abs(Math.log(Math.max(lengthA, 1e-3) / Math.max(lengthB, 1e-3)))
  const closedCost = a.closed !== b.closed ? 0.06 : 0
  const shifts = b.closed ? [0, 4, 8, 12, 16, 20, 24, 28] : [0]
  for (const reversed of [false, true]) {
    for (const shift of shifts) {
      let target = shift ? [...sb.slice(shift), ...sb.slice(0, shift)] : sb
      if (reversed) target = reversedSignature(target)
      const warped = warpSequences(sa, target, signatureCost)
      const cost = warped.cost + lengthCost + closedCost
      if (!best || cost < best.cost) best = { cost, reversed, shift, map: warped.map }
    }
  }
  return best
}

// Optimal assignment of a square cost matrix (Hungarian method).
function assignment(cost) {
  const n = cost.length
  const u = new Float64Array(n + 1)
  const v = new Float64Array(n + 1)
  const p = new Int32Array(n + 1)
  const way = new Int32Array(n + 1)
  for (let i = 1; i <= n; i += 1) {
    p[0] = i
    let j0 = 0
    const minv = new Float64Array(n + 1).fill(Infinity)
    const used = new Uint8Array(n + 1)
    do {
      used[j0] = 1
      const i0 = p[j0]
      let delta = Infinity
      let j1 = 0
      for (let j = 1; j <= n; j += 1) {
        if (used[j]) continue
        const current = cost[i0 - 1][j - 1] - u[i0] - v[j]
        if (current < minv[j]) {
          minv[j] = current
          way[j] = j0
        }
        if (minv[j] < delta) {
          delta = minv[j]
          j1 = j
        }
      }
      for (let j = 0; j <= n; j += 1) {
        if (used[j]) {
          u[p[j]] += delta
          v[j] -= delta
        } else minv[j] -= delta
      }
      j0 = j1
    } while (p[j0] !== 0)
    do {
      const j1 = way[j0]
      p[j0] = p[j1]
      j0 = j1
    } while (j0)
  }
  const result = new Array(n).fill(-1)
  for (let j = 1; j <= n; j += 1) if (p[j]) result[p[j] - 1] = j - 1
  return result
}

// What leaving a stroke without partner costs: more for long strokes.
function retractCost(stroke, frame) {
  return 0.2 + 0.8 * (stroke.length / frameSize(frame))
}

// Pairings of the strokes of two glyphs: the optimal one first, then its
// neighbours (each pair in turn forbidden). Every pairing:
// { pairs: [{ from, to, reversed, shift, map, cost }], cost }.
export function pairPenStrokes(fromStrokes, toStrokes, fromFrame, toFrame, { alternatives = 4 } = {}) {
  const n = fromStrokes.length
  const m = toStrokes.length
  if (!n || !m) return []
  const sa = fromStrokes.map((stroke) => strokeSignature(stroke, fromFrame))
  const sb = toStrokes.map((stroke) => strokeSignature(stroke, toFrame))
  const table = fromStrokes.map((a, i) => toStrokes.map((b, j) => strokePairCost(a, b, sa[i], sb[j], fromFrame, toFrame)))
  const solve = (forbidden) => {
    const size = n + m
    const big = 1e6
    const cost = Array.from({ length: size }, () => new Array(size).fill(big))
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < m; j += 1) cost[i][j] = forbidden.has(`${i}:${j}`) ? big : table[i][j].cost
      cost[i][m + i] = retractCost(fromStrokes[i], fromFrame)
    }
    for (let j = 0; j < m; j += 1) {
      cost[n + j][j] = retractCost(toStrokes[j], toFrame)
      for (let k = 0; k < n; k += 1) cost[n + j][m + k] = 0
    }
    const picks = assignment(cost)
    let total = 0
    const pairs = []
    for (let i = 0; i < size; i += 1) {
      const j = picks[i]
      if (j < 0) continue
      total += cost[i][j]
      if (i < n && j < m) pairs.push({ from: i, to: j, ...table[i][j] })
    }
    if (total >= big) return null
    // Strokes left over that lie along a paired stroke ride on it.
    const extra = []
    for (let i = 0; i < n; i += 1) {
      if (pairs.some((pair) => pair.from === i)) continue
      let best = null
      for (let j = 0; j < m; j += 1) if (!forbidden.has(`${i}:${j}`) && (!best || table[i][j].cost < best.cost)) best = { from: i, to: j, ...table[i][j] }
      if (best && best.cost < retractCost(fromStrokes[i], fromFrame) * 0.5) extra.push({ ...best, secondary: true })
    }
    for (let j = 0; j < m; j += 1) {
      if (pairs.some((pair) => pair.to === j)) continue
      let best = null
      for (let i = 0; i < n; i += 1) if (!forbidden.has(`${i}:${j}`) && (!best || table[i][j].cost < best.cost)) best = { from: i, to: j, ...table[i][j] }
      if (best && best.cost < retractCost(toStrokes[j], toFrame) * 0.5) extra.push({ ...best, secondary: true })
    }
    return { pairs: [...pairs, ...extra], cost: total }
  }
  const best = solve(new Set())
  if (!best) return []
  const results = [best]
  const primary = best.pairs.filter((pair) => !pair.secondary).sort((a, b) => b.cost - a.cost)
  for (const pair of primary.slice(0, alternatives)) {
    const other = solve(new Set([`${pair.from}:${pair.to}`]))
    if (other) results.push(other)
  }
  // The best pairing with the costliest pair run the other way round.
  if (primary.length) {
    const flip = primary[0]
    const a = fromStrokes[flip.from]
    const b = toStrokes[flip.to]
    if (!a.closed && !b.closed) {
      const warped = warpSequences(sa[flip.from], flip.reversed ? sb[flip.to] : reversedSignature(sb[flip.to]), signatureCost)
      results.push({
        cost: best.cost + 0.05,
        pairs: best.pairs.map((pair) => (pair === flip ? { ...pair, reversed: !pair.reversed, map: warped.map, cost: warped.cost } : pair))
      })
    }
  }
  return results
}

// ---------------------------------------------------------------------------
// Outline correspondence
// ---------------------------------------------------------------------------

function nearestStrokeSample(strokes, point) {
  let best = null
  let bestDistance = Infinity
  for (const stroke of strokes) {
    for (let index = 0; index < stroke.points.length; index += 1) {
      const p = stroke.points[index]
      const distance = (p.x - point.x) ** 2 + (p.y - point.y) ** 2
      if (distance < bestDistance) {
        bestDistance = distance
        best = { stroke, index }
      }
    }
  }
  return best
}

// Evenly spaced outline samples, each with its foot on a pen stroke:
// { arc, point, stroke, u, side, offset }.
function outlineSamples(glyph, contourIndex, strokes) {
  const contour = glyph.contours[contourIndex]
  const size = Math.max(glyph.size || 1, 1e-6)
  const count = Math.max(48, Math.min(220, Math.round(contour.total / (size / 90))))
  const samples = []
  for (let index = 0; index < count; index += 1) {
    const arc = (contour.total * index) / count
    const point = pointAtArc(contour.points, contour.cum, arc)
    const foot = nearestStrokeSample(strokes, point)
    if (!foot) return null
    const { stroke } = foot
    const tangent = stroke.tangents[foot.index]
    const origin = stroke.points[foot.index]
    const dx = point.x - origin.x
    const dy = point.y - origin.y
    const cross = tangent.x * dy - tangent.y * dx
    const radius = Math.max(stroke.radii[foot.index], 1e-6)
    samples.push({
      arc,
      point,
      stroke: stroke.id,
      u: stroke.points.length > 1 ? foot.index / (stroke.points.length - 1) : 0,
      side: cross >= 0 ? 1 : -1,
      offset: Math.min(Math.hypot(dx, dy) / radius, 1.5),
      // Beyond the end of the stroke: on its cap.
      along: (dx * tangent.x + dy * tangent.y) / radius
    })
  }
  return samples
}

function sampleMap(map, u) {
  const position = u * (map.length - 1)
  const index = Math.min(map.length - 2, Math.floor(position))
  const f = position - index
  return map[index] + (map[index + 1] - map[index]) * f
}

function strokePoint(stroke, u) {
  const position = Math.max(0, Math.min(1, u)) * (stroke.points.length - 1)
  const index = Math.min(stroke.points.length - 2, Math.floor(position))
  const f = position - index
  const a = stroke.points[index]
  const b = stroke.points[index + 1] ?? a
  const ta = stroke.tangents[index]
  const tb = stroke.tangents[index + 1] ?? ta
  const ra = stroke.radii[index]
  const rb = stroke.radii[index + 1] ?? ra
  return {
    x: a.x + (b.x - a.x) * f,
    y: a.y + (b.y - a.y) * f,
    tangent: unit(ta.x + (tb.x - ta.x) * f, ta.y + (tb.y - ta.y) * f),
    r: ra + (rb - ra) * f
  }
}

// Positions of one glyph predicted on the other by a pairing.
// pairsOf: Map(strokeId -> { other, reversed, shift, map, inverse }) in this
// direction. Returns predict(sample) -> point in the other glyph.
function predictor(own, other, ownStrokes, otherStrokes, pairsOf) {
  const ownFrame = own.frame
  const otherFrame = other.frame
  const byPlace = (point) => {
    const n = normalizeToFrame(point, ownFrame)
    return { x: (n.x - 0.5) * otherFrame.sx + otherFrame.cx, y: (n.y - 0.5) * otherFrame.sy + otherFrame.cy }
  }
  const onPair = (pair, u) => ({ stroke: otherStrokes[pair.other], v: pair.along(u), flip: pair.reversed ? -1 : 1 })
  // Where an unpaired stroke retracts to: the paired stroke it grows from.
  const anchorOf = new Map()
  for (const stroke of ownStrokes) {
    if (pairsOf.has(stroke.id)) continue
    const ends = []
    if (!stroke.freeStart) ends.push(stroke.points[0])
    if (!stroke.freeEnd) ends.push(stroke.points[stroke.points.length - 1])
    if (!ends.length) ends.push(stroke.points[Math.floor(stroke.points.length / 2)])
    const targets = ends.map((point) => {
      const paired = ownStrokes.filter((candidate) => candidate.id !== stroke.id && pairsOf.has(candidate.id))
      const foot = nearestStrokeSample(paired, point)
      if (foot && Math.hypot(foot.stroke.points[foot.index].x - point.x, foot.stroke.points[foot.index].y - point.y) < stroke.radius * 4 + foot.stroke.radius * 2) {
        const at = onPair(pairsOf.get(foot.stroke.id), foot.index / Math.max(foot.stroke.points.length - 1, 1))
        const p = strokePoint(at.stroke, at.v)
        return { x: p.x, y: p.y }
      }
      return byPlace(point)
    })
    anchorOf.set(stroke.id, targets)
  }
  return (sample) => {
    const pair = pairsOf.get(sample.stroke)
    if (!pair) {
      const targets = anchorOf.get(sample.stroke)
      const stroke = ownStrokes[sample.stroke]
      if (targets.length === 2) return sample.u < 0.5 === !stroke.freeStart ? targets[0] : targets[1]
      return targets[0]
    }
    const at = onPair(pair, sample.u)
    const p = strokePoint(at.stroke, at.v)
    const normal = { x: -p.tangent.y * at.flip, y: p.tangent.x * at.flip }
    const reach = p.r * sample.offset
    // Round a cap the side matters less: the point heads on past the end.
    const along = Math.max(0, Math.abs(sample.along) - 0.3) * Math.sign(sample.along) * at.flip
    return {
      x: p.x + normal.x * sample.side * reach * (along ? 0.6 : 1) + p.tangent.x * along * p.r * 0.6,
      y: p.y + normal.y * sample.side * reach * (along ? 0.6 : 1) + p.tangent.y * along * p.r * 0.6
    }
  }
}

// Cyclic dynamic time warping of two outlines. cost: Float64Array n*m.
// Returns the best path as [[i, j]] with j unwrapped (j may exceed m) and the
// start offset.
function cyclicWarp(cost, n, m) {
  // Starts: the best few partners of the first sample.
  const order = Array.from({ length: m }, (_, j) => j).sort((a, b) => cost[a] - cost[b])
  const starts = []
  for (const j of order) {
    if (starts.every((s) => Math.min(Math.abs(s - j), m - Math.abs(s - j)) > m / 16)) starts.push(j)
    if (starts.length >= 5) break
  }
  const D = new Float64Array(n * m)
  const move = new Uint8Array(n * m)
  let best = null
  const penalty = 0.01
  for (const start of starts) {
    D.fill(Infinity)
    for (let i = 0; i < n; i += 1) {
      for (let jj = 0; jj < m; jj += 1) {
        const c = cost[i * m + ((jj + start) % m)]
        if (!i && !jj) {
          D[0] = c
          move[0] = 0
          continue
        }
        let value = Infinity
        let from = 0
        if (i && jj) { value = D[(i - 1) * m + jj - 1]; from = 1 }
        if (i && D[(i - 1) * m + jj] + penalty < value) { value = D[(i - 1) * m + jj] + penalty; from = 2 }
        if (jj && D[i * m + jj - 1] + penalty < value) { value = D[i * m + jj - 1] + penalty; from = 3 }
        D[i * m + jj] = value + c
        move[i * m + jj] = from
      }
    }
    const total = D[n * m - 1]
    if (best && total >= best.total) continue
    const path = []
    let i = n - 1
    let jj = m - 1
    while (true) {
      path.push([i, jj])
      const from = move[i * m + jj]
      if (!from) break
      if (from === 1) { i -= 1; jj -= 1 } else if (from === 2) i -= 1
      else jj -= 1
    }
    path.reverse()
    best = { total, path, start }
  }
  return best
}

// Anchors along a warping path: at both ends of every stretch collapsed onto
// (about) one point of the other outline, and regularly in between.
function anchorsFromPath(path, start, from, to, n, m, every) {
  const anchors = []
  let last = null
  const push = (i, jj) => {
    if (last && (i <= last[0] || jj <= last[1])) return
    anchors.push({ fromArc: (from.total * i) / n, toArc: to.arcs[(jj + start) % m] })
    last = [i, jj]
  }
  // Runs of one index standing still while the other moves on.
  const collapse = Math.max(4, Math.round(every * 0.75))
  const marks = new Set()
  for (const axis of [0, 1]) {
    let runStart = 0
    for (let k = 1; k <= path.length; k += 1) {
      if (k < path.length && path[k][axis] === path[runStart][axis]) continue
      if (k - runStart >= collapse) {
        marks.add(runStart)
        marks.add(k - 1)
      }
      runStart = k
    }
  }
  for (let k = 0; k < path.length; k += 1) {
    const [i, jj] = path[k]
    if (!last || marks.has(k) || (i - last[0] >= every && jj - last[1] >= 1) || (jj - last[1] >= every && i - last[0] >= 1)) push(i, jj)
  }
  return anchors
}

function segmentsCross(a, b, c, d) {
  const o = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
  const d1 = o(a, b, c)
  const d2 = o(a, b, d)
  const d3 = o(c, d, a)
  const d4 = o(c, d, b)
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
}

function crossings(points) {
  const n = points.length
  let count = 0
  for (let i = 0; i < n; i += 1) {
    const a = points[i]
    const b = points[(i + 1) % n]
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue
      if (segmentsCross(a, b, points[j], points[(j + 1) % n])) count += 1
    }
  }
  return count
}

function blendRing(a, b, t) {
  return a.map((p, index) => ({ x: p.x + (b[index].x - p.x) * t, y: p.y + (b[index].y - p.y) * t }))
}

// Crossings of the in-between outlines at 25 / 50 / 75 % beyond the ends'.
export function ringFolds(fromPoints, toPoints) {
  const baseline = Math.max(crossings(fromPoints), crossings(toPoints))
  return [0.25, 0.5, 0.75].reduce((sum, t) => sum + Math.max(0, crossings(blendRing(fromPoints, toPoints, t)) - baseline), 0)
}

// The anchors of one contour pair under one pairing of strokes.
function contourAnchors(fromGlyph, fromIndex, toGlyph, toIndex, state) {
  const from = fromGlyph.contours[fromIndex]
  const to = toGlyph.contours[toIndex]
  const a = state.samples.from.get(fromIndex)
  const b = state.samples.to.get(toIndex)
  if (!a || !b) return null
  const n = a.length
  const m = b.length
  const forward = a.map(state.predict.forward)
  const backward = b.map(state.predict.backward)
  const sizeA = Math.max(fromGlyph.size || 1, 1e-6)
  const sizeB = Math.max(toGlyph.size || 1, 1e-6)
  const cost = new Float64Array(n * m)
  for (let i = 0; i < n; i += 1) {
    const p = forward[i]
    const own = a[i].point
    for (let j = 0; j < m; j += 1) {
      const q = b[j].point
      const back = backward[j]
      cost[i * m + j] = Math.hypot(p.x - q.x, p.y - q.y) / sizeB + Math.hypot(back.x - own.x, back.y - own.y) / sizeA
    }
  }
  // Feature pairs fixed by the structure (the cap a loop is cut open at and
  // the stroke end it mirrors): rows near one only meet columns near its
  // partner.
  for (const pair of state.forced ?? []) {
    if (!from.features.includes(pair.from) || !to.features.includes(pair.to)) continue
    const i0 = Math.round((pair.from.arc / from.total) * n) % n
    let j0 = 0
    let nearest = Infinity
    b.forEach((sample, j) => {
      const d = Math.min(Math.abs(sample.arc - pair.to.arc), to.total - Math.abs(sample.arc - pair.to.arc))
      if (d < nearest) {
        nearest = d
        j0 = j
      }
    })
    for (const i of [i0 - 1, i0, i0 + 1]) {
      const row = ((i % n) + n) % n
      for (let j = 0; j < m; j += 1) {
        const d = Math.min(Math.abs(j - j0), m - Math.abs(j - j0)) / m
        cost[row * m + j] += 4 * d
      }
    }
  }
  const warped = cyclicWarp(cost, n, m)
  if (!warped) return null
  const anchors = anchorsFromPath(warped.path, warped.start, from, { arcs: b.map((sample) => sample.arc) }, n, m, Math.max(2, Math.round(Math.min(n, m) / 24)))
  if (anchors.length < 2) return null
  return { anchors, cost: warped.total / warped.path.length }
}

function alignWith(fromGlyph, fromIndex, toGlyph, toIndex, anchors, { count, curves }) {
  // The warp between two anchors maps the spans in proportion: what collapses
  // was decided by the warp of the outlines, so no stretch between sharp
  // vertices is collapsed again as a detour inside a span (that leaves pieces
  // of no length on one outline that the merge of several pairings cannot
  // place).
  const from = { ...fromGlyph.contours[fromIndex], sharp: [], detours: [] }
  const to = { ...toGlyph.contours[toIndex], sharp: [], detours: [] }
  const resampled = resampleByAnchors(from, to, anchors, count)
  if (resampled.fromPoints.length < 3) return null
  const points = [...resampled.fromPoints, ...resampled.toPoints]
  if (points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return null
  let cost = 0
  for (let index = 0; index < resampled.fromPoints.length; index += 1) {
    const p = resampled.fromPoints[index]
    const q = resampled.toPoints[index]
    cost += (p.x - q.x) ** 2 + (p.y - q.y) ** 2
  }
  const folds = ringFolds(resampled.fromPoints, resampled.toPoints)
  // Curves even where their control points fold a little more than the
  // points do: both ends stay exact, which a polyline through a few points
  // of a thin script outline is not.
  const curved = curves ? resampleCurvesByAnchors(from, to, anchors, count) : null
  const foldedCurves = null
  return {
    fromPoints: resampled.fromPoints,
    points: resampled.toPoints,
    cost,
    curves: curved,
    foldedCurves,
    fromShape: fromGlyph.contours[fromIndex],
    toShape: toGlyph.contours[toIndex],
    anchors: anchors.length,
    strokeAnchors: anchors.length,
    deep: true,
    folds,
    rotation: false,
    pairs: [],
    unmatchedFrom: [],
    unmatchedTo: []
  }
}

// Where a place along one stroke of a pair lands on the other (both as a
// share of the stroke's length): through the warp along the pair, the way
// round and, on a closed stroke, the start it was laid on from.
function alongPair(pair, closed, back) {
  const shiftU = closed ? pair.shift / (PATH_SAMPLES - 1) : 0
  if (!back) {
    return (u) => {
      const t = sampleMap(pair.map, u)
      const r = pair.reversed ? 1 - t : t
      return closed ? (r + shiftU) % 1 : r
    }
  }
  // The inverse of the warp (monotone, sampled).
  const inverse = Array.from({ length: PATH_SAMPLES }, (_, k) => {
    const v = k / (PATH_SAMPLES - 1)
    let index = pair.map.findIndex((value) => value >= v - 1e-12)
    if (index < 0) index = pair.map.length - 1
    if (index === 0) return 0
    const a = pair.map[index - 1]
    const b = pair.map[index]
    const f = b > a ? (v - a) / (b - a) : 0
    return (index - 1 + f) / (pair.map.length - 1)
  })
  return (v) => {
    const r = closed ? (v - shiftU + 1) % 1 : v
    return sampleMap(inverse, pair.reversed ? 1 - r : r)
  }
}

// The deep matching of two analysed glyphs (frames already aligned).
// contourPairs: [[fromContour, toContour]] outlines that correspond.
// foldShare(fromPoints, toPoints): folded share of the in-between outlines,
// used to score the candidates (crossings alone when not given).
// forced: [{ from: feature, to: feature }] outline features that must meet.
// Returns { strokes: { from, to }, pairs, alignments: Map('f:t' -> aligned) }
// or null when the glyphs have no centre line to match.
export function deepMatchGlyphs(fromGlyph, toGlyph, contourPairs, { count = 96, curves = true, foldShare = null, forced = [] } = {}) {
  if (!fromGlyph?.skeleton || !toGlyph?.skeleton || !contourPairs?.length) return null
  const baseFrom = penStrokes(fromGlyph)
  const baseTo = penStrokes(toGlyph)
  if (!baseFrom.length || !baseTo.length) return null
  // Decompositions: as drawn, and with one stroke of either glyph cut at a
  // softer turn (one stroke of one glyph that two of the other draw). The
  // cheapest few by the pairing alone are matched outline and all.
  const variants = [{ from: baseFrom, to: baseTo, penalty: 0 }]
  for (const stroke of baseFrom) for (const at of stroke.soft) variants.push({ from: splitStroke(baseFrom, stroke.id, at), to: baseTo, penalty: SPLIT_COST })
  for (const stroke of baseTo) for (const at of stroke.soft) variants.push({ from: baseFrom, to: splitStroke(baseTo, stroke.id, at), penalty: SPLIT_COST })
  const ranked = variants
    .map((variant) => {
      const pairings = pairPenStrokes(variant.from, variant.to, fromGlyph.frame, toGlyph.frame)
      return { ...variant, pairings, cost: pairings.length ? pairings[0].cost + variant.penalty : Infinity }
    })
    .filter((variant) => variant.pairings.length)
    .sort((a, b) => a.cost - b.cost)
  let best = null
  for (const variant of ranked.slice(0, 3)) {
    const found = matchOutlines(fromGlyph, toGlyph, contourPairs, variant, { count, curves, foldShare, forced })
    if (found && (!best || found.score < best.score)) best = found
  }
  if (!best) return null
  return {
    strokes: { from: best.fromStrokes, to: best.toStrokes },
    pairs: best.pairing.pairs.map((pair) => ({ from: pair.from, to: pair.to, reversed: pair.reversed, secondary: Boolean(pair.secondary), cost: pair.cost })),
    tried: ranked.length,
    folds: best.folds,
    alignments: best.alignments,
    predict: best.predict,
    glyphs: { from: fromGlyph, to: toGlyph }
  }
}

// The outline alignments of every contour pair under each pairing of one
// decomposition; the best by pairing cost, warp cost and folds.
function matchOutlines(fromGlyph, toGlyph, contourPairs, variant, { count, curves, foldShare, forced }) {
  const fromStrokes = variant.from
  const toStrokes = variant.to
  const pairings = variant.pairings
  const samples = { from: new Map(), to: new Map() }
  for (const [fromIndex, toIndex] of contourPairs) {
    if (!samples.from.has(fromIndex)) samples.from.set(fromIndex, outlineSamples(fromGlyph, fromIndex, fromStrokes))
    if (!samples.to.has(toIndex)) samples.to.set(toIndex, outlineSamples(toGlyph, toIndex, toStrokes))
  }
  let best = null
  for (const pairing of pairings) {
    // A stroke paired twice (a secondary pair) predicts through its primary.
    const forward = new Map()
    const backward = new Map()
    for (const pair of pairing.pairs) {
      if (forward.has(pair.from) && pair.secondary) continue
      forward.set(pair.from, { other: pair.to, reversed: pair.reversed, along: alongPair(pair, toStrokes[pair.to].closed, false) })
    }
    for (const pair of pairing.pairs) {
      if (backward.has(pair.to) && pair.secondary) continue
      backward.set(pair.to, { other: pair.from, reversed: pair.reversed, along: alongPair(pair, toStrokes[pair.to].closed, true) })
    }
    const state = {
      forced,
      samples,
      predict: {
        forward: predictor(fromGlyph, toGlyph, fromStrokes, toStrokes, forward),
        backward: predictor(toGlyph, fromGlyph, toStrokes, fromStrokes, backward)
      }
    }
    const alignments = new Map()
    let folds = 0
    let warpCost = 0
    let shares = 0
    let ok = true
    for (const [fromIndex, toIndex] of contourPairs) {
      const made = contourAnchors(fromGlyph, fromIndex, toGlyph, toIndex, state)
      if (!made) {
        ok = false
        break
      }
      const aligned = alignWith(fromGlyph, fromIndex, toGlyph, toIndex, made.anchors, { count, curves })
      if (!aligned) {
        ok = false
        break
      }
      alignments.set(`${fromIndex}:${toIndex}`, aligned)
      folds += aligned.folds
      if (foldShare) shares += foldShare(aligned.fromPoints, aligned.points)
      warpCost += made.cost
    }
    if (!ok) continue
    const score = pairing.cost + variant.penalty + warpCost + 0.02 * folds + 4 * shares
    if (!best || score < best.score) best = { score, pairing, alignments, folds, predict: state.predict, fromStrokes, toStrokes }
  }
  return best
}

// How far a point correspondence (fromPoints[k] <-> toPoints[k]) strays from
// what the stroke pairing predicts, both ways, as a share of the glyph size.
export function correspondenceCost(deep, fromPoints, toPoints) {
  if (!deep?.predict || !fromPoints?.length || fromPoints.length !== toPoints?.length) return Infinity
  const { from, to } = deep.glyphs
  const describe = (glyph, strokes, point) => {
    const foot = nearestStrokeSample(strokes, point)
    const tangent = foot.stroke.tangents[foot.index]
    const origin = foot.stroke.points[foot.index]
    const dx = point.x - origin.x
    const dy = point.y - origin.y
    const radius = Math.max(foot.stroke.radii[foot.index], 1e-6)
    return {
      point,
      stroke: foot.stroke.id,
      u: foot.stroke.points.length > 1 ? foot.index / (foot.stroke.points.length - 1) : 0,
      side: tangent.x * dy - tangent.y * dx >= 0 ? 1 : -1,
      offset: Math.min(Math.hypot(dx, dy) / radius, 1.5),
      along: (dx * tangent.x + dy * tangent.y) / radius
    }
  }
  const sizeA = Math.max(from.size || 1, 1e-6)
  const sizeB = Math.max(to.size || 1, 1e-6)
  let total = 0
  for (let k = 0; k < fromPoints.length; k += 1) {
    const p = deep.predict.forward(describe(from, deep.strokes.from, fromPoints[k]))
    const q = deep.predict.backward(describe(to, deep.strokes.to, toPoints[k]))
    total += Math.hypot(p.x - toPoints[k].x, p.y - toPoints[k].y) / sizeB + Math.hypot(q.x - fromPoints[k].x, q.y - fromPoints[k].y) / sizeA
  }
  return total / fromPoints.length
}

// Whether the deep alignment of a contour pair should replace another one:
// only where the other strays clearly further from the stroke pairing and the
// deep one does not fold clearly more (foldShare(fromPoints, toPoints): the
// folded share of the in-between outlines). Decided once per glyph, on its
// first contour pair, so outlines and counters never mix the two.
export function preferDeep(deep, aligned, other, foldShare) {
  if (deep.choice !== undefined) return deep.choice && Boolean(aligned)
  let choice
  if (!aligned) choice = false
  else if (!other) choice = true
  else {
    const own = correspondenceCost(deep, aligned.fromPoints, aligned.points)
    const theirs = correspondenceCost(deep, other.fromPoints, other.points)
    const slack = theirs > own * 2 ? 0.02 : 0.008
    choice = own + 0.03 < theirs && foldShare(aligned.fromPoints, aligned.points) <= foldShare(other.fromPoints, other.points) + slack
  }
  deep.choice = choice
  return choice
}

// The alignment of one contour pair, if the deep matching made one.
export function deepAlignment(deep, fromIndex, toIndex) {
  return deep?.alignments?.get(`${fromIndex}:${toIndex}`) ?? null
}
