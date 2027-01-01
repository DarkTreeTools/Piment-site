// Classify the final, clipped surface. Each face belongs to one original
// dense grid cell. Bridge decks are separate objects and never enter here.
export function featureProfiles(ground, water, grid, dryCount) {
  const { cols, rows, mapWidth, mapDepth } = grid
  const sx = mapWidth / (cols - 1), sz = mapDepth / (rows - 1)
  const cells = new Map(), triangles = []
  const faces = g => new Int32Array((g?.index?.count ?? g?.attributes.position.count ?? 0) / 3)
  const landIds = faces(ground), waterIds = faces(water)
  function collect(g, start, end, mask) {
    const p = g.attributes.position.array, ix = g.index?.array
    for (let i = start; i < end; i += 3) {
      const a = (ix ? ix[i] : i) * 3, b = (ix ? ix[i + 1] : i + 1) * 3, c = (ix ? ix[i + 2] : i + 2) * 3
      const x = Math.floor(((p[a] + p[b] + p[c]) / 3 + mapWidth / 2) / sx)
      const z = Math.floor(((p[a+2] + p[b+2] + p[c+2]) / 3 + mapDepth / 2) / sz)
      const key = z * cols + x
      if (mask > 0) triangles.push(
        p[a] / mapWidth + .5, p[a+2] / mapDepth + .5,
        p[b] / mapWidth + .5, p[b+2] / mapDepth + .5,
        p[c] / mapWidth + .5, p[c+2] / mapDepth + .5, mask)
      let cell = cells.get(key)
      if (!cell) {
        if (!mask) continue
        cell = { x, z, land: [], water: [], area: 0, valid: true, road: false }
        cells.set(key, cell)
      }
      if (mask < 0) { cell.valid = false; continue }
      const area = Math.abs((p[b] - p[a]) * (p[c+2] - p[a+2]) - (p[c] - p[a]) * (p[b+2] - p[a+2])) / 2
      cell.area += area
      if (mask > 1) cell.road = true
      const list = mask === 1 ? cell.water : cell.land
      list.push(i / 3)
    }
  }
  if (water) collect(water, 0, water.attributes.position.count, 1)
  for (const g of ground.groups) if (g.materialIndex)
    collect(ground, g.start, g.start + g.count, [0, 2, 6, 14][g.materialIndex] ?? -1)
  const base = ground.groups[0]
  collect(ground, dryCount, base?.count ?? ground.index.count, 0)
  const regions = new Map()
  for (const cell of cells.values()) {
    const { x, z, land, water: wet, area, valid } = cell
    if (!valid || !land.length || land.length + wet.length < 6 || Math.abs(area / (sx * sz) - 1) > .001) continue
    const x0 = x * sx - mapWidth / 2, z0 = z * sz - mapDepth / 2
    const border = new Map()
    let lo = Infinity, hi = -Infinity, centerY = 0, best = Infinity, tint, waterColor, hydro
    let cornerMask = 0
    function read(g, faces, isWater) {
      const attr = g.attributes, p = attr.position.array, ix = g.index?.array
      for (const face of faces) for (let j = 0; j < 3; j++) {
        const id = ix ? ix[3 * face + j] : 3 * face + j, k = id * 3
        const u = (p[k] - x0) / sx, v = (p[k+2] - z0) / sz, y = p[k+1]
        if (Math.min(u, 1-u, v, 1-v) < -.0002) return false
        if (Math.min(u, 1-u) < .0001 && Math.min(v, 1-v) < .0001)
          cornerMask |= isWater ? 1 : 2
        if (!isWater && !tint) tint = attr.color.array.slice(k, k + 3)
        if (isWater && !hydro) {
          hydro = attr.hydro.array.slice(k, k + 3)
          waterColor = attr.color.array.slice(k, k + 3)
        }
        lo = Math.min(lo, y)
        hi = Math.max(hi, y)
        const distance = (u - .5) ** 2 + (v - .5) ** 2
        if (distance < best) { best = distance; centerY = y }
        if (Math.min(u, 1-u, v, 1-v) > .0001) continue
        const key = Math.round(u * 10000) + 10001 * Math.round(v * 10000)
        const old = border.get(key)
        if (old && Math.abs(old.y - y) > .0001) return false
        if (!old) border.set(key, { x: p[k], z: p[k+2], y, angle: Math.atan2(v - .5, u - .5) })
      }
      return true
    }
    if (!read(ground, land, false) || (wet.length && !read(water, wet, true))) continue
    // Keep sub-cell islands and channels that slip between grid vertices.
    // Strong vertical discontinuities also stay on their original support.
    if ((wet.length && cornerMask !== 3) || hi - lo > Math.max(sx, sz)) continue
    if (![0, 10000, 100010000, 100020000].every(k => border.has(k))) continue
    if (border.size >= land.length + wet.length) continue
    const ring = [...border.values()].sort((a, b) => b.angle - a.angle)
    const key = Math.floor(x0 / 4) + '/' + Math.floor(z0 / 4) + '/' + (wet.length ? 'wet' : 'dry')
    let region = regions.get(key)
    if (!region) {
      region = { id: regions.size + 1, wet: !!wet.length, points: [], colors: [], tones: [], hydro: [],
        indices: [], count: 0, roads: 0, original: 0, relief: 0, far: false }
      regions.set(key, region)
    }
    const start = region.points.length / 3
    for (const point of [{ x: x0 + sx / 2, y: best < .01 ? centerY : (lo + hi) / 2, z: z0 + sz / 2 }, ...ring]) {
      region.points.push(point.x, point.y, point.z)
      region.colors.push(...tint)
      if (hydro) {
        region.tones.push(...waterColor)
        region.hydro.push(...hydro)
      }
    }
    for (let i = 0; i < ring.length; i++)
      region.indices.push(start, start + i + 1, start + 1 + (i + 1) % ring.length)
    region.count++
    region.relief = Math.max(region.relief, hi - lo)
    if (cell.road) region.roads++
    region.original += land.length + wet.length
    for (const f of land) landIds[f] = region.id
    for (const f of wet) waterIds[f] = region.id
  }
  return { landIds, waterIds, regions: [...regions.values()], triangles: Float32Array.from(triangles) }
}
