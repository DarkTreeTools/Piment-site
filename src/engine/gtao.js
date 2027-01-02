import { aoEnabled } from './context.js'
import { T } from './math.js'
import { replaceShader } from '../shaders.js'

// Horizon integration after Jimenez et al., Practical Real-Time Strategies for
// Accurate Indirect Occlusion. View space, positive angles measured from V.
// RGB stores a directional correction, alpha the fraction of lost irradiance.
const fragmentShader = `
uniform highp sampler2D surfaceDepth;
uniform sampler2D surfaceNormal;
uniform mat4 inverseProjection;
uniform vec2 pixel;
uniform float reach;
varying vec2 coord;
vec3 reconstruct(vec2 uv,float d){
 vec4 p=inverseProjection*vec4(uv*2.-1.,d*2.-1.,1.);
 return p.xyz/p.w;
}
// Integral of cos(theta-n)*sin(theta) from zero to angle.
float arc(float angle,float n){
 return .25*(cos(n)-cos(2.*angle-n)+2.*angle*sin(n));
}
void main(){
 float depth=texture2D(surfaceDepth,coord).r;
 gl_FragColor=vec4(.5,.5,.5,0.);
 if(depth>=1.)return;
 vec3 p=reconstruct(coord,depth);
 vec3 N=normalize(texture2D(surfaceNormal,coord).xyz*2.-1.);
 vec3 V=normalize(-p);
 float facing=clamp(dot(N,V),.001,1.);
 float footprint=-2.*p.z*inverseProjection[1][1]*pixel.y;
 float radius=clamp(reach/footprint,4.,28.);
 float range=radius*footprint;
 float blocked=0.;
 vec3 missing=vec3(0.);
 for(int i=0;i<4;i++){
  float phi=(float(i)+.25)*.78539816;
  vec2 axis=vec2(cos(phi),sin(phi));
  vec3 tangent=normalize(vec3(axis,0.)-V*dot(V.xy,axis));
  for(int side=0;side<2;side++){
   float signDir=side==0?1.:-1.;
   vec3 Tdir=tangent*signDir;
   float lateral=dot(N,Tdir);
   float n=atan(lateral,facing);
   float limit=1.57079633+n;
   float horizon=cos(limit);
   for(int j=0;j<5;j++){
    float stepIndex=float(j)*.25;
    vec2 offset=round(axis*signDir*(1.+stepIndex*stepIndex*(radius-1.)));
    vec2 uv=coord+offset*pixel;
    if(any(lessThan(uv,vec2(0.)))||any(greaterThan(uv,vec2(1.))))break;
    float d=texture2D(surfaceDepth,uv).r;
    if(d>=1.)continue;
    vec3 delta=reconstruct(uv,d)-p;
    float distanceToSample=max(length(delta),.000001);
    vec3 ray=delta/distanceToSample;
    if(dot(ray,N)<.07)continue;
    float fade=1.-smoothstep(.35,1.,distanceToSample/range);
    horizon=max(horizon,mix(cos(limit),dot(ray,V),fade));
   }
   float angle=min(limit,acos(clamp(horizon,-1.,1.))+.045);
   float loss=max(0.,arc(limit,n)-arc(angle,n))*length(vec2(lateral,facing));
   blocked+=loss;
   float middle=.5*(angle+limit);
   missing+=loss*(cos(middle)*V+sin(middle)*Tdir);
  }
 }
 // The unoccluded cosine-weighted first moment is 2N/3. Subtract the
 // estimated missing moment and retain only the tangential deflection.
 missing*=.25;
 vec3 bend=-(missing-N*dot(missing,N))/max(.24,.66667-dot(missing,N));
 gl_FragColor=vec4(.5+.5*clamp(bend,vec3(-1.),vec3(1.)),clamp(blocked*.25,0.,1.));
}`

const normalMaterial = new T.MeshNormalMaterial({ side: T.DoubleSide, flatShading: true })
// Three's global override remains faceted for buildings and vegetation.
const terrainNormals = new T.MeshNormalMaterial({ side: T.DoubleSide })
terrainNormals.allowOverride = false
const surface = new T.WebGLRenderTarget(1, 1, {
  depthTexture: new T.DepthTexture(1, 1, T.UnsignedIntType),
  minFilter: T.NearestFilter,
  magFilter: T.NearestFilter,
})
const horizons = new T.WebGLRenderTarget(1, 1, { depthBuffer: false })
const resolution = new T.Vector2()
const strength = { value: 0 }
const shoreUp = { value: new T.Vector3() }
const uniforms = {
  surfaceDepth: { value: surface.depthTexture },
  surfaceNormal: { value: surface.texture },
  inverseProjection: { value: new T.Matrix4() },
  pixel: { value: new T.Vector2() },
  reach: { value: 0 },
}
const quad = new T.Mesh(
  new T.PlaneGeometry(2, 2),
  new T.ShaderMaterial({
    uniforms,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
    vertexShader: 'varying vec2 coord; void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}',
  }),
)
quad.frustumCulled = false
const passCamera = new T.Camera()
const lastView = new T.Matrix4()
const view = new T.Matrix4()
let previousLand, previousScale

