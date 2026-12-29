// Projection du parcours et chargement déterministe des tuiles.
import { mercatorX, mercatorZ } from '../geo.js'
import { world, network as limits } from '../config.js'
import { createCanvas } from '../engine/context.js'
import { requestData } from '../services.js'
import { elevationImage } from './scenery.js'
import { bundledElevation } from '../../data/relief-quebec-v1.js'
import { outline } from './contour.js'
import { missingTiles } from './footprint.js'
function computeFrame(points) {
  const projected = new WeakMap()
  const projectX = p => projected.get(p)?.x ?? mercatorX(p.lon),
    projectZ = p => projected.get(p)?.z ?? mercatorZ(p.lat)
  let west = 1,
    east = 0,
    northEdge = 1,
    south = 0
  // La projection sert au cadrage puis au tracé. Garder les points GPX intacts.
  for (const p of points) {
    const x = projectX(p),
      z = projectZ(p)
    west = Math.min(west, x)
    east = Math.max(east, x)
    northEdge = Math.min(northEdge, z)
    south = Math.max(south, z)
    projected.set(p, { x, z })
  }
  if (northEdge < 0 || south > 1 || east - west > 0.5) throw Error('Zone hors couverture')
  let cx = (east + west) / 2,
    cy = (south + northEdge) / 2,
    mapScale = world.span / Math.max(east - west, south - northEdge),
    mapWidth = Math.max(8, (east - west) * mapScale + 3),
    mapDepth = Math.max(8, (south - northEdge) * mapScale + 3)
  let zoom = Math.min(14, Math.floor(Math.log2((3.6 * mapScale) / Math.max(mapWidth, mapDepth)))),
    tilesPerAxis = 2 ** zoom,
    unit = mapScale / tilesPerAxis,
    x0 = cx * tilesPerAxis - mapWidth / 2 / unit,
    y0 = cy * tilesPerAxis - mapDepth / 2 / unit
  return {
    projected,
    bounds: { left: west, right: east, top: northEdge, bottom: south },
    projectX,
    projectZ,
    cx,
    cy,
    mapScale,
    mapWidth,
    mapDepth,
    zoom,
    tilesPerAxis,
    unit,
    x0,
    y0,
  }
}
export function expandFrame(frame, groups) {
  const { projectX, projectZ, cx, cy, mapScale, unit, tilesPerAxis } = frame
  const tracks = groups.map(group =>
    group.map(p => ({ x: (projectX(p) - cx) * mapScale, z: (projectZ(p) - cy) * mapScale })),
  )
  const loops = outline(tracks, world.span, 60)
  if (!loops.length) return frame
  // Le cadre de calcul est élargi sans changer le zoom ni la projection du GPX.
  const size = axis => {
    let radius = 0
    for (const loop of loops) for (const p of loop) radius = Math.max(radius, Math.abs(p[axis]))
    return Math.ceil(radius * 20 + 2) / 10
  }
  const mapWidth = size('x'),
    mapDepth = size('z')
  return {
    ...frame,
    tracks,
    loops,
    selected: missingTiles(loops, frame),
    mapWidth,
    mapDepth,
    x0: cx * tilesPerAxis - mapWidth / 2 / unit,
    y0: cy * tilesPerAxis - mapDepth / 2 / unit,
  }
}
export async function elevationPixels(key, signal) {
  const bitmap = await elevationImage(key, signal)
  try {
    const canvas = createCanvas()
    canvas.width = canvas.height = 256
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bitmap, 0, 0)
    return ctx.getImageData(0, 0, 256, 256).data
  } finally {
    bitmap.close()
  }
}
async function loadTerrainTiles({
  selected,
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
}) {
  let missing = false
  const tiles = new Map()
  const jobs = [],
    vectors = []
  let bundled = true
  for (let x = Math.floor(x0); x <= Math.floor(x0 + mapWidth / unit); x++) {
    for (let y = Math.floor(y0); y <= Math.floor(y0 + mapDepth / unit); y++) {
      if (selected && !selected.has(x + ',' + y)) continue
      if (!bundledElevation[zoom + '/' + x + '/' + y]) bundled = false
    }
  }
  const estimated = local && !bundled
  if (!estimated)
    for (let x = Math.floor(x0); x <= Math.floor(x0 + mapWidth / unit); x++)
      for (let y = Math.floor(y0); y <= Math.floor(y0 + mapDepth / unit); y++) {
        if (selected && !selected.has(x + ',' + y)) continue
        const [tx, ty] = selected?.get(x + ',' + y) ?? [x, y]
        jobs.push(async () => {
          const pixels = await elevationPixels(zoom + '/' + tx + '/' + ty, signal).catch(error => {
            logIncident('Mapzen', error)
            throw Object.assign(new Error('Mapzen', { cause: error }), { source: 'Mapzen' })
          })
          tiles.set(x + ',' + y, pixels)
        })
        if (template) {
          const tile = { x, y }
          vectors.push(tile)
          jobs.push(async () => {
            try {
              tile.bytes = await requestData(
                template.replace('{z}', zoom).replace('{x}', tx).replace('{y}', ty),
                signal,
              ).then(r => r.arrayBuffer())
            } catch (error) {
              missing = true
              logIncident('OpenFreeMap', error)
            }
          })
        }
      }
  const totalTiles = jobs.length
  let completedTiles = 0
  await Promise.all(
    Array.from({ length: limits.terrainWorkers }, async () => {
      while (jobs.length) {
        signal?.throwIfAborted()
        await jobs.shift()()
        progress(++completedTiles, totalTiles)
      }
    }),
  )
  // La boucle de création fixe l'ordre x puis y, quelle que soit la latence.
  for (const { bytes, x, y } of vectors)
    if (bytes)
      try {
        paint(bytes, x, y)
      } catch (error) {
        missing = true
        logIncident('OpenFreeMap', error)
      }
  vectors.length = 0
  return { tiles, bundled, estimated, missing }
}
export { computeFrame, loadTerrainTiles }
