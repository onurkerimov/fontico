import flubber from 'flubber'
import opentype from 'opentype.js'
import paper from 'paper'
import {
  alignContours,
  alignGlyphs,
  analyzeGlyph,
  curvesToPath,
  interpolateCurves,
  loopOpeningAnchors,
  markUnmatchedStrokes,
  matchBranches,
  openLoop,
  planStructure
} from './skeleton-corners.js'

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
  { value: 'dtw-winding', label: 'DTW winding' },
  { value: 'fit-shape', label: 'Fit shape' },
  { value: 'fit-dtw', label: 'Fit DTW' },
  { value: 'winding-safe', label: 'Winding safe' },
  { value: 'fold-safe', label: 'Fold safe' },
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'skeleton-corners', label: 'Skeleton corners' },
  { value: 'skeleton-curves', label: 'Skeleton curves' }
]

function isSkeletonMapping(pointMapping) {
  return pointMapping === 'skeleton-corners' || pointMapping === 'skeleton-curves'
}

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

// opentype.js can emit contours without a closing Z. Left open, paper.js and
// flubber drop or straighten the last curve, cutting a chord across round
// shapes, so every contour is closed explicitly here.
function closeContours(commands) {
  const closed = []
  let open = false

  for (const command of commands) {
    if (command.type === 'M' && open) closed.push({ type: 'Z' })
    closed.push(command)
    open = command.type !== 'Z'
  }

  if (open) closed.push({ type: 'Z' })
  return closed
}

function pathDataFromCommands(commands, scale, tx, ty) {
  return closeContours(commands)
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
    center: path.bounds.center.clone(),
    bounds: {
      x1: path.bounds.left,
      y1: path.bounds.top,
      x2: path.bounds.right,
      y2: path.bounds.bottom
    }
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
    let holeItems = rawHoles.filter((hole) => rawOuters.some((outer) => outer.contains(hole.bounds.center)))

    if (mode === 'union') {
      // Resolve the whole glyph at once under the non-zero rule: contours that
      // overlap themselves or each other (a bar drawn across a bowl, a stem
      // drawn into a counter, one inner contour describing both counters of a
      // "B") become clean outlines with every counter as its own hole.
      let united = null
      try {
        const resolved = compound.clone({ insert: false }).unite(null, { insert: false })
        const classified = classifyParts(childrenFromItem(resolved))
        const inkArea = classified.outers.reduce((sum, outer) => sum + Math.abs(outer.area), 0)
        if (classified.outers.length) {
          united = {
            outers: classified.outers,
            holes: classified.holes.filter((hole) => Math.abs(hole.area) > inkArea * 0.0005)
          }
        }
      } catch {
        united = null
      }

      if (united) {
        outerItems = united.outers
        holeItems = united.holes
      } else {
        let unioned = rawOuters[0].clone({ insert: false })
        unioned = unioned.unite(null, { insert: false }) ?? unioned

        for (const contour of rawOuters.slice(1)) {
          unioned = unioned.unite(contour, { insert: false })
        }

        const fallback = classifyParts(childrenFromItem(unioned))
        outerItems = fallback.outers.length ? fallback.outers : childrenFromItem(unioned)
        holeItems = [
          ...rawHoles.filter((hole) => outerItems.some((outer) => outer.contains(hole.bounds.center))),
          ...(fallback.outers.length ? fallback.holes : [])
        ]
      }
    }

    const outerParts = outerItems.map((outer) => createPart(outer, true))
    const holeParts = holeItems.map((hole) => createPart(hole, false))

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
  const fromDescriptors = partDescriptors(fromParts)
  const toDescriptors = partDescriptors(toParts)
  const pairCost = (fromIndex, toIndex) => partMatchCost(
    fromParts[fromIndex],
    toParts[toIndex],
    fromDescriptors[fromIndex],
    toDescriptors[toIndex]
  )
  const pairCosts = optimalPartPairs(fromParts.length, toParts.length, pairCost)

  for (const pair of pairCosts) {
    if (usedFrom.has(pair.fromIndex) || usedTo.has(pair.toIndex)) continue
    usedFrom.add(pair.fromIndex)
    usedTo.add(pair.toIndex)
    matches.push({ from: fromParts[pair.fromIndex], to: toParts[pair.toIndex] })
  }

  fromParts.forEach((from, fromIndex) => {
    if (!usedFrom.has(fromIndex)) {
      matches.push({ from, to: ghostPartAt(from.center) })
    }
  })

  toParts.forEach((to, toIndex) => {
    if (!usedTo.has(toIndex)) {
      matches.push({ from: ghostPartAt(to.center), to })
    }
  })

  return matches
}

function ghostPartAt(center) {
  return {
    d: circlePath(center, 1.5),
    area: 1,
    center,
    bounds: {
      x1: center.x - 1.5,
      y1: center.y - 1.5,
      x2: center.x + 1.5,
      y2: center.y + 1.5
    }
  }
}

function partBounds(part) {
  if (part.bounds) return part.bounds

  const radius = Math.max(1.5, Math.sqrt((part.area || 1) / Math.PI))
  return {
    x1: part.center.x - radius,
    y1: part.center.y - radius,
    x2: part.center.x + radius,
    y2: part.center.y + radius
  }
}

function partsEnvelope(parts) {
  const bounds = parts.map(partBounds)

  return {
    x1: Math.min(...bounds.map((bound) => bound.x1)),
    y1: Math.min(...bounds.map((bound) => bound.y1)),
    x2: Math.max(...bounds.map((bound) => bound.x2)),
    y2: Math.max(...bounds.map((bound) => bound.y2))
  }
}

function partDescriptors(parts) {
  if (!parts.length) return []

  const envelope = partsEnvelope(parts)
  const envelopeWidth = Math.max(envelope.x2 - envelope.x1, 1)
  const envelopeHeight = Math.max(envelope.y2 - envelope.y1, 1)
  const totalArea = Math.max(parts.reduce((sum, part) => sum + part.area, 0), 1)
  const yOrder = [...parts.keys()].sort((a, b) => parts[a].center.y - parts[b].center.y)
  const xOrder = [...parts.keys()].sort((a, b) => parts[a].center.x - parts[b].center.x)
  const yRanks = new Map(yOrder.map((partIndex, rank) => [partIndex, parts.length === 1 ? 0.5 : rank / (parts.length - 1)]))
  const xRanks = new Map(xOrder.map((partIndex, rank) => [partIndex, parts.length === 1 ? 0.5 : rank / (parts.length - 1)]))

  return parts.map((part, index) => {
    const bounds = partBounds(part)

    return {
      relX: (part.center.x - envelope.x1) / envelopeWidth,
      relY: (part.center.y - envelope.y1) / envelopeHeight,
      relWidth: (bounds.x2 - bounds.x1) / envelopeWidth,
      relHeight: (bounds.y2 - bounds.y1) / envelopeHeight,
      areaShare: part.area / totalArea,
      xRank: xRanks.get(index),
      yRank: yRanks.get(index)
    }
  })
}

