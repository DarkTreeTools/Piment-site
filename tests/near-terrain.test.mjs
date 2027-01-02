import test from 'node:test'
import assert from 'node:assert/strict'
import { T } from '../src/engine/math.js'
import { createNearTerrain, createNearCache, separateFineFaces } from '../src/engine/near-terrain.js'
import { createUnifiedTerrain } from '../src/engine/unified-terrain.js'

for (const angle of [0,Math.PI/4]) test('uniform contour subdivision preserves winding and area at '+angle,()=>{
  const hd=ground(2)
  hd.geometry.rotateY(angle)
  const grid={cols:33,rows:33,mapWidth:32,mapDepth:32}
  const list=hd.geometry.index.array, near=createNearTerrain(hd,.5,grid)
  list.cut=true
  near.add(list)
  near.finish()
  const g=near.mesh.geometry, p=g.attributes.position, edges=new Map()
  let area=0
  // Eight internal edges, of which two connect two boundary vertices.
  // The other six connect to the centre. Only contour ends get quarters.
  assert.equal(g.drawRange.count,3*(8+2*8+2*10))
  for(let i=0;i<g.drawRange.count;i+=3){
    const [a,b,c]=g.index.array.subarray(i,i+3)
    const cross=(p.getZ(b)-p.getZ(a))*(p.getX(c)-p.getX(a))-
      (p.getX(b)-p.getX(a))*(p.getZ(c)-p.getZ(a))
    assert.ok(cross>0)
    area+=cross/2
    for(const [u,v] of [[a,b],[b,c],[c,a]]){
      const k=Math.min(u,v)*p.count+Math.max(u,v)
      edges.set(k,(edges.get(k)||0)+1)
    }
  }
  assert.ok(Math.abs(area-4)<1e-5)
  assert.equal([...edges.values()].filter(n=>n===1).length,8)
  assert.ok([...edges.values()].every(n=>n<=2))
})

function ground(n) {
  const geometry = new T.BufferGeometry(), points = [], faces = []
  for (let z=0; z<=n; z++) for (let x=0; x<=n; x++) {
    points.push(x-n/2,(x+z)/8,z-n/2)
    if (x === n || z === n) continue
    const a = z*(n+1)+x, b = a+1, c = a+n+1
    faces.push(a,c,b,b,c,c+1)
  }
  geometry.setAttribute('position',new T.Float32BufferAttribute(points,3))
  geometry.setAttribute('color',new T.Uint8BufferAttribute(new Uint8Array(points.length).fill(106),3,true))
  geometry.setAttribute('soilFinish',new T.Uint8BufferAttribute(new Uint8Array(2*(n+1)**2).fill(129),2,true))
  geometry.setIndex(faces)
  geometry.computeVertexNormals()
  const hd = new T.Mesh(geometry,new T.MeshStandardMaterial())
  hd.userData.dryCount = faces.length
  hd.receiveShadow = hd.castShadow = true
  new T.Scene().add(hd)
  return hd
}

// Check all edge incidence counts and signed areas, including the interface
// between leaves, after one leaf disappears and after the buffer grows.
test('half-cell triangles preserve area, winding, original boundary and shared interiors', () => {
  const hd = ground(4), close = createNearTerrain(hd)
  const indices = hd.geometry.index.array
  const top = indices.slice(0,48), bottom = indices.slice(48)
  for (const rows of [2,4,4,2]) {
    close.add(top)
    if (rows === 4) close.add(bottom)
    const extra = close.finish()
    const g = close.mesh.geometry, count = g.drawRange.count
    assert.equal(count,extra + rows*24)
    assert.ok(extra > 0)
    const edges = new Map(), p = g.attributes.position
    let area = 0
    for (let i=0; i<count; i+=3) {
      const [a,b,c] = g.index.array.subarray(i,i+3)
      const cross = (p.getZ(b)-p.getZ(a))*(p.getX(c)-p.getX(a))
        - (p.getX(b)-p.getX(a))*(p.getZ(c)-p.getZ(a))
      assert.ok(cross > 0)
      area += cross/2
      for (const [u,v] of [[a,b],[b,c],[c,a]]) {
        assert.equal(p.getY(u),(p.getX(u)+p.getZ(u)+4)/8)
        assert.equal(g.attributes.color.array[3*u],106)
        assert.equal(g.attributes.soilFinish.array[2*u],129)
        assert.ok(g.attributes.normal.getY(u) > .97)
        const id = Math.min(u,v)*p.count+Math.max(u,v)
        edges.set(id,(edges.get(id) ?? 0)+1)
      }
    }
    assert.equal(area,4*rows)
    let boundary = 0
    for (const [id,hits] of edges) {
      if (hits === 2) continue
      assert.equal(hits,1)
      const a = Math.floor(id/p.count), b = id%p.count
      assert.equal(Math.hypot(p.getX(a)-p.getX(b),p.getZ(a)-p.getZ(b)),1)
      boundary++
    }
    assert.equal(boundary,2*(rows+4))
  }
})

test('duplicate bank vertices split only their shared edge, preserving both soil colours', () => {
  const hd=ground(1)
  hd.geometry=hd.geometry.toNonIndexed()
  const color=hd.geometry.attributes.color
  color.array.fill(200,9)
  const close=createNearTerrain(hd), bank=[0,1,2,3,4,5]
  close.add(bank)
  assert.equal(close.finish(),6)
  const {position:p,color:c,normal:n}=close.mesh.geometry.attributes
  const mid=[]
  for (let i=0;i<8;i++) {
    if (p.getX(i) || p.getZ(i)) continue
    assert.equal(p.getY(i),.125)
    assert.ok(n.getY(i)>.97)
    mid.push(c.array[3*i])
  }
  assert.deepEqual(mid,[106,200])
})

