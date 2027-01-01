import { roadRuns, runSize, distanceSquared } from './road-runs.js'
import { fitRoadBends } from './bends.js'
import { roads as roadConfig } from '../config.js'
// Calcule les largeurs en courbe et raccorde les altitudes aux intersections.
export function fitRoadProfiles({
  network,
  halfWidth,
  edge,
  symbolScale,
  bins,
  bucketSize,
  bucketKey,
  refinement,
  portalKey,
}) {
  // Relax elevation continuously through changes of road class.
  const grades = new Map()
  for (let arr of network.paths) {
    let prev
    for (let p of arr) {
      let id = portalKey({ x: p.x / network.unit, z: p.z / network.unit })
      if (!grades.has(id)) grades.set(id, { pts: [], links: [], y: p.y })
      let g = grades.get(id)
      g.pts.push(p)
      if (arr.tunnel) g.tunnel = true
      if (network.decks.includes(arr)) {
        g.fixed = true
        g.y = p.y
      }
      if (prev && prev !== g) {
        prev.links.push(g)
        g.links.push(prev)
      }
      prev = g
    }
  }

  for (let g of grades.values()) g.width = symbolScale
  const turns = []
  network.bendStats = fitRoadBends(grades, edge, network.unit, network.reportBend, turns)
  // The same reference width applies to every class, including bridge decks.
  // Track geometric reductions independently of the material/paint classification.
  const auditWidth = (network.widthAudit = {
    nominalMetres: 2 * roadConfig.halfWidthM * symbolScale,
    invalid: 0,
    constrained: 0,
    points: 0,
  })
  for (const g of grades.values())
    for (const p of g.pts) {
      const total = g.width + (p.flare || 0) * 0.5
      auditWidth.points++
      if (!(g.width > 0 && total <= symbolScale + 1e-7)) {
        auditWidth.invalid++
        p.flare = p.flareX = p.flareZ = 0
        p.roadScale = symbolScale
      } else {
        p.roadScale = g.width
        if (total < symbolScale - 1e-7) auditWidth.constrained++
      }
      refinement = Math.max(refinement, 1 / p.roadScale)
    }
  if (auditWidth.invalid) console.warn('Largeurs de route corrigées', auditWidth)
  // Detect where exaggerated road footprints meet, including arms of the
  // same hairpin. Work in map space before the terrain is triangulated.
  const reach2 = (4 * halfWidth * (symbolScale + 1e-7)) ** 2
  for (let arr of network.paths) {
    if (network.decks.includes(arr)) continue
    for (let i = 0; i < arr.length; i++) {
      let p = arr[i],
        half = halfWidth * p.roadScale
      p.shared = Infinity
      let lo = i,
        hi = i
      while (lo > 0 && p.s - arr[lo].s < half) lo--
      while (hi < arr.length - 1 && arr[hi].s - p.s < half) hi++
      let a = arr[lo],
        b = arr[hi],
        ax = p.x - a.x,
        az = p.z - a.z,
        bx = b.x - p.x,
        bz = b.z - p.z
      if (!p.visual && ax * bx + az * bz < 0.78 * Math.hypot(ax, az) * Math.hypot(bx, bz))
        p.shared = -1.35 * half
      let sum = p.y,
        weight = 1
      const segments = bins[0].get(bucketKey(Math.floor(p.x / bucketSize), Math.floor(p.z / bucketSize))) || []
      const runs = roadRuns(segments)
      // The exact interaction test below is bounded by twice the sum
      // of the two nominal half-widths, including the arms of hairpins.
      for (let j = 0; j < segments.length; j++) {
        if (runs && j % runSize === 0 && distanceSquared(runs[j / runSize], p.x, p.z) > reach2) {
          j += runSize - 1
          continue
        }
        const s = segments[j]
        let u = p.x - s.a.x,
          v = p.z - s.a.z,
          t = Math.max(0, Math.min(1, (u * s.vx + v * s.vz) / (s.l * s.l)))
        let other = halfWidth * (s.a.roadScale + t * (s.b.roadScale - s.a.roadScale))
        if (
          network.paths[s.branch - 1] === arr &&
          ((p.visual && Math.hypot(u - t * s.vx, v - t * s.vz) > 2 * network.unit) ||
            Math.abs(p.s - s.a.s - t * s.l) < 2.6 * half)
        )
          continue
        let d2 = (u - t * s.vx) ** 2 + (v - t * s.vz) ** 2
        if (d2 > 4 * (half + other) ** 2) continue
        let gap = Math.sqrt(d2)
        let reach = (half + other) * 1.16
        p.shared = Math.min(p.shared, gap - reach)
        if (gap < reach) {
          let wt = (1 - gap / reach) ** 2 * Math.min(1, s.l / half)
          sum += wt * (s.a.y + t * (s.b.y - s.a.y))
          weight += wt
        }
      }
      p.shared = Math.min(p.shared, half * 3)
      p.junctionY = sum / weight
    }
    // Continue the unpainted zone across a tight apex.
    for (let pass of [1, -1])
      for (let i = pass > 0 ? 1 : arr.length - 2; i >= 0 && i < arr.length; i += pass) {
        let p = arr[i],
          q = arr[i - pass]
        p.shared = Math.min(p.shared, q.shared + Math.abs(p.s - q.s))
      }
  }
  for (let arr of network.paths)
    for (let p of arr)
      if (p.junctionY != null) {
        p.y = p.junctionY
        if (network.metresAt) p.meters = network.metresAt(p.y)
      }

  for (let g of grades.values()) if (!g.fixed) g.y = g.pts[0].y
  for (let k = 0; k < 32; k++) {
    for (let g of grades.values()) {
      if (g.fixed || g.links.length < 2) continue
      let sum = 0,
        w = 0,
        a = g.pts[0]
      for (let h of g.links) {
        let b = h.pts[0],
          t = 1 / Math.max(0.5, Math.hypot(a.x - b.x, a.z - b.z) / network.unit)
        sum += t * h.y
        w += t
      }
      g.next = g.y + 0.43 * (sum / w - g.y)
    }
    for (let g of grades.values()) if (g.next != null) g.y = g.next
  }
  for (let g of grades.values())
    for (let p of g.pts) {
      p.y = g.y
      if (network.metresAt) p.meters = network.metresAt(p.y)
    }
  return { turns, refinement }
}
