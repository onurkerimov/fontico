import React, { Component, memo, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Check,
  ChevronDown,
  Copy,
  Crosshair,
  Dices,
  Grid2x2,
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
  axisValue,
  blendGlyphMasters,
  blendSkeletonMasters,
  blendTextMasters,
  buildTextInterpolator,
  buildTextMastersGrid,
  canvasSize,
  exportVariableFont,
  exportVariableFontGrid,
  familyStyles,
  morphFrameHasPaths,
  namedInstances,
  morphFramePaths,
  morphFrameToSvg,
  parseFont,
  resolveStyle,
  styledFont,
  textPath,
  triangleWeights,
  weightName
} from '@kerimov/font-morph'
import { bundledGoogleFonts } from '../../../src/google-fonts-catalog'
import { eightFontsEnabled } from './features.js'
import {
  activePreset,
  applyPreset,
  decodeSlotValue,
  exportAxes,
  familyOffers,
  inferAxes,
  legacyBaseSlot,
  presets,
  readSlot,
  replaceFamily,
  slotFamilies,
  slotLabel,
  slotNames,
  slotParams,
  slotsByMode,
  slotValue,
  styleLabel,
  stylesInUse,
  stylesOf,
  useFamilyNames
} from './slots.js'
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
const slotColors = {
  A: '#2f7bff', B: '#ff4d6d', C: '#f59f00', A2: '#12b886', B2: '#a06bff',
  AZ: '#00a7b5', BZ: '#d6336c', A2Z: '#c9a100', B2Z: '#7c8a00'
}
const pairOverlays = ['anchors', 'structure', 'aligned', 'parts']
const structurePalette = ['#2f7bff', '#ff8a00', '#12a150', '#ff4d6d', '#8b5cf6', '#00a7b5', '#c9a100', '#d6336c']
// Font slots (see slots.js): A and B always; C is the third font of the
// triangle; A2 and B2 the top corners of the pad; AZ, BZ, A2Z, B2Z the far
// face of the eight-font cube, which a build can leave out
// (VITE_DISABLE_8_FONTS=1, see the README).
const cubeEnabled = eightFontsEnabled(import.meta.env)
const modes = cubeEnabled ? [2, 3, 4, 8] : [2, 3, 4]
const availablePresets = presets.filter((preset) => preset.mode !== 8 || cubeEnabled)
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
  picks: {
    A: 'inter', B: 'playfair-display', C: 'space-mono', A2: 'roboto', B2: 'merriweather',
    AZ: 'inter:i', BZ: 'playfair-display:i', A2Z: 'roboto:i', B2Z: 'merriweather:i'
  },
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
    B2: anyConstraint,
    AZ: anyConstraint,
    BZ: anyConstraint,
    A2Z: anyConstraint,
    B2Z: anyConstraint
  }
}

const fontMap = new Map(bundledGoogleFonts.map((font) => [font.id, font]))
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
useFamilyNames((id) => fontMap.get(id)?.family ?? id)
const familyOf = (value) => readSlot(value)?.family ?? null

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