test('tiny road triangles remain on the original stream exactly once',()=>{
  const p=new Float32Array([0,0,0, .01,0,0, 0,0,.01, 1,0,1])
  const indices=[0,2,1, 2,3,1]
  const fixed=separateFineFaces(indices,p,.5)
  assert.deepEqual(fixed,[0,2,1])
  assert.deepEqual(indices,[2,3,1])
})

test('prefetched tiles survive zoom and partial repacking without a seam or a second build',()=>{
  const hd=ground(4), lod={}, cache=createNearCache(hd,.5)
  const ix=hd.geometry.index.array
  const a={lists:[ix.slice(0,48)]}, b={lists:[ix.slice(48)]}
  cache.request(a,false)
  cache.prepare(lod)
  assert.equal(lod.nearBuilt,1)
  assert.equal(cache.finish(lod),0)
  assert.equal(cache.mesh.geometry.drawRange.count,0)
  cache.request(b,true)
  cache.prepare(lod)
  assert.equal(lod.nearBuilt,1)
  for (const selected of [[a],[a,b],[b],[a,b],[],[b,a]]) {
    for (const tile of selected) cache.request(tile,true)
    cache.prepare(lod)
    assert.equal(lod.nearBuilt,0)
    for (const tile of selected) assert.ok(cache.activate(tile))
    const extra=cache.finish(lod)
    const g=cache.mesh.geometry, p=g.attributes.position
    assert.equal(g.drawRange.count,extra+selected.length*48)
    let area=0, seam=0
    for(let i=0;i<g.drawRange.count;i+=3) {
      const [u,v,w]=g.index.array.subarray(i,i+3)
      const cross=(p.getZ(v)-p.getZ(u))*(p.getX(w)-p.getX(u))-
        (p.getX(v)-p.getX(u))*(p.getZ(w)-p.getZ(u))
      assert.ok(cross>0)
      area+=cross/2
      for(const [j,k] of [[u,v],[v,w],[w,u]]) {
        if (p.getZ(j)!==0 || p.getZ(k)!==0) continue
        assert.equal(Math.abs(p.getX(j)-p.getX(k)),1)
        seam++
      }
    }
    assert.equal(area,selected.length*8)
    assert.equal(seam,selected.length*4)
  }
})

test('cache eviction protects visible tiles and permits rebuilding after re-entry',()=>{
  const hd=ground(4), cache=createNearCache(hd,.5,null,1), lod={}
  const tile={lists:[hd.geometry.index.array],near:true}
  cache.request(tile,true)
  cache.prepare(lod)
  assert.ok(cache.activate(tile))
  cache.finish(lod)
  assert.ok(lod.nearCacheBytes>1)
  tile.near=false
  cache.prepare(lod)
  cache.finish(lod)
  assert.equal(lod.nearCacheBytes,0)
  assert.equal(cache.activate(tile),false)
  cache.request(tile,true)
  cache.prepare(lod)
  assert.ok(cache.activate(tile))
  assert.ok(cache.finish(lod)>0)
})

test('dry quads outside the regular prefix refine across a road or bank transition ring', async () => {
  const hd=ground(4), camera={}, lod={}
  // Last row was appended after conforming the shoreline, without bank tags.
  hd.userData.dryCount=72
  const terrain=await createUnifiedTerrain(hd,null,{cols:5,rows:5,mapWidth:4,mapDepth:4},
    null,new AbortController().signal,{})
  const near=terrain.parts.find(m=>m.terrainNear)
  const base=terrain.parts.find(m=>!m.terrainNear)
  for (const spacing of [25,10,25]) {
    terrain.select({2:0,6:0,10:1,14:-98},1,100*spacing,.01,0,lod,{intersectsBox:()=>true},camera)
    base.onBeforeRender(null,null,camera)
    assert.equal(base.geometry.drawRange.count,spacing===25?0:96)
    base.onAfterRender()
    assert.equal(base.geometry.drawRange.count,96)
    // 32 triangles plus two extra per shared edge (40 internal edges).
    assert.equal(near.geometry.drawRange.count,spacing===25?336:0)
  }
})

test('quadtree switches once, preserves the shadow mesh and recovers after culling', async () => {
  const hd = ground(4), camera = {}, lod = {}
  const terrain = await createUnifiedTerrain(hd,null,{cols:5,rows:5,mapWidth:4,mapDepth:4},
    null,new AbortController().signal,{})
  const close = terrain.parts.find(m => m.terrainNear)
  const base = terrain.parts.find(m => !m.terrainNear)
  function select(spacing,visible=true) {
    const frustum = {intersectsBox:()=>visible}
    terrain.select({2:0,6:0,10:1,14:-98},1,100*spacing,.01,0,lod,frustum,camera)
    const levels = []
    terrain.debugTiles((x,z,n,level) => levels.push(level))
    base.onBeforeRender(null,null,camera)
    const fine = base.geometry.drawRange.count
    base.onAfterRender()
    assert.equal(base.geometry.drawRange.count,96)
    assert.equal(fine+close.geometry.drawRange.count,visible ? 96+3*lod.nearExtra : 0)
    return levels
  }
  assert.deepEqual(select(21),[0])
  assert.deepEqual(select(25),[-2])
  assert.ok(lod.nearExtra > 0)
  const version = close.geometry.index.version
  assert.deepEqual(select(20),[-2])
  assert.equal(close.geometry.index.version,version)
  assert.deepEqual(select(17),[0])
  assert.deepEqual(select(21),[0])
  assert.deepEqual(select(26),[-2])
  assert.deepEqual(select(26,false),[])
  assert.deepEqual(select(26),[-2])
  assert.deepEqual(select(10),[0])
})
