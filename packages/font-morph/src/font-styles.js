// Styles of a family (weight, italic) and how to get one as a font.
//
// A slot of the app holds a family and a style. The style is written as
// "<weight><i|o>" ("700", "i", "700i", "300o"): an empty weight is the
// family's default file as it is, "i" its italic and "o" a synthetic slant
// (the roman sheared), for families without an italic.
//
// What a family offers comes from a styles entry (see
// scripts/build-google-fonts-styles.mjs at the repository root):
//   { w: [roman weights], i?: [italic weights], v?: [roman variable file,
//     italic variable file?], s?: { "700": file, "400i": file },
//     a?: { wght: [min, max], slnt: [min, max], ital: [min, max] }, l?: license }
// A family without an entry has its default file only.
import { instanceFont } from './instance-font.js'

export const weightNames = {
  100: 'Thin',
  200: 'ExtraLight',
  300: 'Light',
  400: 'Regular',
  500: 'Medium',
  600: 'SemiBold',
  700: 'Bold',
  800: 'ExtraBold',
  900: 'Black',
  1000: 'ExtraBlack'
}

// Degrees of the synthetic slant.
export const syntheticSlant = 12

export function weightName(weight) {
  return weightNames[weight] ?? String(weight)
}

// "700i" -> { weight: 700, italic: 'italic' }; "" -> { weight: null, italic: null }.
// italic: null (roman), 'italic' (the family's italic) or 'slant' (synthetic).
// Returns null for text that is not a style.
export function parseStyle(text = '') {
  const match = /^(\d{1,4})?([io])?$/.exec(text ?? '')
  if (!match) return null
  return {
    weight: match[1] ? Number(match[1]) : null,
    italic: match[2] === 'i' ? 'italic' : match[2] === 'o' ? 'slant' : null
  }
}

export function formatStyle(style) {
  if (!style) return ''
  return `${style.weight ?? ''}${style.italic === 'italic' ? 'i' : style.italic === 'slant' ? 'o' : ''}`
}

// A slot value: "inter" (default style) or "inter:700i".
export function parseSlotValue(value) {
  const text = String(value ?? '')
  const at = text.indexOf(':')
  const family = at === -1 ? text : text.slice(0, at)
  const style = parseStyle(at === -1 ? '' : text.slice(at + 1))
  if (!family || !style) return null
  return { family, style }
}

export function formatSlotValue({ family, style }) {
  const suffix = formatStyle(style)
  return suffix ? `${family}:${suffix}` : family
}

// What a family offers: { weights, italics, italicKind, variable, defaultWeight }.
// italicKind: 'file' (an italic font file), 'axis' (an ital or slnt axis of
// the variable font) or null (no italic: only the synthetic slant).
export function familyStyles(entry) {
  if (!entry) return { weights: [], italics: [], italicKind: null, variable: false, defaultWeight: 400 }
  const weights = [...(entry.w ?? [])]
  const italics = [...(entry.i ?? [])]
  const variable = Boolean(entry.v?.length)
  const italicKind = !italics.length
    ? null
    : (variable && !entry.v[1] && (entry.a?.ital || entry.a?.slnt)) ? 'axis' : 'file'
  let defaultWeight = 400
  if (weights.length && !weights.includes(400)) {
    defaultWeight = weights.reduce((best, weight) => (Math.abs(weight - 400) < Math.abs(best - 400) ? weight : best), weights[0])
  }
  return { weights, italics, italicKind, variable, defaultWeight }
}

// The weight a style draws at: its own, or the family's default.
export function styleWeight(entry, style) {
  return style?.weight ?? familyStyles(entry).defaultWeight
}

// Whether the family offers the style.
export function hasStyle(entry, style) {
  return Boolean(resolveStyle(entry, style, 'default.ttf'))
}

// The weight among `weights` nearest to `wanted`, the heavier on a tie.
export function nearestWeight(weights, wanted) {
  if (!weights.length) return null
  return weights.reduce((best, weight) => {
    const delta = Math.abs(weight - wanted) - Math.abs(best - wanted)
    return delta < 0 || (delta === 0 && weight > best) ? weight : best
  }, weights[0])
}

