import { prepareRoadAxes } from './road-axes.js'
import { alignDecks } from './deck-grades.js'
import { fitRoadProfiles } from './road-profiles.js'
import { buildRoadSampler } from './road-sampler.js'
import { gradeShoulders } from './shoulders.js'
import { buildRoadMesh } from './road-mesh.js'
import { roads as roadConfig } from '../config.js'
import { V } from '../engine/math.js'
// Prépare le réseau, puis renvoie les opérations de découpe et de rendu.
export function gradeRoads(
  network,
  mapWidth,
  mapDepth,
  columns,
  rows,
  grid,
  mask,
  heightScale,
  waterCoverage,
  waterLevel,
) {
  const halfWidth = (network.halfWidth = roadConfig.halfWidthM * network.unit),
    edge = (halfWidth * 137) / 119,
    cellWidth = mapWidth / (columns - 1),
    cellDepth = mapDepth / (rows - 1)

  const symbolScale = Math.min(1, Math.max(0.34, Math.max(mapWidth, mapDepth) / network.unit / 5700))

  const cellDiagonal = Math.hypot(cellWidth, cellDepth),
    margin = halfWidth * 0.42,
    radius = edge + margin,
    cells = new Set(),
    bridges = new Set()
  const source = grid.slice(),
    bins = [new Map(), new Map()],
    bucketSize = Math.max(0.022, edge * 1.6),
    bucketKey = (i, j) => i + 4096 * j
  function elevation(x, z) {
    let u = (x + mapWidth / 2) / cellWidth,
      v = (z + mapDepth / 2) / cellDepth,
      i = Math.floor(u),
      j = Math.floor(v),
      k = i + j * columns
    u -= i
    v -= j
    return (
      (1 - v) * ((1 - u) * source[k] + u * source[k + 1]) +
      v * ((1 - u) * source[k + columns] + u * source[k + columns + 1])
    )
  }
  const roadAltitude = network.profile ? network.profile(elevation) : elevation
  let refinement = 1
  network.paths = []
  network.decks = []
  // Major structures only. Measure the travelled span in map metres.
  const portals = new Map(),
    portalKey = p => p.x.toFixed(2) + ',' + p.z.toFixed(2)
  const important = new Set()
  for (let r of network.roads)
    if (r.structure === 'bridge') {
      let L = 0,
        line = r.line
      for (let i = 1; i < line.length; i++)
        L += Math.hypot(line[i].x - line[i - 1].x, line[i].z - line[i - 1].z)
      if (L < 0.1) continue
      important.add(r)
      for (let [p, q] of [
        [line[0], line[1]],
        [line.at(-1), line.at(-2)],
      ]) {
        let l = Math.hypot(q.x - p.x, q.z - p.z)
        if (l)
          portals.set(portalKey(p), {
            x: p.x * network.unit,
            z: p.z * network.unit,
            dx: (q.x - p.x) / l,
            dz: (q.z - p.z) / l,
          })
      }
    }
  // Both approaches share one cross-section, regardless of travel direction.

  const joins = new Map()
  for (let road of network.roads) {
    for (let p of [road.line[0], road.line.at(-1)]) {
      let id = portalKey(p)
      if (!joins.has(id)) joins.set(id, { count: 0 })
      let j = joins.get(id)
      if (road.both) j.paired = (j.paired || 0) + 1

      j.count++
    }
  }

  function appendRoadPath(line, mode, structure, road) {
    let head = line[0].join || joins.get(portalKey(line[0])),
      tail = line.at(-1).join || joins.get(portalKey(line.at(-1)))

    let start = portals.get(portalKey(line[0])),
      finish = portals.get(portalKey(line.at(-1)))
    let arr = [],
      bridge = structure === 'bridge'
    for (let p of line) {
      let b = new V(p.x * network.unit, 0, p.z * network.unit),
        a = arr.at(-1)
      if (a) {
        let n = Math.ceil(a.distanceTo(b) / Math.min(0.03, Math.max(0.008, 14 * network.unit)))
        if (!n) continue
        for (let i = 1; i < n; i++) arr.push(a.clone().lerp(b, i / n))
      }
      b.visual = p.visual
      b.crossing = p.crossing
      b.noWall = p.crossing || p.fixed || road.protectedSpan || road.preview || road.structure === 'tunnel'
      arr.push(b)
    }
    if (arr.length < 2) return
    refinement = Math.max(refinement, 1 / symbolScale)
    arr.tunnel = road.structure === 'tunnel'
    arr.halfWidth = halfWidth * symbolScale

    network.paths.push(arr)
    let length = 0
    arr.forEach((p, i) => {
      if (i) length += p.distanceTo(arr[i - 1])
      p.s = length
      p.mode = mode
      if (
        (head.count >= 3 && length < 55 * network.unit) ||
        (tail.count >= 3 && arr.at(-1).distanceTo(p) < 55 * network.unit)
      )
        p.noWall = true
      p.raw = roadAltitude(p.x, p.z)
    })

    // Taper out retaining faces before junctions and bridge approaches.
    for (const step of [1, -1]) {
      let anchor = Infinity
      for (let i = step > 0 ? 0 : arr.length - 1; i >= 0 && i < arr.length; i += step) {
        const p = arr[i]
        if (p.crossing) anchor = p.s
        if (Math.abs(p.s - anchor) < 32 * network.unit) p.noWall = true
      }
    }
    for (const p of arr) p.roadScale = symbolScale

    if (mode === 2) {
      arr[0].mergeEnd = head.paired === 1
      arr.at(-1).mergeEnd = tail.paired === 1
    }
    if (bridge) {
      arr.apronStart = (road.apronStart || 0) * network.unit
      arr.apronEnd = (road.apronEnd || 0) * network.unit
      arr.detectedBy = road.detectedBy
      arr.channel = road.channel
      arr.assetId = road.assetId
      arr.model = road.model
      network.decks.push(arr)
    }
    const smooth = Math.min(0.31, Math.max(0.027, 68 * network.unit))
    arr.forEach((p, i) => {
      let y = 0,
        n = 0,
        sx = 0,
        sxx = 0,
        sxy = 0
      for (let j = Math.max(0, i - 40); j <= Math.min(arr.length - 1, i + 40); j++) {
        let q = arr[j],
          x = (q.s - p.s) / smooth
        if (Math.abs(x) >= 1) continue
        let wt = (1 + Math.cos(Math.PI * x)) * 0.5
        sx += wt * x
        sxx += wt * x * x
        sxy += wt * x * q.raw
        y += q.raw * wt
        n += wt
      }
      // Local linear fit keeps a steady grade even with uneven GPS spacing.
      let det = n * sxx - sx * sx,
        fit = det > 1e-9 ? (y * sxx - sx * sxy) / det : y / n
      let t = p.s / length
      p.y = bridge
        ? arr[0].raw * (1 - t) + arr.at(-1).raw * t + 0.004 * Math.sin(Math.PI * t)
        : p.raw + (fit - p.raw) * Math.min(1, (2 * p.s) / smooth, (2 * (length - p.s)) / smooth)
      if (network.metresAt) p.meters = network.metresAt(p.y)
      if (!i) return
      let a = arr[i - 1],
        vx = p.x - a.x,
        vz = p.z - a.z,
        l = p.s - a.s
      let seg = {
        branch: network.paths.length,

        start,
        finish,
        length,
        a,
        b: p,
        vx,
        vz,
        l,
        first: i === 1,
        last: i === arr.length - 1,
      }
      let pad = radius * Math.max(a.roadScale, p.roadScale) + cellDiagonal * 2
      let xmin = Math.min(a.x, p.x) - pad,
        xmax = Math.max(a.x, p.x) + pad,
        zmin = Math.min(a.z, p.z) - pad,
        zmax = Math.max(a.z, p.z) + pad
      let map = bins[+bridge]
      for (let j = Math.floor(zmin / bucketSize); j <= Math.floor(zmax / bucketSize); j++)
        for (let i = Math.floor(xmin / bucketSize); i <= Math.floor(xmax / bucketSize); i++) {
          let k = bucketKey(i, j)
          if (!map.has(k)) map.set(k, [])
          map.get(k).push(seg)
        }
      for (
        let j = Math.max(0, Math.floor((zmin + mapDepth / 2) / cellDepth));
        j < rows - 1 && j <= (zmax + mapDepth / 2) / cellDepth;
        j++
      )
        for (
          let i = Math.max(0, Math.floor((xmin + mapWidth / 2) / cellWidth));
          i < columns - 1 && i <= (xmax + mapWidth / 2) / cellWidth;
          i++
        ) {
          let k = i + j * columns
          if (bridge) bridges.add(k)
          else cells.add(k)
        }
    })
  }

  const visualLine = prepareRoadAxes({ network, portals, portalKey, important, joins })

  for (let r of network.roads)
    appendRoadPath(visualLine(r), r.preview ? 3 : r.both ? 2 : 1, important.has(r) ? 'bridge' : 'ground', r)

  alignDecks({
    network,
    mapWidth,
    mapDepth,
    columns,
    rows,
    heightScale,
    waterCoverage,
    waterLevel,
    halfWidth,
    elevation,
    portalKey,
  })

  const { turns, refinement: meshRefinement } = fitRoadProfiles({
    network,
    halfWidth,
    edge,
    symbolScale,
    bins,
    bucketSize,
    bucketKey,
    refinement,
    portalKey,
  })

  const query = buildRoadSampler({
    network,
    mapWidth,
    mapDepth,
    columns,
    rows,
    halfWidth,
    edge,
    cellWidth,
    cellDepth,
    symbolScale,
    cellDiagonal,
    margin,
    radius,
    cells,
    bins,
    bucketSize,
    bucketKey,
    turns,
  })

  // Narrow shoulder transition. Always blend from the untouched surface.
  function conform(h, bed, r) {
    let t = Math.max(0, Math.min(1, (radius - r) / margin))
    return h + (bed - h) * t * t * (3 - 2 * t)
  }
  const pinned = gradeShoulders({
    network,
    mapWidth,
    mapDepth,
    columns,
    rows,
    grid,
    mask,
    edge,
    cellWidth,
    cellDepth,
    cellDiagonal,
    radius,
    cells,
    source,
    query,
  })

  return buildRoadMesh({
    network,
    mapWidth,
    mapDepth,
    columns,
    grid,
    heightScale,
    waterCoverage,
    halfWidth,
    edge,
    cellWidth,
    cellDepth,
    cellDiagonal,
    margin,
    radius,
    cells,
    bridges,
    elevation,
    refinement: meshRefinement,
    query,
    conform,
    pinned,
  })
}
