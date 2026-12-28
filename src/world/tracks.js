import { V } from '../engine/math.js'
import { unitsPerMetre } from '../geo.js'
import { world } from '../config.js'

function displayRoads(groups, scale, land, total) {
  // Compare in ground metres, independent of camera and vertical exaggeration.
  const unit = land ? unitsPerMetre(scale, groups[0][0].lat) : scale
  const grid = new Map(),
    roads = [],
    step = Math.max(4, total / 180000),
    cell = step * 3
  const draped = land && !land.local
  const sample = (a, b, t) => {
    const p = a.clone().lerp(b, t)
    if (a.meters != null && b.meters != null) p.meters = a.meters + (b.meters - a.meters) * t
    if (draped) p.y = land.height(p.x, p.z) + world.clearance
    return p
  }
  function find(x, z, dx, dz, len, at) {
    let ix = Math.floor(x / cell),
      iz = Math.floor(z / cell),
      hit = null,
      best = 4.5 ** 2
    for (let i = ix - 1; i <= ix + 1; i++)
      for (let j = iz - 1; j <= iz + 1; j++) {
        let bucket = grid.get(i + ',' + j)
        if (!bucket) continue
        for (let s of bucket) {
          let dot = (dx * s.dx + dz * s.dz) / (len * s.len)
          if (Math.abs(dot) < 0.88 || (dot > 0 && at - s.at < Math.max(10, step * 2))) continue
          let t = ((x - s.x) * s.dx + (z - s.z) * s.dz) / (s.len * s.len)
          if (t < -0.0001 || t > 1.0001) continue
          let d = (s.x + t * s.dx - x) ** 2 + (s.z + t * s.dz - z) ** 2
          if (d < best) {
            hit = s
            best = d
          }
        }
      }
    return hit
  }
  function snap(p, s) {
    let t = ((p.x / unit - s.x) * s.dx + (p.z / unit - s.z) * s.dz) / (s.len * s.len)
    return sample(s.a, s.b, Math.max(0, Math.min(1, t)))
  }
  for (let group of groups) {
    matchReturn(group, unit, sample)
    let line = null,
      join = null
    for (let i = 1; i < group.length; i++) {
      const A = group[i - 1],
        B = group[i],
        a = A.v,
        b = B.v
      if (B.shared) {
        line = null
        join = B.display
        continue
      }
      const length = Math.hypot(b.x - a.x, b.z - a.z) / unit
      if (length < 0.00001) continue
      const count = Math.ceil(length / step),
        dx = (b.x - a.x) / unit / count,
        dz = (b.z - a.z) / unit / count,
        len = length / count
      let prev = a
      for (let k = 1; k <= count; k++) {
        let next = k === count ? b : sample(a, b, k / count)
        let x = prev.x / unit,
          z = prev.z / unit,
          mx = x + dx / 2,
          mz = z + dz / 2,
          at = A.d + ((B.d - A.d) * (k - 0.5)) / count
        let hit = find(mx, mz, dx, dz, len, at)
        if (hit) {
          if (line && line.at(-1).distanceTo(prev) > 0.00001) line.push(prev)
          if (line && line.length > 1) {
            let end = snap(prev, hit)
            if (end.distanceTo(prev) < unit * 5) line[line.length - 1] = end
          }
          join = snap(next, hit)
          line = null
          if (k === count) B.display = join
        } else {
          if (!line) {
            line = [join || prev]
            roads.push(line)
            join = null
          }
          let key = Math.floor(mx / cell) + ',' + Math.floor(mz / cell)
          if (!grid.has(key)) grid.set(key, [])
          grid.get(key).push({ x, z, dx, dz, len, at, a: prev, b: next })
          if (k === count || (draped && line.at(-1).distanceTo(next) > 0.035)) line.push(next)
        }
        prev = next
      }
    }
  }
  return roads.filter(r => r.length > 1)
}

