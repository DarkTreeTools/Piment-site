// Keep the original order. Equal distances, paint joins and the summation of
// shoulder heights must not depend on the order of a spatial traversal.
import { roadEnvelope } from './bends.js'

export const runSize = 16
const cache = new WeakMap()
export function roadRuns(segments) {
  if (segments.length < 64) return null
  let runs = cache.get(segments)
  if (runs) return runs
  runs = []
  for (let i = 0; i < segments.length; i += runSize) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity, width = 0
    const end = Math.min(i + runSize, segments.length)
    for (let j = i; j < end; j++) {
      const { a, b } = segments[j]
      x0 = Math.min(x0, a.x, b.x)
      z0 = Math.min(z0, a.z, b.z)
      x1 = Math.max(x1, a.x, b.x)
      z1 = Math.max(z1, a.z, b.z)
      width = Math.max(width, roadEnvelope(a), roadEnvelope(b))
    }
    // Round outwards. A width can vary continuously across a flared bend.
    runs.push({ x0, x1, z0, z1, width2: width * width * 1.00000001, sample:segments[(i + end) >> 1] })
  }
  cache.set(segments, runs)
  return runs
}

export function distanceSquared(run, x, z) {
  const dx = Math.max(0, run.x0 - x, x - run.x1)
  const dz = Math.max(0, run.z0 - z, z - run.z1)
  return dx * dx + dz * dz
}

// A point on any eligible segment gives a conservative upper bound on
// normalized distance. Use the start vertex and the minimum possible width.
// A sample outside its original query box cannot supply that guarantee.
export function roadSearchLimit(runs, x, z, minimum) {
  let limit = Infinity
  for (const { sample:s } of runs) {
    if (x < s.x0 || x > s.x1 || z < s.z0 || z > s.z1) continue
    const width = Math.min(s.a.roadScale, s.b.roadScale)
    const dx = x - s.a.x, dz = z - s.a.z
    limit = Math.min(limit, (dx * dx + dz * dz) / (width * width))
    if (limit <= minimum) return minimum
  }
  return limit
}
