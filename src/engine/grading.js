import { T } from './math.js'
import { bindWaterDepth } from './gtao.js'

const { smoothstep } = T.MathUtils
const size = 33
const weights = new T.Vector4(0, 1, 0, 0)

// Stops, relative white balance and linear RGB gains. Keep the solar exposure
// separate so every look shares the same adaptation to the time of day.
const looks = {
  Dawn: {
    exposure: 0.09,
    temperature: 0.035,
    tint: 0.035,
    contrast: 1.04,
    saturation: 1.06,
    vibrance: 0.17,
    black: 0.0007,
    curve: 0.065,
    compression: 0.055,
    shadows: [1.08, 0.97, 1.24],
    midtones: [1.11, 0.99, 1.06],
    highlights: [1.08, 1.02, 0.94],
    greens: [0.99, 1.04, 0.99],
    yellows: [1.05, 0.99, 1.02],
    blues: [1.06, 0.99, 1.13],
  },
  Daylight: {
    exposure: 0.055,
    temperature: 0.006,
    tint: 0,
    contrast: 1.055,
    saturation: 1.095,
    vibrance: 0.22,
    black: 0.00025,
    curve: 0.055,
    compression: 0.045,
    shadows: [0.93, 1.01, 1.14],
    midtones: [1, 1.025, 0.99],
    highlights: [1.015, 1.01, 0.995],
    greens: [0.92, 1.075, 0.99],
    yellows: [1.045, 1.01, 0.92],
    blues: [0.88, 1.035, 1.13],
  },
  GoldenHour: {
    exposure: 0.045,
    temperature: 0.043,
    tint: 0.014,
    contrast: 1.06,
    saturation: 1.07,
    vibrance: 0.18,
    black: 0.0005,
    curve: 0.07,
    compression: 0.065,
    shadows: [1.04, 0.94, 1.29],
    midtones: [1.12, 0.99, 0.93],
    highlights: [1.085, 1.035, 0.94],
    greens: [1.035, 1.02, 0.92],
    yellows: [1.07, 0.985, 0.92],
    blues: [1.08, 0.97, 1.1],
  },
  BlueHour: {
    exposure: 0.46,
    temperature: -0.07,
    tint: 0.018,
    contrast: 1.025,
    saturation: 1.08,
    vibrance: 0.18,
    black: 0.0038,
    curve: 0.045,
    compression: 0.04,
    shadows: [1.03, 1.13, 1.49],
    midtones: [0.91, 1.045, 1.17],
    highlights: [1.08, 0.99, 1.1],
    greens: [0.92, 1.02, 1.1],
    yellows: [1.08, 1, 0.97],
    blues: [0.94, 1.07, 1.13],
  },
}

export function updateGrading({ alt, east }) {
  const day = smoothstep(alt, 5, 26)
  const twilight = smoothstep(alt, -6, 2)
  const dawn = smoothstep(east, -0.3, 0.3)
  const low = twilight * (1 - day)
  weights.set(low * dawn, day, low * (1 - dawn), (1 - twilight) * (1 - day) * smoothstep(alt, -16, -7))
}

