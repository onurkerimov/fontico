// Skeleton-relative corner matching.
//
// Pure geometry on closed polylines (no paper.js / DOM), so it can be unit
// tested with synthetic polygons:
//
//   1. analyzeGlyph()      rasterises a whole glyph (outers minus holes), thins
//                          it to a centre line, prunes serif-like spurs and
//                          detects corners / curve extrema on every contour.
//                          Each feature is described relative to the centre
//                          line (which stroke, where along it, which side, how
//                          far out).
//   2. matchFeatures()     pairs the features of two contours with a cyclic,
//                          order-preserving alignment over those descriptors.
//                          Features with no good partner stay unmatched.
//   3. alignContours()     uses the matched features as anchors and resamples
//                          both contours span by span, keeping every sharp
//                          vertex of either outline as an explicit point, so
//                          unmatched corners slide onto the span between their
//                          matched neighbours instead of grabbing a far point.

const DEFAULTS = {
  resolution: 150,
  cornerWindow: 0.015,
  cornerAngle: 0.52,
  softAngle: 0.7,
  sharpAngle: 0.35,
  extremaWindow: 0.06,
  extremaDepth: 0.012,
  matchThreshold: 1.35,
  weights: {
    skeleton: 1.6,
    position: 0.8,
    out: 1.2,
    convex: 1.5,
    angle: 0.4,
    offset: 0.15,
    branch: 0.35,
    along: 1
  }
}

// ---------------------------------------------------------------------------
// Polyline helpers
// ---------------------------------------------------------------------------

export function signedArea(points) {
  let area = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    area += current.x * next.y - next.x * current.y
  }
  return area / 2
}

function dedupePoints(points) {
  const result = []
  for (const point of points) {
    const previous = result[result.length - 1]
    if (previous && Math.abs(previous.x - point.x) < 1e-7 && Math.abs(previous.y - point.y) < 1e-7) continue
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue
    // seg / t tie a flattened vertex back to its source curve segment;
    // dx / dy hold the drawn position of a vertex that is analysed elsewhere.
    result.push({ ...point })
  }
  while (
    result.length > 1 &&
    Math.abs(result[0].x - result[result.length - 1].x) < 1e-7 &&
    Math.abs(result[0].y - result[result.length - 1].y) < 1e-7
  ) result.pop()
  return result
}

function cumulativeLengths(points) {
  const count = points.length
  const cum = new Float64Array(count + 1)
  for (let index = 0; index < count; index += 1) {
    const a = points[index]
    const b = points[(index + 1) % count]
    cum[index + 1] = cum[index] + Math.hypot(b.x - a.x, b.y - a.y)
  }
  return cum
}

export function pointAtArc(points, cum, arc) {
  const count = points.length
  const total = cum[count]
  if (!(total > 0)) return { x: points[0].x, y: points[0].y }
  const s = ((arc % total) + total) % total
  let lo = 0
  let hi = count
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (cum[mid] <= s) lo = mid
    else hi = mid
  }
  const a = points[lo]
  const b = points[(lo + 1) % count]
  const span = cum[lo + 1] - cum[lo]
  const t = span > 0 ? (s - cum[lo]) / span : 0
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}

function arcDistance(a, b, total) {
  const direct = Math.abs(a - b)
  return Math.min(direct, total - direct)
}

function boundsOf(pointLists) {
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const points of pointLists) {
    for (const point of points) {
      if (point.x < x1) x1 = point.x
      if (point.y < y1) y1 = point.y
      if (point.x > x2) x2 = point.x
      if (point.y > y2) y2 = point.y
    }
  }
  return { x1, y1, x2, y2 }
}

// ---------------------------------------------------------------------------
// Corner / extremum detection
// ---------------------------------------------------------------------------

function turnAt(points, cum, arc, window) {
  const point = pointAtArc(points, cum, arc)
  const before = pointAtArc(points, cum, arc - window)
  const after = pointAtArc(points, cum, arc + window)
  const inX = point.x - before.x
  const inY = point.y - before.y
  const outX = after.x - point.x
  const outY = after.y - point.y
  const inLength = Math.hypot(inX, inY) || 1
  const outLength = Math.hypot(outX, outY) || 1
  const cross = (inX * outY - inY * outX) / (inLength * outLength)
  const dot = (inX * outX + inY * outY) / (inLength * outLength)
  // Vector pointing away from the inside of the turn.
  let awayX = inX / inLength - outX / outLength
  let awayY = inY / inLength - outY / outLength
  const awayLength = Math.hypot(awayX, awayY)
  if (awayLength > 1e-9) {
    awayX /= awayLength
    awayY /= awayLength
  } else {
    awayX = 0
    awayY = 0
  }
  return { angle: Math.atan2(Math.abs(cross), dot), cross, away: { x: awayX, y: awayY } }
}

// Detects corner-like features on one closed contour.
//   points: dense closed polyline (curves flattened, original nodes included)
//   size:   reference size of the whole glyph (max bbox side)
//   hole:   true when the contour bounds a counter (ink is outside it)
// Returns { features, sharp } where features are sorted by arc position and
// sharp lists the arc positions of every sharp polyline vertex.
export function detectCorners(rawPoints, { size, hole = false, ...overrides } = {}) {
  const options = { ...DEFAULTS, ...overrides }
  const points = dedupePoints(rawPoints)
  const count = points.length
  if (count < 3) return { points, cum: cumulativeLengths(points), features: [], sharp: [], sharpIndex: [] }

  const cum = cumulativeLengths(points)
  const total = cum[count]
  const bounds = boundsOf([points])
  const reference = size || Math.max(bounds.x2 - bounds.x1, bounds.y2 - bounds.y1) || 1
  const orient = Math.sign(signedArea(points)) || 1
  const window = Math.max(Math.min(reference * options.cornerWindow, total / 10), 1e-6)
  const fineWindow = window / 5
  const coarse = new Array(count)
  const sharp = []
  const sharpIndex = []

  for (let index = 0; index < count; index += 1) {
    coarse[index] = turnAt(points, cum, cum[index], window)
    const fine = turnAt(points, cum, cum[index], fineWindow)
    coarse[index].sharp = fine.angle >= options.sharpAngle
    if (coarse[index].sharp) {
      sharp.push(cum[index])
      sharpIndex.push(index)
    }
  }

  const inkConvex = (cross) => ((Math.sign(cross) || orient) === orient) !== hole
  const featureAt = (index, kind, outOverride = null) => {
    const turn = coarse[index]
    const convex = inkConvex(turn.cross)
    const out = outOverride
      ? (convex ? outOverride : { x: -outOverride.x, y: -outOverride.y })
      : (convex ? turn.away : { x: -turn.away.x, y: -turn.away.y })
    return {
      kind,
      index,
      arc: cum[index],
      point: points[index],
      angle: turn.angle,
      convex,
      out
    }
  }

  // Corners: local maxima of the windowed turning angle.
  const candidates = []
  for (let index = 0; index < count; index += 1) {
    if (coarse[index].angle >= options.cornerAngle) {
      candidates.push({ index, score: coarse[index].angle + (coarse[index].sharp ? 0.3 : 0) })
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.index - b.index)
  const corners = []
  for (const candidate of candidates) {
    const arc = cum[candidate.index]
    if (corners.some((corner) => arcDistance(corner.arc, arc, total) < window)) continue
    corners.push(featureAt(candidate.index, 'corner'))
  }

  // Extrema of smooth curves in x / y act as soft anchors for round shapes.
  const extrema = []
  const extremaWindow = Math.min(reference * options.extremaWindow, total / 8)
  const epsilon = reference * 1e-6
  const axes = [
    { key: 'x', sign: 1 }, { key: 'x', sign: -1 }, { key: 'y', sign: 1 }, { key: 'y', sign: -1 }
  ]
  if (extremaWindow > window) {
    for (const axis of axes) {
      const value = (index) => points[index][axis.key] * axis.sign
      const isMax = new Uint8Array(count)
      for (let index = 0; index < count; index += 1) {
        const own = value(index)
        let ok = true
        for (let step = 1; step < count && ok; step += 1) {
          const forward = (index + step) % count
          let distance = cum[forward] - cum[index]
          if (distance < 0) distance += total
          if (distance > extremaWindow) break
          if (value(forward) > own + epsilon) ok = false
        }
        for (let step = 1; step < count && ok; step += 1) {
          const backward = (index - step + count) % count
          let distance = cum[index] - cum[backward]
          if (distance < 0) distance += total
          if (distance > extremaWindow) break
          if (value(backward) > own + epsilon) ok = false
        }
        isMax[index] = ok ? 1 : 0
      }

      const allMax = isMax.every((flag) => flag === 1)
      if (allMax) continue
      let start = 0
      while (isMax[start]) start += 1
      for (let offset = 1; offset <= count; offset += 1) {
        const index = (start + offset) % count
        if (!isMax[index]) continue
        // Collect the run of tied maxima and keep its middle.
        let runLength = 1
        while (runLength < count && isMax[(index + runLength) % count]) runLength += 1
        const firstArc = cum[index]
        let lastArc = cum[(index + runLength - 1) % count]
        if (lastArc < firstArc) lastArc += total
        const middleArc = (firstArc + lastArc) / 2
        let middle = index
        let best = Infinity
        for (let step = 0; step < runLength; step += 1) {
          const candidate = (index + step) % count
          let arc = cum[candidate]
          if (arc < firstArc) arc += total
          if (Math.abs(arc - middleArc) < best) {
            best = Math.abs(arc - middleArc)
            middle = candidate
          }
        }
        offset += runLength - 1

        if (lastArc - firstArc > extremaWindow) continue
        const own = value(middle)
        const ahead = pointAtArc(points, cum, cum[middle] + extremaWindow)[axis.key] * axis.sign
        const behind = pointAtArc(points, cum, cum[middle] - extremaWindow)[axis.key] * axis.sign
        const depth = extremaWindow * options.extremaDepth
        if (own - ahead < depth || own - behind < depth) continue
        if (coarse[middle].angle >= options.cornerAngle) continue
        if (corners.some((corner) => arcDistance(corner.arc, cum[middle], total) < window * 2)) continue
        if (extrema.some((other) => arcDistance(other.arc, cum[middle], total) < window * 2)) continue
        const direction = axis.key === 'x' ? { x: axis.sign, y: 0 } : { x: 0, y: axis.sign }
        extrema.push(featureAt(middle, 'extremum', direction))
      }
    }
  }

  // Soft corners: tight bends that are not sharp enough to be corners (a
  // bracketed join, a rounded terminal). They never anchor on their own, but
  // a real corner of the other outline may be paired with one, so it lands on
  // the apex of the bend instead of somewhere along it.
  const soft = []
  const softWindow = Math.min(window * 5, total / 8)
  if (softWindow > window * 1.5) {
    const softCandidates = []
    for (let index = 0; index < count; index += 1) {
      if (coarse[index].angle >= options.cornerAngle) continue
      const turn = turnAt(points, cum, cum[index], softWindow)
      if (turn.angle >= options.softAngle) softCandidates.push({ index, turn })
    }
    softCandidates.sort((a, b) => b.turn.angle - a.turn.angle || a.index - b.index)
    for (const candidate of softCandidates) {
      const arc = cum[candidate.index]
      if (corners.some((corner) => arcDistance(corner.arc, arc, total) < softWindow)) continue
      if (soft.some((other) => arcDistance(other.arc, arc, total) < softWindow * 1.5)) continue
      const convex = inkConvex(candidate.turn.cross)
      soft.push({
        kind: 'soft',
        index: candidate.index,
        arc,
        point: points[candidate.index],
        angle: candidate.turn.angle,
        convex,
        out: convex ? candidate.turn.away : { x: -candidate.turn.away.x, y: -candidate.turn.away.y }
      })
    }
  }

  const features = [...corners, ...extrema, ...soft].sort((a, b) => a.arc - b.arc)
  return { points, cum, features, sharp, sharpIndex }
}

// ---------------------------------------------------------------------------
// Centre line (raster thinning)
// ---------------------------------------------------------------------------

const NEIGHBOR_DX = [0, 1, 1, 1, 0, -1, -1, -1]
const NEIGHBOR_DY = [-1, -1, 0, 1, 1, 1, 0, -1]

function rasterize(contours, resolution) {
  const bounds = boundsOf(contours.map((contour) => contour.points))
  const size = Math.max(bounds.x2 - bounds.x1, bounds.y2 - bounds.y1)
  if (!(size > 1e-6)) return null

  const cell = size / resolution
  const pad = 3
  const width = Math.ceil((bounds.x2 - bounds.x1) / cell) + pad * 2
  const height = Math.ceil((bounds.y2 - bounds.y1) / cell) + pad * 2
  const originX = bounds.x1 - pad * cell
  const originY = bounds.y1 - pad * cell
  const grid = new Uint8Array(width * height)
  const edges = []

  for (const contour of contours) {
    const points = contour.points
    const orient = Math.sign(signedArea(points)) || 1
    const sign = contour.hole ? -orient : orient
    for (let index = 0; index < points.length; index += 1) {
      const a = points[index]
      const b = points[(index + 1) % points.length]
      if (a.y === b.y) continue
      edges.push({ a, b, sign })
    }
  }

  let filled = 0
  for (let row = 0; row < height; row += 1) {
    const y = originY + (row + 0.5) * cell
    const crossings = []
    for (const edge of edges) {
      const { a, b } = edge
      if ((a.y <= y) === (b.y <= y)) continue
      const x = a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x)
      crossings.push({ x, direction: (b.y > a.y ? 1 : -1) * edge.sign })
    }
    crossings.sort((p, q) => p.x - q.x)
    let winding = 0
    for (let index = 0; index < crossings.length - 1; index += 1) {
      winding += crossings[index].direction
      if (winding === 0) continue
      const from = Math.max(0, Math.ceil((crossings[index].x - originX) / cell - 0.5))
      const to = Math.min(width - 1, Math.floor((crossings[index + 1].x - originX) / cell - 0.5))
      for (let column = from; column <= to; column += 1) {
        if (!grid[row * width + column]) filled += 1
        grid[row * width + column] = 1
      }
    }
  }

  if (filled < 4) return null
  return { grid, width, height, cell, originX, originY, size, bounds }
}

function chamferDistance(grid, width, height) {
  const distance = new Float32Array(width * height)
  const far = 1e9
  for (let index = 0; index < grid.length; index += 1) distance[index] = grid[index] ? far : 0

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x
      if (!distance[index]) continue
      distance[index] = Math.min(
        distance[index],
        distance[index - 1] + 3,
        distance[index - width] + 3,
        distance[index - width - 1] + 4,
        distance[index - width + 1] + 4
      )
    }
  }
  for (let y = height - 2; y > 0; y -= 1) {
    for (let x = width - 2; x > 0; x -= 1) {
      const index = y * width + x
      if (!distance[index]) continue
      distance[index] = Math.min(
        distance[index],
        distance[index + 1] + 3,
        distance[index + width] + 3,
        distance[index + width + 1] + 4,
        distance[index + width - 1] + 4
      )
    }
  }
  // In cells, measured from the pixel centre to the outline.
  for (let index = 0; index < distance.length; index += 1) {
    distance[index] = distance[index] ? Math.max(0.5, distance[index] / 3 - 0.5) : 0
  }
  return distance
}

// For every pattern of the eight neighbours (bit k set: neighbour k is ink,
// N first, clockwise) whether a Zhang-Suen pass removes the pixel:
// bit 0 for the first sub-pass, bit 1 for the second.
const THIN_REMOVES = (() => {
  const table = new Uint8Array(256)
  for (let mask = 0; mask < 256; mask += 1) {
    const p = Array.from({ length: 8 }, (_, k) => (mask >> k) & 1)
    const count = p[0] + p[1] + p[2] + p[3] + p[4] + p[5] + p[6] + p[7]
    if (count < 2 || count > 6) continue
    let transitions = 0
    for (let k = 0; k < 8; k += 1) if (!p[k] && p[(k + 1) % 8]) transitions += 1
    if (transitions !== 1) continue
    // p[0]=N p[2]=E p[4]=S p[6]=W
    if (!((p[0] && p[2] && p[4]) || (p[2] && p[4] && p[6]))) table[mask] |= 1
    if (!((p[0] && p[2] && p[6]) || (p[0] && p[4] && p[6]))) table[mask] |= 2
  }
  return table
})()

function thin(source, width, height) {
  const image = Uint8Array.from(source)
  let active = new Int32Array(image.length)
  let activeCount = 0
  for (let index = 0; index < image.length; index += 1) if (image[index]) active[activeCount++] = index
  const neighborOffsets = NEIGHBOR_DX.map((dx, k) => NEIGHBOR_DY[k] * width + dx)
  const [o0, o1, o2, o3, o4, o5, o6, o7] = neighborOffsets
  const remove = new Int32Array(activeCount)
  let changed = true

  while (changed) {
    changed = false
    for (let step = 0; step < 2; step += 1) {
      const bit = step + 1
      let removeCount = 0
      for (let at = 0; at < activeCount; at += 1) {
        const index = active[at]
        const mask = image[index + o0] | (image[index + o1] << 1) | (image[index + o2] << 2) | (image[index + o3] << 3) |
          (image[index + o4] << 4) | (image[index + o5] << 5) | (image[index + o6] << 6) | (image[index + o7] << 7)
        if (THIN_REMOVES[mask] & bit) remove[removeCount++] = index
      }
      if (removeCount) {
        changed = true
        for (let at = 0; at < removeCount; at += 1) image[remove[at]] = 0
        let kept = 0
        for (let at = 0; at < activeCount; at += 1) if (image[active[at]]) active[kept++] = active[at]
        activeCount = kept
      }
    }
  }

  // Remove staircase pixels so every chain pixel has exactly two neighbours.
  for (let at = 0; at < activeCount; at += 1) {
    const index = active[at]
    if (!image[index]) continue
    const p = neighborOffsets.map((offset) => image[index + offset])
    const count = p[0] + p[1] + p[2] + p[3] + p[4] + p[5] + p[6] + p[7]
    if (count < 2) continue
    // Count 8-connected groups of neighbours around the ring.
    let groups = 0
    for (let k = 0; k < 8; k += 1) {
      if (!p[k]) continue
      const previous = p[(k + 7) % 8]
      // An orthogonal neighbour also touches the orthogonal two steps back
      // (e.g. N and E are diagonal neighbours of each other).
      const skip = k % 2 === 0 && !previous && p[(k + 6) % 8]
      if (!previous && !skip) groups += 1
    }
    // Keep the centre of a "+" (removing it would open a hole).
    if (p[0] && p[2] && p[4] && p[6]) continue
    if (groups <= 1) image[index] = 0
  }

  return image
}

