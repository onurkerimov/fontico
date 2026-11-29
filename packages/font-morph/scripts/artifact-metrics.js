// Geometry and raster measurements of blended outlines, used by
// detect-artifacts.mjs and by tests.
//
// An outline is an array of contours, each an array of cubic pieces
// [x0, y0, x1, y1, x2, y2, x3, y3] (y down, 1000 units per em), as the masters
// of buildGlyphMasters / buildGlyphMastersGrid hold them.

// Pieces of every contour blended with the given weights per master.
export function blendPieces(glyph, weights) {
  return glyph.contours.map((contour) => contour.masters[0].map((piece, index) => {
    const out = new Array(8).fill(0)
    contour.masters.forEach((pieces, master) => {
      const weight = weights[master]
      if (!weight) return
      const other = pieces[index]
      for (let k = 0; k < 8; k += 1) out[k] += other[k] * weight
    })
    return out
  }))
}

// Multilinear weights of 2^n corner masters at location (0..1 per axis).
export function cornerWeights(location) {
  const count = 1 << location.length
  return Array.from({ length: count }, (_, mask) => location.reduce(
    (weight, value, axis) => weight * (mask & (1 << axis) ? value : 1 - value), 1
  ))
}

// Cubic pieces of a font glyph path (opentype.js commands, already y down).
export function piecesFromCommands(commands) {
  const contours = []
  let current = null
  let start = null
  let last = null
  const close = () => {
    if (current && last && start && (last.x !== start.x || last.y !== start.y)) {
      current.push([last.x, last.y, last.x + (start.x - last.x) / 3, last.y + (start.y - last.y) / 3,
        last.x + ((start.x - last.x) * 2) / 3, last.y + ((start.y - last.y) * 2) / 3, start.x, start.y])
    }
    if (current?.length) contours.push(current)
    current = null
  }
  for (const command of commands) {
    if (command.type === 'M') {
      close()
      current = []
      start = last = { x: command.x, y: command.y }
    } else if (command.type === 'L') {
      current.push([last.x, last.y, last.x + (command.x - last.x) / 3, last.y + (command.y - last.y) / 3,
        last.x + ((command.x - last.x) * 2) / 3, last.y + ((command.y - last.y) * 2) / 3, command.x, command.y])
      last = { x: command.x, y: command.y }
    } else if (command.type === 'Q') {
      current.push([last.x, last.y,
        last.x + ((command.x1 - last.x) * 2) / 3, last.y + ((command.y1 - last.y) * 2) / 3,
        command.x + ((command.x1 - command.x) * 2) / 3, command.y + ((command.y1 - command.y) * 2) / 3,
        command.x, command.y])
      last = { x: command.x, y: command.y }
    } else if (command.type === 'C') {
      current.push([last.x, last.y, command.x1, command.y1, command.x2, command.y2, command.x, command.y])
      last = { x: command.x, y: command.y }
    } else if (command.type === 'Z') {
      close()
    }
  }
  close()
  return contours
}

function isPoint(piece) {
  return piece[0] === piece[6] && piece[1] === piece[7] && piece[0] === piece[2] && piece[1] === piece[3] &&
    piece[0] === piece[4] && piece[1] === piece[5]
}

// Closed polylines: [{ points: Float64Array(x, y, ...), pieceOf: Int32Array }].
export function flatten(contours, tolerance = 0.5) {
  return contours.map((pieces) => {
    const xs = []
    const owners = []
    pieces.forEach((piece, index) => {
      const [x0, y0, x1, y1, x2, y2, x3, y3] = piece
      const chord = Math.hypot(x3 - x0, y3 - y0)
      const hull = Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2)
      const steps = hull - chord < 0.01 ? 1 : Math.max(2, Math.min(24, Math.ceil(Math.sqrt((hull - chord) / tolerance) * 2)))
      if (!xs.length) {
        xs.push(x0, y0)
        owners.push(index)
      }
      for (let step = 1; step <= steps; step += 1) {
        const t = step / steps
        const u = 1 - t
        const a = u * u * u
        const b = 3 * u * u * t
        const c = 3 * u * t * t
        const d = t * t * t
        xs.push(a * x0 + b * x1 + c * x2 + d * x3, a * y0 + b * y1 + c * y2 + d * y3)
        owners.push(index)
      }
    })
    // The last point closes onto the first.
    if (xs.length >= 4) {
      xs.length -= 2
      owners.length -= 1
    }
    return { points: Float64Array.from(xs), pieceOf: Int32Array.from(owners) }
  })
}

