import React, { Component, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  Circle,
  Copy,
  Dices,
  Grid2x2,
  Download,
  GalleryVerticalEnd,
  Layers,
  Link,
  Palette,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  Share2,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Square,
  Triangle,
  X
} from 'lucide-react'
import { createPalette, contrastRatio, toHex, toRgbCss } from '@kerimov/palette'
import { blendGlyphMasters, morphFrameToSvg, triangleWeights } from '@kerimov/font-morph/blend'
import { axisValue } from '@kerimov/font-morph/font-file'
import { blendSkeletonMasters } from '@kerimov/font-morph/overlay'
import { glyphKey } from '@kerimov/font-morph/pool'
import { familyStyles, namedInstances, resolveStyle, weightName } from '@kerimov/font-morph/styles'
import { ensureInPool, loadFontFile, pool, styledRecord } from './engine.js'
import {
  canvasSize,
  fitRows,
  gridFrame,
  layoutLine,
  pairFrame,
  pairFrameForSvg,
  placePairMasters,
  placePairing,
  viewBoxForBounds,
  wrapText
} from './preview.js'
import { looks, lookThumb, textPresets } from './looks.js'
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
  { value: 'landmarks', label: 'Landmarks' }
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
// What is previewed when the link carries no text (a fresh load, or the text
// field left empty).
const defaultPreviewText = 'Kerimov'
// Where the puck rests on the pads: the middle of the square, the triangle's
// centroid.
const padCenter = { square: [50, 50], triangle: [33, 33] }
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
// What the variable font holds: the printable ASCII range.
const exportCharacters = Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index)).join('')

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