function partMatchCost(from, to, fromDescriptor, toDescriptor) {
  const relXDelta = fromDescriptor.relX - toDescriptor.relX
  const relYDelta = fromDescriptor.relY - toDescriptor.relY
  const relWidthDelta = fromDescriptor.relWidth - toDescriptor.relWidth
  const relHeightDelta = fromDescriptor.relHeight - toDescriptor.relHeight
  const areaRatio = Math.abs(Math.log((from.area + 1) / (to.area + 1)))
  const areaShareRatio = Math.abs(Math.log((fromDescriptor.areaShare + 0.01) / (toDescriptor.areaShare + 0.01)))
  const absoluteDistance = Math.hypot(from.center.x - to.center.x, from.center.y - to.center.y) / canvasSize

  return (
    Math.abs(relYDelta) * 1.55 +
    Math.abs(fromDescriptor.yRank - toDescriptor.yRank) * 0.8 +
    Math.abs(relXDelta) * 0.7 +
    Math.abs(fromDescriptor.xRank - toDescriptor.xRank) * 0.2 +
    Math.hypot(relWidthDelta, relHeightDelta) * 0.45 +
    areaShareRatio * 0.3 +
    areaRatio * 0.16 +
    absoluteDistance * 0.12
  )
}

function optimalPartPairs(fromCount, toCount, pairCost) {
  if (!fromCount || !toCount) return []
  if (Math.min(fromCount, toCount) > 10) return greedyPartPairs(fromCount, toCount, pairCost)

  const transposed = fromCount > toCount
  const smallCount = transposed ? toCount : fromCount
  const largeCount = transposed ? fromCount : toCount
  let best = { cost: Number.POSITIVE_INFINITY, pairs: [] }

  const visit = (smallIndex, usedLarge, pairs, cost) => {
    if (cost >= best.cost) return

    if (smallIndex === smallCount) {
      best = { cost, pairs }
      return
    }

    for (let largeIndex = 0; largeIndex < largeCount; largeIndex += 1) {
      if (usedLarge.has(largeIndex)) continue

      const fromIndex = transposed ? largeIndex : smallIndex
      const toIndex = transposed ? smallIndex : largeIndex
      const nextUsed = new Set(usedLarge)
      nextUsed.add(largeIndex)
      visit(
        smallIndex + 1,
        nextUsed,
        [...pairs, { fromIndex, toIndex, cost: pairCost(fromIndex, toIndex) }],
        cost + pairCost(fromIndex, toIndex)
      )
    }
  }

  visit(0, new Set(), [], 0)
  return best.pairs.sort((a, b) => a.fromIndex - b.fromIndex)
}