export function polylineArea(points) {
  let area = 0
  const n = points.length / 2
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n
    area += points[2 * i] * points[2 * j + 1] - points[2 * j] * points[2 * i + 1]
  }
  return area / 2
}

function polylinePerimeter(points) {
  let total = 0
  const n = points.length / 2
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n
    total += Math.hypot(points[2 * j] - points[2 * i], points[2 * j + 1] - points[2 * i + 1])
  }
  return total
}

export function boundsOf(polylines) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const { points } of polylines) {
    for (let i = 0; i < points.length; i += 2) {
      if (points[i] < minX) minX = points[i]
      if (points[i] > maxX) maxX = points[i]
      if (points[i + 1] < minY) minY = points[i + 1]
      if (points[i + 1] > maxY) maxY = points[i + 1]
    }
  }
  return { minX, minY, maxX, maxY }
}

// Proper crossings between edges (touching at end points and collinear
// overlaps, such as the two sides of a zero-width seam, do not count).
export function countCrossings(polylines) {
  const edges = []
  polylines.forEach(({ points }, contour) => {
    const n = points.length / 2
    if (n < 2) return
    for (let i = 0; i < n; i += 1) {
      const j = (i + 1) % n
      const ax = points[2 * i]
      const ay = points[2 * i + 1]
      const bx = points[2 * j]
      const by = points[2 * j + 1]
      if (ax === bx && ay === by) continue
      edges.push({ ax, ay, bx, by, minX: Math.min(ax, bx), maxX: Math.max(ax, bx), minY: Math.min(ay, by), maxY: Math.max(ay, by), contour, i, n })
    }
  })
  edges.sort((p, q) => p.minX - q.minX)
  let count = 0
  const eps = 1e-7
  for (let p = 0; p < edges.length; p += 1) {
    const e = edges[p]
    for (let q = p + 1; q < edges.length && edges[q].minX <= e.maxX; q += 1) {
      const f = edges[q]
      if (f.minY > e.maxY || f.maxY < e.minY) continue
      const rx = e.bx - e.ax
      const ry = e.by - e.ay
      const sx = f.bx - f.ax
      const sy = f.by - f.ay
      const denom = rx * sy - ry * sx
      const scale = Math.hypot(rx, ry) * Math.hypot(sx, sy)
      if (Math.abs(denom) < 1e-9 * scale) continue
      const qx = f.ax - e.ax
      const qy = f.ay - e.ay
      const t = (qx * sy - qy * sx) / denom
      const u = (qx * ry - qy * rx) / denom
      if (t > eps && t < 1 - eps && u > eps && u < 1 - eps) count += 1
    }
  }
  return count
}

// Winding numbers sampled at pixel centres of a frame (unit = units per pixel).
export function rasterWinding(polylines, frame) {
  const { x0, y0, width, height, unit } = frame
  const rows = Array.from({ length: height }, () => [])
  for (const { points } of polylines) {
    const n = points.length / 2
    for (let i = 0; i < n; i += 1) {
      const j = (i + 1) % n
      const ax = points[2 * i]
      const ay = points[2 * i + 1]
      const bx = points[2 * j]
      const by = points[2 * j + 1]
      if (ay === by) continue
      const dir = by > ay ? 1 : -1
      const top = Math.min(ay, by)
      const bottom = Math.max(ay, by)
      const first = Math.max(0, Math.ceil((top - y0) / unit - 0.5))
      const last = Math.min(height - 1, Math.ceil((bottom - y0) / unit - 0.5) - 1)
      for (let row = first; row <= last; row += 1) {
        const y = y0 + (row + 0.5) * unit
        const x = ax + ((y - ay) * (bx - ax)) / (by - ay)
        rows[row].push(x, dir)
      }
    }
  }
  const winding = new Int8Array(width * height)
  for (let row = 0; row < height; row += 1) {
    const list = rows[row]
    if (!list.length) continue
    const order = Array.from({ length: list.length / 2 }, (_, k) => k).sort((a, b) => list[2 * a] - list[2 * b])
    let w = 0
    for (let k = 0; k < order.length; k += 1) {
      w += list[2 * order[k] + 1]
      if (!w || k + 1 >= order.length) continue
      const from = Math.max(0, Math.ceil((list[2 * order[k]] - x0) / unit - 0.5))
      const to = Math.min(width - 1, Math.ceil((list[2 * order[k + 1]] - x0) / unit - 0.5) - 1)
      const value = Math.max(-127, Math.min(127, w))
      for (let col = from; col <= to; col += 1) winding[row * width + col] = value
    }
  }
  return winding
}

