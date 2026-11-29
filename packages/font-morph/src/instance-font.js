// A variable source font pinned at one location of its own design space
// ("Inter at wght 700"), so that it can be a master like any static font.
//
// opentype.js draws the default instance only (its own variation code gives
// wrong outlines for most fonts), so this reads the TrueType tables directly:
// glyf / loca for the default outlines, fvar / avar for the location, gvar for
// the point deltas (including the interpolation of points a tuple leaves out,
// and composite glyphs), and the phantom points of gvar for the advance width,
// with HVAR for glyphs that have no gvar data.
//
// The result has the small part of the font interface the engine reads:
// unitsPerEm, ascender, descender, charToGlyph and getKerningValue. Kerning is
// that of the default instance. Fonts with CFF2 outlines are not supported
// (instanceFont returns the font unchanged).

const tag = (view, offset) => String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3))
const f2dot14 = (view, offset) => view.getInt16(offset) / 16384

function tableDirectory(buffer) {
  const view = new DataView(buffer)
  const signature = view.getUint32(0)
  if (signature !== 0x00010000 && signature !== 0x74727565) return null
  const tables = {}
  for (let index = 0; index < view.getUint16(4); index += 1) {
    const record = 12 + index * 16
    tables[tag(view, record)] = { offset: view.getUint32(record + 8), length: view.getUint32(record + 12) }
  }
  return { view, tables }
}

// Everything read once per font.
function readSource(font) {
  if (font.variableSource !== undefined) return font.variableSource
  let source = null
  try {
    const directory = font.sourceBuffer ? tableDirectory(font.sourceBuffer) : null
    const { view, tables } = directory ?? {}
    if (directory && ['fvar', 'gvar', 'glyf', 'loca', 'head', 'maxp', 'hhea', 'hmtx'].every((name) => tables[name])) {
      const glyphCount = view.getUint16(tables.maxp.offset + 4)
      const longLoca = view.getInt16(tables.head.offset + 50) === 1
      const loca = (index) => (longLoca
        ? view.getUint32(tables.loca.offset + index * 4)
        : view.getUint16(tables.loca.offset + index * 2) * 2)
      const metricCount = view.getUint16(tables.hhea.offset + 34)
      const metric = (index) => (index < metricCount
        ? { advance: view.getUint16(tables.hmtx.offset + index * 4), lsb: view.getInt16(tables.hmtx.offset + index * 4 + 2) }
        : {
            advance: view.getUint16(tables.hmtx.offset + (metricCount - 1) * 4),
            lsb: view.getInt16(tables.hmtx.offset + metricCount * 4 + (index - metricCount) * 2)
          })

      const fvar = tables.fvar.offset
      const axesStart = fvar + view.getUint16(fvar + 4)
      const axisCount = view.getUint16(fvar + 8)
      const axisSize = view.getUint16(fvar + 10)
      const axes = Array.from({ length: axisCount }, (_, index) => {
        const record = axesStart + index * axisSize
        return {
          tag: tag(view, record),
          min: view.getInt32(record + 4) / 65536,
          default: view.getInt32(record + 8) / 65536,
          max: view.getInt32(record + 12) / 65536
        }
      })

      // avar: per axis, a piecewise linear map of the normalised coordinate.
      let maps = axes.map(() => null)
      if (tables.avar && view.getUint16(tables.avar.offset) === 1) {
        let cursor = tables.avar.offset + 8
        maps = axes.map(() => {
          const count = view.getUint16(cursor)
          const pairs = Array.from({ length: count }, (_, index) => [f2dot14(view, cursor + 2 + index * 4), f2dot14(view, cursor + 4 + index * 4)])
          cursor += 2 + count * 4
          return pairs.length ? pairs : null
        })
      }

      const gvar = tables.gvar.offset
      const sharedCount = view.getUint16(gvar + 6)
      const sharedStart = gvar + view.getUint32(gvar + 8)
      const sharedTuples = Array.from({ length: sharedCount }, (_, index) => (
        Array.from({ length: axisCount }, (__, axis) => f2dot14(view, sharedStart + (index * axisCount + axis) * 2))
      ))
      const longOffsets = view.getUint16(gvar + 14) & 1
      const dataStart = gvar + view.getUint32(gvar + 16)
      const variationRange = (index) => (longOffsets
        ? [dataStart + view.getUint32(gvar + 20 + index * 4), dataStart + view.getUint32(gvar + 24 + index * 4)]
        : [dataStart + view.getUint16(gvar + 20 + index * 2) * 2, dataStart + view.getUint16(gvar + 22 + index * 2) * 2])

      source = {
        view,
        tables,
        glyphCount: Math.min(glyphCount, view.getUint16(gvar + 12)),
        glyphRange: (index) => [tables.glyf.offset + loca(index), tables.glyf.offset + loca(index + 1)],
        metric,
        axes,
        maps,
        sharedTuples,
        variationRange,
        hvar: tables.HVAR ? readHvar(view, tables.HVAR.offset, axisCount) : null
      }
    }
  } catch {
    source = null
  }
  Object.defineProperty(font, 'variableSource', { value: source, enumerable: false, writable: true })
  return source
}