function greedyPartPairs(fromCount, toCount, pairCost) {
  const pairs = []
  const usedFrom = new Set()
  const usedTo = new Set()
  const candidates = Array.from({ length: fromCount }, (_, fromIndex) => (
    Array.from({ length: toCount }, (_, toIndex) => ({ fromIndex, toIndex, cost: pairCost(fromIndex, toIndex) }))
  )).flat().sort((a, b) => a.cost - b.cost)

  for (const candidate of candidates) {
    if (usedFrom.has(candidate.fromIndex) || usedTo.has(candidate.toIndex)) continue
    usedFrom.add(candidate.fromIndex)
    usedTo.add(candidate.toIndex)
    pairs.push(candidate)
    if (pairs.length >= Math.min(fromCount, toCount)) break
  }

  return pairs.sort((a, b) => a.fromIndex - b.fromIndex)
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

function wrapOffset(offset, length) {
  return ((offset % length) + length) % length
}

function offsetDistance(a, b, length) {
  const direct = Math.abs(a - b)
  return Math.min(direct, length - direct)
}

function pointAtOffset(item, offset, length) {
  return item.getPointAt(wrapOffset(offset, length)) || item.bounds.center
}

function cornerScoreAtOffset(item, offset, length) {
  const delta = Math.max(0.75, Math.min(8, length / 260))
  const point = pointAtOffset(item, offset, length)
  const prev = pointAtOffset(item, offset - delta, length)
  const next = pointAtOffset(item, offset + delta, length)
  const incoming = { x: point.x - prev.x, y: point.y - prev.y }
  const outgoing = { x: next.x - point.x, y: next.y - point.y }
  const incomingLength = Math.hypot(incoming.x, incoming.y) || 1
  const outgoingLength = Math.hypot(outgoing.x, outgoing.y) || 1
  const cosine = Math.max(
    -1,
    Math.min(1, (incoming.x * outgoing.x + incoming.y * outgoing.y) / (incomingLength * outgoingLength))
  )

  return (1 - cosine) / 2
}

function pushFeatureCandidate(candidates, offset, score, length, point = null) {
  if (!Number.isFinite(offset)) return
  candidates.push({ offset: wrapOffset(offset, length), score, point })
}

function segmentFeatureCandidates(item, length) {
  if (!item.segments?.length) return []

  const candidates = []

  for (const segment of item.segments) {
    const offset = item.getOffsetOf(segment.point)
    const cornerScore = cornerScoreAtOffset(item, offset, length)
    const hasIncomingHandle = Math.hypot(segment.handleIn?.x ?? 0, segment.handleIn?.y ?? 0) > 0.01
    const hasOutgoingHandle = Math.hypot(segment.handleOut?.x ?? 0, segment.handleOut?.y ?? 0) > 0.01
    const handleBreak = hasIncomingHandle !== hasOutgoingHandle ? 0.22 : 0
    const lineJoin = !hasIncomingHandle && !hasOutgoingHandle ? 0.42 : 0

    if (cornerScore + handleBreak + lineJoin >= 0.14) {
      pushFeatureCandidate(
        candidates,
        offset,
        Math.min(2.8, 1.35 + cornerScore + handleBreak + lineJoin),
        length,
        { x: segment.point.x, y: segment.point.y }
      )
    }
  }

  return candidates
}

function extremaFeatureCandidates(item, length, count) {
  const sampleCount = Math.max(count * 4, 192)
  const samples = Array.from({ length: sampleCount }, (_, index) => {
    const offset = (length * index) / sampleCount
    const point = pointAtOffset(item, offset, length)
    return { offset, point }
  })
  const candidates = []
  const extrema = [
    samples.reduce((best, sample) => (sample.point.x < best.point.x ? sample : best), samples[0]),
    samples.reduce((best, sample) => (sample.point.x > best.point.x ? sample : best), samples[0]),
    samples.reduce((best, sample) => (sample.point.y < best.point.y ? sample : best), samples[0]),
    samples.reduce((best, sample) => (sample.point.y > best.point.y ? sample : best), samples[0])
  ]

  extrema.forEach((sample) => pushFeatureCandidate(candidates, sample.offset, 1.7, length, sample.point))

  for (let index = 0; index < samples.length; index += 1) {
    const prev = samples[(index - 1 + samples.length) % samples.length].point
    const current = samples[index].point
    const next = samples[(index + 1) % samples.length].point
    const isXExtreme = (current.x <= prev.x && current.x < next.x) || (current.x >= prev.x && current.x > next.x)
    const isYExtreme = (current.y <= prev.y && current.y < next.y) || (current.y >= prev.y && current.y > next.y)

    if (isXExtreme || isYExtreme) {
      const cornerScore = cornerScoreAtOffset(item, samples[index].offset, length)
      pushFeatureCandidate(
        candidates,
        samples[index].offset,
        Math.min(2.4, 0.95 + cornerScore),
        length,
        samples[index].point
      )
    }
  }

  return candidates
}

function selectFeatureOffsets(candidates, length, count) {
  const selected = []
  const minimumGap = Math.max(0.5, length / (count * 1.55))
  const maxFeatures = Math.min(Math.max(8, Math.round(count * 0.38)), count - 3)

  for (const candidate of [...candidates].sort((a, b) => b.score - a.score)) {
    const nearIndex = selected.findIndex((feature) => offsetDistance(feature.offset, candidate.offset, length) < minimumGap)

    if (nearIndex >= 0) {
      if (candidate.score > selected[nearIndex].score) selected[nearIndex] = candidate
      continue
    }

    selected.push(candidate)
    if (selected.length >= maxFeatures) break
  }

  return selected
}

function featurePreservingOffsets(item, length, count) {
  const featureOffsets = selectFeatureOffsets([
    ...segmentFeatureCandidates(item, length),
    ...extremaFeatureCandidates(item, length, count)
  ], length, count)
  const offsets = featureOffsets.map((feature) => feature.offset)

  while (offsets.length < count) {
    if (!offsets.length) {
      offsets.push(0)
      continue
    }

    offsets.sort((a, b) => a - b)

    let largestGap = -1
    let insertAfter = 0

    for (let index = 0; index < offsets.length; index += 1) {
      const start = offsets[index]
      const end = index === offsets.length - 1 ? offsets[0] + length : offsets[index + 1]
      const gap = end - start

      if (gap > largestGap) {
        largestGap = gap
        insertAfter = index
      }
    }

    offsets.push(wrapOffset(offsets[insertAfter] + largestGap / 2, length))
  }

  return {
    offsets: offsets.sort((a, b) => a - b),
    features: featureOffsets
  }
}

function sampleRing(pathData, count) {
  const scope = new paper.PaperScope()
  scope.setup(new scope.Size(canvasSize, canvasSize))

  try {
    const item = paperItemFromPath(scope, pathData)
    const length = Math.max(item.length || 0, 1)
    const sampled = featurePreservingOffsets(item, length, count)
    const points = sampled.offsets.map((offset) => {
      const exactFeature = sampled.features.find((feature) => offsetDistance(feature.offset, offset, length) < 0.001)
      const point = exactFeature?.point ?? pointAtOffset(item, offset, length)
      return { x: point.x, y: point.y }
    })
    const features = featureScores(points).map((score, index) => {
      const boost = sampled.features.find((feature) => (
        offsetDistance(feature.offset, sampled.offsets[index], length) < Math.max(0.5, length / (count * 2))
      ))

      return Math.max(score, boost?.score ?? 0)
    })

    return { points, features }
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
  const useFeatures = config.useFeatures ?? true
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
        useFeatures ? fromRing.features : undefined,
        useFeatures ? rotatedFeatures : undefined,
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

function signedPolygonArea(points) {
  if (points.length < 3) return 0

  let area = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    area += current.x * next.y - next.x * current.y
  }

  return area / 2
}

function rotatePoints(points, offset) {
  return points.map((_, index) => points[(index + offset) % points.length])
}

function reverseRing(ring) {
  return {
    ...ring,
    points: [...ring.points].reverse(),
    features: [...ring.features].reverse()
  }
}

function alignRingWinding(fromRing, toRing) {
  const fromArea = signedPolygonArea(fromRing.points)
  const toArea = signedPolygonArea(toRing.points)

  if (!fromArea || !toArea || Math.sign(fromArea) === Math.sign(toArea)) return toRing
  return reverseRing(toRing)
}

function normalizeAngle(angle) {
  const circle = Math.PI * 2
  return ((angle % circle) + circle) % circle
}

function circularAngleDistance(a, b) {
  const direct = Math.abs(normalizeAngle(a) - normalizeAngle(b))
  return Math.min(direct, Math.PI * 2 - direct)
}

function pointCenter(points) {
  const xs = points.map((point) => point.x)
  const ys = points.map((point) => point.y)

  return {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2
  }
}

function radializeRing(ring) {
  const center = pointCenter(ring.points)
  const polarPoints = ring.points.map((point) => ({
    point,
    angle: normalizeAngle(Math.atan2(point.y - center.y, point.x - center.x)),
    radius: Math.hypot(point.x - center.x, point.y - center.y)
  }))
  const points = Array.from({ length: ring.points.length }, (_, index) => {
    const angle = (Math.PI * 2 * index) / ring.points.length
    const nearest = polarPoints.reduce((best, candidate) => {
      const distance = circularAngleDistance(candidate.angle, angle)
      if (distance < best.distance) return { ...candidate, distance }
      if (distance === best.distance && candidate.radius > best.radius) return { ...candidate, distance }
      return best
    }, { point: center, radius: 0, distance: Number.POSITIVE_INFINITY })

    return {
      x: center.x + Math.cos(angle) * nearest.radius,
      y: center.y + Math.sin(angle) * nearest.radius
    }
  })

  return {
    ...ring,
    points,
    features: featureScores(points)
  }
}

function orientation(a, b, c) {
  const value = (b.y - a.y) * (c.x - b.x) - (b.x - a.x) * (c.y - b.y)
  if (Math.abs(value) < 1e-6) return 0
  return value > 0 ? 1 : 2
}

function onSegment(a, b, c) {
  return (
    b.x <= Math.max(a.x, c.x) + 1e-6 &&
    b.x + 1e-6 >= Math.min(a.x, c.x) &&
    b.y <= Math.max(a.y, c.y) + 1e-6 &&
    b.y + 1e-6 >= Math.min(a.y, c.y)
  )
}

function segmentsIntersect(a, b, c, d) {
  if (
    Math.max(a.x, b.x) + 1e-6 < Math.min(c.x, d.x) ||
    Math.max(c.x, d.x) + 1e-6 < Math.min(a.x, b.x) ||
    Math.max(a.y, b.y) + 1e-6 < Math.min(c.y, d.y) ||
    Math.max(c.y, d.y) + 1e-6 < Math.min(a.y, b.y)
  ) {
    return false
  }

  const o1 = orientation(a, b, c)
  const o2 = orientation(a, b, d)
  const o3 = orientation(c, d, a)
  const o4 = orientation(c, d, b)

  if (o1 !== o2 && o3 !== o4) return true
  if (o1 === 0 && onSegment(a, c, b)) return true
  if (o2 === 0 && onSegment(a, d, b)) return true
  if (o3 === 0 && onSegment(c, a, d)) return true
  if (o4 === 0 && onSegment(c, b, d)) return true
  return false
}

function nearlySamePoint(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y) < 1e-4
}

function selfIntersectionCount(points) {
  let count = 0

  for (let aIndex = 0; aIndex < points.length; aIndex += 1) {
    const aStart = points[aIndex]
    const aEnd = points[(aIndex + 1) % points.length]

    for (let bIndex = aIndex + 1; bIndex < points.length; bIndex += 1) {
      const adjacent = (
        bIndex === aIndex ||
        bIndex === (aIndex + 1) % points.length ||
        aIndex === (bIndex + 1) % points.length
      )
      if (adjacent) continue

      const bStart = points[bIndex]
      const bEnd = points[(bIndex + 1) % points.length]
      if (
        nearlySamePoint(aStart, bStart) ||
        nearlySamePoint(aStart, bEnd) ||
        nearlySamePoint(aEnd, bStart) ||
        nearlySamePoint(aEnd, bEnd)
      ) continue
      if (segmentsIntersect(aStart, aEnd, bStart, bEnd)) count += 1
    }
  }

  return count
}

function untanglePolygon(points, maxPasses = 24) {
  const result = points.map((point) => ({ ...point }))

  for (let pass = 0; pass < maxPasses; pass += 1) {
    let changed = false

    for (let aIndex = 0; aIndex < result.length && !changed; aIndex += 1) {
      const aStart = result[aIndex]
      const aEnd = result[(aIndex + 1) % result.length]

      for (let bIndex = aIndex + 2; bIndex < result.length; bIndex += 1) {
        if (aIndex === 0 && bIndex === result.length - 1) continue

        const bStart = result[bIndex]
        const bEnd = result[(bIndex + 1) % result.length]
        if (
          nearlySamePoint(aStart, bStart) ||
          nearlySamePoint(aStart, bEnd) ||
          nearlySamePoint(aEnd, bStart) ||
          nearlySamePoint(aEnd, bEnd)
        ) continue

        if (segmentsIntersect(aStart, aEnd, bStart, bEnd)) {
          const reversed = result.slice(aIndex + 1, bIndex + 1).reverse()
          result.splice(aIndex + 1, bIndex - aIndex, ...reversed)
          changed = true
          break
        }
      }
    }

    if (!changed) break
  }

  return result
}

function interpolatePoints(fromPoints, toPoints, amount) {
  return fromPoints.map((point, index) => {
    const target = toPoints[index]
    return {
      x: point.x + (target.x - point.x) * amount,
      y: point.y + (target.y - point.y) * amount
    }
  })
}

function normalizeAlignment(alignment, fromRing, label) {
  const fromPoints = alignment.fromPoints ?? fromRing.points
  const points = alignment.points
  const length = Math.min(fromPoints.length, points.length)

  return {
    ...alignment,
    label,
    fromPoints: fromPoints.slice(0, length),
    points: points.slice(0, length),
    cost: alignment.cost ?? 0
  }
}

function candidateAlignments(fromRing, toRing) {
  const candidates = [
    normalizeAlignment(alignRings(fromRing, toRing), fromRing, 'arc'),
    normalizeAlignment(alignRingsByExtrema(fromRing, toRing), fromRing, 'extrema'),
    normalizeAlignment(alignRingsByProcrustes(fromRing, toRing), fromRing, 'procrustes'),
    normalizeAlignment(alignRingsByHybrid(fromRing, toRing), fromRing, 'hybrid'),
    normalizeAlignment(alignRingsByWindingSafe(fromRing, toRing), fromRing, 'winding-safe'),
    normalizeAlignment(alignRingsByDtw(fromRing, toRing, {
      normalizeDistance: true,
      useFeatures: true,
      distanceWeight: 7200,
      featureWeight: 1800,
      warpPenalty: 900,
      offsetStep: 2
    }), fromRing, 'dtw-fit')
  ]
  const seen = new Set()

  return candidates.filter((candidate) => {
    const first = candidate.points[0] ?? { x: 0, y: 0 }
    const key = `${candidate.label}:${candidate.points.length}:${Math.round(first.x)}:${Math.round(first.y)}`
    if (seen.has(key)) return false
    seen.add(key)
    return candidate.points.length >= 3
  })
}

function foldPenaltyForAlignment(alignment) {
  const fromArea = signedPolygonArea(alignment.fromPoints)
  const toArea = signedPolygonArea(alignment.points)
  const fromSign = Math.sign(fromArea)
  const toSign = Math.sign(toArea)
  const minEndpointArea = Math.max(1, Math.min(Math.abs(fromArea), Math.abs(toArea)))
  let penalty = 0
  let maxIntersections = 0
  let minAreaRatio = 1

  if (fromSign && toSign && fromSign !== toSign) penalty += 900000000

  for (const amount of [0.1, 0.125, 0.2, 0.25, 0.3, 0.375, 0.4, 0.5, 0.6, 0.625, 0.7, 0.75, 0.8, 0.875, 0.9]) {
    const rawPoints = interpolatePoints(alignment.fromPoints, alignment.points, amount)
    const rawIntersections = selfIntersectionCount(rawPoints)
    const points = rawIntersections ? untanglePolygon(rawPoints) : rawPoints
    const areaRatio = Math.abs(signedPolygonArea(points)) / minEndpointArea
    const intersections = selfIntersectionCount(points)
    minAreaRatio = Math.min(minAreaRatio, areaRatio)
    maxIntersections = Math.max(maxIntersections, intersections)

    if (rawIntersections) penalty += rawIntersections * 180000000
    if (intersections) penalty += intersections * 360000000
    if (areaRatio < 0.16) penalty += (0.16 - areaRatio) * 120000000
  }

  return { penalty, maxIntersections, minAreaRatio }
}

function foldSafetyStats(fromPoints, toPoints) {
  const checkpoints = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]
  let intersections = 0
  let minimumArea = Number.POSITIVE_INFINITY

  for (const amount of checkpoints) {
    const points = interpolatePoints(fromPoints, toPoints, amount)
    intersections += selfIntersectionCount(points)
    minimumArea = Math.min(minimumArea, Math.abs(signedPolygonArea(points)))
  }

  return { intersections, minimumArea }
}