// Non-zero ink area, integrated over scan lines `step` units apart with exact
// span lengths (the pixel mask is too coarse for areas of straight edges).
export function inkAreaFine(polylines, frame, step = 0.25) {
  const top = frame.y0
  const rows = Math.ceil((frame.height * frame.unit) / step)
  const lists = Array.from({ length: rows }, () => [])
  for (const { points } of polylines) {
    const n = points.length / 2
    for (let i = 0; i < n; i += 1) {
      const j = (i + 1) % n
      const ay = points[2 * i + 1]
      const by = points[2 * j + 1]
      if (ay === by) continue
      const ax = points[2 * i]
      const bx = points[2 * j]
      const first = Math.max(0, Math.ceil((Math.min(ay, by) - top) / step - 0.5))
      const last = Math.min(rows - 1, Math.ceil((Math.max(ay, by) - top) / step - 0.5) - 1)
      for (let row = first; row <= last; row += 1) {
        const y = top + (row + 0.5) * step
        lists[row].push(ax + ((y - ay) * (bx - ax)) / (by - ay), by > ay ? 1 : -1)
      }
    }
  }
  let area = 0
  for (const list of lists) {
    if (!list.length) continue
    const order = Array.from({ length: list.length / 2 }, (_, k) => k).sort((a, b) => list[2 * a] - list[2 * b])
    let w = 0
    for (let k = 0; k + 1 < order.length; k += 1) {
      w += list[2 * order[k] + 1]
      if (w) area += list[2 * order[k + 1]] - list[2 * order[k]]
    }
  }
  return area * step
}

export function inkMask(winding) {
  const mask = new Uint8Array(winding.length)
  for (let i = 0; i < winding.length; i += 1) mask[i] = winding[i] ? 1 : 0
  return mask
}

// Square dilation / erosion by `radius` pixels.
function morph(mask, width, height, radius, dilate) {
  const pass = (source, horizontal) => {
    const out = new Uint8Array(source.length)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let value = dilate ? 0 : 1
        for (let d = -radius; d <= radius; d += 1) {
          const xx = horizontal ? x + d : x
          const yy = horizontal ? y : y + d
          const v = xx < 0 || yy < 0 || xx >= width || yy >= height ? 0 : source[yy * width + xx]
          if (dilate ? v : !v) {
            value = dilate ? 1 : 0
            break
          }
        }
        out[y * width + x] = value
      }
    }
    return out
  }
  return pass(pass(mask, true), false)
}
export const dilate = (mask, width, height, radius) => morph(mask, width, height, radius, true)
export const erode = (mask, width, height, radius) => morph(mask, width, height, radius, false)

// Box-filtered coverage of a mask on a coarser pixel grid (factor = sample
// pixels per target pixel).
function coverage(mask, width, height, factor) {
  const w = Math.ceil(width / factor)
  const h = Math.ceil(height / factor)
  const sum = new Float32Array(w * h)
  const count = new Float32Array(w * h)
  for (let y = 0; y < height; y += 1) {
    const ty = Math.floor(y / factor)
    for (let x = 0; x < width; x += 1) {
      const index = ty * w + Math.floor(x / factor)
      sum[index] += mask[y * width + x]
      count[index] += 1
    }
  }
  for (let i = 0; i < sum.length; i += 1) sum[i] = count[i] ? sum[i] / (factor * factor) : 0
  return sum
}

