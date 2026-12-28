// P1: constrain the outer shoulder on continuous ground roads in map space.
function fitRoadBends(grades, edge, unit, report, turns) {
  const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
  const free = g => !g.fixed && !g.tunnel && g.links.length <= 2
  const stats = { chains: 0, narrowed: 0, belowMinimum: 0, ambiguous: 0 }
  function trace(start, next) {
    const chain = [start]
    let prev = start,
      g = next
    while (free(g) && !g.visited) {
      chain.push(g)
      g.visited = true
      const n = g.links.find(q => q !== prev)
      if (!n) break
      prev = g
      g = n
    }
    const closed = g === start
    if (!closed && g !== chain.at(-1)) chain.push(g)
    if (chain.length < 3) return
    const id = ++stats.chains
    const p = chain.map(v => v.pts[0]),
      n = p.length,
      s = [0],
      cap = chain.map(v => v.width * edge)
    for (let i = 1; i < n; i++) s.push(s[i - 1] + dist(p[i - 1], p[i]))
    const length = s[n - 1] + (closed ? dist(p[0], p[n - 1]) : 0)
    // Estimate radius using neighbours about 12 metres away, even across tile seams.
    function sample(i, step) {
      let j = i,
        run = 0
      while (run < 12 * unit && run < length * 0.24) {
        let k = j + step
        if (!closed && (k < 0 || k >= n)) break
        k = (k + n) % n
        run += dist(p[j], p[k])
        j = k
        if (i === j) break
      }
      return p[j]
    }
    // Pick one apex per sharp turn, across degree-two tile seams.
    if (turns) {
      const span = 1.35 * edge * chain[Math.floor(n / 2)].width
      let left = 0,
        right = 0,
        last = null
      for (let i = 1; i < n - 1; i++) {
        while (left < i - 1 && s[i] - s[left + 1] >= span) left++
        while (right < n - 1 && s[right] - s[i] < span) right++
        if (
          s[i] - s[left] < span * 0.85 ||
          s[right] - s[i] < span * 0.85 ||
          chain[i].links.length !== 2 ||
          !free(chain[i])
        )
          continue
        const a = p[left],
          b = p[i],
          c = p[right],
          u = dist(a, b),
          v = dist(b, c)
        if (Math.min(u, v) < span * 0.55) continue
        const ax = (b.x - a.x) / u,
          az = (b.z - a.z) / u,
          bx = (c.x - b.x) / v,
          bz = (c.z - b.z) / v
        const dot = ax * bx + az * bz
        if (dot > 0.12) continue
        const scale = Math.hypot(ax - bx, az - bz)
        const turn = {
          p: b,
          x: (ax - bx) / scale,
          z: (az - bz) / scale,
          angle: Math.acos(Math.max(-1, dot)) / 2,
          dot,
          s: s[i],
        }
        if (last && s[i] - last.s < 2 * span) {
          if (dot >= last.dot) continue
          turns.pop()
        }
        turns.push(turn)
        last = turn
      }
    }
    // Signed side constraints in chain order, independent of OSM way direction.
    const plus = cap.map(w => 1.8 * w),
      minus = plus.slice(),
      nx = [],
      nz = []
    function restrict(i, x, z, limit) {
      const side = nx[i] * x + nz[i] * z
      if (side >= 0) plus[i] = Math.min(plus[i], limit)
      if (side <= 0) minus[i] = Math.min(minus[i], limit)
    }
    const reach = 2 * cap.reduce((a, b) => Math.max(a, b), 0),
      size = reach * 1.8,
      bins = new Map()
    for (let i = 0; i < n; i++) {
      const a = sample(i, -1),
        b = p[i],
        c = sample(i, 1)
      const span = dist(a, c) || 1
      nx[i] = (a.z - c.z) / span
      nz[i] = (c.x - a.x) / span
      const cross = Math.abs((a.x - b.x) * (c.z - b.z) - (a.z - b.z) * (c.x - b.x))
      if (cross > unit * unit * 0.001) {
        const radius = (dist(a, b) * dist(b, c) * dist(a, c)) / (2 * cross)
        // Leave a rounded inside verge instead of collapsing the offset to a cusp.
        cap[i] = Math.min(cap[i], radius - Math.min(5 * unit, 0.34 * radius))
      }
      if (cap[i] < chain[i].width * edge)
        restrict(
          i,
          (a.x - b.x) / (dist(a, b) || 1) + (c.x - b.x) / (dist(c, b) || 1),
          (a.z - b.z) / (dist(a, b) || 1) + (c.z - b.z) / (dist(c, b) || 1),
          cap[i],
        )
      const x = Math.floor(b.x / size),
        z = Math.floor(b.z / size)
      for (let u = x - 1; u <= x + 1; u++)
        for (let v = z - 1; v <= z + 1; v++) {
          const bucket = bins.get(u + ',' + v)
          if (!bucket) continue
          for (const j of bucket) {
            const arc = closed ? Math.min(s[i] - s[j], length - s[i] + s[j]) : s[i] - s[j]
            const gap = dist(b, p[j])
            if (arc < Math.max(36 * unit, 1.65 * gap) || gap > size) continue
            if (gap < unit) {
              stats.ambiguous++
              continue
            }
            // Reserve space for both shoulders and the smooth union of adjacent meshes.
            const limit = 0.39 * gap
            restrict(i, p[j].x - b.x, p[j].z - b.z, limit)
            restrict(j, b.x - p[j].x, b.z - p[j].z, limit)
            if (gap > reach) continue
            cap[i] = Math.min(cap[i], limit)
            cap[j] = Math.min(cap[j], limit)
            if (report) report(id, i, j, gap / unit, b, p[j])
          }
        }
      const key = x + ',' + z
      if (!bins.has(key)) bins.set(key, [])
      bins.get(key).push(i)
    }
    // Limit recovery to 13 cm per metre. A second circuit handles closed routes.
    for (const step of [1, -1])
      for (let k = 1; k < (closed ? 2 * n : n); k++) {
        const i = step === 1 ? k % n : n - 1 - (k % n),
          j = (i - step + n) % n
        const stepWidth = 0.13 * dist(p[i], p[j])
        cap[i] = Math.min(cap[i], cap[j] + stepWidth)
        plus[i] = Math.min(plus[i], plus[j] + stepWidth)
        minus[i] = Math.min(minus[i], minus[j] + stepWidth)
      }
    // Projected fairing on arc length: never move an inside edge past its safe cap.
    // Equal physical sampling avoids pinches where GPS point density changes.
    function fair(profile) {
      const next = new Float64Array(n)
      for (let pass = 0; pass < 4; pass++) {
        for (let i = 0; i < n; i++) {
          const here = profile[i]
          next[i] = here
          if (!free(chain[i]) || (!closed && (i === 0 || i === n - 1))) continue
          let left = i,
            right = i,
            dl = 0,
            dr = 0
          const span = Math.min(8 * unit, length * 0.18)
          while (dl < span && (closed || left > 0)) {
            const j = (left + n - 1) % n
            dl += dist(p[left], p[j])
            left = j
            if (left === i) break
          }
          while (dr < span && (closed || right < n - 1)) {
            const j = (right + 1) % n
            dr += dist(p[right], p[j])
            right = j
            if (right === i) break
          }
          if (dl + dr <= 0) continue
          const target = (profile[left] * dr + profile[right] * dl) / (dl + dr)
          next[i] = Math.min(here, here + 0.45 * (target - here))
        }
        for (let i = 0; i < n; i++) profile[i] = next[i]
      }
    }
    fair(cap)
    // Keep up to 90% outside. Restore the nominal width wherever clearance permits.
    const extra = cap.map((limit, i) => {
      const v = chain[i],
        base = v.width * edge,
        inner = Math.max(Math.min(base, 4 * unit), limit)
      if (!free(v) || inner >= base - 1e-9) return 0
      const direction = plus[i] > minus[i] ? 1 : -1
      const space = Math.max(plus[i], minus[i])
      if (Math.abs(plus[i] - minus[i]) < 1e-10) return 0
      return direction * Math.max(0, Math.min(space - inner, 8 * inner, 2 * (base - inner)))
    })
    for (const step of [1, -1])
      for (let k = 1; k < (closed ? 2 * n : n); k++) {
        const i = step === 1 ? k % n : n - 1 - (k % n),
          j = (i - step + n) % n
        const sign = Math.sign(extra[i])
        extra[i] = sign * Math.min(Math.abs(extra[i]), Math.max(0, sign * extra[j] + 0.32 * dist(p[i], p[j])))
      }
    for (let i = 0; i < n; i++)
      if (extra[i]) {
        for (const q of chain[i].pts) {
          q.flare = Math.abs(extra[i]) / edge
          q.flareX = (nx[i] * extra[i]) / edge
          q.flareZ = (nz[i] * extra[i]) / edge
        }
      }
    for (let i = 0; i < n; i++) {
      const v = chain[i]
      if (!free(v)) continue
      const floor = Math.min(v.width * edge, 4 * unit)
      if (cap[i] < floor) stats.belowMinimum++
      if (cap[i] < v.width * edge - 1e-9) {
        v.width = Math.max(floor, cap[i]) / edge
        stats.narrowed++
      }
    }
  }
  for (const g of grades.values())
    if (!free(g) || g.links.length === 1) {
      for (const q of g.links)
        if (free(q) && !q.visited) {
          if (free(g)) g.visited = true
          trace(g, q)
        }
    }
  for (const g of grades.values())
    if (free(g) && !g.visited && g.links.length === 2) {
      g.visited = true
      trace(g, g.links[0])
    }
  return stats
}
function roadReach(a, b, t, x, z) {
  const base = a.roadScale + t * (b.roadScale - a.roadScale)
  if (!a.flare && !b.flare) return base
  const dx = (a.flareX || 0) * (1 - t) + (b.flareX || 0) * t
  const dz = (a.flareZ || 0) * (1 - t) + (b.flareZ || 0) * t
  // Fade the extension towards segment ends instead of widening both end caps.
  return base + Math.max(0, x * dx + z * dz) / (Math.sqrt(x * x + z * z) || 1)
}
function roadEnvelope(p) {
  return p.roadScale + (p.flare || 0)
}
// Experimental visual alignment for single, unbranched sections. Coordinates in metres.
// Keep the original track and its endpoints. Reparameterize to avoid GPS density bias.
function visualSpline(line) {
  const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
  const s = [0]
  for (let i = 1; i < line.length; i++) s.push(s[i - 1] + dist(line[i], line[i - 1]))
  const L = s.at(-1)
  if (L < 100) return line
  const n = Math.ceil(L / 6),
    step = L / n,
    base = []
  for (let i = 0, j = 1; i <= n; i++) {
    while (j < line.length - 1 && s[j] < step * i) j++
    const a = line[j - 1],
      b = line[j],
      t = (step * i - s[j - 1]) / (s[j] - s[j - 1] || 1)
    base.push({ x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) })
  }
  // Nonlocal clearance pairs, including both legs of a switchback.
  const pairs = [],
    bins = new Map()
  base.forEach((p, i) => {
    const x = Math.floor(p.x / 92),
      z = Math.floor(p.z / 92)
    for (let u = x - 1; u <= x + 1; u++)
      for (let v = z - 1; v <= z + 1; v++) {
        for (const j of bins.get(u + ',' + v) || []) {
          const gap = dist(p, base[j])
          if (gap < 92 && gap > 1 && (i - j) * step > Math.max(45, 1.65 * gap)) pairs.push([i, j])
        }
      }
    const key = x + ',' + z
    if (!bins.has(key)) bins.set(key, [])
    bins.get(key).push(i)
  })
  const shift = base.map(() => ({ x: 0, z: 0 }))
  // Project clearance forces onto a bounded displacement field and diffuse along arc length.
  for (const [i, j] of pairs) {
    const a = base[i],
      b = base[j],
      d = dist(a, b),
      k = Math.max(0, 69 - d) / d
    shift[i].x += (a.x - b.x) * k
    shift[i].z += (a.z - b.z) * k
    shift[j].x -= (a.x - b.x) * k
    shift[j].z -= (a.z - b.z) * k
  }
  const target = shift.map((p, i) => {
    const scale = Math.min(1, 11 / (Math.hypot(p.x, p.z) || 1), i / 10, (n - i) / 10)
    return { x: p.x * scale, z: p.z * scale }
  })
  // Smooth the target separately so clearance changes do not jerk the tangent.
  for (let iter = 0; iter < 4; iter++) {
    const copy = target.slice()
    for (let i = 1; i < n; i++)
      target[i] = {
        x: (copy[i - 1].x + 2 * copy[i].x + copy[i + 1].x) / 4,
        z: (copy[i - 1].z + 2 * copy[i].z + copy[i + 1].z) / 4,
      }
  }
  let controls = base
  for (let pass = 0; pass < 18; pass++) {
    controls = controls.map((p, i) => {
      if (!i || i === n) return base[i]
      const a = controls[i - 1],
        b = controls[i + 1],
        o = base[i]
      const x = 0.12 * target[i].x + 0.88 * ((a.x + b.x) / 2 - o.x)
      const z = 0.12 * target[i].z + 0.88 * ((a.z + b.z) / 2 - o.z)
      const k = Math.min(1, 11 / Math.max(0.001, Math.hypot(x, z))) * Math.min(1, i / 6, (n - i) / 6)
      return { x: o.x + k * x, z: o.z + k * z }
    })
  }
  // Uniform cubic B-spline, C2 at simple knots. Adaptive subdivision by chord error.
  function evalAt(i, t) {
    const b = controls[i],
      c = controls[i + 1],
      a = controls[i - 1] || { x: 2 * b.x - c.x, z: 2 * b.z - c.z }
    const d = controls[i + 2] || { x: 2 * c.x - b.x, z: 2 * c.z - b.z }
    const w = (1 - t) ** 3,
      x = 4 - 6 * t * t + 3 * t ** 3,
      y = 1 + 3 * t + 3 * t * t - 3 * t ** 3,
      z = t ** 3
    return { x: (a.x * w + b.x * x + c.x * y + d.x * z) / 6, z: (a.z * w + b.z * x + c.z * y + d.z * z) / 6 }
  }
  const out = [line[0]]
  function divide(i, l, r, a, b) {
    const t = (l + r) / 2,
      m = evalAt(i, t)
    if (r - l > 0.125 && Math.hypot(m.x - (a.x + b.x) / 2, m.z - (a.z + b.z) / 2) > 0.028) {
      divide(i, l, t, a, m)
      divide(i, t, r, m, b)
    } else out.push(b)
  }
  for (let i = 0; i < n; i++) divide(i, 0, 1, out.at(-1), i === n - 1 ? line.at(-1) : evalAt(i, 1))
  return out
}
function gradeRoads(net, w, d, cols, rows, grid, mask, heightScale, waterCoverage, waterLevel) {
  const W = (net.halfWidth = 28 * net.unit),
    edge = (W * 137) / 119,
    dx = w / (cols - 1),
    dz = d / (rows - 1)
  // Class affects paint only. Short routes retain the same map-wide symbol scaling.
  const markingsByKind = {
    residential: 1,
    minor: 1,
    service_other: 1,
    service: 1,
    secondary: 2,
    tertiary: 2,
    primary: 3,
    trunk: 3,
    boulevard: 4,
    motorway: 5,
    cycleway: 6,
    gravel: 7,
    track: 7,
  }
  const symbolScale = Math.min(1, Math.max(0.34, Math.max(w, d) / net.unit / 5700))
  const width = 7 * symbolScale
  const cell = Math.hypot(dx, dz),
    margin = W * 0.42,
    radius = edge + margin,
    cells = new Set(),
    bridges = new Set()
  const source = grid.slice(),
    bins = [new Map(), new Map()],
    size = Math.max(0.022, edge * 1.6),
    bkey = (i, j) => i + 4096 * j
  function elevation(x, z) {
    let u = (x + w / 2) / dx,
      v = (z + d / 2) / dz,
      i = Math.floor(u),
      j = Math.floor(v),
      k = i + j * cols
    u -= i
    v -= j
    return (
      (1 - v) * ((1 - u) * source[k] + u * source[k + 1]) +
      v * ((1 - u) * source[k + cols] + u * source[k + cols + 1])
    )
  }
  const roadAltitude = net.profile ? net.profile(elevation) : elevation
  let refinement = 1
  net.paths = []
  net.decks = []
  // Major structures only. Measure the travelled span in map metres.
  const portals = new Map(),
    portalKey = p => p.x.toFixed(2) + ',' + p.z.toFixed(2)
  const important = new Set()
  for (let r of net.roads)
    if (r.structure === 'bridge') {
      let L = 0,
        line = r.line
      for (let i = 1; i < line.length; i++)
        L += Math.hypot(line[i].x - line[i - 1].x, line[i].z - line[i - 1].z)
      if (L < 0.1) continue
      important.add(r)
      for (let [p, q] of [
        [line[0], line[1]],
        [line.at(-1), line.at(-2)],
      ]) {
        let l = Math.hypot(q.x - p.x, q.z - p.z)
        if (l)
          portals.set(portalKey(p), {
            x: p.x * net.unit,
            z: p.z * net.unit,
            dx: (q.x - p.x) / l,
            dz: (q.z - p.z) / l,
          })
      }
    }
  // Both approaches share one cross-section, regardless of travel direction.

  function styleFor(road) {
    const type = markingsByKind[road.kind] || 0
    return important.has(road) && type === 7 ? 1 : type
  }
  const joins = new Map()
  for (let road of net.roads) {
    let type = styleFor(road)
    for (let p of [road.line[0], road.line.at(-1)]) {
      let id = portalKey(p)
      if (!joins.has(id)) joins.set(id, { width, count: 0, weights: new Float32Array(8) })
      let j = joins.get(id)
      if (road.both) j.paired = (j.paired || 0) + 1
      j.weights[type]++
      j.count++
    }
  }
  for (let j of joins.values()) {
    for (let i = 0; i < 8; i++) j.weights[i] /= j.count
  }
  function path(line, mode, structure, kind, road) {
    const type = styleFor(road),
      scale = symbolScale
    let head = line[0].join || joins.get(portalKey(line[0])),
      tail = line.at(-1).join || joins.get(portalKey(line.at(-1)))
    const blendPaint = head.weights[type] < 1 || tail.weights[type] < 1
    let start = portals.get(portalKey(line[0])),
      finish = portals.get(portalKey(line.at(-1)))
    let arr = [],
      bridge = structure === 'bridge'
    for (let p of line) {
      let b = new V(p.x * net.unit, 0, p.z * net.unit),
        a = arr.at(-1)
      if (a) {
        let n = Math.ceil(a.distanceTo(b) / Math.min(0.03, Math.max(0.008, 14 * net.unit)))
        if (!n) continue
        for (let i = 1; i < n; i++) arr.push(a.clone().lerp(b, i / n))
      }
      b.visual = p.visual
      b.crossing = p.crossing
      b.noWall = p.crossing || p.fixed || road.protectedSpan || road.preview || road.structure === 'tunnel'
      arr.push(b)
    }
    if (arr.length < 2) return
    refinement = Math.max(refinement, 1 / scale)
    arr.tunnel = road.structure === 'tunnel'
    arr.width = width
    arr.style = type
    net.paths.push(arr)
    let length = 0
    arr.forEach((p, i) => {
      if (i) length += p.distanceTo(arr[i - 1])
      p.s = length
      p.mode = mode
      if (
        (head.count >= 3 && length < 55 * net.unit) ||
        (tail.count >= 3 && arr.at(-1).distanceTo(p) < 55 * net.unit)
      )
        p.noWall = true
      p.raw = roadAltitude(p.x, p.z)
    })

    // Taper out retaining faces before junctions and bridge approaches.
    for (const step of [1, -1]) {
      let anchor = Infinity
      for (let i = step > 0 ? 0 : arr.length - 1; i >= 0 && i < arr.length; i += step) {
        const p = arr[i]
        if (p.crossing) anchor = p.s
        if (Math.abs(p.s - anchor) < 32 * net.unit) p.noWall = true
      }
    }
    function fade(distance, j) {
      let span = Math.min(length * 0.5, net.unit * 48)
      let t = Math.max(0, 1 - distance / span)
      return t * t * (3 - 2 * t)
    }
    for (let p of arr) {
      let first = p.s <= length * 0.5,
        j = first ? head : tail
      p.blend = blendPaint ? fade(first ? p.s : length - p.s, j) : 0
      p.mixWeights = j.weights
      p.roadScale = symbolScale
    }
    if (mode === 2) {
      arr[0].mergeEnd = head.paired === 1
      arr.at(-1).mergeEnd = tail.paired === 1
    }
    if (bridge) {
      arr.apronStart = (road.apronStart || 0) * net.unit
      arr.apronEnd = (road.apronEnd || 0) * net.unit
      arr.detectedBy = road.detectedBy
      arr.channel = road.channel
      arr.assetId = road.assetId
      arr.model = road.model
      net.decks.push(arr)
    }
    const smooth = Math.min(0.31, Math.max(0.027, 68 * net.unit))
    arr.forEach((p, i) => {
      let y = 0,
        n = 0,
        sx = 0,
        sxx = 0,
        sxy = 0
      for (let j = Math.max(0, i - 40); j <= Math.min(arr.length - 1, i + 40); j++) {
        let q = arr[j],
          x = (q.s - p.s) / smooth
        if (Math.abs(x) >= 1) continue
        let wt = (1 + Math.cos(Math.PI * x)) * 0.5
        sx += wt * x
        sxx += wt * x * x
        sxy += wt * x * q.raw
        y += q.raw * wt
        n += wt
      }
      // Local linear fit keeps a steady grade even with uneven GPS spacing.
      let det = n * sxx - sx * sx,
        fit = det > 1e-9 ? (y * sxx - sx * sxy) / det : y / n
      let t = p.s / length
      p.y = bridge
        ? arr[0].raw * (1 - t) + arr.at(-1).raw * t + 0.004 * Math.sin(Math.PI * t)
        : p.raw + (fit - p.raw) * Math.min(1, (2 * p.s) / smooth, (2 * (length - p.s)) / smooth)
      if (net.metresAt) p.meters = net.metresAt(p.y)
      if (!i) return
      let a = arr[i - 1],
        vx = p.x - a.x,
        vz = p.z - a.z,
        l = p.s - a.s
      let seg = {
        head,
        tail,
        branch: net.paths.length,
        scale,
        type,
        start,
        finish,
        length,
        a,
        b: p,
        vx,
        vz,
        l,
        first: i === 1,
        last: i === arr.length - 1,
      }
      let pad = radius * Math.max(a.roadScale, p.roadScale) + cell * 2
      let xmin = Math.min(a.x, p.x) - pad,
        xmax = Math.max(a.x, p.x) + pad,
        zmin = Math.min(a.z, p.z) - pad,
        zmax = Math.max(a.z, p.z) + pad
      let map = bins[+bridge]
      for (let j = Math.floor(zmin / size); j <= Math.floor(zmax / size); j++)
        for (let i = Math.floor(xmin / size); i <= Math.floor(xmax / size); i++) {
          let k = bkey(i, j)
          if (!map.has(k)) map.set(k, [])
          map.get(k).push(seg)
        }
      for (
        let j = Math.max(0, Math.floor((zmin + d / 2) / dz));
        j < rows - 1 && j <= (zmax + d / 2) / dz;
        j++
      )
        for (
          let i = Math.max(0, Math.floor((xmin + w / 2) / dx));
          i < cols - 1 && i <= (xmax + w / 2) / dx;
          i++
        ) {
          let k = i + j * cols
          if (bridge) bridges.add(k)
          else cells.add(k)
        }
    })
  }

  // Work on a separate display graph. Keep intersections and bridge portals fixed.
  const lines = new Map(),
    nodes = new Map()
  for (let r of net.roads) {
    let pts = []
    function append(x, z, end) {
      let id = end && portalKey({ x, z }),
        p = id && nodes.get(id)
      if (!p) {
        p = { x, z, ox: x, oz: z, links: [], fixed: false }
        nodes.set(id || p, p)
      }
      if (important.has(r)) p.fixed = true
      let prev = pts.at(-1)
      if (prev && prev !== p) {
        prev.links.push(p)
        p.links.push(prev)
      }
      pts.push(p)
    }
    let a = r.line[0]
    append(a.x, a.z, true)
    if (a.adj?.length > 2 || a.crossing) pts[0].crossing = true
    for (let b of r.line.slice(1)) {
      let n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 8)
      for (let j = 1; j < n; j++) append(a.x + ((b.x - a.x) * j) / n, a.z + ((b.z - a.z) * j) / n, false)
      append(b.x, b.z, b === r.line.at(-1))
      if (b.adj?.length > 2 || b.crossing) pts.at(-1).crossing = true
      a = b
    }
    lines.set(r, pts)
  }
  for (let k = 0; k < 13; k++) {
    for (let p of nodes.values()) {
      if (p.fixed || p.crossing || p.links.length !== 2) continue
      let [a, b] = p.links,
        dx = (a.x + b.x - 2 * p.x) * 0.38,
        dz = (a.z + b.z - 2 * p.z) * 0.38
      let x = p.x + dx - p.ox,
        z = p.z + dz - p.oz,
        t = Math.min(1, 13 / (Math.hypot(x, z) || 1))
      p.nx = p.ox + x * t
      p.nz = p.oz + z * t
    }
    for (let p of nodes.values())
      if (p.nx != null) {
        p.x = p.nx
        p.z = p.nz
      }
  }
  // Relax a short arc across each simple road/deck joint in display space.
  // Arc-length weighting keeps densely sampled bends from becoming corners.
  const curved = new Set()
  for (let r of important) {
    let pts = lines.get(r)
    for (let root of [pts[0], pts.at(-1)]) {
      if (root.links.length !== 2) continue
      for (let first of root.links) {
        let prev = root,
          p = first,
          len = 0
        curved.add(root)
        while (p && p !== root && p.links.length === 2 && len < 110) {
          len += Math.hypot(p.ox - prev.ox, p.oz - prev.oz)
          if (len >= 110) break
          curved.add(p)
          let next = p.links.find(q => q !== prev)
          prev = p
          p = next
        }
      }
    }
  }
  for (let k = 0; k < 76; k++) {
    for (let p of curved) {
      if (p.crossing) continue
      let [a, b] = p.links,
        u = Math.hypot(p.ox - a.ox, p.oz - a.oz),
        v = Math.hypot(p.ox - b.ox, p.oz - b.oz)
      if (u + v < 1e-6) continue
      let x = p.x + 0.84 * ((a.x * v + b.x * u) / (u + v) - p.x) - p.ox
      let z = p.z + 0.84 * ((a.z * v + b.z * u) / (u + v) - p.z) - p.oz
      let t = Math.min(1, 19 / (Math.hypot(x, z) || 1))
      p.nx = p.ox + x * t
      p.nz = p.oz + z * t
    }
    for (let p of curved)
      if (p.nx != null) {
        p.x = p.nx
        p.z = p.nz
      }
  }
  portals.clear()
  for (let r of important) {
    let pts = lines.get(r)
    for (let [p, q] of [
      [pts[0], pts[1]],
      [pts.at(-1), pts.at(-2)],
    ]) {
      let len = Math.hypot(q.x - p.x, q.z - p.z)
      if (len)
        portals.set(portalKey(p), {
          x: p.x * net.unit,
          z: p.z * net.unit,
          dx: (q.x - p.x) / len,
          dz: (q.z - p.z) / len,
        })
    }
  }

  for (let r of net.roads) {
    let pts = lines.get(r)
    for (let p of [pts[0], pts.at(-1)]) if (p.ox != null) p.join = joins.get(portalKey({ x: p.ox, z: p.oz }))
  }
  // Pin the smoothed approach at every bridge, branch, tunnel and network seam.
  const audit = (net.axisAudit = { sections: 0, anchors: 0 })
  function visualLine(r) {
    const src = lines.get(r)
    if (
      r.preview ||
      r.both ||
      r.unverified ||
      r.protectedSpan ||
      r.structure === 'bridge' ||
      r.structure === 'tunnel' ||
      important.has(r)
    )
      return src
    let out = [src[0]],
      first = 0
    for (let i = 1; i < src.length; i++) {
      const p = src[i]
      if (i < src.length - 1 && !p.crossing && !p.fixed && p.links.length === 2 && !curved.has(p)) continue
      if (p.crossing) audit.anchors++
      const span = src.slice(first, i + 1)
      const smooth = span.length >= 14 ? visualSpline(span) : span
      if (smooth !== span) {
        audit.sections++
        for (let j = 1; j < smooth.length - 1; j++) smooth[j].visual = true
      }
      for (let j = 1; j < smooth.length; j++) out.push(smooth[j])
      first = i
    }
    return out
  }
  for (let r of net.roads)
    path(visualLine(r), r.preview ? 3 : r.both ? 2 : 1, important.has(r) ? 'bridge' : 'ground', r.kind, r)

  // Account for vertical exaggeration and water height across the full deck.
  // A linear clearance envelope keeps the ramps and span continuous.
  for (let deck of net.decks) {
    let length = deck.at(-1).s,
      clearance =
        length < 80 * net.unit ? Math.min(length * 0.1, net.unit * 5) : Math.max(0.012, net.unit * 18)

    for (let i = 0; i < deck.length; i++) {
      let p = deck[i],
        a = deck[Math.max(0, i - 1)],
        b = deck[Math.min(i + 1, deck.length - 1)]
      let norm = Math.hypot(b.x - a.x, b.z - a.z) || 1
      let floor = -Infinity
      for (let t of [-1, 0, 1]) {
        let q = (t * deck.width * 4.5 * net.unit) / norm
        floor = Math.max(floor, elevation(p.x + q * (b.z - a.z), p.z - q * (b.x - a.x)))
      }
      p.y = Math.max(p.y, floor + clearance * (0.4 + 0.6 * Math.sin((Math.PI * p.s) / length)))
    }
    for (let step of [1, -1])
      for (let i = step > 0 ? 1 : deck.length - 2; i >= 0 && i < deck.length; i += step) {
        let p = deck[i],
          q = deck[i - step]
        p.y = Math.max(p.y, q.y - 0.22 * Math.abs(p.s - q.s))
      }
    // A short beam deck follows a single grade, not individual DEM samples.
    if (length < 200 * net.unit) {
      let start = deck[0].y,
        slope = Math.max(-0.08, Math.min(0.08, (deck.at(-1).y - start) / length))
      for (let p of deck) start = Math.max(start, p.y - slope * p.s)
      for (let p of deck) p.y = start + slope * p.s
    }
    // Large crossings use vertical metres, independent of the horizontal map scale.
    // Compute the target from the median water level along the main channel.
    const wet = deck.channel?.length || 0,
      span = length / net.unit,
      vertical = net.unit * heightScale
    if (wet >= 150 && span >= 200) {
      let mid = Math.max(0.32, Math.min(0.68, deck.channel.centre / span)),
        levels = []
      for (let p of deck) {
        if (Math.abs(p.s / length - mid) > (0.32 * wet) / span) continue
        let k = Math.round((p.x / w + 0.5) * (cols - 1)) + cols * Math.round((p.z / d + 0.5) * (rows - 1))
        if (waterCoverage[k] > 0.345 && Number.isFinite(waterLevel[k])) levels.push(waterLevel[k])
      }
      if (levels.length) {
        levels.sort((a, b) => a - b)
        let water = levels[levels.length >> 1],
          peak = deck.reduce((a, b) => (Math.abs(a.s / length - mid) < Math.abs(b.s / length - mid) ? a : b))
        let weight = Math.min(1, (wet - 150) / 400),
          desired = Math.min(
            44,
            9 + Math.sqrt(wet) * 1.04 + Math.min(9, (Math.abs(deck[0].y - deck.at(-1).y) / vertical) * 0.45),
          )
        let lift = Math.min(span * 0.016, Math.max(0, (water - peak.y) / vertical + desired)) * weight
        // Preserve high bank elevations and reserve enough road for the transition.
        let start = deck[0].y,
          end = deck.at(-1).y
        function allowance(tip) {
          let metres = 0
          for (let a of net.paths)
            if (
              !net.decks.includes(a) &&
              [a[0], a.at(-1)].some(q => Math.hypot(q.x - tip.x, q.z - tip.z) < 1e-6)
            )
              metres = Math.max(metres, a.at(-1).s / net.unit)
          return Math.min(7, metres * 0.017, lift * 0.32)
        }
        let left = allowance(deck[0]),
          right = allowance(deck.at(-1))
        for (let p of deck) {
          let t = p.s / length,
            u = t < mid ? t / mid : (1 - t) / (1 - mid)
          let approach = left * (1 - t) + right * t
          let crown = approach + (lift - left * (1 - mid) - right * mid) * Math.sin(u * Math.PI * 0.5) ** 2
          p.y += vertical * crown
        }
      }
    }

    for (let end of [deck[0], deck.at(-1)])
      for (let arr of net.paths) {
        if (net.decks.includes(arr)) continue
        for (let tip of [arr[0], arr.at(-1)]) {
          if (Math.hypot(tip.x - end.x, tip.z - end.z) > 1e-6) continue
          let delta = end.y - tip.y
          for (let p of arr) {
            let t = Math.max(
              0,
              1 - Math.abs(p.s - tip.s) / Math.min(arr.at(-1).s, Math.max(W * 4, Math.abs(delta) * 4)),
            )
            p.y += delta * t * t * (3 - 2 * t)
          }
        }
      }
    for (let p of deck) if (net.metresAt) p.meters = net.metresAt(p.y)
  }

  // Weld split bridge segments at a common elevation before terrain grading.
  const joints = new Map()
  for (let d of net.paths)
    for (let tip of [d[0], d.at(-1)]) {
      let id = portalKey({ x: tip.x / net.unit, z: tip.z / net.unit })
      if (!joints.has(id)) joints.set(id, [])
      joints.get(id).push({ d, tip })
    }
  for (let links of joints.values()) {
    if (links.length < 2 || !links.some(l => net.decks.includes(l.d))) continue
    let height = Math.max(...links.map(l => l.tip.y))
    for (let { d, tip } of links) {
      let delta = height - tip.y
      if (delta <= 0) continue
      let run = Math.min(d.at(-1).s, Math.max(70 * net.unit, delta * 6))
      for (let p of d) {
        let t = Math.max(0, 1 - Math.abs(p.s - tip.s) / run)
        p.y += delta * t * t * (3 - 2 * t)
      }
    }
  }
  // Fair the approach in metres. Preserve both endpoints and use the
  // signed grade of the deck as the tangent at the joint.
  for (let links of joints.values()) {
    let deck = links.find(l => net.decks.includes(l.d))
    if (!deck) continue
    let edge = deck.tip,
      other = deck.d[0] === edge ? deck.d[1] : deck.d.at(-2)
    let slope = Math.max(
      -0.12,
      Math.min(0.12, (edge.y - other.y) / Math.max(1e-8, Math.abs(edge.s - other.s))),
    )
    for (let { d, tip } of links) {
      if (net.decks.includes(d)) continue
      let pts = tip === d[0] ? d : d.slice().reverse(),
        dist = p => Math.abs(p.s - tip.s)
      let stop = pts.findIndex(p => dist(p) >= Math.max(230 * net.unit, W * 7))
      if (stop < 0) stop = pts.length - 1
      if (stop < 2) continue
      let end = pts[stop],
        len = dist(end),
        dy = end.y - edge.y
      let tail = pts[Math.max(0, stop - 3)],
        exit = (end.y - tail.y) / (len - dist(tail) || 1)
      const clampSlope = v =>
        Math.sign(dy) * Math.max(0, Math.min(Math.sign(dy) * v * len, 1.6 * Math.abs(dy)))
      for (let j = 0; j < stop; j++) {
        let p = pts[j],
          t = dist(p) / len
        p.y =
          edge.y +
          dy * t * t * (3 - 2 * t) +
          t * (1 - t) * ((1 - t) * clampSlope(slope) - t * clampSlope(exit))
      }
    }
  }

  // Match the grade of both sides at a bearing. Preserve clearance by
  // raising the low side of a concave transition rather than cutting the deck.
  for (let links of joints.values()) {
    if (links.length !== 2 || !links.some(l => net.decks.includes(l.d))) continue
    const arms = links.map(({ d, tip }) => {
      let pts = tip === d[0] ? d : d.slice().reverse()
      let run = Math.min(64 * net.unit, d.at(-1).s * 0.46)
      let dist = p => Math.abs(p.s - tip.s)
      let stop = pts.findIndex(p => dist(p) >= run)
      return { pts, dist, stop, run: dist(pts[stop]) }
    })
    if (arms.some(a => a.stop < 2)) continue
    let [a, b] = arms,
      y = a.pts[0].y,
      ga = (a.pts[a.stop].y - y) / a.run,
      gb = (b.pts[b.stop].y - y) / b.run
    let common = (ga - gb) * 0.5
    for (let arm of arms) {
      let { pts, dist, stop, run } = arm,
        dy = pts[stop].y - y
      let slope = (pts[stop].y - pts[stop - 1].y) / (run - dist(pts[stop - 1]) || 1)
      for (let j = 1; j < stop; j++) {
        let p = pts[j],
          t = dist(p) / run
        p.y =
          y +
          dy * t * t * (3 - 2 * t) +
          run * t * (1 - t) * ((1 - t) * (arm === a ? common : -common) - t * slope)
      }
    }
  }

  // Relax elevation continuously through changes of road class.
  const grades = new Map()
  for (let arr of net.paths) {
    let prev
    for (let p of arr) {
      let id = portalKey({ x: p.x / net.unit, z: p.z / net.unit })
      if (!grades.has(id)) grades.set(id, { pts: [], links: [], y: p.y })
      let g = grades.get(id)
      g.pts.push(p)
      if (arr.tunnel) g.tunnel = true
      if (net.decks.includes(arr)) {
        g.fixed = true
        g.y = p.y
      }
      if (prev && prev !== g) {
        prev.links.push(g)
        g.links.push(prev)
      }
      prev = g
    }
  }

  for (let g of grades.values()) g.width = symbolScale
  const turns = []
  net.bendStats = fitRoadBends(grades, edge, net.unit, net.reportBend, turns)
  // The same reference width applies to every class, including bridge decks.
  // Track geometric reductions independently of the material/paint classification.
  const auditWidth = (net.widthAudit = {
    nominalMetres: 56 * symbolScale,
    invalid: 0,
    constrained: 0,
    points: 0,
  })
  for (const g of grades.values())
    for (const p of g.pts) {
      const total = g.width + (p.flare || 0) * 0.5
      auditWidth.points++
      if (!(g.width > 0 && total <= symbolScale + 1e-7)) {
        auditWidth.invalid++
        p.flare = p.flareX = p.flareZ = 0
        p.roadScale = symbolScale
      } else {
        p.roadScale = g.width
        if (total < symbolScale - 1e-7) auditWidth.constrained++
      }
      refinement = Math.max(refinement, 1 / p.roadScale)
    }
  if (auditWidth.invalid) console.warn('Largeurs de route corrigées', auditWidth)
  // Detect where exaggerated road footprints meet, including arms of the
  // same hairpin. Work in map space before the terrain is triangulated.
  for (let arr of net.paths) {
    if (net.decks.includes(arr)) continue
    for (let i = 0; i < arr.length; i++) {
      let p = arr[i],
        half = W * p.roadScale
      p.shared = Infinity
      let lo = i,
        hi = i
      while (lo > 0 && p.s - arr[lo].s < half) lo--
      while (hi < arr.length - 1 && arr[hi].s - p.s < half) hi++
      let a = arr[lo],
        b = arr[hi],
        ax = p.x - a.x,
        az = p.z - a.z,
        bx = b.x - p.x,
        bz = b.z - p.z
      if (!p.visual && ax * bx + az * bz < 0.78 * Math.hypot(ax, az) * Math.hypot(bx, bz))
        p.shared = -1.35 * half
      let sum = p.y,
        weight = 1
      for (let s of bins[0].get(bkey(Math.floor(p.x / size), Math.floor(p.z / size))) || []) {
        let u = p.x - s.a.x,
          v = p.z - s.a.z,
          t = Math.max(0, Math.min(1, (u * s.vx + v * s.vz) / (s.l * s.l)))
        let other = W * (s.a.roadScale + t * (s.b.roadScale - s.a.roadScale))
        if (
          net.paths[s.branch - 1] === arr &&
          ((p.visual && Math.hypot(u - t * s.vx, v - t * s.vz) > 2 * net.unit) ||
            Math.abs(p.s - s.a.s - t * s.l) < 2.6 * half)
        )
          continue
        let d2 = (u - t * s.vx) ** 2 + (v - t * s.vz) ** 2
        if (d2 > 4 * (half + other) ** 2) continue
        let gap = Math.sqrt(d2)
        let reach = (half + other) * 1.16
        p.shared = Math.min(p.shared, gap - reach)
        if (gap < reach) {
          let wt = (1 - gap / reach) ** 2 * Math.min(1, s.l / half)
          sum += wt * (s.a.y + t * (s.b.y - s.a.y))
          weight += wt
        }
      }
      p.shared = Math.min(p.shared, half * 3)
      p.junctionY = sum / weight
    }
    // Continue the unpainted zone across a tight apex.
    for (let pass of [1, -1])
      for (let i = pass > 0 ? 1 : arr.length - 2; i >= 0 && i < arr.length; i += pass) {
        let p = arr[i],
          q = arr[i - pass]
        p.shared = Math.min(p.shared, q.shared + Math.abs(p.s - q.s))
      }
  }
  for (let arr of net.paths)
    for (let p of arr)
      if (p.junctionY != null) {
        p.y = p.junctionY
        if (net.metresAt) p.meters = net.metresAt(p.y)
      }

  for (let g of grades.values()) if (!g.fixed) g.y = g.pts[0].y
  for (let k = 0; k < 32; k++) {
    for (let g of grades.values()) {
      if (g.fixed || g.links.length < 2) continue
      let sum = 0,
        w = 0,
        a = g.pts[0]
      for (let h of g.links) {
        let b = h.pts[0],
          t = 1 / Math.max(0.5, Math.hypot(a.x - b.x, a.z - b.z) / net.unit)
        sum += t * h.y
        w += t
      }
      g.next = g.y + 0.43 * (sum / w - g.y)
    }
    for (let g of grades.values()) if (g.next != null) g.y = g.next
  }
  for (let g of grades.values())
    for (let p of g.pts) {
      p.y = g.y
      if (net.metresAt) p.meters = net.metresAt(p.y)
    }

  // Bin the final smoothed widths separately from the junction search.
  const fine = [new Map(), new Map()]
  for (let lev = 0; lev < 2; lev++) {
    let map = fine[lev]
    for (let bucket of bins[lev].values())
      for (let seg of bucket) {
        if (seg.ready) continue
        seg.ready = true
        let { a, b } = seg,
          pad = Math.max(radius + cell, 1.86 * W) * Math.max(roadEnvelope(a), roadEnvelope(b))
        if (!lev && (a.flare || b.flare)) {
          const padding = radius * Math.max(roadEnvelope(a), roadEnvelope(b)) + cell
          for (
            let j = Math.max(0, Math.floor((Math.min(a.z, b.z) - padding + d / 2) / dz));
            j < rows - 1 && j <= (Math.max(a.z, b.z) + padding + d / 2) / dz;
            j++
          )
            for (
              let i = Math.max(0, Math.floor((Math.min(a.x, b.x) - padding + w / 2) / dx));
              i < cols - 1 && i <= (Math.max(a.x, b.x) + padding + w / 2) / dx;
              i++
            )
              cells.add(i + j * cols)
        }
        seg.x0 = Math.min(a.x, b.x) - pad
        seg.x1 = Math.max(a.x, b.x) + pad
        seg.z0 = Math.min(a.z, b.z) - pad
        seg.z1 = Math.max(a.z, b.z) + pad
        for (let j = Math.floor(seg.z0 / size); j <= Math.floor(seg.z1 / size); j++)
          for (let i = Math.floor(seg.x0 / size); i <= Math.floor(seg.x1 / size); i++) {
            let key = bkey(i, j)
            if (!map.has(key)) map.set(key, [])
            map.get(key).push(seg)
          }
      }
  }
  // Fit the exposed asphalt edge in an apex-local frame. Probe the original
  // distance field only during generation, before enabling any corrections.
  const arcBins = new Map(),
    arcs = []
  const nominal = W * symbolScale
  function fitOuterArc(turn) {
    const { p, x: ux, z: uz, angle } = turn
    const span = Math.min(1.57, angle + 0.21),
      samples = []
    let xx = 0,
      xr = 0,
      zz = 0,
      zr = 0,
      xz = 0,
      mx = 0,
      mz = 0,
      mr = 0
    for (let i = -8; i <= 8; i++) {
      const t = (span * i) / 8,
        c = Math.cos(t),
        s = Math.sin(t),
        dx = c * ux - s * uz,
        dz = c * uz + s * ux
      let lo = 0,
        hi = 0
      for (let j = 1; j <= 16; j++) {
        hi = j * 0.16
        if (query(p.x + nominal * hi * dx, p.z + nominal * hi * dz, 0).r >= W) break
        lo = hi
      }
      if (lo === hi || hi < 0.32) return
      for (let k = 0; k < 8; k++) {
        const m = (lo + hi) / 2
        if (query(p.x + nominal * m * dx, p.z + nominal * m * dz, 0).r < W) lo = m
        else hi = m
      }
      const x = hi * c,
        z = hi * s,
        r = hi * hi
      samples.push({ x, z, r })
      mx += x / 17
      mz += z / 17
      mr += r / 17
    }
    for (const q of samples) {
      const a = q.x - mx,
        b = q.z - mz
      xx += a * a
      zz += b * b
      xz += a * b
      xr += a * (q.r - mr)
      zr += b * (q.r - mr)
    }
    const det = 2 * (xx * zz - xz * xz)
    if (det < 1e-6) return
    const a = (xr * zz - zr * xz) / det,
      b = (zr * xx - xr * xz) / det
    const R = Math.sqrt(mr + a * a + b * b - 2 * (a * mx + b * mz))
    if (!(R > 0.5 && R < 4) || R - Math.hypot(a, b) < 0.25) return
    const error = Math.max(...samples.map(q => Math.abs(Math.hypot(q.x - a, q.z - b) - R)))
    if (error > 0.36) return
    arcs.push({
      p,
      ux,
      uz,
      cx: p.x + nominal * (a * ux - b * uz),
      cz: p.z + nominal * (a * uz + b * ux),
      radius: R * nominal,
      fade: Math.cos(span),
      core: Math.cos(span * 0.71),
      error,
    })
  }
  for (const turn of turns) fitOuterArc(turn)
  net.outerArcCount = arcs.length
  for (const arc of arcs) {
    const { x, z } = arc.p,
      pad = nominal * 3
    for (let j = Math.floor((z - pad) / size); j <= Math.floor((z + pad) / size); j++)
      for (let i = Math.floor((x - pad) / size); i <= Math.floor((x + pad) / size); i++) {
        const key = bkey(i, j)
        if (!arcBins.has(key)) arcBins.set(key, [])
        arcBins.get(key).push(arc)
      }
  }
  function smoothArc(t) {
    return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
  }
  function query(x, z, level) {
    let weight = 0,
      total = 0
    let sx = 0,
      sz = 0,
      tx = 0,
      tz = 0,
      second = Infinity,
      secondY = 0,
      secondBranch = 0,
      best = Infinity,
      chosenWidth = 1,
      progress = 0,
      y = 0,
      end = Infinity,
      nearest = null,
      alongRoad = 0,
      side = 0
    for (let s of fine[level].get(bkey(Math.floor(x / size), Math.floor(z / size))) || []) {
      if (x < s.x0 || x > s.x1 || z < s.z0 || z > s.z1) continue
      let u = x - s.a.x,
        v = z - s.a.z,
        t = Math.max(0, Math.min(1, (u * s.vx + v * s.vz) / (s.l * s.l)))
      let r = (u - t * s.vx) ** 2 + (v - t * s.vz) ** 2
      let localWidth = roadReach(s.a, s.b, t, u - t * s.vx, v - t * s.vz)

      // Blend neighbouring centreline samples on the flanks. Distance weights
      // vanish smoothly so switching the nearest segment cannot crease a bank.
      if (!level) {
        let scale = W * localWidth,
          range = scale * 1.85
        let mx = u - 0.5 * s.vx,
          mz = v - 0.5 * s.vz
        let f = 1 - (mx * mx + mz * mz) / (range * range)
        if (f > 0) {
          let wt = f * f * f * s.l
          total += wt * (s.a.y + s.b.y) * 0.5
          weight += wt
        }
      }
      r /= localWidth * localWidth
      if (r < best) {
        if (nearest && s.branch !== nearest.branch) {
          tx = sx
          tz = sz
          second = best
          secondY = y
          secondBranch = nearest.branch
        }
        sx = u - t * s.vx
        sz = v - t * s.vz
        progress = t
        nearest = s
        alongRoad = s.a.s + t * s.l
        side = (s.vx * v - s.vz * u) / s.l / (localWidth * W)
        if (s.a.flare || s.b.flare) {
          // Centre the paint between asphalt edges, keeping the GPX on its true axis.
          const offset =
            ((s.vx * (s.a.flareZ || 0) - s.vz * (s.a.flareX || 0)) * (1 - t) +
              (s.vx * (s.b.flareZ || 0) - s.vz * (s.b.flareX || 0)) * t) /
            (2 * s.l)
          const inner = s.a.roadScale + t * (s.b.roadScale - s.a.roadScale)
          side = ((s.vx * v - s.vz * u) / (s.l * W) - offset) / (inner + Math.abs(offset))
        }
        end = Infinity
        if (!level) {
          for (let p of [s.start, s.finish])
            if (p && Math.hypot(x - p.x, z - p.z) < edge + cell * 2) {
              end = Math.min(end, (p.x - x) * p.dx + (p.z - z) * p.dz)
            }
        } else {
          let along = (u * s.vx + v * s.vz) / s.l
          // Overlap the approach slightly to cover sub-cell differences between the two clipping planes.
          end = Math.min(s.a.s + along, s.length - s.a.s - along) + Math.min(s.length * 0.09, net.unit * 3.6)
        }
        chosenWidth = localWidth
        best = r
        y = s.a.y + t * (s.b.y - s.a.y)
      } else if (r < second && nearest.branch !== s.branch) {
        tx = u - t * s.vx
        tz = v - t * s.vz
        second = r
        secondY = s.a.y + t * (s.b.y - s.a.y)
        secondBranch = s.branch
      }
    }
    // Smooth union at the inside corner, never between deck and ground.
    let distance = Math.sqrt(best)
    if (!level && nearest && secondBranch !== nearest.branch && second < radius * radius * 1.6) {
      let f = Math.max(0, 1 - (Math.sqrt(second) - distance) / (0.42 * W))
      y += (secondY - y) * 0.5 * f * f
      let inside = Math.max(
        0,
        Math.min(1, 1 - (sx * tx + sz * tz) / (Math.hypot(sx, sz) * Math.hypot(tx, tz) || 1)),
      )
      distance = Math.max(0, distance - 0.1 * W * f * f * inside)
    }

    if (!level && nearest && arcBins.size && distance > 0.22 * W && distance < radius) {
      const bucket = arcBins.get(bkey(Math.floor(x / size), Math.floor(z / size)))
      if (bucket)
        for (const arc of bucket) {
          const dx = x - arc.p.x,
            dz = z - arc.p.z,
            len = Math.hypot(dx, dz)
          if (!len || len > nominal * 2.85) continue
          const cosine = (dx * arc.ux + dz * arc.uz) / len
          if (cosine <= arc.fade) continue
          const goal = W + (Math.hypot(x - arc.cx, z - arc.cz) - arc.radius) / symbolScale
          const delta = goal - distance
          const blend =
            smoothArc((cosine - arc.fade) / (arc.core - arc.fade)) *
            smoothArc((distance / W - 0.22) / 0.48) *
            smoothArc((radius - distance) / margin) *
            smoothArc((0.72 - Math.abs(delta) / W) / 0.31)
          if (blend <= 0) continue
          distance += delta * blend
          chosenWidth = Math.min(chosenWidth, 0.46 * symbolScale)
          break
        }
    }
    if (weight > 0 && nearest && !nearest.start && !nearest.finish) {
      let t = Math.min(1, distance / W)
      y += (total / weight - y) * t * t * (3 - 2 * t)
    }
    return {
      nearest,
      chosenWidth,
      progress,
      type: nearest?.type || 0,
      side,
      alongRoad,
      r: Math.min(distance, radius + cell),
      y,
      end: Math.min(end, edge + cell),
    }
  }
  // Narrow shoulder transition. Always blend from the untouched surface.
  function conform(h, bed, r) {
    let t = Math.max(0, Math.min(1, (radius - r) / margin))
    return h + (bed - h) * t * t * (3 - 2 * t)
  }
  // Diffuse height corrections from pinned shoulders into the neighbouring
  // ground. Large cuts and fills get a wider apron than shallow ones.
  const pinned = new Uint8Array(grid.length),
    reach = new Float32Array(grid.length)
  const active = []
  for (let k of cells) {
    if (k % cols === 0) continue
    let q = query((k % cols) * dx - w / 2, Math.floor(k / cols) * dz - d / 2, 0)
    if (q.end < 0 || q.r > edge + cell * 0.62 || q.r >= radius + cell * 0.99) continue
    let delta = Math.abs(q.y - source[k])
    if (q.r <= edge || delta > cell * 0.18) {
      pinned[k] = 1
      grid[k] = q.y
      reach[k] = Math.min(16, 1 + (delta * 1.65) / Math.min(dx, dz))
      active.push(k)
    }
  }
  let front = active.slice()
  for (let pass = 0; pass < 16 && front.length; pass++) {
    let next = []
    for (let k of front)
      for (let i of [k - 1, k + 1, k - cols, k + cols]) {
        if (
          i <= cols ||
          i >= grid.length - cols ||
          !(i % cols) ||
          i % cols === cols - 1 ||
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
      let avg = (grid[i - 1] + grid[i + 1] + grid[i - cols] + grid[i + cols]) * 0.25
      let weight = Math.min(1, reach[i] / 2)
      grid[i] = source[i] + (avg - source[i]) * weight
    }
  }
  // Clear terrain triangles that would pierce a short deck. Keep the
  // original surface outside the road and lock both approach elevations.
  for (let deck of net.decks) {
    let length = deck.at(-1).s,
      half = deck.width * 4 * net.unit
    if (length > half * 4) continue
    for (let p of deck) {
      let u = (p.x + w / 2) / dx,
        v = (p.z + d / 2) / dz
      for (
        let j = Math.max(0, Math.floor(v - half / dz) - 1);
        j <= Math.min(rows - 1, Math.ceil(v + half / dz) + 1);
        j++
      )
        for (
          let i = Math.max(0, Math.floor(u - half / dx) - 1);
          i <= Math.min(cols - 1, Math.ceil(u + half / dx) + 1);
          i++
        ) {
          let x = i * dx - w / 2,
            z = j * dz - d / 2,
            q = query(x, z, 1)
          if (!q.nearest || q.r > half + cell || q.end < -cell) continue
          let k = i + j * cols
          grid[k] = Math.min(grid[k], q.y - Math.min(half * 0.32, cell * 0.6))
        }
    }
  }
  const graded = grid
  const wet = new Map(),
    markings = new Map()
  // Use the ungraded DEM to expose a retaining face only on steep fill slopes.
  const dxGrid = dx,
    dzGrid = dz,
    unit = net.unit,
    retaining = (net.retaining = { segments: 0, maxMetres: 0 })
  function wallDrop(x, z, q) {
    const seg = q?.nearest
    if (
      !seg ||
      !net.metresAt ||
      q.end < 0 ||
      (seg.start && q.alongRoad < 65 * unit) ||
      (seg.finish && seg.length - q.alongRoad < 65 * unit) ||
      seg.a.noWall ||
      seg.b.noWall
    )
      return 0
    const t = q.progress,
      dx = x - seg.a.x - t * seg.vx,
      dz = z - seg.a.z - t * seg.vz
    const run = Math.hypot(dx, dz)
    if (run < unit) return 0
    const ground = elevation(x, z),
      rise = net.metresAt(q.y) - net.metresAt(ground)
    if (!(rise > 3) || rise < (0.27 * run) / unit) return 0
    const k = Math.round((x + w / 2) / dxGrid) + Math.round((z + d / 2) / dzGrid) * cols
    if (waterCoverage?.[k] > 0.12) return 0
    const gate = Math.min(1, (rise - 3) / 4, ((rise * unit) / run - 0.27) / 0.18)
    return (q.y - ground) * Math.min(0.9, 18 / rise) * gate * gate * (3 - 2 * gate)
  }
  function outerGrade(h, q, r, x, z) {
    const value = conform(h, q.y, r)
    return r > edge && r < radius ? value - wallDrop(x, z, q) * (1 - (r - edge) / margin) : value
  }
  const groups = [[], [], [], [], [], []],
    cache = new Map(),
    ids = new Map()
  function cut(k, color, extra, deck = false, shore = null) {
    if (cache.size > 65000) {
      cache.clear()
      ids.clear()
    }
    function layer(level) {
      function point(u, v) {
        let key = (u + v * cols * 64) * 2 + level
        if (cache.has(key)) return cache.get(key)
        let x = u * dx - w / 2,
          z = v * dz - d / 2,
          q = query(x, z, level)
        let a = Math.floor(u),
          b = Math.floor(v),
          i = a + b * cols,
          f = u - a,
          g = v - b
        let h =
          f + g <= 1
            ? graded[i] * (1 - f - g) + graded[i + 1] * f + graded[i + cols] * g
            : graded[i + cols + 1] * (f + g - 1) + graded[i + cols] * (1 - f) + graded[i + 1] * (1 - g)
        if (!Number.isFinite(h)) h = graded[i]
        let natural = h
        if (!level && q.end >= 0) h = outerGrade(h, q, q.r, x, z)
        let p = { u, v, x, z, info: q, natural, r: q.r, end: q.end, y: level ? q.y : h, key }
        cache.set(key, p)
        return p
      }
      function id(p, island = 0) {
        if (p.lastIsland === island && p.lastColor === color) return p.lastIndex
        let key = island + '|' + p.key + '|' + color
        if (!ids.has(key)) {
          let index = extra(p.x, p.y, p.z, color)
          ids.set(key, index)
          if (p.r <= edge + 0.000001) {
            let q = p.info || query(p.x, p.z, level)
            let weights = new Float32Array(8),
              seg = q.nearest
            if (seg) {
              for (let p of [seg.a, seg.b]) {
                let k = p === seg.a ? 1 - q.progress : q.progress
                weights[q.type] += k * (1 - p.blend)
                if (p.blend > 0) for (let j = 0; j < 8; j++) weights[j] += k * p.blend * p.mixWeights[j]
              }
            }
            markings.set(index, {
              side: island < 0 ? p.x / W : q.side,
              run: island < 0 ? p.z / W : q.alongRoad / W,
              paint: island < 0 ? 0 : 1,
              weights,
            })
          }
        }
        p.lastIsland = island
        p.lastColor = color
        return (p.lastIndex = ids.get(key))
      }
      function emit(poly, m) {
        if (shore && m === 0 && poly.length >= 3) {
          shore(poly, color)
          return
        }
        if (!color && !m) {
          if (!wet.has(k)) wet.set(k, [])
          wet.get(k).push(poly)
          return
        }
        if (poly.length < 3) return
        function fan(vertices, island) {
          for (let j = 2; j < vertices.length; j++) {
            let a = id(vertices[0], island),
              b = id(vertices[j - 1], island),
              c = id(vertices[j], island)
            if (a !== b && b !== c && a !== c) groups[m].push(a, b, c)
          }
        }
        if (m !== 3 && m !== 2) {
          fan(poly, 0)
          return
        }
        // Clip the painted surface into separate UV islands. The centre has
        // planar coordinates, with independent vertices at the exact same seam.
        let branch = 0,
          mixed = false,
          inside = 0
        for (let p of poly) {
          let q = p.info || (p.info = query(p.x, p.z, level)),
            seg = q.nearest
          if (!seg) {
            fan(poly, -1)
            return
          }
          if (branch && branch !== seg.branch) mixed = true
          branch = seg.branch
          let cut = level ? Infinity : seg.a.shared + q.progress * (seg.b.shared - seg.a.shared)
          if (seg.head.count >= 3) cut = Math.min(cut, q.alongRoad - (1.45 * W * seg.head.width) / 7)
          if (seg.tail.count >= 3)
            cut = Math.min(cut, seg.length - q.alongRoad - (1.45 * W * seg.tail.width) / 7)
          p.seam = cut
          if (cut <= 0) inside++
        }
        if (inside === poly.length || mixed) {
          fan(poly, -1)
          return
        }
        if (!inside) {
          fan(poly, branch)
          return
        }
        let core = [],
          arm = [],
          prev = poly.at(-1)
        for (let p of poly) {
          if (prev.seam <= 0 !== p.seam <= 0) {
            let t = prev.seam / (prev.seam - p.seam),
              mix = k => prev[k] + t * (p[k] - prev[k])
            let x = mix('x'),
              z = mix('z')
            let cut =
              t === 0
                ? prev
                : t === 1
                  ? p
                  : {
                      x,
                      z,
                      y: mix('y'),
                      r: mix('r'),
                      key: 'uv' + level + ':' + x.toFixed(10) + ':' + z.toFixed(10),
                      info: query(x, z, level),
                    }
            core.push(cut)
            arm.push(cut)
          }
          ;(p.seam <= 0 ? core : arm).push(p)
          prev = p
        }
        fan(core, -1)
        fan(arm, branch)
      }
      function split(poly, r, m) {
        let inside = [],
          outside = [],
          cuts = []
        let a = poly.at(-1)
        for (let b of poly) {
          if (a.r <= r !== b.r <= r) {
            let t = (r - a.r) / (b.r - a.r),
              x = a.x + t * (b.x - a.x),
              z = a.z + t * (b.z - a.z)
            let p =
              t === 0
                ? a
                : t === 1
                  ? b
                  : {
                      x,
                      z,
                      y: a.y + t * (b.y - a.y),
                      r,
                      key: level + ':' + x.toFixed(10) + ':' + z.toFixed(10),
                    }
            if (!level && t > 0 && t < 1) {
              p.natural = a.natural + t * (b.natural - a.natural)
              p.info = query(x, z, 0)
              p.y = outerGrade(p.natural, p.info, r, x, z)
            }
            inside.push(p)
            outside.push(p)
            cuts.push(p)
          }
          ;(b.r <= r ? inside : outside).push(b)
          a = b
        }
        if (!level && m === 1 && cuts.length === 2) {
          const foot = cuts.map(a => {
            const drop = wallDrop(a.x, a.z, a.info)
            if (!(drop > unit * 0.1)) return a
            const b = { ...a, key: 'bank:' + a.key, y: a.y - drop }
            outside[outside.indexOf(a)] = b
            retaining.maxMetres = Math.max(retaining.maxMetres, net.metresAt(a.y) - net.metresAt(b.y))
            return b
          })
          const [a, b] = cuts,
            [c, d] = foot
          if ((a !== c || b !== d) && Math.hypot(a.x - b.x, a.z - b.z) > 1e-8) {
            // Separate vertices for the hard crest and a buried, darker toe.
            const top = p => extra(p.x, p.y, p.z, 0xb6ab96)
            const toe = p =>
              extra(p.x, p.y - (p === a || p === b ? 0 : 0.45 * unit * heightScale), p.z, 0x716d63)
            const i = top(a),
              j = top(b),
              k = toe(c),
              o = toe(d)
            if (a !== c) groups[5].push(i, j, k)
            if (b !== d) groups[5].push(k, j, o)
            retaining.segments++
          }
        }
        if (level && m === 1 && cuts.length === 2) {
          let [a, b] = cuts,
            c = extra(a.x, a.y - 0.025, a.z, color),
            d = extra(b.x, b.y - 0.025, b.z, color)
          groups[4].push(id(a), id(b), c, c, id(b), d)
        }
        emit(inside, m)
        return outside
      }
      function tri(a, b, c, len, depth) {
        let lo = Math.min(a.r, b.r, c.r),
          hi = Math.max(a.r, b.r, c.r)
        if (lo > radius + len * refinement * 0.72) {
          if (!level) emit([a, b, c], 0)
          return
        }
        // Bisect shared hypotenuses, including the neighbour on the other side.
        let nearJunction =
          Math.min(Math.abs(a.end), Math.abs(b.end), Math.abs(c.end)) < W * 1.1 ||
          (depth < 10 &&
            Math.min(a.r, c.r) <= edge + len * refinement &&
            (a.info?.nearest?.a.shared < 0 || c.info?.nearest?.a.shared < 0))
        const localScale = Math.min(1, a.info?.chosenWidth ?? 1, c.info?.chosenWidth ?? 1)
        if (
          depth < 10 &&
          len > Math.max(0.0008, W * localScale * (nearJunction ? 0.17 : 0.44)) &&
          Math.min(a.r, c.r) <= radius + len * refinement
        ) {
          let m = point((a.u + c.u) / 2, (a.v + c.v) / 2)
          tri(b, m, a, len * Math.SQRT1_2, depth + 1)
          tri(c, m, b, len * Math.SQRT1_2, depth + 1)
          return
        }
        let poly = [a, b, c]
        if (poly.some(p => p.end < 0)) {
          let cropped = [],
            rest = [],
            prev = c
          for (let next of poly) {
            if (prev.end < 0 !== next.end < 0) {
              let t = prev.end / (prev.end - next.end),
                mix = k => prev[k] + t * (next[k] - prev[k])
              let x = mix('x'),
                z = mix('z')
              cropped.push({
                x,
                z,
                y: mix('y'),
                natural: mix('natural'),
                r: mix('r'),
                key: 'cap' + x.toFixed(10) + ':' + z.toFixed(10),
              })

              if (!level) {
                let seam = cropped.at(-1),
                  q = query(x, z, 0)
                seam.y = conform(seam.natural, q.y, seam.r)
              }
              rest.push(cropped.at(-1))
            }
            if (next.end >= 0) cropped.push(next)
            else rest.push(next)
            prev = next
          }
          if (!level) emit(rest, 0)
          poly = cropped
          if (poly.length < 3) return
        }
        if (hi <= W * 0.88) {
          emit(poly, 3)
          return
        }
        if (lo <= W * 0.88) poly = split(poly, W * 0.88, 3)
        if (poly.length && lo <= W) poly = split(poly, W, 2)
        if (poly.length && lo <= edge) poly = split(poly, edge, 1)
        if (!level && lo < radius && hi > edge) {
          for (let r of [edge + margin / 3, edge + (2 * margin) / 3, radius]) {
            if (poly.length && lo < r && hi > r) poly = split(poly, r, 0)
          }
        }
        if (!level) emit(poly, 0)
      }
      let u = k % cols,
        v = Math.floor(k / cols),
        a = point(u, v),
        b = point(u + 1, v),
        c = point(u, v + 1),
        e = point(u + 1, v + 1)
      tri(b, a, c, cell, 0)
      tri(c, e, b, cell, 0)
    }
    layer(deck ? 1 : 0)
  }
  return {
    pinned,
    cells,
    wet,
    cut,
    finish(indices, used, g) {
      let out = new Uint32Array(used + groups.reduce((s, a) => s + a.length, 0))
      out.set(indices.subarray(0, used))
      groups.forEach((a, m) => {
        out.set(a, used)
        if (a.length || !m) g.addGroup(m ? used : 0, a.length + (m ? 0 : used), m)
        used += a.length
      })
      if (g.setAttribute) {
        let highest = 0
        for (let i of out) highest = Math.max(i, highest)
        let data = new Float32Array((highest + 1) * 3),
          a = new Uint8Array((highest + 1) * 4),
          b = new Uint8Array(a.length)
        for (let [i, v] of markings)
          if (i <= highest) {
            data[i * 3] = v.side
            data[i * 3 + 1] = v.run
            data[i * 3 + 2] = v.paint
            for (let j = 0; j < 8; j++) (j < 4 ? a : b)[i * 4 + (j % 4)] = Math.round(v.weights[j] * 255)
          }
        g.setAttribute('roadInfo', new T.Float32BufferAttribute(data, 3))
        g.setAttribute('roadA', new T.BufferAttribute(a, 4, true))
        g.setAttribute('roadB', new T.BufferAttribute(b, 4, true))
      }
      return out
    },
    materials(mat) {
      let list = [
        mat,
        ...[0x887962, 0xfff6db, 0x414857, 0x43464a].map(
          color => new T.MeshBasicMaterial({ color, side: T.DoubleSide }),
        ),
      ]
      list.push(new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide }))
      finishRoadMaterials(list)
      list.dispose = () => list.forEach(m => m.dispose())
      return list
    },
    align(sample, scene) {
      if (net.decks.length) {
        // Independent vertex and index buffers. Never subdivide ground for a span.
        markings.clear()
        groups.forEach(a => (a.length = 0))
        cache.clear()
        ids.clear()
        let pos = [],
          g = new T.BufferGeometry()
        for (let k of bridges) cut(k, 1, (x, y, z) => pos.push(x, y, z) / 3 - 1, true)
        let indices = this.finish(new Uint32Array(), 0, g)
        g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
        g.setIndex(new T.BufferAttribute(indices, 1))
        let deck = new T.Mesh(g, this.materials(new T.MeshBasicMaterial()))
        deck.name = 'Tabliers indépendants'
        scene.add(deck)
        // The line between the two bearings follows the shore elevations.
        // Preserve the signed height above that line at the x4 display scale.
        const vertices = g.attributes.position,
          initial = vertices.array.slice()
        const offsets = new Float32Array(vertices.count),
          profiles = new Map()
        for (const path of net.decks) {
          const a = path[0].y,
            b = path.at(-1).y,
            len = path.at(-1).s
          const points = path.map(p => ({ p, y: p.y, crown: p.y - (a + ((b - a) * p.s) / len) }))
          profiles.set(path, points)
        }
        const baseY = initial.slice()
        for (let i = 0; i < vertices.count; i++) {
          const q = query(vertices.getX(i), vertices.getZ(i), 1)
          if (!q.nearest) continue
          const { a, b } = q.nearest
          const path = net.paths[q.nearest.branch - 1]
          const t = q.alongRoad / path.at(-1).s
          let crown = a.y + (b.y - a.y) * q.progress - (path[0].y + (path.at(-1).y - path[0].y) * t)
          let skin = initial[3 * i + 1] - q.y
          offsets[i] = Math.max(0, crown) + skin
          baseY[3 * i + 1] -= Math.min(0, crown)
        }
        let previous
        scene.userData.fitDeckProfile = (ratio, reference) => {
          const adjustment = reference / ratio - 1
          if (previous === adjustment) return
          previous = adjustment
          for (let i = 0; i < vertices.count; i++)
            vertices.setY(i, baseY[3 * i + 1] + offsets[i] * adjustment)
          vertices.needsUpdate = true
          g.boundingBox = null
          g.boundingSphere = null
          for (const points of profiles.values())
            for (const { p, y, crown } of points)
              p.y =
                y - Math.min(0, crown) + Math.max(0, crown) * adjustment + Math.min(0.0003, 0.35 * net.unit)
        }

        bridgeFrames(net, sample, scene)
      }
      for (let arr of net.paths) for (let p of arr) p.y += Math.min(0.0003, 0.35 * net.unit)
    },
  }
}

