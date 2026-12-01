// Direct point correspondence for point-compatible glyphs.
//
// Instances of one variable font (any wght / ital / slnt / wdth location) draw
// every glyph with the same contours and the same on- and off-curve points:
// the designer's own correspondence, which is the right morph. Static
// families (Regular / Bold / Italic files built from the same masters) mostly
// are too. When the outlines of a glyph are compatible like that, their points
// are blended directly, with no skeleton or corner matching.
//
// The raw outlines (before the union of overlapping contours) are compared:
// the same number of contours, and per contour the same run of line /
// quadratic / cubic segments. Different drawers write the same TrueType
// contour differently (opentype.js adds a zero-length closing line and starts
// one point earlier than instanceFont), so zero-length lines are dropped and a
// contour may start anywhere: the start (and which contour pairs with which)
// is the one that moves the points least, in boxes normalised to the glyphs.
// A correspondence that would turn a contour inside out on the way is refused.
//
// The raw contours are blended raw to raw: they may overlap (variable fonts
// keep overlapping contours), which the non-zero fill draws as the union.

const tolerance = 1e-3

// Path data (absolute M / L / Q / C / Z, as pathDataFromCommands writes it) as
// contours of cubic pieces [x0, y0, x1, y1, x2, y2, x3, y3] with their kinds.
// Returns [{ pieces, kinds }] or null when the data has other commands.
export function rawContours(pathData) {
  if (!pathData) return []
  const tokens = pathData.match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? []
  const contours = []
  let current = null
  let start = null
  let point = null
  let index = 0
  const number = () => Number(tokens[index++])
  const close = () => {
    if (!current) return
    if (Math.hypot(point.x - start.x, point.y - start.y) > tolerance) line(start)
    if (current.pieces.length) contours.push(current)
    current = null
  }
  const line = (to) => {
    if (Math.hypot(to.x - point.x, to.y - point.y) <= tolerance) return
    current.pieces.push([
      point.x, point.y,
      point.x + (to.x - point.x) / 3, point.y + (to.y - point.y) / 3,
      point.x + ((to.x - point.x) * 2) / 3, point.y + ((to.y - point.y) * 2) / 3,
      to.x, to.y
    ])
    current.kinds.push('L')
    point = to
  }
  while (index < tokens.length) {
    const command = tokens[index++]
    if (command === 'M') {
      close()
      point = { x: number(), y: number() }
      start = point
      current = { pieces: [], kinds: [] }
    } else if (command === 'Z' || command === 'z') {
      close()
    } else if (!current) {
      return null
    } else if (command === 'L') {
      line({ x: number(), y: number() })
    } else if (command === 'Q') {
      const c = { x: number(), y: number() }
      const to = { x: number(), y: number() }
      current.pieces.push([
        point.x, point.y,
        point.x + ((c.x - point.x) * 2) / 3, point.y + ((c.y - point.y) * 2) / 3,
        to.x + ((c.x - to.x) * 2) / 3, to.y + ((c.y - to.y) * 2) / 3,
        to.x, to.y
      ])
      current.kinds.push('Q')
      point = to
    } else if (command === 'C') {
      const c1 = { x: number(), y: number() }
      const c2 = { x: number(), y: number() }
      const to = { x: number(), y: number() }
      current.pieces.push([point.x, point.y, c1.x, c1.y, c2.x, c2.y, to.x, to.y])
      current.kinds.push('C')
      point = to
    } else {
      return null
    }
  }
  close()
  return contours.some((contour) => contour.pieces.some((piece) => piece.some((value) => !Number.isFinite(value)))) ? null : contours
}

function frameOf(contours) {
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const contour of contours) {
    for (const piece of contour.pieces) {
      for (let k = 0; k < 8; k += 2) {
        x1 = Math.min(x1, piece[k])
        x2 = Math.max(x2, piece[k])
        y1 = Math.min(y1, piece[k + 1])
        y2 = Math.max(y2, piece[k + 1])
      }
    }
  }
  return { cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, size: Math.max(x2 - x1, y2 - y1, 1e-9), box: { x1, y1, x2, y2 } }
}

const boxOf = (pieces) => frameOf([{ pieces }]).box

// Whether box a lies inside box b.
function inside(a, b) {
  return a.x1 >= b.x1 && a.x2 <= b.x2 && a.y1 >= b.y1 && a.y2 <= b.y2
}