// Match long runs in reverse order, with ground distances independent of view scale.
function matchReturn(group, unit, sample) {
  const index = new Map(),
    bins = 32,
    reach = 14
  let run = [],
    previous = null
  function commit() {
    if (run.length) {
      let first = run[0],
        last = run.at(-1),
        span = last.d - first.d,
        reverse = first.s - last.s
      if (span >= 80 && reverse > span * 0.68 && reverse < span * 1.32) {
        let begin = first.i
        if (first.d - first.s < 135) {
          // Find the tip of the U-turn, retaining the full outbound length.
          let x = first.p.v.x + first.pt.x,
            z = first.p.v.z + first.pt.z,
            best = -1
          for (let j = first.i; j >= first.j; j--) {
            let v = group[j].v,
              score = (2 * v.x - x) ** 2 + (2 * v.z - z) ** 2
            if (score > best) {
              best = score
              begin = j
            }
          }
        }
        for (let i = begin + 1; i <= last.i; i++) group[i].shared = true
        for (let hit of run) if (hit.i > begin) hit.p.display = hit.pt
        for (let i = begin + 1; i <= last.i; i++)
          if (!group[i].display) group[i].display = group[i - 1].display || group[i - 1].v
      }
    }
    run = []
    previous = null
  }
  for (let i = 1; i < group.length; i++) {
    let p = group[i],
      a = group[i - 1],
      x = p.v.x / unit,
      z = p.v.z / unit,
      ix = Math.floor(x / bins),
      iz = Math.floor(z / bins)
    let best = null,
      score = Infinity
    for (let u = ix - 1; u <= ix + 1; u++)
      for (let v = iz - 1; v <= iz + 1; v++) {
        let list = index.get(u + ',' + v)
        if (!list) continue
        for (let seg of list) {
          if (p.d - seg.a.d < 24 || seg.b.shared) continue
          let t = Math.max(0, Math.min(1, ((x - seg.x) * seg.dx + (z - seg.z) * seg.dz) / seg.len2))
          let s = seg.a.d + t * (seg.b.d - seg.a.d)
          if (p.d - s < 24) continue
          let dist = (x - seg.x - t * seg.dx) ** 2 + (z - seg.z - t * seg.dz) ** 2
          if (dist > reach * reach) continue
          let err = previous ? Math.abs(p.d - previous.d - (previous.s - s)) : 0
          if (previous && err > 25 + 0.5 * (p.d - previous.d)) continue
          let cost = dist + 0.06 * err * err
          if (cost < score) {
            score = cost
            best = { i, j: seg.j, p, d: p.d, s, pt: sample(seg.a.v, seg.b.v, t) }
          }
        }
      }
    if (best) {
      run.push(best)
      previous = best
    } else if (previous && p.d - previous.d > 32) commit()
    const dx = x - a.v.x / unit,
      dz = z - a.v.z / unit,
      len2 = dx * dx + dz * dz
    if (len2 < 1e-7) continue
    let seg = { a, b: p, x: x - dx, z: z - dz, dx, dz, len2, j: i - 1 },
      steps = Math.ceil(Math.sqrt(len2) / bins),
      key = null
    for (let n = 0; n <= steps; n++) {
      let k = Math.floor((x - (dx * n) / steps) / bins) + ',' + Math.floor((z - (dz * n) / steps) / bins)
      if (k === key) continue
      key = k
      if (!index.has(k)) index.set(k, [])
      index.get(k).push(seg)
    }
  }
  commit()
}

function modelRoad(line, draped) {
  if (line.length < 2) return line
  const length = [0]
  for (let j = 1; j < line.length; j++) {
    let a = line[j - 1],
      b = line[j]
    length.push(length[j - 1] + Math.hypot(b.x - a.x, b.z - a.z))
  }
  let end = length.at(-1)
  if (end < 0.004) return line
  let count = Math.min(80000, Math.max(4, Math.ceil(end / 0.005))),
    samples = [],
    j = 1
  for (let i = 0; i <= count; i++) {
    let d = (end * i) / count
    while (j < line.length - 1 && length[j] < d) j++
    let a = line[j - 1],
      b = line[j],
      t = (d - length[j - 1]) / (length[j] - length[j - 1] || 1)
    samples.push(a.clone().lerp(b, t))
  }
  // Symmetric filters with a wider vertical kernel to soften exaggerated grades.
  return samples.map((p, i) => {
    if (!i || i === count) return i ? line.at(-1) : line[0]
    let sum = new V(),
      wy = 0,
      wx = 0
    for (let k = -10; k <= 10; k++) {
      let q = samples[Math.max(0, Math.min(count, i + k))]
      let a = Math.exp((-k * k) / 10),
        b = Math.exp((-k * k) / 32)
      sum.x += q.x * a
      sum.z += q.z * a
      sum.y += q.y * b
      wx += a
      wy += b
    }
    sum.x /= wx
    sum.z /= wx
    sum.y /= wy
    if (draped) sum.y = Math.max(sum.y, p.y - 0.085)
    return sum
  })
}
export { displayRoads, modelRoad }
