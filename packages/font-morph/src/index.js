import flubber from 'flubber'
import opentype from 'opentype.js'
import paper from 'paper'

const { interpolate, splitPathString } = flubber

export const canvasSize = 1000
export const glyphBox = 790
export const pointCount = 96
export const pointMappingOptions = [
  { value: 'flubber', label: 'Flubber' },
  { value: 'arc', label: 'Arc length' },
  { value: 'feature', label: 'Feature anchors' },
  { value: 'curvature', label: 'Curvature anchors' },
  { value: 'extrema', label: 'Extrema anchors' },
  { value: 'procrustes', label: 'Procrustes' },
  { value: 'dtw', label: 'DTW' },
  { value: 'dtw-feature', label: 'DTW feature' },
  { value: 'dtw-balanced', label: 'DTW balanced' },
  { value: 'dtw-tight', label: 'DTW tight' },
  { value: 'dtw-shape', label: 'DTW shape' },
  { value: 'hybrid', label: 'Hybrid' }
]

export function parseFont(buffer) {
  return opentype.parse(buffer)
}

function formatNumber(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function commandBounds(commands) {
  const xs = []
  const ys = []

  commands.forEach((command) => {
    ;['x', 'x1', 'x2'].forEach((key) => {
      if (typeof command[key] === 'number') xs.push(command[key])
    })
    ;['y', 'y1', 'y2'].forEach((key) => {
      if (typeof command[key] === 'number') ys.push(command[key])
    })
  })

  if (!xs.length || !ys.length) return { x1: 0, y1: 0, x2: canvasSize, y2: canvasSize }

  return {
    x1: Math.min(...xs),
    y1: Math.min(...ys),
    x2: Math.max(...xs),
    y2: Math.max(...ys)
  }
}

function transformPoint(x, y, scale, tx, ty) {
  return {
    x: formatNumber((x ?? 0) * scale + tx),
    y: formatNumber((y ?? 0) * scale + ty)
  }
}

function pathDataFromCommands(commands, scale, tx, ty) {
  return commands
    .map((command) => {
      if (command.type === 'M' || command.type === 'L') {
        const point = transformPoint(command.x, command.y, scale, tx, ty)
        return `${command.type}${point.x} ${point.y}`
      }

      if (command.type === 'C') {
        const p1 = transformPoint(command.x1, command.y1, scale, tx, ty)
        const p2 = transformPoint(command.x2, command.y2, scale, tx, ty)
        const p = transformPoint(command.x, command.y, scale, tx, ty)
        return `C${p1.x} ${p1.y} ${p2.x} ${p2.y} ${p.x} ${p.y}`
      }

      if (command.type === 'Q') {
        const p1 = transformPoint(command.x1, command.y1, scale, tx, ty)
        const p = transformPoint(command.x, command.y, scale, tx, ty)
        return `Q${p1.x} ${p1.y} ${p.x} ${p.y}`
      }

      return 'Z'
    })
    .join(' ')
}

export const leftAlignInset = canvasSize * 0.005

function transformForBounds(bounds, fit = 'contain', alignX = 'center', box = glyphBox, explicitScale = null) {
  const width = Math.max(bounds.x2 - bounds.x1, 1)
  const height = Math.max(bounds.y2 - bounds.y1, 1)
  const scale = explicitScale ?? (fit === 'height' ? box / height : Math.min(box / width, box / height))
  const scaledWidth = width * scale

  return {
    scale,
    tx: (alignX === 'left' ? leftAlignInset : (canvasSize - scaledWidth) / 2) - bounds.x1 * scale,
    ty: (canvasSize - height * scale) / 2 - bounds.y1 * scale
  }
}

function collectTextCommands(font, text) {
  if (!font || !text.trim()) return null

  const lines = text.split('\n').slice(0, 3)
  const lineHeight = font.unitsPerEm * 1.16
  const glyphCommands = []
  const allCommands = []
  let missing = false

  lines.forEach((line, lineIndex) => {
    const chars = [...line].slice(0, 80)
    let cursor = 0
    let previousGlyph = null
    const baseline = lineIndex * lineHeight

    chars.forEach((char) => {
      const glyph = font.charToGlyph(char)
      if (glyph.index === 0 && char !== '\u0000' && char.trim()) missing = true
      if (previousGlyph) cursor += font.getKerningValue(previousGlyph, glyph)

      const commands = char.trim()
        ? glyph.getPath(cursor, baseline, font.unitsPerEm).commands
        : []

      glyphCommands.push(commands)
      allCommands.push(...commands)
      cursor += glyph.advanceWidth || font.unitsPerEm * 0.35
      previousGlyph = glyph
    })
  })

  if (!allCommands.length) return null

  return {
    glyphCommands,
    allCommands,
    bounds: commandBounds(allCommands),
    missing
  }
}

export function textMetrics(font, text) {
  const collected = collectTextCommands(font, text)
  if (!collected) return null

  const bounds = collected.bounds
  return {
    bounds,
    width: Math.max(bounds.x2 - bounds.x1, 1),
    height: Math.max(bounds.y2 - bounds.y1, 1),
    missing: collected.missing,
    commandCount: collected.allCommands.length,
    contourCount: collected.allCommands.filter((command) => command.type === 'M').length
  }
}

export function textPath(font, text, { fit = 'contain', alignX = 'center', box = glyphBox, scale = null } = {}) {
  const collected = collectTextCommands(font, text)
  if (!collected) return null

  const { glyphCommands, allCommands, bounds, missing } = collected
  const transform = transformForBounds(bounds, fit, alignX, box, scale)
  const glyphs = glyphCommands
    .filter((commands) => commands.length)
    .map((commands) => {
      const d = pathDataFromCommands(commands, transform.scale, transform.tx, transform.ty)
      const glyphBounds = commandBounds(commands)

      return {
        d,
        fillPath: '',
        holePath: '',
        hasHoles: false,
        bounds: {
          x1: glyphBounds.x1 * transform.scale + transform.tx,
          y1: glyphBounds.y1 * transform.scale + transform.ty,
          x2: glyphBounds.x2 * transform.scale + transform.tx,
          y2: glyphBounds.y2 * transform.scale + transform.ty
        },
        missing: false,
        commandCount: commands.length,
        contourCount: commands.filter((command) => command.type === 'M').length
      }
    })

  glyphs.forEach((glyph) => {
    const normalized = normalizeGlyph(glyph.d, 'raw')
    glyph.fillPath = normalized.outers.map((part) => part.d).join(' ')
    glyph.holePath = normalized.holes.map((part) => part.d).join(' ')
    glyph.hasHoles = Boolean(glyph.holePath)
  })

  return {
    d: glyphs.map((glyph) => glyph.d).join(' '),
    bounds,
    missing,
    commandCount: allCommands.length,
    contourCount: allCommands.filter((command) => command.type === 'M').length,
    glyphs,
    text
  }
}

function circlePath(center, radius) {
  const k = radius * 0.5522847498
  const cx = center.x
  const cy = center.y

  return [
    `M${formatNumber(cx - radius)} ${formatNumber(cy)}`,
    `C${formatNumber(cx - radius)} ${formatNumber(cy - k)} ${formatNumber(cx - k)} ${formatNumber(cy - radius)} ${formatNumber(cx)} ${formatNumber(cy - radius)}`,
    `C${formatNumber(cx + k)} ${formatNumber(cy - radius)} ${formatNumber(cx + radius)} ${formatNumber(cy - k)} ${formatNumber(cx + radius)} ${formatNumber(cy)}`,
    `C${formatNumber(cx + radius)} ${formatNumber(cy + k)} ${formatNumber(cx + k)} ${formatNumber(cy + radius)} ${formatNumber(cx)} ${formatNumber(cy + radius)}`,
    `C${formatNumber(cx - k)} ${formatNumber(cy + radius)} ${formatNumber(cx - radius)} ${formatNumber(cy + k)} ${formatNumber(cx - radius)} ${formatNumber(cy)}`,
    'Z'
  ].join(' ')
}

function ghostGlyphFor(glyph) {
  const center = new paper.Point(
    (glyph.bounds.x1 + glyph.bounds.x2) / 2,
    (glyph.bounds.y1 + glyph.bounds.y2) / 2
  )
  const d = circlePath(center, 1.5)

  return {
    d,
    bounds: {
      x1: center.x - 1.5,
      y1: center.y - 1.5,
      x2: center.x + 1.5,
      y2: center.y + 1.5
    },
    missing: false,
    commandCount: 6,
    contourCount: 1
  }
}

function createPart(path, clockwise = true) {
  const oriented = path.clone({ insert: false })

  if (typeof oriented.clockwise === 'boolean') oriented.clockwise = clockwise

  return {
    d: oriented.pathData,
    area: Math.abs(path.area),
    center: path.bounds.center.clone()
  }
}

function childrenFromItem(item) {
  if ('children' in item && item.children?.length) return [...item.children]

  return splitPathString(item.pathData)
    .map((pathData) => new paper.CompoundPath(pathData))
    .flatMap((path) => (path.children?.length ? [...path.children] : [path]))
}

function classifyParts(paths) {
  const contours = paths.map((path, index) => ({
    index,
    path,
    absArea: Math.abs(path.area),
    clockwise: path.clockwise,
    center: path.bounds.center.clone()
  }))
  const outers = []
  const holes = []

  for (const contour of contours) {
    const containers = contours.filter((other) => (
      other.index !== contour.index &&
      other.absArea > contour.absArea &&
      other.path.contains(contour.center)
    ))
    const parent = containers.sort((a, b) => a.absArea - b.absArea)[0]
    const hasOppositeWinding = parent && contour.clockwise !== parent.clockwise

    if (hasOppositeWinding) holes.push(contour.path)
    else outers.push(contour.path)
  }

  return { outers, holes }
}

function normalizeGlyph(pathData, mode) {
  const scope = new paper.PaperScope()
  scope.setup(new scope.Size(canvasSize, canvasSize))

  try {
    const compound = new scope.CompoundPath(pathData)
    const children = [...compound.children]

    if (!children.length) {
      const fallback = new scope.Path(pathData)
      const fallbackPart = createPart(fallback, true)
      return { d: fallbackPart.d, outers: [fallbackPart], holes: [], contourCount: 1, holeCount: 0 }
    }

    const { outers: rawOuters, holes: rawHoles } = classifyParts(
      children.map((child) => child.clone({ insert: false }))
    )

    if (!rawOuters.length) {
      return {
        d: pathData,
        outers: [createPart(children[0], true)],
        holes: [],
        contourCount: children.length,
        holeCount: 0
      }
    }

    let outerItems = rawOuters

    if (mode === 'union') {
      let unioned = rawOuters[0].clone({ insert: false })

      for (const contour of rawOuters.slice(1)) {
        unioned = unioned.unite(contour, { insert: false })
      }

      outerItems = childrenFromItem(unioned)
    }

    const outerParts = outerItems.map((outer) => createPart(outer, true))
    const holeParts = rawHoles
      .filter((hole) => outerItems.some((outer) => outer.contains(hole.bounds.center)))
      .map((hole) => createPart(hole, false))

    return {
      d: [...outerParts, ...holeParts].map((part) => part.d).join(' '),
      outers: outerParts,
      holes: holeParts,
      contourCount: outerParts.length + holeParts.length,
      holeCount: holeParts.length
    }
  } catch {
    const fallbackCenter = new paper.Point(canvasSize / 2, canvasSize / 2)
    const fallbackPart = { d: pathData || circlePath(fallbackCenter, 2), area: 1, center: fallbackCenter }
    return { d: fallbackPart.d, outers: [fallbackPart], holes: [], contourCount: 1, holeCount: 0 }
  } finally {
    scope.project.remove()
  }
}

function matchShapeParts(fromParts, toParts) {
  const matches = []
  const usedFrom = new Set()
  const usedTo = new Set()
  const pairCosts = fromParts.flatMap((from, fromIndex) =>
    toParts.map((to, toIndex) => {
      const distance = from.center.getDistance(to.center) / canvasSize
      const areaRatio = Math.abs(Math.log((from.area + 1) / (to.area + 1)))
      return { fromIndex, toIndex, cost: distance + areaRatio * 0.18 }
    })
  )

  pairCosts.sort((a, b) => a.cost - b.cost)

  for (const pair of pairCosts) {
    if (usedFrom.has(pair.fromIndex) || usedTo.has(pair.toIndex)) continue
    usedFrom.add(pair.fromIndex)
    usedTo.add(pair.toIndex)
    matches.push({ from: fromParts[pair.fromIndex], to: toParts[pair.toIndex] })
  }

  fromParts.forEach((from, fromIndex) => {
    if (!usedFrom.has(fromIndex)) {
      matches.push({ from, to: { d: circlePath(from.center, 1.5), area: 1, center: from.center } })
    }
  })

  toParts.forEach((to, toIndex) => {
    if (!usedTo.has(toIndex)) {
      matches.push({ from: { d: circlePath(to.center, 1.5), area: 1, center: to.center }, to })
    }
  })

  return matches
}

function pointDistanceSquared(a, b) {
  const dx = a.x - b.x
  const dy = a.y - b.y
  return dx * dx + dy * dy
}

function paperItemFromPath(scope, pathData) {
  const compound = new scope.CompoundPath(pathData)
  if (compound.children.length === 1) return compound.children[0].clone({ insert: false })
  return compound
}

function curvatureScores(points) {
  return points.map((point, index) => {
    const prev = points[(index - 1 + points.length) % points.length]
    const next = points[(index + 1) % points.length]
    const prevVector = { x: point.x - prev.x, y: point.y - prev.y }
    const nextVector = { x: next.x - point.x, y: next.y - point.y }
    const prevLength = Math.hypot(prevVector.x, prevVector.y) || 1
    const nextLength = Math.hypot(nextVector.x, nextVector.y) || 1
    const cosine = Math.max(
      -1,
      Math.min(1, (prevVector.x * nextVector.x + prevVector.y * nextVector.y) / (prevLength * nextLength))
    )

    return (1 - cosine) / 2
  })
}

function featureScores(points) {
  const curvature = curvatureScores(points)

  return points.map((point, index) => {
    const windowSize = Math.max(2, Math.round(points.length * 0.04))
    const neighbors = Array.from({ length: windowSize * 2 }, (_, offset) => {
      return points[(index - windowSize + offset + points.length) % points.length]
    })
    const xs = neighbors.map((neighbor) => neighbor.x)
    const ys = neighbors.map((neighbor) => neighbor.y)
    const xRange = Math.max(...xs) - Math.min(...xs)
    const yRange = Math.max(...ys) - Math.min(...ys)
    const isXExtreme = point.x === Math.max(...xs) || point.x === Math.min(...xs)
    const isYExtreme = point.y === Math.max(...ys) || point.y === Math.min(...ys)
    const xExtreme = isXExtreme && xRange > 12 ? 0.8 : 0
    const yExtreme = isYExtreme && yRange > 12 ? 0.8 : 0

    return Math.min(2.4, curvature[index] + xExtreme + yExtreme)
  })
}

function sampleRing(pathData, count) {
  const scope = new paper.PaperScope()
  scope.setup(new scope.Size(canvasSize, canvasSize))

  try {
    const item = paperItemFromPath(scope, pathData)
    const length = Math.max(item.length || 0, 1)
    const points = Array.from({ length: count }, (_, index) => {
      const point = item.getPointAt((length * index) / count) || item.bounds.center
      return { x: point.x, y: point.y }
    })

    return { points, features: featureScores(points) }
  } catch {
    const center = new paper.Point(canvasSize / 2, canvasSize / 2)
    return sampleRing(circlePath(center, 1.5), count)
  } finally {
    scope.project.remove()
  }
}

function alignRings(from, to) {
  let best = { reversed: false, offset: 0, cost: Number.POSITIVE_INFINITY, points: to.points }

  for (const reversed of [false, true]) {
    const points = reversed ? [...to.points].reverse() : to.points

    for (let offset = 0; offset < points.length; offset += 1) {
      let cost = 0

      for (let index = 0; index < from.points.length; index += 1) {
        const targetIndex = (index + offset) % points.length
        cost += pointDistanceSquared(from.points[index], points[targetIndex])
      }

      if (cost < best.cost) {
        best = {
          reversed,
          offset,
          cost,
          points: from.points.map((_, index) => points[(index + offset) % points.length])
        }
      }
    }
  }

  return best
}

function circularDistance(a, b, length) {
  const direct = Math.abs(a - b)
  return Math.min(direct, length - direct)
}

function nearestPointIndex(points, target) {
  let bestIndex = 0
  let bestDistance = Number.POSITIVE_INFINITY

  points.forEach((point, index) => {
    const distance = pointDistanceSquared(point, target)
    if (distance < bestDistance) {
      bestDistance = distance
      bestIndex = index
    }
  })

  return bestIndex
}

function extremaAnchorPairs(fromRing, toRing) {
  const extremaTargets = (points) => ({
    left: points.reduce((best, point) => (point.x < best.x ? point : best), points[0]),
    right: points.reduce((best, point) => (point.x > best.x ? point : best), points[0]),
    top: points.reduce((best, point) => (point.y < best.y ? point : best), points[0]),
    bottom: points.reduce((best, point) => (point.y > best.y ? point : best), points[0])
  })
  const fromTargets = extremaTargets(fromRing.points)
  const toTargets = extremaTargets(toRing.points)

  return ['left', 'right', 'top', 'bottom']
    .map((key) => ({
      from: nearestPointIndex(fromRing.points, fromTargets[key]),
      to: nearestPointIndex(toRing.points, toTargets[key])
    }))
    .filter((pair, index, pairs) => {
      return pairs.findIndex((candidate) => candidate.from === pair.from && candidate.to === pair.to) === index
    })
}

function pointsBetween(points, start, end) {
  const result = []
  let index = start

  while (index !== end) {
    result.push(points[index])
    index = (index + 1) % points.length
  }

  return result
}

function resampleOpenPolyline(points, count) {
  if (count <= 0) return []
  if (points.length === 1) return Array.from({ length: count }, () => points[0])

  const lengths = [0]
  for (let index = 1; index < points.length; index += 1) {
    lengths.push(lengths[index - 1] + Math.sqrt(pointDistanceSquared(points[index - 1], points[index])))
  }

  const total = lengths[lengths.length - 1] || 1

  return Array.from({ length: count }, (_, sampleIndex) => {
    const target = (total * sampleIndex) / Math.max(count - 1, 1)
    let segment = 1
    while (segment < lengths.length - 1 && lengths[segment] < target) segment += 1
    const start = points[segment - 1]
    const end = points[segment]
    const segmentLength = Math.max(lengths[segment] - lengths[segment - 1], 1)
    const t = (target - lengths[segment - 1]) / segmentLength

    return {
      x: start.x + (end.x - start.x) * t,
      y: start.y + (end.y - start.y) * t
    }
  })
}

function alignRingsByAnchorPairs(fromRing, toPoints, pairs, anchorCost = 0) {
  const sortedPairs = [...pairs].sort((a, b) => a.from - b.from)
  const alignedFrom = []
  const alignedTo = []

  for (let index = 0; index < sortedPairs.length; index += 1) {
    const nextIndex = (index + 1) % sortedPairs.length
    const fromStart = sortedPairs[index].from
    const fromEnd = sortedPairs[nextIndex].from
    const toStart = sortedPairs[index].to
    const toEnd = sortedPairs[nextIndex].to
    const fromSpan = pointsBetween(fromRing.points, fromStart, fromEnd)
    const toSpan = pointsBetween(toPoints, toStart, toEnd)
    const segmentCount = Math.max(2, Math.round((fromSpan.length + toSpan.length) / 2))
    const fromSegment = resampleOpenPolyline([...fromSpan, fromRing.points[fromEnd]], segmentCount)
    const toSegment = resampleOpenPolyline([...toSpan, toPoints[toEnd]], segmentCount)

    alignedFrom.push(...fromSegment.slice(0, -1))
    alignedTo.push(...toSegment.slice(0, -1))
  }

  let cost = 0
  for (let index = 0; index < alignedFrom.length; index += 1) {
    cost += pointDistanceSquared(alignedFrom[index], alignedTo[index])
  }

  return {
    reversed: false,
    offset: 0,
    cost: cost + anchorCost,
    fromPoints: alignedFrom,
    points: alignedTo,
    anchors: sortedPairs.length
  }
}

function alignRingsByExtrema(fromRing, toRing) {
  const pairs = extremaAnchorPairs(fromRing, toRing)
  if (pairs.length < 2) return alignRings(fromRing, toRing)
  return alignRingsByAnchorPairs(fromRing, toRing.points, pairs)
}

function prominentAnchorIndices(ring) {
  const points = ring.points
  const extremaTargets = [
    points.reduce((best, point) => (point.x < best.x ? point : best), points[0]),
    points.reduce((best, point) => (point.x > best.x ? point : best), points[0]),
    points.reduce((best, point) => (point.y < best.y ? point : best), points[0]),
    points.reduce((best, point) => (point.y > best.y ? point : best), points[0])
  ]
  const anchorSet = new Set(extremaTargets.map((target) => nearestPointIndex(points, target)))
  const minimumGap = Math.max(4, Math.floor(points.length / 18))
  const cornerCandidates = ring.features
    .map((score, index) => ({ score, index }))
    .filter(({ score }) => score >= 0.58)
    .sort((a, b) => b.score - a.score)

  for (const candidate of cornerCandidates) {
    const farEnough = [...anchorSet].every((anchor) => (
      circularDistance(anchor, candidate.index, points.length) >= minimumGap
    ))

    if (farEnough) anchorSet.add(candidate.index)
    if (anchorSet.size >= 10) break
  }

  return [...anchorSet].sort((a, b) => a - b)
}

function anchorPairCost(fromRing, toRing, fromAnchors, toAnchors, offset) {
  let cost = 0

  for (let index = 0; index < fromAnchors.length; index += 1) {
    const fromIndex = fromAnchors[index]
    const toIndex = toAnchors[(index + offset) % toAnchors.length]
    const distance = pointDistanceSquared(fromRing.points[fromIndex], toRing.points[toIndex])
    const featureDelta = fromRing.features[fromIndex] - toRing.features[toIndex]
    cost += distance + featureDelta * featureDelta * 12000
  }

  return cost
}

function bestAnchorPairs(fromRing, toRing) {
  const fromAll = prominentAnchorIndices(fromRing)
  const toAll = prominentAnchorIndices(toRing)
  const count = Math.min(fromAll.length, toAll.length, 8)

  if (count < 2) return null

  const strongest = (ring, anchors) => anchors
    .map((index) => ({ index, score: ring.features[index] }))
    .sort((a, b) => b.score - a.score)
    .slice(0, count)
    .map(({ index }) => index)
    .sort((a, b) => a - b)

  const fromAnchors = strongest(fromRing, fromAll)
  let best = {
    cost: Number.POSITIVE_INFINITY,
    fromAnchors,
    toAnchors: strongest(toRing, toAll),
    toPoints: toRing.points
  }

  for (const reversed of [false, true]) {
    const targetRing = reversed
      ? { points: [...toRing.points].reverse(), features: [...toRing.features].reverse() }
      : toRing
    const targetAnchors = strongest(targetRing, prominentAnchorIndices(targetRing))

    for (let offset = 0; offset < targetAnchors.length; offset += 1) {
      const cost = anchorPairCost(fromRing, targetRing, fromAnchors, targetAnchors, offset)
      if (cost < best.cost) {
        best = {
          cost,
          fromAnchors,
          toAnchors: fromAnchors.map((_, index) => targetAnchors[(index + offset) % targetAnchors.length]),
          toPoints: targetRing.points
        }
      }
    }
  }

  return best
}

function alignRingsByPointyAnchors(fromRing, toRing) {
  const pairs = bestAnchorPairs(fromRing, toRing)
  if (!pairs) return alignRings(fromRing, toRing)

  return alignRingsByAnchorPairs(
    fromRing,
    pairs.toPoints,
    pairs.fromAnchors.map((fromAnchor, index) => ({ from: fromAnchor, to: pairs.toAnchors[index] })),
    pairs.cost
  )
}

function curvatureAnchorIndices(ring) {
  const curvature = curvatureScores(ring.points)
  const minimumGap = Math.max(4, Math.floor(ring.points.length / 16))
  const anchors = []

  curvature
    .map((score, index) => ({ score, index }))
    .filter(({ score }) => score >= 0.22)
    .sort((a, b) => b.score - a.score)
    .forEach((candidate) => {
      const farEnough = anchors.every((anchor) => (
        circularDistance(anchor, candidate.index, ring.points.length) >= minimumGap
      ))
      if (farEnough && anchors.length < 10) anchors.push(candidate.index)
    })

  return anchors.sort((a, b) => a - b)
}

function bestCurvaturePairs(fromRing, toRing) {
  const fromAnchors = curvatureAnchorIndices(fromRing)
  const toAnchors = curvatureAnchorIndices(toRing)
  const count = Math.min(fromAnchors.length, toAnchors.length, 8)

  if (count < 2) return null

  const strongest = (ring, anchors) => {
    const curvature = curvatureScores(ring.points)
    return anchors
      .map((index) => ({ index, score: curvature[index] }))
      .sort((a, b) => b.score - a.score)
      .slice(0, count)
      .map(({ index }) => index)
      .sort((a, b) => a - b)
  }

  const fromStrong = strongest(fromRing, fromAnchors)
  let best = {
    cost: Number.POSITIVE_INFINITY,
    fromAnchors: fromStrong,
    toAnchors: strongest(toRing, toAnchors),
    toPoints: toRing.points
  }

  for (const reversed of [false, true]) {
    const targetRing = reversed
      ? { points: [...toRing.points].reverse(), features: [...toRing.features].reverse() }
      : toRing
    const targetAnchors = strongest(targetRing, curvatureAnchorIndices(targetRing))

    for (let offset = 0; offset < targetAnchors.length; offset += 1) {
      const cost = anchorPairCost(fromRing, targetRing, fromStrong, targetAnchors, offset)
      if (cost < best.cost) {
        best = {
          cost,
          fromAnchors: fromStrong,
          toAnchors: fromStrong.map((_, index) => targetAnchors[(index + offset) % targetAnchors.length]),
          toPoints: targetRing.points
        }
      }
    }
  }

  return best
}

function alignRingsByCurvature(fromRing, toRing) {
  const pairs = bestCurvaturePairs(fromRing, toRing)
  if (!pairs) return alignRings(fromRing, toRing)
  return alignRingsByAnchorPairs(
    fromRing,
    pairs.toPoints,
    pairs.fromAnchors.map((fromAnchor, index) => ({ from: fromAnchor, to: pairs.toAnchors[index] })),
    pairs.cost
  )
}

function normalizedPoints(points) {
  const center = points.reduce(
    (sum, point) => ({ x: sum.x + point.x / points.length, y: sum.y + point.y / points.length }),
    { x: 0, y: 0 }
  )
  const averageRadius = points.reduce((sum, point) => (
    sum + Math.hypot(point.x - center.x, point.y - center.y)
  ), 0) / points.length || 1

  return points.map((point) => ({
    x: (point.x - center.x) / averageRadius,
    y: (point.y - center.y) / averageRadius
  }))
}

function alignRingsByProcrustes(fromRing, toRing) {
  const normalizedFrom = normalizedPoints(fromRing.points)
  let best = {
    reversed: false,
    offset: 0,
    cost: Number.POSITIVE_INFINITY,
    points: toRing.points
  }

  for (const reversed of [false, true]) {
    const targetPoints = reversed ? [...toRing.points].reverse() : toRing.points
    const normalizedTarget = normalizedPoints(targetPoints)

    for (let offset = 0; offset < targetPoints.length; offset += 1) {
      let cost = 0
      for (let index = 0; index < normalizedFrom.length; index += 1) {
        cost += pointDistanceSquared(normalizedFrom[index], normalizedTarget[(index + offset) % normalizedTarget.length])
      }

      if (cost < best.cost) {
        best = {
          reversed,
          offset,
          cost,
          points: fromRing.points.map((_, index) => targetPoints[(index + offset) % targetPoints.length])
        }
      }
    }
  }

  return best
}

function dtwAlign(fromPoints, toPoints, fromScores, toScores, options = {}) {
  const rows = fromPoints.length
  const cols = toPoints.length
  const bandRadius = options.bandRatio ? Math.max(1, Math.ceil(Math.max(rows, cols) * options.bandRatio)) : null
  const distanceWeight = options.distanceWeight ?? 1
  const featureWeight = options.featureWeight ?? 4500
  const warpPenalty = options.warpPenalty ?? 0
  const costs = Array.from({ length: rows }, () => Array(cols).fill(Number.POSITIVE_INFINITY))
  const previous = Array.from({ length: rows }, () => Array(cols).fill(null))

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      if (bandRadius !== null && Math.abs(row - col) > bandRadius) continue

      const featureCost = fromScores && toScores ? Math.abs(fromScores[row] - toScores[col]) * featureWeight : 0
      const local = pointDistanceSquared(fromPoints[row], toPoints[col]) * distanceWeight + featureCost
      const candidates = [
        [row - 1, col, row > 0 ? costs[row - 1][col] + warpPenalty : Number.POSITIVE_INFINITY],
        [row, col - 1, col > 0 ? costs[row][col - 1] + warpPenalty : Number.POSITIVE_INFINITY],
        [row - 1, col - 1, row > 0 && col > 0 ? costs[row - 1][col - 1] : Number.POSITIVE_INFINITY]
      ]
      const bestPrev = row === 0 && col === 0
        ? null
        : candidates.reduce((best, candidate) => (candidate[2] < best[2] ? candidate : best), candidates[0])

      costs[row][col] = local + (bestPrev ? bestPrev[2] : 0)
      previous[row][col] = bestPrev ? [bestPrev[0], bestPrev[1]] : null
    }
  }

  const fromAligned = []
  const toAligned = []
  const pairs = []
  let row = rows - 1
  let col = cols - 1

  if (!Number.isFinite(costs[row][col])) {
    return {
      cost: Number.POSITIVE_INFINITY,
      fromPoints,
      points: toPoints,
      pairs: fromPoints.map((_, index) => [index, Math.min(index, toPoints.length - 1)])
    }
  }

  while (row >= 0 && col >= 0) {
    fromAligned.push(fromPoints[row])
    toAligned.push(toPoints[col])
    pairs.push([row, col])
    const prev = previous[row][col]
    if (!prev) break
    row = prev[0]
    col = prev[1]
  }

  return {
    cost: costs[rows - 1][cols - 1],
    fromPoints: fromAligned.reverse(),
    points: toAligned.reverse(),
    pairs: pairs.reverse()
  }
}

