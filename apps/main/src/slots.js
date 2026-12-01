// Slots, styles, axes and presets of the blend.
//
// A slot (a corner of the pad, an end of the slider, a vertex of the
// triangle) holds a family and a style: "inter" (the family's default file),
// "inter:700", "inter:700i" (its italic) or "inter:400o" (a synthetic slant,
// for families without an italic). Old links wrote a corner of the four-font
// pad as "@700": font A / B at that weight.
//
// The axes are not stored: what an axis is follows from its corners. When the
// two ends of every edge along an axis are the same family and differ only in
// weight it is a weight axis (exported as wght), only in italic an italic axis
// (ital, or slnt for the synthetic slant); anything else is a font axis.
import {
  familyStyles,
  formatSlotValue,
  hasStyle,
  nearestWeight,
  parseSlotValue,
  styleWeight,
  syntheticSlant,
  weightName
} from '@kerimov/font-morph/styles'
import { googleFontStyles } from '../../../src/google-fonts-styles'

// Slot names. A and B always; C is the third vertex of the triangle; A2 and
// B2 the top corners of the pad; AZ, BZ, A2Z, B2Z the same four corners at
// the far end of the third axis (the eight-font cube). In every mode the
// order is the engine's master order (index = bit mask of the axes at 1).
export const cubeSlots = ['A', 'B', 'A2', 'B2', 'AZ', 'BZ', 'A2Z', 'B2Z']
export const slotsByMode = { 2: ['A', 'B'], 3: ['A', 'B', 'C'], 4: ['A', 'B', 'A2', 'B2'], 8: cubeSlots }
export const slotNames = ['A', 'B', 'C', 'A2', 'B2', 'AZ', 'BZ', 'A2Z', 'B2Z']
export const slotParams = { A: 'a', B: 'b', C: 'c', A2: 'a2', B2: 'b2', AZ: 'az', BZ: 'bz', A2Z: 'a2z', B2Z: 'b2z' }
// The slot whose family an old "@700" value meant.
const legacyBase = { C: 'A', A2: 'A', B2: 'B' }

let nameOf = (id) => id
// The catalog's display names (set once by the app).
export function useFamilyNames(lookup) {
  nameOf = lookup
}

export const stylesOf = (family) => googleFontStyles[family]

// { family, style } of a slot value, or null.
export function readSlot(value) {
  return parseSlotValue(value)
}

export function slotValue(family, weight = null, italic = null) {
  return formatSlotValue({ family, style: { weight, italic } })
}

// A slot value from the URL: a family id with an optional style, or an old
// "@700" (then `baseValue` is the value of the slot it refers to).
export function decodeSlotValue(slot, value, baseValue, isFamily) {
  const legacy = /^[@＠](\d{1,4})$/.exec(value ?? '')
  if (legacy) {
    if (!legacyBase[slot]) return null
    const base = readSlot(baseValue)
    return base && isFamily(base.family) ? slotValue(base.family, Number(legacy[1])) : null
  }
  const read = readSlot(value)
  return read && isFamily(read.family) ? value : null
}

export const legacyBaseSlot = (slot) => legacyBase[slot] ?? null

// "Bold Italic", "Italic", "Light", "Slanted" ("" for the default style).
export function styleLabel(family, style) {
  if (!style) return ''
  const words = []
  if (style.weight !== null) {
    const isDefault = style.weight === familyStyles(stylesOf(family)).defaultWeight
    if (!(isDefault && style.italic)) words.push(weightName(style.weight))
  }
  if (style.italic === 'italic') words.push('Italic')
  if (style.italic === 'slant') words.push('Slanted')
  return words.join(' ')
}

// "Inter Bold Italic"; the family alone for its default style.
export function slotLabel(value) {
  const read = readSlot(value)
  if (!read) return String(value ?? '')
  const style = styleLabel(read.family, read.style)
  return style ? `${nameOf(read.family)} ${style}` : nameOf(read.family)
}

// Whether a family offers every one of these styles (a synthetic slant needs
// only the roman at that weight).
export function familyOffers(family, styles) {
  const entry = stylesOf(family)
  return styles.every((style) => style.weight === null && style.italic !== 'italic'
    ? true
    : hasStyle(entry, style.italic === 'slant' ? { weight: style.weight, italic: null } : style))
}

