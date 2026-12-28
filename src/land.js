async function buildLand(xml, local = false, matched = null, privateMode = false) {
  const logIncident = incidentReporter()
  let { groups, valid } = parseGPX(xml),
    points = groups.flat(),
    origin = points[0]
  const X = p => 0.5 + p.lon / tau,
    Z = p => 0.5 - Math.asinh(Math.tan(p.lat)) / tau
  let l = 1,
    r = 0,
    t = 1,
    b = 0
  for (let p of points) {
    l = Math.min(l, X(p))
    r = Math.max(r, X(p))
    t = Math.min(t, Z(p))
    b = Math.max(b, Z(p))
  }
  if (t < 0 || b > 1 || r - l > 0.5) throw Error('Zone hors couverture')
  let cx = (r + l) / 2,
    cy = (b + t) / 2,
    s = 14 / Math.max(r - l, b - t),
    w = Math.max(8, (r - l) * s + 3),
    d = Math.max(8, (b - t) * s + 3)
  let zoom = Math.min(14, Math.floor(Math.log2((3.6 * s) / Math.max(w, d)))),
    n = 2 ** zoom,
    unit = s / n,
    x0 = cx * n - w / 2 / unit,
    y0 = cy * n - d / 2 / unit
  let canvas = document.createElement('canvas')
  canvas.width = canvas.height = 960
  let ctx = canvas.getContext('2d', { willReadFrequently: true }),
    tiles = new Map(),
    place = '',
    nearest = Infinity,
    missing = false
  const minWidth =
    (1.5 *
      Math.max(w / (2 * Math.round(w * 10)), d / (2 * Math.round(d * 10))) *
      40075017 *
      cos(Math.atan(Math.sinh(tau * (0.5 - cy))))) /
    s
  const agJob = fieldAtlas(cx, cy, s, w, d, local, privateMode).catch(error => {
    logIncident('Agriculture', error)
    return { fields: [], sources: [], crop: [] }
  })
  let lookup = local
    ? null
    : northAtlas(cx, cy, s, w, d, minWidth).catch(e => {
        logIncident('Atlas nord-américain', e)
        return null
      })
  let atlas = await biomeAtlas(cx, cy, s, w, d, privateMode)
  let template = local
    ? null
    : await requestData('https://tiles.openfreemap.org/planet')
        .then(r => r.json())
        .then(j => j.tiles[0])
        .catch(error => {
          logIncident('OpenFreeMap', error)
          return null
        })
  if (!template?.startsWith('https://tiles.openfreemap.org/')) template = null
  const roadJob = Promise.resolve(matched).then(result => {
    matched = result
    return (
      (matched && valNetwork(matched, X, Z, cx, cy, s, s / (40075017 * cos(origin.lat)), w, d)) ||
      streetGraph(groups, template, X, Z, cx, cy, s, s / (40075017 * cos(origin.lat))).catch(e => {
        logIncident('OpenFreeMap', e)
        return null
      })
    )
  })

  // Keep polygon shorelines independent of biome pixels and estimated channel widths.
  const shoreCanvas = document.createElement('canvas'),
    res = 2048
  shoreCanvas.width = shoreCanvas.height = res
  const banks = shoreCanvas.getContext('2d'),
    mappedTiles = new Set()
  const scenery = sceneryMap(cx, cy, s, w, d),
    pits = quarryAtlas(w, d)
  const urban = townGrid(2 * Math.round(w * 10), 2 * Math.round(d * 10))
  urban.scenery = scenery
  const dividers = osmFieldEdges(2 * Math.round(w * 10), 2 * Math.round(d * 10))
  const habitatCanvas = document.createElement('canvas')
  habitatCanvas.width = habitatCanvas.height = 960
  const habitatBrush = habitatCanvas.getContext('2d', { willReadFrequently: true })
  function paint(buf, x, y) {
    let layers = new TileReader(new BinaryReader(new Uint8Array(buf))).layers

    let sx = (2 * Math.round(w * 10) * unit) / w,
      sz = (2 * Math.round(d * 10) * unit) / d
    if (zoom === 14) urban.detailTile(layers, x, y, cx, cy, s, w, d)
    scenery.tile(layers, (x - x0) * unit, (y - y0) * unit, unit)
    pits.tile(layers.landuse, (x - x0) * unit, (y - y0) * unit, unit)
    dividers.tile(layers, (x - x0) * sx, (y - y0) * sz, sx, sz, urban)
    let waterLayer = layers.water
    if (waterLayer) {
      banks.save()
      banks.setTransform(
        (res * unit) / w,
        0,
        0,
        (res * unit) / d,
        ((x - x0) * res * unit) / w,
        ((y - y0) * res * unit) / d,
      )
      banks.beginPath()
      banks.rect(0, 0, 1, 1)
      banks.clip()
      for (let i = 0; i < waterLayer.length; i++) {
        let f = waterLayer.feature(i)
        if (
          f.type !== 3 ||
          f.properties.class === 'swimming_pool' ||
          f.properties.subclass === 'swimming_pool' ||
          f.properties.brunnel === 'tunnel'
        )
          continue
        banks.beginPath()
        for (let ring of f.loadGeometry()) {
          ring.forEach((p, j) => banks[j ? 'lineTo' : 'moveTo'](p.x / f.extent, p.y / f.extent))
          banks.closePath()
        }
        banks.fill('evenodd')
      }
      banks.restore()
      mappedTiles.add(x + ',' + y)
    }
    ctx.save()
    ctx.setTransform(
      (960 * unit) / w,
      0,
      0,
      (960 * unit) / d,
      ((x - x0) * 960 * unit) / w,
      ((y - y0) * 960 * unit) / d,
    )
    ctx.beginPath()
    ctx.rect(0, 0, 1, 1)
    ctx.clip()
    for (let id of ['landuse', 'landcover', 'water', 'waterway', 'place']) {
      let layer = layers[id]
      if (!layer) continue
      for (let i = 0; i < layer.length; i++) {
        let f = layer.feature(i),
          a = f.properties,
          k = a.class,
          E = f.extent
        if (k === 'swimming_pool' || a.subclass === 'swimming_pool') continue
        if (id === 'place') {
          if (!['city', 'town', 'village', 'suburb', 'hamlet'].includes(k)) continue
          let p = f.loadGeometry()[0][0],
            dist = Math.hypot(x + p.x / E - X(origin) * n, y + p.y / E - Z(origin) * n)
          urban.place(a, (x - x0 + p.x / E) * sx, (y - y0 + p.y / E) * sz)
          if (dist < nearest && dist * unit < 6 && a.name) {
            nearest = dist
            place = 'Près de ' + a.name
          }
          continue
        }
        if (id === 'landcover' && f.type === 3) {
          const profile = naturalType(a)
          if (profile) {
            habitatBrush.save()
            habitatBrush.setTransform(
              (960 * unit) / w,
              0,
              0,
              (960 * unit) / d,
              ((x - x0) * 960 * unit) / w,
              ((y - y0) * 960 * unit) / d,
            )
            habitatBrush.beginPath()
            habitatBrush.rect(0, 0, 1, 1)
            habitatBrush.clip()
            habitatBrush.fillStyle = 'rgb(' + profile + ',' + (a.leaf_type ? 255 : 0) + ',0)'
            habitatBrush.beginPath()
            for (const ring of f.loadGeometry())
              ring.forEach((point, index) =>
                habitatBrush[index ? 'lineTo' : 'moveTo'](point.x / E, point.y / E),
              )
            habitatBrush.fill('evenodd')
            habitatBrush.restore()
            continue
          }
        }
        let col = id.startsWith('water')
          ? id === 'waterway' || k === 'river'
            ? '#1666ff'
            : k === 'lake'
              ? '#6466ff'
              : '#3966ff'
          : ['wood', 'forest'].includes(k)
            ? '#008800'
            : ['residential', 'industrial', 'commercial', 'retail'].includes(k)
              ? '#cc4444'
              : [
                    'farmland',
                    'farm',
                    'grass',
                    'meadow',
                    'agriculture',
                    'orchard',
                    'pasture',
                    'vineyard',
                    'farmyard',
                  ].includes(k)
                ? 'rgb(255,' +
                  (180 +
                    ({ meadow: 4, pasture: 5, orchard: 6, vineyard: 7, farmyard: 8 }[a.subclass] ||
                      { meadow: 4, pasture: 5, orchard: 6, vineyard: 7, farmyard: 8 }[k] ||
                      0)) +
                  ',0)'
                : null
        if (!col) continue
        ctx.beginPath()
        for (let ring of f.loadGeometry())
          ring.forEach((p, j) => (j ? ctx.lineTo(p.x / E, p.y / E) : ctx.moveTo(p.x / E, p.y / E)))
        if (id === 'waterway') {
          const width = Number(a.width)
          // A centreline without a width cannot establish a visible water surface.
          if (k !== 'river' || !Number.isFinite(width) || width < minWidth) continue
          ctx.strokeStyle = col
          ctx.lineWidth = (width * s) / (40075017 * cos(origin.lat) * unit)
          ctx.stroke()
        } else {
          ctx.fillStyle = col
          ctx.fill('evenodd')
        }
      }
    }
    ctx.restore()
  }
  let jobs = []
  let bundled = true
  for (let x = Math.floor(x0); x <= Math.floor(x0 + w / unit); x++) {
    for (let y = Math.floor(y0); y <= Math.floor(y0 + d / unit); y++) {
      if (!bundledElevation[zoom + '/' + x + '/' + y]) bundled = false
    }
  }
  const estimated = local && !bundled
  if (!estimated)
    for (let x = Math.floor(x0); x <= Math.floor(x0 + w / unit); x++)
      for (let y = Math.floor(y0); y <= Math.floor(y0 + d / unit); y++) {
        jobs.push(async () => {
          let img = await elevationImage(zoom + '/' + x + '/' + y).catch(error => {
            logIncident('Mapzen', error)
            throw Object.assign(new Error('Mapzen', { cause: error }), { source: 'Mapzen' })
          })
          let c = document.createElement('canvas')
          c.width = c.height = 256
          let cc = c.getContext('2d')
          cc.drawImage(img, 0, 0)
          img.close()
          tiles.set(x + ',' + y, cc.getImageData(0, 0, 256, 256).data)
        })
        if (template)
          jobs.push(async () => {
            try {
              paint(
                await requestData(template.replace('{z}', zoom).replace('{x}', x).replace('{y}', y)).then(r =>
                  r.arrayBuffer(),
                ),
                x,
                y,
              )
            } catch (e) {
              missing = true
              logIncident('OpenFreeMap', e)
            }
          })
      }
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      while (jobs.length) await jobs.shift()()
    }),
  )
  let north = await lookup
  let pixels = ctx.getImageData(0, 0, 960, 960).data
  function kind(u, v) {
    let i = 4 * (Math.floor(u * 960) + 960 * Math.floor(v * 960))
    return pixels[i + 3] < 120
      ? 0
      : pixels[i + 2] > 170
        ? 1
        : pixels[i] < 90
          ? 2
          : pixels[i + 1] < 120
            ? 3
            : 4
  }
  let nx = 2 * Math.round(w * 10),
    nz = 2 * Math.round(d * 10),
    heights = [],
    min = Infinity,
    max = -Infinity
  const metres = s / (40075017 * cos(origin.lat))
  const profile = cyclingProfile(
    groups,
    p => ({ x: ((X(p) - cx) * s) / metres, z: ((Z(p) - cy) * s) / metres }),
    valid,
  )
  const estimate = estimated ? profile.localGrid(w, d, nx, nz, metres) : null
  function sampleMetres(i, j) {
    if (estimated) return estimate[j * (nx + 1) + i]
    let h = 0
    if (!estimated) {
      let x = (x0 + ((i / nx) * w) / unit) * 256 - 0.5,
        y = (y0 + ((j / nz) * d) / unit) * 256 - 0.5,
        u = Math.floor(x),
        v = Math.floor(y)
      function elevation(a, b) {
        let tile = tiles.get(Math.floor(a / 256) + ',' + Math.floor(b / 256))
        if (!tile) return null
        let k = 4 * ((a & 255) + 256 * (b & 255))
        return tile[k] * 256 + tile[k + 1] + tile[k + 2] / 256 - 32768
      }
      let center = elevation(Math.round(x), Math.round(y)) ?? 0,
        dx = x - u,
        dy = y - v
      h =
        ((elevation(u, v) ?? center) * (1 - dx) + (elevation(u + 1, v) ?? center) * dx) * (1 - dy) +
        ((elevation(u, v + 1) ?? center) * (1 - dx) + (elevation(u + 1, v + 1) ?? center) * dx) * dy
    }
    return h
  }
  for (let j = 0; j <= nz; j++)
    for (let i = 0; i <= nx; i++) {
      let h = sampleMetres(i, j)
      min = Math.min(min, h)
      max = Math.max(max, h)
      heights.push(h)
    }
  let metre = s / (40075017 * cos(origin.lat)),
    factor = Math.min(8, 3 / Math.max(0.001, (max - min) * metre)),
    scene = new T.Group()
  function H(i, j) {
    return (heights[j * (nx + 1) + i] - min) * metre * factor
  }
  function height(x, z) {
    let u = (x / w + 0.5) * nx,
      v = (z / d + 0.5) * nz,
      i = Math.floor(u),
      j = Math.floor(v)
    u -= i
    v -= j
    return u + v <= 1
      ? H(i, j) * (1 - u - v) + H(i + 1, j) * u + H(i, j + 1) * v
      : H(i + 1, j + 1) * (u + v - 1) + H(i + 1, j) * (1 - v) + H(i, j + 1) * (1 - u)
  }
  const ag = await agJob,
    labels = parcelGrid(ag, nx, nz, w, d)
  const hints = new Uint8Array(nx * nz)
  const habitatPixels = habitatBrush.getImageData(0, 0, 960, 960).data
  const habitatIds = new Uint8Array(nx * nz)
  const coverMap = [],
    biomeMap = [],
    waterTypes = new Uint8Array(nx * nz),
    directions = new Float32Array(nx * nz * 2),
    flowSpeed = new Float32Array(nx * nz).fill(1)
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      let u = (i + 0.5) / nx,
        v = (j + 0.5) / nz,
        k = kind(u, v),
        [region, cover] = atlas.sample(u, v)
      let [code, water, dx = 0, dz = 0, rate = 1] = north ? north.sample(u, v) : [0, false]
      let nal = [0, 2, 2, 2, 2, 2, 2, 5, 5, 6, 6, 5, 6, 10, 9, 4, 7, 3, 1, 8][code]
      let osm = dividers.land[j * nx + i]
      let hint =
        osm && osm < 11
          ? osm
          : k === 4
            ? pixels[4 * (Math.floor(u * 960) + 960 * Math.floor(v * 960)) + 1] - 180
            : 0
      if (hint >= 4 && hint <= 8) hints[j * nx + i] = hint
      coverMap.push(
        water || k === 1 || nal === 1
          ? 1
          : labels[j * nx + i] || osm || hints[j * nx + i]
            ? 4
            : urban.use[j * nx + i] > 0 && urban.use[j * nx + i] < 4 && nal !== 2
              ? 3
              : nal || cover || k,
      )
      const index = j * nx + i
      const pixel = 4 * (Math.floor(u * 960) + 960 * Math.floor(v * 960))
      let habitat = habitatPixels[pixel + 3] > 180 ? habitatPixels[pixel] : 0
      if (!naturalProfiles[habitat]) habitat = 0
      if (coverMap[index] === 1 || labels[index] || osm || hints[index]) habitat = 0
      if ((habitat === 16 && !habitatPixels[pixel + 1]) || (!habitat && coverMap[index] === 2)) {
        habitat =
          code === 6
            ? 16
            : code === 1 || code === 2
              ? 15
              : code >= 3 && code <= 5
                ? 14
                : region >= 6
                  ? 15
                  : region >= 3 || !region
                    ? 16
                    : 14
      }
      if (!habitat) habitat = { 5: 3, 6: 2, 7: 10, 8: 13, 9: 7, 10: 12 }[coverMap[index]] || 0
      if (habitat) {
        coverMap[index] = naturalProfiles[habitat][1]
        habitatIds[index] = habitat
      }
      if (coverMap.at(-1) === 1) {
        habitatIds[index] = 1
        let p = j * nx + i,
          red = pixels[4 * (Math.floor(u * 960) + 960 * Math.floor(v * 960))]
        waterTypes[p] = water || (k === 1 && red === 22 ? 2 : k === 1 && red === 100 ? 1 : 3)
        flowSpeed[p] = rate
        directions[p * 2] = dx
        directions[p * 2 + 1] = dz
      }
      biomeMap.push(code > 0 && code <= 6 ? (code <= 2 ? 6 : code === 6 ? 4 : 1) : region)
    }
  function adjacent(n) {
    return [n % nx ? n - 1 : -1, n % nx < nx - 1 ? n + 1 : -1, n - nx, n + nx]
  }
  ag.osm = dividers
  ag.cuts = dividers.count(coverMap, labels)
  // Resolve unclassified water across tile seams without crossing dry cells.
  const wetQueue = []
  for (let i = 0; i < waterTypes.length; i++) if (waterTypes[i] === 1 || waterTypes[i] === 2) wetQueue.push(i)
  for (let i = 0; i < wetQueue.length; i++) {
    const k = wetQueue[i]
    for (let q of adjacent(k))
      if (waterTypes[q] === 3) {
        waterTypes[q] = waterTypes[k]
        wetQueue.push(q)
      }
  }
  const ink = riverInk(nx, nz, waterTypes, directions, flowSpeed, north?.reaches)
  fitWater(nx, nz, coverMap, heights)
  const lake = [],
    tones = [],
    flow = []
  let landColors = new Uint32Array(nx * nz),
    walls = [],
    positions = [],
    colors = [],
    stats = Array(11).fill(0),
    flat = 0,
    trees = [],
    houses = []
  function vertex(i, j) {
    return new V((i / nx - 0.5) * w, H(i, j), (j / nz - 0.5) * d)
  }
  function face(a, b, c, color) {
    let col = new T.Color(color)
    for (let p of [a, b, c]) {
      positions.push(...p.toArray())
      colors.push(col.r, col.g, col.b)
    }
  }
  function edge(a, b) {
    walls.push([a, b])
  }
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      let a = vertex(i, j),
        b = vertex(i + 1, j),
        c = vertex(i, j + 1),
        e = vertex(i + 1, j + 1),
        cell = j * nx + i,
        k = coverMap[cell],
        region = biomeMap[cell]
      a.region = region
      stats[k]++
      let slope = Math.hypot(((b.y - a.y) * nx) / w, ((c.y - a.y) * nz) / d) / factor
      if (k !== 1 && slope < 0.03) flat++
      let color = [
        slope > 0.42 ? 0xb4ae99 : 0x9dce68,
        0x48b9e4,
        region >= 6 ? 0x33755a : region >= 4 ? 0x499954 : 0x78b84d,
        urban.use[cell] === 2 ? 0xb4bcb9 : urban.use[cell] === 3 ? 0xd8c0a6 : 0xd8ceb8,
        0xe7c967,
        0xb2b765,
        0xb6d877,
        0xb3aca0,
        0xf5faff,
        0x59a699,
        0xbdb68b,
      ][k]
      if (slope > 0.72 && (k === 7 || k === 0)) {
        habitatIds[cell] = 4
        coverMap[cell] = 7
      }
      if (habitatIds[cell] > 1) color = naturalProfiles[habitatIds[cell]][2]
      if (k !== 1) {
        landColors[cell] = color
        face(a, c, b, color)
        face(b, c, e, color)
      }
      if (!i) edge(a, c)
      if (!j) edge(b, a)
      if (i === nx - 1) edge(e, b)
      if (j === nz - 1) edge(c, e)
    }
  const meanLand = new T.Color(0),
    swatch = new T.Color()
  let dryCells = 0
  for (let rgb of landColors)
    if (rgb) {
      meanLand.add(swatch.setHex(rgb))
      dryCells++
    }
  if (dryCells) scene.userData.landMean = meanLand.multiplyScalar(1 / dryCells)
  let geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  let interval = [1, 2, 5, 10, 20, 50, 100, 200, 500].find(i => i >= (max - min) / 18) || 1000
  let ground = new T.Mesh(geometry, groundMaterial(interval * metre * factor, min / interval))
  ground.userData.surface = true
  scene.add(ground)
  positions = []
  colors = []
  for (let [a, b] of walls) {
    let c = a.clone().setY(-0.48),
      d = b.clone().setY(-0.48)
    face(a, b, c, 0xb39265)
    face(b, d, c, 0xcaa476)
  }
  let sides = new T.BufferGeometry()
  sides.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  sides.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  sides.computeVertexNormals()
  scene.add(new T.Mesh(sides, ground.material))
  // Two samples per terrain edge. Keep the shoreline on its original shared edge.

  const mapped = await roadJob
  await completeMappedRoads(mapped, matched, groups, template, X, Z, cx, cy, s)
  const network = mapped?.roads.length ? mapped : null
  if (network) network.metresAt = y => min + y / (metre * factor)
  if (network) network.profile = dem => profile.bind(dem, metre, metre * factor, min, estimated)
  let terrainShade,
    hd = null,
    buildMs = 0,
    mappedCount = 0
  {
    const started = performance.now(),
      cols = nx * 2 + 1,
      rows = nz * 2 + 1,
      N = cols * rows
    const zGrid = new Float32Array(N),
      mask = new Uint8Array(N)
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        if (coverMap[j * nx + i] !== 1 && i && j && i < nx - 1 && j < nz - 1) continue
        let k = 2 * (j * cols + i)
        for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) mask[k + y * cols + x] = 1
      }
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        let k = j * cols + i,
          a = i >> 1,
          b = j >> 1
        if (!(i % 2 || j % 2)) {
          zGrid[k] = H(a, b)
          continue
        }
        let base =
          i % 2 && j % 2 ? (H(a + 1, b) + H(a, b + 1)) * 0.5 : (H(a, b) + H(a + (i % 2), b + (j % 2))) * 0.5
        let value = estimated || mask[k] ? base : (sampleMetres(i * 0.5, j * 0.5) - min) * metre * factor
        zGrid[k] = base + Math.max(-0.045, Math.min(0.045, value - base))
      }
    // A continuous coverage field gives the shoreline sub-cell detail. Smooth
    // elevations with water-only weights so a steep bank cannot pull water up.
    const field = new Float32Array(N),
      level = new Float32Array(N),
      waterId = new Int32Array(N).fill(-1)
    const coast = new Uint8Array(N),
      stride = cols
    function blur(input, passes) {
      let a = input.slice(),
        b = new Float32Array(N)
      for (let n = 0; n < passes; n++) {
        for (let i = 0; i < N; i++)
          b[i] = (2 * a[i] + a[i % cols ? i - 1 : i] + a[i % cols === cols - 1 ? i : i + 1]) * 0.25
        for (let i = 0; i < N; i++)
          a[i] = (2 * b[i] + b[i < cols ? i : i - cols] + b[i >= N - cols ? i : i + cols]) * 0.25
      }
      return a
    }
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        let id = j * nx + i
        if (!waterTypes[id]) continue
        let k = 2 * j * cols + 2 * i
        for (let y = 0; y < 3; y++)
          for (let x = 0; x < 3; x++) {
            let f = k + y * cols + x,
              wt = (x === 1 ? 1 : 0.5) * (y === 1 ? 1 : 0.5)
            field[f] += wt
            level[f] += wt * zGrid[f]
            waterId[f] = id
          }
      }

    // Sample area coverage, preserving islands. Fade to the old field away
    // from mapped polygons; never interpret a missing tile as dry ground.
    const mapped = new Float32Array(N),
      channel = new Float32Array(N)
    // Keep the original selected river corridor before applying finer shoreline data.
    const corridor = Float32Array.from(field, (v, k) => (waterTypes[waterId[k]] === 2 ? v : 0))
    const oldFlow = blur(corridor, 4)

    if (mappedTiles.size) {
      const rgba = banks.getImageData(0, 0, res, res).data
      for (let j = 0; j < rows; j++)
        for (let i = 0; i < cols; i++) {
          let k = j * cols + i,
            u = i / (cols - 1),
            v = j / (rows - 1)
          if (!mappedTiles.has(Math.floor(x0 + (u * w) / unit) + ',' + Math.floor(y0 + (v * d) / unit)))
            continue
          let sum = 0
          for (let a = -2; a <= 2; a++)
            for (let b = -2; b <= 2; b++) {
              let x = Math.min(res - 1, Math.max(0, Math.floor(((i + a * 0.2) * res) / (cols - 1))))
              let y = Math.min(res - 1, Math.max(0, Math.floor(((j + b * 0.2) * res) / (rows - 1))))
              sum += rgba[4 * (x + y * res) + 3]
            }
          mapped[k] = sum / 6375
        }

      // A narrow mapped polygon can run between grid vertices. Expand its core
      // by one cell with a radial falloff, only where the channel is thin.

      // Give mapped water exclusive priority within the positional uncertainty
      // of the continental dataset. Reconnect narrow reaches on the mapped axis.
      const nearby = blur(mapped, 12)
      const steps = new Int16Array(N).fill(-1),
        queue = new Int32Array(N)
      let head = 0,
        tail = 0,
        range = Math.min(48, Math.max(6, Math.ceil((310 * metres * (cols - 1)) / w)))
      for (let k = 0; k < N; k++)
        if (mapped[k] > 0.06) {
          steps[k] = 0
          queue[tail++] = k
        }
      while (head < tail) {
        let k = queue[head++],
          x = k % cols
        if (steps[k] >= range) continue
        for (let q of [k - cols, k + cols, x ? k - 1 : -1, x < cols - 1 ? k + 1 : -1]) {
          if (steps[q] === -1) {
            steps[q] = steps[k] + 1
            queue[tail++] = q
          }
        }
      }
      for (let k = 0; k < N; k++)
        if (steps[k] >= 0) {
          let u = (k % cols) / (cols - 1),
            v = Math.floor(k / cols) / (rows - 1)
          if (!mappedTiles.has(Math.floor(x0 + (u * w) / unit) + ',' + Math.floor(y0 + (v * d) / unit)))
            continue
          let t = Math.min(1, (range - steps[k]) / 4)
          oldFlow[k] *= 1 - t
          if (nearby[k] < 0.002 && waterTypes[waterId[k]] !== 1) {
            field[k] *= 1 - t
            level[k] *= 1 - t
          }
        }
      for (let j = 1; j < rows - 1; j++)
        for (let i = 1; i < cols - 1; i++) {
          let k = j * cols + i
          if (mapped[k] < 0.025 || nearby[k] > 0.39) continue
          let strength = Math.min(1, mapped[k] * 11)
          for (let b = -1; b <= 1; b++)
            for (let a = -1; a <= 1; a++) {
              let q = k + a + b * cols
              channel[q] = Math.max(channel[q], strength * (a && b ? 0.38 : a || b ? 0.72 : 1))
            }
        }
      for (let k = 0; k < N; k++) {
        if (nearby[k] < 0.002) continue
        let u = (k % cols) / (cols - 1),
          v = Math.floor(k / cols) / (rows - 1)
        if (!mappedTiles.has(Math.floor(x0 + (u * w) / unit) + ',' + Math.floor(y0 + (v * d) / unit)))
          continue
        if (waterId[k] < 0 && mapped[k] > 0) {
          let best = 26
          for (let b = -4; b <= 4; b++)
            for (let a = -4; a <= 4; a++) {
              let dist = a * a + b * b,
                q = k + a + b * cols
              if (dist < best && field[q] > 0.2 && waterId[q] >= 0) {
                best = dist
                waterId[k] = waterId[q]
              }
            }
          if (waterId[k] < 0) {
            mapped[k] = 0
            continue
          }
        }
        let t = Math.min(1, nearby[k] * 28)
        field[k] += t * (mapped[k] - field[k])
        level[k] = field[k] * zGrid[k]
        mapped[k] = t
        mappedCount++
      }
    }
    shoreCanvas.width = 1
    const bankDetail = await bridgeShorelines(
      network,
      template,
      cx,
      cy,
      s,
      w,
      d,
      cols,
      rows,
      field,
      level,
      zGrid,
      waterId,
      waterTypes,
      urban,
    )

    if (!privateMode) await identifyDecks(network, cx, cy, s)
    // Restore the old connected channel only in under-resolved reaches.
    // Use the same field for the water surface, bed and bank cut.
    let restored = 0
    const breadth = blur(field, 10),
      priorIds = waterId.slice()
    for (let k = 0; k < N; k++) {
      if (breadth[k] > 0.42 || field[k] > 0.78) continue
      let fade = Math.min(1, (0.42 - breadth[k]) / 0.16)
      let target = Math.max(channel[k], Math.min(0.85, oldFlow[k] * 1.28)) * fade
      if (target <= field[k]) continue
      let id = priorIds[k]
      if (id < 0) {
        let best = 10,
          x = k % cols
        for (let b = -2; b <= 2; b++)
          for (let a = -2; a <= 2; a++) {
            let q = k + b * cols + a,
              dist = a * a + b * b
            if (x + a >= 0 && x + a < cols && priorIds[q] >= 0 && dist < best) {
              id = priorIds[q]
              best = dist
            }
          }
      }
      if (id < 0 || waterTypes[id] === 1) continue
      field[k] = target
      level[k] = target * zGrid[k]
      waterId[k] = id
      restored++
    }
    if (network) network.restoredFlow = restored
    const coverage = blur(field, 4),
      mass = blur(field, 18),
      mean = blur(level, 18)
    for (let k = 0; k < N; k++)
      coverage[k] += (field[k] - coverage[k]) * Math.max(mapped[k] * 0.78, (bankDetail?.[k] || 0) * 0.93)
    const gap = Math.min(w / (cols - 1), d / (rows - 1))
    let terrain = blur(zGrid, 6)
    for (let k = 0; k < N; k++) {
      let v = coverage[k]
      if (mass[k] < 0.0001) continue
      level[k] = mean[k] / mass[k]
      let t = Math.min(1, v * 3.45)
      t = t * t * (3 - 2 * t)
      let bank = level[k] + Math.max(0, 0.36 - v) * gap * 0.85
      let eased = zGrid[k] + (terrain[k] - zGrid[k]) * Math.min(0.9, mass[k] * 6)
      zGrid[k] = eased + (bank - eased) * t * t * (3 - 2 * t)
      if (v > 0.03) coast[k] = 1
    }
    // Keep narrow streams, but dissolve isolated raster specks.
    for (let k = 0; k < N; k++) {
      if (coverage[k] > 0.14 && waterId[k] < 0) {
        for (let step of [-1, 1, -cols, cols, -cols - 1, -cols + 1, cols - 1, cols + 1]) {
          if (field[k + step] > 0) {
            waterId[k] = waterId[k + step]
            break
          }
        }
      }
    }
    for (let k = 0; k < N; k++) mask[k] = coverage[k] > 0.8 ? 1 : 0
    pits.carve(zGrid, cols, rows, coverage, metre, factor)
    const baseGrade = blur(zGrid, 2),
      originalLevel = level.slice()
    if (network) filterVisibleDecks(network, w, d, cols, rows, coverage, baseGrade, level, gap)
    const paving = network?.roads.length
      ? gradeRoads(network, w, d, cols, rows, zGrid, mask, factor, coverage, level)
      : null
    // A broad height field avoids cutting a fresh notch at every triangle.

    // Resolve vertical disagreement in the display mesh only. The original
    // coverage and baseGrade still determine which side of the bank is wet.
    if (paving && valid) {
      const vert = metre * factor,
        dx = w / (cols - 1),
        dz = d / (rows - 1)
      // On long routes a water cell can sample a valley wall well above the road.
      const limit = Math.ceil(100 * Math.min(65, 12 + (0.27 * gap) / metre))
      const drop = new Uint16Array(N),
        bins = Array.from({ length: limit + 1 }, () => [])
      function push(k, v) {
        if (v <= drop[k]) return
        drop[k] = v
        bins[v].push(k)
      }
      for (let path of network.paths) {
        const deck = network.decks.includes(path)
        for (let p of path) {
          const u = (p.x + w / 2) / dx,
            v = (p.z + d / 2) / dz
          const reach = Math.max(52 * metre, network.halfWidth * roadEnvelope(p) * 1.5) + gap
          for (let j = Math.max(0, Math.ceil(v - reach / dz)); j <= Math.min(rows - 1, v + reach / dz); j++)
            for (
              let i = Math.max(0, Math.ceil(u - reach / dx));
              i <= Math.min(cols - 1, u + reach / dx);
              i++
            ) {
              let k = j * cols + i
              if (coverage[k] < 0.16 || ((i - u) * dx) ** 2 + ((j - v) * dz) ** 2 > reach * reach) continue
              let diff = (level[k] - p.y) / vert
              if (diff < -0.65 || diff > limit / 100 - 1) continue
              push(k, Math.ceil(100 * (diff + (deck ? 0.9 : 0.65))))
            }
        }
      }
      // Propagate the vertical correction along connected water only.
      // Within a lake use one offset. Rivers release it by 0.6 m per 100 m.
      const cost = Math.max(1, Math.round((0.6 * gap) / metre))
      for (let v = limit; v > 0; v--) {
        let bucket = bins[v]
        while (bucket.length) {
          let k = bucket.pop()
          if (drop[k] !== v) continue
          for (let q of [k - cols, k + cols, k % cols ? k - 1 : -1, k % cols === cols - 1 ? -1 : k + 1]) {
            if (!(coverage[q] >= 0.16)) continue
            let lakePair = waterTypes[waterId[k]] === 1 && waterTypes[waterId[q]] === 1
            push(q, v - (lakePair ? 0 : cost + Math.round(Math.max(0, v - 1100) * 0.21)))
          }
        }
      }
      // Extend to the interpolation ring and ease into the adjoining terrain.
      let ring = Float32Array.from(drop, v => (v * vert) / 100)
      for (let k = 0; k < N; k++)
        if (coverage[k] < 0.16) {
          let delta = 0
          for (let q of [
            k - cols,
            k + cols,
            k - 1,
            k + 1,
            k - cols - 1,
            k - cols + 1,
            k + cols - 1,
            k + cols + 1,
          ])
            if (drop[q]) delta = Math.max(delta, drop[q])
          ring[k] = (delta * vert) / 100
        }
      let apron = blur(ring, 10)
      for (let k = 0; k < N; k++) {
        level[k] -= ring[k]
        let t = Math.min(1, coverage[k] * 3)
        if (!paving.pinned[k]) zGrid[k] -= apron[k] * (1 - t) + ring[k] * t
      }
    }
    // Two-pass distance to land in metres. Map edges are not shores.
    const offshore = new Float32Array(N),
      stepX = w / (cols - 1) / metre,
      stepZ = d / (rows - 1) / metre,
      diag = Math.hypot(stepX, stepZ)
    for (let k = 0; k < N; k++) if (coverage[k] > 0.345) offshore[k] = 2000
    for (let dir of [1, -1]) {
      for (let k = dir === 1 ? 0 : N - 1; k >= 0 && k < N; k += dir) {
        if (!offshore[k]) continue
        let x = k % cols,
          b = k - dir * cols,
          left = dir === 1 ? x > 0 : x < cols - 1,
          right = dir === 1 ? x < cols - 1 : x > 0
        let t = left ? Math.min(offshore[k], offshore[k - dir] + stepX) : offshore[k]
        if (b >= 0 && b < N)
          t = Math.min(
            t,
            offshore[b] + stepZ,
            left ? offshore[b - dir] + diag : 2000,
            right ? offshore[b + dir] + diag : 2000,
          )
        offshore[k] = t
      }
    }
    const shoreIndices = []
    function bankVertex(p) {
      let u = Math.max(0, Math.min(cols - 1, (p.x / w + 0.5) * (cols - 1))),
        v = Math.max(0, Math.min(rows - 1, (p.z / d + 0.5) * (rows - 1)))
      let i = Math.min(cols - 2, Math.floor(u)),
        j = Math.min(rows - 2, Math.floor(v)),
        k = i + j * cols
      u -= i
      v -= j
      function at(a) {
        return (1 - v) * ((1 - u) * a[k] + u * a[k + 1]) + v * ((1 - u) * a[k + cols] + u * a[k + cols + 1])
      }
      let h = at(level),
        cov = at(coverage)
      let id = waterId[k + (u > 0.5 ? 1 : 0) + (v > 0.5 ? cols : 0)]
      if (id < 0)
        for (let n of [k, k + 1, k + cols, k + cols + 1])
          if (waterId[n] >= 0) {
            id = waterId[n]
            break
          }
      let dist = Math.min(cov - 0.345, 1.03 - Math.abs(at(baseGrade) - at(originalLevel)) / gap)
      if (p.r != null) {
        const edge = (network.halfWidth * 137) / 119,
          away = p.r - edge
        dist = Math.min(dist, away / gap - 0.19)
        // Catch sub-cell banks at the outside of a bend. Fade before leaving
        // the road cut, keeping the reference elevations and the deck intact.
        if (p.info?.nearest && p.end >= 0) {
          let t = Math.min(1, Math.max(0, (away / gap - 0.24) / 0.69))
          let ceiling = p.info.y - 0.72 * metre * factor
          h -= Math.max(0, h - ceiling) * (1 - t * t * (3 - 2 * t))
        }
      }
      return { x: p.x, z: p.z, y: p.y, h, dist, id, seaM: at(offshore) }
    }
    function bankFace(poly, color) {
      if (poly.length < 3) return
      let all = poly.map(bankVertex)
      function split(points, threshold) {
        let a = points.at(-1),
          dry = [],
          wet = []
        for (let b of points) {
          if (a.dist < threshold !== b.dist < threshold) {
            let t = (threshold - a.dist) / (b.dist - a.dist),
              mix = k => a[k] + t * (b[k] - a[k])
            let q = {
              x: mix('x'),
              z: mix('z'),
              h: mix('h'),
              y: mix('y'),
              dist: threshold,
              id: a.id >= 0 ? a.id : b.id,
            }
            dry.push(q)
            wet.push(q)
          }
          ;(b.dist < threshold ? dry : wet).push(b)
          a = b
        }
        return [dry, wet]
      }
      let [dry, wet] = split(all, 0)
      if (wet.length >= 3) {
        let id = wet.find(p => p.id >= 0)?.id
        if (id != null)
          for (let i = 2; i < wet.length; i++)
            for (let p of [wet[0], wet[i - 1], wet[i]]) {
              lake.push(p.x, p.h, p.z)
              // Reuse the existing colour buffer to interpolate the bank field.
              tones.push((p.seaM || 0) / 1000, 1 + Math.max(0, p.dist), 1)
              flow.push(waterTypes[id], directions[2 * id], directions[2 * id + 1])
            }
      }
      if (dry.length < 3) return
      let [land, rim] = split(dry, -0.075)
      function groundFan(list, tint) {
        if (list.length < 3) return
        let ids = list.map(p => {
          let t = Math.max(0, Math.min(1, 1 + p.dist / 0.19))
          let y = p.y + (p.h - p.y) * t * t * (3 - 2 * t)
          let idx = extra(p.x, y, p.z, tint)
          let green = Math.min(1, Math.max(0, 1 + p.dist / 0.29))
          let sand = Math.min(1, Math.max(0, 1 + p.dist / 0.095))
          let mix = 0.8 * green,
            base = idx * 3
          for (let j = 0; j < 3; j++) {
            let shade = [71, 91, 38][j] * (1 - sand) + [158, 135, 72][j] * sand
            rgb[base + j] = Math.round(rgb[base + j] * (1 - mix) + shade * mix)
          }
          return idx
        })
        for (let i = 2; i < ids.length; i++) shoreIndices.push(ids[0], ids[i - 1], ids[i])
      }
      groundFan(land, color || 0x91ac64)
      groundFan(rim, color || 0x91ac64)
    }
    function shorePoint(k) {
      return {
        x: ((k % cols) / (cols - 1) - 0.5) * w,
        y: zGrid[k],
        z: (Math.floor(k / cols) / (rows - 1) - 0.5) * d,
      }
    }

    let indices = new Uint32Array(nx * nz * 24),
      refs = new Int32Array(N).fill(-1),
      palette = new Uint32Array(N)
    let xyz = new Float32Array(N * 4),
      rgb = new Uint8Array(N * 4),
      num = 0,
      used = 0
    const colorsById = new Map()
    const surfaceFinish = [0.93, 0.84, 0.98, 0.89, 0.95, 0.96, 0.97, 0.86, 0.91, 0.83, 0.92]
    let finish = new Uint8Array(Math.ceil(xyz.length / 3)),
      localFinish = 237
    function vert(k, color) {
      if (refs[k] >= 0 && palette[k] === color) return refs[k]
      return (refs[k] = extra(
        ((k % cols) / (cols - 1) - 0.5) * w,
        zGrid[k],
        (Math.floor(k / cols) / (rows - 1) - 0.5) * d,
        color,
        k,
      ))
    }
    function extra(x, y, z, color, k = -1) {
      if (3 * num + 3 > xyz.length) {
        let v = new Float32Array(xyz.length * 2),
          c = new Uint8Array(rgb.length * 2)
        v.set(xyz)
        c.set(rgb)
        xyz = v
        rgb = c
      }
      if (num >= finish.length) {
        let next = new Uint8Array(finish.length * 2)
        next.set(finish)
        finish = next
      }
      finish[num] = localFinish
      let col = colorsById.get(color)
      if (!col) {
        col = new T.Color(color)
        colorsById.set(color, col)
      }
      let o = num * 3
      xyz[o] = x
      xyz[o + 1] = y
      xyz[o + 2] = z
      rgb[o] = Math.round(255 * col.r)
      rgb[o + 1] = Math.round(255 * col.g)
      rgb[o + 2] = Math.round(255 * col.b)
      if (k >= 0) palette[k] = color
      return num++
    }
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        let color = landColors[j * nx + i]
        localFinish = Math.round(255 * (surfaceFinish[coverMap[j * nx + i]] ?? 0.93))
        for (let y = 0; y < 2; y++)
          for (let x = 0; x < 2; x++) {
            let k = (2 * j + y) * cols + i * 2 + x
            let shore = !color || coast[k] || coast[k + 1] || coast[k + cols] || coast[k + cols + 1]
            if (paving?.cells.has(k)) {
              paving.cut(k, color || 0x91ac64, extra, false, shore ? bankFace : null)
              continue
            }
            if (shore) {
              let a = shorePoint(k),
                b = shorePoint(k + 1),
                c = shorePoint(k + cols),
                e = shorePoint(k + cols + 1)
              bankFace([a, c, b], color)
              bankFace([b, c, e], color)
              continue
            }
            let a = vert(k, color),
              b = vert(k + 1, color),
              c = vert(k + cols, color),
              e = vert(k + cols + 1, color)
            indices[used++] = a
            indices[used++] = c
            indices[used++] = b
            indices[used++] = b
            indices[used++] = c
            indices[used++] = e
          }
      }
    let g = new T.BufferGeometry()
    if (shoreIndices.length) {
      let merged = new Uint32Array(used + shoreIndices.length)
      merged.set(indices.subarray(0, used))
      merged.set(shoreIndices, used)
      indices = merged
      used = indices.length
    }
    if (paving) {
      let result = paving.finish(indices, used, g)
      indices = result
      used = result.length
    }
    g.setAttribute('position', new T.BufferAttribute(xyz.slice(0, num * 3), 3))
    g.setAttribute('color', new T.BufferAttribute(rgb.slice(0, num * 3), 3, true))
    g.setIndex(new T.BufferAttribute(indices.slice(0, used), 1))
    g.computeVertexNormals()
    let mat = groundMaterial(interval * metre * factor, min / interval)
    mat.flatShading = true
    // Opposing slopes cancel on planar hills. Share the contact texture.
    const aoStart = performance.now(),
      shade = (terrainShade = new Uint8Array(1024 * 1024))
    for (let j = 0; j < 1024; j++) {
      const row = Math.round(((j + 0.5) * (rows - 1)) / 1024)
      if (row < 3 || row >= rows - 3) continue
      for (let i = 0; i < 1024; i++) {
        const col = Math.round(((i + 0.5) * (cols - 1)) / 1024),
          k = row * cols + col
        if (col < 3 || col >= cols - 3 || coverage[k] > 0.345) continue
        const twice = 2 * zGrid[k]
        const bowl =
          Math.max(0, zGrid[k - 3] + zGrid[k + 3] - twice) +
          Math.max(0, zGrid[k - 3 * cols] + zGrid[k + 3 * cols] - twice)
        shade[j * 1024 + i] = Math.min(94, (bowl * (cols - 1) * 40) / w)
      }
    }
    g.userData.valleyMs = performance.now() - aoStart
    g.setAttribute('soilFinish', new T.BufferAttribute(finish.subarray(0, num), 1, true))
    const baseSoil = mat.onBeforeCompile
    mat.onBeforeCompile = function (shader, renderer) {
      baseSoil.call(this, shader, renderer)
      shader.vertexShader =
        'attribute float soilFinish; varying float vFinish;\n' +
        shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvFinish=soilFinish;')
      shader.fragmentShader =
        'varying float vFinish;\n' +
        shader.fragmentShader.replace(
          '#include <roughnessmap_fragment>',
          '#include <roughnessmap_fragment>\nroughnessFactor=clamp(vFinish+.13*textureTone,.81,1.)*.795;',
        )
    }
    naturalMaterial(mat, habitatIds, nx, nz, w, d, landColors)
    hd = new T.Mesh(g, paving ? paving.materials(mat) : mat)
    hd.userData.hd = true
    hd.userData.habitatIds = habitatIds
    scene.add(hd)
    ground.visible = false
    hd.userData.lakeAt = (x, z) =>
      waterTypes[Math.floor((x / w + 0.5) * nx) + nx * Math.floor((z / d + 0.5) * nz)] === 1
    hd.userData.visibleWater = (x, z) => {
      let u = (x / w + 0.5) * (cols - 1),
        v = (z / d + 0.5) * (rows - 1)
      if (u < 0 || v < 0 || u >= cols - 1 || v >= rows - 1) return false
      let k = Math.floor(u) + cols * Math.floor(v)
      u %= 1
      v %= 1
      const at = a =>
        (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + cols] * (1 - u) + a[k + cols + 1] * u) * v
      return at(coverage) > 0.345 && Math.abs(at(baseGrade) - at(originalLevel)) < 1.03 * gap
    }
    hd.userData.wetAt = (x, z) =>
      coverage[Math.round((x / w + 0.5) * (cols - 1)) + cols * Math.round((z / d + 0.5) * (rows - 1))] > 0.18
    hd.userData.sample = (x, z) => {
      let u = (x / w + 0.5) * (cols - 1),
        v = (z / d + 0.5) * (rows - 1)
      if (u < 0 || v < 0 || u >= cols - 1 || v >= rows - 1) return -Infinity
      let i = Math.floor(u),
        j = Math.floor(v),
        k = j * cols + i
      u -= i
      v -= j
      return u + v <= 1
        ? zGrid[k] * (1 - u - v) + zGrid[k + 1] * u + zGrid[k + cols] * v
        : zGrid[k + cols + 1] * (u + v - 1) + zGrid[k + cols] * (1 - u) + zGrid[k + 1] * (1 - v)
    }
    if (paving) paving.align(hd.userData.sample, scene)
    buildMs = performance.now() - started
  }

  if (lake.length) {
    let pool = new T.BufferGeometry()
    pool.setAttribute('hydro', new T.Float32BufferAttribute(flow, 3))
    pool.setAttribute('position', new T.Float32BufferAttribute(lake, 3))
    pool.setAttribute('color', new T.Float32BufferAttribute(tones, 3))
    pool.computeVertexNormals()
    let water = new T.Mesh(pool, waterMaterial(false, { ink, w, d }))
    water.userData.water = true
    water.userData.surface = true
    scene.add(water)
  }

  let clearance = document.createElement('canvas')
  clearance.width = clearance.height = 1024
  let corridor = clearance.getContext('2d')
  corridor.lineJoin = corridor.lineCap = 'round'
  function paintCorridor(minimum, factor, padding) {
    const px = 1024 / Math.min(w, d),
      base = (network?.halfWidth || 0) * factor
    corridor.beginPath()
    for (let g of groups)
      g.forEach((p, i) => {
        let x = (((X(p) - cx) * s) / w + 0.5) * 1024,
          y = (((Z(p) - cy) * s) / d + 0.5) * 1024
        i ? corridor.lineTo(x, y) : corridor.moveTo(x, y)
      })
    // Retain a safety strip for unmatched GPX stretches.
    corridor.lineWidth = 2 * px * (network?.paths?.length ? padding : Math.max(minimum, base + padding))
    corridor.stroke()
    const paths = new Map()
    for (let line of network?.paths || [])
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1],
          b = line[i],
          scale = Math.max(roadEnvelope(a), roadEnvelope(b))
        const radius = Math.ceil(px * Math.max(minimum * Math.min(1, scale), base * scale + padding) * 4) / 4
        let path = paths.get(radius)
        if (!path) {
          path = new Path2D()
          paths.set(radius, path)
        }
        path.moveTo((a.x / w + 0.5) * 1024, (a.z / d + 0.5) * 1024)
        path.lineTo((b.x / w + 0.5) * 1024, (b.z / d + 0.5) * 1024)
      }
    for (let [radius, path] of paths) {
      corridor.lineWidth = 2 * radius
      corridor.stroke(path)
    }
  }
  paintCorridor(0.21, 137 / 119, 0.06)
  let buffer = corridor.getImageData(0, 0, 1024, 1024).data
  function clearOfRoad(p) {
    return !pits.at(p.x, p.z) && roadFree(p)
  }
  scenery.render(
    scene,
    hd,
    network,
    metre,
    factor,
    local || missing ? null : (x, z) => sampleMetres((x / w + 0.5) * nx, (z / d + 0.5) * nz),
    unit / 256,
    ink,
    streetClear,
  )
  function nearFall(p) {
    return scenery.falls.some(a => Math.hypot(p.x - a.x, p.z - a.z) < 0.085)
  }
  function roadFree(p) {
    return !nearFall(p) && !hd.userData.wetAt(p.x, p.z) && streetClear(p)
  }
  function streetClear(p) {
    let u = Math.floor((p.x / w + 0.5) * 1024),
      v = Math.floor((p.z / d + 0.5) * 1024)
    return !buffer[4 * (v * 1024 + u) + 3]
  }
  // Local area budgets. Carry fractions only within a biome.
  const density = [0, 0, 0, 0, 0, 16, 9, 10, 5, 19, 12, 24, 29, 34]
  const credit = new Float64Array(density.length),
    area = (w * d) / (nx * nz)
  const occupied = new Uint8Array(nx * nz),
    bins = density.map(() => [])
  for (let row = 0; row < nz; row += 10)
    for (let col = 0; col < nx; col += 10) {
      for (let j = row; j < Math.min(row + 10, nz); j++)
        for (let i = col; i < Math.min(col + 10, nx); i++) {
          let k = j * nx + i,
            t = coverMap[k],
            r = biomeMap[k],
            id = t === 2 ? (r >= 6 ? 13 : r >= 4 ? 12 : 11) : t
          if (!density[id]) continue
          let x = ((i + 0.15 + 0.7 * propNoise(i, j, 31)) / nx - 0.5) * w,
            z = ((j + 0.15 + 0.7 * propNoise(i, j, 32)) / nz - 0.5) * d
          if (clearOfRoad({ x, z })) bins[id].push({ x, z, k, region: r })
        }
      for (let id = 5; id < bins.length; id++) {
        let bin = bins[id]
        if (!bin.length) continue
        credit[id] +=
          bin.length *
          area *
          density[id] *
          PIMENT_PROPS.density *
          (id === 7 || id === 8
            ? 1
            : id === 5
              ? 0.27 + 0.73 * PIMENT_PROPS.vegetationDensity
              : PIMENT_PROPS.vegetationDensity)
        let n = Math.floor(credit[id])
        credit[id] -= n
        for (let m = 0; m < n && bin.length;) {
          let h = Math.floor(propNoise(col + bin.length, row, id + 81) * bin.length),
            p = bin[h],
            k = p.k
          bin[h] = bin[bin.length - 1]
          bin.pop()
          if (occupied[k]) continue
          p.y = hd.userData.sample(p.x, p.z)
          if (!Number.isFinite(p.y)) continue
          let r = propNoise(k, 0, 73)
          if (id >= 11) trees.push(p)
          else {
            p.model =
              id === 8
                ? 'neige'
                : id === 7
                  ? 'roche'
                  : id === 9
                    ? r < 0.2
                      ? 'saule'
                      : 'roseaux'
                    : id === 6
                      ? 'herbes'
                      : r < 0.27 / (0.27 + 0.73 * PIMENT_PROPS.vegetationDensity)
                        ? 'roche'
                        : 'buisson'
            const models = naturalProfiles[habitatIds[k]]?.[3]
            if (models) p.model = models[Math.floor(r * models.length)]
            houses.push(p)
          }
          m++
          for (let v = -1; v <= 1; v++)
            for (let u = -1; u <= 1; u++)
              if ((k % nx) + u >= 0 && (k % nx) + u < nx) occupied[k + v * nx + u] = 1
        }
        bin.length = 0
      }
    }
  hd.userData.vegetation = { trees: trees.length, other: houses.length }

  // City plots already test the building footprint. Keep a smaller
  // centreline buffer here than for standalone trees and farms.
  corridor.clearRect(0, 0, 1024, 1024)
  paintCorridor(0.035, 2.25, 0.012)
  const cityBuffer = corridor.getImageData(0, 0, 1024, 1024).data
  function cityClear(p) {
    if (nearFall(p) || pits.at(p.x, p.z)) return false
    let u = Math.floor((p.x / w + 0.5) * 1024),
      v = Math.floor((p.z / d + 0.5) * 1024)
    return !hd.userData.wetAt(p.x, p.z) && !cityBuffer[4 * (v * 1024 + u) + 3]
  }
  const faceStreet = urban.render(scene, hd, w, d, coverMap, metre, cityClear)
  farmLandscape(scene, hd, w, d, nx, nz, coverMap, hints, clearOfRoad, network, ag, labels, faceStreet)
  const forest = new T.Group()
  scene.add(forest)
  function miniPlace(p, name) {
    let y = hd.userData.sample(p.x, p.z)
    return { name, x: p.x, y: Number.isFinite(y) ? y : p.y, z: p.z }
  }
  function regional(list) {
    let records = list.map(p => {
      let r = propNoise(p.x, p.z, 9)
      const habitat = habitatIds[p.k]
      if (p.leaf == null && habitat >= 14) {
        const models = naturalProfiles[habitat][3]
        const grove = propNoise(Math.floor(p.x * 3), Math.floor(p.z * 3), 91)
        return miniPlace(p, models[Math.floor((r * 0.68 + grove * 0.32) * models.length)])
      }
      let conifer =
        p.leaf ?? propNoise(p.x, p.z, 1) < ([0.45, 0.04, 0.2, 0.35, 0.5, 0.72, 0.97][p.region] ?? 0.45)
      return miniPlace(
        p,
        conifer
          ? r < 0.46
            ? 'sapin'
            : r < 0.84
              ? 'epinette'
              : 'pin'
          : r < 0.44
            ? 'erable'
            : r < 0.7
              ? 'bouleau'
              : 'chene',
      )
    })
    miniBatch(forest, records, 0.045 * modelAssetScale)
  }
  regional(trees)
  miniBatch(
    scene,
    houses.map(p => miniPlace(p, p.model)),
    0.041 * modelAssetScale,
  )
  pits.finish(hd, scene, roadFree)
  // Contact footprints in map space. One byte per texel, shared by all biomes.
  function bakeContacts() {
    const start = performance.now(),
      n = 1024,
      data = terrainShade,
      lite = data.slice(),
      sx = n / w,
      sz = n / d
    let count = 0
    scene.traverse(m => {
      if (!m.isInstancedMesh || !m.name.startsWith('Biome ·')) return
      const boxy =
        m.name.includes('~') ||
        /Pavillon|Bourg|Cottage|Marinière|chalet|maison|grange|fermette|Usine|Atelier|Tour|Sommet|Duplex|Boutique|Résidence|Mairie|Clocher|Phare/.test(
          m.name,
        )
      if (/fleurs|herbes|roseaux|cloture|neige/.test(m.name)) return
      m.geometry.computeBoundingBox()
      const box = m.geometry.boundingBox,
        size = box.getSize(new V()),
        centre = box.getCenter(new V())
      const a = m.instanceMatrix.array
      for (let i = 0; i < m.instanceMatrix.count; i++) {
        const k = i * 16,
          c = a[k],
          s = a[k + 8],
          scale = Math.hypot(c, s)
        if (!scale) continue
        const u = c / scale,
          v = s / scale
        const x = (a[k + 12] + centre.x * c + centre.z * s + w * 0.5) * sx - 0.5,
          z = (a[k + 14] - centre.x * s + centre.z * c + d * 0.5) * sz - 0.5
        const rx = Math.max(1.6 / sx, size.x * scale * (boxy ? 0.96 : 0.87)),
          rz = Math.max(1.6 / sz, size.z * scale * (boxy ? 0.96 : 0.87))
        const dx = sx * (Math.abs(u) * rx + Math.abs(v) * rz),
          dz = sz * (Math.abs(v) * rx + Math.abs(u) * rz)
        const xmax = Math.min(n - 1, x + dx),
          zmax = Math.min(n - 1, z + dz)
        for (let j = Math.max(0, Math.ceil(z - dz)); j <= zmax; j++)
          for (let h = Math.max(0, Math.ceil(x - dx)); h <= xmax; h++) {
            const X = (h - x) / sx,
              Z = (j - z) / sz,
              A = (X * u - Z * v) / rx,
              B = (X * v + Z * u) / rz
            const t = 1 - (boxy ? Math.max(A * A, B * B) : A * A + B * B)
            if (t <= 0) continue
            const id = j * n + h
            const shade = Math.round(255 * t * t * (3 - 2 * t))
            data[id] = Math.max(data[id], shade)
            if (i < (m.userData.lightCount ?? m.count)) lite[id] = Math.max(lite[id], shade)
          }
        count++
      }
    })
    const tex = new T.DataTexture(lightMode ? lite : data, n, n, T.RedFormat)
    hd.userData.switchContacts = () => {
      tex.image.data = lightMode ? lite : data
      tex.needsUpdate = true
    }
    tex.magFilter = T.LinearFilter
    tex.minFilter = T.LinearMipmapLinearFilter
    tex.generateMipmaps = true
    tex.needsUpdate = true
    const mat = hd.material[0] || hd.material,
      compile = mat.onBeforeCompile
    mat.onBeforeCompile = function (shader, renderer) {
      compile.call(this, shader, renderer)
      shader.uniforms.contactMap = { value: tex }
      shader.uniforms.contactSpan = { value: new T.Vector2(w, d) }
      shader.fragmentShader =
        'uniform sampler2D contactMap;uniform vec2 contactSpan;\n' +
        shader.fragmentShader.replace(
          '#include <roughnessmap_fragment>',
          `
 float contact=texture2D(contactMap,groundPos.xz/contactSpan+.5).r;
 diffuseColor.rgb*=1.-.46*contact;
 #include <roughnessmap_fragment>`,
        )
    }
    hd.geometry.addEventListener('dispose', () => tex.dispose())
    hd.userData.contactStats = { count, ms: performance.now() - start }
  }
  bakeContacts()

  let box = [
    (Math.atan(Math.sinh((0.5 - cy - d / 2 / s) * tau)) * 180) / PI,
    (cx - w / 2 / s - 0.5) * 360,
    (Math.atan(Math.sinh((0.5 - cy + d / 2 / s) * tau)) * 180) / PI,
    (cx + w / 2 / s - 0.5) * 360,
  ]
    .map(x => x.toFixed(5))
    .join(',')
  function refine(elements) {
    let mask = document.createElement('canvas')
    mask.width = mask.height = 960
    let brush = mask.getContext('2d')
    let validWays = elements.filter(
      o =>
        o.geometry?.length > 3 &&
        o.nodes?.[0] === o.nodes?.at(-1) &&
        ['mixed', 'broadleaved', 'needleleaved'].includes(o.tags.leaf_type),
    )
    for (let o of validWays) {
      brush.fillStyle = { mixed: '#0000ff', broadleaved: '#ff0000', needleleaved: '#00ff00' }[
        o.tags.leaf_type
      ]
      brush.beginPath()
      o.geometry.forEach(({ lat, lon }, i) => {
        let p = { lat: (lat * PI) / 180, lon: (lon * PI) / 180 },
          x = (((X(p) - cx) * s) / w + 0.5) * 960,
          y = (((Z(p) - cy) * s) / d + 0.5) * 960
        i ? brush.lineTo(x, y) : brush.moveTo(x, y)
      })
      brush.fill()
    }
    let px = brush.getImageData(0, 0, 960, 960).data,
      cones = [],
      balls = [],
      unknown = []

    for (let m of [...forest.children]) {
      forest.remove(m)
      m.geometry.dispose()
      m.material.dispose()
      m.dispose()
    }
    for (let p of trees) {
      let i =
        4 *
        (Math.max(0, Math.floor((p.x / w + 0.5) * 960)) +
          960 * Math.max(0, Math.floor((p.z / d + 0.5) * 960)))
      p.leaf = px[i + 3] < 120 || px[i + 2] > 120 ? undefined : px[i + 1] > 120
    }
    regional(trees)
    setRelief(reliefChoice)
    draw()
    return validWays
  }
  let notes = [
    bundled ? 'Relief Mapzen intégré' : '',
    mappedCount ? 'Rives OSM simplifiées' : '',
    !north?.classes.size && !atlas.counts.size && !local && template ? 'OpenStreetMap' : '',
    estimated ? '' : Math.round(min) + ' à ' + Math.round(max) + ' m',
    !local && flat > nx * nz * 0.55 ? 'terrain surtout plat' : '',
    ...[
      '',
      [
        waterTypes.includes(1) ? 'lacs' : '',
        waterTypes.includes(2) ? 'rivières' : '',
        !waterTypes.includes(1) && !waterTypes.includes(2) ? 'eau' : '',
      ]
        .filter(Boolean)
        .join(' · '),
      'boisés',
      'bâti',
      'cultures',
      'arbustes',
      'prairies',
      'sol nu',
      'neige',
      'milieux humides',
      'mousses',
    ].filter((v, i) => v && stats[i] > 2),
    local ? '' : !template ? 'OSM indisponible' : missing ? 'couverture partielle' : '',
  ]
    .filter(Boolean)
    .join(' · ')
  function treeAt(x, z) {
    let i = Math.floor((x / w + 0.5) * nx),
      j = Math.floor((z / d + 0.5) * nz)
    return biomeMap[j * nx + i] || 0
  }
  function waterAt(x, z) {
    let i = Math.floor((x / w + 0.5) * nx),
      j = Math.floor((z / d + 0.5) * nz),
      p = i + j * nx
    return i < 0 || i >= nx || j < 0 || j >= nz
      ? [0, 0, 0]
      : [waterTypes[p], directions[2 * p], directions[2 * p + 1]]
  }
  function classAt(x, z) {
    let i = Math.floor((x / w + 0.5) * nx),
      j = Math.floor((z / d + 0.5) * nz)
    return i < 0 || i >= nx || j < 0 || j >= nz ? 0 : coverMap[j * nx + i]
  }
  return {
    network,
    ink,
    waterTypes,
    waterAt,
    minWidth,
    hd,
    ground,
    buildMs,
    north,
    treeAt,
    nx,
    nz,
    min,
    classAt,
    local: estimated,
    bundled,
    bio:
      townInfo(hd) +
      (ag.fields.length || ag.sources.length || ag.cuts
        ? '<details><summary>Champs · ' +
          [
            ag.fields.length ? ag.fields.length + ' parcelles FADQ 2025' : '',
            ...ag.sources,
            ag.cuts ? 'Limites OSM' : '',
          ]
            .filter(Boolean)
            .join(' · ') +
          '</summary>Orientation estimée. Cultures stylisées si inconnues. <a href="https://www.donneesquebec.ca/recherche/dataset/1995c916-81e5-4eed-9142-c3763423dfc8">BDPPAD © Gouvernement du Québec, La Financière agricole du Québec</a>, contours simplifiés, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Inventaire annuel des cultures © Agriculture et Agroalimentaire Canada, Licence du gouvernement ouvert – Canada. USDA NASS Cropland Data Layer.</details>'
        : '') +
      (north?.summary() || '') +
      (north?.classes.size ? '' : atlas.summary()),
    available: atlas.counts.size,
    box,
    refine,
    origin,
    valid,
    place,
    notes,
    X,
    Z,
    height,
    scene,
    factor,
    w,
    d,
  }
}

