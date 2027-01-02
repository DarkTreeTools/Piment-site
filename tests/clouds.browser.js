// Run from a disposable ?test page with reduced motion and a fresh tile cache.
// Return hashes for comparison against the same browser running v0.40.
export async function cloudRegression() {
  const { buildLand } = await import('../src/world/land.js')
  const { loadRide } = await import('../src/ui/ride.js')
  const { draw, setRelief } = await import('../src/ui/viewer.js')
  const { lightScene } = await import('../src/ui/sky.js')
  const { importTimings } = await import('../src/performance.js')
  const { cloudUniforms: u } = await import('../src/engine/clouds.js')
  const { services } = await import('../src/config.js')
  const { state } = window.piment
  const $ = id => document.getElementById(id)
  const check = (ok, msg) => { if (!ok) throw Error(msg) }

  // A Terrarium tile with a 40 m drop in a river at the tile centre.
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 256
  const ctx = canvas.getContext('2d'), image = ctx.createImageData(256, 256)
  for (let i = 0; i < 65536; i++) {
    const h = Math.round(50 + 20 * Math.tanh((127.5 - i % 256) / 3) + Math.abs((i >> 8) - 128) / 2)
    image.data.set([128, h, 0, 255], 4 * i)
  }
  ctx.putImageData(image, 0, 0)
  const png = await new Promise(resolve => canvas.toBlob(resolve))
  // Minimal Mapbox vector tile with a water polygon and its river centreline.
  const bytes = s => [...new TextEncoder().encode(s)]
  const int = n => n < 128 ? [n] : [(n & 127) | 128, ...int(n >>> 7)]
  const field = (id, b) => [8 * id + 2, ...int(b.length), ...b]
  function layer(name, type, commands) {
    const feature = [...field(2, [0, 0]), 24, type, ...field(4, commands.flatMap(int))]
    return field(3, [120, 2, ...field(1, bytes(name)), ...field(2, feature),
      ...field(3, bytes('class')), ...field(4, field(1, bytes('river'))), 40, ...int(4096)])
  }
  const pbf = new Uint8Array([
    ...layer('water', 3, [9, 0, 3800, 26, 8192, 0, 0, 592, 8191, 0, 15]),
    ...layer('waterway', 2, [9, 0, 4096, 10, 8192, 0]),
  ])
  const realFetch = window.fetch
  window.fetch = async (url, options) => {
    const address = new URL(url, location.href)
    if (address.origin === location.origin) return realFetch(url, options)
    if (address.href.startsWith(services.terrain.url)) return new Response(png)
    if (address.href === services.osm.url + 'planet')
      return Response.json({ tiles: [services.osm.url + 'fixture/{z}/{x}/{y}'] })
    if (address.href.startsWith(services.osm.url + 'fixture/')) return new Response(pbf)
    return new Response(null, { status: 404 })
  }
  const lon = 360 * (4829.5 / 16384) - 180
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * 5842.5 / 16384))) * 180 / Math.PI
  const points = Array.from({ length: 80 }, (_, i) =>
    '<trkpt lat="' + (lat + .002 * Math.cos(i * .077)) + '" lon="' +
    (lon + .006 * Math.sin(i * .077)) + '"><ele>50</ele><time>2026-07-15T17:00:00Z</time></trkpt>').join('')
  const parsed = piment.parseGPX('<gpx><trk><trkseg>' + points + '</trkseg></trk></gpx>')
  const match = { parts: [{ points: parsed.groups[0].map((p, id) => ({ ...p, id })),
    edges: [{ begin_shape_index: 0, end_shape_index: 79 }] }] }
  const clock = importTimings(1)
  let land
  try {
    land = await buildLand(parsed, false, match, false, () => {}, clock, new AbortController().signal)
  } finally {
    window.fetch = realFetch
  }
  const falls = land.hd.userData.scenery.candidates
  check(falls.length > 0, 'Missing DEM waterfall, wet cells ' + land.waterTypes.filter(Boolean).length)
  check(land.frame.tracks?.length, 'No cloud contour')
  check($('cloudToggle').getAttribute('aria-pressed') === 'false', 'Set reduced motion')
  const panel = $('terrainProfiler')?.shadowRoot
  const unified = !!land.featureMask?.select
  if (!new URLSearchParams(location.search).has('terrain') && panel) check(unified, 'Default quadtree inactive')
  let farWater
  if (unified) {
    check(land.featureMask?.select && land.ink, 'Missing unified river surface')
    const mat = land.sectors.find(m => m.material.defines?.FEATURE_BED)?.material
    check(mat, 'No distant water program')
    const compile = mat.onBeforeCompile
    mat.onBeforeCompile = function (shader, renderer) {
      compile.call(this, shader, renderer)
      farWater = shader.uniforms
    }
  }
  panel?.getElementById('close').click()
  const r = state.R
  r.setPixelRatio(.5)
  let now = 1000
  const gl = r.getContext()
  const frames = {}
  const atlas = {}, lod = {}
  const setTarget = r.setRenderTarget
  let cloudTarget
  r.setRenderTarget = function (target, ...args) {
    if (target?.texture === u.cloudImage.value) cloudTarget = target
    return setTarget.call(this, target, ...args)
  }
  function capture(name) {
    draw()
    const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4)
    gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    check(gl.getError() === gl.NO_ERROR && !gl.isContextLost(), name + ' WebGL error')
    frames[name] = crypto.subtle.digest('SHA-256', pixels)
    if (land.lod) lod[name] = { ...land.lod, sdf: land.featureMask && { ...land.featureMask.stats } }
    if (u.cloudAmount.value) {
      check(cloudTarget, 'Cloud buffer not rendered')
      const { width, height } = cloudTarget
      const previous = r.getRenderTarget()
      try {
        r.setRenderTarget(cloudTarget)
        const float = cloudTarget.texture.type !== 1009
        const data = new (float ? Float32Array : Uint8Array)(4 * width * height)
        gl.readPixels(0, 0, width, height, gl.RGBA, float ? gl.FLOAT : gl.UNSIGNED_BYTE, data)
        check(gl.getError() === gl.NO_ERROR && data.some(Boolean), 'Invalid cloud atlas')
        atlas[name] = crypto.subtle.digest('SHA-256', data)
      } finally {
        r.setRenderTarget(previous)
      }
    }
  }
  performance.now = () => now
  try {
    loadRide(parsed, land, true, clock)
    capture('day')
    if (unified) {
      check(farWater?.currentMap.value === land.ink, 'Independent current texture')
      check(farWater.rapidMask.value === (land.ink.userData.foam ?? null), 'Missing foam')
      // Isolate the distant pass and vary only the live concentration.
      const nearWater = land.sectors.filter(m => m.userData.water && !m.material.defines?.FEATURE_BED)
      const masks = nearWater.map(m => m.layers.mask)
      const pixels = land.ink.image.data, original = pixels.slice()
      try {
        for (const m of nearWater) m.layers.disableAll()
        capture('farClear')
        for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255
        land.ink.needsUpdate = true
        capture('farSediment')
      } finally {
        pixels.set(original)
        land.ink.needsUpdate = true
        nearWater.forEach((m,i) => { m.layers.mask = masks[i] })
      }
    }
    check(u.cloudAmount.value === 1 && u.shadowPlane.value.w > 0 && u.highShadow.value > 0, 'Inactive clouds')
    $('cloudAmount').value = 0
    capture('clear')
    $('cloudAmount').value = 50
    capture('half')
    $('cloudAmount').value = 100
    $('shadowStrength').value = 0
    capture('highOnly')
    $('highShadowStrength').value = 0
    capture('noShadows')
    $('shadowStrength').value = 95
    capture('contourOnly')
    $('highShadowStrength').value = 95
    if (panel) {
      panel.getElementById('open').click()
      capture('panel')
      panel.getElementById('clouds').click()
      capture('disabled')
      panel.getElementById('close').click()
      capture('restored')
    }
    // At this viewport 32x projects only 5.1 px per cell at the pivot.
    // Start beyond the intermediate grid threshold before testing the morph.
    state.zoom = 48
    draw()
    state.angle += .65
    state.pitch = .32
    state.zoom = 12
    setRelief(2)
    capture('oblique')
    if (land.morph) {
      check(land.lod.moving > 0, 'Camera change did not exercise morphing')
      now += 45
      // At fixed camera and sun, a moving terrain still invalidates all
      // cached depth maps. Three skips lights with a clean shadow flag.
      const { mapLights } = await import('../src/engine/context.js')
      const refreshed = new Set()
      const restore = mapLights.map(({shadow}) => {
        const update = shadow.updateMatrices
        shadow.updateMatrices = function (...args) {
          refreshed.add(this)
          return update.apply(this,args)
        }
        return () => { shadow.updateMatrices = update }
      })
      try {
        capture('transition')
        check(refreshed.size === 3, 'Stale shadow cascade during terrain morph')
        if (unified) {
          let moving = 0
          land.scene.traverse(mesh => {
            if (!mesh.visible || !mesh.terrainTransition || !mesh.geometry.attributes.patchData) return
            const program = r.properties.get(mesh.material).currentProgram
            check(program, 'No active terrain morph program')
            const vertex = gl.getShaderSource(program.vertexShader)
            const fragment = gl.getShaderSource(program.fragmentShader)
            check(vertex.includes('#define HAS_NORMAL'), 'Missing normal bias on moving terrain')
            check(!fragment.includes('#define FLAT_SHADED'), 'Flat lighting on moving terrain')
            moving++
          })
          check(moving > 0, 'No GPU terrain in transition')
        }
      } finally {
        for (const reset of restore) reset()
      }
      check(land.lod.moving > 0, 'Transition ended before its midpoint')
    }
    // Keep the cloud contour inside the frame for wind and fade checks.
    state.zoom = 4
    $('cloudToggle').click()
    now += 200
    capture('wind')
    check(u.seaDrift.value.x > 0, 'Wind is stationary')
    $('cloudToggle').click()
    now += 200
    capture('paused')
    $('cloudToggle').click()
    $('windSpeed').value = 0
    now += 200
    capture('calm')
    $('windSpeed').value = 3
    now += 200
    capture('resumed')
    $('cloudToggle').click()
    state.solarDate = new Date('2026-07-16T04:00:00Z')
    lightScene()
    capture('night')
    check(!u.highShadow.value && !u.shadowPlane.value.w, 'Night shadows')
    $('fadeWidth').value = 1
    capture('narrow')
    if (land.featureMask) {
      state.zoom = 24
      capture('near')
      if (unified) {
        check(farWater.currentMap.value === land.ink, 'Zoom replaced the sediment field')
        const close = land.sectors.find(m => m.terrainNear)
        // Centre the camera on a real land vertex, not on the wide river
        // at the centre of the fixture. Use an overhead view of a dry cell.
        const ground = land.hd.geometry
        const id = ground.index.array[Math.floor(land.hd.userData.dryCount / 12)*6]
        state.target.fromBufferAttribute(ground.attributes.position,id)
        state.pitch = 1.5
        state.zoom = 220
        capture('close')
        check(close?.visible && land.lod.nearExtra > 0, 'Close ground subdivision inactive')
        check(close.receiveShadow && !close.castShadow, 'Duplicate shadow surface')
        check(farWater.currentMap.value === land.ink, 'Lost river sediment at close range')
        state.zoom = 1
        capture('back')
        check(!close.visible && !land.lod.nearExtra, 'Close ground left active at a distance')
      }
    }
  } finally {
    delete performance.now
    r.setRenderTarget = setTarget
  }
  for (const name in frames)
    frames[name] = Array.from(new Uint8Array(await frames[name]), x => x.toString(16).padStart(2, '0')).join('')
  for (const name in atlas)
    atlas[name] = Array.from(new Uint8Array(await atlas[name]), x => x.toString(16).padStart(2, '0')).join('')
  return { frames, atlas, lod, falls: falls.map(q => q.drop) }
}