// Advance width deltas of HVAR: (glyph index, normalised location) -> delta.
function readHvar(view, start, axisCount) {
  try {
    const store = start + view.getUint32(start + 4)
    const mapOffset = view.getUint32(start + 8)
    const regionList = store + view.getUint32(store + 2)
    const dataCount = view.getUint16(store + 6)
    const regionAxes = view.getUint16(regionList)
    if (regionAxes !== axisCount) return null
    const regions = Array.from({ length: view.getUint16(regionList + 2) }, (_, region) => (
      Array.from({ length: axisCount }, (__, axis) => {
        const record = regionList + 4 + (region * axisCount + axis) * 6
        return [f2dot14(view, record), f2dot14(view, record + 2), f2dot14(view, record + 4)]
      })
    ))
    const scalarOf = (region, coords) => region.reduce((scalar, [low, peak, high], axis) => {
      const value = coords[axis]
      if (scalar === 0 || peak === 0 || low > peak || peak > high || (low < 0 && high > 0)) return scalar
      if (value === peak) return scalar
      if (value <= low || value >= high) return 0
      return scalar * (value < peak ? (value - low) / (peak - low) : (high - value) / (high - peak))
    }, 1)
    let entryOf = (glyph) => [0, glyph]
    if (mapOffset) {
      const map = start + mapOffset
      const format = view.getUint8(map)
      const entryFormat = view.getUint8(map + 1)
      const count = format === 1 ? view.getUint32(map + 2) : view.getUint16(map + 2)
      const data = map + (format === 1 ? 6 : 4)
      const size = ((entryFormat & 0x30) >> 4) + 1
      const innerBits = (entryFormat & 0x0f) + 1
      entryOf = (glyph) => {
        const index = Math.min(glyph, count - 1)
        let value = 0
        for (let byte = 0; byte < size; byte += 1) value = value * 256 + view.getUint8(data + index * size + byte)
        return [Math.floor(value / 2 ** innerBits), value % 2 ** innerBits]
      }
    }
    return (glyph, coords) => {
      const [outer, inner] = entryOf(glyph)
      if (outer >= dataCount) return 0
      const data = store + view.getUint32(store + 8 + outer * 4)
      const itemCount = view.getUint16(data)
      let wordCount = view.getUint16(data + 2)
      const regionCount = view.getUint16(data + 4)
      if (inner >= itemCount) return 0
      const long = Boolean(wordCount & 0x8000)
      wordCount &= 0x7fff
      const small = long ? 2 : 1
      const rowSize = wordCount * small * 2 + (regionCount - wordCount) * small
      let cursor = data + 6 + regionCount * 2 + inner * rowSize
      let delta = 0
      for (let index = 0; index < regionCount; index += 1) {
        const wide = index < wordCount
        const value = wide
          ? (long ? view.getInt32(cursor) : view.getInt16(cursor))
          : (long ? view.getInt16(cursor) : view.getInt8(cursor))
        cursor += wide ? small * 2 : small
        const region = regions[view.getUint16(data + 6 + index * 2)]
        if (value && region) delta += value * scalarOf(region, coords)
      }
      return delta
    }
  } catch {
    return null
  }
}

