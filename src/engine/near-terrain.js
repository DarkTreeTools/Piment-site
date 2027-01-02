import { T } from './math.js'
import { markRange } from './terrain-ranges.js'
import { featureStep } from '../world/feature-density.js'

// Only split edges shared by two selected ground faces. The edge of the
// selection, every material seam, bank and road keeps its original vertices.
// This also handles cut triangles without making assumptions about the grid.
function refine(lists, source, geometry, minEdge, grid) {
  const attributes = Object.entries(source)
  const vertices = new Map(), edges = new Map()
  const stride = source.position.count
  const key = (a,b) => a < b ? a * stride + b : b * stride + a
  // Roads, banks and soil boundaries duplicate vertices for soil colour. Match positions only
  // for incidence, keeping the attributes of each side independent.
  const positions = new Map(), ids = new Map(), midpoints = new Map()
  const p = source.position.array
  const bits = new Uint32Array(p.buffer,p.byteOffset,p.length)
  function positionId(i) {
    if (ids.has(i)) return ids.get(i)
    const k=3*i
    // Hash the Float32 coordinates, checking collisions and treating -0 as 0.
    let hash=(Math.imul(p[k] ? bits[k] : 0,73856093) ^
      Math.imul(p[k+1] ? bits[k+1] : 0,19349663) ^
      Math.imul(p[k+2] ? bits[k+2] : 0,83492791))
    while (positions.has(hash)) {
      const id=positions.get(hash), j=3*id
      if (p[k]===p[j] && p[k+1]===p[j+1] && p[k+2]===p[j+2]) {
        ids.set(i,id)
        return id
      }
      hash=(hash+1)|0
    }
    positions.set(hash,i)
    ids.set(i,i)
    return i
  }
  for (const list of lists) {
    for (let i = 0; i < list.length; i++) {
      const a = list[i], b = list[i % 3 === 2 ? i-2 : i+1]
      const id = key(positionId(a),positionId(b))
      edges.set(id, (edges.get(id) ?? 0) + 1)
    }
  }
  // Recover the exposed contours of the selected dry mesh. The same
  // incidence rule covers pavement and water, including duplicated colours.
  const targets=new Map(), step=featureStep(minEdge)
  // The selection ends on 16-cell boundaries. Ignore those artificial
  // contours without excluding straight roads or axis-aligned riverbanks.
  function boundary(value,span,n) {
    const cell=(value/span+.5)*(n-1)
    return Math.abs(cell-16*Math.round(cell/16))<.001 || Math.abs(cell-n+1)<.001
  }
  for (const list of lists) if (list.cut) {
    for (let i=0;i<list.length;i++) {
      const a=ids.get(list[i]), b=ids.get(list[i%3===2 ? i-2 : i+1])
      if (a===b || edges.get(key(a,b))!==1) continue
      if (grid && ((p[3*a]===p[3*b] && boundary(p[3*a],grid.mapWidth,grid.cols)) ||
          (p[3*a+2]===p[3*b+2] && boundary(p[3*a+2],grid.mapDepth,grid.rows)))) continue
      targets.set(a,step)
      targets.set(b,step)
    }
  }
  let count = 0, used = 0
  const index = geometry.index.array
  function vertex(a,b = a) {
    const v = count++
    for (const [name, attr] of attributes) {
      const dst = geometry.attributes[name].array, src = attr.array, n = attr.itemSize
      for (let j = 0; j < n; j++) {
        const value = (src[n*a+j] + src[n*b+j]) * .5
        dst[n*v+j] = attr.normalized ? Math.round(value) : value
      }
    }
    return v
  }
  function original(a) {
    if (!vertices.has(a)) vertices.set(a,vertex(a))
    return vertices.get(a)
  }
  const quarters=new Map()
  const pair=(a,b)=>Math.min(a,b)*index.length+Math.max(a,b)
  function midpoint(a,b) {
    // Incidence is geometric. Reuse an attribute vertex only when the
    // original indices also agree, preserving independent soil palettes.
    if (edges.get(key(ids.get(a),ids.get(b)))!==2) return -1
    const edge=key(a,b)
    if (midpoints.has(edge)) return midpoints.get(edge)
    const i=3*a, j=3*b
    const x=p[j]-p[i], y=p[j+1]-p[i+1], z=p[j+2]-p[i+2]
    const d=x*x+y*y+z*z
    const target=Math.min(targets.get(ids.get(a)) ?? minEdge,targets.get(ids.get(b)) ?? minEdge)
    if (d<1e-16 || x*x+z*z<target*target) return -1
    const v=vertex(a,b), k=3*v, n=geometry.attributes.normal.array
    // Quadratic normal interpolation at the midpoint: project the mean
    // normal onto the edge's perpendicular plane. Keep the actual surface
    // coplanar with the picking, contact and shadow geometry.
    const dot=(x*n[k]+y*n[k+1]+z*n[k+2])/d
    const nx=n[k]-x*dot, ny=n[k+1]-y*dot, nz=n[k+2]-z*dot
    const len=Math.hypot(nx,ny,nz)
    if (ny>.5 && len>.9) {
      n[k]=nx/len
      n[k+1]=ny/len
      n[k+2]=nz/len
    }
    midpoints.set(edge,v)
    // Bisect only the half closest to the contour. Both incident faces
    // reuse this decision. Never insert a vertex on the contour itself.
    if (target<minEdge) for (const [u,w] of [[a,b],[b,a]]) {
      const step=targets.get(ids.get(u))
      if (!step || x*x+z*z<=4*step*step) continue
      const q=vertex(u,w), end=original(u)
      for (const attr of Object.values(geometry.attributes)) {
        const data=attr.array, size=attr.itemSize
        for(let l=0;l<size;l++) {
          const value=(data[end*size+l]+data[v*size+l])*.5
          data[q*size+l]=attr.normalized ? Math.round(value) : value
        }
      }
      quarters.set(pair(end,v),q)
    }
    return v
  }
  function tri(a,b,c) {
    if (quarters.size) {
      let q=quarters.get(pair(a,b))
      if (q!==undefined) { tri(a,q,c); tri(q,b,c); return }
      q=quarters.get(pair(b,c))
      if (q!==undefined) { tri(b,q,a); tri(q,c,a); return }
      q=quarters.get(pair(c,a))
      if (q!==undefined) { tri(c,q,b); tri(q,a,b); return }
    }
    index[used++] = a
    index[used++] = b
    index[used++] = c
  }
  // Rotate the triangle so AB is split and BC is intact.
  function stitch(a,b,c,ab,ca) {
    tri(ab,b,c)
    if (ca < 0) tri(a,ab,c)
    else {
      tri(a,ab,ca)
      tri(ab,c,ca)
    }
  }
  for (const list of lists) {
    const start = used
    for (let i = 0; i < list.length; i += 3) {
      const x = list[i], y = list[i+1], z = list[i+2]
      const a = original(x), b = original(y), c = original(z)
      const ab = midpoint(x,y), bc = midpoint(y,z), ca = midpoint(z,x)
      if (ab >= 0 && bc >= 0 && ca >= 0) {
        tri(a,ab,ca)
        tri(ab,b,bc)
        tri(bc,c,ca)
        tri(ab,bc,ca)
      } else if (ab >= 0 && bc < 0) stitch(a,b,c,ab,ca)
      else if (bc >= 0 && ca < 0) stitch(b,c,a,bc,ab)
      else if (ca >= 0) stitch(c,a,b,ca,bc)
      else tri(a,b,c)
    }
    list.refined = used - start > list.length
  }
  geometry.setDrawRange(0,used)
  markRange(geometry.index,0,used)
  for (const attr of Object.values(geometry.attributes)) markRange(attr,0,count*attr.itemSize)
  return count
}

