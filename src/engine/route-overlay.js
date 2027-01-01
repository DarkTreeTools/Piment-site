// Tracé à l’écran, indépendant du matériau de la chaussée.
import { T } from './math.js'
import { state } from '../state.js'
import { roads } from '../config.js'
const roadGeo = new T.InstancedBufferGeometry()
roadGeo.setAttribute(
  'position',
  new T.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, -1, 0, 1, 1, 0, 0, 1, 0], 3),
)
const roadMat = new T.ShaderMaterial({
  uniforms: { viewport: { value: new T.Vector2() }, bias: { value: 0 } },
  vertexShader: `
 attribute vec2 splitPx; varying float offsetPx; attribute float traceMode; varying float mode;attribute vec4 ends;attribute vec4 joints;
 attribute vec3 depthAndLength;
 uniform vec2 viewport;
 uniform float bias;
 varying vec2 local;
 varying vec2 along;
 void main(){
 offsetPx=mix(splitPx.x,splitPx.y,position.x);mode=traceMode;vec2 segment=ends.zw-ends.xy;
 float len=max(length(segment),0.00001);
 vec2 unitDir=segment/len;
 local=vec2(position.x*(len),position.y*7.);
 along=vec2(len,depthAndLength.z);
 vec2 xy=ends.xy+unitDir*local.x+mix(joints.xy,joints.zw,position.x)*local.y;
 float z=mix(depthAndLength.x,depthAndLength.y,local.x/len);
 gl_Position=vec4((xy/viewport*2.-1.)*vec2(1.,-1.),z-bias,1.);
 }`,
  fragmentShader: `
 varying float offsetPx; varying float mode; varying vec2 local;
 varying vec2 along;
 vec4 routeColor(vec4 value){
 #ifdef HDR_ROUTE
 return sRGBTransferEOTF(value);
 #else
 return value;
 #endif
 }
 void main(){
 float x=clamp(local.x,0.,along.x);
 float radius=length(vec2(local.x-x,local.y));
 if(mode>.5){
 float s=along.y+x;
 if(mode>1.5 && mode<2.5){
 // Screen-space right side for each direction. Stagger opposing chevrons.
 float dir=local.y>=0.?1.:-1.;
 float d=abs(abs(local.y)-offsetPx);
 float phase=mod(s+(dir<0.?27.:0.),54.)-27.;
 float size=mix(.94,1.44,smoothstep(1.4,3.2,offsetPx));
 float tip=(1.-smoothstep(3.,5.,abs(phase)))*smoothstep(1.2,2.5,offsetPx);
 float edge=size+tip*1.26;
 float alpha=1.-smoothstep(edge-.38,edge+.38,d);
 if(alpha<.01)discard;
 float chevron=abs(phase+dir*(d*1.15-1.35));
 float white=tip*(1.-smoothstep(.72,1.38,chevron));
 gl_FragColor=routeColor(vec4(mix(vec3(1.,.255,.055),vec3(1.),white),alpha*mix(.84,1.,white)));return;
 }

 float width=1.65+1.4*(1.-smoothstep(3.,5.,abs(mod(s,54.)-27.)));
 if(radius>width)discard;
 float direction=1.;
 float arrow=abs(mod(s,54.)-27.+direction*(radius*1.15-1.5));
 gl_FragColor=routeColor(mix(mode>2.5?vec4(1.,.58,.09,.85):vec4(1.,.32,.075,.69),vec4(1.),1.-smoothstep(.85,1.55,arrow)));return;
 }
 if(radius>6.8)discard;
 vec3 asphalt=vec3(.251,.282,.326);
 float dash=abs(mod(along.y+x+3.,13.)-3.);
 float stripe=length(vec2(max(dash-2.7,0.),radius));
 vec3 col=mix(asphalt,vec3(1.,.85,.37),1.-smoothstep(.48,1.13,stripe));
 col=mix(col,vec3(1.,.975,.91),smoothstep(4.15,4.85,radius));
 col=mix(col,vec3(.12,.18,.20),smoothstep(5.65,6.32,radius));
 gl_FragColor=routeColor(vec4(col,1.));
 }`,
  side: T.DoubleSide,
  depthTest: true,
  depthWrite: false,
  transparent: true,
  forceSinglePass: true,
})
const pavement = new T.Mesh(roadGeo, roadMat)
pavement.frustumCulled = false
// Le tracé partage la profondeur du terrain et la même sortie HDR.
pavement.userData.routeOverlay = true
pavement.renderOrder = 10000
let prevTracks = null
const left = new T.Vector2(),
  right = new T.Vector2(),
  nextNormal = new T.Vector2()
