import { T } from './math.js'
import { bankField, bankRange } from './bank.js'
import { world } from '../config.js'

// R = lumière intégrée, G = opacité, BA = intervalle occupé sur le rayon.
// La profondeur exacte de chaque fragment reste disponible au compositing.
const buffer = new T.WebGLRenderTarget(1, 1, { depthBuffer: false })
const size = new T.Vector2()
const range = new T.Vector2()
export const cloudUniforms = {
  cloudImage: { value: buffer.texture },
  cloudScreen: { value: size },
  cloudInterval: { value: range },
  cloudAmount: { value: 0 },
}
export const cloudGLSL = `
uniform sampler2D cloudImage;
uniform vec2 cloudScreen,cloudInterval;
uniform float cloudAmount;
vec3 overcast(vec3 base,vec3 tint,float distanceToSurface){
 if(cloudAmount<=0.)return base;
 vec4 layer=texture2D(cloudImage,gl_FragCoord.xy/cloudScreen);
 float z=(distanceToSurface-cloudInterval.x)*cloudInterval.y;
 float visible=smoothstep(layer.b, max(layer.b+.001,layer.a),z);
 return mix(base,tint*(.52+layer.r*1.43),cloudAmount*visible*layer.g);
}
`

const uniforms = {
  bankField,
  bankRange,
  cloudInterval: cloudUniforms.cloudInterval,
  volume: { value: null },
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
 varying vec3 look;
 void main(){
  look=(unprojectRay*vec4(position.xy,1.,1.)).xyz;
  gl_Position=vec4(position.xy,0.,1.);
 }`,
    fragmentShader: `
 varying vec3 look;
 uniform highp sampler3D volume;
 uniform sampler2D bankField;
 uniform vec2 bankRange,cloudInterval;
 uniform vec3 origin,solar;
 const float span=${world.span.toFixed(2)};
 float shape(vec3 p){
   vec3 q=p*vec3(1.15,1.3,1.15);
   float a=texture(volume,q/32.).r;
   float b=texture(volume,(q*2.6+.35*a)/32.).r;
   float c=texture(volume,(q*6.8+.45*b)/32.).r;
   return .54*a+.31*b+.15*c;
 }
 void main(){
   vec3 d=normalize(look);
   float dy=abs(d.y)<.0001?.0001:d.y;
   float top=span*(.036+.31*bankRange.y);
   vec2 slab=(vec2(-.18,top)-origin.y)/dy;
   float lo=max(cloudInterval.x,min(slab.x,slab.y));
   float hi=min(cloudInterval.x+1./cloudInterval.y,max(slab.x,slab.y));
   gl_FragColor=vec4(.4,0.,0.,0.);
   if(hi<=lo)return;
   float stepLen=(hi-lo)/16.;
   float trans=1.,light=0.,first=hi,last=lo;
   for(int i=0;i<16;i++){
     float travel=lo+(float(i)+.5)*stepLen;
     vec3 p=origin+travel*d;
     vec2 uv=p.xz/(span*2.4)+.5;
     vec3 f=texture2D(bankField,uv).rgb;
     // Au-delà du champ précalculé, prolonger la distance et non le dernier texel.
     float outside=length(uv-clamp(uv,0.,1.))*2.4;
     float dist=dot(f.rg,vec2(256.,1.)/257.)+outside;
     float t=(dist-bankRange.x)/bankRange.y;
     if(t<0.||t>1.75)continue;
     float rim=smoothstep(0.,.38,t)*(1.-smoothstep(1.,1.75,t));
     float h=p.y/top;
     float n=shape(p);
     float mass=.38*min(t,1.)+.78*(f.b-.5)+1.55*(n-.5);
     float density=smoothstep(.03,.42,mass-.74*h*h)*rim;
     if(density<.001)continue;
     float shade=shape(p+.28*solar);
     float lit=clamp(.19+.55*h+1.85*(n-shade)+.18*(1.-density),.035,.97);
     float absorb=1.-exp(-density*stepLen*5.);
     light+=trans*absorb*lit;
     trans*=1.-absorb;
     first=min(first,travel-stepLen*.5);
     last=travel+stepLen*.5;
     if(trans<.025)break;
   }
   if(trans<1.)gl_FragColor=vec4(light/(1.-trans),1.-trans,(vec2(first,last)-cloudInterval.x)*cloudInterval.y);
 }`,
  }),
)
quad.frustumCulled = false
const passCamera = new T.Camera()
const matrix = new T.Matrix4()
let previous = ''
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

export function updateClouds(renderer, camera, sun, amount) {
  cloudUniforms.cloudAmount.value = bankRange.value.y > 0 ? amount : 0
  if (!cloudUniforms.cloudAmount.value) return
  renderer.getDrawingBufferSize(size)
  const scale = Math.min(0.5, 1280 / Math.max(size.x, size.y))
  const w = Math.max(1, Math.round(size.x * scale)),
    h = Math.max(1, Math.round(size.y * scale))
  matrix.copy(camera.matrixWorld).setPosition(0, 0, 0).multiply(camera.projectionMatrixInverse)
  const key = [
    w,
    h,
    bankField.value.uuid,
    ...bankRange.value,
    ...camera.position,
    ...matrix.elements,
    ...sun,
  ].join(',')
  if (key === previous) return
  buffer.setSize(w, h)
  uniforms.volume.value ??= noise()
  uniforms.unprojectRay.value.copy(matrix)
  uniforms.origin.value.copy(camera.position)
  uniforms.solar.value.copy(sun)
  const start = Math.max(0, camera.position.length() - 24)
  range.set(start, 1 / (camera.position.length() + 24 - start))
  const target = renderer.getRenderTarget()
  try {
    renderer.setRenderTarget(buffer)
    renderer.render(quad, passCamera)
    previous = key
  } finally {
    renderer.setRenderTarget(target)
  }
}