// Constrain a separate water mesh to the same vertices as its banks.
// Work in elevation metres before the model's vertical exaggeration is applied.
function fitWater(nx, nz, cover, heights) {
  const stride = nx + 1,
    N = heights.length,
    links = new Uint8Array(N),
    wet = [],
    neighbors = []
  for (let cell = 0; cell < cover.length; cell++) {
    if (cover[cell] !== 1) continue
    const a = cell + Math.floor(cell / nx)
    links[a] |= 10
    links[a + 1] |= 9
    links[a + stride] |= 6
    links[a + stride + 1] |= 5
  }
  if (!links.some(Boolean)) return
  const raw = Float64Array.from(heights),
    base = raw.slice(),
    lower = raw.slice(),
    upper = raw.slice()
  for (let i = 0; i < N; i++) {
    const flags = links[i]
    if (!flags) continue
    const list = []
    if (flags & 1) list.push(i - 1)
    if (flags & 2) list.push(i + 1)
    if (flags & 4) list.push(i - stride)
    if (flags & 8) list.push(i + stride)
    wet.push(i)
    neighbors.push(list)
    let values = [raw[i], ...list.map(k => raw[k])].sort((a, b) => a - b)
    let local = values[Math.floor((values.length - 1) * 0.35)]
    lower[i] = Math.max(values[0], raw[i] - Math.min(5, 0.8 + 0.65 * (values.at(-1) - values[0])))
    upper[i] = Math.min(values.at(-1), raw[i] + 0.35)
    base[i] = Math.max(lower[i], Math.min(upper[i], local))
  }
  // Preserve the level of broad, flat water bodies without extending it up tributaries.
  let current = base.slice(),
    next = base.slice()
  for (let pass = 0; pass < 10; pass++) {
    for (let k = 0; k < wet.length; k++) {
      const i = wet[k],
        list = neighbors[k]
      let sum = 0
      for (let j of list) sum += current[j]
      const h = (sum + 0.7 * base[i]) / (list.length + 0.7)
      next[i] = Math.max(lower[i], Math.min(upper[i], h))
    }
    const tmp = current
    current = next
    next = tmp
  }
  for (let i of wet) heights[i] = current[i]
}

