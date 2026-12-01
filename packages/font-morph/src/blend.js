// Drawing what the engine built: blending compatible masters at a point of the
// design space, and turning a blended frame into SVG. Nothing here needs the
// font parser or the outline analysis, so a page can blend masters that were
// built somewhere else (a worker) without loading the rest of the engine.

import { curvesToPath } from './skeleton-corners.js'

export const canvasSize = 1000

export function morphFrameHasPaths(frame) {
  return !!frame?.glyphs.some((glyph) => glyph.fills.length)
}

export function morphFramePaths(frame) {
  return frame.glyphs.map((glyph, index) => ({
    id: index,
    fillPath: glyph.fills.join(' '),
    holePath: glyph.holes.join(' '),
    islandPath: (glyph.islands ?? []).join(' '),
    hasHoles: Boolean(glyph.holes.length)
  })).filter((glyph) => glyph.fillPath)
}

export function morphFrameToSvg(frame, {
  fill = '#15171c',
  background = 'transparent',
  title = 'Fontico composition'
} = {}) {
  const paths = morphFramePaths(frame).map((glyph) => {
    if (!glyph.hasHoles) {
      return `<path d="${glyph.fillPath}" fill="${fill}" fill-rule="nonzero" clip-rule="nonzero"/>`
    }

    const maskId = `fontico-export-hole-mask-${glyph.id}`

    return [
      `<defs><mask id="${maskId}" maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse" x="0" y="0" width="${canvasSize}" height="${canvasSize}">`,
      `<rect x="0" y="0" width="${canvasSize}" height="${canvasSize}" fill="black"/>`,
      `<path d="${glyph.fillPath}" fill="white" fill-rule="nonzero" clip-rule="nonzero"/>`,
      `<path d="${glyph.holePath}" fill="black" fill-rule="nonzero" clip-rule="nonzero"/>`,
      glyph.islandPath ? `<path d="${glyph.islandPath}" fill="white" fill-rule="nonzero" clip-rule="nonzero"/>` : '',
      `</mask></defs>`,
      `<path d="${glyph.fillPath}" fill="${fill}" fill-rule="nonzero" clip-rule="nonzero" mask="url(#${maskId})"/>`
    ].join('')
  }).join('')

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvasSize} ${canvasSize}" role="img">`,
    `<title>${title}</title>`,
    background === 'transparent' ? '' : `<rect width="${canvasSize}" height="${canvasSize}" fill="${background}"/>`,
    paths,
    '</svg>'
  ].join('')
}

// Blend of the masters at a point of the design space. `location` is either
// an array, location[i] in 0..1 per axis, for the multilinear blend of corner
// masters (master index = bit mask of the axes at 1), or { weights } with one
// weight per master (summing to 1), e.g. barycentric weights of three masters
// at the vertices of a triangle (see triangleWeights).
// Returns { advance, d } with the outline as path data (y down).
export function blendGlyphMasters(glyph, location) {
  const weights = masterWeights(location, glyph.advances.length)
  const blend = (values) => values.reduce((sum, value, index) => sum + value * weights[index], 0)
  const d = glyph.contours.map((contour) => curvesToPath(contour.masters[0].map((piece, index) => (
    piece.map((_, k) => blend(contour.masters.map((pieces) => pieces[index][k])))
  )))).join(' ')
  return { advance: blend(glyph.advances), d }
}

function masterWeights(location, count) {
  if (location && !Array.isArray(location) && Array.isArray(location.weights)) {
    if (location.weights.length !== count) throw new Error(`blendGlyphMasters: ${location.weights.length} weights for ${count} masters`)
    return location.weights
  }
  return Array.from({ length: count }, (_, mask) => location.reduce(
    (weight, value, axis) => weight * (mask & (1 << axis) ? value : 1 - value), 1
  ))
}

// Barycentric weights of three masters for the point (x, y) of the triangle
// A = (0, 0), B = (1, 0), C = (0, 1): the blend A + x(B - A) + y(C - A),
// which is also what a three-font variable font (axis 1 = x, axis 2 = y)
// draws. The point is clamped into the triangle.
export function triangleWeights(x, y) {
  let u = Math.max(0, Number(x) || 0)
  let v = Math.max(0, Number(y) || 0)
  if (u + v > 1) {
    const sum = u + v
    u /= sum
    v /= sum
  }
  return [1 - u - v, u, v]
}

// The text at one point of the design space: outlines (y down, baseline at 0,
// 1000 units per em) with their x positions, and the total width. `index` is
// the glyph's place in the text.
export function blendTextMasters(glyphs, location) {
  let cursor = 0
  const placed = []
  for (const [index, glyph] of glyphs.entries()) {
    if (!glyph) {
      cursor += 300
      continue
    }
    const blended = blendGlyphMasters(glyph, location)
    if (blended.d) placed.push({ d: blended.d, x: cursor, index })
    cursor += blended.advance
  }
  return { glyphs: placed, width: cursor }
}