function alignRingsByDtw(fromRing, toRing, options = {}) {
  const config = typeof options === 'boolean' ? { useFeatures: options } : options
  let best = {
    reversed: false,
    offset: 0,
    cost: Number.POSITIVE_INFINITY,
    points: toRing.points,
    fromPoints: fromRing.points
  }
  const offsetStep = config.offsetStep ?? 4
  const sourceCostPoints = config.normalizeDistance ? normalizedPoints(fromRing.points) : fromRing.points

  for (const reversed of [false, true]) {
    const targetPoints = reversed ? [...toRing.points].reverse() : toRing.points
    const targetFeatures = reversed ? [...toRing.features].reverse() : toRing.features
    const targetCostPoints = config.normalizeDistance ? normalizedPoints(targetPoints) : targetPoints

    for (let offset = 0; offset < targetPoints.length; offset += offsetStep) {
      const rotatedPoints = targetPoints.map((_, index) => targetPoints[(index + offset) % targetPoints.length])
      const rotatedCostPoints = targetCostPoints.map((_, index) => targetCostPoints[(index + offset) % targetCostPoints.length])
      const rotatedFeatures = targetFeatures.map((_, index) => targetFeatures[(index + offset) % targetFeatures.length])
      const alignment = dtwAlign(
        sourceCostPoints,
        rotatedCostPoints,
        config.useFeatures ? fromRing.features : undefined,
        config.useFeatures ? rotatedFeatures : undefined,
        config
      )

      if (alignment.cost < best.cost) {
        best = {
          reversed,
          offset,
          cost: alignment.cost,
          fromPoints: alignment.pairs.map(([fromIndex]) => fromRing.points[fromIndex]),
          points: alignment.pairs.map(([, toIndex]) => rotatedPoints[toIndex])
        }
      }
    }
  }

  return best
}

