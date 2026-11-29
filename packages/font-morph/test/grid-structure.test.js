import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blendGlyphMasters, buildGlyphMastersGrid, exportVariableFontGrid } from '../src/index.js'

function fontFor(glyphs, unitsPerEm = 1000) {
  return {
    unitsPerEm,
    ascender: 800,
    descender: -200,
    charToGlyph: (char) => {
      const commands = glyphs[char]
      return {
        index: commands ? 1 : 0,
        advanceWidth: commands?.advance ?? 500,
        getPath: () => ({ commands: commands?.commands ?? [] })
      }
    },
    getKerningValue: () => 0
  }
}

// Closed polygons; a later one inside an earlier one is drawn the other way
// round by the caller to make a counter.
function shape(advance, ...rings) {
  return {
    advance,
    commands: rings.flatMap((ring) => [...ring.map(([x, y], index) => ({ type: index ? 'L' : 'M', x, y })), { type: 'Z' }])
  }
}

const box = (x1, y1, x2, y2) => [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]
const counter = (x1, y1, x2, y2) => box(x1, y1, x2, y2).reverse()

// Ink area of blended path data (non-zero winding, contours do not overlap):
// the sum of the signed areas, sampled along every cubic.
function inkArea(d) {
  let total = 0
  for (const contour of d.split('Z').filter((part) => part.trim())) {
    const values = contour.match(/-?\d+(?:\.\d+)?/g).map(Number)
    const points = [[values[0], values[1]]]
    for (let index = 2; index + 5 < values.length; index += 6) {
      const [x0, y0] = points[points.length - 1]
      const [x1, y1, x2, y2, x3, y3] = values.slice(index, index + 6)
      for (let step = 1; step <= 8; step += 1) {
        const t = step / 8
        const u = 1 - t
        points.push([
          u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
          u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3
        ])
      }
    }
    let area = 0
    points.forEach((point, index) => {
      const next = points[(index + 1) % points.length]
      area += point[0] * next[1] - next[0] * point[1]
    })
    total += area / 2
  }
  return Math.abs(total)
}

function assertSharedStructure(grid, fonts, char, areas) {
  assert.ok(grid, `${char}: the fonts share one structure`)
  for (const contour of grid.contours) {
    assert.equal(contour.masters.length, fonts.length)
    const counts = contour.masters.map((pieces) => pieces.length)
    assert.equal(new Set(counts).size, 1, `${char}: piece counts ${counts}`)
    for (const pieces of contour.masters) {
      pieces.forEach((piece, index) => {
        assert.ok(piece.every(Number.isFinite))
        const previous = pieces[(index - 1 + pieces.length) % pieces.length]
        assert.ok(Math.hypot(piece[0] - previous[6], piece[1] - previous[7]) < 0.5, `${char}: every master is a closed outline`)
      })
    }
  }
  // Every corner of the design space draws that font.
  const corners = [[0, 0], [1, 0], [0, 1], [1, 1]]
  corners.forEach((location, index) => {
    const area = inkArea(blendGlyphMasters(grid, location).d)
    assert.ok(Math.abs(area - areas[index]) < areas[index] * 0.02, `${char} corner ${location}: area ${area} vs ${areas[index]}`)
  })
}

test('a loop only one pairing opens is cut in every master', () => {
  // A ring, a ring, a "C" (the ring with its right side missing), a ring.
  const ring = (grow) => shape(600, box(100 - grow, -700 - grow, 500 + grow, 0 + grow), counter(200, -600, 400, -100))
  const open = shape(600, [[100, -700], [500, -700], [500, -600], [200, -600], [200, -100], [500, -100], [500, 0], [100, 0]])
  const fonts = [fontFor({ o: ring(0) }), fontFor({ o: ring(20) }), fontFor({ o: open }), fontFor({ o: ring(40) })]
  const ringArea = (grow) => (400 + 2 * grow) * (700 + 2 * grow) - 200 * 500
  const areas = [ringArea(0), ringArea(20), 400 * 700 - 300 * 500, ringArea(40)]
  const grid = buildGlyphMastersGrid(fonts, 'o')
  assertSharedStructure(grid, fonts, 'o', areas)
  assert.equal(grid.contours.length, 1, 'outer contour and counter are one outline, joined by the seam')
  // The walk merge gives the same answer whichever way the glyph is handled.
  assertSharedStructure(buildGlyphMastersGrid(fonts, 'o', { gridMerge: 'walk' }), fonts, 'o', areas)
  // Half way between two rings is a ring: the counter keeps its size although
  // the outline is cut there for the third font.
  const half = inkArea(blendGlyphMasters(grid, [1, 0]).d) / 2 + inkArea(blendGlyphMasters(grid, [0, 0]).d) / 2
  assert.ok(Math.abs(inkArea(blendGlyphMasters(grid, [0.5, 0]).d) - half) < half * 0.03)
})

test('a contour only some fonts have is a point in the others', () => {
  const one = shape(500, box(100, -700, 400, 0))
  const two = (lift) => shape(500, box(100, -500, 400, 0), box(150, -700 - lift, 350, -600 - lift))
  const holed = shape(500, box(100, -700, 400, 0), counter(200, -500, 300, -200))
  const fonts = [fontFor({ i: one }), fontFor({ i: two(0) }), fontFor({ i: holed }), fontFor({ i: two(60) })]
  const areas = [300 * 700, 300 * 500 + 200 * 100, 300 * 700 - 100 * 300, 300 * 500 + 200 * 100]
  const grid = buildGlyphMastersGrid(fonts, 'i')
  assertSharedStructure(grid, fonts, 'i', areas)
  // The dot the second and fourth font share is one contour: between those
  // two fonts it keeps its size instead of shrinking away and growing back.
  const between = inkArea(blendGlyphMasters({ ...grid, advances: grid.advances }, [1, 0.5]).d)
  assert.ok(Math.abs(between - areas[1]) < areas[1] * 0.03, `area between the two dotted fonts: ${between}`)
  const exported = exportVariableFontGrid(fonts, { characters: 'i' })
  assert.deepEqual(exported.flat, [])
})

test('the stand-in of a contour a font lacks sits where that font draws the glyph', () => {
  // The second font has a dot; the third draws the same stem 300 units to the
  // right. Its stand-in point for the dot must move with its stem, or a blend
  // grows the dot (or a counter) away from the strokes.
  const stem = (x) => shape(800, box(x, -500, x + 200, 0))
  const dotted = shape(800, box(100, -500, 300, 0), box(150, -700, 250, -600))
  const fonts = [fontFor({ i: stem(100) }), fontFor({ i: dotted }), fontFor({ i: stem(400) }), fontFor({ i: stem(100) })]
  const grid = buildGlyphMastersGrid(fonts, 'i')
  assert.ok(grid)
  const dot = grid.contours.find((contour) => contour.masters[0].every((piece) => piece[0] === piece[6] && piece[1] === piece[7]))
  assert.ok(dot, 'the dot is a contour of its own')
  const at = (master) => ({ x: dot.masters[master][0][0], y: dot.masters[master][0][1] })
  assert.ok(Math.abs(at(2).x - at(0).x - 300) < 20, `stand-in in the shifted font: ${at(2).x} vs ${at(0).x}`)
  assert.ok(Math.abs(at(3).x - at(0).x) < 20)
})
