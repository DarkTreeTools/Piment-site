import { T, V } from './math.js'
import { replaceShader } from '../shaders.js'
import { state } from '../state.js'
import { lightMode, mapLights, sun } from './context.js'

function installMapShadows() {
  const chunk = T.ShaderChunk.lights_fragment_begin
  const sample = chunk.split('\n').find(line => line.includes('getShadow( directionalShadowMap[ i ]'))
  if (!sample) throw Error('Ombres directionnelles incompatibles')
  const read = i =>
    'getShadow( directionalShadowMap[ ' +
    i +
    ' ], directionalLightShadows[ ' +
    i +
    ' ].shadowMapSize, 1.0, directionalLightShadows[ ' +
    i +
    ' ].shadowBias, directionalLightShadows[ ' +
    i +
    ' ].shadowRadius, vDirectionalShadowCoord[ ' +
    i +
    ' ] )'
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
     float nearFade=smoothstep(.39,.485,max(nearUV.x,nearUV.y));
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
  return true
}
// The sun supplies direction and color. Only the first cascade contributes light.

function alignMapShadows(focus, width) {
  if (lightMode) {
    const light = mapLights[0]
    light.color.copy(sun.color)
    light.intensity = sun.intensity
    light.position.copy(sun.position)
    return
  }
  const axis = sun.position.clone().normalize()
  const right = new V(axis.z, 0, -axis.x)
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0)
  right.normalize()
  const up = new V().crossVectors(axis, right)
  const refresh = state.R.shadowMap.needsUpdate
  // Match the classic shadow footprint across the entire map.
  const outer = 30
  const inner = Math.min(outer / 5, Math.max(0.7, 2 ** Math.ceil(Math.log2(width * 0.2))))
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
    shadow.normalBias = mapLights.length === 1 ? 0.014 : (span / shadow.mapSize.x) * 0.44
    light.position.copy(position)
    light.target.position.copy(center)
    light.target.updateMatrixWorld()
    shadow.needsUpdate = true
    state.R.shadowMap.needsUpdate = true
  })
}
// Index actual triangles in XZ, including the adaptive road and water.

export { installMapShadows, alignMapShadows }
