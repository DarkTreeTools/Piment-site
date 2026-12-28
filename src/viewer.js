let lightMode = true
try {
  lightMode = localStorage.getItem('piment.graphics') !== 'quality'
} catch {
  // volontaire : préférences locales facultatives
}
const $ = id => document.getElementById(id),
  M = $('map'),
  T = THREE,
  S = new T.Scene(),
  C = new T.PerspectiveCamera(12, 1, 0.02, 500),
  R = new T.WebGLRenderer({ antialias: !lightMode, alpha: true })
M.append(R.domElement)
R.setPixelRatio(lightMode ? 1 : Math.min(devicePixelRatio, 2))
const fastTerrain = { value: false }
let movingLight = false,
  settleTimer = 0,
  lastMotionFrame = 0,
  motionPixels = 510000,
  slowFrames = 0
function lightMotion() {
  if (!lightMode) return
  movingLight = true
  clearTimeout(settleTimer)
  settleTimer = setTimeout(() => {
    movingLight = false
    lastMotionFrame = slowFrames = 0
    queueDraw()
  }, 220)
}
function fitLightBuffer(w, h) {
  if (!lightMode) return
  if (movingLight) {
    const now = performance.now(),
      dt = now - lastMotionFrame
    if (lastMotionFrame && dt > 35 && dt < 180) {
      if (++slowFrames >= 4) {
        motionPixels = Math.max(210000, Math.round(motionPixels * 0.72))
        slowFrames = 0
      }
    } else slowFrames = 0
    lastMotionFrame = now
  }
  const ratio = Math.min(1, Math.sqrt((movingLight ? motionPixels : 950000) / (w * h)))
  if (R.getPixelRatio() !== ratio) R.setPixelRatio(ratio)
}
S.add(new T.HemisphereLight(0xffffff, 0xb5caba, 1.8))
let sun = new T.DirectionalLight(0xfff7dd, 2)
sun.position.set(-6, 10, 4)
// Décor uniquement. 1 = valeur d’origine. Recharger le parcours après modification.
const PIMENT_PROPS = (window.PIMENT_PROPS = {
  scale: 0.8,
  density: 1.2,
  vegetationScale: 0.8,
  vegetationDensity: 1.2,
  quarryMinHa: 100,
  cityDensity: 1.56,
  densityBoost: 0.85,
})
const modelAssetScale = 0.5
let seed = 34,
  rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647,
  { sin, cos, PI } = Math,
  tau = 2 * PI,
  V = T.Vector3
function groundMaterial(interval = 0.18, base = 0) {
  const material = new T.MeshStandardMaterial({ vertexColors: true, side: T.DoubleSide })
  material.onBeforeCompile = shader => {
    // Extra normal offset only for grazing light on terrain, evaluated per vertex.
    shader.uniforms.terrainSun = { value: sun.position }
    const terrainShadow = T.ShaderChunk.shadowmap_vertex.replace(
      'shadowWorldNormal * directionalLightShadows[ i ].shadowNormalBias',
      'shadowWorldNormal * directionalLightShadows[ i ].shadowNormalBias * (1.0 + 2.2 * (1.0 - abs(dot(shadowWorldNormal, normalize(terrainSun)))))',
    )
    shader.vertexShader =
      'uniform vec3 terrainSun;\n' + shader.vertexShader.replace('#include <shadowmap_vertex>', terrainShadow)
    shader.uniforms.spacing = { value: interval }
    shader.uniforms.datum = { value: base }
    shader.vertexShader =
      'varying vec3 groundPos;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ngroundPos=position;')
    shader.fragmentShader =
      `varying vec3 groundPos;
 uniform float spacing,datum;
 float hashSoil(vec2 p){vec3 a=fract(vec3(p.xyx)*.1031);a+=dot(a,a.yzx+33.33);return fract((a.x+a.y)*a.z);}
 float grit(vec2 p){
 vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
 return mix(mix(hashSoil(i),hashSoil(i+vec2(1.,0.)),f.x),mix(hashSoil(i+vec2(0.,1.)),hashSoil(i+1.),f.x),f.y)-.5;}
 ` +
      shader.fragmentShader.replace(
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
  }
  return material
}
const waveTime = { value: 0 },
  reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')
