// Writes a TrueType variable font (glyf + gvar) from compatible masters.
//
// Masters sit at the corners of a design space with K axes (2^K masters,
// master index = bit mask of the axes that are at their maximum). Every glyph
// must have the same contours and the same cubic pieces in every master; the
// cubics are converted to quadratics with the same number of segments in all
// masters, the first master becomes the default outline and the others are
// stored as gvar deltas, so any point of the design space is the multilinear
// blend of the masters.
//
// Pure JS, no dependencies: runs in the browser.

class Writer {
  constructor() {
    this.bytes = []
  }

  u8(value) { this.bytes.push(value & 0xff) }
  u16(value) { this.bytes.push((value >>> 8) & 0xff, value & 0xff) }
  i16(value) { this.u16(value < 0 ? value + 0x10000 : value) }
  u32(value) { this.bytes.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff) }
  fixed(value) { this.u32(Math.round(value * 65536) >>> 0) }
  f2dot14(value) { this.i16(Math.round(value * 16384)) }
  tag(text) { for (let index = 0; index < 4; index += 1) this.u8(text.charCodeAt(index) || 0x20) }
  raw(bytes) { for (const byte of bytes) this.bytes.push(byte) }
  pad(multiple = 4) { while (this.bytes.length % multiple) this.bytes.push(0) }
  get length() { return this.bytes.length }
}

function isStraight(piece) {
  const dx = piece[6] - piece[0]
  const dy = piece[7] - piece[1]
  const length = Math.hypot(dx, dy)
  if (length < 1e-9) {
    return Math.hypot(piece[2] - piece[0], piece[3] - piece[1]) < 0.01 && Math.hypot(piece[4] - piece[0], piece[5] - piece[1]) < 0.01
  }
  const off = (x, y) => Math.abs(dx * (y - piece[1]) - dy * (x - piece[0])) / length
  return off(piece[2], piece[3]) < 0.01 && off(piece[4], piece[5]) < 0.01
}

function subCubic(piece, t0, t1) {
  const blossom = (o, a, b, c) => {
    const q0 = piece[o] + (piece[o + 2] - piece[o]) * a
    const q1 = piece[o + 2] + (piece[o + 4] - piece[o + 2]) * a
    const q2 = piece[o + 4] + (piece[o + 6] - piece[o + 4]) * a
    const r0 = q0 + (q1 - q0) * b
    const r1 = q1 + (q2 - q1) * b
    return r0 + (r1 - r0) * c
  }
  return [
    blossom(0, t0, t0, t0), blossom(1, t0, t0, t0), blossom(0, t0, t0, t1), blossom(1, t0, t0, t1),
    blossom(0, t0, t1, t1), blossom(1, t0, t1, t1), blossom(0, t1, t1, t1), blossom(1, t1, t1, t1)
  ]
}

// Converts the same cubic piece of every master into quadratics, with one
// segment count for all of them. Returns per master a list of points
// { x, y, on } that follow the start point of the piece (which is the end
// point of the previous piece), ending with the on-curve end point.
export function compatibleQuadratics(pieces, tolerance = 0.6) {
  if (pieces.every(isStraight)) {
    return pieces.map((piece) => [{ x: piece[6], y: piece[7], on: true }])
  }
  // Error of one quadratic for a cubic is sqrt(3)/18 * |p3 - 3c2 + 3c1 - p0|,
  // and shrinks with the cube of the number of equal splits.
  let segments = 1
  for (const piece of pieces) {
    const dx = piece[6] - 3 * piece[4] + 3 * piece[2] - piece[0]
    const dy = piece[7] - 3 * piece[5] + 3 * piece[3] - piece[1]
    const error = (Math.sqrt(3) / 18) * Math.hypot(dx, dy)
    segments = Math.max(segments, Math.ceil(Math.cbrt(error / tolerance)))
  }
  segments = Math.min(8, Math.max(1, segments))
  return pieces.map((piece) => {
    const points = []
    for (let index = 0; index < segments; index += 1) {
      const part = subCubic(piece, index / segments, (index + 1) / segments)
      points.push({
        x: (3 * (part[2] + part[4]) - part[0] - part[6]) / 4,
        y: (3 * (part[3] + part[5]) - part[1] - part[7]) / 4,
        on: false
      })
      points.push({ x: part[6], y: part[7], on: true })
    }
    return points
  })
}

