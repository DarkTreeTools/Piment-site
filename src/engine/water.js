import { T, V } from './math.js'
import { state } from '../state.js'
import { waveTime, waterWind } from './context.js'
import { replaceShader } from '../shaders.js'
import { gradedRenderers } from './hdr.js'
import { riverDye } from './river-dye.js'

function channelPotential(nx, nz, types, dir, field, speed, rates, reaches) {
  const start = performance.now(),
    N = types.length,
    seen = new Uint8Array(N),
    phi = new Float32Array(N),
    links = new Int32Array(4 * N),
    degree = new Uint8Array(N)
  let solved = 0
  for (let root = 0; root < N; root++) {
    if (types[root] !== 2 || seen[root]) continue
    const cells = [root]
    seen[root] = 1
    let x = 0,
      y = 0,
      xx = 0,
      yy = 0,
      xy = 0,
      edges = 0
    for (let n = 0; n < cells.length; n++) {
      const i = cells[n],
        a = i % nx,
        b = Math.floor(i / nx)
      x += a
      y += b
      xx += a * a
      yy += b * b
      xy += a * b
      for (let q of [i - 1, i + 1, i - nx, i + nx]) {
        if (types[q] !== 2 || Math.abs((q % nx) - a) > 1) continue
        links[4 * i + degree[i]++] = q
        if (!seen[q]) {
          cells.push(q)
          seen[q] = 1
        }
      }
      edges += 4 - degree[i]
    }
    const count = cells.length
    if (count < 160 || count < edges * 1.45) {
      for (let i of cells) seen[i] = 2
      continue
    }
    x /= count
    y /= count
    const theta = 0.5 * Math.atan2(2 * (xy / count - x * y), xx / count - x * x - yy / count + y * y)
    let u = Math.cos(theta),
      v = Math.sin(theta),
      best = 0,
      sign = 1,
      rate = 1
    let guided = false
    for (const r of reaches) {
      let hit = false
      for (const [, , c, d] of r.segments) {
        const X = Math.floor((c * nx) / 1024),
          Y = Math.floor((d * nz) / 1024)
        if (X >= 0 && Y >= 0 && X < nx && Y < nz && seen[Y * nx + X] === 1) {
          hit = true
          break
        }
      }
      if (!hit) continue
      if (r.verified && r.q > 0) guided = true
      let f = r.segments[0],
        l = r.segments.at(-1)
      let dx = (l[2] - f[0]) * nx,
        dy = (l[3] - f[1]) * nz
      const dot = (r.sign * (dx * u + dy * v)) / Math.max(0.001, Math.hypot(dx, dy))
      let weight = r.q * Math.abs(dot)
      if (weight > best) {
        best = weight
        sign = Math.sign(dot)
        rate = r.speed
      }
    }
    for (let i of cells) seen[i] = 2
    // A connected basin can contain tributaries perpendicular to its trunk.
    // Keep the locally propagated headings when the network is directed.
    // Remove the component into a bank and smooth along wet links only.
    if (guided && cells.some(i => dir[2*i] || dir[2*i+1])) {
      for (let pass=0;pass<8;pass++) {
        for (let n=0;n<count;n++) {
          const i=cells[pass%2?n:count-1-n]
          let a=field[2*i]*2,b=field[2*i+1]*2,ax=0,ay=0
          for (let j=0;j<degree[i];j++) {
            const q=links[4*i+j]
            a+=field[2*q]
            b+=field[2*q+1]
            if (Math.abs(q-i)===1) ax+=q-i
            else ay+=(q-i)/nx
          }
          const normal=.65*(a*ax+b*ay)/Math.max(1,ax*ax+ay*ay)
          a-=ax*normal
          b-=ay*normal
          const length=Math.hypot(a,b)||1
          field[2*i]=a/length
          field[2*i+1]=b/length
        }
      }
      solved+=count
      continue
    }
    if (!best) continue
    u *= sign
    v *= sign
    let lo = Infinity,
      hi = -Infinity
    for (let i of cells) {
      let t = ((i % nx) - x) * u + (Math.floor(i / nx) - y) * v
      phi[i] = t
      lo = Math.min(lo, t)
      hi = Math.max(hi, t)
    }
    const free = cells.filter(i => phi[i] > lo + 0.5 && phi[i] < hi - 0.5)
    for (let pass = 0; pass < 28; pass++) {
      for (let n = 0; n < free.length; n++) {
        const i = free[pass % 2 ? n : free.length - 1 - n],
          k = 4 * i,
          m = degree[i]
        let sum = 0
        for (let j = 0; j < m; j++) sum += phi[links[k + j]]
        phi[i] += 1.58 * (sum / m - phi[i])
      }
    }
    for (let i of cells) {
      let a = 0,
        b = 0
      for (let j = 0; j < degree[i]; j++) {
        let q = links[4 * i + j],
          delta = phi[q] - phi[i]
        if (Math.abs(q - i) === 1) a += (q - i) * delta
        else b += ((q - i) / nx) * delta
      }
      let len = Math.hypot(a, b)
      if (len < 0.025) continue
      // Preserve measured flow in narrow tributaries up to the confluence.
      let wet = 0
      for (let dz = -3; dz <= 3; dz++)
        for (let dx = -3; dx <= 3; dx++)
          if ((i % nx) + dx >= 0 && (i % nx) + dx < nx && types[i + dz * nx + dx] === 2) wet++
      let influence =
        rates[i] !== 1 && rates[i] < rate - 0.025 ? Math.max(0, Math.min(1, (wet - 21) / 16)) : 1
      let A = (a / len) * influence + dir[i * 2] * (1 - influence),
        B = (b / len) * influence + dir[i * 2 + 1] * (1 - influence)
      let norm = Math.hypot(A, B) || 1
      field[i * 2] = A / norm
      field[i * 2 + 1] = B / norm
      speed[i] = rate * influence + rates[i] * (1 - influence)
      solved++
    }
  }
  return { solved, ms: performance.now() - start }
}