function neighborsOf(image, width, index) {
  const result = []
  for (let k = 0; k < 8; k += 1) {
    const neighbor = index + NEIGHBOR_DY[k] * width + NEIGHBOR_DX[k]
    if (image[neighbor]) result.push(neighbor)
  }
  return result
}

function chainLength(pixels, width) {
  let length = 0
  for (let index = 1; index < pixels.length; index += 1) {
    const dx = (pixels[index] % width) - (pixels[index - 1] % width)
    const dy = Math.floor(pixels[index] / width) - Math.floor(pixels[index - 1] / width)
    length += Math.hypot(dx, dy)
  }
  return length
}

function median(values) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

function extractGraph(image, width, distance, kept = null) {
  const degree = new Uint8Array(image.length)
  const skeletonPixels = []
  for (let index = 0; index < image.length; index += 1) {
    if (!image[index]) continue
    skeletonPixels.push(index)
    degree[index] = neighborsOf(image, width, index).length
  }

  const nodeOf = new Int32Array(image.length).fill(-1)
  const nodes = []
  for (const index of skeletonPixels) {
    if (degree[index] === 2 || nodeOf[index] >= 0) continue
    const node = { id: nodes.length, pixels: [index] }
    nodeOf[index] = node.id
    if (degree[index] >= 3) {
      const stack = [index]
      while (stack.length) {
        const current = stack.pop()
        for (const neighbor of neighborsOf(image, width, current)) {
          if (degree[neighbor] >= 3 && nodeOf[neighbor] < 0) {
            nodeOf[neighbor] = node.id
            node.pixels.push(neighbor)
            stack.push(neighbor)
          }
        }
      }
    }
    nodes.push(node)
  }

  const visited = new Uint8Array(image.length)
  const branches = []
  const directSeen = new Set()

  for (const node of nodes) {
    if (degree[node.pixels[0]] === 0) {
      branches.push({ a: node.id, b: node.id, pixels: [node.pixels[0]], closed: false })
      continue
    }
    for (const pixel of node.pixels) {
      for (const neighbor of neighborsOf(image, width, pixel)) {
        if (nodeOf[neighbor] === node.id) continue
        if (nodeOf[neighbor] >= 0) {
          const key = pixel < neighbor ? `${pixel}:${neighbor}` : `${neighbor}:${pixel}`
          if (directSeen.has(key)) continue
          directSeen.add(key)
          branches.push({ a: node.id, b: nodeOf[neighbor], pixels: [pixel, neighbor], closed: false })
          continue
        }
        if (visited[neighbor]) continue
        const path = [pixel, neighbor]
        visited[neighbor] = 1
        let previous = pixel
        let current = neighbor
        let endNode = -1
        for (let guard = 0; guard < image.length; guard += 1) {
          const next = neighborsOf(image, width, current).find((candidate) => candidate !== previous)
          if (next === undefined) break
          if (nodeOf[next] >= 0) {
            path.push(next)
            endNode = nodeOf[next]
            break
          }
          if (visited[next]) break
          visited[next] = 1
          path.push(next)
          previous = current
          current = next
        }
        if (endNode < 0) continue
        if (endNode === node.id && path.length <= 4) continue
        branches.push({ a: node.id, b: endNode, pixels: path, closed: endNode === node.id })
      }
    }
  }

  // Rings without any junction (the centre line of an "o").
  for (const index of skeletonPixels) {
    if (degree[index] !== 2 || visited[index]) continue
    const path = [index]
    visited[index] = 1
    let previous = -1
    let current = index
    for (let guard = 0; guard < image.length; guard += 1) {
      const next = neighborsOf(image, width, current).find((candidate) => candidate !== previous && !visited[candidate])
      if (next === undefined) break
      visited[next] = 1
      path.push(next)
      previous = current
      current = next
    }
    const node = { id: nodes.length, pixels: [index] }
    nodes.push(node)
    branches.push({ a: node.id, b: node.id, pixels: path, closed: true })
  }

  return pruneGraph(nodes, branches, width, distance, kept)
}

// kept(pixel): free ends that are never pruned (the arms a cut loop leaves).
function pruneGraph(nodes, initialBranches, width, distance, kept = null) {
  let branches = initialBranches.map((branch) => ({ ...branch, alive: true }))
  // Free ends of the spurs that get dropped: the glyph does have a (small)
  // stroke end there, it just is not part of the centre line.
  const pruned = []
  const radiusOf = (branch) => median(branch.pixels.map((pixel) => distance[pixel]))

  for (let round = 0; round < 12; round += 1) {
    const incident = new Map()
    branches.forEach((branch, index) => {
      if (!branch.alive) return
      for (const end of branch.a === branch.b ? [branch.a] : [branch.a, branch.b]) {
        if (!incident.has(end)) incident.set(end, [])
        incident.get(end).push(index)
      }
    })

    // 1. Drop serif-like spurs: short terminal branches hanging off a junction
    //    that are much thinner than the stroke they hang off, or that barely
    //    leave the junction's inscribed disc.
    const drop = []
    branches.forEach((branch, index) => {
      if (!branch.alive || branch.closed || branch.a === branch.b) return
      const degreeA = incident.get(branch.a)?.length ?? 0
      const degreeB = incident.get(branch.b)?.length ?? 0
      let junction = null
      if (degreeA === 1 && degreeB >= 3) junction = branch.b
      else if (degreeB === 1 && degreeA >= 3) junction = branch.a
      if (junction === null) return

      const others = incident.get(junction).filter((other) => other !== index)
      const reference = Math.max(
        ...others.map((other) => radiusOf(branches[other])),
        ...nodes[junction].pixels.map((pixel) => distance[pixel])
      )
      const ordered = branch.b === junction ? [...branch.pixels].reverse() : branch.pixels
      const length = chainLength(ordered, width)
      const outer = []
      let travelled = 0
      for (let step = 1; step < ordered.length; step += 1) {
        const dx = (ordered[step] % width) - (ordered[step - 1] % width)
        const dy = Math.floor(ordered[step] / width) - Math.floor(ordered[step - 1] / width)
        travelled += Math.hypot(dx, dy)
        if (travelled > reference) outer.push(distance[ordered[step]])
      }
      const outerRadius = outer.length ? outer.reduce((sum, value) => sum + value, 0) / outer.length : 0
      const stub = length < reference * 1.5 + 1.5
      const serif = length < reference * 3.6 + 1.5 && outerRadius < reference * 0.55
      // A stroke that crosses another one and ends on both sides of it (the
      // tail of a "Q" through its bowl): the part beyond the crossing
      // continues a free-ended stroke straight on, it is not a spur.
      const heading = (pixels) => {
        const step = Math.min(pixels.length - 1, Math.max(2, Math.round(reference * 1.5)))
        const dx = (pixels[step] % width) - (pixels[0] % width)
        const dy = Math.floor(pixels[step] / width) - Math.floor(pixels[0] / width)
        const length = Math.hypot(dx, dy) || 1
        return { x: dx / length, y: dy / length }
      }
      // Free-ended strokes at this junction, or one short step away (a
      // crossing thins into two junctions joined by a stretch of the bowl).
      const freeHeadings = (node, exclude, depth) => (incident.get(node) ?? []).flatMap((other) => {
        if (other === exclude || other === index) return []
        const branchOther = branches[other]
        if (!branchOther.alive || branchOther.closed || branchOther.a === branchOther.b) return []
        const far = branchOther.a === node ? branchOther.b : branchOther.a
        const pixels = branchOther.a === node ? branchOther.pixels : [...branchOther.pixels].reverse()
        if ((incident.get(far)?.length ?? 0) === 1) return pixels.length >= 4 ? [heading(pixels)] : []
        if (depth > 0 && pixels.length < reference * 3 + 2) return freeHeadings(far, other, depth - 1)
        return []
      })
      const crossing = length > reference * 1.2 &&
        freeHeadings(junction, index, 1).some((h) => {
          const a = heading(ordered)
          return a.x * h.x + a.y * h.y < -0.85
        })
      if ((stub || serif) && !crossing && !(kept && length > reference * 0.8 && kept(ordered[ordered.length - 1]))) {
        drop.push(index)
        pruned.push(ordered[ordered.length - 1])
      }
    })

    for (const index of drop) branches[index].alive = false

    // 2. Merge chains through nodes that are left with exactly two branches.
    const live = new Map()
    branches.forEach((branch, index) => {
      if (!branch.alive) return
      for (const end of branch.a === branch.b ? [branch.a] : [branch.a, branch.b]) {
        if (!live.has(end)) live.set(end, [])
        live.get(end).push(index)
      }
    })
    let merged = false
    for (const [nodeId, list] of live) {
      if (list.length !== 2) continue
      const [firstIndex, secondIndex] = list
      const first = branches[firstIndex]
      const second = branches[secondIndex]
      if (!first.alive || !second.alive || first.closed || second.closed) continue
      if (first.a === first.b || second.a === second.b) continue
      const firstPixels = first.b === nodeId ? first.pixels : [...first.pixels].reverse()
      const firstStart = first.b === nodeId ? first.a : first.b
      const secondPixels = second.a === nodeId ? second.pixels : [...second.pixels].reverse()
      const secondEnd = second.a === nodeId ? second.b : second.a
      const joined = secondPixels[0] === firstPixels[firstPixels.length - 1]
        ? [...firstPixels, ...secondPixels.slice(1)]
        : [...firstPixels, ...secondPixels]
      first.alive = false
      second.alive = false
      branches.push({ a: firstStart, b: secondEnd, pixels: joined, closed: firstStart === secondEnd, alive: true })
      merged = true
      break
    }

    if (!drop.length && !merged) break
    if (merged) round -= 1
    branches = branches.filter((branch) => branch.alive)
    if (branches.length > 4000) break
  }

  return { branches: branches.filter((branch) => branch.alive), pruned }
}

// Builds the centre line of a glyph.
//   contours: [{ points, hole }] closed polylines of the whole glyph
// Returns null when the glyph is too small / degenerate to thin.
export function buildSkeleton(contours, overrides = {}) {
  const options = { ...DEFAULTS, ...overrides }
  const usable = contours.filter((contour) => contour.points.length >= 3)
  if (!usable.length) return null
  const raster = rasterize(usable, options.resolution)
  if (!raster) return null

  const { grid, width, height, cell, originX, originY, size } = raster
  const distance = chamferDistance(grid, width, height)
  const thinned = thin(grid, width, height)
  // An arm left by cutting a loop open ends at the cut: it is a stroke of its
  // own (one the other glyph may lack), not a spur, however short.
  const keepPoints = (options.keepTips ?? []).map((point) => ({
    x: (point.x - originX) / cell - 0.5,
    y: (point.y - originY) / cell - 0.5,
    reach: (point.reach ?? 0) / cell + 2
  }))
  const kept = keepPoints.length
    ? (pixel) => keepPoints.some((point) => Math.hypot((pixel % width) - point.x, Math.floor(pixel / width) - point.y) < point.reach)
    : null
  const { branches: rawBranches, pruned } = extractGraph(thinned, width, distance, kept)
  if (!rawBranches.length) return null

  const toWorld = (pixel) => ({
    x: originX + ((pixel % width) + 0.5) * cell,
    y: originY + (Math.floor(pixel / width) + 0.5) * cell
  })

  // How many branch ends meet at each graph node: 1 means a free stroke end.
  const incidence = new Map()
  for (const branch of rawBranches) {
    if (branch.pixels.length < 2) continue
    for (const end of [branch.a, branch.b]) incidence.set(end, (incidence.get(end) ?? 0) + 1)
  }

  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  const branches = rawBranches.map((branch, id) => {
    let pixels = branch.pixels
    let points = pixels.map(toWorld)
    const open = !branch.closed && branch.a !== branch.b
    let terminalStart = open && incidence.get(branch.a) === 1
    let terminalEnd = open && incidence.get(branch.b) === 1
    const first = points[0]
    const last = points[points.length - 1]
    const dx = last.x - first.x
    const dy = last.y - first.y
    // Canonical direction: top to bottom, or left to right for flat strokes.
    if (!branch.closed && (Math.abs(dy) >= Math.abs(dx) ? dy < 0 : dx < 0)) {
      pixels = [...pixels].reverse()
      points = [...points].reverse()
      ;[terminalStart, terminalEnd] = [terminalEnd, terminalStart]
    }
    const radii = pixels.map((pixel) => distance[pixel] * cell)
    const along = [0]
    for (let index = 1; index < points.length; index += 1) {
      along.push(along[index - 1] + Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y))
    }
    const length = along[along.length - 1]
    const radius = Math.max(median(radii), cell * 0.5)
    points.forEach((point, index) => {
      const r = Math.min(radii[index], radius * 1.5)
      if (point.x - r < x1) x1 = point.x - r
      if (point.y - r < y1) y1 = point.y - r
      if (point.x + r > x2) x2 = point.x + r
      if (point.y + r > y2) y2 = point.y + r
    })
    let middle = 0
    while (middle < along.length - 1 && along[middle] < length / 2) middle += 1
    const start = points[0]
    const end = points[points.length - 1]
    const spanLength = Math.hypot(end.x - start.x, end.y - start.y)
    return {
      id,
      closed: Boolean(branch.closed),
      points,
      radii,
      along,
      length,
      radius,
      start,
      end,
      middle: points[middle],
      terminalStart,
      terminalEnd,
      direction: branch.closed || spanLength < 1e-9
        ? null
        : { x: (end.x - start.x) / spanLength, y: (end.y - start.y) / spanLength }
    }
  })

  const frameWidth = Math.max(x2 - x1, cell)
  const frameHeight = Math.max(y2 - y1, cell)
  const frame = {
    cx: (x1 + x2) / 2,
    cy: (y1 + y2) / 2,
    sx: Math.max(frameWidth, frameHeight * 0.35),
    sy: Math.max(frameHeight, frameWidth * 0.35)
  }

  // Free stroke ends, with the direction the stroke is heading when it stops.
  const terminals = []
  for (const branch of branches) {
    const count = branch.points.length
    if (count < 2) continue
    const back = Math.min(count - 1, 8)
    const tipAt = (tip, inner) => {
      const length = Math.hypot(tip.x - inner.x, tip.y - inner.y) || 1
      terminals.push({
        branch: branch.id,
        point: tip,
        radius: branch.radius,
        direction: { x: (tip.x - inner.x) / length, y: (tip.y - inner.y) / length }
      })
    }
    if (branch.terminalStart) tipAt(branch.points[0], branch.points[back])
    if (branch.terminalEnd) tipAt(branch.points[count - 1], branch.points[count - 1 - back])
  }

  return { branches, terminals, prunedTips: pruned.map(toWorld), frame, cell, size, bounds: { x1, y1, x2, y2 } }
}

export function normalizeToFrame(point, frame) {
  return { x: (point.x - frame.cx) / frame.sx + 0.5, y: (point.y - frame.cy) / frame.sy + 0.5 }
}

// Describes one outline point relative to the centre line.
export function describePoint(point, skeleton, fallbackFrame) {
  if (!skeleton) {
    const normalized = normalizeToFrame(point, fallbackFrame)
    return { branch: -1, t: 0.5, radius: 1, foot: point, footNorm: normalized, pointNorm: normalized, offset: { x: 0, y: 0 } }
  }

  let best = null
  let bestDistance = Infinity
  for (const branch of skeleton.branches) {
    for (let index = 0; index < branch.points.length; index += 1) {
      const candidate = branch.points[index]
      const dx = candidate.x - point.x
      const dy = candidate.y - point.y
      const distance = dx * dx + dy * dy
      if (distance < bestDistance) {
        bestDistance = distance
        best = { branch, index }
      }
    }
  }

  const foot = best.branch.points[best.index]
  const radius = best.branch.radius
  return {
    branch: best.branch.id,
    t: best.branch.length > 0 ? best.branch.along[best.index] / best.branch.length : 0.5,
    radius,
    foot,
    footNorm: normalizeToFrame(foot, skeleton.frame),
    pointNorm: normalizeToFrame(point, skeleton.frame),
    offset: { x: (point.x - foot.x) / radius, y: (point.y - foot.y) / radius }
  }
}