// The default outline of a glyph: points of a simple glyph, or the components
// of a composite one, and where its two horizontal phantom points sit.
function readGlyph(source, index) {
  const { view } = source
  const [start, end] = source.glyphRange(index)
  const { advance, lsb } = source.metric(index)
  if (end <= start) return { points: [], ends: [], phantom: [0, advance] }
  const contourCount = view.getInt16(start)
  const xMin = view.getInt16(start + 2)
  const phantom = [xMin - lsb, xMin - lsb + advance]
  if (contourCount >= 0) {
    const ends = Array.from({ length: contourCount }, (_, contour) => view.getUint16(start + 10 + contour * 2))
    const count = contourCount ? ends[contourCount - 1] + 1 : 0
    let cursor = start + 10 + contourCount * 2
    cursor += 2 + view.getUint16(cursor)
    const flags = []
    while (flags.length < count) {
      const flag = view.getUint8(cursor)
      cursor += 1
      flags.push(flag)
      if (flag & 8) {
        const repeat = view.getUint8(cursor)
        cursor += 1
        for (let k = 0; k < repeat; k += 1) flags.push(flag)
      }
    }
    const read = (shortBit, sameBit) => {
      let value = 0
      return flags.map((flag) => {
        if (flag & shortBit) {
          const delta = view.getUint8(cursor)
          cursor += 1
          value += flag & sameBit ? delta : -delta
        } else if (!(flag & sameBit)) {
          value += view.getInt16(cursor)
          cursor += 2
        }
        return value
      })
    }
    const xs = read(2, 16)
    const ys = read(4, 32)
    return { points: flags.map((flag, k) => ({ x: xs[k], y: ys[k], on: Boolean(flag & 1) })), ends, phantom }
  }
  const components = []
  let cursor = start + 10
  let flags
  do {
    flags = view.getUint16(cursor)
    const component = { glyph: view.getUint16(cursor + 2), dx: 0, dy: 0, a: 1, b: 0, c: 0, d: 1 }
    cursor += 4
    const words = flags & 1
    if (flags & 2) {
      component.dx = words ? view.getInt16(cursor) : view.getInt8(cursor)
      component.dy = words ? view.getInt16(cursor + 2) : view.getInt8(cursor + 1)
    }
    cursor += words ? 4 : 2
    if (flags & 8) {
      component.a = component.d = f2dot14(view, cursor)
      cursor += 2
    } else if (flags & 0x40) {
      component.a = f2dot14(view, cursor)
      component.d = f2dot14(view, cursor + 2)
      cursor += 4
    } else if (flags & 0x80) {
      component.a = f2dot14(view, cursor)
      component.b = f2dot14(view, cursor + 2)
      component.c = f2dot14(view, cursor + 4)
      component.d = f2dot14(view, cursor + 6)
      cursor += 8
    }
    components.push(component)
  } while (flags & 0x20)
  return { components, phantom }
}

function packedPoints(view, state) {
  let count = view.getUint8(state.cursor)
  state.cursor += 1
  if (count === 0) return null
  if (count & 0x80) {
    count = ((count & 0x7f) << 8) | view.getUint8(state.cursor)
    state.cursor += 1
  }
  const points = []
  let point = 0
  while (points.length < count) {
    const control = view.getUint8(state.cursor)
    state.cursor += 1
    const run = (control & 0x7f) + 1
    for (let k = 0; k < run && points.length < count; k += 1) {
      if (control & 0x80) {
        point += view.getUint16(state.cursor)
        state.cursor += 2
      } else {
        point += view.getUint8(state.cursor)
        state.cursor += 1
      }
      points.push(point)
    }
  }
  return points
}

