import { T } from './math.js'
import { markRange } from './terrain-ranges.js'

// Keep a common perimeter at each 32-cell patch. Four 16-cell children
// can replace the interior independently of their neighbours.
export function overviewMesh(source, side) {
  const { grid, zGrid, inside } = source
  const { cols, rows, mapWidth:w, mapDepth:d } = grid
  const step = side / 8
  const split=side===32, unit=split ? 2 : step
  const stride=Math.ceil((cols-1)/unit)+1, count=stride*(Math.ceil((rows-1)/unit)+1)
  const patches=[], fine=[]
  const position = new Float32Array(3*count), indices = [], tiles = []
  const xAt = i => (Math.min(i,cols-1)/(cols-1)-.5)*w
  const zAt = j => (Math.min(j,rows-1)/(rows-1)-.5)*d
  for (let j=0; j*stride<count; j++) for (let i=0; i<stride; i++) {
    const x=Math.min(i*unit,cols-1), z=Math.min(j*unit,rows-1)
    const k=3*(j*stride+i)
    position[k]=xAt(x)
    position[k+1]=zGrid[z*cols+x]
    position[k+2]=zAt(z)
  }
  function visit(x,z,n) {
    if (x>=cols-1 || z>=rows-1) return
    if (n>side) {
      const h=n/2
      for (const j of [z,z+h]) for (const i of [x,x+h]) visit(i,j,h)
      return
    }
    const start=indices.length, first=fine.length, children=[]
    const bounds=new T.Box3(), point=new T.Vector3()
    for (let j=z; j<Math.min(z+n,rows-1); j+=step) {
      for (let i=x; i<Math.min(x+n,cols-1); i+=step) {
        if (!inside((xAt(i)+xAt(i+step))/2,(zAt(j)+zAt(j+step))/2)) continue
        const a=j/unit*stride+i/unit, dx=Math.min(step/unit,stride-1-i/unit)
        const dz=Math.min(step/unit,count/stride-1-j/unit)*stride
        const b=a+dx,c=a+dz,d=c+dx
        indices.push(a,c,b,b,c,d)
        if (!split) continue
        const quadrant=(i-x>=16?1:0)+(j-z>=16?2:0)
        children[quadrant] ??= [x+(quadrant%2)*16,z+(quadrant>>1)*16,16]
        if (dx===1 || dz===stride) {
          fine.push(a,c,b,b,c,d)
          continue
        }
        // Never introduce a midpoint against a partial last cell.
        const m=a+stride+1
        function edge(u,v,divide) {
          if (divide) fine.push(u,(u+v)/2,m,(u+v)/2,v,m)
          else fine.push(u,v,m)
        }
        edge(a,c,i>x)
        edge(c,d,j+step<z+n && j+step+unit<rows-1)
        edge(d,b,i+step<x+n && i+step+unit<cols-1)
        edge(b,a,j>z)
      }
    }
    if (indices.length===start) return
    const tile=[x,z,side]
    tiles.push(tile)
    if (!split) return
    for (let k=first;k<fine.length;k++) bounds.expandByPoint(point.fromArray(position,3*fine[k]))
    patches.push({tile,children:children.filter(Boolean),bounds,expanded:false,
      low:new Uint32Array(indices.slice(start)),high:new Uint32Array(fine.slice(first))})
  }
  visit(0,0,2**Math.ceil(Math.log2(Math.max(cols-1,rows-1))))
  const geometry=new T.BufferGeometry()
  geometry.setAttribute('position',new T.BufferAttribute(position,3))
  // Soil palette and water bed come from the feature atlas in both passes.
  geometry.setAttribute('color',new T.BufferAttribute(new Uint8Array(3*count).fill(100),3,true))
  geometry.setAttribute('hydro',new T.BufferAttribute(new Uint8Array(3*count),3))
  geometry.setIndex(split ? fine : indices)
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  if (!split) return { geometry, tiles }
  // Normals always come from the same surface, even when indices change.
  // Shadow cameras must see exactly the surface receiving their shadows.
  // Append off-screen hills after the visible prefix for all three cascades.
  const packed=new Uint32Array(fine.length)
  const index=new T.BufferAttribute(packed,1).setUsage(T.DynamicDrawUsage)
  geometry.setIndex(index)
  let visible=0, total=0
  function bindShadow(mesh) {
    mesh.onBeforeShadow=()=>geometry.setDrawRange(0,total)
    mesh.onAfterShadow=()=>geometry.setDrawRange(0,visible)
  }
  let boundary=0
  function pack() {
    let end=0
    tiles.length=0
    for (const expanded of [false,true]) {
      if (expanded) boundary=end
      for (const p of patches) {
        if (p.expanded!==expanded || p.hidden) continue
        const list=expanded ? p.high : p.low
        index.array.set(list,end)
        end+=list.length
        if (expanded) tiles.push(...p.children)
        else tiles.push(p.tile)
      }
    }
    visible=end
    geometry.setDrawRange(0,end)
    for (const p of patches) {
      if (!p.hidden) continue
      const list=p.expanded ? p.high : p.low
      index.array.set(list,end)
      end+=list.length
    }
    total=end
    markRange(index,0,end)
  }
  function update(view,scale,frustum) {
    let changed=false, shadows=false
    for (const p of patches) {
      const {min,max}=p.bounds
      const depth=-view[14]-view[2]*(view[2]>0?max.x:min.x)
        -view[6]*(view[6]>0?max.y:min.y)-view[10]*(view[10]>0?max.z:min.z)
      const expanded=depth<scale/(p.expanded ? 1.35 : 1.6)
      const hidden=!frustum.intersectsBox(p.bounds)
      // Freeze the last cut outside the view. Reordering alone leaves
      // the cached depth valid, but a new surface requires fresh sunlight.
      if (hidden && p.hidden) continue
      if (expanded===p.expanded && hidden===p.hidden) continue
      p.hidden=hidden
      if (!hidden && p.expanded!==expanded) {
        p.expanded=expanded
        shadows=true
      }
      changed=true
    }
    if (changed) pack()
    return shadows
  }
  function debugLevels(draw) {
    if (boundary) draw(32,0,boundary)
    if (geometry.drawRange.count>boundary) draw(16,boundary,geometry.drawRange.count-boundary)
  }
  pack()
  return { geometry, tiles, update, debugLevels, bindShadow }
}

