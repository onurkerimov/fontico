// Masters from a character of one font to another character of the other
// (buildGlyphMasters' charB, a [from, to] pair for buildGlyph and the pool):
// what the two-text preview morphs with.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildGlyph, buildGlyphMasters, clearGlyphCache, fontMetrics } from '../src/index.js'
import { createEngineHost } from '../src/host.js'
import { createEnginePool, glyphKey } from '../src/pool.js'

// ---- fonts made of boxes: a stem, a ring and a bar per font

function box(x1, y1, x2, y2, clockwise = true) {
  const corners = clockwise ? [[x1, y1], [x2, y1], [x2, y2], [x1, y2]] : [[x1, y1], [x1, y2], [x2, y2], [x2, y1]]
  return [
    { type: 'M', x: corners[0][0], y: corners[0][1] },
    ...corners.slice(1).map(([x, y]) => ({ type: 'L', x, y })),
    { type: 'Z' }
  ]
}

function fontOf(stem, width) {
  const glyphs = {
    l: { advance: stem + 160, commands: (x, y) => box(x + 80, y - 700, x + 80 + stem, y) },
    o: {
      advance: width + 120,
      commands: (x, y) => [
        ...box(x + 60, y - 500, x + 60 + width, y),
        ...box(x + 60 + stem, y - (500 - stem), x + 60 + width - stem, y - stem, false)
      ]
    },
    '-': { advance: width + 100, commands: (x, y) => box(x + 50, y - 300, x + 50 + width, y - (300 - stem)) },
    ' ': { advance: 250, commands: () => [] }
  }
  const indexOf = (char) => Object.keys(glyphs).indexOf(char) + 1
  return {
    unitsPerEm: 1000,
    ascender: 800,
    descender: -200,
    charToGlyph: (char) => ({
      index: indexOf(char),
      advanceWidth: glyphs[char]?.advance ?? 500,
      getPath: (x = 0, y = 0) => ({ commands: glyphs[char] ? glyphs[char].commands(x, y) : box(x + 50, y - 600, x + 400, y) })
    }),
    getKerningValue: () => 0
  }
}

const library = { thin: fontOf(60, 360), bold: fontOf(140, 480), slab: fontOf(110, 420) }

// The box of everything one master draws.
function mastersBox(glyph, which) {
  const found = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity }
  for (const contour of glyph.contours) {
    for (const piece of contour.masters[which]) {
      for (let k = 0; k < 8; k += 2) {
        found.x1 = Math.min(found.x1, piece[k])
        found.x2 = Math.max(found.x2, piece[k])
        found.y1 = Math.min(found.y1, piece[k + 1])
        found.y2 = Math.max(found.y2, piece[k + 1])
      }
    }
  }
  return Object.fromEntries(Object.entries(found).map(([name, value]) => [name, Math.round(value)]))
}

test('masters from a character of one font to another character of the other', () => {
  clearGlyphCache()
  // The thin font's bar becomes the bold font's stem.
  const cross = buildGlyphMasters(library.thin, library.bold, '-', {}, 'l')
  assert.ok(cross?.contours.length, 'a pair of different characters builds')
  assert.deepEqual(cross.advances, [360 + 100, 140 + 160])
  for (const contour of cross.contours) assert.equal(contour.masters[0].length, contour.masters[1].length)
  // Each end is its own font's own character.
  assert.deepEqual(mastersBox(cross, 0), { x1: 50, y1: -300, x2: 410, y2: -240 })
  assert.deepEqual(mastersBox(cross, 1), { x1: 80, y1: -700, x2: 220, y2: 0 })
  // The other way round is another build.
  const back = buildGlyphMasters(library.thin, library.bold, 'l', {}, '-')
  assert.deepEqual(mastersBox(back, 0), { x1: 80, y1: -700, x2: 140, y2: 0 })
  assert.deepEqual(mastersBox(back, 1), { x1: 50, y1: -300, x2: 530, y2: -160 })
})

