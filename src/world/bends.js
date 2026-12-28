import { roads as roadConfig } from '../config.js'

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
        cap[i] = Math.min(cap[i], radius - Math.min(5 * unit, roadConfig.bendMargin * radius))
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
            const limit = roadConfig.shoulderRatio * gap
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

export { visualSpline, fitRoadBends, roadEnvelope, roadReach }
