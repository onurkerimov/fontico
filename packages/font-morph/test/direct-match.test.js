import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  blendGlyphMasters,
  buildGlyphMasters,
  buildGlyphMastersGrid,
  buildTextInterpolator,
  textPath
} from '../src/index.js'
import { compatibleGroups, compatibleMasters, matchCompatible, rawContours } from '../src/direct-match.js'

function fontFor(glyphs, unitsPerEm = 1000) {
  return {
    unitsPerEm,
    ascender: 800,
    descender: -200,
    charToGlyph: (char) => {
      const commands = glyphs[char]
      return {
        index: commands ? 1 : 0,
        advanceWidth: commands?.advance ?? 600,
        getPath: () => ({ commands: commands?.commands ?? [] })
      }
    },
    getKerningValue: () => 0
  }
}

// A contour of TrueType points: [x, y, onCurve]. `style` 'instance' draws it
// the way instanceFont does (start on the first point, implicit closing line);
// 'opentype' the way opentype.js does (start on the last on-curve point,
// explicit zero-length closing line). Both must be found compatible.
function contourCommands(points, style = 'instance') {
  let ring = points
  if (style === 'opentype') {
    const last = points.map((point) => point[2]).lastIndexOf(true)
    ring = [...points.slice(last), ...points.slice(0, last)]
  }
  const commands = [{ type: 'M', x: ring[0][0], y: ring[0][1] }]
  let control = null
  for (const [x, y, on] of [...ring.slice(1), ring[0]]) {
    if (!on) {
      control = [x, y]
      continue
    }
    commands.push(control ? { type: 'Q', x1: control[0], y1: control[1], x, y } : { type: 'L', x, y })
    control = null
  }
  // The line back to the start is left to the Z.
  if (style === 'instance' && commands[commands.length - 1].type === 'L') commands.pop()
  if (style === 'opentype') commands.push({ type: 'L', x: ring[0][0], y: ring[0][1] })
  commands.push({ type: 'Z' })
  return commands
}

// An "o": an outer ring of four quadratic arcs and a counter, drawn by the
// designer with the same points at two weights.
function ring(cx, cy, rx, ry, reverse = false) {
  const points = [
    [cx + rx, cy, true], [cx + rx, cy + ry, false], [cx, cy + ry, true], [cx - rx, cy + ry, false],
    [cx - rx, cy, true], [cx - rx, cy - ry, false], [cx, cy - ry, true], [cx + rx, cy - ry, false]
  ]
  return reverse ? [points[0], ...points.slice(1).reverse()] : points
}
const regular = { outer: ring(300, -250, 220, 260), inner: ring(300, -250, 150, 190, true) }
const bold = { outer: ring(310, -250, 250, 265), inner: ring(310, -250, 120, 175, true) }
const glyphOf = (weight, style) => ({ advance: 600, commands: [...contourCommands(weight.outer, style), ...contourCommands(weight.inner, style)] })

// The points of a contour as cubic pieces, start first.
function cubicPieces(points) {
  const pieces = []
  let index = 0
  while (index < points.length) {
    const start = points[index]
    const next = points[(index + 1) % points.length]
    if (next[2]) {
      pieces.push([start[0], start[1], start[0] + (next[0] - start[0]) / 3, start[1] + (next[1] - start[1]) / 3, start[0] + ((next[0] - start[0]) * 2) / 3, start[1] + ((next[1] - start[1]) * 2) / 3, next[0], next[1]])
      index += 1
    } else {
      const end = points[(index + 2) % points.length]
      pieces.push([start[0], start[1], start[0] + ((next[0] - start[0]) * 2) / 3, start[1] + ((next[1] - start[1]) * 2) / 3, end[0] + ((next[0] - end[0]) * 2) / 3, end[1] + ((next[1] - end[1]) * 2) / 3, end[0], end[1]])
      index += 2
    }
  }
  return pieces
}

