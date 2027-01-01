// The horizontal path stays fixed when relief changes. Keep live endpoints
// for the height and preserve track order for ties at bridges and crossings.
import { distanceSquared } from './road-runs.js'

const cache = new WeakMap()
const blockSize = 32

function routeBlocks(tracks) {
  let blocks = cache.get(tracks)
  if (blocks) return blocks
  blocks = []
  for (const path of tracks) {
    for (let begin = 1; begin < path.length; begin += blockSize) {
      const end = Math.min(begin + blockSize, path.length)
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
      for (let i = begin - 1; i < end; i++) {
        const p = path[i]
        x0 = Math.min(x0, p.x)
        z0 = Math.min(z0, p.z)
        x1 = Math.max(x1, p.x)
        z1 = Math.max(z1, p.z)
      }
      blocks.push({ path, begin, end, x0, z0, x1, z1 })
    }
  }
  cache.set(tracks, blocks)
  return blocks
}

export function nearestRouteSegment(tracks, p) {
  const blocks = routeBlocks(tracks)
  let limit = Infinity
  // Any actual vertex bounds the distance to the closest segment.
  for (const {path, begin} of blocks) {
    const q = path[begin - 1]
    limit = Math.min(limit, (q.x - p.x) ** 2 + (q.z - p.z) ** 2)
  }
  let best = Infinity, start, endPoint, fraction
  for (const block of blocks) {
    // Allow for rounding when projecting back onto a segment endpoint.
    if (distanceSquared(block, p.x, p.z) > limit * 1.00000001 + 1e-15) continue
    const {path, begin, end} = block
    for (let i = begin; i < end; i++) {
      const a = path[i - 1], b = path[i], x = b.x - a.x, z = b.z - a.z
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * x + (p.z - a.z) * z) / (x * x + z * z || 1)))
      const r = (a.x + t * x - p.x) ** 2 + (a.z + t * z - p.z) ** 2
      if (r < best) {
        limit = best = r
        start = a
        endPoint = b
        fraction = t
      }
    }
  }
  return start && {a:start, b:endPoint, t:fraction}
}
