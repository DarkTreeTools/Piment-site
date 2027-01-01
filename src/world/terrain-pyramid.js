// Each sector owns complete dry cells. Keep all boundary vertices even at
// maximum reduction, so different depths can meet without skirts or cracks.
export function terrainPyramid(attributes, fine, grid, morph = false, mixed = null) {
  const { position: pos, color, soilFinish } = attributes
  const { cols, rows, mapWidth, mapDepth } = grid
  // A complete unified grid is dense. Keep sector-local or sparse inputs
  // proportional to the number of populated cells. Zero means missing.
  const dense = mixed && fine.length >= cols * rows ? new Uint32Array(cols * rows) : null
  const cells = dense ? null : new Map()
  const roots = new Set()
  const side = 16
  for (let i = 0; i < fine.length; i += 6) {
    const v = fine[i] * 3
    const x = Math.round((pos.array[v] / mapWidth + .5) * (cols - 1))
    const z = Math.round((pos.array[v + 2] / mapDepth + .5) * (rows - 1))
    if (dense) dense[z * cols + x] = i + 1
    else cells.set(z * cols + x, i)
    if (!mixed) roots.add((z - z % side) * cols + x - x % side)
  }
  const fixed = []
  const forest = []
  function patch(x, z, n) {
    if (x + n >= cols || z + n >= rows) return null
    const stride = n + 1
    const ids = new Int32Array(stride * stride).fill(-1)
    const original = []
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const cell = (z + j) * cols + x + i
      const offset = dense ? dense[cell] - 1 : cells.get(cell)
      if (offset === undefined || offset < 0) return null
      const k = j * stride + i
      const a = fine[offset], c = fine[offset + 1], b = fine[offset + 2], d = fine[offset + 5]
      // A seam in vertex identity can carry a material or colour change.
      if ((ids[k] >= 0 && ids[k] !== a) || (ids[k + 1] >= 0 && ids[k + 1] !== b) ||
          (ids[k + stride] >= 0 && ids[k + stride] !== c)) return null
      ids[k] = a
      ids[k + 1] = b
      ids[k + stride] = c
      ids[k + stride + 1] = d
      if (n === 4) original.push(a, c, b, b, c, d)
    }
    const p = pos.array, h = k => p[ids[k] * 3 + 1]
    const mid = (n / 2) * (stride + 1), centre = ids[mid]
    const dx = (h(mid + n / 2) - h(mid - n / 2)) / n
    const dz = (h(mid + n / 2 * stride) - h(mid - n / 2 * stride)) / n
    let lo = Infinity, hi = -Infinity, top = -Infinity, bottom = Infinity
    for (let k = 0; k < ids.length; k++) {
      const id = ids[k]
      for (let c = 0; c < 3; c++)
        if (color.array[3 * id + c] !== color.array[3 * centre + c]) return null
      for (let c = 0; c < 2; c++)
        if (soilFinish.array[2 * id + c] !== soilFinish.array[2 * centre + c]) return null
      const y = h(k)
      const residual = y - dx * (k % stride) - dz * Math.floor(k / stride)
      lo = Math.min(lo, residual)
      hi = Math.max(hi, residual)
      top = Math.max(top, y)
      bottom = Math.min(bottom, y)
    }
    // Both triangulations interpolate samples inside this same residual slab.
    const fan = []
    for (let i = 0; i < n; i++) {
      const left = i * stride, right = left + n, lower = n * stride + i
      fan.push(centre, ids[left], ids[left + stride], centre, ids[lower], ids[lower + 1],
        centre, ids[right + stride], ids[right], centre, ids[i + 1], ids[i])
    }
    return {
      fan: Uint32Array.from(fan), fine: n === 4 ? Uint32Array.from(original) : null,
      error: hi - lo, n, x: p[3 * centre], z: p[3 * centre + 2],
      y: (top + bottom) / 2, halfHeight: (top - bottom) / 2,
      children: [], coarse: false, phase: 1, ids: morph ? ids : null,
    }
  }
  function visit(x, z, n, branch) {
    if (x >= cols - 1 || z >= rows - 1) return
    if (n === 2) {
      for (let j = z; j < Math.min(z + 2, rows - 1); j++)
        for (let i = x; i < Math.min(x + 2, cols - 1); i++) {
          const cell = j * cols + i
          const offset = dense ? dense[cell] - 1 : cells.get(cell)
          if (offset >= 0) for (let k = 0; k < 6; k++) fixed.push(fine[offset + k])
        }
      return
    }
    const node = n <= side && patch(x, z, n)
    if (node) {
      if (mixed) {
        node.batch = mixed.batch(x, z)
        node.cellX = x
        node.cellZ = z
      }
      branch.push(node)
      if (node.fine) return
      branch = node.children
    } else if (mixed) {
      const tile = mixed.tile(x, z, n)
      if (!tile) return
      tile.cellX = x
      tile.cellZ = z
      branch.push(tile)
      if (n === 4) return
      branch = tile.children
    }
    const half = n / 2
    for (const j of [z, z + half]) for (const i of [x, x + half]) visit(i, j, half, branch)
  }
  if (mixed) visit(0, 0, Math.max(4, 2 ** Math.ceil(Math.log2(Math.max(cols - 1, rows - 1)))), forest)
  else for (const key of roots) visit(key % cols, Math.floor(key / cols), side, forest)
  return { forest, fixed: Uint32Array.from(fixed) }
}
