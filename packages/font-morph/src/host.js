// The engine as a message handler, for running it in a Web Worker (or several:
// see pool.js for the page's side). A host keeps parsed fonts by key and
// answers one request at a time:
//
//   { op: 'font', key, buffer }            parse a font file          -> metrics
//   { op: 'font', key, base, location, slant }
//                                          font `base` pinned on its axes and / or
//                                          slanted (styledFont)        -> metrics
//   { op: 'drop', key }                    forget a font
//   { op: 'text', key, text }              glyphs of a line (textGlyphs)
//   { op: 'glyph', keys, char, options }   compatible masters (buildGlyph);
//                                          char: a character, or [from, to]
//   { op: 'assemble', job, entries }       glyphs for a font file, in order
//   { op: 'assemble', job, finish: { metrics, options } }
//                                          -> { bytes, glyphCount, skipped, flat }
//
// handle(message) returns { result, transfer } or throws. Everything that
// goes in or out is plain data, so it survives postMessage.

import {
  buildGlyph,
  fontMetrics,
  parseFont,
  styledFont,
  textGlyphs,
  variableFontFromGlyphs
} from './index.js'

export function createEngineHost() {
  const fonts = new Map()
  const assemblies = new Map()

  const fontFor = (key) => {
    const font = fonts.get(key)
    if (!font) throw new Error(`Font ${key} is not loaded`)
    return font
  }

  function handle(message) {
    switch (message.op) {
      case 'font': {
        const font = message.buffer
          ? parseFont(message.buffer)
          : styledFont(fontFor(message.base), { location: message.location ?? null, slant: message.slant ?? 0 })
        // A font that parses but has no outlines to offer is no use here.
        if (!font || !(font.unitsPerEm > 0) || typeof font.charToGlyph !== 'function') throw new Error(`Font ${message.key} could not be read`)
        fonts.set(message.key, font)
        return { result: fontMetrics(font) }
      }
      case 'drop':
        fonts.delete(message.key)
        return { result: true }
      case 'text':
        return { result: textGlyphs(fontFor(message.key), message.text) }
      case 'glyph':
        return { result: buildGlyph(message.keys.map(fontFor), message.char, message.options ?? {}) }
      case 'assemble': {
        if (!assemblies.has(message.job)) assemblies.set(message.job, [])
        const entries = assemblies.get(message.job)
        if (message.entries) entries.push(...message.entries)
        if (message.cancel) assemblies.delete(message.job)
        if (!message.finish) return { result: entries.length }
        assemblies.delete(message.job)
        const built = variableFontFromGlyphs(message.finish.metrics, entries, message.finish.options ?? {})
        return { result: built, transfer: [built.bytes.buffer] }
      }
      default:
        throw new Error(`Unknown request: ${message.op}`)
    }
  }

  return { handle, fonts }
}

// Wires a host to a worker's global scope: every message { id, ...request }
// is answered with { id, ok: true, result } or { id, ok: false, error }.
export function serveEngine(scope) {
  const host = createEngineHost()
  scope.onmessage = (event) => {
    const { id, ...request } = event.data
    try {
      const { result, transfer } = host.handle(request)
      scope.postMessage({ id, ok: true, result }, transfer ?? [])
    } catch (error) {
      scope.postMessage({ id, ok: false, error: String(error?.message ?? error) })
    }
  }
  return host
}
