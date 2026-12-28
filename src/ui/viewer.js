import { state } from '../state.js'
import { T, V, PI, cos, sin, tau } from '../engine/math.js'
import { roads, shadows, world } from '../config.js'
import { installMapShadows, alignMapShadows } from '../engine/shadows.js'
import { protectCamera } from '../engine/camera.js'
import { atmosphere } from '../engine/atmosphere.js'

import {
  sun,
  waveTime,
  fastTerrain,
  mapLights,
  lightMode,
  reliefRatio,
  configureCanvas,
  setLightMode,
  setReliefRatio,
} from '../engine/context.js'
import { createCanvas } from './canvas.js'
configureCanvas(createCanvas)
try {
  setLightMode(localStorage.getItem('piment.graphics') !== 'quality')
} catch {
  // volontaire : préférences locales facultatives
}
const $ = id => document.getElementById(id)
const M = $('map')
state.S = new T.Scene()
state.C = new T.PerspectiveCamera(12, 1, 0.02, 500)
state.R = new T.WebGLRenderer({ antialias: !lightMode, alpha: true })
state.R.shadowMap.enabled = true
state.R.shadowMap.autoUpdate = false
state.R.shadowMap.type = T.PCFShadowMap
M.append(state.R.domElement)
state.R.setPixelRatio(lightMode ? 1 : Math.min(devicePixelRatio, 2))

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
  if (state.R.getPixelRatio() !== ratio) state.R.setPixelRatio(ratio)
}
state.S.add(new T.HemisphereLight(0xffffff, 0xb5caba, 1.8))
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')
// Trace streamlines in map coordinates once, then move the dashes on the GPU.
// Smooth a longitudinal potential inside each broad channel. Only wet
// neighbours exchange values, so islands and banks are insulating boundaries.
let lastRendered = 0
function setWaterTime() {
  lastRendered = performance.now()
  waveTime.value = reduceMotion.matches ? 0 : lastRendered * 0.001
}
let waterFrame
function scheduleWater() {
  if (!waterFrame && !document.hidden && !reduceMotion.matches && !lightMode && state.detailSpec?.land?.ink)
    waterFrame = requestAnimationFrame(animateWater)
}
function animateWater() {
  waterFrame = 0
  scheduleWater()
  if (lightMode) return
  if (document.hidden || reduceMotion.matches || frame || drag || performance.now() - lastRendered < 70)
    return
  if (!state.detailSpec?.land?.ink) return
  setWaterTime()

  state.R.render(state.S, state.C)
  state.R.autoClear = false
  state.R.render(roadScene, state.C)
  state.R.autoClear = true
}

// Periodic wave slopes and a broken crest mask, shared by every route.
function add(g, c, p) {
  let o = new T.Mesh(g, new T.MeshStandardMaterial({ color: c, flatShading: true }))
  o.position.copy(p)
  state.S.add(o)
  return o
}
// Empty start state: nothing is shown until the user imports a GPX (custom=true after loadRide).
state.distanceKm = 0
state.custom = false
state.extent = 19
state.pts = [new V(0, 0.5, 0)]
let marker = add(new T.SphereGeometry(0.21), 0xffffff, state.pts[0])
state.high = state.pts[0]
state.angle = -0.28
state.zoom = 1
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
  if (prevTracks !== state.modelTracks) {
    prevTracks = state.modelTracks
    let count = state.modelTracks.reduce((n, a) => n + a.length, 0)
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
        let half = (roads.halfWidthM * (state.detailSpec?.unit || 0) * (a.p.roadScale || 1) * w) / f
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
    ((0.002 + Math.min(0.12, (4 * f) / w)) * 2 * state.C.near) /
    state.C.position.distanceToSquared(state.target)
  state.R.autoClear = false
  state.R.render(roadScene, state.C)
  state.R.autoClear = true
}

state.detailSpec = null

state.reliefChoice = 4

