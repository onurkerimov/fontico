// What the preview draws, from what the engine workers send: the glyph
// outlines of each font (pool.text) and the compatible masters of each
// character (pool.glyph). Everything here is plain arithmetic on that data, so
// a frame costs the same whether its glyphs were built a moment or an hour ago.
// A character whose masters are not there yet (or cannot be built) is drawn as
// the fonts' own outlines cross-faded.
import { curvesToPath, interpolateCurves } from '@kerimov/font-morph/curves'

export const canvasSize = 1000
export const glyphBox = 790

export function mergeBounds(bounds) {
  let merged = null
  for (const bound of bounds) {
    if (!bound) continue
    if (!merged) merged = { ...bound }
    else {
      merged.x1 = Math.min(merged.x1, bound.x1)
      merged.y1 = Math.min(merged.y1, bound.y1)
      merged.x2 = Math.max(merged.x2, bound.x2)
      merged.y2 = Math.max(merged.y2, bound.y2)
    }
  }
  return merged
}

export function viewBoxForBounds(bounds) {
  if (!bounds) return '0 0 1000 1000'

  const width = Math.max(bounds.x2 - bounds.x1, 1)
  const height = Math.max(bounds.y2 - bounds.y1, 1)
  const padding = Math.max(16, height * 0.08)

  return [
    bounds.x1 - padding,
    bounds.y1 - padding,
    width + padding * 2,
    height + padding * 2
  ].map((value) => Number(value.toFixed(2))).join(' ')
}

const shifted = (bounds, x, y = 0) => (bounds ? { x1: bounds.x1 + x, y1: bounds.y1 + y, x2: bounds.x2 + x, y2: bounds.y2 + y } : null)
const placedBox = (bounds, place) => (bounds ? {
  x1: bounds.x1 * place.s + place.ox,
  y1: bounds.y1 * place.s + place.oy,
  x2: bounds.x2 * place.s + place.ox,
  y2: bounds.y2 * place.s + place.oy
} : null)
const round = (value) => Number(value.toFixed(5))

export function placeTransform(place) {
  return `matrix(${round(place.s)} 0 0 ${round(place.s)} ${round(place.ox)} ${round(place.oy)})`
}

// Path data of a font outline (absolute M / L / C / Q / Z) moved to a place.
export function transformPath(d, place) {
  let isX = true
  return d.replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi, (number) => {
    const value = Number(number) * place.s + (isX ? place.ox : place.oy)
    isX = !isX
    return String(Number(value.toFixed(2)))
  })
}

// One font's line of text as the font sets it (kerning, its own advances):
// every glyph with its x, and the box of the ink. Units: 1000 per em, y down.
export function layoutLine(glyphs) {
  let cursor = 0
  const placed = glyphs.map((glyph) => {
    cursor += glyph.kerning
    const x = cursor
    cursor += glyph.layoutAdvance
    return { ...glyph, x }
  })
  return { glyphs: placed, width: cursor, bounds: mergeBounds(placed.map((glyph) => shifted(glyph.bounds, glyph.x))) }
}

// The scale and offset that centre a laid line in the square canvas, filling
// `glyphBox` of it: the two-font preview sets each font's line this way.
// Returns per glyph { s, ox, oy } (canvas = s * glyph + offset), or null.
export function fitLine(line) {
  if (!line?.bounds) return null
  const { bounds } = line
  const width = Math.max(bounds.x2 - bounds.x1, 1)
  const height = Math.max(bounds.y2 - bounds.y1, 1)
  const scale = Math.min(glyphBox / width, glyphBox / height)
  const tx = (canvasSize - width * scale) / 2 - bounds.x1 * scale
  const ty = (canvasSize - height * scale) / 2 - bounds.y1 * scale
  return line.glyphs.map((glyph) => ({ s: scale, ox: glyph.x * scale + tx, oy: ty }))
}

// ---- Lines of text
//
// The text is one string of characters (a newline counts as one, drawn as
// nothing); `rows` says which characters sit on which line: per line the
// indices of its characters, in order. Every font and every mode breaks the
// text at the same places, so a character morphs within its own line.