export function releaseHorizons() {
  invalidateHorizons()
  surface.dispose()
  horizons.dispose()
}

export function invalidateHorizons() {
  previousLand = undefined
}

// The visibility field is independent of time of day and animated water.
export function updateHorizons(renderer, scene, camera, land) {
  strength.value = 0
  if (!land || !aoEnabled.value) return
  renderer.getDrawingBufferSize(resolution)
  const limit=land.featureMask?.overview ? 1200 : 1800
  const scale = Math.min(1, limit / Math.max(resolution.x, resolution.y))
  const w = Math.max(1, Math.round(resolution.x * scale)),
    h = Math.max(1, Math.round(resolution.y * scale))
  view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  shoreUp.value.setFromMatrixColumn(camera.matrixWorldInverse, 1)
  strength.value = 0.8
  if (
    previousLand === land.scene.uuid &&
    previousScale === land.scene.scale.y &&
    lastView.equals(view) &&
    surface.width === w &&
    surface.height === h
  )
    return
  surface.setSize(w, h)
  horizons.setSize(w, h)
  uniforms.pixel.value.set(1 / w, 1 / h)
  uniforms.inverseProjection.value.copy(camera.projectionMatrixInverse)
  uniforms.reach.value = 0.18
  const target = renderer.getRenderTarget(),
    shadows = renderer.shadowMap.enabled,
    override = scene.overrideMaterial
  const hidden = scene.children.filter(o => o.visible && (o.name === 'Ciel' || o.userData.routeOverlay))
  const terrain = []
  try {
    for (const obj of hidden) obj.visible = false
    renderer.shadowMap.enabled = false
    for (const part of land.sectors ?? []) {
      // The SDF water pass repeats the exact ground indices under overrideMaterial.
      if (part.visible && (part.overview || part.sharesTerrainDepth) && part.userData.water) {
        hidden.push(part)
        part.visible=false
      }
      if (!part.visible || !part.terrainNormals) continue
      terrain.push(part, part.material)
      part.material = terrainNormals
    }
    land.morph?.normalPass?.(true, terrainNormals)
    scene.overrideMaterial = normalMaterial
    renderer.setRenderTarget(surface)
    renderer.render(scene, camera)
    renderer.setRenderTarget(horizons)
    renderer.render(quad, passCamera)
    lastView.copy(view)
    previousLand = land.scene.uuid
    previousScale = land.scene.scale.y
  } finally {
    for (let i = 0; i < terrain.length; i += 2) terrain[i].material = terrain[i+1]
    land.morph?.normalPass?.(false)
    scene.overrideMaterial = override
    for (const obj of hidden) obj.visible = true
    renderer.shadowMap.enabled = shadows
    renderer.setRenderTarget(target)
  }
}

// Share the cached camera and depth with the HDR pass without copying either.
export function bindWaterDepth(target) {
  target.shoreDepth = uniforms.surfaceDepth
  target.shoreProjectionInv = uniforms.inverseProjection
  target.shoreDepthReady = strength
  target.shoreUp = shoreUp
}

// Change only the hemisphere irradiance. Keep the normal for sunlight and reflections.
export function applyHorizons(shader, hasContacts) {
  shader.uniforms.horizonField = { value: horizons.texture }
  shader.uniforms.horizonResolution = { value: resolution }
  shader.uniforms.horizonStrength = strength
  const lighting = replaceShader(
    T.ShaderChunk.lights_fragment_begin,
    'getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal )',
    'getHemisphereLightIrradiance( hemisphereLights[ i ], bentNormal ) * skyVisibility',
  )
  shader.fragmentShader =
    'uniform sampler2D horizonField; uniform vec2 horizonResolution; uniform float horizonStrength;\n' +
    replaceShader(
      shader.fragmentShader,
      '#include <lights_fragment_begin>',
      `
 vec4 field=texture2D(horizonField,gl_FragCoord.xy/max(horizonResolution,vec2(1.)));
 float skyLoss=field.a*horizonStrength;
 vec3 offsetNormal=field.rgb*2.-1.;
 vec3 bentNormal=normalize(normal+horizonStrength*min(1.,field.a*12.)*(offsetNormal-normal*dot(normal,offsetNormal)));
 float skyVisibility=1.-skyLoss*${hasContacts ? '0.45' : '1.0'};
 ${lighting}`,
    )
}