function packedDeltas(view, state, count) {
  const deltas = []
  while (deltas.length < count) {
    const control = view.getUint8(state.cursor)
    state.cursor += 1
    const run = (control & 0x3f) + 1
    for (let k = 0; k < run && deltas.length < count; k += 1) {
      if (control & 0x80) {
        deltas.push(0)
      } else if (control & 0x40) {
        deltas.push(view.getInt16(state.cursor))
        state.cursor += 2
      } else {
        deltas.push(view.getInt8(state.cursor))
        state.cursor += 1
      }
    }
  }
  return deltas
}

// Deltas for the points a tuple does not name: interpolated between the
// nearest named points of the same contour, per coordinate ("IUP").
function interpolateUntouched(deltaX, deltaY, touched, points, ends) {
  let first = 0
  for (const end of ends) {
    const named = []
    for (let index = first; index <= end; index += 1) if (touched[index]) named.push(index)
    if (named.length && named.length < end - first + 1) {
      for (let k = 0; k < named.length; k += 1) {
        const a = named[k]
        const b = named[(k + 1) % named.length]
        for (let index = a === end ? first : a + 1; index !== b; index = index === end ? first : index + 1) {
          for (const [delta, key] of [[deltaX, 'x'], [deltaY, 'y']]) {
            const pa = points[a][key]
            const pb = points[b][key]
            const p = points[index][key]
            const [low, high, dLow, dHigh] = pa <= pb ? [pa, pb, delta[a], delta[b]] : [pb, pa, delta[b], delta[a]]
            if (pa === pb) delta[index] = delta[a] === delta[b] ? delta[a] : 0
            else if (p <= low) delta[index] = dLow
            else if (p >= high) delta[index] = dHigh
            else delta[index] = dLow + ((dHigh - dLow) * (p - low)) / (high - low)
          }
        }
      }
    }
    first = end + 1
  }
}

// Summed deltas of all tuples for `count` points at a normalised location.
function glyphDeltas(source, index, coords, count, points, ends) {
  const { view } = source
  const [start, end] = source.variationRange(index)
  if (end <= start) return null
  const dx = new Float64Array(count)
  const dy = new Float64Array(count)
  const packed = view.getUint16(start)
  const tupleCount = packed & 0x0fff
  const state = { cursor: start + view.getUint16(start + 2) }
  const shared = packed & 0x8000 ? packedPoints(view, state) : null
  const sharedAll = Boolean(packed & 0x8000) && !shared
  let header = start + 4
  let data = state.cursor
  const axisCount = source.axes.length
  for (let tuple = 0; tuple < tupleCount; tuple += 1) {
    const size = view.getUint16(header)
    const flags = view.getUint16(header + 2)
    header += 4
    let peak
    if (flags & 0x8000) {
      peak = Array.from({ length: axisCount }, (_, axis) => f2dot14(view, header + axis * 2))
      header += axisCount * 2
    } else {
      peak = source.sharedTuples[flags & 0x0fff]
    }
    let low = null
    let high = null
    if (flags & 0x4000) {
      low = Array.from({ length: axisCount }, (_, axis) => f2dot14(view, header + axis * 2))
      high = Array.from({ length: axisCount }, (_, axis) => f2dot14(view, header + (axisCount + axis) * 2))
      header += axisCount * 4
    }
    let scalar = peak ? 1 : 0
    for (let axis = 0; axis < axisCount && scalar; axis += 1) {
      const p = peak[axis]
      const value = coords[axis]
      if (p === 0) continue
      if (low) {
        if (value < low[axis] || value > high[axis]) scalar = 0
        else if (value < p) scalar *= (value - low[axis]) / (p - low[axis])
        else if (value > p) scalar *= (high[axis] - value) / (high[axis] - p)
      } else if (value === 0 || (value < 0) !== (p < 0) || Math.abs(value) > Math.abs(p)) {
        scalar = 0
      } else {
        scalar *= value / p
      }
    }
    if (scalar) {
      const local = { cursor: data }
      let named = null
      if (flags & 0x2000) named = packedPoints(view, local)
      else if (!sharedAll) named = shared
      const length = named ? named.length : count
      const xs = packedDeltas(view, local, length)
      const ys = packedDeltas(view, local, length)
      if (!named) {
        for (let k = 0; k < count; k += 1) {
          dx[k] += xs[k] * scalar
          dy[k] += ys[k] * scalar
        }
      } else {
        const tx = new Float64Array(count)
        const ty = new Float64Array(count)
        const touched = new Uint8Array(count)
        named.forEach((point, k) => {
          if (point >= count) return
          tx[point] = xs[k]
          ty[point] = ys[k]
          touched[point] = 1
        })
        if (ends) interpolateUntouched(tx, ty, touched, points, ends)
        for (let k = 0; k < count; k += 1) {
          dx[k] += tx[k] * scalar
          dy[k] += ty[k] * scalar
        }
      }
    }
    data += size
  }
  return { dx, dy }
}