// One glyph: masters[m] = list of contours, each a list of cubic pieces
// [x0,y0,x1,y1,x2,y2,x3,y3] in y-down units. Returns per master the TrueType
// points (y-up, rounded) plus the contour end indices and on-curve flags.
function glyphPoints(contours, masterCount) {
  const points = Array.from({ length: masterCount }, () => [])
  const flags = []
  const ends = []
  for (const contour of contours) {
    const pieceCount = contour.masters[0].length
    if (!pieceCount || contour.masters.some((pieces) => pieces.length !== pieceCount)) continue
    const perMaster = Array.from({ length: masterCount }, () => [])
    const contourFlags = []
    for (let index = 0; index < pieceCount; index += 1) {
      const converted = compatibleQuadratics(contour.masters.map((pieces) => pieces[index]))
      converted[0].forEach((point) => contourFlags.push(point.on ? 1 : 0))
      converted.forEach((list, master) => perMaster[master].push(...list))
    }
    if (contourFlags.length < 3) continue
    // The engine draws outer contours clockwise in y-down space; flipping y
    // turns that round, so reverse to keep the TrueType convention.
    contourFlags.reverse()
    flags.push(...contourFlags)
    perMaster.forEach((list, master) => {
      list.reverse()
      for (const point of list) points[master].push({ x: Math.round(point.x), y: Math.round(-point.y) })
    })
    ends.push(flags.length - 1)
  }
  return { points, flags, ends }
}

function packDeltas(writer, deltas) {
  for (let start = 0; start < deltas.length; start += 64) {
    const run = deltas.slice(start, start + 64)
    if (run.every((delta) => delta === 0)) writer.u8(0x80 | (run.length - 1))
    else {
      writer.u8(0x40 | (run.length - 1))
      for (const delta of run) writer.i16(delta)
    }
  }
}

// Corner masters to variation deltas: for every non-empty set of axes S the
// inclusion-exclusion difference, applied with scalar prod(x_i, i in S).
function cornerDeltas(values, axisCount) {
  const result = []
  for (let mask = 1; mask < (1 << axisCount); mask += 1) {
    let delta = 0
    for (let subset = mask; ; subset = (subset - 1) & mask) {
      let bits = 0
      for (let rest = mask ^ subset; rest; rest &= rest - 1) bits += 1
      delta += (bits % 2 ? -1 : 1) * values[subset]
      if (subset === 0) break
    }
    result.push({ mask, delta })
  }
  return result
}

function checksum(bytes) {
  let sum = 0
  for (let index = 0; index < bytes.length; index += 4) {
    sum = (sum + (((bytes[index] ?? 0) << 24) | ((bytes[index + 1] ?? 0) << 16) | ((bytes[index + 2] ?? 0) << 8) | (bytes[index + 3] ?? 0))) >>> 0
  }
  return sum
}

// The user value of an axis at the share t (0..1) of the way from the masters
// at its first end to those at its second end.
export function axisValue(axis, t) {
  const from = axis.from ?? 0
  const to = axis.to ?? 100
  return from + (to - from) * t
}

