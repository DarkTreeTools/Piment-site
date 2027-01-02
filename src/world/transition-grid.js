// An intermediate tile samples the original DEM at every grid point. Its
// outer cell edges use the actual clipped segments, including subcell cuts.
// Adjacent full-detail tiles therefore need no skirts or neighbour rebuilds.
export function transitionGrid(x,z,n,blocks,ground,water,source) {
  const {grid:{cols,rows,mapWidth,mapDepth},zGrid,inside}=source
  const sx=mapWidth/(cols-1), sz=mapDepth/(rows-1)
  const x0=x-(cols-1)/2, z0=z-(rows-1)/2
  const wet=blocks.some(b=>b.wet), faces=blocks.reduce((sum,b)=>sum+b.count,0)
  if (faces<=2*n*n*(wet ? 2 : 1)) return
  // The edge of the map may cut across a tile. Keep the original footprint.
  for (let j=0;j<n;j++) for (let i=0;i<n;i++)
    if (!inside((x0+i+.5)*sx,(z0+j+.5)*sz)) return
  const stride=n+1, positions=[], sources=[], indices=[], edges=new Map()
  const cells=new Uint8Array(n*n)
  let river=false,waterArea=0
  const add=(a,b,c,id=-1)=>{
    positions.push(a,b,c)
    sources.push(id)
    return sources.length-1
  }
  for (let j=0;j<=n;j++) for (let i=0;i<=n;i++)
    add((x0+i)*sx,zGrid[(z+j)*cols+x+i],(z0+j)*sz)
  const eps=.00005
  // Retaining walls and bridge sides are vertical. Use the two surface
  // endpoints at a step, never the buried foot of the wall.
  for (const block of blocks) for (const slot of [0,1,2,3,6]) {
    const list=block.slots[slot]
    if (!list) continue
    const p=(slot===6 ? water : ground).attributes.position.array
    for (let k=0;k<list.length;k+=3) {
      const a=3*list[k], b=3*list[k+1], c=3*list[k+2]
      const u=Math.floor((p[a]+p[b]+p[c])/(3*sx)-x0)
      const v=Math.floor((p[a+2]+p[b+2]+p[c+2])/(3*sz)-z0)
      if (u<0 || v<0 || u>=n || v>=n) continue
      if (slot===6) {
        river ||= water.attributes.hydro.array[a]===2
        waterArea+=Math.abs((p[b]-p[a])*(p[c+2]-p[a+2])-(p[c]-p[a])*(p[b+2]-p[a+2]))/(2*sx*sz)
      }
      cells[v*n+u]|=slot===6 ? 1 : slot ? 2 : 0
      for (let t=0;t<3;t++) {
        const id=list[k+t], i=3*id
        const dx=p[i]/sx-x0,dz=p[i+2]/sz-z0
        const cx=Math.round(dx),cz=Math.round(dz)
        if (Math.min(dx,dz,n-dx,n-dz)<-eps) return
        if (Math.abs(dx-cx)<eps && Math.abs(dz-cz)<eps) {
          const index=cz*stride+cx
          if (sources[index]<0) {
            positions[index*3]=p[i]
            positions[index*3+1]=p[i+1]
            positions[index*3+2]=p[i+2]
            sources[index]=slot===6 ? -2 : id
          }
        }
        if (Math.min(dx,dz,n-dx,n-dz)>eps) continue
        const j=3*list[k+(t+1)%3], ex=p[j]/sx-x0, ez=p[j+2]/sz-z0
        let side,from,to
        if (dx<eps && ex<eps) {side=0;from=dz-v;to=ez-v}
        else if (dz>n-eps && ez>n-eps) {side=1;from=dx-u;to=ex-u}
        else if (dx>n-eps && ex>n-eps) {side=2;from=v+1-dz;to=v+1-ez}
        else if (dz<eps && ez<eps) {side=3;from=u+1-dx;to=u+1-ex}
        else continue
        if (Math.abs(from-to)<1e-7) continue
        const key=4*(v*n+u)+side
        if (!edges.has(key)) edges.set(key,[])
        const s=from<to ? i : j,e=from<to ? j : i
        edges.get(key).push({lo:Math.min(from,to),hi:Math.max(from,to),p,s,e,liquid:slot===6})
      }
    }
  }
  let roads=0,banks=0
  for (let j=0;j<n;j++) for (let i=0;i<n;i++) {
    const cell=j*n+i, base=j*stride+i
    if (cells[cell]&1) banks++
    if (cells[cell]&2) roads++
    const ring=[base,base+stride,base+stride+1,base+1]
    const border=[i===0,j===n-1,i===n-1,j===0]
    let split=false
    for (let d=0;d<4;d++) if (border[d]) {
      const cuts=edges.get(4*cell+d)
      if (!cuts) return
      cuts.sort((a,b)=>a.lo-b.lo)
      let end=0
      for (const cut of cuts) {
        if (Math.abs(cut.lo-end)>eps) return
        end=cut.hi
      }
      if (Math.abs(end-1)>eps) return
      if (cuts.length>1) split=true
    }
    if (!split) {
      indices.push(ring[0],ring[1],ring[3],ring[3],ring[1],ring[2])
      continue
    }
    const mid=add((x0+i+.5)*sx,(positions[3*ring[1]+1]+positions[3*ring[3]+1])*.5,(z0+j+.5)*sz)
    for (let d=0;d<4;d++) {
      const cuts=edges.get(4*cell+d)
      let last=ring[d]
      for (let q=1;q<(cuts?.length||0);q++) {
        for (const [cut,end] of [[cuts[q-1],'e'],[cuts[q],'s']]) {
          const {p,liquid}=cut,k=cut[end]
          if (p[k]===positions[3*last] && p[k+1]===positions[3*last+1] && p[k+2]===positions[3*last+2]) continue
          const id=add(p[k],p[k+1],p[k+2],liquid ? -1 : k/3)
          indices.push(mid,last,id)
          last=id
        }
      }
      indices.push(mid,last,ring[(d+1)%4])
    }
  }
  if (indices.length/3*(wet ? 2 : 1)>=faces) return
  // A thin channel can disappear under a half-texel coverage test. Restore
  // these cuts ahead of large lakes, even when the road is still subpixel.
  const narrow=river && waterArea<.45*banks
  return {positions,sources,indices,roads,banks,wet,faces,narrow}
}
