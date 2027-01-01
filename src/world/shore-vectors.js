// Check the cut before writing any vertex. A partial triangulation would
// otherwise leave a permanent opening even at the highest terrain detail.
export function completeCut(face, pieces, triangulate) {
  const area = (a,b,c) => (b.z-a.z)*(c.x-a.x)-(b.x-a.x)*(c.z-a.z)
  let expected=0, total=0
  for (let i=2; i<face.length; i++) expected+=area(face[0],face[i-1],face[i])
  const tolerance=Math.max(1e-16,Math.abs(expected)*1e-7)
  for (const piece of pieces) {
    const ring=piece.ring
    if (ring.length<3) return false
    const faces=piece.faces=ring.length===3 ? [[0,1,2]] : triangulate(ring)
    for (const [i,j,k] of faces) {
      const signed=area(ring[i],ring[j],ring[k])
      if (!Number.isFinite(signed) || signed < -tolerance) return false
      total+=signed
    }
  }
  return total>0 && Math.abs(total-expected)<=tolerance
}

// Sparse index in terrain coordinates. The grid only accelerates queries,
// it never determines the direction of a mapped bank.
export function shoreVectors(w, d, cols, rows) {
  const bins = new Map()
  const dx = w / cols,
    dz = d / rows
  const col = x => Math.floor((x + w / 2) / dx)
  const row = z => Math.floor((z + d / 2) / dz)
  const scanlines = new Map()
  const tiles = new Set()
  let tileSize, originX, originZ
  function tileKey(x,z) {
    return Math.floor((x-originX)/tileSize) + Math.floor((z-originZ)/tileSize)*65536
  }
  function covers(face) {
    return tileSize && face.every(p => tiles.has(tileKey(p.x,p.z)))
  }
  function add(ring, extent, ox, oz, size, feature = {}) {
    if (!tileSize) { tileSize=size; originX=ox; originZ=oz }
    tiles.add(tileKey(ox+size/2,oz+size/2))
    const points = ring.map(p => ({ x: ox + (size * p.x) / extent, z: oz + (size * p.y) / extent }))
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i]
      // Keep closing edges for parity only. Adjacent water features are
      // unioned, while an inner ring of the same feature remains an island.
      const u = b.x - a.x,
        v = b.z - a.z
      const edge = { points, i, a, u, v, ox, oz, size, feature }
      if (v)
        for (
          let j = Math.max(0, row(Math.min(a.z, b.z)));
          j <= Math.min(rows, row(Math.max(a.z, b.z)));
          j++
        ) {
          if (!scanlines.has(j)) scanlines.set(j, [])
          scanlines.get(j).push(edge)
        }
      // Vector tiles contain a buffer and artificial polygon closing edges.
      if (
        Math.max(a.x, b.x) <= ox ||
        Math.min(a.x, b.x) >= ox + size ||
        Math.max(a.z, b.z) <= oz ||
        Math.min(a.z, b.z) >= oz + size
      )
        continue
      const n = Math.ceil(Math.max(Math.abs(u) / dx, Math.abs(v) / dz))
      if (!n) continue
      let previous
      for (let j = 0; j <= n; j++) {
        const x = col(a.x + (u * j) / n),
          z = row(a.z + (v * j) / n)
        if (x < -1 || x > cols || z < -1 || z > rows) continue
        const key = x + z * (cols + 3)
        if (key === previous) continue
        previous = key
        if (!bins.has(key)) bins.set(key, [])
        bins.get(key).push(edge)
      }
    }
  }
  const active = new Set()
  function wet(x, z) {
    const edges = scanlines.get(row(z))
    if (!edges) return false
    active.clear()
    for (const e of edges) {
      if (x < e.ox || x >= e.ox + e.size || z < e.oz || z >= e.oz + e.size) continue
      if (e.a.z > z === e.points[e.i].z > z) continue
      if (e.a.x + ((z - e.a.z) * e.u) / e.v <= x) continue
      if (!active.delete(e.feature)) active.add(e.feature)
    }
    return active.size > 0
  }
  function align(field, confidence, detail) {
    const visited = new Uint8Array(field.length)
    for (const key of bins.keys()) {
      const j = Math.floor((key + 1) / (cols + 3)),
        i = key - j * (cols + 3)
      for (let y = Math.max(0, j - 1); y <= Math.min(rows, j + 2); y++)
        for (let x = Math.max(0, i - 1); x <= Math.min(cols, i + 2); x++) {
          const k = x + y * (cols + 1)
          if (visited[k] || confidence[k] < 0.5 || detail?.[k] > 0.5) continue
          visited[k] = 1
          const inside = wet(x * dx - w / 2, y * dz - d / 2)
          if (inside !== field[k] > 0.345) field[k] = inside ? 0.48 : 0.19
        }
    }
  }
  function crossing(a, b, hits = null) {
    const x = col((a.x + b.x) / 2),
      z = row((a.z + b.z) / 2)
    const u = b.x - a.x,
      v = b.z - a.z
    let hit
    for (let j = z - 1; j <= z + 1; j++)
      for (let i = x - 1; i <= x + 1; i++) {
        const edges = bins.get(i + j * (cols + 3))
        if (!edges) continue
        for (const edge of edges) {
          if (hit?.edge === edge) continue
          const det = u * edge.v - v * edge.u
          if (Math.abs(det) < 1e-14) continue
          const rx = edge.a.x - a.x,
            rz = edge.a.z - a.z
          const t = (rx * edge.v - rz * edge.u) / det,
            s = (rx * v - rz * u) / det
          if (t <= 0 || t >= 1 || s < 0 || s >= 1) continue
          const px = a.x + t * u - edge.ox,
            pz = a.z + t * v - edge.oz
          if (px < 0 || px >= edge.size || pz < 0 || pz >= edge.size) continue
          if (
            wet(a.x + (t - 0.00001) * u, a.z + (t - 0.00001) * v) ===
            wet(a.x + (t + 0.00001) * u, a.z + (t + 0.00001) * v)
          )
            continue
          if (hits) {
            // Overlapping features can describe the very same bank. Count the
            // transition once, keeping the longer ring for continuity. Never
            // merge opposite crossings, even in a sub-cell channel.
            const entering = det < 0
            const same = hits.find(p => p.entering === entering && Math.abs(p.t - t) < 1e-9)
            if (!same) hits.push({ t, edge, s, entering })
            else if (edge.points.length > same.edge.points.length) Object.assign(same, { t, edge, s })
            continue
          }
          if (hit && Math.abs(hit.t - t) > 1e-6) return null
          hit = { t, edge }
        }
      }
    return hit
  }
  // Clockwise terrain faces, OSM water on the positive side of a directed
  // MVT ring. Split along each complete bank, including two crossings of
  // the same triangle edge. Reject partial paths at tile seams.
  function trace(face, classify = false) {
    const boundary = [],
      incoming = [],
      outgoing = []
    for (let i = 0; i < face.length; i++) {
      const a = face[i],
        b = face[(i + 1) % face.length],
        hits = []
      boundary.push(a)
      crossing(a, b, hits)
      hits.sort((p, q) => p.t - q.t)
      for (const hit of hits) {
        const point = { x: a.x + hit.t * (b.x - a.x), z: a.z + hit.t * (b.z - a.z) }
        boundary.push(point)
        hit.point = point
        ;(hit.entering ? incoming : outgoing).push(hit)
      }
    }
    if (classify && !incoming.length && !outgoing.length) {
      const x = face.reduce((s,p) => s+p.x, 0)/face.length
      const z = face.reduce((s,p) => s+p.z, 0)/face.length
      return [{ ring:face, wet:wet(x,z) }]
    }
    if (!incoming.length || incoming.length !== outgoing.length || incoming.length > 6) return
    const pieces = [{ ring: boundary }]
    for (const start of incoming) {
      const points = start.edge.points,
        n = points.length - 1
      let end,
        length = Infinity
      for (const candidate of outgoing) {
        if (candidate.edge.points !== points || candidate.used) continue
        const run = (candidate.edge.i - start.edge.i + candidate.s - start.s + n) % n
        if (run < length) {
          end = candidate
          length = run
        }
      }
      // The exposed bank can switch polygons at a shared OSM node.
      // Only join exact matches strictly inside this face.
      let junction
      if (!end || length > 24) {
        const p = points[start.edge.i]
        const matches = outgoing.filter(q => !q.used && q.edge.a.x === p.x && q.edge.a.z === p.z)
        if (matches.length !== 1 || !insideFace(p, face)) return
        end = matches[0]
        junction = p
      }
      end.used = true
      const index = pieces.findIndex(p => p.ring.includes(start.point) && p.ring.includes(end.point))
      if (index < 0) return
      const { ring } = pieces.splice(index, 1)[0]
      const mid = junction ? [junction] : interiorBank(start.edge, end.edge, face)
      if (length > 1 && !mid.length) return
      if (start.edge.i !== end.edge.i && (!mid.length || mid[0] !== points[start.edge.i % n])) return
      const a = ring.indexOf(start.point),
        b = ring.indexOf(end.point)
      const arc = (i, j) => (i < j ? ring.slice(i, j + 1) : ring.slice(i).concat(ring.slice(0, j + 1)))
      pieces.push({ ring: arc(a, b).concat(mid.slice().reverse()), wet: true })
      pieces.push({ ring: arc(b, a).concat(mid), wet: false })
    }
    return pieces
  }
  return {
    add,
    crossing,
    trace,
    covers,
    wet,
    // Mark grid corners beside mapped banks, including channels entirely
    // between the samples of the lower resolution water coverage field.
    bankNodes() {
      const nodes = new Uint8Array((cols+1)*(rows+1))
      for (const key of bins.keys()) {
        const j = Math.floor((key+1)/(cols+3)), i = key-j*(cols+3)
        for (let z=Math.max(0,j); z<=Math.min(rows,j+1); z++)
          for (let x=Math.max(0,i); x<=Math.min(cols,i+1); x++) nodes[z*(cols+1)+x] = 1
      }
      return nodes
    },
    align,
    clear: () => {
      tiles.clear()
      bins.clear()
      scanlines.clear()
      active.clear()
    },
  }
}

function insideFace(p, face) {
  let sign = 0
  for (let k = 0; k < face.length; k++) {
    const q = face[k],
      r = face[(k + 1) % face.length]
    const side = (r.x - q.x) * (p.z - q.z) - (r.z - q.z) * (p.x - q.x)
    if (Math.abs(side) < 1e-12 || side * sign < 0) return false
    sign = Math.sign(side)
  }
  return true
}

// Restore original OSM bends between two cuts of the same convex face.
export function interiorBank(a, b, face) {
  if (!a || !b || a.points !== b.points || a.i === b.i) return []
  const points = a.points,
    n = points.length - 1
  const forward = (b.i - a.i + n) % n
  const step = forward <= n / 2 ? 1 : -1
  const count = Math.min(forward, n - forward)
  if (count > 24) return []
  const bends = []
  for (let j = 0; j < count; j++) {
    const p = points[(a.i + (step < 0 ? -1 : 0) + j * step + n) % n]
    if (!insideFace(p, face)) return []
    bends.push(p)
  }
  return bends
}
