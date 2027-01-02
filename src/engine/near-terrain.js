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
  function positionId(i) {
    if (ids.has(i)) return ids.get(i)
    const k=3*i, xyz=p[k]+','+p[k+1]+','+p[k+2]
    if (!positions.has(xyz)) positions.set(xyz,i)
    ids.set(i,positions.get(xyz))
    return ids.get(i)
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
      for (const [u,v,w] of [[a,b,c],[b,c,a],[c,a,b]]) {
        const q=quarters.get(pair(u,v))
        if (q===undefined) continue
        tri(u,q,w)
        tri(q,v,w)
        return
      }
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
      if (size) refine(next,source,mesh.geometry,minEdge,grid)
      else mesh.geometry.setDrawRange(0,0)
      extra = mesh.geometry.drawRange.count - size
      ;[previous,next] = [next,previous]
    }
    next.length = 0
    return extra
  }
  return { mesh, add, finish }
}