// The outline of a glyph at a location: { contours: [[{ x, y, on }]], left,
// advance } in font units, y up, not yet moved to its origin (`left`).
function variedGlyph(source, index, coords, depth = 0) {
  const glyph = readGlyph(source, index)
  let [left, right] = glyph.phantom
  const contours = []
  if (glyph.components) {
    const count = glyph.components.length
    const deltas = index < source.glyphCount ? glyphDeltas(source, index, coords, count + 4, null, null) : null
    glyph.components.forEach((component, k) => {
      if (depth > 8) return
      const inner = variedGlyph(source, component.glyph, coords, depth + 1)
      const dx = component.dx + (deltas ? deltas.dx[k] : 0)
      const dy = component.dy + (deltas ? deltas.dy[k] : 0)
      for (const contour of inner.contours) {
        contours.push(contour.map((point) => ({
          x: component.a * point.x + component.c * point.y + dx,
          y: component.b * point.x + component.d * point.y + dy,
          on: point.on
        })))
      }
    })
    if (deltas) {
      left += deltas.dx[count]
      right += deltas.dx[count + 1]
    } else if (source.hvar && depth === 0) {
      right += source.hvar(index, coords)
    }
  } else {
    const count = glyph.points.length
    const all = [...glyph.points, { x: left, y: 0 }, { x: right, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }]
    const ends = [...glyph.ends, count, count + 1, count + 2, count + 3]
    const deltas = index < source.glyphCount ? glyphDeltas(source, index, coords, count + 4, all, ends) : null
    let first = 0
    for (const end of glyph.ends) {
      const contour = []
      for (let k = first; k <= end; k += 1) {
        contour.push({ x: all[k].x + (deltas ? deltas.dx[k] : 0), y: all[k].y + (deltas ? deltas.dy[k] : 0), on: all[k].on })
      }
      contours.push(contour)
      first = end + 1
    }
    if (deltas) {
      left += deltas.dx[count]
      right += deltas.dx[count + 1]
    } else if (source.hvar && depth === 0) {
      right += source.hvar(index, coords)
    }
  }
  return { contours, left, advance: right - left }
}