function riverInk(nx, nz, types, dir, rates, reaches = [], cover = []) {
  if (!types.includes(2)) return null
  const N = nx * nz,
    field = new Float32Array(N * 2),
    known = new Uint8Array(N)
  const speedMap = new Float32Array(N).fill(1)
  const cell = (x, y) => (x < 0 || y < 0 || x >= nx || y >= nz ? -1 : Math.floor(x) + nx * Math.floor(y))
  for (let i = 0; i < N; i++) {
    if (types[i] !== 2) continue
    let x = i % nx,
      y = Math.floor(i / nx),
      u = 0,
      v = 0,
      xx = 0,
      xy = 0,
      yy = 0,
      rateSum = 0,
      mass = 0
    for (let b = -6; b <= 6; b++)
      for (let a = -6; a <= 6; a++) {
        let k = cell(x + a, y + b)
        if (types[k] !== 2) continue
        let w = Math.exp(-(a * a + b * b) / 15)
        if (rates && (dir[k * 2] || dir[k * 2 + 1])) {
          mass += w
          rateSum += rates[k] * w
        }
        u += dir[k * 2] * w
        v += dir[k * 2 + 1] * w
        xx += a * a * w
        xy += a * b * w
        yy += b * b * w
      }
    let len = Math.hypot(u, v)
    if (len > 0.08) {
      if (mass) speedMap[i] = rateSum / mass
      known[i] = 1
      u /= len
      v /= len
    } else {
      let theta = 0.5 * Math.atan2(2 * xy, xx - yy)
      u = Math.cos(theta)
      v = Math.sin(theta)
    }
    field[2 * i] = u
    field[2 * i + 1] = v
  }
  // Extend measured channel headings to adjacent river pixels before smoothing.
  let queue = []
  for (let i = 0; i < N; i++) if (known[i]) queue.push(i)
  for (let n = 0; n < queue.length; n++) {
    let i = queue[n]
    for (let j of [i - 1, i + 1, i - nx, i + nx]) {
      if (types[j] !== 2 || known[j] || Math.abs((j % nx) - (i % nx)) > 1) continue
      known[j] = 1
      speedMap[j] = speedMap[i]
      queue.push(j)
      field[j * 2] = field[i * 2]
      field[j * 2 + 1] = field[i * 2 + 1]
    }
  }
  for (let pass = 0; pass < 4; pass++) {
    let old = field.slice()
    for (let i of queue) {
      if (!known[i]) continue
      let x = i % nx,
        y = Math.floor(i / nx),
        u = 0,
        v = 0
      for (let j = -5; j <= 5; j++)
        for (let k = -5; k <= 5; k++) {
          let q = cell(x + k, y + j)
          if (!known[q]) continue
          u += old[2 * q]
          v += old[2 * q + 1]
        }
      let length = Math.hypot(u, v) || 1
      field[2 * i] = u / length
      field[2 * i + 1] = v / length
    }
  }
  const diagnostics = channelPotential(nx, nz, types, dir, field, speedMap, rates, reaches)
  const ids = []
  for (let i = 0; i < N; i++) if (types[i] === 2) ids.push(i)
  // Art direction only: estimate a continuous river palette from the banks.
  // A broad channel has less bank influence and keeps its deep blue centre.
  const hue = new Float32Array(N), load = new Float32Array(N)
  for (const i of ids) {
    const x = i % nx, y = Math.floor(i / nx)
    let tint = 0, dye = 0, mass = 5
    for (let b = -3; b <= 3; b++)
      for (let a = -3; a <= 3; a++) {
        const kind = cover[cell(x + a, y + b)]
        if (!kind || kind === 1) continue
        const weight = 1 / (1 + .25 * (a * a + b * b))
        mass += weight
        if (kind === 2 || kind === 5) tint -= weight
        if (kind === 7 || kind === 8 || kind === 10) tint += weight
        if (kind === 4 || kind === 9) dye += weight
        else if (kind === 3 || kind === 6) dye += .28 * weight
      }
    hue[i] = tint / mass
    load[i] = .32 * dye / mass
    // Fit the local channel axis to nearby water, retaining downstream sign.
    let xx=0,xy=0,yy=0
    for(let b=-3;b<=3;b++) for(let a=-3;a<=3;a++){
      if(types[cell(x+a,y+b)]!==2) continue
      const w=1/(1+a*a+b*b)
      xx+=a*a*w
      xy+=a*b*w
      yy+=b*b*w
    }
    const strength=Math.hypot(xx-yy,2*xy)/(xx+yy||1)
    if(strength>.2){
      const angle=.5*Math.atan2(2*xy,xx-yy)
      const u=Math.cos(angle),v=Math.sin(angle)
      const sign=field[2*i]*u+field[2*i+1]*v<0?-1:1
      const t=Math.min(.92,1.6*(strength-.2))
      const a=field[2*i]*(1-t)+u*sign*t,b=field[2*i+1]*(1-t)+v*sign*t
      const length=Math.hypot(a,b)||1
      field[2*i]=a/length
      field[2*i+1]=b/length
    }
  }
  // RG velocity, B forest-to-mineral tint, A suspended pigment concentration.
  const pixels = new Uint8Array(N * 4)
  for (let i = 0; i < N; i++) {
    let x = i % nx,
      y = Math.floor(i / nx),
      u = 0,
      v = 0,
      tint = 0,
      dye = 0,
      total = 0
    for (let b = -2; b <= 2; b++)
      for (let a = -2; a <= 2; a++) {
        let q = cell(x + a, y + b)
        if (types[q] !== 2) continue
        let w = (3 - Math.abs(a)) * (3 - Math.abs(b))
        u += field[2 * q] * w * speedMap[q]
        v += field[2 * q + 1] * w * speedMap[q]
        tint += hue[q] * w
        dye += load[q] * w
        total += w
      }
    let k = 105 / Math.max(total, 1)
    pixels[i * 4] = 128 + Math.round(u * k)
    pixels[i * 4 + 1] = 128 + Math.round(v * k)
    pixels[i * 4 + 2] = 128 + Math.round(127 * tint / Math.max(total, 1))
    pixels[i * 4 + 3] = Math.round(255 * dye / Math.max(total, 1))
  }
  const current = new T.DataTexture(pixels, nx, nz)
  current.minFilter = current.magFilter = T.LinearFilter
  current.needsUpdate = true
  current.userData.dye = riverDye(nx, nz, types, reaches, current)
  // The detailed shoreline can wind outside the coarse flow grid.
  // Pad the texture into dry texels without changing water classification.
  const fringe = ids.slice()
  for (const i of ids) known[i] = 1
  let head = 0
  for (let depth = 0; depth < 10; depth++) {
    const end = fringe.length
    while (head < end) {
      const i = fringe[head++]
      for (const j of [i-1,i+1,i-nx,i+nx]) {
        if ((types[j] !== 0 && types[j] !== 3) || known[j] || Math.abs(i%nx-j%nx)>1) continue
        known[j] = 1
        fringe.push(j)
        if (depth >= 2 || types[j] === 3) pixels.copyWithin(4*j,4*i,4*i+4)
        else pixels[4*j+3] = pixels[4*i+3]
      }
    }
  }
  current.userData.channels = diagnostics
  return current
}