async function fetchGoogleFontFile(option, fileName = null, license = null) {
  const resolved = {
    ...option,
    directory: option.directory ?? googleFontDirectory(option.family),
    fileName: fileName ?? option.fileName ?? fallbackGoogleFontFileName(option)
  }
  const licenses = [...new Set([license ?? option.license, 'ofl', 'apache', 'ufl'].filter(Boolean))]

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

// How a slot value is got: the family's catalog entry, the file to fetch and
// how to pin it ({ fileName, license, location, slant }), or null when the
// family does not offer the style.
function slotSource(value) {
  const read = readSlot(value)
  const option = read ? fontMap.get(read.family) : null
  if (!option) return null
  const resolved = resolveStyle(stylesOf(read.family), read.style, option.fileName ?? fallbackGoogleFontFileName(option))
  return resolved ? { option, read, resolved, fileKey: `${read.family}/${resolved.fileName}` } : null
}

// One fetched and parsed file of a family (several slots can share it).
async function loadFontFile(source) {
  const key = source.fileKey
  if (fontCache.has(key)) return fontCache.get(key)

  const loaded = fetchGoogleFontFile(source.option, source.resolved.fileName, source.resolved.license)
    .then(({ buffer, fileName }) => ({ key, fileName, font: parseFont(buffer) }))
    .catch((error) => {
      fontCache.delete(key)
      throw error
    })
  fontCache.set(key, loaded)
  return loaded
}

// The font of a slot once its file is in: the file pinned at the style's
// location and slanted where asked. The same object for the same value, so
// what is built from it is not rebuilt.
const slotFontCache = new Map()
function slotFont(value, source, file) {
  const key = `${value}|${file.key}`
  if (!slotFontCache.has(key)) {
    slotFontCache.set(key, {
      id: value,
      family: slotLabel(value),
      font: styledFont(file.font, source.resolved),
      synthetic: Boolean(source.resolved.slant)
    })
  }
  return slotFontCache.get(key)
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

// A random family within the constraint, other than those in `exclude`,
// that offers every one of `styles` where any family does.
function randomFontFor(constraint, exclude = [], styles = []) {
  const options = constrainedRandomFonts(constraint)
  const fresh = options.filter((font) => !exclude.includes(font.id))
  const pool = fresh.length ? fresh : options
  const fitting = styles.length ? pool.filter((font) => familyOffers(font.id, styles)) : pool
  return randomItem(fitting.length ? fitting : pool).id
}

// New families for the slots: every family in use is replaced everywhere it
// is used, each slot keeping its style (a bold slot stays bold), within the
// constraint of the first slot that uses it. `only`: just that family.
function rerolledPicks(mode, picks, constraints, only = null) {
  const families = slotFamilies(mode, picks)
  const next = {}
  const taken = []
  for (const family of families) {
    if (only && family !== only) {
      taken.push(family)
      continue
    }
    const first = slotsByMode[mode].find((slot) => familyOf(picks[slot]) === family)
    const fresh = randomFontFor(constraints[first], [...families, ...taken], stylesInUse(mode, picks, family))
    taken.push(fresh)
    Object.assign(next, replaceFamily(mode, picks, family, fresh))
  }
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
// z is the third axis of the eight-font cube (kept, unused, in other modes).
function normalizePosition(mode, x, y, z = 0) {
  const cy = clampPercent(y)
  const cx = clampPercent(x)
  const cz = clampPercent(z)
  return mode === 3 ? { x: Math.min(cx, 100 - cy), y: cy, z: cz } : { x: cx, y: cy, z: cz }
}

// Share of each active font at a position, as fractions that sum to 1.
function slotShares(mode, x, y, z = 0) {
  const fx = x / 100
  const fy = y / 100
  if (mode === 8) {
    const fz = z / 100
    const at = [fx, fy, fz]
    return Object.fromEntries(slotsByMode[8].map((slot, mask) => [slot, at.reduce((share, value, axis) => share * (mask & (1 << axis) ? value : 1 - value), 1)]))
  }
  if (mode === 3) {
    const [a, b, c] = triangleWeights(fx, fy)
    return { A: a, B: b, C: c }
  }
  if (mode === 4) return { A: (1 - fx) * (1 - fy), B: fx * (1 - fy), A2: (1 - fx) * fy, B2: fx * fy }
  return { A: 1 - fx, B: fx }
}

// URL: bg fg a b mix [text overlay focus align alignby match], then with three fonts
// fonts=3 c mix2 (mix = share of B, mix2 = share of C), with four fonts
// fonts=4 a2 b2 mix2, with eight fonts=8 a2 b2 az bz a2z b2z mix2 mix3.
// A slot is a family id with an optional style: a=inter, a2=inter:700,
// b=inter:700i (see slots.js); old links' a2=@700 still read.
// A slot's constraint is written only when it is not the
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
    if (mode === 8) params.set('mix3', String(position.z))
  }
  for (const slot of slotsByMode[mode]) {
    const fallback = defaultState.constraints[slot]
    if (constraints[slot].category !== fallback.category) params.set(`${slotParams[slot]}c`, constraints[slot].category)
    if (constraints[slot].trait !== fallback.trait) params.set(`${slotParams[slot]}t`, constraints[slot].trait)
  }
  // ":" (family:style) and "@" read fine unescaped in a query.
  return params.toString().replace(/%3A/gi, ':').replace(/%40/g, '@')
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
  const wantedMode = Number(params.get('fonts'))
  // The cube, when this build leaves it out, opens as its front face.
  const mode = wantedMode === 8 ? (cubeEnabled ? 8 : 4) : [3, 4].includes(wantedMode) ? wantedMode : 2
  const picks = {}
  const constraints = {}
  for (const slot of slotNames) {
    const base = legacyBaseSlot(slot)
    const decoded = decodeSlotValue(slot, params.get(slotParams[slot]), base ? picks[base] : null, (id) => fontMap.has(id))
    picks[slot] = decoded ?? previous?.picks[slot] ?? defaultState.picks[slot]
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
      decodeComposition(params.get('mix2'), mode === 2 ? previous?.position.y ?? 0 : 0),
      decodeComposition(params.get('mix3'), mode === 8 ? 0 : previous?.position.z ?? 0)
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
  if (fontA.id === fontB.id) return fontA.family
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

const pickerLimit = 80

// Fonts for the open picker: within the slot's constraint, narrowed by the
// search; when the constraint leaves nothing, the search runs over everything.
function searchFonts(query, constraint, inUse = []) {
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
  // With no search, the families of the other slots come first.
  const used = needle ? [] : inUse.map((id) => fontMap.get(id)).filter(Boolean)
  const results = [...used, ...match(byPopularity(inside)).filter((font) => !used.includes(font))]
  if (results.length || !needle) return { results: results.slice(0, pickerLimit), outside: false, used: used.length }
  return { results: match(byPopularity(fonts)).slice(0, pickerLimit), outside: true, used: 0 }
}

// The value a slot gets when another family is picked for it: the same
// style where the family has it, else its default style (a synthetic slant
// stays a slant).
function withFamily(value, family) {
  const read = readSlot(value)
  if (!read) return family
  const { weight, italic } = read.style
  if (familyOffers(family, [read.style])) return slotValue(family, weight, italic)
  if (italic === 'slant') return slotValue(family, null, 'slant')
  return familyOffers(family, [{ weight, italic: null }]) ? slotValue(family, weight) : slotValue(family)
}

// The weight / italic chips of the picker for a slot value.
function StyleChooser({ slot, value, onPick }) {
  const read = readSlot(value)
  if (!read) return null
  const entry = stylesOf(read.family)
  const offered = familyStyles(entry)
  const { weight, italic } = read.style
  const shownWeight = weight ?? offered.defaultWeight
  const italicHere = offered.italics.includes(shownWeight)
  const name = fontMap.get(read.family)?.family ?? read.family
  const setWeight = (next) => {
    const keep = italic === 'italic' && !offered.italics.includes(next) ? null : italic
    onPick(slotValue(read.family, next, keep))
  }
  return (
    <div className="picker-styles" role="group" aria-label={`Style of ${name} for font ${slot}`}>
      <div className="picker-weights">
        <span>Weight</span>
        {offered.weights.length > 1 ? offered.weights.map((option) => (
          <button
            key={option}
            type="button"
            className={shownWeight === option ? 'active' : ''}
            aria-pressed={shownWeight === option}
            title={weightName(option)}
            onClick={() => setWeight(option)}
          >
            {option}
          </button>
        )) : <em>{name} has one weight</em>}
      </div>
      <div className="picker-weights">
        <span>Italic</span>
        <button type="button" className={!italic ? 'active' : ''} aria-pressed={!italic} onClick={() => onPick(slotValue(read.family, weight))}>
          Upright
        </button>
        <button
          type="button"
          className={italic === 'italic' ? 'active' : ''}
          aria-pressed={italic === 'italic'}
          disabled={!italicHere}
          title={italicHere ? `${name} Italic` : offered.italics.length ? `No italic at ${shownWeight}` : `${name} has no italic`}
          onClick={() => onPick(slotValue(read.family, weight, 'italic'))}
        >
          Italic
        </button>
        {!italicHere || italic === 'slant' ? (
          <button
            type="button"
            className={`synthetic${italic === 'slant' ? ' active' : ''}`}
            aria-pressed={italic === 'slant'}
            title="The upright sheared 12°: not a designed italic"
            onClick={() => onPick(slotValue(read.family, weight, 'slant'))}
          >
            Slanted (synthetic)
          </button>
        ) : null}
        {!offered.italics.length ? <em>no italic</em> : null}
      </div>
    </div>
  )
}

// One font of the blend: its sample, and under it the name (which is the
// picker), a dice and the font's share. Clicking the name turns it into a
// search field with the category / trait filters and the matching fonts.
function FontSlot({
  slot, family, sample, share, value, constraint, align, drop, loading, inUse = [], compact = false, failed = false,
  open, onOpen, onPick, onConstraint, onDice, color, pinned, onPin, onHover
}) {
  const rootRef = useRef(null)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const usedKey = inUse.join(' ')
  const { results, outside, used } = useMemo(
    () => (open ? searchFonts(query, constraint, usedKey ? usedKey.split(' ') : []) : { results: [], outside: false, used: 0 }),
    [open, query, constraint, usedKey]
  )
  const currentFamily = familyOf(value)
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
      if (results[active]) choose(withFamily(value, results[active].id))
    }
  }

  return (
    <div
      ref={rootRef}
      className={`slot slot-${align}${open ? ' slot-open' : ''}${color ? ' slot-colored' : ''}${compact ? ' slot-compact' : ''}`}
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
      {compact ? null : (
        <button type="button" className="slot-sample" tabIndex="-1" aria-hidden="true" onClick={() => onOpen(!open)}>
          {sample ? (
            <svg viewBox={sample.viewBox} preserveAspectRatio={`${align === 'left' ? 'xMin' : align === 'right' ? 'xMax' : 'xMid'}YMid meet`}>
              <GlyphPaths glyphs={sample.glyphs} maskPrefix={`fontico-sample-${slot}`} />
            </svg>
          ) : <span className="slot-sample-wait">{loading ? '···' : failed ? 'Not available' : ''}</span>}
        </button>
      )}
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
            <span>{family}{compact && loading ? ' ···' : ''}</span>
            <ChevronDown size={12} aria-hidden="true" />
          </button>
        )}
        <button type="button" className="slot-dice" aria-label={`Random font ${slot}`} title="Random family (within this slot's filters), keeping the style; every slot of this family changes with it" onClick={onDice}>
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
          <StyleChooser slot={slot} value={value} onPick={onPick} />
          {outside ? <p className="picker-note">Nothing within the filters. From all fonts:</p> : null}
          <ul ref={listRef} id={listId} className="picker-list" role="listbox" aria-label={`Fonts for font ${slot}`}>
            {results.map((font, index) => (
              <li
                key={font.id}
                id={`${listId}-${font.id}`}
                role="option"
                aria-selected={index === active}
                className={`${font.id === currentFamily ? 'current' : ''}${index === used - 1 ? ' last-used' : ''}`}
                onPointerMove={() => setActive(index)}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => choose(withFamily(value, font.id))}
              >
                <span>{font.family}</span>
                <small>{index < used ? 'In use' : font.category}</small>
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
// axes: what x and y are ({ label, up }, see inferAxes), drawn on the edges.
function PadField({ shape, x, y, shares, label, colors, axes = null, onMove, onStart, onCommit, children }) {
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
      {!triangle && colors ? colors.slice(0, 4).map((color, index) => (
        <span key={index} className={`pad-corner pad-corner-${index}`} style={{ background: color }} aria-hidden="true" />
      )) : null}
      {!triangle && axes ? (
        <>
          <span className="pad-label pad-label-x" aria-hidden="true">{axisCaption(axes[0], '→', '←')}</span>
          {/* Written upwards, so "→" points up. */}
          <span className="pad-label pad-label-y" aria-hidden="true">{axisCaption(axes[1], '→', '←')}</span>
        </>
      ) : null}
      {children}
      <span className="pad-puck" aria-hidden="true" />
    </div>
  )
}

// "Weight ↑" (the arrow points to the bolder end), "Italic →",
// "Inter → Lora".
function axisCaption(info, forward, back) {
  if (!info) return ''
  if (info.kind === 'font') return info.label === 'Fonts' ? `Fonts ${forward}` : info.label
  if (info.kind === 'weight') return `${info.label} ${info.up === -1 ? back : forward}`
  return `${info.label} ${forward}`
}

// The presets, by how many families they use. Each says what its axes are
// with the fonts in use; one the fonts cannot fill says why.
function PresetMenu({ mode, picks, current, onChoose }) {
  const families = slotFamilies(mode, picks)
  const name = (id) => fontMap.get(id)?.family ?? id
  const groups = [1, 2, 3, 4].map((count) => ({ count, items: availablePresets.filter((preset) => preset.fonts === count) }))
  return (
    <div className="menu preset-menu" id="preset-menu" role="dialog" aria-label="Axis presets">
      {groups.map((group) => (
        <section key={group.count}>
          <h2>{group.count === 1 ? `1 font${families[0] ? ` · ${name(families[0])}` : ''}` : `${group.count} fonts`}</h2>
          <div className="preset-list">
            {group.items.map((preset) => {
              // Only what this preset can say from the families in use;
              // missing ones are picked when it is chosen.
              const known = families.slice(0, preset.fonts)
              const check = known.length === preset.fonts ? applyPreset(preset, known, picks) : { picks: {}, slanted: [] }
              const unavailable = check.unavailable ?? null
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`preset-item${current?.id === preset.id ? ' active' : ''}`}
                  aria-pressed={current?.id === preset.id}
                  disabled={Boolean(unavailable)}
                  title={unavailable ?? preset.detail}
                  onClick={() => onChoose(preset)}
                >
                  <span className="preset-icon" aria-hidden="true">{preset.mode === 8 ? '◇' : preset.mode === 3 ? '△' : preset.mode === 4 ? '□' : '—'}</span>
                  <span className="preset-text">
                    <strong>{preset.label}</strong>
                    <small>
                      {unavailable ?? preset.detail}
                      {check.slanted?.length ? ' · synthetic slant' : ''}
                    </small>
                  </span>
                  {current?.id === preset.id ? <Check size={14} aria-hidden="true" /> : null}
                </button>
              )
            })}
          </div>
        </section>
      ))}
      <p className="menu-hint">Presets fill the slots from the fonts you have; any slot can still be changed.</p>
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
  // Fetched font files by file key (see slotSource), and the keys that failed.
  const [files, setFiles] = useState({})
  const [failed, setFailed] = useState({})
  const [presetsOpen, setPresetsOpen] = useState(false)
  const presetsRef = useRef(null)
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
  const activeFontA = fontMap.get(familyOf(picks.A)) ?? fontMap.get(defaultState.picks.A)
  const activeFontB = fontMap.get(familyOf(picks.B)) ?? fontMap.get(defaultState.picks.B)
  const previewPalette = textPalette(palette)
  const morphAmount = live.x
  // The preview word mixes the names of the first two families in use (font
  // A's alone when every slot is one family).
  const [nameFamilyA, nameFamilyB = nameFamilyA] = slotFamilies(mode, picks).map((id) => fontMap.get(id)).filter(Boolean)
  const jointFontName = useMemo(
    () => makeJointFontName(nameFamilyA ?? activeFontA, nameFamilyB ?? activeFontB),
    [nameFamilyA, nameFamilyB, activeFontA, activeFontB]
  )
  const previewText = customText.trim()
  const compositionText = previewText || jointFontName
  const alignOptions = useMemo(() => ({ ...skeletonAlign, method: skeletonAlignMethod }), [skeletonAlign, skeletonAlignMethod])
  // Everything the engine is given besides the fonts and the text.
  const morphOptions = useMemo(() => ({ align: alignOptions, ...(strokeMatcher === 'deep' ? { matcher: 'deep' } : {}) }), [alignOptions, strokeMatcher])

  // Every slot: where its font comes from and, once the file is in, the font.
  const sources = useMemo(() => Object.fromEntries(slotNames.map((slot) => [slot, slotSource(picks[slot])])), [picks])
  const slotFonts = useMemo(() => Object.fromEntries(slotNames.map((slot) => {
    const source = sources[slot]
    const file = source ? files[source.fileKey] : null
    return [slot, file ? slotFont(picks[slot], source, file) : null]
  })), [sources, files, picks])
  const loadedA = slotFonts.A
  const loadedB = slotFonts.B
  // What each axis is (weight, italic or fonts), from the corners.
  const axisInfo = useMemo(() => inferAxes(mode, picks), [mode, picks])
  const currentPreset = useMemo(() => activePreset(mode, picks, availablePresets), [mode, picks])
  const families = Object.fromEntries(activeSlots.map((slot) => [slot, slotLabel(picks[slot])]))
  const shares = slotShares(mode, live.x, live.y, live.z)
  const committedShares = slotShares(mode, position.x, position.y, position.z)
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
    ...(mode === 8 ? [`--composition-morph-amount-3: ${position.z};`] : []),
    `--composition-mapper: ${pointMapping};`
  ].join('\n')
  const twitterUrl = `https://twitter.com/intent/tweet?${new URLSearchParams({
    text: shareLines.join(' / '),
    url: shareUrl
  }).toString()}`

  // Fetch the file of every slot in use.
  const wanted = [...new Set(activeSlots.map((slot) => sources[slot]?.fileKey).filter(Boolean))].join('\n')
  useEffect(() => {
    let cancelled = false
    setMessages([])
    const byKey = new Map(activeSlots.map((slot) => [sources[slot]?.fileKey, sources[slot]]))
    for (const key of wanted.split('\n').filter(Boolean)) {
      const source = byKey.get(key)
      if (!source) continue
      loadFontFile(source)
        .then((file) => {
          if (!cancelled) setFiles((current) => (current[key] === file ? current : { ...current, [key]: file }))
        })
        .catch(() => {
          if (cancelled) return
          setFailed((current) => ({ ...current, [key]: true }))
          setMessages([`Could not load ${slotLabel(source.read ? slotValue(source.read.family, source.read.style.weight, source.read.style.italic) : key)} from Google Fonts.`])
        })
    }
    return () => {
      cancelled = true
    }
  }, [wanted])
  const isLoading = (slot) => Boolean(sources[slot]) && !slotFonts[slot] && !failed[sources[slot].fileKey]
  const isFailed = (slot) => !sources[slot] || Boolean(failed[sources[slot].fileKey])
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
    const members = slotsByMode[mode].map((slot) => slotFonts[slot])
    return members.every((member) => member?.font) ? members.map((member) => member.font) : null
  }, [mode, ...slotNames.map((slot) => slotFonts[slot])])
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
        : mode === 8 ? [live.x / 100, live.y / 100, live.z / 100] : [live.x / 100, live.y / 100]
      const blended = blendTextMasters(multiMasters, location)
      // The view box hugs the ink, as it does for the two-font morph, so the
      // text is drawn at the same size in every mode.
      const bounds = glyphBlendBounds(blended)
      return { ...blended, floor: (bounds?.y2 ?? 250) + 26, viewBox: bounds ? viewBoxForBounds(bounds) : `-40 -1000 ${Math.round(blended.width + 80)} 1350` }
    } catch {
      return null
    }
  }, [multiMasters, mode, live.x, live.y, live.z])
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
    const members = slotFonts
    return Object.fromEntries(slotsByMode[mode].map((slot) => {
      // The eight corners of the cube show their names only.
      if (mode === 8 || !members[slot]?.font) return [slot, null]
      try {
        const path = textPath(members[slot].font, sampleText, { alignX: 'left' })
        return [slot, path ? { glyphs: path.glyphs, viewBox: viewBoxForBounds(pathBounds(path.d ?? '')) } : null]
      } catch {
        return [slot, null]
      }
    }))
  }, [mode, slotFonts, sampleText])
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
    if (!presetsOpen) return undefined
    const onPointerDown = (event) => {
      if (!presetsRef.current?.contains(event.target)) setPresetsOpen(false)
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setPresetsOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [presetsOpen])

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
    return a.x === b.x && a.y === b.y && a.z === b.z
  }

  function moveTo(x, y = liveRef.current.y, forMode = mode, z = liveRef.current.z) {
    const next = normalizePosition(forMode, x, y, z)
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

  // A new family for the slot and every other slot of the same family, each
  // keeping its style.
  function randomizeSlot(slot) {
    const family = familyOf(picks[slot])
    if (!family) return
    setPicks((current) => ({ ...current, ...rerolledPicks(mode, current, constraints, family) }))
  }

  // Fills the slots by a preset from the families in use (more, where it
  // needs them, from the other slots or at random) and centres the puck.
  function choosePreset(preset) {
    const families = slotFamilies(mode, picks)
    for (const slot of slotNames) {
      const family = familyOf(picks[slot])
      if (family && fontMap.has(family) && !families.includes(family)) families.push(family)
    }
    const slotsInOrder = ['A', 'B', 'C', 'A2', 'B2']
    while (families.length < preset.fonts) {
      families.push(randomFontFor(constraints[slotsInOrder[families.length]] ?? anyConstraint, families))
    }
    const result = applyPreset(preset, families.slice(0, preset.fonts), picks)
    if (!result.picks) {
      setMessages([`${preset.label}: ${result.unavailable}.`])
      return
    }
    setPresetsOpen(false)
    setOpenSlot(null)
    setPicks((current) => ({ ...current, ...result.picks }))
    setMode(preset.mode)
    isScrubbingRef.current = false
    const center = preset.mode === 3 ? padCenter.triangle : preset.mode === 2 ? [defaultState.composition, liveRef.current.y] : padCenter.square
    moveTo(center[0], center[1], preset.mode, preset.mode === 8 ? 50 : liveRef.current.z)
  }

  function randomizeColors() {
    setPalette(createRandomPalette())
  }

  function resetColors() {
    setPalette(defaultPalette)
  }

  function randomizeFonts() {
    setPicks((current) => ({ ...current, ...rerolledPicks(mode, current, constraints) }))
    isScrubbingRef.current = false
    if (mode === 8) moveTo(50, 50, mode, 50)
    else moveTo(...(mode === 3 ? padCenter.triangle : mode === 4 ? padCenter.square : [defaultState.composition]))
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

  const fileStem = `fontico-${[position.x, ...(mode === 2 ? [] : [position.y]), ...(mode === 8 ? [position.z] : [])].join('-')}-${activeSlots.map((slot) => safeFileName(families[slot])).join('-')}`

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
  // Four: A2 / B2 at 100 on a second axis "MRP2"; eight: the far face at 100
  // on "MRP3". Three: B at MRPH 100, C at MRP2 100, inside the triangle
  // MRPH + MRP2 <= 100. An axis that is weight or italic (see inferAxes) is
  // a registered wght / ital / slnt axis with its real values instead, and
  // the named instances are then Regular, Bold, Italic ... Built in a worker
  // so the page stays usable; the button shows how far it is.
  function downloadVariableFont() {
    if (fontExport.busy || !loadedA?.font || !loadedB?.font || !downloadRef.current) return
    if (mode !== 2 && !multiFonts) return
    const masters = multiFonts ?? [loadedA.font, loadedB.font]
    const axes = exportAxes(axisInfo)
    const registered = axes.some((axis) => ['wght', 'ital', 'slnt'].includes(axis.tag))
    const cornerAt = (mask) => axes.map((axis, index) => axisValue(axis, mask & (1 << index) ? 1 : 0))
    const triangleCorners = [cornerAt(0), cornerAt(1), cornerAt(2)]
    let instances
    if (registered && mode !== 3) {
      instances = namedInstances(axes)
    } else {
      const corners = activeSlots.map((_, index) => (mode === 3 ? triangleCorners[index] : cornerAt(index)))
      const middle = { name: 'Middle', location: axes.map((axis) => axisValue(axis, mode === 3 ? 1 / 3 : 0.5)) }
      const seen = new Set()
      instances = [...activeSlots.map((slot, index) => ({ name: families[slot], location: corners[index] })), middle]
        .filter((instance) => !seen.has(instance.name) && seen.add(instance.name))
    }
    const options = {
      familyName: `${slotFamilies(mode, picks).map((id) => fontMap.get(id)?.family ?? id).join(' ')} Morph`,
      instances,
      ...morphOptions,
      ...(mode === 2 ? { axis: axes[0] } : { axes })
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
    // source file plus the location, a slanted one also its slant) and
    // parses them itself.
    const buffers = []
    const described = masters.map((master) => {
      const font = master.slantOf ?? master
      const buffer = (font.source ?? font).sourceBuffer
      if (!buffer) return null
      if (!buffers.includes(buffer)) buffers.push(buffer)
      return { buffer: buffers.indexOf(buffer), location: font.source ? font.location : null, slant: master.slant ?? 0 }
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
  const familiesInUse = slotFamilies(mode, picks)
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
      failed={isFailed(name)}
      compact={mode === 8}
      inUse={familiesInUse.filter((id) => id !== familyOf(picks[name]))}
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
            {modes.map((count) => (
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
          <div className="menu-anchor" ref={presetsRef}>
            <button
              type="button"
              className={`tool-button preset-button${presetsOpen ? ' active' : ''}`}
              aria-label={`Axis presets${currentPreset ? `: ${currentPreset.label}` : ''}`}
              title="Axis presets: weight, italic and font axes from the fonts you have"
              aria-expanded={presetsOpen}
              aria-controls="preset-menu"
              onClick={() => setPresetsOpen((current) => !current)}
            >
              <Grid2x2 size={16} />
              <span>{currentPreset?.label ?? 'Axes'}</span>
            </button>
            {presetsOpen ? (
              <PresetMenu
                mode={mode}
                picks={picks}
                current={currentPreset}
                onChoose={choosePreset}
              />
            ) : null}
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
        {mode === 8 ? (
          <div className="blend-row blend-row-top">
            <div className="slot-pair">{slot('A2', 'left', 'down')}{slot('A2Z', 'left', 'down')}</div>
            <div className="slot-pair">{slot('B2', 'right', 'down')}{slot('B2Z', 'right', 'down')}</div>
          </div>
        ) : null}

        {mode === 2 ? (
          <div className="blend-field">{preview}</div>
        ) : (
          <PadField
            shape={mode === 3 ? 'triangle' : 'square'}
            x={live.x}
            y={live.y}
            label={mode === 3 ? 'Three-font blend' : mode === 8 ? 'Eight-font blend, front face' : 'Four-font blend'}
            shares={valueText}
            colors={overlayOn ? activeColors : null}
            axes={mode === 3 ? null : axisInfo}
            onStart={startScrubbing}
            onMove={(x, y) => moveTo(x, y)}
            onCommit={commitPosition}
          >
            {preview}
          </PadField>
        )}

        <div className="blend-row blend-row-bottom">
          {mode === 8 ? <div className="slot-pair">{slot('A', 'left', 'up')}{slot('AZ', 'left', 'up')}</div> : slot('A', 'left', 'up')}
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
              {axisInfo[0].kind !== 'font' ? <span className="mix-axis">{axisCaption(axisInfo[0], '→', '←')}</span> : null}
            </div>
          ) : (
            <div className="pad-readout">
              {mode === 8 ? (
                <label className="depth" style={{ '--slider-progress': `${live.z}%` }}>
                  <span>{axisCaption(axisInfo[2], '→', '←')}</span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    aria-label={`Third axis: ${axisInfo[2].label}`}
                    aria-valuetext={valueText}
                    value={live.z}
                    onPointerDown={startScrubbing}
                    onPointerUp={commitPosition}
                    onPointerCancel={commitPosition}
                    onChange={(event) => moveTo(liveRef.current.x, liveRef.current.y, mode, event.target.value)}
                    onBlur={commitPosition}
                  />
                </label>
              ) : null}
              {mode === 4 || mode === 8 ? <span>{live.x} · {live.y}{mode === 8 ? ` · ${live.z}` : ''}</span> : null}
              <button
                type="button"
                aria-label="Center"
                title="Centre (or double-click the field)"
                onClick={() => {
                  isScrubbingRef.current = false
                  if (mode === 8) moveTo(50, 50, mode, 50)
                  else moveTo(...padCenter[mode === 3 ? 'triangle' : 'square'])
                }}
              >
                <Crosshair size={15} />
              </button>
            </div>
          )}
          {mode === 8 ? <div className="slot-pair">{slot('B', 'right', 'up')}{slot('BZ', 'right', 'up')}</div> : slot('B', 'right', 'up')}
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
