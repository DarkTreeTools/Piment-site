import { T } from './math.js'
import { world } from '../config.js'

// Relief périodique précalculé. RG contient la normale horizontale, B la hauteur,
// A le dégagement local. Les mipmaps effacent les détails à l'horizon.
export function seaTexture() {
  const n = 512,
    height = new Float32Array(n * n)
  let seed = 803
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  const { lerp, smoothstep } = T.MathUtils
  for (let cells = 8, gain = 0.54; cells <= 256; cells *= 2, gain *= 0.53) {
    const values = Float32Array.from({ length: cells * cells }, random)
    for (let i = 0; i < height.length; i++) {
      const u = ((i % n) * cells) / n,
        v = (Math.floor(i / n) * cells) / n
      const x = Math.floor(u),
        y = Math.floor(v) * cells
      const right = (x + 1) % cells,
        below = (y + cells) % values.length
      const f = smoothstep(u - x, 0, 1)
      const a = lerp(values[y + x], values[y + right], f)
      const b = lerp(values[below + x], values[below + right], f)
      height[i] += gain * (lerp(a, b, smoothstep(v % 1, 0, 1)) - 0.5)
    }
  }
  const pixels = new Uint8ClampedArray(n * n * 4)
  for (let i = 0; i < height.length; i++) {
    const x = i % n,
      row = i - x
    const dx = height[row + ((x + n - 3) % n)] - height[row + ((x + 3) % n)]
    const dz = height[(i + n * n - 3 * n) % (n * n)] - height[(i + 3 * n) % (n * n)]
    const scale = 127 / Math.sqrt(0.0072 + dx * dx + dz * dz)
    const around =
      (height[row + ((x + n - 9) % n)] +
        height[row + ((x + 9) % n)] +
        height[(i + 9 * n) % (n * n)] +
        height[(i + n * n - 9 * n) % (n * n)]) *
      0.25
    pixels[4 * i] = 128 + dx * scale
    pixels[4 * i + 1] = 128 + dz * scale
    pixels[4 * i + 2] = 128 + height[i] * 330
    pixels[4 * i + 3] = 255 - Math.max(0, around - height[i]) * 950
  }
  const tex = new T.DataTexture(new Uint8Array(pixels.buffer), n, n)
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.generateMipmaps = true
  tex.minFilter = T.LinearMipmapLinearFilter
  tex.magFilter = T.LinearFilter
  tex.needsUpdate = true
  return tex
}

export const seaGLSL = `
uniform sampler2D seaMap,bankField;
uniform vec2 seaDrift;
vec3 cloudSea(vec3 background, vec3 d, vec3 sun){
  float down=max(.012,-d.y);
  float distanceToSea=max(.001,cameraPosition.y)/down;
  vec2 point=cameraPosition.xz+d.xz*distanceToSea;
  vec2 uv=point/${(2.4 * world.span).toFixed(3)}+.5;
  vec2 packedDist=textureLod(bankField,uv,0.).rg;
  float radius=dot(packedDist,vec2(256.,1.)/257.)+2.4*length(uv-clamp(uv,0.,1.));
  float blend=smoothstep(.60,.73,radius)*smoothstep(.012,.19,-d.y);
  vec2 st=(point-seaDrift)/34.;
  vec4 broad=texture2D(seaMap,st);
  vec2 detailUV=mat2(1.73,2.31,-2.31,1.73)*st+d.xz*(broad.b-.5)*.045;
  vec4 detail=texture2D(seaMap,detailUV);
  vec4 relief=mix(broad,detail,.32);
  vec2 slope=relief.rg*2.-1.;
  float facing=dot(slope,sun.xz);
  float daylight=smoothstep(-.075,.14,sun.y);
  float light=.04+.54*relief.b+.26*(relief.a-1.)+daylight*(.14+.52*facing+.14*sun.y);
  vec3 tint=bankColor(d,sun);
  vec3 sea=tint*vec3(.34,.40,.51)+max(.04,light)*cloudSunTint*(tint+.47*tint.b);
  return mix(background,sea,cloudAmount*blend);
}

// Le trajet dans la brume s'allonge à mesure que le regard approche de l'horizontale.
// Garder intactes les vues plongeantes et les volumes proches.
vec3 seaHorizon(vec3 color,vec3 d,vec3 sun,vec3 sunLight,float disc,float above){
  float grazing=1.-smoothstep(.0,.36,abs(d.y));
  if(grazing<=0.)return color;
  float day=smoothstep(-.12,.16,sun.y);
  float dusk=smoothstep(-.17,-.01,sun.y)*(1.-smoothstep(.02,.38,sun.y));
  float alignment=max(0.,dot(d.xz,sun.xz));
  float facing=alignment*alignment;
  facing*=facing;
  float air=1./(1.+92.*d.y*d.y);
  vec3 veil=mix(vec3(.013,.023,.052),vec3(.69,.97,1.46),day);
  veil=mix(veil,mix(vec3(.58,.43,.62),vec3(1.62,.68,.31),facing),.82*dusk);
  vec3 result=mix(color,veil,air*.81);
  // Reflet diffus sur le dessus des nuages et lumière directe au ras du ciel.
  float glint=facing*facing/(1.+35.*(1.-alignment));
  vec3 glow=mix(vec3(1.,.92,.76),vec3(1.,.48,.18),dusk);
  result+=glow*(.18*facing+1.1*glint)*smoothstep(-.09,.015,sun.y)*air;
  result+=above*disc*(1.-smoothstep(.01,.21,d.y))*sunLight*vec3(1.6,1.15,.63);
  return mix(color,result,grazing*cloudAmount);
}
`
