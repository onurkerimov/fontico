import { useEffect, useMemo, useRef, useState } from 'react'
import flubber from 'flubber'
import paper from 'paper'
import {
  AlertTriangle,
  ArrowDownToLine,
  Cloud,
  FileText,
  Info,
  RefreshCcw,
  Search,
  Settings,
  Shuffle,
  Upload,
  X,
  ZoomIn,
} from 'lucide-react'
import * as opentype from 'opentype.js'
import './App.css'
import { bundledGoogleFonts } from './google-fonts-catalog'

const { interpolate, splitPathString } = flubber

type FontSlot = 'A' | 'B'
type MorphMode = 'union' | 'raw'
type PointMappingMode =
  | 'flubber'
  | 'arc'
  | 'feature'
  | 'curvature'
  | 'extrema'
  | 'procrustes'
  | 'dtw'
  | 'hybrid'

type LoadedFont = {
  id: string
  fileName: string
  format: string
  source: 'google' | 'upload'
  font: opentype.Font
}

type GoogleFontOption = {
  id: string
  family: string
  category: string
  directory?: string
  fileName?: string
  license?: string
  popularity?: number
  subsets?: string[]
  axes?: string[]
}

type GlyphPath = {
  d: string
  commandCount: number
  contourCount: number
  missing: boolean
  bounds: { x1: number; y1: number; x2: number; y2: number }
}

type TextPath = GlyphPath & {
  glyphs: GlyphPath[]
  text: string
}

type PathCommand = {
  type: string
  x?: number
  y?: number
  x1?: number
  y1?: number
  x2?: number
  y2?: number
}

type ShapePart = {
  d: string
  area: number
  center: paper.Point
}

type NormalizedGlyph = {
  d: string
  outers: ShapePart[]
  holes: ShapePart[]
  contourCount: number
  holeCount: number
}

type ShapeMatch = {
  from: ShapePart
  to: ShapePart
}

type MorphGlyphFrame = {
  fills: string[]
  holes: string[]
}

type MorphFrame = {
  glyphs: MorphGlyphFrame[]
}

type CompoundGlyphInterpolator = {
  interpolate: (amount: number) => MorphGlyphFrame
  diagnostics: {
    mapper: PointMappingMode
    partCount: number
    pointCount: number | null
    anchorCount: number | null
    averageCost: number | null
  }
}

type TextInterpolator = {
  interpolate: (amount: number) => MorphFrame
  diagnostics: CompoundGlyphInterpolator['diagnostics']
}

type SamplePoint = {
  x: number
  y: number
}

type SampledRing = {
  points: SamplePoint[]
  features: number[]
}

type RingAlignment = {
  reversed: boolean
  offset: number
  cost: number
  points: SamplePoint[]
  fromPoints?: SamplePoint[]
  anchors?: number
}

type FontComboboxRow =
  | {
      type: 'category'
      key: string
      category: string
      height: number
    }
  | {
      type: 'font'
      key: string
      font: GoogleFontOption
      optionIndex: number
      height: number
    }

const samples = ['A', 'g', 'Fontico', 'Morph', 'Hello world']
const supportedExtensions = new Set(['ttf', 'otf', 'woff'])
const canvasSize = 1000
const glyphBox = 760
const customPointCount = 96
const fontComboboxCategoryHeight = 28
const fontComboboxOptionHeight = 78
const fontComboboxViewportHeight = 390
const fontComboboxOverscan = 4
const googleFontCategoryOrder = ['Sans Serif', 'Serif', 'Display', 'Handwriting', 'Monospace']
const fallbackGoogleFonts: GoogleFontOption[] = [
  { id: 'inter', family: 'Inter', category: 'Sans Serif', directory: 'inter', fileName: 'Inter[opsz,wght].ttf' },
  { id: 'roboto', family: 'Roboto', category: 'Sans Serif', directory: 'roboto', fileName: 'Roboto[wdth,wght].ttf' },
  { id: 'open-sans', family: 'Open Sans', category: 'Sans Serif', directory: 'opensans', fileName: 'OpenSans[wdth,wght].ttf' },
  { id: 'source-sans-3', family: 'Source Sans 3', category: 'Sans Serif', directory: 'sourcesans3', fileName: 'SourceSans3[wght].ttf' },
  { id: 'work-sans', family: 'Work Sans', category: 'Sans Serif', directory: 'worksans', fileName: 'WorkSans[wght].ttf' },
  { id: 'montserrat', family: 'Montserrat', category: 'Sans Serif', directory: 'montserrat', fileName: 'Montserrat[wght].ttf' },
  { id: 'raleway', family: 'Raleway', category: 'Sans Serif', directory: 'raleway', fileName: 'Raleway[wght].ttf' },
  { id: 'nunito', family: 'Nunito', category: 'Sans Serif', directory: 'nunito', fileName: 'Nunito[wght].ttf' },
  { id: 'karla', family: 'Karla', category: 'Sans Serif', directory: 'karla', fileName: 'Karla[wght].ttf' },
  { id: 'lora', family: 'Lora', category: 'Serif', directory: 'lora', fileName: 'Lora[wght].ttf' },
  { id: 'merriweather', family: 'Merriweather', category: 'Serif', directory: 'merriweather', fileName: 'Merriweather[opsz,wdth,wght].ttf' },
  { id: 'playfair-display', family: 'Playfair Display', category: 'Serif', directory: 'playfairdisplay', fileName: 'PlayfairDisplay[wght].ttf' },
  { id: 'source-serif-4', family: 'Source Serif 4', category: 'Serif', directory: 'sourceserif4', fileName: 'SourceSerif4[opsz,wght].ttf' },
  { id: 'bitter', family: 'Bitter', category: 'Serif', directory: 'bitter', fileName: 'Bitter[wght].ttf' },
  { id: 'crimson-pro', family: 'Crimson Pro', category: 'Serif', directory: 'crimsonpro', fileName: 'CrimsonPro[wght].ttf' },
  { id: 'dm-serif-display', family: 'DM Serif Display', category: 'Display', directory: 'dmserifdisplay', fileName: 'DMSerifDisplay-Regular.ttf' },
  { id: 'oswald', family: 'Oswald', category: 'Display', directory: 'oswald', fileName: 'Oswald[wght].ttf' },
  { id: 'space-mono', family: 'Space Mono', category: 'Monospace', directory: 'spacemono', fileName: 'SpaceMono-Regular.ttf' },
]
const curatedGoogleFontMetadata = new Map(fallbackGoogleFonts.map((font) => [font.id, font]))
const bundledGoogleFontOptions: GoogleFontOption[] = bundledGoogleFonts.map((font) => ({
  ...font,
  directory: curatedGoogleFontMetadata.get(font.id)?.directory ?? font.directory,
  fileName: curatedGoogleFontMetadata.get(font.id)?.fileName ?? font.fileName,
  license: curatedGoogleFontMetadata.get(font.id)?.license,
  subsets: [...font.subsets],
  axes: 'axes' in font ? [...font.axes] : undefined,
}))

function fileFormat(fileName: string) {
  return fileName.split('.').pop()?.toLowerCase() || ''
}