function bindInk(shader, land, ox = 0, oz = 0, unit = 1) {
  const w = land?.w || 1,
    d = land?.d || 1
  shader.uniforms.riverUV = { value: new T.Vector4(unit / w, unit / d, 0.5 + ox / w, 0.5 + oz / d) }
}
const rippleGLSL = `
uniform float waveTime;uniform vec4 riverUV;uniform bool hydroDebug;
`

let waveAtlas
function waterNormals() {
  if (waveAtlas) return waveAtlas
  const n = 128,
    data = new Uint8Array(n * n * 4)
  // Periodic multiscale slopes from a seeded height field.
  const height = new Float32Array(n * n)
  let state = 12345
  for (let freq of [4, 8, 16, 32]) {
    let grid = Float32Array.from(
      { length: freq * freq },
      () => (state = (state * 16807) % 2147483647) / 2147483647 - 0.5,
    )
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        let x = (i * freq) / n,
          z = (j * freq) / n,
          X = Math.floor(x),
          Z = Math.floor(z),
          u = x - X,
          v = z - Z
        u *= u * (3 - 2 * u)
        v *= v * (3 - 2 * v)
        let l = X,
          r = (X + 1) % freq,
          t = Z * freq,
          b = ((Z + 1) % freq) * freq
        height[j * n + i] +=
          ((grid[t + l] * (1 - u) + grid[t + r] * u) * (1 - v) +
            (grid[b + l] * (1 - u) + grid[b + r] * u) * v) /
          Math.pow(freq, 0.78)
      }
  }
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = j * n + i
      const dx = height[j * n + ((i + 1) % n)] - height[j * n + ((i + n - 1) % n)]
      const dz = height[((j + 1) % n) * n + i] - height[((j + n - 1) % n) * n + i]
      data[4 * k] = 128 + Math.round(116 * Math.tanh(dx * 11))
      data[4 * k + 1] = 128 + Math.round(116 * Math.tanh(dz * 11))
      data[4 * k + 2] = Math.min(255, Math.max(0, (height[k] - 0.073) * 2200))
      data[4 * k + 3] = 255
    }
  waveAtlas = new T.DataTexture(data, n, n)
  waveAtlas.wrapS = waveAtlas.wrapT = T.RepeatWrapping
  waveAtlas.generateMipmaps = true
  waveAtlas.minFilter = T.LinearMipmapLinearFilter
  waveAtlas.magFilter = T.LinearFilter
  waveAtlas.needsUpdate = true
  return waveAtlas
}

