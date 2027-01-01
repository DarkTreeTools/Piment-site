import { bankCoverage, channelFloor, channelSupport, smoothGrid } from './shore-grid.js'
import { filterVisibleDecks, bridgeShorelines } from './banks.js'
import { identifyDecks } from './bridges.js'
import { gradeRoads } from './roads.js'
import { roadEnvelope } from './bends.js'

// Preserve the order of the v0.40 corrections, including the temporary paving
// adapter used to cut and align the legacy road mesh.
export async function prepareProfiles({
  frame, grid, zGrid, mask, waterTypes, timing, shoreJob, signal, mappedTiles, shoreCanvas,
  network, template, urban, completeTiles, lookupBridges, vectors, pits, factor, valid, features, detail,
}) {
  const { x0, y0, unit, cx, cy, mapScale } = frame
  const { nx, nz, cols, rows, mapWidth, mapDepth, metre } = grid
  const N = cols * rows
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
    features,
    detail,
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
    const support = k > cols && k < N - cols - 1 && k % cols && (k + 1) % cols
      ? channelSupport(channel, k, cols) : 0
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
    if (coverage[k] <= .345 || !unresolved(k)) continue
    for (const j of [k-1,k+1,k-cols,k+cols]) {
      if (coverage[j] > .345 && Math.abs(k%cols-j%cols)<=1 && !unresolved(j)) {
        pending.push(j)
        break
      }
    }
  }
  for (const k of pending) {
    for (const j of [k-1,k+1,k-cols,k+cols]) {
      if (coverage[j] > .345 && Math.abs(k%cols-j%cols)<=1 && unresolved(j)) {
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
  return { waterId, level, coast, coverage, contour, gap, baseGrade, originalLevel, paving }
}