function googleFontDirectory(family: string) {
  return family.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

function googleCategoryRank(category: string) {
  const index = googleFontCategoryOrder.indexOf(category)
  return index === -1 ? googleFontCategoryOrder.length : index
}

function googleFontRawUrl(option: GoogleFontOption, license = 'ofl') {
  if (!option.directory || !option.fileName) return null
  return `https://raw.githubusercontent.com/google/fonts/main/${license}/${option.directory}/${encodeURIComponent(option.fileName)}`
}

function googleFontPreviewUrl(font: GoogleFontOption) {
  return `https://fonts.grida.co/svg/${font.directory ?? googleFontDirectory(font.family)}.svg`
}

function fontComboboxRowLayout(rows: FontComboboxRow[]) {
  let totalHeight = 0
  const rowOffsets = rows.map((row) => {
    const offset = totalHeight
    totalHeight += row.height
    return offset
  })

  return { rowOffsets, totalHeight }
}

function fallbackGoogleFontFileName(option: GoogleFontOption) {
  const stem = option.family.replace(/[^a-z0-9]+/gi, '')
  const axes = option.axes?.filter((axis) => axis !== 'ital') ?? []

  if (axes.length) return `${stem}[${axes.join(',')}].ttf`
  return `${stem}-Regular.ttf`
}

async function fetchGoogleFontFile(option: GoogleFontOption) {
  const resolved = {
    ...option,
    directory: option.directory ?? googleFontDirectory(option.family),
    fileName: option.fileName ?? fallbackGoogleFontFileName(option),
  }
  const licenses = option.license ? [option.license] : ['ofl', 'apache', 'ufl']

  for (const license of licenses) {
    const url = googleFontRawUrl(resolved, license)
    if (!url) continue

    try {
      const response = await fetch(url)
      if (!response.ok) continue
      return { buffer: await response.arrayBuffer(), fileName: resolved.fileName }
    } catch {
      // Try the next known google/fonts license bucket.
    }
  }

  throw new Error(`No parseable TTF found for ${option.family}`)
}

function formatNumber(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function fileSafeText(value: string) {
  return value.trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'text'
}

function commandBounds(commands: PathCommand[]) {
  const xs: number[] = []
  const ys: number[] = []

  commands.forEach((command) => {
    ;(['x', 'x1', 'x2'] as const).forEach((key) => {
      if (typeof command[key] === 'number') xs.push(command[key])
    })
    ;(['y', 'y1', 'y2'] as const).forEach((key) => {
      if (typeof command[key] === 'number') ys.push(command[key])
    })
  })

  if (!xs.length || !ys.length) {
    return { x1: 0, y1: 0, x2: canvasSize, y2: canvasSize }
  }

  return {
    x1: Math.min(...xs),
    y1: Math.min(...ys),
    x2: Math.max(...xs),
    y2: Math.max(...ys),
  }
}

function transformPoint(
  x: number | undefined,
  y: number | undefined,
  scale: number,
  tx: number,
  ty: number,
) {
  return {
    x: formatNumber((x ?? 0) * scale + tx),
    y: formatNumber((y ?? 0) * scale + ty),
  }
}

function pathDataFromCommands(commands: PathCommand[], scale: number, tx: number, ty: number) {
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

function transformForBounds(bounds: GlyphPath['bounds']) {
  const width = Math.max(bounds.x2 - bounds.x1, 1)
  const height = Math.max(bounds.y2 - bounds.y1, 1)
  const scale = Math.min(glyphBox / width, glyphBox / height)

  return {
    scale,
    tx: (canvasSize - width * scale) / 2 - bounds.x1 * scale,
    ty: (canvasSize - height * scale) / 2 - bounds.y1 * scale,
  }
}

function textPath(loaded: LoadedFont | null, text: string): TextPath | null {
  if (!loaded || !text.trim()) return null

  const chars = [...text].slice(0, 80)
  const glyphCommands: PathCommand[][] = []
  const allCommands: PathCommand[] = []
  let missing = false
  let cursor = 0
  let previousGlyph: opentype.Glyph | null = null

  for (const char of chars) {
    const glyph = loaded.font.charToGlyph(char)
    if (glyph.index === 0 && char !== '\u0000' && char.trim()) missing = true
    if (previousGlyph) cursor += loaded.font.getKerningValue(previousGlyph, glyph)

    const commands = char.trim()
      ? (glyph.getPath(cursor, 0, loaded.font.unitsPerEm).commands as PathCommand[])
      : []

    glyphCommands.push(commands)
    allCommands.push(...commands)
    cursor += glyph.advanceWidth || loaded.font.unitsPerEm * 0.35
    previousGlyph = glyph
  }

  if (!allCommands.length) return null

  const bounds = commandBounds(allCommands)
  const transform = transformForBounds(bounds)
  const glyphs = glyphCommands
    .filter((commands) => commands.length)
    .map((commands) => {
      const d = pathDataFromCommands(commands, transform.scale, transform.tx, transform.ty)
      const glyphBounds = commandBounds(commands)

      return {
        d,
        bounds: {
          x1: glyphBounds.x1 * transform.scale + transform.tx,
          y1: glyphBounds.y1 * transform.scale + transform.ty,
          x2: glyphBounds.x2 * transform.scale + transform.tx,
          y2: glyphBounds.y2 * transform.scale + transform.ty,
        },
        missing: false,
        commandCount: commands.length,
        contourCount: commands.filter((command) => command.type === 'M').length,
      }
    })
  const d = glyphs.map((glyph) => glyph.d).join(' ')

  return {
    d,
    bounds,
    missing,
    commandCount: allCommands.length,
    contourCount: allCommands.filter((command) => command.type === 'M').length,
    glyphs,
    text: chars.join(''),
  }
}

function ghostGlyphFor(glyph: GlyphPath): GlyphPath {
  const center = new paper.Point(
    (glyph.bounds.x1 + glyph.bounds.x2) / 2,
    (glyph.bounds.y1 + glyph.bounds.y2) / 2,
  )
  const d = circlePath(center, 1.5)

  return {
    d,
    bounds: {
      x1: center.x - 1.5,
      y1: center.y - 1.5,
      x2: center.x + 1.5,
      y2: center.y + 1.5,
    },
    missing: false,
    commandCount: 6,
    contourCount: 1,
  }
}

function circlePath(center: paper.Point, radius: number) {
  const k = radius * 0.5522847498
  const cx = center.x
  const cy = center.y

  return [
    `M${formatNumber(cx - radius)} ${formatNumber(cy)}`,
    `C${formatNumber(cx - radius)} ${formatNumber(cy - k)} ${formatNumber(cx - k)} ${formatNumber(cy - radius)} ${formatNumber(cx)} ${formatNumber(cy - radius)}`,
    `C${formatNumber(cx + k)} ${formatNumber(cy - radius)} ${formatNumber(cx + radius)} ${formatNumber(cy - k)} ${formatNumber(cx + radius)} ${formatNumber(cy)}`,
    `C${formatNumber(cx + radius)} ${formatNumber(cy + k)} ${formatNumber(cx + k)} ${formatNumber(cy + radius)} ${formatNumber(cx)} ${formatNumber(cy + radius)}`,
    `C${formatNumber(cx - k)} ${formatNumber(cy + radius)} ${formatNumber(cx - radius)} ${formatNumber(cy + k)} ${formatNumber(cx - radius)} ${formatNumber(cy)}`,
    'Z',
  ].join(' ')
}

function createPart(path: paper.PathItem, clockwise = true): ShapePart {
  const pathWithArea = path as paper.PathItem & { area: number }
  const oriented = path.clone({ insert: false }) as paper.PathItem & { clockwise?: boolean }

  if (typeof oriented.clockwise === 'boolean') {
    oriented.clockwise = clockwise
  }

  return {
    d: oriented.pathData,
    area: Math.abs(pathWithArea.area),
    center: path.bounds.center.clone(),
  }
}

function childrenFromItem(item: paper.PathItem) {
  if ('children' in item && item.children?.length) {
    return [...item.children] as paper.PathItem[]
  }

  return splitPathString(item.pathData)
    .map((pathData) => new paper.CompoundPath(pathData))
    .flatMap((path) => (path.children?.length ? [...path.children] : [path])) as paper.PathItem[]
}

function classifyParts(paths: paper.Path[]) {
  const contours = paths.map((path, index) => ({
    index,
    path,
    absArea: Math.abs(path.area),
    center: path.bounds.center.clone(),
  }))

  const outers: paper.Path[] = []
  const holes: paper.Path[] = []

  for (const contour of contours) {
    const containerDepth = contours.filter((other) => {
      return (
        other.index !== contour.index &&
        other.absArea > contour.absArea &&
        other.path.contains(contour.center)
      )
    }).length

    if (containerDepth % 2 === 0) {
      outers.push(contour.path)
    } else {
      holes.push(contour.path)
    }
  }

  return { outers, holes }
}

function normalizeGlyph(pathData: string, mode: MorphMode): NormalizedGlyph {
  const scope = new paper.PaperScope()
  scope.setup(new scope.Size(canvasSize, canvasSize))

  try {
    const compound = new scope.CompoundPath(pathData)
    const children = [...compound.children] as paper.Path[]

    if (!children.length) {
      const fallback = new scope.Path(pathData)
      const fallbackPart = createPart(fallback, true)
      return {
        d: fallbackPart.d,
        outers: [fallbackPart],
        holes: [],
        contourCount: 1,
        holeCount: 0,
      }
    }

    const { outers: rawOuters, holes: rawHoles } = classifyParts(
      children.map((child) => child.clone({ insert: false }) as paper.Path),
    )

    if (!rawOuters.length) {
      return {
        d: pathData,
        outers: [createPart(children[0], true)],
        holes: [],
        contourCount: children.length,
        holeCount: 0,
      }
    }

    let outerItems: paper.PathItem[] = rawOuters

    if (mode === 'union') {
      let unioned = rawOuters[0].clone({ insert: false }) as paper.PathItem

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
      holeCount: holeParts.length,
    }
  } catch {
    const fallbackCenter = new paper.Point(canvasSize / 2, canvasSize / 2)
    const fallbackPart = { d: pathData || circlePath(fallbackCenter, 2), area: 1, center: fallbackCenter }
    return {
      d: fallbackPart.d,
      outers: [fallbackPart],
      holes: [],
      contourCount: 1,
      holeCount: 0,
    }
  } finally {
    scope.project.remove()
  }
}

function matchShapeParts(fromParts: ShapePart[], toParts: ShapePart[]) {
  const matches: ShapeMatch[] = []
  const usedFrom = new Set<number>()
  const usedTo = new Set<number>()
  const pairCosts = fromParts.flatMap((from, fromIndex) =>
    toParts.map((to, toIndex) => {
      const distance = from.center.getDistance(to.center) / canvasSize
      const areaRatio = Math.abs(Math.log((from.area + 1) / (to.area + 1)))
      return { fromIndex, toIndex, cost: distance + areaRatio * 0.18 }
    }),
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
      matches.push({
        from,
        to: { d: circlePath(from.center, 1.5), area: 1, center: from.center },
      })
    }
  })

  toParts.forEach((to, toIndex) => {
    if (!usedTo.has(toIndex)) {
      matches.push({
        from: { d: circlePath(to.center, 1.5), area: 1, center: to.center },
        to,
      })
    }
  })

  return matches
}

function pointDistanceSquared(a: SamplePoint, b: SamplePoint) {
  const dx = a.x - b.x
  const dy = a.y - b.y
  return dx * dx + dy * dy
}

function paperItemFromPath(scope: paper.PaperScope, pathData: string): paper.PathItem {
  const compound = new scope.CompoundPath(pathData)

  if (compound.children.length === 1) {
    return compound.children[0].clone({ insert: false }) as paper.PathItem
  }

  return compound
}

function featureScores(points: SamplePoint[]) {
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

function curvatureScores(points: SamplePoint[]) {
  return points.map((point, index) => {
    const prev = points[(index - 1 + points.length) % points.length]
    const next = points[(index + 1) % points.length]
    const prevVector = { x: point.x - prev.x, y: point.y - prev.y }
    const nextVector = { x: next.x - point.x, y: next.y - point.y }
    const prevLength = Math.hypot(prevVector.x, prevVector.y) || 1
    const nextLength = Math.hypot(nextVector.x, nextVector.y) || 1
    const cosine = Math.max(
      -1,
      Math.min(1, (prevVector.x * nextVector.x + prevVector.y * nextVector.y) / (prevLength * nextLength)),
    )

    return (1 - cosine) / 2
  })
}

function sampleRing(pathData: string, pointCount: number): SampledRing {
  const scope = new paper.PaperScope()
  scope.setup(new scope.Size(canvasSize, canvasSize))

  try {
    const item = paperItemFromPath(scope, pathData) as paper.PathItem & {
      getPointAt: (offset: number) => paper.Point | null
      length: number
    }
    const length = Math.max(item.length || 0, 1)
    const points = Array.from({ length: pointCount }, (_, index) => {
      const point = item.getPointAt((length * index) / pointCount) || item.bounds.center
      return { x: point.x, y: point.y }
    })

    return { points, features: featureScores(points) }
  } catch {
    const center = new paper.Point(canvasSize / 2, canvasSize / 2)
    const fallback = circlePath(center, 1.5)
    return sampleRing(fallback, pointCount)
  } finally {
    scope.project.remove()
  }
}

function alignRings(from: SampledRing, to: SampledRing): RingAlignment {
  let best = {
    reversed: false,
    offset: 0,
    cost: Number.POSITIVE_INFINITY,
    points: to.points,
  }

  for (const reversed of [false, true]) {
    const points = reversed ? [...to.points].reverse() : to.points

    for (let offset = 0; offset < points.length; offset += 1) {
      let cost = 0

      for (let index = 0; index < from.points.length; index += 1) {
        const targetIndex = (index + offset) % points.length
        const distance = pointDistanceSquared(from.points[index], points[targetIndex])
        cost += distance
      }

      if (cost < best.cost) {
        best = {
          reversed,
          offset,
          cost,
          points: from.points.map((_, index) => points[(index + offset) % points.length]),
        }
      }
    }
  }

  return best
}

function circularDistance(a: number, b: number, length: number) {
  const direct = Math.abs(a - b)
  return Math.min(direct, length - direct)
}

function nearestPointIndex(points: SamplePoint[], target: SamplePoint) {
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

function prominentAnchorIndices(ring: SampledRing) {
  const points = ring.points
  const extremaTargets = [
    points.reduce((best, point) => (point.x < best.x ? point : best), points[0]),
    points.reduce((best, point) => (point.x > best.x ? point : best), points[0]),
    points.reduce((best, point) => (point.y < best.y ? point : best), points[0]),
    points.reduce((best, point) => (point.y > best.y ? point : best), points[0]),
  ]
  const anchorSet = new Set(extremaTargets.map((target) => nearestPointIndex(points, target)))
  const minimumGap = Math.max(4, Math.floor(points.length / 18))
  const cornerCandidates = ring.features
    .map((score, index) => ({ score, index }))
    .filter(({ score }) => score >= 0.58)
    .sort((a, b) => b.score - a.score)

  for (const candidate of cornerCandidates) {
    const farEnough = [...anchorSet].every((anchor) => {
      return circularDistance(anchor, candidate.index, points.length) >= minimumGap
    })

    if (farEnough) {
      anchorSet.add(candidate.index)
    }

    if (anchorSet.size >= 10) break
  }

  return [...anchorSet].sort((a, b) => a - b)
}

function anchorPairCost(
  fromRing: SampledRing,
  toRing: SampledRing,
  fromAnchors: number[],
  toAnchors: number[],
  offset: number,
) {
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

function bestAnchorPairs(fromRing: SampledRing, toRing: SampledRing) {
  const fromAll = prominentAnchorIndices(fromRing)
  const toAll = prominentAnchorIndices(toRing)
  const count = Math.min(fromAll.length, toAll.length, 8)

  if (count < 2) return null

  const strongest = (ring: SampledRing, anchors: number[]) => {
    return anchors
      .map((index) => ({ index, score: ring.features[index] }))
      .sort((a, b) => b.score - a.score)
      .slice(0, count)
      .map(({ index }) => index)
      .sort((a, b) => a - b)
  }

  const fromAnchors = strongest(fromRing, fromAll)
  let best = {
    cost: Number.POSITIVE_INFINITY,
    fromAnchors,
    toAnchors: strongest(toRing, toAll),
    toPoints: toRing.points,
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
          toPoints: targetRing.points,
        }
      }
    }
  }

  return best
}

function pointsBetween(points: SamplePoint[], start: number, end: number) {
  const result: SamplePoint[] = []
  let index = start

  while (index !== end) {
    result.push(points[index])
    index = (index + 1) % points.length
  }

  return result
}

function resampleOpenPolyline(points: SamplePoint[], count: number) {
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
      y: start.y + (end.y - start.y) * t,
    }
  })
}