// For each axis, its edges: the [slot at 0, slot at 1] pairs along it.
export function axisEdges(mode) {
  if (mode === 3) return [[['A', 'B']], [['A', 'C']]]
  const slots = slotsByMode[mode]
  const count = Math.log2(slots.length)
  return Array.from({ length: count }, (_, axis) => slots
    .map((slot, mask) => (mask & (1 << axis) ? null : [slot, slots[mask | (1 << axis)]]))
    .filter(Boolean))
}

const italicValue = { italic: { tag: 'ital', on: 1 }, slant: { tag: 'slnt', on: -syntheticSlant } }

// What each axis of the mode is, from its corners:
// { kind: 'weight' | 'italic' | 'font', label, ends: [name at 0, name at 1],
//   axis: { tag, name, from, to } | null } where `axis` is set when the axis
// can be a registered one (wght / ital / slnt) in the exported font.
export function inferAxes(mode, picks) {
  return axisEdges(mode).map((edges) => {
    const pairs = edges.map(([from, to]) => [readSlot(picks[from]), readSlot(picks[to])])
    if (pairs.some(([from, to]) => !from || !to)) return { kind: 'font', label: 'Fonts', ends: ['', ''], axis: null }
    const sameFamily = pairs.every(([from, to]) => from.family === to.family)
    if (sameFamily) {
      const weights = pairs.map(([from, to]) => [styleWeight(stylesOf(from.family), from.style), styleWeight(stylesOf(to.family), to.style)])
      const weightOnly = pairs.every(([from, to], index) => from.style.italic === to.style.italic && weights[index][0] !== weights[index][1])
      if (weightOnly) {
        const [w0, w1] = weights[0]
        const same = weights.every(([a, b]) => a === w0 && b === w1)
        return {
          kind: 'weight',
          label: 'Weight',
          ends: same ? [weightName(w0), weightName(w1)] : w1 > w0 ? ['Lighter', 'Bolder'] : ['Bolder', 'Lighter'],
          up: weights.every(([a, b]) => b > a) ? 1 : weights.every(([a, b]) => b < a) ? -1 : 0,
          axis: same ? { tag: 'wght', name: 'Weight', from: w0, to: w1 } : null
        }
      }
      const italicOnly = pairs.every(([from, to], index) => weights[index][0] === weights[index][1] && from.style.italic !== to.style.italic)
      if (italicOnly) {
        const [first] = pairs
        const same = pairs.every(([from, to]) => from.style.italic === first[0].style.italic && to.style.italic === first[1].style.italic)
        const slanted = first[0].style.italic ?? first[1].style.italic
        const registered = same && (!first[0].style.italic || !first[1].style.italic) ? italicValue[slanted] : null
        const label = slanted === 'slant' && same ? 'Slant' : 'Italic'
        const endName = (italic) => (italic === 'italic' ? 'Italic' : italic === 'slant' ? 'Slanted' : 'Upright')
        return {
          kind: 'italic',
          label,
          ends: same ? [endName(first[0].style.italic), endName(first[1].style.italic)] : ['', ''],
          axis: registered
            ? {
                tag: registered.tag,
                name: label,
                from: first[0].style.italic ? registered.on : 0,
                to: first[0].style.italic ? 0 : registered.on
              }
            : null
        }
      }
      return { kind: 'font', label: 'Style', ends: ['', ''], axis: null }
    }
    const [first] = pairs
    const samePair = pairs.every(([from, to]) => from.family === first[0].family && to.family === first[1].family)
    return {
      kind: 'font',
      label: samePair ? `${nameOf(first[0].family)} → ${nameOf(first[1].family)}` : 'Fonts',
      ends: samePair ? [nameOf(first[0].family), nameOf(first[1].family)] : ['', ''],
      axis: null
    }
  })
}

