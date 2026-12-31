// Projette le GPX, charge les tuiles et construit la scène de terrain.
import { bankCoverage, channelFloor, channelSupport, prepareShoreGrid, smoothGrid } from './shore-grid.js'
import { shoreVectors } from './shore-vectors.js'
import { fitWater, filterVisibleDecks, prepareRoadTiles, bridgeShorelines } from './banks.js'
import { incidentReporter } from '../diagnostics.js'
import { circumferenceM, unitsPerMetre } from '../geo.js'
import { services, vegetation as PIMENT_PROPS } from '../config.js'
import { createCanvas } from '../engine/context.js'
import { cos, tau, T, V, modelAssetScale } from '../engine/math.js'
import { fieldAtlas, osmFieldEdges, parcelGrid, farmLandscape } from './farm.js'
import { northAtlas, biomeAtlas, cyclingProfile } from './atlases.js'
import { requestData } from '../services.js'
import { valNetwork, streetGraph, completeMappedRoads } from './routing.js'
import { sceneryMap, quarryAtlas } from './scenery.js'
import { townGrid } from './urban.js'
import { TileReader, BinaryReader } from '../../lib/vector-tile.js'
import { naturalType, naturalMaterial, miniBatch } from './vegetation.js'
import { computeFrame, expandFrame, loadTerrainTiles } from './terrain-tiles.js'
import { footprintMask } from './contour.js'
import { naturalProfiles, propNoise } from './town.js'
import { riverInk, waterMaterial } from '../engine/water.js'
import { resolveChannels } from './hydrology.js'
import { paintShoals, shelfRange } from './shoals.js'
import { groundMaterial } from '../engine/ground.js'
import { indexSurface } from '../engine/surface-bvh.js'
import { installSectors, sectorKey } from '../engine/sectors.js'
import { identifyDecks } from './bridges.js'
import { gradeRoads } from './roads.js'
import { contactSize, terrainContacts, deckContacts, applyContacts } from './occlusion.js'
import { roadEnvelope } from './bends.js'
import { replaceShader } from '../shaders.js'

