import { test } from 'node:test'
import assert from 'node:assert/strict'
import { roadReach } from '../src/world/bends.js'
import { buildRoadSampler } from '../src/world/road-sampler.js'
import { roadRuns, roadSearchLimit, distanceSquared, runSize } from '../src/world/road-runs.js'

test('short road buckets stay linear and empty searches cannot exclude candidates', () => {
  assert.equal(roadRuns([]), null)
  const sample = { x0:0, x1:1, z0:0, z1:1 }
  assert.equal(roadSearchLimit([{ sample }], 1.01, 0, 1), Infinity)
})

test('dense winding roads retain the nearest segment, junctions and all blending samples', () => {
  const segments = []
  const half = .003, radius = half * 1.58
  const cutoff = Math.max((half*1.85)**2, radius*radius*1.6)
  function vertex(i) {
    const t = i * .038, flare = .18 * (1 + Math.sin(5*t))
    return { x:.058*Math.sin(t), z:.034*Math.sin(2*t), roadScale:.6+.15*Math.cos(12*t),
      flare, flareX:flare*Math.sin(t), flareZ:flare*Math.cos(t) }
  }
  for (let i=0; i<523; i++) {
    const a=vertex(i), b=vertex(i+1)
    segments.push({a,b, x0:Math.min(a.x,b.x)-.04, x1:Math.max(a.x,b.x)+.04,
      z0:Math.min(a.z,b.z)-.04, z1:Math.max(a.z,b.z)+.04})
  }
  const runs=roadRuns(segments)
  assert.equal(roadRuns(segments),runs)
  let skipped=0
  for (let k=0; k<1024; k++) {
    const x=(k%32-16)*.005, z=((k>>5)-16)*.004
    const limit=roadSearchLimit(runs,x,z,cutoff)
    let best=Infinity, retained=Infinity
    for (const [i,s] of segments.entries()) {
      if (x<s.x0 || x>s.x1 || z<s.z0 || z>s.z1) continue
      const run=runs[Math.floor(i/runSize)], lower=distanceSquared(run,x,z)
      const dx=s.b.x-s.a.x, dz=s.b.z-s.a.z
      const u=x-s.a.x, v=z-s.a.z
      const t=Math.min(1,Math.max(0,(u*dx+v*dz)/(dx*dx+dz*dz)))
      const w=roadReach(s.a,s.b,t,u-t*dx,v-t*dz)
      const d2=(u-t*dx)**2+(v-t*dz)**2
      assert.ok(lower <= d2+1e-14)
      const r=d2/(w*w)
      best=Math.min(best,r)
      if (lower<=limit*run.width2) retained=Math.min(retained,r)
      else {
        skipped++
        assert.ok(r>cutoff)
        assert.ok((u-.5*dx)**2+(v-.5*dz)**2 > (1.85*half*w)**2)
      }
    }
    assert.equal(retained,best)
  }
  assert.ok(skipped>10000)
})

test('an apex in a dense bucket can probe the road during sampler construction', () => {
  // 64 segments activate the fast path before the sampler has been returned.
  const segments = Array.from({length:80}, (_, i) => {
    const v = j => ({x:j/1000, z:0, s:j/1000, y:2, roadScale:1})
    return {a:v(i), b:v(i+1), vx:.001, vz:0, l:.001, branch:1}
  })
  const sampler = buildRoadSampler({
    network:{unit:.001}, halfWidth:.01, edge:.014, symbolScale:1,
    margin:.004, radius:.02, cellDiagonal:.003,
    bins:[new Map([[0,segments]]),new Map()], bucketSize:1,
    bucketKey:(x,z)=>x+100*z,
    turns:[{p:segments[40].a, x:0, z:1, angle:.5}],
  })
  const result = sampler(.04,.002,0)
  assert.ok(Math.abs(result.r-.002)<1e-8)
  assert.equal(result.y,2)
})
