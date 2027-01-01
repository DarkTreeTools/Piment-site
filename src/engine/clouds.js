import { T } from './math.js'
import { bankField, bankRange } from './bank.js'
import { world } from '../config.js'

// R = lumière intégrée, G = opacité, BA = intervalle pondéré par la lumière absorbée.
// La profondeur exacte de chaque fragment reste disponible au compositing.
const buffer = new T.WebGLRenderTarget(1, 1, { depthBuffer: false })
const size = new T.Vector2()
const range = new T.Vector2()
export const cloudUniforms = {
  cloudImage: { value: buffer.texture },
  cloudScreen: { value: size },
  cloudInterval: { value: range },
  cloudAmount: { value: 0 },
  seaDrift: { value: new T.Vector2() },
  shadowPlane: { value: new T.Vector4() },
  highShadow: { value: 0 },
  shadowAtlas: { value: new T.Vector4() },
  cloudSunTint: { value: new T.Vector3(1, 1, 1) },
}
export const cloudGLSL = `
uniform sampler2D cloudImage;
uniform vec2 cloudScreen,cloudInterval;
uniform vec4 shadowAtlas;
uniform float cloudAmount;
uniform vec3 cloudSunTint;
vec3 overcast(vec3 base,vec3 tint,float distanceToSurface){
 if(cloudAmount<=0.)return base;
 vec2 coord=min(gl_FragCoord.xy/cloudScreen*shadowAtlas.xy,shadowAtlas.xy-.5/vec2(textureSize(cloudImage,0)));
 vec4 layer=texture2D(cloudImage,coord);
 float z=(distanceToSurface-cloudInterval.x)*cloudInterval.y;
 float feather=.08*cloudInterval.y;
 float visible=smoothstep(layer.b-feather,layer.a+feather,z);
 vec3 shadow=tint*vec3(.34,.40,.51);
 vec3 radiance=shadow+layer.r*cloudSunTint*(tint+.47*tint.b);
 return mix(base,radiance,cloudAmount*visible*layer.g);
}
`