function foldSafeTravelLength(fromPoints, toPoints) {
  return fromPoints.reduce((sum, point, index) => {
    const target = toPoints[index]
    return sum + Math.hypot(point.x - target.x, point.y - target.y)
  }, 0)
}

function pointSpread(points) {
  const xs = points.map((point) => point.x)
  const ys = points.map((point) => point.y)

  return Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) || 1
}

function foldSafeTravelStats(fromPoints, toPoints) {
  const distances = fromPoints.map((point, index) => {
    const target = toPoints[index]
    return Math.hypot(point.x - target.x, point.y - target.y)
  })
  const total = distances.reduce((sum, distance) => sum + distance, 0)
  const max = Math.max(...distances)
  const mean = total / distances.length
  const variance = distances.reduce((sum, distance) => {
    const delta = distance - mean
    return sum + delta * delta
  }, 0) / distances.length

  return {
    total,
    max,
    deviation: Math.sqrt(variance),
    spread: Math.max(pointSpread(fromPoints), pointSpread(toPoints), 1)
  }
}

function foldSafeCost(fromRing, toPoints, toFeatures) {
  const normalizedFrom = normalizedPoints(fromRing.points)
  const normalizedTo = normalizedPoints(toPoints)
  const stats = foldSafetyStats(fromRing.points, toPoints)
  const travel = foldSafeTravelStats(fromRing.points, toPoints)
  const sourceArea = Math.abs(signedPolygonArea(fromRing.points))
  const targetArea = Math.abs(signedPolygonArea(toPoints))
  const minimumUsefulArea = Math.min(sourceArea, targetArea) * 0.025
  let shapeCost = 0

  for (let index = 0; index < fromRing.points.length; index += 1) {
    const distance = pointDistanceSquared(normalizedFrom[index], normalizedTo[index])
    const featureDelta = fromRing.features[index] - toFeatures[index]
    const tangentDelta = angleDistance(tangentScore(fromRing.points, index), tangentScore(toPoints, index))
    shapeCost += distance * 7200 + featureDelta * featureDelta * 1800 + tangentDelta * 220
  }

  return {
    safe: stats.intersections === 0 && stats.minimumArea > minimumUsefulArea,
    intersections: stats.intersections,
    cost: (
      shapeCost / fromRing.points.length +
      travel.total * 0.16 +
      travel.max * 2.2 +
      travel.deviation * 1.2 +
      Math.max(0, travel.max - travel.spread * 0.72) * 12 +
      stats.intersections * 1_000_000 +
      (stats.minimumArea <= minimumUsefulArea ? 120_000 : 0)
    )
  }
}