// Analyses a whole glyph: centre line plus skeleton-relative features for
// every contour. contours: [{ points, hole }].
export function analyzeGlyph(contours, overrides = {}) {
  const cleaned = contours.map((contour) => ({
    points: dedupePoints(contour.points),
    hole: Boolean(contour.hole),
    curves: contour.curves ?? null
  }))
  const bounds = boundsOf(cleaned.map((contour) => contour.points))
  const size = Math.max(bounds.x2 - bounds.x1, bounds.y2 - bounds.y1)
  let skeleton = null
  try {
    skeleton = Number.isFinite(size) && size > 0 ? buildSkeleton(cleaned, overrides) : null
  } catch {
    skeleton = null
  }
  const fallbackFrame = {
    cx: (bounds.x1 + bounds.x2) / 2,
    cy: (bounds.y1 + bounds.y2) / 2,
    sx: Math.max(bounds.x2 - bounds.x1, (bounds.y2 - bounds.y1) * 0.35, 1e-6),
    sy: Math.max(bounds.y2 - bounds.y1, (bounds.x2 - bounds.x1) * 0.35, 1e-6)
  }

  return {
    size,
    skeleton,
    frame: skeleton?.frame ?? fallbackFrame,
    contours: cleaned.map((contour) => {
      const detected = detectCorners(contour.points, { size, hole: contour.hole, ...overrides })
      // Vertices of an opened loop are analysed with the gap held open (so the
      // centre line and corners see a real opening) but drawn closed.
      const moved = detected.points.some((point) => point.dx !== undefined)
      const points = moved
        ? detected.points.map((point) => (point.dx === undefined ? point : { ...point, x: point.dx, y: point.dy }))
        : detected.points
      const cum = moved ? cumulativeLengths(points) : detected.cum
      const features = detected.features.map((feature) => ({
        ...feature,
        arc: cum[feature.index],
        point: points[feature.index],
        skeleton: describePoint(feature.point, skeleton, fallbackFrame)
      }))
      return {
        hole: contour.hole,
        curves: contour.curves,
        points,
        cum,
        total: cum[points.length] || 0,
        area: points.length >= 3 ? signedArea(points) : 0,
        features: moved ? features.sort((a, b) => a.arc - b.arc) : features,
        sharp: moved ? detected.sharpIndex.map((index) => cum[index]) : detected.sharp
      }
    })
  }
}

// ---------------------------------------------------------------------------
// Aligning two glyphs before matching
// ---------------------------------------------------------------------------

function skeletonSamples(skeleton, limit = 160) {
  const points = skeleton.branches.flatMap((branch) => branch.points)
  const step = Math.max(1, Math.ceil(points.length / limit))
  return points.filter((_, index) => index % step === 0)
}

// Fits the per-axis scale and offset that lay the centre line of `toGlyph`
// over the centre line of `fromGlyph`: x' = kx * x + ox, y' = ky * y + oy.
// The starting point is the mapping between the two glyphs' own frames (the
// boxes around their centre lines), which is what matching uses by default.
// Each enabled option lets the fit refine that one parameter against the
// centre-line points themselves (trimmed, two-way closest-point fit), so a
// stroke that only one glyph has no longer shifts or stretches the rest.
// options: { xOffset, yOffset, xScale, yScale, samples } (samples: centre-line
// points per glyph the fit looks at, 160 by default)
// Least-squares placement from point pairs [{ source, target }] (source on the
// second glyph, target on the first), starting from `start`. Only the enabled
// parameters move; a scale without its offset turns about the centre of the
// second glyph's own frame.
function placementFromPairs(pairs, start, base, options, frame, size) {
  const fit = { ...start }
  if (pairs.length < 2) return fit
  for (const axis of ['x', 'y']) {
    const offsetOn = axis === 'x' ? options.xOffset : options.yOffset
    const scaleOn = axis === 'x' ? options.xScale : options.yScale
    if (!offsetOn && !scaleOn) continue
    const scaleKey = axis === 'x' ? 'kx' : 'ky'
    const offsetKey = axis === 'x' ? 'ox' : 'oy'
    const center = axis === 'x' ? frame.cx : frame.cy
    const xs = pairs.map((pair) => pair.source[axis])
    const ys = pairs.map((pair) => pair.target[axis])
    const meanX = xs.reduce((sum, value) => sum + value, 0) / xs.length
    const meanY = ys.reduce((sum, value) => sum + value, 0) / ys.length
    let scale = fit[scaleKey]
    const pivotX = offsetOn ? meanX : center
    const pivotY = offsetOn ? meanY : base[scaleKey] * center + base[offsetKey]
    if (scaleOn) {
      let numerator = 0
      let denominator = 0
      for (let index = 0; index < xs.length; index += 1) {
        numerator += (xs[index] - pivotX) * (ys[index] - pivotY)
        denominator += (xs[index] - pivotX) ** 2
      }
      const spread = Math.sqrt(denominator / xs.length)
      if (denominator > 0 && spread * base[scaleKey] > 0.04 * size) {
        scale = Math.max(base[scaleKey] * 0.4, Math.min(base[scaleKey] * 2.5, numerator / denominator))
      }
    }
    fit[scaleKey] = scale
    fit[offsetKey] = pivotY - scale * pivotX
  }
  return fit
}

// Pairs of structural landmarks: stroke ends, junctions and counter centres,
// each matched to the nearest landmark of its kind in the default placement.
function landmarkPairs(fromGlyph, toGlyph, base) {
  const place = (point) => ({ x: base.kx * point.x + base.ox, y: base.ky * point.y + base.oy })
  const reach = (fromGlyph.size || 1) * 0.4
  const pairs = []
  const pairUp = (targets, sources) => {
    const candidates = []
    sources.forEach((source, sourceIndex) => {
      const moved = place(source)
      targets.forEach((target, targetIndex) => {
        const distance = Math.hypot(moved.x - target.x, moved.y - target.y)
        if (distance < reach) candidates.push({ sourceIndex, targetIndex, distance })
      })
    })
    candidates.sort((x, y) => x.distance - y.distance)
    const usedSource = new Set()
    const usedTarget = new Set()
    for (const candidate of candidates) {
      if (usedSource.has(candidate.sourceIndex) || usedTarget.has(candidate.targetIndex)) continue
      usedSource.add(candidate.sourceIndex)
      usedTarget.add(candidate.targetIndex)
      pairs.push({ source: sources[candidate.sourceIndex], target: targets[candidate.targetIndex] })
    }
  }
  const ends = (glyph) => glyph.skeleton.terminals.map((tip) => tip.point)
  const junctions = (glyph) => {
    const tips = new Set(glyph.skeleton.terminals.map((tip) => `${tip.point.x},${tip.point.y}`))
    const seen = new Map()
    for (const branch of glyph.skeleton.branches) {
      if (branch.closed) continue
      for (const point of [branch.start, branch.end]) {
        const key = `${point.x},${point.y}`
        if (!tips.has(key)) seen.set(`${Math.round(point.x / (glyph.skeleton.cell * 3))},${Math.round(point.y / (glyph.skeleton.cell * 3))}`, point)
      }
    }
    return [...seen.values()]
  }
  pairUp(ends(fromGlyph), ends(toGlyph))
  pairUp(junctions(fromGlyph), junctions(toGlyph))
  pairUp(describeHoles(fromGlyph).map((hole) => hole.center), describeHoles(toGlyph).map((hole) => hole.center))
  return pairs
}

// options.method picks what the enabled parameters are fitted on:
//   'closest'   (default) every centre-line point, trimmed closest-point fit
//   'landmarks' matched stroke ends, junctions and counter centres
//   'iterative' the anchors the matching itself finds, refitted a few rounds
//               (done in alignGlyphs; here it starts from 'closest')
// Any other value is 'closest'.
export function fitAlignment(fromGlyph, toGlyph, options = {}) {
  const a = fromGlyph.frame
  const b = toGlyph.baseFrame ?? toGlyph.frame
  const base = {
    kx: a.sx / b.sx,
    ky: a.sy / b.sy,
    ox: a.cx - (a.sx / b.sx) * b.cx,
    oy: a.cy - (a.sy / b.sy) * b.cy
  }
  const enabled = Boolean(options.xOffset || options.yOffset || options.xScale || options.yScale)
  if (!enabled || !fromGlyph.skeleton || !toGlyph.skeleton) return { ...base, fitted: false }

  if (options.method === 'landmarks') {
    const pairs = landmarkPairs(fromGlyph, toGlyph, base)
    if (pairs.length < 2) return { ...base, fitted: false, method: options.method }
    const fit = placementFromPairs(pairs, base, base, options, b, fromGlyph.size || 1)
    if (![fit.kx, fit.ky, fit.ox, fit.oy].every(Number.isFinite)) return { ...base, fitted: false }
    return { ...fit, fitted: true, method: options.method, pairs: pairs.length }
  }

  const target = skeletonSamples(fromGlyph.skeleton, options.samples ?? 160)
  const source = skeletonSamples(toGlyph.skeleton, options.samples ?? 160)
  if (target.length < 4 || source.length < 4) return { ...base, fitted: false }

  const fit = { ...base }
  const nearest = (point, cloud) => {
    let best = cloud[0]
    let bestDistance = Infinity
    for (const candidate of cloud) {
      const distance = (candidate.x - point.x) ** 2 + (candidate.y - point.y) ** 2
      if (distance < bestDistance) {
        bestDistance = distance
        best = candidate
      }
    }
    return { point: best, distance: bestDistance }
  }
  const solveAxis = (pairs, axis, offsetOn, scaleOn, scale, offset, sourceCenter, baseScale) => {
    if (!offsetOn && !scaleOn) return { scale, offset }
    const count = pairs.length
    const xs = pairs.map((pair) => pair.source[axis])
    const ys = pairs.map((pair) => pair.target[axis])
    const meanX = xs.reduce((sum, value) => sum + value, 0) / count
    const meanY = ys.reduce((sum, value) => sum + value, 0) / count
    let nextScale = scale
    if (scaleOn) {
      // With the offset free the scale turns about the mean of the pairs,
      // otherwise about the centre of the glyph's own frame.
      const pivotX = offsetOn ? meanX : sourceCenter
      const pivotY = offsetOn ? meanY : scale * sourceCenter + offset
      let numerator = 0
      let denominator = 0
      for (let index = 0; index < count; index += 1) {
        numerator += (xs[index] - pivotX) * (ys[index] - pivotY)
        denominator += (xs[index] - pivotX) ** 2
      }
      // A single upright or level stroke says nothing about scale along it.
      const spread = Math.sqrt(denominator / count)
      if (spread > 1e-6 && denominator > 0 && spread * baseScale > 0.04 * (fromGlyph.size || 1)) {
        nextScale = Math.max(baseScale * 0.4, Math.min(baseScale * 2.5, numerator / denominator))
      }
      if (!offsetOn) return { scale: nextScale, offset: pivotY - nextScale * pivotX }
    }
    return { scale: nextScale, offset: meanY - nextScale * meanX }
  }

  // How badly the two centre lines overlap under a candidate placement: the
  // closest-point distance both ways, ignoring the worst quarter of each (the
  // strokes only one glyph has).
  const sourceCount = source.length
  const targetCount = target.length
  const targetX = Float64Array.from(target, (point) => point.x)
  const targetY = Float64Array.from(target, (point) => point.y)
  const movedDistances = new Float64Array(sourceCount)
  const targetDistances = new Float64Array(targetCount)
  // Squared x and y distance of every moved source point to every target
  // point. The search moves one axis at a time, so the other axis' table
  // stays as it is from one candidate to the next.
  const squaresX = new Float64Array(sourceCount * targetCount)
  const squaresY = new Float64Array(sourceCount * targetCount)
  const tableOf = { x: [NaN, NaN], y: [NaN, NaN] }
  const fillSquares = (table, key, axis, coordinates, scale, offset) => {
    if (key[0] === scale && key[1] === offset) return
    key[0] = scale
    key[1] = offset
    for (let index = 0; index < sourceCount; index += 1) {
      const moved = scale * source[index][axis] + offset
      const row = index * targetCount
      for (let other = 0; other < targetCount; other += 1) table[row + other] = (coordinates[other] - moved) ** 2
    }
  }
  // Mean of the closest three quarters of the distances.
  const trimmedMean = (distances, count) => {
    distances.sort()
    const kept = Math.max(1, Math.floor(count * 0.75))
    let sum = 0
    for (let index = 0; index < kept; index += 1) sum += distances[index]
    return sum / kept
  }
  // The search asks for the same placement again whenever a pass leaves an
  // axis as it was.
  const overlapKnown = new Map()
  const overlap = (candidate) => {
    const key = `${candidate.kx} ${candidate.ky} ${candidate.ox} ${candidate.oy}`
    let cost = overlapKnown.get(key)
    if (cost === undefined) {
      cost = overlapOf(candidate)
      overlapKnown.set(key, cost)
    }
    return cost
  }
  const overlapOf = (candidate) => {
    fillSquares(squaresX, tableOf.x, 'x', targetX, candidate.kx, candidate.ox)
    fillSquares(squaresY, tableOf.y, 'y', targetY, candidate.ky, candidate.oy)
    // Nearest target of every moved point, and nearest moved point of every target.
    targetDistances.fill(Infinity)
    for (let index = 0; index < sourceCount; index += 1) {
      const row = index * targetCount
      let nearestTarget = Infinity
      for (let other = 0; other < targetCount; other += 1) {
        const distance = squaresX[row + other] + squaresY[row + other]
        if (distance < nearestTarget) nearestTarget = distance
        if (distance < targetDistances[other]) targetDistances[other] = distance
      }
      movedDistances[index] = Math.sqrt(nearestTarget)
    }
    for (let other = 0; other < targetCount; other += 1) targetDistances[other] = Math.sqrt(targetDistances[other])
    // Leaving the default placement has to pay for itself.
    const stretch = Math.abs(Math.log(candidate.kx / base.kx)) + Math.abs(Math.log(candidate.ky / base.ky))
    return (trimmedMean(movedDistances, sourceCount) + trimmedMean(targetDistances, targetCount)) * (1 + 0.25 * stretch)
  }
  const extent = (points, axis) => {
    const values = points.map((point) => point[axis])
    return { min: Math.min(...values), max: Math.max(...values) }
  }

  // Coarse search first (a closest-point fit alone gets stuck when a glyph has
  // an extra stroke): per axis, try a range of scales and, for each, the
  // offsets that line up the near edge, the middle or the far edge.
  const searchAxis = (axis, offsetOn, scaleOn) => {
    if (!offsetOn && !scaleOn) return
    const scaleKey = axis === 'x' ? 'kx' : 'ky'
    const offsetKey = axis === 'x' ? 'ox' : 'oy'
    const center = axis === 'x' ? b.cx : b.cy
    const from = extent(target, axis)
    const to = extent(source, axis)
    const scales = scaleOn
      ? Array.from({ length: 15 }, (_, index) => base[scaleKey] * 0.45 ** (1 - index / 7))
      : [base[scaleKey]]
    let best = { cost: overlap(fit), scale: fit[scaleKey], offset: fit[offsetKey] }
    for (const scale of scales) {
      const pinned = base[scaleKey] * center + base[offsetKey] - scale * center
      const offsets = offsetOn
        ? [pinned, from.min - scale * to.min, (from.min + from.max) / 2 - (scale * (to.min + to.max)) / 2, from.max - scale * to.max]
        : [pinned]
      for (const offset of offsets) {
        const cost = overlap({ ...fit, [scaleKey]: scale, [offsetKey]: offset })
        if (cost < best.cost - 1e-9) best = { cost, scale, offset }
      }
    }
    fit[scaleKey] = best.scale
    fit[offsetKey] = best.offset
  }
  for (let pass = 0; pass < 2; pass += 1) {
    searchAxis('x', options.xOffset, options.xScale)
    searchAxis('y', options.yOffset, options.yScale)
  }
  const coarse = { ...fit }
  const coarseCost = overlap(coarse)

  for (let iteration = 0; iteration < 12; iteration += 1) {
    const moved = source.map((point) => ({ x: fit.kx * point.x + fit.ox, y: fit.ky * point.y + fit.oy }))
    let pairs = [
      ...moved.map((point, index) => {
        const hit = nearest(point, target)
        return { source: source[index], target: hit.point, distance: hit.distance }
      }),
      ...target.map((point) => {
        const hit = nearest(point, moved)
        return { source: source[moved.indexOf(hit.point)], target: point, distance: hit.distance }
      })
    ]
    pairs.sort((x, y) => x.distance - y.distance)
    pairs = pairs.slice(0, Math.max(4, Math.floor(pairs.length * 0.8)))

    const x = solveAxis(pairs, 'x', options.xOffset, options.xScale, fit.kx, fit.ox, b.cx, base.kx)
    const y = solveAxis(pairs, 'y', options.yOffset, options.yScale, fit.ky, fit.oy, b.cy, base.ky)
    const change = Math.abs(x.scale - fit.kx) + Math.abs(y.scale - fit.ky) +
      (Math.abs(x.offset - fit.ox) + Math.abs(y.offset - fit.oy)) / (fromGlyph.size || 1)
    fit.kx = x.scale
    fit.ox = x.offset
    fit.ky = y.scale
    fit.oy = y.offset
    if (change < 1e-5) break
  }

  if (![fit.kx, fit.ky, fit.ox, fit.oy].every(Number.isFinite) || !(fit.kx > 0) || !(fit.ky > 0)) {
    return { ...base, fitted: false }
  }
  // The refinement must not undo the search.
  if (!(overlap(fit) <= coarseCost)) return { ...coarse, fitted: true }
  return { ...fit, fitted: true }
}

