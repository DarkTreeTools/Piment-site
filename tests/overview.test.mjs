import test from 'node:test'
import assert from 'node:assert/strict'
import { overviewMesh } from '../src/engine/overview.js'
import { smoothBankNormals } from '../src/world/conform-banks.js'

for (const side of [32,64]) test('overview '+side+' covers partial tiles without gaps',()=>{
  const source={grid:{cols:93,rows:109,mapWidth:92,mapDepth:108},inside:()=>true,zGrid:new Float32Array(93*109)}
  const {geometry:g,tiles}=overviewMesh(source,side)
  assert.equal(tiles.length,Math.ceil(92/side)*Math.ceil(108/side))
  const p=g.attributes.position, ix=g.index.array
  let area=0
  for(let i=0;i<Math.min(ix.length,g.drawRange.count);i+=3){
    const a=ix[i],b=ix[i+1],c=ix[i+2]
    const twice=(p.getZ(b)-p.getZ(a))*(p.getX(c)-p.getX(a))-(p.getX(b)-p.getX(a))*(p.getZ(c)-p.getZ(a))
    assert.ok(twice>0)
    area+=twice/2
  }
  assert.equal(area,92*108)
})

test('mixed 16/32 cut is watertight, stable inside hysteresis and handles partial edges',()=>{
  const batch=overviewMesh({grid:{cols:71,rows:40,mapWidth:70,mapDepth:39},
    inside:()=>true,zGrid:new Float32Array(71*40)},32)
  const g=batch.geometry, p=g.attributes.position, ix=g.index.array
  const view={2:1,6:0,10:0,14:-60}, visible={intersectsBox:()=>true}
  assert.equal(batch.update(view,65,visible),true)
  assert.deepEqual(new Set(batch.tiles.map(t=>t[2])),new Set([16,32]))
  const version=g.index.version
  assert.equal(batch.update(view,60,visible),false)
  assert.equal(g.index.version,version)
  const edges=new Map()
  let area=0
  for(let i=0;i<g.drawRange.count;i+=3){
    const a=ix[i],b=ix[i+1],c=ix[i+2]
    const twice=(p.getZ(b)-p.getZ(a))*(p.getX(c)-p.getX(a))-(p.getX(b)-p.getX(a))*(p.getZ(c)-p.getZ(a))
    assert.ok(twice>0)
    area+=twice/2
    for (const [u,v] of [[a,b],[b,c],[c,a]]) {
      const key=Math.min(u,v)*p.count+Math.max(u,v)
      edges.set(key,(edges.get(key)||0)+1)
    }
  }
  assert.equal(area,70*39)
  const mesh={}, visibleCount=g.drawRange.count
  batch.bindShadow(mesh)
  mesh.onBeforeShadow()
  assert.deepEqual(g.drawRange,{start:0,count:visibleCount})
  mesh.onAfterShadow()
  assert.deepEqual(g.drawRange,{start:0,count:visibleCount})
  for (const [key,n] of edges) {
    if(n===2) continue
    const u=Math.floor(key/p.count),v=key%p.count
    assert.equal(n,1)
    assert.ok(Math.abs(p.getX(u)+p.getX(v))===70 || Math.abs(p.getZ(u)+p.getZ(v))===39)
  }
  const surface=ix.slice(0,visibleCount)
  assert.equal(batch.update(view,1,{intersectsBox:()=>false}),false)
  mesh.onBeforeShadow()
  assert.equal(g.drawRange.count,visibleCount)
  const sorted=a=>Array.from(a).sort((x,y)=>x-y)
  assert.deepEqual(sorted(ix.slice(0,visibleCount)),sorted(surface))
  mesh.onAfterShadow()
  assert.equal(g.drawRange.count,0)
  assert.equal(batch.update(view,1,visible),true)
  assert.ok(batch.tiles.length && batch.tiles.every(t=>t[2]===32))
})

test('matching bank normals keep the waterline, hard walls and different elevations intact',()=>{
  const p=new Float32Array([1,0,2,1,0,2,1,0,2,1,1,2])
  const n=new Float32Array([.6,.8,0,-.6,.8,0,1,0,0,0,.8,.6])
  const old=p.slice(), walls=n.slice(6)
  smoothBankNormals({attributes:{position:{array:p},normal:{array:n}}},[0,1,2,3])
  assert.deepEqual(p,old)
  assert.deepEqual(n.slice(6),walls)
  assert.deepEqual([...n.slice(0,6)],[0,1,0,0,1,0])
})