function alignRingsByPointyAnchors(fromRing: SampledRing, toRing: SampledRing): RingAlignment {
  const pairs = bestAnchorPairs(fromRing, toRing)
  if (!pairs) return alignRings(fromRing, toRing)

  return alignRingsByAnchorPairs(
    fromRing,
    pairs.toPoints,
    pairs.fromAnchors.map((fromAnchor, index) => ({ from: fromAnchor, to: pairs.toAnchors[index] })),
    pairs.cost,
  )
}

function alignRingsByAnchorPairs(
  fromRing: SampledRing,
  toPoints: SamplePoint[],
  pairs: Array<{ from: number; to: number }>,
  anchorCost = 0,
): RingAlignment {
  const sortedPairs = [...pairs].sort((a, b) => a.from - b.from)
  const alignedFrom: SamplePoint[] = []
  const alignedTo: SamplePoint[] = []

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
    anchors: sortedPairs.length,
  }
}

function extremaAnchorPairs(fromRing: SampledRing, toRing: SampledRing) {
  const extremaTargets = (points: SamplePoint[]) => ({
    left: points.reduce((best, point) => (point.x < best.x ? point : best), points[0]),
    right: points.reduce((best, point) => (point.x > best.x ? point : best), points[0]),
    top: points.reduce((best, point) => (point.y < best.y ? point : best), points[0]),
    bottom: points.reduce((best, point) => (point.y > best.y ? point : best), points[0]),
  })
  const fromTargets = extremaTargets(fromRing.points)
  const toTargets = extremaTargets(toRing.points)

  return (['left', 'right', 'top', 'bottom'] as const)
    .map((key) => ({
      from: nearestPointIndex(fromRing.points, fromTargets[key]),
      to: nearestPointIndex(toRing.points, toTargets[key]),
    }))
    .filter((pair, index, pairs) => {
      return pairs.findIndex((candidate) => candidate.from === pair.from && candidate.to === pair.to) === index
    })
}

