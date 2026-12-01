import React, { Component, memo, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Check,
  ChevronDown,
  Copy,
  Crosshair,
  Dices,
  Download,
  Layers,
  Link,
  Palette,
  RotateCcw,
  Share2,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  X
} from 'lucide-react'
import { createPalette, contrastRatio, toHex, toRgbCss } from '@kerimov/palette'
import {
  blendGlyphMasters,
  blendSkeletonMasters,
  blendTextMasters,
  buildTextInterpolator,
  buildTextMastersGrid,
  canvasSize,
  exportVariableFont,
  exportVariableFontGrid,
  fontVariationAxes,
  instanceFont,
  morphFrameHasPaths,
  morphFramePaths,
  morphFrameToSvg,
  parseFont,
  textPath,
  triangleWeights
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
// How glyphs are matched: the default corner and stroke matching, or the
// deep matching of pen strokes (slower; for script and display letters).
const strokeMatchers = [
  { value: 'default', label: 'Default' },
  { value: 'deep', label: 'Deep (script)' }
]
const skeletonOverlayColors = { pair: '#12a150', unmatched: '#8a8a8a', change: '#e11dff' }
// Each font has one colour wherever it shows: the dot by its name, its
// spoke of the triangle, and its lines in the overlay.
const slotColors = { A: '#2f7bff', B: '#ff4d6d', C: '#f59f00', A2: '#12b886', B2: '#a06bff' }
const pairOverlays = ['anchors', 'structure', 'aligned', 'parts']
const structurePalette = ['#2f7bff', '#ff8a00', '#12a150', '#ff4d6d', '#8b5cf6', '#00a7b5', '#c9a100', '#d6336c']
// Font slots: A and B always; C is the third font of the triangle; A2 and B2
// are the far corners of the four-font pad.
const slotsByMode = { 2: ['A', 'B'], 3: ['A', 'B', 'C'], 4: ['A', 'B', 'A2', 'B2'] }
const slotNames = ['A', 'B', 'C', 'A2', 'B2']
const slotParams = { A: 'a', B: 'b', C: 'c', A2: 'a2', B2: 'b2' }
// The slot whose family an extra slot can reuse at another weight ("@700").
const slotBase = { C: 'A', A2: 'A', B2: 'B' }
const anyConstraint = { category: 'all', trait: 'any' }
// The colours of a fresh load (and of "Reset" in the menu): very light grey
// text on black.
const defaultPalette = {
  bg: [0, 0, 0],
  text: [237, 237, 237],
  contrast: contrastRatio([0, 0, 0], [237, 237, 237]),
  bgLuminance: 0,
  textLuminance: 0
}
const defaultState = {
  palette: defaultPalette,
  picks: { A: 'inter', B: 'playfair-display', C: 'space-mono', A2: 'roboto', B2: 'merriweather' },
  customText: '',
  composition: 50,
  skeletonOverlay: 'off',
  skeletonAlign: noSkeletonAlign,
  skeletonAlignMethod: 'closest',
  strokeMatcher: 'default',
  constraints: {
    A: { category: 'Sans Serif', trait: 'any' },
    B: { category: 'Serif', trait: 'any' },
    C: anyConstraint,
    A2: anyConstraint,
    B2: anyConstraint
  }
}

const fontMap = new Map(bundledGoogleFonts.map((font) => [font.id, font]))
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
          <section>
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

function randomFontFor(constraint, exclude = []) {
  const options = constrainedRandomFonts(constraint)
  const fresh = options.filter((font) => !exclude.includes(font.id))
  return randomItem(fresh.length ? fresh : options).id
}

// A new font for each of the given slots, each within its own constraint and
// all different where the constraints allow.
function randomPicks(slots, constraints) {
  const next = {}
  for (const slot of slots) next[slot] = randomFontFor(constraints[slot], Object.values(next))
  return next
}

function encodeSkeletonAlign(align) {
  return skeletonAlignOptions.filter((option) => align?.[option.value]).map((option) => option.code).join('-')
}

function decodeSkeletonAlign(value) {
  const codes = (value ?? '').split('-')
  return Object.fromEntries(skeletonAlignOptions.map((option) => [option.value, codes.includes(option.code)]))
}

function clampPercent(value) {
  return Math.max(0, Math.min(100, Math.round(Number(value) || 0)))
}

// Three fonts: x is the share of B, y the share of C, and x + y <= 100.
function normalizePosition(mode, x, y) {
  const cy = clampPercent(y)
  const cx = clampPercent(x)
  return mode === 3 ? { x: Math.min(cx, 100 - cy), y: cy } : { x: cx, y: cy }
}

// Share of each active font at a position, as fractions that sum to 1.
function slotShares(mode, x, y) {
  const fx = x / 100
  const fy = y / 100
  if (mode === 3) {
    const [a, b, c] = triangleWeights(fx, fy)
    return { A: a, B: b, C: c }
  }
  if (mode === 4) return { A: (1 - fx) * (1 - fy), B: fx * (1 - fy), A2: (1 - fx) * fy, B2: fx * fy }
  return { A: 1 - fx, B: fx }
}

// URL: bg fg a b mix [text overlay focus align alignby match], then with three fonts
// fonts=3 c mix2 (mix = share of B, mix2 = share of C), with four fonts
// fonts=4 a2 b2 mix2. A slot's constraint is written only when it is not the
// default: <slot>c = category, <slot>t = trait (ac at bc bt cc ct a2c ...).
// focus: the font kept singled out in the overlay (a b c a2 b2).
function encodeState({ palette, mode, picks, customText, position, constraints, skeletonOverlay, focusSlot, skeletonAlign, skeletonAlignMethod, strokeMatcher }) {
  const params = new URLSearchParams()
  params.set('bg', toHex(palette.bg).slice(1))
  params.set('fg', toHex(palette.text).slice(1))
  params.set('a', picks.A)
  params.set('b', picks.B)
  if (customText.trim()) params.set('text', customText.trim())
  params.set('mix', String(position.x))
  if (skeletonOverlay && skeletonOverlay !== 'off') {
    params.set('overlay', skeletonOverlay)
    if (slotsByMode[mode].includes(focusSlot)) params.set('focus', slotParams[focusSlot])
  }
  if (encodeSkeletonAlign(skeletonAlign)) {
    params.set('align', encodeSkeletonAlign(skeletonAlign))
    if (skeletonAlignMethod && skeletonAlignMethod !== 'closest') params.set('alignby', skeletonAlignMethod)
  }
  if (strokeMatcher && strokeMatcher !== 'default') params.set('match', strokeMatcher)
  if (mode !== 2) {
    params.set('fonts', String(mode))
    for (const slot of slotsByMode[mode].slice(2)) params.set(slotParams[slot], picks[slot])
    params.set('mix2', String(position.y))
  }
  for (const slot of slotsByMode[mode]) {
    const fallback = defaultState.constraints[slot]
    if (constraints[slot].category !== fallback.category) params.set(`${slotParams[slot]}c`, constraints[slot].category)
    if (constraints[slot].trait !== fallback.trait) params.set(`${slotParams[slot]}t`, constraints[slot].trait)
  }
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
  if (value === null || value === '' || !Number.isFinite(parsed)) return fallback
  return Math.max(0, Math.min(100, Math.round(parsed)))
}

function decodeCustomText(value) {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, 48)
}

function normalizeCustomTextInput(value) {
  return (value ?? '').replace(/\s+/g, ' ').slice(0, 48)
}


function decodeOption(value, options, fallback) {
  return options.some((option) => option.value === value) ? value : fallback
}