// Signed area of a contour of cubic pieces (each flattened into 8 chords).
export function piecesArea(pieces) {
  const points = []
  for (const [x0, y0, x1, y1, x2, y2, x3, y3] of pieces) {
    for (let step = 0; step < 8; step += 1) {
      const t = step / 8
      const u = 1 - t
      points.push({
        x: u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        y: u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3
      })
    }
  }
  let area = 0
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]
    const b = points[(index + 1) % points.length]
    area += a.x * b.y - b.x * a.y
  }
  return area / 2
}

const rotate = (list, shift) => list.map((_, index) => list[(index + shift) % list.length])

// Best start of contour b against contour a: { shift, cost } (mean squared
// distance of the nodes and handles in the normalised boxes), or null when
// no start lines up the kinds of segment.
function bestShift(a, frameA, b, frameB) {
  const count = a.pieces.length
  if (b.pieces.length !== count) return null
  const sign = Math.sign(piecesArea(a.pieces))
  if (sign && sign !== Math.sign(piecesArea(b.pieces))) return null
  const kindsA = a.kinds.join('')
  let best = null
  for (let shift = 0; shift < count; shift += 1) {
    let same = true
    for (let index = 0; index < count && same; index += 1) same = a.kinds[index] === b.kinds[(index + shift) % count]
    if (!same) continue
    let cost = 0
    for (let index = 0; index < count && (!best || cost < best.cost * count * 4); index += 1) {
      const p = a.pieces[index]
      const q = b.pieces[(index + shift) % count]
      for (let k = 0; k < 8; k += 2) {
        const dx = (p[k] - frameA.cx) / frameA.size - (q[k] - frameB.cx) / frameB.size
        const dy = (p[k + 1] - frameA.cy) / frameA.size - (q[k + 1] - frameB.cy) / frameB.size
        cost += dx * dx + dy * dy
      }
    }
    cost /= count * 4
    if (!best || cost < best.cost) best = { shift, cost }
  }
  return best && kindsA.length ? best : null
}

// How the contours of `to` line up with those of `from`:
// [{ to: index, shift }] per contour of `from`, or null when the two are not
// point-compatible. `reach`: the largest root-mean-square move of a point
// (in the normalised boxes) a pair of contours may make.
export function matchCompatible(from, to, { reach = 0.3 } = {}) {
  if (!from?.length || !to || from.length !== to.length) return null
  const frameA = frameOf(from)
  const frameB = frameOf(to)
  const candidates = []
  from.forEach((a, i) => {
    to.forEach((b, j) => {
      const fit = bestShift(a, frameA, b, frameB)
      if (fit && fit.cost <= reach * reach) candidates.push({ i, j, ...fit })
    })
  })
  // The contours in the order they are drawn in, unless another pairing fits
  // clearly better; otherwise the cheapest pairs first.
  const inOrder = from.map((_, i) => candidates.find((candidate) => candidate.i === i && candidate.j === i) ?? null)
  let pairs = null
  if (inOrder.every(Boolean)) pairs = inOrder
  const greedy = []
  const usedFrom = new Set()
  const usedTo = new Set()
  for (const candidate of [...candidates].sort((x, y) => x.cost - y.cost)) {
    if (usedFrom.has(candidate.i) || usedTo.has(candidate.j)) continue
    usedFrom.add(candidate.i)
    usedTo.add(candidate.j)
    greedy[candidate.i] = candidate
  }
  const total = (list) => list.reduce((sum, pair) => sum + pair.cost, 0)
  if (greedy.filter(Boolean).length === from.length && (!pairs || total(greedy) < total(pairs) * 0.5)) pairs = greedy
  if (!pairs) return null

  // Contours keep their nesting: a contour inside another (a counter in a
  // bowl) is paired with one inside that one's partner.
  const boxesA = from.map((contour) => boxOf(contour.pieces))
  const boxesB = to.map((contour) => boxOf(contour.pieces))
  for (const p of pairs) {
    for (const q of pairs) {
      if (p !== q && inside(boxesA[p.i], boxesA[q.i]) !== inside(boxesB[p.j], boxesB[q.j])) return null
    }
  }

  // No contour may turn inside out (or nearly vanish) half way.
  for (const pair of pairs) {
    const a = from[pair.i].pieces
    const b = rotate(to[pair.j].pieces, pair.shift)
    const start = piecesArea(a)
    const end = piecesArea(b)
    const middle = piecesArea(a.map((piece, index) => piece.map((value, k) => (value + b[index][k]) / 2)))
    if (Math.sign(middle) !== Math.sign(start) || Math.abs(middle) < 0.25 * Math.min(Math.abs(start), Math.abs(end))) return null
  }
  return pairs.map((pair) => ({ to: pair.j, shift: pair.shift, cost: pair.cost }))
}

