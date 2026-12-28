import { visualSpline } from './bends.js'
// Lisse les axes destinés au rendu en conservant les points de raccordement.
export function prepareRoadAxes({ network, portals, portalKey, important, joins }) {
  // Work on a separate display graph. Keep intersections and bridge portals fixed.
  const lines = new Map(),
    nodes = new Map()
  for (let r of network.roads) {
    let pts = []
    function append(x, z, end) {
      let id = end && portalKey({ x, z }),
        p = id && nodes.get(id)
      if (!p) {
        p = { x, z, ox: x, oz: z, links: [], fixed: false }
        nodes.set(id || p, p)
      }
      if (important.has(r)) p.fixed = true
      let prev = pts.at(-1)
      if (prev && prev !== p) {
        prev.links.push(p)
        p.links.push(prev)
      }
      pts.push(p)
    }
    let a = r.line[0]
    append(a.x, a.z, true)
    if (a.adj?.length > 2 || a.crossing) pts[0].crossing = true
    for (let b of r.line.slice(1)) {
      let n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 8)
      for (let j = 1; j < n; j++) append(a.x + ((b.x - a.x) * j) / n, a.z + ((b.z - a.z) * j) / n, false)
      append(b.x, b.z, b === r.line.at(-1))
      if (b.adj?.length > 2 || b.crossing) pts.at(-1).crossing = true
      a = b
    }
    lines.set(r, pts)
  }
  for (let k = 0; k < 13; k++) {
    for (let p of nodes.values()) {
      if (p.fixed || p.crossing || p.links.length !== 2) continue
      let [a, b] = p.links,
        dx = (a.x + b.x - 2 * p.x) * 0.38,
        dz = (a.z + b.z - 2 * p.z) * 0.38
      let x = p.x + dx - p.ox,
        z = p.z + dz - p.oz,
        t = Math.min(1, 13 / (Math.hypot(x, z) || 1))
      p.nx = p.ox + x * t
      p.nz = p.oz + z * t
    }
    for (let p of nodes.values())
      if (p.nx != null) {
        p.x = p.nx
        p.z = p.nz
      }
  }
  // Relax a short arc across each simple road/deck joint in display space.
  // Arc-length weighting keeps densely sampled bends from becoming corners.
  const curved = new Set()
  for (let r of important) {
    let pts = lines.get(r)
    for (let root of [pts[0], pts.at(-1)]) {
      if (root.links.length !== 2) continue
      for (let first of root.links) {
        let prev = root,
          p = first,
          len = 0
        curved.add(root)
        while (p && p !== root && p.links.length === 2 && len < 110) {
          len += Math.hypot(p.ox - prev.ox, p.oz - prev.oz)
          if (len >= 110) break
          curved.add(p)
          let next = p.links.find(q => q !== prev)
          prev = p
          p = next
        }
      }
    }
  }
  for (let k = 0; k < 76; k++) {
    for (let p of curved) {
      if (p.crossing) continue
      let [a, b] = p.links,
        u = Math.hypot(p.ox - a.ox, p.oz - a.oz),
        v = Math.hypot(p.ox - b.ox, p.oz - b.oz)
      if (u + v < 1e-6) continue
      let x = p.x + 0.84 * ((a.x * v + b.x * u) / (u + v) - p.x) - p.ox
      let z = p.z + 0.84 * ((a.z * v + b.z * u) / (u + v) - p.z) - p.oz
      let t = Math.min(1, 19 / (Math.hypot(x, z) || 1))
      p.nx = p.ox + x * t
      p.nz = p.oz + z * t
    }
    for (let p of curved)
      if (p.nx != null) {
        p.x = p.nx
        p.z = p.nz
      }
  }
  portals.clear()
  for (let r of important) {
    let pts = lines.get(r)
    for (let [p, q] of [
      [pts[0], pts[1]],
      [pts.at(-1), pts.at(-2)],
    ]) {
      let len = Math.hypot(q.x - p.x, q.z - p.z)
      if (len)
        portals.set(portalKey(p), {
          x: p.x * network.unit,
          z: p.z * network.unit,
          dx: (q.x - p.x) / len,
          dz: (q.z - p.z) / len,
        })
    }
  }

  for (let r of network.roads) {
    let pts = lines.get(r)
    for (let p of [pts[0], pts.at(-1)]) if (p.ox != null) p.join = joins.get(portalKey({ x: p.ox, z: p.oz }))
  }
  // Pin the smoothed approach at every bridge, branch, tunnel and network seam.
  const audit = (network.axisAudit = { sections: 0, anchors: 0 })
  function visualLine(r) {
    const src = lines.get(r)
    if (
      r.preview ||
      r.both ||
      r.unverified ||
      r.protectedSpan ||
      r.structure === 'bridge' ||
      r.structure === 'tunnel' ||
      important.has(r)
    )
      return src
    let out = [src[0]],
      first = 0
    for (let i = 1; i < src.length; i++) {
      const p = src[i]
      if (i < src.length - 1 && !p.crossing && !p.fixed && p.links.length === 2 && !curved.has(p)) continue
      if (p.crossing) audit.anchors++
      const span = src.slice(first, i + 1)
      const smooth = span.length >= 14 ? visualSpline(span) : span
      if (smooth !== span) {
        audit.sections++
        for (let j = 1; j < smooth.length - 1; j++) smooth[j].visual = true
      }
      for (let j = 1; j < smooth.length; j++) out.push(smooth[j])
      first = i
    }
    return out
  }
  return visualLine
}