function alignRingsByExtrema(fromRing: SampledRing, toRing: SampledRing): RingAlignment {
  const pairs = extremaAnchorPairs(fromRing, toRing)
  if (pairs.length < 2) return alignRings(fromRing, toRing)
  return alignRingsByAnchorPairs(fromRing, toRing.points, pairs)
}

function curvatureAnchorIndices(ring: SampledRing) {
  const curvature = curvatureScores(ring.points)
  const minimumGap = Math.max(4, Math.floor(ring.points.length / 16))
  const anchors: number[] = []

  curvature
    .map((score, index) => ({ score, index }))
    .filter(({ score }) => score >= 0.22)
    .sort((a, b) => b.score - a.score)
    .forEach((candidate) => {
      const farEnough = anchors.every((anchor) => circularDistance(anchor, candidate.index, ring.points.length) >= minimumGap)
      if (farEnough && anchors.length < 10) anchors.push(candidate.index)
    })

  return anchors.sort((a, b) => a - b)
}

function bestCurvaturePairs(fromRing: SampledRing, toRing: SampledRing) {
  const fromAnchors = curvatureAnchorIndices(fromRing)
  const toAnchors = curvatureAnchorIndices(toRing)
  const count = Math.min(fromAnchors.length, toAnchors.length, 8)

  if (count < 2) return null

  const strongest = (ring: SampledRing, anchors: number[]) => {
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
    toPoints: toRing.points,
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
          toPoints: targetRing.points,
        }
      }
    }
  }

  return best
}

function alignRingsByCurvature(fromRing: SampledRing, toRing: SampledRing): RingAlignment {
  const pairs = bestCurvaturePairs(fromRing, toRing)
  if (!pairs) return alignRings(fromRing, toRing)
  return alignRingsByAnchorPairs(
    fromRing,
    pairs.toPoints,
    pairs.fromAnchors.map((fromAnchor, index) => ({ from: fromAnchor, to: pairs.toAnchors[index] })),
    pairs.cost,
  )
}

function normalizedPoints(points: SamplePoint[]) {
  const center = points.reduce(
    (sum, point) => ({ x: sum.x + point.x / points.length, y: sum.y + point.y / points.length }),
    { x: 0, y: 0 },
  )
  const averageRadius = points.reduce((sum, point) => sum + Math.hypot(point.x - center.x, point.y - center.y), 0) / points.length || 1

  return points.map((point) => ({
    x: (point.x - center.x) / averageRadius,
    y: (point.y - center.y) / averageRadius,
  }))
}

function alignRingsByProcrustes(fromRing: SampledRing, toRing: SampledRing): RingAlignment {
  const normalizedFrom = normalizedPoints(fromRing.points)
  let best: RingAlignment = {
    reversed: false,
    offset: 0,
    cost: Number.POSITIVE_INFINITY,
    points: toRing.points,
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
          points: fromRing.points.map((_, index) => targetPoints[(index + offset) % targetPoints.length]),
        }
      }
    }
  }

  return best
}

function dtwAlign(fromPoints: SamplePoint[], toPoints: SamplePoint[], fromScores?: number[], toScores?: number[]) {
  const rows = fromPoints.length
  const cols = toPoints.length
  const costs = Array.from({ length: rows }, () => Array<number>(cols).fill(Number.POSITIVE_INFINITY))
  const previous = Array.from({ length: rows }, () => Array<[number, number] | null>(cols).fill(null))

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const featureCost = fromScores && toScores ? Math.abs(fromScores[row] - toScores[col]) * 4500 : 0
      const local = pointDistanceSquared(fromPoints[row], toPoints[col]) + featureCost
      const candidates: Array<[number, number, number]> = [
        [row - 1, col, row > 0 ? costs[row - 1][col] : Number.POSITIVE_INFINITY],
        [row, col - 1, col > 0 ? costs[row][col - 1] : Number.POSITIVE_INFINITY],
        [row - 1, col - 1, row > 0 && col > 0 ? costs[row - 1][col - 1] : Number.POSITIVE_INFINITY],
      ]
      const bestPrev = row === 0 && col === 0
        ? null
        : candidates.reduce((best, candidate) => (candidate[2] < best[2] ? candidate : best), candidates[0])

      costs[row][col] = local + (bestPrev ? bestPrev[2] : 0)
      previous[row][col] = bestPrev ? [bestPrev[0], bestPrev[1]] : null
    }
  }

  const fromAligned: SamplePoint[] = []
  const toAligned: SamplePoint[] = []
  let row = rows - 1
  let col = cols - 1

  while (row >= 0 && col >= 0) {
    fromAligned.push(fromPoints[row])
    toAligned.push(toPoints[col])
    const prev = previous[row][col]
    if (!prev) break
    row = prev[0]
    col = prev[1]
  }

  return {
    cost: costs[rows - 1][cols - 1],
    fromPoints: fromAligned.reverse(),
    points: toAligned.reverse(),
  }
}

function alignRingsByDtw(fromRing: SampledRing, toRing: SampledRing, useFeatures = false): RingAlignment {
  let best: RingAlignment = {
    reversed: false,
    offset: 0,
    cost: Number.POSITIVE_INFINITY,
    points: toRing.points,
    fromPoints: fromRing.points,
  }
  const offsetStep = 4

  for (const reversed of [false, true]) {
    const targetPoints = reversed ? [...toRing.points].reverse() : toRing.points
    const targetFeatures = reversed ? [...toRing.features].reverse() : toRing.features

    for (let offset = 0; offset < targetPoints.length; offset += offsetStep) {
      const rotatedPoints = targetPoints.map((_, index) => targetPoints[(index + offset) % targetPoints.length])
      const rotatedFeatures = targetFeatures.map((_, index) => targetFeatures[(index + offset) % targetFeatures.length])
      const alignment = dtwAlign(
        fromRing.points,
        rotatedPoints,
        useFeatures ? fromRing.features : undefined,
        useFeatures ? rotatedFeatures : undefined,
      )

      if (alignment.cost < best.cost) {
        best = {
          reversed,
          offset,
          cost: alignment.cost,
          fromPoints: alignment.fromPoints,
          points: alignment.points,
        }
      }
    }
  }

  return best
}

function tangentScore(points: SamplePoint[], index: number) {
  const prev = points[(index - 1 + points.length) % points.length]
  const next = points[(index + 1) % points.length]
  return Math.atan2(next.y - prev.y, next.x - prev.x)
}

function angleDistance(a: number, b: number) {
  const diff = Math.abs(a - b) % (Math.PI * 2)
  return Math.min(diff, Math.PI * 2 - diff)
}

function alignRingsByHybrid(fromRing: SampledRing, toRing: SampledRing): RingAlignment {
  const normalizedFrom = normalizedPoints(fromRing.points)
  let best: RingAlignment = {
    reversed: false,
    offset: 0,
    cost: Number.POSITIVE_INFINITY,
    points: toRing.points,
  }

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
          points: fromRing.points.map((_, index) => targetPoints[(index + offset) % targetPoints.length]),
        }
      }
    }
  }

  return best
}

function ringToPath(points: SamplePoint[]) {
  if (!points.length) return ''

  return [
    `M${formatNumber(points[0].x)} ${formatNumber(points[0].y)}`,
    ...points.slice(1).map((point) => `L${formatNumber(point.x)} ${formatNumber(point.y)}`),
    'Z',
  ].join(' ')
}