// Trace streamlines in map coordinates once, then move the dashes on the GPU.
// Smooth a longitudinal potential inside each broad channel. Only wet
// neighbours exchange values, so islands and banks are insulating boundaries.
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
      for (const [a, b, c, d] of r.segments) {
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

function riverInk(nx, nz, types, dir, rates, reaches = []) {
  if (!types.includes(2)) return null
  const size = 8,
    c = document.createElement('canvas')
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
      let phase = rand() * tau,
        speed = 1,
        period = (5.6 + rand() * 2.2) * speedMap[i]
      ctx.lineWidth = 0.115 + rand() * 0.063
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
          (speed ? 255 : 0) +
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
  // Low resolution vector map, signed speed in RG. Extend past the polygon edge.
  const pixels = new Uint8Array(N * 4)
  for (let i = 0; i < N; i++) {
    let x = i % nx,
      y = Math.floor(i / nx),
      u = 0,
      v = 0,
      total = 0
    for (let b = -2; b <= 2; b++)
      for (let a = -2; a <= 2; a++) {
        let q = cell(x + a, y + b)
        if (types[q] !== 2) continue
        let w = (3 - Math.abs(a)) * (3 - Math.abs(b))
        u += field[2 * q] * w * speedMap[q]
        v += field[2 * q + 1] * w * speedMap[q]
        total += w
      }
    let k = 105 / Math.max(total, 1)
    pixels[i * 4] = 128 + Math.round(u * k)
    pixels[i * 4 + 1] = 128 + Math.round(v * k)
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
 float lines=smoothstep(.02,.46,crest)*ink.a;
 vec3 current=vec3(-.018,.004,.062)+vec3(.25,.37,.41)*lines;
 return mix(info.x<.5?ripples(p*.82)*.86:vec3(0.),current,river);
}
`
let lastRendered = 0
function setWaterTime() {
  lastRendered = performance.now()
  waveTime.value = reduceMotion.matches ? 0 : lastRendered * 0.001
}
function animateWater() {
  if (lightMode) return
  if (document.hidden || reduceMotion.matches || frame || drag || performance.now() - lastRendered < 70)
    return
  if (!detailSpec?.land?.ink) return
  setWaterTime()

  R.render(S, C)
  R.autoClear = false
  R.render(roadScene, C)
  R.autoClear = true
}

// Periodic wave slopes and a broken crest mask, shared by every route.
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
  mat.onBeforeCompile = s => {
    s.uniforms.rapidMask = { value: waterData?.ink?.userData.foam || null }
    s.uniforms.currentMap = { value: waterData?.ink?.userData.current || null }
    s.uniforms.normalTile = { value: waterNormals() }
    s.uniforms.waterSun = S.userData.airSun ??= { value: new V(0, 1, 0) }
    bindInk(s, waterData)
    s.uniforms.waveTime = waveTime
    s.vertexShader =
      'attribute vec3 hydro;varying vec3 waterInfo;varying vec3 lakePos;\n' +
      s.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nwaterInfo=hydro;lakePos=position;',
      )
    s.fragmentShader =
      rippleGLSL +
      'uniform sampler2D normalTile,currentMap,rapidMask;uniform vec3 waterSun; varying vec3 waterInfo;varying vec3 lakePos;\n' +
      s.fragmentShader
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
 #ifdef USE_COLOR
 diffuseColor.rg=diffuse.rg;
 // Map blue-green scattering by hydrographic class. No measured turbidity.
 float riverClass=1.-smoothstep(.15,.55,abs(waterInfo.x-2.));
 diffuseColor.rgb=mix(vec3(.034,.235,.323),vec3(.054,.253,.268),riverClass);
 #endif
 float fres=pow(1.-clamp(abs(dot(normalize(vViewPosition),viewMatrix[1].xyz)),0.,1.),5.);
 // Crossfade two advected normals so bends never stretch the pattern indefinitely.
 vec2 streamUV=lakePos.xz*riverUV.xy+riverUV.zw;
 vec2 velocity=(texture2D(currentMap,streamUV).rg*255.-128.)/105.;
 float riverMask=1.-smoothstep(.12,.42,abs(waterInfo.x-2.));
 float phase=fract(waveTime*.155),offsetPhase=fract(phase+.5);
 vec2 baseUV=lakePos.xz*1.65;
 vec3 w1=texture2D(normalTile,baseUV-velocity*(phase-.5)*.42).rgb;
 vec3 w2=texture2D(normalTile,(baseUV-velocity*(offsetPhase-.5)*.42)*1.37+vec2(.37,.19)).rgb;
 vec3 waves=mix(w1,w2,abs(2.*phase-1.));
 vec2 slope=(waves.rg-.502)*riverMask;
 vec2 axis=velocity/max(length(velocity),.001);
 slope-=.63*axis*dot(slope,axis);
 vec3 waveUp=normalize(mat3(viewMatrix)*vec3(.073*slope.x,1.,.073*slope.y));
 vec3 rippleInk=waterEffect(lakePos.xz,waterInfo,lakePos.xz);
 diffuseColor.rgb+=mix(rippleInk,rippleInk*.48+vec3(.038,.066,.072)*waves.b,riverMask);

 
 `,
        )
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n normal=waveUp;')
        .replace(
          '#include <opaque_fragment>',
          `
 float waterDay=.06+.94*smoothstep(-.12,.28,waterSun.y);
 bool calmWater=waterInfo.x>0.5 && abs(waterInfo.x-2.)>0.5;
 if(calmWater)outgoingLight=mix(outgoingLight,vec3(.029,.19,.29)*waterDay,.55);
 #ifdef USE_COLOR
 float bank=max(0.,vColor.g-1.);
 float shallows=1.-smoothstep(0.,.33333,bank);
 float offshore=smoothstep(.085,.65,vColor.r);
 // Relative optical path from the mapped shore, not bathymetry.
 vec3 attenuation=mix(vec3(1.22,.91,.43),vec3(.88,.72,.54),riverClass);
 outgoingLight*=exp(-attenuation*offshore);
 outgoingLight+=vec3(.095,.17,.106)*shallows*waterDay;
 vec3 skyReturn=vec3(.36,.57,.76)*waterDay;
 outgoingLight=mix(outgoingLight,skyReturn,.02+.28*fres);
 #endif
 // A soft solar glint aligned with the directional light in view space.
 #if NUM_DIR_LIGHTS > 0
 vec3 waterUp=waveUp;
 vec3 reflectedSun=reflect(-directionalLights[0].direction,waterUp);
 float alignment=max(0.,dot(normalize(vViewPosition),reflectedSun));
 float glint=.085*pow(alignment,36.)+.42*pow(alignment,320.);
 outgoingLight+=directionalLights[0].color*glint;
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
 #include <opaque_fragment>`,
        )
  }
  return mat
}

function add(g, c, p) {
  let o = new T.Mesh(g, new T.MeshStandardMaterial({ color: c, flatShading: true }))
  o.position.copy(p)
  S.add(o)
  return o
}
// Empty start state: nothing is shown until the user imports a GPX (custom=true after loadRide).
let distanceKm = 0,
  custom = false,
  extent = 19,
  pts = [new V(0, 0.5, 0)]
let marker = add(new T.SphereGeometry(0.21), 0xffffff, pts[0]),
  high = pts[0],
  angle = -0.28,
  zoom = 1
const roadScene = new T.Scene(),
  roadGeo = new T.InstancedBufferGeometry()