function tangentScore(points, index) {
  const prev = points[(index - 1 + points.length) % points.length]
  const next = points[(index + 1) % points.length]
  return Math.atan2(next.y - prev.y, next.x - prev.x)
}

function angleDistance(a, b) {
  const diff = Math.abs(a - b) % (Math.PI * 2)
  return Math.min(diff, Math.PI * 2 - diff)
}

function alignRingsByHybrid(fromRing, toRing) {
  const normalizedFrom = normalizedPoints(fromRing.points)
  let best = { reversed: false, offset: 0, cost: Number.POSITIVE_INFINITY, points: toRing.points }

  for (const reversed of [false, true]) {
    const targetPoints = reversed ? [...toRing.points].reverse() : toRing.points
    const targetFeatures = reversed ? [...toRing.features].reverse() : toRing.features
    const normalizedTarget = normalizedPoints(targetPoints)

    for (let offset = 0; offset < targetPoints.length; offset += 1) {
      let cost = 0
      for (let index = 0; index < fromRing.points.length; index += 1) {
        const targetIndex = (index + offset) % targetPoints.length
        const localDistance = pointDistanceSquared(normalizedFrom[index], normalizedTarget[targetIndex]) * 7000
        const featureDelta = fromRing.features[index] - targetFeatures[targetIndex]
        const tangentDelta = angleDistance(tangentScore(fromRing.points, index), tangentScore(targetPoints, targetIndex))
        cost += localDistance + featureDelta * featureDelta * 8500 + tangentDelta * 350
      }

      if (cost < best.cost) {
        best = {
          reversed,
          offset,
          cost,
          points: fromRing.points.map((_, index) => targetPoints[(index + offset) % targetPoints.length])
        }
      }
    }
  }

  return best
}