// A single instanced batch per ride, with local sections along the curved deck.
// Axes © OpenStreetMap contributors, ODbL. Styles by OSM structure and Wikidata P31.
const deckAxes = [
  [
    [-71.1442596, 46.8814513],
    [-71.1221957, 46.8771392],
  ],
  [
    [-73.5544662, 45.525682],
    [-73.5540291, 45.5254854],
    [-73.5539474, 45.5254504],
    [-73.5538636, 45.5254177],
    [-73.553778, 45.5253876],
    [-73.5536906, 45.5253601],
    [-73.5536018, 45.5253349],
    [-73.5535053, 45.5253097],
    [-73.5519414, 45.5248978],
    [-73.5514084, 45.524757],
    [-73.5512951, 45.5247271],
    [-73.5512139, 45.5247044],
    [-73.5511315, 45.5246804],
    [-73.5510634, 45.5246589],
    [-73.5509866, 45.5246297],
    [-73.5509036, 45.5245922],
    [-73.5508302, 45.5245591],
    [-73.5501304, 45.5242294],
    [-73.5490259, 45.523713],
    [-73.5472396, 45.5228759],
    [-73.547159, 45.5228399],
    [-73.5470765, 45.522806],
    [-73.5469922, 45.5227743],
    [-73.5469063, 45.5227449],
    [-73.5468188, 45.5227179],
    [-73.5467299, 45.5226931],
    [-73.5466398, 45.5226708],
    [-73.5465484, 45.5226509],
    [-73.5464827, 45.5226383],
    [-73.5464221, 45.5226275],
    [-73.5448976, 45.5223521],
    [-73.5412752, 45.5216856],
    [-73.5380536, 45.5211315],
    [-73.5367482, 45.5208977],
    [-73.5363701, 45.5208306],
    [-73.536204, 45.5208008],
    [-73.5360601, 45.5207768],
    [-73.5359416, 45.5207595],
    [-73.5358316, 45.5207451],
    [-73.535742, 45.5207342],
    [-73.5356632, 45.5207259],
    [-73.5355832, 45.5207177],
    [-73.5354887, 45.5207107],
    [-73.5353783, 45.5207027],
    [-73.5352561, 45.5206962],
    [-73.5351242, 45.5206906],
    [-73.5349977, 45.5206877],
    [-73.5348828, 45.5206866],
    [-73.5347173, 45.5206902],
    [-73.5346159, 45.5206947],
    [-73.53452, 45.5207001],
    [-73.5344427, 45.5207047],
    [-73.5343301, 45.5207129],
    [-73.5341904, 45.5207244],
    [-73.5339734, 45.5207429],
    [-73.5332929, 45.5208004],
    [-73.5278721, 45.5212586],
    [-73.5256261, 45.5214509],
    [-73.5252966, 45.521478],
    [-73.5246194, 45.5215345],
    [-73.5234046, 45.5216369],
    [-73.5222535, 45.5217349],
    [-73.5209296, 45.5218441],
    [-73.5202147, 45.5219061],
    [-73.5196895, 45.521948],
  ],
  [
    [-71.290437, 46.7498382],
    [-71.2861158, 46.7426555],
    [-71.2855124, 46.7416237],
  ],
  [
    [-73.1866324, 44.4885599],
    [-73.1866197, 44.4886181],
    [-73.1866061, 44.4887047],
    [-73.1865665, 44.4891399],
    [-73.1865109, 44.489675],
  ],
  [
    [-71.2934129, 46.7497115],
    [-71.2933092, 46.7497407],
    [-71.293152, 46.749785],
    [-71.2930488, 46.749814],
    [-71.2930272, 46.749778],
    [-71.2874702, 46.7404898],
    [-71.2875604, 46.7404628],
    [-71.2877104, 46.7404178],
    [-71.2878047, 46.7403895],
    [-71.2933942, 46.7496804],
    [-71.2934129, 46.7497115],
  ],
  [
    [-71.2846281, 46.7370916],
    [-71.2849231, 46.7368344],
    [-71.2826839, 46.734452],
    [-71.2823918, 46.7347244],
    [-71.2846281, 46.7370916],
  ],
  [
    [-73.5279899, 45.5130064],
    [-73.5279903, 45.5129649],
    [-73.5279906, 45.5129194],
    [-73.5306175, 45.5129187],
    [-73.5306175, 45.5129714],
    [-73.5306157, 45.5130075],
    [-73.5279899, 45.5130064],
  ],
]