roadGeo.setAttribute(
  'position',
  new T.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, -1, 0, 1, 1, 0, 0, 1, 0], 3),
)
const roadMat = new T.ShaderMaterial({
  uniforms: { viewport: { value: new T.Vector2() }, bias: { value: 0 } },
  vertexShader: `
 attribute vec2 splitPx; varying float offsetPx; attribute float traceMode; varying float mode;attribute vec4 ends;attribute vec4 joints;
 attribute vec3 depthAndLength;
 uniform vec2 viewport;
 uniform float bias;
 varying vec2 local;
 varying vec2 along;
 void main(){
 offsetPx=mix(splitPx.x,splitPx.y,position.x);mode=traceMode;vec2 segment=ends.zw-ends.xy;
 float len=max(length(segment),0.00001);
 vec2 unitDir=segment/len;
 local=vec2(position.x*(len),position.y*7.);
 along=vec2(len,depthAndLength.z);
 vec2 xy=ends.xy+unitDir*local.x+mix(joints.xy,joints.zw,position.x)*local.y;
 float z=mix(depthAndLength.x,depthAndLength.y,local.x/len);
 gl_Position=vec4((xy/viewport*2.-1.)*vec2(1.,-1.),z-bias,1.);
 }`,
  fragmentShader: `
 varying float offsetPx; varying float mode; varying vec2 local;
 varying vec2 along;
 void main(){
 float x=clamp(local.x,0.,along.x);
 float radius=length(vec2(local.x-x,local.y));
 if(mode>.5){
 float s=along.y+x;
 if(mode>1.5 && mode<2.5){
 // Screen-space right side for each direction. Stagger opposing chevrons.
 float dir=local.y>=0.?1.:-1.;
 float d=abs(abs(local.y)-offsetPx);
 float phase=mod(s+(dir<0.?27.:0.),54.)-27.;
 float size=mix(.94,1.44,smoothstep(1.4,3.2,offsetPx));
 float tip=(1.-smoothstep(3.,5.,abs(phase)))*smoothstep(1.2,2.5,offsetPx);
 float edge=size+tip*1.26;
 float alpha=1.-smoothstep(edge-.38,edge+.38,d);
 if(alpha<.01)discard;
 float chevron=abs(phase+dir*(d*1.15-1.35));
 float white=tip*(1.-smoothstep(.72,1.38,chevron));
 gl_FragColor=vec4(mix(vec3(1.,.255,.055),vec3(1.),white),alpha*mix(.84,1.,white));return;
 }

 float width=1.65+1.4*(1.-smoothstep(3.,5.,abs(mod(s,54.)-27.)));
 if(radius>width)discard;
 float direction=1.;
 float arrow=abs(mod(s,54.)-27.+direction*(radius*1.15-1.5));
 gl_FragColor=mix(mode>2.5?vec4(1.,.58,.09,.85):vec4(1.,.32,.075,.69),vec4(1.),1.-smoothstep(.85,1.55,arrow));return;
 }
 if(radius>6.8)discard;
 vec3 asphalt=vec3(.251,.282,.326);
 float dash=abs(mod(along.y+x+3.,13.)-3.);
 float stripe=length(vec2(max(dash-2.7,0.),radius));
 vec3 col=mix(asphalt,vec3(1.,.85,.37),1.-smoothstep(.48,1.13,stripe));
 col=mix(col,vec3(1.,.975,.91),smoothstep(4.15,4.85,radius));
 col=mix(col,vec3(.12,.18,.20),smoothstep(5.65,6.32,radius));
 gl_FragColor=vec4(col,1.);
 }`,
  side: T.DoubleSide,
  depthTest: true,
  depthWrite: false,
  transparent: true,
  forceSinglePass: true,
})
const pavement = new T.Mesh(roadGeo, roadMat)
pavement.frustumCulled = false
roadScene.add(pavement)
let prevTracks = null
function renderRoad(w, h, f) {
  if (prevTracks !== modelTracks) {
    prevTracks = modelTracks
    let count = modelTracks.reduce((n, a) => n + a.length, 0)
    roadGeo.dispose()
    for (let [key, size] of [
      ['splitPx', 2],
      ['traceMode', 1],
      ['ends', 4],
      ['joints', 4],
      ['depthAndLength', 3],
    ])
      roadGeo.setAttribute(
        key,
        new T.InstancedBufferAttribute(new Float32Array(count * size), size).setUsage(T.DynamicDrawUsage),
      )
  }
  let n = 0,
    ends = roadGeo.attributes.ends,
    meta = roadGeo.attributes.depthAndLength
  for (let arr of screenPaths) {
    if (arr[0].p.mode === 2) {
      let size = arr.length
      for (let j = 0; j < size; j++) {
        let a = arr[j],
          prev = arr[j - 1]
        a.arc = prev ? prev.arc + Math.hypot(a.x - prev.x, a.y - prev.y) : 0
      }
      let first = arr[0],
        last = arr[size - 1]
      for (let a of arr) {
        let taper = Math.min(
          1,
          first.p.mergeEnd ? a.arc / 13 : 1,
          last.p.mergeEnd ? (last.arc - a.arc) / 13 : 1,
        )
        let half = (28 * (detailSpec?.unit || 0) * (a.p.roadScale || 1) * w) / f
        a.split = Math.min(3.55, half * 0.7, Math.max(1.65, half * 0.35)) * taper * taper * (3 - 2 * taper)
      }
    }
    let run = 0
    let closed = arr.length > 2 && arr[0].p.distanceTo(arr.at(-1).p) < 0.001
    function join(i) {
      let p = arr[i],
        a = arr[i - 1] || (closed ? arr.at(-2) : p),
        b = arr[i + 1] || (closed ? arr[1] : p),
        u = new T.Vector2(p.y - a.y, a.x - p.x).normalize(),
        v = new T.Vector2(b.y - p.y, p.x - b.x).normalize()
      if (!u.lengthSq()) u.copy(v)
      if (!v.lengthSq()) v.copy(u)
      return u
        .add(v)
        .normalize()
        .multiplyScalar(-1 / Math.max(0.5, u.dot(v)))
    }
    for (let j = 1; j < arr.length; j++) {
      let a = arr[j - 1],
        b = arr[j],
        len = Math.hypot(b.x - a.x, b.y - a.y)
      if (len < 0.001) continue
      if (
        Math.max(a.x, b.x) > -8 &&
        Math.min(a.x, b.x) < w + 8 &&
        Math.max(a.y, b.y) > -8 &&
        Math.min(a.y, b.y) < h + 8
      ) {
        let l = join(j - 1),
          r = join(j)
        roadGeo.attributes.joints.setXYZW(n, l.x, l.y, r.x, r.y)
        ends.setXYZW(n, a.x, a.y, b.x, b.y)
        meta.setXYZ(n, a.z, b.z, run % 108)
        roadGeo.attributes.splitPx.setXY(n, a.split || 0, b.split || 0)
        roadGeo.attributes.traceMode.setX(n, a.p.mode || 0)
        n++
      }
      run += len
    }
  }
  roadGeo.attributes.splitPx.needsUpdate = roadGeo.attributes.traceMode.needsUpdate = true
  roadGeo.instanceCount = n
  roadGeo.attributes.joints.needsUpdate = ends.needsUpdate = meta.needsUpdate = true
  roadMat.uniforms.viewport.value.set(w, h)
  roadMat.uniforms.bias.value =
    ((0.002 + Math.min(0.12, (4 * f) / w)) * 2 * C.near) / C.position.distanceToSquared(target)
  R.autoClear = false
  R.render(roadScene, C)
  R.autoClear = true
}

