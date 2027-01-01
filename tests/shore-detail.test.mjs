import test from 'node:test'
import assert from 'node:assert/strict'
import { shoreVectors } from '../src/world/shore-vectors.js'

const face = (lo,hi) => [{x:0,z:lo},{x:0,z:hi},{x:.4,z:hi},{x:.4,z:lo}]
function river(){
  const index=shoreVectors(10,10,10,10)
  index.add([{x:10,y:52},{x:90,y:52},{x:90,y:54},{x:10,y:54},{x:10,y:52}],100,-5,-5,10)
  return index
}

test('a narrow river marks cells even when every grid corner is dry',()=>{
  const index=river()
  const nodes=index.bankNodes()
  assert.equal(nodes[5*11+5],1)
  assert.equal(nodes[6*11+6],1)
  assert.equal(nodes[0],0)
  const cut=index.trace(face(0,1),true)
  const wet=cut.filter(piece=>piece.wet)
  assert.equal(wet.length,1)
  const heights=wet[0].ring.map(p=>p.z)
  assert.ok(Math.abs(Math.max(...heights)-Math.min(...heights)-.2)<1e-9)
})

test('subdivided ground faces between the riverbanks stay wet',()=>{
  const index=river()
  assert.equal(index.trace(face(.24,.32),true)[0].wet,true)
  assert.equal(index.trace(face(.42,.5),true)[0].wet,false)
  assert.equal(index.trace(face(.24,.32)),undefined)
})

test('a missing detail tile must fall back to the original shoreline',()=>{
  const index=river()
  assert.ok(index.covers(face(0,1)))
  assert.equal(index.covers(face(4.95,5.05)),false)
  index.clear()
  assert.equal(index.covers(face(0,1)),false)
})

import { completeCut } from '../src/world/shore-vectors.js'
import { conformBanks } from '../src/world/conform-banks.js'

test('reject incomplete, inverted or overlapping bank triangles before emission',()=>{
  const ring=face(0,1)
  assert.equal(completeCut(ring,[{ring}],()=>[[0,1,2],[2,3,0]]),true)
  assert.equal(completeCut(ring,[{ring}],()=>[[0,1,2]]),false)
  assert.equal(completeCut(ring,[{ring}],()=>[[0,1,2],[2,0,3]]),false)
  assert.equal(completeCut(ring,[{ring}],()=>[[0,1,2],[2,3,0],[2,3,0]]),false)
})

test('bank T-junctions share all water elevations without sharing colours',()=>{
  const xyz=[0,2,0, 0,2,1, 1,2,0], ids=[0,1,2]
  const lake=[1,1,0, .5,1.1,.5, 1,1,1, .5,1.1,.5, 0,1,1, 1,1,1]
  const colors=lake.map(()=>.4), flow=lake.map(()=>2)
  conformBanks(ids,xyz,lake,colors,flow,p=>xyz.push(p.x,p.y,p.z)/3-1)
  assert.equal(ids.length,6)
  assert.equal(xyz[4],1)
  assert.equal(xyz[7],1)
  assert.deepEqual(xyz.slice(9),[.5,Math.fround(1.1),.5])
  assert.equal(colors.length,lake.length)
  assert.equal(flow.length,lake.length)
})