function fallbackGoogleFontFileName(option) {
  const stem = option.family.replace(/[^a-z0-9]+/gi, '')
  const axes = option.axes?.filter((axis) => axis !== 'ital') ?? []
  if (axes.length) return `${stem}[${axes.join(',')}].ttf`
  return `${stem}-Regular.ttf`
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

// The font of a slot once its file is in (see styledRecord in engine.js).
function slotFont(value, source, file) {
  return styledRecord(value, slotLabel(value), source.resolved, file)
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
// How many times a random font that fails to load is replaced by another.
const randomLoadTries = 3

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

// Two texts of the slider, morphed line by line instead of character by
// character. rowsA / rowsB: each text's wrapped lines (character indices).
// The text with fewer lines is spread over the other's: first line with first,
// last with last, the lines between at even steps (3 lines over 5: 1, 3, 5).
// A line of the longer text between two matched ones gives each of its
// characters to the line above or the one below, more to the nearer one, in
// an order that looks random but is the same every time; a character so
// given joins that line about where it stands across the page.
// Each line of the shorter text then morphs into all that it was given: both
// are laid along one span, and where a character of one overlaps a character
// of the other, a vertical slice of each morphs into the other. Several
// characters so make up one between them (and one breaks up into several);
// every part of every character goes somewhere. Returns
// [{ a, b, sliceA, sliceB }] with a / b character indices and the slices as
// [from, to] fractions of the character's ink width.
function pairTextLines(textA, rowsA, textB, rowsB, pairing = 'order') {
  const drawable = (text, rows) => rows.map((row) => row.filter((index) => text[index]?.trim())).filter((row) => row.length)
  const linesA = drawable(textA, rowsA)
  const linesB = drawable(textB, rowsB)
  // Where a character stands across the preview, about: each text's lines
  // are centred and the text is scaled to fit, so its place from the middle
  // of its line (spaces included) over the text's longest line.
  const placesOf = (rows) => {
    const widest = Math.max(1, ...rows.map((row) => row.length))
    const places = new Map()
    rows.forEach((row) => row.forEach((index, order) => places.set(index, (order + 0.5 - row.length / 2) / widest)))
    return places
  }
  const placesA = placesOf(rowsA)
  const placesB = placesOf(rowsB)
  if (!linesA.length || !linesB.length) return []
  const swap = linesA.length > linesB.length
  const short = swap ? linesB : linesA
  const long = swap ? linesA : linesB
  const shortPlaces = swap ? placesB : placesA
  const longPlaces = swap ? placesA : placesB
  const m = short.length
  const n = long.length
  const spots = short.map((_, i) => (m === 1 ? 0 : Math.round((i * (n - 1)) / (m - 1))))
  // A number in 0..1 that looks random but only depends on its arguments.
  const noise = (...values) => {
    let h = 2166136261
    for (const value of values) {
      h ^= value + 0x9e3779b9
      h = Math.imul(h ^ (h >>> 15), 2246822507)
      h = Math.imul(h ^ (h >>> 13), 3266489909)
      h ^= h >>> 16
    }
    return (h >>> 0) / 4294967296
  }
  // What each line of the shorter text morphs into: characters of the longer,
  // each with where it stands along its own line (0..1).
  const given = short.map(() => [])
  long.forEach((line, l) => {
    const place = (k) => (k + 0.5) / line.length
    const entry = (index, k) => ({ index, at: place(k), x: longPlaces.get(index) ?? 0 })
    if (m === 1) return line.forEach((index, k) => given[0].push(entry(index, k)))
    const matched = spots.indexOf(l)
    if (matched >= 0) return line.forEach((index, k) => given[matched].push(entry(index, k)))
    let i = 0
    while (spots[i + 1] < l) i += 1
    const w = (l - spots[i]) / (spots[i + 1] - spots[i])
    line.forEach((index, k) => given[noise(l, k, n, m) < 1 - w ? i : i + 1].push(entry(index, k)))
  })
  // In the order they stand across the page, so a character from a line
  // between joins the line it goes to about where it is, not at an end.
  given.forEach((list) => list.sort((p, q) => (pairing === 'order' ? p.at - q.at : p.x - q.x)))
  const cells = []
  short.forEach((line, i) => {
    const to = given[i].map((entry) => entry.index)
    if (!to.length) return
    const toX = given[i].map((entry) => entry.x)
    const lineX = line.map((index) => shortPlaces.get(index) ?? 0)
    if (pairing === 'whole') {
      // No character is cut: each of the side with fewer takes the nearest
      // free one of the other side (in order); the rest shrink to nothing.
      const fewerIsLine = line.length <= to.length
      const fewerX = fewerIsLine ? lineX : toX
      const moreX = fewerIsLine ? toX : lineX
      const partner = nearestInOrder(fewerX, moreX)
      const taken = new Set(partner)
      partner.forEach((j, k) => {
        const shortIndex = fewerIsLine ? line[k] : line[j]
        const longIndex = fewerIsLine ? to[j] : to[k]
        cells.push(swap ? { a: longIndex, b: shortIndex, sliceA: [0, 1], sliceB: [0, 1] } : { a: shortIndex, b: longIndex, sliceA: [0, 1], sliceB: [0, 1] })
      })
      ;(fewerIsLine ? to : line).forEach((index, j) => {
        if (taken.has(j)) return
        // A character of the longer text's lines when the line has fewer
        // than it was given, else one of the line itself.
        const inA = fewerIsLine ? swap : !swap
        cells.push(inA ? { a: index, b: null, ghost: 'a' } : { a: null, b: index, ghost: 'b' })
      })
      return
    }
    // The side with fewer characters is cut: each of its characters breaks
    // into as many equal slices as the whole characters of the other side it
    // becomes (neighbours, in order). The side with more is never cut.
    const fewer = line.length <= to.length ? line : to
    const more = fewer === line ? to : line
    const owner = pairing === 'place'
      ? ownersByPlace(fewer === line ? lineX : toX, fewer === line ? toX : lineX)
      : more.map((_, j) => Math.floor((j * fewer.length) / more.length))
    const counts = fewer.map((_, k) => owner.filter((value) => value === k).length)
    const seen = fewer.map(() => 0)
    more.forEach((index, j) => {
      const k = owner[j]
      const piece = seen[k]
      seen[k] += 1
      const slice = [piece / counts[k], (piece + 1) / counts[k]]
      const whole = [0, 1]
      const [shortIndex, shortSlice, longIndex, longSlice] = fewer === line
        ? [line[k], slice, index, whole]
        : [index, whole, fewer[k], slice]
      cells.push(swap
        ? { a: longIndex, b: shortIndex, sliceA: longSlice, sliceB: shortSlice }
        : { a: shortIndex, b: longIndex, sliceA: shortSlice, sliceB: longSlice })
    })
  })
  return cells
}

// How the letters of two texts pair (pairTextLines).
const textPairings = [
  { value: 'order', label: 'In order', title: 'Letters share out along each line in order; the side with fewer letters breaks into slices' },
  { value: 'place', label: 'In place', title: 'Letters go to the nearest letters across the page, so they move little sideways; the side with fewer letters breaks into slices' },
  { value: 'whole', label: 'Whole', title: 'No letter is cut: letters pair one to one with the nearest, and the rest shrink away to nothing' }
]

// For pairTextLines' "whole" pairing: for each of the fewer places
// (ascending), the index of a distinct one of the more places, in order, as
// near as it can be while leaving enough for the ones after it.
function nearestInOrder(fewerX, moreX) {
  const partner = []
  let from = 0
  fewerX.forEach((x, k) => {
    const last = moreX.length - (fewerX.length - k)
    let best = from
    for (let j = from + 1; j <= last; j += 1) if (Math.abs(moreX[j] - x) < Math.abs(moreX[best] - x)) best = j
    partner.push(best)
    from = best + 1
  })
  return partner
}

// For pairTextLines' "place" pairing: which of the fewer characters (their
// places, ascending) each of the more characters (theirs, ascending) goes
// to: the nearest, then every one of the fewer is given at least one by
// moving characters over from a neighbour that has more than one. Owners
// stay in order, so the slices of a character stay in order too.
function ownersByPlace(fewerX, moreX) {
  const owner = moreX.map((x) => {
    let best = 0
    for (let k = 1; k < fewerX.length; k += 1) if (Math.abs(fewerX[k] - x) < Math.abs(fewerX[best] - x)) best = k
    return best
  })
  const count = () => fewerX.map((_, k) => owner.filter((value) => value === k).length)
  for (let guard = 0; guard < fewerX.length * moreX.length; guard += 1) {
    const counts = count()
    const empty = counts.findIndex((value) => value === 0)
    if (empty < 0) break
    // The nearest group on either side that can spare one gives up the
    // character next to the gap.
    let left = empty - 1
    while (left >= 0 && counts[left] < 2) left -= 1
    let right = empty + 1
    while (right < fewerX.length && counts[right] < 2) right += 1
    const useLeft = left >= 0 && (right >= fewerX.length || empty - left <= right - empty)
    if (useLeft) {
      // Shift one character rightwards through each group from left to empty.
      for (let k = left; k < empty; k += 1) {
        const last = owner.lastIndexOf(k)
        owner[last] = k + 1
      }
    } else {
      for (let k = right; k > empty; k -= 1) {
        const first = owner.indexOf(k)
        owner[first] = k - 1
      }
    }
  }
  return owner
}

// A character, or a vertical slice of it, as the engine reads it
// (glyphSpec in the engine: `${char}\u0001u0:u1`).
function sliceSpec(char, [from, to]) {
  if (from <= 0.0005 && to >= 0.9995) return char
  return `${char}\u0001${from.toFixed(3)}:${to.toFixed(3)}`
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

// URL: [bg fg] a b mix [text text2 overlay focus align alignby], then with three fonts
// fonts=3 c mix2 (mix = share of B, mix2 = share of C), with four fonts
// fonts=4 a2 b2 mix2, with eight fonts=8 a2 b2 az bz a2z b2z mix2 mix3.
// A slot is a family id with an optional style: a=inter, a2=inter:700,
// b=inter:700i (see slots.js); old links' a2=@700 still read.
// A slot's constraint is written only when it is not the
// default: <slot>c = category, <slot>t = trait (ac at bc bt cc ct a2c ...).
// focus: the font kept singled out in the overlay (a b c a2 b2).
// text2: with two fonts, another text for the B end (the slider then morphs
// text into text2, character by character). pairing=place: its letters pair
// by where they stand rather than in order; pairing=whole: no letter is cut,
// the ones without a partner shrink to nothing (see pairTextLines).
function encodeState({ palette, mode, picks, customText, customText2 = '', textPairing = 'order', position, constraints, skeletonOverlay, focusSlot, skeletonAlign, skeletonAlignMethod }) {
  const params = new URLSearchParams()
  // The colours only when they are not the default ones.
  if (toHex(palette.bg) !== toHex(defaultPalette.bg) || toHex(palette.text) !== toHex(defaultPalette.text)) {
    params.set('bg', toHex(palette.bg).slice(1))
    params.set('fg', toHex(palette.text).slice(1))
  }
  params.set('a', picks.A)
  params.set('b', picks.B)
  if (decodeCustomText(customText)) params.set('text', decodeCustomText(customText))
  if (mode === 2 && decodeCustomText(customText2)) params.set('text2', decodeCustomText(customText2))
  if (mode === 2 && decodeCustomText(customText2) && textPairing !== 'order') params.set('pairing', textPairing)
  params.set('mix', String(position.x))
  if (skeletonOverlay && skeletonOverlay !== 'off') {
    params.set('overlay', skeletonOverlay)
    if (slotsByMode[mode].includes(focusSlot)) params.set('focus', slotParams[focusSlot])
  }
  if (encodeSkeletonAlign(skeletonAlign)) {
    params.set('align', encodeSkeletonAlign(skeletonAlign))
    if (skeletonAlignMethod && skeletonAlignMethod !== 'closest') params.set('alignby', skeletonAlignMethod)
  }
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

// The preview text: lines of words. Newlines are kept (the URL writes them as
// %0A); any other run of white space is one space.
const maxTextLength = 400
const maxTextLines = 12

function normalizeCustomTextInput(value) {
  const lines = (value ?? '').replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').split('\n')
  const kept = lines.length > maxTextLines ? [...lines.slice(0, maxTextLines - 1), lines.slice(maxTextLines - 1).join(' ')] : lines
  return [...kept.join('\n')].slice(0, maxTextLength).join('')
}

function decodeCustomText(value) {
  return normalizeCustomTextInput(value).replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}


function decodeOption(value, options, fallback) {
  return options.some((option) => option.value === value) ? value : fallback
}

// `previous` (the state on screen) fills in what the URL leaves out when
// moving through history: the fonts and constraints of slots not in use.
// `search`: the query to read, when it is not the address bar's (a look).
function decodeState(previous = null, search = window.location.search) {
  const params = new URLSearchParams(search)
  const bg = decodeHexColor(params.get('bg'))
  const text = decodeHexColor(params.get('fg'))
  // A fresh load (no fonts in the address) opens as the triangle; links
  // without fonts= are the slider's.
  const fresh = !params.has('a')
  const wantedMode = fresh ? 3 : Number(params.get('fonts'))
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
      : defaultState.palette,
    mode,
    picks,
    customText: decodeCustomText(params.get('text')),
    customText2: mode === 2 ? decodeCustomText(params.get('text2')) : '',
    textPairing: ['place', 'whole'].includes(params.get('pairing')) ? params.get('pairing') : 'order',
    position: normalizePosition(
      mode,
      decodeComposition(params.get('mix'), fresh ? padCenter.triangle[0] : defaultState.composition),
      decodeComposition(params.get('mix2'), fresh ? padCenter.triangle[1] : mode === 2 ? previous?.position.y ?? 0 : 0),
      decodeComposition(params.get('mix3'), mode === 8 ? 0 : previous?.position.z ?? 0)
    ),
    skeletonOverlay: decodeOption(params.get('overlay'), skeletonOverlayOptions, defaultState.skeletonOverlay),
    focusSlot: slotsByMode[mode].find((slot) => slotParams[slot] === params.get('focus')) ?? null,
    skeletonAlign: decodeSkeletonAlign(params.get('align')),
    skeletonAlignMethod: decodeOption(params.get('alignby'), skeletonAlignMethods, defaultState.skeletonAlignMethod),
    constraints
  }
}

function safeFileName(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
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
  // A glyph drawn as plain fonts exports the font with the largest share.
  const outline = (glyph) => glyph.d ?? glyph.layers.reduce((best, layer) => (layer.opacity > best.opacity ? layer : best)).d
  const paths = view.glyphs.map((glyph) => `<path d="${outline(glyph)}" transform="translate(${Number(glyph.x.toFixed(2))} ${glyph.y ?? 0})"/>`).join('')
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

function drawableGlyphs(glyphs) {
  return (glyphs ?? [])
    .map((glyph, index) => ({
      id: glyph.id ?? index,
      fillPath: glyph.fillPath || glyph.d || '',
      holePath: glyph.holePath || '',
      islandPath: glyph.islandPath || ''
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
              {glyph.islandPath ? <path d={glyph.islandPath} fill="white" fillRule="nonzero" clipRule="nonzero" /> : null}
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
                  <line x1={advance * 0.25} x2={advance * 0.5} y1={item.floor ?? floor} y2={item.floor ?? floor} stroke={colors[reference]} />
                  <line x1={advance * 0.5} x2={advance * 0.75} y1={item.floor ?? floor} y2={item.floor ?? floor} stroke={colors[target]} strokeDasharray={`${unit * 2.4} ${unit * 1.6}`} />
                </g>
              </>
            )
          }
        }
        return (
          <g key={item.index} transform={`translate(${item.x} ${item.y ?? 0})`}>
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
// Every look's query the way the app writes it, to tell which one is open.
const lookQueries = Object.fromEntries(looks.map((look) => (
  [look.id, encodeState(decodeState(null, `?${look.query}`))]
)))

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
  slot, family, sample, share, value, constraint, align, drop, loading, error = null, inUse = [], compact = false, failed = false,
  open, onOpen, onPick, onConstraint, onDice, onRetry, color, pinned, onPin, onHover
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
      className={`slot slot-${align}${open ? ' slot-open' : ''}${color ? ' slot-colored' : ''}${compact ? ' slot-compact' : ''}${error ? ' slot-failed' : ''}`}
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
      {error ? (
        // The font did not load: said here, in its own slot, with a way to try
        // again. The name beside it still picks another font, the dice too.
        <div className="slot-sample slot-error" role="alert">
          {compact ? null : <span>{error}</span>}
          <button type="button" onClick={onRetry} aria-label={`Retry loading font ${slot} (${family})`} title={error}>
            <RefreshCw size={12} aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : compact ? null : (
        <button type="button" className="slot-sample" tabIndex="-1" aria-hidden="true" onClick={() => onOpen(!open)}>
          {sample ? (
            <svg viewBox={sample.viewBox} preserveAspectRatio={`${align === 'left' ? 'xMin' : align === 'right' ? 'xMax' : 'xMid'}YMid meet`}>
              {sample.paths.map((glyph, index) => (
                <path key={index} d={glyph.d} transform={`translate(${glyph.x} 0)`} fill="currentColor" fillRule="nonzero" />
              ))}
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
  // While the pad is held (a finger has no hover) the puck is fully there.
  const [held, setHeld] = useState(false)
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
    setHeld(true)
    onStart()
    onMove(...pointFromEvent(event))
  }

  function handlePointerMove(event) {
    if (!draggingRef.current) return
    onMove(...pointFromEvent(event))
  }

  function endDrag() {
    setHeld(false)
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
      className={`blend-field pad pad-${shape}${held ? ' pad-held' : ''}`}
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
              className="pad-spoke"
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

// The presets, by the control they give. Each says what its axes are
// with the fonts in use; one the fonts cannot fill says why.
function PresetMenu({ mode, picks, current, onChoose }) {
  const families = slotFamilies(mode, picks)
  const name = (id) => fontMap.get(id)?.family ?? id
  // By the control they give: the slider's presets together (one family's
  // weight or italic, or two families), then the triangle's, the pad's ...
  const titles = { 2: '2 fonts · slider', 3: '3 fonts · triangle', 4: '4 fonts · pad', 8: '8 fonts · cube' }
  const groups = modes
    .map((count) => ({ count, items: availablePresets.filter((preset) => preset.mode === count).sort((a, b) => (count === 2 ? b.fonts - a.fonts : a.fonts - b.fonts)) }))
    .filter((group) => group.items.length)
  return (
    <div className="menu preset-menu" id="preset-menu" role="dialog" aria-label="Axis presets">
      {groups.map((group) => (
        <section key={group.count}>
          <h2>{titles[group.count]}</h2>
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
                      {preset.fonts === 1 && families[0] && !unavailable ? `${name(families[0])}: ` : ''}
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

// The looks: cards with a thumbnail (the app's own drawing of the look, on
// the look's colours), each opening a whole state.
function LookGallery({ current, onChoose }) {
  return (
    <div className="menu look-menu" id="look-menu" role="dialog" aria-label="Looks">
      <h2>Looks</h2>
      <div className="look-grid">
        {looks.map((look) => {
          const params = new URLSearchParams(look.query)
          return (
            <button
              key={look.id}
              type="button"
              className={`look-card${current === look.id ? ' active' : ''}`}
              aria-pressed={current === look.id}
              title={`${look.label}: ${look.note}`}
              onClick={() => onChoose(look)}
            >
              <span className="look-thumb" style={{ background: `#${params.get('bg')}` }}>
                <img src={lookThumb(look)} alt="" loading="lazy" decoding="async" draggable="false" />
              </span>
              <strong>{look.label}</strong>
              <small>{look.note}</small>
            </button>
          )
        })}
      </div>
      <p className="menu-hint">A look sets the fonts, colours, text and position. Back returns to what you had.</p>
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

// Playing the blend: the puck travels a path, [x, y] by [x, y]. Two fonts: the
// slider from end to end, and "loop" starts over at the end while
// "alternate" turns back. Three and four (and the front face of eight) always
// go round: on a circle in the pad (the triangle's incircle, the square's
// inscribed one), or along the sides, corner to corner.
const sidePaths = {
  3: [[0, 0], [100, 0], [0, 100], [0, 0]],
  4: [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]],
  8: [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]]
}
// The circles as seen on the pad (y up), counterclockwise from the bottom
// like the sides (A, B, then C or B2). `aspect` is the pad's width over its
// height on screen. The triangle (corners at (0, 0), (100, 0) and (50, 100),
// its point (x, y) drawn at (x + y / 2, y)) gets its incircle, round on
// screen whatever the pad's proportions. A pad that is not square has no
// circle touching all four sides: it gets the oval that does, so every
// corner font has its turn.
const circleSteps = 120
function circlePath(mode, aspect = 1) {
  const triangle = mode === 3
  // In units of the pad's height: the triangle is aspect wide and 1 high.
  const radius = triangle ? aspect / (aspect + 2 * Math.hypot(aspect / 2, 1)) : 0.5
  return Array.from({ length: circleSteps + 1 }, (_, step) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * step) / circleSteps
    if (!triangle) return [50 + 50 * Math.cos(angle), 50 + 50 * Math.sin(angle)]
    const x = ((aspect / 2 + radius * Math.cos(angle)) / aspect) * 100
    const y = (radius + radius * Math.sin(angle)) * 100
    return [x - y / 2, y]
  })
}
// Milliseconds for one stretch (end to end, corner to corner); a circle
// takes as long as the sides.
const playStretch = 2600
function playRoute(mode, shape, aspect) {
  if (mode === 2) return { path: [[0], [100]], duration: playStretch, round: false }
  const sides = sidePaths[mode]
  const duration = playStretch * (sides.length - 1)
  return { path: shape === 'sides' ? sides : circlePath(mode, aspect), duration, round: true }
}
const playStyles = ['loop', 'alternate']
const playShapes = ['circle', 'sides']
const playSpeeds = [{ value: 1, label: '1×' }, { value: 2, label: '2×' }, { value: 0.5, label: '½×' }]

// The point at u (0..1) of a path, every stretch taking as long.
function pathPoint(path, u) {
  const at = Math.min(Math.max(u, 0), 1) * (path.length - 1)
  const index = Math.min(Math.floor(at), path.length - 2)
  const t = at - index
  return path[index].map((value, k) => value + (path[index + 1][k] - value) * t)
}

// The u of the point of a path nearest to a position: where playing starts.
function pathNearest(path, position) {
  const here = [position.x, position.y]
  let best = 0
  let bestDistance = Infinity
  for (let step = 0; step <= 400; step += 1) {
    const point = pathPoint(path, step / 400)
    const distance = point.reduce((sum, value, k) => sum + (value - here[k]) ** 2, 0)
    if (distance < bestDistance - 1e-9) {
      best = step / 400
      bestDistance = distance
    }
  }
  return best
}

function readPlayPreference() {
  try {
    const stored = JSON.parse(window.localStorage.getItem('fontico-play') ?? '{}')
    return {
      style: playStyles.includes(stored.style) ? stored.style : 'loop',
      shape: playShapes.includes(stored.shape) ? stored.shape : 'circle',
      speed: playSpeeds.some((speed) => speed.value === stored.speed) ? stored.speed : 1
    }
  } catch {
    return { style: 'loop', shape: 'circle', speed: 1 }
  }
}

// Play / pause, the speed and, on the slider, loop or alternate; on the pads,
// round a circle or along the sides.
function PlayControls({ playing, mode, style, shape, speed, onToggle, onStyle, onShape, onSpeed }) {
  const slider = mode === 2
  const SidesIcon = mode === 3 ? Triangle : Square
  const speedLabel = playSpeeds.find((option) => option.value === speed)?.label ?? '1×'
  return (
    <div className="play" role="group" aria-label="Animate the blend">
      <button
        type="button"
        className={`play-toggle${playing ? ' active' : ''}`}
        aria-label={playing ? 'Pause' : 'Play'}
        aria-pressed={playing}
        title={playing ? 'Pause' : !slider ? (shape === 'circle' ? 'Play: round a circle' : 'Play: along the sides') : style === 'loop' ? 'Play: loop' : 'Play: back and forth'}
        onClick={onToggle}
      >
        {playing ? <Pause size={15} /> : <Play size={15} />}
      </button>
      {slider ? (
        <button
          type="button"
          className="play-style"
          aria-label={`Playback: ${style === 'loop' ? 'loop' : 'alternate'}. Switch to ${style === 'loop' ? 'alternate' : 'loop'}`}
          title={style === 'loop' ? 'Loop: starts over at the end. Click for back and forth' : 'Alternate: back and forth. Click for loop'}
          data-style={style}
          onClick={onStyle}
        >
          {style === 'loop' ? <Repeat size={14} /> : <ArrowLeftRight size={14} />}
        </button>
      ) : (
        <button
          type="button"
          className="play-style"
          aria-label={`Path: ${shape === 'circle' ? 'circle' : 'sides'}. Switch to ${shape === 'circle' ? 'sides' : 'circle'}`}
          title={shape === 'circle' ? 'Circle: round the middle. Click for the sides' : 'Sides: corner to corner. Click for a circle'}
          data-style={shape}
          onClick={onShape}
        >
          {shape === 'circle' ? <Circle size={14} /> : <SidesIcon size={14} />}
        </button>
      )}
      <button type="button" className="play-speed" aria-label={`Speed ${speedLabel}. Change`} title="Speed" onClick={onSpeed}>
        {speedLabel}
      </button>
    </div>
  )
}

// Re-renders when the engine pool has something new. Answers that arrive
// together (the glyphs of a word) cause one render.
function usePoolTick() {
  const [tick, setTick] = useState(0)
  const frame = useRef(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      window.cancelAnimationFrame(frame.current)
      frame.current = 0
    }
  }, [])
  const bump = useCallback(() => {
    if (frame.current || !alive.current) return
    frame.current = window.requestAnimationFrame(() => {
      frame.current = 0
      if (alive.current) setTick((current) => current + 1)
    })
  }, [])
  return [tick, bump]
}

// A font's own sample: its glyphs side by side as the font sets them.
function sampleOf(glyphs) {
  if (!glyphs) return null
  const line = layoutLine(glyphs)
  const paths = line.glyphs.filter((glyph) => glyph.d).map((glyph) => ({ d: glyph.d, x: glyph.x }))
  return paths.length ? { paths, viewBox: viewBoxForBounds(line.bounds) } : null
}

// Glyphs of the two-font preview: the morph (counters cut out with a mask),
// or a font's own outline where there is no morph (yet).
function PairGlyphs({ glyphs }) {
  return (
    <>
      <GlyphPaths glyphs={glyphs.filter((glyph) => !glyph.layers)} maskPrefix="fontico-morph" />
      {glyphs.flatMap((glyph) => (glyph.layers ?? []).map((layer, index) => (
        <path
          key={`plain-${glyph.id}-${index}`}
          className="plain-glyph"
          d={layer.d}
          transform={layer.transform}
          fill="currentColor"
          fillRule="nonzero"
          opacity={layer.opacity}
        />
      )))}
    </>
  )
}

// Glyphs of a blend of masters (or of plain fonts) side by side.
function GridGlyphs({ glyphs }) {
  return glyphs.flatMap((glyph) => (glyph.layers
    ? glyph.layers.map((layer, index) => (
        <path
          key={`plain-${glyph.index}-${index}`}
          className="plain-glyph"
          d={layer.d}
          transform={`translate(${glyph.x} ${glyph.y ?? 0})`}
          fill="currentColor"
          fillRule="nonzero"
          opacity={layer.opacity}
        />
      ))
    : [<path key={`blend-${glyph.index}`} d={glyph.d} transform={`translate(${glyph.x} ${glyph.y ?? 0})`} fill="currentColor" fillRule="nonzero" />]
  ))
}

function App() {
  const initial = useMemo(() => decodeState(), [])
  const [palette, setPalette] = useState(initial.palette)
  const [mode, setMode] = useState(initial.mode)
  const [picks, setPicks] = useState(initial.picks)
  const [customText, setCustomText] = useState(initial.customText)
  // Two fonts can have a text of their own at the B end: off unless the link
  // has one. `textTarget`: the field the text presets fill (1 or 2).
  const [customText2, setCustomText2] = useState(initial.customText2)
  const [textTwoOn, setTextTwoOn] = useState(Boolean(initial.customText2))
  const [textPairing, setTextPairing] = useState(initial.textPairing ?? 'order')
  const [textTarget, setTextTarget] = useState(1)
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
  const [constraints, setConstraints] = useState(initial.constraints)
  const skipHistoryPushRef = useRef(true)
  const lastHistoryPushRef = useRef(0)
  // Fetched font files by file key (see slotSource), and the keys that failed.
  const [files, setFiles] = useState({})
  const [failed, setFailed] = useState({})
  const [presetsOpen, setPresetsOpen] = useState(false)
  const presetsRef = useRef(null)
  const [looksOpen, setLooksOpen] = useState(false)
  const looksRef = useRef(null)
  // File keys that are being asked for again after they failed to load.
  const [retries, setRetries] = useState({})
  const [poolTick, bumpPool] = usePoolTick()
  // Glyphs whose build broke (not: cannot be built): drawn plain, not retried.
  const failedGlyphsRef = useRef(new Set())
  const lastBuildRef = useRef({ fonts: '', text: '' })
  const [messages, setMessages] = useState([])
  const [copiedLink, setCopiedLink] = useState(false)
  const [copiedCss, setCopiedCss] = useState(false)
  const [openSlot, setOpenSlot] = useState(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef(null)
  const downloadRef = useRef(null)
  // The variable font is built in the workers: { busy, done, total }.
  const [fontExport, setFontExport] = useState({ busy: false, done: 0, total: 0 })
  const exportTaskRef = useRef(null)
  const liveRef = useRef(initial.position)
  const isScrubbingRef = useRef(false)
  // Playing moves `live` only, frame by frame; the URL (and the history)
  // hears of it when it stops.
  const [playing, setPlaying] = useState(false)
  const [playPreference, setPlayPreference] = useState(readPlayPreference)
  const modeRef = useRef(initial.mode)
  modeRef.current = mode
  const stateRef = useRef(null)
  stateRef.current = { palette, picks, constraints, position }

  const activeSlots = slotsByMode[mode]
  const activeFontA = fontMap.get(familyOf(picks.A)) ?? fontMap.get(defaultState.picks.A)
  const activeFontB = fontMap.get(familyOf(picks.B)) ?? fontMap.get(defaultState.picks.B)
  const previewPalette = textPalette(palette)
  const morphAmount = live.x
  const compositionText = decodeCustomText(customText) || defaultPreviewText
  // The room the preview has (width / height), which decides where a long
  // text breaks; the element changes with the mode.
  const [previewElement, setPreviewElement] = useState(null)
  const [previewAspect, setPreviewAspect] = useState(1.6)
  useEffect(() => {
    if (!previewElement || !window.ResizeObserver) return undefined
    const measure = () => {
      const box = previewElement.getBoundingClientRect()
      if (box.width > 0 && box.height > 0) setPreviewAspect(Math.round((box.width / box.height) * 10) / 10)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(previewElement)
    measure()
    return () => observer.disconnect()
  }, [previewElement])
  // The lines of the text: per line the indices of its characters.
  const textRows = useMemo(() => wrapText([...compositionText], previewAspect), [compositionText, previewAspect])
  // The text of the B end, when it has its own (two fonts only; left empty,
  // or the same as the first, there is one text as ever).
  const secondText = mode === 2 && textTwoOn ? decodeCustomText(customText2) : ''
  const dual = Boolean(secondText) && secondText !== compositionText
  const textRows2 = useMemo(() => (dual ? wrapText([...secondText], previewAspect) : textRows), [dual, secondText, textRows, previewAspect])
  const alignOptions = useMemo(() => ({ ...skeletonAlign, method: skeletonAlignMethod }), [skeletonAlign, skeletonAlignMethod])
  // Everything the engine is given besides the fonts and the text.
  const morphOptions = useMemo(() => ({ align: alignOptions }), [alignOptions])

  // Every slot: where its font comes from and, once the file is in, the font.
  const sources = useMemo(() => Object.fromEntries(slotNames.map((slot) => [slot, slotSource(picks[slot])])), [picks])
  const slotFonts = useMemo(() => Object.fromEntries(slotNames.map((slot) => {
    const source = sources[slot]
    const file = source ? files[source.fileKey] : null
    return [slot, file ? slotFont(picks[slot], source, file) : null]
  })), [sources, files, picks])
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
  const stateForUrl = { palette, mode, picks, customText, customText2: textTwoOn ? customText2 : '', textPairing, position, constraints, skeletonOverlay, focusSlot, skeletonAlign, skeletonAlignMethod }
  const query = encodeState(stateForUrl)
  const currentLook = looks.find((look) => lookQueries[look.id] === query)?.id ?? null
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

  // Fetch the file of every slot in use, all at once. A file that fails only
  // marks the slots that need it; the others load and draw as usual.
  const wanted = [...new Set(activeSlots.map((slot) => sources[slot]?.fileKey).filter(Boolean))]
    .map((key) => `${key}\t${retries[key] ?? 0}`)
    .join('\n')
  useEffect(() => {
    let cancelled = false
    setMessages([])
    const byKey = new Map(activeSlots.map((slot) => [sources[slot]?.fileKey, sources[slot]]))
    for (const entry of wanted.split('\n').filter(Boolean)) {
      const key = entry.split('\t')[0]
      const source = byKey.get(key)
      if (!source) continue
      loadFontFile(source)
        .then((file) => {
          if (cancelled) return
          setFiles((current) => (current[key] === file ? current : { ...current, [key]: file }))
          setFailed((current) => (current[key] ? { ...current, [key]: false } : current))
        })
        .catch(() => {
          if (!cancelled) setFailed((current) => ({ ...current, [key]: true }))
        })
    }
    return () => {
      cancelled = true
    }
  }, [wanted])
  // A slot whose file could not be fetched or parsed (it can be retried), as
  // opposed to one whose family does not offer the style at all.
  const loadFailed = (slot) => Boolean(sources[slot]) && Boolean(failed[sources[slot].fileKey])
  const isLoading = (slot) => Boolean(sources[slot]) && !slotFonts[slot] && !failed[sources[slot].fileKey]
  const isFailed = (slot) => !sources[slot] || Boolean(failed[sources[slot].fileKey])
  const loadingAny = activeSlots.some(isLoading)
  const failedSlots = activeSlots.filter(isFailed)
  // Families a dice picked, with how many more times each may be re-rolled
  // when its file fails to load: a random pick that can't be loaded is
  // replaced by another random pick, at most `randomLoadTries` times.
  const rerollBudgetRef = useRef(new Map())
  const failedRandomFamilies = [...new Set(activeSlots.filter(loadFailed).map((slot) => familyOf(picks[slot])))]
    .filter((family) => rerollBudgetRef.current.get(family) > 0)
  useEffect(() => {
    if (!failedRandomFamilies.length) return
    let next = picks
    for (const family of failedRandomFamilies) {
      const budget = rerollBudgetRef.current.get(family) ?? 0
      rerollBudgetRef.current.delete(family)
      if (!slotFamilies(mode, next).includes(family)) continue
      const before = new Set(slotFamilies(mode, next))
      next = { ...next, ...rerolledPicks(mode, next, constraints, family) }
      for (const fresh of slotFamilies(mode, next)) if (!before.has(fresh)) rerollBudgetRef.current.set(fresh, budget - 1)
    }
    if (next !== picks) {
      // Replaces the failed pick in place: no history entry of its own.
      skipHistoryPushRef.current = true
      setPicks(next)
    }
  }, [failedRandomFamilies.join(' ')])

  // Picks made by a dice: their new families may be re-rolled when they fail.
  function withRerollBudget(current, rolled) {
    const before = new Set(slotFamilies(mode, current))
    const next = { ...current, ...rolled }
    for (const family of slotFamilies(mode, next)) if (!before.has(family)) rerollBudgetRef.current.set(family, randomLoadTries)
    return next
  }

  function retryFont(slot) {
    const key = sources[slot]?.fileKey
    if (!key) return
    setFailed((current) => ({ ...current, [key]: false }))
    setRetries((current) => ({ ...current, [key]: (current[key] ?? 0) + 1 }))
  }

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

  // Puts a whole decoded state on screen (a step through history, a look).
  function showState(next) {
    setPlaying(false)
    lastHistoryPushRef.current = 0
    isScrubbingRef.current = false
    liveRef.current = next.position
    setPalette(next.palette)
    setMode(next.mode)
    setPicks(next.picks)
    setCustomText(next.customText)
    setCustomText2((current) => next.customText2 || (next.mode === 2 ? '' : current))
    setTextTwoOn(Boolean(next.customText2))
    setTextPairing(next.textPairing ?? 'order')
    setTextTarget(1)
    setPosition(next.position)
    setLive(next.position)
    setSkeletonOverlay(next.skeletonOverlay)
    setFocusSlot(next.focusSlot)
    setHoverSlot(null)
    setSkeletonAlign(next.skeletonAlign)
    setSkeletonAlignMethod(next.skeletonAlignMethod)
    setConstraints(next.constraints)
    setOpenSlot(null)
  }
  const showStateRef = useRef(showState)
  showStateRef.current = showState

  // A look is a link opened in place: one history entry, so Back undoes it.
  function openLook(look) {
    setLooksOpen(false)
    showState(decodeState(stateRef.current, `?${look.query}`))
  }

  useEffect(() => {
    const onPopState = () => {
      skipHistoryPushRef.current = true
      showStateRef.current(decodeState(stateRef.current))
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  // The fonts of the blend, in the order of the masters; null while one is
  // not there. Everything below is asked of the engine workers: the glyph
  // outlines of the text in every font, and the masters of every character.
  const members = activeSlots.map((slot) => slotFonts[slot] ?? null)
  const memberKeys = members.map((member) => member?.key ?? '').join(' ')
  const allLoaded = members.every(Boolean)
  const drawText = compositionText.replace(/\n/g, ' ')
  const drawText2 = dual ? secondText.replace(/\n/g, ' ') : drawText
  // The text a font sets: with two texts the second font sets the second.
  const textOf = (index) => (dual && index === 1 ? drawText2 : drawText)
  const bothTexts = `${drawText}\n${drawText2}`
  // Each font's own sample: its text when that is short, else "Ag".
  const sampleTextOf = (index) => (textOf(index).length <= 14 ? textOf(index) : 'Ag')
  // The eight corners of the cube show their names only.
  const sampleLinesOf = (index) => (mode === 8 ? [textOf(index)] : [textOf(index), sampleTextOf(index)])
  // What is morphed, cell by cell: `a` / `b` the place of the character in
  // either text, `char` what to build masters of (a character, a pair of
  // different ones, or null). One text: its characters. Two texts: see
  // pairTextLines; every character of either text has a partner.
  const cells = useMemo(() => {
    if (!dual) return [...drawText].map((char, index) => ({ a: index, b: index, char: char.trim() ? char : null, ghost: null }))
    return pairTextLines(drawText, textRows, drawText2, textRows2, textPairing).map(({ a, b, sliceA, sliceB, ghost }) => {
      if (ghost) return { a, b, char: null, ghost }
      const from = sliceSpec(drawText[a], sliceA)
      const to = sliceSpec(drawText2[b], sliceB)
      return { a, b, char: from === to ? from : [from, to], ghost: null }
    })
  }, [dual, drawText, drawText2, textRows, textRows2, textPairing])
  const cellName = (char) => (Array.isArray(char) ? char.join('\n') : char)
  // What changes the outlines: the alignment options.
  const plainOptions = morphOptions
  // The overlay data is a by-product of the pairing; it is only asked for
  // while an overlay is shown.
  const glyphOptions = useMemo(() => ({ ...morphOptions, debug: overlayOn }), [morphOptions, overlayOn])

  useEffect(() => {
    members.forEach((member, index) => {
      if (!member) return
      ensureInPool(member)
      for (const line of new Set(sampleLinesOf(index))) pool.text(member.key, line).then(bumpPool, bumpPool)
    })
  }, [memberKeys, bothTexts, mode])

  // One build per character, in the workers. Characters that were built before
  // (for these fonts and alignment options) are there at once, so typing only
  // builds what is new; what is queued for a text or fonts that are gone is
  // dropped. Edits of the text wait a moment for the next key.
  useEffect(() => {
    if (!allLoaded) {
      pool.keep('preview', [])
      return undefined
    }
    const keys = members.map((member) => member.key)
    const request = () => {
      members.forEach(ensureInPool)
      const names = []
      const asked = new Set()
      for (const { char } of cells) {
        if (!char) continue
        const name = glyphKey(keys, char, glyphOptions)
        if (asked.has(name)) continue
        asked.add(name)
        names.push(name)
        if (pool.peek(keys, char, glyphOptions) !== undefined) continue
        pool.glyph(keys, char, glyphOptions).then(bumpPool, (error) => {
          if (error?.cancelled) return
          failedGlyphsRef.current.add(name)
          bumpPool()
        })
      }
      pool.keep('preview', names)
    }
    const typing = lastBuildRef.current.fonts === memberKeys && lastBuildRef.current.text !== bothTexts
    lastBuildRef.current = { fonts: memberKeys, text: bothTexts }
    if (!typing) {
      request()
      return undefined
    }
    const timer = window.setTimeout(request, 90)
    return () => window.clearTimeout(timer)
  }, [memberKeys, allLoaded, cells, glyphOptions])

  // What is there of the build: per font the glyphs of its text, per cell
  // the masters (null: cannot be built; undefined: not yet).
  const built = useMemo(() => {
    const lines = members.map((member, index) => (member ? pool.peekText(member.key, textOf(index)) ?? null : null))
    const keys = allLoaded ? members.map((member) => member.key) : null
    let wantedCount = 0
    let readyCount = 0
    const known = new Map()
    const masters = cells.map((cell) => {
      if (!keys || !cell.char) return undefined
      const char = cell.char
      const name = cellName(char)
      if (!known.has(name)) {
        let glyph = pool.peek(keys, char, glyphOptions)
        // Until the build with the overlay data is in, the plain one draws.
        if (glyph === undefined) glyph = pool.peek(keys, char, plainOptions)
        if (glyph === undefined && failedGlyphsRef.current.has(glyphKey(keys, char, glyphOptions))) glyph = null
        known.set(name, glyph)
        wantedCount += 1
        if (glyph !== undefined) readyCount += 1
      }
      return known.get(name)
    })
    return { lines, masters, wanted: wantedCount, ready: readyCount, complete: Boolean(keys) && lines.every(Boolean) && readyCount === wantedCount }
  }, [poolTick, memberKeys, allLoaded, cells, bothTexts, glyphOptions, plainOptions])

  // Two fonts: each font's line set the way the font sets it and fitted to
  // the canvas; a character morphs between its two places.
  const pairItems = useMemo(() => {
    if (mode !== 2 || !built.lines[0] || !built.lines[1]) return null
    const fitA = fitRows(built.lines[0], textRows)
    const fitB = fitRows(built.lines[1], textRows2)
    if (!fitA && !fitB) return null
    return cells.map((cell, index) => {
      const a = cell.a === null ? null : built.lines[0][cell.a] ?? null
      const b = cell.b === null ? null : built.lines[1][cell.b] ?? null
      const placeA = cell.a === null ? null : fitA?.[cell.a] ?? null
      const placeB = cell.b === null ? null : fitB?.[cell.b] ?? null
      const glyph = built.masters[index]
      const usable = glyph && glyph.contours.length && placeA && placeB
      return {
        a,
        b,
        placeA,
        placeB,
        ghost: cell.ghost,
        placed: usable ? placePairMasters(glyph, placeA, placeB) : null,
        debug: usable && glyph.debug ? placePairing(glyph.debug.pairings[1], placeA, placeB) : null
      }
    })
  }, [mode, built, cells, textRows, textRows2])
  const pairView = useMemo(() => {
    if (!pairItems) return null
    try {
      const frame = pairFrame(pairItems, live.x / 100)
      return frame.glyphs.length ? { ...frame, viewBox: viewBoxForBounds(frame.bounds) } : null
    } catch {
      return null
    }
  }, [pairItems, live.x])

  // Three, four or eight fonts: the masters blended at the puck, glyph beside glyph.
  // The same drawing serves whenever not every font is there (one still
  // loading, one that failed): the fonts that are, cross-faded by their shares.
  const slotWeights = activeSlots.map((slot) => shares[slot])
  const gridSource = useMemo(() => {
    if (mode === 2 && pairItems) return null
    const present = built.lines.map((line, index) => (line ? index : -1)).filter((index) => index >= 0)
    if (!present.length) return null
    const whole = present.length === built.lines.length && mode !== 2
    // Of two texts, the font that is there draws its own.
    const rows = dual && present[0] === 1 ? textRows2 : textRows
    return { present, lines: present.map((index) => built.lines[index]), masters: whole ? built.masters : null, whole, rows }
  }, [mode, pairItems, built, dual, textRows, textRows2])
  const multiView = useMemo(() => {
    if (!gridSource) return null
    try {
      let weights = slotWeights
      if (!gridSource.whole) {
        const own = gridSource.present.map((index) => slotWeights[index])
        const sum = own.reduce((total, value) => total + value, 0)
        weights = own.map((value) => (sum > 0.001 ? value / sum : 1 / own.length))
      }
      const frame = gridFrame(gridSource.lines, gridSource.masters, weights, gridSource.rows)
      if (!frame.glyphs.length) return null
      // The view box hugs the ink, as it does for the two-font morph, so the
      // text is drawn at the same size in every mode.
      return {
        ...frame,
        floor: (frame.bounds?.y2 ?? 250) + 26,
        viewBox: frame.bounds ? viewBoxForBounds(frame.bounds) : `-40 -1000 ${Math.round(frame.width + 80)} 1350`
      }
    } catch {
      return null
    }
  }, [gridSource, mode, live.x, live.y, live.z])
  const morphedGlyphs = useMemo(() => (multiView?.glyphs ?? []).filter((glyph) => !glyph.layers), [multiView])
  useEffect(() => {
    if (activeFocus) setShownFocus(activeFocus)
  }, [activeFocus])
  useEffect(() => {
    if (skeletonOverlay !== 'off') lastOverlayRef.current = skeletonOverlay
  }, [skeletonOverlay])
  const activeColors = activeSlots.map((slot) => slotColors[slot])
  const focusIndex = activeFocus ? activeSlots.indexOf(activeFocus) : null
  const ghostIndex = activeSlots.includes(shownFocus) ? activeSlots.indexOf(shownFocus) : null
  const skeletonDebug = useMemo(
    () => (mode === 2 && overlayOn && pairItems ? pairItems.map((item) => item.debug) : null),
    [mode, overlayOn, pairItems]
  )
  const overlayUnit = pairView?.bounds
    ? Math.max(pairView.bounds.y2 - pairView.bounds.y1, 1) / Math.max(textRows.length, textRows2.length, 1) / 260
    : 1
  const hasPreview = Boolean(pairView ?? multiView)
  // 'ready': every character is the real morph (or known not to have one);
  // 'building': fonts are loading or characters are still being built;
  // 'partial': a font failed, the rest is drawn plain.
  const morphState = failedSlots.length ? 'partial' : built.complete && hasPreview ? 'ready' : 'building'
  const buildProgress = allLoaded && built.wanted ? built.ready / built.wanted : 0
  const samples = useMemo(() => Object.fromEntries(activeSlots.map((slot, index) => {
    const member = members[index]
    return [slot, member && mode !== 8 ? sampleOf(pool.peekText(member.key, sampleTextOf(index))) : null]
  })), [poolTick, memberKeys, bothTexts, mode])
  const statusMessage = useMemo(() => {
    if (messages.length) return messages[0]
    if (failedSlots.length) {
      const missing = failedSlots.filter((slot) => !loadFailed(slot))
      if (missing.length === failedSlots.length) return `${[...new Set(missing.map((slot) => families[slot]))].join(' and ')}: not available in this family. Pick another style or font.`
      const names = failedSlots.filter(loadFailed).map((slot) => families[slot])
      return `Could not load ${[...new Set(names)].join(' and ')}. Retry, or pick another font.`
    }
    if (loadingAny) return 'Loading fonts...'
    if (morphState === 'building') {
      if (allLoaded && built.wanted && built.lines.every(Boolean) && !hasPreview && built.ready === built.wanted) return 'These fonts could not be blended.'
      return built.wanted ? `Building the morph, ${built.ready} of ${built.wanted} characters` : 'Building interpolation...'
    }
    return ''
  }, [hasPreview, morphState, loadingAny, messages, built, allLoaded, failedSlots.join(' '), memberKeys])

  useEffect(() => () => {
    exportTaskRef.current?.cancel()
    pool.keep('preview', [])
  }, [])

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
    if (!looksOpen) return undefined
    const onPointerDown = (event) => {
      if (!looksRef.current?.contains(event.target)) setLooksOpen(false)
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setLooksOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [looksOpen])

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

  useEffect(() => {
    if (!playing) return undefined
    const pad = document.querySelector('.blend-field.pad')?.getBoundingClientRect()
    const aspect = pad?.width && pad.height ? pad.width / pad.height : 1
    const { path, duration, round } = playRoute(mode, playPreference.shape, aspect)
    let u = pathNearest(path, liveRef.current)
    let direction = 1
    let last = performance.now()
    let frame = 0
    const tick = (now) => {
      // A frame that was long in coming (a hidden tab) is not caught up on.
      const elapsed = Math.min(now - last, 80)
      last = now
      u += (direction * elapsed * playPreference.speed) / duration
      if (round || playPreference.style === 'loop') {
        u = ((u % 1) + 1) % 1
      } else if (u >= 1) {
        u = Math.max(0, 2 - u)
        direction = -1
      } else if (u <= 0) {
        u = Math.min(1, -u)
        direction = 1
      }
      const point = pathPoint(path, u)
      const next = { x: point[0], y: round ? point[1] : liveRef.current.y, z: liveRef.current.z }
      liveRef.current = next
      setLive(next)
      frame = window.requestAnimationFrame(tick)
    }
    frame = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(frame)
  }, [playing, mode, playPreference])

  // Stops playing where the puck is: that place (in whole percents) is the
  // one history entry of the whole run. `commit: false` when what stops it
  // sets the position itself (a drag).
  function stopPlaying({ commit = true } = {}) {
    if (!playing) return
    setPlaying(false)
    const here = liveRef.current
    const next = normalizePosition(modeRef.current, here.x, here.y, here.z)
    liveRef.current = next
    setLive(next)
    if (commit) setPosition((current) => (samePosition(current, next) ? current : next))
  }

  function togglePlaying() {
    if (playing) stopPlaying()
    else {
      isScrubbingRef.current = false
      setPlaying(true)
    }
  }

  function changePlayPreference(change) {
    setPlayPreference((current) => {
      const next = { ...current, ...change }
      try {
        window.localStorage.setItem('fontico-play', JSON.stringify(next))
      } catch { /* not kept, then */ }
      return next
    })
  }

  function samePosition(a, b) {
    return a.x === b.x && a.y === b.y && a.z === b.z
  }

  function moveTo(x, y = liveRef.current.y, forMode = mode, z = liveRef.current.z) {
    // Any move that is not the animation's own ends the animation.
    if (playing) setPlaying(false)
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
    stopPlaying({ commit: false })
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
    setPicks(withRerollBudget(picks, rerolledPicks(mode, picks, constraints, family)))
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
    setPicks(withRerollBudget(picks, rerolledPicks(mode, picks, constraints)))
    isScrubbingRef.current = false
    // While playing, the animation goes on with the new fonts.
    if (playing) return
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
      title: mode === 2 ? `${drawText}${dual ? ` → ${drawText2}` : ''}` : shareLines.join(' / ')
    }
    // blendToSvg escapes the title itself.
    if (pairView) return morphFrameToSvg(pairFrameForSvg(pairView), { ...options, title: escapeXml(options.title) })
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
  // the named instances are then Regular, Bold, Italic ... Its glyphs are the
  // same per-character builds the preview uses: what the preview already
  // built is taken as it is, the rest is spread over the workers, and one of
  // them writes the file. The button shows how far it is.
  function downloadVariableFont() {
    if (fontExport.busy || !allLoaded || !downloadRef.current) return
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
    const font = {
      familyName: `${slotFamilies(mode, picks).map((id) => fontMap.get(id)?.family ?? id).join(' ')} Morph`,
      instances,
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

    setFontExport({ busy: true, done: 0, total: 0 })
    setMessages(['Building the variable font...'])
    // The workers have the fonts as the preview uses them: a file as it is, or
    // pinned at a style's location and slanted where the style asks for it.
    members.forEach(ensureInPool)
    let shown = 0
    const task = pool.exportFont({
      keys: members.map((member) => member.key),
      characters: exportCharacters,
      options: morphOptions,
      font,
      onProgress: (done, total) => {
        const now = performance.now()
        if (done !== total && now - shown < 60) return
        shown = now
        setFontExport({ busy: true, done, total })
      }
    })
    exportTaskRef.current = task
    task.promise
      .then(finish, (error) => {
        if (!error?.cancelled) setMessages(['Could not export a variable font for these fonts.'])
      })
      .finally(() => {
        if (exportTaskRef.current === task) exportTaskRef.current = null
        setFontExport({ busy: false, done: 0, total: 0 })
      })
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
      error={loadFailed(name) ? 'Couldn\u2019t load this font' : null}
      onRetry={() => retryFont(name)}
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
        ref={setPreviewElement}
        className="morph-preview"
        viewBox={pairView?.viewBox ?? multiView?.viewBox ?? '0 0 1000 1000'}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        data-morph={morphState}
        aria-busy={morphState === 'building'}
        data-lines={textRows.length}
        data-lines-2={dual ? textRows2.length : undefined}
        aria-label={`${drawText}${dual ? ` → ${drawText2}` : ''}: ${shareLines.join(', ')}`}
      >
        {pairView ? <PairGlyphs glyphs={pairView.glyphs} /> : multiView ? <GridGlyphs glyphs={multiView.glyphs} /> : null}
        {pairView ? (
          <SkeletonOverlay
            debug={skeletonDebug}
            mode={skeletonOverlay}
            amount={morphAmount}
            unit={overlayUnit}
            focus={activeFocus === 'A' ? 'from' : activeFocus === 'B' ? 'to' : null}
          />
        ) : multiView && gridSource?.whole ? (
          <GridOverlay
            key={skeletonOverlay}
            masters={gridSource.masters}
            placed={morphedGlyphs}
            weights={slotWeights}
            colors={activeColors}
            mode={skeletonOverlay}
            focus={focusIndex}
            ghost={ghostIndex}
            floor={multiView.floor}
          />
        ) : null}
      </svg>
      {hasPreview && morphState === 'building' && allLoaded ? (
        <div className="stage-progress" role="progressbar" aria-label="Building the morph" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(buildProgress * 100)}>
          <span style={{ transform: `scaleX(${Math.max(0.04, buildProgress)})` }} />
        </div>
      ) : null}
      {!hasPreview ? <div className="stage-status">{statusMessage || 'Building interpolation...'}</div> : null}
    </>
  )
  const valueText = shareLines.join(', ')
  const playControls = (
    <PlayControls
      playing={playing}
      mode={mode}
      style={playPreference.style}
      shape={playPreference.shape}
      speed={playPreference.speed}
      onToggle={togglePlaying}
      onStyle={() => changePlayPreference({ style: playPreference.style === 'loop' ? 'alternate' : 'loop' })}
      onShape={() => changePlayPreference({ shape: playPreference.shape === 'circle' ? 'sides' : 'circle' })}
      onSpeed={() => changePlayPreference({ speed: playSpeeds[(playSpeeds.findIndex((option) => option.value === playPreference.speed) + 1) % playSpeeds.length].value })}
    />
  )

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
          <div className="menu-anchor" ref={looksRef}>
            <button
              type="button"
              className={`tool-button look-button${looksOpen ? ' active' : ''}`}
              aria-label="Looks"
              title="Looks: ready-made combinations of fonts, colours and text"
              aria-expanded={looksOpen}
              aria-controls="look-menu"
              onClick={() => setLooksOpen((current) => !current)}
            >
              <GalleryVerticalEnd size={16} />
              <span>Looks</span>
            </button>
            {looksOpen ? <LookGallery current={currentLook} onChoose={openLook} /> : null}
          </div>
          <button type="button" className="tool-button tool-dice" onClick={randomizeFonts} aria-label="Randomize fonts" title="Randomize the fonts (each within its own filters)">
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
                  <h2><label htmlFor="preview-text">Preview text</label></h2>
                  {mode === 2 && textTwoOn ? <label className="text-end" htmlFor="preview-text">A end · {families.A}</label> : null}
                  <textarea
                    id="preview-text"
                    rows="3"
                    className={mode === 2 && textTwoOn && textTarget === 1 ? 'text-target' : ''}
                    value={customText}
                    maxLength={maxTextLength}
                    placeholder={defaultPreviewText}
                    spellCheck="false"
                    autoCapitalize="off"
                    autoCorrect="off"
                    onFocus={() => setTextTarget(1)}
                    onChange={(event) => setCustomText(normalizeCustomTextInput(event.target.value))}
                  />
                  {mode === 2 && textTwoOn ? (
                    <>
                      <label className="text-end" htmlFor="preview-text-2">B end · {families.B}</label>
                      <textarea
                        id="preview-text-2"
                        rows="3"
                        className={textTarget === 2 ? 'text-target' : ''}
                        value={customText2}
                        maxLength={maxTextLength}
                        placeholder={`${drawText} (the same as A)`}
                        spellCheck="false"
                        autoCapitalize="off"
                        autoCorrect="off"
                        onFocus={() => setTextTarget(2)}
                        onChange={(event) => setCustomText2(normalizeCustomTextInput(event.target.value))}
                      />
                    </>
                  ) : null}
                  <div className="text-presets" role="group" aria-label={`Preview text presets${mode === 2 && textTwoOn ? ` for the ${textTarget === 2 ? 'B' : 'A'} end` : ''}`}>
                    {mode === 2 && textTwoOn ? <span className="text-presets-for">Fill {textTarget === 2 ? 'B' : 'A'}:</span> : null}
                    {textPresets.map((preset) => {
                      const second = mode === 2 && textTwoOn && textTarget === 2
                      // The B end has no default of its own: empty, it is A's text.
                      if (second && !preset.text) return null
                      const active = decodeCustomText(second ? customText2 : customText) === preset.text
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={`chip${active ? ' active' : ''}`}
                          aria-pressed={active}
                          title={preset.title ?? (preset.text || 'The default text')}
                          onClick={() => (second ? setCustomText2(preset.text) : setCustomText(preset.text))}
                        >
                          {preset.label}
                        </button>
                      )
                    })}
                  </div>
                  {mode === 2 ? (
                    <button
                      type="button"
                      className={`chip text-two${textTwoOn ? ' active' : ''}`}
                      aria-pressed={textTwoOn}
                      title="Font A sets one text, font B another; the slider morphs one into the other, character by character"
                      onClick={() => {
                        setTextTarget(textTwoOn ? 1 : 2)
                        setTextTwoOn(!textTwoOn)
                      }}
                    >
                      <ArrowLeftRight size={14} aria-hidden="true" />
                      Different text at each end
                    </button>
                  ) : (
                    <p className="menu-hint">A different text at each end is for two fonts (the slider).</p>
                  )}
                  {mode === 2 && textTwoOn ? (
                    <div className="text-presets" role="radiogroup" aria-label="How the letters of the two texts pair">
                      <span className="text-presets-for">Letters:</span>
                      {textPairings.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={textPairing === option.value}
                          className={`chip${textPairing === option.value ? ' active' : ''}`}
                          title={option.title}
                          onClick={() => setTextPairing(option.value)}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </section>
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
                      disabled={fontExport.busy || !allLoaded || !hasPreview}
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
                <p className="menu-status">{statusMessage || `${pointMapping} interpolation ready`}</p>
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
              {playControls}
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                aria-label={`Blend from ${families.A} to ${families.B}`}
                aria-valuetext={valueText}
                value={Math.round(live.x)}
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
                    className={Math.round(live.x) === step ? 'active' : ''}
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
                    value={Math.round(live.z)}
                    onPointerDown={startScrubbing}
                    onPointerUp={commitPosition}
                    onPointerCancel={commitPosition}
                    onChange={(event) => moveTo(liveRef.current.x, liveRef.current.y, mode, event.target.value)}
                    onBlur={commitPosition}
                  />
                </label>
              ) : null}
              {playControls}
              {mode === 4 || mode === 8 ? <span className="pad-numbers">{Math.round(live.x)} · {Math.round(live.y)}{mode === 8 ? ` · ${Math.round(live.z)}` : ''}</span> : null}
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
