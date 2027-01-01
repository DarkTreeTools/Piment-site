import { T } from './math.js'

// A uniform cut of the root at 32 or 64 cells. Switch the entire surface
// together so a simplified edge can never meet a clipped bank or road.
export function overviewMesh(source, side) {
  const { grid, zGrid, inside } = source
  const { cols, rows, mapWidth:w, mapDepth:d } = grid
  const step = side / 8, nx = Math.ceil((cols-1)/step), nz = Math.ceil((rows-1)/step)
  const stride = nx+1, count = stride*(nz+1)
  const position = new Float32Array(3*count), indices = [], tiles = []
  const xAt = i => (Math.min(i,cols-1)/(cols-1)-.5)*w
  const zAt = j => (Math.min(j,rows-1)/(rows-1)-.5)*d
  for (let j=0; j<=nz; j++) for (let i=0; i<=nx; i++) {
    const x=Math.min(i*step,cols-1), z=Math.min(j*step,rows-1)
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
    const start=indices.length
    for (let j=z; j<Math.min(z+n,rows-1); j+=step) {
      for (let i=x; i<Math.min(x+n,cols-1); i+=step) {
        if (!inside((xAt(i)+xAt(i+step))/2,(zAt(j)+zAt(j+step))/2)) continue
        const a=j/step*stride+i/step, c=a+stride
        indices.push(a,c,a+1,a+1,c,c+1)
      }
    }
    if (indices.length>start) tiles.push([x,z])
  }
  visit(0,0,2**Math.ceil(Math.log2(Math.max(cols-1,rows-1))))
  const geometry=new T.BufferGeometry()
  geometry.setAttribute('position',new T.BufferAttribute(position,3))
  // Soil palette and water bed come from the feature atlas in both passes.
  geometry.setAttribute('color',new T.BufferAttribute(new Uint8Array(3*count).fill(100),3,true))
  geometry.setAttribute('hydro',new T.BufferAttribute(new Uint8Array(3*count),3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return { geometry, tiles }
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