function alignRingsByWindingSafe(fromRing, toRing) {
  let best = {
    cost: Number.POSITIVE_INFINITY,
    points: toRing.points,
    fromPoints: fromRing.points
  }
  let bestUnsafe = best

  for (let offset = 0; offset < toRing.points.length; offset += 1) {
    const rotatedPoints = rotatePoints(toRing.points, offset)
    const rotatedFeatures = rotatePoints(toRing.features, offset)
    const candidate = foldSafeCost(fromRing, rotatedPoints, rotatedFeatures)
    const next = {
      offset,
      cost: candidate.cost,
      intersections: candidate.intersections,
      fromPoints: fromRing.points,
      points: rotatedPoints
    }

    if (candidate.safe && candidate.cost < best.cost) best = next

    if (
      !Number.isFinite(bestUnsafe.cost) ||
      candidate.intersections < bestUnsafe.intersections ||
      (candidate.intersections === bestUnsafe.intersections && candidate.cost < bestUnsafe.cost)
    ) {
      bestUnsafe = next
    }
  }

  return Number.isFinite(best.cost) ? best : bestUnsafe
}

function alignRingsByDtwWinding(fromRing, toRing) {
  const winding = alignRingsByWindingSafe(fromRing, toRing)
  const costRing = {
    points: winding.points,
    features: featureScores(winding.points)
  }
  const alignment = dtwAlign(
    normalizedPoints(fromRing.points),
    normalizedPoints(costRing.points),
    fromRing.features,
    costRing.features,
    {
      useFeatures: true,
      normalizeDistance: true,
      distanceWeight: 7200,
      featureWeight: 1800,
      warpPenalty: 2600,
      bandRatio: 0.16
    }
  )
  const fromPoints = alignment.pairs.map(([fromIndex]) => fromRing.points[fromIndex])
  const points = alignment.pairs.map(([, toIndex]) => costRing.points[toIndex])
  const travel = foldSafeTravelStats(fromPoints, points)
  const fold = foldPenaltyForAlignment({
    fromPoints,
    points,
    cost: alignment.cost
  })
  const score = (
    alignment.cost +
    winding.cost * 0.42 +
    travel.max * 3.8 +
    travel.deviation * 1.6 +
    fold.penalty
  )

  if (fold.maxIntersections > 0 || fold.minAreaRatio < 0.16) {
    return {
      ...winding,
      cost: winding.cost + score
    }
  }

  return {
    ...winding,
    cost: score,
    fromPoints,
    points,
    anchors: alignment.pairs.length
  }
}

function fitAlignmentScore(fromRing, alignment, options = {}) {
  const fromPoints = alignment.fromPoints ?? fromRing.points
  const toPoints = alignment.points
  const normalizedFrom = normalizedPoints(fromPoints)
  const normalizedTo = normalizedPoints(toPoints)
  const fromFeatures = featureScores(fromPoints)
  const toFeatures = featureScores(toPoints)
  const travel = foldSafeTravelStats(fromPoints, toPoints)
  const fold = foldPenaltyForAlignment({ fromPoints, points: toPoints, cost: alignment.cost })
  let shapeCost = 0

  for (let index = 0; index < fromPoints.length; index += 1) {
    const targetIndex = Math.min(index, toPoints.length - 1)
    const distance = pointDistanceSquared(normalizedFrom[index], normalizedTo[targetIndex])
    const featureDelta = fromFeatures[index] - toFeatures[targetIndex]
    const tangentDelta = angleDistance(tangentScore(fromPoints, index), tangentScore(toPoints, targetIndex))
    shapeCost += distance * 5200 + featureDelta * featureDelta * 2600 + tangentDelta * 240
  }

  const spread = Math.max(travel.spread, 1)
  const maxTravelPenalty = Math.max(0, travel.max - spread * 0.62) * 18
  const areaPenalty = fold.minAreaRatio < 0.22 ? (0.22 - fold.minAreaRatio) * 350000 : 0

  return {
    score: (
      shapeCost / fromPoints.length +
      (alignment.cost ?? 0) * (options.alignmentWeight ?? 0.32) +
      travel.total * 0.11 +
      travel.max * 2.8 +
      travel.deviation * 1.9 +
      maxTravelPenalty +
      fold.penalty +
      areaPenalty
    ),
    fold,
    travel
  }
}

function alignRingsByFitShape(fromRing, toRing) {
  const candidates = [
    normalizeAlignment(alignRings(fromRing, toRing), fromRing, 'arc'),
    normalizeAlignment(alignRingsByExtrema(fromRing, toRing), fromRing, 'extrema'),
    normalizeAlignment(alignRingsByCurvature(fromRing, toRing), fromRing, 'curvature'),
    normalizeAlignment(alignRingsByProcrustes(fromRing, toRing), fromRing, 'procrustes'),
    normalizeAlignment(alignRingsByHybrid(fromRing, toRing), fromRing, 'hybrid'),
    normalizeAlignment(alignRingsByWindingSafe(fromRing, toRing), fromRing, 'winding-safe')
  ]
  let best = null

  for (const candidate of candidates) {
    const scored = fitAlignmentScore(fromRing, candidate)
    const safe = scored.fold.maxIntersections === 0 && scored.fold.minAreaRatio >= 0.22
    const next = {
      ...candidate,
      cost: scored.score,
      intersections: scored.fold.maxIntersections,
      fitStrategy: candidate.label
    }

    if (!best || (safe && !best.safe) || (safe === best.safe && scored.score < best.cost)) {
      best = { ...next, safe }
    }
  }

  return best
}

