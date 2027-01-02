import test from 'node:test'
import assert from 'node:assert/strict'
import { transitionGrid } from '../src/world/transition-grid.js'
import { refreshTerrainShadows } from '../src/engine/shadows.js'
import { T } from '../src/engine/math.js'
import { mapLights } from '../src/engine/context.js'
import { state } from '../src/state.js'

function fixture(wet=false) {
  const n=16, cols=n+1
  const source={grid:{cols,rows:cols,mapWidth:n,mapDepth:n},inside:()=>true,zGrid:new Float32Array(cols*cols)}
  const block={slots:[[],[]],wet,count:0}
  const points=[]
  function id(x,z,y=0) {
    points.push(x-n/2,y,z-n/2)
    return points.length/3-1
  }
  for (let j=0;j<n;j++) for (let i=0;i<n;i++) {
    // An actual non-coplanar split at the edge of a road crossing the tile.
    const a=id(i,j), b=id(i,j+1), c=id(i+1,j+1), d=id(i+1,j)
    const e=id(i+.5,j+.5)
    if (i===0 && j===4) {
      const p=id(i,j+.25,.2)
      block.slots[1].push(a,p,e,p,b,e)
    } else block.slots[0].push(a,b,e)
    block.slots[0].push(b,c,e,c,d,e,d,a,e)
  }
  if (wet) {
    // The narrow triangle occupies a fraction of a cell.
    const list=block.slots[0]
    block.slots[6]=list.splice(9*12,3)
    // Split a few interior faces to make the two-pass cut worthwhile.
    for (let k=0;k<5;k++) {
      const [a,b,c]=list.splice(32*12,3)
      const s=id(...[0,2].map(d=>(points[3*a+d]+points[3*b+d]+points[3*c+d])/3+n/2))
      list.push(a,b,s,b,c,s,c,a,s)
    }
  }
  const geometry={attributes:{position:{array:Float32Array.from(points)},hydro:{array:new Float32Array(points.length).fill(2)}}}
  block.count=block.slots.reduce((sum,list)=>sum+list.length/3,0)
  return {block,source,make:()=>transitionGrid(0,0,n,[block],geometry,geometry,source)}
}

test('the intermediate grid preserves every edge sample, with no open internal edges or overlapping area',()=>{
  const {make}=fixture()
  const {positions:p,indices:ix,roads,faces}=make()
  assert.equal(roads,1)
  assert.ok(ix.length/3<faces)
  let area=0, boundary=0
  const edges=new Map()
  for (let k=0;k<ix.length;k+=3) {
    const [a,b,c]=ix.slice(k,k+3).map(v=>3*v)
    const twice=(p[b+2]-p[a+2])*(p[c]-p[a])-(p[c+2]-p[a+2])*(p[b]-p[a])
    assert.ok(twice>0)
    area+=twice/2
    for (const [u,v] of [[a,b],[b,c],[c,a]]) {
      const key=Math.min(u,v)*p.length+Math.max(u,v)
      edges.set(key,1+(edges.get(key)||0))
    }
  }
  assert.equal(area,256)
  for (const [key,count] of edges) {
    if (count===2) continue
    const u=Math.floor(key/p.length), v=key%p.length
    assert.equal(count,1)
    assert.ok(Math.abs(p[u]+p[v])===16 || Math.abs(p[u+2]+p[v+2])===16)
    boundary++
  }
  assert.equal(boundary,65)
  assert.ok(p.some((x,i)=>i%3===0 && x===-8 && p[i+2]===-3.75 && Math.abs(p[i+1]-.2)<1e-6))
})

test('a thin river has priority over an equally distant lake and keeps both passes',()=>{
  const tile=fixture(true).make()
  assert.equal(tile.narrow,true)
  assert.equal(tile.wet,true)
  assert.equal(tile.banks,1)
  assert.ok(tile.indices.length/3*2<tile.faces)
})

test('partial footprint, missing segment and unprofitable cuts keep original triangles',()=>{
  const {source,block,make}=fixture()
  source.inside=(x,z)=>x>0 || z>0
  assert.equal(make(),undefined)
  source.inside=()=>true
  block.count=512
  assert.equal(make(),undefined)
  block.count=1025
  block.slots[1].splice(0,3)
  assert.equal(make(),undefined)
})

test('local terrain changes refresh only intersecting light volumes, with a full fallback',t=>{
  const previous=state.R
  t.after(()=>{state.R=previous;mapLights.length=0})
  state.R={shadowMap:{needsUpdate:false}}
  const land={scene:new T.Group(),lod:{shadowBounds:new T.Box3(new T.Vector3(0,0,0),new T.Vector3(1,1,1))}}
  land.scene.position.x=5
  land.scene.updateMatrixWorld()
  for (const span of [1,3,15]) {
    const light=new T.DirectionalLight(),s=light.shadow
    const projection=new T.Matrix4().makeOrthographic(-span,span,span,-span,-10,10)
    s.getFrustum().setFromProjectionMatrix(projection)
    s.map={}
    s.needsUpdate=false
    mapLights.push(light)
  }
  refreshTerrainShadows(land)
  assert.deepEqual(mapLights.map(l=>l.shadow.needsUpdate),[false,false,true])
  assert.equal(state.R.shadowMap.needsUpdate,true)
  land.lod.shadowBounds=null
  refreshTerrainShadows(land)
  assert.ok(mapLights.every(l=>l.shadow.needsUpdate))
})
