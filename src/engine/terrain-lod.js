import { terrainPyramid } from '../world/terrain-pyramid.js'

// Keep the road, shoreline and material ranges at their original offsets.
// The selected prefix grows backwards into the space of the full dry grid.
export function sectorLOD(geometry, count, grid, morph = null) {
  const index = geometry.index
  const { forest, fixed } = terrainPyramid(geometry.attributes, index.array.subarray(0, count), grid, !!morph)
  if (!forest.length) return null
  const group = geometry.groups[0]
  const end = group?.count ?? index.count
  const sx = grid.mapWidth / (grid.cols - 1), sz = grid.mapDepth / (grid.rows - 1)
  let previous = [], next = []
  const stats = { saved: 0, nodes: 0, maxError: 0, moving: 0 }
  let ready = false
  function select(m, scale, focal, near, dt = 0) {
    let error = 0, nodes = 0
    stats.moving = 0
    function visit(node, collapse = false, hold = false) {
      const depth = -(node.x * m[2] + node.y * m[6] + node.z * m[10] + m[14])
      const extent = node.n / 2 * (Math.abs(m[2]) * sx + Math.abs(m[10]) * sz)
        + node.halfHeight * Math.abs(m[6])
      const closest = depth - extent
      const pixels = closest <= near ? Infinity : node.error * scale * focal / closest
      // Retain the reference surface near the camera, even on flat ground.
      const spacing = Math.max(sx, sz) * focal / closest
      const refine = morph ? .4 : .48
      node.coarse = collapse || (pixels <= (node.coarse ? refine : .32) && spacing <= (node.coarse ? 3 : 2.4))
      const target = node.coarse ? 0 : 1
      // A camera cut can exceed the entire transition band in a single
      // frame. Never hold a large projected error while waiting for dt.
      if (!morph || !ready || (!collapse && (pixels > .48 || spacing > 6))) node.phase = target
      // Coarsen bottom-up. The overlay attaches to exactly four child fans.
      if (morph && node.phase === 1 && target === 0 && node.children.some(c => c.phase !== 0)) {
        for (const child of node.children) visit(child, true)
        stats.moving++
        return
      }
      const changing = node.phase !== target
      if (changing) {
        const step = hold ? 0 : Math.min(1, Math.max(0, dt / 180))
        node.phase = target ? Math.min(1, node.phase + step) : Math.max(0, node.phase - step)
        if (Math.abs(node.phase - target) < 1e-8) node.phase = target
        stats.moving++
        if (node.phase > 0 && node.phase < 1) {
          morph.add(node, node.phase)
          return
        }
      }
      if (node.phase === 0) {
        if (morph) for (const child of node.children) {
          child.phase = 0
          child.coarse = true
        }
        next.push(node.fan)
        error = Math.max(error, pixels)
        nodes++
      } else if (node.fine) next.push(node.fine)
      else for (const child of node.children) {
        if (morph && child.phase === 0) for (const grandchild of child.children) {
          grandchild.phase = 0
          grandchild.coarse = true
        }
        visit(child, false, changing)
      }
    }
    next.length = 0
    for (const root of forest) visit(root)
    stats.nodes = nodes
    stats.maxError = error
    if (ready && previous.length === next.length && next.every((a, i) => a === previous[i])) return false
    ready = true
    let offset = count
    for (const array of next) {
      offset -= array.length
      index.array.set(array, offset)
    }
    offset -= fixed.length
    index.array.set(fixed, offset)
    if (group) {
      group.start = offset
      group.count = end - offset
    } else geometry.setDrawRange(offset, end - offset)
    index.clearUpdateRanges()
    if (offset < count) {
      index.addUpdateRange(offset, count - offset)
      index.needsUpdate = true
    }
    stats.saved = offset / 3
    ;[previous, next] = [next, previous]
    return true
  }
  return { select, stats }
}