function updateRoad(viewportWidth, viewportHeight, viewSpan, screenPaths) {
  if (!pavement.parent) {
    if (state.R.toneMapping === T.AgXToneMapping) roadMat.defines.HDR_ROUTE = 1
    state.S.add(pavement)
  }
  if (prevTracks !== state.modelTracks) {
    prevTracks = state.modelTracks
    let count = state.modelTracks.reduce((n, a) => n + a.length, 0)
    roadGeo.dispose()
    for (let [key, size] of [
      ['splitPx', 2],
      ['traceMode', 1],
      ['ends', 4],
      ['joints', 4],
      ['depthAndLength', 3],
    ])
      roadGeo.setAttribute(
        key,
        new T.InstancedBufferAttribute(new Float32Array(count * size), size).setUsage(T.DynamicDrawUsage),
      )
  }
  let n = 0,
    ends = roadGeo.attributes.ends,
    meta = roadGeo.attributes.depthAndLength
  for (let arr of screenPaths) {
    if (arr[0].p.mode === 2) {
      let size = arr.length
      for (let j = 0; j < size; j++) {
        let a = arr[j],
          prev = arr[j - 1]
        a.arc = prev ? prev.arc + Math.hypot(a.x - prev.x, a.y - prev.y) : 0
      }
      let first = arr[0],
        last = arr[size - 1]
      for (let a of arr) {
        let taper = Math.min(
          1,
          first.p.mergeEnd ? a.arc / 13 : 1,
          last.p.mergeEnd ? (last.arc - a.arc) / 13 : 1,
        )
        let half =
          (roads.halfWidthM * (state.detailSpec?.unit || 0) * (a.p.roadScale || 1) * viewportWidth) / viewSpan
        a.split = Math.min(3.55, half * 0.7, Math.max(1.65, half * 0.35)) * taper * taper * (3 - 2 * taper)
      }
    }
    let run = 0
    let closed = arr.length > 2 && arr[0].p.distanceTo(arr.at(-1).p) < 0.001
    function join(i, u) {
      let p = arr[i],
        a = arr[i - 1] || (closed ? arr.at(-2) : p),
        b = arr[i + 1] || (closed ? arr[1] : p)
      u.set(p.y - a.y, a.x - p.x).normalize()
      const v = nextNormal.set(b.y - p.y, p.x - b.x).normalize()
      if (!u.lengthSq()) u.copy(v)
      if (!v.lengthSq()) v.copy(u)
      u.add(v)
        .normalize()
        .multiplyScalar(-1 / Math.max(0.5, u.dot(v)))
    }
    let lastEnd = -1
    for (let j = 1; j < arr.length; j++) {
      let a = arr[j - 1],
        b = arr[j],
        len = Math.hypot(b.x - a.x, b.y - a.y)
      if (len < 0.001) continue
      if (
        Math.max(a.x, b.x) > -8 &&
        Math.min(a.x, b.x) < viewportWidth + 8 &&
        Math.max(a.y, b.y) > -8 &&
        Math.min(a.y, b.y) < viewportHeight + 8
      ) {
        // Deux segments visibles consécutifs partagent la même jonction.
        if (lastEnd === j - 1) left.copy(right)
        else join(j - 1, left)
        join(j, right)
        lastEnd = j
        roadGeo.attributes.joints.setXYZW(n, left.x, left.y, right.x, right.y)
        ends.setXYZW(n, a.x, a.y, b.x, b.y)
        meta.setXYZ(n, a.z, b.z, run % 108)
        roadGeo.attributes.splitPx.setXY(n, a.split || 0, b.split || 0)
        roadGeo.attributes.traceMode.setX(n, a.p.mode || 0)
        n++
      }
      run += len
    }
  }
  roadGeo.instanceCount = n
  // Seul le préfixe visible des buffers alloués pour tout le parcours est dessiné.
  if (n)
    for (const attr of Object.values(roadGeo.attributes)) {
      if (!attr.isInstancedBufferAttribute) continue
      attr.clearUpdateRanges()
      attr.addUpdateRange(0, n * attr.itemSize)
      attr.needsUpdate = true
    }
  roadMat.uniforms.viewport.value.set(viewportWidth, viewportHeight)
  roadMat.uniforms.bias.value =
    ((0.002 + Math.min(0.12, (4 * viewSpan) / viewportWidth)) * 2 * state.C.near) /
    state.C.position.distanceToSquared(state.target)
}
export { updateRoad }
