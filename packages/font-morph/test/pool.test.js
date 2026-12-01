import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  analysisCacheStats,
  buildGlyph,
  buildGlyphMasters,
  buildGlyphMastersGrid,
  clearGlyphCache,
  exportVariableFont,
  exportVariableFontGrid,
  fontMetrics,
  slantFont,
  textGlyphs,
  variableFontFromGlyphs
} from '../src/index.js'
import { blendGlyphMasters } from '../src/blend.js'
import { createEngineHost } from '../src/host.js'
import { CancelledError, createEnginePool, glyphKey, inlineWorker } from '../src/pool.js'

// ---- fonts made of boxes: a stem, a ring and a bar per font

function box(x1, y1, x2, y2, clockwise = true) {
  const corners = clockwise ? [[x1, y1], [x2, y1], [x2, y2], [x1, y2]] : [[x1, y1], [x1, y2], [x2, y2], [x2, y1]]
  return [
    { type: 'M', x: corners[0][0], y: corners[0][1] },
    ...corners.slice(1).map(([x, y]) => ({ type: 'L', x, y })),
    { type: 'Z' }
  ]
}

function fontOf(stem, width, unitsPerEm = 1000) {
  const k = unitsPerEm / 1000
  const glyphs = {
    l: { advance: (stem + 160) * k, commands: (x, y) => box(x + 80 * k, y - 700 * k, x + (80 + stem) * k, y) },
    o: {
      advance: (width + 120) * k,
      commands: (x, y) => [
        ...box(x + 60 * k, y - 500 * k, x + (60 + width) * k, y),
        ...box(x + (60 + stem) * k, y - (500 - stem) * k, x + (60 + width - stem) * k, y - stem * k, false)
      ]
    },
    '-': { advance: (width + 100) * k, commands: (x, y) => box(x + 50 * k, y - 300 * k, x + (50 + width) * k, y - (300 - stem) * k) },
    ' ': { advance: 250 * k, commands: () => [] }
  }
  const indexOf = (char) => Object.keys(glyphs).indexOf(char) + 1
  return {
    unitsPerEm,
    ascender: 800 * k,
    descender: -200 * k,
    charToGlyph: (char) => ({
      index: indexOf(char),
      advanceWidth: glyphs[char]?.advance ?? 500 * k,
      getPath: (x = 0, y = 0) => ({ commands: glyphs[char] ? glyphs[char].commands(x, y) : box(x + 50 * k, y - 600 * k, x + 400 * k, y) })
    }),
    getKerningValue: (left, right) => (left.index === indexOf('l') && right.index === indexOf('o') ? -20 * k : 0)
  }
}

const library = {
  thin: fontOf(60, 360),
  bold: fontOf(140, 480),
  wide: fontOf(90, 620, 2000),
  slab: fontOf(110, 420)
}

