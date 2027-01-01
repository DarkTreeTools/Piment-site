// Only interior vertices are new. Each side retains the single edge shared
// with its neighbour, including when the neighbour has a different resolution.
function pattern(n) {
  const faces = []
  const at = (x, z) => 4 + (z - 1) * (n - 1) + x - 1
  for (let z = 1; z < n - 1; z++)
    for (let x = 1; x < n - 1; x++) {
      const a = at(x, z), b = at(x, z + 1)
      faces.push([a, b, a + 1], [a + 1, b, b + 1])
    }
  function strip(a, b, inner) {
    const mid = n / 2
    faces.push([a, b, inner(mid)])
    for (let i = 1; i < n - 1; i++)
      faces.push([i < mid ? a : b, inner(i + 1), inner(i)])
  }
  strip(0, 2, i => at(1, i))
  strip(2, 3, i => at(i, n - 1))
  strip(3, 1, i => at(n - 1, n - i))
  strip(1, 0, i => at(n - i, 1))
  return faces
}

const patterns = { 4: pattern(4), 8: pattern(8) }

// A fine patch may bend a shoreline but must not leave a detached puddle
// or a floating strip of land in the middle of the cell.
function connected(vertices, faces) {
  const roots = vertices.map((_, i) => i)
  function root(i) {
    while (roots[i] !== i) i = roots[i]
    return i
  }
  function join(i, j) {
    if ((vertices[i].dist >= 0) !== (vertices[j].dist >= 0)) return
    const a = root(i), b = root(j)
    roots[Math.max(a, b)] = Math.min(a, b)
  }
  for (const [a, b, c] of faces) {
    join(a, b)
    join(b, c)
    join(c, a)
  }
  return roots.every((_, i) => root(i) < 4)
}

// Vector tiles use clockwise outer rings in screen coordinates. A positive
// cross product is on the water side, also for counterclockwise island rings.
function signedDistance(x, z, segments, gap) {
  let best = Infinity, cross = 0
  for (const s of segments) {
    const dx = x - s.x, dz = z - s.z
    const t = Math.max(0, Math.min(1, (dx * s.u + dz * s.v) / (s.u * s.u + s.v * s.v)))
    const distance = (dx - t * s.u) ** 2 + (dz - t * s.v) ** 2
    if (distance < best) {
      best = distance
      cross = s.u * dz - s.v * dx
    }
  }
  return Math.sign(cross) * Math.sqrt(best) / gap
}

export function refineWater(corners, segments, gap, n, sample, emit) {
  const vertices = corners.map(sample)
  if (!vertices.some(p => p.dist > 0 && p.id >= 0) || !vertices.some(p => p.dist < 0)) return false
  const [a, b, c, d] = corners
  for (let j = 1; j < n; j++)
    for (let i = 1; i < n; i++) {
      const u = i / n, v = j / n
      const x = a.x + u * (b.x - a.x), z = a.z + v * (c.z - a.z)
      const y = u + v <= 1
        ? a.y * (1 - u - v) + b.y * u + c.y * v
        : b.y * (1 - v) + c.y * (1 - u) + d.y * (u + v - 1)
      const p = sample({ x, y, z })
      if (p.id < 0 || !Number.isFinite(p.h)) return false
      const distance = signedDistance(x, z, segments, gap)
      // Blend with the original height and coverage tests at the transition.
      const weight = Math.min(0.85, 2 * Math.min(u, v, 1 - u, 1 - v))
      const correction = Math.max(-0.18, Math.min(0.18, distance - p.dist))
      p.dist = Math.min(p.ceiling, p.dist + weight * correction)
      vertices.push(p)
    }
  if (!connected(vertices, patterns[n])) return false
  for (const [i, j, k] of patterns[n]) emit([vertices[i], vertices[j], vertices[k]])
  return true
}