function ringToPath(points) {
  if (!points.length) return ''

  return [
    `M${formatNumber(points[0].x)} ${formatNumber(points[0].y)}`,
    ...points.slice(1).map((point) => `L${formatNumber(point.x)} ${formatNumber(point.y)}`),
    'Z'
  ].join(' ')
}

function buildPointInterpolator(from, to, pointMapping) {
  if (pointMapping === 'flubber') {
    return {
      cost: null,
      anchors: null,
      interpolate: interpolate(from.d, to.d, { maxSegmentLength: 10 })
    }
  }

  const fromRing = sampleRing(from.d, pointCount)
  const toRing = sampleRing(to.d, pointCount)
  const aligned = (() => {
    switch (pointMapping) {
      case 'feature':
        return alignRingsByPointyAnchors(fromRing, toRing)
      case 'curvature':
        return alignRingsByCurvature(fromRing, toRing)
      case 'extrema':
        return alignRingsByExtrema(fromRing, toRing)
      case 'procrustes':
        return alignRingsByProcrustes(fromRing, toRing)
      case 'dtw':
        return alignRingsByDtw(fromRing, toRing)
      case 'dtw-feature':
        return alignRingsByDtw(fromRing, toRing, {
          useFeatures: true,
          featureWeight: 6500,
          offsetStep: 2
        })
      case 'dtw-balanced':
        return alignRingsByDtw(fromRing, toRing, {
          useFeatures: true,
          featureWeight: 3600,
          warpPenalty: 1200,
          offsetStep: 2
        })
      case 'dtw-tight':
        return alignRingsByDtw(fromRing, toRing, {
          useFeatures: true,
          featureWeight: 4200,
          warpPenalty: 2400,
          bandRatio: 0.18,
          offsetStep: 1
        })
      case 'dtw-shape':
        return alignRingsByDtw(fromRing, toRing, {
          normalizeDistance: true,
          useFeatures: true,
          distanceWeight: 7200,
          featureWeight: 1800,
          warpPenalty: 500,
          offsetStep: 2
        })
      case 'hybrid':
        return alignRingsByHybrid(fromRing, toRing)
      case 'arc':
      default:
        return alignRings(fromRing, toRing)
    }
  })()
  const fromPoints = aligned.fromPoints ?? fromRing.points

  return {
    cost: aligned.cost / fromPoints.length,
    anchors: aligned.anchors ?? null,
    interpolate: (amount) => {
      const points = fromPoints.map((point, index) => {
        const target = aligned.points[index]
        return {
          x: point.x + (target.x - point.x) * amount,
          y: point.y + (target.y - point.y) * amount
        }
      })

      return ringToPath(points)
    }
  }
}

