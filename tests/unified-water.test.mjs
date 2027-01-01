import test from 'node:test'
import assert from 'node:assert/strict'
import { riverDye } from '../src/engine/river-dye.js'
import { waterField } from '../src/world/water-field.js'

test('bed tones, shelf, depth and water type vary within one distant tile', () => {
  const w=16, h=8, data = new Uint8Array(12*w*h)
  const attributes = {
    positions: [-1,0,-1, -1,0,1, 1,0,-1, 1,0,-1, -1,0,1, 1,0,1],
    colors: [0,0,0, 0,0,0, .5,1,1, .5,1,1, 0,0,0, .5,1,1],
    hydro: [2,-1,1, 2,-1,1, 2,1,-1, 1,1,-1, 1,-1,1, 1,1,-1],
    span:[2,2],
  }
  waterField(data,w,h,attributes)
  const at = (x,z) => data.subarray(8*w*h+4*(z*w+x),8*w*h+4*(z*w+x+1))
  assert.equal(at(0,0)[0],16)
  assert.equal(at(7,7)[0],239)
  assert.equal(at(0,0)[1],16)
  assert.equal(at(7,7)[2],239)
  assert.equal(at(8,0)[0],126)
  assert.equal(at(15,7)[0],63)
  assert.ok(at(8,0)[1]<128 && at(15,7)[1]>128)
  assert.ok(at(8,0)[2]>128 && at(15,7)[2]<128)
})

test('tributary pigment travels downstream and never crosses the dry bank', () => {
  const n=64, types=new Uint8Array(n*n), data=new Uint8Array(4*n*n)
  const k=(x,z)=>z*n+x
  for(let x=0;x<n;x++) for(let z=30;z<=34;z++) {
    types[k(x,z)]=2
    data.set([233,128,100,0],k(x,z)*4)
  }
  for(let z=4;z<30;z++) for(let x=23;x<=25;x++) {
    types[k(x,z)]=2
    data.set([128,233,190,40],k(x,z)*4)
  }
  const reaches=[
    {id:1,next:2,verified:true,q:10,segments:[[392,72,392,520]],sign:1},
    {id:2,next:0,verified:true,q:100,segments:[[0,520,1024,520]],sign:1},
  ]
  const texture={image:{data},version:0,clearUpdateRanges(){}}
  const dye=riverDye(n,n,types,reaches,texture)
  assert.equal(dye.count,1)
  dye.update(0)
  const first=data.slice()
  dye.update(.05)
  assert.deepEqual(data,first)
  for(let i=1;i<=48;i++) dye.update(i/8)
  assert.ok(data[4*k(28,32)+3]>0)
  assert.ok(data[4*k(28,32)+2]>100)
  assert.ok(data.some((v,i)=>i%4===3 && v!==first[i] && (i>>2)%n>25))
  for(let i=0;i<types.length;i++) if(!types[i]) assert.equal(data[4*i+3],0)
})
