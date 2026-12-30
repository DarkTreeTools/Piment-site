import { createCanvas } from './context.js'
import { tau, cos, sin, T, V } from './math.js'
import { state } from '../state.js'
import { waveTime, waterWind } from './context.js'
import { replaceShader } from '../shaders.js'
import { gradedRenderers } from './hdr.js'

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

function riverInk(nx, nz, types, dir, rates, reaches = [], cellMetres = 1) {
  if (!types.includes(2)) return null
  const size = 8,
    c = createCanvas()
  c.width = nx * size
  c.height = nz * size
  const ctx = c.getContext('2d'),
    N = nx * nz,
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
  function tangent(x, y, dx, dy) {
    let a = Math.floor(x - 0.5),
      b = Math.floor(y - 0.5),
      u = 0,
      v = 0
    for (let i = a; i <= a + 1; i++)
      for (let j = b; j <= b + 1; j++) {
        let k = cell(i, j)
        if (types[k] !== 2) continue
        let fx = field[k * 2],
          fy = field[k * 2 + 1],
          w = (1 - Math.abs(x - i - 0.5)) * (1 - Math.abs(y - j - 0.5))
        if (fx * dx + fy * dy < 0) w = -w
        u += w * fx
        v += w * fy
      }
    let l = Math.hypot(u, v) || 1
    return [u / l, v / l]
  }
  let seed = 712,
    rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const occupied = new Uint8Array(N * 16),
    used = (x, y) => Math.floor(y * 4) * nx * 4 + Math.floor(x * 4)
  ctx.scale(size, size)
  ctx.lineCap = 'round'
  let ids = []
  for (let i = 0; i < N; i++) if (types[i] === 2) ids.push(i)
  for (let i = ids.length - 1; i > 0; i--) {
    let j = Math.floor(rand() * (i + 1))
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
  }
  for (let trial = 0; trial < 3; trial++)
    for (let i of ids) {
      let x = (i % nx) + rand(),
        y = Math.floor(i / nx) + rand()
      if (occupied[used(x, y)]) continue
      let line = [],
        u = field[2 * i],
        v = field[2 * i + 1]
      for (let sign of [-1, 1]) {
        let X = x,
          Y = y,
          dx = u,
          dy = v
        for (let step = 0; step < 80; step++) {
          ;[dx, dy] = tangent(X, Y, dx, dy)
          X += sign * 0.23 * dx
          Y += sign * 0.23 * dy
          if (types[cell(X, Y)] !== 2 || occupied[used(X, Y)]) break
          if (sign < 0) line.unshift([X, Y])
          else line.push([X, Y])
        }
      }
      if (line.length < 9) continue
      // Estimate the channel width across the streamline once per stroke.
      let width = 1
      for (const sign of [-1, 1]) {
        for (let step = 1; step <= 8; step++) {
          if (types[cell(x - sign * step * v, y + sign * step * u)] !== 2) break
          width++
        }
      }
      const breadth = T.MathUtils.smoothstep(width, 1, 10)
      let phase = rand() * tau,
        period = (5.6 + rand() * 2.2) * speedMap[i]
      ctx.lineWidth = (0.115 + rand() * 0.063) * (0.72 + 0.85 * breadth)
      for (let j = 1; j < line.length; j++) {
        let [X, Y] = line[j],
          a = phase + (j * 0.23 * tau) / period
        ctx.globalAlpha = Math.min(1, j / 5, (line.length - j) / 5)
        ctx.strokeStyle =
          'rgb(' +
          Math.round(128 + 125 * cos(a)) +
          ',' +
          Math.round(128 + 125 * sin(a)) +
          ',' +
          Math.round(255 * breadth) +
          ')'
        ctx.beginPath()
        ctx.moveTo(...line[j - 1])
        ctx.lineTo(X, Y)
        ctx.stroke()
        for (let b = -6; b <= 6; b++)
          for (let a = -6; a <= 6; a++) if (a * a + b * b <= 36) occupied[used(X, Y) + b * nx * 4 + a] = 1
      }
    }
  let tex = new T.CanvasTexture(c)
  tex.flipY = false
  tex.anisotropy = 2
  // Estimate cross-stream width once. Store it in the current map's unused B
  // channel (10 m per unit), smoothed with the same kernel as velocity.
  const widths = new Uint8Array(N)
  const limit = Math.min(64, Math.ceil(2550 / cellMetres))
  for (const i of ids) {
    const x = (i % nx) + .5, y = Math.floor(i / nx) + .5
    const u = field[2 * i], v = field[2 * i + 1]
    if (u * u + v * v < .01) continue
    let width = 1
    for (const sign of [-1, 1]) {
      for (let step = 1; step <= limit; step++) {
        if (types[cell(x - sign * step * v, y + sign * step * u)] !== 2) break
        width++
      }
    }
    widths[i] = Math.min(255, Math.round(width * cellMetres / 10))
  }
  const pixels = new Uint8Array(N * 4)
  for (let i = 0; i < N; i++) {
    let x = i % nx,
      y = Math.floor(i / nx),
      u = 0,
      v = 0,
      widthSum = 0,
      total = 0
    for (let b = -2; b <= 2; b++)
      for (let a = -2; a <= 2; a++) {
        let q = cell(x + a, y + b)
        if (types[q] !== 2) continue
        let w = (3 - Math.abs(a)) * (3 - Math.abs(b))
        u += field[2 * q] * w * speedMap[q]
        v += field[2 * q + 1] * w * speedMap[q]
        widthSum += widths[q] * w
        total += w
      }
    let k = 105 / Math.max(total, 1)
    pixels[i * 4] = 128 + Math.round(u * k)
    pixels[i * 4 + 1] = 128 + Math.round(v * k)
    pixels[i * 4 + 2] = Math.round(widthSum / Math.max(total, 1))
    pixels[i * 4 + 3] = 255
  }
  const current = new T.DataTexture(pixels, nx, nz)
  current.minFilter = current.magFilter = T.LinearFilter
  current.needsUpdate = true
  tex.userData.current = current
  tex.userData.channels = diagnostics
  tex.addEventListener('dispose', () => current.dispose())

  return tex
}