// `previous` (the state on screen) fills in what the URL leaves out when
// moving through history: the fonts and constraints of slots not in use.
function decodeState(previous = null) {
  const params = new URLSearchParams(window.location.search)
  const bg = decodeHexColor(params.get('bg'))
  const text = decodeHexColor(params.get('fg'))
  const mode = params.get('fonts') === '4' ? 4 : params.get('fonts') === '3' ? 3 : 2
  const picks = {}
  const constraints = {}
  for (const slot of slotNames) {
    const value = params.get(slotParams[slot])
    const valid = fontMap.has(value) || (slotBase[slot] && cornerWeight(value) !== null)
    picks[slot] = valid ? value : previous?.picks[slot] ?? defaultState.picks[slot]
    const fallback = slotsByMode[mode].includes(slot)
      ? defaultState.constraints[slot]
      : previous?.constraints[slot] ?? defaultState.constraints[slot]
    constraints[slot] = {
      category: decodeCategory(params.get(`${slotParams[slot]}c`), fallback.category),
      trait: decodeTrait(params.get(`${slotParams[slot]}t`), fallback.trait)
    }
  }

  return {
    palette: bg && text
      ? {
          bg,
          text,
          contrast: contrastRatio(bg, text),
          bgLuminance: 0,
          textLuminance: 0
        }
      : previous?.palette ?? defaultState.palette,
    mode,
    picks,
    customText: decodeCustomText(params.get('text')),
    position: normalizePosition(
      mode,
      decodeComposition(params.get('mix'), defaultState.composition),
      decodeComposition(params.get('mix2'), mode === 2 ? previous?.position.y ?? 0 : 0)
    ),
    skeletonOverlay: decodeOption(params.get('overlay'), skeletonOverlayOptions, defaultState.skeletonOverlay),
    focusSlot: slotsByMode[mode].find((slot) => slotParams[slot] === params.get('focus')) ?? null,
    skeletonAlign: decodeSkeletonAlign(params.get('align')),
    skeletonAlignMethod: decodeOption(params.get('alignby'), skeletonAlignMethods, defaultState.skeletonAlignMethod),
    strokeMatcher: decodeOption(params.get('match'), strokeMatchers, defaultState.strokeMatcher),
    constraints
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

function escapeXml(value) {
  return String(value).replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char])
}

// A square SVG of a three- or four-font blend ({ glyphs, viewBox }).
function blendToSvg(view, { fill, background, title }) {
  const [x, y, width, height] = view.viewBox.split(' ').map(Number)
  const size = Math.max(width, height) * 1.1
  const box = [x + width / 2 - size / 2, y + height / 2 - size / 2, size, size].map((value) => Number(value.toFixed(2)))
  const paths = view.glyphs.map((glyph) => `<path d="${glyph.d}" transform="translate(${glyph.x} 0)"/>`).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.join(' ')}" width="1000" height="1000">` +
    `<title>${escapeXml(title)}</title>` +
    `<rect x="${box[0]}" y="${box[1]}" width="${size}" height="${size}" fill="${background}"/>` +
    `<g fill="${fill}" fill-rule="nonzero">${paths}</g></svg>`
}

