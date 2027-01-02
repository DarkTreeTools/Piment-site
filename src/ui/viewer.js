import { nearestRouteSegment } from '../world/nearest-route.js'
import { state } from '../state.js'
import { createProfiler } from './profiler.js'
import { pickSurface } from '../engine/surface-bvh.js'
import { updateSectors } from '../engine/sectors.js'
import { contour } from '../world/contour.js'
import { bankField, updateBank } from '../engine/bank.js'
import { releaseResources } from '../engine/scene.js'
import { updateClouds, releaseCloudBuffers } from '../engine/clouds.js'
import { T, V, PI, cos, sin, tau } from '../engine/math.js'
import { updateHorizons, invalidateHorizons, releaseHorizons } from '../engine/gtao.js'
import { createRenderer } from '../engine/hdr.js'
import { updateRoad } from '../engine/route-overlay.js'
import { shadows, world } from '../config.js'
import { installMapShadows, alignMapShadows, refreshTerrainShadows } from '../engine/shadows.js'
import { protectCamera } from '../engine/camera.js'
import { atmosphere } from '../engine/atmosphere.js'

import {
  aoEnabled,
  sun,
  waveTime,
  waterWind,
  mapLights,
  reliefRatio,
  configureCanvas,
  setReliefRatio,
} from '../engine/context.js'
import { createCanvas } from './canvas.js'
configureCanvas(createCanvas)
const $ = id => document.getElementById(id)
const M = $('map')
state.S = new T.Scene()
state.C = new T.PerspectiveCamera(12, 1, 0.02, 500)
state.R = createRenderer()
state.R.shadowMap.enabled = true
state.R.shadowMap.autoUpdate = false
// Le filtre PCSS lit les profondeurs brutes de chaque cascade.
state.R.shadowMap.type = T.BasicShadowMap
// WebGL destroys the old depth maps on loss. Detach the old targets before
// Three rebuilds its renderer, so it cannot delete them in the next context.
state.R.domElement.addEventListener('webglcontextlost', () => {
  for (const light of mapLights) {
    light.shadow.map?.dispose()
    light.shadow.map = null
  }
  releaseHorizons()
  releaseResources(state.S)
  bankField.value?.dispose()
  releaseCloudBuffers()
  state.detailSpec?.land?.ink?.dispose()
})
state.R.domElement.addEventListener('webglcontextrestored', () => {
  state.R.shadowMap.needsUpdate = true
  invalidateHorizons()
  queueDraw()
})
M.append(state.R.domElement)
state.R.setPixelRatio(Math.min(devicePixelRatio, 2))

state.S.add(new T.HemisphereLight(0xffffff, 0xb5caba, 1.8))
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')
const fpsToggle = $('fpsToggle'),
  meter = $('fpsMeter')
let fpsTimer,
  fpsStart,
  frames = 0,
  lastStamp
function resetMeter() {
  clearInterval(fpsTimer)
  frames = 0
  lastStamp = null
  meter.textContent = '— FPS'
  if (meter.hidden || document.hidden) return
  fpsStart = performance.now()
  fpsTimer = setInterval(() => {
    const now = performance.now()
    meter.textContent = Math.round((1000 * frames) / (now - fpsStart)) + ' FPS'
    frames = 0
    fpsStart = now
  }, 1000)
}
fpsToggle.onclick = () => {
  meter.hidden = !meter.hidden
  fpsToggle.setAttribute('aria-pressed', String(!meter.hidden))
  fpsToggle.textContent = meter.hidden ? 'Afficher les FPS' : 'Masquer les FPS'
  resetMeter()
}
document.addEventListener('visibilitychange', resetMeter)
function renderMap() {
  if (profiler.allow('water')) state.detailSpec?.land?.ink?.userData.dye?.update(waveTime.value)
  state.R.render(state.S, state.C)
  if (meter.hidden || document.hidden) return
  const stamp = document.timeline.currentTime
  if (stamp !== lastStamp) frames++
  lastStamp = stamp
}
const motion = $('cloudMotion'),
  toggle = $('cloudToggle'),
  wind = $('windSpeed')
let enabled = !reduceMotion.matches
let windTime = 0,
  lastTick = 0,
  lastRendered = 0,
  ambientFrame = 0
