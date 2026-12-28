// Petits polygones simples, orientés dans le sens horaire en XZ.
// Les arêtes du contour sont imposées. Seules les diagonales sont libres.
function area(a, b, c) {
  return (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z)
}

function cotangent(p, a, b) {
  return ((a.x - p.x) * (b.x - p.x) + (a.z - p.z) * (b.z - p.z)) / Math.abs(area(p, a, b))
}

// Essayer les triangles incidents à la
// première arête, puis vérifier le critère de Delaunay sur chaque diagonale.
export function triangulate(points) {
  const memo = points.length > 5 ? new Map() : null
  function solve(first, last) {
    if (last === first + 1) return []
    if (!memo) return search(first, last)
    const key = first * points.length + last
    if (!memo.has(key)) memo.set(key, search(first, last))
    return memo.get(key)
  }
  function search(first, last) {
    const a = points[first], b = points[last]
    for (let i = first + 1; i < last; i++) {
      const c = points[i]
      if (area(a, c, b) <= 0) continue
      const left = solve(first, i)
      if (!left || (left.length && cotangent(b, a, c) + cotangent(points[left[1]], a, c) < -1e-9)) continue
      const right = solve(i, last)
      if (!right || (right.length && cotangent(a, c, b) + cotangent(points[right[1]], c, b) < -1e-9)) continue
      return [first, i, last, ...left, ...right]
    }
    return null
  }
  return solve(0, points.length - 1)
}

// Index local des segments OSM. Un segment long est découpé en tronçons
// courts pour éviter de visiter tout le rectangle englobant d'une diagonale.
export function indexRing(cells, ring, extent, left, top, unit, width, depth, nx, nz) {
  const dx = width / nx, dz = depth / nz
  let a = ring.at(-1)
  for (const b of ring) {
    const x = left + unit * a.x / extent, z = top + unit * a.y / extent
    const u = unit * (b.x - a.x) / extent, v = unit * (b.y - a.y) / extent
    const seam = (!u && (a.x === 0 || a.x === extent)) || (!v && (a.y === 0 || a.y === extent))
    a = b
    if (seam || (!u && !v)) continue
    const count = Math.ceil(Math.max(Math.abs(u / dx), Math.abs(v / dz)))
    const segment = { x: x - width / 2, z: z - depth / 2, u, v }
    for (let n = 0; n < count; n++) {
      const i0 = Math.floor((x + u * n / count) / dx)
      const i1 = Math.floor((x + u * (n + 1) / count) / dx)
      const j0 = Math.floor((z + v * n / count) / dz)
      const j1 = Math.floor((z + v * (n + 1) / count) / dz)
      for (let j = Math.max(0, Math.min(j0, j1)); j <= Math.min(nz - 1, Math.max(j0, j1)); j++)
        for (let i = Math.max(0, Math.min(i0, i1)); i <= Math.min(nx - 1, Math.max(i0, i1)); i++) {
          const key = j * (nx + 1) + i
          if (!cells.has(key)) cells.set(key, [])
          const list = cells.get(key)
          if (list.length < 32 && list.at(-1) !== segment) list.push(segment)
        }
    }
  }
}

// Subdivision binaire de la seule arête partagée. Les extrémités sur les
// triangles voisins restent fixes. La chaîne est monotone dans l'axe AB.
export function adaptBank(wet, rim, segments, gap, budget, smooth = false) {
  const edge = wet.findIndex((p, i) => p.dist === 0 && wet[(i + 1) % wet.length].dist === 0)
  if (edge < 0) return 0
  const a = wet[edge], b = wet[(edge + 1) % wet.length]
  const opposite = rim.findIndex((p, i) => p === b && rim[(i + 1) % rim.length] === a)
  if (opposite < 0) return 0
  const dx = b.x - a.x, dz = b.z - a.z
  const length = Math.hypot(dx, dz)
  if (length < 0.15 * gap) return 0
  const nx = dz / length, nz = -dx / length
  const limit = Math.min(0.24 * gap, 0.32 * length)
  const chain = []
  let remaining = Math.min(budget, 7)
  function subdivide(lo, hi, left, right, depth) {
    if (!remaining || depth === 3 || (hi - lo) * length < 0.09 * gap) return
    const t = (lo + hi) * 0.5
    const x = a.x + dx * t, z = a.z + dz * t
    let offset = Infinity
    for (const s of segments) {
      const along = s.u * dx + s.v * dz
      if (Math.abs(along) < 1e-12) continue
      const f = ((x - s.x) * dx + (z - s.z) * dz) / along
      if (f < 0 || f > 1) continue
      const d = (s.x + s.u * f - x) * nx + (s.z + s.v * f - z) * nz
      if (Math.abs(d) < Math.abs(offset)) offset = d
    }
    if (offset <= 0 || offset > limit) return
    // Limiter la pente au raccord et ignorer les détails sous la tolérance.
    const slope = smooth ? 0.28 : 0.65
    offset = Math.min(offset, slope * length * Math.min(t, 1 - t))
    if (Math.abs(offset - (left + right) / 2) < gap * 0.012) return
    const h = a.h + t * (b.h - a.h)
    const p = { x: x + nx * offset, z: z + nz * offset, h, y: h, dist: 0, id: a.id }
    if (wet.some((q, i) => area(q, wet[(i + 1) % wet.length], p) <= gap * gap * 1e-6)) return
    remaining--
    subdivide(lo, t, left, offset, depth + 1)
    chain.push(p)
    subdivide(t, hi, offset, right, depth + 1)
  }
  subdivide(0, 1, 0, 0, 0)
  if (chain.length) {
    wet.splice(edge + 1, 0, ...chain)
    rim.splice(opposite + 1, 0, ...chain.reverse())
  }
  return chain.length
}

