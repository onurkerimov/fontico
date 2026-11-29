import React, { Component, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Check,
  Copy,
  Download,
  Dices,
  ImageDown,
  Link,
  Palette,
  Share2,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Type
} from 'lucide-react'
import { createPalette, contrastRatio, toHex, toRgbCss } from '@kerimov/palette'
import {
  blendTextMasters,
  buildTextInterpolator,
  buildTextMastersGrid,
  canvasSize,
  exportVariableFont,
  exportVariableFontGrid,
  fontVariationAxes,
  instanceFont,
  leftAlignInset,
  morphFrameHasPaths,
  morphFramePaths,
  morphFrameToSvg,
  parseFont,
  textMetrics,
  textPath
} from '@kerimov/font-morph'
import { bundledGoogleFonts } from '../../../src/google-fonts-catalog'
import './styles.css'

const compositionMarks = [0, 25, 50, 75, 100]
const categoryOrder = ['Sans Serif', 'Serif', 'Display', 'Handwriting', 'Monospace']
const traitOptions = [
  { value: 'any', label: 'Any trait' },
  { value: 'popular', label: 'Popular' },
  { value: 'variable', label: 'Variable' },
  { value: 'latin-ext', label: 'Latin Ext' },
  { value: 'condensed', label: 'Condensed' },
  { value: 'mono', label: 'Mono feel' }
]
// The one interpolation the engine has; shown in captions and exports.
const pointMapping = 'skeleton-curves'
const skeletonOverlayOptions = [
  { value: 'off', label: 'Off' },
  { value: 'skeleton', label: 'Center line' },
  { value: 'anchors', label: 'Center line + anchors' },
  { value: 'structure', label: 'Structure match' },
  { value: 'aligned', label: 'Aligned center lines' },
  { value: 'parts', label: 'Stroke parts' }
]
const skeletonAlignOptions = [
  { value: 'xOffset', code: 'xo', label: 'X offset' },
  { value: 'yOffset', code: 'yo', label: 'Y offset' },
  { value: 'xScale', code: 'xs', label: 'X scale' },
  { value: 'yScale', code: 'ys', label: 'Y scale' }
]
const noSkeletonAlign = { xOffset: false, yOffset: false, xScale: false, yScale: false }
const skeletonAlignMethods = [
  { value: 'closest', label: 'Closest points' },
  { value: 'stem', label: 'Main stem' },
  { value: 'landmarks', label: 'Landmarks' }
]
const skeletonOverlayColors = { from: '#2f7bff', to: '#ff4d6d', pair: '#12a150', unmatched: '#8a8a8a', change: '#e11dff' }
const structurePalette = ['#2f7bff', '#ff8a00', '#12a150', '#ff4d6d', '#8b5cf6', '#00a7b5', '#c9a100', '#d6336c']
const specimenBox = 880
const defaultState = {
  palette: createPalette({ minContrast: 6, preferDarkBackground: false }),
  fontA: 'inter',
  fontB: 'playfair-display',
  customText: '',
  composition: 50,
  skeletonOverlay: 'off',
  skeletonAlign: noSkeletonAlign,
  skeletonAlignMethod: 'closest',
  constraints: {
    A: { category: 'Sans Serif', trait: 'any' },
    B: { category: 'Serif', trait: 'any' }
  }
}

const fontMap = new Map(bundledGoogleFonts.map((font) => [font.id, font]))
// Choices for the two extra fonts of the four-font mode: the most used ones.
const gridFontOptions = bundledGoogleFonts
  .filter((font) => font.directory && font.fileName && font.subsets?.includes('latin'))
  .sort((a, b) => (a.popularity ?? 9999) - (b.popularity ?? 9999))
  .slice(0, 250)
  .sort((a, b) => a.family.localeCompare(b.family))
// A corner of the four-font mode can be "the same family as A / B at another
// weight": the value is then "@700" instead of a font id.
const weightSteps = [100, 200, 300, 400, 500, 600, 700, 800, 900]
const cornerWeight = (value) => (/^@\d{1,4}$/.test(value ?? '') ? Number(value.slice(1)) : null)
const fallbackFonts = [
  { id: 'inter', family: 'Inter', category: 'Sans Serif', directory: 'inter', fileName: 'Inter[opsz,wght].ttf', popularity: 1, subsets: ['latin'], axes: ['opsz', 'wght'] },
  { id: 'playfair-display', family: 'Playfair Display', category: 'Serif', directory: 'playfairdisplay', fileName: 'PlayfairDisplay[wght].ttf', popularity: 31, subsets: ['latin'], axes: ['wght'] },
  { id: 'space-mono', family: 'Space Mono', category: 'Monospace', directory: 'spacemono', fileName: 'SpaceMono-Regular.ttf', popularity: 99, subsets: ['latin'] },
  { id: 'oswald', family: 'Oswald', category: 'Display', directory: 'oswald', fileName: 'Oswald[wght].ttf', popularity: 18, subsets: ['latin'], axes: ['wght'] }
]
const fontCache = new Map()

for (const font of fallbackFonts) {
  if (!fontMap.has(font.id)) fontMap.set(font.id, font)
}

const fonts = [...fontMap.values()].sort((a, b) => {
  const categoryDelta = categoryRank(a.category) - categoryRank(b.category)
  if (categoryDelta) return categoryDelta
  return (a.popularity ?? 9999) - (b.popularity ?? 9999)
})

class AppErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  render() {
    if (this.state.error) {
      return (
        <main className="app error-app">
          <section className="composition-stage">
            <div className="error-panel">
              <Sparkles size={22} />
              <h1>Interpolation reset needed</h1>
              <p>The current font pair produced an invalid render state.</p>
              <button type="button" onClick={() => window.location.assign(window.location.pathname)}>
                Reset Generator
              </button>
            </div>
          </section>
        </main>
      )
    }

    return this.props.children
  }
}

function categoryRank(category) {
  const index = categoryOrder.indexOf(category)
  return index === -1 ? categoryOrder.length : index
}

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)]
}

function isRandomSafeFont(font) {
  return Boolean(font.directory && font.fileName && font.subsets?.includes('latin'))
}

function googleFontDirectory(family) {
  return family.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

function fallbackGoogleFontFileName(option) {
  const stem = option.family.replace(/[^a-z0-9]+/gi, '')
  const axes = option.axes?.filter((axis) => axis !== 'ital') ?? []
  if (axes.length) return `${stem}[${axes.join(',')}].ttf`
  return `${stem}-Regular.ttf`
}

function googleFontRawUrl(option, license = 'ofl') {
  if (!option.directory || !option.fileName) return null
  return `https://raw.githubusercontent.com/google/fonts/main/${license}/${option.directory}/${encodeURIComponent(option.fileName)}`
}

async function fetchGoogleFontFile(option) {
  const resolved = {
    ...option,
    directory: option.directory ?? googleFontDirectory(option.family),
    fileName: option.fileName ?? fallbackGoogleFontFileName(option)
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

async function loadGoogleFont(option) {
  if (fontCache.has(option.id)) return fontCache.get(option.id)

  const loaded = fetchGoogleFontFile(option)
    .then(({ buffer, fileName }) => ({
      id: option.id,
      family: option.family,
      fileName,
      category: option.category,
      font: parseFont(buffer)
    }))
    .catch((error) => {
      fontCache.delete(option.id)
      throw error
    })
  fontCache.set(option.id, loaded)
  return loaded
}

function readableTextColor(bg) {
  const black = [16, 17, 19]
  const white = [250, 250, 247]
  return contrastRatio(bg, black) >= contrastRatio(bg, white) ? black : white
}

function textPalette(palette) {
  const background = palette.bg
  const foreground = contrastRatio(background, palette.text) >= 4.5
    ? palette.text
    : readableTextColor(background)

  return { background, foreground }
}

function matchesTrait(font, trait) {
  const family = font.family.toLowerCase()
  if (trait === 'any') return true
  if (trait === 'popular') return (font.popularity ?? 9999) <= 250
  if (trait === 'variable') return Boolean(font.axes?.length)
  if (trait === 'latin-ext') return font.subsets?.includes('latin-ext')
  if (trait === 'condensed') return /condensed|narrow|sans condensed/.test(family)
  if (trait === 'mono') return font.category === 'Monospace' || /mono|code/.test(family)
  return true
}

function constrainedFonts(constraint) {
  const filtered = fonts.filter((font) => {
    const matchesCategory = constraint.category === 'all' || font.category === constraint.category
    return matchesCategory && matchesTrait(font, constraint.trait)
  })

  return filtered.length ? filtered : fonts
}

function constrainedRandomFonts(constraint) {
  const filtered = constrainedFonts(constraint).filter(isRandomSafeFont)
  return filtered.length ? filtered : fallbackFonts
}

function createRandomPalette() {
  try {
    return createPalette({
      minContrast: 5.5,
      preferDarkBackground: Math.random() > 0.45
    })
  } catch {
    return defaultState.palette
  }
}

function randomFontPair(constraints) {
  const fontA = randomItem(constrainedRandomFonts(constraints.A))
  const fontBOptions = constrainedRandomFonts(constraints.B).filter((font) => font.id !== fontA.id)
  const fontB = randomItem(fontBOptions.length ? fontBOptions : constrainedRandomFonts(constraints.B))

  return {
    fontA: fontA.id,
    fontB: fontB.id
  }
}

function randomizeAll(constraints) {
  const pair = randomFontPair(constraints)

  return {
    palette: createRandomPalette(),
    ...pair,
    composition: defaultState.composition
  }
}

function encodeSkeletonAlign(align) {
  return skeletonAlignOptions.filter((option) => align?.[option.value]).map((option) => option.code).join('-')
}

function decodeSkeletonAlign(value) {
  const codes = (value ?? '').split('-')
  return Object.fromEntries(skeletonAlignOptions.map((option) => [option.value, codes.includes(option.code)]))
}

function encodeState({ palette, fontA, fontB, customText, composition, constraints, skeletonOverlay, skeletonAlign, skeletonAlignMethod, grid }) {
  const params = new URLSearchParams()
  params.set('bg', toHex(palette.bg).slice(1))
  params.set('fg', toHex(palette.text).slice(1))
  params.set('a', fontA)
  params.set('b', fontB)
  if (customText.trim()) params.set('text', customText.trim())
  params.set('mix', String(composition))
  if (skeletonOverlay && skeletonOverlay !== 'off') {
    params.set('overlay', skeletonOverlay)
  }
  if (encodeSkeletonAlign(skeletonAlign)) {
    params.set('align', encodeSkeletonAlign(skeletonAlign))
    if (skeletonAlignMethod && skeletonAlignMethod !== 'closest') params.set('alignby', skeletonAlignMethod)
  }
  if (grid?.on) {
    params.set('fonts', '4')
    params.set('a2', grid.a2)
    params.set('b2', grid.b2)
    params.set('mix2', String(grid.mix2))
  }
  params.set('ac', constraints.A.category)
  params.set('at', constraints.A.trait)
  params.set('bc', constraints.B.category)
  params.set('bt', constraints.B.trait)
  return params.toString()
}

function decodeHexColor(value) {
  if (!/^[0-9a-f]{6}$/i.test(value ?? '')) return null
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16)
  ]
}

function decodeCategory(value, fallback) {
  return ['all', ...categoryOrder].includes(value) ? value : fallback
}

function decodeTrait(value, fallback) {
  return traitOptions.some((trait) => trait.value === value) ? value : fallback
}

function decodeComposition(value, fallback) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(0, Math.min(100, Math.round(parsed)))
}