async function makeShareImage({ palette, svg, lines }) {
  if (!svg) return ''

  const { background, foreground } = textPalette(palette)
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  const width = 1200
  const height = 630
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
  const size = lines.length > 2 ? 40 : 58
  ctx.font = `800 ${size}px Inter, ui-sans-serif, system-ui, sans-serif`
  lines.forEach((line, index) => ctx.fillText(line, 740, 282 + index * size * 1.2, 420))
  ctx.font = '700 22px Inter, ui-sans-serif, system-ui, sans-serif'
  ctx.fillText(`${pointMapping} / ${toHex(background)} / ${toHex(foreground)}`, 740, 540)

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

const defaultPairColors = { from: slotColors.A, to: slotColors.B }

// Overlay of one pairing of two fonts (per glyph: { from, to, structure,
// alignment, parts }): the detected centre line of both and, by mode, the
// corners and matched anchor pairs, the matched strokes and counters, the
// fitted placement or the stroke parts. `colors` are the two fonts' colours;
// `focus` ('from' / 'to') singles one of the two centre lines out.
const SkeletonOverlay = memo(function SkeletonOverlay({ debug, mode, amount, unit, colors = defaultPairColors, focus = null }) {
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
        <path d={layers.toLine} stroke={colors.to} strokeWidth={unit} strokeDasharray={`${unit * 2} ${unit * 3}`} opacity="0.6" />
        <path d={layers.fromLine} stroke={colors.from} strokeWidth={unit * 2.2} />
        <path d={layers.alignedLine} stroke={colors.to} strokeWidth={unit * 2.2} />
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
      <g className="overlay-fade" style={{ opacity: focus === 'to' ? 0.14 : 1 }}>
        <path d={layers.fromLine} stroke={colors.from} strokeWidth={lineWidth} opacity={focus === 'from' ? 1 : 0.35 + 0.65 * (1 - t)} />
      </g>
      <g className="overlay-fade" style={{ opacity: focus === 'from' ? 0.14 : 1 }}>
        <path d={layers.toLine} stroke={colors.to} strokeWidth={lineWidth} opacity={focus === 'to' ? 1 : 0.35 + 0.65 * t} />
      </g>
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
          {layers.fromFeatures.map((feature, index) => marker(feature, colors.from, `from-${index}`))}
          {layers.toFeatures.map((feature, index) => marker(feature, colors.to, `to-${index}`))}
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
})

// Three or four fonts. Everything is in a glyph's own coordinates and moved
// to where the blend puts that glyph, so only transforms and opacities change
// while the puck is dragged.
const gridOverlayUnit = 3.2
const glyphLists = new WeakMap()
const fontLines = new WeakMap()
const masterOutlines = new WeakMap()
const pairColorCache = new Map()

function asGlyphList(pairing) {
  if (!glyphLists.has(pairing)) glyphLists.set(pairing, [pairing])
  return glyphLists.get(pairing)
}

function fontLine(analysis) {
  if (!analysis) return ''
  if (!fontLines.has(analysis)) {
    fontLines.set(analysis, (analysis.skeleton?.branches ?? []).map((branch) => polylinePath(branch.points, branch.closed)).join(''))
  }
  return fontLines.get(analysis)
}

// The outline of one font as its master draws it.
function masterOutline(glyph, index) {
  if (!masterOutlines.has(glyph)) masterOutlines.set(glyph, new Map())
  const known = masterOutlines.get(glyph)
  if (!known.has(index)) {
    let d = ''
    try {
      d = blendGlyphMasters(glyph, { weights: glyph.advances.map((_, at) => (at === index ? 1 : 0)) }).d
    } catch {
      d = ''
    }
    known.set(index, d)
  }
  return known.get(index)
}

function pairColors(from, to) {
  const key = `${from} ${to}`
  if (!pairColorCache.has(key)) pairColorCache.set(key, { from, to })
  return pairColorCache.get(key)
}

// masters: buildTextMastersGrid(..., { debug: true }); placed: the blended
// glyphs ({ x, index }); weights and colors: one per font.
// "Center line" draws the blend's own centre line (the fonts' lines blended
// by the weights) carved into the ink, and every font's line in its colour,
// stronger the larger its share. The other modes show one pairing per glyph:
// the glyph's reference font with the focused font, or else with the font
// that has the largest share; a bar under the glyph shows which two.
// focus: index of the font singled out (its name is hovered or its dot is
// on); "Center line" also draws its outline, and `ghost` keeps the last one
// mounted so it can fade out.
function GridOverlay({ masters, placed, weights, colors, mode, focus, ghost, floor }) {
  if (mode === 'off' || !masters) return null
  const unit = gridOverlayUnit
  const ranked = weights.map((_, index) => index).sort((a, b) => weights[b] - weights[a])
  const pairMode = pairOverlays.includes(mode)

  return (
    <g className="skeleton-overlay overlay-in" key={mode} fill="none" strokeLinecap="round" strokeLinejoin="round" pointerEvents="none">
      {placed.map((item) => {
        const glyph = masters[item.index]
        const debug = glyph?.debug
        if (!glyph) return null
        let layer = null
        if (debug && !pairMode) {
          layer = (
            <>
              <path d={blendSkeletonMasters(debug.skeleton, weights)} stroke="var(--preview-bg)" strokeWidth={unit * 2.6} />
              {debug.fonts.map((font, index) => (
                <g key={index} className="overlay-fade" style={{ opacity: focus === null || focus === index ? 1 : 0.12 }}>
                  <path
                    d={fontLine(font)}
                    stroke={colors[index]}
                    strokeWidth={unit * (focus === index ? 2.2 : 1.7)}
                    opacity={focus === index ? 1 : 0.3 + 0.7 * weights[index]}
                  />
                </g>
              ))}
            </>
          )
        } else if (debug) {
          const reference = debug.reference
          const usable = (index) => index !== reference && debug.pairings[index]
          const target = focus !== null && usable(focus) ? focus : ranked.find(usable)
          if (target !== undefined) {
            const both = weights[reference] + weights[target]
            const amount = mode === 'anchors' ? Math.round((both > 0 ? weights[target] / both : 0.5) * 100) : 0
            const advance = glyph.advances.reduce((sum, value, index) => sum + value * weights[index], 0)
            layer = (
              <>
                <SkeletonOverlay
                  debug={asGlyphList(debug.pairings[target])}
                  mode={mode}
                  amount={amount}
                  unit={unit}
                  colors={pairColors(colors[reference], colors[target])}
                />
                <g strokeWidth={unit * 2.4} strokeLinecap="butt">
                  <line x1={advance * 0.25} x2={advance * 0.5} y1={floor} y2={floor} stroke={colors[reference]} />
                  <line x1={advance * 0.5} x2={advance * 0.75} y1={floor} y2={floor} stroke={colors[target]} strokeDasharray={`${unit * 2.4} ${unit * 1.6}`} />
                </g>
              </>
            )
          }
        }
        return (
          <g key={item.index} transform={`translate(${item.x} 0)`}>
            {layer}
            {ghost !== null && !pairMode ? (
              <path
                className="overlay-fade"
                d={masterOutline(glyph, ghost)}
                stroke={colors[ghost]}
                strokeWidth={unit * 1.3}
                fill={colors[ghost]}
                fillOpacity="0.12"
                style={{ opacity: focus === ghost ? 1 : 0 }}
              />
            ) : null}
          </g>
        )
      })}
    </g>
  )
}

// Weights the loaded font can be pinned at, other than its default.
function weightOptions(loaded) {
  const axis = loaded?.font ? fontVariationAxes(loaded.font).find((candidate) => candidate.tag === 'wght') : null
  if (!axis) return []
  return weightSteps.filter((weight) => weight >= axis.min && weight <= axis.max && weight !== axis.default)
}

// value: a font id (then `loaded` is that font once fetched) or "@700" (then
// the slot is `base` pinned at that weight).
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

const pickerLimit = 80

// Fonts for the open picker: within the slot's constraint, narrowed by the
// search; when the constraint leaves nothing, the search runs over everything.
function searchFonts(query, constraint) {
  const needle = query.trim().toLowerCase()
  const match = (list) => {
    if (!needle) return list
    const found = list.filter((font) => font.family.toLowerCase().includes(needle))
    const starts = (font) => (font.family.toLowerCase().startsWith(needle) ? 0 : 1)
    return found.sort((a, b) => starts(a) - starts(b) || (a.popularity ?? 9999) - (b.popularity ?? 9999))
  }
  const inside = fonts.filter((font) => (
    (constraint.category === 'all' || font.category === constraint.category) && matchesTrait(font, constraint.trait)
  ))
  const byPopularity = (list) => [...list].sort((a, b) => (a.popularity ?? 9999) - (b.popularity ?? 9999))
  const results = match(byPopularity(inside))
  if (results.length || !needle) return { results: results.slice(0, pickerLimit), outside: false }
  return { results: match(byPopularity(fonts)).slice(0, pickerLimit), outside: true }
}

// One font of the blend: its sample, and under it the name (which is the
// picker), a dice and the font's share. Clicking the name turns it into a
// search field with the category / trait filters and the matching fonts.
function FontSlot({
  slot, family, sample, share, value, constraint, align, drop, loading, weightBase,
  open, onOpen, onPick, onConstraint, onDice, color, pinned, onPin, onHover
}) {
  const rootRef = useRef(null)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const { results, outside } = useMemo(
    () => (open ? searchFonts(query, constraint) : { results: [], outside: false }),
    [open, query, constraint]
  )
  const weights = weightBase?.weights ?? []
  const chosenWeight = cornerWeight(value)
  const listId = `font-list-${slot}`

  useEffect(() => {
    if (!open) return undefined
    setQuery('')
    setActive(0)
    inputRef.current?.focus()
    const onPointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) onOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active, results])

  function choose(next) {
    onPick(next)
    onOpen(false)
  }

  function handleKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault()
      onOpen(false)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!results.length) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((current) => (current + step + results.length) % results.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (results[active]) choose(results[active].id)
    }
  }

  return (
    <div
      ref={rootRef}
      className={`slot slot-${align}${open ? ' slot-open' : ''}${color ? ' slot-colored' : ''}`}
      style={{ '--share': share, '--slot-color': color ?? undefined }}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') onHover(true)
      }}
      onPointerLeave={() => onHover(false)}
      onFocus={(event) => {
        if (event.target.matches?.(':focus-visible') && event.target.tagName === 'BUTTON') onHover(true)
      }}
      onBlur={() => onHover(false)}
    >
      <button type="button" className="slot-sample" tabIndex="-1" aria-hidden="true" onClick={() => onOpen(!open)}>
        {sample ? (
          <svg viewBox={sample.viewBox} preserveAspectRatio={`${align === 'left' ? 'xMin' : align === 'right' ? 'xMax' : 'xMid'}YMid meet`}>
            <GlyphPaths glyphs={sample.glyphs} maskPrefix={`fontico-sample-${slot}`} />
          </svg>
        ) : <span className="slot-sample-wait">{loading ? '···' : ''}</span>}
      </button>
      <div className="slot-line">
        {color && !open ? (
          <button
            type="button"
            className={`slot-dot${pinned ? ' active' : ''}`}
            aria-pressed={pinned}
            aria-label={`Single out font ${slot} (${family}) in the overlay`}
            title={pinned ? 'Stop singling this font out' : 'Keep this font singled out in the overlay'}
            onClick={onPin}
          >
            <span aria-hidden="true" />
          </button>
        ) : null}
        {open ? (
          <input
            ref={inputRef}
            className="slot-search"
            type="text"
            role="combobox"
            aria-label={`Search fonts for font ${slot}`}
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={results[active] ? `${listId}-${results[active].id}` : undefined}
            autoComplete="off"
            spellCheck="false"
            placeholder={family}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(0)
            }}
            onKeyDown={handleKeyDown}
          />
        ) : (
          <button
            type="button"
            className="slot-name"
            aria-haspopup="listbox"
            aria-label={`Font ${slot}: ${family}. Change font`}
            title="Change font"
            onClick={() => onOpen(true)}
          >
            <span>{family}</span>
            <ChevronDown size={12} aria-hidden="true" />
          </button>
        )}
        <button type="button" className="slot-dice" aria-label={`Random font ${slot}`} title="Random font (within this slot's filters)" onClick={onDice}>
          <Dices size={15} />
        </button>
        <strong className="slot-share" aria-label={`${Math.round(share * 100)} percent`}>{Math.round(share * 100)}%</strong>
      </div>
      {open ? (
        <div className={`picker picker-${drop}`}>
          <div className="picker-filters">
            <select
              aria-label={`Category for font ${slot}`}
              value={constraint.category}
              onChange={(event) => onConstraint({ ...constraint, category: event.target.value })}
            >
              <option value="all">Any category</option>
              {categoryOrder.map((category) => (
                <option key={category} value={category}>{category}</option>
              ))}
            </select>
            <select
              aria-label={`Trait for font ${slot}`}
              value={constraint.trait}
              onChange={(event) => onConstraint({ ...constraint, trait: event.target.value })}
            >
              {traitOptions.map((trait) => (
                <option key={trait.value} value={trait.value}>{trait.label}</option>
              ))}
            </select>
          </div>
          {weights.length || chosenWeight !== null ? (
            <div className="picker-weights" role="group" aria-label={`${weightBase.family} at another weight`}>
              <span>{weightBase.family} at</span>
              {weights.map((weight) => (
                <button
                  key={weight}
                  type="button"
                  className={chosenWeight === weight ? 'active' : ''}
                  aria-pressed={chosenWeight === weight}
                  onClick={() => choose(`@${weight}`)}
                >
                  {weight}
                </button>
              ))}
              {chosenWeight !== null && !weights.includes(chosenWeight) ? <em>{chosenWeight} not available</em> : null}
            </div>
          ) : null}
          {outside ? <p className="picker-note">Nothing within the filters. From all fonts:</p> : null}
          <ul ref={listRef} id={listId} className="picker-list" role="listbox" aria-label={`Fonts for font ${slot}`}>
            {results.map((font, index) => (
              <li
                key={font.id}
                id={`${listId}-${font.id}`}
                role="option"
                aria-selected={index === active}
                className={font.id === value ? 'current' : ''}
                onPointerMove={() => setActive(index)}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => choose(font.id)}
              >
                <span>{font.family}</span>
                <small>{font.category}</small>
              </li>
            ))}
            {!results.length ? <li className="picker-empty" role="presentation">No fonts found</li> : null}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

const padSnapPoints = [0, 25, 50, 75, 100]
// Triangle snap points as [x, y]: the vertices, edge midpoints and centroid.
const triangleSnapPoints = [[0, 0], [100, 0], [0, 100], [50, 0], [0, 50], [50, 50], [33, 33]]
const padCenter = { square: [50, 50], triangle: [33, 33] }

function snapPadValue(value) {
  const near = padSnapPoints.find((point) => Math.abs(point - value) <= 2)
  return near ?? value
}

function snapTriangle(x, y) {
  const near = triangleSnapPoints.find(([px, py]) => Math.abs(px - x) + Math.abs(py - y) <= 4)
  return near ?? [x, y]
}

// The two-dimensional blend control, drawn around the blended text.
// square: four fonts, A bottom-left, B bottom-right, A2 top-left, B2 top-right;
//   x is axis 1 (A → B), y is axis 2 (A → A2).
// triangle: three fonts, A bottom-left, B bottom-right, C top; x is the share
//   of B and y the share of C (x + y <= 100), so the puck sits at
//   (x + y / 2, y) on screen.
function PadField({ shape, x, y, shares, label, colors, onMove, onStart, onCommit, children }) {
  const fieldRef = useRef(null)
  const draggingRef = useRef(false)
  const triangle = shape === 'triangle'
  const puckX = triangle ? x + y / 2 : x

  function pointFromEvent(event) {
    const rect = fieldRef.current.getBoundingClientRect()
    const u = Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1) * 100
    const v = Math.min(Math.max(1 - (event.clientY - rect.top) / rect.height, 0), 1) * 100
    if (!triangle) return [snapPadValue(Math.round(u)), snapPadValue(Math.round(v))]
    // Outside the triangle the puck stays on the nearest edge at that height.
    const cy = Math.round(v)
    const cx = Math.round(Math.min(Math.max(u - v / 2, 0), 100 - cy))
    return snapTriangle(Math.min(cx, 100 - cy), cy)
  }

  function handlePointerDown(event) {
    if (event.button !== 0) return
    event.preventDefault()
    fieldRef.current.focus({ preventScroll: true })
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
    const clamp = (value, max = 100) => Math.min(Math.max(value, 0), max)
    if (triangle) {
      // Arrows move the puck on screen: up and down keep it at the same
      // horizontal place, trading A and B equally for C.
      const nextY = clamp(y + move[1])
      const nextX = clamp(Math.round(puckX + move[0] - nextY / 2), 100 - nextY)
      onMove(nextX, nextY)
    } else {
      onMove(clamp(x + move[0]), clamp(y + move[1]))
    }
    onCommit()
  }

  function center() {
    onMove(...padCenter[shape])
    onCommit()
  }

  return (
    <div
      ref={fieldRef}
      className={`blend-field pad pad-${shape}`}
      role="slider"
      tabIndex="0"
      aria-label={label}
      aria-valuetext={shares}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onKeyDown={handleKeyDown}
      onDoubleClick={center}
      style={{ '--pad-x': `${puckX}%`, '--pad-y': `${100 - y}%` }}
    >
      {triangle ? (
        <svg className="pad-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polygon points="50,0 0,100 100,100" />
          {[[0, 100], [100, 100], [50, 0]].map(([vx, vy], index) => (
            <line
              key={index}
              className={`pad-spoke${colors ? ' pad-spoke-color' : ''}`}
              style={colors ? { stroke: colors[index] } : undefined}
              x1={puckX}
              y1={100 - y}
              x2={vx}
              y2={vy}
            />
          ))}
        </svg>
      ) : (
        <>
          <span className="pad-axis pad-axis-x" aria-hidden="true" />
          <span className="pad-axis pad-axis-y" aria-hidden="true" />
        </>
      )}
      {!triangle && colors ? colors.map((color, index) => (
        <span key={index} className={`pad-corner pad-corner-${index}`} style={{ background: color }} aria-hidden="true" />
      )) : null}
      {children}
      <span className="pad-puck" aria-hidden="true" />
    </div>
  )
}