// A worker that runs a host of its own, with everything that crosses copied
// the way postMessage copies it. A "font file" here is the name of a font of
// the library; the file "broken" does not parse.
function fakeWorker(log = []) {
  const host = createEngineHost()
  const worker = {
    onmessage: null,
    onerror: null,
    terminated: false,
    log,
    postMessage(data) {
      const message = structuredClone(data)
      log.push(message)
      setImmediate(() => {
        if (worker.terminated || worker.stalls?.(message)) return
        const { id, ...request } = message
        let reply
        try {
          let result
          if (request.op === 'font' && typeof request.buffer === 'string') {
            if (!library[request.buffer]) throw new Error('Not a font')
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
    terminate() {
      worker.terminated = true
    }
  }
  return worker
}

function poolOf(size = 2, options = {}) {
  const logs = []
  const pool = createEnginePool({
    size,
    createWorker: () => {
      const log = []
      logs.push(log)
      return fakeWorker(log)
    },
    ...options
  })
  const sent = (op) => logs.flat().filter((message) => message.op === op)
  return { pool, logs, sent }
}

async function withFonts(pool, names) {
  await Promise.all(names.map((name) => pool.addFont(name, { buffer: name })))
}

const still = async (run) => {
  const now = Date.now
  Date.now = () => 1700000000000
  try {
    return await run()
  } finally {
    Date.now = now
  }
}

// ---- the engine's own caches

test('the test fonts build: a pair and a grid', () => {
  const pair = buildGlyphMasters(library.thin, library.bold, 'o')
  assert.ok(pair, 'pair')
  assert.equal(pair.contours.length, 2)
  const grid = buildGlyphMastersGrid([library.thin, library.bold, library.wide, library.slab], 'o')
  assert.ok(grid, 'grid')
  assert.equal(grid.contours[0].masters.length, 4)
})

// The box fonts are point-compatible (direct-match.js), which needs no
// analysis: the tests of the analysis cache and the overlays turn that off.
const analysed = { direct: false }

test('remembered glyphs and analyses give the same masters as a fresh engine', () => {
  const fonts = [library.thin, library.bold, library.wide, library.slab]
  clearGlyphCache({ limit: 0 })
  const fresh = [...'lo-'].map((char) => buildGlyph(fonts, char, analysed))
  const freshPair = [...'lo-'].map((char) => buildGlyph([fonts[0], fonts[1]], char, analysed))
  clearGlyphCache({ limit: 1200 })
  const first = [...'lo-'].map((char) => buildGlyph(fonts, char, analysed))
  const pair = [...'lo-'].map((char) => buildGlyph([fonts[0], fonts[1]], char, analysed))
  const again = [...'lo-'].map((char) => buildGlyph(fonts, char, analysed))
  assert.ok(analysisCacheStats.hits > 0, 'an analysis was reused')
  assert.deepEqual(first, fresh)
  assert.deepEqual(again, fresh)
  assert.deepEqual(pair, freshPair)
})

test('an analysis is reused, not redone, from the second pairing of a glyph on', () => {
  clearGlyphCache()
  const fonts = [library.thin, library.bold, library.wide, library.slab]
  buildGlyph(fonts, 'l', analysed)
  const afterGrid = { ...analysisCacheStats }
  // The reference is paired three times: analysed twice, copied once.
  assert.ok(afterGrid.hits >= 1)
  buildGlyph([fonts[0], fonts[3]], 'l', analysed)
  assert.equal(analysisCacheStats.misses - afterGrid.misses <= 1, true, 'at most the font that was only seen once is analysed again')
})

test('overlay data is plain, keeps shared corners shared and survives a copy', () => {
  const glyph = buildGlyph([library.thin, library.bold], 'o', { ...analysed, debug: true })
  const copy = structuredClone(glyph)
  assert.deepEqual(copy, glyph)
  const pairing = copy.debug.pairings[1]
  assert.ok(pairing.from.skeleton.branches.length > 0)
  const corners = new Set(pairing.from.contours.flatMap((contour) => contour.features))
  const listed = pairing.parts.filter(Boolean).flatMap((part) => [...part.unmatchedFrom, ...part.pairs.map((pair) => pair.from)])
  assert.ok(listed.length > 0)
  assert.ok(listed.every((corner) => corners.has(corner)), 'a paired corner is the corner of its contour')
  // The overlay data does not change the outlines.
  assert.deepEqual(buildGlyph([library.thin, library.bold], 'o', analysed).contours, glyph.contours)
  // Point-compatible glyphs have overlay data too, and it is plain as well.
  const direct = buildGlyph([library.thin, library.bold], 'o', { debug: true })
  assert.deepEqual(structuredClone(direct), direct)
  assert.ok(direct.debug.fonts.every((font) => font?.skeleton?.branches.length > 0))
})

test('a two-font glyph says which contours are filled and which joints are smooth', () => {
  const glyph = buildGlyph([library.thin, library.bold], 'o', analysed)
  assert.equal(glyph.outers, 1)
  assert.equal(glyph.contours.length, 2)
  for (const contour of glyph.contours) {
    if (contour.smooth) assert.equal(contour.smooth.length, contour.masters[0].length)
  }
  // Blended point for point, the raw contours are all filled: the counter
  // runs the other way round, and the non-zero rule leaves it open.
  const direct = buildGlyph([library.thin, library.bold], 'o')
  assert.equal(direct.outers, 2)
  assert.equal(direct.contours.length, 2)
})

test('textGlyphs gives every glyph in its own coordinates, with the line metrics', () => {
  const glyphs = textGlyphs(library.wide, 'lo x')
  assert.deepEqual(glyphs.map((glyph) => glyph.char), ['l', 'o', ' ', 'x'])
  // 2000 units per em are brought to 1000.
  assert.equal(glyphs[0].advance, 250)
  assert.equal(glyphs[1].kerning, -20)
  assert.equal(glyphs[0].d, 'M80 -700 L170 -700 L170 0 L80 0 Z')
  assert.deepEqual(glyphs[0].bounds, { x1: 80, y1: -700, x2: 170, y2: 0 })
  assert.equal(glyphs[2].d, '')
  assert.equal(glyphs[2].bounds, null)
  assert.equal(glyphs[3].missing, true)
  assert.equal(glyphs[0].missing, false)
})

test('variableFontFromGlyphs writes the file the exports write', async () => {
  await still(() => {
    const fonts = [library.thin, library.bold, library.wide, library.slab]
    const direct = exportVariableFontGrid(fonts, { characters: 'lo- ', familyName: 'Test' })
    const entries = [...'lo- '].map((char) => ({ char, glyph: buildGlyph(fonts, char) }))
    const assembled = variableFontFromGlyphs(fonts.map(fontMetrics), structuredClone(entries), { familyName: 'Test' })
    assert.deepEqual(assembled.bytes, direct.bytes)
    assert.deepEqual(assembled.skipped, direct.skipped)

    const pairDirect = exportVariableFont(fonts[0], fonts[1], { characters: 'lo-x' })
    const pairEntries = [...'lo-x'].map((char) => ({ char, glyph: buildGlyph([fonts[0], fonts[1]], char) }))
    const pairAssembled = variableFontFromGlyphs([fonts[0], fonts[1]].map(fontMetrics), pairEntries)
    assert.deepEqual(pairAssembled.bytes, pairDirect.bytes)
    assert.deepEqual(pairDirect.skipped, ['x'])
    assert.deepEqual(pairAssembled.skipped, ['x'])
  })
})

// ---- the host

test('a host answers font, text, glyph and assemble requests', async () => {
  await still(() => {
    const host = createEngineHost()
    host.fonts.set('thin', library.thin)
    host.fonts.set('bold', library.bold)
    assert.deepEqual(host.handle({ op: 'text', key: 'thin', text: 'lo' }).result, textGlyphs(library.thin, 'lo'))
    const glyph = host.handle({ op: 'glyph', keys: ['thin', 'bold'], char: 'o', options: {} }).result
    assert.deepEqual(glyph, buildGlyph([library.thin, library.bold], 'o'))
    host.handle({ op: 'assemble', job: 'j', entries: [{ char: 'o', glyph }] })
    host.handle({ op: 'assemble', job: 'j', entries: [{ char: 'l', glyph: host.handle({ op: 'glyph', keys: ['thin', 'bold'], char: 'l' }).result }] })
    const { result, transfer } = host.handle({ op: 'assemble', job: 'j', finish: { metrics: [fontMetrics(library.thin), fontMetrics(library.bold)], options: {} } })
    assert.deepEqual(result.bytes, exportVariableFont(library.thin, library.bold, { characters: 'ol' }).bytes)
    assert.equal(transfer[0], result.bytes.buffer)
    assert.throws(() => host.handle({ op: 'glyph', keys: ['thin', 'gone'], char: 'o' }), /not loaded/)
    assert.throws(() => host.handle({ op: 'font', key: 'bad', buffer: new ArrayBuffer(16) }))
    assert.throws(() => host.handle({ op: 'nothing' }), /Unknown request/)
  })
})

// ---- the pool

test('the pool builds glyphs in its workers and remembers them', async () => {
  const { pool, sent } = poolOf(2)
  await withFonts(pool, ['thin', 'bold'])
  const keys = ['thin', 'bold']
  assert.equal(pool.peek(keys, 'o'), undefined)
  const [o, l, again] = await Promise.all([pool.glyph(keys, 'o'), pool.glyph(keys, 'l'), pool.glyph(keys, 'o')])
  assert.deepEqual(o, buildGlyph([library.thin, library.bold], 'o'))
  assert.deepEqual(l, buildGlyph([library.thin, library.bold], 'l'))
  assert.equal(again, o, 'a request for a glyph that is being built joins it')
  assert.equal(sent('glyph').length, 2)
  assert.equal(pool.peek(keys, 'o'), o)
  assert.equal(await pool.glyph(keys, 'o'), o)
  assert.equal(sent('glyph').length, 2, 'a built glyph is not built again')
  // Other fonts, or other alignment options, are other glyphs.
  await pool.glyph(keys, 'o', { align: { xOffset: true, method: 'closest' } })
  await pool.glyph(['bold', 'thin'], 'o')
  assert.equal(sent('glyph').length, 4)
  // The alignment method alone changes nothing while nothing is fitted.
  assert.equal(glyphKey(keys, 'o', { align: { method: 'landmarks' } }), glyphKey(keys, 'o', {}))
  assert.notEqual(glyphKey(keys, 'o', { align: { xScale: true, method: 'landmarks' } }), glyphKey(keys, 'o', { align: { xScale: true } }))
  pool.dispose()
})

test('a build with the overlay data answers a request without it, not the other way round', async () => {
  const { pool, sent } = poolOf(1)
  await withFonts(pool, ['thin', 'bold'])
  const keys = ['thin', 'bold']
  const plain = await pool.glyph(keys, 'l')
  assert.equal(plain.debug, undefined)
  assert.equal(pool.peek(keys, 'l', { debug: true }), undefined)
  const rich = await pool.glyph(keys, 'o', { debug: true })
  assert.ok(rich.debug.pairings[1])
  assert.equal(pool.peek(keys, 'o'), rich)
  assert.equal(await pool.glyph(keys, 'o'), rich)
  assert.equal(sent('glyph').length, 2)
  pool.dispose()
})

test('every worker is given the fonts it needs, once', async () => {
  const { pool, logs, sent } = poolOf(3)
  await withFonts(pool, ['thin', 'bold', 'wide'])
  const keys = ['thin', 'bold', 'wide']
  await Promise.all([...'lo-'].map((char) => pool.glyph(keys, char)))
  await Promise.all([...'lo-'].map((char) => pool.glyph(keys, char, { align: { yScale: true } })))
  assert.equal(logs.length, 3, 'three workers were started')
  for (const log of logs) {
    const fonts = log.filter((message) => message.op === 'font').map((message) => message.key)
    assert.equal(new Set(fonts).size, fonts.length, 'no font is sent to a worker twice')
    for (const message of log.filter((entry) => entry.op === 'glyph')) {
      assert.ok(message.keys.every((key) => fonts.includes(key)))
    }
  }
  assert.equal(sent('glyph').length, 6)
  pool.dispose()
})

test('warmed workers get a font as soon as it is added', async () => {
  const { pool, logs } = poolOf(3)
  pool.warm()
  assert.equal(pool.stats().workers, 3)
  await withFonts(pool, ['thin'])
  assert.equal(logs.length, 3)
  assert.ok(logs.every((log) => log.filter((message) => message.op === 'font' && message.key === 'thin').length === 1))
  pool.warm()
  assert.equal(pool.stats().workers, 3, 'never more than the size of the pool')
  pool.dispose()
})

test('the deep matcher is its own glyph, built with its own option', async () => {
  const { pool, sent } = poolOf(1)
  await withFonts(pool, ['thin', 'bold'])
  const keys = ['thin', 'bold']
  assert.notEqual(glyphKey(keys, 'o', { matcher: 'deep' }), glyphKey(keys, 'o', {}))
  assert.equal(glyphKey(keys, 'o', { matcher: 'default' }), glyphKey(keys, 'o', {}))
  const plain = await pool.glyph(keys, 'o')
  const deep = await pool.glyph(keys, 'o', { matcher: 'deep' })
  assert.equal(sent('glyph').length, 2)
  assert.equal(sent('glyph')[0].options.matcher, undefined)
  assert.equal(sent('glyph')[1].options.matcher, 'deep')
  assert.deepEqual(deep, buildGlyph([library.thin, library.bold], 'o', { matcher: 'deep' }))
  assert.deepEqual(plain, buildGlyph([library.thin, library.bold], 'o'))
  assert.equal(pool.peek(keys, 'o', { matcher: 'deep' }), deep)
  pool.dispose()
})

test('a slanted font is made in the worker from its file, and is another font', async () => {
  const { pool, sent } = poolOf(1)
  await withFonts(pool, ['thin', 'bold'])
  await pool.addFont('thin#slant', { base: 'thin', location: null, slant: 12 })
  assert.equal(sent('font').find((message) => message.key === 'thin#slant').slant, 12)
  const slanted = await pool.glyph(['thin', 'thin#slant'], 'l')
  assert.deepEqual(slanted, buildGlyph([library.thin, slantFont(library.thin, 12)], 'l'))
  const upright = await pool.glyph(['thin', 'bold'], 'l')
  assert.notDeepEqual(slanted.contours, upright.contours)
  // The same key with another slant replaces the font.
  await pool.addFont('thin#slant', { base: 'thin', location: null, slant: 20 })
  assert.equal(sent('font').filter((message) => message.key === 'thin#slant').length, 2)
  pool.dispose()
})

test('eight fonts: the glyphs of a cube and its three-axis font go through the pool', async () => {
  await still(async () => {
    const { pool } = poolOf(3)
    await withFonts(pool, ['thin', 'bold', 'wide', 'slab'])
    const specs = [['thin', 0], ['bold', 0], ['wide', 0], ['slab', 0], ['thin', 12], ['bold', 12], ['wide', 12], ['slab', 12]]
    const keys = await Promise.all(specs.map(async ([name, slant]) => {
      if (!slant) return name
      await pool.addFont(`${name}#o`, { base: name, slant })
      return `${name}#o`
    }))
    const fonts = specs.map(([name, slant]) => (slant ? slantFont(library[name], slant) : library[name]))
    const glyph = await pool.glyph(keys, 'o')
    assert.equal(glyph.contours[0].masters.length, 8)
    assert.deepEqual(glyph, buildGlyph(fonts, 'o'))
    const axes = [{ tag: 'MRPH', name: 'Morph' }, { tag: 'wght', name: 'Weight', from: 400, to: 700 }, { tag: 'slnt', name: 'Slant', from: 0, to: -12 }]
    const result = await pool.exportFont({ keys, characters: 'lo-', font: { familyName: 'Cube', axes } }).promise
    assert.deepEqual(new Uint8Array(result.bytes), exportVariableFontGrid(fonts, { characters: 'lo-', familyName: 'Cube', axes }).bytes)
    pool.dispose()
  })
})

test('a font pinned on an axis is made in the worker from its base font', async () => {
  const { pool, sent } = poolOf(1)
  await withFonts(pool, ['thin', 'bold'])
  // The test fonts cannot be varied: the pinned font is the base font itself.
  const metrics = await pool.addFont('thin@wght700', { base: 'thin', location: { wght: 700 } })
  assert.equal(metrics.unitsPerEm, 1000)
  const glyph = await pool.glyph(['thin@wght700', 'bold'], 'l')
  assert.deepEqual(glyph, buildGlyph([library.thin, library.bold], 'l'))
  assert.deepEqual(sent('font').find((message) => message.key === 'thin@wght700').location, { wght: 700 })
  pool.dispose()
})

test('a font that does not parse fails alone', async () => {
  const { pool } = poolOf(2)
  const results = await Promise.allSettled([
    pool.addFont('thin', { buffer: 'thin' }),
    pool.addFont('nope', { buffer: 'broken' }),
    pool.addFont('bold', { buffer: 'bold' })
  ])
  assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'rejected', 'fulfilled'])
  assert.equal(pool.hasFont('nope'), false)
  assert.equal(pool.hasFont('thin'), true)
  assert.ok(await pool.glyph(['thin', 'bold'], 'o'))
  assert.deepEqual(await pool.text('bold', 'lo'), textGlyphs(library.bold, 'lo'))
  await assert.rejects(pool.glyph(['thin', 'nope'], 'o'), /not loaded/)
  // It can be asked for again (a retry), and work this time.
  await pool.addFont('nope', { buffer: 'slab' })
  assert.ok(await pool.glyph(['thin', 'nope'], 'o'))
  pool.dispose()
})

test('queued work nobody waits for is dropped; what was started finishes', async () => {
  const { pool, sent } = poolOf(1)
  await withFonts(pool, ['thin', 'bold'])
  const keys = ['thin', 'bold']
  const first = pool.glyph(keys, 'l')
  // Let the worker take the first glyph, then queue two more.
  await new Promise((resolve) => setTimeout(resolve, 0))
  const second = pool.glyph(keys, 'o')
  const third = pool.glyph(keys, '-')
  // The text changed: only "-" is still wanted.
  pool.keep('preview', [glyphKey(keys, '-')])
  await assert.rejects(second, (error) => error instanceof CancelledError && error.cancelled)
  assert.ok(await first, 'the glyph that was being built is finished and kept')
  assert.ok(await third)
  assert.deepEqual(sent('glyph').map((message) => message.char), ['l', '-'])
  assert.equal(pool.peek(keys, 'o'), undefined)
  assert.equal(pool.stats().cancelled, 1)
  // A dropped glyph can be asked for again.
  assert.ok(await pool.glyph(keys, 'o'))
  pool.dispose()
})

test('work that another owner still wants is not dropped', async () => {
  const { pool } = poolOf(1)
  await withFonts(pool, ['thin', 'bold'])
  const keys = ['thin', 'bold']
  pool.glyph(keys, 'l')
  await new Promise((resolve) => setTimeout(resolve, 0))
  const preview = pool.glyph(keys, 'o')
  const exported = pool.glyph(keys, 'o', {}, { owner: 'export', priority: 2 })
  pool.keep('preview', [])
  assert.ok(await exported)
  assert.equal(await preview, await exported)
  pool.dispose()
})

test('text requests go before glyphs, preview glyphs before export glyphs', async () => {
  const { pool, logs } = poolOf(1)
  await withFonts(pool, ['thin', 'bold'])
  const keys = ['thin', 'bold']
  const all = [
    pool.glyph(keys, 'l', {}, { owner: 'export', priority: 2 }),
    pool.glyph(keys, 'o', {}, { owner: 'export', priority: 2 }),
    pool.glyph(keys, '-'),
    pool.text('thin', 'lo')
  ]
  await Promise.all(all)
  const order = logs[0].filter((message) => message.op === 'glyph' || message.op === 'text').map((message) => message.char ?? 'text')
  assert.deepEqual(order, ['text', '-', 'l', 'o'])
  pool.dispose()
})

test('the export takes built glyphs as they are and writes the same file as the engine', async () => {
  await still(async () => {
    const { pool, sent } = poolOf(3)
    const names = ['thin', 'bold', 'wide', 'slab']
    await withFonts(pool, names)
    await pool.glyph(names, 'o')
    await pool.glyph(names, 'l', { debug: true })
    const progress = []
    const { promise } = pool.exportFont({
      keys: names,
      characters: 'lo- x',
      font: { familyName: 'Test' },
      onProgress: (done, total) => progress.push([done, total])
    })
    const result = await promise
    const direct = exportVariableFontGrid(names.map((name) => library[name]), { characters: 'lo- x', familyName: 'Test' })
    assert.deepEqual(new Uint8Array(result.bytes), direct.bytes)
    assert.equal(result.glyphCount, direct.glyphCount)
    assert.deepEqual(result.skipped, ['x'])
    assert.deepEqual(progress[0], [0, 5])
    assert.deepEqual(progress.at(-1), [5, 5])
    assert.equal(sent('glyph').length, 5, 'o and l were built once, for the preview')
    assert.ok(sent('assemble').length >= 2)
    assert.ok(sent('assemble').every((message) => !message.entries || message.entries.every((entry) => !entry.glyph?.debug)), 'overlay data stays out of the file')

    // Two fonts, and again: everything is there already.
    await withFonts(pool, ['thin', 'bold'])
    const pair = await pool.exportFont({ keys: ['thin', 'bold'], characters: 'lo' }).promise
    assert.deepEqual(new Uint8Array(pair.bytes), exportVariableFont(library.thin, library.bold, { characters: 'lo' }).bytes)
    const built = sent('glyph').length
    await pool.exportFont({ keys: ['thin', 'bold'], characters: 'lo' }).promise
    assert.equal(sent('glyph').length, built)
    pool.dispose()
  })
})

test('a cancelled export drops its queued glyphs', async () => {
  const workers = []
  const { pool } = poolOf(1, {
    createWorker: () => {
      const worker = fakeWorker()
      workers.push(worker)
      return worker
    }
  })
  const sent = (op) => workers.flatMap((worker) => worker.log).filter((message) => message.op === op)
  await withFonts(pool, ['thin', 'bold'])
  // The worker holds on to the first glyph (building glyphs can be faster
  // than a timer tick), so the rest are still queued when the export is
  // cancelled.
  workers[0].stalls = (message) => message.op === 'glyph'
  const task = pool.exportFont({ keys: ['thin', 'bold'], characters: 'lo-' })
  await new Promise((resolve) => setTimeout(resolve, 0))
  task.cancel()
  await assert.rejects(task.promise, (error) => error.cancelled === true)
  assert.ok(sent('glyph').length >= 1 && sent('glyph').length < 3)
  assert.equal(sent('assemble').length, 0)
  pool.dispose()
})

test('a worker that breaks hands its glyph to another worker', async () => {
  const workers = []
  const pool = createEnginePool({
    size: 1,
    createWorker: () => {
      const worker = fakeWorker()
      workers.push(worker)
      return worker
    }
  })
  await withFonts(pool, ['thin', 'bold'])
  // The first worker takes the glyph and never answers; then it breaks.
  workers[0].stalls = (message) => message.op === 'glyph'
  const glyph = pool.glyph(['thin', 'bold'], 'o')
  await new Promise((resolve) => setTimeout(resolve, 5))
  workers[0].onerror({ message: 'boom' })
  assert.deepEqual(await glyph, buildGlyph([library.thin, library.bold], 'o'))
  assert.equal(workers.length, 2)
  assert.ok(workers[1].log.some((message) => message.op === 'font'), 'the new worker was given the fonts')
  assert.equal(pool.stats().requeued, 1)
  pool.dispose()
})

test('when workers cannot be made, the fallback worker is used', async () => {
  const pool = createEnginePool({
    size: 2,
    createWorker: () => {
      throw new Error('no workers here')
    },
    createFallbackWorker: () => {
      const worker = inlineWorker(() => import('../src/host.js'), (run) => setImmediate(run))
      // The inline host parses real files; give it the test fonts instead.
      const post = worker.postMessage
      worker.postMessage = (data) => post(data.op === 'font' ? { id: data.id, op: 'test-font', key: data.key, name: data.buffer } : data)
      return worker
    }
  })
  // The request reached the inline host (which knows no test fonts and says so).
  await assert.rejects(pool.addFont('thin', { buffer: 'thin' }), /Unknown request/)
  assert.equal(pool.stats().fallback, true)
  pool.dispose()
})

test('a closed pool rejects what was waiting', async () => {
  const { pool } = poolOf(1)
  await withFonts(pool, ['thin', 'bold'])
  const glyph = pool.glyph(['thin', 'bold'], 'o')
  pool.dispose()
  await assert.rejects(glyph, (error) => error.cancelled === true)
  await assert.rejects(pool.glyph(['thin', 'bold'], 'l'), (error) => error.cancelled === true)
})

test('blending built glyphs needs nothing but the masters', async () => {
  const { pool } = poolOf(1)
  await withFonts(pool, ['thin', 'bold'])
  const glyph = await pool.glyph(['thin', 'bold'], 'l')
  const direct = buildGlyph([library.thin, library.bold], 'l')
  for (const amount of [0, 0.3, 1]) assert.deepEqual(blendGlyphMasters(glyph, [amount]), blendGlyphMasters(direct, [amount]))
  assert.ok(blendGlyphMasters(glyph, [0]).d.startsWith('M80 -700 C'))
  assert.equal(blendGlyphMasters(glyph, [0.5]).advance, 260)
  pool.dispose()
})
