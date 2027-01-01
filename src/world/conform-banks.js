// Shore faces have separate vertices for colour, finish and hydrology.
// Match their horizontal positions, then conform the triangulations without
// sharing attributes between two materials or moving a road vertex.
// Cut polygons duplicate their edge vertices for soil tint and finish.
// Share lighting across coincident bank vertices without welding materials,
// displacing the wet line or smoothing across retaining walls.
export function smoothBankNormals(g, ids) {
  const p=g.attributes.position.array, n=g.attributes.normal.array
  const groups=new Map(), next=new Int32Array(ids.length)
  const bits=new Uint32Array(p.buffer,p.byteOffset,p.length)
  for (let i=0;i<ids.length;i++) {
    const k=3*ids[i]
    const key=Math.imul(bits[k],73856093)^Math.imul(bits[k+1],19349663)^Math.imul(bits[k+2],83492791)
    next[i]=groups.get(key) || 0
    groups.set(key,i+1)
  }
  for (const head of groups.values()) {
    if (!next[head-1]) continue
    const a=3*ids[head-1]
    let x=0,y=0,z=0
    for (let i=head;i;i=next[i-1]) {
      const k=3*ids[i-1]
      if (p[k]!==p[a] || p[k+1]!==p[a+1] || p[k+2]!==p[a+2] || n[k+1]<.5) continue
      x+=n[k]; y+=n[k+1]; z+=n[k+2]
    }
    if (y<=0) continue
    const length=Math.hypot(x,y,z)
    for (let i=head;i;i=next[i-1]) {
      const k=3*ids[i-1]
      if (p[k]!==p[a] || p[k+1]!==p[a+1] || p[k+2]!==p[a+2] || n[k+1]<.5) continue
      n[k]=x/length; n[k+1]=y/length; n[k+2]=z/length
    }
  }
}

export function conformBanks(indices, xyz, lake, tones, flow, makeVertex) {
  if (!indices.length || !lake.length) return
  const points = new Map(), edges = new Map()
  const stride = 67108864
  const key = (x,z) => Math.round(x*1e6) + Math.round(z*1e6)*stride
  function vertex(array,i) {
    const x=Math.fround(array[i]), z=Math.fround(array[i+2]), k=key(x,z)
    let p=points.get(k)
    if (!p) {
      p={id:points.size,x,y:Math.fround(array[i+1]),z}
      points.set(k,p)
    }
    array[i]=p.x
    array[i+1]=p.y
    array[i+2]=p.z
    return p
  }
  function edge(a,b,t) {
    if (a===b) return
    if (!edges.delete(b.id*stride+a.id)) edges.set(a.id*stride+b.id,{a,b,t})
  }
  function collect(water) {
    const length=water?lake.length/3:indices.length
    const get=water ? i=>vertex(lake,3*i) : i=>vertex(xyz,3*indices[i])
    for (let i=0; i<length; i+=3) {
      const a=get(i), b=get(i+1), c=get(i+2)
      const t=water ? -i-1 : i
      edge(a,b,t)
      edge(b,c,t)
      edge(c,a,t)
    }
  }
  collect(true)
  collect(false)
  // Both sides can have different subdivisions, including when neither
  // endpoint of the shorter edge is an endpoint on the opposite side.
  const bins=new Map(), cuts=new Map(), landFaces=new Set(), waterFaces=new Set()
  const cell=v=>Math.floor(v*40)
  for (const {a,b} of edges.values()) {
    for (const p of [a,b]) {
      if (p.links) continue
      const k=cell(p.x)+cell(p.z)*65536
      if (!bins.has(k)) bins.set(k,[])
      bins.get(k).push(p)
      p.links=[]
    }
    a.links.push(b)
    b.links.push(a)
  }
  for (const {a,b,t:face} of edges.values()) {
    const dx=b.x-a.x, dz=b.z-a.z, len2=dx*dx+dz*dz
    const aligned=p=>((p.x-a.x)*dz-(p.z-a.z)*dx)**2<1e-12*len2
    const chain=[]
    for(let z=cell(Math.min(a.z,b.z)-1e-6); z<=cell(Math.max(a.z,b.z)+1e-6); z++)
      for(let x=cell(Math.min(a.x,b.x)-1e-6); x<=cell(Math.max(a.x,b.x)+1e-6); x++){
        const bin=bins.get(x+z*65536)
        if(!bin)continue
        for (const p of bin) {
          if(p===a || p===b || !aligned(p))continue
          const t=((p.x-a.x)*dx+(p.z-a.z)*dz)/len2
          if(t>0 && t<1 && p.links.some(aligned))chain.push({p,t})
        }
      }
    if(!chain.length) continue
    if(face<0)waterFaces.add(-face-1)
    else landFaces.add(face)
    chain.sort((u,v)=>u.t-v.t)
    let prev=a, start=0
    for(const {p,t} of chain){
      cuts.set(prev.id*stride+b.id,{p,t:(t-start)/(1-start)})
      prev=p
      start=t
    }
  }
  function cut(a,b) { return cuts.get(a.id*stride+b.id) }
  function conform(water) {

    const get=water ? i=>3*i : i=>3*indices[i]
    const data=water?lake:xyz
    const point=i=>points.get(key(data[get(i)],data[get(i)+2]))
    const changes=[]
    function divide(verts,depth) {
      if (depth<24) for (let i=0;i<3;i++) {
        const a=verts[i], b=verts[(i+1)%3], c=verts[(i+2)%3]
        const hit=cut(a.p,b.p)
        if (!hit || hit.p===c.p) continue
        const {p,t}=hit
        const mid={p}
        if (water) {
          const blend=k=>a[k].map((v,j)=>v+(b[k][j]-v)*t)
          mid.color=blend('color')
          mid.flow=blend('flow')
          mid.flow[0]=a.flow[0]
        } else mid.id=makeVertex(p,a.id,b.id,t)
        divide([a,mid,c],depth+1)
        divide([mid,b,c],depth+1)
        return
      }
      changes.push(verts)
    }
    for(const i of water ? waterFaces : landFaces){
      const a=point(i), b=point(i+1), c=point(i+2)
      if (!cut(a,b)&&!cut(b,c)&&!cut(c,a)) continue
      changes.length=0
      divide([a,b,c].map((p,j)=>{
        const k=3*(i+j)
        return water ? {p,color:tones.slice(k,k+3),flow:flow.slice(k,k+3)} : {p,id:indices[i+j]}
      }),0)
      for(let j=0;j<changes.length;j++){
        let k=j ? (water?lake.length:indices.length) : (water?3*i:i)
        for(const v of changes[j]){
          if(water){
            for(const [array,values] of [[lake,[v.p.x,v.p.y,v.p.z]],[tones,v.color],[flow,v.flow]])
              for(let h=0;h<3;h++)array[k+h]=values[h]
            k+=3
          }else indices[k++]=v.id
        }
      }
    }
  }
  conform(true)
  conform(false)
}