function buildCompoundGlyphInterpolator(from, to, pointMapping) {
  const outerMatches = matchShapeParts(from.outers, to.outers)
  const holeMatches = matchShapeParts(from.holes, to.holes)
  const outerInterpolators = outerMatches.map((match) => buildPointInterpolator(match.from, match.to, pointMapping))
  const holeInterpolators = holeMatches.map((match) => buildPointInterpolator(match.from, match.to, pointMapping))
  const costs = [...outerInterpolators, ...holeInterpolators]
    .map((interpolator) => interpolator.cost)
    .filter((cost) => typeof cost === 'number')
  const anchors = [...outerInterpolators, ...holeInterpolators]
    .map((interpolator) => interpolator.anchors)
    .filter((count) => typeof count === 'number')

  return {
    interpolate: (amount) => {
      const t = amount / 100
      return {
        fills: outerInterpolators.map((interpolator) => interpolator.interpolate(t)),
        holes: holeInterpolators.map((interpolator) => interpolator.interpolate(t))
      }
    },
    diagnostics: {
      mapper: pointMapping,
      partCount: outerInterpolators.length + holeInterpolators.length,
      pointCount: pointMapping === 'flubber' ? null : pointCount,
      anchorCount: anchors.length ? Math.round(anchors.reduce((sum, count) => sum + count, 0) / anchors.length) : null,
      averageCost: costs.length ? costs.reduce((sum, cost) => sum + cost, 0) / costs.length : null
    }
  }
}

