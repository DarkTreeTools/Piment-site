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
  for(let i=0;i<ix.length;i+=3){
    const a=ix[i],b=ix[i+1],c=ix[i+2]
    const twice=(p.getZ(b)-p.getZ(a))*(p.getX(c)-p.getX(a))-(p.getX(b)-p.getX(a))*(p.getZ(c)-p.getZ(a))
    assert.ok(twice>0)
    area+=twice/2
  }
  assert.equal(area,92*108)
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