// Pool a single camera-only draw, bounded by the visible cut of the quadtree.
// No allocation per distant leaf and no rebuild while the cut is unchanged.
export function createNearTerrain(hd,minEdge=0,grid=null) {
  const source = hd.geometry.attributes
  const mesh = new T.Mesh(new T.BufferGeometry(), [hd.material].flat()[0])
  mesh.geometry.setDrawRange(0,0)
  mesh.name = 'Terrain · secteur'
  mesh.unified = mesh.terrainNormals = mesh.terrainNear = true
  mesh.renderOrder = hd.renderOrder
  let previous = [], next = [], extra = 0
  function add(list) { next.push(list) }
  function finish() {
    mesh.castShadow = false
    mesh.receiveShadow = hd.receiveShadow
    if (next.length !== previous.length || next.some((list,i) => list !== previous[i])) {
      const size = next.reduce((n,list) => n + list.length,0)
      const cut=next.reduce((n,list)=>n+(list.cut ? list.length : 0),0)
      // A shared edge may also belong to a regular neighbour.
      const budget=cut ? 10*size : 4*size
      if (size && ((mesh.geometry.index?.count ?? 0) < budget ||
          mesh.geometry.attributes.position.count < (cut ? 4 : 2)*size)) {
        mesh.geometry.dispose()
        const geometry = mesh.geometry = new T.BufferGeometry()
        const capacity = 2 ** Math.ceil(Math.log2(size))
        // At most three inserted vertices per edge, ten faces per triangle.
        for (const [name,attr] of Object.entries(source)) {
          const data = new attr.array.constructor((cut ? 4 : 2)*capacity*attr.itemSize)
          geometry.setAttribute(name,new T.BufferAttribute(data,attr.itemSize,attr.normalized).setUsage(T.DynamicDrawUsage))
        }
        geometry.setIndex(new T.BufferAttribute(new Uint32Array((cut ? 10 : 4)*capacity),1).setUsage(T.DynamicDrawUsage))
        if (!hd.geometry.boundingBox) hd.geometry.computeBoundingBox()
        geometry.boundingBox = hd.geometry.boundingBox
        geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new T.Sphere())
      }
      if (size) mesh.geometry.usedVertices=refine(next,source,mesh.geometry,minEdge,grid)
      else mesh.geometry.setDrawRange(0,0)
      extra = mesh.geometry.drawRange.count - size
      ;[previous,next] = [next,previous]
    }
    next.length = 0
    return extra
  }
  return { mesh, add, finish }
}

