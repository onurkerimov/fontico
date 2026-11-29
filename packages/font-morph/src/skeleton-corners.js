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
    // seg / t tie a flattened vertex back to its source curve segment.
    result.push(point.seg === undefined
      ? { x: point.x, y: point.y }
      : { x: point.x, y: point.y, seg: point.seg, t: point.t })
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

function pointAtArc(points, cum, arc) {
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
  if (count < 3) return { points, cum: cumulativeLengths(points), features: [], sharp: [] }

  const cum = cumulativeLengths(points)
  const total = cum[count]
  const bounds = boundsOf([points])
  const reference = size || Math.max(bounds.x2 - bounds.x1, bounds.y2 - bounds.y1) || 1
  const orient = Math.sign(signedArea(points)) || 1
  const window = Math.max(Math.min(reference * options.cornerWindow, total / 10), 1e-6)
  const fineWindow = window / 5
  const coarse = new Array(count)
  const sharp = []

  for (let index = 0; index < count; index += 1) {
    coarse[index] = turnAt(points, cum, cum[index], window)
    const fine = turnAt(points, cum, cum[index], fineWindow)
    coarse[index].sharp = fine.angle >= options.sharpAngle
    if (coarse[index].sharp) sharp.push(cum[index])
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

  const features = [...corners, ...extrema].sort((a, b) => a.arc - b.arc)
  return { points, cum, features, sharp }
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

function thin(source, width, height) {
  const image = Uint8Array.from(source)
  let active = []
  for (let index = 0; index < image.length; index += 1) if (image[index]) active.push(index)
  const neighborOffsets = NEIGHBOR_DX.map((dx, k) => NEIGHBOR_DY[k] * width + dx)
  let changed = true

  while (changed) {
    changed = false
    for (let step = 0; step < 2; step += 1) {
      const remove = []
      for (const index of active) {
        const p = neighborOffsets.map((offset) => image[index + offset])
        const count = p[0] + p[1] + p[2] + p[3] + p[4] + p[5] + p[6] + p[7]
        if (count < 2 || count > 6) continue
        let transitions = 0
        for (let k = 0; k < 8; k += 1) if (!p[k] && p[(k + 1) % 8]) transitions += 1
        if (transitions !== 1) continue
        // p[0]=N p[2]=E p[4]=S p[6]=W
        if (step === 0) {
          if (p[0] && p[2] && p[4]) continue
          if (p[2] && p[4] && p[6]) continue
        } else {
          if (p[0] && p[2] && p[6]) continue
          if (p[0] && p[4] && p[6]) continue
        }
        remove.push(index)
      }
      if (remove.length) {
        changed = true
        for (const index of remove) image[index] = 0
        active = active.filter((index) => image[index])
      }
    }
  }

  // Remove staircase pixels so every chain pixel has exactly two neighbours.
  for (const index of active) {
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

function extractGraph(image, width, distance) {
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

  return pruneGraph(nodes, branches, width, distance)
}

function pruneGraph(nodes, initialBranches, width, distance) {
  let branches = initialBranches.map((branch) => ({ ...branch, alive: true }))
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
      if (stub || serif) drop.push(index)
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

  return branches.filter((branch) => branch.alive)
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
  const rawBranches = extractGraph(thinned, width, distance)
  if (!rawBranches.length) return null

  const toWorld = (pixel) => ({
    x: originX + ((pixel % width) + 0.5) * cell,
    y: originY + (Math.floor(pixel / width) + 0.5) * cell
  })

  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  const branches = rawBranches.map((branch, id) => {
    let pixels = branch.pixels
    let points = pixels.map(toWorld)
    const first = points[0]
    const last = points[points.length - 1]
    const dx = last.x - first.x
    const dy = last.y - first.y
    // Canonical direction: top to bottom, or left to right for flat strokes.
    if (!branch.closed && (Math.abs(dy) >= Math.abs(dx) ? dy < 0 : dx < 0)) {
      pixels = [...pixels].reverse()
      points = [...points].reverse()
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

  return { branches, frame, cell, size, bounds: { x1, y1, x2, y2 } }
}

function normalizeToFrame(point, frame) {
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
    contours: cleaned.map((contour) => {
      const detected = detectCorners(contour.points, { size, hole: contour.hole, ...overrides })
      const features = detected.features.map((feature) => ({
        ...feature,
        skeleton: describePoint(feature.point, skeleton, fallbackFrame)
      }))
      return {
        hole: contour.hole,
        curves: contour.curves,
        points: detected.points,
        cum: detected.cum,
        total: detected.cum[detected.points.length] || 0,
        area: detected.points.length >= 3 ? signedArea(detected.points) : 0,
        features,
        sharp: detected.sharp
      }
    })
  }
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
    if (candidate.cost > 1.1) break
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
  if (from.kind !== to.kind) return Infinity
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

  const gain = Array.from({ length: m }, (_, i) => Array.from({ length: n }, (_, j) => {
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
    cost: featureCost(fromFeatures[pair.from], toFeatures[pair.to], branchMap, overrides)
  }))
}

// ---------------------------------------------------------------------------
// Anchor-based resampling
// ---------------------------------------------------------------------------

function spanLength(start, end, total) {
  const length = end - start
  return length > 1e-9 ? length : length + total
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
    const fractions = []
    for (let step = 0; step < steps; step += 1) fractions.push(step / steps)

    const addSharp = (shape, startArc, length) => {
      for (const arc of shape.sharp) {
        let offset = arc - startArc
        if (offset < 0) offset += shape.total
        if (offset <= 1e-6 || offset >= length - 1e-6) continue
        fractions.push(offset / length)
      }
    }
    addSharp(from, current.fromArc, fromLength)
    addSharp(to, current.toArc, toLength)
    fractions.sort((a, b) => a - b)

    anchorIndices.push(fromPoints.length)
    let previous = -1
    for (const fraction of fractions) {
      if (fraction - previous < 1e-7) continue
      previous = fraction
      fromPoints.push(pointAtArc(from.points, from.cum, current.fromArc + fraction * fromLength))
      toPoints.push(pointAtArc(to.points, to.cum, current.toArc + fraction * toLength))
    }
  }

  return { fromPoints, toPoints, anchorIndices }
}

// ---------------------------------------------------------------------------
// Curve output
// ---------------------------------------------------------------------------

// Source curve segments of a contour as cubics [x0,y0,x1,y1,x2,y2,x3,y3].
// Contours analysed from plain polygons get one straight cubic per edge.
function curveSource(shape) {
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
function locateOnCurves(points, cum, arc) {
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

function pieceBetween(source, cum, startArc, endArc) {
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
  return pieces.map((piece, index) => {
    const incoming = endTangent(pieces[(index - 1 + pieces.length) % pieces.length])
    const outgoing = startTangent(piece)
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
  const ordered = [...anchors].sort((a, b) => a.fromArc - b.fromArc)

  for (let index = 0; index < ordered.length; index += 1) {
    const current = ordered[index]
    const next = ordered[(index + 1) % ordered.length]
    const fromLength = ordered.length === 1 ? from.total : spanLength(current.fromArc, next.fromArc, from.total)
    const toLength = ordered.length === 1 ? to.total : spanLength(current.toArc, next.toArc, to.total)
    const share = (fromLength / from.total + toLength / to.total) / 2
    const steps = Math.max(1, Math.round((count * share) / 3))
    const fractions = []
    for (let step = 0; step < steps; step += 1) fractions.push(step / steps)

    const addNodes = (shape, source, startArc, length) => {
      source.points.forEach((point, pointIndex) => {
        if (point.t !== 0) return
        let offset = shape.cum[pointIndex] - startArc
        if (offset < 0) offset += shape.total
        if (offset <= 1e-6 || offset >= length - 1e-6) return
        fractions.push(offset / length)
      })
    }
    addNodes(from, fromSource, current.fromArc, fromLength)
    addNodes(to, toSource, current.toArc, toLength)
    fractions.sort((a, b) => a - b)

    const cuts = []
    for (const fraction of fractions) {
      if (cuts.length && fraction - cuts[cuts.length - 1] < 1e-7) continue
      cuts.push(fraction)
    }
    cuts.push(1)

    for (let cut = 0; cut < cuts.length - 1; cut += 1) {
      fromCurves.push(pieceBetween(
        fromSource, from.cum,
        current.fromArc + cuts[cut] * fromLength,
        current.fromArc + cuts[cut + 1] * fromLength
      ))
      toCurves.push(pieceBetween(
        toSource, to.cum,
        current.toArc + cuts[cut] * toLength,
        current.toArc + cuts[cut + 1] * toLength
      ))
    }
  }

  const fromSmooth = smoothJoints(fromCurves)
  const toSmooth = smoothJoints(toCurves)
  return {
    fromCurves,
    toCurves,
    smooth: fromSmooth.map((flag, index) => flag && toSmooth[index])
  }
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

// Full pipeline for one pair of contours taken from two analysed glyphs.
// Returns null when no usable anchors exist (caller should fall back).
export function alignContours(fromGlyph, fromIndex, toGlyph, toIndex, { count = 96, drop = 0, curves = false, ...overrides } = {}) {
  const from = fromGlyph?.contours[fromIndex]
  const to = toGlyph?.contours[toIndex]
  if (!from || !to) return null
  if (from.points.length < 3 || to.points.length < 3 || !(from.total > 0) || !(to.total > 0)) return null
  if (Math.sign(from.area) !== Math.sign(to.area) || !from.area || !to.area) return null

  const branchMap = matchBranches(fromGlyph.skeleton, toGlyph.skeleton)
  let pairs = matchFeatures(from.features, to.features, branchMap, overrides)
  for (let removed = 0; removed < drop && pairs.length > 1; removed += 1) {
    let worst = 0
    pairs.forEach((pair, index) => {
      if (pair.cost > pairs[worst].cost) worst = index
    })
    pairs = pairs.filter((_, index) => index !== worst)
  }
  if (!pairs.length) return null
  if (pairs.length < 2 && !pairs.some((pair) => from.features[pair.from].kind === 'corner')) return null

  const anchors = pairs.map((pair) => ({
    fromArc: from.features[pair.from].arc,
    toArc: to.features[pair.to].arc
  }))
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
    anchors: pairs.length,
    pairs: pairs.map((pair) => ({
      from: from.features[pair.from],
      to: to.features[pair.to],
      cost: pair.cost
    })),
    unmatchedFrom: from.features.filter((_, index) => !pairs.some((pair) => pair.from === index)),
    unmatchedTo: to.features.filter((_, index) => !pairs.some((pair) => pair.to === index))
  }
}