// Masters of N point-compatible outlines (path data), or null: the contours
// of the first, and those of every other one in the same order and from the
// same start. { contours: [{ masters: [pieces per outline] }] }.
export function compatibleMasters(pathDatas, options = {}) {
  if (options.direct === false || pathDatas.length < 2) return null
  const parsed = pathDatas.map(rawContours)
  if (parsed.some((contours) => !contours?.length)) return null
  const matches = parsed.slice(1).map((contours) => matchCompatible(parsed[0], contours))
  if (matches.some((match) => !match)) return null
  return {
    contours: parsed[0].map((contour, index) => ({
      masters: [
        contour.pieces.map((piece) => [...piece]),
        ...matches.map((match, k) => rotate(parsed[k + 1][match[index].to].pieces, match[index].shift).map((piece) => [...piece]))
      ]
    }))
  }
}

// Groups of the outlines that are point-compatible with each other (by
// compatibility with the group's first member): [[indices]], largest first.
export function compatibleGroups(pathDatas, options = {}) {
  if (options.direct === false) return pathDatas.map((_, index) => [index])
  const parsed = pathDatas.map(rawContours)
  const groups = []
  parsed.forEach((contours, index) => {
    const group = contours?.length ? groups.find((members) => matchCompatible(parsed[members[0]], contours)) : null
    if (group) group.push(index)
    else groups.push([index])
  })
  return groups.sort((a, b) => b.length - a.length || a[0] - b[0])
}

// The same test on two unioned glyphs as analysed for matching (analyzeGlyph
// contours: cubic `curves`, flattened `points` with seg / t, `cum`, `total`),
// for a grid whose other fonts need the union: the unions of compatible
// outlines usually come out compatible too. Returns per contour of `from`
// { from, to, fromCurves, toCurves, ranges, smooth }, a curve alignment of
// whole curves as alignContours makes them (ranges in arc length), or null.
export function compatibleShapePairs(fromShapes, toShapes) {
  const asContour = (shape) => {
    if (!shape?.curves?.length || !(shape.total > 0)) return null
    const starts = shape.curves.map(() => -1)
    shape.points.forEach((point, index) => {
      if (point.t === 0 && point.seg !== undefined && starts[point.seg] === -1) starts[point.seg] = index
    })
    if (starts.some((index) => index < 0)) return null
    const straight = (piece) => {
      const dx = piece[6] - piece[0]
      const dy = piece[7] - piece[1]
      const length = Math.hypot(dx, dy) || 1
      const off = (k) => Math.abs((piece[k] - piece[0]) * dy - (piece[k + 1] - piece[1]) * dx) / length
      return off(2) < 1e-3 && off(4) < 1e-3
    }
    return {
      pieces: shape.curves,
      kinds: shape.curves.map((piece) => (straight(piece) ? 'L' : 'C')),
      arcs: starts.map((index) => shape.cum[index])
    }
  }
  const from = fromShapes.map(asContour)
  const to = toShapes.map(asContour)
  if (from.some((contour) => !contour) || to.some((contour) => !contour)) return null
  const match = matchCompatible(from, to)
  if (!match) return null
  if (match.some((pair, index) => Boolean(fromShapes[index].hole) !== Boolean(toShapes[pair.to].hole))) return null
  return match.map((pair, index) => {
    const a = from[index]
    const b = to[pair.to]
    const count = a.pieces.length
    const fromTotal = fromShapes[index].total
    const toTotal = toShapes[pair.to].total
    // Arc positions of the nodes of `to` from the paired start on, unwrapped.
    const bArcs = []
    for (let k = 0; k < count; k += 1) {
      let value = b.arcs[(k + pair.shift) % count]
      while (k && value < bArcs[k - 1] - 1e-9) value += toTotal
      bArcs.push(value)
    }
    bArcs.push(bArcs[0] + toTotal)
    const ranges = a.arcs.map((a0, k) => ({
      a0,
      a1: k + 1 < count ? a.arcs[k + 1] : fromTotal + a.arcs[0],
      b0: bArcs[k],
      b1: bArcs[k + 1]
    }))
    return {
      from: index,
      to: pair.to,
      fromCurves: a.pieces.map((piece) => [...piece]),
      toCurves: rotate(b.pieces, pair.shift).map((piece) => [...piece]),
      ranges,
      smooth: a.pieces.map(() => false)
    }
  })
}