function setRelief(value) {
  if (![1, 2, 4].includes(value)) value = 4
  state.reliefChoice = value
  const land = state.detailSpec?.land
  if (!land?.scene) return
  setReliefRatio(value / land.factor)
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
  state.R.shadowMap.needsUpdate = true
}
$('reliefChoices').onclick = e => {
  if (e.target.dataset.height) {
    setRelief(+e.target.dataset.height)
    draw()
  }
}
function setRoadScale(unit, land, valid, lo, vertical) {
  if (state.detailSpec?.land !== land) state.detailSpec?.land?.ink?.dispose()
  state.detailSpec = { unit, land, valid, lo, vertical }
  setReliefRatio(1)
  if (land) setRelief(state.reliefChoice)
}
function roadBase() {
  return state.custom
    ? Math.max(state.extent, (state.extent * 0.97 * M.clientWidth) / M.clientHeight)
    : Math.max(19, (13 * M.clientWidth) / M.clientHeight)
}

const supportsCascades = installMapShadows()
const cascadeSwitch = $('cascadeSwitch')
const shadowPreference = 'piment.cascades'

function configureShadows(enabled) {
  state.R.shadowMap.enabled = !lightMode
  const cascades = !lightMode && supportsCascades && enabled
  for (const light of mapLights) {
    state.S.remove(light)
    light.shadow.dispose()
  }
  mapLights.length = 0
  const resolutions = cascades ? shadows.cascades : shadows.single
  for (const resolution of resolutions) {
    const light = new T.DirectionalLight(0xffffff, 0)
    light.castShadow = !lightMode
    light.shadow.mapSize.set(resolution, resolution)
    light.shadow.autoUpdate = false
    light.shadow.bias = cascades ? -0.00002 : -0.00018
    mapLights.push(light)
    state.S.add(light)
  }
  cascadeSwitch.setAttribute('aria-checked', String(cascades))
  $('lightSwitch').setAttribute('aria-checked', String(lightMode))
  cascadeSwitch.disabled = lightMode || !supportsCascades
  $('shadowMode').textContent = lightMode
    ? 'Ombres au sol · Eau fixe'
    : cascades
      ? '3 cascades · Détail au zoom'
      : 'Mode classique · 1 seule passe'
  state.R.shadowMap.needsUpdate = true
}
let startWithCascades = true
try {
  startWithCascades = localStorage.getItem(shadowPreference) !== 'off'
} catch {
  // volontaire : préférences locales facultatives
}
configureShadows(startWithCascades)
$('lightSwitch').onclick = () => {
  setLightMode(!lightMode)
  try {
    localStorage.setItem('piment.graphics', lightMode ? 'light' : 'quality')
  } catch {
    // volontaire : préférences locales facultatives
  }
  clearTimeout(settleTimer)
  movingLight = false
  lastMotionFrame = slowFrames = 0
  motionPixels = 510000
  if (!lightMode) state.R.setPixelRatio(Math.min(devicePixelRatio, 2))
  configureShadows(startWithCascades)
  state.S.traverse(m => {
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
const overlay = document.createElement('canvas'),
  pen = overlay.getContext('2d')
overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none'
state.R.shadowMap.enabled = true
state.R.shadowMap.autoUpdate = false
state.R.shadowMap.type = T.PCFShadowMap
M.append(overlay)
state.target = new V()
const initialPitch = Math.atan2(21, 25)
state.pitch = initialPitch
state.tracks = []
let drag = null
let frame = 0
let screenPaths = []
state.activePoint = null
// Resample by horizontal distance so pauses and dense GPX clusters have equal weight.
function mapPoint(p) {
  if (!p || !state.custom) return p
  let best = Infinity,
    out = p
  for (let path of state.modelTracks)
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

state.modelTracks = state.tracks
function resetView() {
  state.target.set(0, state.custom ? 1 : 0, 0)
  state.pitch = initialPitch
  state.angle = state.custom ? 0 : -0.28
  state.zoom = 1
  state.activePoint = null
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
$('seeSun').onclick = () => {
  state.S.userData.sunView = !state.S.userData.sunView
  draw()
}
M.addEventListener('keydown', e => {
  if (e.target !== M || e.altKey || e.metaKey || e.ctrlKey) return
  switch (e.key) {
    case 'ArrowLeft':
      state.angle -= 0.12
      break
    case 'ArrowRight':
      state.angle += 0.12
      break
    case 'ArrowUp':
      state.pitch = Math.min(1.565, state.pitch + 0.08)
      break
    case 'ArrowDown':
      state.pitch = Math.max(0.055, state.pitch - 0.08)
      break
    case '+':
    case '=':
      e.preventDefault()
      return magnify(1.25)
    case '-':
      e.preventDefault()
      return magnify(0.8)
    case 'Home':
      e.preventDefault()
      return $('reset').click()
    default:
      return
  }
  e.preventDefault()
  queueDraw()
})
const exportButton = $('exportMap')
for (const type of ['pointerdown', 'pointermove', 'pointerup', 'dblclick', 'wheel'])
  exportButton.addEventListener(type, e => e.stopPropagation())
let exporting = false
exportButton.onclick = () => {
  const original = state.R.getPixelRatio()
  const canvas = document.createElement('canvas')
  try {
    exporting = true
    state.R.setPixelRatio(
      Math.min(
        2,
        4096 / Math.max(M.clientWidth, M.clientHeight),
        Math.sqrt(8000000 / (M.clientWidth * M.clientHeight)),
      ),
    )
    draw()
    canvas.width = overlay.width
    canvas.height = overlay.height
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fffefa'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(state.R.domElement, 0, 0)
    ctx.drawImage(overlay, 0, 0)
    ctx.fillStyle = '#fffefa'
    ctx.fillRect(0, canvas.height - 30, canvas.width, 30)
    ctx.fillStyle = '#15383c'
    ctx.font = '14px sans-serif'
    ctx.fillText(
      'Piment · © contributeurs OpenStreetMap · ESA WorldCover · Québec · Mapzen · darktreetools.github.io/Piment-site/credits.html',
      10,
      canvas.height - 10,
      canvas.width - 20,
    )
  } finally {
    exporting = false
    state.R.setPixelRatio(original)
    draw()
  }
  canvas.toBlob(blob => {
    if (!blob) {
      $('notice').textContent = 'Export PNG impossible'
      $('notice').hidden = false
      return
    }
    const link = document.createElement('a')
    link.download = 'piment.png'
    link.href = URL.createObjectURL(blob)
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  })
}
function draw() {
  scheduleWater()
  setWaterTime()
  let w = M.clientWidth,
    h = M.clientHeight,
    f = roadBase() / state.zoom
  if (!w || !h) return
  fastTerrain.value = lightMode && movingLight
  if (!exporting) fitLightBuffer(w, h)
  let ratio = state.R.getPixelRatio()
  if (overlay.width !== Math.floor(w * ratio) || overlay.height !== Math.floor(h * ratio)) {
    state.R.setSize(w, h, false)
    overlay.width = Math.floor(w * ratio)
    overlay.height = Math.floor(h * ratio)
    pen.setTransform(ratio, 0, 0, ratio, 0, 0)
  }
  state.C.left = -f / 2
  state.C.right = f / 2
  state.C.aspect = w / h
  state.C.fov = 10 + 14 * (1 - Math.pow(Math.max(state.zoom, 1), -0.57))
  if (state.S.userData.sunView && state.S.userData.sunZoom !== state.zoom) state.S.userData.sunView = false
  state.S.userData.sunZoom = state.zoom

  $('reliefChoices').hidden = !state.detailSpec?.land
  const sunButton = $('seeSun')

  sunButton.textContent = state.S.userData.sunView
    ? '↩ Retour à la carte'
    : sun.position.y <= 0
      ? '☾ Voir l’horizon'
      : '☀ Voir le soleil'

  let distance = f / (2 * state.C.aspect * Math.tan((state.C.fov * PI) / 360))
  state.C.far = distance + 75
  state.C.near = Math.max(0.004, distance * 0.005)
  state.C.updateProjectionMatrix()
  const focusHeight = new V(state.target.x, state.target.y * reliefRatio, state.target.z)
  state.C.position
    .set(
      distance * cos(state.pitch) * sin(state.angle),
      distance * sin(state.pitch),
      distance * cos(state.pitch) * cos(state.angle),
    )
    .add(focusHeight)
  state.C.lookAt(focusHeight)
  marker.visible = false
  protectCamera()
  if (state.S.userData.sunView) {
    const dir = sun.position.clone().normalize()
    // Clear the lower solar limb in the preview only. Leave the orbit pivot intact.
    const sample = state.detailSpec?.land?.hd?.userData.sample
    const elevation = Math.max(0, Math.asin(dir.y)),
      az = Math.atan2(dir.x, dir.z)
    if (sample && elevation < 0.55) {
      const dx = sin(az),
        dz = cos(az),
        grade = Math.tan(elevation - 0.00465)
      let floor = state.C.position.y
      for (let r = 0; r < distance + 24; r += 0.025) {
        const y = sample(state.C.position.x + r * dx, state.C.position.z + r * dz) * reliefRatio
        if (Number.isFinite(y)) floor = Math.max(floor, y + 0.26 - r * grade)
      }
      state.C.position.y = floor
    }
    state.C.fov = 46
    state.C.updateProjectionMatrix()
    const tilt = elevation - Math.min(0.19, elevation + 0.05)
    state.C.lookAt(state.C.position.clone().add(new V(sin(az) * cos(tilt), sin(tilt), cos(az) * cos(tilt))))
  }
  alignMapShadows(focusHeight, f)
  atmosphere(state.S)
  state.R.render(state.S, state.C)
  if (!state.custom) {
    pen.clearRect(0, 0, w, h)
    for (const id of ['start', 'peak']) $(id).style.visibility = 'hidden'
    return
  }
  const proj = new T.Matrix4().multiplyMatrices(state.C.projectionMatrix, state.C.matrixWorldInverse),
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
  for (let track of state.modelTracks) {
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
  let [mx, my] = project(mapPoint(state.activePoint || state.pts[0]))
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
    ['start', state.pts[0]],
    ['peak', state.high],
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
  $('mag').textContent = state.zoom.toLocaleString('fr-CA', { maximumFractionDigits: 1 }) + '×'
}
function shift(dx, dy) {
  let unit = (state.C.right - state.C.left) / M.clientWidth
  let delta = new V().setFromMatrixColumn(state.C.matrixWorld, 0).multiplyScalar(dx * unit)
  delta.addScaledVector(new V().setFromMatrixColumn(state.C.matrixWorld, 1), -dy * unit)
  delta.y /= reliefRatio
  state.target.add(delta)
}
function magnify(factor, x = 0, y = 0) {
  let ray = new T.Raycaster(),
    surfaces = []

  state.S.traverse(m => {
    if (m.userData.surface) surfaces.push(m)
  })
  ray.setFromCamera(new T.Vector2((2 * x) / M.clientWidth, (-2 * y) / M.clientHeight), state.C)
  let focus = anchor(x + M.clientWidth / 2, y + M.clientHeight / 2, 12)
  if (!focus) {
    focus = ray.intersectObjects(surfaces, false)[0]?.point
    if (focus) focus.y /= reliefRatio
  }
  let old = state.zoom
  state.zoom = Math.max(
    0.5,
    Math.min(Math.max(2, roadBase() / (state.detailSpec.unit * 12)), state.zoom * factor),
  )
  if (focus) {
    state.target.copy(focus)
    shift((-x * old) / state.zoom, (-y * old) / state.zoom)
  } else shift(x * (1 - old / state.zoom), y * (1 - old / state.zoom))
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
    state.S.userData.sunView = false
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
  if (state.S.userData.sunView) {
    state.S.userData.sunView = false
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
    state.angle -= dx * 0.007
    state.pitch = Math.max(0.055, Math.min(1.565, state.pitch + dy * 0.006))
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
    state.target.copy(p)
    state.zoom *= 2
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

document.addEventListener('visibilitychange', scheduleWater)
reduceMotion.addEventListener('change', scheduleWater)
reduceMotion.addEventListener('change', queueDraw)
window.onresize = draw
setRoadScale(world.span / 24600, null, true, 0, 1 / 60)
draw()

// Profile handlers are installed by loadRide once a GPX is loaded.
const svg = $('area').ownerSVGElement
svg.onclick = e => {
  svg.onpointermove?.(e)
  if (state.activePoint) {
    state.target.copy(mapPoint(state.activePoint))
    state.zoom = Math.max(state.zoom, 5)
    state.pitch = 0.41
    draw()
  }
}
svg.title = 'Cliquer pour cadrer cette portion de la route'
export {
  $,
  sun,
  draw,
  marker,
  setRoadScale,
  initialPitch,
  mapPoint,
  lightMode,
  setRelief,
  fastTerrain,
  waveTime,
  mapLights,
  reliefRatio,
  roadBase,
  svg,
}