// Keep every plant transform and tint. A diamond crown replaces the
// detailed model only when the entire map is viewed at subcell scale.
export function crown(geometry) {
  geometry.computeBoundingBox()
  const box=geometry.boundingBox, mid=box.getCenter(new T.Vector3())
  const size=box.getSize(new T.Vector3())
  const proxy=new T.OctahedronGeometry(1)
  // Pines are widest near the bottom, deciduous crowns above the trunk.
  const pine=size.y>1.85*Math.max(size.x,size.z)
  const vertices=proxy.attributes.position
  for (let i=0;i<vertices.count;i++) {
    if (vertices.getY(i)===0) vertices.setY(i,pine ? -.36 : .16)
  }
  proxy.scale(size.x*.55,size.y*.5,size.z*.55)
  proxy.translate(mid.x,mid.y,mid.z)
  const tint=new T.Color(0,0,0), color=geometry.attributes.color
  let samples=0
  for (let i=0; i<color.count; i++) {
    if (geometry.attributes.position.getY(i)<mid.y) continue
    samples++
    tint.r+=color.getX(i)
    tint.g+=color.getY(i)
    tint.b+=color.getZ(i)
  }
  tint.multiplyScalar(1/Math.max(samples,1))
  const colors=new Float32Array(proxy.attributes.position.count*3)
  for (let i=0;i<colors.length;i+=3) tint.toArray(colors,i)
  proxy.setAttribute('color',new T.BufferAttribute(colors,3))
  return proxy
}