// Distance between two baselines, in the units of the glyphs (1000 per em).
export const lineHeight = 1250
// A line is never asked to be shorter than this many characters (a short
// phrase stays on one line), nor longer than `longestLine`.
export const shortestLine = { wide: 16, narrow: 10 }
export const longestLine = 44
const averageAdvance = 0.56
const lineSpacing = lineHeight / 1000

// The rows of `chars` when no line may be longer than `max` characters: breaks
// at the newlines, then between words; a word longer than a line is cut.
function rowsWithin(chars, max) {
  const rows = []
  let row = []
  let word = []
  const endRow = () => {
    if (row.length) rows.push(row)
    row = []
  }
  const endWord = () => {
    if (!word.length) return
    // The word and the spaces before it, when both still fit on the line.
    if (row.length && word[word.length - 1] - row[0] + 1 > max) endRow()
    if (row.length) for (let index = row[row.length - 1] + 1; index < word[0]; index += 1) row.push(index)
    for (const index of word) {
      if (row.length >= max) endRow()
      row.push(index)
    }
    word = []
  }
  chars.forEach((char, index) => {
    if (char === '\n') {
      endWord()
      endRow()
    } else if (!char.trim()) endWord()
    else word.push(index)
  })
  endWord()
  endRow()
  return rows
}

// Where the text breaks: at its newlines, and between words so that the block
// of lines is as large as it can be in a box of the given shape (`aspect`:
// width / height of the room the preview has). Returns the rows.
export function wrapText(chars, aspect = 1.6) {
  const shape = Number.isFinite(aspect) && aspect > 0 ? Math.min(Math.max(aspect, 0.25), 6) : 1.6
  const from = shape < 1 ? shortestLine.narrow : shortestLine.wide
  let best = null
  let bestSize = 0
  // From the longest line down: of two that draw the text as large, the one
  // with fewer lines stays.
  for (let max = longestLine; max >= from; max -= 1) {
    const rows = rowsWithin(chars, max)
    if (!rows.length) return rows
    const longest = Math.max(...rows.map((row) => row.length))
    const size = Math.min(shape / (longest * averageAdvance), 1 / (rows.length * lineSpacing))
    if (size > bestSize * 1.02) {
      best = rows
      bestSize = size
    }
    // Nothing shorter can change the rows any more.
    if (longest < from) break
  }
  return best ?? []
}

// One font's lines as the font sets them (kerning, its own advances), each
// line centred on x = 0 and one line height under the one before, fitted to
// the square canvas the way fitLine fits one line. glyphs: the font's glyphs
// of the whole text. Returns per character { s, ox, oy } (null for a
// character that is on no line: a break), or null when nothing is drawn.
export function fitRows(glyphs, rows) {
  if (!glyphs) return null
  const at = new Array(glyphs.length).fill(null)
  const boxes = []
  rows.forEach((row, line) => {
    const laid = layoutLine(row.map((index, order) => (order ? glyphs[index] : { ...glyphs[index], kerning: 0 })))
    const y = line * lineHeight
    laid.glyphs.forEach((glyph, order) => {
      at[row[order]] = { x: glyph.x - laid.width / 2, y }
    })
    boxes.push(shifted(laid.bounds, -laid.width / 2, y))
  })
  const bounds = mergeBounds(boxes)
  if (!bounds) return null
  const width = Math.max(bounds.x2 - bounds.x1, 1)
  const height = Math.max(bounds.y2 - bounds.y1, 1)
  const scale = Math.min(glyphBox / width, glyphBox / height)
  const tx = (canvasSize - width * scale) / 2 - bounds.x1 * scale
  const ty = (canvasSize - height * scale) / 2 - bounds.y1 * scale
  return at.map((spot) => (spot ? { s: scale, ox: spot.x * scale + tx, oy: spot.y * scale + ty } : null))
}

const movePieces = (pieces, place) => pieces.map((piece) => [
  piece[0] * place.s + place.ox, piece[1] * place.s + place.oy,
  piece[2] * place.s + place.ox, piece[3] * place.s + place.oy,
  piece[4] * place.s + place.ox, piece[5] * place.s + place.oy,
  piece[6] * place.s + place.ox, piece[7] * place.s + place.oy
])

