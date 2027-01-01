import test from 'node:test'
import assert from 'node:assert/strict'
import { nearestRouteSegment } from '../src/world/nearest-route.js'

function exhaustive(tracks, p) {
  let best = Infinity, hit
  for (const path of tracks) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i]
      const dx = b.x - a.x, dz = b.z - a.z
      const t = Math.min(1, Math.max(0, ((p.x-a.x)*dx + (p.z-a.z)*dz) / (dx*dx + dz*dz || 1)))
      const d = (a.x + t*dx - p.x)**2 + (a.z + t*dz - p.z)**2
      if (d < best) {
        best = d
        hit = { a, b, t }
      }
    }
  }
  return hit
}

test('profile picking matches ordered search on loops, disjoint tracks and block boundaries', () => {
  const path = Array.from({length:2051}, (_,i) => ({
    x:Math.sin(i/82), z:Math.cos(i/35), y:i,
  }))
  const tracks = [[], [path[0]], path, path.slice().reverse()]
  for (let i = 0; i < path.length; i += 8) {
    for (const point of [path[i], {x:3*Math.sin(i), z:2*Math.cos(i)}]) {
      const hit = nearestRouteSegment(tracks, point)
      const ref = exhaustive(tracks, point)
      assert.equal(hit.a, ref.a)
      assert.equal(hit.b, ref.b)
      assert.equal(hit.t, ref.t)
    }
  }
})

test('crossings use the first deck and reflect live relief changes', () => {
  const p = {x:0,z:0}
  const tracks = [[{x:1,z:0,y:1},{x:-1,z:0,y:3}], [{x:0,z:1,y:4},{x:0,z:-1,y:6}]]
  const hit = nearestRouteSegment(tracks,p)
  tracks[0][0].y = 7
  assert.equal(hit.a.y,7)
  assert.equal(hit.t,.5)
  assert.equal(nearestRouteSegment([[p,p]],p).t,0)
  assert.equal(nearestRouteSegment([[p],[]],p),undefined)
})
