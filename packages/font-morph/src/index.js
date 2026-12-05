import opentype from 'opentype.js'
import paper from 'paper'
import { axisValue, buildVariableFont } from './variable-font.js'
import { mergeGridStructure } from './grid-structure.js'
import { blendSkeletonMasters, skeletonMasters } from './grid-skeleton.js'
import {
  alignContours,
  alignGlyphs,
  analyzeGlyph,
  curvesToPath,
  interpolateCurves,
  loopOpeningAnchors,
  markUnmatchedStrokes,
  matchBranches,
  mergeCurveAlignments,
  openLoop,
  planStructure
} from './skeleton-corners.js'
import { decomposeStrokes, matchStrokes, strokeAnchors } from './stroke-match.js'
import { blendGlyphMasters, blendTextMasters, canvasSize, morphFrameHasPaths, morphFramePaths, morphFrameToSvg, triangleWeights } from './blend.js'
import { planContourJoins } from './contour-join.js'
import { compatibleGroups, compatibleMasters, compatibleShapePairs } from './direct-match.js'


export const glyphBox = 790
export const pointCount = 96
// The engine has one mapper. The list is kept so callers can show its name.
export const pointMappingOptions = [
  { value: 'skeleton-curves', label: 'Skeleton curves' }
]

import { fontVariationAxes } from './instance-font.js'

export { canInstanceFont, fontVariationAxes, instanceFont } from './instance-font.js'
export { axisValue } from './variable-font.js'
export * from './font-styles.js'
export { blendSkeletonMasters }
export { blendGlyphMasters, blendTextMasters, canvasSize, morphFrameHasPaths, morphFramePaths, morphFrameToSvg, triangleWeights }

export function parseFont(buffer) {
  const font = opentype.parse(buffer)
  // Kept for instanceFont, which reads the variation tables itself.
  Object.defineProperty(font, 'sourceBuffer', { value: buffer, enumerable: false })
  return font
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
    const normalized = normalizeGlyph(glyph.d)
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

  const compound = new paper.CompoundPath(item.pathData)
  return compound.children?.length ? [...compound.children] : [compound]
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
  const isHole = new Map()

  // Largest first, so a contour's container is classified before it. Winding
  // against the container's: opposite to an outer's is a hole, opposite to a
  // hole's is an island (an outer inside a counter, as in the letters of
  // negative-space fonts such as Zilla Slab Highlight); the same winding as
  // its container is a piece of the same kind (overlapping contours).
  for (const contour of [...contours].sort((a, b) => b.absArea - a.absArea)) {
    const containers = contours.filter((other) => (
      other.index !== contour.index &&
      other.absArea > contour.absArea &&
      other.path.contains(contour.center)
    ))
    const parent = containers.sort((a, b) => a.absArea - b.absArea)[0]
    const parentHole = parent ? isHole.get(parent.index) : false
    const hole = parent && contour.clockwise !== parent.clockwise ? !parentHole : Boolean(parentHole)
    isHole.set(contour.index, hole)
  }
  for (const contour of contours) (isHole.get(contour.index) ? holes : outers).push(contour.path)

  return { outers, holes }
}

// Whether two items fill the same area (non-zero rule), sampled on a grid over
// the first one's bounds; allows for samples that land on an edge.
function sameCoverage(original, result, scope, cells = 40) {
  const bounds = original.bounds
  if (!(bounds.width > 0 && bounds.height > 0)) return true
  let differ = 0
  let filled = 0
  for (let row = 0; row < cells; row += 1) {
    for (let column = 0; column < cells; column += 1) {
      const point = new scope.Point(
        bounds.left + ((column + 0.5 + 0.0137) / cells) * bounds.width,
        bounds.top + ((row + 0.5 + 0.0071) / cells) * bounds.height
      )
      const inside = original.contains(point)
      if (inside) filled += 1
      if (inside !== result.contains(point)) differ += 1
    }
  }
  return differ <= Math.max(2, filled * 0.01)
}