async function buildLand(
  parsed,
  local = false,
  matched = null,

  lookupBridges = false,
  progress = () => {},
  timing,
  signal,
  milestone = () => {},
) {
  const logIncident = incidentReporter()
  let { groups, valid } = parsed,
    points = groups.flat(),
    origin = points[0]
  const original = computeFrame(points)
  const frame = local ? original : expandFrame(original, groups)
  const { projectX, projectZ, cx, cy, mapScale, mapWidth, mapDepth, zoom, tilesPerAxis, unit, x0, y0 } = frame
  let canvas = createCanvas()
  canvas.width = canvas.height = 960
  let ctx = canvas.getContext('2d', { willReadFrequently: true }),
    place = '',
    nearest = Infinity
  const minWidth =
    (1.5 *
      Math.max(mapWidth / (2 * Math.round(mapWidth * 10)), mapDepth / (2 * Math.round(mapDepth * 10))) *
      circumferenceM *
      cos(Math.atan(Math.sinh(tau * (0.5 - cy))))) /
    mapScale
  const fieldsDone = timing.begin('Données agricoles')
  const agJob = fieldAtlas(cx, cy, mapScale, mapWidth, mapDepth, local, signal, frame.loops)
    .catch(error => {
      logIncident('Agriculture', error)
      return { fields: [], sources: [], crop: [] }
    })
    .finally(fieldsDone)
  const northDone = timing.begin('Occupation du sol et hydrographie')
  let lookup = local
    ? null
    : northAtlas(cx, cy, mapScale, mapWidth, mapDepth, minWidth, signal, frame.loops)
        .catch(e => {
          logIncident('Atlas nord-américain', e)
          return null
        })
        .finally(northDone)
  const atlasDone = timing.begin('Biomes')
  const atlasJob = biomeAtlas(cx, cy, mapScale, mapWidth, mapDepth, frame.loops).finally(atlasDone)
  // Le catalogue et les tuiles peuvent démarrer avant le décodage des biomes.
  atlasJob.catch(() => {})
  const sourceDone = timing.begin('Accès au catalogue cartographique')
  let template = local
    ? null
    : await requestData(services.osm.url + 'planet', signal)
        .then(r => r.json())
        .then(j => j.tiles[0])
        .catch(error => {
          logIncident('OpenFreeMap', error)
          return null
        })
  sourceDone()
  if (!template?.startsWith(services.osm.url)) template = null
  const roadJob = Promise.resolve(matched)
    .then(result => {
      matched = result
      return (
        (matched &&
          valNetwork(
            matched,
            projectX,
            projectZ,
            cx,
            cy,
            mapScale,
            unitsPerMetre(mapScale, origin.lat),
            mapWidth,
            mapDepth,
          )) ||
        streetGraph(
          groups,
          template,
          projectX,
          projectZ,
          cx,
          cy,
          mapScale,
          unitsPerMetre(mapScale, origin.lat),
          false,
          signal,
        ).catch(e => {
          logIncident('OpenFreeMap', e)
          return null
        })
      )
    })
    .then(async mapped => {
      signal.throwIfAborted()
      await completeMappedRoads(
        mapped,
        matched,
        groups,
        template,
        projectX,
        projectZ,
        cx,
        cy,
        mapScale,
        signal,
      )
      signal.throwIfAborted()
      return { mapped, completeTiles: prepareRoadTiles(mapped, template, cx, cy, mapScale, signal) }
    })
  // L'import peut être abandonné avant que le terrain attende ces résultats.
  roadJob.catch(() => {})

  // Keep polygon shorelines independent of biome pixels and estimated channel widths.
  const shoreCanvas = createCanvas(),
    res = 3072
  const vectors = shoreVectors(
    mapWidth,
    mapDepth,
    4 * Math.round(mapWidth * 10),
    4 * Math.round(mapDepth * 10),
  )
  shoreCanvas.width = shoreCanvas.height = res
  const banks = shoreCanvas.getContext('2d'),
    mappedTiles = new Set()
  const scenery = sceneryMap(cx, cy, mapScale, mapWidth, mapDepth),
    pits = quarryAtlas(mapWidth, mapDepth)
  const urban = townGrid(2 * Math.round(mapWidth * 10), 2 * Math.round(mapDepth * 10))
  urban.scenery = scenery
  const dividers = osmFieldEdges(2 * Math.round(mapWidth * 10), 2 * Math.round(mapDepth * 10))
  const habitatCanvas = createCanvas()
  habitatCanvas.width = habitatCanvas.height = 960
  const habitatBrush = habitatCanvas.getContext('2d', { willReadFrequently: true })
  function paint(buf, x, y) {
    let layers = new TileReader(new BinaryReader(new Uint8Array(buf))).layers

    let sx = (2 * Math.round(mapWidth * 10) * unit) / mapWidth,
      sz = (2 * Math.round(mapDepth * 10) * unit) / mapDepth
    if (zoom === 14) urban.detailTile(layers, x, y, cx, cy, mapScale, mapWidth, mapDepth)
    scenery.tile(layers, (x - x0) * unit, (y - y0) * unit, unit)
    pits.tile(layers.landuse, (x - x0) * unit, (y - y0) * unit, unit)
    dividers.tile(layers, (x - x0) * sx, (y - y0) * sz, sx, sz, urban)
    let waterLayer = layers.water
    if (waterLayer) {
      banks.save()
      banks.setTransform(
        (res * unit) / mapWidth,
        0,
        0,
        (res * unit) / mapDepth,
        ((x - x0) * res * unit) / mapWidth,
        ((y - y0) * res * unit) / mapDepth,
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
          vectors.add(ring, f.extent, (x - x0) * unit - mapWidth / 2, (y - y0) * unit - mapDepth / 2, unit, f)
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
      (960 * unit) / mapWidth,
      0,
      0,
      (960 * unit) / mapDepth,
      ((x - x0) * 960 * unit) / mapWidth,
      ((y - y0) * 960 * unit) / mapDepth,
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
            dist = Math.hypot(
              x + p.x / E - projectX(origin) * tilesPerAxis,
              y + p.y / E - projectZ(origin) * tilesPerAxis,
            )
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
              (960 * unit) / mapWidth,
              0,
              0,
              (960 * unit) / mapDepth,
              ((x - x0) * 960 * unit) / mapWidth,
              ((y - y0) * 960 * unit) / mapDepth,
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
          ctx.lineWidth = (width * mapScale) / (circumferenceM * cos(origin.lat) * unit)
          ctx.stroke()
        } else {
          ctx.fillStyle = col
          ctx.fill('evenodd')
        }
      }
    }
    ctx.restore()
  }
  const tilesDone = timing.begin('Tuiles, décodage et dessin')
  const { tiles, bundled, estimated, missing } = await loadTerrainTiles({
    selected: frame.selected,
    x0,
    y0,
    mapWidth,
    mapDepth,
    unit,
    zoom,
    local,
    template,
    paint,
    progress,
    logIncident,
    signal,
  })
  signal.throwIfAborted()
  tilesDone()
  await milestone(50, 'Building the terrain')
  let nx = 2 * Math.round(mapWidth * 10),
    nz = 2 * Math.round(mapDepth * 10),
    heights = [],
    min = Infinity,
    max = -Infinity
  const metres = unitsPerMetre(mapScale, origin.lat)
  const inside = footprintMask(frame, nx * 2, nz * 2)
  const shoreJob = mappedTiles.size
    ? prepareShoreGrid(
        { cols: nx * 2 + 1, rows: nz * 2 + 1, res, mappedTiles, x0, y0, unit, mapWidth, mapDepth, metres },
        banks,
        signal,
      )
    : null
  const [north, atlas] = await Promise.all([lookup, atlasJob])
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
  const profile = cyclingProfile(
    groups,
    p => ({ x: ((projectX(p) - cx) * mapScale) / metres, z: ((projectZ(p) - cy) * mapScale) / metres }),
    valid,
  )
  const estimate = estimated ? profile.localGrid(mapWidth, mapDepth, nx, nz, metres) : null
  function sampleMetres(i, j) {
    if (estimated) return estimate[j * (nx + 1) + i]
    let h = 0
    if (!estimated) {
      let x = (x0 + ((i / nx) * mapWidth) / unit) * 256 - 0.5,
        y = (y0 + ((j / nz) * mapDepth) / unit) * 256 - 0.5,
        u = Math.floor(x),
        v = Math.floor(y)
      function elevation(a, b) {
        let tile = tiles.get(Math.floor(a / 256) + ',' + Math.floor(b / 256))
        if (!tile) return null
        let k = 4 * ((a & 255) + 256 * (b & 255))
        return tile[k] * 256 + tile[k + 1] + tile[k + 2] / 256 - 32768
      }
      let center =
          elevation(Math.round(x), Math.round(y)) ??
          elevation(u, v) ??
          elevation(u + 1, v) ??
          elevation(u, v + 1) ??
          elevation(u + 1, v + 1) ??
          NaN,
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
      if (Number.isFinite(h) && inside((i / nx - 0.5) * mapWidth, (j / nz - 0.5) * mapDepth)) {
        min = Math.min(min, h)
        max = Math.max(max, h)
      }
      heights.push(h)
    }
  // Prolonger les échantillons de bord uniquement pour les filtres de lissage.
  // Les coins sans tuile ne doivent pas former de falaises à l'altitude zéro.
  if (frame.loops) {
    if (!Number.isFinite(min)) throw Error('Relief absent du contour')
    for (let j = 0; j <= nz; j++) {
      const start = j * (nx + 1),
        end = start + nx
      let k = start
      while (k <= end && !Number.isFinite(heights[k])) k++
      if (k > end) {
        heights.fill(min, start, end + 1)
        continue
      }
      heights.fill(heights[k], start, k)
      for (; k <= end; k++) if (!Number.isFinite(heights[k])) heights[k] = heights[k - 1]
    }
  }
  let metre = unitsPerMetre(mapScale, origin.lat),
    factor = Math.min(8, 3 / Math.max(0.001, (max - min) * metre)),
    reliefRange = max - min,
    defaultRelief = reliefRange < 100 ? 4 : reliefRange >= 1200 ? 1 : 2,
    scene = new T.Group()
  function gridHeight(i, j) {
    return (heights[j * (nx + 1) + i] - min) * metre * factor
  }
  function height(x, z) {
    let u = (x / mapWidth + 0.5) * nx,
      v = (z / mapDepth + 0.5) * nz,
      i = Math.floor(u),
      j = Math.floor(v)
    u -= i
    v -= j
    return u + v <= 1
      ? gridHeight(i, j) * (1 - u - v) + gridHeight(i + 1, j) * u + gridHeight(i, j + 1) * v
      : gridHeight(i + 1, j + 1) * (u + v - 1) +
          gridHeight(i + 1, j) * (1 - v) +
          gridHeight(i, j + 1) * (1 - u)
  }
  const baseDone = timing.begin('Terrain de base et attente agricole')
  const ag = await agJob,
    labels = parcelGrid(ag, nx, nz, mapWidth, mapDepth)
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
  dividers.count(coverMap, labels)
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
  resolveChannels(waterTypes, nx, nz)
  const waterDone = timing.begin('Ajustement des plans d’eau')
  fitWater(nx, nz, coverMap, heights)
  waterDone()
  const lake = [],
    tones = [],
    flow = []
  let landColors = new Uint32Array(nx * nz),
    trees = [],
    houses = []
  const bankSlope = new Uint8Array(nx * nz)
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const h = gridHeight(i, j),
        cell = j * nx + i,
        k = coverMap[cell],
        region = biomeMap[cell]
      const slope =
        Math.hypot(
          ((gridHeight(i + 1, j) - h) * nx) / mapWidth,
          ((gridHeight(i, j + 1) - h) * nz) / mapDepth,
        ) / factor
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
      bankSlope[cell] = Math.round(255 * T.MathUtils.smoothstep(slope, 0.025, 0.38))
      if (habitatIds[cell] > 1) color = naturalProfiles[habitatIds[cell]][2]
      if (k !== 1) {
        landColors[cell] = color
      }
    }
  const ink = riverInk(nx, nz, waterTypes, directions, flowSpeed, north?.reaches, coverMap)
  const meanLand = new T.Color(0),
    swatch = new T.Color()
  let dryCells = 0
  for (let rgb of landColors)
    if (rgb) {
      meanLand.add(swatch.setHex(rgb))
      dryCells++
    }
  if (dryCells) scene.userData.landMean = meanLand.multiplyScalar(1 / dryCells)
  let interval = [1, 2, 5, 10, 20, 50, 100, 200, 500].find(i => i >= (max - min) / 18) || 1000
  // Two samples per terrain edge. Keep the shoreline on its original shared edge.

  baseDone()
  await milestone(62, 'Connecting roads and rivers')
  const roadsDone = timing.begin('Attente réseau routier et raccords')
  const { mapped, completeTiles } = await roadJob
  roadsDone()
  signal.throwIfAborted()
  const network = mapped?.roads.length ? mapped : null
  if (network) network.metresAt = y => min + y / (metre * factor)
  if (network) network.profile = dem => profile.bind(dem, metre, metre * factor, min, estimated)
  let terrainShade,
    hd = null,
    buildMs = 0
  {
    const meshDone = timing.begin('Maillage détaillé avec routes et eau')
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
          zGrid[k] = gridHeight(a, b)
          continue
        }
        let base =
          i % 2 && j % 2
            ? (gridHeight(a + 1, b) + gridHeight(a, b + 1)) * 0.5
            : (gridHeight(a, b) + gridHeight(a + (i % 2), b + (j % 2))) * 0.5
        let value = estimated || mask[k] ? base : (sampleMetres(i * 0.5, j * 0.5) - min) * metre * factor
        zGrid[k] = Number.isFinite(value) ? base + Math.max(-0.045, Math.min(0.045, value - base)) : base
      }
    // A continuous coverage field gives the shoreline sub-cell detail. Smooth
    // elevations with water-only weights so a steep bank cannot pull water up.
    const field = new Float32Array(N),
      level = new Float32Array(N),
      waterId = new Int32Array(N).fill(-1)
    const coast = new Uint8Array(N)
    const blur = (input, passes) => smoothGrid(input, passes, cols)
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
    const channel = new Float32Array(N)
    // Keep the original selected river corridor before applying finer shoreline data.
    const corridor = Float32Array.from(field, (v, k) => (waterTypes[waterId[k]] === 2 ? v : 0))
    const oldFlow = blur(corridor, 4)

    const waiting = timing.begin('Attente du calcul des rives')
    const shoreGrid = await shoreJob
    signal.throwIfAborted()
    waiting()
    if (shoreGrid) timing.mark(shoreGrid.fallback ? 'Rives sur le fil principal' : 'Rives par worker')
    const mapped = shoreGrid?.mapped ?? new Float32Array(N)
    if (shoreGrid) {
      const { nearby, steps, range } = shoreGrid
      for (let k = 0; k < N; k++)
        if (steps[k] >= 0) {
          let u = (k % cols) / (cols - 1),
            v = Math.floor(k / cols) / (rows - 1)
          if (
            !mappedTiles.has(
              Math.floor(x0 + (u * mapWidth) / unit) + ',' + Math.floor(y0 + (v * mapDepth) / unit),
            )
          )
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
          channel[k] = channelFloor(mapped, k, cols)
        }
      for (let k = 0; k < N; k++) {
        if (nearby[k] < 0.002) continue
        let u = (k % cols) / (cols - 1),
          v = Math.floor(k / cols) / (rows - 1)
        if (
          !mappedTiles.has(
            Math.floor(x0 + (u * mapWidth) / unit) + ',' + Math.floor(y0 + (v * mapDepth) / unit),
          )
        )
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
      }
    }
    shoreCanvas.width = 1
    const banksDone = timing.begin('Rives, hydrographie et tuiles détaillées')
    const bankDetail = await bridgeShorelines(
      network,
      template,
      cx,
      cy,
      mapScale,
      mapWidth,
      mapDepth,
      cols,
      rows,
      field,
      level,
      zGrid,
      waterId,
      waterTypes,
      urban,
      signal,
      completeTiles,
    )
    signal.throwIfAborted()

    banksDone()
    await identifyDecks(network, cx, cy, mapScale, lookupBridges)
    // Restore the old connected channel only in under-resolved reaches.
    // Use the same field for the water surface, bed and bank cut.
    let restored = 0
    const breadth = blur(field, 10),
      priorIds = waterId.slice()
    for (let k = 0; k < N; k++) {
      if (breadth[k] > 0.42 || field[k] > 0.78) continue
      let fade = Math.min(1, (0.42 - breadth[k]) / 0.16)
      const support =
        k > cols && k < N - cols - 1 && k % cols && (k + 1) % cols ? channelSupport(channel, k, cols) : 0
      let target = Math.max(support * (1 - (bankDetail?.[k] || 0)), Math.min(0.85, oldFlow[k] * 1.28)) * fade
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
    // Reuse the channel scratch buffer for the signed contour. Keep the
    // nonnegative area fractions separate for height and biome weights.
    const contour = channel
    for (let k = 0; k < N; k++) {
      const confidence = Math.max(mapped[k], bankDetail?.[k] || 0)
      coverage[k] += (field[k] - coverage[k]) * confidence * 0.94
      contour[k] = bankCoverage(coverage[k], confidence, breadth[k])
    }
    vectors.align(contour, mapped, bankDetail)
    const gap = Math.min(mapWidth / (cols - 1), mapDepth / (rows - 1))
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
    // A narrow bend may connect on the detailed shore grid only. Resolve
    // missing labels from connected wet samples without crossing a bank.
    const unresolved = k => waterId[k] < 0 || waterTypes[waterId[k]] === 3
    const pending = []
    for (let k = 0; k < N; k++) {
      mask[k] = coverage[k] > 0.8 ? 1 : 0
      if (coverage[k] <= 0.345 || !unresolved(k)) continue
      for (const j of [k - 1, k + 1, k - cols, k + cols]) {
        if (coverage[j] > 0.345 && Math.abs((k % cols) - (j % cols)) <= 1 && !unresolved(j)) {
          pending.push(j)
          break
        }
      }
    }
    for (const k of pending) {
      for (const j of [k - 1, k + 1, k - cols, k + cols]) {
        if (coverage[j] > 0.345 && Math.abs((k % cols) - (j % cols)) <= 1 && unresolved(j)) {
          waterId[j] = waterId[k]
          pending.push(j)
        }
      }
    }
    pits.carve(zGrid, cols, rows, coverage, metre, factor)
    const baseGrade = blur(zGrid, 2),
      originalLevel = level.slice()
    if (network) filterVisibleDecks(network, mapWidth, mapDepth, cols, rows, contour, baseGrade, level, gap)
    const gradeDone = timing.begin('Géométrie routière et profils')
    const paving = network?.roads.length
      ? gradeRoads(network, mapWidth, mapDepth, cols, rows, zGrid, mask, factor, contour, level)
      : null
    gradeDone()
    // A broad height field avoids cutting a fresh notch at every triangle.

    // Resolve vertical disagreement in the display mesh only. The original
    // coverage and baseGrade still determine which side of the bank is wet.
    if (paving && valid) {
      const vert = metre * factor,
        dx = mapWidth / (cols - 1),
        dz = mapDepth / (rows - 1)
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
          const u = (p.x + mapWidth / 2) / dx,
            v = (p.z + mapDepth / 2) / dz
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
      shoreSource = new Int32Array(N),
      stepX = mapWidth / (cols - 1) / metre,
      stepZ = mapDepth / (rows - 1) / metre,
      diag = Math.hypot(stepX, stepZ)
    for (let k = 0; k < N; k++) {
      if (contour[k] > 0.345) offshore[k] = 2000
      shoreSource[k] = k
    }
    for (let dir of [1, -1]) {
      for (let k = dir === 1 ? 0 : N - 1; k >= 0 && k < N; k += dir) {
        if (!offshore[k]) continue
        let x = k % cols,
          b = k - dir * cols,
          left = dir === 1 ? x > 0 : x < cols - 1,
          right = dir === 1 ? x < cols - 1 : x > 0
        // Keep the source bank of the winning distance, including diagonals.
        let t = offshore[k],
          source = k
        if (left && offshore[k - dir] + stepX < t) {
          source = k - dir
          t = offshore[source] + stepX
        }
        if (b >= 0 && b < N) {
          if (offshore[b] + stepZ < t) {
            source = b
            t = offshore[b] + stepZ
          }
          if (left && offshore[b - dir] + diag < t) {
            source = b - dir
            t = offshore[source] + diag
          }
          if (right && offshore[b + dir] + diag < t) {
            source = b + dir
            t = offshore[source] + diag
          }
        }
        shoreSource[k] = shoreSource[source]
        offshore[k] = t
      }
    }
    // Signed washes: vegetation vs stone, sand vs silt. Average adjacent
    // land cells only, as the fine shoreline can cut across a coarse water cell.
    const green = new Int8Array(N),
      substrate = new Int8Array(N),
      steepness = new Uint8Array(N)
    const plants = [0, 0, 38, 58, -100, 45, 82, 100, 5, -8, -88, 0, -48, -70, 85, 64, 76]
    const earth = [0, 0, 25, 8, 0, -95, -65, -42, -100, 100, 8, 0, 0, 0, -12, -20, -16]
    for (let k = 0; k < N; k++) {
      if (offshore[k] > shelfRange || (!offshore[k] && !coverage[k])) continue
      const q = shoreSource[k]
      if (!offshore[q] && !green[q] && !substrate[q]) {
        const x = (q % cols) / 2,
          z = Math.floor(q / cols) / 2
        let g = 0,
          s = 0,
          slopeSum = 0,
          weight = 0
        for (let j = Math.max(0, Math.floor(z) - 1); j <= Math.min(nz - 1, Math.floor(z) + 1); j++)
          for (let i = Math.max(0, Math.floor(x) - 1); i <= Math.min(nx - 1, Math.floor(x) + 1); i++) {
            const index = j * nx + i,
              cover = coverMap[index]
            if (cover === 1) continue
            const h = habitatIds[index]
            const w = 1 / (0.25 + (i + 0.5 - x) ** 2 + (j + 0.5 - z) ** 2)
            g += w * (h ? plants[h] : cover === 3 ? -55 : 0)
            s += w * (h ? earth[h] : cover === 4 ? -52 : 0)
            slopeSum += w * bankSlope[index]
            weight += w
          }
        green[q] = Math.round(g / (weight || 1))
        substrate[q] = Math.round(s / (weight || 1))
        steepness[q] = Math.round(slopeSum / (weight || 1))
      }
      green[k] = green[q]
      substrate[k] = substrate[q]
      steepness[k] = steepness[q]
    }
    // The nearest-bank indices are no longer needed. Reuse their storage.
    const bedTint = new Uint8Array(shoreSource.buffer, N, N)
    const shoals = paintShoals(
      cols,
      rows,
      stepX,
      stepZ,
      offshore,
      steepness,
      substrate,
      waterId,
      waterTypes,
      ink?.image.data,
      new Uint8Array(shoreSource.buffer, 0, N),
      bedTint,
    )
    const shoreIndices = []
    function bankVertex(p) {
      let u = Math.max(0, Math.min(cols - 1, (p.x / mapWidth + 0.5) * (cols - 1))),
        v = Math.max(0, Math.min(rows - 1, (p.z / mapDepth + 0.5) * (rows - 1)))
      let i = Math.min(cols - 2, Math.floor(u)),
        j = Math.min(rows - 2, Math.floor(v)),
        k = i + j * cols
      u -= i
      v -= j
      function at(a) {
        return (1 - v) * ((1 - u) * a[k] + u * a[k + 1]) + v * ((1 - u) * a[k + cols] + u * a[k + cols + 1])
      }
      let h = at(level) - 0.4 * metre * factor,
        cov = at(contour)
      let id = waterId[k + (u > 0.5 ? 1 : 0) + (v > 0.5 ? cols : 0)]
      if (id < 0)
        for (let n of [k, k + 1, k + cols, k + cols + 1])
          if (waterId[n] >= 0) {
            id = waterId[n]
            break
          }
      let limit = 1.03 - Math.abs(at(baseGrade) - at(originalLevel)) / gap
      if (p.r != null) {
        const edge = (network.halfWidth * 137) / 119,
          away = p.r - edge
        // Stop the dry shoulder at the bridge abutment, not under the span.
        const clearance = p.end < 0 ? Math.max(away, -p.end) : away
        limit = Math.min(limit, clearance / gap - 0.19)
        // Catch sub-cell banks at the outside of a bend. Fade before leaving
        // the road cut, keeping the reference elevations and the deck intact.
        if (p.info?.nearest && p.end >= 0) {
          let t = Math.min(1, Math.max(0, (away / gap - 0.24) / 0.69))
          let ceiling = p.info.y - 0.72 * metre * factor
          h -= Math.max(0, h - ceiling) * (1 - t * t * (3 - 2 * t))
        }
      }
      return {
        x: p.x,
        z: p.z,
        y: p.y,
        h,
        dist: Math.min(cov - 0.345, limit),
        limit,
        id,
        seaM: at(offshore),
        green: at(green),
        substrate: at(substrate),
        shelf: at(shoals),
        tint: at(bedTint),
      }
    }
    function bankFace(poly, color) {
      if (poly.length < 3) return
      let all = poly.map(bankVertex)
      // The road mesh is clipped separately to keep shoulders dry. Away from it,
      // let actual polygon edges cut the face even when both banks fit inside it.
      if (poly[0].r == null && all.some(p => p.id >= 0)) {
        const pieces = vectors.trace(all)
        if (pieces) {
          const id = all.find(p => p.id >= 0).id
          for (const { ring, wet } of pieces) {
            const list = ring.map(p => {
              if (p.dist != null) return wet ? p : { ...p, dist: Math.min(-0.02, p.dist) }
              const point = bankVertex(p)
              point.dist = 0
              point.y = point.h
              if (point.id < 0) point.id = id
              return point
            })
            const emit = wet ? emitWater : emitLand
            if (list.length === 3) emit(list)
            else {
              const faces = T.ShapeUtils.triangulateShape(
                list.map(p => new T.Vector2(p.x, p.z)),
                [],
              )
              for (const [i, j, k] of faces) emit([list[i], list[k], list[j]])
            }
          }
          return
        }
      }
      function split(points, threshold) {
        let a = points.at(-1),
          dry = [],
          wet = []
        for (let b of points) {
          if (a.dist < threshold !== b.dist < threshold) {
            const hit = threshold === 0 ? vectors.crossing(a, b) : null
            const usable = hit && a.limit + hit.t * (b.limit - a.limit) > 0
            const t = usable ? hit.t : (threshold - a.dist) / (b.dist - a.dist)
            const mix = k => a[k] + t * (b[k] - a[k])
            let q = {
              x: mix('x'),
              z: mix('z'),
              h: mix('h'),
              y: mix('y'),
              dist: threshold,
              green: mix('green'),
              substrate: mix('substrate'),
              shelf: mix('shelf'),
              tint: mix('tint'),
              seaM: mix('seaM'),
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
      emitWater(wet)
      emitLand(dry)
      function emitWater(wet) {
        if (wet.length >= 3) {
          let id = wet.find(p => p.id >= 0)?.id
          if (id != null)
            for (let i = 2; i < wet.length; i++)
              for (let p of [wet[0], wet[i - 1], wet[i]]) {
                lake.push(p.x, p.h, p.z)
                // Reuse the existing colour buffer to interpolate the bank field.
                tones.push(p.seaM / 1000, p.tint / 255, p.shelf / 255)
                flow.push(waterTypes[id], p.green * 0.01, p.substrate * 0.01)
              }
        }
      }
      function emitLand(dry) {
        if (dry.length < 3) return
        const [land, rim] = split(dry, -0.075)
        groundFan(land, color || 0x91ac64)
        groundFan(rim, color || 0x91ac64)
      }
      function groundFan(list, tint) {
        if (list.length < 3) return
        let ids = list.map(p => {
          let t = Math.max(0, Math.min(1, 1 + p.dist / 0.19))
          // A soft earthen lip that vanishes at both the waterline and pavement.
          const soil = p.substrate * 0.01,
            plants = p.green * 0.01
          const lip = (0.16 + 0.05 * plants) * metre * factor * 4 * t * (1 - t)
          let y = p.y + (p.h - p.y) * t * t * (3 - 2 * t) + lip
          let idx = extra(p.x, y, p.z, tint)
          let green = Math.min(1, Math.max(0, 1 + p.dist / 0.29))
          let sand = Math.min(1, Math.max(0, 1 + p.dist / 0.095))
          let mix = 0.66 * green,
            base = idx * 3
          for (let j = 0; j < 3; j++) {
            const wet = [106, 94, 57][j] + soil * [32, 24, 12][j] - plants * [28, 9, 10][j]
            let shade = [71, 91, 38][j] * (1 - sand) + wet * sand
            rgb[base + j] = Math.round(rgb[base + j] * (1 - mix) + shade * mix)
          }
          return idx
        })
        for (let i = 2; i < ids.length; i++) shoreIndices.push(ids[0], ids[i - 1], ids[i])
      }
    }
    function shorePoint(k) {
      return {
        x: ((k % cols) / (cols - 1) - 0.5) * mapWidth,
        y: zGrid[k],
        z: (Math.floor(k / cols) / (rows - 1) - 0.5) * mapDepth,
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
    // Linear palette gain and perceptual roughness, indexed by land cover.
    const surfaces = [
      [0.54, 0.86],
      [1, 0.45],
      [0.65, 0.81],
      [0.71, 0.76],
      [0.57, 0.85],
      [0.62, 0.84],
      [0.49, 0.87],
      [0.68, 0.83],
      [0.86, 0.78],
      [0.58, 0.68],
      [0.62, 0.89],
    ].map(([gain, roughness]) => [Math.round(gain * 255), Math.round(roughness * 255)])
    let finish = new Uint8Array(2 * Math.ceil(xyz.length / 3)),
      localFinish = surfaces[0]
    function vert(k, color) {
      if (refs[k] >= 0 && palette[k] === color) return refs[k]
      return (refs[k] = extra(
        ((k % cols) / (cols - 1) - 0.5) * mapWidth,
        zGrid[k],
        (Math.floor(k / cols) / (rows - 1) - 0.5) * mapDepth,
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
      if (2 * num >= finish.length) {
        let next = new Uint8Array(finish.length * 2)
        next.set(finish)
        finish = next
      }
      finish[2 * num] = localFinish[0]
      finish[2 * num + 1] = localFinish[1]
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
    // Début des huit triangles d’une cellule ordinaire, sinon -1.
    const cellStart = new Int32Array(nx * nz).fill(-1)
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const cell = j * nx + i
        const first = used
        let plain = true
        let color = landColors[cell]
        localFinish = surfaces[coverMap[cell]] ?? surfaces[0]
        // A vector bank may expose dry ground inside a coarse water cell.
        // Match both the colour and the material of the adjoining land.
        if (!color) {
          for (const q of [
            cell - 1,
            cell + 1,
            cell - nx,
            cell + nx,
            cell - nx - 1,
            cell - nx + 1,
            cell + nx - 1,
            cell + nx + 1,
          ]) {
            if (!landColors[q] || Math.abs((q % nx) - i) > 1) continue
            color = landColors[q]
            localFinish = surfaces[coverMap[q]] ?? surfaces[0]
            break
          }
        }
        for (let y = 0; y < 2; y++)
          for (let x = 0; x < 2; x++) {
            let k = (2 * j + y) * cols + i * 2 + x
            if (
              !inside(
                ((2 * i + x + 0.5) / (cols - 1) - 0.5) * mapWidth,
                ((2 * j + y + 0.5) / (rows - 1) - 0.5) * mapDepth,
              )
            ) {
              plain = false
              continue
            }
            let shore =
              !landColors[cell] || coast[k] || coast[k + 1] || coast[k + cols] || coast[k + cols + 1]
            if (paving?.cells.has(k)) {
              plain = false
              paving.cut(k, color || 0x91ac64, extra, false, shore ? bankFace : null)
              continue
            }
            if (shore) {
              plain = false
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
        if (plain && used - first === 24) cellStart[cell] = first
      }
    // Niveau de détail des vues lointaines. Une cellule ordinaire devient deux
    // triangles sur ses coins. Face à une cellule détaillée, un éventail garde le
    // milieu de l’arête commune : aucune jonction en T, donc aucune fissure.
    // Les sommets restent ceux de la grille complète (couleurs, finitions, hauteurs).
    // Chaque secteur choisit son niveau : une arête entre deux secteurs garde
    // aussi son milieu, et les triangles d’une cellule restent dans un seul secteur.
    const coarse = [],
      coarseAnchor = [],
      replacedCells = []
    const sectorOf = s => sectorKey(xyz[3 * indices[s]], xyz[3 * indices[s] + 2])
    const plainAt = (i, j, key) =>
      i >= 0 &&
      j >= 0 &&
      i < nx &&
      j < nz &&
      cellStart[j * nx + i] >= 0 &&
      sectorOf(cellStart[j * nx + i]) === key
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const s = cellStart[j * nx + i]
        if (s < 0) continue
        const key = sectorOf(s)
        // Sommets de la cellule, lignes puis colonnes, relus dans l’ordre d’émission.
        const g00 = indices[s],
          g10 = indices[s + 1],
          g01 = indices[s + 2],
          g11 = indices[s + 5],
          g02 = indices[s + 8],
          g12 = indices[s + 11],
          g20 = indices[s + 13],
          g21 = indices[s + 17],
          g22 = indices[s + 23]
        const left = !plainAt(i - 1, j, key),
          right = !plainAt(i + 1, j, key),
          top = !plainAt(i, j - 1, key),
          bottom = !plainAt(i, j + 1, key)
        if (left && right && top && bottom) continue
        const before = coarse.length
        if (!(left || right || top || bottom)) coarse.push(g00, g20, g02, g02, g20, g22)
        else {
          const loop = [g00]
          if (left) loop.push(g10)
          loop.push(g20)
          if (bottom) loop.push(g21)
          loop.push(g22)
          if (right) loop.push(g12)
          loop.push(g02)
          if (top) loop.push(g01)
          for (let t = 0; t < loop.length; t++) coarse.push(g11, loop[t], loop[(t + 1) % loop.length])
        }
        for (let t = before; t < coarse.length; t += 3) coarseAnchor.push(g00)
        replacedCells.push(s)
      }
    vectors.clear()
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
    // Les triangles de grille gardent leur position : les rives et les chaussées
    // sont ajoutées après eux. La surface de pointage garde la grille complète.
    const replaced = new Uint8Array(used / 3),
      anchor = new Uint32Array(used / 3)
    for (const s of replacedCells) {
      replaced.fill(1, s / 3, s / 3 + 8)
      anchor.fill(indices[s], s / 3, s / 3 + 8)
    }
    g.userData.lod = {
      coarse: Uint32Array.from(coarse),
      coarseAnchor: Uint32Array.from(coarseAnchor),
      replaced,
      anchor,
      materialIndex: 0,
      quad: Math.max(mapWidth / (cols - 1), mapDepth / (rows - 1)),
    }
    g.computeVertexNormals()
    let mat = groundMaterial(interval * metre * factor, min / interval)
    mat.flatShading = true
    const aoStart = performance.now()
    terrainShade = terrainContacts(zGrid, cols, rows, mapWidth, mapDepth, coverage)
    g.userData.valleyMs = performance.now() - aoStart
    g.setAttribute('soilFinish', new T.BufferAttribute(finish.subarray(0, 2 * num), 2, true))
    const baseSoil = mat.onBeforeCompile
    mat.onBeforeCompile = function (shader, renderer) {
      baseSoil.call(this, shader, renderer)
      shader.vertexShader =
        'attribute vec2 soilFinish; varying vec2 vFinish;\n' +
        replaceShader(
          shader.vertexShader,
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvFinish=soilFinish;',
        )
      shader.fragmentShader =
        'varying vec2 vFinish;\n' +
        replaceShader(
          shader.fragmentShader,
          '#include <roughnessmap_fragment>',
          '#include <roughnessmap_fragment>\ndiffuseColor.rgb*=vFinish.x; roughnessFactor=vFinish.y+.18*textureTone;',
        )
    }
    naturalMaterial(mat, habitatIds, nx, nz, mapWidth, mapDepth, landColors)
    hd = new T.Mesh(g, paving ? paving.materials(mat) : mat)
    hd.userData.hd = true
    hd.userData.habitatIds = habitatIds
    scene.add(hd)
    hd.userData.surface = true
    hd.userData.lakeAt = (x, z) =>
      waterTypes[Math.floor((x / mapWidth + 0.5) * nx) + nx * Math.floor((z / mapDepth + 0.5) * nz)] === 1
    hd.userData.visibleWater = (x, z) => {
      let u = (x / mapWidth + 0.5) * (cols - 1),
        v = (z / mapDepth + 0.5) * (rows - 1)
      if (u < 0 || v < 0 || u >= cols - 1 || v >= rows - 1) return false
      let k = Math.floor(u) + cols * Math.floor(v)
      u %= 1
      v %= 1
      const at = a =>
        (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + cols] * (1 - u) + a[k + cols + 1] * u) * v
      return at(contour) > 0.345 && Math.abs(at(baseGrade) - at(originalLevel)) < 1.03 * gap
    }
    hd.userData.wetAt = (x, z) =>
      coverage[
        Math.round((x / mapWidth + 0.5) * (cols - 1)) + cols * Math.round((z / mapDepth + 0.5) * (rows - 1))
      ] > 0.18
    hd.userData.sample = (x, z) => {
      if (!inside(x, z)) return -Infinity
      let u = (x / mapWidth + 0.5) * (cols - 1),
        v = (z / mapDepth + 0.5) * (rows - 1)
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
    if (paving) {
      const end = timing.begin('Alignement de la route et construction des ponts')
      paving.align(hd.userData.sample, scene)
      end()
    }
    meshDone()
    buildMs = performance.now() - started
  }

  let water
  if (lake.length) {
    let pool = new T.BufferGeometry()
    pool.setAttribute('hydro', new T.Float32BufferAttribute(flow, 3))
    pool.setAttribute('position', new T.Float32BufferAttribute(lake, 3))
    pool.setAttribute('color', new T.Float32BufferAttribute(tones, 3))
    pool.computeVertexNormals()
    water = new T.Mesh(pool, waterMaterial(false, { ink, w: mapWidth, d: mapDepth }))
    water.userData.water = true
    water.userData.surface = true
    scene.add(water)
  }

  await milestone(73, 'Planting trees and placing buildings')
  const indexDone = timing.begin('Index de pointage du terrain et de l’eau')
  indexSurface(hd)
  if (water) indexSurface(water)
  indexDone()
  const plantsDone = timing.begin('Placement végétation et maisons')
  let clearance = createCanvas()
  clearance.width = clearance.height = 1024
  let corridor = clearance.getContext('2d')
  corridor.lineJoin = corridor.lineCap = 'round'
  function paintCorridor(minimum, factor, padding) {
    const px = 1024 / Math.min(mapWidth, mapDepth),
      base = (network?.halfWidth || 0) * factor
    corridor.beginPath()
    for (let g of groups)
      g.forEach((p, i) => {
        let x = (((projectX(p) - cx) * mapScale) / mapWidth + 0.5) * 1024,
          y = (((projectZ(p) - cy) * mapScale) / mapDepth + 0.5) * 1024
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
        path.moveTo((a.x / mapWidth + 0.5) * 1024, (a.z / mapDepth + 0.5) * 1024)
        path.lineTo((b.x / mapWidth + 0.5) * 1024, (b.z / mapDepth + 0.5) * 1024)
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
    local || missing ? null : (x, z) => sampleMetres((x / mapWidth + 0.5) * nx, (z / mapDepth + 0.5) * nz),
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
    if (!inside(p.x, p.z)) return false
    let u = Math.floor((p.x / mapWidth + 0.5) * 1024),
      v = Math.floor((p.z / mapDepth + 0.5) * 1024)
    return !buffer[4 * (v * 1024 + u) + 3]
  }
  // Local area budgets. Carry fractions only within a biome.
  const density = [0, 0, 0, 0, 0, 16, 9, 10, 5, 19, 12, 24, 29, 34]
  const credit = new Float64Array(density.length),
    area = (mapWidth * mapDepth) / (nx * nz)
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
          let x = ((i + 0.15 + 0.7 * propNoise(i, j, 31)) / nx - 0.5) * mapWidth,
            z = ((j + 0.15 + 0.7 * propNoise(i, j, 32)) / nz - 0.5) * mapDepth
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
  plantsDone()
  hd.userData.vegetation = { trees: trees.length, other: houses.length }

  // City plots already test the building footprint. Keep a smaller
  // centreline buffer here than for standalone trees and farms.
  corridor.clearRect(0, 0, 1024, 1024)
  paintCorridor(0.035, 2.25, 0.012)
  const cityBuffer = corridor.getImageData(0, 0, 1024, 1024).data
  function cityClear(p) {
    if (!inside(p.x, p.z)) return false
    if (nearFall(p) || pits.at(p.x, p.z)) return false
    let u = Math.floor((p.x / mapWidth + 0.5) * 1024),
      v = Math.floor((p.z / mapDepth + 0.5) * 1024)
    return !hd.userData.wetAt(p.x, p.z) && !cityBuffer[4 * (v * 1024 + u) + 3]
  }
  const townDone = timing.begin('Bâtiments urbains')
  const faceStreet = urban.render(scene, hd, mapWidth, mapDepth, coverMap, metre, cityClear)
  townDone()
  const farmDone = timing.begin('Champs et fermes')
  farmLandscape(
    scene,
    hd,
    mapWidth,
    mapDepth,
    nx,
    nz,
    coverMap,
    hints,
    clearOfRoad,
    network,
    ag,
    labels,
    faceStreet,
  )
  farmDone()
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
  await milestone(83, 'Adding shadows and details')
  const forestDone = timing.begin('Arbres et maisons 3D')
  regional(trees)
  miniBatch(
    scene,
    houses.map(p => miniPlace(p, p.model)),
    0.041 * modelAssetScale,
  )
  forestDone()
  pits.finish(hd, scene, roadFree)
  // Contact footprints in map space. One byte per texel, shared by all biomes.
  function bakeContacts() {
    const start = performance.now(),
      n = contactSize,
      data = terrainShade,
      sx = n / mapWidth,
      sz = n / mapDepth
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
        const x = (a[k + 12] + centre.x * c + centre.z * s + mapWidth * 0.5) * sx - 0.5,
          z = (a[k + 14] - centre.x * s + centre.z * c + mapDepth * 0.5) * sz - 0.5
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
            const id = 2 * (j * n + h)
            const shade = Math.round(255 * t * t * (3 - 2 * t))
            data[id] = Math.max(data[id], shade)
          }
        count++
      }
    })
    const decks = network?.decks ?? []
    deckContacts(data, decks, mapWidth, mapDepth)
    applyContacts(hd, decks.length ? water : null, data, mapWidth, mapDepth)
    hd.userData.contactStats = { count, ms: performance.now() - start }
  }
  const contactsDone = timing.begin('Ombres de contact')
  bakeContacts()
  contactsDone()
  const sectorsDone = timing.begin('Découpage spatial du terrain et de l’eau')
  const sectors = installSectors(scene, water ? [hd, water] : [hd])
  sectorsDone()

  function treeAt(x, z) {
    let i = Math.floor((x / mapWidth + 0.5) * nx),
      j = Math.floor((z / mapDepth + 0.5) * nz)
    return biomeMap[j * nx + i] || 0
  }
  function waterAt(x, z) {
    let i = Math.floor((x / mapWidth + 0.5) * nx),
      j = Math.floor((z / mapDepth + 0.5) * nz),
      p = i + j * nx
    return i < 0 || i >= nx || j < 0 || j >= nz
      ? [0, 0, 0]
      : [waterTypes[p], directions[2 * p], directions[2 * p + 1]]
  }
  function classAt(x, z) {
    let i = Math.floor((x / mapWidth + 0.5) * nx),
      j = Math.floor((z / mapDepth + 0.5) * nz)
    return i < 0 || i >= nx || j < 0 || j >= nz ? 0 : coverMap[j * nx + i]
  }
  return {
    network,
    ink,
    waterTypes,
    waterAt,
    minWidth,
    hd,
    ground: hd,
    sectors,
    buildMs,
    north,
    treeAt,
    nx,
    nz,
    min,
    reliefRange,
    defaultRelief,
    classAt,
    local: estimated,
    bundled,
    available: atlas.counts.size,
    origin,
    valid,
    place,
    frame,
    height,
    scene,
    factor,
    w: mapWidth,
    d: mapDepth,
  }
}

// Constrain a separate water mesh to the same vertices as its banks.
// Work in elevation metres before the model's vertical exaggeration is applied.
export { buildLand }