// Makes every later matching step (counters, strokes, corners) compare the
// two glyphs with `toGlyph` laid over `fromGlyph` by fitAlignment. Only the
// frame the second glyph is described in changes; its outlines stay as drawn.
export function alignGlyphs(fromGlyph, toGlyph, options = {}) {
  toGlyph.baseFrame = toGlyph.baseFrame ?? toGlyph.frame
  const describeIn = (alignment) => {
    const frame = {
      cx: (fromGlyph.frame.cx - alignment.ox) / alignment.kx,
      cy: (fromGlyph.frame.cy - alignment.oy) / alignment.ky,
      sx: fromGlyph.frame.sx / alignment.kx,
      sy: fromGlyph.frame.sy / alignment.ky
    }
    toGlyph.frame = frame
    if (toGlyph.skeleton) toGlyph.skeleton.frame = frame
    for (const contour of toGlyph.contours) {
      for (const feature of contour.features) {
        feature.skeleton.footNorm = normalizeToFrame(feature.skeleton.foot, frame)
        feature.skeleton.pointNorm = normalizeToFrame(feature.point, frame)
      }
    }
  }

  let alignment = fitAlignment(fromGlyph, toGlyph, options)
  toGlyph.alignment = alignment
  if (!alignment.fitted && options.method !== 'iterative') return alignment
  if (alignment.fitted) describeIn(alignment)

  if (options.method === 'iterative' && fromGlyph.skeleton && toGlyph.skeleton &&
    (options.xOffset || options.yOffset || options.xScale || options.yScale)) {
    // Match, fit the placement on the matched anchors, describe the glyph in
    // the new placement, match again.
    const b = toGlyph.baseFrame
    const base = {
      kx: fromGlyph.frame.sx / b.sx,
      ky: fromGlyph.frame.sy / b.sy,
      ox: fromGlyph.frame.cx - (fromGlyph.frame.sx / b.sx) * b.cx,
      oy: fromGlyph.frame.cy - (fromGlyph.frame.sy / b.sy) * b.cy
    }
    const anchorPairs = () => {
      const branchMap = matchBranches(fromGlyph.skeleton, toGlyph.skeleton)
      const pairs = []
      const count = Math.min(fromGlyph.contours.length, toGlyph.contours.length)
      for (let index = 0; index < count; index += 1) {
        const from = fromGlyph.contours[index]
        const to = toGlyph.contours[index]
        if (from.hole !== to.hole) continue
        for (const pair of matchFeatures(from.features, to.features, branchMap)) {
          pairs.push({ source: to.features[pair.to].point, target: from.features[pair.from].point })
        }
      }
      return pairs
    }
    let pairs = anchorPairs()
    for (let round = 0; round < 3 && pairs.length >= 4; round += 1) {
      const next = placementFromPairs(pairs, alignment, base, options, b, fromGlyph.size || 1)
      if (![next.kx, next.ky, next.ox, next.oy].every(Number.isFinite) || !(next.kx > 0) || !(next.ky > 0)) break
      const previous = alignment
      describeIn(next)
      const rematched = anchorPairs()
      // A refit that loses anchors has made things worse: keep the last one.
      if (rematched.length < pairs.length) {
        describeIn(previous)
        break
      }
      alignment = { ...next, fitted: true, method: 'iterative', pairs: rematched.length }
      toGlyph.alignment = alignment
      pairs = rematched
    }
  }
  return alignment
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

// Pairs the strokes (centre-line branches) of two glyphs by where they sit in
// the glyph, their direction and their length. Returns Map(fromId -> toId).
export function matchBranches(fromSkeleton, toSkeleton) {
  const result = new Map()
  if (!fromSkeleton || !toSkeleton) return result
  const describe = (skeleton, branch) => ({
    middle: normalizeToFrame(branch.middle, skeleton.frame),
    start: normalizeToFrame(branch.start, skeleton.frame),
    end: normalizeToFrame(branch.end, skeleton.frame),
    length: branch.length / Math.hypot(skeleton.frame.sx, skeleton.frame.sy),
    direction: branch.direction,
    closed: branch.closed
  })
  const fromList = fromSkeleton.branches.map((branch) => describe(fromSkeleton, branch))
  const toList = toSkeleton.branches.map((branch) => describe(toSkeleton, branch))
  const candidates = []

  fromList.forEach((from, fromIndex) => {
    toList.forEach((to, toIndex) => {
      let cost = Math.hypot(from.middle.x - to.middle.x, from.middle.y - to.middle.y) * 2
      cost += Math.abs(from.length - to.length)
      if (from.closed !== to.closed) cost += 1
      else if (from.direction && to.direction) {
        cost += 1 - Math.abs(from.direction.x * to.direction.x + from.direction.y * to.direction.y)
        cost += (
          Math.hypot(from.start.x - to.start.x, from.start.y - to.start.y) +
          Math.hypot(from.end.x - to.end.x, from.end.y - to.end.y)
        ) * 0.5
      }
      candidates.push({ fromIndex, toIndex, cost })
    })
  })
  candidates.sort((a, b) => a.cost - b.cost)
  const usedTo = new Set()
  for (const candidate of candidates) {
    if (candidate.cost > 1.7) break
    if (result.has(fromSkeleton.branches[candidate.fromIndex].id) || usedTo.has(candidate.toIndex)) continue
    usedTo.add(candidate.toIndex)
    result.set(fromSkeleton.branches[candidate.fromIndex].id, toSkeleton.branches[candidate.toIndex].id)
  }
  return result
}

function clampVector(vector, limit) {
  const length = Math.hypot(vector.x, vector.y)
  if (length <= limit || length === 0) return vector
  return { x: (vector.x / length) * limit, y: (vector.y / length) * limit }
}

// Cost of pairing two features by their skeleton-relative descriptors.
export function featureCost(from, to, branchMap = null, overrides = {}) {
  if (from.kind !== to.kind || from.kind === 'soft') return Infinity
  if (from.retracts || to.retracts) return Infinity
  const weights = { ...DEFAULTS.weights, ...(overrides.weights ?? {}) }
  const a = from.skeleton
  const b = to.skeleton
  let cost = 0
  cost += weights.skeleton * Math.hypot(a.footNorm.x - b.footNorm.x, a.footNorm.y - b.footNorm.y)
  cost += weights.position * Math.hypot(a.pointNorm.x - b.pointNorm.x, a.pointNorm.y - b.pointNorm.y)
  cost += weights.out * (1 - (from.out.x * to.out.x + from.out.y * to.out.y))
  if (from.convex !== to.convex) cost += weights.convex
  cost += weights.angle * (Math.abs(from.angle - to.angle) / Math.PI)
  const offsetA = clampVector(a.offset, 3)
  const offsetB = clampVector(b.offset, 3)
  cost += weights.offset * Math.hypot(offsetA.x - offsetB.x, offsetA.y - offsetB.y)
  if (branchMap && branchMap.size && a.branch >= 0 && b.branch >= 0) {
    if (branchMap.get(a.branch) === b.branch) cost += weights.along * Math.abs(a.t - b.t)
    else cost += weights.branch
  }
  return cost
}

// Cyclic, order-preserving matching of two feature lists (both sorted by arc
// position along contours that run in the same direction). Returns
// [{ from, to, cost }] with indices into the two lists.
export function matchFeatures(fromFeatures, toFeatures, branchMap = null, overrides = {}) {
  const threshold = overrides.matchThreshold ?? DEFAULTS.matchThreshold
  const m = fromFeatures.length
  const n = toFeatures.length
  if (!m || !n) return []

  const forced = overrides.forced ?? []
  const isForced = (i, j) => forced.some((pair) => pair.from === fromFeatures[i] && pair.to === toFeatures[j])
  const gain = Array.from({ length: m }, (_, i) => Array.from({ length: n }, (_, j) => {
    if (forced.length && isForced(i, j)) return 10
    if (overrides.allowed && !overrides.allowed(i, j)) return 0
    const cost = featureCost(fromFeatures[i], toFeatures[j], branchMap, overrides)
    const scale = fromFeatures[i].kind === 'corner' ? 1 : 0.6
    return cost < threshold ? (threshold - cost + 0.05) * scale : 0
  }))

  let best = { total: 0, pairs: [] }
  const table = Array.from({ length: m + 1 }, () => new Float64Array(n + 1))

  for (let rotation = 0; rotation < n; rotation += 1) {
    for (let i = 1; i <= m; i += 1) {
      for (let j = 1; j <= n; j += 1) {
        const g = gain[i - 1][(j - 1 + rotation) % n]
        let value = Math.max(table[i - 1][j], table[i][j - 1])
        if (g > 0 && table[i - 1][j - 1] + g > value) value = table[i - 1][j - 1] + g
        table[i][j] = value
      }
    }
    if (table[m][n] <= best.total + 1e-12) continue

    const pairs = []
    let i = m
    let j = n
    while (i > 0 && j > 0) {
      const g = gain[i - 1][(j - 1 + rotation) % n]
      if (g > 0 && Math.abs(table[i][j] - (table[i - 1][j - 1] + g)) < 1e-12) {
        pairs.push({ from: i - 1, to: (j - 1 + rotation) % n })
        i -= 1
        j -= 1
      } else if (table[i - 1][j] >= table[i][j - 1]) i -= 1
      else j -= 1
    }
    best = { total: table[m][n], pairs: pairs.reverse() }
  }

  return best.pairs.map((pair) => ({
    ...pair,
    cost: isForced(pair.from, pair.to) ? 0 : featureCost(fromFeatures[pair.from], toFeatures[pair.to], branchMap, overrides)
  }))
}

// ---------------------------------------------------------------------------
// Glyph structure: which counters / strokes of two glyphs correspond
// ---------------------------------------------------------------------------

function mapBetweenFrames(point, fromFrame, toFrame) {
  const normalized = normalizeToFrame(point, fromFrame)
  return {
    x: toFrame.cx + (normalized.x - 0.5) * toFrame.sx,
    y: toFrame.cy + (normalized.y - 0.5) * toFrame.sy
  }
}

function describeHoles(glyph) {
  return glyph.contours
    .map((contour, index) => ({ contour, index }))
    .filter(({ contour }) => contour.hole && contour.points.length >= 3 && contour.total > 0)
    .map(({ contour, index }) => {
      const bounds = boundsOf([contour.points])
      const center = { x: (bounds.x1 + bounds.x2) / 2, y: (bounds.y1 + bounds.y2) / 2 }
      return {
        index,
        contour,
        center,
        norm: normalizeToFrame(center, glyph.frame),
        width: (bounds.x2 - bounds.x1) / glyph.frame.sx,
        height: (bounds.y2 - bounds.y1) / glyph.frame.sy
      }
    })
}

function nearestVertexIndex(points, target) {
  let best = 0
  let bestDistance = Infinity
  for (let index = 0; index < points.length; index += 1) {
    const dx = points[index].x - target.x
    const dy = points[index].y - target.y
    const distance = dx * dx + dy * dy
    if (distance < bestDistance) {
      bestDistance = distance
      best = index
    }
  }
  return best
}

// Closest point on a closed polyline (on its edges, not only its vertices).
function nearestOnPolyline(points, target) {
  let best = { index: 0, fraction: 0, point: points[0], distance: Infinity }
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]
    const b = points[(index + 1) % points.length]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const lengthSquared = dx * dx + dy * dy
    const fraction = lengthSquared > 0
      ? Math.max(0, Math.min(1, ((target.x - a.x) * dx + (target.y - a.y) * dy) / lengthSquared))
      : 0
    const point = { x: a.x + dx * fraction, y: a.y + dy * fraction }
    const distance = Math.hypot(point.x - target.x, point.y - target.y)
    if (distance < best.distance) best = { index, fraction, point, distance }
  }
  return best
}

// Free stroke ends of `glyph` with nothing comparable in `other`. A stroke that
// both glyphs have must never be picked, however differently it ends (a ball
// terminal against a flat cut, a serif against none), so all of these must
// hold: no stroke end of the other glyph anywhere near the same place in its
// frame, whichever way it is heading; no pruned serif spur there either; the
// stroke was not paired with a stroke of the other glyph; and no stroke of the
// other glyph runs through the same region in a similar direction.
export function unmatchedStrokeEnds(glyph, other, reach = 0.45) {
  if (!glyph.skeleton || !other.skeleton) return []
  const ends = [
    ...other.skeleton.terminals.map((tip) => tip.point),
    ...(other.skeleton.prunedTips ?? [])
  ].map((point) => normalizeToFrame(point, other.frame))
  const paired = new Set()
  // matchBranches maps ids of its first argument to ids of its second.
  for (const [ownId] of matchBranches(glyph.skeleton, other.skeleton)) paired.add(ownId)
  for (const [, ownId] of matchBranches(other.skeleton, glyph.skeleton)) paired.add(ownId)
  const describe = (skeleton, frame, branch) => ({
    middle: normalizeToFrame(branch.middle, frame),
    direction: branch.direction,
    length: branch.length / Math.hypot(frame.sx, frame.sy)
  })
  const others = other.skeleton.branches.map((branch) => describe(other.skeleton, other.frame, branch))

  // Sharp corners that stick out of the other glyph: a stroke that ends at
  // one grows out of that corner (the foot of a "u" out of the corner its
  // stem ends in, where the centre line of a plain stem has no end at all).
  const corners = other.contours.flatMap((contour) => contour.features
    .filter((feature) => feature.kind === 'corner' && feature.convex)
    .map((feature) => normalizeToFrame(feature.point, other.frame)))
  return glyph.skeleton.terminals.filter((tip) => {
    const norm = normalizeToFrame(tip.point, glyph.frame)
    if (ends.some((end) => Math.hypot(end.x - norm.x, end.y - norm.y) < reach)) return false
    if (corners.some((corner) => Math.hypot(corner.x - norm.x, corner.y - norm.y) < 0.2)) return false
    if (paired.has(tip.branch)) return false
    const branch = glyph.skeleton.branches.find((candidate) => candidate.id === tip.branch)
    if (!branch) return false
    // A stroke that grows out of a place where the other glyph's stroke simply
    // ends is that stroke's serif or terminal (a slab foot under a plain
    // stem), however far it reaches: it is morphed, not retracted.
    const startsAtTip = Math.hypot(branch.start.x - tip.point.x, branch.start.y - tip.point.y) <
      Math.hypot(branch.end.x - tip.point.x, branch.end.y - tip.point.y)
    const root = normalizeToFrame(startsAtTip ? branch.end : branch.start, glyph.frame)
    if (ends.some((end) => Math.hypot(end.x - root.x, end.y - root.y) < 0.2)) return false
    const own = describe(glyph.skeleton, glyph.frame, branch)
    return !others.some((candidate) => {
      if (!own.direction || !candidate.direction) return false
      const along = Math.abs(own.direction.x * candidate.direction.x + own.direction.y * candidate.direction.y)
      const ratio = candidate.length / Math.max(own.length, 1e-9)
      return along > 0.7 && ratio > 0.4 && ratio < 2.5 &&
        Math.hypot(own.middle.x - candidate.middle.x, own.middle.y - candidate.middle.y) < 0.3
    })
  })
}

// The stretch of outline that belongs to one free-ended stroke: both of its
// sides and its cap, from where it leaves the junction on one side to where it
// rejoins it on the other. Found by asking, along every contour, which stroke
// of the centre line each outline point is closest to.
function strokeStretch(glyph, tip) {
  const branches = glyph.skeleton.branches
  const nearestBranch = (point) => {
    let best = -1
    let bestDistance = Infinity
    for (const branch of branches) {
      for (const candidate of branch.points) {
        const distance = (candidate.x - point.x) ** 2 + (candidate.y - point.y) ** 2
        if (distance < bestDistance) {
          bestDistance = distance
          best = branch.id
        }
      }
    }
    return best
  }
  const step = Math.max((glyph.size || 1) / 150, 1e-6)
  let found = null

  glyph.contours.forEach((contour, contourIndex) => {
    if (!(contour.total > step * 8)) return
    const count = Math.max(8, Math.min(600, Math.round(contour.total / step)))
    const owned = []
    let closest = -1
    let closestDistance = Infinity
    for (let index = 0; index < count; index += 1) {
      const point = pointAtArc(contour.points, contour.cum, (contour.total * index) / count)
      owned.push(nearestBranch(point) === tip.branch)
      const distance = Math.hypot(point.x - tip.point.x, point.y - tip.point.y)
      if (owned[index] && distance < closestDistance) {
        closestDistance = distance
        closest = index
      }
    }
    if (closest < 0 || (found && found.distance <= closestDistance)) return
    let first = closest
    let last = closest
    let length = 1
    while (length < count && owned[(first - 1 + count) % count]) {
      first = (first - 1 + count) % count
      length += 1
    }
    while (length < count && owned[(last + 1) % count]) {
      last = (last + 1) % count
      length += 1
    }
    if (length >= count * 0.45 || length < 3) return
    // Ends sit half a step outside the run; a sharp vertex there (the crotch
    // where the stroke leaves the junction) is the exact place.
    const snap = (arc) => {
      let best = arc
      let bestDistance = (contour.total / count) * 1.5
      for (const sharp of contour.sharp) {
        const distance = arcDistance(sharp, arc, contour.total)
        if (distance < bestDistance) {
          bestDistance = distance
          best = sharp
        }
      }
      return ((best % contour.total) + contour.total) % contour.total
    }
    found = {
      distance: closestDistance,
      contour: contourIndex,
      start: snap((contour.total * (first - 0.5)) / count),
      end: snap((contour.total * (last + 0.5)) / count)
    }
  })
  return found
}