function alignRingsByFitDtw(fromRing, toRing) {
  const fitted = alignRingsByFitShape(fromRing, toRing)
  const targetRing = {
    points: fitted.points,
    features: featureScores(fitted.points)
  }
  const alignment = dtwAlign(
    normalizedPoints(fromRing.points),
    normalizedPoints(targetRing.points),
    fromRing.features,
    targetRing.features,
    {
      useFeatures: true,
      normalizeDistance: true,
      distanceWeight: 6800,
      featureWeight: 2400,
      warpPenalty: 3400,
      bandRatio: 0.14
    }
  )
  const refined = normalizeAlignment({
    ...fitted,
    cost: alignment.cost,
    fromPoints: alignment.pairs.map(([fromIndex]) => fromRing.points[fromIndex]),
    points: alignment.pairs.map(([, toIndex]) => targetRing.points[toIndex]),
    anchors: alignment.pairs.length
  }, fromRing, 'fit-dtw')
  const fittedScore = fitAlignmentScore(fromRing, fitted, { alignmentWeight: 0.18 })
  const refinedScore = fitAlignmentScore(fromRing, refined, { alignmentWeight: 0.18 })
  const refinedSafe = refinedScore.fold.maxIntersections === 0 && refinedScore.fold.minAreaRatio >= 0.22
  const refinedTravelAcceptable = refinedScore.travel.max <= fittedScore.travel.max * 1.18 + 8

  if (refinedSafe && refinedTravelAcceptable && refinedScore.score <= fittedScore.score * 1.08) {
    return {
      ...refined,
      cost: refinedScore.score,
      fitStrategy: `dtw-${fitted.fitStrategy ?? 'fit'}`
    }
  }

  return {
    ...fitted,
    cost: fittedScore.score
  }
}

function alignRingsByFoldSafe(fromRing, toRing) {
  const best = alignRingsByWindingSafe(fromRing, toRing)
  if (Number.isFinite(best.cost) && best.intersections === 0) return best

  const radialFrom = radializeRing(fromRing)
  const radialTo = radializeRing(toRing)
  const radialStats = foldSafetyStats(radialFrom.points, radialTo.points)

  return {
    cost: foldSafeTravelLength(radialFrom.points, radialTo.points) * 0.18 + radialStats.intersections * 1_000_000,
    fromPoints: radialFrom.points,
    points: radialTo.points,
    intersections: radialStats.intersections
  }
}

function ringToPath(points) {
  if (!points.length) return ''

  return [
    `M${formatNumber(points[0].x)} ${formatNumber(points[0].y)}`,
    ...points.slice(1).map((point) => `L${formatNumber(point.x)} ${formatNumber(point.y)}`),
    'Z'
  ].join(' ')
}

// Flattens one contour into a dense closed polyline that keeps every on-curve
// node as an exact vertex (curves are subdivided, straight segments are not).
// Every vertex remembers its source curve (seg) and curve time (t), and the
// source curves are returned as cubics for the curve-based output.
function flattenContour(scope, pathData, step) {
  const item = paperItemFromPath(scope, pathData)
  const path = item.children?.length ? item.children[0] : item
  const points = []
  const curves = []

  for (const curve of path.curves ?? []) {
    const seg = curves.length
    const { point1, point2 } = curve

    if (curve.isStraight()) {
      curves.push([
        point1.x, point1.y,
        point1.x + (point2.x - point1.x) / 3, point1.y + (point2.y - point1.y) / 3,
        point1.x + ((point2.x - point1.x) * 2) / 3, point1.y + ((point2.y - point1.y) * 2) / 3,
        point2.x, point2.y
      ])
      points.push({ x: point1.x, y: point1.y, seg, t: 0 })
      continue
    }

    curves.push([
      point1.x, point1.y,
      point1.x + curve.handle1.x, point1.y + curve.handle1.y,
      point2.x + curve.handle2.x, point2.y + curve.handle2.y,
      point2.x, point2.y
    ])
    const pieces = Math.max(3, Math.min(32, Math.ceil(curve.length / step)))
    for (let piece = 0; piece < pieces; piece += 1) {
      const point = curve.getPointAtTime(piece / pieces)
      points.push({ x: point.x, y: point.y, seg, t: piece / pieces })
    }
  }

  return { points, curves }
}

// Flattened contours of a normalized glyph: [{ part, hole, contour }] or null.
function flattenGlyphParts(glyph) {
  const parts = [
    ...glyph.outers.map((part) => ({ part, hole: false })),
    ...glyph.holes.map((part) => ({ part, hole: true }))
  ]
  if (!parts.length) return null

  const scope = new paper.PaperScope()
  scope.setup(new scope.Size(canvasSize, canvasSize))

  try {
    const envelope = partsEnvelope(parts.map(({ part }) => part))
    const size = Math.max(envelope.x2 - envelope.x1, envelope.y2 - envelope.y1, 1e-3)
    return parts.map(({ part, hole }) => ({
      part,
      hole,
      contour: { ...flattenContour(scope, part.d, size / 110), hole }
    }))
  } catch {
    return null
  } finally {
    scope.project.remove()
  }
}

// Centre line + skeleton-relative corner descriptors for a list of flattened
// contours. Returns { analysis, indexOf: Map(part -> contour index), records }.
function skeletonContextForRecords(records) {
  if (!records?.length) return null

  try {
    return {
      records,
      analysis: analyzeGlyph(records.map((record) => record.contour)),
      indexOf: new Map(records.map((record, index) => [record.part, index]))
    }
  } catch {
    return null
  }
}

function skeletonContextForGlyph(glyph) {
  return skeletonContextForRecords(flattenGlyphParts(glyph))
}

// Stand-in part for a contour that only exists as analysed points (an outer
// contour joined to one of its counters).
function partFromPoints(points) {
  const xs = points.map((point) => point.x)
  const ys = points.map((point) => point.y)
  const bounds = { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) }

  return {
    d: ringToPath(points),
    area: Math.abs(signedPolygonArea(points)),
    center: { x: (bounds.x1 + bounds.x2) / 2, y: (bounds.y1 + bounds.y2) / 2 },
    bounds
  }
}