function bindInk(shader, land, ox = 0, oz = 0, unit = 1) {
  shader.uniforms.riverPattern = { value: land?.ink || null }
  const w = land?.w || 1,
    d = land?.d || 1
  shader.uniforms.riverUV = { value: new T.Vector4(unit / w, unit / d, 0.5 + ox / w, 0.5 + oz / d) }
}
const rippleGLSL = `
const vec3 stillBlue=vec3(.03434,.3467,.57758);
uniform float waveTime;uniform sampler2D riverPattern;uniform vec4 riverUV;
vec3 ripples(vec2 p){
 float t=0.;
 float swell=sin(p.y*13.+p.x*3.4+t*.85+sin(p.x*6.-t*.35));
 float crest=p.y*72.+p.x*4.+swell*1.1+t*1.55;
 float band=sin(crest);
 float fade=1.-smoothstep(1.,3.6,fwidth(crest));
 float gleam=smoothstep(.82,1.,band)*smoothstep(.28,.92,sin(p.x*13.-t*.7+p.y*3.)*cos(p.y*9.+t*.41));
 float small=smoothstep(.93,1.,sin(p.y*93.-p.x*6.+swell-t*1.3))*smoothstep(.55,.94,cos(p.x*22.+t*.42+p.y*11.));
 return vec3(.012,.032,.037)*swell+fade*(vec3(.25,.32,.31)*(gleam+.5*small)+vec3(.004,.012,.016)*band);
}
vec3 waterEffect(vec2 p,vec3 info,vec2 world){
 vec2 uv=world*riverUV.xy+riverUV.zw;
 vec4 ink=texture2D(riverPattern,uv);
 float river=1.-smoothstep(.12,.42,abs(info.x-2.));
 vec2 phase=ink.rg*2.-1.;
 float t=waveTime*1.32;
 float crest=dot(phase,vec2(cos(t),sin(t)));
 // Vary the visible crest length without changing the current speed.
 float lines=smoothstep(.02,.46,crest+mix(-.28,.12,ink.b))*ink.a*.72;
 vec3 current=vec3(-.018,.004,.062)+vec3(.25,.37,.41)*lines;
 return mix(info.x<.5?ripples(p*.82)*.86:vec3(0.),current,river);
}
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
    s.uniforms.currentMap = { value: waterData?.ink?.userData.current || null }
    s.uniforms.normalTile = { value: waterNormals() }
    s.uniforms.waterSun = state.S.userData.airSun ??= { value: new V(0, 1, 0) }
    s.uniforms.waterHorizon = state.S.userData.skyHorizon ??= { value: new T.Color() }
    s.uniforms.waterZenith = state.S.userData.skyZenith ??= { value: new T.Color() }
    bindInk(s, waterData)
    s.uniforms.waveTime = waveTime
    s.uniforms.waterWind = waterWind
    s.vertexShader =
      'attribute vec3 hydro;varying vec3 waterInfo;varying vec3 lakePos;\n' +
      replaceShader(
        s.vertexShader,
        '#include <begin_vertex>',
        '#include <begin_vertex>\nwaterInfo=hydro;lakePos=position;',
      )
    s.fragmentShader =
      rippleGLSL +
      'uniform vec3 waterHorizon,waterZenith;uniform vec2 waterWind;\n' +
      'uniform sampler2D normalTile,currentMap,rapidMask;uniform vec3 waterSun; varying vec3 waterInfo;varying vec3 lakePos;\n' +
      replaceShader(
        replaceShader(
          replaceShader(
            s.fragmentShader,
            '#include <color_fragment>',
            `#include <color_fragment>
 #ifdef USE_COLOR
 diffuseColor.rg=diffuse.rg;
 // Map blue-green scattering by hydrographic class. No measured turbidity.
 float riverClass=1.-smoothstep(.15,.55,abs(waterInfo.x-2.));
 diffuseColor.rgb=mix(vec3(.034,.235,.323),vec3(.054,.253,.268),riverClass);
 #endif
 vec3 waterView=normalize(vViewPosition);
 float waterSunlight=1.;
 // Crossfade two advected normals so bends never stretch the pattern indefinitely.
 vec2 streamUV=lakePos.xz*riverUV.xy+riverUV.zw;
 vec3 flowSample=texture2D(currentMap,streamUV).rgb;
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
 openWater=smoothstep(.025,.24,vColor.r);
 #endif
 // Keep the original current speed in model units at both wavelengths.
 bool channel=riverMask>.5;
 vec2 drift1=channel?velocity*(phase-.5)*(.42/1.65):waterWind*.36;
 vec2 drift2=channel?velocity*(offsetPhase-.5)*(.42/1.65):waterWind*.29;
 float blendPhase=channel?abs(2.*phase-1.):.5;
 mat2 turn=mat2(.7986,.6018,-.6018,.7986);
 vec2 fine=xz*2.63+warp;
 vec2 broad=xz*.82-warp.yx*.43;
 vec3 w1=texture2D(normalTile,fine-drift1*2.63).rgb;
 vec3 w2=texture2D(normalTile,(fine-drift2*2.63)*1.37+vec2(.37,.19)).rgb;
 vec3 waves=mix(w1,w2,blendPhase);
 vec2 s1=texture2D(normalTile,turn*(broad-drift1*.82)).rg;
 vec2 s2=texture2D(normalTile,turn*(broad-drift2*.82)*1.23+vec2(.31,.73)).rg;
 vec2 swell=(mix(s1,s2,blendPhase)-.502)*turn;
 vec2 slope=mix(waves.rg-.502,swell,mix(.12,.79,openWater));
 vec2 axis=velocity/max(length(velocity),.001);
 slope-=.63*riverMask*axis*dot(slope,axis);
 // Broad, stable washes of calm and rippled water from the existing UV warp.
 float wash=smoothstep(-.18,.19,warp.x+.65*warp.y);
 float calmPatch=(1.-riverMask)*(.24+.76*wash);
 vec2 tilt=slope*mix(vec2(.108,.075),vec2(.125),riverMask)*(1.-.36*calmPatch);
 vec3 waveUp=normalize(mat3(viewMatrix)*vec3(tilt.x,1.,tilt.y));
 vec2 inkOffset=tilt*mix(.044,.105,openWater);
 vec3 rippleInk=waterEffect(xz+inkOffset,waterInfo,xz+inkOffset);
 diffuseColor.rgb+=mix(rippleInk,rippleInk*.48+vec3(.038,.066,.072)*waves.b,riverMask);

 
 `,
          ),
          '#include <normal_fragment_maps>',
          '#include <normal_fragment_maps>\n normal=waveUp;',
        ),
        '#include <opaque_fragment>',
        `
 float waterDay=.06+.94*smoothstep(-.12,.28,waterSun.y);
 // Reserve the direct highlight for the narrower solar lobe below.
 outgoingLight=max(vec3(0.),outgoingLight-.88*reflectedLight.directSpecular);
 #ifdef USE_COLOR
 // Fold the same map-space wash twice. The shore distance (km) stretches
 // the folds into ribbons around bends and islands, without a moving UV seam.
 vec2 bed=waterInfo.yz;
 vec2 poolUV=xz+warp*1.65+tilt*.29;
 vec2 curl=sin(mat2(6.7,-4.3,3.2,7.9)*poolUV+warp.yx*6.);
 vec2 folded=poolUV+curl*.108;
 float tide=dot(folded,vec2(5.7,-3.4))+curl.y*.85;
 float eddy=.5+.5*sin(tide+2.1*warp.x);
 // Distance controls dilution only. Never repeat bands along the shoreline.
 float vein=dot(folded,vec2(-4.7,8.1))+tide*.35+curl.x*.82;
 float filament=vein+1.2*sin(vein*.72+curl.y);
 float thread=.5+.5*sin(filament)*(1.-smoothstep(.65,2.7,fwidth(filament)));
 float bloom=smoothstep(.27,.88,.54*eddy+.28*wash+.18*thread);
 float channelWidth=max(.045,flowSample.b*2.55);
 float shelfWidth=mix(mix(.038,.158,bloom),
   min(.32,channelWidth*.28)*mix(.23,1.,bloom),riverClass);
 float shelf=1.-smoothstep(.0,shelfWidth,vColor.r);
 float bankEdge=1.-smoothstep(0.,.28,vColor.g-1.);
 float offshore=smoothstep(.035,.48,vColor.r);
 float cloudVeil=clamp(1.-waterSunlight,0.,1.);
 vec3 basin=mix(vec3(.005,.053,.123),vec3(.009,.11,.154),wash);
 basin=mix(basin,vec3(.004,.033,.083),offshore*.78);
 basin=mix(basin,vec3(.009,.081,.098),riverClass*.48);
 vec3 jade=mix(vec3(.021,.143,.151),vec3(.076,.29,.238),wash);
 // Cool jade between patches of olive, warm umber and sunlit sand.
 float brush=smoothstep(.2,.84,.6*eddy+.4*thread);
 vec3 weeds=mix(vec3(.014,.108,.087),vec3(.102,.164,.052),brush);
 vec3 bottom=mix(jade,weeds,max(bed.x,0.)*(.48+.5*brush));
 bottom=mix(bottom,vec3(.089,.138,.159),max(-bed.x,0.));
 vec3 silt=mix(vec3(.095,.067,.036),vec3(.31,.155,.069),brush);
 vec3 sand=mix(vec3(.192,.106,.054),vec3(.42,.30,.154),thread);
 float mineral=1.-.7*abs(bed.x);
 float deposit=smoothstep(.67,.98,.58*eddy+.25*thread+.17*wash)*mineral;
 bottom=mix(bottom,silt,max(-bed.y,0.)*(.6+.36*brush));
 bottom=mix(bottom,sand,clamp(max(bed.y,0.)*.88+deposit*(.83+.46*bed.y),0.,1.));
 // Diluted pigment trails beyond the shelf. Keep clear blue channels between them.
 float suspended=thread;
 float plume=bloom*(1.-smoothstep(.04,.32,vColor.r))*(.15+.45*suspended);
 if(channel){
   plume=0.;
   if(vColor.r<channelWidth*.49){
     // Move the envelope and its fine streaks together. Reset each layer
     // only at zero weight, keeping the sand and vegetation stationary.
     vec2 age=fract(waveTime/48.+vec2(0.,.5));
     vec2 travel=(age-.5)*.575;
     vec2 a=xz-velocity*travel.x;
     vec2 b=xz-velocity*travel.y;
     vec2 fold=sin(vec2(dot(a,vec2(6.,9.)),dot(b,vec2(-8.,5.)))+warp*3.);
     vec2 phaseInk=vec2(dot(a,vec2(14.,-8.)),dot(b,vec2(10.,15.)))+fold*1.35;
     vec2 trails=.5+.34*sin(phaseInk)+.16*sin(phaseInk*2.3+fold);
     float moving=smoothstep(.015,.18,length(velocity));
     float blendInk=smoothstep(0.,1.,abs(2.*age.x-1.));
     suspended=mix(thread,mix(trails.x,trails.y,blendInk),moving);
     float density=smoothstep(.14,.87,.53*suspended+.47*bloom);
     float bankMix=1.-smoothstep(.0,.49,vColor.r/channelWidth);
     plume=bankMix*(.08+.71*density);
   }
 }
 vec3 hazeInk=mix(vec3(.018,.256,.253),vec3(.16,.187,.134),deposit*.48);
 vec3 pigment=mix(basin,hazeInk,plume);
 pigment=mix(pigment,bottom,shelf*(.64+.29*brush));
 pigment+=vec3(.04,.034,.017)*bankEdge*wash*waterSunlight;
 pigment*=waterDay*(1.-.42*cloudVeil);
 // Preserve direct lighting, local shadows and the fine lines of current.
 outgoingLight*=mix(vec3(.46,.61,.7),vec3(.13,.22,.35),offshore);
 outgoingLight=mix(outgoingLight,pigment,mix(.58,.76,offshore)-.16*riverClass+.19*shelf);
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
 // Schlick for air/water, with a small mid-angle lift for the miniature.
 float waterEdge=1.-clamp(abs(dot(waterView,waveUp)),0.,1.);
 float edge2=waterEdge*waterEdge;
 float fres=.02+.98*edge2*edge2*waterEdge;
 fres+=(.14+.09*calmPatch+.09*duskBand*facing2)*edge2*(1.-fres);
 outgoingLight=mix(outgoingLight,skyReturn,fres*mix(1.,.91,riverClass));
 float oblique=smoothstep(.10,.38,skyHeight)*(1.-smoothstep(.65,.95,skyHeight));
 outgoingLight*=1.-oblique*mix(.10,.22,offshore);
 #endif
 // A tight core with a faint shoulder across the moving wave crests.
 #if NUM_DIR_LIGHTS > 0
 vec3 waterUp=waveUp;
 vec3 reflectedSun=reflect(-directionalLights[0].direction,waterUp);
 float alignment=clamp(dot(waterView,reflectedSun),0.,1.);
 float glint=.032*pow(alignment,240.)+.92*pow(alignment,2200.);
 outgoingLight+=directionalLights[0].color*glint*waterSunlight;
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
 #include <opaque_fragment>
 #ifdef WATER_HDR_MASK
 // Carry the change in reflection elevation in the HDR water mask.
 float bend=dot(waterView,waveUp-viewMatrix[1].xyz);
 #ifdef USE_COLOR
 // Keep silhouettes anchored at the bank. Shore distance is in kilometres.
 bend*=mix(.42,1.28,smoothstep(0.,.095,vColor.r));
 #endif
 gl_FragColor.a=-4.+clamp(bend*12.,-.44,.44);
 #endif`,
      )
  }
  return mat
}

export { riverInk, waterMaterial }