// TrueType contours (on- and off-curve points, y up) as path commands.
function contourCommands(contours, place) {
  const commands = []
  const middle = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
  const curve = (control, point) => {
    const c = place(control)
    const p = place(point)
    commands.push({ type: 'Q', x1: c.x, y1: c.y, x: p.x, y: p.y })
  }
  for (const contour of contours) {
    const count = contour.length
    if (count < 2) continue
    let offset = contour.findIndex((point) => point.on)
    let start
    if (offset < 0) {
      // No on-curve point at all: start half way between the last and first.
      offset = 0
      start = middle(contour[count - 1], contour[0])
    } else {
      start = contour[offset]
      offset += 1
    }
    commands.push({ type: 'M', ...place(start) })
    let control = null
    for (let step = 0; step < count; step += 1) {
      const point = contour[(offset + step) % count]
      if (point.on) {
        if (control) {
          curve(control, point)
          control = null
        } else if (point !== start) {
          commands.push({ type: 'L', ...place(point) })
        }
      } else {
        if (control) curve(control, middle(control, point))
        control = point
      }
    }
    if (control) curve(control, start)
    commands.push({ type: 'Z' })
  }
  return commands
}

// The axes of a parsed font: [{ tag, name, min, default, max }], or [].
export function fontVariationAxes(font) {
  const axes = font?.tables?.fvar?.axes ?? []
  return axes.map((axis) => ({
    tag: axis.tag,
    name: axis.name?.en ?? axis.tag,
    min: axis.minValue,
    default: axis.defaultValue,
    max: axis.maxValue
  }))
}

// Whether instanceFont can pin this font somewhere other than its default.
export function canInstanceFont(font) {
  return Boolean(font && readSource(font))
}

// location: { wght: 700, ... }. Axes left out stay at their default; values
// outside an axis are clamped. A font that cannot be varied (static, CFF2,
// or not parsed by parseFont) is returned as it is.
export function instanceFont(font, location = {}) {
  const source = font ? readSource(font) : null
  if (!source) return font
  const pinned = {}
  const coords = source.axes.map((axis, index) => {
    const wanted = Number(location[axis.tag])
    const value = location[axis.tag] !== undefined && Number.isFinite(wanted) ? Math.min(axis.max, Math.max(axis.min, wanted)) : axis.default
    pinned[axis.tag] = value
    let normal = 0
    if (value < axis.default) normal = axis.default > axis.min ? (value - axis.default) / (axis.default - axis.min) : 0
    else if (value > axis.default) normal = axis.max > axis.default ? (value - axis.default) / (axis.max - axis.default) : 0
    const map = source.maps[index]
    if (map) {
      for (let k = 1; k < map.length; k += 1) {
        if (normal <= map[k][0]) {
          const [fromA, toA] = map[k - 1]
          const [fromB, toB] = map[k]
          normal = fromB > fromA ? toA + ((toB - toA) * (normal - fromA)) / (fromB - fromA) : toB
          break
        }
      }
    }
    // gvar stores its tuples as F2DOT14; use the same grid.
    return Math.round(normal * 16384) / 16384
  })

  const cache = new Map()
  const instanced = (glyph) => {
    if (cache.has(glyph.index)) return cache.get(glyph.index)
    const varied = variedGlyph(source, glyph.index, coords)
    const result = {
      index: glyph.index,
      name: glyph.name,
      unicode: glyph.unicode,
      advanceWidth: Math.round(varied.advance),
      // Placed the way Glyph.getPath places an outline: scaled to the font
      // size, y pointing down, the glyph origin at (x, y).
      getPath: (x = 0, y = 0, fontSize = 72) => {
        const scale = fontSize / font.unitsPerEm
        return {
          commands: contourCommands(varied.contours, (point) => ({
            x: x + (point.x - varied.left) * scale,
            y: y - point.y * scale
          }))
        }
      }
    }
    cache.set(glyph.index, result)
    return result
  }

  return {
    source: font,
    location: pinned,
    unitsPerEm: font.unitsPerEm,
    ascender: font.ascender,
    descender: font.descender,
    names: font.names,
    charToGlyph: (char) => instanced(font.charToGlyph(char)),
    getKerningValue: (left, right) => font.getKerningValue(left.index ?? left, right.index ?? right)
  }
}
