import test from 'node:test'
import assert from 'node:assert/strict'
import { T } from '../src/engine/math.js'
import { indexSurface, surfaceHeight } from '../src/engine/surface-bvh.js'

for (const indexed of [false,true]) test('vertical probes, overlapping surfaces and empty water, indexed='+indexed,()=>{
  const xyz=[]
  for (let i=0;i<256;i++) xyz.push(i,0,0,i,4,1,i+1,2,0)
  xyz.push(0,3,0,1,5,0,0,7,1, 0,20,0,0,22,0,0,24,0)
  const g=new T.BufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute(xyz,3))
  if (indexed) g.setIndex(Array.from({length:xyz.length/3},(_,i)=>i))
  assert.equal(surfaceHeight(g,0,0),undefined)
  indexSurface({geometry:g})
  assert.equal(surfaceHeight(g,0,0),3)
  assert.equal(surfaceHeight(g,.25,.25),4.5)
  assert.equal(surfaceHeight(g,1,0),5)
  assert.equal(surfaceHeight(g,.75,.75),-Infinity)
  assert.equal(surfaceHeight(g,300,0),-Infinity)
  for (let i=2;i<256;i++) assert.equal(surfaceHeight(g,i+.25,.5),2.5)
})
