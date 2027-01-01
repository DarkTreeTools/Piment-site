// Overlay the parent fan and its four children in grid coordinates. There
// are only three templates, independent of the GPX, zoom and scene scale.
const templates = new Map()
const cross = (a, b, p) => (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x)

function clip(poly, a, b) {
  const out = []
  let prev = poly.at(-1), d = cross(a, b, prev)
  for (const p of poly) {
    const e = cross(a, b, p)
    if (d * e < 0) {
      const t = d / (d - e)
      out.push({ x: prev.x + t * (p.x - prev.x), z: prev.z + t * (p.z - prev.z) })
    }
    if (e <= 0) out.push(p)
    prev = p
    d = e
  }
  return out
}

function weights([a, b, c], p) {
  const area = cross(a, b, c)
  const u = cross(b, c, p) / area, v = cross(c, a, p) / area
  return { a: a.id, b: b.id, c: c.id, u, v, w: 1 - u - v }
}

export function transitionTemplate(n) {
  if (templates.has(n)) return templates.get(n)
  const points = Array.from({ length: (n + 1) ** 2 }, (_, id) =>
    ({ id, x: id % (n + 1), z: Math.floor(id / (n + 1)) }))
  const at = (x, z) => points[z * (n + 1) + x]
  function fan(x, z, size) {
    const result = [], m = at(x + size / 2, z + size / 2)
    for (let i = 0; i < size; i++) {
      const u = x + i, v = z + i
      result.push([m, at(x, v), at(x, v + 1)], [m, at(u, z + size), at(u + 1, z + size)],
        [m, at(x + size, v + 1), at(x + size, v)], [m, at(u + 1, z), at(u, z)])
    }
    return result
  }
  const parent = fan(0, 0, n), children = []
  if (n === 4) {
    for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
      const a = at(x, z), b = at(x + 1, z), c = at(x, z + 1), d = at(x + 1, z + 1)
      children.push([a, c, b], [b, c, d])
    }
  } else {
    for (const x of [0, n / 2]) for (const z of [0, n / 2]) children.push(...fan(x, z, n / 2))
  }
  const vertices = [], indices = [], keys = new Map()
  function vertex(p, coarse, fine) {
    const key = Math.round(p.x * 1e7) + '/' + Math.round(p.z * 1e7)
    if (!keys.has(key)) {
      keys.set(key, vertices.length)
      vertices.push({ x: p.x, z: p.z, coarse: weights(coarse, p), fine: weights(fine, p) })
    }
    return keys.get(key)
  }
  for (const a of parent) for (const b of children) {
    let poly = a
    for (let i = 0; i < 3 && poly.length; i++) poly = clip(poly, b[i], b[(i + 1) % 3])
    for (let i = 2; i < poly.length; i++) {
      if (cross(poly[0], poly[i - 1], poly[i]) >= -1e-9) continue
      indices.push(vertex(poly[0], a, b), vertex(poly[i - 1], a, b), vertex(poly[i], a, b))
    }
  }
  const result = { vertices, indices: Uint32Array.from(indices) }
  templates.set(n, result)
  return result
}

export function interpolate(values, ids, weights, component) {
  const { a, b, c, u, v, w } = weights
  return values[3 * ids[a] + component] * u + values[3 * ids[b] + component] * v +
    values[3 * ids[c] + component] * w
}
