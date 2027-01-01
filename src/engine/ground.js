import { T } from './math.js'
import { sun } from './context.js'
import { replaceShader } from '../shaders.js'

function groundMaterial(interval = 0.18, base = 0) {
  const material = new T.MeshStandardMaterial({ vertexColors: true, side: T.DoubleSide })
  // Avec les nuages, les trois ombres et la LUT de Three, le sol utilise déjà 16 textures.
  material.userData.soilFinish = true
  material.onBeforeCompile = shader => {
    // Extra normal offset only for grazing light on terrain, evaluated per vertex.
    shader.uniforms.terrainSun = { value: sun.position }
    const terrainShadow = replaceShader(
      T.ShaderChunk.shadowmap_vertex,
      'shadowWorldNormal * directionalLightShadows[ i ].shadowNormalBias',
      'shadowWorldNormal * directionalLightShadows[ i ].shadowNormalBias * (1.0 + 2.2 * (1.0 - abs(dot(shadowWorldNormal, normalize(terrainSun)))))',
    )
    shader.vertexShader =
      'uniform vec3 terrainSun;\n' +
      replaceShader(shader.vertexShader, '#include <shadowmap_vertex>', terrainShadow)
    shader.uniforms.spacing = { value: interval }
    shader.uniforms.datum = { value: base }
    shader.vertexShader =
      'varying vec3 groundPos;\n' +
      replaceShader(
        shader.vertexShader,
        '#include <begin_vertex>',
        '#include <begin_vertex>\ngroundPos=position;',
      )
    shader.fragmentShader =
      `varying vec3 groundPos;
 uniform float spacing,datum;
 float hashSoil(vec2 p){vec3 a=fract(vec3(p.xyx)*.1031);a+=dot(a,a.yzx+33.33);return fract((a.x+a.y)*a.z);}
 float grit(vec2 p){
 vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
 return mix(mix(hashSoil(i),hashSoil(i+vec2(1.,0.)),f.x),mix(hashSoil(i+vec2(0.,1.)),hashSoil(i+1.),f.x),f.y)-.5;}
 ` +
      replaceShader(
        shader.fragmentShader,
        '#include <color_fragment>',
        `#include <color_fragment>
 vec2 uvSoil=groundPos.xz;
 float px=length(fwidth(uvSoil));
 float textureTone=grit(uvSoil*15.)*.17+grit(uvSoil*96.)*.26*(1.-smoothstep(.008,.035,px))+grit(uvSoil*420.)*.15*(1.-smoothstep(.001,.009,px));
 float yLine=groundPos.y/spacing+datum;
 float band=fwidth(yLine);
 float contour=(1.-smoothstep(0.,max(.0002,band*1.1),abs(fract(yLine+.5)-.5)))*smoothstep(.0001,.001,band)*(1.-smoothstep(.3,.8,band));
 diffuseColor.rgb*=1.+textureTone-.24*contour;
 `,
      )
    shader.fragmentShader = replaceShader(
      shader.fragmentShader,
      '#include <metalnessmap_fragment>',
      `#include <metalnessmap_fragment>
 roughnessFactor=clamp(roughnessFactor+.22*textureTone,.04,1.);`,
    )
  }
  return material
}

export { groundMaterial }