const numbers = (d) => (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
const lerpPieces = (a, b, t) => a.map((piece, index) => piece.map((value, k) => value + (b[index][k] - value) * t))
const pathOf = (contours) => contours.map((pieces) => [`M${pieces[0][0]} ${pieces[0][1]}`, ...pieces.map((piece) => `C${piece.slice(2).join(' ')}`), 'Z'].join(' ')).join(' ')

test('opentype.js and instanceFont drawings of the same points are compatible', () => {
  const a = rawContours(textPath(fontFor({ o: glyphOf(regular, 'opentype') }), 'o', { scale: 1 }).glyphs[0].d)
  const b = rawContours(textPath(fontFor({ o: glyphOf(bold, 'instance') }), 'o', { scale: 1 }).glyphs[0].d)
  assert.equal(a.length, 2)
  assert.deepEqual(a.map((contour) => contour.kinds.join('')), ['QQQQ', 'QQQQ'])
  const match = matchCompatible(a, b)
  assert.ok(match)
  // opentype.js starts one point earlier: the matching start is found.
  assert.deepEqual(match.map((pair) => pair.to), [0, 1])
})

test('compatible glyphs are blended point for point: the plain linear interpolation of their points', () => {
  for (const styles of [['instance', 'instance'], ['opentype', 'instance']]) {
    const masters = buildGlyphMasters(fontFor({ o: glyphOf(regular, styles[0]) }), fontFor({ o: glyphOf(bold, styles[1]) }), 'o')
    assert.ok(masters)
    assert.equal(masters.contours.length, 2)
    // Drawn the opentype.js way, the first font's contours start one piece
    // earlier, and so do the masters.
    const start = (pieces) => (styles[0] === 'opentype' ? [pieces[pieces.length - 1], ...pieces.slice(0, -1)] : pieces)
    const from = [cubicPieces(regular.outer), cubicPieces(regular.inner)].map(start)
    const to = [cubicPieces(bold.outer), cubicPieces(bold.inner)].map(start)
    for (const t of [0, 0.3, 0.5, 1]) {
      const blended = numbers(blendGlyphMasters(masters, [t]).d)
      const expected = numbers(pathOf(from.map((pieces, index) => lerpPieces(pieces, to[index], t))))
      // Same contours, same start, same pieces (up to the 2 decimals of the path data).
      assert.equal(blended.length, expected.length)
      blended.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 0.02, `t=${t}: ${value} vs ${expected[index]}`))
    }
  }
})

test('the text morph of compatible glyphs is direct as well', () => {
  const from = textPath(fontFor({ o: glyphOf(regular, 'opentype') }), 'o')
  const to = textPath(fontFor({ o: glyphOf(bold, 'instance') }), 'o')
  const morph = buildTextInterpolator(from, to)
  // No part went through the skeleton mapping.
  assert.equal(morph.diagnostics.skeletonPartCount, 0)
  // Every contour drawn from the same start at both ends, nothing extra.
  const start = morph.interpolate(0).glyphs[0]
  assert.equal(start.fills.length, 2)
  assert.equal(start.holes.length, 0)
  const half = numbers(morph.interpolate(50).glyphs[0].fills[0])
  const a = numbers(morph.interpolate(0).glyphs[0].fills[0])
  const b = numbers(morph.interpolate(100).glyphs[0].fills[0])
  half.forEach((value, index) => assert.ok(Math.abs(value - (a[index] + b[index]) / 2) < 0.02))
  // With direct matching off the skeleton mapping runs.
  assert.equal(buildTextInterpolator(from, to, { direct: false }).diagnostics.skeletonPartCount, 2)
})

test('outlines that are not point-compatible are left to the skeleton matching', () => {
  const o = glyphOf(regular, 'instance')
  // Another kind of segment.
  const lines = { advance: 600, commands: contourCommands(regular.outer.map(([x, y]) => [x, y, true])) }
  // The same points the other way round.
  const reversed = { advance: 600, commands: [...contourCommands([regular.outer[0], ...regular.outer.slice(1).reverse()]), ...contourCommands([regular.inner[0], ...regular.inner.slice(1).reverse()])] }
  // A contour fewer.
  const solid = { advance: 600, commands: contourCommands(regular.outer) }
  const d = (glyph) => textPath(fontFor({ o: glyph }), 'o', { scale: 1 }).glyphs[0].d
  for (const other of [lines, reversed, solid]) assert.equal(compatibleMasters([d(o), d(other)]), null)
  assert.ok(compatibleMasters([d(o), d(glyphOf(bold, 'instance'))]))
  assert.equal(compatibleMasters([d(o), d(glyphOf(bold, 'instance'))], { direct: false }), null)
})