export function buildTextInterpolator(from, to, morphMode = 'union', pointMapping = 'flubber') {
  const count = Math.max(from.glyphs.length, to.glyphs.length)
  const interpolators = Array.from({ length: count }, (_, index) => {
    const sourceGlyph = from.glyphs[index]
    const targetGlyph = to.glyphs[index]
    const fromGlyph = sourceGlyph ?? (targetGlyph ? ghostGlyphFor(targetGlyph) : null)
    const toGlyph = targetGlyph ?? (sourceGlyph ? ghostGlyphFor(sourceGlyph) : null)

    if (!fromGlyph || !toGlyph) throw new Error('No glyph available for interpolation')

    return buildCompoundGlyphInterpolator(
      normalizeGlyph(fromGlyph.d, morphMode),
      normalizeGlyph(toGlyph.d, morphMode),
      pointMapping
    )
  })
  const average = (values) => {
    const numeric = values.filter((value) => typeof value === 'number')
    return numeric.length ? numeric.reduce((sum, value) => sum + value, 0) / numeric.length : null
  }

  return {
    interpolate: (amount) => ({
      glyphs: interpolators.map((interpolator) => interpolator.interpolate(amount))
    }),
    diagnostics: {
      mapper: pointMapping,
      partCount: interpolators.reduce((sum, interpolator) => sum + interpolator.diagnostics.partCount, 0),
      pointCount: pointMapping === 'flubber' ? null : pointCount,
      anchorCount: average(interpolators.map((interpolator) => interpolator.diagnostics.anchorCount)),
      averageCost: average(interpolators.map((interpolator) => interpolator.diagnostics.averageCost))
    }
  }
}