function decodeCustomText(value) {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, 48)
}

function normalizeCustomTextInput(value) {
  return (value ?? '').replace(/\s+/g, ' ').slice(0, 48)
}

function clampComposition(value) {
  return Math.max(0, Math.min(100, Math.round(Number(value) || 0)))
}

function decodeOption(value, options, fallback) {
  return options.some((option) => option.value === value) ? value : fallback
}

function decodeInitialState() {
  const params = new URLSearchParams(window.location.search)
  const bg = decodeHexColor(params.get('bg'))
  const text = decodeHexColor(params.get('fg'))
  const fontA = fontMap.has(params.get('a')) ? params.get('a') : defaultState.fontA
  const fontB = fontMap.has(params.get('b')) ? params.get('b') : defaultState.fontB
  const composition = decodeComposition(params.get('mix'), defaultState.composition)

  return {
    palette: bg && text
      ? {
          bg,
          text,
          contrast: contrastRatio(bg, text),
          bgLuminance: 0,
          textLuminance: 0
        }
      : defaultState.palette,
    fontA,
    fontB,
    customText: decodeCustomText(params.get('text')),
    composition,
    skeletonOverlay: decodeOption(params.get('overlay'), skeletonOverlayOptions, defaultState.skeletonOverlay),
    skeletonAlign: decodeSkeletonAlign(params.get('align')),
    skeletonAlignMethod: decodeOption(params.get('alignby'), skeletonAlignMethods, defaultState.skeletonAlignMethod),
    grid: {
      on: params.get('fonts') === '4',
      a2: fontMap.has(params.get('a2')) || cornerWeight(params.get('a2')) ? params.get('a2') : 'roboto',
      b2: fontMap.has(params.get('b2')) || cornerWeight(params.get('b2')) ? params.get('b2') : 'merriweather',
      mix2: decodeComposition(params.get('mix2'), 0)
    },
    constraints: {
      A: {
        category: decodeCategory(params.get('ac'), defaultState.constraints.A.category),
        trait: decodeTrait(params.get('at'), defaultState.constraints.A.trait)
      },
      B: {
        category: decodeCategory(params.get('bc'), defaultState.constraints.B.category),
        trait: decodeTrait(params.get('bt'), defaultState.constraints.B.trait)
      }
    }
  }
}

function safeFileName(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
}

function coreFamilyWord(family) {
  const genericWords = new Set(['display', 'sans', 'serif', 'mono', 'slab', 'text', 'pro', 'one'])
  return family
    .split(/\s+/)
    .map((word) => word.replace(/[^a-z0-9]/gi, ''))
    .find((word) => word && !genericWords.has(word.toLowerCase())) ?? family.replace(/[^a-z0-9]/gi, '')
}

function makeJointFontName(fontA, fontB) {
  const a = coreFamilyWord(fontA.family)
  const b = coreFamilyWord(fontB.family)
  const prefix = a.slice(0, Math.max(3, Math.ceil(a.length * 0.65)))
  const suffix = b.slice(Math.floor(b.length * 0.5))
  const name = `${prefix}${suffix}`.slice(0, 18)

  return name.charAt(0).toUpperCase() + name.slice(1)
}

async function copyText(value, onDone) {
  try {
    await navigator.clipboard.writeText(value)
    onDone(true)
    window.setTimeout(() => onDone(false), 1200)
  } catch {
    onDone(false)
  }
}

function svgDataUrl(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

async function svgToImage(svg) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = reject
    image.src = svgDataUrl(svg)
  })
}

async function makeShareImage({ palette, frame, activeFontA, activeFontB, composition }) {
  if (!frame) return ''

  const { background, foreground } = textPalette(palette)
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  const width = 1200
  const height = 630
  const svg = morphFrameToSvg(frame, {
    fill: toHex(foreground),
    background: toHex(background),
    title: `${100 - composition}% ${activeFontA.family} / ${composition}% ${activeFontB.family}`
  })
  const image = await svgToImage(svg)

  canvas.width = width
  canvas.height = height
  ctx.fillStyle = toRgbCss(background)
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(image, 0, 0, height, height)
  ctx.fillStyle = toRgbCss(foreground)
  ctx.globalAlpha = 0.24
  ctx.fillRect(690, 88, 1, height - 176)
  ctx.globalAlpha = 1
  ctx.font = '700 24px Inter, ui-sans-serif, system-ui, sans-serif'
  ctx.fillText('Fontico interpolation', 740, 138)
  ctx.font = '800 58px Inter, ui-sans-serif, system-ui, sans-serif'
  ctx.fillText(`${100 - composition}% ${activeFontA.family}`, 740, 282)
  ctx.fillText(`${composition}% ${activeFontB.family}`, 740, 352)
  ctx.font = '700 22px Inter, ui-sans-serif, system-ui, sans-serif'
  ctx.fillText(`${pointMapping} / ${toHex(background)} / ${toHex(foreground)}`, 740, 520)

  return canvas.toDataURL('image/png')
}

function safeMorphFramePaths(frame) {
  try {
    return frame ? morphFramePaths(frame).filter((glyph) => glyph.fillPath) : []
  } catch {
    return []
  }
}

function safeMorphFrameHasPaths(frame) {
  try {
    return morphFrameHasPaths(frame)
  } catch {
    return false
  }
}

function pathBounds(pathData) {
  const values = pathData.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi)?.map(Number) ?? []
  const xs = []
  const ys = []

  for (let index = 0; index < values.length - 1; index += 2) {
    xs.push(values[index])
    ys.push(values[index + 1])
  }

  if (!xs.length || !ys.length) return null

  return {
    x1: Math.min(...xs),
    y1: Math.min(...ys),
    x2: Math.max(...xs),
    y2: Math.max(...ys)
  }
}

function mergeBounds(bounds) {
  const validBounds = bounds.filter(Boolean)
  if (!validBounds.length) return null

  return {
    x1: Math.min(...validBounds.map((bound) => bound.x1)),
    y1: Math.min(...validBounds.map((bound) => bound.y1)),
    x2: Math.max(...validBounds.map((bound) => bound.x2)),
    y2: Math.max(...validBounds.map((bound) => bound.y2))
  }
}