// A stroke that only one of the two glyphs has (the arch of a two-storey "a"
// against a one-storey one, the stub left when a loop is opened) cannot be
// laid on anything. Its stretch of outline is marked to shrink into the point
// where it meets the rest of the glyph, and its corners are kept out of the
// matching, so the other outline is not bent to follow it. Returns what was
// marked: [{ side, contour, start, end, tip }].
export function markUnmatchedStrokes(fromGlyph, toGlyph) {
  const marked = []
  for (const [side, glyph, other] of [['from', fromGlyph, toGlyph], ['to', toGlyph, fromGlyph]]) {
    for (const contour of glyph.contours) {
      contour.detours = []
      for (const feature of contour.features) feature.retracts = false
    }
    if (!glyph.skeleton || !other.skeleton) continue
    const total = glyph.skeleton.branches.reduce((sum, branch) => sum + branch.length, 0)
    for (const tip of unmatchedStrokeEnds(glyph, other)) {
      const branch = glyph.skeleton.branches.find((candidate) => candidate.id === tip.branch)
      // Never the main stroke of a glyph, and never a stroke that is all there is.
      if (!branch || glyph.skeleton.branches.length < 2 || branch.length > total * 0.5) continue
      // Short ends are too easily a matter of how the centre line was pruned
      // (a tail or a stem top that the other glyph has as a serif); those are
      // left to the ordinary matching.
      if (branch.length < (glyph.size || 1) * 0.22) continue
      const stretch = strokeStretch(glyph, tip)
      if (!stretch) continue
      const contour = glyph.contours[stretch.contour]
      const length = spanLength(stretch.start, stretch.end, contour.total)
      if (!(length > 0) || length > contour.total * 0.5) continue
      const inside = (arc) => {
        let offset = arc - stretch.start
        if (offset < 0) offset += contour.total
        return offset > 1e-6 && offset < length - 1e-6
      }
      if (contour.detours.some((detour) => inside(detour.start) || inside(detour.end))) continue
      contour.detours.push({ start: stretch.start, end: stretch.end })
      for (const feature of contour.features) {
        if (inside(feature.arc)) feature.retracts = true
      }
      marked.push({ side, contour: stretch.contour, start: stretch.start, end: stretch.end, tip: tip.point })
    }
  }
  return marked
}

// The cut that mirrors a free stroke end splits the loop in two arms: the one
// behind the cut runs on into that stroke end, the one ahead of it (from the
// cut on to where the loop meets the rest of the glyph) is left with nothing
// to lie on and has to shrink away into that junction, a hook that grows out
// of the middle of the glyph (the lower loop of a two-storey "g" against the
// tail of a one-storey one, torn at the lower left with the left side of the
// loop dangling from the link). So the cut moves ahead along the loop's
// centre line to the junction: the whole loop then unrolls into the other
// glyph's stroke and nothing is left over. Not when a second free end of the
// other glyph meets the first at the cut (the open top of a "4"): there both
// arms are strokes of the other glyph and the cut is where they part. Nor
// when the arm ahead is most of the loop (the stem of a "4" that stops short
// under a closed top): only a stub, up to this share of the loop's centre
// line, is given to the stroke behind the cut.
const STUB_SHARE = 0.35
// What a cut that lies along the stroke end it mirrors (within 30 degrees),
// instead of across it, costs: as much as being this share of the glyph's
// size further off.
const ACROSS_COST = 0.25
// A turn of the centre line this sharp (radians, over a stroke width and a
// half each way) is a corner of the loop.
const CORNER_TURN = 1.1
// How far ahead of the cut such a corner is looked for, in half stroke widths.
const CORNER_REACH = 3.5
function cutAtJunction(glyph, other, hole, best, candidates, tips, gap) {
  const skeleton = glyph.skeleton
  if (!skeleton) return best
  const size = glyph.size || 1
  const middleOf = (candidate) => ({ x: (candidate.a.x + candidate.b.x) / 2, y: (candidate.a.y + candidate.b.y) / 2 })
  const cut = middleOf(best)
  const locate = (point) => {
    let found = null
    for (const branch of skeleton.branches) {
      for (let index = 0; index < branch.points.length; index += 1) {
        const distance = (branch.points[index].x - point.x) ** 2 + (branch.points[index].y - point.y) ** 2
        if (!found || distance < found.distance) found = { branch, index, distance }
      }
    }
    return found
  }
  const at = locate(cut)
  if (!at || at.branch.points.length < 3) return best
  const { branch } = at
  const last = branch.points.length - 1
  const before = branch.points[Math.max(0, at.index - 4)]
  const after = branch.points[Math.min(last, at.index + 4)]
  const length = Math.hypot(after.x - before.x, after.y - before.y)
  if (!(length > 0)) return best
  // Which way along the centre line the other glyph's stroke end is heading.
  const heading = ((after.x - before.x) * best.tip.direction.x + (after.y - before.y) * best.tip.direction.y) / length
  if (Math.abs(heading) < 0.3) return best
  const forward = heading > 0
  const step = forward ? 1 : -1
  // The arm ahead ends where the centre line turns a corner (the eye of an
  // "e" where its arc comes down onto the bar: no stroke leaves there, but
  // the arc ends and the bar begins) or, failing that, at the junction the
  // centre line runs into.
  const span = Math.max(3, Math.round((branch.radius * 1.5) / Math.max(skeleton.cell, 1e-9)))
  const turnAt = (index) => {
    const a = branch.points[index - span]
    const b = branch.points[index]
    const c = branch.points[index + span]
    if (!a || !c) return 0
    const u = Math.hypot(b.x - a.x, b.y - a.y)
    const v = Math.hypot(c.x - b.x, c.y - b.y)
    if (!(u > 0) || !(v > 0)) return 0
    return Math.acos(Math.max(-1, Math.min(1, ((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)) / (u * v))))
  }
  let end = forward ? last : 0
  let corner = false
  for (let index = at.index + step * span; index > 0 && index < last; index += step) {
    if (turnAt(index) < CORNER_TURN) continue
    // The sharpest point of the turn.
    while (index + step > 0 && index + step < last && turnAt(index + step) > turnAt(index)) index += step
    end = index
    corner = true
    break
  }
  if (!corner) {
    // Only to where other strokes meet this one: a centre line that ends
    // free there is no arm of a loop, and a ring on its own has no junction
    // at all (its centre line merely starts and stops somewhere).
    const meets = (point) => Math.hypot(point.x - branch.points[end].x, point.y - branch.points[end].y) < skeleton.cell * 3
    if (!skeleton.branches.some((candidate) => candidate !== branch && (meets(candidate.start) || meets(candidate.end)))) return best
  }
  // A second free end of the other glyph that lands on this arm is the
  // stroke the arm becomes. (One that lands beyond it, the middle arm of an
  // "E" on the bar of an "e", is the end of the stroke there.)
  const onArm = (index) => (forward ? index > at.index && index < end : index < at.index && index > end)
  for (const tip of tips) {
    if (tip === best.tip) continue
    const target = mapBetweenFrames(tip.point, other.frame, glyph.frame)
    if (Math.hypot(target.x - cut.x, target.y - cut.y) / size >= 0.25) continue
    const where = locate(target)
    if (where.branch === branch && onArm(where.index)) return best
  }
  // A corner is where the arm ends only when the other glyph ends the stroke
  // beyond it there as well (the middle arm of the "E" on the bar): without
  // such an end the centre line merely bends, and the stroke runs on round
  // the bend (the apex of a "4" over a stem that stops short).
  if (corner) {
    const beyondCorner = (index) => (forward ? index >= end : index <= end)
    const ends = tips.some((tip) => {
      if (tip === best.tip) return false
      const target = mapBetweenFrames(tip.point, other.frame, glyph.frame)
      if (Math.hypot(target.x - branch.points[end].x, target.y - branch.points[end].y) / size >= 0.25) return false
      const where = locate(target)
      return where.branch === branch && beyondCorner(where.index)
    })
    if (!ends) return best
    // And only a corner close ahead, where what is left of the arm is a
    // stub: further off the arm is a stroke of its own that the other glyph
    // may simply not have (the stem of a "4" above a top left open).
    if (Math.abs(branch.along[end] - branch.along[at.index]) > branch.radius * CORNER_REACH) return best
  }
  // Up to there, with room for the gap the cut is held open by: across this
  // arm where it ends (the candidates beyond lie on the centre lines of the
  // strokes it meets).
  const clear = gap / 2
  const room = Math.abs(branch.along[end] - branch.along[at.index]) - clear
  if (room < gap || room > branch.length * STUB_SHARE) return best

  if (corner) {
    // Across the end of the arm, in line with the stroke it turns into: from
    // the counter's own corner there, back along that stroke's direction, to
    // the outline. (The nearest outline from that corner is the other
    // stroke's far side.)
    const beyond = branch.points[Math.max(0, Math.min(last, end + step * span))]
    const along = Math.hypot(beyond.x - branch.points[end].x, beyond.y - branch.points[end].y)
    const b = nearestOnPolyline(hole.contour.points, branch.points[end]).point
    if (along > 0) {
      const ray = { x: -(beyond.x - branch.points[end].x) / along, y: -(beyond.y - branch.points[end].y) / along }
      let hit = null
      glyph.contours.forEach((contour, index) => {
        if (contour.hole || contour.points.length < 3 || !(contour.total > gap * 6)) return
        const points = contour.points
        for (let k = 0; k < points.length; k += 1) {
          const p = points[k]
          const q = points[(k + 1) % points.length]
          const ex = q.x - p.x
          const ey = q.y - p.y
          const den = ray.x * ey - ray.y * ex
          if (Math.abs(den) < 1e-12) continue
          const t = ((p.x - b.x) * ey - (p.y - b.y) * ex) / den
          const u = ((p.x - b.x) * ray.y - (p.y - b.y) * ray.x) / den
          if (t > 1e-6 && u >= 0 && u <= 1 && (!hit || t < hit.thickness)) hit = { outer: index, a: { x: b.x + ray.x * t, y: b.y + ray.y * t }, thickness: t }
        }
      })
      if (hit && hit.thickness < branch.radius * 4) return { ...best, ...hit, b }
    }
  }

  // How far apart the candidates lie along the counter.
  const spacing = hole.contour.total / Math.max(candidates.length, 1)
  let moved = null
  for (const candidate of candidates) {
    // Straight across the arm only: the counter's point nearest to the outer
    // point too (from a point further along the counter the nearest outline
    // lies back across the junction, aslant).
    const across = nearestOnPolyline(hole.contour.points, candidate.a).point
    if (Math.hypot(across.x - candidate.b.x, across.y - candidate.b.y) > spacing) continue
    const where = locate(middleOf(candidate))
    if (where.branch !== branch) continue
    const ahead = Math.abs(branch.along[where.index] - branch.along[at.index])
    if ((where.index > at.index) !== forward || ahead > room) continue
    if (!moved || ahead > moved.ahead) moved = { ahead, candidate: { ...candidate, b: across, thickness: Math.hypot(across.x - candidate.a.x, across.y - candidate.a.y) } }
  }
  return moved ? { ...best, ...moved.candidate } : best
}

// A counter with no partner: does the other glyph have a free stroke end
// where this glyph's loop runs closed? Then the loop opens there, cut across
// its stroke at the thinnest nearby spot. Otherwise the counter shrinks to a
// point on the other glyph's centre line (always inside its ink).
function planUnmatchedHole(side, glyph, other, hole) {
  const size = glyph.size || 1
  const outers = glyph.contours
    .map((contour, index) => ({ contour, index }))
    .filter(({ contour }) => !contour.hole && contour.points.length >= 3)
  const ownTips = (glyph.skeleton?.terminals ?? []).map((tip) => normalizeToFrame(tip.point, glyph.frame))
  const tips = (other.skeleton?.terminals ?? []).filter((tip) => {
    const norm = normalizeToFrame(tip.point, other.frame)
    return !ownTips.some((own) => Math.hypot(own.x - norm.x, own.y - norm.y) < 0.2)
  })

  const gap = Math.min(size * 0.05, hole.contour.total / 6)
  let best = null
  if (tips.length && outers.length && gap > 0) {
    const samples = 160
    const candidates = []
    for (let sample = 0; sample < samples; sample += 1) {
      const b = pointAtArc(hole.contour.points, hole.contour.cum, (hole.contour.total * sample) / samples)
      let nearest = null
      for (const outer of outers) {
        const hit = nearestOnPolyline(outer.contour.points, b)
        if (!nearest || hit.distance < nearest.thickness) nearest = { outer: outer.index, a: hit.point, thickness: hit.distance }
      }
      if (nearest && glyph.contours[nearest.outer].total > gap * 6) candidates.push({ b, ...nearest })
    }

    for (const tip of tips) {
      const ahead = {
        x: tip.point.x + tip.direction.x * tip.radius * 1.5,
        y: tip.point.y + tip.direction.y * tip.radius * 1.5
      }
      const target = mapBetweenFrames(ahead, other.frame, glyph.frame)
      for (const candidate of candidates) {
        const reach = Math.hypot(
          (candidate.a.x + candidate.b.x) / 2 - target.x,
          (candidate.a.y + candidate.b.y) / 2 - target.y
        ) / size
        if (reach > 0.25) continue
        // The cut ends a stroke that runs along the loop: one whose end
        // meets the loop from the side (the top of the stem of an "r" under
        // the bowl of an "R") is not the stroke the loop opens into.
        const width = Math.hypot(candidate.a.x - candidate.b.x, candidate.a.y - candidate.b.y)
        const along = width > 0
          ? Math.abs((candidate.a.x - candidate.b.x) * tip.direction.y - (candidate.a.y - candidate.b.y) * tip.direction.x) / width
          : 1
        const cost = reach + (1.5 * candidate.thickness) / size + (along < 0.5 ? ACROSS_COST : 0)
        if (!best || cost < best.cost) best = { cost, tip, ...candidate }
      }
    }
    if (best) best = cutAtJunction(glyph, other, hole, best, candidates, tips, gap)
  }

  if (best) {
    return {
      type: 'open',
      side,
      hole: hole.index,
      outer: best.outer,
      a: { x: best.a.x, y: best.a.y },
      b: { x: best.b.x, y: best.b.y },
      gap,
      tip: { point: best.tip.point, direction: best.tip.direction, radius: best.tip.radius },
      center: hole.center
    }
  }

  let target = mapBetweenFrames(hole.center, glyph.frame, other.frame)
  if (other.skeleton) {
    let bestDistance = Infinity
    let nearest = target
    for (const branch of other.skeleton.branches) {
      for (const point of branch.points) {
        const distance = (point.x - target.x) ** 2 + (point.y - target.y) ** 2
        if (distance < bestDistance) {
          bestDistance = distance
          nearest = point
        }
      }
    }
    target = { x: nearest.x, y: nearest.y }
  }
  return { type: 'point', side, hole: hole.index, target, center: hole.center }
}

// Decides how the counters of two analysed glyphs correspond before any
// outline points are matched. Counters are paired by where they sit in the
// glyph's centre-line frame and by their size there. Returns
//   holePairs: [{ from, to }]   contour indices of counters that correspond
//   ops:       what happens to every counter left without a partner
//              { type: 'open', side, hole, outer, a, b, gap } or
//              { type: 'point', side, hole, target }
export function planStructure(fromGlyph, toGlyph) {
  const fromHoles = describeHoles(fromGlyph)
  const toHoles = describeHoles(toGlyph)
  const candidates = []
  for (const from of fromHoles) {
    for (const to of toHoles) {
      const cost = 2 * Math.hypot(from.norm.x - to.norm.x, from.norm.y - to.norm.y) +
        0.5 * (Math.abs(from.width - to.width) + Math.abs(from.height - to.height))
      // Generous on purpose: a counter that has any plausible partner should
      // keep it (a one-storey bowl and the lower bowl of a two-storey form)
      // rather than be cut open.
      if (cost < 1.3) candidates.push({ from, to, cost })
    }
  }

  // Best total assignment; counters are few, so try every combination.
  let best = { total: Infinity, count: -1, pairs: [] }
  const search = (start, pairs, total, usedTo) => {
    if (pairs.length > best.count || (pairs.length === best.count && total < best.total)) {
      best = { total, count: pairs.length, pairs: [...pairs] }
    }
    for (let index = start; index < fromHoles.length; index += 1) {
      for (const candidate of candidates) {
        if (candidate.from !== fromHoles[index] || usedTo.has(candidate.to)) continue
        usedTo.add(candidate.to)
        pairs.push(candidate)
        search(index + 1, pairs, total + candidate.cost, usedTo)
        pairs.pop()
        usedTo.delete(candidate.to)
      }
    }
  }
  if (fromHoles.length <= 6 && toHoles.length <= 6) search(0, [], 0, new Set())
  else {
    const usedFrom = new Set()
    const usedTo = new Set()
    for (const candidate of [...candidates].sort((a, b) => a.cost - b.cost)) {
      if (usedFrom.has(candidate.from) || usedTo.has(candidate.to)) continue
      usedFrom.add(candidate.from)
      usedTo.add(candidate.to)
      best.pairs.push(candidate)
    }
  }

  const pairedFrom = new Set(best.pairs.map((pair) => pair.from))
  const pairedTo = new Set(best.pairs.map((pair) => pair.to))
  return {
    holePairs: best.pairs.map((pair) => ({
      from: pair.from.index,
      to: pair.to.index,
      fromCenter: pair.from.center,
      toCenter: pair.to.center,
      cost: pair.cost
    })),
    ops: [
      ...fromHoles.filter((hole) => !pairedFrom.has(hole)).map((hole) => planUnmatchedHole('from', fromGlyph, toGlyph, hole)),
      ...toHoles.filter((hole) => !pairedTo.has(hole)).map((hole) => planUnmatchedHole('to', toGlyph, fromGlyph, hole))
    ]
  }
}

function lineCurve(a, b) {
  return [
    a.x, a.y,
    a.x + (b.x - a.x) / 3, a.y + (b.y - a.y) / 3,
    a.x + ((b.x - a.x) * 2) / 3, a.y + ((b.y - a.y) * 2) / 3,
    b.x, b.y
  ]
}

