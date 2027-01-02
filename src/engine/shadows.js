import { T, V } from './math.js'
import { replaceShader } from '../shaders.js'
import { state } from '../state.js'
import { mapLights, sun } from './context.js'

function installMapShadows() {
  const chunk = T.ShaderChunk.lights_fragment_begin
  const sample = chunk.split('\n').find(line => line.includes('getShadow( directionalShadowMap[ i ]'))
  if (!sample) throw Error('Ombres directionnelles incompatibles')
  // Rayon de pénombre proportionnel à la distance entre obstacle et récepteur.
  // La caméra orthographique donne une profondeur linéaire dans chaque cascade.
  T.ShaderChunk.shadowmap_pars_fragment += `
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS == 3
float pimentShadow(sampler2D depths, vec4 coord, vec2 size, float bias, float scale){
  vec3 p=coord.xyz/coord.w;
  if(any(lessThan(p,vec3(0.)))||any(greaterThan(p,vec3(1.))))return 1.;
  float receiver=p.z+bias;
  vec2 grid=p.xy*size-.5;
  vec2 center=floor(grid+.5);
  float distanceSum=0., blockers=0., weight=0., lit=0.;
  // Noyau stable de neuf texels pour les contacts et la recherche d'obstacles.
  for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
    vec2 cell=center+vec2(float(x),float(y));
    float depth=textureLod(depths,(cell+.5)/size,0.).r;
    float gap=receiver-depth;
    vec2 tent=max(vec2(0.),1.5-abs(cell-grid));
    float w=tent.x*tent.y;
    weight+=w;
    if(gap>0.){
      distanceSum+=gap;
      blockers+=1.;
    }else lit+=w;
  }
  float contact=lit/weight;
  if(blockers==0.)return 1.;
  float radius=min(4.,distanceSum*scale/blockers);
  if(radius<=.85)return contact;
  // Disque à rotation fixe pour éviter le scintillement pendant les déplacements.
  vec2 d=vec2(.22,0.);
  float soft=0.;
  for(int i=0;i<16;i++){
    vec2 uv=p.xy+d*sqrt(float(i)+.5)*radius/size;
    soft+=step(receiver,textureLod(depths,uv,0.).r);
    d=mat2(-.737369,.67549,-.67549,-.737369)*d;
  }
  return mix(contact,soft/16.,smoothstep(.85,2.,radius));
}
#endif
`
  const read = i =>
    `pimentShadow(directionalShadowMap[${i}],vDirectionalShadowCoord[${i}],directionalLightShadows[${i}].shadowMapSize,directionalLightShadows[${i}].shadowBias,directionalLightShadows[${i}].shadowRadius)`
  // Only the first directional light emits light. The other two provide depth maps.
  const loop = 'for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ )'
  if (!chunk.includes(loop)) throw Error('Boucle des lumières incompatible')
  const singleSun = replaceShader(chunk, loop, 'for ( int i = 0; i < 1; i ++ )')
  T.ShaderChunk.lights_fragment_begin = replaceShader(
    singleSun,
    sample,
    `
 #if NUM_DIR_LIGHT_SHADOWS == 3 && NUM_DIR_LIGHTS == 3
   #if UNROLLED_LOOP_INDEX == 0
   if(directLight.visible && receiveShadow){
     vec2 nearUV=abs(vDirectionalShadowCoord[ 0 ].xy-.5);
     vec2 midUV=abs(vDirectionalShadowCoord[ 1 ].xy-.5);
     float nearFade=smoothstep(.355,.485,max(nearUV.x,nearUV.y));
     float midFade=smoothstep(.39,.485,max(midUV.x,midUV.y));
     float shade=1.;
     if(nearFade<1.) shade=${read(0)};
     if(nearFade>0. && midFade<1.) shade=mix(shade,${read(1)},nearFade);
     if(midFade>0.) shade=mix(shade,${read(2)},midFade);
     directLight.color*=shade;
   }
   #endif
 #else
 ${sample}
 #endif
 `,
  )
}
// The sun supplies direction and color. Only the first cascade contributes light.

function alignMapShadows(focus, legacyWidth) {
  const axis = sun.position.clone().normalize()
  const right = new V(axis.z, 0, -axis.x)
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0)
  right.normalize()
  const up = new V().crossVectors(axis, right)
  const refresh = state.R.shadowMap.needsUpdate
  // Fixed world-space footprints keep texel size, bias and penumbra stable
  // across zoom thresholds. Only the snapped focus follows the camera.
  const outer = 30
  // Keep the original projections for comparison with legacy rendering.
  const inner = legacyWidth === undefined ? 0.7
    : Math.min(outer / 5, Math.max(0.7, 2 ** Math.ceil(Math.log2(legacyWidth * 0.2))))
  const spans = mapLights.length === 3 ? [inner, Math.sqrt(inner * outer), outer] : [outer]
  mapLights[0].color.copy(sun.color)
  mapLights[0].intensity = sun.intensity
  mapLights.forEach((light, index) => {
    const shadow = light.shadow,
      camera = shadow.camera
    const span = spans[index],
      half = span / 2
    // Keep cached projections while the focus stays inside the central guard band.
    // Moving parallel to the sunlight does not change orthographic shadow UVs.
    if (!refresh && camera.right === half) {
      if (span === outer) return
      const delta = focus.clone().sub(light.target.position)
      if (Math.max(Math.abs(delta.dot(right)), Math.abs(delta.dot(up))) < span / 16) return
    }
    const center = new V()
    if (span < outer) {
      const texel = span / shadow.mapSize.x
      for (const basis of [right, up]) {
        center.addScaledVector(basis, Math.round(focus.dot(basis) / texel) * texel)
      }
    }
    const position = axis.clone().multiplyScalar(40).add(center)
    Object.assign(camera, { left: -half, right: half, top: half, bottom: -half, near: 0.1, far: 90 })
    camera.updateProjectionMatrix()
    const texelSize = span / shadow.mapSize.x
    const depthRange = camera.far - camera.near
    shadow.normalBias = texelSize * 0.58
    shadow.bias = (-texelSize * 0.24) / depthRange
    // Conversion de la distance normalisée en rayon de filtre (texels).
    shadow.radius = (depthRange * 0.038) / texelSize
    light.position.copy(position)
    light.target.position.copy(center)
    light.target.updateMatrixWorld()
    shadow.needsUpdate = true
    state.R.shadowMap.needsUpdate = true
  })
}

// Only a local cut with unchanged light matrices can reuse unaffected
// cascades. The light frustum includes off-camera terrain casting shadows.
export function refreshTerrainShadows(land) {
  const box=land.lod?.shadowBounds?.clone().applyMatrix4(land.scene.matrixWorld)
  for (const {shadow} of mapLights) {
    if (box && shadow.map && !shadow.needsUpdate && !shadow.getFrustum().intersectsBox(box)) continue
    shadow.needsUpdate=true
    state.R.shadowMap.needsUpdate=true
  }
}

export { installMapShadows, alignMapShadows }