function ActionButton({ copied, icon, copiedIcon = <Check size={15} />, children, ...props }) {
  return (
    <button className="action-button" type="button" {...props}>
      {copied ? copiedIcon : icon}
      <span>{copied ? 'Copied' : children}</span>
    </button>
  )
}

function glyphBlendBounds(blended) {
  return mergeBounds(blended.glyphs.map((glyph) => {
    const own = pathBounds(glyph.d)
    return own ? { x1: own.x1 + glyph.x, y1: own.y1, x2: own.x2 + glyph.x, y2: own.y2 } : null
  }))
}

function App() {
  const initial = useMemo(() => decodeState(), [])
  const [palette, setPalette] = useState(initial.palette)
  const [mode, setMode] = useState(initial.mode)
  const [picks, setPicks] = useState(initial.picks)
  const [customText, setCustomText] = useState(initial.customText)
  // Where the blend is: x is the slider / axis 1 / share of B, y is axis 2 /
  // share of C. `live` follows the pointer; `position` is what the URL holds.
  const [position, setPosition] = useState(initial.position)
  const [live, setLive] = useState(initial.position)
  const [skeletonOverlay, setSkeletonOverlay] = useState(initial.skeletonOverlay)
  // The font singled out in the overlay: kept (its dot is on; in the URL) or
  // for as long as its name is hovered. `shownFocus` lingers so it can fade.
  const [focusSlot, setFocusSlot] = useState(initial.focusSlot)
  const [hoverSlot, setHoverSlot] = useState(null)
  const [shownFocus, setShownFocus] = useState(initial.focusSlot)
  const lastOverlayRef = useRef(initial.skeletonOverlay === 'off' ? 'skeleton' : initial.skeletonOverlay)
  const [skeletonAlign, setSkeletonAlign] = useState(initial.skeletonAlign)
  const [skeletonAlignMethod, setSkeletonAlignMethod] = useState(initial.skeletonAlignMethod)
  const [strokeMatcher, setStrokeMatcher] = useState(initial.strokeMatcher)
  const [constraints, setConstraints] = useState(initial.constraints)
  const skipHistoryPushRef = useRef(true)
  const lastHistoryPushRef = useRef(0)
  // Fetched fonts by slot; one is current when its id is the slot's pick.
  const [loaded, setLoaded] = useState({})
  const [failed, setFailed] = useState({})
  const [interpolatorState, setInterpolatorState] = useState({
    interpolator: null,
    diagnostics: null,
    busy: true,
    error: ''
  })
  const [messages, setMessages] = useState([])
  const [copiedLink, setCopiedLink] = useState(false)
  const [copiedCss, setCopiedCss] = useState(false)
  const [openSlot, setOpenSlot] = useState(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef(null)
  const downloadRef = useRef(null)
  // The variable font is built in a worker: { busy, done, total }.
  const [fontExport, setFontExport] = useState({ busy: false, done: 0, total: 0 })
  const exportWorkerRef = useRef(null)
  const liveRef = useRef(initial.position)
  const isScrubbingRef = useRef(false)
  const stateRef = useRef(null)
  stateRef.current = { palette, picks, constraints, position }

  const activeSlots = slotsByMode[mode]
  const activeFontA = fontMap.get(picks.A) ?? fontMap.get(defaultState.picks.A)
  const activeFontB = fontMap.get(picks.B) ?? fontMap.get(defaultState.picks.B)
  const previewPalette = textPalette(palette)
  const morphAmount = live.x
  const jointFontName = useMemo(() => makeJointFontName(activeFontA, activeFontB), [activeFontA, activeFontB])
  const previewText = customText.trim()
  const compositionText = previewText || jointFontName
  const alignOptions = useMemo(() => ({ ...skeletonAlign, method: skeletonAlignMethod }), [skeletonAlign, skeletonAlignMethod])
  // Everything the engine is given besides the fonts and the text.
  const morphOptions = useMemo(() => ({ align: alignOptions, ...(strokeMatcher === 'deep' ? { matcher: 'deep' } : {}) }), [alignOptions, strokeMatcher])

  const loadedA = loaded.A?.id === picks.A ? loaded.A : null
  const loadedB = loaded.B?.id === picks.B ? loaded.B : null
  // The extra slots: a font of their own, or font A / B at another weight.
  const resolvedC = useMemo(() => resolveCorner(picks.C, loadedA, loaded.C), [picks.C, loadedA, loaded.C])
  const resolvedA2 = useMemo(() => resolveCorner(picks.A2, loadedA, loaded.A2), [picks.A2, loadedA, loaded.A2])
  const resolvedB2 = useMemo(() => resolveCorner(picks.B2, loadedB, loaded.B2), [picks.B2, loadedB, loaded.B2])
  const resolved = { A: loadedA, B: loadedB, C: resolvedC, A2: resolvedA2, B2: resolvedB2 }
  const familyOf = (slot) => {
    if (resolved[slot]) return resolved[slot].family
    const weight = cornerWeight(picks[slot])
    if (weight !== null) return `${(slotBase[slot] === 'A' ? activeFontA : activeFontB).family} ${weight}`
    return fontMap.get(picks[slot])?.family ?? slot
  }
  const families = Object.fromEntries(activeSlots.map((slot) => [slot, familyOf(slot)]))
  const shares = slotShares(mode, live.x, live.y)
  const committedShares = slotShares(mode, position.x, position.y)
  const shareLines = activeSlots.map((slot) => `${Math.round(committedShares[slot] * 100)}% ${families[slot]}`)
  const overlayOn = skeletonOverlay !== 'off'
  const activeFocus = overlayOn
    ? [hoverSlot, focusSlot].find((slot) => activeSlots.includes(slot)) ?? null
    : null
  const stateForUrl = { palette, mode, picks, customText, position, constraints, skeletonOverlay, focusSlot, skeletonAlign, skeletonAlignMethod, strokeMatcher }
  const query = encodeState(stateForUrl)
  const shareUrl = `${window.location.origin}${window.location.pathname}?${query}`
  const css = [
    `--composition-bg: ${toHex(previewPalette.background)};`,
    `--composition-text: ${toHex(previewPalette.foreground)};`,
    ...activeSlots.map((slot) => `--composition-font-${slot.toLowerCase()}: "${families[slot]}";`),
    ...activeSlots.map((slot) => `--composition-${slot.toLowerCase()}-percent: ${Math.round(committedShares[slot] * 100)};`),
    `--composition-morph-amount: ${position.x};`,
    ...(mode === 2 ? [] : [`--composition-morph-amount-2: ${position.y};`]),
    `--composition-mapper: ${pointMapping};`
  ].join('\n')
  const twitterUrl = `https://twitter.com/intent/tweet?${new URLSearchParams({
    text: shareLines.join(' / '),
    url: shareUrl
  }).toString()}`

  // Fetch the font of every slot in use.
  const wanted = activeSlots.filter((slot) => fontMap.has(picks[slot])).map((slot) => `${slot}:${picks[slot]}`).join(' ')
  useEffect(() => {
    let cancelled = false
    setMessages([])
    for (const entry of wanted.split(' ').filter(Boolean)) {
      const [slot, id] = entry.split(':')
      const option = fontMap.get(id)
      loadGoogleFont(option)
        .then((font) => {
          if (!cancelled) setLoaded((current) => (current[slot] === font ? current : { ...current, [slot]: font }))
        })
        .catch(() => {
          if (cancelled) return
          setFailed((current) => ({ ...current, [slot]: id }))
          setMessages([`Could not load ${option.family} from Google Fonts.`])
        })
    }
    return () => {
      cancelled = true
    }
  }, [wanted])
  const isLoading = (slot) => fontMap.has(picks[slot]) && loaded[slot]?.id !== picks[slot] && failed[slot] !== picks[slot]
  const loadingAny = activeSlots.some(isLoading)

  useEffect(() => {
    const nextUrl = `${window.location.pathname}?${query}`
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
  }, [query])

  useEffect(() => {
    const onPopState = () => {
      const next = decodeState(stateRef.current)
      skipHistoryPushRef.current = true
      lastHistoryPushRef.current = 0
      isScrubbingRef.current = false
      liveRef.current = next.position
      setPalette(next.palette)
      setMode(next.mode)
      setPicks(next.picks)
      setCustomText(next.customText)
      setPosition(next.position)
      setLive(next.position)
      setSkeletonOverlay(next.skeletonOverlay)
      setFocusSlot(next.focusSlot)
      setHoverSlot(null)
      setSkeletonAlign(next.skeletonAlign)
      setSkeletonAlignMethod(next.skeletonAlignMethod)
      setStrokeMatcher(next.strokeMatcher)
      setConstraints(next.constraints)
      setOpenSlot(null)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  // Two fonts: the pairwise interpolator (it also feeds the skeleton overlay).
  useEffect(() => {
    let cancelled = false
    const canBuild = mode === 2 && loadedA?.font && loadedB?.font

    if (!canBuild) {
      setInterpolatorState({ interpolator: null, diagnostics: null, busy: mode === 2 && loadingAny, error: '' })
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

        const interpolator = buildTextInterpolator(pathA, pathB, morphOptions)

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
  }, [mode, compositionText, loadedA, loadedB, loadingAny, morphOptions])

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
    if (mode !== 2) return null
    if (live.x === 0 && loadedA) return textPath(loadedA.font, compositionText)
    if (live.x === 100 && loadedB) return textPath(loadedB.font, compositionText)
    return null
  }, [mode, compositionText, live.x, loadedA, loadedB])
  const centerPathBounds = useMemo(() => (
    endpointCenterPath
      ? pathBounds(endpointCenterPath.d)
      : mergeBounds(morphPaths.flatMap((glyph) => [pathBounds(glyph.fillPath), pathBounds(glyph.holePath)]))
  ), [endpointCenterPath, morphPaths])
  const morphViewBox = useMemo(() => viewBoxForBounds(centerPathBounds), [centerPathBounds])

  // Three or four fonts: compatible masters for the text, blended at the puck.
  const multiFonts = useMemo(() => {
    if (mode === 2) return null
    const members = slotsByMode[mode].map((slot) => ({ A: loadedA, B: loadedB, C: resolvedC, A2: resolvedA2, B2: resolvedB2 })[slot])
    return members.every((member) => member?.font) ? members.map((member) => member.font) : null
  }, [mode, loadedA, loadedB, resolvedC, resolvedA2, resolvedB2])
  const multiMasters = useMemo(() => {
    if (!multiFonts) return null
    try {
      // debug: what the overlays draw; it is a by-product of the pairing.
      return buildTextMastersGrid(multiFonts, compositionText.replace(/\n/g, ' '), { ...morphOptions, debug: true })
    } catch {
      return null
    }
  }, [multiFonts, compositionText, morphOptions])
  const multiView = useMemo(() => {
    if (!multiMasters) return null
    try {
      const location = mode === 3
        ? { weights: triangleWeights(live.x / 100, live.y / 100) }
        : [live.x / 100, live.y / 100]
      const blended = blendTextMasters(multiMasters, location)
      // The view box hugs the ink, as it does for the two-font morph, so the
      // text is drawn at the same size in every mode.
      const bounds = glyphBlendBounds(blended)
      return { ...blended, floor: (bounds?.y2 ?? 250) + 26, viewBox: bounds ? viewBoxForBounds(bounds) : `-40 -1000 ${Math.round(blended.width + 80)} 1350` }
    } catch {
      return null
    }
  }, [multiMasters, mode, live.x, live.y])
  useEffect(() => {
    if (activeFocus) setShownFocus(activeFocus)
  }, [activeFocus])
  useEffect(() => {
    if (skeletonOverlay !== 'off') lastOverlayRef.current = skeletonOverlay
  }, [skeletonOverlay])
  const slotWeights = activeSlots.map((slot) => shares[slot])
  const activeColors = activeSlots.map((slot) => slotColors[slot])
  const focusIndex = activeFocus ? activeSlots.indexOf(activeFocus) : null
  const ghostIndex = activeSlots.includes(shownFocus) ? activeSlots.indexOf(shownFocus) : null
  const skeletonDebug = mode === 2 && skeletonOverlay !== 'off'
    ? interpolatorState.interpolator?.debug ?? null
    : null
  const overlayUnit = centerPathBounds
    ? Math.max(centerPathBounds.y2 - centerPathBounds.y1, 1) / 260
    : 1
  const hasPreview = mode === 2
    ? Boolean(endpointCenterPath?.d) || safeMorphFrameHasPaths(morph)
    : Boolean(multiView?.glyphs.length)
  // Each font's own sample: the preview text when it is short, else "Ag".
  const sampleText = compositionText.length <= 14 ? compositionText : 'Ag'
  const samples = useMemo(() => {
    const members = { A: loadedA, B: loadedB, C: resolvedC, A2: resolvedA2, B2: resolvedB2 }
    return Object.fromEntries(slotsByMode[mode].map((slot) => {
      if (!members[slot]?.font) return [slot, null]
      try {
        const path = textPath(members[slot].font, sampleText, { alignX: 'left' })
        return [slot, path ? { glyphs: path.glyphs, viewBox: viewBoxForBounds(pathBounds(path.d ?? '')) } : null]
      } catch {
        return [slot, null]
      }
    }))
  }, [mode, loadedA, loadedB, resolvedC, resolvedA2, resolvedB2, sampleText])
  const statusMessage = useMemo(() => {
    if (messages.length) return messages[0]
    if (loadingAny) return 'Loading font outlines...'
    if (mode === 2) {
      if (interpolatorState.error) return interpolatorState.error
      if (renderedMorph.error) return renderedMorph.error
      if (interpolatorState.busy || !hasPreview) return 'Building interpolation...'
    } else if (!hasPreview) {
      return multiFonts ? 'These fonts could not be blended.' : 'Building interpolation...'
    }
    return ''
  }, [hasPreview, interpolatorState, loadingAny, messages, mode, multiFonts, renderedMorph.error])

  useEffect(() => () => exportWorkerRef.current?.terminate(), [])

  useEffect(() => {
    // A drag that ends outside its control still ends.
    const stopScrubbing = () => {
      if (isScrubbingRef.current) commitPosition()
    }
    window.addEventListener('pointerup', stopScrubbing)
    window.addEventListener('blur', stopScrubbing)
    return () => {
      window.removeEventListener('pointerup', stopScrubbing)
      window.removeEventListener('blur', stopScrubbing)
    }
  }, [])

  useEffect(() => {
    if (!menuOpen) return undefined
    const onPointerDown = (event) => {
      if (!menuRef.current?.contains(event.target)) setMenuOpen(false)
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  function samePosition(a, b) {
    return a.x === b.x && a.y === b.y
  }

  function moveTo(x, y = liveRef.current.y, forMode = mode) {
    const next = normalizePosition(forMode, x, y)
    liveRef.current = next
    setLive((current) => (samePosition(current, next) ? current : next))
    if (!isScrubbingRef.current) setPosition((current) => (samePosition(current, next) ? current : next))
  }

  function commitPosition() {
    isScrubbingRef.current = false
    const next = liveRef.current
    setPosition((current) => (samePosition(current, next) ? current : next))
  }

  function startScrubbing() {
    isScrubbingRef.current = true
  }

  function changeMode(next) {
    if (next === mode) return
    setOpenSlot(null)
    setMode(next)
    isScrubbingRef.current = false
    moveTo(liveRef.current.x, liveRef.current.y, next)
  }

  function toggleOverlay() {
    setSkeletonOverlay((current) => (current === 'off' ? lastOverlayRef.current : 'off'))
  }

  function pickFont(slot, value) {
    setPicks((current) => ({ ...current, [slot]: value }))
  }

  function randomizeSlot(slot) {
    const others = activeSlots.map((name) => picks[name])
    pickFont(slot, randomFontFor(constraints[slot], others))
  }

  function randomizeColors() {
    setPalette(createRandomPalette())
  }

  function resetColors() {
    setPalette(defaultPalette)
  }

  function randomizeFonts() {
    setPicks((current) => ({ ...current, ...randomPicks(activeSlots, constraints) }))
    isScrubbingRef.current = false
    moveTo(...(mode === 3 ? padCenter.triangle : mode === 4 ? padCenter.square : [defaultState.composition]))
  }

  function randomizeEverything() {
    randomizeColors()
    randomizeFonts()
  }

  function currentSvg() {
    const options = {
      fill: toHex(previewPalette.foreground),
      background: toHex(previewPalette.background),
      title: mode === 2 ? compositionText.replace('\n', ' / ') : shareLines.join(' / ')
    }
    if (mode === 2) return morph ? morphFrameToSvg(morph, options) : ''
    return multiView ? blendToSvg(multiView, options) : ''
  }

  const fileStem = `fontico-${[position.x, ...(mode === 2 ? [] : [position.y])].join('-')}-${activeSlots.map((slot) => safeFileName(families[slot])).join('-')}`

  async function downloadImage() {
    if (!downloadRef.current) return
    try {
      const url = await makeShareImage({ palette, svg: currentSvg(), lines: shareLines })
      if (!url) return
      downloadRef.current.href = url
      downloadRef.current.download = `${fileStem}.png`
      downloadRef.current.click()
    } catch {
      setMessages(['Could not export this PNG. Try another color or font pair.'])
    }
  }

  // A real variable font. Two fonts: A at 0, B at 100 on the "MRPH" axis.
  // Four: A2 / B2 at 100 on a second axis "MRP2". Three: B at MRPH 100, C at
  // MRP2 100, inside the triangle MRPH + MRP2 <= 100. Built in a worker so the
  // page stays usable; the button shows how far it is.
  function downloadVariableFont() {
    if (fontExport.busy || !loadedA?.font || !loadedB?.font || !downloadRef.current) return
    if (mode !== 2 && !multiFonts) return
    const masters = multiFonts ?? [loadedA.font, loadedB.font]
    const corners = { 2: [[0], [100]], 3: [[0, 0], [100, 0], [0, 100]], 4: [[0, 0], [100, 0], [0, 100], [100, 100]] }[mode]
    const middle = { 2: { name: 'Half', location: [50] }, 3: { name: 'Middle', location: [33.33, 33.33] }, 4: { name: 'Middle', location: [50, 50] } }[mode]
    const options = {
      familyName: `${activeSlots.map((slot) => families[slot]).join(' ')} Morph`,
      instances: [...activeSlots.map((slot, index) => ({ name: families[slot], location: corners[index] })), middle],
      ...morphOptions
    }
    const fileName = `fontico-${activeSlots.map((slot) => safeFileName(families[slot])).join('-')}-variable.ttf`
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
        finish(multiFonts ? exportVariableFontGrid(multiFonts, options) : exportVariableFont(loadedA.font, loadedB.font, options))
      } catch {
        setMessages(['Could not export a variable font for these fonts.'])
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
      else setMessages(['Could not export a variable font for these fonts.'])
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
    if (!downloadRef.current) return
    try {
      const svg = currentSvg()
      if (!svg) return
      const blob = new Blob([svg], { type: 'image/svg+xml' })
      const url = URL.createObjectURL(blob)
      downloadRef.current.href = url
      downloadRef.current.download = `${fileStem}.svg`
      downloadRef.current.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 0)
    } catch {
      setMessages(['Could not export this SVG. Try another font pair.'])
    }
  }

  const exportLabel = fontExport.busy
    ? `Building ${fontExport.total ? Math.round((100 * fontExport.done) / fontExport.total) : 0}%`
    : 'Variable font'
  const weightBases = {
    A: { family: activeFontA.family, weights: weightOptions(loadedA) },
    B: { family: activeFontB.family, weights: weightOptions(loadedB) }
  }
  const slot = (name, align, drop) => (
    <FontSlot
      key={name}
      slot={name}
      family={families[name]}
      sample={samples[name]}
      share={shares[name]}
      value={picks[name]}
      constraint={constraints[name]}
      align={align}
      drop={drop}
      loading={isLoading(name)}
      weightBase={slotBase[name] ? weightBases[slotBase[name]] : null}
      open={openSlot === name}
      onOpen={(next) => setOpenSlot((current) => (next ? name : current === name ? null : current))}
      onPick={(value) => pickFont(name, value)}
      onConstraint={(next) => setConstraints((current) => ({ ...current, [name]: next }))}
      onDice={() => randomizeSlot(name)}
      color={overlayOn ? slotColors[name] : null}
      pinned={focusSlot === name}
      onPin={() => setFocusSlot((current) => (current === name ? null : name))}
      onHover={(on) => setHoverSlot((current) => (on ? name : current === name ? null : current))}
    />
  )
  const preview = (
    <>
      <svg
        className="morph-preview"
        viewBox={multiView?.viewBox ?? morphViewBox}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={`${compositionText}: ${shareLines.join(', ')}`}
      >
        {mode !== 2 ? (multiView?.glyphs ?? []).map((glyph, index) => (
          <path key={`blend-${index}`} d={glyph.d} transform={`translate(${glyph.x} 0)`} fill="currentColor" fillRule="nonzero" />
        )) : endpointCenterPath ? (
          <GlyphPaths glyphs={endpointCenterPath.glyphs} maskPrefix="fontico-center-endpoint" />
        ) : (
          <GlyphPaths glyphs={morphPaths} maskPrefix="fontico-morph" />
        )}
        {mode === 2 ? (
          <SkeletonOverlay
            debug={skeletonDebug}
            mode={skeletonOverlay}
            amount={morphAmount}
            unit={overlayUnit}
            focus={activeFocus === 'A' ? 'from' : activeFocus === 'B' ? 'to' : null}
          />
        ) : multiView ? (
          <GridOverlay
            key={skeletonOverlay}
            masters={multiMasters}
            placed={multiView.glyphs}
            weights={slotWeights}
            colors={activeColors}
            mode={skeletonOverlay}
            focus={focusIndex}
            ghost={ghostIndex}
            floor={multiView.floor}
          />
        ) : null}
      </svg>
      {!hasPreview ? <div className="stage-status">{statusMessage || 'Building interpolation...'}</div> : null}
    </>
  )
  const valueText = shareLines.join(', ')

  return (
    <main
      className="app"
      style={{
        '--preview-bg': toRgbCss(previewPalette.background),
        '--preview-text': toRgbCss(previewPalette.foreground)
      }}
    >
      <header className="toolbar">
        <div className="brand">
          <Sparkles size={16} />
          <span>Fontico</span>
        </div>
        <div className="toolbar-actions">
          <div className="mode-switch" role="group" aria-label="Number of fonts">
            {[2, 3, 4].map((count) => (
              <button
                key={count}
                type="button"
                className={mode === count ? 'active' : ''}
                aria-pressed={mode === count}
                aria-label={`${count} fonts`}
                title={`${count} fonts`}
                onClick={() => changeMode(count)}
              >
                {count}
              </button>
            ))}
            <span aria-hidden="true">fonts</span>
          </div>
          <button type="button" className="tool-button" onClick={randomizeFonts} aria-label="Randomize fonts" title="Randomize the fonts (each within its own filters)">
            <Dices size={17} />
          </button>
          <button
            type="button"
            className={`tool-button${overlayOn ? ' active' : ''}`}
            aria-label="Skeleton overlay"
            aria-pressed={overlayOn}
            title={overlayOn ? 'Hide the skeleton overlay' : 'Show the skeleton overlay'}
            onClick={toggleOverlay}
          >
            <Layers size={17} />
          </button>
          <div className="menu-anchor" ref={menuRef}>
            <button
              type="button"
              className={`tool-button${menuOpen ? ' active' : ''}`}
              aria-label="Options, export and share"
              title="Options, export and share"
              aria-expanded={menuOpen}
              aria-controls="app-menu"
              onClick={() => setMenuOpen((current) => !current)}
            >
              {menuOpen ? <X size={17} /> : <SlidersHorizontal size={17} />}
            </button>
            {menuOpen ? (
              <div className="menu" id="app-menu" role="dialog" aria-label="Options, export and share">
                <section>
                  <h2>Randomize</h2>
                  <div className="menu-grid menu-grid-2">
                    <ActionButton icon={<Dices size={15} />} onClick={randomizeEverything} aria-label="Randomize all">Everything</ActionButton>
                    <ActionButton icon={<Shuffle size={15} />} onClick={randomizeFonts} aria-label="Randomize all fonts">Fonts</ActionButton>
                  </div>
                </section>
                <section>
                  <h2>Colour</h2>
                  <div className="menu-grid menu-grid-2">
                    <ActionButton icon={<Palette size={15} />} onClick={randomizeColors} aria-label="Randomize color">Random</ActionButton>
                    <ActionButton
                      icon={<RotateCcw size={15} />}
                      onClick={resetColors}
                      disabled={toHex(palette.bg) === toHex(defaultPalette.bg) && toHex(palette.text) === toHex(defaultPalette.text)}
                      aria-label="Reset colours"
                      title="Back to light grey on black"
                    >
                      Reset
                    </ActionButton>
                  </div>
                </section>
                <section>
                  <h2><label htmlFor="preview-text">Preview text</label></h2>
                  <input
                    id="preview-text"
                    type="text"
                    value={customText}
                    maxLength="48"
                    placeholder={jointFontName}
                    onChange={(event) => setCustomText(normalizeCustomTextInput(event.target.value))}
                  />
                </section>
                <section>
                  <h2>Skeleton alignment</h2>
                  <div className="menu-grid menu-grid-4" role="group" aria-label="Skeleton alignment">
                    {skeletonAlignOptions.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className={`chip${skeletonAlign[option.value] ? ' active' : ''}`}
                        aria-pressed={skeletonAlign[option.value]}
                        onClick={() => setSkeletonAlign((current) => ({ ...current, [option.value]: !current[option.value] }))}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                  <label className="menu-row">
                    <span>Align by</span>
                    <select value={skeletonAlignMethod} onChange={(event) => setSkeletonAlignMethod(event.target.value)}>
                      {skeletonAlignMethods.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="menu-row">
                    <span>Matching</span>
                    <select value={strokeMatcher} onChange={(event) => setStrokeMatcher(event.target.value)}>
                      {strokeMatchers.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="menu-row">
                    <span>Overlay</span>
                    <select value={skeletonOverlay} onChange={(event) => setSkeletonOverlay(event.target.value)}>
                      {skeletonOverlayOptions.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                  {overlayOn ? (
                    <p className="menu-hint">
                      {mode === 2 || !pairOverlays.includes(skeletonOverlay)
                        ? 'Each font has a colour. Hover a font\'s name, or press its dot, to single it out.'
                        : 'Each glyph shows the font the others were paired with (solid) and the strongest font (dashed); the bar under it says which. Hover a name or press its dot to choose the font.'}
                    </p>
                  ) : null}
                </section>
                <section>
                  <h2>Export</h2>
                  <div className="menu-grid menu-grid-3">
                    <ActionButton icon={<Download size={15} />} onClick={downloadImage} disabled={!hasPreview}>PNG</ActionButton>
                    <ActionButton icon={<Download size={15} />} onClick={downloadSvg} disabled={!hasPreview}>SVG</ActionButton>
                    <ActionButton
                      icon={<Download size={15} />}
                      onClick={downloadVariableFont}
                      disabled={fontExport.busy || !hasPreview}
                      aria-busy={fontExport.busy}
                      aria-label="Variable font"
                    >
                      {fontExport.busy ? exportLabel : 'Font'}
                    </ActionButton>
                  </div>
                </section>
                <section>
                  <h2>Share</h2>
                  <div className="menu-grid menu-grid-3">
                    <ActionButton copied={copiedLink} icon={<Link size={15} />} onClick={() => copyText(shareUrl, setCopiedLink)}>
                      Link
                    </ActionButton>
                    <ActionButton copied={copiedCss} icon={<Copy size={15} />} onClick={() => copyText(css, setCopiedCss)}>
                      CSS
                    </ActionButton>
                    <a className="action-button" href={twitterUrl} target="_blank" rel="noreferrer">
                      <Share2 size={15} />
                      <span>Twitter</span>
                    </a>
                  </div>
                </section>
                <p className="menu-status">{statusMessage || `${interpolatorState.diagnostics?.mapper ?? pointMapping} interpolation ready`}</p>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <section className={`blend blend-${mode}`} aria-label="Blended font preview">
        {mode === 3 ? <div className="blend-row blend-row-top">{slot('C', 'center', 'down')}</div> : null}
        {mode === 4 ? (
          <div className="blend-row blend-row-top">
            {slot('A2', 'left', 'down')}
            {slot('B2', 'right', 'down')}
          </div>
        ) : null}

        {mode === 2 ? (
          <div className="blend-field">{preview}</div>
        ) : (
          <PadField
            shape={mode === 3 ? 'triangle' : 'square'}
            x={live.x}
            y={live.y}
            label={mode === 3 ? 'Three-font blend' : 'Four-font blend'}
            shares={valueText}
            colors={overlayOn ? activeColors : null}
            onStart={startScrubbing}
            onMove={(x, y) => moveTo(x, y)}
            onCommit={commitPosition}
          >
            {preview}
          </PadField>
        )}

        <div className="blend-row blend-row-bottom">
          {slot('A', 'left', 'up')}
          {mode === 2 ? (
            <div className="mix" style={{ '--slider-progress': `${live.x}%` }}>
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                aria-label={`Blend from ${families.A} to ${families.B}`}
                aria-valuetext={valueText}
                value={live.x}
                onPointerDown={startScrubbing}
                onPointerUp={commitPosition}
                onPointerCancel={commitPosition}
                onChange={(event) => moveTo(event.target.value)}
                onBlur={commitPosition}
              />
              <div className="tick-row" aria-hidden="true">
                {compositionMarks.map((step) => (
                  <button
                    key={step}
                    type="button"
                    className={live.x === step ? 'active' : ''}
                    onClick={() => {
                      isScrubbingRef.current = false
                      moveTo(step)
                    }}
                    tabIndex="-1"
                  >
                    {step}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="pad-readout">
              {mode === 4 ? <span>{live.x} · {live.y}</span> : null}
              <button
                type="button"
                aria-label="Center"
                title="Centre (or double-click the field)"
                onClick={() => {
                  isScrubbingRef.current = false
                  moveTo(...padCenter[mode === 3 ? 'triangle' : 'square'])
                }}
              >
                <Crosshair size={15} />
              </button>
            </div>
          )}
          {slot('B', 'right', 'up')}
        </div>
      </section>

      <p className="status-line" role="status">{statusMessage}</p>
      <a ref={downloadRef} className="hidden-download" aria-hidden="true" tabIndex="-1" />
    </main>
  )
}

createRoot(document.getElementById('root')).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>
)