function movingClouds() {
  return profiler.allow('clouds') && enabled && +wind.value > 0 && +$('cloudAmount').value > 0 && state.detailSpec?.land?.frame?.tracks
}
function refreshMotion() {
  toggle.textContent = enabled ? 'Mettre en pause' : 'Reprendre'
  toggle.setAttribute('aria-pressed', String(enabled))
  $('windValue').textContent = wind.value.replace('.', ',') + '×'
  lastTick = performance.now()
  scheduleAmbient()
}
toggle.onclick = () => {
  enabled = !enabled
  refreshMotion()
}
wind.oninput = refreshMotion
$('shadowStrength').oninput = () => {
  $('shadowValue').textContent = $('shadowStrength').value + ' %'
  queueDraw()
}
$('highShadowStrength').oninput = () => {
  $('highShadowValue').textContent = $('highShadowStrength').value + ' %'
  queueDraw()
}
reduceMotion.addEventListener('change', () => {
  enabled = !reduceMotion.matches
  refreshMotion()
})
function updateTime() {
  const now = performance.now()
  if (lastTick && !document.hidden) {
    const dt = Math.min(250, now - lastTick) * 0.001 * Number(wind.value)
    if (movingClouds()) windTime += dt
    if (!reduceMotion.matches) {
      waterWind.value.x += .038 * dt
      waterWind.value.y -= .016 * dt
    }
  }
  lastTick = lastRendered = now
  waveTime.value = reduceMotion.matches ? 0 : now * 0.001
}
function scheduleAmbient() {
  if (
    !ambientFrame &&
    !document.hidden &&
    (movingClouds() || (!reduceMotion.matches && state.detailSpec?.land?.ink))
  )
    ambientFrame = requestAnimationFrame(animateAmbient)
}
function refreshClouds() {
  updateClouds(
    state.R,
    state.C,
    state.S.userData.airSun.value,
    profiler.allow('clouds') ? +$('cloudAmount').value / 100 : 0,
    state.detailSpec?.land,
    windTime,
    +$('shadowStrength').value / 100,
    +$('highShadowStrength').value / 100,
  )
}
// Une seule boucle pour l'eau et les nuages. La navigation garde sa cadence normale.
function animateAmbient() {
  ambientFrame = 0
  scheduleAmbient()
  if (!ambientFrame || frame || drag || performance.now() - lastRendered < 65) return
  profiler.measure('Repos', renderAmbient)
}
function renderAmbient() {
  updateTime()
  if (movingClouds()) refreshClouds()
  renderMap()
}
const profiler = createProfiler(queueDraw)
refreshMotion()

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
state.detailSpec = null

state.reliefChoice = 2

