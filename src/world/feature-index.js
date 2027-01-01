// Broad phase in scene units. Inclusive bounds keep shared edges in both
// neighbours. Water rings use even-odd fill within their original tile.
export function createFeatureIndex(width, depth) {
  const side = 32
  const bins = new Map()
  const cell = (x, span) => Math.max(0, Math.min(side - 1, Math.floor((x / span + 0.5) * side)))

  function visit({ minX, minZ, maxX, maxZ }, fn) {
    if (!(minX <= maxX && minZ <= maxZ)) return
    const right = cell(maxX, width), bottom = cell(maxZ, depth)
    for (let j = cell(minZ, depth); j <= bottom; j++)
      for (let i = cell(minX, width); i <= right; i++) fn(j * side + i)
  }

  function insert(feature) {
    visit(feature, key => {
      if (!bins.has(key)) bins.set(key, [])
      bins.get(key).push(feature)
    })
  }

  function query(bounds) {
    const hits = new Set()
    visit(bounds, key => {
      const list = bins.get(key)
      if (!list) return
      for (const f of list)
        if (f.minX <= bounds.maxX && f.maxX >= bounds.minX &&
            f.minZ <= bounds.maxZ && f.maxZ >= bounds.minZ) hits.add(f)
    })
    return [...hits]
  }

  function addWater(geometry, extent, ox, oz, size, layer = 'base') {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
    // Copy coordinates only. A vector tile feature retains the entire PBF.
    const rings = geometry.map(ring => {
      const coords = new Float64Array(2 * ring.length)
      for (let i = 0; i < ring.length; i++) {
        const x = ox + (size * ring[i].x) / extent, z = oz + (size * ring[i].y) / extent
        coords[2 * i] = x
        coords[2 * i + 1] = z
        minX = Math.min(minX, x)
        minZ = Math.min(minZ, z)
        maxX = Math.max(maxX, x)
        maxZ = Math.max(maxZ, z)
      }
      return coords
    })
    insert({
      kind: 'water', layer, rings, ox, oz, size,
      minX: Math.max(ox, minX), minZ: Math.max(oz, minZ),
      maxX: Math.min(ox + size, maxX), maxZ: Math.min(oz + size, maxZ),
    })
  }

  function addRoads(network, envelope) {
    if (!network?.paths) return
    const decks = new Set(network.decks)
    for (const path of network.paths) {
      const kind = decks.has(path) ? 'bridge' : 'road'
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i]
        const startWidth = network.halfWidth * envelope(a), endWidth = network.halfWidth * envelope(b)
        const pad = Math.max(startWidth, endWidth)
        insert({
          kind, a, b, halfWidthA: startWidth, halfWidthB: endWidth,
          minX: Math.min(a.x, b.x) - pad, maxX: Math.max(a.x, b.x) + pad,
          minZ: Math.min(a.z, b.z) - pad, maxZ: Math.max(a.z, b.z) + pad,
        })
      }
    }
  }

  return { addWater, addRoads, query }
}