// The masters of a two-font glyph moved to where each font's line has the
// glyph: { outers, contours: [{ from, to, smooth }] }.
export function placePairMasters(glyph, placeA, placeB) {
  return {
    outers: glyph.outers ?? glyph.contours.length,
    islands: glyph.islands ?? glyph.contours.length,
    contours: glyph.contours.map((contour) => ({
      from: movePieces(contour.masters[0], placeA),
      to: movePieces(contour.masters[1], placeB),
      smooth: contour.smooth ?? null
    }))
  }
}

function piecesBox(pieces, box) {
  for (const piece of pieces) {
    for (let k = 0; k < 8; k += 2) {
      if (piece[k] < box.x1) box.x1 = piece[k]
      if (piece[k] > box.x2) box.x2 = piece[k]
      if (piece[k + 1] < box.y1) box.y1 = piece[k + 1]
      if (piece[k + 1] > box.y2) box.y2 = piece[k + 1]
    }
  }
}

const emptyBox = () => ({ x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity })
const boxOrNull = (box) => (box.x1 <= box.x2 && box.y1 <= box.y2 ? box : null)

// The size (of its own) a character without a partner has shrunk to just
// before it is gone.
export const ghostSize = 0.02

// The two-font preview at t (0..1). items: per character
// { a, b, placeA, placeB, placed, ghost } with a / b the glyph of either font
// (text outlines), their places, and `placed` the masters (placePairMasters)
// or null. `ghost`: the item is a character only one side has (two texts of
// different lengths), which grows from / shrinks to a speck where it stands.
// Returns { glyphs, bounds, morphed, plain } where a glyph is either
//   { id, fillPath, holePath, bounds }                       the morph, or
//   { id, layers: [{ d, transform, opacity, place }], bounds } font outlines.
export function pairFrame(items, t) {
  const glyphs = []
  let morphed = 0
  let plain = 0
  items.forEach((item, id) => {
    const hasA = Boolean(item.a?.d && item.placeA)
    const hasB = Boolean(item.b?.d && item.placeB)
    if (!hasA && !hasB) return
    if (item.ghost && hasA !== hasB) {
      // A character only one of two texts has: whole at its own end, and
      // shrinking about its middle and fading to nothing at the other.
      const own = hasA ? item.a : item.b
      const place = hasA ? item.placeA : item.placeB
      const share = hasA ? 1 - t : t
      if (share <= 0) return
      const size = Math.max(share, ghostSize)
      const cx = own.bounds ? (own.bounds.x1 + own.bounds.x2) / 2 : 0
      const cy = own.bounds ? (own.bounds.y1 + own.bounds.y2) / 2 : 0
      const shrunk = { s: place.s * size, ox: place.ox + place.s * cx * (1 - size), oy: place.oy + place.s * cy * (1 - size) }
      const box = placedBox(own.bounds, shrunk)
      glyphs.push({ id, layers: [{ d: own.d, place: shrunk, transform: placeTransform(shrunk), opacity: Math.min(1, share * 1.25), box }], bounds: box })
      return
    }
    if (item.placed && t > 0 && t < 1) {
      const box = emptyBox()
      const paths = item.placed.contours.map((contour) => {
        const pieces = contour.smooth
          ? interpolateCurves({ fromCurves: contour.from, toCurves: contour.to, smooth: contour.smooth }, t)
          : contour.from.map((piece, index) => piece.map((value, k) => value + (contour.to[index][k] - value) * t))
        piecesBox(pieces, box)
        return curvesToPath(pieces)
      })
      glyphs.push({
        id,
        fillPath: paths.slice(0, item.placed.outers).join(' '),
        holePath: paths.slice(item.placed.outers, item.placed.islands ?? paths.length).join(' '),
        islandPath: paths.slice(item.placed.islands ?? paths.length).join(' '),
        bounds: boxOrNull(box)
      })
      morphed += 1
      return
    }
    // The ends of the slider are the fonts themselves; in between, a glyph
    // without masters fades from one font's outline to the other's.
    const layers = []
    if (hasA && t < 1) layers.push({ d: item.a.d, place: item.placeA, transform: placeTransform(item.placeA), opacity: t <= 0 || !hasB ? 1 : 1 - t, box: placedBox(item.a.bounds, item.placeA) })
    if (hasB && t > 0) layers.push({ d: item.b.d, place: item.placeB, transform: placeTransform(item.placeB), opacity: t >= 1 || !hasA ? 1 : t, box: placedBox(item.b.bounds, item.placeB) })
    if (!layers.length) return
    glyphs.push({ id, layers, bounds: mergeBounds(layers.map((layer) => layer.box)) })
    if (t > 0 && t < 1) plain += 1
  })
  return { glyphs, bounds: mergeBounds(glyphs.map((glyph) => glyph.bounds)), morphed, plain }
}

