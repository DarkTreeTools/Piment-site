import { terrainPyramid } from '../world/terrain-pyramid.js'

// Keep the road, shoreline and material ranges at their original offsets.
// The selected prefix grows backwards into the space of the full dry grid.
export function sectorLOD(geometry, count, grid) {
  const index = geometry.index
  const { forest, fixed } = terrainPyramid(geometry.attributes, index.array.subarray(0, count), grid)
  if (!forest.length) return null
  const group = geometry.groups[0]
  const end = group?.count ?? index.count
  const sx = grid.mapWidth / (grid.cols - 1), sz = grid.mapDepth / (grid.rows - 1)
  let previous = [], next = []
  const stats = { saved: 0, nodes: 0, maxError: 0 }
  function select(m, scale, focal, near) {
    let error = 0, nodes = 0
    function visit(node) {
      const depth = -(node.x * m[2] + node.y * m[6] + node.z * m[10] + m[14])
      const extent = node.n / 2 * (Math.abs(m[2]) * sx + Math.abs(m[10]) * sz)
        + node.halfHeight * Math.abs(m[6])
      const closest = depth - extent
      const pixels = closest <= near ? Infinity : node.error * scale * focal / closest
      // Retain the reference surface near the camera, even on flat ground.
      const spacing = Math.max(sx, sz) * focal / closest
      node.coarse = pixels <= (node.coarse ? .48 : .32) && spacing <= (node.coarse ? 3 : 2.4)
      if (node.coarse) {
        next.push(node.fan)
        error = Math.max(error, pixels)
        nodes++
      } else if (node.fine) next.push(node.fine)
      else for (const child of node.children) visit(child)
    }
    next.length = 0
    for (const root of forest) visit(root)
    stats.nodes = nodes
    stats.maxError = error
    if (previous.length === next.length && next.every((a, i) => a === previous[i])) return false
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
    index.addUpdateRange(offset, count - offset)
    index.needsUpdate = true
    stats.saved = offset / 3
    ;[previous, next] = [next, previous]
    return true
  }
  return { select, stats }
}
