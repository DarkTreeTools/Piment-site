import { applyHorizons } from './gtao.js'
import { bankGLSL, bankRange, bankField } from './bank.js'
import { world } from '../config.js'
import { cloudGLSL, cloudUniforms } from './clouds.js'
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
 vec3 gradient=mix(vec3(.68,1.04,1.89),vec3(.05,.22,.88),smoothstep(0.,.28,h));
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
  if (mat.userData.soilFinish) return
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
          if (mat.isMeshStandardMaterial) {
            shader.fragmentShader = replaceShader(
              shader.fragmentShader,
              '#include <lights_fragment_end>',
              `#include <lights_fragment_end>
 if(cloudAmount*max(shadowPlane.w,highShadow)>0.){
   vec3 surfaceWorld=cameraPosition+airRay*mat3(viewMatrix);
   vec2 shadowUV=surfaceWorld.xz*shadowPlane.x+.5;
   vec3 shade=textureLod(cloudImage,vec2(0.,shadowAtlas.y)+shadowAtlas.zw*shadowUV,0.).rgb;
   float elevationFade=1.-smoothstep(.15,.85,(surfaceWorld.y-shade.g*shadowPlane.y)/shadowPlane.z);
   float sunThrough=1.-cloudAmount*shadowPlane.w*shade.r*elevationFade;
   sunThrough*=1.-cloudAmount*highShadow*shade.b;
   #ifdef WATER_CLOUD_LIGHT
   waterSunlight=sunThrough;
   #ifdef USE_COLOR
   // Undo the solar projection of the high cloud layer at the reflected ray.
   if(highShadow>0.){
     vec3 ray=reflect(-waterView,waveUp)*mat3(viewMatrix);
     float height=max(0.,shadowPlane.y+3.5-surfaceWorld.y);
     vec2 offset=ray.xz/max(.15,ray.y)-waterSun.xz*inversesqrt(waterSun.y*waterSun.y+.06);
     vec2 uv=shadowUV+offset*(height*shadowPlane.x);
     vec2 rim=abs(uv-.5);
     float fade=1.-smoothstep(.43,.495,max(rim.x,rim.y));
     vec2 tile=vec2(0.,shadowAtlas.y)+shadowAtlas.zw*clamp(uv,.005,.995);
     waterCloud=textureLod(cloudImage,tile,0.).b*fade*cloudAmount*smoothstep(.02,.17,ray.y);
   }
   #endif
   #endif
   reflectedLight.directDiffuse*=sunThrough;
   reflectedLight.directSpecular*=sunThrough;
 }`,
            )
          }
          if (mat.isMeshStandardMaterial && !obj.userData.water) {
            applyHorizons(shader, !!shader.uniforms.contactMap)
            shader.fragmentShader = replaceShader(
              shader.fragmentShader,
              '#include <opaque_fragment>',
              '// Broad reflected skylight and a tighter sun highlight.\n vec3 shineView=normalize(vViewPosition);\n vec3 shineRay=reflect(-shineView,normal);\n float skyFacing=smoothstep(-.18,.72,dot(shineRay,viewMatrix[1].xyz));\n float rim=pow(1.-clamp(dot(normal,shineView),0.,1.),3.);\n float gloss=1.-roughnessFactor;\n float day=smoothstep(-.06,.3,airSun.y);\n vec3 skyTint=mix(vec3(.97,.76,.55),vec3(.48,.74,1.),skyFacing);\n float softLight=0.;\n #if NUM_DIR_LIGHTS > 0\n softLight=pow(max(0.,dot(shineRay,directionalLights[0].direction)),5.);\n #endif\n\n outgoingLight+=.22*day*gloss*(skyTint*(.038+.56*rim)*(.35+.65*skyFacing)+vec3(1.,.91,.72)*softLight*.26);\n#include <opaque_fragment>',
            )
          }
          shader.uniforms.airScale = opacity
          Object.assign(shader.uniforms, cloudUniforms, { bankRange, bankField })
          shader.uniforms.altitudeScale = state.S.userData.altitudeScale ??= { value: 1 }
          shader.uniforms.clearDepth = state.S.userData.clearDepth ??= { value: 0 }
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
            cloudGLSL +
            bankGLSL +
            'uniform sampler2D bankField; uniform vec4 shadowPlane; uniform float highShadow;\n' +
            'uniform vec3 airSun; varying vec3 airRay; uniform float airScale, clearDepth, altitudeScale;\n' +
            replaceShader(
              replaceShader(shader.fragmentShader, '#include <fog_fragment>', ''),
              '#include <colorspace_fragment>',
              `
 #ifdef USE_FOG
 // Exclude the orbit camera's setback. Use axial depth so the clear
 // foreground extends across the frame at the same distance.
 vec3 worldRay=normalize(airRay*mat3(viewMatrix));
 float distanceM=max(0.,-airRay.z*airScale-clearDepth);
 float grazing=1.-smoothstep(.09,.56,abs(worldRay.y));
 // Local elevation above the base of the terrain, independent of relief exaggeration.
 float elevation=max(0.,(cameraPosition.y+dot(airRay,viewMatrix[1].xyz))*altitudeScale);
 float lowAir=exp(-elevation/1450.);
 float sunFacing=max(0.,dot(worldRay,airSun));
 float daylight=smoothstep(.015,.34,airSun.y);
 float forwardGlow=pow(sunFacing,8.)*smoothstep(-.05,.12,airSun.y);
 float opticalDepth=distanceM/22800.*smoothstep(0.,4440.,distanceM);
 opticalDepth*=grazing*(.55+.5*lowAir+.16*forwardGlow);
 // Cooler shadows behind the first ridge, then a soft transition into the sky.
 vec3 transmission=exp(-opticalDepth*mix(vec3(1.),vec3(.82,1.,1.36),daylight));
 vec3 bankSky=clearAir(normalize(vec3(worldRay.x,max(.0001,worldRay.y),worldRay.z)),airSun,1.);
 vec3 blue=mix(vec3(.17,.43,1.18),bankSky,smoothstep(.28,2.25,opticalDepth));
 vec3 airTint=mix(bankSky,blue,daylight);
 airTint=mix(airTint,vec3(1.08,.92,.77),.23*forwardGlow);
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
 // Preserve bright slopes and snow in linear HDR without lifting the foreground.
 vec3 hazed=mix(airTint,gl_FragColor.rgb,transmission);
 float lostLight=dot(gl_FragColor.rgb-hazed,vec3(.2126,.7152,.0722));
 gl_FragColor.rgb=hazed+vec3(max(0.,lostLight));
 if(bankRange.y>0.){
   vec2 bankUV=(cameraPosition+airRay*mat3(viewMatrix)).xz/${(world.span * 2.4).toFixed(4)}+.5;
   vec3 field=texture2D(bankField,bankUV).rgb;
   float radius=dot(field.rg,vec2(256.,1.)/257.);
   float t=clamp((radius-bankRange.x)/bankRange.y,0.,1.);
   float billow=field.b*2.-1.;
   float valley=.11-.23*smoothstep(15.,420.,elevation);
   float edge=t+4.*t*(1.-t)*(.38*billow+valley);
   float cover=mix(smoothstep(.02,.96,edge),1.,smoothstep(.83,.97,t));
   vec3 cloud=bankColor(worldRay,airSun);
   cloud*=1.+(.21+.28*billow)*(1.-smoothstep(.68,.97,t));
   gl_FragColor.rgb=mix(gl_FragColor.rgb,cloud,cover);
   // Préserver la zone rouge même si un banc traverse la ligne de visée.
   if(t>0.) gl_FragColor.rgb=mix(gl_FragColor.rgb,
     overcast(gl_FragColor.rgb,bankColor(worldRay,airSun),length(airRay)),smoothstep(0.,.32,t));
 }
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
function atmosphere(scene, focus) {
  if (!scene.userData.mistOpacity) prepareMist(scene)
  const unit = scene === state.S ? state.detailSpec?.unit || 0.001 : 1
  if (scene === state.S) {
    scene.userData.mistOpacity.value = 1 / unit
    const elevationScale = (scene.userData.altitudeScale ??= { value: 1 })
    elevationScale.value = 1 / (unit * (state.detailSpec?.land ? state.reliefChoice : 1))
    const depth = (scene.userData.clearDepth ??= { value: 0 })
    depth.value = Math.max(850, focus ? (0.84 * state.C.position.distanceTo(focus)) / unit : 0)
  } else {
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