// A frame of the two-font preview as { glyphs: [{ fills, holes }] } for
// morphFrameToSvg; a glyph drawn as font outlines exports the nearer font.
export function pairFrameForSvg(frame) {
  return {
    glyphs: frame.glyphs.map((glyph) => {
      if (!glyph.layers) return { fills: [glyph.fillPath], holes: glyph.holePath ? [glyph.holePath] : [], islands: glyph.islandPath ? [glyph.islandPath] : [] }
      const layer = glyph.layers.reduce((best, candidate) => (candidate.opacity > best.opacity ? candidate : best))
      return { fills: [transformPath(layer.d, layer.place)], holes: [] }
    })
  }
}

// Three or four fonts (or any set drawn plain) at the given master weights.
// lines: per font the glyphs of the text (pool.text); masters: per character
// the built glyph, null or undefined. Glyphs sit side by side, each advancing
// by the blend of the fonts' advances, 1000 units per em with the baseline at
// 0. rows: the lines of the text (see wrapText; none: all of it on one line);
// several are centred under each other, a line height apart.
// Returns { glyphs: [{ index, x, y, floor, d } | { index, x, y, floor,
// layers: [{ d, opacity }] }], width, bounds, morphed, plain }; `floor` is
// just under the ink of the glyph's line, in the glyph's own coordinates.
export function gridFrame(lines, masters, weights, rows = null) {
  const glyphs = []
  const boxes = []
  let morphed = 0
  let plain = 0
  let widest = 0
  const count = lines[0]?.length ?? 0
  const allRows = rows ?? [Array.from({ length: count }, (_, index) => index)]
  allRows.forEach((row, line) => {
    const placed = []
    const rowBoxes = []
    let cursor = 0
    for (const index of row) {
      if (index >= count) continue
      const built = masters?.[index]
      if (built) {
        const box = emptyBox()
        const paths = built.contours.map((contour) => {
          const pieces = contour.masters[0].map((piece, at) => piece.map((_, k) => (
            contour.masters.reduce((sum, master, which) => sum + master[at][k] * weights[which], 0)
          )))
          piecesBox(pieces, box)
          return curvesToPath(pieces)
        })
        const d = paths.join(' ')
        if (d) {
          placed.push({ index, x: cursor, d })
          rowBoxes.push(shifted(boxOrNull(box), cursor))
          morphed += 1
        }
        cursor += built.advances.reduce((sum, value, which) => sum + value * weights[which], 0)
        continue
      }
      const own = lines.map((fontLine) => fontLine[index])
      // A character one of the fonts lacks leaves a gap, as it does once built.
      if (own.some((glyph) => !glyph || glyph.missing)) {
        cursor += 300
        continue
      }
      const layers = own
        .map((glyph, which) => ({ d: glyph.d, opacity: weights[which], bounds: glyph.bounds }))
        .filter((layer) => layer.d && layer.opacity > 0.004)
      if (layers.length) {
        placed.push({ index, x: cursor, layers })
        rowBoxes.push(...layers.map((layer) => shifted(layer.bounds, cursor)))
        plain += 1
      }
      cursor += own.reduce((sum, glyph, which) => sum + glyph.advance * weights[which], 0)
    }
    // One line starts at 0, as it always did; several are centred.
    const dx = allRows.length > 1 ? -cursor / 2 : 0
    const y = line * lineHeight
    const floor = (mergeBounds(rowBoxes)?.y2 ?? 250) + 26
    for (const glyph of placed) glyphs.push({ ...glyph, x: glyph.x + dx, y, floor })
    for (const box of rowBoxes) boxes.push(shifted(box, dx, y))
    widest = Math.max(widest, cursor)
  })
  return { glyphs, width: widest, bounds: mergeBounds(boxes), morphed, plain }
}

