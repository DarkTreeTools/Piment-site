// Raccorde les accotements au relief sans déplacer les points verrouillés.
export function gradeShoulders({
  network,
  mapWidth,
  mapDepth,
  columns,
  rows,
  grid,
  mask,
  edge,
  cellWidth,
  cellDepth,
  cellDiagonal,
  radius,
  cells,
  source,
  query,
}) {
  // Diffuse height corrections from pinned shoulders into the neighbouring
  // ground. Large cuts and fills get a wider apron than shallow ones.
  const pinned = new Uint8Array(grid.length),
    reach = new Float32Array(grid.length)
  const active = []
  for (let k of cells) {
    if (k % columns === 0) continue
    let q = query(
      (k % columns) * cellWidth - mapWidth / 2,
      Math.floor(k / columns) * cellDepth - mapDepth / 2,
      0,
    )
    if (q.end < 0 || q.r > edge + cellDiagonal * 0.62 || q.r >= radius + cellDiagonal * 0.99) continue
    let delta = Math.abs(q.y - source[k])
    if (q.r <= edge || delta > cellDiagonal * 0.18) {
      pinned[k] = 1
      grid[k] = q.y
      reach[k] = Math.min(16, 1 + (delta * 1.65) / Math.min(cellWidth, cellDepth))
      active.push(k)
    }
  }
  let front = active.slice()
  for (let pass = 0; pass < 16 && front.length; pass++) {
    let next = []
    for (let k of front)
      for (let i of [k - 1, k + 1, k - columns, k + columns]) {
        if (
          i <= columns ||
          i >= grid.length - columns ||
          !(i % columns) ||
          i % columns === columns - 1 ||
          mask[i] ||
          pinned[i]
        )
          continue
        let r = reach[k] - 1
        if (r <= reach[i]) continue
        if (!reach[i]) active.push(i)
        reach[i] = r
        next.push(i)
      }
    front = next
  }
  for (let pass = 0; pass < 48; pass++) {
    for (let j = 0; j < active.length; j++) {
      let i = active[pass % 2 ? j : active.length - 1 - j]
      if (pinned[i]) continue
      let avg = (grid[i - 1] + grid[i + 1] + grid[i - columns] + grid[i + columns]) * 0.25
      let weight = Math.min(1, reach[i] / 2)
      grid[i] = source[i] + (avg - source[i]) * weight
    }
  }
  // Clear terrain triangles that would pierce a short deck. Keep the
  // original surface outside the road and lock both approach elevations.
  for (let deck of network.decks) {
    let length = deck.at(-1).s,
      half = deck.halfWidth
    if (length > half * 4) continue
    for (let p of deck) {
      let u = (p.x + mapWidth / 2) / cellWidth,
        v = (p.z + mapDepth / 2) / cellDepth
      for (
        let j = Math.max(0, Math.floor(v - half / cellDepth) - 1);
        j <= Math.min(rows - 1, Math.ceil(v + half / cellDepth) + 1);
        j++
      )
        for (
          let i = Math.max(0, Math.floor(u - half / cellWidth) - 1);
          i <= Math.min(columns - 1, Math.ceil(u + half / cellWidth) + 1);
          i++
        ) {
          let x = i * cellWidth - mapWidth / 2,
            z = j * cellDepth - mapDepth / 2,
            q = query(x, z, 1)
          if (!q.nearest || q.r > half + cellDiagonal || q.end < -cellDiagonal) continue
          let k = i + j * columns
          grid[k] = Math.min(grid[k], q.y - Math.min(half * 0.32, cellDiagonal * 0.6))
        }
    }
  }
  return pinned
}