const uniforms = {
  bankField,
  bankRange,
  cloudInterval: cloudUniforms.cloudInterval,
  drift: { value: new T.Vector3() },
  volume: { value: null },
  foothills: { value: null },
  uplift: { value: 0 },
  origin: { value: new T.Vector3() },
  solar: { value: new T.Vector3() },
  unprojectRay: { value: new T.Matrix4() },
}
const quad = new T.Mesh(
  new T.PlaneGeometry(2, 2),
  new T.ShaderMaterial({
    uniforms,
    depthTest: false,
    depthWrite: false,
    vertexShader: `
 uniform mat4 unprojectRay;
 varying vec2 groundUV;
 varying vec3 look;
 void main(){
  groundUV=uv;
  look=(unprojectRay*vec4(position.xy,1.,1.)).xyz;
  gl_Position=vec4(position.xy,0.,1.);
 }`,
    fragmentShader: `
 varying vec3 look;
 varying vec2 groundUV;
 uniform highp sampler3D volume;
 uniform sampler2D bankField,foothills;
 uniform float uplift;
 uniform vec2 bankRange,cloudInterval;
 uniform vec3 origin,solar,drift;
 const float span=${world.span.toFixed(2)};
 // Deux sondes solaires à la place des trois octaves de l'ancienne sonde.
 // Les détails fins restent sur le rayon de vue.
 float sunlight(vec3 p,float h,float massBase,float rim,float top){
   vec3 q=(p+.23*solar)*vec3(1.15,1.3,1.15);
   float a=texture(volume,q/32.).r;
   float b=texture(volume,(q*2.6+.35*a+drift.yzx*.48)/32.).r;
   float farNoise=texture(volume,(p+.79*solar)*vec3(1.15,1.3,1.15)/32.).r;
   vec2 level=h+solar.y*vec2(.23,.79)/top;
   vec2 mass=massBase+vec2(.84*(a-.5)+.48*(b-.5),.84*(farNoise-.5))-.74*level*level;
   vec2 blocking=smoothstep(vec2(.0),vec2(.44),mass)*rim;
   return 1./(1.+dot(blocking,vec2(1.9,1.35)));
 }
 float shape(vec3 p){
   vec3 q=p*vec3(1.15,1.3,1.15);
   float a=texture(volume,q/32.).r;
   float b=texture(volume,(q*2.6+.35*a+drift.yzx*.48)/32.).r;
   float c=texture(volume,(q*6.8+.45*b-drift.zxy*1.6)/32.).r;
   return .54*a+.31*b+.15*c;
 }
 // Depuis le relief lissé, sonder le même volume que la caméra, vers le soleil.
 vec4 contourShadow(){
   float top=span*(.036+.31*bankRange.y);
   float floorY=textureLod(foothills,groundUV,0.).r*uplift;
   vec2 xz=(groundUV-.5)*span*2.4;
   float depth=0.;
   float reach=min(8.,(top+uplift-floorY)/max(.12,solar.y));
   float stride=reach/16.;
   for(int j=0;j<16;j++){
     vec3 p=vec3(xz.x,floorY,xz.y)+solar*((float(j)+.5)*stride);
     vec2 uv=p.xz/(span*2.4)+.5;
     vec3 f=textureLod(bankField,uv,0.).rgb;
     float radius=dot(f.rg,vec2(256.,1.)/257.)+length(uv-clamp(uv,0.,1.))*2.4;
     float t=(radius-bankRange.x)/bankRange.y;
     if(t<0.||t>1.75)continue;
     float h=(p.y-textureLod(foothills,uv,0.).r*uplift)/top;
     if(abs(h)>=1.)continue;
     float rim=smoothstep(0.,.38,t)*(1.-smoothstep(1.,1.75,t))*(1.-smoothstep(.68,1.,abs(h)));
     float mass=.38*min(t,1.)+.78*(f.b-.5)+1.55*(shape(p-drift)-.5);
     depth+=smoothstep(.03,.42,mass-.74*h*h)*rim*stride;
     if(depth>2.)break;
   }
   // Le canal bleu reçoit la projection d'une couche invisible au-dessus des sommets.
   float distanceToLayer=(uplift+3.5-floorY)*inversesqrt(solar.y*solar.y+.06);
   vec2 highXZ=xz+solar.xz*distanceToLayer-drift.xz*1.6;
   float cover=smoothstep(.50,.72,shape(vec3(highXZ.x*.24,8.-drift.y,highXZ.y*.24)));
   return vec4(1.-exp(-depth*2.4),floorY/max(.001,uplift),cover,1.);
 }
 void main(){
   #ifdef CAST_BANK
   gl_FragColor=contourShadow();
   return;
   #endif
   vec3 d=normalize(look);
   float dy=abs(d.y)<.0001?.0001:d.y;
   float top=span*(.036+.31*bankRange.y);
   vec2 slab=(vec2(-top,top+uplift)-origin.y)/dy;
   float lo=max(cloudInterval.x,min(slab.x,slab.y));
   float hi=min(cloudInterval.x+1./cloudInterval.y,max(slab.x,slab.y));
   gl_FragColor=vec4(.4,0.,0.,0.);
   if(hi<=lo)return;
   float day=smoothstep(-.065,.12,solar.y);
   float forward=max(0.,dot(d,solar));
   float halo=day*.64/(1.+18.*(1.-forward));
   // Fixer le pas dans le monde pour éviter les tranches étirées à l'horizon.
   float stepLen=clamp(top*.14,.095,.21);
   float travel=lo+.5*min(stepLen,hi-lo);
   float trans=1.,light=0.,center=0.,variance=0.,weight=0.;
   for(int i=0;i<96;i++){
     if(travel>=hi)break;
     vec3 p=origin+travel*d;
     vec2 uv=p.xz/(span*2.4)+.5;
     vec3 f=textureLod(bankField,uv,0.).rgb;
     // Au-delà du champ précalculé, prolonger la distance et non le dernier texel.
     float outside=length(uv-clamp(uv,0.,1.))*2.4;
     float dist=dot(f.rg,vec2(256.,1.)/257.)+outside;
     float t=(dist-bankRange.x)/bankRange.y;
     float gap=max(-t,t-1.75)*bankRange.y*span;
     if(gap>0.){
       travel+=max(stepLen,.68*gap);
       continue;
     }
     float rim=smoothstep(0.,.38,t)*(1.-smoothstep(1.,1.75,t));
     float base=textureLod(foothills,uv,0.).r*uplift;
     float h=(p.y-base)/top;
     if(abs(h)>=1.){
       travel+=stepLen;
       continue;
     }
     rim*=1.-smoothstep(.68,1.,abs(h));
     // Déplacer la densité et son éclairage ensemble, sans déplacer le masque ni le relief.
     vec3 moving=p-drift;
     float n=shape(moving);
     float massBase=.38*min(t,1.)+.78*(f.b-.5);
     float mass=massBase+1.55*(n-.5);
     float density=smoothstep(.03,.42,mass-.74*h*h)*rim;
     if(density<.001){travel+=stepLen;continue;}
     float direct=day>0.?sunlight(moving,h,massBase,rim,top):0.;
     float ambient=.11+.17*smoothstep(-.55,.85,h);
     float lit=ambient+direct*(day*.68+halo*(1.-density));
     float absorb=1.-exp(-density*stepLen*5.);
     // Moyenne et variance incrémentales pour éviter les sauts du premier échantillon.
     float w=trans*absorb;
     weight+=w;
     float delta=travel-center;
     center+=delta*(w/weight);
     variance+=w*delta*(travel-center);
     light+=w*lit;
     trans*=1.-absorb;
     if(trans<.025)break;
     travel+=stepLen;
   }
   if(weight>0.){
     float spread=sqrt(max(0.,variance/weight)*4.+.25*stepLen*stepLen);
     gl_FragColor=vec4(light/weight,weight,(center+vec2(-spread,spread)-cloudInterval.x)*cloudInterval.y);
   }
 }`,
  }),
)
quad.frustumCulled = false
const shadowQuad = new T.Mesh(
  quad.geometry,
  new T.ShaderMaterial({
    uniforms,
    defines: { CAST_BANK: 1 },
    vertexShader: quad.material.vertexShader,
    fragmentShader: quad.material.fragmentShader,
    depthTest: false,
    depthWrite: false,
  }),
)
shadowQuad.frustumCulled = false
let lastProjection = ''
const passCamera = new T.Camera()
const matrix = new T.Matrix4()
function noise() {
  let seed = 712
  const bytes = Uint8Array.from(
    { length: 32 ** 3 },
    () => (seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 24,
  )
  const tex = new T.Data3DTexture(bytes, 32, 32, 32)
  tex.format = T.RedFormat
  tex.wrapS = tex.wrapT = tex.wrapR = T.RepeatWrapping
  tex.minFilter = tex.magFilter = T.LinearFilter
  tex.needsUpdate = true
  return tex
}

// Prolonger les altitudes au-delà du bord sans charger de nouvelles tuiles.
// Une moyenne locale laisse les crêtes émerger et évite de copier chaque ravin.
function cloudRelief(land) {
  // Keep uplift independent of camera-dependent mesh resolution.
  const sample = land.source?.sample ?? land.hd.userData.sample
  const n = 128,
    width = 2.4 * world.span
  let a = new Float32Array(n * n),
    b = new Float32Array(n * n)
  for (let i = 0; i < a.length; i++) {
    const x = (((i % n) + 0.5) / n - 0.5) * width,
      z = ((Math.floor(i / n) + 0.5) / n - 0.5) * width
    const y = sample(x, z)
    a[i] = Number.isFinite(y) ? Math.max(0, y) : -1
  }
  for (let pass = 0; pass < 18; pass++) {
    for (let i = 0; i < a.length; i++) {
      const x = i % n
      let sum = 0,
        count = 0
      for (let dz = -n; dz <= n; dz += n) {
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx < 0 || x + dx >= n) continue
          const y = a[i + dz + dx]
          if (y >= 0) {
            sum += y
            count++
          }
        }
      }
      b[i] = count ? sum / count : -1
    }
    ;[a, b] = [b, a]
  }
  const peak = Math.max(0.001, ...a)
  const tex = new T.DataTexture(
    Uint8Array.from(a, y => Math.round((255 * Math.max(0, y)) / peak)),
    n,
    n,
    T.RedFormat,
  )
  tex.minFilter = tex.magFilter = T.LinearFilter
  tex.needsUpdate = true
  tex.userData.peak = peak
  return tex
}
let reliefId
export function releaseCloudBuffers() {
  lastProjection = ''
  buffer.dispose()
  uniforms.foothills.value?.dispose()
}

