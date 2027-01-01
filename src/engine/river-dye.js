// Local passive dye on the river grid. RG already carries the current;
// transport the two remaining channels (biome tint and suspended sediment).
export function riverDye(nx, nz, types, reaches, texture) {
  const byId = new Map(reaches.map(r => [r.id, r]))
  const parent = new Map()
  for (const r of reaches) {
    if (r.verified && r.q > (parent.get(r.next)?.q || 0)) parent.set(r.next, r)
  }
  const pixels = texture.image.data
  const river = (x, y) => {
    if (x < 0 || y < 0 || x >= nx || y >= nz) return -1
    const i = Math.floor(y) * nx + Math.floor(x)
    return types[i] === 2 ? i : -1
  }
  const mouths = []
  for (const r of reaches) {
    const main = byId.get(r.next)
    if (!main || !r.verified || !(r.q > 0) || main.q < 1.4 * r.q || !r.segments.length) continue
    // Short terminal links often end inside the receiving river. Join only
    // the dominant, comparable-discharge upstream links in downstream order.
    const path = []
    const seen = new Set()
    for (
      let link = r;
      link && link.q >= 0.65 * r.q && !seen.has(link.id) && path.length < 80;
      link = parent.get(link.id)
    ) {
      seen.add(link.id)
      const part =
        link.sign > 0
          ? link.segments
          : link.segments
              .slice()
              .reverse()
              .map(([a, b, c, d]) => [c, d, a, b])
      path.unshift(...part.slice(-80))
    }
    const points = []
    // Walk upstream from the junction. A mapped endpoint can lie in the
    // middle of the receiving river, well beyond the actual shoreline.
    upstreamWalk: for (let j = path.length - 1; j >= 0 && points.length < 80; j--) {
      const [a, b, c, d] = path[j]
      const dx = ((c - a) * nx) / 1024,
        dy = ((d - b) * nz) / 1024
      const steps = Math.ceil(Math.hypot(dx, dy))
      for (let k = 0; k < steps && points.length < 80; k++) {
        const t = 1 - k / steps
        const i = river((a * nx) / 1024 + t * dx, (b * nz) / 1024 + t * dy)
        if (i < 0) {
          if (points.length) break upstreamWalk
          continue
        }
        if (i !== points.at(-1)) points.push(i)
      }
    }
    if (points.length < 3) continue
    const end = points[0],
      x = end % nx,
      y = Math.floor(end / nx)
    const [a, b, c, d] = path.at(-1)
    const endpoint = [c, d]
    if (Math.hypot((endpoint[0] * nx) / 1024 - x, (endpoint[1] * nz) / 1024 - y) > 3) continue
    // First confined cross-section upstream of the open channel.
    // Measure perpendicular to a smoothed local tangent, even around bends.
    for (let k = 0; k < points.length - 2; k++) {
      const i = points[k],
        j = points[Math.min(k + 6, points.length - 1)]
      const dx = (j % nx) - (i % nx),
        dy = Math.floor(j / nx) - Math.floor(i / nx)
      const length = Math.hypot(dx, dy)
      if (length < 2) continue
      let width = 1
      for (const side of [-1, 1]) {
        for (let n = 1; n <= 12; n++) {
          if (
            river(
              (i % nx) + 0.5 + (side * n * dy) / length,
              Math.floor(i / nx) + 0.5 - (side * n * dx) / length,
            ) < 0
          )
            break
          width++
        }
      }
      if (width > 12 || (width > 6 && k + 8 < points.length && r.q / main.q < 0.03)) continue
      mouths.push({
        jet: points.slice(Math.max(0, k - width * 2), k),
        points: points.slice(k),
        width,
        q: r.q,
        ratio: r.q / main.q,
      })
      break
    }
  }
  if (!mouths.length) return null
  const nodes = new Map()
  const rows = new Map()
  const offsets = [-1, 1, -nx, nx]
  function neighbor(i, offset) {
    const j = i + offset
    return types[j] === 2 && Math.abs((j % nx) - (i % nx)) <= 1 ? j : -1
  }
  // Bound the active area and flood only connected water, including side channels.
  for (const m of mouths.sort((a, b) => b.q - a.q).slice(0, 6)) {
    const radius = Math.min(48, Math.max(18, 9 * m.width))
    const queue = [m.points[0]],
      distances = new Map([[queue[0], 0]])
    for (let k = 0; k < queue.length; k++) {
      const i = queue[k],
        distance = distances.get(i)
      const x = i % nx,
        y = Math.floor(i / nx)
      if (!nodes.has(i)) {
        const p = 4 * i
        nodes.set(i, {
          i,
          x,
          y,
          u: (pixels[p] - 128) / 105,
          v: (pixels[p + 1] - 128) / 105,
          hue: pixels[p + 2],
          load: pixels[p + 3],
          source: 0,
          decay: 1,
        })
        const row = rows.get(y) || [x, x]
        row[0] = Math.min(row[0], x)
        row[1] = Math.max(row[1], x)
        rows.set(y, row)
      }
      const node = nodes.get(i)
      node.decay = Math.min(node.decay, 0.31 / radius + 0.09 * Math.max(0, distance / radius - 0.7))
      if (distance >= radius) continue
      for (const offset of offsets) {
        const j = neighbor(i, offset)
        if (j < 0 || distances.has(j)) continue
        distances.set(j, distance + 1)
        queue.push(j)
      }
    }
    // Derive the injected pigment from the tributary above the mixing zone.
    const sample = m.points.slice(Math.floor(m.points.length / 2))
    let hue = 0,
      load = 0
    for (const i of sample) {
      hue += pixels[4 * i + 2]
      load += pixels[4 * i + 3]
    }
    hue /= sample.length
    load = Math.min(171, 143 + (load / sample.length) * 0.4)
    // Keep the base tint close to the upstream polyline. Competing flood
    // fronts used to cut straight across the receiving river at islands.
    const span = Math.max(2, m.width)
    const feeder = m.points.slice()
    const weights = new Map()
    for (let k = 0; k < feeder.length; k++) {
      const i = feeder[k]
      const gain = Math.min(1, k / span, (feeder.length - k) / (span * 2))
      weights.set(i, gain)
    }
    for (let k = 0; k < feeder.length; k++) {
      const i = feeder[k],
        gain = weights.get(i)
      const p = 4 * i + 3
      pixels[p] = Math.round(pixels[p] + Math.max(0, load - pixels[p]) * 0.68 * gain)
      if (nodes.has(i)) nodes.get(i).load = pixels[p]
      const nextGain = gain - 1 / (span * 1.4)
      if (nextGain <= 0) continue
      for (const offset of offsets) {
        const j = neighbor(i, offset)
        if (j < 0 || weights.has(j)) continue
        weights.set(j, nextGain)
        feeder.push(j)
      }
    }
    // Fill the feeder across its width, feathering upstream. A short flood
    // from the centreline avoids leaking through islands and meanders.
    // Taper momentum along the mapped outlet into the receiving current.
    const seeds = m.jet.concat(m.points).filter(i => distances.has(i))
    const spread = new Map(
      seeds.map((i, k) => [
        i,
        {
          depth: 0,
          nearMouth: k <= m.jet.length + 2,
          gain: Math.min(1, Math.sqrt((k + 1) / (m.jet.length + 1)), (seeds.length - k) / 12),
        },
      ]),
    )
    for (let k = 0; k < seeds.length; k++) {
      const i = seeds[k],
        node = nodes.get(i)
      const { depth, gain, nearMouth } = spread.get(i)
      const weight = gain * (1 - depth / (1 + m.width * 0.65))
      if (weight <= 0) continue
      node.source = (0.32 + 0.08 * Math.sqrt(m.ratio)) * weight
      node.sourceHue = hue
      node.sourceLoad = node.load + (load - node.load) * gain
      // Carry the tributary's momentum a short way past the bank.
      const tip = m.jet[0],
        tail = m.points[Math.min(3, m.points.length - 1)]
      if (tip != null && nearMouth) {
        const dx = (tip % nx) - (tail % nx)
        const dy = Math.floor(tip / nx) - Math.floor(tail / nx)
        const length = Math.max(1, Math.hypot(dx, dy))
        const blend = 0.85 * Math.sqrt(weight)
        node.u += (dx / length - node.u) * blend
        node.v += (dy / length - node.v) * blend
      }
      for (const offset of offsets) {
        const j = neighbor(i, offset)
        if (!distances.has(j) || spread.has(j)) continue
        spread.set(j, { depth: depth + 1, gain, nearMouth })
        seeds.push(j)
      }
    }
  }
  const active = Array.from(nodes.values())
  const value = new Float32Array(active.length * 2)
  let next = value.slice(),
    current = value
  active.forEach((p, k) => {
    p.index = k * 2
  })
  for (const p of active) {
    p.neighbors = offsets.map(o => {
      const i = neighbor(p.i, o)
      return i < 0 ? p.index : (nodes.get(i)?.index ?? -1)
    })
    p.sinX = Math.sin(p.x * 0.21)
    p.cosX = Math.cos(p.x * 0.21)
    p.sinY = Math.sin(p.y * 0.21)
    p.cosY = Math.cos(p.y * 0.21)
    // Keep eddies away from the feeder core and strongest along the mixing front.
    p.eddy = 1 - Math.min(0.91, 2.8 * p.source)
  }
  // Upwind transport of excess pigment with weak diffusion. The transverse
  // velocity is the curl of a slowly translating stream function.
  function step(t) {
    const sx = Math.sin(t * 0.34),
      cx = Math.cos(t * 0.34),
      sy = Math.sin(t * 0.23),
      cy = Math.cos(t * 0.23)
    for (const p of active) {
      // Superpose two divergence-free scales using triple-angle identities.
      const x = p.sinX * cx + p.cosX * sx,
        y = p.sinY * cy - p.cosY * sy
      const ax = p.cosX * cx - p.sinX * sx,
        by = p.cosY * cy + p.sinY * sy
      const u = 0.35 * p.u + p.eddy * x * by * (0.195 + 0.24 * (3 - 4 * x * x) * (4 * by * by - 3))
      const v = 0.35 * p.v - p.eddy * ax * y * (0.195 + 0.24 * (4 * ax * ax - 3) * (3 - 4 * y * y))
      // Keep the upwind stencil convex even when both eddies align with the current.
      const speed = Math.abs(u) + Math.abs(v)
      const budget = 1 - 4 * 0.017 - p.decay
      const scale = speed > budget ? budget / speed : 1
      const wx = Math.abs(u) * scale,
        wy = Math.abs(v) * scale
      const [l, r, a, b] = p.neighbors
      for (let c = 0; c < 2; c++) {
        const k = p.index + c,
          center = current[k]
        const left = l < 0 ? 0 : current[l + c],
          right = r < 0 ? 0 : current[r + c]
        const above = a < 0 ? 0 : current[a + c],
          below = b < 0 ? 0 : current[b + c]
        let dye = center + wx * ((u > 0 ? left : right) - center) + wy * ((v > 0 ? above : below) - center)
        dye += 0.017 * (left + right + above + below - 4 * center) - p.decay * center
        if (p.source) {
          const target = c ? p.sourceLoad - p.load : p.sourceHue - p.hue
          dye += p.source * (target - dye)
        }
        next[k] = dye
      }
    }
    const swap = current
    current = next
    next = swap
  }
  for (let k = -96; k < 0; k++) step(k / 8)
  let last = -Infinity,
    time = 0
  return {
    count: Math.min(6, mouths.length),
    update(now) {
      if (now === last || (now >= last && now - last < 0.125)) return
      last = now
      step(time)
      time += 0.125
      const dirty = new Set()
      for (const p of active) {
        const k = 4 * p.i
        const hue = Math.max(0, Math.min(255, Math.round(p.hue + current[p.index])))
        const load = Math.max(0, Math.min(255, Math.round(p.load + current[p.index + 1])))
        if (pixels[k + 2] === hue && pixels[k + 3] === load) continue
        pixels[k + 2] = hue
        pixels[k + 3] = load
        dirty.add(p.y)
      }
      if (!dirty.size) return
      if (texture.version > 1 && !texture.updateRanges.length) {
        for (const y of dirty) {
          const [lo, hi] = rows.get(y)
          texture.addUpdateRange(4 * (y * nx + lo), 4 * (hi - lo + 1))
        }
      } else texture.clearUpdateRanges()
      texture.needsUpdate = true
    },
  }
}