// Cuts one closed contour open at the vertex nearest to `at`. Returns the
// curves reordered to start at the cut, the vertices that stay when `gap` is
// cleared around the cut, and where the two gap edges sit.
function cutContour(contour, at, gap) {
  const points = dedupePoints(contour.points).map((point) => (
    point.dx === undefined ? point : { ...point, x: point.dx, y: point.dy, dx: undefined, dy: undefined }
  ))
  const cum = cumulativeLengths(points)
  const total = cum[points.length]
  const source = curveSource({ points, curves: contour.curves ?? null })
  const hit = nearestOnPolyline(points, at)
  const cutArc = cum[hit.index] + (cum[hit.index + 1] - cum[hit.index]) * hit.fraction
  const cut = locateOnCurves(source.points, cum, cutArc)
  const count = source.curves.length
  // A cut at the very end of a curve is a cut at the start of the next: the
  // sliver of curve left over would be a curve of no length whose vertex
  // stands for the next curve's (the same point), and everything along that
  // next curve would be read off the empty one (the whole side of an arm
  // drawn as one point, the other glyph's arm growing out of it).
  if (cut.t > 1 - 1e-6) {
    cut.seg = (cut.seg + 1) % count
    cut.t = 0
  }
  const split = cut.t > 1e-6
  const curves = []
  // Which stretch of which source curve every reordered curve is.
  const origins = []
  if (split) {
    curves.push(subCurve(source.curves[cut.seg], cut.t, 1))
    origins.push({ seg: cut.seg, t0: cut.t, t1: 1 })
  }
  for (let step = split ? 1 : 0; step < count; step += 1) {
    curves.push(source.curves[(cut.seg + step) % count])
    origins.push({ seg: (cut.seg + step) % count, t0: 0, t1: 1 })
  }
  if (split) {
    curves.push(subCurve(source.curves[cut.seg], 0, cut.t))
    origins.push({ seg: cut.seg, t0: 0, t1: cut.t })
  }

  const kept = []
  for (let step = 1; step <= points.length; step += 1) {
    const index = (hit.index + step) % points.length
    let offset = cum[index] - cutArc
    if (offset < 0) offset += total
    if (offset <= gap / 2 || offset >= total - gap / 2) continue
    const vertex = source.points[index]
    let seg = (vertex.seg - cut.seg + count) % count
    let t = vertex.t
    if (split && vertex.seg === cut.seg) {
      if (vertex.t > cut.t) {
        seg = 0
        t = (vertex.t - cut.t) / (1 - cut.t)
      } else {
        seg = count
        t = vertex.t / cut.t
      }
    }
    kept.push({ x: points[index].x, y: points[index].y, seg, t })
  }

  return {
    at: { x: hit.point.x, y: hit.point.y },
    curves,
    origins,
    cut: { seg: cut.seg, t0: cut.t, t1: cut.t },
    kept,
    after: pointAtArc(points, cum, cutArc + gap / 2),
    before: pointAtArc(points, cum, cutArc - gap / 2),
    points
  }
}

// Joins a counter to the contour around it through a zero-width cut across
// the stroke (outer vertex nearest `a` to hole vertex nearest `b`), turning a
// closed loop into one open outline that draws the same shape. The returned
// vertices are placed with the cut held `gap` wide for analysis and carry
// their drawn position (on the cut) in dx / dy.
// join: true bridges two outer contours that touch or nearly touch instead
// (the mirror image: the second one must run the same way round as the first,
// so the bridged outline fills both; see contour-join.js).
export function openLoop(outer, hole, a, b, gap, { join = false } = {}) {
  let inner = hole
  const outerArea = signedArea(dedupePoints(outer.points))
  if ((Math.sign(outerArea) === Math.sign(signedArea(dedupePoints(hole.points)))) !== join) {
    // The counter must run against the outer contour for the join to work
    // (a second outer contour with it).
    inner = { points: [...hole.points].reverse().map((point) => ({ x: point.dx ?? point.x, y: point.dy ?? point.y })), curves: null }
  }
  const outerCut = cutContour(outer, a, gap)
  const holeCut = cutContour(inner, b, gap)
  const A = outerCut.at
  const B = holeCut.at
  const outerCount = outerCut.curves.length
  const holeOffset = outerCount + 1
  const closing = holeOffset + holeCut.curves.length

  // Every curve of the joined outline traced back to the contour it was drawn
  // in (through earlier joins too), so outlines joined in different ways can
  // be laid over each other: { contour, seg, t0, t1 }, or { seam, dir } for
  // the two edges of the cut, named after the counter they lead to.
  const traced = (contour, entry) => {
    const base = contour.origin?.[entry.seg] ?? { contour, seg: entry.seg, t0: 0, t1: 1 }
    return { ...base, t0: base.t0 + (base.t1 - base.t0) * entry.t0, t1: base.t0 + (base.t1 - base.t0) * entry.t1 }
  }

  return {
    hole: false,
    origin: [
      ...outerCut.origins.map((entry) => traced(outer, entry)),
      { seam: hole, dir: 0, t0: 0, t1: 1 },
      ...holeCut.origins.map((entry) => traced(inner, entry)),
      { seam: hole, dir: 1, t0: 0, t1: 1 }
    ],
    cutOrigin: { outer: traced(outer, outerCut.cut), hole: traced(inner, holeCut.cut), a: A, b: B },
    curves: [...outerCut.curves, lineCurve(A, B), ...holeCut.curves, lineCurve(B, A)],
    points: [
      { x: outerCut.after.x, y: outerCut.after.y, dx: A.x, dy: A.y, seg: 0, t: 0 },
      ...outerCut.kept,
      { x: outerCut.before.x, y: outerCut.before.y, dx: A.x, dy: A.y, seg: outerCount, t: 0 },
      { x: holeCut.after.x, y: holeCut.after.y, dx: B.x, dy: B.y, seg: holeOffset, t: 0 },
      ...holeCut.kept.map((point) => ({ ...point, seg: point.seg + holeOffset })),
      { x: holeCut.before.x, y: holeCut.before.y, dx: B.x, dy: B.y, seg: closing, t: 0 }
    ]
  }
}

// After a loop was opened: the cut edge that ends the arm heading the same way
// as the other glyph's free stroke end must land on that stroke end's cap.
// Returns [{ opened, other }] feature pairs to force as anchors (possibly none
// when either side has no corners there, e.g. a round terminal).
export function loopOpeningAnchors(openedContour, op, otherGlyph) {
  const near = (point, target) => Math.hypot(point.x - target.x, point.y - target.y) < 1e-6
  const corners = openedContour.features.filter((feature) => feature.kind === 'corner')
  const atA = corners.filter((feature) => near(feature.point, op.a)).sort((x, y) => x.index - y.index)
  const atB = corners.filter((feature) => near(feature.point, op.b)).sort((x, y) => x.index - y.index)
  if (atA.length !== 2 || atB.length !== 2) return []

  // Vertex order is [A2, outer..., A1, B1, hole..., B2]: the outer contour
  // arrives at A1, so the arm capped by A1 -> B1 heads along that direction.
  const [a2, a1] = atA
  const [b1, b2] = atB
  const points = openedContour.points
  const before = points[(a1.index - 1 + points.length) % points.length]
  const heading = { x: a1.point.x - before.x, y: a1.point.y - before.y }
  const forward = heading.x * op.tip.direction.x + heading.y * op.tip.direction.y > 0
  const cap = forward ? [a1, b1] : [b2, a2]

  let best = null
  otherGlyph.contours.forEach((contour) => {
    if (contour.hole) return
    const candidates = contour.features
      .filter((feature) => feature.kind === 'corner')
      .map((feature) => ({ feature, distance: Math.hypot(feature.point.x - op.tip.point.x, feature.point.y - op.tip.point.y) }))
      .filter((candidate) => candidate.distance < op.tip.radius * 4)
      .sort((x, y) => x.distance - y.distance)
      .slice(0, 2)
    if (candidates.length < 2) return
    const total = candidates[0].distance + candidates[1].distance
    if (best && total >= best.total) return
    let [first, second] = candidates.map((candidate) => candidate.feature)
    let forwardArc = second.arc - first.arc
    if (forwardArc < 0) forwardArc += contour.total
    if (forwardArc > contour.total / 2) [first, second] = [second, first]
    best = { total, first, second }
  })
  if (!best) return []

  return [
    { opened: cap[0], other: best.first },
    { opened: cap[1], other: best.second }
  ]
}

// ---------------------------------------------------------------------------
// Anchor-based resampling
// ---------------------------------------------------------------------------

function spanLength(start, end, total) {
  const length = end - start
  return length > 1e-9 ? length : length + total
}

// How two spans (the stretches of both outlines between the same two anchors)
// run alongside each other. Plain arc-length proportion makes a detour that
// only one outline takes (the top edge of a slab serif, a spur) drag the rest
// of the span along: the stem beside the serif flares into a wedge. Here the
// spans are compared by the direction they travel in; a stretch of one
// outline that heads somewhere the other never does is collapsed onto a
// single point of the other outline, and everything between such detours
// keeps a plain proportional mapping (so straight edges stay straight).
// Returns { a, b }: matching monotone positions (0..1) along either span.
export function spanWarp(from, fromStart, fromLength, to, toStart, toLength, cells = 40) {
  const identity = { a: [0, 1], b: [0, 1], p: [0, 1] }
  if (!(fromLength > 1e-6) || !(toLength > 1e-6)) return identity

  // Unit direction of every cell of a span; `known` is 0 where a cell has no length.
  const directions = (shape, start, length) => {
    const x = new Float64Array(cells)
    const y = new Float64Array(cells)
    const known = new Uint8Array(cells)
    let previous = pointAtArc(shape.points, shape.cum, start)
    for (let index = 1; index <= cells; index += 1) {
      const point = pointAtArc(shape.points, shape.cum, start + (length * index) / cells)
      const dx = point.x - previous.x
      const dy = point.y - previous.y
      const size = Math.hypot(dx, dy)
      if (size > 1e-9) {
        x[index - 1] = dx / size
        y[index - 1] = dy / size
        known[index - 1] = 1
      }
      previous = point
    }
    return { x, y, known }
  }
  const fromDirections = directions(from, fromStart, fromLength)
  const toDirections = directions(to, toStart, toLength)
  const ax = fromDirections.x
  const ay = fromDirections.y
  const aKnown = fromDirections.known
  const bx = toDirections.x
  const by = toDirections.y
  const bKnown = toDirections.known
  // Steps: 1 both advance; 2 / 3 one side advances at a different pace (still
  // matched); 4 / 5 a cell of one side is skipped as a detour.
  const skip = 0.3
  const pace = 0.02
  const stride = cells + 1
  const cost = new Float64Array(stride * stride).fill(Infinity)
  const step = new Uint8Array(stride * stride)
  cost[0] = 0

  for (let i = 0; i <= cells; i += 1) {
    for (let j = 0; j <= cells; j += 1) {
      const here = cost[i * stride + j]
      if (here === Infinity) continue
      const drift = (0.05 * Math.abs(i - j)) / cells
      if (i < cells && j < cells) {
        const index = (i + 1) * stride + j + 1
        const value = here + (aKnown[i] && bKnown[j] ? 1 - (ax[i] * bx[j] + ay[i] * by[j]) : 0.5) + drift
        if (value < cost[index]) {
          cost[index] = value
          step[index] = 1
        }
      }
      if (i < cells) {
        const index = (i + 1) * stride + j
        const other = j > 0 ? j - 1 : 0
        let value = here + (aKnown[i] && bKnown[other] ? 1 - (ax[i] * bx[other] + ay[i] * by[other]) : 0.5) + pace + drift
        if (value < cost[index]) {
          cost[index] = value
          step[index] = 2
        }
        value = here + skip + drift
        if (value < cost[index]) {
          cost[index] = value
          step[index] = 4
        }
      }
      if (j < cells) {
        const index = i * stride + j + 1
        const other = i > 0 ? i - 1 : 0
        let value = here + (aKnown[other] && bKnown[j] ? 1 - (ax[other] * bx[j] + ay[other] * by[j]) : 0.5) + pace + drift
        if (value < cost[index]) {
          cost[index] = value
          step[index] = 3
        }
        value = here + skip + drift
        if (value < cost[index]) {
          cost[index] = value
          step[index] = 5
        }
      }
    }
  }

  // Walk back and collect the detours (runs of skipped cells).
  const runs = []
  let i = cells
  let j = cells
  let run = null
  while (i > 0 || j > 0) {
    const kind = step[i * stride + j]
    if (!kind) return identity
    if (kind === 4 || kind === 5) {
      if (run && run.kind === kind) run.start = kind === 4 ? i - 1 : j - 1
      else {
        run = kind === 4 ? { kind, start: i - 1, end: i, other: j } : { kind, start: j - 1, end: j, other: i }
        runs.push(run)
      }
    } else run = null
    if (kind === 1) {
      i -= 1
      j -= 1
    } else if (kind === 2 || kind === 4) i -= 1
    else j -= 1
  }
  runs.reverse()

  const sharpFractions = (shape, start, length) => shape.sharp
    .map((arc) => {
      let offset = arc - start
      if (offset < 0) offset += shape.total
      return offset / length
    })
    .filter((fraction) => fraction > 1e-6 && fraction < 1 - 1e-6)
  const fromSharp = sharpFractions(from, fromStart, fromLength)
  const toSharp = sharpFractions(to, toStart, toLength)
  // A detour only counts when it runs from one sharp vertex to another (an
  // edge of a serif, a spur); a smooth curve that merely bends differently is
  // left to the proportional mapping.
  const snap = (fraction, sharp) => {
    let best = null
    let bestDistance = 1.5 / cells
    for (const candidate of [0, 1, ...sharp]) {
      if (Math.abs(candidate - fraction) < bestDistance) {
        bestDistance = Math.abs(candidate - fraction)
        best = candidate
      }
    }
    return best
  }

  // Keep the detours that run between sharp vertices, then map what is left
  // of both spans onto each other in proportion: each detour ends up on the
  // point of the other span that the stretch before it leads to.
  const detours = { 4: [], 5: [] }
  for (const detour of runs) {
    if (detour.end - detour.start < 2) continue
    const sharp = detour.kind === 4 ? fromSharp : toSharp
    const start = snap(detour.start / cells, sharp)
    const end = snap(detour.end / cells, sharp)
    const list = detours[detour.kind]
    if (start === null || end === null || !(end > start)) continue
    if (list.length && start < list[list.length - 1].end) continue
    list.push({ start, end })
  }
  // Stretches of outline that belong to a stroke the other glyph lacks are
  // detours by definition, whatever direction they travel in.
  const forced = (shape, start, length, list) => {
    for (const stretch of shape.detours ?? []) {
      let offset = stretch.start - start
      if (offset < 0) offset += shape.total
      const size = spanLength(stretch.start, stretch.end, shape.total)
      if (offset < -1e-9 || offset + size > length + 1e-6) continue
      const detour = { start: offset / length, end: Math.min(1, (offset + size) / length) }
      for (let index = list.length - 1; index >= 0; index -= 1) {
        if (list[index].start < detour.end && list[index].end > detour.start) list.splice(index, 1)
      }
      list.push(detour)
    }
    list.sort((x, y) => x.start - y.start)
  }
  forced(from, fromStart, fromLength, detours[4])
  forced(to, toStart, toLength, detours[5])
  const skipped = (list) => list.reduce((sum, detour) => sum + detour.end - detour.start, 0)
  const rest = { 4: 1 - skipped(detours[4]), 5: 1 - skipped(detours[5]) }
  if (!(rest[4] > 0.05) || !(rest[5] > 0.05)) return identity
  // Share of the non-detour length that lies before `position`.
  const progress = (list, total, position) => {
    let before = position
    for (const detour of list) before -= Math.max(0, Math.min(position, detour.end) - detour.start)
    return before / total
  }
  // Position on a span at which `value` of its non-detour length is passed.
  const locate = (list, total, value) => {
    let position = value * total
    for (const detour of list) {
      if (position > detour.start + 1e-12) position += detour.end - detour.start
    }
    return Math.min(1, position)
  }
  const events = [
    ...detours[4].map((detour) => {
      const where = locate(detours[5], rest[5], progress(detours[4], rest[4], detour.start))
      return { order: progress(detours[4], rest[4], detour.start), a: [detour.start, detour.end], b: [where, where] }
    }),
    ...detours[5].map((detour) => {
      const where = locate(detours[4], rest[4], progress(detours[5], rest[5], detour.start))
      return { order: progress(detours[5], rest[5], detour.start), a: [where, where], b: [detour.start, detour.end] }
    })
  ].sort((x, y) => x.order - y.order)

  const a = [0]
  const b = [0]
  for (const event of events) {
    for (let index = 0; index < 2; index += 1) {
      a.push(Math.max(a[a.length - 1], event.a[index]))
      b.push(Math.max(b[b.length - 1], event.b[index]))
    }
  }
  if (a.length === 1) return identity
  a.push(1)
  b.push(1)
  // Parameter along the pair of spans: each stretch gets a share equal to the
  // outline length it covers, so even sampling stays even on the outlines.
  const p = [0]
  for (let index = 1; index < a.length; index += 1) {
    p.push(p[index - 1] + (a[index] - a[index - 1] + b[index] - b[index - 1]) / 2)
  }
  return { a, b, p: p.map((value) => value / p[p.length - 1]) }
}

function warpValue(knots, parameters, s) {
  const last = knots.length - 1
  const clamped = Math.max(0, Math.min(1, s))
  for (let index = 0; index < last; index += 1) {
    if (parameters[index + 1] >= clamped) {
      const span = parameters[index + 1] - parameters[index]
      return knots[index] + (knots[index + 1] - knots[index]) * (span > 1e-12 ? (clamped - parameters[index]) / span : 0)
    }
  }
  return knots[last]
}