// Tiny triangles are already below the shortest permitted split. Keep them
// on the original surface, including when an adjacent bank switches detail.
export function separateFineFaces(indices, p, limit) {
  const threshold=featureStep(limit)**2
  const fixed=[]
  let end=0
  function short(a,b) {
    const x=p[3*a]-p[3*b], z=p[3*a+2]-p[3*b+2]
    return x*x+z*z<threshold
  }
  for (let i=0;i<indices.length;i+=3) {
    const a=indices[i], b=indices[i+1], c=indices[i+2]
    if (short(a,b) && short(b,c) && short(c,a)) fixed.push(a,b,c)
    else {
      indices[end++]=a
      indices[end++]=b
      indices[end++]=c
    }
  }
  indices.length=end
  return fixed.length ? fixed : null
}

// A region has a permanent perimeter at the original resolution. Both
// neighbours therefore agree even if one is evicted or still being built.
// The staging geometry is shared. Cache only the used ranges, never its
// worst-case allocation. The GPU receives one packed draw for the camera.
export function createNearCache(hd, minEdge, grid, budget=32*1024*1024) {
  const staging=createNearTerrain(hd,minEdge,grid)
  const { mesh }=createNearTerrain(hd,minEdge,grid)
  const entries=new Map(), urgent=[], ahead=[]
  let bytes=0, previous=[], selected=[], extra=0
  function build(region) {
    let size=0
    for (const list of region.lists) {
      staging.add(list)
      size+=list.length
    }
    const added=staging.finish(), g=staging.mesh.geometry
    const index=g.index.array.slice(0,size+added), attributes={}
    let weight=index.byteLength
    for (const [name,attr] of Object.entries(g.attributes)) {
      const data=attr.array.slice(0,g.usedVertices*attr.itemSize)
      attributes[name]=data
      weight+=data.byteLength
    }
    entries.set(region,{index,attributes,count:g.usedVertices,added,weight})
    bytes+=weight
  }
  function request(region,required) {
    if (!region.lists.length) return
    if (entries.has(region)) {
      const entry=entries.get(region)
      entries.delete(region)
      entries.set(region,entry)
    } else (required ? urgent : ahead).push(region)
  }
  function prepare(lod) {
    const start=performance.now()
    let built=0
    for (const queue of [urgent,ahead]) {
      for (const region of queue) {
        if (built && performance.now()-start>=3) break
        build(region)
        built++
      }
    }
    lod.nearPending=Math.max(0,urgent.length-built)
    lod.nearBuilt=built
    lod.nearBuildMs=performance.now()-start
    urgent.length=ahead.length=0
  }
  function activate(region) {
    const entry=entries.get(region)
    if (entry) selected.push(entry)
    return !!entry
  }
  function finish(lod) {
    // Never evict a tile about to be drawn. Old routes own no global cache.
    if (bytes>budget) for (const [region,entry] of entries) {
      if (region.near) continue
      entries.delete(region)
      bytes-=entry.weight
      if (bytes<=budget) break
    }
    lod.nearCacheBytes=bytes
    mesh.castShadow=false
    mesh.receiveShadow=hd.receiveShadow
    if (previous.length===selected.length && selected.every((t,i)=>previous[i]===t)) {
      selected.length=0
      return extra
    }
    let count=0, size=0, start=0, first=0
    extra=0
    for (let i=0;i<selected.length;i++) {
      const t=selected[i]
      size+=t.index.length
      count+=t.count
      extra+=t.added
      if (i===first && previous[i]===t) {
        first++
        start=size
      }
    }
    let g=mesh.geometry
    if (size && (!g.index || g.index.count<size || g.attributes.position.count<count)) {
      g.dispose()
      g=mesh.geometry=new T.BufferGeometry()
      const capacity=2**Math.ceil(Math.log2(count))
      for (const [name,attr] of Object.entries(hd.geometry.attributes)) {
        const data=new attr.array.constructor(capacity*attr.itemSize)
        g.setAttribute(name,new T.BufferAttribute(data,attr.itemSize,attr.normalized).setUsage(T.DynamicDrawUsage))
      }
      g.setIndex(new T.BufferAttribute(new Uint32Array(2**Math.ceil(Math.log2(size))),1).setUsage(T.DynamicDrawUsage))
      g.boundingBox=hd.geometry.boundingBox
      g.boundingSphere=g.boundingBox.getBoundingSphere(new T.Sphere())
      first=start=0
    }
    if (start<size) {
      let vertex=0, offset=start
      for (let i=0;i<first;i++) vertex+=selected[i].count
      const begin=vertex
      const attrs=Object.entries(g.attributes)
      for (let i=first;i<selected.length;i++) {
        const t=selected[i]
        for (const [name,attr] of attrs) attr.array.set(t.attributes[name],vertex*attr.itemSize)
        for (let j=0;j<t.index.length;j++) g.index.array[offset++]=vertex+t.index[j]
        vertex+=t.count
      }
      markRange(g.index,start,size)
      for (const [,attr] of attrs) markRange(attr,begin*attr.itemSize,count*attr.itemSize)
    }
    g.setDrawRange(0,size)
    ;[previous,selected]=[selected,previous]
    selected.length=0
    return extra
  }
  return {mesh,request,prepare,activate,finish}
}
