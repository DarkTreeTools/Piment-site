function mainReaches(features) {
  const byId = new Map(),
    keep = new Set()
  for (let f of features) {
    const a = f.attributes
    byId.set(Number(a.HYRIV_ID), a)
    const order = Number(a.ORD_STRA) || 0,
      flow = Number(a.DIS_AV_CMS) || 0,
      area = Number(a.UPLAND_SKM) || 0
    const main = Number(a.ORD_CLAS) === 1
    if (order >= 4 || flow >= 10 || (main && (order >= 3 || flow >= 2 || area >= 250)))
      keep.add(Number(a.HYRIV_ID))
  }
  // Follow each retained reach downstream in the loaded area, including narrow links.
  for (let id of keep) {
    let a = byId.get(id),
      next = Number(a?.NEXT_DOWN)
    if (next > 0 && byId.has(next) && !keep.has(next)) keep.add(next)
  }
  return keep
}

function reachFlow(features) {
  const byId = new Map(),
    upstream = new Map()
  for (const f of features) {
    const a = f.attributes,
      id = Number(a.HYRIV_ID),
      next = Number(a.NEXT_DOWN)
    byId.set(id, f)
    if (next > 0) {
      if (!upstream.has(next)) upstream.set(next, [])
      upstream.get(next).push(f)
    }
  }
  function ends(f) {
    const paths = f?.geometry?.paths || []
    return paths.flatMap(p => (p.length > 1 ? [p[0], p.at(-1)] : []))
  }
  return f => {
    const a = f.attributes,
      q = a.DIS_AV_CMS
    // A bounded artistic velocity, not a conversion of discharge to m/s.
    const speed =
      q == null || !Number.isFinite(+q) || +q < 0
        ? 1
        : 0.82 + 0.36 * Math.min(1, Math.log10(1 + Number(q)) / 4)
    const own = ends(f),
      down = ends(byId.get(Number(a.NEXT_DOWN)))
    const links = down.length ? down : (upstream.get(Number(a.HYRIV_ID)) || []).flatMap(ends)
    let sign = 1,
      verified = false
    if (own.length && links.length) {
      const first = own[0],
        last = own.at(-1),
        c = Math.cos((first[1] * Math.PI) / 180)
      const dist = p => Math.min(...links.map(b => Math.hypot((p[0] - b[0]) * c, p[1] - b[1])))
      const x = dist(first),
        y = dist(last)
      if (Math.min(x, y) < 0.001 && Math.abs(x - y) > 1e-6) {
        verified = true
        sign = (down.length ? x < y : x > y) ? -1 : 1
      }
    }
    return { speed, sign, verified }
  }
}

// HydroLAKES polygons can include a winding inlet or a confined outlet.
// Grow only through wet neighbours, stopping when the channel fans out.
export function resolveChannels(types, nx, nz) {
  const queue = [],
    distance = new Uint16Array(types.length)
  const offsets = [-1, 1, -nx, nx]
  function adjacent(i, j) {
    return Math.abs((i % nx) - (j % nx)) <= 1 && j >= 0 && j < types.length
  }
  // Group each river/lake contact separately. Its span estimates the
  // channel width in grid units regardless of terrain scale or discharge.
  const contacts = new Set()
  for (let i = 0; i < types.length; i++) {
    if (types[i] === 2 && offsets.some(o => types[i + o] === 1 && adjacent(i, i + o))) contacts.add(i)
  }
  for (const first of contacts) {
    const edge = [first]
    contacts.delete(first)
    let left = first % nx,
      right = left,
      bottom = first
    for (const i of edge) {
      left = Math.min(left, i % nx)
      bottom = Math.max(bottom, i)
      right = Math.max(right, i % nx)
      for (const o of [...offsets, -nx - 1, -nx + 1, nx - 1, nx + 1]) {
        const j = i + o
        if (adjacent(i, j) && contacts.delete(j)) edge.push(j)
      }
    }
    const height = Math.floor(bottom / nx) - Math.floor(first / nx)
    const width = 1 + Math.hypot(right - left, height)
    const radius = Math.max(4, Math.ceil(width * 1.12))
    for (const i of edge) queue.push({ i, radius })
  }
  // Count wet cells in a square in constant time, independent of river width.
  if (!queue.length) return
  const stride = nx + 1,
    area = new Uint32Array(stride * (nz + 1))
  for (let y = 0; y < nz; y++) {
    let count = 0
    for (let x = 0; x < nx; x++) {
      if (types[y * nx + x]) count++
      area[(y + 1) * stride + x + 1] = area[y * stride + x + 1] + count
    }
  }
  for (let k = 0; k < queue.length; k++) {
    const { i, radius } = queue[k]
    if (distance[i] >= radius * 3) continue
    for (const o of offsets) {
      const j = i + o
      if (types[j] !== 1 || !adjacent(i, j)) continue
      const x = j % nx,
        y = Math.floor(j / nx)
      const l = Math.max(0, x - radius),
        r = Math.min(nx, x + radius + 1)
      const t = Math.max(0, y - radius),
        b = Math.min(nz, y + radius + 1)
      const wet = area[b * stride + r] - area[t * stride + r] - area[b * stride + l] + area[t * stride + l]
      if (wet > (r - l) * (b - t) * Math.min(0.8, 0.48 + 0.014 * radius)) continue
      types[j] = 2
      distance[j] = distance[i] + 1
      queue.push({ i: j, radius })
    }
  }
}

export { reachFlow, mainReaches }