// Logarithmic coordinates reserve extra resolution for foliage and shadows.
// Store corrections rather than absolute colours so identity is exact.
function buildLut(name, p) {
  const values = new Uint16Array(size ** 3 * 4)
  const axis = Array.from({ length: size }, (_, i) => (2 ** ((10 * i) / (size - 1)) - 1) / 64)
  const balance = [2 ** (p.temperature + p.tint * 0.5), 2 ** -p.tint, 2 ** (-p.temperature + p.tint * 0.5)]
  let index = 0
  for (const b of axis)
    for (const g of axis)
      for (const r of axis) {
        const y = 0.2126 * r + 0.7152 * g + 0.0722 * b
        const peak = Math.max(r, g, b),
          floor = Math.min(r, g, b)
        const chroma = (peak - floor) / (peak + 0.0001)
        const saturation = p.saturation + p.vibrance * (1 - chroma) ** 2
        const green = smoothstep((g - Math.max(r, b)) / (peak + 0.001), 0, 0.4)
        const yellow = smoothstep((Math.min(r, g) - b) / (peak + 0.001), 0, 0.5) * (1 - green)
        const blue = smoothstep((b - Math.max(r, g)) / (peak + 0.001), 0, 0.38)
        const shadow = 1 - smoothstep(y, 0.025, 0.25)
        const light = smoothstep(y, 0.35, 1.6)
        const mid = 1 - shadow - light
        const gain =
          (2 ** p.exposure * Math.pow((y + 0.014) / 0.194, p.contrast - 1) * (1 + p.curve * mid)) /
          (1 + p.compression * Math.max(0, y - 1))
        const rgb = [r, g, b]
        for (let c = 0; c < 3; c++) {
          const split = shadow * p.shadows[c] + mid * p.midtones[c] + light * p.highlights[c]
          const selective =
            1 + green * (p.greens[c] - 1) + yellow * (p.yellows[c] - 1) + blue * (p.blues[c] - 1)
          const graded =
            Math.max(0, y + (rgb[c] - y) * saturation) * gain * balance[c] * split * selective +
            p.black * shadow
          values[index++] = T.DataUtils.toHalfFloat(Math.log2((1 + 64 * graded) / (1 + 64 * rgb[c])))
        }
        values[index++] = 0
      }
  const texture = new T.Data3DTexture(values, size, size, size)
  texture.name = name
  texture.type = T.HalfFloatType
  texture.minFilter = texture.magFilter = T.LinearFilter
  texture.needsUpdate = true
  return texture
}