// First parameter at which the monotone knot sequence reaches `value`.
function warpSolve(knots, parameters, value) {
  const last = knots.length - 1
  for (let index = 0; index < last; index += 1) {
    if (knots[index + 1] >= value) {
      const span = knots[index + 1] - knots[index]
      return parameters[index] + (parameters[index + 1] - parameters[index]) * (span > 1e-12 ? (value - knots[index]) / span : 0)
    }
  }
  return 1
}

// Resamples two contours span by span between matched anchors.
//   anchors: [{ fromArc, toArc }] in cyclic order on both contours.
// Every sharp vertex of either contour becomes an explicit sample, so
// unmatched corners keep their shape at the ends of the morph and slide onto
// the matching span of the other outline in between.
export function resampleByAnchors(from, to, anchors, count) {
  const fromPoints = []
  const toPoints = []
  const anchorIndices = []
  const ordered = [...anchors].sort((a, b) => a.fromArc - b.fromArc)

  for (let index = 0; index < ordered.length; index += 1) {
    const current = ordered[index]
    const next = ordered[(index + 1) % ordered.length]
    const fromLength = ordered.length === 1 ? from.total : spanLength(current.fromArc, next.fromArc, from.total)
    const toLength = ordered.length === 1 ? to.total : spanLength(current.toArc, next.toArc, to.total)
    const share = (fromLength / from.total + toLength / to.total) / 2
    const steps = Math.max(1, Math.round(count * share))
    const warp = spanWarp(from, current.fromArc, fromLength, to, current.toArc, toLength)
    const fractions = []
    for (let step = 0; step < steps; step += 1) fractions.push(step / steps)

    const addSharp = (shape, startArc, length, knots) => {
      for (const arc of shape.sharp) {
        let offset = arc - startArc
        if (offset < 0) offset += shape.total
        if (offset <= 1e-6 || offset >= length - 1e-6) continue
        fractions.push(warpSolve(knots, warp.p, offset / length))
      }
    }
    addSharp(from, current.fromArc, fromLength, warp.a)
    addSharp(to, current.toArc, toLength, warp.b)
    fractions.sort((a, b) => a - b)

    anchorIndices.push(fromPoints.length)
    let previous = -1
    for (const fraction of fractions) {
      if (fraction - previous < 1e-7) continue
      previous = fraction
      fromPoints.push(pointAtArc(from.points, from.cum, current.fromArc + warpValue(warp.a, warp.p, fraction) * fromLength))
      toPoints.push(pointAtArc(to.points, to.cum, current.toArc + warpValue(warp.b, warp.p, fraction) * toLength))
    }
  }

  return { fromPoints, toPoints, anchorIndices }
}

// ---------------------------------------------------------------------------
// Curve output
// ---------------------------------------------------------------------------

// Source curve segments of a contour as cubics [x0,y0,x1,y1,x2,y2,x3,y3].
// Contours analysed from plain polygons get one straight cubic per edge.
export function curveSource(shape) {
  if (shape.curves && shape.points.every((point) => point.seg !== undefined)) {
    return { curves: shape.curves, points: shape.points }
  }
  const count = shape.points.length
  return {
    curves: shape.points.map((point, index) => {
      const next = shape.points[(index + 1) % count]
      return [
        point.x, point.y,
        point.x + (next.x - point.x) / 3, point.y + (next.y - point.y) / 3,
        point.x + ((next.x - point.x) * 2) / 3, point.y + ((next.y - point.y) * 2) / 3,
        next.x, next.y
      ]
    }),
    points: shape.points.map((point, index) => ({ x: point.x, y: point.y, seg: index, t: 0 }))
  }
}

// Maps an arc position on the flattened polyline to (segment, curve time).
export function locateOnCurves(points, cum, arc) {
  const count = points.length
  const total = cum[count]
  const s = ((arc % total) + total) % total
  let lo = 0
  let hi = count
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (cum[mid] <= s) lo = mid
    else hi = mid
  }
  const a = points[lo]
  const b = points[(lo + 1) % count]
  const span = cum[lo + 1] - cum[lo]
  const fraction = span > 0 ? (s - cum[lo]) / span : 0
  const nextTime = b.seg === a.seg && b.t > a.t ? b.t : 1
  return { seg: a.seg, t: a.t + (nextTime - a.t) * fraction }
}

function blossom(curve, offset, a, b, c) {
  const p0 = curve[offset]
  const p1 = curve[offset + 2]
  const p2 = curve[offset + 4]
  const p3 = curve[offset + 6]
  const q0 = p0 + (p1 - p0) * a
  const q1 = p1 + (p2 - p1) * a
  const q2 = p2 + (p3 - p2) * a
  const r0 = q0 + (q1 - q0) * b
  const r1 = q1 + (q2 - q1) * b
  return r0 + (r1 - r0) * c
}

function subCurve(curve, t0, t1) {
  return [
    blossom(curve, 0, t0, t0, t0), blossom(curve, 1, t0, t0, t0),
    blossom(curve, 0, t0, t0, t1), blossom(curve, 1, t0, t0, t1),
    blossom(curve, 0, t0, t1, t1), blossom(curve, 1, t0, t1, t1),
    blossom(curve, 0, t1, t1, t1), blossom(curve, 1, t1, t1, t1)
  ]
}

export function pieceBetween(source, cum, startArc, endArc) {
  const middle = locateOnCurves(source.points, cum, (startArc + endArc) / 2)
  const start = locateOnCurves(source.points, cum, startArc)
  const end = locateOnCurves(source.points, cum, endArc)
  let t0 = start.seg === middle.seg && start.t <= middle.t ? start.t : 0
  let t1 = end.seg === middle.seg && end.t >= middle.t ? end.t : 1
  if (t1 <= t0) {
    t0 = Math.min(t0, middle.t)
    t1 = Math.max(t1, middle.t)
  }
  return subCurve(source.curves[middle.seg], t0, t1)
}

function startTangent(piece) {
  for (const k of [2, 4, 6]) {
    const x = piece[k] - piece[0]
    const y = piece[k + 1] - piece[1]
    const length = Math.hypot(x, y)
    if (length > 1e-9) return { x: x / length, y: y / length }
  }
  return null
}

function endTangent(piece) {
  for (const k of [4, 2, 0]) {
    const x = piece[6] - piece[k]
    const y = piece[7] - piece[k + 1]
    const length = Math.hypot(x, y)
    if (length > 1e-9) return { x: x / length, y: y / length }
  }
  return null
}

function smoothJoints(pieces) {
  const count = pieces.length
  return pieces.map((piece, index) => {
    // A piece collapsed to a point has no direction of its own; the outline
    // is smooth there if the pieces around it line up.
    let incoming = null
    for (let back = 1; back <= 6 && !incoming; back += 1) incoming = endTangent(pieces[(index - back + count * 6) % count])
    let outgoing = null
    for (let ahead = 0; ahead < 6 && !outgoing; ahead += 1) outgoing = startTangent(pieces[(index + ahead) % count])
    if (!incoming || !outgoing) return false
    return incoming.x * outgoing.x + incoming.y * outgoing.y > 0.998
  })
}

// Curve version of resampleByAnchors: cuts both contours into the same number
// of cubic pieces. Inside each anchor span the cuts sit at every on-curve node
// of either outline (plus a few even ones), so each piece is part of exactly
// one source curve on both sides and both end shapes are reproduced exactly.
// smooth[k] is true when the joint before piece k is smooth in both outlines.
export function resampleCurvesByAnchors(from, to, anchors, count) {
  const fromSource = curveSource(from)
  const toSource = curveSource(to)
  const fromCurves = []
  const toCurves = []
  // Where every piece sits on either outline (arc positions, not wrapped), so
  // several alignments that share an outline can be merged later.
  const ranges = []
  const ordered = [...anchors].sort((a, b) => a.fromArc - b.fromArc)

  for (let index = 0; index < ordered.length; index += 1) {
    const current = ordered[index]
    const next = ordered[(index + 1) % ordered.length]
    const fromLength = ordered.length === 1 ? from.total : spanLength(current.fromArc, next.fromArc, from.total)
    const toLength = ordered.length === 1 ? to.total : spanLength(current.toArc, next.toArc, to.total)
    const share = (fromLength / from.total + toLength / to.total) / 2
    const steps = Math.max(1, Math.round((count * share) / 3))
    const warp = spanWarp(from, current.fromArc, fromLength, to, current.toArc, toLength)
    const fractions = []
    for (let step = 0; step < steps; step += 1) fractions.push(step / steps)

    const addNodes = (shape, source, startArc, length, knots) => {
      source.points.forEach((point, pointIndex) => {
        if (point.t !== 0) return
        let offset = shape.cum[pointIndex] - startArc
        if (offset < 0) offset += shape.total
        if (offset <= 1e-6 || offset >= length - 1e-6) return
        fractions.push(warpSolve(knots, warp.p, offset / length))
      })
    }
    addNodes(from, fromSource, current.fromArc, fromLength, warp.a)
    addNodes(to, toSource, current.toArc, toLength, warp.b)
    fractions.sort((a, b) => a - b)

    const cuts = []
    for (const fraction of fractions) {
      if (cuts.length && fraction - cuts[cuts.length - 1] < 1e-7) continue
      cuts.push(fraction)
    }
    cuts.push(1)

    for (let cut = 0; cut < cuts.length - 1; cut += 1) {
      ranges.push({
        a0: current.fromArc + warpValue(warp.a, warp.p, cuts[cut]) * fromLength,
        a1: current.fromArc + warpValue(warp.a, warp.p, cuts[cut + 1]) * fromLength,
        b0: current.toArc + warpValue(warp.b, warp.p, cuts[cut]) * toLength,
        b1: current.toArc + warpValue(warp.b, warp.p, cuts[cut + 1]) * toLength
      })
      fromCurves.push(pieceBetween(
        fromSource, from.cum,
        current.fromArc + warpValue(warp.a, warp.p, cuts[cut]) * fromLength,
        current.fromArc + warpValue(warp.a, warp.p, cuts[cut + 1]) * fromLength
      ))
      toCurves.push(pieceBetween(
        toSource, to.cum,
        current.toArc + warpValue(warp.b, warp.p, cuts[cut]) * toLength,
        current.toArc + warpValue(warp.b, warp.p, cuts[cut + 1]) * toLength
      ))
    }
  }

  const fromSmooth = smoothJoints(fromCurves)
  const toSmooth = smoothJoints(toCurves)
  return {
    fromCurves,
    toCurves,
    ranges,
    smooth: fromSmooth.map((flag, index) => flag && toSmooth[index])
  }
}

// One shared structure for N masters. pairs[k] = { curves, fromShape, toShape }
// are alignments of the SAME reference outline (fromShape) with N - 1 other
// outlines. Every cut any pair makes on the reference is made in all of them,
// so each master ends up with the same number of cubic pieces; a stretch only
// one master has becomes a zero-length piece in the others.
// Returns [referencePieces, pieces1, ..., piecesN-1], or null if the pairs
// cannot be merged.
export function mergeCurveAlignments(pairs) {
  if (!pairs.length || pairs.some((pair) => !pair?.curves?.ranges?.length)) return null
  const reference = pairs[0].fromShape
  const total = reference.total
  const eps = total * 1e-7
  const wrap = (value) => {
    const wrapped = ((value % total) + total) % total
    return wrapped > total - eps ? 0 : wrapped
  }
  const intervals = pairs.map((pair) => pair.curves.ranges.map((range) => {
    const start = wrap(range.a0)
    const length = Math.max(0, range.a1 - range.a0)
    return { start, end: start + length, b0: range.b0, b1: range.b1, zero: length < eps }
  }))
  const cuts = []
  const addCut = (value) => {
    const wrapped = wrap(value)
    if (!cuts.some((cut) => Math.abs(cut - wrapped) < eps)) cuts.push(wrapped)
  }
  for (const list of intervals) {
    for (const interval of list) {
      addCut(interval.start)
      if (!interval.zero) addCut(interval.end)
    }
  }
  cuts.sort((a, b) => a - b)
  if (cuts.length < 2) return null

  const lookup = (index, from, to) => {
    for (const interval of intervals[index]) {
      if (interval.zero) continue
      for (const shift of [0, total, -total]) {
        const start = interval.start + shift
        const end = interval.end + shift
        if (start <= from + eps && end >= to - eps) return { interval, start, end }
      }
    }
    return null
  }
  const near = (a, b) => Math.abs(a - b) < eps || Math.abs(Math.abs(a - b) - total) < eps
  const referenceSource = curveSource(reference)
  const sources = pairs.map((pair) => curveSource(pair.toShape))
  const degenerate = (shape, arc) => {
    const point = pointAtArc(shape.points, shape.cum, arc)
    return [point.x, point.y, point.x, point.y, point.x, point.y, point.x, point.y]
  }
  const masters = [[], ...pairs.map(() => [])]
  let failed = false
  const placeOn = (index, from, to) => {
    const hit = lookup(index, from, to)
    if (!hit) {
      failed = true
      return [0, 0]
    }
    const span = hit.end - hit.start
    const reach = hit.interval.b1 - hit.interval.b0
    return [hit.interval.b0 + (reach * (from - hit.start)) / span, hit.interval.b0 + (reach * (to - hit.start)) / span]
  }

  for (let index = 0; index < cuts.length; index += 1) {
    const from = cuts[index]
    const to = index + 1 < cuts.length ? cuts[index + 1] : cuts[0] + total
    // Stretches that exist in one master only, attached at this cut.
    // (Several masters may have such a stretch at the same cut: two serifs
    // that grow out of one corner of the reference. Each master then waits
    // at the start of its own stretch while those before it draw theirs,
    // and at its end while those after it do; anywhere else it would jump
    // the length of its stretch and back.)
    const extras = pairs.map((pair, owner) => intervals[owner].filter((interval) => interval.zero && near(interval.start, from) &&
      interval.b1 - interval.b0 >= pair.toShape.total * 1e-7))
    pairs.forEach((pair, owner) => {
      for (const interval of extras[owner]) {
        masters[0].push(degenerate(reference, from))
        pairs.forEach((other, k) => {
          if (k === owner) masters[k + 1].push(pieceBetween(sources[k], other.toShape.cum, interval.b0, interval.b1))
          else if (extras[k].length) masters[k + 1].push(degenerate(other.toShape, k > owner ? extras[k][0].b0 : extras[k][extras[k].length - 1].b1))
          else masters[k + 1].push(degenerate(other.toShape, placeOn(k, from, from)[0]))
        })
      }
    })
    masters[0].push(pieceBetween(referenceSource, reference.cum, from, to))
    pairs.forEach((pair, k) => {
      const [b0, b1] = placeOn(k, from, to)
      masters[k + 1].push(b1 - b0 < pair.toShape.total * 1e-7
        ? degenerate(pair.toShape, b0)
        : pieceBetween(sources[k], pair.toShape.cum, b0, b1))
    })
  }
  return failed ? null : masters
}

// Interpolated cubic pieces of a curve alignment at amount 0..1. Control
// points are blended linearly; joints that are smooth in both outlines get
// their two handles re-aligned so the in-between outline stays G1 there.
export function interpolateCurves(alignment, amount) {
  const { fromCurves, toCurves, smooth } = alignment
  const count = fromCurves.length
  const pieces = new Array(count)

  for (let index = 0; index < count; index += 1) {
    const a = fromCurves[index]
    const b = toCurves[index]
    const piece = new Array(8)
    for (let k = 0; k < 8; k += 1) piece[k] = a[k] + (b[k] - a[k]) * amount
    pieces[index] = piece
  }

  for (let index = 0; index < count; index += 1) {
    const piece = pieces[index]
    const previous = pieces[(index - 1 + count) % count]
    // Keep the outline closed and continuous.
    piece[0] = previous[6]
    piece[1] = previous[7]
    if (!smooth[index]) continue

    const inX = piece[0] - previous[4]
    const inY = piece[1] - previous[5]
    const outX = piece[2] - piece[0]
    const outY = piece[3] - piece[1]
    const inLength = Math.hypot(inX, inY)
    const outLength = Math.hypot(outX, outY)
    if (inLength < 1e-9 || outLength < 1e-9) continue
    let dx = inX / inLength + outX / outLength
    let dy = inY / inLength + outY / outLength
    const length = Math.hypot(dx, dy)
    if (length < 1e-6) continue
    dx /= length
    dy /= length
    previous[4] = piece[0] - dx * inLength
    previous[5] = piece[1] - dy * inLength
    piece[2] = piece[0] + dx * outLength
    piece[3] = piece[1] + dy * outLength
  }

  return pieces
}

export function curvesToPath(pieces) {
  if (!pieces.length) return ''
  const n = (value) => Number(value.toFixed(2))
  const parts = [`M${n(pieces[0][0])} ${n(pieces[0][1])}`]
  for (const piece of pieces) {
    parts.push(`C${n(piece[2])} ${n(piece[3])} ${n(piece[4])} ${n(piece[5])} ${n(piece[6])} ${n(piece[7])}`)
  }
  parts.push('Z')
  return parts.join(' ')
}