// Refine the water footprint near mapped bridge abutments. The road's
// geographic endpoints, length and curvature remain unchanged.
// Metres in route space. Inspect the entire centreline, including ground edges
// missed by the router. Keep shared endpoint objects for pavement joins.
// Match the two clipping tests used by the shoreline mesh.
function filterVisibleDecks(net, w, d, cols, rows, coverage, base, level, gap) {
  const unit = net.unit,
    cell = gap / unit
  function wet(x, z) {
    let u = ((x * unit) / w + 0.5) * (cols - 1),
      v = ((z * unit) / d + 0.5) * (rows - 1)
    if (u < 0 || v < 0 || u >= cols - 1 || v >= rows - 1) return false
    let i = Math.floor(u),
      j = Math.floor(v),
      k = j * cols + i
    u -= i
    v -= j
    const at = a =>
      (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + cols] * (1 - u) + a[k + cols + 1] * u) * v
    return at(coverage) > 0.345 && Math.abs(at(base) - at(level)) < 1.03 * gap
  }
  const out = []
  for (let road of net.roads) {
    if (road.structure !== 'bridge') {
      out.push(road)
      continue
    }
    let line = road.line,
      stations = [0],
      run = 0,
      best = 0,
      centre = 0,
      lo = Infinity,
      hi = 0
    let width = 28 * Math.max(0.34, Math.min(1, Math.max(w, d) / unit / 5700))
    for (let i = 1; i < line.length; i++) {
      let a = line[i - 1],
        b = line[i],
        dx = b.x - a.x,
        dz = b.z - a.z,
        len = Math.hypot(dx, dz),
        n = Math.ceil(len / 2)
      stations.push(stations.at(-1) + len)
      for (let j = 0; j < n; j++) {
        let t = (j + 0.5) / n,
          x = a.x + t * dx,
          z = a.z + t * dz,
          s = stations[i - 1] + (len * (j + 1)) / n
        let offset = (width * 1.12 + 3) / len
        if (wet(x, z) && wet(x + dz * offset, z - dx * offset) && wet(x - dz * offset, z + dx * offset)) {
          run += len / n
          if (run > best) {
            best = run
            centre = s - run / 2
          }
          if (run >= Math.max(6, Math.min(18, cell * 0.6))) {
            lo = Math.min(lo, s - run)
            hi = s
          }
        } else run = 0
      }
    }
    let length = stations.at(-1)
    if (!hi || best < Math.max(7, Math.min(22, width * 0.5))) {
      road.protectedSpan = true
      road.structure = 'ground'
      delete road.model
      out.push(road)
      continue
    }
    // Leave enough bearing on each bank. Preserve the original GPX centreline.
    let pad = Math.max(9, width * 0.62, Math.min(180, best * 0.24)),
      start = Math.max(0, lo - pad),
      end = Math.min(length, hi + pad)
    if (start < width * 1.5) start = 0
    if (length - end < width * 1.5) end = length
    let first = line[0],
      from = 0
    function section(to, bridge) {
      if (to <= from) return
      let arr = [first]
      for (let i = 1; i < line.length; i++) {
        if (stations[i] <= from) continue
        if (stations[i] < to) {
          arr.push(line[i])
          continue
        }
        let a = line[i - 1],
          b = line[i],
          t = (to - stations[i - 1]) / (stations[i] - stations[i - 1])
        first = stations[i] === to ? b : { x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) }
        arr.push(first)
        break
      }
      out.push({
        ...road,
        line: arr,
        structure: bridge ? 'bridge' : 'ground',
        apronStart: 0,
        apronEnd: 0,
        channel: { length: best, centre: centre - start },
      })
      from = to
    }
    section(start, false)
    section(end, true)
    section(length, false)
  }
  net.roads = out
}