function setRelief(value) {
  pendingZoom = null
  if (![1, 2, 4].includes(value)) value = 4
  state.reliefChoice = value
  const land = state.detailSpec?.land
  if (!land?.scene) return
  setReliefRatio(value / land.factor)
  land.scene.scale.y = reliefRatio
  projectedRoute.tracks = null
  land.scene.userData.fitDeckProfile?.(reliefRatio, 4 / land.factor)
  land.scene.userData.fitBridgeFrames?.(reliefRatio, 4 / land.factor)
  // Change the height of the bases without stretching trees and buildings.
  land.scene.traverse(m => {
    if (!m.isInstancedMesh || !m.name.startsWith('Biome ·')) return
    m.geometry.scale(1, (m.userData.lastRatio || 1) / reliefRatio, 1)
    m.alternate?.scale(1, (m.userData.lastRatio || 1) / reliefRatio, 1)
    m.userData.lastRatio = reliefRatio
    m.boundingSphere = null
  })
  for (let b of $('reliefChoices').querySelectorAll('button'))
    b.setAttribute('aria-pressed', String(+b.dataset.height === value))
  state.R.shadowMap.needsUpdate = true
}
const aoToggle = $('aoToggle')
const hydroToggle = $('hydroToggle')
const hydroDebug = state.S.userData.hydroDebug = { value: false }
hydroToggle.onclick = () => {
  hydroDebug.value = !hydroDebug.value
  hydroToggle.setAttribute('aria-pressed', String(hydroDebug.value))
  hydroToggle.textContent = hydroDebug.value ? '🟢 Rivière · 🔴 Lac' : 'Hydro · diagnostic'
  draw()
}
const guides = $('fadeGuides')
let guideCache
guides.ontoggle = guides.oninput = () => draw()
function drawGuides(land, project) {
  const margin = +$('clearRadius').value
  const width = Math.min(60 - margin, +$('fadeWidth').value)
  const key = margin + '/' + width
  if (guideCache?.land !== land || guideCache.key !== key) {
    $('clearValue').textContent = margin + ' %'
    $('fadeValue').textContent = width + ' %'
    const selected = land.frame.selected
    $('fadeTotal').textContent =
      'Bleu à ' + (margin + width) + ' % · ' + (selected ? 'Paysage à 60 %' : 'Terrain local')
    $('fadeTotal').title = selected
      ? selected.size + ' emplacements de tuiles pour le relief et la carte vectorielle'
      : ''
    const lines = [margin, margin + width].map(percent =>
      contour(state.modelTracks, land, world.span, percent, bankField.value?.image),
    )
    guideCache = { land, key, lines }
  }
  pen.save()
  guideCache.lines.forEach((loops, i) => {
    for (const loop of loops) {
      let dashed
      pen.beginPath()
      const stroke = () => {
        pen.lineWidth = 4
        pen.strokeStyle = '#ffffffbc'
        pen.stroke()
        pen.lineWidth = 2
        pen.strokeStyle = i ? '#005bff' : '#ed0020'
        pen.stroke()
      }
      for (let j = 1; j < loop.length; j++) {
        const outside = loop[j].outside || loop[j - 1].outside
        if (outside !== dashed) {
          if (j > 1) stroke()
          dashed = outside
          pen.setLineDash(dashed ? [6, 6] : [])
          pen.beginPath()
          pen.moveTo(...project(loop[j - 1]))
        }
        pen.lineTo(...project(loop[j]))
      }
      stroke()
    }
  })
  pen.restore()
}
aoToggle.onclick = () => {
  aoEnabled.value = !aoEnabled.value
  aoToggle.setAttribute('aria-pressed', String(aoEnabled.value))
  aoToggle.textContent = aoEnabled.value ? 'AO ON' : 'AO OFF'
  draw()
}
$('reliefChoices').onclick = e => {
  if (e.target.dataset.height) {
    setRelief(+e.target.dataset.height)
    draw()
  }
}
function setRoadScale(unit, land, valid, lo, vertical) {
  pendingZoom = null
  projectedPoints.length = 0
  projectedRoute.tracks = null
  guideCache = null
  if (state.detailSpec?.land !== land) state.detailSpec?.land?.ink?.dispose()
  state.detailSpec = { unit, land, valid, lo, vertical }
  if (land?.defaultRelief) state.reliefChoice = land.defaultRelief
  setReliefRatio(1)
  if (land) setRelief(state.reliefChoice)
}
function roadBase() {
  return state.custom
    ? Math.max(state.extent, (state.extent * 0.97 * M.clientWidth) / M.clientHeight)
    : Math.max(19, (13 * M.clientWidth) / M.clientHeight)
}

installMapShadows()
for (const resolution of shadows.cascades) {
  const light = new T.DirectionalLight(0xffffff, 0)
  light.castShadow = true
  light.shadow.mapSize.set(resolution, resolution)
  light.shadow.autoUpdate = false
  mapLights.push(light)
  state.S.add(light)
}
state.R.shadowMap.needsUpdate = true
const overlay = document.createElement('canvas'),
  pen = overlay.getContext('2d')
overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none'
state.R.shadowMap.enabled = true
state.R.shadowMap.autoUpdate = false
M.append(overlay)
state.target = new V()
const initialPitch = Math.atan2(21, 25)
state.pitch = initialPitch
state.tracks = []
let drag = null
let frame = 0
const screenPaths = [],
  projectedPoints = []
const projectedRoute = { matrix:new T.Matrix4(), tracks:null }
state.activePoint = null

// Profile hover, lighting changes and terrain morphs can redraw the same view.
// The route depends on the camera, the viewport and the fitted deck heights.
function projectRoute(proj, w, h, f, projectIntoView) {
  const previous = projectedRoute
  if (previous.tracks === state.modelTracks && previous.width === w &&
      previous.height === h && previous.span === f && previous.matrix.equals(proj)) return
  screenPaths.length = 0
  let used = 0
  for (let track of state.modelTracks) {
    let arr = [],
      px,
      py
    for (let j = 0; j < track.length; j++) {
      const p = track[j], v = projectIntoView(p), { x, y } = v
      if (v.z < -1 || v.z > 1) {
        if (arr.length > 1) screenPaths.push(arr)
        if (arr.length) arr = []
        px = py = undefined
        continue
      }
      if (j && j < track.length - 1 && (x - px) ** 2 + (y - py) ** 2 < 0.2) continue
      const point = (projectedPoints[used++] ??= {})
      point.x = x
      point.y = y
      point.p = p
      point.z = v.z
      point.split = 0
      arr.push(point)
      px = x
      py = y
    }
    if (arr.length > 1) screenPaths.push(arr)
  }
  updateRoad(w, h, f, screenPaths)
  previous.matrix.copy(proj)
  previous.width = w
  previous.height = h
  previous.span = f
  previous.tracks = state.modelTracks
}