function viewBoxForBounds(bounds) {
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

function drawableGlyphs(glyphs) {
  return (glyphs ?? [])
    .map((glyph, index) => ({
      id: glyph.id ?? index,
      fillPath: glyph.fillPath || glyph.d || '',
      holePath: glyph.holePath || ''
    }))
    .filter((glyph) => glyph.fillPath)
}

function GlyphPaths({ glyphs, maskPrefix }) {
  const drawable = drawableGlyphs(glyphs)

  if (!drawable.length) return null

  return (
    <>
      <defs>
        {drawable.map((glyph) => {
          if (!glyph.holePath) return null

          const maskId = `${maskPrefix}-hole-mask-${glyph.id}`

          return (
            <mask
              id={maskId}
              key={maskId}
              maskUnits="userSpaceOnUse"
              maskContentUnits="userSpaceOnUse"
              x="0"
              y="0"
              width={canvasSize}
              height={canvasSize}
            >
              <rect x="0" y="0" width={canvasSize} height={canvasSize} fill="black" />
              <path d={glyph.fillPath} fill="white" fillRule="nonzero" clipRule="nonzero" />
              <path d={glyph.holePath} fill="black" fillRule="nonzero" clipRule="nonzero" />
            </mask>
          )
        })}
      </defs>
      {drawable.map((glyph) => (
        <path
          key={`${maskPrefix}-fill-${glyph.id}`}
          d={glyph.fillPath}
          fill="currentColor"
          fillRule="nonzero"
          clipRule="nonzero"
          mask={glyph.holePath ? `url(#${maskPrefix}-hole-mask-${glyph.id})` : undefined}
        />
      ))}
    </>
  )
}

function polylinePath(points, closed = false) {
  if (!points?.length) return ''
  const body = points.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join('')
  return closed ? `${body}Z` : body
}

// Debug overlay for the skeleton-corners mapper: the detected centre line of
// both fonts and, optionally, the detected corners and matched anchor pairs.
function SkeletonOverlay({ debug, mode, amount, unit }) {
  const layers = useMemo(() => {
    const glyphs = (debug ?? []).filter(Boolean)
    const centerLine = (side) => glyphs
      .flatMap((glyph) => glyph[side]?.skeleton?.branches ?? [])
      .map((branch) => polylinePath(branch.points, branch.closed))
      .join('')
    const features = (side) => glyphs.flatMap((glyph) => (
      (glyph[side]?.contours ?? []).flatMap((contour) => contour.features)
    ))
    const parts = glyphs.flatMap((glyph) => glyph.parts.filter(Boolean))

    // Structure view: strokes and counters that were matched across the two
    // fonts share a colour; anything without a partner is grey and dashed.
    const structure = glyphs.map((glyph) => {
      const pairs = glyph.structure?.branchPairs ?? []
      const fromColor = new Map(pairs.map(([fromId], index) => [fromId, structurePalette[index % structurePalette.length]]))
      const toColor = new Map(pairs.map(([, toId], index) => [toId, structurePalette[index % structurePalette.length]]))
      const strokes = (side, colors) => (glyph[side]?.skeleton?.branches ?? []).map((branch) => ({
        d: polylinePath(branch.points, branch.closed),
        color: colors.get(branch.id) ?? null
      }))

      return {
        from: strokes('from', fromColor),
        to: strokes('to', toColor),
        holePairs: (glyph.structure?.holePairs ?? []).map((pair, index) => ({
          ...pair,
          color: structurePalette[(index + 3) % structurePalette.length]
        })),
        ops: glyph.structure?.ops ?? [],
        retracting: glyph.structure?.retracting ?? [],
        strokes: glyph.structure?.strokes ?? null
      }
    })

    // Aligned view: the second font's centre line laid over the first font's
    // by the fitted (or default frame-to-frame) scale and offset.
    const alignedLine = glyphs.map((glyph) => {
      const fit = glyph.alignment
      if (!fit) return ''
      return (glyph.to?.skeleton?.branches ?? [])
        .map((branch) => polylinePath(branch.points.map((point) => ({
          x: fit.kx * point.x + fit.ox,
          y: fit.ky * point.y + fit.oy
        })), branch.closed))
        .join('')
    }).join('')

    return {
      structure,
      alignedLine,
      fromLine: centerLine('from'),
      toLine: centerLine('to'),
      fromFeatures: features('from'),
      toFeatures: features('to'),
      pairs: parts.flatMap((part) => part.pairs),
      unmatched: new Set(parts.flatMap((part) => [...part.unmatchedFrom, ...part.unmatchedTo]))
    }
  }, [debug])

  if (!debug || mode === 'off') return null

  const t = Math.max(0, Math.min(1, amount / 100))
  const lineWidth = unit * 1.6
  const marker = (feature, color, key) => {
    const faded = layers.unmatched.has(feature)
    const common = {
      stroke: color,
      strokeWidth: unit,
      fill: feature.convex && !faded ? color : 'none',
      opacity: faded ? 0.55 : 1
    }

    return feature.kind === 'corner'
      ? <circle key={key} {...common} cx={feature.point.x} cy={feature.point.y} r={unit * 3} />
      : <rect key={key} {...common} x={feature.point.x - unit * 2.6} y={feature.point.y - unit * 2.6} width={unit * 5.2} height={unit * 5.2} />
  }

  if (mode === 'parts') {
    // Per-stroke pairing: outline parts (sides blue / orange by side, caps
    // magenta, junctions dotted), matched stretches of centre line in the
    // colour of their pair, retracting tails red, and the outline anchors the
    // pairing adds (first font filled, second font hollow).
    const pairColor = (a, b) => structurePalette[Math.abs(a * 7 + b * 13) % structurePalette.length]
    return (
      <g className="skeleton-overlay" fill="none" strokeLinecap="round" strokeLinejoin="round" pointerEvents="none">
        {layers.structure.map((glyph, glyphIndex) => {
          const strokes = glyph.strokes
          if (!strokes) return null
          return (
            <g key={`parts-${glyphIndex}`}>
              {['from', 'to'].flatMap((side) => strokes.parts[side].map((part, index) => (
                <path
                  key={`${side}-part-${index}`}
                  d={polylinePath(part.points)}
                  stroke={part.kind === 'cap' ? skeletonOverlayColors.change : part.kind === 'junction' ? '#111111' : part.side > 0 ? '#7fb2ff' : '#ffb26b'}
                  strokeWidth={unit * (part.kind === 'side' ? 2.2 : 3)}
                  strokeDasharray={part.kind === 'junction' ? `${unit * 0.5} ${unit * 4}` : side === 'to' ? `${unit * 5} ${unit * 3}` : undefined}
                  opacity={side === 'to' ? 0.7 : 1}
                />
              )))}
              {['from', 'to'].flatMap((side) => strokes.runs[side].map((run, index) => (
                <path
                  key={`${side}-run-${index}`}
                  d={polylinePath(run.points)}
                  stroke={side === 'from' ? pairColor(run.branch, run.otherBranch) : pairColor(run.otherBranch, run.branch)}
                  strokeWidth={lineWidth * 1.6}
                  strokeDasharray={side === 'to' ? `${unit * 4} ${unit * 3}` : undefined}
                />
              )))}
              {['from', 'to'].flatMap((side) => strokes.tails[side].map((tail, index) => (
                <path key={`${side}-tail-${index}`} d={polylinePath(tail.points)} stroke="#e03131" strokeWidth={lineWidth * 2.4} opacity="0.6" />
              )))}
              {strokes.anchorPoints.flatMap((anchor, index) => ['from', 'to'].map((side) => anchor[side] && (
                <circle
                  key={`${side}-anchor-${index}`}
                  cx={anchor[side].x}
                  cy={anchor[side].y}
                  r={unit * 2.2}
                  fill={side === 'from' ? (anchor.kind === 'tail' ? '#e03131' : structurePalette[index % structurePalette.length]) : 'none'}
                  stroke={anchor.kind === 'tail' ? '#e03131' : structurePalette[index % structurePalette.length]}
                  strokeWidth={unit}
                />
              )))}
            </g>
          )
        })}
      </g>
    )
  }

  if (mode === 'aligned') {
    return (
      <g className="skeleton-overlay" fill="none" strokeLinecap="round" strokeLinejoin="round" pointerEvents="none">
        <path d={layers.toLine} stroke={skeletonOverlayColors.to} strokeWidth={unit} strokeDasharray={`${unit * 2} ${unit * 3}`} opacity="0.6" />
        <path d={layers.fromLine} stroke={skeletonOverlayColors.from} strokeWidth={unit * 2.2} />
        <path d={layers.alignedLine} stroke={skeletonOverlayColors.to} strokeWidth={unit * 2.2} />
      </g>
    )
  }

  if (mode === 'structure') {
    return (
      <g className="skeleton-overlay" fill="none" strokeLinecap="round" strokeLinejoin="round" pointerEvents="none">
        {layers.structure.map((glyph, glyphIndex) => (
          <g key={`structure-${glyphIndex}`}>
            {['from', 'to'].flatMap((side) => glyph[side].map((stroke, index) => (
              <path
                key={`${side}-${index}`}
                d={stroke.d}
                stroke={stroke.color ?? skeletonOverlayColors.unmatched}
                strokeWidth={unit * (stroke.color ? 2.2 : 1.6)}
                strokeDasharray={stroke.color
                  ? (side === 'to' ? `${unit * 5} ${unit * 3}` : undefined)
                  : `${unit * 1.5} ${unit * 3}`}
              />
            )))}
            {glyph.holePairs.map((pair, index) => (
              <g key={`hole-${index}`} stroke={pair.color} strokeWidth={unit * 1.4}>
                <line x1={pair.fromCenter.x} y1={pair.fromCenter.y} x2={pair.toCenter.x} y2={pair.toCenter.y} />
                <circle cx={pair.fromCenter.x} cy={pair.fromCenter.y} r={unit * 5} />
                <circle cx={pair.toCenter.x} cy={pair.toCenter.y} r={unit * 5} strokeDasharray={`${unit * 3} ${unit * 2}`} />
              </g>
            ))}
            {glyph.retracting.map((stroke, index) => (
              <g key={`retract-${index}`} stroke={skeletonOverlayColors.change} strokeWidth={unit * 1.6}>
                <circle cx={stroke.tip.x} cy={stroke.tip.y} r={unit * 7} strokeDasharray={`${unit * 3} ${unit * 2}`} />
                <circle cx={stroke.tip.x} cy={stroke.tip.y} r={unit * 2} fill={skeletonOverlayColors.change} />
              </g>
            ))}
            {glyph.ops.map((op, index) => (op.type === 'open' ? (
              <g key={`op-${index}`} stroke={skeletonOverlayColors.change} strokeWidth={unit * 3}>
                <line x1={op.a.x} y1={op.a.y} x2={op.b.x} y2={op.b.y} />
                <circle cx={op.center.x} cy={op.center.y} r={unit * 5} strokeWidth={unit * 1.4} strokeDasharray={`${unit * 2} ${unit * 2}`} />
              </g>
            ) : (
              <g key={`op-${index}`} stroke={skeletonOverlayColors.change} strokeWidth={unit * 1.4}>
                <line x1={op.center.x} y1={op.center.y} x2={op.target.x} y2={op.target.y} strokeDasharray={`${unit * 2} ${unit * 2}`} />
                <circle cx={op.center.x} cy={op.center.y} r={unit * 5} strokeDasharray={`${unit * 2} ${unit * 2}`} />
                <line x1={op.target.x - unit * 4} y1={op.target.y - unit * 4} x2={op.target.x + unit * 4} y2={op.target.y + unit * 4} />
                <line x1={op.target.x - unit * 4} y1={op.target.y + unit * 4} x2={op.target.x + unit * 4} y2={op.target.y - unit * 4} />
              </g>
            )))}
          </g>
        ))}
      </g>
    )
  }

  return (
    <g className="skeleton-overlay" fill="none" strokeLinecap="round" strokeLinejoin="round" pointerEvents="none">
      <path d={layers.fromLine} stroke={skeletonOverlayColors.from} strokeWidth={lineWidth} opacity={0.35 + 0.65 * (1 - t)} />
      <path d={layers.toLine} stroke={skeletonOverlayColors.to} strokeWidth={lineWidth} opacity={0.35 + 0.65 * t} />
      {mode === 'anchors' ? (
        <>
          {layers.pairs.map((pair, index) => (
            <line
              key={`pair-${index}`}
              x1={pair.from.point.x}
              y1={pair.from.point.y}
              x2={pair.to.point.x}
              y2={pair.to.point.y}
              stroke={skeletonOverlayColors.pair}
              strokeWidth={unit * 1.2}
              strokeDasharray={pair.from.kind === 'corner' ? undefined : `${unit * 3} ${unit * 3}`}
            />
          ))}
          {layers.fromFeatures.map((feature, index) => marker(feature, skeletonOverlayColors.from, `from-${index}`))}
          {layers.toFeatures.map((feature, index) => marker(feature, skeletonOverlayColors.to, `to-${index}`))}
          {layers.pairs.map((pair, index) => (
            <circle
              key={`anchor-${index}`}
              cx={pair.from.point.x + (pair.to.point.x - pair.from.point.x) * t}
              cy={pair.from.point.y + (pair.to.point.y - pair.from.point.y) * t}
              r={unit * 2.2}
              fill="#ffffff"
              stroke={skeletonOverlayColors.pair}
              strokeWidth={unit * 1.2}
            />
          ))}
        </>
      ) : null}
    </g>
  )
}

function FontSelect({ label, slot, value, constraint, onSelect, onConstraint, loading }) {
  const selectedFont = fontMap.get(value)
  const constrainedOptions = constrainedFonts(constraint)
  const options = selectedFont && !constrainedOptions.some((font) => font.id === selectedFont.id)
    ? [selectedFont, ...constrainedOptions.slice(0, 179)]
    : constrainedOptions.slice(0, 180)

  return (
    <section className="control-group">
      <div className="group-heading">
        <span>{label}</span>
      </div>
      <label>
        <span>Category</span>
        <select
          value={constraint.category}
          onChange={(event) => onConstraint(slot, { ...constraint, category: event.target.value })}
        >
          <option value="all">All categories</option>
          {categoryOrder.map((category) => (
            <option key={category} value={category}>{category}</option>
          ))}
        </select>
      </label>
      <label>
        <span>Trait</span>
        <select
          value={constraint.trait}
          onChange={(event) => onConstraint(slot, { ...constraint, trait: event.target.value })}
        >
          {traitOptions.map((trait) => (
            <option key={trait.value} value={trait.value}>{trait.label}</option>
          ))}
        </select>
      </label>
      <label>
        <span>{loading ? 'Loading outline...' : 'Font'}</span>
        <select value={value} onChange={(event) => onSelect(event.target.value)}>
          {options.map((font) => (
            <option key={font.id} value={font.id}>
              {font.family} - {font.category}
            </option>
          ))}
        </select>
      </label>
    </section>
  )
}

const xyPadSnapPoints = [0, 25, 50, 75, 100]

function snapPadValue(value) {
  const near = xyPadSnapPoints.find((point) => Math.abs(point - value) <= 2)
  return near ?? value
}

// A sample word blended at one point of the design space, with the glyphs
// placed side by side as the engine lays them out.
function PadSample({ masters, point, viewBox, className }) {
  const blended = useMemo(() => {
    if (!masters) return null
    try {
      return blendTextMasters(masters, point)
    } catch {
      return null
    }
  }, [masters, point[0], point[1]])
  if (!blended || !viewBox) return null
  return (
    <svg className={className} viewBox={viewBox} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      {blended.glyphs.map((glyph, index) => (
        <path key={index} d={glyph.d} transform={`translate(${glyph.x} 0)`} fill="currentColor" fillRule="nonzero" />
      ))}
    </svg>
  )
}

// Four-font design space: font A bottom-left, B bottom-right, A2 top-left,
// B2 top-right. x is axis 1 (A → B), y is axis 2 (A → A2).
function XYPad({ x, y, corners, masters, viewBox, onMove, onStart, onCommit }) {
  const fieldRef = useRef(null)
  const draggingRef = useRef(false)
  const fx = x / 100
  const fy = y / 100
  const weights = {
    a: (1 - fx) * (1 - fy),
    b: fx * (1 - fy),
    a2: (1 - fx) * fy,
    b2: fx * fy
  }

  function pointFromEvent(event) {
    const rect = fieldRef.current.getBoundingClientRect()
    const px = Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1) * 100
    const py = Math.min(Math.max(1 - (event.clientY - rect.top) / rect.height, 0), 1) * 100
    return [snapPadValue(Math.round(px)), snapPadValue(Math.round(py))]
  }

  function handlePointerDown(event) {
    if (event.button !== 0) return
    event.preventDefault()
    fieldRef.current.setPointerCapture(event.pointerId)
    draggingRef.current = true
    onStart()
    onMove(...pointFromEvent(event))
  }

  function handlePointerMove(event) {
    if (!draggingRef.current) return
    onMove(...pointFromEvent(event))
  }

  function endDrag() {
    if (!draggingRef.current) return
    draggingRef.current = false
    onCommit()
  }

  function handleKeyDown(event) {
    const step = event.shiftKey ? 10 : 1
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }
    const move = moves[event.key]
    if (!move) return
    event.preventDefault()
    const clamp = (value) => Math.min(Math.max(value, 0), 100)
    onMove(clamp(x + move[0]), clamp(y + move[1]))
    onCommit()
  }

  return (
    <div className="xy-pad">
      <div
        ref={fieldRef}
        className="xy-pad-field"
        role="slider"
        tabIndex="0"
        aria-label="Four-font blend"
        aria-valuetext={`Axis 1 ${x}%, axis 2 ${y}%`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onKeyDown={handleKeyDown}
        onDoubleClick={() => {
          onMove(50, 50)
          onCommit()
        }}
        style={{ '--pad-x': `${x}%`, '--pad-y': `${100 - y}%` }}
      >
        <span className="xy-pad-axis xy-pad-axis-x" aria-hidden="true" />
        <span className="xy-pad-axis xy-pad-axis-y" aria-hidden="true" />
        {corners.map((corner) => {
          const share = Math.round(weights[corner.key] * 100)
          return (
            <div key={corner.key} className={`xy-pad-corner xy-pad-corner-${corner.key}`} style={{ '--share': weights[corner.key] }}>
              <PadSample className="xy-pad-corner-sample" masters={masters} point={corner.point} viewBox={viewBox} />
              <span className="xy-pad-corner-name">{corner.family}</span>
              <strong className="xy-pad-corner-share">{share}%</strong>
            </div>
          )
        })}
        <div className="xy-pad-puck" aria-hidden="true">
          <PadSample className="xy-pad-puck-sample" masters={masters} point={[fx, fy]} viewBox={viewBox} />
        </div>
      </div>
      <div className="xy-pad-readout">
        <span>Axis 1 <strong>{x}%</strong></span>
        <span>Axis 2 <strong>{y}%</strong></span>
        <button type="button" onClick={() => { onMove(50, 50); onCommit() }}>Center</button>
      </div>
    </div>
  )
}

