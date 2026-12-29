import { applyHorizons } from './gtao.js'
import { replaceShader } from '../shaders.js'
import { state } from '../state.js'
import { V, T } from './math.js'

function clearAirGLSL() {
  return `
vec3 clearAir(vec3 d,vec3 solarDir,float boost){
 float h=max(0.,d.y),s=solarDir.y,mu=clamp(dot(d,solarDir),-1.,1.);
 float day=smoothstep(-.095,.16,s);
 float twilight=smoothstep(-.2,-.035,s)*(1.-smoothstep(.02,.35,s));
 // Approximate clear-sky single scattering, RGB optical thickness.
 vec3 beta=vec3(.052,.121,.286);
 vec3 ray=(1.-exp(-beta/sqrt(h*h+.012)))*(.93+.32*mu*mu);

 vec3 sky=mix(vec3(.003,.007,.023)+.022*pow(1.-h,4.),ray,day);
 sky+=vec3(1.,.29,.085)*twilight*exp(-h*5.)*(.13+.94*pow(max(mu,0.),6.));

 // +0.45 EV in daylight, retaining night exposure.
 sky*=mix(1.10957,1.36604,day);
 vec3 mapped=sky/(1.+.68*sky);
 // Clear daylight: pale horizon graduating to a deeper blue overhead.
 float noon=smoothstep(.04,.36,s);
 vec3 gradient=mix(vec3(.62,.758,.92),vec3(.115,.328,.59),smoothstep(0.,.42,h));
 return mix(mapped,gradient,.82*noon*boost);
}
`
}
// Shared single-channel grain. Mipmaps average the pattern towards neutral at distance.
let grain
function finishTexture() {
  if (grain) return grain
  let seed = 731
  const pixels = Uint8Array.from({ length: 128 * 128 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed >>> 24
  })
  grain = new T.DataTexture(pixels, 128, 128, T.RedFormat)
  grain.wrapS = grain.wrapT = T.RepeatWrapping
  grain.generateMipmaps = true
  grain.minFilter = T.LinearMipmapLinearFilter
  grain.magFilter = T.LinearFilter
  grain.needsUpdate = true
  return grain
}
function varyFinish(obj, mat) {
  if (!mat?.isMeshStandardMaterial || mat.userData.varied) return
  mat.userData.varied = true
  if (mat.roughness === 1) mat.roughness = /Tour|Atelier|Usine|Sommet/.test(obj.name) ? 0.72 : 0.85
  const compile = mat.onBeforeCompile,
    key = mat.customProgramCacheKey()
  mat.customProgramCacheKey = () => key + '-grain'
  mat.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer)
    shader.uniforms.finishGrain = { value: finishTexture() }
    shader.vertexShader =
      'varying vec2 finishUV;\n' +
      replaceShader(
        shader.vertexShader,
        '#include <begin_vertex>',
        `#include <begin_vertex>
 vec3 surfacePoint=position;
 #ifdef USE_INSTANCING
 surfacePoint=(instanceMatrix*vec4(position,1.)).xyz;
 #endif
 finishUV=surfacePoint.xz+surfacePoint.y*vec2(.71,-.49);`,
      )
    shader.fragmentShader =
      'varying vec2 finishUV;uniform sampler2D finishGrain;\n' +
      replaceShader(
        shader.fragmentShader,
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
 float patches=texture2D(finishGrain,finishUV*.14).r-.5;
 float grainDetail=texture2D(finishGrain,finishUV.yx*1.31).r-.5;
 roughnessFactor=clamp(roughnessFactor+.22*patches+.16*grainDetail,.04,1.);`,
      )
  }
}
function prepareMist(scene) {
  const opacity = (scene.userData.mistOpacity ??= { value: 1 })
  scene.traverse(obj => {
    for (let mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (scene === state.S && !obj.userData.water) varyFinish(obj, mat)
      if (!mat?.fog || mat.userData.mistReady) continue
      mat.userData.mistReady = true
      const compile = mat.onBeforeCompile,
        key = mat.customProgramCacheKey()
      mat.customProgramCacheKey = () => key + (scene === state.S ? '-mapAir' : '-mist')
      mat.onBeforeCompile = function (shader, renderer) {
        compile.call(this, shader, renderer)
        if (scene === state.S) {
          if (mat.isMeshStandardMaterial && !obj.userData.water) {
            applyHorizons(shader, !!shader.uniforms.contactMap)
            shader.fragmentShader = replaceShader(
              shader.fragmentShader,
              '#include <opaque_fragment>',
              '// Broad reflected skylight and a tighter sun highlight.\n vec3 shineView=normalize(vViewPosition);\n vec3 shineRay=reflect(-shineView,normal);\n float skyFacing=smoothstep(-.18,.72,dot(shineRay,viewMatrix[1].xyz));\n float rim=pow(1.-clamp(dot(normal,shineView),0.,1.),3.);\n float gloss=1.-roughnessFactor;\n float day=smoothstep(-.06,.3,airSun.y);\n vec3 skyTint=mix(vec3(.97,.76,.55),vec3(.48,.74,1.),skyFacing);\n float softLight=0.;\n #if NUM_DIR_LIGHTS > 0\n softLight=pow(max(0.,dot(shineRay,directionalLights[0].direction)),5.);\n #endif\n\n outgoingLight+=.22*day*gloss*(skyTint*(.038+.56*rim)*(.35+.65*skyFacing)+vec3(1.,.91,.72)*softLight*.26);\n#include <opaque_fragment>',
            )
          }
          shader.uniforms.airScale = opacity
          const airWeight = obj.userData.water ? '0.' : '1.'
          shader.uniforms.airSun = state.S.userData.airSun ??= { value: new V(0, 1, 0) }
          shader.vertexShader =
            'varying vec3 airRay;\n' +
            replaceShader(
              shader.vertexShader,
              '#include <fog_vertex>',
              '#include <fog_vertex>\n airRay=mvPosition.xyz;',
            )
          shader.fragmentShader =
            clearAirGLSL() +
            'uniform vec3 airSun; varying vec3 airRay; uniform float airScale;\n' +
            replaceShader(
              replaceShader(shader.fragmentShader, '#include <fog_fragment>', ''),
              '#include <colorspace_fragment>',
              `
 #ifdef USE_FOG
 // Integrate an exponential density profile from the surface to the eye.
 vec3 rayM=airRay*airScale;
 float heightM=max(0.0,-dot(rayM,viewMatrix[1].xyz));
 float h=max(0.001,heightM/650.0);
 float pathM=length(rayM)*(1.0-exp(-h))/h;
 float daylight=smoothstep(-.095,.16,airSun.y);
 float extinction=1.-.48*daylight*(1.-smoothstep(1500.,18000.,pathM));
 // En vue plongeante, la distance caméra ne doit pas voiler toute la maquette.
 float overhead=smoothstep(.08,.55,-dot(normalize(airRay),viewMatrix[1].xyz));
 float transmission=exp(-2.99573227*pathM*extinction*mix(.68,.16,overhead)/40000.0);
 float middle=smoothstep(350.,2200.,pathM)*(1.-smoothstep(8500.,16500.,pathM));
 float ridge=smoothstep(8500.,23000.,pathM);
 transmission+=(1.-transmission)*${airWeight}*(.15*middle+.085*ridge);
 // Transform the viewing ray back into the same frame as the sky.
 vec3 worldRay=normalize(airRay*mat3(viewMatrix));
 vec3 bankSky=clearAir(normalize(vec3(worldRay.x,max(0.,worldRay.y),worldRay.z)+vec3(0.,.00001,0.)),airSun,${airWeight});
 // Blend linear light before converting to display RGB.
 vec3 airTint=bankSky*mix(vec3(.81),vec3(.902,.9315,.955),daylight);
 float blueHaze=smoothstep(.04,.36,airSun.y)*${airWeight};
 airTint=mix(airTint,bankSky*vec3(.70,.845,.985),blueHaze);
 float golden=smoothstep(-.12,-.015,airSun.y)*(1.-smoothstep(.02,.42,airSun.y));
 vec3 dawnTint=mix(vec3(1.,.28,.09),vec3(.98,.45,.48),smoothstep(-.35,.35,airSun.x));
 // Lumière diffuse de l'horizon sur les surfaces qui regardent le ciel.
 float sunsetSide=smoothstep(-.45,.45,dot(worldRay.xz,airSun.xz));
 float dusk=golden*smoothstep(-.08,.025,airSun.y);
 #ifdef STANDARD
 float skyWeight=max(0.,dot(normal,viewMatrix[1].xyz));

 gl_FragColor.rgb+=diffuseColor.rgb*dawnTint*skyWeight*dusk*(.21+.43*sunsetSide);
 #endif
 airTint=mix(airTint,dawnTint,golden*(.32+.55*max(0.,dot(worldRay,airSun))));
 gl_FragColor.rgb=mix(airTint,gl_FragColor.rgb,transmission);
 #endif
 #include <colorspace_fragment>
 `,
            )
          return
        }
        shader.uniforms.mistStrength = opacity
        shader.fragmentShader =
          'uniform float mistStrength;\n' +
          replaceShader(
            shader.fragmentShader,
            '#include <fog_fragment>',
            replaceShader(
              T.ShaderChunk.fog_fragment,
              'fogColor, fogFactor',
              'fogColor, fogFactor * mistStrength',
            ),
          )
      }
    }
  })
}
function atmosphere(scene) {
  if (!scene.userData.mistOpacity) prepareMist(scene)
  const unit = scene === state.S ? state.detailSpec?.unit || 0.001 : 1
  if (scene === state.S) scene.userData.mistOpacity.value = 1 / unit
  else {
    const grazing =
      1 -
      T.MathUtils.smoothstep(Math.abs(state.C.getWorldDirection((atmosphere.dir ??= new V())).y), 0.12, 0.72)
    scene.userData.mistOpacity.value = 0.48 - 0.16 * grazing
  }
  const haze = state.S.userData.haze
  if (!haze) return
  const sunward = Math.max(0, -state.C.getWorldDirection(haze.view).dot(haze.away))
  const glow = haze.low * (0.36 + 0.64 * sunward * sunward)
  if (!scene.fog) scene.fog = new T.Fog(0xc5e4ee, 1, 10)
  scene.fog.color.copy(haze.sky).lerp(haze.gold, glow * 0.66)
  if (scene !== state.S) {
    scene.fog.near = Math.max(state.C.near, 120)
    scene.fog.far = scene.fog.near + 1980 * (1 - 0.23 * glow)
  }
}

export { atmosphere, prepareMist, varyFinish, clearAirGLSL }