// The file to fetch for a style and how to turn it into the style:
// { fileName, license, location, slant } where location ({ wght: 700, ... })
// pins a variable font (null: use the file as it is) and slant is the
// synthetic slant in degrees (0: none). null when the family does not offer
// the style. `defaultFile` is the family's default file (the catalog's).
export function resolveStyle(entry, style, defaultFile) {
  if (!style) return null
  const license = entry?.l ?? null
  const weight = style.weight
  if (style.italic === 'slant') {
    const roman = resolveStyle(entry, { weight, italic: null }, defaultFile)
    return roman ? { ...roman, slant: syntheticSlant } : null
  }
  const { weights, italics, defaultWeight } = familyStyles(entry)
  const variable = entry?.v?.length ? entry.v : null
  const wghtRange = entry?.a?.wght
  const pinWeight = (location) => {
    if (weight === null) return location
    if (!wghtRange) return weight === defaultWeight ? location : undefined
    if (weight < wghtRange[0] || weight > wghtRange[1]) return undefined
    return { ...location, wght: weight }
  }
  const done = (fileName, location) => (location === undefined
    ? null
    : { fileName, license, location: location && Object.keys(location).length ? location : null, slant: 0 })

  if (style.italic === 'italic') {
    if (!italics.length) return null
    if (variable?.[1]) return done(variable[1], pinWeight({}))
    if (variable && entry.a?.ital) return done(variable[0], pinWeight({ ital: entry.a.ital[1] }))
    if (variable && entry.a?.slnt) return done(variable[0], pinWeight({ slnt: entry.a.slnt[0] }))
    const file = entry?.s?.[`${weight ?? defaultWeight}i`] ?? (weight === null ? entry?.s?.[`${nearestWeight(italics, defaultWeight)}i`] : null)
    return file ? done(file, null) : null
  }
  if (variable) return done(variable[0], pinWeight({}))
  if (weight === null) return done(defaultFile, null)
  if (entry?.s?.[String(weight)]) return done(entry.s[String(weight)], null)
  if (!weights.length && weight === defaultWeight) return done(defaultFile, null)
  return null
}

// The font of a resolved style, from the parsed file.
export function styledFont(font, resolved) {
  if (!font || !resolved) return font
  const instanced = resolved.location ? instanceFont(font, resolved.location) : font
  return resolved.slant ? slantFont(instanced, resolved.slant) : instanced
}

// A font whose outlines lean right by `degrees` (a shear about the baseline).
// It keeps `slantOf` and `slant` so the export can rebuild it from the file.
export function slantFont(font, degrees = syntheticSlant) {
  const k = Math.tan((degrees * Math.PI) / 180)
  const cache = new Map()
  const slanted = (glyph) => {
    if (!glyph) return glyph
    if (cache.has(glyph)) return cache.get(glyph)
    const result = {
      index: glyph.index,
      name: glyph.name,
      unicode: glyph.unicode,
      advanceWidth: glyph.advanceWidth,
      getPath: (x = 0, y = 0, fontSize = 72) => ({
        commands: glyph.getPath(x, y, fontSize).commands.map((command) => {
          const moved = { ...command }
          if (command.x !== undefined) moved.x = command.x - (command.y - y) * k
          if (command.x1 !== undefined) moved.x1 = command.x1 - (command.y1 - y) * k
          if (command.x2 !== undefined) moved.x2 = command.x2 - (command.y2 - y) * k
          return moved
        })
      })
    }
    cache.set(glyph, result)
    return result
  }
  return {
    slantOf: font,
    slant: degrees,
    unitsPerEm: font.unitsPerEm,
    ascender: font.ascender,
    descender: font.descender,
    names: font.names,
    charToGlyph: (char) => slanted(font.charToGlyph(char)),
    getKerningValue: (left, right) => font.getKerningValue(left, right)
  }
}

// Named instances for a variable font whose axes say what they are:
// [{ tag, name, from, to, ends?: [name at from, name at to] }]. A wght axis
// gets the standard weights in its range (Light, Regular, Bold ...), an ital
// or slnt axis its upright and Italic / Slanted ends, any other axis its two
// ends (by `ends`, or "<name> <value>") and its middle. Every combination is
// one instance: "Bold Italic", "Inter Bold", "Italic", "Regular".
export function namedInstances(axes, limit = 120) {
  const stops = axes.map((axis) => {
    const from = axis.from ?? 0
    const to = axis.to ?? 100
    if (axis.tag === 'wght') {
      const low = Math.min(from, to)
      const high = Math.max(from, to)
      const values = [...new Set([from, to, ...Object.keys(weightNames).map(Number)])]
        .filter((value) => value >= low && value <= high)
        .sort((a, b) => a - b)
      return values.map((value) => ({ value, name: weightName(value), regular: value === 400, rank: 1 }))
    }
    if (axis.tag === 'ital' || axis.tag === 'slnt') {
      return [{ value: from, name: '', rank: 2 }, { value: to, name: axis.tag === 'ital' ? 'Italic' : 'Slanted', rank: 2 }]
    }
    const label = (value) => `${axis.name} ${Math.round(value * 100) / 100}`
    return [
      { value: from, name: axis.ends?.[0] ?? label(from) },
      { value: (from + to) / 2, name: axis.ends ? `${axis.ends[0]} ${axis.ends[1]} 50` : label((from + to) / 2) },
      { value: to, name: axis.ends?.[1] ?? label(to) }
    ]
  })
  let combos = [[]]
  for (const list of stops) combos = combos.flatMap((combo) => list.map((stop) => [...combo, stop]))
  const seen = new Set()
  const result = []
  for (const combo of combos) {
    const words = combo
      .filter((stop) => stop.name && !(stop.regular && combo.some((other) => other !== stop && other.name)))
      .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
    const name = words.map((stop) => stop.name).join(' ') || 'Regular'
    if (seen.has(name)) continue
    seen.add(name)
    result.push({ name, location: combo.map((stop) => stop.value) })
    if (result.length >= limit) break
  }
  return result
}