function normalizeGlyph(pathData) {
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

    {
      // Resolve the whole glyph at once under the non-zero rule: contours that
      // overlap themselves or each other (a bar drawn across a bowl, a stem
      // drawn into a counter, one inner contour describing both counters of a
      // "B") become clean outlines with every counter as its own hole.
      let united = null
      try {
        const resolved = compound.clone({ insert: false }).unite(null, { insert: false })
        // paper.js can drop whole contours when overlapping contours share
        // edges exactly (Markazi Text's "k" loses its stem). Such a result
        // no longer covers what the glyph fills; then unite one by one.
        if (rawOuters.length > 1 && !sameCoverage(compound, resolved, scope)) throw new Error('lossy union')
        // paper.js can leave zero-area scraps (one- or two-segment paths)
        // beside the real outline (Bellefair's "x"); they are not contours.
        const pieces = childrenFromItem(resolved).filter((piece) => piece.segments.length >= 3 && Math.abs(piece.area) > 1e-6)
        const classified = classifyParts(pieces)
        const inkArea = classified.outers.reduce((sum, outer) => sum + Math.abs(outer.area), 0)
        if (classified.outers.length) {
          united = {
            outers: classified.outers.filter((outer, index, all) => Math.abs(outer.area) > inkArea * 0.0005 || all.length === 1),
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
    ghost: true,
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

function paperItemFromPath(scope, pathData) {
  const compound = new scope.CompoundPath(pathData)
  if (compound.children.length === 1) return compound.children[0].clone({ insert: false })
  return compound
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
  const total = points.length
  // The box of every edge. Edges whose boxes are apart cannot cross (the same
  // test segmentsIntersect starts with), which settles nearly every pair.
  const minX = new Float64Array(total)
  const maxX = new Float64Array(total)
  const minY = new Float64Array(total)
  const maxY = new Float64Array(total)
  for (let index = 0; index < total; index += 1) {
    const start = points[index]
    const end = points[(index + 1) % total]
    minX[index] = Math.min(start.x, end.x)
    maxX[index] = Math.max(start.x, end.x)
    minY[index] = Math.min(start.y, end.y)
    maxY[index] = Math.max(start.y, end.y)
  }
  let count = 0

  for (let aIndex = 0; aIndex < total; aIndex += 1) {
    const aMinX = minX[aIndex]
    const aMaxX = maxX[aIndex] + 1e-6
    const aMinY = minY[aIndex]
    const aMaxY = maxY[aIndex] + 1e-6

    for (let bIndex = aIndex + 1; bIndex < total; bIndex += 1) {
      if (aMaxX < minX[bIndex] || maxX[bIndex] + 1e-6 < aMinX || aMaxY < minY[bIndex] || maxY[bIndex] + 1e-6 < aMinY) continue
      const adjacent = (
        bIndex === (aIndex + 1) % total ||
        aIndex === (bIndex + 1) % total
      )
      if (adjacent) continue

      const aStart = points[aIndex]
      const aEnd = points[(aIndex + 1) % total]
      const bStart = points[bIndex]
      const bEnd = points[(bIndex + 1) % total]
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

function interpolatePoints(fromPoints, toPoints, amount) {
  return fromPoints.map((point, index) => {
    const target = toPoints[index]
    return {
      x: point.x + (target.x - point.x) * amount,
      y: point.y + (target.y - point.y) * amount
    }
  })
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
    // A curve of no length (the union of overlapping contours leaves one
    // where two outlines meet at a vertex of both) is left out: its vertex
    // would stand for the next curve's, which is the same point, and
    // everything along that next curve would be read off the empty one (a
    // whole stem side drawn as one point, the foot serif under it a wedge).
    if (!(curve.length > 1e-9)) continue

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
function skeletonContextForRecords(records, overrides = {}) {
  if (!records?.length) return null

  try {
    return {
      records,
      analysis: analyzeGlyph(records.map((record) => record.contour), overrides),
      indexOf: new Map(records.map((record, index) => [record.part, index]))
    }
  } catch {
    return null
  }
}

// The analysis of a glyph does not depend on what it is paired with, but the
// pairing writes into it (the frame it is compared in, retracting corners,
// stroke anchors). So a fresh analysis of a normalized glyph is kept aside and
// each pairing works on a copy of it. Copying costs a share of analysing, so
// the copy is only taken the second time a glyph is asked for: a glyph that is
// paired once is analysed once as before, the reference of three pairings (or
// a glyph whose partner font changes) is analysed twice and copied from then on.
const pristineContexts = new WeakMap()

function skeletonContextForGlyph(glyph, remember = true) {
  if (!remember || typeof structuredClone !== 'function') return skeletonContextForRecords(flattenGlyphParts(glyph))
  const known = pristineContexts.get(glyph)
  if (known === null) return null
  if (known && known !== 'seen') {
    analysisCacheStats.hits += 1
    // One copy of the contours and the analysis together: they share points.
    const copy = structuredClone(known.data)
    const records = known.parts.map((entry, index) => ({ part: entry.part, hole: entry.hole, contour: copy.contours[index] }))
    return { records, analysis: copy.analysis, indexOf: new Map(records.map((record, index) => [record.part, index])) }
  }
  analysisCacheStats.misses += 1
  const context = skeletonContextForRecords(flattenGlyphParts(glyph))
  if (!context) {
    pristineContexts.set(glyph, null)
    return null
  }
  if (known !== 'seen') {
    pristineContexts.set(glyph, 'seen')
    return context
  }
  try {
    pristineContexts.set(glyph, {
      parts: context.records.map((record) => ({ part: record.part, hole: record.hole })),
      data: structuredClone({ contours: context.records.map((record) => record.contour), analysis: context.analysis })
    })
  } catch {
    // Not copyable: analysed afresh every time, as before.
    pristineContexts.set(glyph, undefined)
  }
  return context
}

// How often an analysis was reused (tests and profiling).
export const analysisCacheStats = { hits: 0, misses: 0 }

// Normalized glyphs by their path data, most recently used last. The glyph
// object is what the analysis above is remembered for, so the same outline
// (the same character of the same font, at the same size) is resolved and
// analysed once however many font sets it takes part in.
const normalizedGlyphs = new Map()
let normalizedGlyphLimit = 1200

function normalizedGlyph(pathData) {
  let glyph = normalizedGlyphs.get(pathData)
  if (glyph) {
    normalizedGlyphs.delete(pathData)
    normalizedGlyphs.set(pathData, glyph)
    return glyph
  }
  glyph = normalizeGlyph(pathData)
  normalizedGlyphs.set(pathData, glyph)
  if (normalizedGlyphs.size > normalizedGlyphLimit) normalizedGlyphs.delete(normalizedGlyphs.keys().next().value)
  return glyph
}

// Forgets the remembered glyphs and analyses, or sets how many are kept.
export function clearGlyphCache({ limit } = {}) {
  normalizedGlyphs.clear()
  if (Number.isInteger(limit) && limit >= 0) normalizedGlyphLimit = limit
  analysisCacheStats.hits = 0
  analysisCacheStats.misses = 0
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

// Per-stroke pairing of two analysed glyphs (stroke-match.js): stores the
// outline anchors it yields on the first glyph for alignContours, keeps the
// corners of retracting tails out of the corner matching, and returns what
// the overlays draw. Never throws; returns null when there is nothing to add.
function pairStrokes(fromGlyph, toGlyph, holePairs, contourPairs, cuts = {}, withParts = true) {
  try {
    const match = matchStrokes(fromGlyph, toGlyph, holePairs, cuts)
    if (!match) return null
    const { anchors, stretches } = strokeAnchors(fromGlyph, toGlyph, match, contourPairs)
    fromGlyph.strokeAnchors = anchors
    for (const [glyph, list] of [[fromGlyph, stretches.from], [toGlyph, stretches.to]]) {
      for (const stretch of list) {
        const contour = glyph.contours[stretch.contour]
        const length = ((stretch.end - stretch.start) % contour.total + contour.total) % contour.total
        const inside = (arc) => {
          const offset = ((arc - stretch.start) % contour.total + contour.total) % contour.total
          return offset > 1e-6 && offset < length - 1e-6
        }
        for (const feature of contour.features) if (inside(feature.arc)) feature.retracts = true
        // A tail laid onto the other outline is no longer collapsed as a detour.
        contour.detours = (contour.detours ?? []).filter((detour) => !inside(detour.start) && !inside(detour.end) &&
          !inside((detour.start + ((detour.end - detour.start + contour.total) % contour.total) / 2) % contour.total))
      }
    }
    const partsFor = (glyph, lists, column) => (decomposeStrokes(glyph) ?? []).flatMap((entry) => entry.parts.map((part) => ({
      kind: part.kind,
      side: part.side,
      branch: part.branch,
      points: Array.from({ length: part.count }, (_, index) => entry.samples[(part.first + index) % entry.samples.length].point)
    })))
    const runsFor = (coverage) => coverage.flatMap(({ list, runs }) => runs.map((run) => ({
      branch: list.branch.id,
      otherBranch: run.otherBranch,
      points: list.samples.slice(run.first, run.last + 1).map((sample) => sample.point)
    })))
    const tailsFor = (tails) => tails.map((tail) => ({
      branch: tail.branch.id,
      points: tail.list.samples.slice(Math.min(tail.root, tail.tip), Math.max(tail.root, tail.tip) + 1).map((sample) => sample.point)
    }))
    return {
      anchors: anchors.length,
      // Only the overlays draw the parts; a build without them skips the work.
      parts: withParts ? { from: partsFor(fromGlyph), to: partsFor(toGlyph) } : { from: [], to: [] },
      runs: { from: runsFor(match.from), to: runsFor(match.to) },
      tails: { from: tailsFor(match.tails.from), to: tailsFor(match.tails.to) },
      anchorPoints: anchors.map((anchor) => ({
        kind: anchor.kind,
        from: pointOnContour(fromGlyph.contours[anchor.fromContour], anchor.fromArc),
        to: pointOnContour(toGlyph.contours[anchor.toContour], anchor.toArc)
      }))
    }
  } catch {
    fromGlyph.strokeAnchors = null
    return null
  }
}

function pointOnContour(contour, arc) {
  if (!contour) return null
  const count = contour.points.length
  const total = contour.total
  let s = ((arc % total) + total) % total
  let index = 0
  while (index < count - 1 && contour.cum[index + 1] < s) index += 1
  const a = contour.points[index]
  const b = contour.points[(index + 1) % count]
  const span = contour.cum[index + 1] - contour.cum[index]
  const f = span > 0 ? (s - contour.cum[index]) / span : 0
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }
}

// Outer contours that one glyph draws apart, touching, where the other draws
// them as one contour are joined through a zero-width bridge
// (contour-join.js): planned as 'open' ops with `join: true`.
// options.joins = false turns this off.
function addContourJoins(plan, from, to, options = {}) {
  if (options.joins === false) return
  for (const [side, glyph, other] of [['from', from, to], ['to', to, from]]) {
    try {
      const parents = plan.ops.filter((op) => op.side === side && op.type === 'open').map((op) => op.outer)
      plan.ops.push(...planContourJoins(glyph, other, side, { parents }))
    } catch {
      // No joins on this side.
    }
  }
}

// Decides the structure correspondence of two glyphs from their centre lines
// before any outline points are matched: which counters pair up, which loop
// opens into an open stroke of the other glyph, and where a counter without a
// partner shrinks to. Returns the contexts and part matches to interpolate, or
// null when the glyphs cannot be analysed (the caller then pairs parts by
// their bounding boxes as before).
function planGlyphStructure(from, to, align = null, forceOpen = null, options = {}) {
  try {
    let fromContext = skeletonContextForGlyph(from)
    let toContext = skeletonContextForGlyph(to)
    if (!fromContext || !toContext) return null
    alignGlyphs(fromContext.analysis, toContext.analysis, align ?? {})

    const plan = planStructure(fromContext.analysis, toContext.analysis)
    addContourJoins(plan, fromContext.analysis, toContext.analysis, options)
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
            // Several pairings of one glyph must cut a loop at the same place.
            const forced = side === 'from' ? forceOpen?.get(op.hole) : null
            if (forced) {
              op.a = forced.a
              op.b = forced.b
            }
            const merged = openLoop(outerRecord.contour, holeRecord.contour, op.a, op.b, op.gap, { join: Boolean(op.join) })
            if (side === 'from') op.cut = merged.cutOrigin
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
          // Outer contours that could not be joined stay apart.
          if (op.join) {
            op.type = 'apart'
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
        const ghost = { ...partFromPoints(sameWay ? around : around.reverse()), ghost: true }
        holeMatches.push(side === 'from' ? { from: holeRecord.part, to: ghost } : { from: ghost, to: holeRecord.part })
      }

      if (changed) {
        // The arms either side of every cut keep their free ends.
        const keepTips = plan.ops
          .filter((op) => op.side === side && op.type === 'open' && op.record && !op.join)
          .map((op) => ({ x: (op.a.x + op.b.x) / 2, y: (op.a.y + op.b.y) / 2, reach: op.gap / 2 + Math.hypot(op.a.x - op.b.x, op.a.y - op.b.y) }))
        const rebuilt = skeletonContextForRecords(records, keepTips.length ? { keepTips } : {})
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
      if (op.join) {
        delete op.record
        continue
      }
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
    const outerMatches = matchShapeParts(outersOf(fromContext), outersOf(toContext))
    const indexPairs = (matches) => matches
      .map((match) => [fromContext.indexOf.get(match.from), toContext.indexOf.get(match.to)])
      .filter(([a, b]) => a !== undefined && b !== undefined)
    // Where loops were cut open, and which way the free end each cut mirrors heads.
    const cuts = { from: [], to: [] }
    for (const op of plan.ops) {
      if (op.type !== 'open' || !op.tip) continue
      cuts[op.side].push({ point: { x: (op.a.x + op.b.x) / 2, y: (op.a.y + op.b.y) / 2 }, gap: op.gap, direction: op.tip.direction })
    }
    const strokes = options.strokes === false
      ? null
      : pairStrokes(fromContext.analysis, toContext.analysis, indexPairs(holeMatches), [...indexPairs(outerMatches), ...indexPairs(holeMatches)], cuts, options.strokeParts !== false)

    return {
      retracting,
      originals: original,
      context: { from: fromContext, to: toContext, forced },
      outerMatches,
      holeMatches,
      structure: {
        holePairs: plan.holePairs,
        ops: plan.ops,
        retracting,
        branchPairs: [...matchBranches(fromContext.analysis.skeleton, toContext.analysis.skeleton)],
        strokes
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

// Share of the ink box of an in-between ring that is folded (winding against
// the ring's own direction; ink covered twice over counts a quarter), at the worst of 25 / 50 / 75 %,
// beyond what the two end rings have. Crossing counts alone cannot tell a
// sliver at a junction from a stroke turned inside out.
function foldedShare(fromPoints, toPoints, cells = 40) {
  const share = (points) => {
    let x1 = Infinity
    let y1 = Infinity
    let x2 = -Infinity
    let y2 = -Infinity
    for (const point of points) {
      if (point.x < x1) x1 = point.x
      if (point.x > x2) x2 = point.x
      if (point.y < y1) y1 = point.y
      if (point.y > y2) y2 = point.y
    }
    const width = x2 - x1
    const height = y2 - y1
    if (!(width > 0) || !(height > 0)) return 0
    const sign = Math.sign(signedPolygonArea(points)) || 1
    const count = points.length
    let folded = 0
    for (let row = 0; row < cells; row += 1) {
      const y = y1 + ((row + 0.5) * height) / cells
      // Crossings of this scan line, with their direction.
      const crossings = []
      for (let index = 0; index < count; index += 1) {
        const a = points[index]
        const b = points[(index + 1) % count]
        if ((a.y <= y) === (b.y <= y)) continue
        crossings.push({ x: a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y), dir: b.y > a.y ? 1 : -1 })
      }
      crossings.sort((p, q) => p.x - q.x)
      for (let column = 0; column < cells; column += 1) {
        const x = x1 + ((column + 0.5) * width) / cells
        let winding = 0
        for (const crossing of crossings) {
          if (crossing.x > x) break
          winding += crossing.dir
        }
        // y down: a positive (clockwise on screen) ring winds negatively here.
        const w = -winding * sign
        // Ink covered twice over is drawn the same (non-zero fill); ink wound
        // backwards is a stroke turned inside out.
        if (w < 0) folded += 1
        else if (w > 1) folded += 0.25
      }
    }
    return folded / (cells * cells)
  }
  const ends = Math.max(share(fromPoints), share(toPoints))
  return Math.max(0, ...[0.25, 0.5, 0.75].map((amount) => share(interpolatePoints(fromPoints, toPoints, amount)) - ends))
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

// Whether blending the curves folds where blending the matched points does
// not. Both fold counts are what the in-between outlines cross themselves
// beyond their own end shapes, and the end shapes differ: the point ring of
// an outline with a loop cut open is held apart at the cut and crosses itself
// there, the curves lie on the zero-width cut and do not. A sliver both
// in-between outlines have alike is then hidden in the points' count and
// shows in the curves', and the whole contour was drawn as a polygon for it
// (facets round every bowl). So the curves must also cross themselves more
// often on the way, counted as they are, than the point ring does.
function curvesFoldMore(curves, fromPoints, toPoints, folds) {
  if (curveFoldCount(curves) <= folds) return false
  return [0.25, 0.5, 0.75].some((amount) => (
    selfIntersectionCount(curvePolygon(interpolateCurves(curves, amount))) >
    selfIntersectionCount(interpolatePoints(fromPoints, toPoints, amount))
  ))
}

// Skeleton-relative corner matching. Returns null when either contour has no
// usable centre line / anchors so the caller can fall back to another mapper.
function alignBySkeletonCorners(from, to, context, curves = false, turnOnly = false, strokes = true) {
  try {
    const fromContext = context?.from?.indexOf.has(from) ? context.from : skeletonContextForGlyph({ outers: [from], holes: [] }, false)
    const toContext = context?.to?.indexOf.has(to) ? context.to : skeletonContextForGlyph({ outers: [to], holes: [] }, false)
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
        strokes,
        forced: context?.forced ?? []
      })
      if (!aligned) break
      const points = [...aligned.fromPoints, ...aligned.points]
      if (points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) break

      const folds = alignmentFoldCount(aligned.fromPoints, aligned.points)
      // Blending control points must not fold where the point mapping does
      // not; such a contour keeps the polyline output.
      if (aligned.curves && curvesFoldMore(aligned.curves, aligned.fromPoints, aligned.points, folds)) {
        aligned.foldedCurves = aligned.curves
        aligned.curves = null
      }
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
        if (turned.curves && curvesFoldMore(turned.curves, turned.fromPoints, turned.points, folds)) {
          turned.foldedCurves = turned.curves
          turned.curves = null
        }
        if (!best || folds < best.folds) best = { ...turned, folds }
      }
    }

    return best
  } catch {
    return null
  }
}

// A closed polygon as straight cubic pieces [x0,y0,x1,y1,x2,y2,x3,y3].
function linePieces(points) {
  return points.map((point, index) => {
    const previous = points[(index - 1 + points.length) % points.length]
    return [
      previous.x, previous.y,
      previous.x + (point.x - previous.x) / 3, previous.y + (point.y - previous.y) / 3,
      previous.x + ((point.x - previous.x) * 2) / 3, previous.y + ((point.y - previous.y) * 2) / 3,
      point.x, point.y
    ]
  })
}

// Evenly spaced points round a closed polyline.
function resampleClosed(points, count) {
  const lengths = [0]
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]
    const b = points[(index + 1) % points.length]
    lengths.push(lengths[index] + Math.hypot(b.x - a.x, b.y - a.y))
  }
  const total = lengths[points.length]
  if (!(total > 0)) return Array.from({ length: count }, () => ({ x: points[0].x, y: points[0].y }))
  let segment = 0
  return Array.from({ length: count }, (_, sample) => {
    const target = (total * sample) / count
    while (segment < points.length - 1 && lengths[segment + 1] < target) segment += 1
    const a = points[segment]
    const b = points[(segment + 1) % points.length]
    const span = lengths[segment + 1] - lengths[segment]
    const t = span > 0 ? (target - lengths[segment]) / span : 0
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
  })
}

// Last resort for contours the skeleton mapping cannot handle at all (a dot
// that appears from nothing, a degenerate speck): both outlines resampled
// evenly, running the same way round, at the turn that moves them least.
function resampledFallback(from, to) {
  try {
    const points = (part) => skeletonContextForGlyph({ outers: [part], holes: [] }, false)?.analysis.contours[0]?.points ?? []
    let a = points(from)
    let b = points(to)
    if (a.length < 3 || b.length < 3) throw new Error('degenerate contour')
    if (Math.sign(signedPolygonArea(a)) !== Math.sign(signedPolygonArea(b))) b = [...b].reverse()
    a = resampleClosed(a, pointCount)
    b = resampleClosed(b, pointCount)
    let best = 0
    let bestCost = Infinity
    for (let offset = 0; offset < pointCount; offset += 1) {
      let cost = 0
      for (let index = 0; index < pointCount && cost < bestCost; index += 1) {
        const other = b[(index + offset) % pointCount]
        cost += (a[index].x - other.x) ** 2 + (a[index].y - other.y) ** 2
      }
      if (cost < bestCost) {
        bestCost = cost
        best = offset
      }
    }
    const turned = a.map((_, index) => b[(index + best) % pointCount])
    return {
      cost: bestCost / pointCount,
      anchors: null,
      folds: null,
      skeleton: false,
      curves: false,
      masters: [linePieces(a), linePieces(turned)],
      interpolate: (amount) => ringToPath(interpolatePoints(a, turned, amount))
    }
  } catch {
    return {
      cost: null,
      anchors: null,
      folds: null,
      skeleton: false,
      curves: false,
      interpolate: (amount) => (amount < 0.5 ? from.d : to.d)
    }
  }
}

// One pair of contours. options.polyline draws the in-between outline as a
// polygon through the matched points instead of blended curves (kept for
// tests and debugging; the app always uses curves).
function buildPointInterpolator(from, to, context = null, options = {}) {
  const curved = !options.polyline
  let aligned = alignBySkeletonCorners(from, to, context, curved)
  const stroked = aligned?.strokeAnchors ? aligned : null

  // Corner anchors that fold on the way: the best-turn mapping (no anchors,
  // both end shapes exact) when it folds less.
  if (aligned && !aligned.strokeAnchors && aligned.folds > 0) {
    const turned = alignBySkeletonCorners(from, to, context, curved, true)
    if (turned && turned.folds < aligned.folds) aligned = turned
  } else if (!aligned || aligned.folds > 0) {
    // Stroke anchors that fold (or no anchors at all): the corner-only and
    // the best-turn mappings are tried too, compared by the folded share of
    // the in-between outline rather than by counting crossings: a sliver
    // where a retracting tail leaves its stroke crosses the outline as often
    // as a stroke turned inside out does. The stroke mapping keeps its place
    // unless it folds clearly more.
    const share = (candidate) => (candidate ? foldedShare(candidate.fromPoints, candidate.points) : Infinity)
    const own = share(aligned)
    const others = []
    if (aligned?.strokeAnchors) others.push(alignBySkeletonCorners(from, to, context, curved, false, false))
    others.push(alignBySkeletonCorners(from, to, context, curved, true))
    let best = null
    let bestShare = Infinity
    for (const candidate of others) {
      if (!candidate) continue
      const value = share(candidate)
      if (value < bestShare - 1e-9 || (Math.abs(value - bestShare) <= 1e-9 && candidate.folds < best.folds)) {
        best = candidate
        bestShare = value
      }
    }
    const slack = aligned?.strokeAnchors ? 0.004 : 0
    // (Crossings alone never set a stroke mapping aside: with no folded ink
    // to show for them they are a sliver somewhere, and the mappings it
    // would be set aside for know nothing of which stroke is which.)
    const fewer = !aligned?.strokeAnchors && Math.abs(bestShare - own) <= 1e-9 && best?.folds < aligned?.folds
    if (best && (!aligned || bestShare + slack < own || fewer)) aligned = best
  }
  if (!aligned) return resampledFallback(from, to)
  const result = pointInterpolatorOf(aligned, from, curved)
  // The stroke mapping that was set aside, should the one taken for it run
  // through a counter (buildCompoundGlyphInterpolator looks).
  if (stroked && stroked !== aligned) result.stroked = () => pointInterpolatorOf(stroked, from, curved)
  return result
}

function pointInterpolatorOf(aligned, from, curved) {
  return {
    cost: aligned.cost / aligned.fromPoints.length,
    anchors: aligned.anchors,
    folds: aligned.folds,
    skeleton: true,
    debug: aligned,
    curves: Boolean(curved && aligned.curves),
    // What merging several pairings of the same first outline needs. A curve
    // mapping that was set aside because it folds is still the best there is
    // for that.
    pair: curved && (aligned.curves ?? aligned.foldedCurves)?.ranges
      ? { fromPart: from, curves: aligned.curves ?? aligned.foldedCurves, fromShape: aligned.fromShape, toShape: aligned.toShape }
      : null,
    // Which joints of a curve outline stay smooth on the way (interpolateCurves).
    smooth: curved && aligned.curves ? aligned.curves.smooth : null,
    // The two end outlines cut into the same pieces: what a font file needs.
    masters: curved && aligned.curves
      ? [aligned.curves.fromCurves, aligned.curves.toCurves]
      : [linePieces(aligned.fromPoints), linePieces(aligned.points)],
    interpolate: curved && aligned.curves
      ? (amount) => curvesToPath(interpolateCurves(aligned.curves, amount))
      : (amount) => ringToPath(interpolatePoints(aligned.fromPoints, aligned.points, amount))
  }
}

// How often an outline crosses the counters on the way (at 25 / 50 / 75 %),
// by the matched point rings.
function counterCrossings(outer, holes) {
  if (!outer.debug?.fromPoints) return 0
  let count = 0
  for (const amount of [0.25, 0.5, 0.75]) {
    const ring = interpolatePoints(outer.debug.fromPoints, outer.debug.points, amount)
    for (const hole of holes) {
      if (!hole.debug?.fromPoints) continue
      const inner = interpolatePoints(hole.debug.fromPoints, hole.debug.points, amount)
      for (let i = 0; i < ring.length; i += 1) {
        for (let j = 0; j < inner.length; j += 1) {
          if (segmentsIntersect(ring[i], ring[(i + 1) % ring.length], inner[j], inner[(j + 1) % inner.length])) count += 1
        }
      }
    }
  }
  return count
}

// Every contour chooses its mapping alone, by how much it folds over itself.
// A mapping taken in place of the stroke mapping knows nothing of the
// counters (the stroke mapping lays the outline and its counters on the same
// strokes), and an outline that cuts through a counter does not cross itself:
// the bowl of a "g" whose neck moves from one side to the other was drawn
// with its edge through the counter for the sake of a sliver less at the
// neck. Where the mapping taken crosses the counters more than the stroke
// mapping does, the stroke mapping is put back.
function keepClearOfCounters(outerInterpolators, holeInterpolators) {
  outerInterpolators.forEach((taken, index) => {
    if (!taken.stroked) return
    const crossings = counterCrossings(taken, holeInterpolators)
    if (!crossings) return
    const stroked = taken.stroked()
    if (counterCrossings(stroked, holeInterpolators) < crossings) outerInterpolators[index] = stroked
  })
}

function buildCompoundGlyphInterpolator(from, to, options = {}) {
  const pointMapping = 'skeleton-curves'
  const structured = planGlyphStructure(from, to, options.align, options.forceOpen ?? null, options)
  const outerMatches = structured?.outerMatches ?? matchShapeParts(from.outers, to.outers)
  const holeMatches = structured?.holeMatches ?? matchShapeParts(from.holes, to.holes)
  const context = structured?.context ?? { from: skeletonContextForGlyph(from), to: skeletonContextForGlyph(to) }
  const outerInterpolators = outerMatches.map((match) => buildPointInterpolator(match.from, match.to, context, options))
  const holeInterpolators = holeMatches.map((match) => buildPointInterpolator(match.from, match.to, context, options))
  keepClearOfCounters(outerInterpolators, holeInterpolators)
  const costs = [...outerInterpolators, ...holeInterpolators]
    .map((interpolator) => interpolator.cost)
    .filter((cost) => typeof cost === 'number')
  const anchors = [...outerInterpolators, ...holeInterpolators]
    .map((interpolator) => interpolator.anchors)
    .filter((count) => typeof count === 'number')

  return {
    masters: [...outerInterpolators, ...holeInterpolators].map((interpolator) => interpolator.masters ?? null),
    smooth: [...outerInterpolators, ...holeInterpolators].map((interpolator) => interpolator.smooth ?? null),
    outerCount: outerInterpolators.length,
    pairs: [...outerInterpolators, ...holeInterpolators].map((interpolator) => interpolator.pair ?? null),
    // Everything the merge of several pairings looks at.
    grid: {
      context,
      originals: structured?.originals?.from ?? context?.from?.records ?? null,
      ops: structured?.structure.ops ?? [],
      matches: [...outerMatches.map((match) => ({ ...match, hole: false })), ...holeMatches.map((match) => ({ ...match, hole: true }))]
    },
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
      curvePartCount: [...outerInterpolators, ...holeInterpolators].filter((interpolator) => interpolator.curves).length,
      partCount: outerInterpolators.length + holeInterpolators.length,
      pointCount,
      anchorCount: anchors.length ? Math.round(anchors.reduce((sum, count) => sum + count, 0) / anchors.length) : null,
      averageCost: costs.length ? costs.reduce((sum, cost) => sum + cost, 0) / costs.length : null
    }
  }
}

// Point-compatible glyphs (direct-match.js): their own points blended
// directly, raw contours to raw contours. options.direct = false turns it off.
function directGlyphInterpolator(fromPath, toPath, options = {}) {
  // The polygon output belongs to the skeleton mapping.
  if (options.polyline) return null
  const direct = compatibleMasters([fromPath, toPath], options)
  if (!direct) return null
  const count = direct.contours.length
  return {
    masters: direct.contours.map((contour) => contour.masters),
    pairs: direct.contours.map(() => null),
    grid: null,
    debug: null,
    interpolate: (amount) => {
      const t = amount / 100
      return {
        fills: direct.contours.map(({ masters: [a, b] }) => curvesToPath(a.map((piece, index) => piece.map((value, k) => value + (b[index][k] - value) * t)))),
        holes: []
      }
    },
    diagnostics: {
      mapper: 'direct',
      skeletonPartCount: 0,
      curvePartCount: count,
      partCount: count,
      pointCount,
      anchorCount: null,
      averageCost: 0
    }
  }
}

// What buildGlyphMasters(Grid) returns for point-compatible outlines. With
// options.debug the overlays still get every font's centre line and the
// strokes matched with the first font's (nothing else was matched).
function directGlyphMasters(advances, direct, sides, options) {
  const result = { advances, contours: direct.contours }
  // Raw contours, counters included, all filled: the non-zero rule draws the
  // counters (see the pair preview's `outers`).
  if (options.pairDetails) result.outers = direct.contours.length
  if (options.debug) {
    const forced = options.gridReference
    const order = sides.map((_, index) => index)
    if (Number.isInteger(forced) && forced > 0 && forced < sides.length) order.unshift(...order.splice(forced, 1))
    try {
      const contexts = sides.map((side) => skeletonContextForGlyph(normalizedGlyph(side.d)))
      const built = order.slice(1).map((index) => {
        const context = contexts[index]
        const from = contexts[order[0]]?.analysis
        const to = context?.analysis
        if (!from || !to) return { debug: null }
        alignGlyphs(from, to, options.align ?? {})
        return { debug: directPairingDebug(from, to) }
      })
      result.debug = gridDebug(built, order)
      result.debug.fonts = contexts.map((context) => context?.analysis ?? null)
    } catch {
      result.debug = { reference: 0, fonts: order.map(() => null), pairings: order.map(() => null), skeleton: [] }
    }
  }
  return result
}

function directPairingDebug(from, to) {
  return {
    from,
    to,
    structure: {
      holePairs: [],
      ops: [],
      retracting: [],
      branchPairs: [...matchBranches(from.skeleton, to.skeleton)],
      strokes: null,
      direct: true
    },
    alignment: to.alignment ?? null,
    parts: []
  }
}

// A pairing of the reference of a grid with a font whose outline is
// point-compatible with it, in the shape buildCompoundGlyphInterpolator
// gives (what the merge of the pairings reads): the unioned contours of the
// two matched whole curve to whole curve. null when the unions differ.
function directPairing(reference, other, options = {}) {
  try {
    const fromContext = skeletonContextForGlyph(reference)
    const toContext = skeletonContextForGlyph(other)
    if (!fromContext || !toContext) return null
    const fromShapes = fromContext.analysis.contours
    const toShapes = toContext.analysis.contours
    const pairs = compatibleShapePairs(fromShapes, toShapes)
    if (!pairs) return null
    const fromRecords = fromContext.records
    const toRecords = toContext.records
    let debug = null
    if (options.debug) {
      alignGlyphs(fromContext.analysis, toContext.analysis, options.align ?? {})
      debug = directPairingDebug(fromContext.analysis, toContext.analysis)
    }
    return {
      direct: true,
      masters: pairs.map((pair) => [pair.fromCurves, pair.toCurves]),
      pairs: pairs.map((pair) => ({
        fromPart: fromRecords[pair.from].part,
        curves: { fromCurves: pair.fromCurves, toCurves: pair.toCurves, ranges: pair.ranges, smooth: pair.smooth },
        fromShape: fromShapes[pair.from],
        toShape: toShapes[pair.to]
      })),
      grid: {
        context: { from: fromContext, to: toContext, forced: [] },
        originals: fromRecords,
        ops: [],
        matches: pairs.map((pair) => ({ from: fromRecords[pair.from].part, to: toRecords[pair.to].part, hole: fromRecords[pair.from].hole }))
      },
      debug
    }
  } catch {
    return null
  }
}

// options.align = { xOffset, yOffset, xScale, yScale, method }: fit that part
// of the placement of each glyph of `to` over its partner in `from` on their
// centre lines before anything is matched.
// options.polyline: polygon output instead of curves (tests / debugging).
// Older callers passed (from, to, contourMode, mapper, options); the two
// strings are ignored, except that 'skeleton-corners' selects polyline output.
export function buildTextInterpolator(from, to, ...rest) {
  const legacyMapper = rest.find((value) => typeof value === 'string' && value.startsWith('skeleton-'))
  const options = {
    ...(legacyMapper === 'skeleton-corners' ? { polyline: true } : {}),
    ...(rest.find((value) => value && typeof value === 'object') ?? {})
  }
  const pointMapping = 'skeleton-curves'
  const count = Math.max(from.glyphs.length, to.glyphs.length)
  const interpolators = Array.from({ length: count }, (_, index) => {
    const sourceGlyph = from.glyphs[index]
    const targetGlyph = to.glyphs[index]
    const fromGlyph = sourceGlyph ?? (targetGlyph ? ghostGlyphFor(targetGlyph) : null)
    const toGlyph = targetGlyph ?? (sourceGlyph ? ghostGlyphFor(sourceGlyph) : null)

    if (!fromGlyph || !toGlyph) throw new Error('No glyph available for interpolation')

    return directGlyphInterpolator(fromGlyph.d, toGlyph.d, options) ??
      buildCompoundGlyphInterpolator(normalizedGlyph(fromGlyph.d), normalizedGlyph(toGlyph.d), options)
  })
  const average = (values) => {
    const numeric = values.filter((value) => typeof value === 'number')
    return numeric.length ? numeric.reduce((sum, value) => sum + value, 0) / numeric.length : null
  }

  return {
    interpolate: (amount) => ({
      glyphs: interpolators.map((interpolator) => interpolator.interpolate(amount))
    }),
    debug: interpolators.map((interpolator) => interpolator.debug),
    diagnostics: {
      mapper: pointMapping,
      skeletonPartCount: interpolators.reduce((sum, interpolator) => sum + (interpolator.diagnostics.skeletonPartCount ?? 0), 0),
      curvePartCount: interpolators.reduce((sum, interpolator) => sum + (interpolator.diagnostics.curvePartCount ?? 0), 0),
      partCount: interpolators.reduce((sum, interpolator) => sum + interpolator.diagnostics.partCount, 0),
      pointCount,
      anchorCount: average(interpolators.map((interpolator) => interpolator.diagnostics.anchorCount)),
      averageCost: average(interpolators.map((interpolator) => interpolator.diagnostics.averageCost))
    }
  }
}

// The printable ASCII range: letters, digits and basic punctuation.
export const defaultExportCharacters = Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index)).join('')

// The character a font draws: `char` is one character for every font, or one
// per font ([charOfFirst, charOfSecond, ...]) for masters that go from one
// character to another.
const charFor = (char, index) => (Array.isArray(char) ? char[index] ?? char[0] : char)

// Compatible outlines of one character in two fonts, in a 1000-unit em with
// y pointing down: { advances: [a, b], contours: [{ masters: [piecesA, piecesB] }] }
// or null when either font lacks the character. `char`: see charFor.
function buildGlyphMastersOnce(fontA, fontB, chars, options = {}) {
  const unitsPerEm = options.unitsPerEm ?? 1000
  const sides = [fontA, fontB].map((font, which) => {
    const { char, slice } = parseGlyphSpec(charFor(chars, which))
    const glyph = font.charToGlyph(char)
    if (!glyph || (glyph.index === 0 && char.trim())) return null
    const scale = unitsPerEm / font.unitsPerEm
    const commands = glyph.getPath(0, 0, font.unitsPerEm).commands
    const d = commands.length ? pathDataFromCommands(commands, scale, 0, 0) : ''
    return {
      advance: (glyph.advanceWidth ?? font.unitsPerEm / 2) * scale,
      d: slice && d ? sliceOutline(d, slice[0], slice[1]) : d
    }
  })
  if (sides.some((side) => !side)) return null
  const advances = sides.map((side) => side.advance)
  if (!sides[0].d && !sides[1].d) return { advances, contours: [] }
  if (!sides[0].d || !sides[1].d) return null
  const direct = compatibleMasters([sides[0].d, sides[1].d], options)
  if (direct) return directGlyphMasters(advances, direct, sides, options)
  try {
    const built = buildCompoundGlyphInterpolator(normalizedGlyph(sides[0].d), normalizedGlyph(sides[1].d), { ...options, strokeParts: Boolean(options.debug) })
    if (built.masters.some((masters) => !masters)) return null
    const result = { advances, contours: built.masters.map((masters) => ({ masters })) }
    if (options.pairDetails) {
      // What drawing the pair the way buildTextInterpolator does needs: the
      // first `outers` contours are filled, the rest are counters.
      result.outers = built.outerCount
      built.smooth.forEach((smooth, index) => {
        if (smooth) result.contours[index].smooth = smooth
      })
      markIslands(result)
    }
    if (options.debug) result.debug = gridDebug([built], [0, 1])
    return result
  } catch {
    return null
  }
}

// A glyph spec: a character, or a vertical slice of it, `${char}${mark}u0:u1`
// with u0..u1 the part (0..1) of the glyph's ink width it keeps. Slices let
// several characters of one text make up one of another between them (two
// texts of different lengths, see the app): each becomes a piece of it.
export const glyphSliceMark = '\u0001'

export function glyphSpec(char, from = 0, to = 1) {
  if (from <= 0.0005 && to >= 0.9995) return char
  return `${char}${glyphSliceMark}${from.toFixed(3)}:${to.toFixed(3)}`
}

function parseGlyphSpec(spec) {
  const [char, range] = String(spec).split(glyphSliceMark)
  if (range === undefined) return { char, slice: null }
  const [from, to] = range.split(':').map(Number)
  return { char, slice: [from, to] }
}

// The part of an outline between two fractions of its ink width (a vertical
// band, a hair wider so neighbouring slices meet without a seam); a speck in
// the middle of the band where the band holds no ink.
function sliceOutline(d, from, to) {
  const scope = new paper.PaperScope()
  scope.setup(new scope.Size(canvasSize, canvasSize))
  try {
    const item = new scope.CompoundPath(d)
    const bounds = item.bounds
    const x0 = bounds.left + from * bounds.width - (from > 0 ? 0.6 : 2)
    const x1 = bounds.left + to * bounds.width + (to < 1 ? 0.6 : 2)
    const band = new scope.Path.Rectangle(new scope.Rectangle(x0, bounds.top - 10, x1 - x0, bounds.height + 20))
    const cut = item.intersect(band, { insert: false })
    if (cut && Math.abs(cut.area) > 1 && cut.pathData) return cut.pathData
    const x = (x0 + x1) / 2
    const y = bounds.center.y
    return `M${x - 1} ${y - 1}L${x + 1} ${y - 1}L${x + 1} ${y + 1}L${x - 1} ${y + 1}Z`
  } catch {
    return d
  } finally {
    scope.project.remove()
  }
}

// charB: the character the second font draws when it is not the first font's
// (`char` in fontA morphs into `charB` in fontB). Left out, or the same
// character, it is the one-character build, unchanged.
// A synthetic slant (slantFont) is a shear of the upright font. Slanted fonts
// are paired upright and the shear is put back on their masters afterwards,
// so a slanted stem pairs with an upright one the way two upright stems do
// (the centre lines are laid over each other by offset and scale only, and
// the top of a slanted stem sits a fifth of the height to the side).
const shearOf = (font) => (font?.slantOf && font.slant ? Math.tan((font.slant * Math.PI) / 180) : 0)
const uprightFont = (font) => (shearOf(font) ? font.slantOf : font)

// The masters of the slanted fonts sheared as slantFont shears the outline
// (y down, baseline at 0). A new object: results are cached and shared.
function reslant(result, fonts) {
  if (!result?.contours) return result
  const shears = fonts.map(shearOf)
  if (!shears.some(Boolean)) return result
  return {
    ...result,
    contours: result.contours.map((contour) => ({
      ...contour,
      masters: contour.masters.map((pieces, index) => (shears[index]
        ? pieces.map((piece) => piece.map((value, k) => (k % 2 === 0 ? value - piece[k + 1] * shears[index] : value)))
        : pieces))
    }))
  }
}

export function buildGlyphMasters(fontA, fontB, charA, options = {}, charB = charA) {
  if (shearOf(fontA) || shearOf(fontB)) {
    return reslant(buildGlyphMasters(uprightFont(fontA), uprightFont(fontB), charA, options, charB), [fontA, fontB])
  }
  const char = charB === charA ? charA : [charA, charB]
  const result = buildGlyphMastersOnce(fontA, fontB, char, options)
  if (!result?.contours.length) return result
  // A slice is not its font's glyph: nothing to compare its corners with.
  if (`${charA}${charB}`.includes(glyphSliceMark)) return result
  const paths = ownOutlines([fontA, fontB], char, options.unitsPerEm ?? 1000)
  if (faithfulCorners(result, paths)) return result
  // Paired the other way round (the second glyph as the reference).
  const flipped = buildGlyphMastersGridOnce([fontA, fontB], char, { ...options, gridReference: 1 })
  return flipped && faithfulCorners(flipped, paths) ? flipped : result
}

export function buildGlyphMastersGrid(fonts, char, options = {}) {
  if (fonts.some(shearOf)) return reslant(buildGlyphMastersGrid(fonts.map(uprightFont), char, options), fonts)
  let result = buildGlyphMastersGridOnce(fonts, char, options)
  if (!result?.contours.length || Number.isInteger(options.gridReference)) return result
  const paths = ownOutlines(fonts, char, options.unitsPerEm ?? 1000)
  if (!faithfulCorners(result, paths)) {
    let fixed = null
    for (let reference = 0; reference < fonts.length && !fixed; reference += 1) {
      const other = buildGlyphMastersGridOnce(fonts, char, { ...options, gridReference: reference })
      if (other && faithfulCorners(other, paths)) fixed = other
    }
    if (!fixed) return result
    result = fixed
  }
  // Some of the fonts are point-compatible (styles of one family) and some
  // are not: the compatible ones are paired point for point and the others
  // by their structure, and the edges between two fonts that were paired
  // differently can fold (Arsenal SC's r with its italic, whose r has a
  // point more, against regular, bold and bold italic). The grid built with
  // a font outside the group as the reference, everything paired by its
  // structure, is kept instead when it folds less in between.
  const unitsPerEm = options.unitsPerEm ?? 1000
  const raw = fonts.map((font) => pathDataFromCommands(font.charToGlyph(parseGlyphSpec(char).char).getPath(0, 0, font.unitsPerEm).commands, unitsPerEm / font.unitsPerEm, 0, 0))
  const group = compatibleGroups(raw, options)[0]
  if (group.length > 1 && group.length < fonts.length) {
    let best = result
    const ownScore = gridFolds(result)
    let bestScore = ownScore
    // Only a grid that clearly goes wrong is replaced, and only by one that
    // clearly does better.
    if (ownScore > 2) fonts.forEach((_, outsider) => {
      if (group.includes(outsider)) return
      const other = buildGlyphMastersGridOnce(fonts, char, { ...options, gridReference: outsider })
      if (!other?.contours.length || !faithfulCorners(other, paths)) return
      const score = gridFolds(other)
      if (score < bestScore - 1e-9) {
        best = other
        bestScore = score
      }
    })
    if (bestScore < ownScore * 0.5) result = best
  }
  return result
}

// How badly a grid's in-between outlines go wrong, at the middle of every
// pair of masters and at their centre: edges crossing in the outline beyond
// what the corners have (folds, counted heavily), and ink area away from the
// weighted mean of the corners' (lumps and bites).
function gridFolds(glyph) {
  const count = glyph.advances.length
  const samples = [Array.from({ length: count }, () => 1 / count)]
  for (let i = 0; i < count; i += 1) {
    for (let j = i + 1; j < count; j += 1) samples.push(Array.from({ length: count }, (_, k) => (k === i || k === j ? 0.5 : 0)))
  }
  const outline = (weights) => glyph.contours.map((contour) => {
    const points = []
    contour.masters[0].forEach((_, index) => {
      const piece = contour.masters[0][index].map((_, k) => contour.masters.reduce((value, pieces, master) => value + weights[master] * pieces[index][k], 0))
      points.push({ x: piece[0], y: piece[1] })
      for (const t of [0.25, 0.5, 0.75]) {
        const [x, y] = cubicAt(piece, t)
        points.push({ x, y })
      }
    })
    return points
  })
  const measure = (weights) => {
    const rings = outline(weights)
    let crossings = 0
    let area = 0
    for (const points of rings) {
      if (points.length > 3) crossings += selfIntersectionCount(points)
      let sum = 0
      for (let k = 0; k < points.length; k += 1) {
        const a = points[k]
        const b = points[(k + 1) % points.length]
        sum += a.x * b.y - b.x * a.y
      }
      area += sum / 2
    }
    return { crossings, area: Math.abs(area) }
  }
  const corners = Array.from({ length: count }, (_, i) => measure(Array.from({ length: count }, (_, k) => (k === i ? 1 : 0))))
  const cornerCrossings = Math.max(...corners.map((corner) => corner.crossings))
  return samples.reduce((sum, weights) => {
    const { crossings, area } = measure(weights)
    const expected = weights.reduce((value, weight, index) => value + weight * corners[index].area, 0)
    const drift = expected > 0 ? Math.abs(area - expected) / expected : 0
    return sum + Math.max(0, crossings - cornerCrossings) + drift * 20
  }, 0)
}

// Every font's own outline of the character as polygons (1000-unit em, y
// down, as the masters are), for faithfulCorners.
function ownOutlines(fonts, chars, unitsPerEm) {
  return fonts.map((font, which) => {
    const char = charFor(chars, which)
    const scale = unitsPerEm / font.unitsPerEm
    const rings = []
    let ring = null
    let at = { x: 0, y: 0 }
    const add = (x, y) => ring.push(x * scale, y * scale)
    for (const command of font.charToGlyph(char).getPath(0, 0, font.unitsPerEm).commands) {
      if (command.type === 'M') {
        ring = []
        rings.push(ring)
        add(command.x, command.y)
      } else if (command.type === 'L') add(command.x, command.y)
      else if (command.type === 'Q' || command.type === 'C') {
        const c1 = command.type === 'Q' ? { x: at.x + (2 / 3) * (command.x1 - at.x), y: at.y + (2 / 3) * (command.y1 - at.y) } : { x: command.x1, y: command.y1 }
        const c2 = command.type === 'Q' ? { x: command.x + (2 / 3) * (command.x1 - command.x), y: command.y + (2 / 3) * (command.y1 - command.y) } : { x: command.x2, y: command.y2 }
        for (const t of cornerSampleSteps) add(...cubicAt([at.x, at.y, c1.x, c1.y, c2.x, c2.y, command.x, command.y], t))
      }
      if (command.x !== undefined) at = { x: command.x, y: command.y }
    }
    return rings.filter((points) => points.length >= 6)
  })
}

const cornerSampleSteps = [0.25, 0.5, 0.75, 1]

function cubicAt(piece, t) {
  const u = 1 - t
  const a = u * u * u
  const b = 3 * u * u * t
  const c = 3 * u * t * t
  const d = t * t * t
  return [a * piece[0] + b * piece[2] + c * piece[4] + d * piece[6], a * piece[1] + b * piece[3] + c * piece[5] + d * piece[7]]
}

// Whether each corner master draws its own font's glyph. A pairing can come
// out with a master that folds over itself even at its own corner (Basic's
// "Y" against Tangerine's: Tangerine's corner filled the loop); such a glyph
// is built again with another font as the reference. Compared as non-zero
// fills of flattened outlines on a grid.
function faithfulCorners(glyph, outlines) {
  return outlines.every((rings, index) => {
    if (!rings.length) return true
    const drawn = glyph.contours.map((contour) => {
      const pieces = contour.masters[index]
      if (!pieces?.length) return []
      const points = [pieces[0][0], pieces[0][1]]
      for (const piece of pieces) for (const t of cornerSampleSteps) points.push(...cubicAt(piece, t))
      return points
    }).filter((points) => points.length >= 6)
    let x1 = Infinity
    let y1 = Infinity
    let x2 = -Infinity
    let y2 = -Infinity
    for (const ring of rings) {
      for (let k = 0; k < ring.length; k += 2) {
        x1 = Math.min(x1, ring[k]); x2 = Math.max(x2, ring[k])
        y1 = Math.min(y1, ring[k + 1]); y2 = Math.max(y2, ring[k + 1])
      }
    }
    if (!(x2 > x1 && y2 > y1)) return true
    const box = { x1, y1, x2, y2 }
    const own = nonZeroMask(rings, box)
    const built = nonZeroMask(drawn, box)
    let differ = 0
    let filled = 0
    for (let k = 0; k < own.length; k += 1) {
      if (own[k]) filled += 1
      if (own[k] !== built[k]) differ += 1
    }
    return differ <= Math.max(4, filled * 0.08)
  })
}

const cornerCells = 40

// Cells of a grid over `box` whose centre the rings fill (non-zero rule).
function nonZeroMask(rings, box) {
  const mask = new Uint8Array(cornerCells * cornerCells)
  const width = box.x2 - box.x1
  const height = box.y2 - box.y1
  for (let row = 0; row < cornerCells; row += 1) {
    const y = box.y1 + ((row + 0.5 + 0.0071) / cornerCells) * height
    const crossings = []
    for (const ring of rings) {
      const count = ring.length / 2
      for (let k = 0; k < count; k += 1) {
        const ax = ring[k * 2]
        const ay = ring[k * 2 + 1]
        const bx = ring[((k + 1) % count) * 2]
        const by = ring[((k + 1) % count) * 2 + 1]
        if ((ay <= y) === (by <= y)) continue
        crossings.push([ax + ((y - ay) / (by - ay)) * (bx - ax), by > ay ? 1 : -1])
      }
    }
    crossings.sort((p, q) => p[0] - q[0])
    let winding = 0
    for (let k = 0; k + 1 < crossings.length; k += 1) {
      winding += crossings[k][1]
      if (!winding) continue
      const from = Math.max(0, Math.ceil(((crossings[k][0] - box.x1) / width) * cornerCells - 0.5))
      const to = Math.min(cornerCells - 1, Math.floor(((crossings[k + 1][0] - box.x1) / width) * cornerCells - 0.5))
      for (let column = from; column <= to; column += 1) mask[row * cornerCells + column] = 1
    }
  }
  return mask
}

// Filled contours that sit inside a counter at either end of a pair (the
// letters' own counters in a negative-space font such as Zilla Slab
// Highlight, a glyph cut out of a box): drawn after the counters, which would
// otherwise cover them. Reorders the contours as [outers, holes, islands] and
// sets result.islands to the index of the first island.
function markIslands(result) {
  const count = result.contours.length
  const outers = result.outers
  if (!(outers > 0 && outers < count)) return
  const ring = (pieces) => {
    const points = []
    for (const piece of pieces ?? []) points.push(piece[0], piece[1], ...cubicAt(piece, 0.5))
    return points
  }
  const inside = (ring, x, y) => {
    let winding = 0
    const n = ring.length / 2
    for (let k = 0; k < n; k += 1) {
      const ax = ring[k * 2]
      const ay = ring[k * 2 + 1]
      const bx = ring[((k + 1) % n) * 2]
      const by = ring[((k + 1) % n) * 2 + 1]
      if ((ay <= y) === (by <= y)) continue
      if (ax + ((y - ay) / (by - ay)) * (bx - ax) > x) winding += by > ay ? 1 : -1
    }
    return winding !== 0
  }
  const area = (ring) => {
    let sum = 0
    const n = ring.length / 2
    for (let k = 0; k < n; k += 1) sum += ring[k * 2] * ring[((k + 1) % n) * 2 + 1] - ring[((k + 1) % n) * 2] * ring[k * 2 + 1]
    return Math.abs(sum) / 2
  }
  const islands = new Set()
  for (const side of [0, 1]) {
    const rings = result.contours.map((contour) => ring(contour.masters[side]))
    for (let index = 0; index < outers; index += 1) {
      const own = rings[index]
      if (own.length < 6 || area(own) < 1) continue
      let sx = 0
      let sy = 0
      for (let k = 0; k < own.length; k += 2) { sx += own[k]; sy += own[k + 1] }
      const x = sx / (own.length / 2)
      const y = sy / (own.length / 2)
      for (let hole = outers; hole < count; hole += 1) {
        if (rings[hole].length >= 6 && area(rings[hole]) > area(own) && inside(rings[hole], x, y) && inside(own, x, y)) islands.add(index)
      }
    }
  }
  if (!islands.size) return
  const order = [
    ...result.contours.slice(0, outers).filter((_, index) => !islands.has(index)),
    ...result.contours.slice(outers),
    ...result.contours.slice(0, outers).filter((_, index) => islands.has(index))
  ]
  result.contours = order
  result.outers = outers - islands.size
  result.islands = count - islands.size
}

// What the overlays of a grid draw (options.debug), with the fonts in the
// caller's order: { reference, fonts, pairings, skeleton }.
// reference: index of the font the others were paired with.
// fonts[i]: the analysed glyph of font i (centre line, corners).
// pairings[i]: null for the reference, else how font i was paired with it:
//   { from, to, structure, alignment, parts }, `from` the reference as that
//   pairing analysed it (a pairing that cuts a loop of the reference open
//   sees it cut), as buildTextInterpolator(...).debug has it per glyph.
// skeleton: the strokes matched in every pairing as compatible centre lines,
//   [{ closed, masters: [points of font i] }] (see blendSkeletonMasters).
// order[k] is the caller's index of the k-th font built, the reference first;
// built[k] is the pairing of the reference with font order[k + 1].
function gridDebug(built, order) {
  const fonts = order.map(() => null)
  const pairings = order.map(() => null)
  built.forEach((pairing, k) => {
    if (!pairing.debug) return
    pairings[order[k + 1]] = pairing.debug
    fonts[order[k + 1]] = pairing.debug.to
  })
  fonts[order[0]] = built.find((pairing) => pairing.debug)?.debug.from ?? null
  let skeleton = []
  try {
    skeleton = skeletonMasters(built.map((pairing) => ({
      from: pairing.debug?.from,
      to: pairing.debug?.to,
      branchPairs: pairing.debug?.structure?.branchPairs
    }))).map((stroke) => ({ ...stroke, masters: order.map((_, slot) => stroke.masters[order.indexOf(slot)]) }))
  } catch {
    skeleton = []
  }
  return { reference: order[0], fonts, pairings, skeleton }
}

// A variable font that morphs fontA into fontB along one axis (0..100).
// options.onProgress(done, total) is called as the characters are built.
// Returns { bytes: Uint8Array, glyphCount, skipped: [chars] }.
export function exportVariableFont(fontA, fontB, {
  characters = defaultExportCharacters,
  ...options
} = {}) {
  const wanted = [...new Set([...characters])]
  const entries = wanted.map((char, index) => {
    options.onProgress?.(index, wanted.length)
    return { char, glyph: buildGlyphMasters(fontA, fontB, char, { ...options, unitsPerEm: 1000 }) }
  })
  options.onProgress?.(wanted.length, wanted.length)
  const { flat, ...result } = variableFontFromGlyphs([fontA, fontB], entries, options)
  return result
}

// The font file for glyphs that were already built (buildGlyph, 1000 units per
// em): entries = [{ char, glyph }] in the order they go into the font, a null
// glyph is left out and listed in `skipped`, one that follows the first axis
// only in `flat`. fonts: the fonts, or just their metrics (fontMetrics), in
// the order of the masters: two for one axis, three or four for two axes,
// eight for three (see exportVariableFontGrid). Returns { bytes, glyphCount, skipped, flat }.
export function variableFontFromGlyphs(fonts, entries, {
  familyName = 'Fontico Morph',
  axis = { tag: 'MRPH', name: 'Morph' },
  axes = null,
  instances = null
} = {}) {
  if (![2, 3, 4, 8].includes(fonts.length)) throw new Error('variableFontFromGlyphs needs two, three, four or eight fonts')
  const pair = fonts.length === 2
  const axisCount = pair ? 1 : fonts.length === 8 ? 3 : 2
  axes = axes ?? [axis, ...defaultGridAxes.slice(1)].slice(0, axisCount)
  if (axes.length !== axisCount) throw new Error(`variableFontFromGlyphs: ${fonts.length} fonts need ${axisCount} ${axisCount === 1 ? 'axis' : 'axes'}`)
  const triangle = fonts.length === 3
  const unitsPerEm = 1000
  const glyphs = []
  const skipped = []
  const flat = []
  for (const { char, glyph } of entries) {
    if (!glyph) {
      skipped.push(char)
      continue
    }
    if (glyph.flat) flat.push(char)
    glyphs.push({ unicode: char.codePointAt(0), advances: glyph.advances, contours: glyph.contours })
  }
  const metric = (key, fallback) => Math.round(Math.max(...fonts.map((font) => (
    Math.abs(font[key] ?? fallback) * (unitsPerEm / font.unitsPerEm)
  ))))
  const used = pair ? [axes[0]] : axes
  const bytes = buildVariableFont({
    glyphs,
    axes: used,
    instances: instances ?? (pair
      ? [0, 0.5, 1].map((t) => ({ name: `${used[0].name} ${Math.round(axisValue(used[0], t) * 100) / 100}`, location: [axisValue(used[0], t)] }))
      : triangle
        ? [
            { name: `${axes[0].name} 0 ${axes[1].name} 0`, location: [axisValue(axes[0], 0), axisValue(axes[1], 0)] },
            { name: `${axes[0].name} 100 ${axes[1].name} 0`, location: [axisValue(axes[0], 1), axisValue(axes[1], 0)] },
            { name: `${axes[0].name} 0 ${axes[1].name} 100`, location: [axisValue(axes[0], 0), axisValue(axes[1], 1)] },
            { name: 'Middle', location: [axisValue(axes[0], 1 / 3), axisValue(axes[1], 1 / 3)] }
          ]
        : null),
    ...(pair ? {} : { triangle }),
    familyName,
    unitsPerEm,
    ascender: metric('ascender', 800),
    descender: -metric('descender', 200)
  })
  return { bytes, glyphCount: glyphs.length + 1, skipped, flat }
}

// Compatible outlines of one character in N fonts: the first font is the
// reference, it is paired with each of the others, and the cuts of all the
// pairings are merged so every master has the same contours and pieces.
// A loop only some pairings cut open, or a contour only some fonts have, is
// given to every master (see grid-structure.js).
// Returns { advances: [...], contours: [{ masters: [pieces per font] }] }, or
// null when a font lacks the character or no shared structure was found.
// options.debug adds `debug`: each font's skeleton, how it was paired with
// the reference, and compatible centre lines (see gridDebug).
function buildGlyphMastersGridOnce(fonts, chars, options = {}) {
  const unitsPerEm = options.unitsPerEm ?? 1000
  const sides = fonts.map((font, which) => {
    const char = charFor(chars, which)
    const glyph = font.charToGlyph(char)
    if (!glyph || (glyph.index === 0 && char.trim())) return null
    const scale = unitsPerEm / font.unitsPerEm
    const commands = glyph.getPath(0, 0, font.unitsPerEm).commands
    return {
      advance: (glyph.advanceWidth ?? font.unitsPerEm / 2) * scale,
      d: commands.length ? pathDataFromCommands(commands, scale, 0, 0) : ''
    }
  })
  if (sides.some((side) => !side)) return null
  const advances = sides.map((side) => side.advance)
  if (sides.every((side) => !side.d)) return { advances, contours: [] }
  if (sides.some((side) => !side.d)) return null
  const direct = compatibleMasters(sides.map((side) => side.d), options)
  if (direct) return directGlyphMasters(advances, direct, sides, options)
  try {
    const glyphs = sides.map((side) => normalizedGlyph(side.d))
    options = { ...options, strokeParts: Boolean(options.debug) }
    // Fonts whose outlines are point-compatible (instances of one family):
    // the reference is one of the largest such group, and is paired with the
    // rest of its group point for point.
    const group = compatibleGroups(sides.map((side) => side.d), options)[0]
    const compatible = group.length > 1 ? group : null
    const order = gridReferenceOrder(glyphs, options.gridReference, compatible)
    const directWith = order.map((index) => Boolean(compatible?.includes(index) && compatible.includes(order[0])))
    if (order[0] !== 0) {
      // Built with another font as the reference, then put back in the
      // caller's order.
      const built = buildGlyphMastersGridFrom(order.map((index) => glyphs[index]), order.map((index) => advances[index]), options, directWith)
      if (!built) return null
      const back = order.map((_, slot) => order.indexOf(slot))
      return withGridDebug({
        advances,
        contours: built.contours.map((contour) => ({ ...contour, masters: back.map((at) => contour.masters[at]) }))
      }, built.pairings, order, options)
    }
    const built = buildGlyphMastersGridFrom(glyphs, advances, options, directWith)
    return built ? withGridDebug({ advances: built.advances, contours: built.contours }, built.pairings, order, options) : null
  } catch (error) {
    options.onError?.(error)
    return null
  }
}

function withGridDebug(result, pairings, order, options) {
  if (options.debug) result.debug = gridDebug(pairings, order)
  return result
}

// Which font of a grid the others are paired with. Every pairing runs through
// the reference, so two fonts that are alike but unlike the reference (the
// two-storey a of two serifs against a single-storey sans a) blend with each
// other through the reference's structure and pick up its cuts and retractions.
// The reference is the font whose filled shape (each glyph stretched to the
// same box) differs least from the others in all; the first font unless
// another one is clearly closer to the rest. `forced` (an index) overrides.
// `prefer`: the fonts the reference must be one of (a group of
// point-compatible ones, so their pairings with it are direct).
function gridReferenceOrder(glyphs, forced, prefer = null) {
  const order = glyphs.map((_, index) => index)
  let pick = 0
  if (Number.isInteger(forced) && forced >= 0 && forced < glyphs.length) pick = forced
  else if (forced !== 'first' && glyphs.length > 2) {
    const masks = glyphs.map((glyph) => fillMask(glyph))
    const pool = prefer ?? order
    if (masks.every(Boolean)) {
      const totals = masks.map((mask, i) => masks.reduce((sum, other, j) => sum + (i === j ? 0 : maskDistance(mask, other)), 0))
      const best = pool.reduce((a, b) => (totals[b] < totals[a] ? b : a))
      if (!pool.includes(0) || totals[best] < totals[0] * 0.8) pick = best
    } else if (!pool.includes(0)) {
      pick = pool[0]
    }
  }
  if (pick) {
    order.splice(pick, 1)
    order.unshift(pick)
  }
  return order
}

const fillMaskSize = 40

function fillMask(glyph) {
  const records = flattenGlyphParts(glyph)
  if (!records) return null
  const rings = records.map((record) => record.contour.points).filter((points) => points?.length > 2)
  if (!rings.length) return null
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  for (const ring of rings) for (const point of ring) {
    x1 = Math.min(x1, point.x); y1 = Math.min(y1, point.y); x2 = Math.max(x2, point.x); y2 = Math.max(y2, point.y)
  }
  if (!(x2 - x1 > 1e-6 && y2 - y1 > 1e-6)) return null
  const mask = new Uint8Array(fillMaskSize * fillMaskSize)
  for (let row = 0; row < fillMaskSize; row += 1) {
    const y = y1 + ((row + 0.5) / fillMaskSize) * (y2 - y1)
    const crossings = []
    for (const ring of rings) for (let k = 0; k < ring.length; k += 1) {
      const a = ring[k]
      const b = ring[(k + 1) % ring.length]
      if ((a.y <= y) === (b.y <= y)) continue
      crossings.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x))
    }
    crossings.sort((p, q) => p - q)
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      const from = Math.max(0, Math.ceil(((crossings[k] - x1) / (x2 - x1)) * fillMaskSize - 0.5))
      const to = Math.min(fillMaskSize - 1, Math.floor(((crossings[k + 1] - x1) / (x2 - x1)) * fillMaskSize - 0.5))
      for (let column = from; column <= to; column += 1) mask[row * fillMaskSize + column] = 1
    }
  }
  return mask
}

function maskDistance(a, b) {
  let count = 0
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) count += 1
  return count
}

// directWith[k]: font k is point-compatible with the reference (font 0).
function buildGlyphMastersGridFrom(glyphs, advances, options, directWith = []) {
  try {
    const reference = glyphs[0]
    const parts = [...reference.outers, ...reference.holes]
    const others = glyphs.slice(1)
    const built = others.map((other, k) => (directWith[k + 1] && directPairing(reference, other, options)) ||
      buildCompoundGlyphInterpolator(reference, other, options))
    const pairings = built.map((pairing) => pairing.pairs)
    // Every pairing kept the contours of the reference as they are: the cuts
    // are merged contour by contour.
    const plain = options.gridMerge !== 'walk' &&
      pairings.every((pairs) => pairs.length === parts.length && pairs.every((pair) => pair && parts.includes(pair.fromPart)))
    if (plain) {
      const contours = []
      for (const part of parts) {
        const own = pairings.map((pairs) => pairs.find((pair) => pair.fromPart === part))
        if (own.some((pair) => !pair)) return mergeWalks(reference, others, built, options, advances)
        const masters = mergeCurveAlignments(own)
        if (!masters) return mergeWalks(reference, others, built, options, advances)
        contours.push({ masters })
      }
      return { advances, contours, pairings: built }
    }
    return mergeWalks(reference, others, built, options, advances)
  } catch (error) {
    options.onError?.(error)
    return null
  }
}

// The general case of buildGlyphMastersGrid: some pairing cut a loop of the
// reference open, has a contour the reference lacks, or lacks one it has
// (see grid-structure.js).
function mergeWalks(reference, others, built, options, advances) {
  const context = skeletonContextForGlyph(reference)
  if (!context) return null
  const shapes = context.analysis.contours
  if (built.some((pairing) => !pairing.grid.originals || pairing.grid.originals.length !== shapes.length)) return null
  let merged = mergeGridStructure(shapes, built)
  let pairings = built
  if (merged.rerun) {
    // Pairings that cut the same loop at different places: all take the cut
    // of the first one.
    const again = built.map((pairing, index) => (merged.rerun.has(index)
      ? buildCompoundGlyphInterpolator(reference, others[index], { ...options, forceOpen: merged.rerun.get(index) })
      : pairing))
    merged = mergeGridStructure(shapes, again)
    if (merged.rerun) return null
    pairings = again
  }
  if (merged.contours.some((contour) => contour.masters.some((pieces) => (
    pieces.length !== contour.masters[0].length || pieces.some((piece) => piece.some((value) => !Number.isFinite(value)))
  )))) return null
  return { advances, contours: merged.contours, pairings }
}

// A two-axis variable font from four fonts at the corners of the design
// space: fonts = [A, B, A2, B2]; axis 0 runs A -> B, axis 1 runs A -> A2.
// With eight fonts, a cube of three axes: font i sits at the corner whose
// axis k is at its end when bit k of i is set ([A, B, A2, B2] at the start
// of axis 2, then the same four at its end).
// Axes are { tag, name, from?, to? } (see buildVariableFont): a weight axis
// can be { tag: 'wght', name: 'Weight', from: 400, to: 700 }.
// With three fonts [A, B, C] axis 0 runs A -> B and axis 1 runs A -> C, and
// the (1, 1) corner gets no delta of its own: the font draws
// A + x(B - A) + y(C - A), the barycentric blend on the triangle x + y <= 100
// (beyond it the outlines extrapolate).
// A character whose outlines cannot share one structure still gets a glyph
// that follows axis 0 only (listed in `flat`).
export function exportVariableFontGrid(fonts, {
  characters = defaultExportCharacters,
  ...options
} = {}) {
  if (![3, 4, 8].includes(fonts.length)) throw new Error('exportVariableFontGrid needs three, four or eight fonts')
  const wanted = [...new Set([...characters])]
  const entries = wanted.map((char, index) => {
    options.onProgress?.(index, wanted.length)
    return { char, glyph: buildGlyph(fonts, char, { ...options, unitsPerEm: 1000 }) }
  })
  options.onProgress?.(wanted.length, wanted.length)
  return variableFontFromGlyphs(fonts, entries, options)
}

// Compatible outlines of one character in two, three, four or eight fonts, as the
// previews and the export use them: buildGlyphMasters for two fonts (with
// `outers` and the `smooth` joints of every contour), buildGlyphMastersGrid
// for more, where a character whose outlines cannot share one structure
// follows the first axis only (`flat`). null when it cannot be built.
// options.debug: `debug` holds what the overlays draw and nothing else (see
// overlayDebug), so the result can be posted from a worker.
// char: one character, or for two fonts a pair [from, to]: the first font's
// `from` and the second font's `to` (see buildGlyphMasters).
export function buildGlyph(fonts, char, options = {}) {
  let glyph
  if (fonts.length === 2) {
    const [from, to] = Array.isArray(char) ? char : [char, char]
    glyph = buildGlyphMasters(fonts[0], fonts[1], from, { ...options, pairDetails: true }, to ?? from)
  } else if (Array.isArray(char)) {
    throw new Error('A pair of characters needs two fonts')
  } else {
    glyph = buildGlyphMastersGrid(fonts, char, options)
    if (!glyph) {
      const pair = buildGlyphMasters(fonts[0], fonts[1], char, options)
      glyph = pair ? firstAxisMasters(pair, fonts.length) : null
    }
  }
  if (glyph?.debug) glyph.debug = overlayDebug(glyph.debug)
  return glyph
}

// The part of a grid's debug data (gridDebug) the overlays draw, as plain
// data: centre lines, corners, matched anchors, the structure plan, the fitted
// placement and the compatible centre lines. Objects that were shared stay
// shared (a corner listed as unmatched is the corner of its contour).
export function overlayDebug(debug) {
  if (!debug) return null
  const seen = new Map()
  const once = (value, make) => {
    if (!value) return null
    if (!seen.has(value)) seen.set(value, make(value))
    return seen.get(value)
  }
  const point = (value) => (value ? { x: value.x, y: value.y } : null)
  const feature = (value) => once(value, (item) => ({ kind: item.kind, convex: item.convex, point: point(item.point) }))
  const analysis = (value) => once(value, (item) => ({
    skeleton: item.skeleton
      ? { branches: item.skeleton.branches.map((branch) => ({ id: branch.id, closed: branch.closed, points: branch.points.map(point) })) }
      : null,
    contours: item.contours.map((contour) => ({ features: contour.features.map(feature) }))
  }))
  const lines = (list) => list.map((item) => ({ ...item, points: item.points.map(point) }))
  const structure = (value) => (value ? {
    branchPairs: value.branchPairs.map((pair) => [...pair]),
    holePairs: value.holePairs.map((pair) => ({ from: pair.from, to: pair.to, fromCenter: point(pair.fromCenter), toCenter: point(pair.toCenter) })),
    ops: value.ops.map((op) => ({ type: op.type, side: op.side, a: point(op.a), b: point(op.b), center: point(op.center), target: point(op.target) })),
    retracting: value.retracting.map((stroke) => ({ side: stroke.side, tip: point(stroke.tip) })),
    strokes: value.strokes ? {
      anchors: value.strokes.anchors,
      parts: { from: lines(value.strokes.parts.from), to: lines(value.strokes.parts.to) },
      runs: { from: lines(value.strokes.runs.from), to: lines(value.strokes.runs.to) },
      tails: { from: lines(value.strokes.tails.from), to: lines(value.strokes.tails.to) },
      anchorPoints: value.strokes.anchorPoints.map((anchor) => ({ kind: anchor.kind, from: point(anchor.from), to: point(anchor.to) }))
    } : null
  } : null)
  const pairing = (value) => once(value, (item) => ({
    from: analysis(item.from),
    to: analysis(item.to),
    structure: structure(item.structure),
    alignment: item.alignment ? { kx: item.alignment.kx, ky: item.alignment.ky, ox: item.alignment.ox, oy: item.alignment.oy, fitted: Boolean(item.alignment.fitted) } : null,
    parts: item.parts.map((part) => (part ? {
      pairs: part.pairs.map((pair) => ({ from: feature(pair.from), to: feature(pair.to) })),
      unmatchedFrom: part.unmatchedFrom.map(feature),
      unmatchedTo: part.unmatchedTo.map(feature)
    } : null))
  }))
  return {
    reference: debug.reference,
    fonts: debug.fonts.map(analysis),
    pairings: debug.pairings.map(pairing),
    skeleton: debug.skeleton.map((stroke) => ({ closed: stroke.closed, masters: stroke.masters.map((master) => (master ? master.map(point) : master)) }))
  }
}

// What a page needs of a font without parsing it: the size of its em, its
// vertical metrics and its variation axes.
export function fontMetrics(font) {
  return {
    unitsPerEm: font.unitsPerEm,
    ascender: font.ascender,
    descender: font.descender,
    axes: fontVariationAxes((font.slantOf ?? font).source ?? font.slantOf ?? font),
    location: (font.slantOf ?? font).location ?? null,
    slant: font.slant ?? 0
  }
}

// The glyphs of a line of text, each in its own coordinates (y down, origin
// on the baseline, `unitsPerEm` units per em, 1000 by default):
// [{ char, d, bounds, advance, layoutAdvance, kerning, missing }].
// d: the outline as the font has it (fill it with the non-zero rule), '' for
// a space; bounds: the box of its points or null; advance: as the masters
// have it; layoutAdvance and kerning (before this glyph): as textPath sets a
// line; missing: the font has no glyph for the character.
export function textGlyphs(font, text, { unitsPerEm = 1000 } = {}) {
  const scale = unitsPerEm / font.unitsPerEm
  let previous = null
  return [...text].map((char) => {
    const glyph = font.charToGlyph(char)
    const kerning = previous ? font.getKerningValue(previous, glyph) * scale : 0
    previous = glyph
    const commands = char.trim() ? glyph.getPath(0, 0, font.unitsPerEm).commands : []
    const box = commands.length ? commandBounds(commands) : null
    return {
      char,
      d: commands.length ? pathDataFromCommands(commands, scale, 0, 0) : '',
      bounds: box ? { x1: box.x1 * scale, y1: box.y1 * scale, x2: box.x2 * scale, y2: box.y2 * scale } : null,
      advance: (glyph.advanceWidth ?? font.unitsPerEm / 2) * scale,
      layoutAdvance: (glyph.advanceWidth || font.unitsPerEm * 0.35) * scale,
      kerning,
      missing: Boolean(glyph.index === 0 && char !== '\u0000' && char.trim())
    }
  })
}

const defaultGridAxes = [{ tag: 'MRPH', name: 'Morph' }, { tag: 'MRP2', name: 'Morph 2' }, { tag: 'MRP3', name: 'Morph 3' }]

// The masters of a glyph that follows the first axis only: master i is the
// first font when bit 0 of i is clear, the second when it is set.
function firstAxisMasters(pair, count) {
  const pick = (values) => Array.from({ length: count }, (_, index) => values[index & 1])
  const flat = {
    flat: true,
    advances: pick(pair.advances),
    contours: pair.contours.map((contour) => ({ masters: pick(contour.masters) }))
  }
  if (pair.debug) {
    flat.debug = {
      reference: 0,
      fonts: pick(pair.debug.fonts),
      // Only the second font was paired; the others repeat the two.
      pairings: Array.from({ length: count }, (_, index) => (index === 1 ? pair.debug.pairings[1] : null)),
      skeleton: pair.debug.skeleton.map((stroke) => ({ ...stroke, masters: pick(stroke.masters) }))
    }
  }
  return flat
}

// Compatible outlines for every character of a text in three, four or eight fonts
// (see exportVariableFontGrid for the order; blend three with { weights }). A character whose outlines
// cannot share one structure follows the first axis only; one a font lacks
// is null. options.debug gives every glyph its `debug` (see gridDebug).
export function buildTextMastersGrid(fonts, text, options = {}) {
  const cache = new Map()
  return [...text].map((char) => {
    if (!cache.has(char)) {
      let masters = buildGlyphMastersGrid(fonts, char, options)
      if (!masters) {
        const pair = buildGlyphMasters(fonts[0], fonts[1], char, options)
        masters = pair ? firstAxisMasters(pair, fonts.length) : null
      }
      cache.set(char, masters)
    }
    return cache.get(char)
  })
}