// Everything measured on one outline in one frame.
// Returns { winding, ink, inkArea, foldArea, slitArea, hairArea, seam14, seam200,
//           crossings, strays, contours }
export function measureOutline(contours, frame, { unitsPerEm = 1000 } = {}) {
  const polylines = flatten(contours)
  const { width, height, unit } = frame
  const winding = rasterWinding(polylines, frame)
  const contourInfo = polylines.map(({ points }) => {
    const area = polylineArea(points)
    const b = boundsOf([{ points }])
    return { area, extent: Math.hypot(b.maxX - b.minX, b.maxY - b.minY), perimeter: polylinePerimeter(points) }
  })
  // The winding of the ink: whichever sign covers more pixels.
  let positive = 0
  let negative = 0
  for (let i = 0; i < winding.length; i += 1) {
    if (winding[i] > 0) positive += 1
    else if (winding[i] < 0) negative += 1
  }
  const sign = positive >= negative ? 1 : -1
  const ink = inkMask(winding)
  let inkCount = 0
  let foldCount = 0
  for (let i = 0; i < winding.length; i += 1) {
    if (ink[i]) inkCount += 1
    const w = winding[i] * sign
    if (w < 0 || w > 1) foldCount += 1
  }
  // Thin gaps (closing) and thin ink (opening) up to two pixels across.
  const closed = erode(dilate(ink, width, height, 1), width, height, 1)
  const opened = dilate(erode(ink, width, height, 1), width, height, 1)
  const healed = new Uint8Array(ink.length)
  let slit = 0
  let hair = 0
  for (let i = 0; i < ink.length; i += 1) {
    if (closed[i] && !ink[i]) slit += 1
    if (ink[i] && !opened[i]) hair += 1
    healed[i] = (ink[i] || closed[i]) && (opened[i] || !ink[i]) ? 1 : 0
    if (ink[i] && !opened[i]) healed[i] = 0
  }
  // Largest coverage difference, and how many pixels differ by more than
  // `visible`, at a rendering size.
  const seamAt = (pixelsPerEm, visible) => {
    const factor = unitsPerEm / pixelsPerEm / unit
    const a = coverage(ink, width, height, factor)
    const b = coverage(healed, width, height, factor)
    let worst = 0
    let count = 0
    for (let i = 0; i < a.length; i += 1) {
      const diff = Math.abs(a[i] - b[i])
      worst = Math.max(worst, diff)
      if (diff > visible) count += 1
    }
    return { worst, count }
  }
  const pixel = unit * unit
  const inkArea = inkCount * pixel
  const strays = contourInfo.filter((info) => info.extent > 2 && (
    Math.abs(info.area) < Math.min(400, inkArea * 0.02) ||
    (info.perimeter > 30 && (2 * Math.abs(info.area)) / info.perimeter < 1.5)
  )).length
  return {
    winding,
    ink,
    inkArea: inkAreaFine(polylines, frame),
    foldArea: foldCount * pixel,
    slitArea: slit * pixel,
    hairArea: hair * pixel,
    seam14: seamAt(14, 0.03).worst,
    seam200: seamAt(200, 0.12).count,
    crossings: countCrossings(polylines),
    strays,
    contours: contourInfo
  }
}

// A frame (pixel grid) that holds every outline given.
export function frameFor(outlines, unit = 2, margin = 8) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const contours of outlines) {
    for (const pieces of contours) {
      for (const piece of pieces) {
        for (let k = 0; k < 8; k += 2) {
          minX = Math.min(minX, piece[k])
          maxX = Math.max(maxX, piece[k])
          minY = Math.min(minY, piece[k + 1])
          maxY = Math.max(maxY, piece[k + 1])
        }
      }
    }
  }
  if (!Number.isFinite(minX)) return null
  const x0 = Math.floor(minX / unit) * unit - margin * unit
  const y0 = Math.floor(minY / unit) * unit - margin * unit
  return {
    x0,
    y0,
    unit,
    width: Math.ceil((maxX - x0) / unit) + margin,
    height: Math.ceil((maxY - y0) / unit) + margin
  }
}