// glyphs: [{ unicode, advances: [per master], contours: [{ masters: [pieces per master] }] }]
// axes:   [{ tag, name, from?, to? }]  (K axes, 2^K masters). An axis runs
//         from `from` (the masters with its bit clear, the default) to `to`
//         (default 0 -> 100). `to` may be below `from`: a wght axis from
//         700 to 400 keeps the bold masters as the default and reaches the
//         others at its minimum (the tuples peak at -1).
// instances: [{ name, location: [user value per axis] }] named instances for
//         font menus; by default the corners and the middle of the design space.
// triangle: two axes and three masters per glyph (A, B = axis 1, C = axis 2);
//         the (1, 1) corner gets no delta, so the font draws
//         A + x(B - A) + y(C - A), the barycentric blend on x + y <= 100.
// Returns a Uint8Array holding the font file.
export function buildVariableFont({ glyphs, axes, instances = null, triangle = false, familyName = 'Fontico Morph', unitsPerEm = 1000, ascender = 800, descender = -200 }) {
  const axisCount = axes.length
  const masterCount = 1 << axisCount
  if (triangle && axisCount !== 2) throw new Error('buildVariableFont: a triangle needs two axes')
  const ownMasters = triangle ? 3 : masterCount
  const ranges = axes.map((axis) => {
    const from = axis.from ?? 0
    const to = axis.to ?? 100
    if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) throw new Error(`buildVariableFont: axis ${axis.tag} needs two different ends`)
    return { from, to, min: Math.min(from, to), max: Math.max(from, to), peak: to > from ? 1 : -1 }
  })
  const label = (value) => String(Math.round(value * 100) / 100)
  const named = instances ?? [
    ...Array.from({ length: masterCount }, (_, mask) => ({
      name: axes.map((axis, index) => `${axis.name} ${label(axisValue(axis, mask & (1 << index) ? 1 : 0))}`).join(' '),
      location: axes.map((axis, index) => axisValue(axis, mask & (1 << index) ? 1 : 0))
    })),
    { name: axes.map((axis) => `${axis.name} ${label(axisValue(axis, 0.5))}`).join(' '), location: axes.map((axis) => axisValue(axis, 0.5)) }
  ]
  const all = [{ unicode: null, advances: Array(ownMasters).fill(Math.round(unitsPerEm / 2)), contours: [] }, ...glyphs]
  const built = all.map((glyph) => {
    const points = glyphPoints(glyph.contours.filter((contour) => contour.masters?.length === ownMasters && contour.masters.every(Boolean)), ownMasters)
    const advances = glyph.advances.slice(0, ownMasters).map((advance) => Math.max(0, Math.round(advance)))
    if (triangle) {
      // The (1, 1) corner B + C - A, from the rounded values so its
      // inclusion-exclusion delta is exactly zero.
      const [a, b, c] = points.points
      points.points.push(a.map((point, index) => ({ x: b[index].x + c[index].x - point.x, y: b[index].y + c[index].y - point.y })))
      advances.push(advances[1] + advances[2] - advances[0])
    }
    return { ...points, advances, unicode: glyph.unicode }
  })

  // glyf + loca
  const glyf = new Writer()
  const offsets = []
  const boxes = []
  for (const glyph of built) {
    offsets.push(glyf.length)
    const points = glyph.points[0]
    if (!points.length) {
      boxes.push({ xMin: 0, yMin: 0, xMax: 0, yMax: 0 })
      continue
    }
    const xs = points.map((point) => point.x)
    const ys = points.map((point) => point.y)
    const box = { xMin: Math.min(...xs), yMin: Math.min(...ys), xMax: Math.max(...xs), yMax: Math.max(...ys) }
    boxes.push(box)
    glyf.i16(glyph.ends.length)
    glyf.i16(box.xMin); glyf.i16(box.yMin); glyf.i16(box.xMax); glyf.i16(box.yMax)
    for (const end of glyph.ends) glyf.u16(end)
    glyf.u16(0)
    for (const flag of glyph.flags) glyf.u8(flag)
    let previous = 0
    for (const point of points) { glyf.i16(point.x - previous); previous = point.x }
    previous = 0
    for (const point of points) { glyf.i16(point.y - previous); previous = point.y }
    glyf.pad(4)
  }
  offsets.push(glyf.length)
  const loca = new Writer()
  for (const offset of offsets) loca.u32(offset)

  // gvar
  const variationData = new Writer()
  const variationOffsets = []
  for (const glyph of built) {
    variationOffsets.push(variationData.length)
    const count = glyph.points[0].length
    const tuples = []
    for (let mask = 1; mask < masterCount; mask += 1) {
      const xDeltas = []
      const yDeltas = []
      for (let index = 0; index < count; index += 1) {
        const xs = glyph.points.map((points) => points[index].x)
        const ys = glyph.points.map((points) => points[index].y)
        xDeltas.push(cornerDeltas(xs, axisCount).find((entry) => entry.mask === mask).delta)
        yDeltas.push(cornerDeltas(ys, axisCount).find((entry) => entry.mask === mask).delta)
      }
      // Phantom points: origin, advance width, top, bottom.
      const advanceDelta = cornerDeltas(glyph.advances, axisCount).find((entry) => entry.mask === mask).delta
      xDeltas.push(0, advanceDelta, 0, 0)
      yDeltas.push(0, 0, 0, 0)
      if (xDeltas.every((delta) => delta === 0) && yDeltas.every((delta) => delta === 0)) continue
      const data = new Writer()
      data.u8(0) // all points
      packDeltas(data, xDeltas)
      packDeltas(data, yDeltas)
      tuples.push({ mask, data: data.bytes })
    }
    if (!tuples.length) continue
    const headerSize = 4 + tuples.length * (4 + 2 * axisCount)
    variationData.u16(tuples.length)
    variationData.u16(headerSize)
    for (const tuple of tuples) {
      variationData.u16(tuple.data.length)
      variationData.u16(0x8000 | 0x2000)
      for (let axis = 0; axis < axisCount; axis += 1) variationData.f2dot14(tuple.mask & (1 << axis) ? ranges[axis].peak : 0)
    }
    for (const tuple of tuples) variationData.raw(tuple.data)
    variationData.pad(4)
  }
  variationOffsets.push(variationData.length)
  const gvar = new Writer()
  const gvarHeader = 20 + 4 * (built.length + 1)
  gvar.u16(1); gvar.u16(0); gvar.u16(axisCount); gvar.u16(0); gvar.u32(gvarHeader)
  gvar.u16(built.length); gvar.u16(1); gvar.u32(gvarHeader)
  for (const offset of variationOffsets) gvar.u32(offset)
  gvar.raw(variationData.bytes)

  // fvar, STAT
  const fvar = new Writer()
  fvar.u16(1); fvar.u16(0); fvar.u16(16); fvar.u16(2); fvar.u16(axisCount); fvar.u16(20); fvar.u16(named.length); fvar.u16(4 + 4 * axisCount)
  axes.forEach((axis, index) => {
    const range = ranges[index]
    fvar.tag(axis.tag); fvar.fixed(range.min); fvar.fixed(range.from); fvar.fixed(range.max); fvar.u16(0); fvar.u16(256 + index)
  })
  named.forEach((instance, index) => {
    fvar.u16(256 + axisCount + index); fvar.u16(0)
    for (let axis = 0; axis < axisCount; axis += 1) {
      const range = ranges[axis]
      fvar.fixed(Math.max(range.min, Math.min(range.max, instance.location[axis] ?? range.from)))
    }
  })
  const stat = new Writer()
  stat.u16(1); stat.u16(1); stat.u16(8); stat.u16(axisCount); stat.u32(20); stat.u16(0); stat.u32(0); stat.u16(2)
  axes.forEach((axis, index) => { stat.tag(axis.tag); stat.u16(256 + index); stat.u16(index) })

  // HVAR: advance width deltas per glyph, one region per non-empty axis set.
  const hvar = new Writer()
  const regionCount = masterCount - 1
  hvar.u16(1); hvar.u16(0); hvar.u32(20); hvar.u32(0); hvar.u32(0); hvar.u32(0)
  const storeStart = hvar.length
  const regionListOffset = 8 + 4
  const regionListSize = 4 + regionCount * axisCount * 6
  hvar.u16(1); hvar.u32(regionListOffset); hvar.u16(1); hvar.u32(regionListOffset + regionListSize)
  hvar.u16(axisCount); hvar.u16(regionCount)
  for (let mask = 1; mask < masterCount; mask += 1) {
    for (let axis = 0; axis < axisCount; axis += 1) {
      const peak = mask & (1 << axis) ? ranges[axis].peak : 0
      hvar.f2dot14(Math.min(0, peak)); hvar.f2dot14(peak); hvar.f2dot14(Math.max(0, peak))
    }
  }
  hvar.u16(built.length); hvar.u16(regionCount); hvar.u16(regionCount)
  for (let region = 0; region < regionCount; region += 1) hvar.u16(region)
  for (const glyph of built) {
    for (const entry of cornerDeltas(glyph.advances, axisCount)) hvar.i16(entry.delta)
  }
  if (storeStart !== 20) throw new Error('HVAR layout')

  // Static tables
  const xMin = Math.min(...boxes.map((box) => box.xMin))
  const yMin = Math.min(...boxes.map((box) => box.yMin))
  const xMax = Math.max(...boxes.map((box) => box.xMax))
  const yMax = Math.max(...boxes.map((box) => box.yMax))
  const advances = built.map((glyph) => glyph.advances[0])

  const head = new Writer()
  head.u16(1); head.u16(0); head.fixed(1); head.u32(0); head.u32(0x5f0f3cf5); head.u16(0x0003); head.u16(unitsPerEm)
  const stamp = Math.floor(Date.now() / 1000) + 2082844800
  for (let index = 0; index < 2; index += 1) { head.u32(Math.floor(stamp / 4294967296)); head.u32(stamp >>> 0) }
  head.i16(xMin); head.i16(yMin); head.i16(xMax); head.i16(yMax); head.u16(0); head.u16(8); head.i16(2); head.i16(1); head.i16(0)

  const hhea = new Writer()
  hhea.u32(0x00010000); hhea.i16(ascender); hhea.i16(descender); hhea.i16(0); hhea.u16(Math.max(...advances))
  hhea.i16(xMin); hhea.i16(Math.min(...built.map((glyph, index) => glyph.advances[0] - boxes[index].xMax)))
  hhea.i16(xMax); hhea.i16(1); hhea.i16(0); hhea.i16(0)
  for (let index = 0; index < 4; index += 1) hhea.i16(0)
  hhea.i16(0); hhea.u16(built.length)

  const maxp = new Writer()
  maxp.u32(0x00010000); maxp.u16(built.length)
  maxp.u16(Math.max(...built.map((glyph) => glyph.points[0].length))); maxp.u16(Math.max(...built.map((glyph) => glyph.ends.length)))
  maxp.u16(0); maxp.u16(0); maxp.u16(2)
  for (let index = 0; index < 8; index += 1) maxp.u16(0)

  const hmtx = new Writer()
  built.forEach((glyph, index) => { hmtx.u16(glyph.advances[0]); hmtx.i16(boxes[index].xMin) })

  const codes = built
    .map((glyph, index) => ({ code: glyph.unicode, index }))
    .filter((entry) => Number.isInteger(entry.code) && entry.code > 0 && entry.code < 0xffff)
    .sort((a, b) => a.code - b.code)
  const cmap = new Writer()
  const segCount = codes.length + 1
  const entrySelector = Math.floor(Math.log2(segCount))
  const searchRange = 2 * (2 ** entrySelector)
  cmap.u16(0); cmap.u16(1); cmap.u16(3); cmap.u16(1); cmap.u32(12)
  cmap.u16(4); cmap.u16(16 + segCount * 8); cmap.u16(0); cmap.u16(segCount * 2)
  cmap.u16(searchRange); cmap.u16(entrySelector); cmap.u16(segCount * 2 - searchRange)
  for (const entry of codes) cmap.u16(entry.code)
  cmap.u16(0xffff); cmap.u16(0)
  for (const entry of codes) cmap.u16(entry.code)
  cmap.u16(0xffff)
  for (const entry of codes) cmap.u16((entry.index - entry.code) & 0xffff)
  cmap.u16(1)
  for (let index = 0; index < segCount; index += 1) cmap.u16(0)

  const postScript = familyName.replace(/[^A-Za-z0-9]/g, '') || 'FonticoMorph'
  const names = [
    [1, familyName], [2, 'Regular'], [3, `${postScript}-Variable-${stamp}`], [4, familyName],
    [5, 'Version 1.000'], [6, `${postScript}-Regular`],
    ...axes.map((axis, index) => [256 + index, axis.name]),
    ...named.map((instance, index) => [256 + axisCount + index, instance.name])
  ]
  const name = new Writer()
  const strings = new Writer()
  name.u16(0); name.u16(names.length); name.u16(6 + names.length * 12)
  for (const [id, text] of names) {
    name.u16(3); name.u16(1); name.u16(0x409); name.u16(id); name.u16(text.length * 2); name.u16(strings.length)
    for (const char of text) strings.u16(char.charCodeAt(0))
  }
  name.raw(strings.bytes)

  const os2 = new Writer()
  os2.u16(4); os2.i16(Math.round(advances.reduce((sum, value) => sum + value, 0) / advances.length))
  // usWeightClass: the default instance's weight when there is a wght axis.
  const weightAxis = ranges[axes.findIndex((axis) => axis.tag === 'wght')]
  os2.u16(weightAxis ? Math.max(1, Math.min(1000, Math.round(weightAxis.from))) : 400); os2.u16(5); os2.u16(0)
  os2.i16(650); os2.i16(600); os2.i16(0); os2.i16(75); os2.i16(650); os2.i16(600); os2.i16(0); os2.i16(350); os2.i16(50); os2.i16(300)
  os2.i16(0)
  for (let index = 0; index < 10; index += 1) os2.u8(0)
  os2.u32(1); os2.u32(0); os2.u32(0); os2.u32(0)
  os2.tag('FNTC'); os2.u16(0x0040)
  os2.u16(codes.length ? codes[0].code : 0); os2.u16(codes.length ? codes[codes.length - 1].code : 0)
  os2.i16(ascender); os2.i16(descender); os2.i16(0); os2.u16(Math.max(ascender, yMax)); os2.u16(Math.max(-descender, -yMin))
  os2.u32(1); os2.u32(0)
  os2.i16(Math.round(unitsPerEm / 2)); os2.i16(Math.round(unitsPerEm * 0.7)); os2.u16(0); os2.u16(32); os2.u16(0)

  const post = new Writer()
  post.u32(0x00030000); post.fixed(0); post.i16(-100); post.i16(50); post.u32(0)
  for (let index = 0; index < 4; index += 1) post.u32(0)

  const tables = [
    ['HVAR', hvar], ['OS/2', os2], ['STAT', stat], ['cmap', cmap], ['fvar', fvar], ['glyf', glyf], ['gvar', gvar],
    ['head', head], ['hhea', hhea], ['hmtx', hmtx], ['loca', loca], ['maxp', maxp], ['name', name], ['post', post]
  ]
  const file = new Writer()
  const tableSelector = Math.floor(Math.log2(tables.length))
  file.u32(0x00010000); file.u16(tables.length); file.u16(16 * (2 ** tableSelector)); file.u16(tableSelector)
  file.u16(tables.length * 16 - 16 * (2 ** tableSelector))
  let offset = 12 + tables.length * 16
  let headOffset = 0
  for (const [tag, table] of tables) {
    const length = table.length
    table.pad(4)
    if (tag === 'head') headOffset = offset
    file.tag(tag); file.u32(checksum(table.bytes)); file.u32(offset); file.u32(length)
    offset += table.length
  }
  for (const [, table] of tables) file.raw(table.bytes)
  const adjustment = (0xb1b0afba - checksum(file.bytes)) >>> 0
  file.bytes[headOffset + 8] = (adjustment >>> 24) & 0xff
  file.bytes[headOffset + 9] = (adjustment >>> 16) & 0xff
  file.bytes[headOffset + 10] = (adjustment >>> 8) & 0xff
  file.bytes[headOffset + 11] = adjustment & 0xff
  return Uint8Array.from(file.bytes)
}