function inspectCrossings(net, probe) {
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
  const roads = [],
    audit = (net.bridgeAudit = { mapped: 0, inferred: 0, unknownMetres: 0, review: 0, pending: [] })
  for (const road of net.roads) {
    if (road.structure === 'bridge') audit.mapped++
    if (road.structure === 'tunnel' || ['ferry', 'rail_ferry', 'ford'].includes(road.kind)) {
      roads.push(road)
      continue
    }
    const line = road.line,
      stations = [0],
      runs = []
    let open = null
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1],
        b = line[i],
        len = distance(a, b),
        steps = Math.ceil(len / 3)
      for (let j = 0; j < steps; j++) {
        const t = (j + 0.5) / steps,
          x = a.x + (b.x - a.x) * t,
          z = a.z + (b.z - a.z) * t
        const dx = (b.x - a.x) / len,
          dz = (b.z - a.z) / len
        const flags = probe(x, z, dx, dz),
          m = stations[i - 1] + (len * j) / steps
        if (flags === null) audit.unknownMetres += len / steps
        if (!flags) {
          open = null
          continue
        }
        if (!open) {
          open = { x, z, start: m, tag: 0, water: 0 }
          runs.push(open)
        }
        open.end = m + len / steps
        open.lastX = x
        open.lastZ = z
        if (flags & 1) open.water += len / steps
        if (flags & 2) open.tag += len / steps
      }
      stations.push(stations[i - 1] + len)
    }
    const total = stations.at(-1)
    if (road.structure === 'bridge') {
      road.waterRuns = runs.filter(r => r.water > 0)
      roads.push(road)
      continue
    }
    const spans = []
    for (const r of runs) {
      if (r.tag < 4 && (r.water < 9 || r.start < 2 || r.end > total - 2)) {
        if (r.water >= 5) {
          audit.review++
          audit.pending.push({ x: r.x, z: r.z, lastX: r.lastX, lastZ: r.lastZ, length: r.water })
        }
        continue
      }
      let lo = Math.max(0, r.start - 5),
        hi = Math.min(total, r.end + 5)
      if (lo < 8) lo = 0
      if (total - hi < 8) hi = total
      if (spans.length && spans.at(-1).hi + 12 >= lo) spans.at(-1).hi = hi
      else spans.push({ lo, hi, source: r.tag >= 4 ? 'vector' : 'water' })
    }
    if (!spans.length) {
      roads.push(road)
      continue
    }
    let start = 0,
      first = line[0],
      k = 1
    function emit(end, span) {
      if (end <= start) return
      let pts = [first]
      while (k < line.length - 1 && stations[k] < end) {
        if (stations[k] > start) pts.push(line[k])
        k++
      }
      const a = line[k - 1],
        b = line[k],
        t = (end - stations[k - 1]) / (stations[k] - stations[k - 1] || 1)
      first =
        end === total ? line.at(-1) : t === 1 ? b : { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }
      pts.push(first)
      roads.push({
        ...road,
        line: pts,
        structure: span ? 'bridge' : road.structure,
        detectedBy: span?.source,
      })
      if (span) audit.inferred++
      start = end
    }
    for (let r of spans) {
      emit(r.lo)
      emit(r.hi, r)
    }
    emit(total)
  }
  net.roads = roads
  // Join only continuous links. Branches and direction changes remain intact.
  const ends = new Map()
  for (let r of roads)
    for (let p of [r.line[0], r.line.at(-1)]) {
      const key = p.x.toFixed(2) + ',' + p.z.toFixed(2)
      if (!ends.has(key)) ends.set(key, [])
      ends.get(key).push(r)
    }
  const removed = new Set()
  for (let r of roads) {
    if (removed.has(r) || r.structure !== 'bridge') continue
    for (let reverse of [false, true]) {
      if (reverse) r.line.reverse()
      while (true) {
        let p = r.line.at(-1),
          links = ends.get(p.x.toFixed(2) + ',' + p.z.toFixed(2))
        if (links.length !== 2) break
        let q = links.find(t => t !== r && !removed.has(t))
        if (!q || q.structure !== 'bridge' || q.both !== r.both) break
        let next = q.line[0] === p ? q.line : q.line.slice().reverse()
        if (distance(next[0], p) > 0.02) break
        let a = r.line.at(-2),
          b = next[1]
        if ((p.x - a.x) * (b.x - p.x) + (p.z - a.z) * (b.z - p.z) < 0.65 * distance(a, p) * distance(b, p))
          break
        if (q.detectedBy === 'water') r.detectedBy = 'water'
        r.line = r.line.concat(next.slice(1))
        removed.add(q)
      }
      if (reverse) r.line.reverse()
    }
  }
  net.roads = roads.filter(r => !removed.has(r))
  for (let r of net.roads)
    if (r.structure === 'bridge') {
      let pos = 0,
        wet = 0,
        longest = 0,
        centre = 0
      for (let j = 1; j < r.line.length; j++) {
        let a = r.line[j - 1],
          b = r.line[j],
          len = distance(a, b),
          steps = Math.ceil(len / 4)
        for (let k = 0; k < steps; k++) {
          let t = (k + 0.5) / steps
          pos += len / steps
          if (probe(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t, 0, 0) & 1) wet += len / steps
          else wet = 0
          if (wet > longest) {
            longest = wet
            centre = pos - wet / 2
          }
        }
      }
      r.channel = { length: longest, centre }
    }
}