let detailSpec = null

let reliefChoice = 4,
  reliefRatio = 1
function setRelief(value) {
  if (![1, 2, 4].includes(value)) value = 4
  reliefChoice = value
  const land = detailSpec?.land
  if (!land?.scene) return
  reliefRatio = value / land.factor
  land.scene.scale.y = reliefRatio
  land.scene.userData.fitDeckProfile?.(reliefRatio, 4 / land.factor)
  land.scene.userData.fitBridgeFrames?.(reliefRatio, 4 / land.factor)
  // Change the height of the bases without stretching trees and buildings.
  land.scene.traverse(m => {
    if (!m.isInstancedMesh || !m.name.startsWith('Biome ·')) return
    m.geometry.scale(1, (m.userData.lastRatio || 1) / reliefRatio, 1)
    m.userData.lastRatio = reliefRatio
    m.boundingSphere = null
  })
  for (let b of $('reliefChoices').querySelectorAll('button'))
    b.setAttribute('aria-pressed', String(+b.dataset.height === value))
  let note = $('detail').firstChild
  if (note?.nodeType === 3)
    note.textContent = note.textContent.replace(/^Terrain ×[0-9,.]+/, 'Terrain ×' + value)
  R.shadowMap.needsUpdate = true
}
$('reliefChoices').onclick = e => {
  if (e.target.dataset.height) {
    setRelief(+e.target.dataset.height)
    draw()
  }
}
function setRoadScale(unit, land, valid, lo, vertical) {
  if (detailSpec?.land !== land) detailSpec?.land?.ink?.dispose()
  detailSpec = { unit, land, valid, lo, vertical }
  reliefRatio = 1
  if (land) setRelief(reliefChoice)
}
function roadBase() {
  return custom
    ? Math.max(extent, (extent * 0.97 * M.clientWidth) / M.clientHeight)
    : Math.max(19, (13 * M.clientWidth) / M.clientHeight)
}

