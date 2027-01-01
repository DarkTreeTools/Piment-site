// Scene coordinates in x/z. DEM and grid spacing in metres, corrected y in scene units.
export function terrainGrid({ mapWidth, mapDepth }, metre) {
  const nx = 2 * Math.round(mapWidth * 10), nz = 2 * Math.round(mapDepth * 10)
  const cols = nx * 2 + 1, rows = nz * 2 + 1
  const step = [mapWidth / (2 * nx * metre), mapDepth / (2 * nz * metre)]
  return { mapWidth, mapDepth, nx, nz, cols, rows, step, metre }
}

export function createElevation(frame, grid, profile, estimated, tiles, inside) {
  const { x0, y0, unit } = frame
  const { mapWidth, mapDepth, nx, nz, metre: metres } = grid
  const heights = []
  let min = Infinity, max = -Infinity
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
  let metre = metres,
    factor = Math.min(8, 3 / Math.max(0.001, (max - min) * metre)),
    reliefRange = max - min,
    defaultRelief = reliefRange < 100 ? 4 : reliefRange >= 1200 ? 1 : 2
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
  return { heights, min, max, factor, reliefRange, defaultRelief, gridHeight, height, sampleMetres }
}

// Build after fitWater mutates the coarse elevations.
export function createDetailGrid(grid, elevation, estimated, coverMap) {
  const { nx, nz, cols, rows, metre } = grid
  const { gridHeight, sampleMetres, min, factor } = elevation
  const N = cols * rows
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
  return { zGrid, mask }
}

export function surfaceQueries(grid, inside, zGrid, waterTypes, fields) {
  const { nx, nz, cols, rows, mapWidth, mapDepth } = grid
  const { coverage, contour, baseGrade, originalLevel, gap } = fields
  const result = {}
  result.lakeAt = (x, z) => {
    const i = Math.floor((x / mapWidth + .5) * nx), j = Math.floor((z / mapDepth + .5) * nz)
    return i >= 0 && i < nx && j >= 0 && j < nz && waterTypes[j * nx + i] === 1
  }
  result.visibleWater = (x, z) => {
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
  result.wetAt = (x, z) => {
    const u = x / mapWidth + .5, v = z / mapDepth + .5
    if (u < 0 || v < 0 || u > 1 || v > 1) return false
    return coverage[Math.round(u * (cols - 1)) + cols * Math.round(v * (rows - 1))] > .18
  }
  result.sample = (x, z) => {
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
  return result
}

export function classification(grid, biomeMap, waterTypes, directions, coverMap) {
  const { nx, nz, mapWidth, mapDepth } = grid
  function treeAt(x, z) {
    let i = Math.floor((x / mapWidth + 0.5) * nx),
      j = Math.floor((z / mapDepth + 0.5) * nz)
    return i < 0 || i >= nx || j < 0 || j >= nz ? 0 : biomeMap[j * nx + i] || 0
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
  return { treeAt, waterAt, classAt }
}