// La caméra ne change pas le segment le plus proche. Relire ses hauteurs
// pour suivre les ajustements de tablier quand le relief change.
const nearestSegments = new WeakMap()
function mapPoint(p) {
  if (!p || !state.custom) return p
  const hit = nearestSegments.get(p)
  if (hit && hit.tracks === state.modelTracks && hit.x === p.x && hit.z === p.z)
    return hit.a.clone().lerp(hit.b, hit.t)
  const segment = nearestRouteSegment(state.modelTracks, p)
  if (!segment) return p
  nearestSegments.set(p, { tracks: state.modelTracks, x: p.x, z: p.z, ...segment })
  return segment.a.clone().lerp(segment.b, segment.t)
}

state.modelTracks = state.tracks
let pendingZoom = null
function resetView() {
  pendingZoom = null
  state.target.set(0, state.custom ? 1 : 0, 0)
  state.pitch = initialPitch
  state.angle = state.custom ? 0 : -0.28
  state.zoom = 1
  state.activePoint = null
  draw()
}

function queueDraw() {
  if (!frame)
    frame = requestAnimationFrame(time => {
      frame = 0
      if (pendingZoom) {
        advanceZoom(time)
        if (pendingZoom) queueDraw()
      }
      draw()
    })
}
// Depth cue referenced to the orbit pivot so zooming never fogs the foreground.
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
exportButton.onclick = () => {
  const original = state.R.getPixelRatio()
  const canvas = document.createElement('canvas')
  try {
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
function fieldOfView(zoom) {
  return 10 + 14 * (1 - Math.pow(Math.max(zoom, 1), -0.57))
}
function draw() {
  return profiler.measure('Vue', drawView)
}
function drawView() {
  scheduleAmbient()
  updateTime()
  let w = M.clientWidth,
    h = M.clientHeight,
    f = roadBase() / state.zoom
  if (!w || !h) return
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
  state.C.fov = fieldOfView(state.zoom)

  aoToggle.hidden = !state.detailSpec?.land
  hydroToggle.hidden = aoToggle.hidden
  motion.hidden = guides.hidden = aoToggle.hidden
  const margin = +$('clearRadius').value
  $('fadeWidth').max = Math.min(20, 60 - margin)
  updateBank(state.detailSpec?.land, margin, +$('fadeWidth').value)
  $('reliefChoices').hidden = !state.detailSpec?.land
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
  alignMapShadows(focusHeight, state.detailSpec?.land?.featureMask?.select ? undefined : f)
  atmosphere(state.S, focusHeight)
  if (!state.custom) {
    renderMap()
    pen.clearRect(0, 0, w, h)
    for (const id of ['start', 'peak']) $(id).style.visibility = 'hidden'
    return
  }
  state.C.userData.focusDistance=state.C.position.distanceTo(focusHeight)
  state.C.updateMatrixWorld()
  refreshClouds()
  if (updateSectors(state.detailSpec?.land, state.C, state.R.shadowMap.needsUpdate, state.R.domElement.height)) {
    invalidateHorizons()
    // The renderer and each cascade cache depth independently. A new LOD
    // changes the shadow casters even when the light cameras have not moved.
    refreshTerrainShadows(state.detailSpec.land)
  }
  const lod=state.detailSpec?.land?.lod
  if (lod?.moving || lod?.nearPending || lod?.pending) queueDraw()
  profiler.filterSectors()
  const proj = new T.Matrix4().multiplyMatrices(state.C.projectionMatrix, state.C.matrixWorldInverse),
    v = new V()
  function projectIntoView(p) {
    v.set(p.x, p.y * reliefRatio, p.z).applyMatrix4(proj)
    v.x = ((v.x + 1) * w) / 2
    v.y = ((1 - v.y) * h) / 2
    return v
  }
  function project(p) {
    projectIntoView(p)
    return [v.x, v.y]
  }
  pen.clearRect(0, 0, w, h)
  pen.lineJoin = 'round'
  pen.lineCap = 'round'
  pen.beginPath()
  projectRoute(proj, w, h, f, projectIntoView)
  if (guides.open && !guides.hidden) drawGuides(state.detailSpec.land, project)
  updateHorizons(state.R, state.S, state.C, state.detailSpec?.land)
  renderMap()
  profiler.drawTiles(pen,projectIntoView)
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
function zoomFocus(x, y) {
  let ray = new T.Raycaster(),
    surfaces = []

  state.S.traverse(m => {
    if (m.userData.surface) surfaces.push(m)
  })
  ray.setFromCamera(new T.Vector2((2 * x) / M.clientWidth, (-2 * y) / M.clientHeight), state.C)
  let focus = anchor(x + M.clientWidth / 2, y + M.clientHeight / 2, 12)
  if (!focus) {
    focus = pickSurface(ray, surfaces)
    if (focus) focus.y /= reliefRatio
  }
  return focus
}
function limitZoom(value) {
  return Math.max(0.5, Math.min(Math.max(2, roadBase() / (state.detailSpec.unit * 12)), value))
}
function magnify(factor) {
  pendingZoom = null
  const focus = zoomFocus(0, 0)
  state.zoom = limitZoom(state.zoom * factor)
  if (focus) state.target.copy(focus)
  draw()
}
function advanceZoom(time) {
  const motion = pendingZoom
  const old = state.zoom
  const remaining = Math.log(motion.goal / old)
  if (!remaining) {
    pendingZoom = null
    return
  }
  const dt = motion.time == null ? 16 : Math.max(1, time - motion.time)
  motion.time = time
  const tail = Math.exp(-dt / 60)
  const done = reduceMotion.matches || Math.abs(remaining * tail) < 0.0003
  const next = done ? motion.goal : old * Math.exp(remaining * (1 - tail))
  const { x, y } = motion
  if (motion.focus === undefined) motion.focus = zoomFocus(x, y) ?? null
  const focus = motion.focus
  if (focus) {
    // Conserver la projection du point visé pendant le changement de focale.
    const back = new V().setFromMatrixColumn(state.C.matrixWorld, 2)
    const offset = state.target.clone().sub(focus)
    offset.y *= reliefRatio
    const depth = offset.dot(back)
    const distance = zoom =>
      roadBase() / (2 * zoom * state.C.aspect * Math.tan((fieldOfView(zoom) * PI) / 360))
    const nextDepth = done ? 0 : depth * tail
    const ratio = ((old / next) * (1 + nextDepth / distance(next))) / (1 + depth / distance(old))
    offset.addScaledVector(back, -depth).multiplyScalar(ratio).addScaledVector(back, nextDepth)
    offset.y /= reliefRatio
    state.target.copy(focus).add(offset)
  } else shift(x * (1 - old / next), y * (1 - old / next))
  state.zoom = next
  if (done) pendingZoom = null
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
M.addEventListener(
  'wheel',
  e => {
    e.preventDefault()
    let box = M.getBoundingClientRect()
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? box.height : 1
    const delta = Math.max(-320, Math.min(320, e.deltaY * unit))
    if (!delta) return
    const x = e.clientX - box.left - box.width / 2,
      y = e.clientY - box.top - box.height / 2
    if (!pendingZoom || (pendingZoom.goal - state.zoom) * delta > 0) {
      pendingZoom = { goal: state.zoom, x, y }
    }
    if (pendingZoom.x !== x || pendingZoom.y !== y) {
      Object.assign(pendingZoom, { x, y, focus: undefined })
    }
    pendingZoom.goal = limitZoom(pendingZoom.goal * Math.exp(-delta * 0.0022))
    queueDraw()
  },
  { passive: false },
)
M.onpointerdown = e => {
  if (e.button > 1 || drag) return
  pendingZoom = null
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
  pendingZoom = null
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
  pendingZoom = null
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

document.addEventListener('visibilitychange', () => {
  cancelAnimationFrame(ambientFrame)
  ambientFrame = 0
  lastTick = performance.now()
  scheduleAmbient()
})
reduceMotion.addEventListener('change', queueDraw)
window.onresize = () => {
  pendingZoom = null
  draw()
}
setRoadScale(world.span / 24600, null, true, 0, 1 / 60)
draw()

// Profile handlers are installed by loadRide once a GPX is loaded.
const svg = $('area').ownerSVGElement
svg.onclick = e => {
  pendingZoom = null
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
  setRelief,
  waveTime,
  mapLights,
  reliefRatio,
  roadBase,
  svg,
}