// The overlay data of a two-font glyph (the pairing of overlayDebug) moved to
// where the two lines have the glyph: everything of the first font by placeA,
// everything of the second by placeB.
export function placePairing(pairing, placeA, placeB) {
  if (!pairing) return null
  const seen = new Map()
  const once = (value, make) => {
    if (!value) return value
    if (!seen.has(value)) seen.set(value, make(value))
    return seen.get(value)
  }
  const mover = (place) => (point) => (point ? { x: point.x * place.s + place.ox, y: point.y * place.s + place.oy } : point)
  const sides = { from: mover(placeA), to: mover(placeB) }
  const other = { from: sides.to, to: sides.from }
  const feature = (move) => (value) => once(value, (item) => ({ ...item, point: move(item.point) }))
  const analysis = (value, move) => (value ? {
    skeleton: value.skeleton ? { branches: value.skeleton.branches.map((branch) => ({ ...branch, points: branch.points.map(move) })) } : null,
    contours: value.contours.map((contour) => ({ features: contour.features.map(feature(move)) }))
  } : null)
  const lines = (list, move) => list.map((item) => ({ ...item, points: item.points.map(move) }))
  const structure = pairing.structure
  const fit = pairing.alignment
  return {
    from: analysis(pairing.from, sides.from),
    to: analysis(pairing.to, sides.to),
    structure: structure ? {
      branchPairs: structure.branchPairs,
      holePairs: structure.holePairs.map((pair) => ({ ...pair, fromCenter: sides.from(pair.fromCenter), toCenter: sides.to(pair.toCenter) })),
      // A counter that closes shrinks to a point of the other glyph.
      ops: structure.ops.map((op) => ({ ...op, a: sides[op.side](op.a), b: sides[op.side](op.b), center: sides[op.side](op.center), target: other[op.side](op.target) })),
      retracting: structure.retracting.map((stroke) => ({ ...stroke, tip: sides[stroke.side](stroke.tip) })),
      strokes: structure.strokes ? {
        ...structure.strokes,
        parts: { from: lines(structure.strokes.parts.from, sides.from), to: lines(structure.strokes.parts.to, sides.to) },
        runs: { from: lines(structure.strokes.runs.from, sides.from), to: lines(structure.strokes.runs.to, sides.to) },
        tails: { from: lines(structure.strokes.tails.from, sides.from), to: lines(structure.strokes.tails.to, sides.to) },
        anchorPoints: structure.strokes.anchorPoints.map((anchor) => ({ ...anchor, from: sides.from(anchor.from), to: sides.to(anchor.to) }))
      } : null
    } : null,
    // The fit lays the second glyph over the first: second place -> glyph ->
    // fitted -> first place.
    alignment: fit ? {
      kx: (placeA.s * fit.kx) / placeB.s,
      ky: (placeA.s * fit.ky) / placeB.s,
      ox: placeA.s * (fit.ox - (fit.kx * placeB.ox) / placeB.s) + placeA.ox,
      oy: placeA.s * (fit.oy - (fit.ky * placeB.oy) / placeB.s) + placeA.oy
    } : null,
    parts: pairing.parts.map((part) => (part ? {
      pairs: part.pairs.map((pair) => ({ from: feature(sides.from)(pair.from), to: feature(sides.to)(pair.to) })),
      unmatchedFrom: part.unmatchedFrom.map(feature(sides.from)),
      unmatchedTo: part.unmatchedTo.map(feature(sides.to))
    } : null))
  }
}