export function morphFrameHasPaths(frame) {
  return !!frame?.glyphs.some((glyph) => glyph.fills.length)
}

export function morphFramePaths(frame) {
  return frame.glyphs.map((glyph, index) => ({
    id: index,
    fillPath: glyph.fills.join(' '),
    holePath: glyph.holes.join(' '),
    hasHoles: Boolean(glyph.holes.length)
  })).filter((glyph) => glyph.fillPath)
}

export function morphFrameToSvg(frame, {
  fill = '#15171c',
  background = 'transparent',
  title = 'Fontico composition'
} = {}) {
  const paths = morphFramePaths(frame).map((glyph) => {
    if (!glyph.hasHoles) {
      return `<path d="${glyph.fillPath}" fill="${fill}" fill-rule="nonzero" clip-rule="nonzero"/>`
    }

    const maskId = `fontico-export-hole-mask-${glyph.id}`

    return [
      `<defs><mask id="${maskId}" maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse" x="0" y="0" width="${canvasSize}" height="${canvasSize}">`,
      `<rect x="0" y="0" width="${canvasSize}" height="${canvasSize}" fill="black"/>`,
      `<path d="${glyph.fillPath}" fill="white" fill-rule="nonzero" clip-rule="nonzero"/>`,
      `<path d="${glyph.holePath}" fill="black" fill-rule="nonzero" clip-rule="nonzero"/>`,
      `</mask></defs>`,
      `<path d="${glyph.fillPath}" fill="${fill}" fill-rule="nonzero" clip-rule="nonzero" mask="url(#${maskId})"/>`
    ].join('')
  }).join('')

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvasSize} ${canvasSize}" role="img">`,
    `<title>${title}</title>`,
    background === 'transparent' ? '' : `<rect width="${canvasSize}" height="${canvasSize}" fill="${background}"/>`,
    paths,
    '</svg>'
  ].join('')
}
