// Couper le polygone par une droite. Les contacts sans surface ne demandent pas de tuile.
function clip(points, axis, limit, sign) {
  const out = []
  let a = points.at(-1)
  for (const b of points) {
    const inside = (b[axis] - limit) * sign >= 0
    if ((a[axis] - limit) * sign >= 0 !== inside) {
      const t = (limit - a[axis]) / (b[axis] - a[axis])
      out.push({ x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) })
    }
    if (inside) out.push(b)
    a = b
  }
  return out
}

export function missingTiles(loops, frame, tiles = new Map()) {
  const { cx, cy, tilesPerAxis: n, unit } = frame
  return projectedTiles(loops, p => ({ x: p.x / unit + cx * n, z: p.z / unit + cy * n }), n, tiles)
}

export function projectedTiles(loops, project, n, tiles = new Map()) {
  const jobs = new Map()
  for (const loop of loops) {
    const path = loop.map(project)
    const xs = path.map(p => p.x),
      zs = path.map(p => p.z)
    const right = Math.ceil(Math.max(...xs)),
      bottom = Math.min(n ?? Infinity, Math.ceil(Math.max(...zs)))
    const top = Math.max(n ? 0 : -Infinity, Math.floor(Math.min(...zs)))
    for (let x = Math.floor(Math.min(...xs)); x < right; x++) {
      const strip = clip(clip(path, 'x', x, 1), 'x', x + 1, -1)
      for (let y = top; y < bottom; y++) {
        const key = x + ',' + y
        if (tiles.has(key) || jobs.has(key)) continue
        const poly = clip(clip(strip, 'z', y, 1), 'z', y + 1, -1)
        let area = 0,
          a = poly.at(-1)
        for (const b of poly) {
          area += (a.x + b.x - 2 * x) * (b.z - a.z)
          a = b
        }
        if (Math.abs(area) > 1e-12) jobs.set(key, [n ? ((x % n) + n) % n : x, y])
      }
    }
  }
  return jobs
}