export function createGrading() {
  const uniforms = { image: { value: null }, weights: { value: weights } }
  bindWaterDepth(uniforms)
  for (const [name, profile] of Object.entries(looks)) uniforms[name] = { value: buildLut(name, profile) }
  const material = new T.ShaderMaterial({
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    vertexShader: 'varying vec2 coord; void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `
 varying vec2 coord;
 uniform sampler2D image;
 uniform highp sampler3D Dawn,Daylight,GoldenHour,BlueHour;
 uniform vec4 weights;
 uniform highp sampler2D shoreDepth;
 uniform mat4 shoreProjectionInv;
 uniform float shoreDepthReady;
 uniform vec3 shoreUp;
 float shoreZ(vec2 uv){
   float z=textureLod(shoreDepth,uv,0.).r*2.-1.;
   return -1./(shoreProjectionInv[2][3]*z+shoreProjectionInv[3][3]);
 }
 // Use the wave's elevation component to bend the ray in the vertical plane.
 vec3 reflectShore(vec3 water,float coverage,float bend){
   vec2 focal=.5/vec2(shoreProjectionInv[0][0],shoreProjectionInv[1][1]);
   vec3 origin=vec3((.5-coord)/focal,1.)*shoreZ(coord);
   vec3 incident=normalize(origin);
   float rise=-dot(incident,shoreUp);
   if(rise<=.001) return water;
   float lifted=rise+clamp(bend,-.32*rise,.32*rise);
   // Project the reflected ray once. Equal UV steps correspond to equal
   // changes in inverse depth, even at grazing angles.
   vec2 slope=2.*lifted*(focal*shoreUp.xy+(coord-.5)*shoreUp.z);
   float span=length(slope);
   if(span<.0001) return water;
   vec2 direction=slope/span;
   float depthSlope=(incident.z+2.*lifted*shoreUp.z)/span;
   // Keep the full sample budget between the water pixel and the horizon.
   float rangeScale=1./max(1.,-.30*depthSlope);
   float previous=0.;
   for(int i=0;i<14;i++){
     float n=float(i+1);
     // Concentrate the first samples near small shoreline features.
     float travel=n*(.00035+.00145*n)*rangeScale;
     float divisor=1.+travel*depthSlope;
     if(divisor<=.001) break;
     vec2 uv=coord+direction*travel;
     if(any(greaterThanEqual(abs(uv-.5),vec2(.5)))) break;
     float z=shoreZ(uv);
     if(z*divisor>origin.z && textureLod(image,uv,0.).a>.95){
       // Refine the shoreline without adding taps on open water.
       float lo=previous,hi=travel;
       for(int j=0;j<5;j++){
         float mid=.5*(lo+hi);
         vec2 st=coord+direction*mid;
         float sampleZ=shoreZ(st);
         if(sampleZ*(1.+mid*depthSlope)>origin.z){hi=mid;uv=st;z=sampleZ;}
         else lo=mid;
       }
       // Fade depth discontinuities instead of rejecting whole step intervals.
       float gap=(z*(1.+hi*depthSlope)-origin.z)/(-origin.z);
       // Base confidence on the refined hit, not the coarse step boundary.
       vec2 edge=min(uv,1.-uv);
       float tolerance=.012+abs(depthSlope)*(.0015+hi*.004);
       float reach=hi/rangeScale;
       float fade=(1.-smoothstep(tolerance,3.*tolerance,gap))*smoothstep(0.,.025,min(edge.x,edge.y))
         *(1.-smoothstep(.11,.288,reach))*smoothstep(.0006,.003,hi);
       if(fade<=0.) break;
       vec4 land=textureLod(image,uv,0.);
       if(land.a<.95) break;
       // Tilt the existing three taps with the projected wave slope.
       float spread=clamp(hi*12.,0.,1.);
       vec2 tap=vec2(.62+.58*spread, bend*(12.+10.*spread))/vec2(textureSize(shoreDepth,0));
       vec4 leftTap=textureLod(image,uv-tap,0.);
       vec4 rightTap=textureLod(image,uv+tap,0.);
       vec3 softened=land.rgb;
       if(leftTap.a>.95) softened+=.22*(leftTap.rgb-land.rgb);
       if(rightTap.a>.95) softened+=.22*(rightTap.rgb-land.rgb);
       // Let the water body show through reflected trees as the view steepens.
       float grazing=1.-clamp(rise,0.,1.);
       float mirror=.08+.84*grazing*grazing;
       float luma=dot(softened,vec3(.2126,.7152,.0722));
       vec3 tint=max(vec3(0.),softened*1.1-.1*luma)*vec3(.588,.612,.612);
       return mix(water,tint,coverage*fade*mirror);
     }
     previous=travel;
   }
   return water;
 }
 void main(){
  vec4 source=texture2D(image,coord);
  if(source.a<0.){
    // Mixed MSAA edges retain coverage but use a flat normal.
    if(shoreDepthReady>0.){
      bool fullWater=source.a<-3.5;
      float coverage=fullWater?1.:clamp((1.-source.a)*.2,0.,1.);
      float bend=fullWater?(source.a+4.)/8.:0.;
      source.rgb=reflectShore(source.rgb,coverage,bend);
    }
    source.a=1.;
  }
  vec3 encoded=log2(1.+64.*max(source.rgb,vec3(0.)));
  vec3 uvw=(min(encoded*.1,vec3(1.))*${size - 1}.+.5)/${size}.;
  vec3 delta=vec3(0.);
  if(weights.x>0.) delta+=weights.x*texture(Dawn,uvw).rgb;
  if(weights.y>0.) delta+=weights.y*texture(Daylight,uvw).rgb;
  if(weights.z>0.) delta+=weights.z*texture(GoldenHour,uvw).rgb;
  if(weights.w>0.) delta+=weights.w*texture(BlueHour,uvw).rgb;
  gl_FragColor=vec4(max(vec3(0.),(exp2(encoded+delta)-1.)/64.),source.a);
 }`,
  })
  const quad = new T.Mesh(new T.PlaneGeometry(2, 2), material)
  quad.frustumCulled = false
  const camera = new T.Camera()
  return {
    render(renderer, output, input) {
      uniforms.image.value = input.texture
      renderer.setRenderTarget(output)
      renderer.render(quad, camera)
    },
    dispose() {
      for (const name of Object.keys(looks)) uniforms[name].value.dispose()
      quad.geometry.dispose()
      material.dispose()
    },
  }
}