function morphFrameHasPaths(frame: MorphFrame | null) {
  return !!frame?.glyphs.some((glyph) => glyph.fills.length)
}

function morphFrameToSvg(frame: MorphFrame, transform: string) {
  return frame.glyphs
    .map((glyph, index) => {
      if (!glyph.fills.length) return ''
      const fillPath = glyph.fills.join(' ')

      if (!glyph.holes.length) {
        return `<path d="${fillPath}" fill="#15171c" fill-rule="nonzero" clip-rule="nonzero" transform="${transform}" data-glyph-index="${index}"/>`
      }

      const maskId = `fontico-export-hole-mask-${index}`
      const holePath = glyph.holes.join(' ')

      return [
        `<defs><mask id="${maskId}" maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse" x="0" y="0" width="${canvasSize}" height="${canvasSize}">`,
        `<rect x="0" y="0" width="${canvasSize}" height="${canvasSize}" fill="black"/>`,
        `<path d="${fillPath}" fill="white" fill-rule="nonzero" clip-rule="nonzero" transform="${transform}"/>`,
        `<path d="${holePath}" fill="black" fill-rule="nonzero" clip-rule="nonzero" transform="${transform}"/>`,
        `</mask></defs>`,
        `<path d="${fillPath}" fill="#15171c" fill-rule="nonzero" clip-rule="nonzero" transform="${transform}" mask="url(#${maskId})" data-glyph-index="${index}"/>`,
      ].join('')
    })
    .join('')
}

function buildPointInterpolator(from: ShapePart, to: ShapePart, pointMapping: PointMappingMode) {
  if (pointMapping === 'flubber') {
    return {
      cost: null,
      interpolate: interpolate(from.d, to.d, { maxSegmentLength: 10 }),
    }
  }

  const fromRing = sampleRing(from.d, customPointCount)
  const toRing = sampleRing(to.d, customPointCount)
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
    interpolate: (amount: number) => {
      const points = fromPoints.map((point, index) => {
        const target = aligned.points[index]
        return {
          x: point.x + (target.x - point.x) * amount,
          y: point.y + (target.y - point.y) * amount,
        }
      })

      return ringToPath(points)
    },
  }
}

function buildCompoundGlyphInterpolator(
  from: NormalizedGlyph,
  to: NormalizedGlyph,
  pointMapping: PointMappingMode,
): CompoundGlyphInterpolator {
  const outerMatches = matchShapeParts(from.outers, to.outers)
  const holeMatches = matchShapeParts(from.holes, to.holes)
  const outerInterpolators = outerMatches.map((match) => buildPointInterpolator(match.from, match.to, pointMapping))
  const holeInterpolators = holeMatches.map((match) => buildPointInterpolator(match.from, match.to, pointMapping))
  const costs = [...outerInterpolators, ...holeInterpolators]
    .map((interpolator) => interpolator.cost)
    .filter((cost): cost is number => typeof cost === 'number')
  const anchors = [...outerInterpolators, ...holeInterpolators]
    .map((interpolator) => interpolator.anchors)
    .filter((count): count is number => typeof count === 'number')

  return {
    interpolate: (amount: number) => {
      const t = amount / 100
      const outerPaths = outerInterpolators.map((interpolator) => interpolator.interpolate(t))
      const holePaths = holeInterpolators.map((interpolator) => interpolator.interpolate(t))
      return {
        fills: outerPaths,
        holes: holePaths,
      }
    },
    diagnostics: {
      mapper: pointMapping,
      partCount: outerInterpolators.length + holeInterpolators.length,
      pointCount: pointMapping === 'flubber' ? null : customPointCount,
      anchorCount: anchors.length ? Math.round(anchors.reduce((sum, count) => sum + count, 0) / anchors.length) : null,
      averageCost: costs.length ? costs.reduce((sum, cost) => sum + cost, 0) / costs.length : null,
    },
  }
}

function buildTextInterpolator(from: TextPath, to: TextPath, morphMode: MorphMode, pointMapping: PointMappingMode): TextInterpolator {
  const count = Math.max(from.glyphs.length, to.glyphs.length)
  const interpolators = Array.from({ length: count }, (_, index) => {
    const sourceGlyph = from.glyphs[index]
    const targetGlyph = to.glyphs[index]
    const fromGlyph = sourceGlyph ?? (targetGlyph ? ghostGlyphFor(targetGlyph) : null)
    const toGlyph = targetGlyph ?? (sourceGlyph ? ghostGlyphFor(sourceGlyph) : null)

    if (!fromGlyph || !toGlyph) {
      throw new Error('No glyph available for interpolation')
    }

    return buildCompoundGlyphInterpolator(
      normalizeGlyph(fromGlyph.d, morphMode),
      normalizeGlyph(toGlyph.d, morphMode),
      pointMapping,
    )
  })
  const average = (values: Array<number | null>) => {
    const numeric = values.filter((value): value is number => typeof value === 'number')
    return numeric.length ? numeric.reduce((sum, value) => sum + value, 0) / numeric.length : null
  }

  return {
    interpolate: (amount: number) => ({
      glyphs: interpolators.map((interpolator) => interpolator.interpolate(amount)),
    }),
    diagnostics: {
      mapper: pointMapping,
      partCount: interpolators.reduce((sum, interpolator) => sum + interpolator.diagnostics.partCount, 0),
      pointCount: pointMapping === 'flubber' ? null : customPointCount,
      anchorCount: average(interpolators.map((interpolator) => interpolator.diagnostics.anchorCount)),
      averageCost: average(interpolators.map((interpolator) => interpolator.diagnostics.averageCost)),
    },
  }
}

function UploadBox({
  label,
  loaded,
  onFile,
  onClear,
}: {
  label: string
  loaded: LoadedFont | null
  onFile: (file: File) => void
  onClear: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  return (
    <div className="font-upload">
      <button
        className="upload-button"
        type="button"
        onClick={() => inputRef.current?.click()}
      >
        <FileText size={20} />
        <span>{loaded?.source === 'upload' ? loaded.fileName : `Upload custom ${label}`}</span>
      </button>
      {loaded?.source === 'upload' ? (
        <button className="icon-button quiet" type="button" onClick={onClear}>
          <X size={18} />
          <span className="sr-only">Clear {label}</span>
        </button>
      ) : null}
      <input
        ref={inputRef}
        type="file"
        accept=".ttf,.otf,.woff,font/ttf,font/otf,font/woff"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          if (file) onFile(file)
          event.currentTarget.value = ''
        }}
      />
    </div>
  )
}

