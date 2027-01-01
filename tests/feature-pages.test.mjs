import test from 'node:test'
import assert from 'node:assert/strict'
import { featurePages, rasterFeatures } from '../src/world/feature-pages.js'
import { featureProfiles } from '../src/world/feature-profiles.js'

function rect(x, y, u, v, label) {
  return [x,y,x,v,u,y,label, u,y,x,v,u,v,label]
}

test('river banks and a dry island have opposite signs, including tile edges', () => {
  const w = 32
  const t = [...rect(0,.25,1,.75,1), ...rect(.375,.375,.625,.625,0)]
  const p = featurePages(t,w,w)
  const dist = (x,z) => p[(z*w+x)*4]
  assert.ok(dist(0,16)<128 && dist(31,16)<128)
  assert.ok(dist(16,16)>128)
  assert.ok(dist(4,7)>128 && dist(4,8)<128)
  assert.ok(dist(4,6)>dist(4,7) && dist(4,9)<dist(4,8))
  assert.equal(p[4*w*w + 4*(16*w+16)],0)
})

test('half-texel stream survives in coverage and occupies the zero contour', () => {
  const p = featurePages(rect(0,.5,1,.53125,1),16,16)
  const k = (8*16+3)*4
  assert.equal(p[k],128)
  assert.equal(p[1024+k],128)
  assert.equal(p[1024+k+64],0)
})

test('nested road masks preserve paint, shoulders and asphalt without bridge fill', () => {
  const t = [...rect(.125,0,.875,1,2), ...rect(.25,0,.75,1,6), ...rect(.375,0,.625,1,14)]
  const p = featurePages(t,16,16)
  const bits = x => Array.from(p.slice(1024+4*x,1028+4*x))
  assert.deepEqual(bits(0),[0,0,0,0])
  assert.deepEqual(bits(2),[0,255,0,0])
  assert.deepEqual(bits(4),[0,255,255,0])
  assert.deepEqual(bits(8),[0,255,255,255])
  assert.deepEqual([...rasterFeatures([],2,2)], [0,0,0,0])
})

function cut(wall = false) {
  const points = [], index = []
  for (let j=0;j<=4;j++) for(let i=0;i<=4;i++) {
    points.push(i/4-.5,0,j/4-.5)
    const k = j*5+i
    if (i<4 && j<4) index.push(k,k+5,k+1,k+1,k+5,k+6)
  }
  const groups = [{ materialIndex:0,start:0,count:0 },{ materialIndex:3,start:0,count:index.length }]
  if (wall) {
    groups.push({materialIndex:5,start:index.length,count:3})
    index.push(0,1,1)
  }
  return { index:{array:index,count:index.length}, groups, attributes:{
    position:{array:points}, color:{array:new Uint8Array(points.length)},
  }}
}

test('replacement keeps every perimeter vertex, walls reject the entire cell', () => {
  const grid = { mapWidth:1, mapDepth:1, cols:2, rows:2 }
  const { landIds, regions } = featureProfiles(cut(), null, grid, 0)
  assert.equal(regions.length,1)
  assert.ok(landIds.every(id => id === 1))
  assert.equal(regions[0].indices.length,16*3)
  assert.equal(regions[0].points.length,17*3)
  assert.equal(featureProfiles(cut(true), null, grid, 0).regions.length,0)
})

function river(wet) {
  const ground = cut(), points = [], land = []
  const src = ground.attributes.position.array
  for (let i = 0; i < ground.index.count; i += 3) {
    const tri = ground.index.array.slice(i, i + 3)
    if (wet(i / 6 | 0)) {
      for (const id of tri) points.push(...src.slice(3 * id, 3 * id + 3))
    } else land.push(...tri)
  }
  ground.index = { count: land.length, array: land }
  ground.groups = []
  const water = { attributes: {
    position: { array: points, count: points.length / 3 },
    color: { array: new Float32Array(points.length) },
    hydro: { array: new Float32Array(points.length) },
  }}
  return featureProfiles(ground, water, { cols: 2, rows: 2, mapWidth: 1, mapDepth: 1 }, 0)
}

test('a bank uses one common support and preserves both original face lists', () => {
  const result = river(i => i < 8)
  assert.equal(result.regions.length, 1)
  assert.equal(result.regions[0].wet, true)
  assert.equal(result.regions[0].hydro.length, result.regions[0].points.length)
  for (const ids of [result.waterIds, result.landIds]) {
    assert.equal(ids.length, 16)
    assert.ok(ids.every(id => id === 1))
  }
})

test('enclosed islands, thin channels and steep relief keep their detailed faces', () => {
  assert.equal(river(i => i !== 5).regions.length, 0)
  assert.equal(river(i => i >= 4 && i < 8).regions.length, 0)
  const ground = cut()
  ground.attributes.position.array[3 * 12 + 1] = 2
  assert.equal(featureProfiles(ground, null, {cols:2, rows:2, mapWidth:1, mapDepth:1}, 0).regions.length, 0)
})