// The axes of the exported variable font: registered tags where an axis
// really is weight or italic (each tag once), MRPH / MRP2 / MRP3 otherwise.
export function exportAxes(inferred) {
  const used = new Set()
  const custom = [{ tag: 'MRPH', name: 'Morph' }, { tag: 'MRP2', name: 'Morph 2' }, { tag: 'MRP3', name: 'Morph 3' }]
  let next = 0
  return inferred.map((info) => {
    if (info.axis && !used.has(info.axis.tag)) {
      used.add(info.axis.tag)
      return { ...info.axis }
    }
    const tag = custom[next]
    next += 1
    const named = info.kind === 'font' ? tag.name : info.label
    return { ...tag, name: named, from: 0, to: 100, ...(info.ends[0] && info.ends[1] ? { ends: info.ends } : {}) }
  })
}

// The families of the active slots, each once, in slot order.
export function slotFamilies(mode, picks) {
  const seen = []
  for (const slot of ['A', 'B', 'C', 'A2', 'B2', 'AZ', 'BZ', 'A2Z', 'B2Z']) {
    if (!slotsByMode[mode].includes(slot)) continue
    const family = readSlot(picks[slot])?.family
    if (family && !seen.includes(family)) seen.push(family)
  }
  return seen
}

// --- Presets -----------------------------------------------------------------

function boldWeight(family) {
  const { weights, defaultWeight } = familyStyles(stylesOf(family))
  const heavier = weights.filter((weight) => weight > defaultWeight)
  if (!heavier.length) return null
  return heavier.includes(700) ? 700 : nearestWeight(heavier, 700)
}

// The family's italic at a weight (null: its default weight), or the
// synthetic slant where it has none at that weight.
function italicAt(family, weight) {
  const styles = familyStyles(stylesOf(family))
  return styles.italics.includes(weight ?? styles.defaultWeight) ? 'italic' : 'slant'
}

class Unavailable extends Error {}
const need = (value, reason) => {
  if (value === null || value === undefined) throw new Unavailable(reason)
  return value
}
const bold = (family) => need(boldWeight(family), `${nameOf(family)} has no bold`)

// Each preset: the mode and how its slots are filled from the families in
// use (f[0] the first, f[1] the second...). `fonts` is how many families it
// uses; more are taken from the other slots or picked at random.
export const presets = [
  {
    id: 'weight', fonts: 1, mode: 2, label: 'Weight', detail: 'Regular → Bold',
    build: ([a]) => ({ A: slotValue(a), B: slotValue(a, bold(a)) })
  },
  {
    id: 'range', fonts: 1, mode: 2, label: 'Weight range', detail: 'Lightest → heaviest (Light → Black)',
    build: ([a]) => {
      const { weights } = familyStyles(stylesOf(a))
      need(weights.length > 1 ? true : null, `${nameOf(a)} has one weight`)
      return { A: slotValue(a, weights[0]), B: slotValue(a, weights[weights.length - 1]) }
    }
  },
  {
    id: 'italic', fonts: 1, mode: 2, label: 'Italic', detail: 'Upright → Italic',
    build: ([a]) => ({ A: slotValue(a), B: slotValue(a, null, italicAt(a, null)) })
  },
  {
    id: 'bold-italic', fonts: 1, mode: 2, label: 'Bold Italic', detail: 'Regular → Bold Italic',
    build: ([a]) => {
      const heavy = bold(a)
      return { A: slotValue(a), B: slotValue(a, heavy, italicAt(a, heavy)) }
    }
  },
  {
    id: 'weight-italic', fonts: 1, mode: 4, label: 'Weight × Italic', detail: 'x Italic, y Weight',
    build: ([a]) => {
      const heavy = bold(a)
      return {
        A: slotValue(a),
        B: slotValue(a, null, italicAt(a, null)),
        A2: slotValue(a, heavy),
        B2: slotValue(a, heavy, italicAt(a, heavy))
      }
    }
  },
  {
    id: 'crossfade', fonts: 2, mode: 2, label: 'Crossfade', detail: 'Font → font',
    build: ([a, b]) => ({ A: slotValue(a), B: slotValue(b) })
  },
  {
    id: 'fonts-weight', fonts: 2, mode: 4, label: 'Fonts × Weight', detail: 'x Fonts, y Weight',
    build: ([a, b]) => ({ A: slotValue(a), B: slotValue(b), A2: slotValue(a, bold(a)), B2: slotValue(b, bold(b)) })
  },
  {
    id: 'fonts-italic', fonts: 2, mode: 4, label: 'Fonts × Italic', detail: 'x Fonts, y Italic',
    build: ([a, b]) => ({
      A: slotValue(a),
      B: slotValue(b),
      A2: slotValue(a, null, italicAt(a, null)),
      B2: slotValue(b, null, italicAt(b, null))
    })
  },
  {
    id: 'triangle', fonts: 3, mode: 3, label: 'Three fonts', detail: 'Triangle, one weight',
    build: ([a, b, c], picks) => {
      // At the weight font A has now, where the others have it too.
      const weight = readSlot(picks.A)?.style.weight ?? null
      const at = (family) => (weight === null || familyOffers(family, [{ weight, italic: null }]) ? weight : null)
      return { A: slotValue(a, at(a)), B: slotValue(b, at(b)), C: slotValue(c, at(c)) }
    }
  },
  {
    id: 'four', fonts: 4, mode: 4, label: 'Four fonts', detail: 'Pad, four corners',
    build: ([a, b, c, d]) => ({ A: slotValue(a), B: slotValue(b), A2: slotValue(c), B2: slotValue(d) })
  },
  {
    id: 'cube', fonts: 2, mode: 8, label: 'Weight × Italic × Fonts', detail: 'x Italic, y Weight, depth Fonts',
    build: ([a, b]) => {
      const heavyA = bold(a)
      const heavyB = bold(b)
      return {
        A: slotValue(a),
        B: slotValue(a, null, italicAt(a, null)),
        A2: slotValue(a, heavyA),
        B2: slotValue(a, heavyA, italicAt(a, heavyA)),
        AZ: slotValue(b),
        BZ: slotValue(b, null, italicAt(b, null)),
        A2Z: slotValue(b, heavyB),
        B2Z: slotValue(b, heavyB, italicAt(b, heavyB))
      }
    }
  }
]