function ActionButton({ copied, icon, copiedIcon = <Check size={16} />, children, ...props }) {
  return (
    <button className="action-button" type="button" {...props}>
      {copied ? copiedIcon : icon}
      <span>{copied ? 'Copied' : children}</span>
    </button>
  )
}

// Weights the loaded font can be pinned at, other than its default.
function weightOptions(loaded) {
  const axis = loaded?.font ? fontVariationAxes(loaded.font).find((candidate) => candidate.tag === 'wght') : null
  if (!axis) return []
  return weightSteps.filter((weight) => weight >= axis.min && weight <= axis.max && weight !== axis.default)
}

// value: a font id (then `loaded` is that font once fetched) or "@700" (then
// the corner is `base` pinned at that weight).
function resolveCorner(value, base, loaded) {
  const weight = cornerWeight(value)
  if (weight === null) return loaded?.id === value ? loaded : null
  if (!base?.font) return null
  const variable = weightOptions(base).length > 0
  return {
    id: `${base.id}${value}`,
    family: variable ? `${base.family} ${weight}` : base.family,
    font: variable ? instanceFont(base.font, { wght: weight }) : base.font,
    weight: variable ? weight : null
  }
}

function App() {
  const initial = useMemo(decodeInitialState, [])
  const [palette, setPalette] = useState(initial.palette)
  const [fontA, setFontA] = useState(initial.fontA)
  const [fontB, setFontB] = useState(initial.fontB)
  const [customText, setCustomText] = useState(initial.customText)
  const [composition, setComposition] = useState(initial.composition)
  const [liveComposition, setLiveComposition] = useState(initial.composition)
  const [isScrubbing, setIsScrubbing] = useState(false)
  const [skeletonOverlay, setSkeletonOverlay] = useState(initial.skeletonOverlay)
  const [skeletonAlign, setSkeletonAlign] = useState(initial.skeletonAlign)
  const [skeletonAlignMethod, setSkeletonAlignMethod] = useState(initial.skeletonAlignMethod)
  // Four-font mode: fonts A2 and B2 sit at the far end of a second axis.
  const [grid, setGrid] = useState(initial.grid)
  const [loadedGrid, setLoadedGrid] = useState({ a2: null, b2: null })
  const [constraints, setConstraints] = useState(initial.constraints)
  const skipHistoryPushRef = useRef(true)
  const lastHistoryPushRef = useRef(0)
  const [loadedA, setLoadedA] = useState(null)
  const [loadedB, setLoadedB] = useState(null)
  const [loading, setLoading] = useState({ A: false, B: false })
  const [interpolatorState, setInterpolatorState] = useState({
    interpolator: null,
    diagnostics: null,
    busy: true,
    error: ''
  })
  const [messages, setMessages] = useState([])
  const [copiedLink, setCopiedLink] = useState(false)
  const [copiedCss, setCopiedCss] = useState(false)
  const [imageUrl, setImageUrl] = useState('')
  const downloadRef = useRef(null)
  // The variable font is built in a worker: { busy, done, total }.
  const [fontExport, setFontExport] = useState({ busy: false, done: 0, total: 0 })
  const exportWorkerRef = useRef(null)
  const liveCompositionRef = useRef(initial.composition)
  const isScrubbingRef = useRef(false)

  const activeFontA = fontMap.get(fontA) ?? fontMap.get(defaultState.fontA)
  const activeFontB = fontMap.get(fontB) ?? fontMap.get(defaultState.fontB)
  const previewPalette = textPalette(palette)
  const morphAmount = liveComposition
  const jointFontName = useMemo(() => makeJointFontName(activeFontA, activeFontB), [activeFontA, activeFontB])
  const previewText = customText.trim()
  const compositionText = previewText || jointFontName
  const originalTextA = previewText || activeFontA.family
  const originalTextB = previewText || activeFontB.family
  const specimenScales = useMemo(() => {
    if (loadedA?.id !== fontA || loadedB?.id !== fontB) return null

    const originalA = textMetrics(loadedA.font, originalTextA)
    const centerA = textMetrics(loadedA.font, compositionText)
    const centerB = textMetrics(loadedB.font, compositionText)
    const originalB = textMetrics(loadedB.font, originalTextB)
    const centerMetrics = [centerA, centerB].filter(Boolean)

    if (!centerMetrics.length) return null

    const centerHeight = Math.max(...centerMetrics.map((metric) => metric.height), 1)
    const centerWidth = Math.max(...centerMetrics.map((metric) => metric.width), 1)
    const availableWidth = canvasSize - leftAlignInset
    const centerScale = Math.min(specimenBox / centerHeight, availableWidth / centerWidth)
    const fitOriginal = (metric) => {
      if (!metric) return centerScale
      return Math.min(centerScale, specimenBox / metric.height, availableWidth / metric.width)
    }

    return {
      center: centerScale,
      originalA: fitOriginal(originalA),
      originalB: fitOriginal(originalB)
    }
  }, [compositionText, fontA, fontB, loadedA, loadedB, originalTextA, originalTextB])
  const shareUrl = `${window.location.origin}${window.location.pathname}?${encodeState({
    palette,
    fontA,
    fontB,
    customText,
    composition,
    constraints,
    skeletonOverlay,
    skeletonAlign,
    skeletonAlignMethod,
    grid
  })}`
  const css = `--composition-bg: ${toHex(previewPalette.background)};
--composition-text: ${toHex(previewPalette.foreground)};
--composition-font-a: "${activeFontA.family}";
--composition-font-b: "${activeFontB.family}";
--composition-a-percent: ${100 - composition};
--composition-b-percent: ${composition};
--composition-morph-amount: ${composition};
--composition-mapper: ${pointMapping};`
  const tweetText = `${100 - composition}% ${activeFontA.family} / ${composition}% ${activeFontB.family}`
  const twitterUrl = `https://twitter.com/intent/tweet?${new URLSearchParams({
    text: tweetText,
    url: shareUrl
  }).toString()}`

  useEffect(() => {
    let cancelled = false
    setLoadedA(null)
    setLoading((current) => ({ ...current, A: true }))
    setMessages([])

    loadGoogleFont(activeFontA)
      .then((font) => {
        if (!cancelled) setLoadedA(font)
      })
      .catch(() => {
        if (!cancelled) setMessages([`Could not load ${activeFontA.family} from Google Fonts.`])
      })
      .finally(() => {
        if (!cancelled) setLoading((current) => ({ ...current, A: false }))
      })

    return () => {
      cancelled = true
    }
  }, [activeFontA])

  useEffect(() => {
    let cancelled = false
    setLoadedB(null)
    setLoading((current) => ({ ...current, B: true }))
    setMessages([])

    loadGoogleFont(activeFontB)
      .then((font) => {
        if (!cancelled) setLoadedB(font)
      })
      .catch(() => {
        if (!cancelled) setMessages([`Could not load ${activeFontB.family} from Google Fonts.`])
      })
      .finally(() => {
        if (!cancelled) setLoading((current) => ({ ...current, B: false }))
      })

    return () => {
      cancelled = true
    }
  }, [activeFontB])

  useEffect(() => {
    const nextUrl = `${window.location.pathname}?${encodeState({
      palette,
      fontA,
      fontB,
      customText,
      composition,
      constraints,
      skeletonOverlay,
      skeletonAlign,
      skeletonAlignMethod,
      grid
    })}`
    const currentUrl = `${window.location.pathname}${window.location.search}`
    if (nextUrl === currentUrl) {
      skipHistoryPushRef.current = false
      return
    }

    // Every state change gets its own history entry so Back restores it, except
    // the URL normalisation on first load / after Back, and bursts of rapid
    // changes (typing, dragging), which are folded into the latest entry.
    const now = Date.now()
    const coalesce = skipHistoryPushRef.current || now - lastHistoryPushRef.current < 700
    skipHistoryPushRef.current = false
    if (coalesce) {
      window.history.replaceState(null, '', nextUrl)
    } else {
      window.history.pushState(null, '', nextUrl)
    }
    lastHistoryPushRef.current = now
  }, [palette, fontA, fontB, customText, composition, constraints, skeletonOverlay, skeletonAlign, skeletonAlignMethod, grid])

  useEffect(() => {
    const onPopState = () => {
      const next = decodeInitialState()
      skipHistoryPushRef.current = true
      lastHistoryPushRef.current = 0
      setPalette(next.palette)
      setFontA(next.fontA)
      setFontB(next.fontB)
      setCustomText(next.customText)
      setComposition(next.composition)
      setLiveComposition(next.composition)
      setSkeletonOverlay(next.skeletonOverlay)
      setSkeletonAlign(next.skeletonAlign)
      setSkeletonAlignMethod(next.skeletonAlignMethod)
      setGrid(next.grid)
      setConstraints(next.constraints)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    let cancelled = false
    const canBuild = loadedA?.id === fontA && loadedB?.id === fontB && loadedA?.font && loadedB?.font

    if (!canBuild) {
      setInterpolatorState({
        interpolator: null,
        diagnostics: null,
        busy: loading.A || loading.B,
        error: ''
      })
      return () => {
        cancelled = true
      }
    }

    setInterpolatorState((current) => ({ ...current, busy: true, error: '' }))

    const timer = window.setTimeout(() => {
      try {
        const pathA = textPath(loadedA.font, compositionText)
        const pathB = textPath(loadedB.font, compositionText)

        if (!pathA || !pathB) {
          if (!cancelled) {
            setInterpolatorState({
              interpolator: null,
              diagnostics: null,
              busy: false,
              error: 'Could not create text outlines for this composition.'
            })
          }
          return
        }

        const interpolator = buildTextInterpolator(pathA, pathB, {
          align: { ...skeletonAlign, method: skeletonAlignMethod }
        })

        if (!cancelled) {
          setInterpolatorState({
            interpolator,
            diagnostics: interpolator.diagnostics,
            busy: false,
            error: ''
          })
        }
      } catch {
        if (!cancelled) {
          setInterpolatorState({
            interpolator: null,
            diagnostics: null,
            busy: false,
            error: 'This font pair could not be interpolated with the selected mapper.'
          })
        }
      }
    }, 0)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [compositionText, fontA, fontB, loadedA, loadedB, loading.A, loading.B, skeletonAlign, skeletonAlignMethod, specimenScales])

  const renderedMorph = useMemo(() => {
    if (!interpolatorState.interpolator) return { frame: null, error: '' }

    try {
      return {
        frame: interpolatorState.interpolator.interpolate(morphAmount),
        error: ''
      }
    } catch {
      return {
        frame: null,
        error: 'Could not render this interpolation amount.'
      }
    }
  }, [interpolatorState.interpolator, morphAmount])
  const morph = renderedMorph.frame
  const morphPaths = useMemo(() => safeMorphFramePaths(morph), [morph])
  const endpointCenterPath = useMemo(() => {
    if (liveComposition === 0 && loadedA?.id === fontA) {
      return textPath(loadedA.font, compositionText)
    }

    if (liveComposition === 100 && loadedB?.id === fontB) {
      return textPath(loadedB.font, compositionText)
    }

    return null
  }, [compositionText, fontA, fontB, liveComposition, loadedA, loadedB])
  const centerPathBounds = useMemo(() => (
    endpointCenterPath
      ? pathBounds(endpointCenterPath.d)
      : mergeBounds(morphPaths.flatMap((glyph) => [pathBounds(glyph.fillPath), pathBounds(glyph.holePath)]))
  ), [endpointCenterPath, morphPaths])
  const morphViewBox = useMemo(() => viewBoxForBounds(centerPathBounds), [centerPathBounds])

  useEffect(() => {
    if (!grid.on) return undefined
    let cancelled = false
    for (const key of ['a2', 'b2']) {
      const option = fontMap.get(grid[key])
      if (!option) continue
      loadGoogleFont(option)
        .then((font) => {
          if (!cancelled) setLoadedGrid((current) => ({ ...current, [key]: font }))
        })
        .catch(() => {
          if (!cancelled) setMessages([`Could not load ${option.family}.`])
        })
    }
    return () => {
      cancelled = true
    }
  }, [grid.on, grid.a2, grid.b2])
  // The two far corners: a font of their own, or font A / B at another weight.
  const cornerA2 = useMemo(() => resolveCorner(grid.a2, loadedA?.id === fontA ? loadedA : null, loadedGrid.a2), [grid.a2, fontA, loadedA, loadedGrid.a2])
  const cornerB2 = useMemo(() => resolveCorner(grid.b2, loadedB?.id === fontB ? loadedB : null, loadedGrid.b2), [grid.b2, fontB, loadedB, loadedGrid.b2])
  const gridFonts = useMemo(() => {
    const ready = grid.on && loadedA?.id === fontA && loadedB?.id === fontB && cornerA2 && cornerB2
    return ready ? [loadedA.font, loadedB.font, cornerA2.font, cornerB2.font] : null
  }, [grid.on, fontA, fontB, loadedA, loadedB, cornerA2, cornerB2])
  const gridMasters = useMemo(() => {
    if (!gridFonts) return null
    try {
      return buildTextMastersGrid(gridFonts, compositionText.replace(/\n/g, ' '), {
        align: { ...skeletonAlign, method: skeletonAlignMethod }
      })
    } catch {
      return null
    }
  }, [gridFonts, compositionText, skeletonAlign, skeletonAlignMethod])
  // A short sample for the XY pad, with one view box that fits all four
  // corners so the puck's sample does not jump in size while dragging.
  const padMasters = useMemo(() => {
    if (!gridFonts) return null
    try {
      return buildTextMastersGrid(gridFonts, 'Ag', { align: { ...skeletonAlign, method: skeletonAlignMethod } })
    } catch {
      return null
    }
  }, [gridFonts, skeletonAlign, skeletonAlignMethod])
  const padViewBox = useMemo(() => {
    if (!padMasters) return null
    const bounds = mergeBounds([[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]].flatMap((point) => {
      try {
        return blendTextMasters(padMasters, point).glyphs.map((glyph) => {
          const own = pathBounds(glyph.d)
          return own ? { x1: own.x1 + glyph.x, y1: own.y1, x2: own.x2 + glyph.x, y2: own.y2 } : null
        })
      } catch {
        return []
      }
    }))
    if (!bounds) return null
    const pad = Math.max(bounds.x2 - bounds.x1, bounds.y2 - bounds.y1) * 0.08
    return `${bounds.x1 - pad} ${bounds.y1 - pad} ${bounds.x2 - bounds.x1 + pad * 2} ${bounds.y2 - bounds.y1 + pad * 2}`
  }, [padMasters])
  const gridView = useMemo(() => {
    if (!gridMasters) return null
    const blended = blendTextMasters(gridMasters, [morphAmount / 100, grid.mix2 / 100])
    // The view box hugs the ink, as it does for the two-font morph, so the
    // text is drawn at the same size in both modes.
    const bounds = mergeBounds(blended.glyphs.map((glyph) => {
      const own = pathBounds(glyph.d)
      return own ? { x1: own.x1 + glyph.x, y1: own.y1, x2: own.x2 + glyph.x, y2: own.y2 } : null
    }))
    return { ...blended, viewBox: bounds ? viewBoxForBounds(bounds) : `-40 -1000 ${Math.round(blended.width + 80)} 1350` }
  }, [gridMasters, morphAmount, grid.mix2])
  const skeletonDebug = skeletonOverlay !== 'off'
    ? interpolatorState.interpolator?.debug ?? null
    : null
  const overlayUnit = centerPathBounds
    ? Math.max(centerPathBounds.y2 - centerPathBounds.y1, 1) / 260
    : 1
  const hasMorph = Boolean(endpointCenterPath?.d) || safeMorphFrameHasPaths(morph)
  const originalPathA = useMemo(() => {
    if (loadedA?.id !== fontA) return null
    return textPath(loadedA.font, originalTextA, { alignX: 'left', scale: specimenScales?.originalA })
  }, [fontA, loadedA, originalTextA, specimenScales])
  const originalViewBoxA = useMemo(() => viewBoxForBounds(pathBounds(originalPathA?.d ?? '')), [originalPathA])
  const originalPathB = useMemo(() => {
    if (loadedB?.id !== fontB) return null
    return textPath(loadedB.font, originalTextB, { alignX: 'left', scale: specimenScales?.originalB })
  }, [fontB, loadedB, originalTextB, specimenScales])
  const originalViewBoxB = useMemo(() => viewBoxForBounds(pathBounds(originalPathB?.d ?? '')), [originalPathB])
  // Four-font mode: the reference rows show all four corners.
  const cornerSpecimens = useMemo(() => {
    if (!gridFonts) return null
    const corners = [
      { key: 'a', family: activeFontA.family, font: gridFonts[0] },
      { key: 'a2', family: cornerA2.family, font: gridFonts[2] },
      { key: 'b', family: activeFontB.family, font: gridFonts[1] },
      { key: 'b2', family: cornerB2.family, font: gridFonts[3] }
    ]
    return corners.map((corner) => {
      let path = null
      try {
        path = textPath(corner.font, previewText || corner.family, { alignX: 'left' })
      } catch {
        path = null
      }
      return { ...corner, path, viewBox: viewBoxForBounds(pathBounds(path?.d ?? '')) }
    })
  }, [gridFonts, activeFontA, activeFontB, cornerA2, cornerB2, previewText])
  const statusMessage = useMemo(() => {
    if (messages.length) return messages[0]
    if (loading.A || loading.B) return 'Loading font outlines...'
    if (interpolatorState.error) return interpolatorState.error
    if (renderedMorph.error) return renderedMorph.error
    if (interpolatorState.busy || !hasMorph) return 'Building interpolation...'
    return `${interpolatorState.diagnostics?.mapper ?? pointMapping} interpolation ready`
  }, [hasMorph, interpolatorState, loading, messages, renderedMorph.error])

  useEffect(() => {
    setImageUrl('')
  }, [activeFontA, activeFontB, composition, morph, palette])

  useEffect(() => () => exportWorkerRef.current?.terminate(), [])

  useEffect(() => {
    if (!isScrubbing) return undefined

    const stopScrubbing = () => {
      isScrubbingRef.current = false
      setIsScrubbing(false)
      setComposition(liveCompositionRef.current)
    }

    window.addEventListener('pointerup', stopScrubbing)
    window.addEventListener('blur', stopScrubbing)

    return () => {
      window.removeEventListener('pointerup', stopScrubbing)
      window.removeEventListener('blur', stopScrubbing)
    }
  }, [isScrubbing])

  function updateLiveComposition(value) {
    const next = clampComposition(value)
    liveCompositionRef.current = next
    setLiveComposition(next)
    return next
  }

  function commitComposition(value = liveCompositionRef.current) {
    const next = updateLiveComposition(value)
    isScrubbingRef.current = false
    setIsScrubbing(false)
    setComposition(next)
  }

  function startScrubbing() {
    isScrubbingRef.current = true
    setIsScrubbing(true)
  }

  function updateConstraint(slot, nextConstraint) {
    setConstraints((current) => ({ ...current, [slot]: nextConstraint }))
  }

  function randomizeColors() {
    setPalette(createRandomPalette())
  }

  function randomizeFonts() {
    const next = randomFontPair(constraints)
    setFontA(next.fontA)
    setFontB(next.fontB)
    commitComposition(defaultState.composition)
  }

  function randomizeEverything() {
    const next = randomizeAll(constraints)
    setPalette(next.palette)
    setFontA(next.fontA)
    setFontB(next.fontB)
    commitComposition(next.composition)
  }

  async function downloadImage() {
    if (!morph || !downloadRef.current) return

    try {
      const url = await makeShareImage({
        palette,
        frame: morph,
        activeFontA,
        activeFontB,
        composition
      })
      if (!url) return
      setImageUrl(url)
      downloadRef.current.href = url
      downloadRef.current.download = `fontico-${composition}-${safeFileName(activeFontA.family)}-${safeFileName(activeFontB.family)}.png`
      downloadRef.current.click()
    } catch {
      setImageUrl('')
      setMessages(['Could not export this PNG. Try another color or font pair.'])
    }
  }

  // A real variable font: font A at 0, font B at 100 on the "MRPH" axis and,
  // with four fonts, A2 / B2 at 100 on "MRP2". Built in a worker so the page
  // stays usable; the button shows how far it is.
  function downloadVariableFont() {
    if (fontExport.busy || !loadedA?.font || !loadedB?.font || !downloadRef.current) return
    const masters = gridFonts ?? [loadedA.font, loadedB.font]
    const options = {
      familyName: gridFonts
        ? `${activeFontA.family} ${activeFontB.family} ${cornerA2.family} ${cornerB2.family} Morph`
        : `${activeFontA.family} ${activeFontB.family} Morph`,
      instances: gridFonts
        ? [
            { name: activeFontA.family, location: [0, 0] },
            { name: activeFontB.family, location: [100, 0] },
            { name: cornerA2.family, location: [0, 100] },
            { name: cornerB2.family, location: [100, 100] },
            { name: 'Middle', location: [50, 50] }
          ]
        : [
            { name: activeFontA.family, location: [0] },
            { name: 'Half', location: [50] },
            { name: activeFontB.family, location: [100] }
          ],
      align: { ...skeletonAlign, method: skeletonAlignMethod }
    }
    const fileName = `fontico-${safeFileName(activeFontA.family)}-${safeFileName(activeFontB.family)}-variable.ttf`
    const started = performance.now()
    const finish = ({ bytes, glyphCount, skipped, flat = [] }) => {
      const url = URL.createObjectURL(new Blob([bytes], { type: 'font/ttf' }))
      downloadRef.current.href = url
      downloadRef.current.download = fileName
      downloadRef.current.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 0)
      setMessages([
        `Variable font: ${glyphCount} glyphs, ${Math.round(bytes.length / 1024)} KB, ${Math.round(performance.now() - started)} ms` +
        (skipped.length ? `, ${skipped.length} characters skipped` : '') +
        (flat.length ? `, ${flat.length} follow axis 1 only` : '')
      ])
    }
    const onMainThread = () => {
      try {
        finish(gridFonts ? exportVariableFontGrid(gridFonts, options) : exportVariableFont(loadedA.font, loadedB.font, options))
      } catch {
        setMessages(['Could not export a variable font for this pair.'])
      }
      setFontExport({ busy: false, done: 0, total: 0 })
    }

    setFontExport({ busy: true, done: 0, total: 0 })
    setMessages(['Building the variable font...'])
    // The worker gets the font files (a master pinned on a weight axis is its
    // source file plus the location) and parses them itself.
    const buffers = []
    const described = masters.map((font) => {
      const buffer = (font.source ?? font).sourceBuffer
      if (!buffer) return null
      if (!buffers.includes(buffer)) buffers.push(buffer)
      return { buffer: buffers.indexOf(buffer), location: font.source ? font.location : null }
    })
    let worker = null
    try {
      if (described.every(Boolean)) worker = new Worker(new URL('./export-worker.js', import.meta.url), { type: 'module' })
    } catch {
      worker = null
    }
    if (!worker) {
      window.setTimeout(onMainThread, 30)
      return
    }
    exportWorkerRef.current = worker
    const stop = () => {
      worker.terminate()
      if (exportWorkerRef.current === worker) exportWorkerRef.current = null
    }
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') {
        setFontExport({ busy: true, done: data.done, total: data.total })
        return
      }
      stop()
      if (data.type === 'done') finish(data)
      else setMessages(['Could not export a variable font for this pair.'])
      setFontExport({ busy: false, done: 0, total: 0 })
    }
    worker.onerror = () => {
      // The worker could not start (or load its code): build here instead.
      stop()
      onMainThread()
    }
    worker.postMessage({ buffers, fonts: described, options })
  }

  function downloadSvg() {
    if (!morph || !downloadRef.current) return
    try {
      const svg = morphFrameToSvg(morph, {
        fill: toHex(previewPalette.foreground),
        background: toHex(previewPalette.background),
        title: compositionText.replace('\n', ' / ')
      })
      const blob = new Blob([svg], { type: 'image/svg+xml' })
      const url = URL.createObjectURL(blob)
      downloadRef.current.href = url
      downloadRef.current.download = `fontico-${composition}-${safeFileName(activeFontA.family)}-${safeFileName(activeFontB.family)}.svg`
      downloadRef.current.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 0)
    } catch {
      setMessages(['Could not export this SVG. Try another mapper or font pair.'])
    }
  }

  return (
    <main
      className="app"
      style={{
        '--preview-bg': toRgbCss(previewPalette.background),
        '--preview-text': toRgbCss(previewPalette.foreground),
        '--slider-progress': `${liveComposition}%`
      }}
    >
      <section className="composition-stage" aria-label="Interpolated font composition preview">
        <header className="stage-header">
          <div className="brand">
            <Sparkles size={20} />
            <span>Fontico Palette</span>
          </div>
        </header>

        <div className="composition-card">
          {cornerSpecimens ? (
            <div className="original-pair original-preview-top">
              {cornerSpecimens.slice(0, 2).map((corner) => (
                <svg key={corner.key} className="original-preview" viewBox={corner.viewBox} preserveAspectRatio="xMinYMid meet" role="img" aria-label={`${corner.family} original`}>
                  <GlyphPaths glyphs={corner.path?.glyphs} maskPrefix={`fontico-original-${corner.key}`} />
                </svg>
              ))}
            </div>
          ) : (
            <svg className="original-preview original-preview-top" viewBox={originalViewBoxA} preserveAspectRatio="xMinYMid meet" role="img" aria-label={`${activeFontA.family} original`}>
              <GlyphPaths glyphs={originalPathA?.glyphs} maskPrefix="fontico-original-a" />
            </svg>
          )}
          <svg className="morph-preview" viewBox={gridView?.viewBox ?? morphViewBox} preserveAspectRatio="xMinYMid meet" role="img" aria-label={`${jointFontName} interpolated`}>
            {gridView ? gridView.glyphs.map((glyph, index) => (
              <path key={`grid-${index}`} d={glyph.d} transform={`translate(${glyph.x} 0)`} fill="currentColor" fillRule="nonzero" />
            )) : endpointCenterPath ? (
              <GlyphPaths glyphs={endpointCenterPath.glyphs} maskPrefix="fontico-center-endpoint" />
            ) : (
              <GlyphPaths glyphs={morphPaths} maskPrefix="fontico-morph" />
            )}
            <SkeletonOverlay debug={gridView ? null : skeletonDebug} mode={skeletonOverlay} amount={morphAmount} unit={overlayUnit} />
          </svg>
          {cornerSpecimens ? (
            <div className="original-pair original-preview-bottom">
              {cornerSpecimens.slice(2).map((corner) => (
                <svg key={corner.key} className="original-preview" viewBox={corner.viewBox} preserveAspectRatio="xMinYMid meet" role="img" aria-label={`${corner.family} original`}>
                  <GlyphPaths glyphs={corner.path?.glyphs} maskPrefix={`fontico-original-${corner.key}`} />
                </svg>
              ))}
            </div>
          ) : (
            <svg className="original-preview original-preview-bottom" viewBox={originalViewBoxB} preserveAspectRatio="xMinYMid meet" role="img" aria-label={`${activeFontB.family} original`}>
              <GlyphPaths glyphs={originalPathB?.glyphs} maskPrefix="fontico-original-b" />
            </svg>
          )}
          {!hasMorph ? <div className="stage-status">{statusMessage}</div> : null}
        </div>

        {gridFonts ? (
          <footer className="stage-footer stage-footer-grid">
            <span>Axis 1 at {liveComposition}%: {activeFontA.family} → {activeFontB.family}</span>
            <span>Axis 2 at {grid.mix2}%: {cornerA2.family} / {cornerB2.family}</span>
            <span>{pointMapping}</span>
          </footer>
        ) : (
          <footer className="stage-footer">
            <span>{100 - liveComposition}% {activeFontA.family}</span>
            <span>{liveComposition}% {activeFontB.family}</span>
            <span>{pointMapping}</span>
          </footer>
        )}
      </section>

      <aside className="sidebar" aria-label="Composition controls">
        <div className="sidebar-title">
          <Type size={18} />
          <h1>Composition</h1>
        </div>

        <section className="quick-actions">
          <button type="button" onClick={randomizeEverything} aria-label="Randomize all">
            <Dices size={16} />
            <span>Randomize all</span>
          </button>
          <button type="button" onClick={randomizeColors} aria-label="Randomize color">
            <Palette size={16} />
            <span>Randomize color</span>
          </button>
          <button type="button" onClick={randomizeFonts} aria-label="Randomize fonts">
            <Shuffle size={16} />
            <span>Randomize fonts</span>
          </button>
        </section>

        <section className="control-group">
          <div className="group-heading">
            <span>Preview Text</span>
            <Type size={16} />
          </div>
          <label>
            <span>Custom text</span>
            <input
              type="text"
              value={customText}
              maxLength="48"
              placeholder="Use generated names"
              onChange={(event) => setCustomText(normalizeCustomTextInput(event.target.value))}
            />
          </label>
        </section>

        {grid.on ? (
          <section className="control-group">
            <div className="group-heading">
              <span>Font Composition</span>
              <strong>{liveComposition}% · {grid.mix2}%</strong>
            </div>
            <XYPad
              x={liveComposition}
              y={grid.mix2}
              masters={padMasters}
              viewBox={padViewBox}
              corners={[
                { key: 'a2', family: cornerA2?.family ?? 'A2', point: [0, 1] },
                { key: 'b2', family: cornerB2?.family ?? 'B2', point: [1, 1] },
                { key: 'a', family: activeFontA.family, point: [0, 0] },
                { key: 'b', family: activeFontB.family, point: [1, 0] }
              ]}
              onStart={startScrubbing}
              onMove={(nextX, nextY) => {
                const next = updateLiveComposition(nextX)
                if (!isScrubbingRef.current) setComposition(next)
                setGrid((current) => (current.mix2 === nextY ? current : { ...current, mix2: nextY }))
              }}
              onCommit={() => commitComposition()}
            />
          </section>
        ) : null}
        <section className="control-group" hidden={grid.on}>
          <div className="group-heading">
            <span>Font Composition</span>
            <strong>{100 - liveComposition}/{liveComposition}</strong>
          </div>
          <label className="range-field">
            <span>{liveComposition}% {activeFontB.family}</span>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              value={liveComposition}
              onPointerDown={startScrubbing}
              onPointerUp={() => commitComposition()}
              onPointerCancel={() => commitComposition()}
              onChange={(event) => {
                const next = updateLiveComposition(event.target.value)
                if (!isScrubbingRef.current) setComposition(next)
              }}
              onBlur={() => commitComposition()}
            />
          </label>
          <div className="tick-row" aria-hidden="true">
            {compositionMarks.map((step) => (
              <button
                key={step}
                type="button"
                className={liveComposition === step ? 'active' : ''}
                onClick={() => commitComposition(step)}
                tabIndex="-1"
              >
                {step}
              </button>
            ))}
          </div>
        </section>

        <section className="control-group">
          <div className="group-heading">
            <span>Interpolation</span>
            <SlidersHorizontal size={16} />
          </div>
            <div className="mapper-field">
              <span>Fonts</span>
              <div className="mapper-grid" role="group" aria-label="Number of fonts">
                <button type="button" className={grid.on ? '' : 'active'} aria-pressed={!grid.on} onClick={() => setGrid((current) => ({ ...current, on: false }))}>
                  2 fonts
                </button>
                <button type="button" className={grid.on ? 'active' : ''} aria-pressed={grid.on} onClick={() => setGrid((current) => ({ ...current, on: true }))}>
                  4 fonts (2 axes)
                </button>
              </div>
            </div>
            {grid.on ? (
              <>
                {[['a2', 'Font A2 (axis 2 from A)', loadedA, activeFontA], ['b2', 'Font B2 (axis 2 from B)', loadedB, activeFontB]].map(([key, label, base, active]) => {
                  const weights = weightOptions(base?.id === active.id ? base : null)
                  const chosen = cornerWeight(grid[key])
                  return (
                    <label key={key}>
                      <span>{label}</span>
                      <select value={grid[key]} onChange={(event) => setGrid((current) => ({ ...current, [key]: event.target.value }))}>
                        {weights.length ? (
                          <optgroup label={`${active.family} at another weight`}>
                            {weights.map((weight) => (
                              <option key={weight} value={`@${weight}`}>{active.family} {weight}</option>
                            ))}
                          </optgroup>
                        ) : null}
                        {chosen !== null && !weights.includes(chosen) ? (
                          <option value={grid[key]}>{active.family} (weight {chosen} not available)</option>
                        ) : null}
                        <optgroup label="Another font">
                          {gridFontOptions.map((font) => (
                            <option key={font.id} value={font.id}>{font.family}</option>
                          ))}
                        </optgroup>
                      </select>
                    </label>
                  )
                })}
              </>
            ) : null}
            <label>
              <span>Skeleton Overlay</span>
              <select value={skeletonOverlay} onChange={(event) => setSkeletonOverlay(event.target.value)}>
                {skeletonOverlayOptions.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
            <div className="mapper-field">
              <span>Skeleton Alignment</span>
              <div className="mapper-grid" role="group" aria-label="Skeleton alignment">
                {skeletonAlignOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={skeletonAlign[option.value] ? 'active' : ''}
                    aria-pressed={skeletonAlign[option.value]}
                    onClick={() => setSkeletonAlign((current) => ({ ...current, [option.value]: !current[option.value] }))}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            <label>
              <span>Alignment Method</span>
              <select value={skeletonAlignMethod} onChange={(event) => setSkeletonAlignMethod(event.target.value)}>
                {skeletonAlignMethods.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
          <p className="status-line">{statusMessage}</p>
        </section>

        <FontSelect
          label="First Font"
          slot="A"
          value={fontA}
          constraint={constraints.A}
          loading={loading.A}
          onSelect={setFontA}
          onConstraint={updateConstraint}
        />

        <FontSelect
          label="Second Font"
          slot="B"
          value={fontB}
          constraint={constraints.B}
          loading={loading.B}
          onSelect={setFontB}
          onConstraint={updateConstraint}
        />

        <section className="control-group">
          <div className="group-heading">
            <span>Share Assets</span>
            <button className="icon-button" type="button" onClick={downloadImage} aria-label="Download generated image">
              <ImageDown size={16} />
            </button>
          </div>
          <div className="og-preview" style={{ backgroundImage: imageUrl ? `url(${imageUrl})` : undefined }} />
          <div className="action-grid">
            <ActionButton icon={<Download size={16} />} onClick={downloadImage}>
              PNG
            </ActionButton>
            <ActionButton icon={<Download size={16} />} onClick={downloadSvg}>
              SVG
            </ActionButton>
            <ActionButton icon={<Download size={16} />} onClick={downloadVariableFont} disabled={fontExport.busy} aria-busy={fontExport.busy}>
              {fontExport.busy
                ? `Building ${fontExport.total ? Math.round((100 * fontExport.done) / fontExport.total) : 0}%`
                : 'Variable font'}
            </ActionButton>
            <ActionButton
              copied={copiedLink}
              icon={<Link size={16} />}
              onClick={() => copyText(shareUrl, setCopiedLink)}
            >
              Link
            </ActionButton>
            <ActionButton
              copied={copiedCss}
              icon={<Copy size={16} />}
              onClick={() => copyText(css, setCopiedCss)}
            >
              CSS
            </ActionButton>
            <a className="action-button wide" href={twitterUrl} target="_blank" rel="noreferrer">
              <Share2 size={16} />
              <span>Twitter</span>
            </a>
          </div>
          <a ref={downloadRef} className="hidden-download" aria-hidden="true" tabIndex="-1" />
        </section>
      </aside>
    </main>
  )
}

createRoot(document.getElementById('root')).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>
)