function installMapShadows() {
  const chunk = T.ShaderChunk.lights_fragment_begin
  const sample = chunk.split('\n').find(line => line.includes('getShadow( directionalShadowMap[ i ]'))
  if (!sample) return false
  const read = i =>
    'getShadow( directionalShadowMap[ ' +
    i +
    ' ], directionalLightShadows[ ' +
    i +
    ' ].shadowMapSize, directionalLightShadows[ ' +
    i +
    ' ].shadowBias, directionalLightShadows[ ' +
    i +
    ' ].shadowRadius, vDirectionalShadowCoord[ ' +
    i +
    ' ] )'
  // Only the first directional light emits light. The other two provide depth maps.
  const loop = 'for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ )'
  if (!chunk.includes(loop)) return false
  const singleSun = chunk.replace(loop, 'for ( int i = 0; i < 1; i ++ )')
  T.ShaderChunk.lights_fragment_begin = singleSun.replace(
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
R.shadowMap.enabled = true
R.shadowMap.autoUpdate = false
R.shadowMap.type = T.PCFSoftShadowMap
const supportsCascades = installMapShadows()
const cascadeSwitch = $('cascadeSwitch')
const shadowPreference = 'piment.cascades'
const mapLights = []
function configureShadows(enabled) {
  R.shadowMap.enabled = !lightMode
  const cascades = !lightMode && supportsCascades && enabled
  for (const light of mapLights) {
    S.remove(light)
    light.shadow.dispose()
  }
  mapLights.length = 0
  const resolutions = cascades ? [1024, 1024, 2048] : [2048]
  for (const resolution of resolutions) {
    const light = new T.DirectionalLight(0xffffff, 0)
    light.castShadow = !lightMode
    light.shadow.mapSize.set(resolution, resolution)
    light.shadow.autoUpdate = false
    light.shadow.bias = cascades ? -0.00002 : -0.00018
    mapLights.push(light)
    S.add(light)
  }
  cascadeSwitch.setAttribute('aria-checked', String(cascades))
  $('lightSwitch').setAttribute('aria-checked', String(lightMode))
  cascadeSwitch.disabled = lightMode || !supportsCascades
  $('shadowMode').textContent = lightMode
    ? 'Ombres au sol · Eau fixe'
    : cascades
      ? '3 cascades · Détail au zoom'
      : 'Mode classique · 1 seule passe'
  R.shadowMap.needsUpdate = true
}
let startWithCascades = true
try {
  startWithCascades = localStorage.getItem(shadowPreference) !== 'off'
} catch {
  // volontaire : préférences locales facultatives
}
configureShadows(startWithCascades)
$('lightSwitch').onclick = () => {
  lightMode = !lightMode
  try {
    localStorage.setItem('piment.graphics', lightMode ? 'light' : 'quality')
  } catch {
    // volontaire : préférences locales facultatives
  }
  clearTimeout(settleTimer)
  movingLight = false
  lastMotionFrame = slowFrames = 0
  motionPixels = 510000
  if (!lightMode) R.setPixelRatio(Math.min(devicePixelRatio, 2))
  configureShadows(startWithCascades)
  S.traverse(m => {
    if (m.userData.lightCount != null) m.count = lightMode ? m.userData.lightCount : m.instanceMatrix.count
    m.userData.switchContacts?.()
  })
  draw()
}
cascadeSwitch.onclick = () => {
  const enabled = mapLights.length === 1
  startWithCascades = enabled
  configureShadows(enabled)
  try {
    localStorage.setItem(shadowPreference, enabled ? 'on' : 'off')
  } catch {
    // volontaire : préférences locales facultatives
  }
  draw()
}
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
  const refresh = R.shadowMap.needsUpdate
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
    R.shadowMap.needsUpdate = true
  })
}
// Index actual triangles in XZ, including the adaptive road and water.
const floors = new WeakMap()
function groundBelow(mesh, x, z) {
  mesh.updateWorldMatrix(true, false)
  let g = mesh.geometry,
    p = g.attributes.position,
    idx = g.index
  if (!g.boundingBox) g.computeBoundingBox()
  let b = g.boundingBox,
    local = mesh.worldToLocal(new V(x, 0, z))
  x = local.x
  z = local.z
  if (x < b.min.x || x > b.max.x || z < b.min.z || z > b.max.z) return -Infinity
  let sx = 96 / Math.max(1e-8, b.max.x - b.min.x),
    sz = 96 / Math.max(1e-8, b.max.z - b.min.z)
  const ix = n => Math.min(95, Math.floor((n - b.min.x) * sx)),
    iz = n => Math.min(95, Math.floor((n - b.min.z) * sz))
  let grid = floors.get(g)
  if (!grid) {
    grid = Array.from({ length: 9216 }, () => [])
    for (let k = 0; k < (idx ? idx.count : p.count); k += 3) {
      let a = idx ? idx.getX(k) : k,
        c = idx ? idx.getX(k + 1) : k + 1,
        d = idx ? idx.getX(k + 2) : k + 2
      let X = p.getX(a),
        Z = p.getZ(a),
        u = p.getX(c) - X,
        v = p.getZ(c) - Z,
        r = p.getX(d) - X,
        s = p.getZ(d) - Z,
        det = u * s - v * r
      if (Math.abs(det) < 1e-13) continue
      let tri = { a, c, d, X, Z, u, v, r, s, det },
        right = ix(Math.max(X, p.getX(c), p.getX(d))),
        bottom = iz(Math.max(Z, p.getZ(c), p.getZ(d)))
      for (let j = iz(Math.min(Z, p.getZ(c), p.getZ(d))); j <= bottom; j++)
        for (let i = ix(Math.min(X, p.getX(c), p.getX(d))); i <= right; i++) grid[i + 96 * j].push(tri)
    }
    floors.set(g, grid)
  }
  let y = -Infinity
  for (let t of grid[ix(x) + 96 * iz(z)]) {
    let a = ((x - t.X) * t.s - (z - t.Z) * t.r) / t.det,
      b = ((z - t.Z) * t.u - (x - t.X) * t.v) / t.det
    if (a >= -1e-6 && b >= -1e-6 && a + b <= 1.000001)
      y = Math.max(y, (1 - a - b) * p.getY(t.a) + a * p.getY(t.c) + b * p.getY(t.d))
  }
  return isFinite(y) ? mesh.localToWorld(new V(x, y, z)).y : -Infinity
}
function protectCamera() {
  let pos = C.position,
    margin = Math.max(0.018, C.near * 2.5)
  let floor = custom ? -0.04 : -0.26
  function probe(mesh) {
    if (!mesh.visible || (!mesh.userData.surface && !mesh.userData.hd)) return
    for (let [dx, dz] of [
      [0, 0],
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      let y = (mesh.userData.hd ? (_, a, b) => mesh.userData.sample(a, b) : groundBelow)(
        mesh,
        pos.x + dx * C.near,
        pos.z + dz * C.near,
      )
      floor = Math.max(floor, mesh.userData.hd ? y * reliefRatio : y)
    }
  }
  S.traverse(probe)
  let lift = floor + margin - pos.y
  if (lift > 0) {
    pos.y += lift
    target.y += lift / reliefRatio
  }
}

const overlay = document.createElement('canvas'),
  pen = overlay.getContext('2d')
overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none'
M.append(overlay)
const target = new V(),
  initialPitch = Math.atan2(21, 25)
let pitch = initialPitch,
  tracks = [],
  drag = null,
  frame = 0,
  screenPaths = [],
  activePoint = null
// Resample by horizontal distance so pauses and dense GPX clusters have equal weight.
function modelRoad(line, draped) {
  if (line.length < 2) return line
  const length = [0]
  for (let j = 1; j < line.length; j++) {
    let a = line[j - 1],
      b = line[j]
    length.push(length[j - 1] + Math.hypot(b.x - a.x, b.z - a.z))
  }
  let end = length.at(-1)
  if (end < 0.004) return line
  let count = Math.min(80000, Math.max(4, Math.ceil(end / 0.005))),
    samples = [],
    j = 1
  for (let i = 0; i <= count; i++) {
    let d = (end * i) / count
    while (j < line.length - 1 && length[j] < d) j++
    let a = line[j - 1],
      b = line[j],
      t = (d - length[j - 1]) / (length[j] - length[j - 1] || 1)
    samples.push(a.clone().lerp(b, t))
  }
  // Symmetric filters with a wider vertical kernel to soften exaggerated grades.
  return samples.map((p, i) => {
    if (!i || i === count) return i ? line.at(-1) : line[0]
    let sum = new V(),
      wy = 0,
      wx = 0
    for (let k = -10; k <= 10; k++) {
      let q = samples[Math.max(0, Math.min(count, i + k))]
      let a = Math.exp((-k * k) / 10),
        b = Math.exp((-k * k) / 32)
      sum.x += q.x * a
      sum.z += q.z * a
      sum.y += q.y * b
      wx += a
      wy += b
    }
    sum.x /= wx
    sum.z /= wx
    sum.y /= wy
    if (draped) sum.y = Math.max(sum.y, p.y - 0.085)
    return sum
  })
}
function mapPoint(p) {
  if (!p || !custom) return p
  let best = Infinity,
    out = p
  for (let path of modelTracks)
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1],
        b = path[i],
        x = b.x - a.x,
        z = b.z - a.z
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * x + (p.z - a.z) * z) / (x * x + z * z || 1)))
      const r = (a.x + t * x - p.x) ** 2 + (a.z + t * z - p.z) ** 2
      if (r < best) {
        best = r
        out = a.clone().lerp(b, t)
      }
    }
  return out
}

let modelTracks = tracks
function resetView() {
  target.set(0, custom ? 1 : 0, 0)
  pitch = initialPitch
  angle = custom ? 0 : -0.28
  zoom = 1
  activePoint = null
  draw()
}