async function bridgeShorelines(
  net,
  template,
  cx,
  cy,
  s,
  w,
  d,
  cols,
  rows,
  field,
  level,
  grid,
  waterId,
  types,
  urban,
) {
  const logIncident = incidentReporter()
  if (!net) return
  if (!template) {
    inspectCrossings(net, () => null)
    return
  }
  const n = 16384,
    size = 512,
    step = s / n,
    needed = new Map(),
    zones = []
  const cell = Math.max(w / (cols - 1), d / (rows - 1))
  const key = (x, y) => x + 65536 * y
  for (let road of net.roads) {
    if (road.structure !== 'bridge') continue
    let a = road.line[0],
      b = road.line.at(-1),
      length = Math.hypot(a.x - b.x, a.z - b.z)
    if (length < 80) continue
    for (let p of [a, b]) {
      let x = p.x * net.unit,
        z = p.z * net.unit
      let extent = Math.min(0.45 * step, Math.max(8 * cell, Math.min(620 * net.unit, 16 * cell)))
      let u = cx * n + x / step,
        v = cy * n + z / step,
        r = extent / step
      let xmin = Math.max(0, Math.floor(((x - extent) / w) * (cols - 1) + (cols - 1) / 2))
      let xmax = Math.min(cols - 1, Math.ceil(((x + extent) / w) * (cols - 1) + (cols - 1) / 2))
      let ymin = Math.max(0, Math.floor(((z - extent) / d) * (rows - 1) + (rows - 1) / 2))
      let ymax = Math.min(rows - 1, Math.ceil(((z + extent) / d) * (rows - 1) + (rows - 1) / 2))
      let id = -1,
        best = Infinity
      for (let j = ymin; j <= ymax; j++)
        for (let i = xmin; i <= xmax; i++) {
          let k = j * cols + i
          if (waterId[k] < 0) continue
          let dist = ((i / (cols - 1) - 0.5) * w - x) ** 2 + ((j / (rows - 1) - 0.5) * d - z) ** 2
          if (dist < best) {
            best = dist
            id = waterId[k]
          }
        }
      if (id < 0 || best > extent * extent * 0.36 || needed.size >= 24) continue
      zones.push({ x, z, extent, xmin, xmax, ymin, ymax, id })
      for (let i = Math.floor(u - r); i <= Math.floor(u + r); i++)
        for (let j = Math.floor(v - r); j <= Math.floor(v + r); j++) needed.set(key(i, j), { i, j })
    }
  }
  // Query the existing vector tiles for both bridge axes and water polygons.
  for (const road of net.roads) {
    for (let j = 1; j < road.line.length; j++) {
      let a = road.line[j - 1],
        b = road.line[j],
        count = Math.ceil(((Math.hypot(a.x - b.x, a.z - b.z) * net.unit) / step) * 3)
      for (let k = 0; k <= count; k++) {
        let t = k / (count || 1),
          i = Math.floor(cx * n + ((a.x + (b.x - a.x) * t) * net.unit) / step),
          j0 = Math.floor(cy * n + ((a.z + (b.z - a.z) * t) * net.unit) / step)
        if (!needed.has(key(i, j0))) needed.set(key(i, j0), { i, j: j0 })
      }
    }
  }
  let queue = [...needed.values()]
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      while (queue.length) {
        let tile = queue.pop(),
          { i, j } = tile
        try {
          let data = await requestData(template.replace('{z}', 14).replace('{x}', i).replace('{y}', j)).then(
            r => r.arrayBuffer(),
          )
          let layers = new TileReader(new BinaryReader(new Uint8Array(data))).layers
          let { water: layer, transportation: transport } = layers
          try {
            urban.detailTile(layers, i, j, cx, cy, s, w, d)
          } catch (e) {
            logIncident('Décor urbain', e)
          }
          tile.axes = []
          if (transport)
            for (let k = 0; k < transport.length; k++) {
              let f = transport.feature(k),
                p = f.properties
              if (
                f.type !== 2 ||
                !['bridge', 'tunnel'].includes(p.brunnel) ||
                ['rail', 'transit', 'construction', 'aerialway'].includes(p.class)
              )
                continue
              for (let line of f.loadGeometry())
                for (let m = 1; m < line.length; m++) {
                  let a = line[m - 1],
                    b = line[m],
                    scale = step / net.unit / f.extent
                  let x = ((i - cx * n) * step) / net.unit + a.x * scale,
                    z = ((j - cy * n) * step) / net.unit + a.y * scale
                  let u = (b.x - a.x) * scale,
                    v = (b.y - a.y) * scale,
                    len = Math.hypot(u, v)
                  if (len) tile.axes.push({ x, z, u, v, len, tunnel: p.brunnel === 'tunnel' })
                }
            }
          if (!layer) continue

          let c = document.createElement('canvas')
          c.width = c.height = size
          let ctx = c.getContext('2d')
          for (let k = 0; k < layer.length; k++) {
            let f = layer.feature(k)
            if (
              f.type !== 3 ||
              f.properties.class === 'swimming_pool' ||
              f.properties.subclass === 'swimming_pool' ||
              f.properties.brunnel === 'tunnel'
            )
              continue
            ctx.beginPath()
            for (let ring of f.loadGeometry()) {
              ring.forEach((p, k) =>
                ctx[k ? 'lineTo' : 'moveTo']((p.x * size) / f.extent, (p.y * size) / f.extent),
              )
              ctx.closePath()
            }
            ctx.fill('evenodd')
          }
          tile.mask = ctx.getImageData(0, 0, size, size).data
        } catch (error) {
          logIncident('OpenFreeMap', error)
        }
      }
    }),
  )
  function sample(x, z) {
    let u = cx * n + x / step,
      v = cy * n + z / step,
      i = Math.floor(u),
      j = Math.floor(v)
    let mask = needed.get(key(i, j))?.mask
    if (!mask) return null
    return mask[4 * (Math.floor((v - j) * size) * size + Math.floor((u - i) * size)) + 3] / 255
  }
  function probe(x, z, dx, dz) {
    let X = x * net.unit,
      Z = z * net.unit,
      i = Math.floor(cx * n + X / step),
      j = Math.floor(cy * n + Z / step)
    let tile = needed.get(key(i, j))
    if (!tile?.axes) return null
    let best = 6,
      tag = 0
    if (dx || dz)
      for (let e of tile.axes) {
        if (Math.abs(dx * e.u + dz * e.v) < 0.88 * e.len) continue
        let u = x - e.x,
          v = z - e.z,
          t = (u * e.u + v * e.v) / (e.len * e.len)
        if (t < 0 || t > 1) continue
        let d = Math.hypot(u - t * e.u, v - t * e.v)
        if (d < best) {
          best = d
          tag = e.tunnel ? -1 : 2
        }
      }
    if (tag < 0) return 0
    if (sample(X, Z) > 0.5) {
      let offset = 5 * net.unit
      if (sample(X - dz * offset, Z + dx * offset) > 0.5 && sample(X + dz * offset, Z - dx * offset) > 0.5)
        tag |= 1
    }
    return tag
  }
  inspectCrossings(net, probe)

  let weights = new Float32Array(field.length),
    updated = 0
  for (let zone of zones) {
    let { x, z, extent, xmin, xmax, ymin, ymax, id } = zone
    let found = false
    for (let j = -3; j <= 3; j++)
      for (let i = -3; i <= 3; i++) if (sample(x + i * cell * 0.5, z + j * cell * 0.5) > 0.5) found = true
    if (!found) continue
    for (let j = ymin; j <= ymax; j++)
      for (let i = xmin; i <= xmax; i++) {
        let k = j * cols + i,
          u = (i / (cols - 1) - 0.5) * w,
          v = (j / (rows - 1) - 0.5) * d
        let t = Math.min(1, (1 - Math.hypot(u - x, v - z) / extent) * 2.5)
        if (t <= 0) continue
        let alpha = t * t * (3 - 2 * t)
        if (alpha <= weights[k]) continue
        let count = 0,
          sum = 0
        for (let a = -2; a <= 2; a++)
          for (let b = -2; b <= 2; b++) {
            let wet = sample(u + a * cell * 0.2, v + b * cell * 0.2)
            if (wet != null) {
              count++
              sum += wet
            }
          }
        if (count < 15) continue
        let f = (alpha - weights[k]) / (1 - weights[k])
        field[k] += (sum / count - field[k]) * f
        level[k] = field[k] * grid[k]
        weights[k] = alpha
        if (field[k] > 0.01 && waterId[k] < 0) waterId[k] = id
        updated++
      }
  }
  // Where a mapped approach still crosses open water, continue only the
  // visual deck along the existing centreline. Never cross a junction.
  for (let road of net.roads.filter(r => r.structure === 'bridge')) {
    let length = 0
    for (let i = 1; i < road.line.length; i++)
      length += Math.hypot(road.line[i].x - road.line[i - 1].x, road.line[i].z - road.line[i - 1].z)
    if (length < 80) continue
    for (let end of [0, 1]) {
      let anchor = road.line.at(end ? -1 : 0)
      let links = net.roads.filter(r => r !== road && (r.line[0] === anchor || r.line.at(-1) === anchor))
      if (links.length !== 1) continue
      let next = links[0]
      if (
        next.structure !== 'ground' ||
        next.unverified ||
        next.kind !== road.kind ||
        next.both !== road.both
      )
        continue
      let flip = next.line[0] !== anchor,
        line = flip ? next.line.slice().reverse() : next.line
      let max = Math.min(400, 0.32 * length),
        dist = 0,
        wet = 0,
        dry = 0,
        ready = false
      for (let i = 1; i < line.length && !ready; i++) {
        let a = line[i - 1],
          b = line[i],
          dx = b.x - a.x,
          dz = b.z - a.z,
          L = Math.hypot(dx, dz),
          steps = Math.ceil(L / 5)
        for (let k = 1; k <= steps; k++) {
          let t = k / steps,
            x = a.x + t * dx,
            z = a.z + t * dz
          dist += L / steps
          if (dist > max) {
            ready = true
            break
          }
          let value = sample(x * net.unit, z * net.unit)
          if (value == null) {
            ready = true
            break
          }
          if (value > 0.5) {
            wet = dist
            dry = 0
          } else dry += L / steps
          if (dry > 18 && wet === 0) {
            ready = true
            break
          }
          if (wet < 35 || dry < 16) continue
          let joint = { x, z },
            rest = [joint, ...line.slice(i)]
          if (Math.hypot(b.x - x, b.z - z) < 0.05) rest.splice(1, 1)
          if (rest.length < 2) {
            ready = true
            break
          }
          let extension = [...line.slice(1, i), joint]
          next.line = flip ? rest.reverse() : rest
          if (end) {
            road.line.push(...extension)
            road.apronEnd = dist
          } else {
            road.line.unshift(...extension.reverse())
            road.apronStart = dist
          }
          ready = true
          break
        }
      }
    }
  }

  // The bank extension can absorb a wet approach. Check both ends and the
  // midpoint against a single deck before removing a pending review.
  const audit = net.bridgeAudit
  audit.pending = audit.pending.filter(
    p =>
      !net.roads.some(r => {
        if (r.structure !== 'bridge') return false
        return [0, 0.5, 1].every(t => {
          let x = p.x + t * (p.lastX - p.x),
            z = p.z + t * (p.lastZ - p.z)
          return r.line.some((b, j) => {
            if (!j) return false
            let a = r.line[j - 1],
              dx = b.x - a.x,
              dz = b.z - a.z
            let u = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)))
            return Math.hypot(x - a.x - u * dx, z - a.z - u * dz) < 8
          })
        })
      }),
  )
  audit.review = audit.pending.length

  net.adjustedBanks = updated
  return weights
}