test('a stem becomes a ring: both ends are their own characters', () => {
  clearGlyphCache()
  const ring = buildGlyphMasters(library.thin, library.bold, 'l', { pairDetails: true }, 'o')
  assert.ok(ring?.contours.length, 'a counter that has nothing to come from still builds')
  assert.deepEqual(ring.advances, [220, 600])
  assert.deepEqual(mastersBox(ring, 1), { x1: 60, y1: -500, x2: 540, y2: 0 })
  const stem = { contours: ring.contours.slice(0, ring.outers) }
  assert.deepEqual(mastersBox(stem, 0), { x1: 80, y1: -700, x2: 140, y2: 0 })
})

test('a character one side lacks, or a space on one side, has no masters', () => {
  clearGlyphCache()
  assert.equal(buildGlyphMasters(library.thin, library.bold, 'l', {}, '?'), null)
  assert.equal(buildGlyphMasters(library.thin, library.bold, 'l', {}, ' '), null)
  assert.deepEqual(buildGlyphMasters(library.thin, library.bold, ' ', {}, ' '), { advances: [250, 250], contours: [] })
})

test('the same character on both sides is the one-character build', () => {
  clearGlyphCache()
  const plain = buildGlyphMasters(library.thin, library.bold, 'o', { debug: true })
  assert.deepEqual(buildGlyphMasters(library.thin, library.bold, 'o', { debug: true }, 'o'), plain)
  const fonts = [library.thin, library.bold]
  assert.deepEqual(buildGlyph(fonts, ['o', 'o']), buildGlyph(fonts, 'o'))
  assert.deepEqual(buildGlyph(fonts, ['-', 'l']).advances, [460, 300])
  assert.throws(() => buildGlyph([library.thin, library.bold, library.slab], ['l', 'o']), /two fonts/)
})

test('the cache key has a character per side', () => {
  const keys = ['thin', 'bold']
  assert.equal(glyphKey(keys, ['o', 'o']), glyphKey(keys, 'o'))
  assert.notEqual(glyphKey(keys, ['l', 'o']), glyphKey(keys, 'l'))
  assert.notEqual(glyphKey(keys, ['l', 'o']), glyphKey(keys, ['o', 'l']))
  assert.notEqual(glyphKey(keys, ['l', 'o'], { debug: true }), glyphKey(keys, ['l', 'o']))
})

test('the pool builds and keeps a pair of characters like any glyph', async () => {
  const sent = []
  const pool = createEnginePool({
    size: 2,
    createWorker: () => {
      const host = createEngineHost()
      const worker = {
        onmessage: null,
        onerror: null,
        postMessage(data) {
          const { id, ...request } = structuredClone(data)
          sent.push(request)
          setImmediate(() => {
            let reply
            try {
              let result
              if (request.op === 'font' && typeof request.buffer === 'string') {
                host.fonts.set(request.key, library[request.buffer])
                result = fontMetrics(library[request.buffer])
              } else result = host.handle(request).result
              reply = { id, ok: true, result }
            } catch (error) {
              reply = { id, ok: false, error: String(error.message) }
            }
            worker.onmessage?.({ data: structuredClone(reply) })
          })
        },
        terminate() {}
      }
      return worker
    }
  })
  const keys = ['thin', 'bold']
  await Promise.all(keys.map((name) => pool.addFont(name, { buffer: name })))
  const builds = () => sent.filter((message) => message.op === 'glyph')
  assert.equal(pool.peek(keys, ['-', 'l']), undefined)
  const cross = await pool.glyph(keys, ['-', 'l'])
  assert.deepEqual(cross.advances, [460, 300])
  assert.deepEqual(mastersBox(cross, 1), { x1: 80, y1: -700, x2: 220, y2: 0 })
  assert.equal(pool.peek(keys, ['-', 'l']), cross)
  assert.equal(await pool.glyph(keys, ['-', 'l']), cross)
  assert.equal(builds().length, 1, 'built once')
  assert.deepEqual(builds()[0].char, ['-', 'l'])
  // The plain characters are other entries; a pair of the same one is the plain one.
  const plain = await pool.glyph(keys, 'l')
  assert.deepEqual(plain.advances, [220, 300])
  assert.equal(await pool.glyph(keys, ['l', 'l']), plain)
  assert.equal(builds().length, 2)
  assert.equal(builds()[1].char, 'l')
})