function GoogleFontCombobox({
  label,
  fonts,
  selectedId,
  query,
  loading,
  onQueryChange,
  onSelect,
}: {
  label: string
  fonts: GoogleFontOption[]
  selectedId: string
  query: string
  loading: boolean
  onQueryChange: (value: string) => void
  onSelect: (id: string) => void
}) {
  const [isOpen, setIsOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const selectedFont = bundledGoogleFontOptions.find((font) => font.id === selectedId) ?? fonts.find((font) => font.id === selectedId)
  const inputValue = isOpen || query ? query : selectedFont?.family ?? ''
  const { rowOffsets, rows, totalHeight } = useMemo(() => {
    const groupedFonts = fonts.reduce<Record<string, Array<{ font: GoogleFontOption; optionIndex: number }>>>((groups, font, optionIndex) => {
      groups[font.category] = groups[font.category] ?? []
      groups[font.category].push({ font, optionIndex })
      return groups
    }, {})
    const groupedCategories = Object.keys(groupedFonts).sort((a, b) => {
      const categoryDelta = googleCategoryRank(a) - googleCategoryRank(b)
      if (categoryDelta) return categoryDelta
      return a.localeCompare(b)
    })
    const nextRows: FontComboboxRow[] = groupedCategories.flatMap((category) => [
      {
        type: 'category' as const,
        key: `category-${category}`,
        category,
        height: fontComboboxCategoryHeight,
      },
      ...groupedFonts[category].map(({ font, optionIndex }) => ({
        type: 'font' as const,
        key: `font-${font.id}`,
        font,
        optionIndex,
        height: fontComboboxOptionHeight,
      })),
    ])
    const { rowOffsets: nextOffsets, totalHeight: nextTotalHeight } = fontComboboxRowLayout(nextRows)

    return { rows: nextRows, rowOffsets: nextOffsets, totalHeight: nextTotalHeight }
  }, [fonts])
  const viewportHeight = Math.min(fontComboboxViewportHeight, totalHeight)
  const firstVisibleRow = (() => {
    const index = rowOffsets.findIndex((offset, rowIndex) => offset + rows[rowIndex].height >= scrollTop)
    return Math.max(0, index === -1 ? rows.length - 1 : index - fontComboboxOverscan)
  })()
  const lastVisibleRow = (() => {
    const bottom = scrollTop + viewportHeight
    const index = rowOffsets.findIndex((offset) => offset > bottom)
    return Math.min(rows.length, (index === -1 ? rows.length : index) + fontComboboxOverscan)
  })()
  const visibleRows = rows.slice(firstVisibleRow, lastVisibleRow)
  const activeFont = fonts[activeIndex]

  useEffect(() => {
    if (!isOpen) return

    const activeRowIndex = rows.findIndex((row) => row.type === 'font' && row.optionIndex === activeIndex)
    const popover = popoverRef.current
    if (activeRowIndex === -1 || !popover) return

    const rowTop = rowOffsets[activeRowIndex]
    const rowBottom = rowTop + rows[activeRowIndex].height
    const viewportBottom = popover.scrollTop + viewportHeight

    if (rowTop < popover.scrollTop) {
      popover.scrollTop = rowTop
      setScrollTop(rowTop)
    } else if (rowBottom > viewportBottom) {
      const nextScrollTop = rowBottom - viewportHeight
      popover.scrollTop = nextScrollTop
      setScrollTop(nextScrollTop)
    }
  }, [activeIndex, isOpen, rowOffsets, rows, viewportHeight])

  function chooseFont(font: GoogleFontOption) {
    onSelect(font.id)
    onQueryChange('')
    setIsOpen(false)
    setActiveIndex(0)
    setScrollTop(0)
    inputRef.current?.blur()
  }

  return (
    <div className="font-combobox">
      <div className="font-combobox-control">
        <Search size={17} />
        <input
          ref={inputRef}
          value={inputValue}
          onFocus={(event) => {
            setIsOpen(true)
            setActiveIndex(0)
            setScrollTop(0)
            if (popoverRef.current) popoverRef.current.scrollTop = 0
            event.currentTarget.select()
          }}
          onBlur={() => {
            window.setTimeout(() => {
              setIsOpen(false)
              onQueryChange('')
              setActiveIndex(0)
              setScrollTop(0)
            }, 120)
          }}
          onChange={(event) => {
            onQueryChange(event.target.value)
            setIsOpen(true)
            setActiveIndex(0)
            setScrollTop(0)
            if (popoverRef.current) popoverRef.current.scrollTop = 0
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setIsOpen(true)
              setActiveIndex((current) => Math.min(current + 1, Math.max(fonts.length - 1, 0)))
            }

            if (event.key === 'ArrowUp') {
              event.preventDefault()
              setActiveIndex((current) => Math.max(current - 1, 0))
            }

            if (event.key === 'Enter' && isOpen && activeFont) {
              event.preventDefault()
              chooseFont(activeFont)
            }

            if (event.key === 'Escape') {
              setIsOpen(false)
              onQueryChange('')
              setActiveIndex(0)
            }
          }}
          aria-activedescendant={activeFont ? `font-${label}-${activeFont.id}` : undefined}
          aria-autocomplete="list"
          aria-controls={`font-list-${label}`}
          aria-expanded={isOpen}
          aria-label={`Choose Google Font ${label}`}
          role="combobox"
          placeholder="Choose or type a font"
        />
      </div>
      {isOpen ? (
        <div
          className="font-combobox-popover"
          id={`font-list-${label}`}
          onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
          ref={popoverRef}
          role="listbox"
          style={{ height: viewportHeight || undefined }}
        >
          {loading ? (
            <div className="font-combobox-empty">Loading font...</div>
          ) : fonts.length ? (
            <div className="font-combobox-virtual-spacer" style={{ height: totalHeight }}>
              <div className="font-combobox-virtual-window">
                {visibleRows.map((row, visibleIndex) => {
                  const rowIndex = firstVisibleRow + visibleIndex
                  const top = rowOffsets[rowIndex]

                  if (row.type === 'category') {
                    return (
                      <div
                        className="font-combobox-category"
                        key={row.key}
                        style={{ height: row.height, transform: `translateY(${top}px)` }}
                      >
                        {row.category}
                      </div>
                    )
                  }

                  return (
                    <button
                      aria-selected={row.font.id === selectedId}
                      className={row.optionIndex === activeIndex ? 'active' : ''}
                      id={`font-${label}-${row.font.id}`}
                      key={row.key}
                      onMouseEnter={() => setActiveIndex(row.optionIndex)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => chooseFont(row.font)}
                      role="option"
                      style={{ height: row.height, transform: `translateY(${top}px)` }}
                      type="button"
                    >
                      <span className="font-option-main">
                        <span>{row.font.family}</span>
                        <img
                          alt=""
                          aria-hidden="true"
                          className="font-option-preview"
                          decoding="async"
                          loading="lazy"
                          src={googleFontPreviewUrl(row.font)}
                          onError={(event) => {
                            event.currentTarget.hidden = true
                          }}
                        />
                      </span>
                      <small>{row.font.category}</small>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : (
            <div className="font-combobox-empty">No matching fonts</div>
          )}
        </div>
      ) : null}
    </div>
  )
}

function FontPanel({
  label,
  loaded,
  path,
  googleFonts,
  categoryOptions,
  selectedGoogleId,
  googleSearch,
  googleCategory,
  loading,
  onGoogleSelect,
  onGoogleSearch,
  onGoogleCategory,
  onFile,
  onClear,
}: {
  label: string
  loaded: LoadedFont | null
  path: GlyphPath | null
  googleFonts: GoogleFontOption[]
  categoryOptions: string[]
  selectedGoogleId: string
  googleSearch: string
  googleCategory: string
  loading: boolean
  onGoogleSelect: (id: string) => void
  onGoogleSearch: (value: string) => void
  onGoogleCategory: (value: string) => void
  onFile: (file: File) => void
  onClear: () => void
}) {
  const normalizedSearch = googleSearch.trim().toLowerCase()
  const filteredFonts = googleFonts.filter((font) => {
    const matchesSearch =
      !normalizedSearch ||
      font.family.toLowerCase().includes(normalizedSearch) ||
      font.subsets?.some((subset) => subset.toLowerCase().includes(normalizedSearch))
    const matchesCategory = googleCategory === 'all' || font.category === googleCategory

    return matchesSearch && matchesCategory
  })

  return (
    <aside className="font-panel">
      <div>
        <p className="panel-label">Font {label}</p>
        <div className="google-picker">
          <div className="google-heading">
            <Cloud size={17} />
            Google Fonts
          </div>
          <div className="font-category-row">
            <select
              value={googleCategory}
              onChange={(event) => onGoogleCategory(event.target.value)}
              aria-label={`Filter Google Font category ${label}`}
            >
              <option value="all">All categories</option>
              {categoryOptions.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
          </div>
          <GoogleFontCombobox
            label={label}
            fonts={filteredFonts}
            selectedId={selectedGoogleId}
            query={googleSearch}
            loading={loading}
            onQueryChange={onGoogleSearch}
            onSelect={onGoogleSelect}
          />
        </div>
      </div>

      <div>
        <p className="secondary-label">Custom upload</p>
        <UploadBox
          label={label}
          loaded={loaded}
          onFile={onFile}
          onClear={onClear}
        />
        <p className="support-text">TTF, OTF, WOFF supported</p>
      </div>

      <div className="preview-block">
        <div className="section-title">Original Glyph Preview</div>
        <div className="mini-preview">
          {path ? (
            <svg viewBox={`0 0 ${canvasSize} ${canvasSize}`} aria-hidden="true">
              <path d={path.d} fillRule="evenodd" clipRule="evenodd" />
            </svg>
          ) : (
            <div className="empty-preview">
              <Upload size={24} />
              <span>Choose a font</span>
            </div>
          )}
        </div>
        <div className="preview-tools">
          <ZoomIn size={18} />
          <button type="button">-</button>
          <span>100%</span>
          <button type="button">+</button>
        </div>
      </div>
    </aside>
  )
}

function App() {
  const [fontA, setFontA] = useState<LoadedFont | null>(null)
  const [fontB, setFontB] = useState<LoadedFont | null>(null)
  const [selectedGoogleA, setSelectedGoogleA] = useState('inter')
  const [selectedGoogleB, setSelectedGoogleB] = useState('playfair-display')
  const [googleSearchA, setGoogleSearchA] = useState('')
  const [googleSearchB, setGoogleSearchB] = useState('')
  const [googleCategoryA, setGoogleCategoryA] = useState('all')
  const [googleCategoryB, setGoogleCategoryB] = useState('all')
  const [loadingSlots, setLoadingSlots] = useState<Record<FontSlot, boolean>>({ A: false, B: false })
  const [textA, setTextA] = useState('Fontico')
  const [textB, setTextB] = useState('')
  const [amount, setAmount] = useState(50)
  const [textScale, setTextScale] = useState(100)
  const [showOutlines, setShowOutlines] = useState(true)
  const [morphMode, setMorphMode] = useState<MorphMode>('union')
  const [pointMapping, setPointMapping] = useState<PointMappingMode>('flubber')
  const [messages, setMessages] = useState<string[]>([])

  const googleFonts = bundledGoogleFontOptions
  const previewScale = textScale / 100
  const previewTransform = `translate(${canvasSize / 2} ${canvasSize / 2}) scale(${previewScale}) translate(${-canvasSize / 2} ${-canvasSize / 2})`
  const scaleProgress = ((textScale - 50) / 110) * 100
  const effectiveTextB = textB.trim() ? textB : textA
  const categoryOptions = useMemo(() => {
    const categories = [...new Set(googleFonts.map((font) => font.category))]
    return categories.sort((a, b) => {
      const categoryDelta = googleCategoryRank(a) - googleCategoryRank(b)
      if (categoryDelta) return categoryDelta
      return a.localeCompare(b)
    })
  }, [googleFonts])
  const pathA = useMemo(() => textPath(fontA, textA), [fontA, textA])
  const pathB = useMemo(() => textPath(fontB, effectiveTextB), [fontB, effectiveTextB])
  const normalizedContourCounts = useMemo(
    () => ({
      A: pathA?.contourCount ?? null,
      B: pathB?.contourCount ?? null,
    }),
    [pathA, pathB],
  )
  const morphInterpolator = useMemo(() => {
    if (!pathA || !pathB) return null

    try {
      return buildTextInterpolator(pathA, pathB, morphMode, pointMapping)
    } catch {
      return null
    }
  }, [morphMode, pathA, pathB, pointMapping])

  const morph = useMemo(() => {
    if (!morphInterpolator) return null
    return morphInterpolator.interpolate(amount)
  }, [amount, morphInterpolator])
  const hasMorph = morphFrameHasPaths(morph)

  const warnings = useMemo(() => {
    const next = [...messages]

    if (!fontA || !fontB) {
      next.push('Choose two Google Fonts or upload custom fonts to generate an interpolation.')
    }

    if (pathA?.missing || pathB?.missing) {
      next.push('One selected font appears to be missing a character in this text.')
    }

    if (pathA && pathB && pathA.contourCount !== pathB.contourCount) {
      next.push(
        morphMode === 'union'
          ? 'Union contours is reducing touching subpaths before morphing.'
          : 'Contour counts differ, so the morph is visual rather than typographically exact.',
      )
    }

    if (fontA?.source === 'upload' || fontB?.source === 'upload') {
      next.push('Custom uploads support TTF, OTF, and WOFF. WOFF2 is not supported.')
    }

    return [...new Set(next)].slice(0, 3)
  }, [fontA, fontB, messages, morphMode, pathA, pathB])

  useEffect(() => {
    void loadGoogleFont('A', selectedGoogleA)
    void loadGoogleFont('B', selectedGoogleB)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function parseLoadedFont(
    slot: FontSlot,
    buffer: ArrayBuffer,
    fileName: string,
    format: string,
    source: LoadedFont['source'],
  ) {
    const font = opentype.parse(buffer)
    const loaded = {
      id: `${slot}-${source}-${fileName}`,
      fileName,
      format,
      source,
      font,
    }

    if (slot === 'A') setFontA(loaded)
    if (slot === 'B') setFontB(loaded)
  }

  async function loadGoogleFont(slot: FontSlot, id: string) {
    const option = googleFonts.find((font) => font.id === id) ?? fallbackGoogleFonts.find((font) => font.id === id)
    if (!option) return

    setMessages([])
    setLoadingSlots((current) => ({ ...current, [slot]: true }))
    if (slot === 'A') setSelectedGoogleA(id)
    if (slot === 'B') setSelectedGoogleB(id)

    try {
      const resolvedFont = await fetchGoogleFontFile(option)
      await parseLoadedFont(slot, resolvedFont.buffer, `${option.family} (${resolvedFont.fileName})`, 'ttf', 'google')
    } catch {
      setMessages([`Could not load ${option.family} from Google Fonts. Try another family or upload a font file.`])
    } finally {
      setLoadingSlots((current) => ({ ...current, [slot]: false }))
    }
  }

  async function loadFont(slot: FontSlot, file: File) {
    const format = fileFormat(file.name)
    setMessages([])

    if (!supportedExtensions.has(format)) {
      setMessages([`Unsupported format: .${format || 'unknown'}. Use TTF, OTF, or WOFF.`])
      return
    }

    try {
      const buffer = await file.arrayBuffer()
      await parseLoadedFont(slot, buffer, file.name, format, 'upload')
    } catch {
      setMessages([`Could not parse ${file.name}. Try a different TTF, OTF, or WOFF file.`])
    }
  }

  function swapFonts() {
    setFontA(fontB)
    setFontB(fontA)
  }

  function reset() {
    setTextA('Fontico')
    setTextB('')
    setAmount(50)
    setTextScale(100)
    setShowOutlines(true)
    setMessages([])
  }

  function exportSvg() {
    if (!morph || !hasMorph) {
      setMessages(['No interpolated path is available to export yet.'])
      return
    }

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvasSize} ${canvasSize}">${morphFrameToSvg(morph, previewTransform)}</svg>`
    const blob = new Blob([svg], { type: 'image/svg+xml' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `fontico-${fileSafeText(textA)}-to-${fileSafeText(effectiveTextB)}-${amount}.svg`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-group">
          <h1>Fontico</h1>
          <span className="status-dot" />
          <span className="status-text">{hasMorph ? 'Ready' : 'Waiting for fonts'}</span>
        </div>

        <div className="toolbar" aria-label="Font actions">
          <button type="button" onClick={swapFonts}>
            <Shuffle size={20} />
            Swap Fonts
          </button>
          <button type="button" onClick={reset}>
            <RefreshCcw size={20} />
            Reset
          </button>
          <button type="button" onClick={exportSvg}>
            <ArrowDownToLine size={20} />
            Download SVG
          </button>
          <button className="icon-button" type="button">
            <Settings size={20} />
            <span className="sr-only">Settings</span>
          </button>
        </div>
      </header>

      <section className="workspace">
        <FontPanel
          label="A"
          loaded={fontA}
          path={pathA}
          googleFonts={googleFonts}
          categoryOptions={categoryOptions}
          selectedGoogleId={selectedGoogleA}
          googleSearch={googleSearchA}
          googleCategory={googleCategoryA}
          loading={loadingSlots.A}
          onGoogleSelect={(id) => loadGoogleFont('A', id)}
          onGoogleSearch={setGoogleSearchA}
          onGoogleCategory={setGoogleCategoryA}
          onFile={(file) => loadFont('A', file)}
          onClear={() => setFontA(null)}
        />

        <section className="center-panel">
          <div className="input-row">
            <div className="text-input-stack">
              <label className="glyph-field">
                <span>Text 1</span>
                <div>
                  <input
                    value={textA}
                    maxLength={80}
                    onChange={(event) => setTextA(event.target.value)}
                    aria-label="Text 1 input"
                  />
                  <small>{[...textA].length} / 80</small>
                </div>
              </label>

              <label className="glyph-field">
                <span>Text 2 (optional)</span>
                <div>
                  <input
                    value={textB}
                    maxLength={80}
                    placeholder={textA}
                    onChange={(event) => setTextB(event.target.value)}
                    aria-label="Text 2 optional input"
                  />
                  <small>{[...textB].length} / 80</small>
                </div>
              </label>
            </div>

            <div className="sample-group">
              <span>Sample</span>
              <div>
                {samples.map((sample) => (
                  <button
                    className={textA === sample && !textB ? 'active' : ''}
                    key={sample}
                    type="button"
                    onClick={() => {
                      setTextA(sample)
                      setTextB('')
                    }}
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <p className="hint">
            Text 2 falls back to Text 1 when empty. Drawable characters are paired by position; extra characters morph from or into a tiny ghost glyph.
          </p>

          <div className="morph-canvas">
            <svg viewBox={`0 0 ${canvasSize} ${canvasSize}`} role="img" aria-label="Interpolated text preview">
              <line className="guide" x1="0" x2={canvasSize} y1="335" y2="335" />
              <line className="guide" x1="0" x2={canvasSize} y1="655" y2="655" />
              <line className="guide center" x1="500" x2="500" y1="0" y2={canvasSize} />
              <g transform={previewTransform}>
                {showOutlines && pathA ? <path className="ghost-a" d={pathA.d} /> : null}
                {showOutlines && pathB ? <path className="ghost-b" d={pathB.d} /> : null}
                <defs>
                  {morph?.glyphs.map((glyph, index) => {
                    if (!glyph.fills.length || !glyph.holes.length) return null

                    return (
                      <mask
                        id={`fontico-hole-mask-${index}`}
                        key={`fontico-hole-mask-${index}`}
                        maskUnits="userSpaceOnUse"
                        maskContentUnits="userSpaceOnUse"
                        x="0"
                        y="0"
                        width={canvasSize}
                        height={canvasSize}
                      >
                        <rect x="0" y="0" width={canvasSize} height={canvasSize} fill="black" />
                        <path d={glyph.fills.join(' ')} fill="white" fillRule="nonzero" clipRule="nonzero" />
                        <path d={glyph.holes.join(' ')} fill="black" fillRule="nonzero" clipRule="nonzero" />
                      </mask>
                    )
                  })}
                </defs>
                {morph?.glyphs.map((glyph, index) => {
                  if (!glyph.fills.length) return null

                  return (
                    <path
                      className="morph-path"
                      d={glyph.fills.join(' ')}
                      fillRule="nonzero"
                      clipRule="nonzero"
                      mask={glyph.holes.length ? `url(#fontico-hole-mask-${index})` : undefined}
                      key={`morph-fill-${index}`}
                    />
                  )
                })}
              </g>
            </svg>
            {!hasMorph ? (
              <div className="canvas-empty">
                <Upload size={28} />
                <strong>Choose two Google Fonts to inspect the interpolation</strong>
                <span>Type a word or short sentence, or use a sample.</span>
              </div>
            ) : null}
          </div>

          <div className="interpolation-control">
            <div className="control-label">
              <span>Interpolation</span>
              <strong>{amount}%</strong>
            </div>
            <div className="view-row" aria-label="Preview view controls">
              <label className="scale-control">
                <span>Text size</span>
                <input
                  type="range"
                  min="50"
                  max="160"
                  value={textScale}
                  onChange={(event) => setTextScale(Number(event.target.value))}
                  style={{ '--progress': `${scaleProgress}%` } as React.CSSProperties}
                  aria-label="Preview text size"
                />
                <strong>{textScale}%</strong>
              </label>
              <label className="toggle-control">
                <input
                  type="checkbox"
                  checked={showOutlines}
                  onChange={(event) => setShowOutlines(event.target.checked)}
                  aria-label="Show outlines"
                />
                <span>Outlines</span>
              </label>
            </div>
            <div className="prep-row" aria-label="Morph preprocessing">
              <span>Preprocess</span>
              <div>
                <button
                  className={morphMode === 'union' ? 'active' : ''}
                  type="button"
                  onClick={() => setMorphMode('union')}
                >
                  Union contours
                </button>
                <button
                  className={morphMode === 'raw' ? 'active' : ''}
                  type="button"
                  onClick={() => setMorphMode('raw')}
                >
                  Raw paths
                </button>
              </div>
            </div>
            <div className="prep-row" aria-label="Point mapping">
              <span>Point mapping</span>
              <div>
                <button
                  className={pointMapping === 'flubber' ? 'active' : ''}
                  type="button"
                  onClick={() => setPointMapping('flubber')}
                >
                  Flubber
                </button>
                <button
                  className={pointMapping === 'arc' ? 'active' : ''}
                  type="button"
                  onClick={() => setPointMapping('arc')}
                >
                  Arc-length
                </button>
                <button
                  className={pointMapping === 'feature' ? 'active' : ''}
                  type="button"
                  onClick={() => setPointMapping('feature')}
                >
                  Feature anchors
                </button>
                <button
                  className={pointMapping === 'curvature' ? 'active' : ''}
                  type="button"
                  onClick={() => setPointMapping('curvature')}
                >
                  Curvature peaks
                </button>
                <button
                  className={pointMapping === 'extrema' ? 'active' : ''}
                  type="button"
                  onClick={() => setPointMapping('extrema')}
                >
                  Extrema lock
                </button>
                <button
                  className={pointMapping === 'procrustes' ? 'active' : ''}
                  type="button"
                  onClick={() => setPointMapping('procrustes')}
                >
                  Procrustes
                </button>
                <button
                  className={pointMapping === 'dtw' ? 'active' : ''}
                  type="button"
                  onClick={() => setPointMapping('dtw')}
                >
                  Dynamic warp
                </button>
                <button
                  className={pointMapping === 'hybrid' ? 'active' : ''}
                  type="button"
                  onClick={() => setPointMapping('hybrid')}
                >
                  Hybrid score
                </button>
              </div>
            </div>
            <div className="slider-row">
              <span>0</span>
              <input
                type="range"
                min="0"
                max="100"
                value={amount}
                onChange={(event) => setAmount(Number(event.target.value))}
                style={{ '--progress': `${amount}%` } as React.CSSProperties}
              />
              <span>100</span>
            </div>
            <div className="slider-caption">
              <span>Font A</span>
              <span>0% = Font A</span>
              <span>100% = Font B</span>
              <span>Font B</span>
            </div>
          </div>
        </section>

        <FontPanel
          label="B"
          loaded={fontB}
          path={pathB}
          googleFonts={googleFonts}
          categoryOptions={categoryOptions}
          selectedGoogleId={selectedGoogleB}
          googleSearch={googleSearchB}
          googleCategory={googleCategoryB}
          loading={loadingSlots.B}
          onGoogleSelect={(id) => loadGoogleFont('B', id)}
          onGoogleSearch={setGoogleSearchB}
          onGoogleCategory={setGoogleCategoryB}
          onFile={(file) => loadFont('B', file)}
          onClear={() => setFontB(null)}
        />
      </section>

      <footer className="diagnostics">
        <div className="notice">
          <Info size={22} />
          <div>
            <strong>Supported font formats: TTF, OTF, WOFF.</strong>
            <span>Google Fonts are loaded from public TTF files; uploads remain available.</span>
          </div>
        </div>
        <div className="notice warning">
          <AlertTriangle size={22} />
          <div>
            <strong>{warnings[0] || 'Morphing is active.'}</strong>
            <span>
              A: {pathA?.contourCount ?? '-'} contours, {pathA?.commandCount ?? '-'} commands
              {'  '} | B: {pathB?.contourCount ?? '-'} contours, {pathB?.commandCount ?? '-'} commands
              {'  '} | chars: {pathA?.glyphs.length ?? '-'} / {pathB?.glyphs.length ?? '-'}
              {'  '} | normalized: {normalizedContourCounts.A ?? '-'} / {normalizedContourCounts.B ?? '-'}
              {'  '} | parts: {morphInterpolator?.diagnostics.partCount ?? '-'}
              {'  '} | mapper: {morphInterpolator?.diagnostics.mapper ?? '-'}
              {morphInterpolator?.diagnostics.pointCount ? `, ${morphInterpolator.diagnostics.pointCount} pts` : ''}
              {morphInterpolator?.diagnostics.anchorCount ? `, ${morphInterpolator.diagnostics.anchorCount} anchors` : ''}
              {morphInterpolator?.diagnostics.averageCost ? `, cost ${formatNumber(morphInterpolator.diagnostics.averageCost)}` : ''}
            </span>
          </div>
        </div>
      </footer>
    </main>
  )
}

export default App