// Relier les fragments de rive à la précision des positions WebGL. Seuls les
// points intérieurs d'une chaîne continue peuvent bouger. Les extrémités
// contre les routes, les ponts et les faces de secours restent ancrées.
export function bankSmoother(gap) {
  const nodes = new Map()
  function point(p) {
    if (p.dist !== 0) return p
    const x = Math.fround(p.x), z = Math.fround(p.z)
    const key = x + ',' + z
    let node = nodes.get(key)
    if (!node) {
      node = { x, z, x0: x, z0: z, links: [], faces: [], water: [], ground: [] }
      nodes.set(key, node)
    }
    p.node = node
    return node
  }
  function register(points, indices) {
    for (let i = 0; i < indices.length; i += 3) {
      const a = points[indices[i]], b = points[indices[i + 1]], c = points[indices[i + 2]]
      const minArea = area(a, b, c) * 0.2
      if (a.faces) a.faces.push({ b, c, minArea })
      if (b.faces) b.faces.push({ b: c, c: a, minArea })
      if (c.faces) c.faces.push({ b: a, c: b, minArea })
    }
  }
  function join(wet, rim, waterFaces, rimFaces) {
    const line = wet.map(point)
    for (let i = 0; i < line.length; i++) {
      const a = line[i], b = line[(i + 1) % line.length]
      if (a.links && b.links && a !== b) {
        a.links.push(b)
        b.links.push(a)
      }
    }
    register(line, waterFaces)
    register(rim.map(point), rimFaces)
  }
  const maxMoveSquared = (0.18 * gap) ** 2
  function apply(lake, xyz) {
    const active = []
    for (const p of nodes.values())
      if (p.links.length === 2 && p.water.length && p.ground.length) active.push(p)
    for (let pass = 0; pass < 4; pass++) {
      for (const p of active) {
        const [a, b] = p.links
        const da = Math.sqrt((a.x - p.x) ** 2 + (a.z - p.z) ** 2)
        const db = Math.sqrt((b.x - p.x) ** 2 + (b.z - p.z) ** 2)
        const t = da / (da + db || 1)
        const dx = a.x + t * (b.x - a.x) - p.x
        const dz = a.z + t * (b.z - a.z) - p.z
        const scale = Math.min(0.65, 0.14 * gap / (Math.sqrt(dx * dx + dz * dz) || 1))
        p.tx = p.x + scale * dx
        p.tz = p.z + scale * dz
      }
      for (const p of active) {
        const x = p.x, z = p.z
        for (let weight = 1; weight >= 0.125; weight *= 0.5) {
          p.x = Math.fround(x + weight * (p.tx - x))
          p.z = Math.fround(z + weight * (p.tz - z))
          if ((p.x - p.x0) ** 2 + (p.z - p.z0) ** 2 <= maxMoveSquared &&
              p.faces.every(f => area(p, f.b, f.c) > f.minArea)) break
          p.x = x
          p.z = z
        }
      }
    }
    for (const p of active) {
      for (const i of p.water) {
        lake[i] = p.x
        lake[i + 2] = p.z
      }
      for (const i of p.ground) {
        xyz[i] = p.x
        xyz[i + 2] = p.z
      }
    }
  }
  return { join, apply }
}

// Ne jamais agrandir la surface mouillée. Le point OSM doit être strictement
// dans la face d'eau convexe, loin des autres bords et près de la rive.
export function refineBank(wet, rim, candidates, gap) {
  if (wet.length < 3 || rim.length < 3) return
  const edge = wet.findIndex((p, i) => p.dist === 0 && wet[(i + 1) % wet.length].dist === 0)
  if (edge < 0) return
  const a = wet[edge], b = wet[(edge + 1) % wet.length]
  const opposite = rim.findIndex((p, i) => p === b && rim[(i + 1) % rim.length] === a)
  if (opposite < 0) return
  const dx = b.x - a.x, dz = b.z - a.z
  const length = Math.hypot(dx, dz)
  if (length < gap * 0.1) return
  let best, score = Infinity
  for (const p of candidates) {
    const t = ((p.x - a.x) * dx + (p.z - a.z) * dz) / (length * length)
    const offset = area(a, b, p) / length
    if (t < 0.15 || t > 0.85 || offset < gap * 0.005 || offset > Math.min(gap * 0.2, length * 0.25)) continue
    if (wet.some((q, i) => area(q, wet[(i + 1) % wet.length], p) <= gap * gap * 1e-5)) continue
    const cost = offset + Math.abs(t - 0.5) * length
    if (cost < score) {
      score = cost
      best = { ...p, dist: 0, h: a.h + t * (b.h - a.h), id: a.id, y: a.y + t * (b.y - a.y) }
    }
  }
  if (best) {
    wet.splice(edge + 1, 0, best)
    rim.splice(opposite + 1, 0, best)
  }
}