// A preset applied to the families in use: { picks, slanted: [families with
// a synthetic slant] } or { unavailable: reason }. `families` must hold at
// least preset.fonts ids.
export function applyPreset(preset, families, picks = {}) {
  try {
    const built = preset.build(families, picks)
    const slanted = [...new Set(Object.values(built).map(readSlot).filter((read) => read.style.italic === 'slant').map((read) => read.family))]
    return { picks: built, slanted }
  } catch (error) {
    if (error instanceof Unavailable) return { unavailable: error.message }
    throw error
  }
}

// The preset the slots match now, if any.
export function activePreset(mode, picks, presetList = presets) {
  const families = slotFamilies(mode, picks)
  return presetList.find((preset) => {
    if (preset.mode !== mode || preset.fonts !== families.length) return false
    const result = applyPreset(preset, families, picks)
    return result.picks && slotsByMode[mode].every((slot) => result.picks[slot] === picks[slot])
  }) ?? null
}

// --- Dice ------------------------------------------------------------------

// The styles a family has in the active slots.
export function stylesInUse(mode, picks, family) {
  return slotsByMode[mode]
    .map((slot) => readSlot(picks[slot]))
    .filter((read) => read?.family === family)
    .map((read) => read.style)
}

// The slots with `family` given `next` instead, each keeping its style
// (a style the new family lacks falls back to the nearest it has).
export function replaceFamily(mode, picks, family, next) {
  const result = {}
  for (const slot of slotsByMode[mode]) {
    const read = readSlot(picks[slot])
    if (read?.family !== family) continue
    result[slot] = slotValue(next, ...fitStyle(next, read.style))
  }
  return result
}

// [weight, italic] of a style for a family that may not offer it.
function fitStyle(family, style) {
  if (familyOffers(family, [style])) return [style.weight, style.italic]
  const styles = familyStyles(stylesOf(family))
  const weight = style.weight === null ? null : (nearestWeight(styles.weights, style.weight) ?? null)
  const italic = style.italic === 'italic' && !styles.italics.includes(weight ?? styles.defaultWeight) ? 'slant' : style.italic
  return [weight, italic]
}