export function updateClouds(
  renderer,
  camera,
  sun,
  amount,
  land,
  windTime = 0,
  shadowStrength = 0,
  highStrength = 0,
) {
  if (reliefId !== land?.scene.uuid) {
    uniforms.foothills.value?.dispose()
    uniforms.foothills.value = null
    reliefId = land?.scene.uuid
    lastProjection = ''
  }
  cloudUniforms.cloudAmount.value = bankRange.value.y > 0 ? amount : 0
  if (!cloudUniforms.cloudAmount.value) return
  uniforms.foothills.value ??= cloudRelief(land)
  uniforms.uplift.value = uniforms.foothills.value.userData.peak * land.scene.scale.y
  const daylight = T.MathUtils.smoothstep(sun.y, 0.005, 0.18)
  const strength = shadowStrength * daylight
  cloudUniforms.highShadow.value = highStrength * daylight
  const castShadows = strength > 0 || cloudUniforms.highShadow.value > 0
  cloudUniforms.shadowPlane.value.set(
    1 / (world.span * 2.4),
    uniforms.uplift.value,
    world.span * (0.036 + 0.31 * bankRange.value.y),
    strength,
  )
  renderer.getDrawingBufferSize(size)
  const scale = Math.min(0.5, 1280 / Math.max(size.x, size.y))
  const w = Math.max(1, Math.round(size.x * scale)),
    h = Math.max(1, Math.round(size.y * scale))
  matrix.copy(camera.matrixWorld).setPosition(0, 0, 0).multiply(camera.projectionMatrixInverse)
  const projection = [
    castShadows,
    w,
    h,
    bankField.value.uuid,
    windTime,
    uniforms.uplift.value,
    ...bankRange.value,
    ...sun,
  ].join(',')
  if (
    projection === lastProjection &&
    uniforms.origin.value.equals(camera.position) &&
    uniforms.unprojectRay.value.equals(matrix)
  )
    return
  const warmth = T.MathUtils.smoothstep(sun.y, -0.09, 0.03) * (1 - T.MathUtils.smoothstep(sun.y, 0.03, 0.45))
  cloudUniforms.cloudSunTint.value.set(1.2 + 0.41 * warmth, 1.04 - 0.12 * warmth, 0.83 - 0.39 * warmth)
  if (
    renderer.extensions.has('EXT_color_buffer_float') ||
    renderer.extensions.has('EXT_color_buffer_half_float')
  )
    buffer.texture.type = T.HalfFloatType
  // Réserver une bande au-dessus de l'image pour rester à 16 textures côté sol.
  const side = Math.min(w, 160)
  buffer.setSize(w, h + side)
  cloudUniforms.shadowAtlas.value.set(1, h / (h + side), side / w, side / (h + side))
  uniforms.volume.value ??= noise()
  uniforms.unprojectRay.value.copy(matrix)
  uniforms.origin.value.copy(camera.position)
  uniforms.solar.value.copy(sun)
  uniforms.drift.value.set(0.038, 0.004, -0.016).multiplyScalar(windTime)
  cloudUniforms.seaDrift.value.set(uniforms.drift.value.x, uniforms.drift.value.z)
  const distance = camera.position.length()
  const start = Math.max(0, distance - 24)
  range.set(start, 1 / (distance + 24 - start))
  const target = renderer.getRenderTarget()
  const clear = renderer.autoClear
  try {
    // La passe plein écran écrase sa zone sans effacer l'ombre en cache.
    renderer.autoClear = false
    buffer.viewport.set(0, 0, w, h)
    renderer.setRenderTarget(buffer)
    renderer.render(quad, passCamera)
    if (castShadows && projection !== lastProjection) {
      buffer.viewport.set(0, h, side, side)
      renderer.setRenderTarget(buffer)
      renderer.render(shadowQuad, passCamera)
    }
    lastProjection = projection
  } catch (error) {
    // Les uniformes de caméra ont changé avant la fin du rendu.
    lastProjection = ''
    throw error
  } finally {
    renderer.autoClear = clear
    renderer.setRenderTarget(target)
  }
}