// Decides the structure correspondence of two glyphs from their centre lines
// before any outline points are matched: which counters pair up, which loop
// opens into an open stroke of the other glyph, and where a counter without a
// partner shrinks to. Returns the contexts and part matches to interpolate, or
// null when the glyphs cannot be analysed (the caller then pairs parts by
// their bounding boxes as before).
function planGlyphStructure(from, to, align = null) {
  try {
    let fromContext = skeletonContextForGlyph(from)
    let toContext = skeletonContextForGlyph(to)
    if (!fromContext || !toContext) return null
    alignGlyphs(fromContext.analysis, toContext.analysis, align ?? {})

    const plan = planStructure(fromContext.analysis, toContext.analysis)
    const original = { from: fromContext.records, to: toContext.records }
    const holeMatches = plan.holePairs.map((pair) => ({
      from: original.from[pair.from].part,
      to: original.to[pair.to].part
    }))

    for (const side of ['from', 'to']) {
      const context = side === 'from' ? fromContext : toContext
      let records = [...context.records]
      let changed = false

      for (const op of plan.ops.filter((candidate) => candidate.side === side)) {
        const holeRecord = original[side][op.hole]

        if (op.type === 'open') {
          const outerOriginal = original[side][op.outer]
          // An outer contour that was already joined to another counter is
          // found through the record that replaced it.
          const outerRecord = records.find((record) => record === outerOriginal || record.replaces?.includes(outerOriginal))
          if (outerRecord && records.includes(holeRecord)) {
            const merged = openLoop(outerRecord.contour, holeRecord.contour, op.a, op.b, op.gap)
            const drawn = merged.points.map((point) => ({ x: point.dx ?? point.x, y: point.dy ?? point.y }))
            const replacement = {
              part: partFromPoints(drawn),
              hole: false,
              contour: merged,
              replaces: [outerOriginal, ...(outerRecord.replaces ?? [])]
            }
            records = records.filter((record) => record !== holeRecord).map((record) => (record === outerRecord ? replacement : record))
            changed = true
            op.record = replacement
            continue
          }
          op.type = 'point'
          op.target = op.center
        }

        // A dot for the counter to shrink to, running the same way round as
        // the counter so the two can be matched point for point.
        const around = Array.from({ length: 16 }, (_, index) => ({
          x: op.target.x + Math.cos((index / 16) * Math.PI * 2) * 1.5,
          y: op.target.y + Math.sin((index / 16) * Math.PI * 2) * 1.5
        }))
        const sameWay = Math.sign(signedPolygonArea(around)) === Math.sign(signedPolygonArea(holeRecord.contour.points))
        const ghost = partFromPoints(sameWay ? around : around.reverse())
        holeMatches.push(side === 'from' ? { from: holeRecord.part, to: ghost } : { from: ghost, to: holeRecord.part })
      }

      if (changed) {
        const rebuilt = skeletonContextForRecords(records)
        if (!rebuilt) return null
        if (side === 'from') fromContext = rebuilt
        else toContext = rebuilt
        alignGlyphs(fromContext.analysis, toContext.analysis, align ?? {})
      }
    }

    // The cut of an opened loop lands on the cap of the stroke end it mirrors.
    const forced = []
    for (const op of plan.ops) {
      if (op.type !== 'open' || !op.record) continue
      const own = op.side === 'from' ? fromContext : toContext
      const other = op.side === 'from' ? toContext : fromContext
      const index = own.records.findIndex((record) => record === op.record || record.replaces?.some((old) => op.record.replaces.includes(old)))
      if (index < 0) continue
      for (const pair of loopOpeningAnchors(own.analysis.contours[index], op, other.analysis)) {
        forced.push(op.side === 'from' ? { from: pair.opened, to: pair.other } : { from: pair.other, to: pair.opened })
      }
      delete op.record
    }

    const retracting = markUnmatchedStrokes(fromContext.analysis, toContext.analysis)

    const outersOf = (context) => context.records.filter((record) => !record.hole).map((record) => record.part)
    return {
      retracting,
      context: { from: fromContext, to: toContext, forced },
      outerMatches: matchShapeParts(outersOf(fromContext), outersOf(toContext)),
      holeMatches,
      structure: {
        holePairs: plan.holePairs,
        ops: plan.ops,
        retracting,
        branchPairs: [...matchBranches(fromContext.analysis.skeleton, toContext.analysis.skeleton)]
      }
    }
  } catch {
    return null
  }
}

// Self-intersections that appear during the morph, beyond the ones the two
// end shapes already have (variable fonts often ship self-overlapping contours).
function alignmentFoldCount(fromPoints, toPoints) {
  const baseline = Math.max(selfIntersectionCount(fromPoints), selfIntersectionCount(toPoints))

  return [0.25, 0.5, 0.75].reduce((sum, amount) => (
    sum + Math.max(0, selfIntersectionCount(interpolatePoints(fromPoints, toPoints, amount)) - baseline)
  ), 0)
}

// Start and mid point of every cubic piece: a polygon close enough to the
// curve outline to check it for folds.
function curvePolygon(pieces) {
  return pieces.flatMap((piece) => [
    { x: piece[0], y: piece[1] },
    {
      x: (piece[0] + 3 * piece[2] + 3 * piece[4] + piece[6]) / 8,
      y: (piece[1] + 3 * piece[3] + 3 * piece[5] + piece[7]) / 8
    }
  ])
}

function curveFoldCount(curves) {
  const count = (amount) => selfIntersectionCount(curvePolygon(interpolateCurves(curves, amount)))
  const baseline = Math.max(count(0), count(1))

  return [0.25, 0.5, 0.75].reduce((sum, amount) => sum + Math.max(0, count(amount) - baseline), 0)
}

// Skeleton-relative corner matching. Returns null when either contour has no
// usable centre line / anchors so the caller can fall back to another mapper.
function alignBySkeletonCorners(from, to, context, curves = false, turnOnly = false) {
  try {
    const fromContext = context?.from?.indexOf.has(from) ? context.from : skeletonContextForGlyph({ outers: [from], holes: [] })
    const toContext = context?.to?.indexOf.has(to) ? context.to : skeletonContextForGlyph({ outers: [to], holes: [] })
    if (!fromContext || !toContext) return null

    const fromIndex = fromContext.indexOf.get(from)
    const toIndex = toContext.indexOf.get(to)
    let best = null

    // If the anchored mapping folds on the way, drop the weakest anchors.
    for (let drop = 0; drop <= 3 && !turnOnly; drop += 1) {
      const aligned = alignContours(fromContext.analysis, fromIndex, toContext.analysis, toIndex, {
        count: pointCount,
        drop,
        curves,
        forced: context?.forced ?? []
      })
      if (!aligned) break
      const points = [...aligned.fromPoints, ...aligned.points]
      if (points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) break

      const folds = alignmentFoldCount(aligned.fromPoints, aligned.points)
      // Blending control points must not fold where the point mapping does
      // not; such a contour keeps the polyline output.
      if (aligned.curves && curveFoldCount(aligned.curves) > folds) aligned.curves = null
      if (!best || folds < best.folds) best = { ...aligned, folds }
      if (!folds || aligned.anchors <= 1) break
    }

    // The plain best-turn mapping: no anchors, but both end shapes exact.
    if (turnOnly) {
      const turned = alignContours(fromContext.analysis, fromIndex, toContext.analysis, toIndex, {
        count: pointCount,
        curves,
        rotation: true
      })
      if (turned && [...turned.fromPoints, ...turned.points].every((point) => Number.isFinite(point.x) && Number.isFinite(point.y))) {
        const folds = alignmentFoldCount(turned.fromPoints, turned.points)
        if (turned.curves && curveFoldCount(turned.curves) > folds) turned.curves = null
        if (!best || folds < best.folds) best = { ...turned, folds }
      }
    }

    return best
  } catch {
    return null
  }
}