// Second matching pass, inside each span between two anchors: corners that the
// skeleton descriptors left unpaired are paired with each other when they turn
// the same way and sit at a similar place along the span. Without this, a
// corner that both outlines have (typically an inner corner of a counter or a
// stroke junction) lands on a smooth stretch of the other outline, and the
// in-between shape shows two half corners, which reads as a chamfer.
// Returns extra [{ from, to, cost }] index pairs.
export function pairSpanCorners(from, to, pairs, { reach = 0.2 } = {}) {
  if (!pairs.length) return []
  const anchors = pairs
    .map((pair) => ({ fromArc: from.features[pair.from].arc, toArc: to.features[pair.to].arc }))
    .sort((a, b) => a.fromArc - b.fromArc)
  const usedFrom = new Set(pairs.map((pair) => pair.from))
  const usedTo = new Set(pairs.map((pair) => pair.to))
  const extra = []

  for (let index = 0; index < anchors.length; index += 1) {
    const current = anchors[index]
    const next = anchors[(index + 1) % anchors.length]
    const fromLength = anchors.length === 1 ? from.total : spanLength(current.fromArc, next.fromArc, from.total)
    const toLength = anchors.length === 1 ? to.total : spanLength(current.toArc, next.toArc, to.total)
    const inside = (shape, used, startArc, length) => shape.features
      .map((feature, featureIndex) => {
        let offset = feature.arc - startArc
        if (offset < 0) offset += shape.total
        return { feature, featureIndex, fraction: offset / length, offset }
      })
      .filter((entry) => (
        entry.feature.kind !== 'extremum' && !entry.feature.retracts && !used.has(entry.featureIndex) &&
        entry.offset > 1e-6 && entry.offset < length - 1e-6
      ))
      .sort((a, b) => a.fraction - b.fraction)
    const left = inside(from, usedFrom, current.fromArc, fromLength)
    const right = inside(to, usedTo, current.toArc, toLength)
    if (!left.length || !right.length) continue

    const gain = (a, b) => {
      if (a.feature.kind === 'soft' && b.feature.kind === 'soft') return 0
      if (a.feature.convex !== b.feature.convex) return 0
      if (a.feature.out.x * b.feature.out.x + a.feature.out.y * b.feature.out.y < 0.2) return 0
      const distance = Math.abs(a.fraction - b.fraction)
      return distance < reach ? reach - distance + 0.01 : 0
    }
    const table = Array.from({ length: left.length + 1 }, () => new Float64Array(right.length + 1))
    for (let i = 1; i <= left.length; i += 1) {
      for (let j = 1; j <= right.length; j += 1) {
        const g = gain(left[i - 1], right[j - 1])
        table[i][j] = Math.max(table[i - 1][j], table[i][j - 1], g > 0 ? table[i - 1][j - 1] + g : 0)
      }
    }
    let i = left.length
    let j = right.length
    while (i > 0 && j > 0) {
      const g = gain(left[i - 1], right[j - 1])
      if (g > 0 && Math.abs(table[i][j] - (table[i - 1][j - 1] + g)) < 1e-12) {
        extra.push({
          from: left[i - 1].featureIndex,
          to: right[j - 1].featureIndex,
          cost: 0.9 + Math.abs(left[i - 1].fraction - right[j - 1].fraction)
        })
        i -= 1
        j -= 1
      } else if (table[i - 1][j] >= table[i][j - 1]) i -= 1
      else j -= 1
    }
  }

  return extra
}

// Anchors for two contours that share no usable features (a round dot against
// a square one, a blob against anything): the turn of the second contour that
// brings it closest to the first, each seen in its own bounding box, pinned at
// a few evenly spaced places. Unlike a resampled-polygon fallback this keeps
// both end shapes exact, so the morph does not snap at 0% or 100%.
export function rotationAnchors(from, to, count = 4) {
  const samples = 64
  const sample = (shape) => {
    const points = Array.from({ length: samples }, (_, index) => (
      pointAtArc(shape.points, shape.cum, (shape.total * index) / samples)
    ))
    const bounds = boundsOf([points])
    const width = Math.max(bounds.x2 - bounds.x1, 1e-9)
    const height = Math.max(bounds.y2 - bounds.y1, 1e-9)
    return points.map((point) => ({ x: (point.x - bounds.x1) / width, y: (point.y - bounds.y1) / height }))
  }
  const a = sample(from)
  const b = sample(to)
  let best = 0
  let bestCost = Infinity
  for (let offset = 0; offset < samples; offset += 1) {
    let cost = 0
    for (let index = 0; index < samples && cost < bestCost; index += 1) {
      const other = b[(index + offset) % samples]
      cost += (a[index].x - other.x) ** 2 + (a[index].y - other.y) ** 2
    }
    if (cost < bestCost) {
      bestCost = cost
      best = offset
    }
  }
  return Array.from({ length: count }, (_, index) => ({
    fromArc: (from.total * index) / count,
    toArc: (to.total * (best / samples + index / count)) % to.total
  }))
}

function spanOffset(from, to, total) {
  let offset = to - from
  if (offset < 0) offset += total
  return offset
}

// The heaviest subset of anchors that runs round both contours in the same
// cyclic order, with a minimum spacing between neighbours.
export function consistentAnchors(anchors, fromTotal, toTotal) {
  const sorted = [...anchors].sort((a, b) => a.fromArc - b.fromArc)
  const count = sorted.length
  if (count < 2) return sorted
  const gapFrom = fromTotal * 0.004
  const gapTo = toTotal * 0.004
  let best = { weight: -1, picks: [] }
  for (let first = 0; first < count; first += 1) {
    const base = sorted[first]
    const order = []
    for (let step = 1; step < count; step += 1) {
      const anchor = sorted[(first + step) % count]
      const a = spanOffset(base.fromArc, anchor.fromArc, fromTotal)
      const b = spanOffset(base.toArc, anchor.toArc, toTotal)
      if (a < gapFrom || a > fromTotal - gapFrom || b < gapTo || b > toTotal - gapTo) continue
      order.push({ anchor, a, b })
    }
    const weight = order.map((entry) => entry.anchor.weight ?? 1)
    const previous = order.map(() => -1)
    let top = -1
    for (let i = 0; i < order.length; i += 1) {
      for (let j = 0; j < i; j += 1) {
        if (order[j].a + gapFrom <= order[i].a && order[j].b + gapTo <= order[i].b &&
          weight[j] + (order[i].anchor.weight ?? 1) > weight[i]) {
          weight[i] = weight[j] + (order[i].anchor.weight ?? 1)
          previous[i] = j
        }
      }
      if (top < 0 || weight[i] > weight[top]) top = i
    }
    const total = (base.weight ?? 1) + (top >= 0 ? weight[top] : 0)
    if (total > best.weight) {
      const picks = [base]
      for (let i = top; i >= 0; i = previous[i]) picks.push(order[i].anchor)
      best = { weight: total, picks }
    }
  }
  return best.picks.sort((a, b) => a.fromArc - b.fromArc)
}

// Stroke anchors added to the corner anchors without ever displacing one:
// each goes into the span between two corner anchors it lies in on both
// outlines, and within a span only the heaviest run that keeps both orders
// (and clear of the corners) is kept. With no corner anchors at all, the
// stroke anchors alone are made consistent.
// Strong stroke anchors (where a stroke leaves a junction) are the exception:
// a corner anchor that crosses one is dropped instead.
export function insertStrokeAnchors(corners, strokes, fromTotal, toTotal) {
  if (corners.length < 1) return consistentAnchors(strokes, fromTotal, toTotal)
  const strong = strokes.filter((anchor) => anchor.strong)
  if (strong.length) {
    const kept = consistentAnchors([...corners.map((anchor) => ({ ...anchor, weight: 1 })), ...strong.map((anchor) => ({ ...anchor, weight: 4 }))], fromTotal, toTotal)
    corners = kept
    strokes = strokes.filter((anchor) => !anchor.strong)
  }
  const ordered = [...corners].sort((a, b) => a.fromArc - b.fromArc)
  const gapFrom = fromTotal * 0.01
  const gapTo = toTotal * 0.01
  const spans = ordered.map(() => [])
  for (const anchor of strokes) {
    for (let index = 0; index < ordered.length; index += 1) {
      const current = ordered[index]
      const next = ordered[(index + 1) % ordered.length]
      const fromLength = ordered.length === 1 ? fromTotal : spanOffset(current.fromArc, next.fromArc, fromTotal) || fromTotal
      const toLength = ordered.length === 1 ? toTotal : spanOffset(current.toArc, next.toArc, toTotal) || toTotal
      const a = spanOffset(current.fromArc, anchor.fromArc, fromTotal)
      const b = spanOffset(current.toArc, anchor.toArc, toTotal)
      if (a < gapFrom || a > fromLength - gapFrom) continue
      if (b < gapTo || b > toLength - gapTo) continue
      spans[index].push({ anchor, a, b })
      break
    }
  }
  const result = [...ordered]
  for (const list of spans) {
    if (!list.length) continue
    list.sort((x, y) => x.a - y.a)
    const weight = list.map((entry) => entry.anchor.weight ?? 1)
    const previous = list.map(() => -1)
    let top = 0
    for (let i = 0; i < list.length; i += 1) {
      for (let j = 0; j < i; j += 1) {
        if (list[j].a + gapFrom * 0.4 <= list[i].a && list[j].b + gapTo * 0.4 <= list[i].b &&
          weight[j] + (list[i].anchor.weight ?? 1) > weight[i]) {
          weight[i] = weight[j] + (list[i].anchor.weight ?? 1)
          previous[i] = j
        }
      }
      if (weight[i] > weight[top]) top = i
    }
    for (let i = top; i >= 0; i = previous[i]) result.push(list[i].anchor)
  }
  return result.sort((a, b) => a.fromArc - b.fromArc)
}

// Anchors where an outline touches itself: two strokes that meet in a point
// (the arm and the leg of a "K" where they reach the stem) pass that point
// twice, once on each side of the neck the other glyph has there. Both
// passes are one place. When the corner of one pass is paired and the corner
// of the other is not, that one goes to the point across the stroke from its
// twin's partner: the neck then grows out of the point with both of its
// sides at once, instead of one side sliding along the stroke while the
// other stays behind (a nick where the strokes meet).
function pinchAnchors(from, to, pairs, anchors, fromSize, toSize) {
  const extra = []
  const sides = [
    { own: from, other: to, ownKey: 'from', otherKey: 'to', ownSize: fromSize, otherSize: toSize },
    { own: to, other: from, ownKey: 'to', otherKey: 'from', ownSize: toSize, otherSize: fromSize }
  ]
  for (const { own, other, ownKey, otherKey, ownSize, otherSize } of sides) {
    const paired = new Map(pairs.map((pair) => [pair[ownKey], pair[otherKey]]))
    const twinOf = (features, total, size, index) => features.findIndex((candidate, k) => k !== index && candidate.kind === 'corner' &&
      Math.hypot(candidate.point.x - features[index].point.x, candidate.point.y - features[index].point.y) < size * 0.004 &&
      arcDistance(candidate.arc, features[index].arc, total) > total * 0.05)
    own.features.forEach((feature, index) => {
      if (feature.kind !== 'corner' || paired.has(index)) return
      const twin = twinOf(own.features, own.total, ownSize, index)
      if (twin < 0 || !paired.has(twin)) return
      const partner = paired.get(twin)
      // The other glyph is pinched there too: its twin corners pair as corners.
      if (twinOf(other.features, other.total, otherSize, partner) >= 0) return
      // Across the stroke from the partner: the nearest point of its outline
      // that is not just along the outline from it.
      const at = other.features[partner]
      let best = null
      other.points.forEach((a, k) => {
        const b = other.points[(k + 1) % other.points.length]
        const ex = b.x - a.x
        const ey = b.y - a.y
        const length = ex * ex + ey * ey
        const u = length > 0 ? Math.max(0, Math.min(1, ((at.point.x - a.x) * ex + (at.point.y - a.y) * ey) / length)) : 0
        const distance = Math.hypot(a.x + ex * u - at.point.x, a.y + ey * u - at.point.y)
        const arc = other.cum[k] + (other.cum[k + 1] - other.cum[k]) * u
        if (distance > otherSize * 0.25 || arcDistance(arc, at.arc, other.total) < Math.max(other.total * 0.05, distance * 2)) return
        if (!best || distance < best.distance) best = { arc, distance }
      })
      if (!best) return
      const anchor = ownKey === 'from' ? { fromArc: feature.arc, toArc: best.arc } : { fromArc: best.arc, toArc: feature.arc }
      // Only where it runs round both outlines in order with the rest.
      const all = [...anchors, ...extra, anchor].sort((p, q) => p.fromArc - q.fromArc)
      const wraps = all.filter((entry, k) => all[(k + 1) % all.length].toArc < entry.toArc).length
      if (wraps <= 1) extra.push(anchor)
    })
  }
  return extra
}

// Whether two features lie in the same stretch between fixed anchors (sorted
// by fromArc, in the same order round both outlines), or both at the same
// anchor: (fromFeatureIndex, toFeatureIndex) => boolean.
function sameStretch(from, to, fixed) {
  const stretchOf = (arc, key, total) => {
    // Within reach of an anchor the feature is the anchor's own (a corner
    // that is the tip of a stroke end).
    const reach = total * 0.003
    let stretch = fixed.length - 1
    let offset = Infinity
    for (let index = 0; index < fixed.length; index += 1) {
      if (arcDistance(arc, fixed[index][key], total) <= reach) return index * 2
      const after = spanOffset(fixed[index][key], arc, total)
      if (after < offset) {
        offset = after
        stretch = index
      }
    }
    return stretch * 2 + 1
  }
  const a = from.features.map((feature) => stretchOf(feature.arc, 'fromArc', from.total))
  const b = to.features.map((feature) => stretchOf(feature.arc, 'toArc', to.total))
  return (i, j) => a[i] === b[j]
}

// Full pipeline for one pair of contours taken from two analysed glyphs.
// Returns null when no usable anchors exist (caller should fall back).
export function alignContours(fromGlyph, fromIndex, toGlyph, toIndex, { count = 96, drop = 0, curves = false, rotation = false, ...overrides } = {}) {
  const from = fromGlyph?.contours[fromIndex]
  const to = toGlyph?.contours[toIndex]
  if (!from || !to) return null
  if (from.points.length < 3 || to.points.length < 3 || !(from.total > 0) || !(to.total > 0)) return null
  if (Math.sign(from.area) !== Math.sign(to.area) || !from.area || !to.area) return null

  const branchMap = matchBranches(fromGlyph.skeleton, toGlyph.skeleton)
  // The anchors of the stroke pairing on these two outlines (stroke-match.js).
  // The strong ones (the ends of strokes, where a stroke leaves a junction)
  // say which stretch of one outline is which stretch of the other, so they
  // come first and corners are only paired within the same stretch: a corner
  // of a serif never goes to a corner of another stroke.
  const strokes = !rotation && overrides.strokes !== false
    ? (fromGlyph.strokeAnchors ?? []).filter((anchor) => anchor.fromContour === fromIndex && anchor.toContour === toIndex)
    : []
  const fixed = consistentAnchors(strokes.filter((anchor) => anchor.strong), from.total, to.total)
  const allowed = fixed.length ? sameStretch(from, to, fixed) : null
  let pairs = rotation ? [] : matchFeatures(from.features, to.features, branchMap, { ...overrides, allowed })
  if (overrides.spanCorners !== false) {
    pairs = [...pairs, ...pairSpanCorners(from, to, pairs).filter((pair) => !allowed || allowed(pair.from, pair.to))]
  }
  for (let removed = 0; removed < drop && pairs.length > 1; removed += 1) {
    let worst = 0
    pairs.forEach((pair, index) => {
      if (pair.cost > pairs[worst].cost) worst = index
    })
    pairs = pairs.filter((_, index) => index !== worst)
  }
  // Without corner pairs the stroke anchors may still pin the contours (a
  // round stroke end against a serif: see endAnchors in stroke-match.js).
  const strokeOnly = strokes.length >= 2
  if (!rotation && !strokeOnly) {
    if (!pairs.length) return null
    if (pairs.length < 2 && !pairs.some((pair) => from.features[pair.from].kind === 'corner')) return null
  }

  let anchors = rotation
    ? rotationAnchors(from, to)
    : pairs.map((pair) => ({
        fromArc: from.features[pair.from].arc,
        toArc: to.features[pair.to].arc
      }))
  if (!rotation) anchors = [...anchors, ...pinchAnchors(from, to, pairs, anchors, fromGlyph.size || 1, toGlyph.size || 1)]
  // Anchors from the per-stroke pairing (stroke-match.js), merged with the
  // corner anchors into one set that runs round both outlines in order.
  let strokeCount = 0
  if (strokes.length) {
    const own = [...fixed, ...strokes.filter((anchor) => !anchor.strong)]
    if (own.length) {
      const merged = insertStrokeAnchors(anchors, own, from.total, to.total)
      if (merged.length >= 2) {
        strokeCount = merged.filter((anchor) => anchor.kind).length
        anchors = merged
      }
    }
  }
  const resampled = resampleByAnchors(from, to, anchors, count)
  if (resampled.fromPoints.length < 3) return null

  let cost = 0
  for (let index = 0; index < resampled.fromPoints.length; index += 1) {
    const a = resampled.fromPoints[index]
    const b = resampled.toPoints[index]
    cost += (a.x - b.x) ** 2 + (a.y - b.y) ** 2
  }

  return {
    fromPoints: resampled.fromPoints,
    points: resampled.toPoints,
    cost,
    curves: curves ? resampleCurvesByAnchors(from, to, anchors, count) : null,
    fromShape: from,
    toShape: to,
    anchors: rotation || strokeCount ? anchors.length : pairs.length,
    strokeAnchors: strokeCount,
    rotation,
    pairs: pairs.map((pair) => ({
      from: from.features[pair.from],
      to: to.features[pair.to],
      cost: pair.cost
    })),
    unmatchedFrom: rotation ? [] : from.features.filter((_, index) => !pairs.some((pair) => pair.from === index)),
    unmatchedTo: rotation ? [] : to.features.filter((_, index) => !pairs.some((pair) => pair.to === index))
  }
}