function queueDraw() {
  if (!frame)
    frame = requestAnimationFrame(() => {
      frame = 0
      draw()
    })
}
// Depth cue referenced to the orbit pivot so zooming never fogs the foreground.
// Layered atmospheric extinction in map mode. Keep the detail renderer independent.
// Same linear sky radiance for the dome and distant landscape, excluding the solar disk.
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
function varyFinish(obj, mat) {
  if (!mat?.isMeshStandardMaterial || mat.userData.varied || obj.geometry?.attributes.soilFinish) return
  mat.userData.varied = true
  if (mat.roughness === 1)
    mat.roughness = /sapin|pin|chene|erable|bouleau|herbes|haie|epinette/.test(obj.name)
      ? 0.94
      : /Tour|Atelier|Usine|Sommet/.test(obj.name)
        ? 0.83
        : 0.89
  const compile = mat.onBeforeCompile,
    key = mat.customProgramCacheKey()
  mat.customProgramCacheKey = () => key + '-finish'
  mat.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer)
    shader.vertexShader =
      'varying float finishDelta;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
 #ifdef USE_INSTANCING
 vec3 anchor=instanceMatrix[3].xyz;
 #else
 vec3 anchor=modelMatrix[3].xyz+position*.15;
 #endif
 finishDelta=.032*sin(dot(anchor,vec3(17.13,3.7,29.21)));
 `,
      )
    shader.fragmentShader =
      'varying float finishDelta;\n' +
      shader.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor=clamp(roughnessFactor+finishDelta,.04,1.)*.755;',
      )
  }
}
function prepareMist(scene) {
  const opacity = (scene.userData.mistOpacity ??= { value: 1 })
  scene.traverse(obj => {
    for (let mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (scene === S && !obj.userData.water) varyFinish(obj, mat)
      if (!mat?.fog || mat.userData.mistReady) continue
      mat.userData.mistReady = true
      const compile = mat.onBeforeCompile,
        key = mat.customProgramCacheKey()
      mat.customProgramCacheKey = () => key + (scene === S ? '-mapAir' : '-mist')
      mat.onBeforeCompile = function (shader, renderer) {
        compile.call(this, shader, renderer)
        if (scene === S) {
          if (mat.isMeshStandardMaterial && !obj.userData.water) {
            shader.fragmentShader = shader.fragmentShader.replace(
              '#include <opaque_fragment>',
              '// Broad reflected skylight and a tighter sun highlight.\n vec3 shineView=normalize(vViewPosition);\n vec3 shineRay=reflect(-shineView,normal);\n float skyFacing=smoothstep(-.18,.72,dot(shineRay,viewMatrix[1].xyz));\n float rim=pow(1.-clamp(dot(normal,shineView),0.,1.),3.);\n float gloss=1.-roughnessFactor;\n float day=smoothstep(-.06,.3,airSun.y);\n vec3 skyTint=mix(vec3(.97,.76,.55),vec3(.48,.74,1.),skyFacing);\n float softLight=0.;\n #if NUM_DIR_LIGHTS > 0\n softLight=pow(max(0.,dot(shineRay,directionalLights[0].direction)),5.);\n #endif\n outgoingLight+=2.1053125*(reflectedLight.directSpecular+reflectedLight.indirectSpecular);\n outgoingLight+=.475*day*gloss*(skyTint*(.038+.56*rim)*(.35+.65*skyFacing)+vec3(1.,.91,.72)*softLight*.26);\n#include <opaque_fragment>',
            )
          }
          shader.uniforms.airScale = opacity
          const airWeight = obj.userData.water ? '0.' : '1.'
          shader.uniforms.airSun = S.userData.airSun ??= { value: new V(0, 1, 0) }
          shader.vertexShader =
            'varying vec3 airRay;\n' +
            shader.vertexShader.replace(
              '#include <fog_vertex>',
              '#include <fog_vertex>\n airRay=mvPosition.xyz;',
            )
          shader.fragmentShader =
            clearAirGLSL() +
            'uniform vec3 airSun; varying vec3 airRay; uniform float airScale;\n' +
            shader.fragmentShader.replace('#include <fog_fragment>', '').replace(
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
 float transmission=exp(-2.99573227*pathM*extinction/40000.0);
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
          shader.fragmentShader.replace(
            '#include <fog_fragment>',
            T.ShaderChunk.fog_fragment.replace('fogColor, fogFactor', 'fogColor, fogFactor * mistStrength'),
          )
      }
    }
  })
}
function atmosphere(scene, cameraWidth) {
  if (!scene.userData.mistOpacity) prepareMist(scene)
  const unit = scene === S ? detailSpec?.unit || 0.001 : 1
  if (scene === S) scene.userData.mistOpacity.value = 1 / unit
  else {
    const grazing =
      1 - T.MathUtils.smoothstep(Math.abs(C.getWorldDirection((atmosphere.dir ??= new V())).y), 0.12, 0.72)
    scene.userData.mistOpacity.value = 0.48 - 0.16 * grazing
  }
  const haze = S.userData.haze
  if (!haze) return
  const sunward = Math.max(0, -C.getWorldDirection(haze.view).dot(haze.away))
  const glow = haze.low * (0.36 + 0.64 * sunward * sunward)
  if (!scene.fog) scene.fog = new T.Fog(0xc5e4ee, 1, 10)
  scene.fog.color.copy(haze.sky).lerp(haze.gold, glow * 0.66)
  if (scene !== S) {
    scene.fog.near = Math.max(C.near, 120)
    scene.fog.far = scene.fog.near + 1980 * (1 - 0.23 * glow)
  }
}
$('seeSun').onclick = () => {
  S.userData.sunView = !S.userData.sunView
  draw()
}
function draw() {
  setWaterTime()
  let w = M.clientWidth,
    h = M.clientHeight,
    f = roadBase() / zoom
  if (!w || !h) return
  fastTerrain.value = lightMode && movingLight
  fitLightBuffer(w, h)
  let ratio = R.getPixelRatio()
  if (overlay.width !== Math.floor(w * ratio) || overlay.height !== Math.floor(h * ratio)) {
    R.setSize(w, h, false)
    overlay.width = Math.floor(w * ratio)
    overlay.height = Math.floor(h * ratio)
    pen.setTransform(ratio, 0, 0, ratio, 0, 0)
  }
  C.left = -f / 2
  C.right = f / 2
  C.aspect = w / h
  C.fov = 10 + 14 * (1 - Math.pow(Math.max(zoom, 1), -0.57))
  if (S.userData.sunView && S.userData.sunZoom !== zoom) S.userData.sunView = false
  S.userData.sunZoom = zoom

  $('reliefChoices').hidden = !detailSpec?.land
  const sunButton = $('seeSun')

  sunButton.textContent = S.userData.sunView
    ? '↩ Retour à la carte'
    : sun.position.y <= 0
      ? '☾ Voir l’horizon'
      : '☀ Voir le soleil'

  let distance = f / (2 * C.aspect * Math.tan((C.fov * PI) / 360))
  C.far = distance + 75
  C.near = Math.max(0.004, distance * 0.005)
  C.updateProjectionMatrix()
  const focusHeight = new V(target.x, target.y * reliefRatio, target.z)
  C.position
    .set(distance * cos(pitch) * sin(angle), distance * sin(pitch), distance * cos(pitch) * cos(angle))
    .add(focusHeight)
  C.lookAt(focusHeight)
  marker.visible = false
  protectCamera()
  if (S.userData.sunView) {
    const dir = sun.position.clone().normalize()
    // Clear the lower solar limb in the preview only. Leave the orbit pivot intact.
    const sample = detailSpec?.land?.hd?.userData.sample
    const elevation = Math.max(0, Math.asin(dir.y)),
      az = Math.atan2(dir.x, dir.z)
    if (sample && elevation < 0.55) {
      const dx = sin(az),
        dz = cos(az),
        grade = Math.tan(elevation - 0.00465)
      let floor = C.position.y
      for (let r = 0; r < distance + 24; r += 0.025) {
        const y = sample(C.position.x + r * dx, C.position.z + r * dz) * reliefRatio
        if (Number.isFinite(y)) floor = Math.max(floor, y + 0.26 - r * grade)
      }
      C.position.y = floor
    }
    C.fov = 46
    C.updateProjectionMatrix()
    const tilt = elevation - Math.min(0.19, elevation + 0.05)
    C.lookAt(C.position.clone().add(new V(sin(az) * cos(tilt), sin(tilt), cos(az) * cos(tilt))))
  }
  alignMapShadows(focusHeight, f)
  atmosphere(S, f)
  R.render(S, C)
  if (!custom) {
    pen.clearRect(0, 0, w, h)
    for (const id of ['start', 'peak']) $(id).style.visibility = 'hidden'
    return
  }
  const proj = new T.Matrix4().multiplyMatrices(C.projectionMatrix, C.matrixWorldInverse),
    v = new V()
  function project(p) {
    v.set(p.x, p.y * reliefRatio, p.z).applyMatrix4(proj)
    return [((v.x + 1) * w) / 2, ((1 - v.y) * h) / 2]
  }
  pen.clearRect(0, 0, w, h)
  pen.lineJoin = 'round'
  pen.lineCap = 'round'
  pen.beginPath()
  screenPaths = []
  for (let track of modelTracks) {
    let arr = [],
      px,
      py
    for (let j = 0; j < track.length; j++) {
      let p = track[j],
        [x, y] = project(p)
      if (v.z < -1 || v.z > 1) {
        if (arr.length > 1) screenPaths.push(arr)
        arr = []
        px = py = undefined
        continue
      }
      if (j && j < track.length - 1 && (x - px) ** 2 + (y - py) ** 2 < 0.2) continue
      arr.push({ x, y, p, z: v.z })
      px = x
      py = y
    }
    if (arr.length > 1) screenPaths.push(arr)
  }
  renderRoad(w, h, f)
  let [mx, my] = project(mapPoint(activePoint || pts[0]))
  if (v.z >= -1 && v.z <= 1) {
    pen.beginPath()
    pen.arc(mx, my, 6, 0, tau)
    pen.fillStyle = '#ff4928'
    pen.fill()
    pen.lineWidth = 2.5
    pen.strokeStyle = 'white'
    pen.stroke()
  }
  for (let [id, p] of [
    ['start', pts[0]],
    ['peak', high],
  ]) {
    let [x, y] = project(mapPoint(p))
    $(id).style.cssText =
      'left:' +
      x +
      'px;top:' +
      (y - 22) +
      'px;visibility:' +
      (v.z < -1 || v.z > 1 || x < 0 || y < 0 || x > w || y > h ? 'hidden' : 'visible')
  }
  $('mag').textContent = zoom.toLocaleString('fr-CA', { maximumFractionDigits: 1 }) + '×'
}
function shift(dx, dy) {
  let unit = (C.right - C.left) / M.clientWidth
  let delta = new V().setFromMatrixColumn(C.matrixWorld, 0).multiplyScalar(dx * unit)
  delta.addScaledVector(new V().setFromMatrixColumn(C.matrixWorld, 1), -dy * unit)
  delta.y /= reliefRatio
  target.add(delta)
}
function magnify(factor, x = 0, y = 0) {
  let ray = new T.Raycaster(),
    surfaces = []

  S.traverse(m => {
    if (m.userData.surface) surfaces.push(m)
  })
  ray.setFromCamera(new T.Vector2((2 * x) / M.clientWidth, (-2 * y) / M.clientHeight), C)
  let focus = anchor(x + M.clientWidth / 2, y + M.clientHeight / 2, 12)
  if (!focus) {
    focus = ray.intersectObjects(surfaces, false)[0]?.point
    if (focus) focus.y /= reliefRatio
  }
  let old = zoom
  zoom = Math.max(0.5, Math.min(Math.max(2, roadBase() / (detailSpec.unit * 12)), zoom * factor))
  if (focus) {
    target.copy(focus)
    shift((-x * old) / zoom, (-y * old) / zoom)
  } else shift(x * (1 - old / zoom), y * (1 - old / zoom))
  draw()
}
function anchor(x, y, radius) {
  let best = radius * radius,
    point = null
  for (let list of screenPaths)
    for (let j = 1; j < list.length; j++) {
      let a = list[j - 1],
        b = list[j],
        dx = b.x - a.x,
        dy = b.y - a.y,
        t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)))
      let dist = (a.x + t * dx - x) ** 2 + (a.y + t * dy - y) ** 2
      if (dist < best) {
        best = dist
        point = a.p.clone().lerp(b.p, t)
      }
    }
  return point
}
let wheelFrame = 0,
  wheelDelta = 0,
  wheelX = 0,
  wheelY = 0
M.addEventListener(
  'wheel',
  e => {
    S.userData.sunView = false
    e.preventDefault()
    let box = M.getBoundingClientRect()
    const delta = Math.max(-320, Math.min(320, e.deltaY * (e.deltaMode ? 16 : 1)))
    const x = e.clientX - box.left - box.width / 2,
      y = e.clientY - box.top - box.height / 2
    if (!lightMode) return magnify(Math.exp(-delta * 0.0022), x, y)
    lightMotion()
    wheelDelta += delta
    wheelX = x
    wheelY = y
    if (!wheelFrame)
      wheelFrame = requestAnimationFrame(() => {
        wheelFrame = 0
        const factor = Math.exp(-Math.max(-640, Math.min(640, wheelDelta)) * 0.0022)
        wheelDelta = 0
        magnify(factor, wheelX, wheelY)
      })
  },
  { passive: false },
)
M.onpointerdown = e => {
  if (S.userData.sunView) {
    S.userData.sunView = false
    draw()
  }
  if (e.button > 1 || drag) return
  e.preventDefault()
  drag = { x: e.clientX, y: e.clientY, id: e.pointerId, pan: e.button === 1 || e.shiftKey }
  M.setPointerCapture(e.pointerId)
  M.style.cursor = drag.pan ? 'move' : 'grabbing'
}
M.onpointermove = e => {
  if (!drag || drag.id !== e.pointerId) return
  let dx = e.clientX - drag.x,
    dy = e.clientY - drag.y
  if (drag.pan) shift(-dx, -dy)
  else {
    angle -= dx * 0.007
    pitch = Math.max(0.055, Math.min(1.565, pitch + dy * 0.006))
  }
  drag.x = e.clientX
  drag.y = e.clientY
  lightMotion()
  queueDraw()
}
M.onpointerup =
  M.onpointercancel =
  M.onlostpointercapture =
    e => {
      if (drag?.id === e.pointerId) {
        drag = null
        M.style.cursor = 'grab'
      }
    }
M.onauxclick = e => e.preventDefault()
M.ondblclick = e => {
  let b = M.getBoundingClientRect(),
    p = anchor(e.clientX - b.left, e.clientY - b.top, 28)
  if (p) {
    target.copy(p)
    zoom *= 2
    draw()
  }
}
$('plus').onclick = () => magnify(1.5)
$('minus').onclick = () => magnify(1 / 1.5)
$('reset').onclick = resetView
const expandBtn = $('expand')
let exitTimer,
  ownFullscreen = false
function showExit() {
  if (!document.body.classList.contains('immersive')) return
  expandBtn.classList.add('showExit')
  clearTimeout(exitTimer)
  exitTimer = setTimeout(() => expandBtn.classList.remove('showExit'), 1550)
}
function immersive(on) {
  document.body.classList.toggle('immersive', on)
  expandBtn.title = on ? 'Quitter le plein écran (Échap)' : 'Plein écran'
  expandBtn.setAttribute('aria-label', expandBtn.title)
  expandBtn.setAttribute('aria-pressed', String(on))
  if (on) showExit()
  draw()
  requestAnimationFrame(draw)
}
function leaveView() {
  immersive(false)
  if (ownFullscreen && document.fullscreenElement)
    document.exitFullscreen().catch(() => {
      // volontaire : la vue intégrée reste utilisable
    })
  ownFullscreen = false
}
expandBtn.onclick = async () => {
  if (document.body.classList.contains('immersive')) return leaveView()
  immersive(true)
  if (document.fullscreenEnabled && !document.fullscreenElement) {
    try {
      await document.documentElement.requestFullscreen()
      ownFullscreen = true
    } catch {
      // volontaire : le navigateur peut refuser le plein écran
    }
  }
}
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && ownFullscreen) {
    ownFullscreen = false
    immersive(false)
  } else queueDraw()
})
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.body.classList.contains('immersive')) leaveView()
})
M.addEventListener('pointermove', e => {
  if (e.clientY < 95 && e.clientX > innerWidth - 150) showExit()
})
M.addEventListener('pointerdown', e => {
  if (e.pointerType === 'touch') showExit()
})
for (let type of ['pointerdown', 'pointermove', 'pointerup', 'dblclick', 'wheel'])
  expandBtn.addEventListener(type, e => e.stopPropagation())

setInterval(animateWater, 83)
reduceMotion.addEventListener('change', queueDraw)
window.onresize = draw
setRoadScale(14 / 24600, null, true, 0, 1 / 60)
draw()

// Profile handlers are installed by loadRide once a GPX is loaded.
let svg = document.querySelector('svg')
svg.onclick = e => {
  svg.onpointermove?.(e)
  if (activePoint) {
    target.copy(mapPoint(activePoint))
    zoom = Math.max(zoom, 5)
    pitch = 0.41
    draw()
  }
}
svg.title = 'Cliquer pour cadrer cette portion de la route'
let joined = false
function toggle() {
  $('edit').hidden = !$('edit').hidden
  $('card').hidden = !$('edit').hidden
}
$('create').onclick = () => {
  if ($('edit').hidden) toggle()
}
$('cancel').onclick = toggle
$('join').onclick = () => {
  joined = !joined
  $('join').textContent = joined ? 'Quitter la ride' : 'Rejoindre la ride　→'
  $('count').textContent = (joined ? 6 : 5) + ' / 8 cyclistes'
  $('people').lastElementChild.textContent = joined ? '+3' : '+2'
}
let speeds = [16, 21, 24, 28, 31, 35]
speeds.forEach((s, i) =>
  $('level').add(new Option((i ? '🌶️'.repeat(i) : '🫑') + ' ' + s + ' km/h', i, false, i == 3)),
)
$('edit').onsubmit = e => {
  e.preventDefault()
  let i = +$('level').value,
    s = speeds[i],
    m = Math.round((distanceKm * 60) / s)
  changeTime($('date').value)
  $('heat').textContent = (i ? '🌶️'.repeat(i) : '🫑') + ' ' + i + '/5'
  $('speed').textContent = s + ' km/h'
  $('duration').textContent = Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0')
  $('count').textContent = '1 / ' + $('places').value + ' cyclistes'
  $('people').innerHTML = '<i>Moi</i>'
  $('join').textContent = 'Modifier ma ride'
  $('join').onclick = toggle
  toggle()
}