// Two fonts of one family (the same points) and two unrelated designs.
const lightL = [[100, -700, true], [180, -700, true], [180, -80, true], [240, -80, true], [240, 0, true], [100, 0, true]]
const boldL = [[90, -700, true], [230, -700, true], [230, -110, true], [300, -110, true], [300, 0, true], [90, 0, true]]
const otherL = [[120, -720, true], [200, -720, true], [200, 0, true], [120, 0, true]]
const slabL = [[60, -700, true], [220, -700, true], [220, -640, true], [180, -640, true], [180, -60, true], [230, -60, true], [230, 0, true], [60, 0, true], [60, -60, true], [110, -60, true], [110, -640, true], [60, -640, true]]
const lGlyph = (points) => ({ advance: 400, commands: contourCommands(points) })

test('a mixed grid takes its reference from the compatible fonts and pairs them point for point', () => {
  const fonts = [fontFor({ l: lGlyph(otherL) }), fontFor({ l: lGlyph(lightL) }), fontFor({ l: lGlyph(slabL) }), fontFor({ l: lGlyph(boldL) })]
  const d = (font) => textPath(font, 'l', { scale: 1 }).glyphs[0].d
  assert.deepEqual(compatibleGroups(fonts.map(d))[0], [1, 3])
  const masters = buildGlyphMastersGrid(fonts, 'l', { debug: true })
  assert.ok(masters)
  assert.ok([1, 3].includes(masters.debug.reference))
  const partner = masters.debug.reference === 1 ? 3 : 1
  assert.equal(masters.debug.pairings[partner].structure.direct, true)
  // Corners are the fonts themselves.
  assert.equal(masters.contours.length, 1)
  // Between the two compatible fonts every point moves in a straight line:
  // half way, the outline is the polygon of the mid points.
  const half = blendGlyphMasters(masters, { weights: [0, 0.5, 0, 0.5] }).d
  const values = numbers(half)
  const drawn = []
  for (let index = 0; index + 1 < values.length; index += 2) drawn.push([values[index], values[index + 1]])
  const expected = lightL.map(([x, y], index) => [(x + boldL[index][0]) / 2, (y + boldL[index][1]) / 2])
  for (const [x, y] of expected) {
    assert.ok(drawn.some(([u, v]) => Math.hypot(u - x, v - y) < 0.05), `mid point ${x},${y} is a node of the blend`)
  }
  // Every node of the blend lies on that polygon (extra cuts are on its edges).
  const onPolygon = ([x, y]) => expected.some((a, index) => {
    const b = expected[(index + 1) % expected.length]
    const cross = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])
    const along = (x - a[0]) * (b[0] - a[0]) + (y - a[1]) * (b[1] - a[1])
    const length = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2
    return Math.abs(cross) / Math.sqrt(length) < 0.05 && along >= -0.05 && along <= length + 0.05
  })
  drawn.forEach((point) => assert.ok(onPolygon(point), `${point} is on the mid polygon`))
})

test('a grid of compatible fonts is blended point for point throughout', () => {
  const lighter = lightL.map(([x, y, on]) => [x - 5, y, on])
  const bolder = boldL.map(([x, y, on]) => [x + 10, y - 5, on])
  const fonts = [lightL, boldL, lighter, bolder].map((points) => fontFor({ l: lGlyph(points) }))
  const masters = buildGlyphMastersGrid(fonts, 'l')
  assert.ok(masters)
  assert.equal(masters.contours.length, 1)
  // One piece per segment of the designer's contour, in every master.
  for (const pieces of masters.contours[0].masters) assert.equal(pieces.length, lightL.length)
})
