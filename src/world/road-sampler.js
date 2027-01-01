import { roadRuns, runSize, distanceSquared, roadSearchLimit } from './road-runs.js'
import { roadEnvelope, roadReach } from './bends.js'
// Indexe les segments puis échantillonne distance et hauteur pour la découpe.
export function buildRoadSampler({
  network,
  mapWidth,
  mapDepth,
  columns,
  rows,
  halfWidth,
  edge,
  cellWidth,
  cellDepth,
  symbolScale,
  cellDiagonal,
  margin,
  radius,
  cells,
  bins,
  bucketSize,
  bucketKey,
  turns,
}) {
  // Bin the final smoothed widths separately from the junction search.
  const fine = [new Map(), new Map()]
  for (let lev = 0; lev < 2; lev++) {
    let map = fine[lev]
    for (let bucket of bins[lev].values())
      for (let seg of bucket) {
        if (seg.ready) continue
        seg.ready = true
        let { a, b } = seg,
          pad = Math.max(radius + cellDiagonal, 1.86 * halfWidth) * Math.max(roadEnvelope(a), roadEnvelope(b))
        if (!lev && (a.flare || b.flare)) {
          const padding = radius * Math.max(roadEnvelope(a), roadEnvelope(b)) + cellDiagonal
          for (
            let j = Math.max(0, Math.floor((Math.min(a.z, b.z) - padding + mapDepth / 2) / cellDepth));
            j < rows - 1 && j <= (Math.max(a.z, b.z) + padding + mapDepth / 2) / cellDepth;
            j++
          )
            for (
              let i = Math.max(0, Math.floor((Math.min(a.x, b.x) - padding + mapWidth / 2) / cellWidth));
              i < columns - 1 && i <= (Math.max(a.x, b.x) + padding + mapWidth / 2) / cellWidth;
              i++
            )
              cells.add(i + j * columns)
        }
        seg.x0 = Math.min(a.x, b.x) - pad
        seg.x1 = Math.max(a.x, b.x) + pad
        seg.z0 = Math.min(a.z, b.z) - pad
        seg.z1 = Math.max(a.z, b.z) + pad
        for (let j = Math.floor(seg.z0 / bucketSize); j <= Math.floor(seg.z1 / bucketSize); j++)
          for (let i = Math.floor(seg.x0 / bucketSize); i <= Math.floor(seg.x1 / bucketSize); i++) {
            let key = bucketKey(i, j)
            if (!map.has(key)) map.set(key, [])
            map.get(key).push(seg)
          }
      }
  }
  // Fit the exposed asphalt edge in an apex-local frame. Probe the original
  // distance field only during generation, before enabling any corrections.
  const arcBins = new Map(),
    arcs = []
  const nominal = halfWidth * symbolScale
  // fitOuterArc probes query() during construction, including dense buckets.
  const influence2 = Math.max((1.85 * halfWidth) ** 2, radius * radius * 1.6)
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
        if (query(p.x + nominal * hi * dx, p.z + nominal * hi * dz, 0).r >= halfWidth) break
        lo = hi
      }
      if (lo === hi || hi < 0.32) return
      for (let k = 0; k < 8; k++) {
        const m = (lo + hi) / 2
        if (query(p.x + nominal * m * dx, p.z + nominal * m * dz, 0).r < halfWidth) lo = m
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
  network.outerArcCount = arcs.length
  for (const arc of arcs) {
    const { x, z } = arc.p,
      pad = nominal * 3
    for (let j = Math.floor((z - pad) / bucketSize); j <= Math.floor((z + pad) / bucketSize); j++)
      for (let i = Math.floor((x - pad) / bucketSize); i <= Math.floor((x + pad) / bucketSize); i++) {
        const key = bucketKey(i, j)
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
      alongRoad = 0

    const segments = fine[level].get(bucketKey(Math.floor(x / bucketSize), Math.floor(z / bucketSize))) || []
    const runs = roadRuns(segments)
    // Keep every possible shoulder contributor and second branch, even
    // when the closest segment alone would allow a tighter bound.
    const limit = runs ? roadSearchLimit(runs, x, z, influence2) : Infinity
    for (let j = 0; j < segments.length; j++) {
      if (runs && j % runSize === 0) {
        const run = runs[j / runSize]
        if (distanceSquared(run, x, z) > limit * run.width2) {
          j += runSize - 1
          continue
        }
      }
      const s = segments[j]
      if (x < s.x0 || x > s.x1 || z < s.z0 || z > s.z1) continue
      let u = x - s.a.x,
        v = z - s.a.z,
        t = Math.max(0, Math.min(1, (u * s.vx + v * s.vz) / (s.l * s.l)))
      let r = (u - t * s.vx) ** 2 + (v - t * s.vz) ** 2
      let localWidth = roadReach(s.a, s.b, t, u - t * s.vx, v - t * s.vz)

      // Blend neighbouring centreline samples on the flanks. Distance weights
      // vanish smoothly so switching the nearest segment cannot crease a bank.
      if (!level) {
        let scale = halfWidth * localWidth,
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

        end = Infinity
        if (!level) {
          for (let p of [s.start, s.finish])
            if (p && Math.hypot(x - p.x, z - p.z) < edge + cellDiagonal * 2) {
              end = Math.min(end, (p.x - x) * p.dx + (p.z - z) * p.dz)
            }
        } else {
          let along = (u * s.vx + v * s.vz) / s.l
          // Overlap the approach slightly to cover sub-cell differences between the two clipping planes.
          end =
            Math.min(s.a.s + along, s.length - s.a.s - along) + Math.min(s.length * 0.09, network.unit * 3.6)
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
      let f = Math.max(0, 1 - (Math.sqrt(second) - distance) / (0.42 * halfWidth))
      y += (secondY - y) * 0.5 * f * f
      let inside = Math.max(
        0,
        Math.min(1, 1 - (sx * tx + sz * tz) / (Math.hypot(sx, sz) * Math.hypot(tx, tz) || 1)),
      )
      distance = Math.max(0, distance - 0.1 * halfWidth * f * f * inside)
    }

    if (!level && nearest && arcBins.size && distance > 0.22 * halfWidth && distance < radius) {
      const bucket = arcBins.get(bucketKey(Math.floor(x / bucketSize), Math.floor(z / bucketSize)))
      if (bucket)
        for (const arc of bucket) {
          const dx = x - arc.p.x,
            dz = z - arc.p.z,
            len = Math.hypot(dx, dz)
          if (!len || len > nominal * 2.85) continue
          const cosine = (dx * arc.ux + dz * arc.uz) / len
          if (cosine <= arc.fade) continue
          const goal = halfWidth + (Math.hypot(x - arc.cx, z - arc.cz) - arc.radius) / symbolScale
          const delta = goal - distance
          const blend =
            smoothArc((cosine - arc.fade) / (arc.core - arc.fade)) *
            smoothArc((distance / halfWidth - 0.22) / 0.48) *
            smoothArc((radius - distance) / margin) *
            smoothArc((0.72 - Math.abs(delta) / halfWidth) / 0.31)
          if (blend <= 0) continue
          distance += delta * blend
          chosenWidth = Math.min(chosenWidth, 0.46 * symbolScale)
          break
        }
    }
    if (weight > 0 && nearest && !nearest.start && !nearest.finish) {
      let t = Math.min(1, distance / halfWidth)
      y += (total / weight - y) * t * t * (3 - 2 * t)
    }
    return {
      nearest,
      chosenWidth,
      progress,

      alongRoad,
      r: Math.min(distance, radius + cellDiagonal),
      y,
      end: Math.min(end, edge + cellDiagonal),
    }
  }
  return query
}