function waterMaterial(sea = false, waterData = null) {
  let mat = new T.MeshStandardMaterial({
    color: sea ? 0x76c8df : 0x349fc8,
    emissive: 0x092c41,
    metalness: 0.03,
    roughness: 0.45,
    side: T.DoubleSide,
    vertexColors: !sea,
  })
  if (gradedRenderers.has(state.R)) mat.defines.WATER_HDR_MASK = 1
  mat.defines.WATER_CLOUD_LIGHT = 1
  mat.onBeforeCompile = s => {
    s.uniforms.rapidMask = { value: waterData?.ink?.userData.foam || null }
    s.uniforms.currentMap = { value: waterData?.ink || null }
    s.uniforms.normalTile = { value: waterNormals() }
    s.uniforms.waterSun = state.S.userData.airSun ??= { value: new V(0, 1, 0) }
    s.uniforms.waterHorizon = state.S.userData.skyHorizon ??= { value: new T.Color() }
    s.uniforms.waterZenith = state.S.userData.skyZenith ??= { value: new T.Color() }
    bindInk(s, waterData)
    s.uniforms.waveTime = waveTime
    s.uniforms.hydroDebug = state.S.userData.hydroDebug ??= { value: false }
    s.uniforms.waterWind = waterWind
    s.vertexShader =
      'attribute vec3 hydro;varying vec3 vertexHydro;varying vec3 lakePos;\n' +
      replaceShader(
        s.vertexShader,
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvertexHydro=hydro;lakePos=position;',
      )
    s.fragmentShader =
      rippleGLSL +
      'uniform vec3 waterHorizon,waterZenith;uniform vec2 waterWind;\n' +
      'uniform sampler2D normalTile,currentMap,rapidMask;uniform vec3 waterSun; varying vec3 vertexHydro;varying vec3 lakePos;\n' +
      replaceShader(
        replaceShader(
          replaceShader(
            s.fragmentShader,
            '#include <color_fragment>',
            `#include <color_fragment>
 vec3 waterInfo=vertexHydro;
 #ifdef USE_COLOR
 vec3 shoreTone=vColor.rgb;
 #ifdef FEATURE_BED
 vec2 inset=.5/vec2(textureSize(featureField,0).xy);
 vec2 bedUV=clamp(featureUV*vec2(.5,1.),inset,vec2(.5,1.)-inset);
 vec4 tonesAt=textureLod(featureField,vec3(bedUV,2.),0.);
 vec4 bedAt=textureLod(featureField,vec3(bedUV+vec2(.5,0.),2.),0.);
 if(tonesAt.a>.001 && bedAt.a>.001){
   shoreTone=tonesAt.rgb/tonesAt.a*vec3(.5,1.,1.);
   vec3 info=bedAt.rgb*(255./bedAt.a);
   waterInfo=vec3(floor(info.x/63.+.5),(info.yz-128.)*.01);
 }
 #endif
 diffuseColor.rg=diffuse.rg;
 // Map blue-green scattering by hydrographic class. No measured turbidity.
 float riverClass=1.-smoothstep(.15,.55,abs(waterInfo.x-2.));
 diffuseColor.rgb=mix(vec3(.034,.235,.323),vec3(.054,.253,.268),riverClass);
 #endif
 vec3 waterView=normalize(vViewPosition);
 float waterSunlight=1.;
 float waterCloud=0.;
 // Crossfade two advected normals so bends never stretch the pattern indefinitely.
 vec2 streamUV=lakePos.xz*riverUV.xy+riverUV.zw;
 vec4 flowSample=texture2D(currentMap,streamUV);
 vec2 velocity=(flowSample.rg*255.-128.)/105.;
 float riverMask=1.-smoothstep(.12,.42,abs(waterInfo.x-2.));
 float phase=fract(waveTime*.155),offsetPhase=fract(phase+.5);
 // Continuous map-space warp breaks up the tile grid without moving with the camera.
 vec2 xz=lakePos.xz;
 vec2 warp=.13*sin(mat2(1.73,-2.31,2.07,1.19)*xz)
          +.047*sin(mat2(4.21,3.17,-3.63,5.13)*xz);
 // Shore distance is stored in km. Blend fixed scales, never scale UVs by width.
 float openWater=0.;
 #ifdef USE_COLOR
 openWater=smoothstep(.025,.24,shoreTone.r);
 #endif
 // Keep the original current speed in model units at both wavelengths.
 bool channel=riverMask>.5;
 vec2 drift1=channel?velocity*(phase-.5)*(.42/1.65):waterWind*.36;
 vec2 drift2=channel?velocity*(offsetPhase-.5)*(.42/1.65):waterWind*.29;
 float blendPhase=channel?abs(2.*phase-1.):.5;
 mat2 turn=mat2(.7986,.6018,-.6018,.7986);
 vec2 fine=xz*2.63+warp;
 vec2 broad=xz*.82-warp.yx*.43;
 vec2 s1=texture2D(normalTile,turn*(broad-drift1*.82)).rg;
 vec2 s2=texture2D(normalTile,turn*(broad-drift2*.82)*1.23+vec2(.31,.73)).rg;
 vec2 swell=(mix(s1,s2,blendPhase)-.502)*turn;
 vec2 axis=velocity/max(length(velocity),.001);
 // Bend both phases together with the advected broad normal. Bias the
 // displacement across the stream without losing its downstream drift.
 fine+=.115*(swell-.48*riverMask*axis*dot(swell,axis));
 vec3 w1=texture2D(normalTile,fine-drift1*2.63).rgb;
 vec3 w2=texture2D(normalTile,(fine-drift2*2.63)*1.37+vec2(.37,.19)).rgb;
 vec3 waves=mix(w1,w2,blendPhase);
 vec2 slope=mix(1.2*(waves.rg-.502),swell,mix(.12,.79,openWater));
 slope-=.63*riverMask*axis*dot(slope,axis);
 // Broad, stable washes of calm and rippled water from the existing UV warp.
 float wash=smoothstep(-.18,.19,warp.x+.65*warp.y);
 float calmPatch=(1.-riverMask)*(.24+.76*wash);
 vec2 tilt=slope*mix(vec2(.108,.075),vec2(.125),riverMask)*(1.-.36*calmPatch);
 vec3 waveUp=normalize(mat3(viewMatrix)*vec3(tilt.x,1.,tilt.y));
 diffuseColor.rgb+=riverMask*vec3(-.00864,.00192,.02976);

 
 `,
          ),
          '#include <normal_fragment_maps>',
          '#include <normal_fragment_maps>\n normal=waveUp;',
        ),
        '#include <opaque_fragment>',
        `
 float waterDay=.06+.94*smoothstep(-.12,.28,waterSun.y);
 // Replace the material's direct specular once, after the water pigments.
 outgoingLight=max(vec3(0.),outgoingLight-reflectedLight.directSpecular);
 #ifdef USE_COLOR
 // Deep water. Broad channels retain indigo, forest streams lean towards
 // jade, rocky and snow-fed channels towards a clearer glacial turquoise.
 float offshore=max(smoothstep(.035,.48,shoreTone.r),.84*(1.-shoreTone.b));
 float cloudVeil=clamp(1.-waterSunlight,0.,1.);
 float tintKey=clamp((flowSample.b*255.-128.)*(1.5/127.),-1.,1.)*riverClass;
 vec3 basin=mix(vec3(.005,.048,.114),vec3(.009,.091,.145),wash);
 basin=mix(basin,mix(vec3(.003,.032,.068),vec3(.005,.085,.109),wash),offshore*.78);
 basin=mix(basin,vec3(.009,.094,.074),max(-tintKey,0.));
 basin=mix(basin,vec3(.025,.159,.186),max(tintKey,0.));

 // Shallows. Fixed washes in map space, with only a small refractive shift.
 // Blue carries precomputed bottom visibility. Keep the wash fixed while
 // the surface refracts it and suspended pigment flows over it.
 vec2 bed=waterInfo.yz;
 vec2 under=xz+warp*.65+tilt*.055;
 float stain=shoreTone.g-.5;
 vec2 swirls=sin(mat2(9.7,-5.1,4.2,10.7)*under+warp.yx*3.+stain*4.);
 float brush=smoothstep(-.73,.73,swirls.x*.34+swirls.y*.19+stain*1.52);
 float shelf=smoothstep(.025,.99,shoreTone.b+(.32*brush-.16)*shoreTone.b);
 vec3 bottom=mix(vec3(.004,.103,.072),vec3(.028,.362,.269),brush);
 float grass=smoothstep(.42,1.,.54*bed.x+.54*shelf+.42*(1.-brush)-.31*stain);
 vec3 weeds=mix(vec3(.009,.062,.047),vec3(.107,.165,.048),wash);
 bottom=mix(bottom,weeds,grass);
 bottom=mix(bottom,vec3(.064,.114,.124),max(-bed.x,0.));
 bottom=mix(bottom,vec3(.115,.092,.046),max(-bed.y,0.)*.62);
 float bar=smoothstep(.84,1.29,.46*bed.y+.54*shelf+.49*brush+.23*wash+.24*stain);
 bottom=mix(bottom,vec3(.39,.285,.136),bar*.82);
 vec3 pigment=mix(basin,bottom,shelf*(.73+.22*wash));

 // Suspended dye: a separate concentration field, independent of bed depth.
 // Existing advected normals lightly break up the wash without long streaks.
 float dyeLoad=smoothstep(.035,.78,flowSample.a)*riverClass;
 float concentration=dyeLoad*(1.55-.77*dyeLoad)*clamp(1.+.14*swell.x+.10*swell.y,.86,1.1);
 vec3 dyeColor=mix(vec3(.064,.194,.164),vec3(.238,.192,.112),dyeLoad);
 pigment=mix(pigment,dyeColor,concentration);
 pigment*=1.-.14*(1.-smoothstep(0.,.024,shoreTone.r));
 pigment*=waterDay*(1.-.42*cloudVeil);
 outgoingLight*=mix(vec3(.39,.54,.48),vec3(.13,.22,.31),offshore);
 outgoingLight=mix(outgoingLight,pigment,.58+.18*offshore+.17*shelf-.06*riverClass+.16*concentration);
 // Reflect the sky gradient in view space, using the existing wave normals.
 vec3 skyRay=reflect(-waterView,waveUp);
 float skyHeight=clamp(dot(skyRay,viewMatrix[1].xyz),0.,1.);
 float waterSunFacing=max(0.,dot(skyRay,mat3(viewMatrix)*waterSun));
 // Match the dome's daylight gradient while retaining dawn and dusk colours.
 float clearDay=smoothstep(.04,.36,waterSun.y);
 vec3 horizonLight=mix(waterHorizon,vec3(.68,1.04,1.89),.65*clearDay);
 vec3 upperLight=mix(waterZenith,vec3(.05,.22,.88),.82*clearDay);
 // Peach near the low sun, cool pearl beneath passing cloud shadows.
 float duskBand=smoothstep(-.105,.015,waterSun.y)*(1.-smoothstep(.06,.4,waterSun.y));
 float facing2=waterSunFacing*waterSunFacing;
 vec3 pearl=mix(horizonLight,vec3(1.14,.73,.54),duskBand*(.28+.59*facing2));
 vec3 skyReturn=mix(pearl,upperLight,smoothstep(.025,.39,skyHeight));
 skyReturn*=.84+.34*facing2;
 vec3 silver=vec3(.72,.83,.89)*dot(skyReturn,vec3(.2126,.7152,.0722));
 skyReturn=mix(skyReturn,silver,.75*cloudVeil);
 vec3 cloudPearl=mix(vec3(.83,.92,1.),vec3(1.,.68,.47),duskBand*facing2);
 skyReturn=mix(skyReturn,cloudPearl*waterDay,.29*waterCloud);
 // Schlick for air/water, with a small mid-angle lift for the miniature.
 float waterEdge=1.-clamp(abs(dot(waterView,waveUp)),0.,1.);
 float edge2=waterEdge*waterEdge;
 float fres=.02+.98*edge2*edge2*waterEdge;
 fres+=(.14+.09*calmPatch+.09*duskBand*facing2)*edge2*(1.-fres);
 outgoingLight=mix(outgoingLight,skyReturn,fres*mix(1.,.91,riverClass));
 float oblique=smoothstep(.10,.38,skyHeight)*(1.-smoothstep(.65,.95,skyHeight));
 outgoingLight*=1.-oblique*mix(.10,.22,offshore);
 #endif
 // Only the core follows ripples. Anchor the soft halo to the mean surface.
 #if NUM_DIR_LIGHTS > 0
 {
 vec3 flatUp=viewMatrix[1].xyz;
 vec3 waterUp=normalize(mix(flatUp,waveUp,.76));
 vec3 sunDir=directionalLights[0].direction;
 vec3 halfSun=normalize(waterView+sunDir);
 float nl=max(dot(waterUp,sunDir),0.);
 float nv=max(dot(waterUp,waterView),.001);
 float nh=clamp(dot(waterUp,halfSun),0.,1.);
 // GGX slope width from the existing ripple field, with a calm-water floor.
 float alpha=.022+.006*riverMask-.005*calmPatch+min(.009,18.*dot(tilt,tilt));
 float a2=alpha*alpha;
 float denom=(1.-nh*nh)+a2*nh*nh;
 float distribution=.31830989*a2/(denom*denom);
 // Fast correlated Smith visibility and Schlick Fresnel for water.
 float visibility=.5/max(mix(2.*nl*nv,nl+nv,alpha),.0001);
 float grazing=1.-clamp(dot(waterView,halfSun),0.,1.);
 float g2=grazing*grazing;
 float spec=distribution*visibility*nl*(.0204+.9796*g2*g2*grazing);
 // Soft roll-off keeps low sun warm. Approximate bloom in the same pass.
 float halo=clamp(dot(waterView,reflect(-sunDir,flatUp)),0.,1.);
 float solarLight=.78*spec/(spec+11.)+.046*pow(halo,165.)*smoothstep(0.,.08,dot(sunDir,flatUp));
 outgoingLight+=directionalLights[0].color*solarLight*waterSunlight;
 }
 #endif
 #ifdef USE_COLOR
 float rapidStrength=texture2D(rapidMask,streamUV).r;
 if(rapidStrength>.01){
  vec2 drift=velocity*waveTime*.025;
  vec2 foamUV=lakePos.xz*5.;
  float spray=texture2D(normalTile,foamUV-drift+waves.rg*.18).r;
  float flecks=texture2D(normalTile,foamUV*2.8-drift*1.3).g;
  float foamAlpha=smoothstep(.5,.74,.58*spray+.42*flecks+.32*rapidStrength-.17);
  outgoingLight=mix(outgoingLight,vec3(.92,.98,1.)*waterDay,foamAlpha*rapidStrength);
 }
 #endif
 if(hydroDebug){
   outgoingLight=abs(waterInfo.x-2.)<.5?vec3(.006,.78,.055):
                 abs(waterInfo.x-1.)<.5?vec3(.98,.012,.008):vec3(.25);
 }
 #include <opaque_fragment>
 #ifdef WATER_HDR_MASK
 // Carry the change in reflection elevation in the HDR water mask.
 float bend=dot(waterView,waveUp-viewMatrix[1].xyz);
 #ifdef USE_COLOR
 // Keep silhouettes anchored at the bank. Shore distance is in kilometres.
 bend*=mix(.42,1.28,smoothstep(0.,.095,shoreTone.r));
 #endif
 if(!hydroDebug) gl_FragColor.a=-4.+clamp(bend*12.,-.44,.44);
 #endif`,
      )
  }
  return mat
}

export { riverInk, waterMaterial }