function buildPointInterpolator(from, to, requestedMapping, context = null) {
  const pointMapping = requestedMapping

  if (isSkeletonMapping(pointMapping)) {
    const curved = pointMapping === 'skeleton-curves'
    let aligned = alignBySkeletonCorners(from, to, context, curved)
    const fallback = aligned?.folds === 0
      ? null
      : buildPointInterpolator(from, to, 'dtw-winding')

    // Where the resampled-polygon fallback would take over (no anchors, or
    // anchors that fold more than it does), prefer the best-turn mapping: it
    // keeps both end shapes exact, so nothing snaps at 0% or 100%.
    if (fallback && (!aligned || aligned.folds > (fallback.folds ?? 0))) {
      const turned = alignBySkeletonCorners(from, to, context, curved, true)
      if (turned && turned.folds <= (fallback.folds ?? 0)) aligned = turned
    }

    if (aligned && (!fallback || aligned.folds <= (fallback.folds ?? 0))) {
      return {
        cost: aligned.cost / aligned.fromPoints.length,
        anchors: aligned.anchors,
        folds: aligned.folds,
        skeleton: true,
        debug: aligned,
        curves: Boolean(curved && aligned.curves),
        interpolate: curved && aligned.curves
          ? (amount) => curvesToPath(interpolateCurves(aligned.curves, amount))
          : (amount) => ringToPath(interpolatePoints(aligned.fromPoints, aligned.points, amount))
      }
    }

    return { ...fallback, skeleton: false }
  }

  if (pointMapping === 'flubber') {
    return {
      cost: null,
      anchors: null,
      interpolate: interpolate(from.d, to.d, { maxSegmentLength: 10 })
    }
  }

  const fromRing = sampleRing(from.d, pointCount)
  const toRing = alignRingWinding(fromRing, sampleRing(to.d, pointCount))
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
      case 'dtw-winding':
        return alignRingsByDtwWinding(fromRing, toRing)
      case 'fit-shape':
        return alignRingsByFitShape(fromRing, toRing)
      case 'fit-dtw':
        return alignRingsByFitDtw(fromRing, toRing)
      case 'winding-safe':
        return alignRingsByWindingSafe(fromRing, toRing)
      case 'fold-safe':
        return alignRingsByFoldSafe(fromRing, toRing)
      case 'hybrid':
        return alignRingsByHybrid(fromRing, toRing)
      case 'arc':
      default:
        return alignRings(fromRing, toRing)
    }
  })()
  const fromPoints = aligned.fromPoints ?? fromRing.points
  const repairFolds = pointMapping === 'fold-safe' ||
    pointMapping === 'winding-safe' ||
    pointMapping === 'dtw-winding' ||
    pointMapping === 'fit-shape' ||
    pointMapping === 'fit-dtw'

  return {
    cost: aligned.cost / fromPoints.length,
    anchors: aligned.anchors ?? null,
    folds: requestedMapping === 'dtw-winding' ? alignmentFoldCount(fromPoints, aligned.points) : null,
    interpolate: (amount) => {
      const points = fromPoints.map((point, index) => {
        const target = aligned.points[index]
        return {
          x: point.x + (target.x - point.x) * amount,
          y: point.y + (target.y - point.y) * amount
        }
      })

      return ringToPath(repairFolds && selfIntersectionCount(points) ? untanglePolygon(points) : points)
    }
  }
}

function buildCompoundGlyphInterpolator(from, to, pointMapping, options = {}) {
  const structured = isSkeletonMapping(pointMapping) ? planGlyphStructure(from, to, options.align) : null
  const outerMatches = structured?.outerMatches ?? matchShapeParts(from.outers, to.outers)
  const holeMatches = structured?.holeMatches ?? matchShapeParts(from.holes, to.holes)
  const context = structured?.context ?? (isSkeletonMapping(pointMapping)
    ? { from: skeletonContextForGlyph(from), to: skeletonContextForGlyph(to) }
    : null)
  const outerInterpolators = outerMatches.map((match) => buildPointInterpolator(match.from, match.to, pointMapping, context))
  const holeInterpolators = holeMatches.map((match) => buildPointInterpolator(match.from, match.to, pointMapping, context))
  const costs = [...outerInterpolators, ...holeInterpolators]
    .map((interpolator) => interpolator.cost)
    .filter((cost) => typeof cost === 'number')
  const anchors = [...outerInterpolators, ...holeInterpolators]
    .map((interpolator) => interpolator.anchors)
    .filter((count) => typeof count === 'number')

  return {
    debug: context
      ? {
          from: context.from?.analysis ?? null,
          to: context.to?.analysis ?? null,
          structure: structured?.structure ?? null,
          alignment: context.to?.analysis?.alignment ?? null,
          parts: [...outerInterpolators, ...holeInterpolators].map((interpolator) => interpolator.debug ?? null)
        }
      : null,
    interpolate: (amount) => {
      const t = amount / 100
      // A loop that was cut open is drawn as one outline with a zero-width
      // seam at its own end of the morph; show the uncut glyph there instead.
      const opened = structured?.structure.ops ?? []
      if (t <= 0 && opened.some((op) => op.type === 'open' && op.side === 'from')) {
        return { fills: from.outers.map((part) => part.d), holes: from.holes.map((part) => part.d) }
      }
      if (t >= 1 && opened.some((op) => op.type === 'open' && op.side === 'to')) {
        return { fills: to.outers.map((part) => part.d), holes: to.holes.map((part) => part.d) }
      }
      return {
        fills: outerInterpolators.map((interpolator) => interpolator.interpolate(t)),
        holes: holeInterpolators.map((interpolator) => interpolator.interpolate(t))
      }
    },
    diagnostics: {
      mapper: pointMapping,
      skeletonPartCount: context
        ? [...outerInterpolators, ...holeInterpolators].filter((interpolator) => interpolator.skeleton).length
        : null,
      curvePartCount: pointMapping === 'skeleton-curves'
        ? [...outerInterpolators, ...holeInterpolators].filter((interpolator) => interpolator.curves).length
        : null,
      partCount: outerInterpolators.length + holeInterpolators.length,
      pointCount: pointMapping === 'flubber' ? null : pointCount,
      anchorCount: anchors.length ? Math.round(anchors.reduce((sum, count) => sum + count, 0) / anchors.length) : null,
      averageCost: costs.length ? costs.reduce((sum, cost) => sum + cost, 0) / costs.length : null
    }
  }
}

// options.align = { xOffset, yOffset, xScale, yScale } (skeleton mappers only):
// fit that part of the placement of each glyph of `to` over its partner in
// `from` on their centre lines before anything is matched.
export function buildTextInterpolator(from, to, morphMode = 'union', pointMapping = 'flubber', options = {}) {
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
      pointMapping,
      options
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
    debug: isSkeletonMapping(pointMapping) ? interpolators.map((interpolator) => interpolator.debug) : null,
    diagnostics: {
      mapper: pointMapping,
      skeletonPartCount: isSkeletonMapping(pointMapping)
        ? interpolators.reduce((sum, interpolator) => sum + (interpolator.diagnostics.skeletonPartCount ?? 0), 0)
        : null,
      curvePartCount: pointMapping === 'skeleton-curves'
        ? interpolators.reduce((sum, interpolator) => sum + (interpolator.diagnostics.curvePartCount ?? 0), 0)
        : null,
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
