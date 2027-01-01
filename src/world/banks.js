// Ajuste les berges et les tabliers au réseau routier et au masque de couverture.
import { incidentReporter } from '../diagnostics.js'
import { network as limits } from '../config.js'
import { createCanvas } from '../engine/context.js'
import { requestData } from '../services.js'
import { TileReader } from '../../lib/vector-tile.js'
import { BinaryReader } from '../../lib/vector-tile.js'
function fitWater(nx, nz, cover, heights) {
  const stride = nx + 1,
    N = heights.length,
    links = new Uint8Array(N),
    wet = [],
    neighbors = []
  for (let cell = 0; cell < cover.length; cell++) {
    if (cover[cell] !== 1) continue
    const a = cell + Math.floor(cell / nx)
    links[a] |= 10
    links[a + 1] |= 9
    links[a + stride] |= 6
    links[a + stride + 1] |= 5
  }
  if (!links.some(Boolean)) return
  const raw = Float64Array.from(heights),
    base = raw.slice(),
    lower = raw.slice(),
    upper = raw.slice()
  for (let i = 0; i < N; i++) {
    const flags = links[i]
    if (!flags) continue
    const list = []
    if (flags & 1) list.push(i - 1)
    if (flags & 2) list.push(i + 1)
    if (flags & 4) list.push(i - stride)
    if (flags & 8) list.push(i + stride)
    wet.push(i)
    neighbors.push(list)
    let values = [raw[i], ...list.map(k => raw[k])].sort((a, b) => a - b)
    let local = values[Math.floor((values.length - 1) * 0.35)]
    lower[i] = Math.max(values[0], raw[i] - Math.min(5, 0.8 + 0.65 * (values.at(-1) - values[0])))
    upper[i] = Math.min(values.at(-1), raw[i] + 0.35)
    base[i] = Math.max(lower[i], Math.min(upper[i], local))
  }
  // Preserve the level of broad, flat water bodies without extending it up tributaries.
  let current = base.slice(),
    next = base.slice()
  for (let pass = 0; pass < 10; pass++) {
    for (let k = 0; k < wet.length; k++) {
      const i = wet[k],
        list = neighbors[k]
      let sum = 0
      for (let j of list) sum += current[j]
      const h = (sum + 0.7 * base[i]) / (list.length + 0.7)
      next[i] = Math.max(lower[i], Math.min(upper[i], h))
    }
    const tmp = current
    current = next
    next = tmp
  }
  for (let i of wet) heights[i] = current[i]
}

// Refine the water footprint near mapped bridge abutments. The road's
// geographic endpoints, length and curvature remain unchanged.
// Metres in route space. Inspect the entire centreline, including ground edges
// missed by the router. Keep shared endpoint objects for pavement joins.
// Match the two clipping tests used by the shoreline mesh.
function filterVisibleDecks(net, w, d, cols, rows, coverage, base, level, gap) {
  const unit = net.unit,
    cell = gap / unit
  function wet(x, z) {
    let u = ((x * unit) / w + 0.5) * (cols - 1),
      v = ((z * unit) / d + 0.5) * (rows - 1)
    if (u < 0 || v < 0 || u >= cols - 1 || v >= rows - 1) return false
    let i = Math.floor(u),
      j = Math.floor(v),
      k = j * cols + i
    u -= i
    v -= j
    const at = a =>
      (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + cols] * (1 - u) + a[k + cols + 1] * u) * v
    return at(coverage) > 0.345 && Math.abs(at(base) - at(level)) < 1.03 * gap
  }
  const out = []
  for (let road of net.roads) {
    if (road.structure !== 'bridge') {
      out.push(road)
      continue
    }
    let line = road.line,
      stations = [0],
      run = 0,
      best = 0,
      centre = 0,
      lo = Infinity,
      hi = 0
    let width = 28 * Math.max(0.34, Math.min(1, Math.max(w, d) / unit / 5700))
    for (let i = 1; i < line.length; i++) {
      let a = line[i - 1],
        b = line[i],
        dx = b.x - a.x,
        dz = b.z - a.z,
        len = Math.hypot(dx, dz),
        n = Math.ceil(len / 2)
      stations.push(stations.at(-1) + len)
      for (let j = 0; j < n; j++) {
        let t = (j + 0.5) / n,
          x = a.x + t * dx,
          z = a.z + t * dz,
          s = stations[i - 1] + (len * (j + 1)) / n
        let offset = (width * 1.12 + 3) / len
        if (wet(x, z) && wet(x + dz * offset, z - dx * offset) && wet(x - dz * offset, z + dx * offset)) {
          run += len / n
          if (run > best) {
            best = run
            centre = s - run / 2
          }
          if (run >= Math.max(6, Math.min(18, cell * 0.6))) {
            lo = Math.min(lo, s - run)
            hi = s
          }
        } else run = 0
      }
    }
    let length = stations.at(-1)
    if (!hi || best < Math.max(7, Math.min(22, width * 0.5))) {
      road.protectedSpan = true
      road.structure = 'ground'
      delete road.model
      out.push(road)
      continue
    }
    // Leave enough bearing on each bank. Preserve the original GPX centreline.
    let pad = Math.max(9, width * 0.62, Math.min(180, best * 0.24)),
      start = Math.max(0, lo - pad),
      end = Math.min(length, hi + pad)
    if (start < width * 1.5) start = 0
    if (length - end < width * 1.5) end = length
    let first = line[0],
      from = 0
    function section(to, bridge) {
      if (to <= from) return
      let arr = [first]
      for (let i = 1; i < line.length; i++) {
        if (stations[i] <= from) continue
        if (stations[i] < to) {
          arr.push(line[i])
          continue
        }
        let a = line[i - 1],
          b = line[i],
          t = (to - stations[i - 1]) / (stations[i] - stations[i - 1])
        first = stations[i] === to ? b : { x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) }
        arr.push(first)
        break
      }
      out.push({
        ...road,
        line: arr,
        structure: bridge ? 'bridge' : 'ground',
        apronStart: 0,
        apronEnd: 0,
        channel: { length: best, centre: centre - start },
      })
      from = to
    }
    section(start, false)
    section(end, true)
    section(length, false)
  }
  net.roads = out
}

function inspectCrossings(net, probe) {
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
  const roads = [],
    audit = (net.bridgeAudit = { mapped: 0, inferred: 0, unknownMetres: 0, review: 0, pending: [] })
  for (const road of net.roads) {
    if (road.structure === 'bridge') audit.mapped++
    if (road.structure === 'tunnel' || ['ferry', 'rail_ferry', 'ford'].includes(road.kind)) {
      roads.push(road)
      continue
    }
    const line = road.line,
      stations = [0],
      runs = []
    let open = null
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1],
        b = line[i],
        len = distance(a, b),
        steps = Math.ceil(len / 3)
      for (let j = 0; j < steps; j++) {
        const t = (j + 0.5) / steps,
          x = a.x + (b.x - a.x) * t,
          z = a.z + (b.z - a.z) * t
        const dx = (b.x - a.x) / len,
          dz = (b.z - a.z) / len
        const flags = probe(x, z, dx, dz),
          m = stations[i - 1] + (len * j) / steps
        if (flags === null) audit.unknownMetres += len / steps
        if (!flags) {
          open = null
          continue
        }
        if (!open) {
          open = { x, z, start: m, tag: 0, water: 0 }
          runs.push(open)
        }
        open.end = m + len / steps
        open.lastX = x
        open.lastZ = z
        if (flags & 1) open.water += len / steps
        if (flags & 2) open.tag += len / steps
      }
      stations.push(stations[i - 1] + len)
    }
    const total = stations.at(-1)
    if (road.structure === 'bridge') {
      road.waterRuns = runs.filter(r => r.water > 0)
      roads.push(road)
      continue
    }
    const spans = []
    for (const r of runs) {
      if (r.tag < 4 && (r.water < 9 || r.start < 2 || r.end > total - 2)) {
        if (r.water >= 5) {
          audit.review++
          audit.pending.push({ x: r.x, z: r.z, lastX: r.lastX, lastZ: r.lastZ, length: r.water })
        }
        continue
      }
      let lo = Math.max(0, r.start - 5),
        hi = Math.min(total, r.end + 5)
      if (lo < 8) lo = 0
      if (total - hi < 8) hi = total
      if (spans.length && spans.at(-1).hi + 12 >= lo) spans.at(-1).hi = hi
      else spans.push({ lo, hi, source: r.tag >= 4 ? 'vector' : 'water' })
    }
    if (!spans.length) {
      roads.push(road)
      continue
    }
    let start = 0,
      first = line[0],
      k = 1
    function emit(end, span) {
      if (end <= start) return
      let pts = [first]
      while (k < line.length - 1 && stations[k] < end) {
        if (stations[k] > start) pts.push(line[k])
        k++
      }
      const a = line[k - 1],
        b = line[k],
        t = (end - stations[k - 1]) / (stations[k] - stations[k - 1] || 1)
      first =
        end === total ? line.at(-1) : t === 1 ? b : { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }
      pts.push(first)
      roads.push({
        ...road,
        line: pts,
        structure: span ? 'bridge' : road.structure,
        detectedBy: span?.source,
      })
      if (span) audit.inferred++
      start = end
    }
    for (let r of spans) {
      emit(r.lo)
      emit(r.hi, r)
    }
    emit(total)
  }
  net.roads = roads
  // Join only continuous links. Branches and direction changes remain intact.
  const ends = new Map()
  for (let r of roads)
    for (let p of [r.line[0], r.line.at(-1)]) {
      const key = p.x.toFixed(2) + ',' + p.z.toFixed(2)
      if (!ends.has(key)) ends.set(key, [])
      ends.get(key).push(r)
    }
  const removed = new Set()
  for (let r of roads) {
    if (removed.has(r) || r.structure !== 'bridge') continue
    for (let reverse of [false, true]) {
      if (reverse) r.line.reverse()
      while (true) {
        let p = r.line.at(-1),
          links = ends.get(p.x.toFixed(2) + ',' + p.z.toFixed(2))
        if (links.length !== 2) break
        let q = links.find(t => t !== r && !removed.has(t))
        if (!q || q.structure !== 'bridge' || q.both !== r.both) break
        let next = q.line[0] === p ? q.line : q.line.slice().reverse()
        if (distance(next[0], p) > 0.02) break
        let a = r.line.at(-2),
          b = next[1]
        if ((p.x - a.x) * (b.x - p.x) + (p.z - a.z) * (b.z - p.z) < 0.65 * distance(a, p) * distance(b, p))
          break
        if (q.detectedBy === 'water') r.detectedBy = 'water'
        r.line = r.line.concat(next.slice(1))
        removed.add(q)
      }
      if (reverse) r.line.reverse()
    }
  }
  net.roads = roads.filter(r => !removed.has(r))
  for (let r of net.roads)
    if (r.structure === 'bridge') {
      let pos = 0,
        wet = 0,
        longest = 0,
        centre = 0
      for (let j = 1; j < r.line.length; j++) {
        let a = r.line[j - 1],
          b = r.line[j],
          len = distance(a, b),
          steps = Math.ceil(len / 4)
        for (let k = 0; k < steps; k++) {
          let t = (k + 0.5) / steps
          pos += len / steps
          if (probe(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t, 0, 0) & 1) wet += len / steps
          else wet = 0
          if (wet > longest) {
            longest = wet
            centre = pos - wet / 2
          }
        }
      }
      r.channel = { length: longest, centre }
    }
}

// Les axes sont connus avant la construction des rives. Télécharger les octets
// dès le recalage, puis compléter la même file avec les abords des ponts.
export function prepareRoadTiles(net, template, cx, cy, s, signal) {
  if (!net?.roads.length || !template) return null
  const n = 16384,
    step = s / n,
    needed = new Map()
  const key = (x, y) => x + 65536 * y
  // Query the existing vector tiles for both bridge axes and water polygons.
  for (const road of net.roads) {
    for (let j = 1; j < road.line.length; j++) {
      let a = road.line[j - 1],
        b = road.line[j],
        count = Math.ceil(((Math.hypot(a.x - b.x, a.z - b.z) * net.unit) / step) * 3)
      for (let k = 0; k <= count; k++) {
        let t = k / (count || 1),
          i = Math.floor(cx * n + ((a.x + (b.x - a.x) * t) * net.unit) / step),
          j0 = Math.floor(cy * n + ((a.z + (b.z - a.z) * t) * net.unit) / step)
        if (!needed.has(key(i, j0))) needed.set(key(i, j0), { i, j: j0 })
      }
    }
  }

  const queue = []
  let active = 0
  function pump() {
    while (active < limits.tileWorkers && queue.length) {
      const { i, j, resolve } = queue.shift()
      active++
      const url = template.replace('{z}', 14).replace('{x}', i).replace('{y}', j)
      requestData(url, signal)
        .then(r => r.arrayBuffer())
        .then(
          data => resolve({ data }),
          error => resolve({ error }),
        )
        .finally(() => {
          active--
          pump()
        })
    }
  }
  function schedule(tile) {
    tile.result = new Promise(resolve => queue.push({ i: tile.i, j: tile.j, resolve }))
  }
  for (const tile of needed.values()) schedule(tile)
  pump()
  return function complete(extra) {
    for (const [id, tile] of extra) {
      if (!needed.has(id)) schedule(tile)
    }
    for (const [id, tile] of needed) extra.set(id, tile)
    pump()
  }
}

async function bridgeShorelines(
  net,
  template,
  cx,
  cy,
  s,
  w,
  d,
  cols,
  rows,
  field,
  level,
  grid,
  waterId,
  types,
  urban,
  signal,
  completeTiles,
  features,
  detail,
) {
  const logIncident = incidentReporter()
  if (!net) return
  if (!template) {
    inspectCrossings(net, () => null)
    return
  }
  const n = 16384,
    size = 512,
    step = s / n,
    needed = new Map(),
    zones = []
  const cell = Math.max(w / (cols - 1), d / (rows - 1))
  const key = (x, y) => x + 65536 * y
  for (let road of net.roads) {
    if (road.structure !== 'bridge') continue
    let a = road.line[0],
      b = road.line.at(-1),
      length = Math.hypot(a.x - b.x, a.z - b.z)
    if (length < 80) continue
    for (let p of [a, b]) {
      let x = p.x * net.unit,
        z = p.z * net.unit
      let extent = Math.min(0.45 * step, Math.max(8 * cell, Math.min(620 * net.unit, 16 * cell)))
      let u = cx * n + x / step,
        v = cy * n + z / step,
        r = extent / step
      let xmin = Math.max(0, Math.floor(((x - extent) / w) * (cols - 1) + (cols - 1) / 2))
      let xmax = Math.min(cols - 1, Math.ceil(((x + extent) / w) * (cols - 1) + (cols - 1) / 2))
      let ymin = Math.max(0, Math.floor(((z - extent) / d) * (rows - 1) + (rows - 1) / 2))
      let ymax = Math.min(rows - 1, Math.ceil(((z + extent) / d) * (rows - 1) + (rows - 1) / 2))
      let id = -1,
        best = Infinity
      for (let j = ymin; j <= ymax; j++)
        for (let i = xmin; i <= xmax; i++) {
          let k = j * cols + i
          if (waterId[k] < 0) continue
          let dist = ((i / (cols - 1) - 0.5) * w - x) ** 2 + ((j / (rows - 1) - 0.5) * d - z) ** 2
          if (dist < best) {
            best = dist
            id = waterId[k]
          }
        }
      if (id < 0 || best > extent * extent * 0.36 || needed.size >= 24) continue
      zones.push({ x, z, extent, xmin, xmax, ymin, ymax, id })
      for (let i = Math.floor(u - r); i <= Math.floor(u + r); i++)
        for (let j = Math.floor(v - r); j <= Math.floor(v + r); j++) needed.set(key(i, j), { i, j })
    }
  }
  completeTiles(needed)
  // Appliquer les données dans un ordre indépendant de la latence réseau.
  for (const tile of [...needed.values()].reverse()) {
    signal.throwIfAborted()
    const { i, j } = tile
    try {
      const { data, error } = await tile.result
      delete tile.result
      if (error) throw error
      let layers = new TileReader(new BinaryReader(new Uint8Array(data))).layers
      let { water: layer, transportation: transport } = layers
      try {
        urban.detailTile(layers, i, j, cx, cy, s, w, d)
      } catch (e) {
        logIncident('Décor urbain', e)
      }
      tile.axes = []
      if (transport)
        for (let k = 0; k < transport.length; k++) {
          let f = transport.feature(k),
            p = f.properties
          if (
            f.type !== 2 ||
            !['bridge', 'tunnel'].includes(p.brunnel) ||
            ['rail', 'transit', 'construction', 'aerialway'].includes(p.class)
          )
            continue
          for (let line of f.loadGeometry())
            for (let m = 1; m < line.length; m++) {
              let a = line[m - 1],
                b = line[m],
                scale = step / net.unit / f.extent
              let x = ((i - cx * n) * step) / net.unit + a.x * scale,
                z = ((j - cy * n) * step) / net.unit + a.y * scale
              let u = (b.x - a.x) * scale,
                v = (b.y - a.y) * scale,
                len = Math.hypot(u, v)
              if (len) tile.axes.push({ x, z, u, v, len, tunnel: p.brunnel === 'tunnel' })
            }
        }
      if (!layer) continue

      let c = createCanvas()
      c.width = c.height = size
      let ctx = c.getContext('2d')
      for (let k = 0; k < layer.length; k++) {
        let f = layer.feature(k)
        if (
          f.type !== 3 ||
          f.properties.class === 'swimming_pool' ||
          f.properties.subclass === 'swimming_pool' ||
          f.properties.brunnel === 'tunnel'
        )
          continue
        ctx.beginPath()
        const rings = f.loadGeometry()
        features?.addWater(rings, f.extent, (i - cx * n) * step, (j - cy * n) * step, step, 'detail')
        for (let ring of rings) {
          detail?.add(ring, f.extent, (i - cx * n) * step, (j - cy * n) * step, step, f)
          ring.forEach((p, k) =>
            ctx[k ? 'lineTo' : 'moveTo']((p.x * size) / f.extent, (p.y * size) / f.extent),
          )
          ctx.closePath()
        }
        ctx.fill('evenodd')
      }
      tile.mask = ctx.getImageData(0, 0, size, size).data
    } catch (error) {
      logIncident('OpenFreeMap', error)
    }
  }
  function sample(x, z) {
    let u = cx * n + x / step,
      v = cy * n + z / step,
      i = Math.floor(u),
      j = Math.floor(v)
    let mask = needed.get(key(i, j))?.mask
    if (!mask) return null
    return mask[4 * (Math.floor((v - j) * size) * size + Math.floor((u - i) * size)) + 3] / 255
  }
  function probe(x, z, dx, dz) {
    let X = x * net.unit,
      Z = z * net.unit,
      i = Math.floor(cx * n + X / step),
      j = Math.floor(cy * n + Z / step)
    let tile = needed.get(key(i, j))
    if (!tile?.axes) return null
    let best = 6,
      tag = 0
    if (dx || dz)
      for (let e of tile.axes) {
        if (Math.abs(dx * e.u + dz * e.v) < 0.88 * e.len) continue
        let u = x - e.x,
          v = z - e.z,
          t = (u * e.u + v * e.v) / (e.len * e.len)
        if (t < 0 || t > 1) continue
        let d = Math.hypot(u - t * e.u, v - t * e.v)
        if (d < best) {
          best = d
          tag = e.tunnel ? -1 : 2
        }
      }
    if (tag < 0) return 0
    if (sample(X, Z) > 0.5) {
      let offset = 5 * net.unit
      if (sample(X - dz * offset, Z + dx * offset) > 0.5 && sample(X + dz * offset, Z - dx * offset) > 0.5)
        tag |= 1
    }
    return tag
  }
  inspectCrossings(net, probe)

  let weights = new Float32Array(field.length),
    updated = 0
  for (let zone of zones) {
    let { x, z, extent, xmin, xmax, ymin, ymax, id } = zone
    let found = false
    for (let j = -3; j <= 3; j++)
      for (let i = -3; i <= 3; i++) if (sample(x + i * cell * 0.5, z + j * cell * 0.5) > 0.5) found = true
    if (!found) continue
    for (let j = ymin; j <= ymax; j++)
      for (let i = xmin; i <= xmax; i++) {
        let k = j * cols + i,
          u = (i / (cols - 1) - 0.5) * w,
          v = (j / (rows - 1) - 0.5) * d
        let t = Math.min(1, (1 - Math.hypot(u - x, v - z) / extent) * 2.5)
        if (t <= 0) continue
        let alpha = t * t * (3 - 2 * t)
        if (alpha <= weights[k]) continue
        let count = 0,
          sum = 0
        for (let a = -2; a <= 2; a++)
          for (let b = -2; b <= 2; b++) {
            let wet = sample(u + a * cell * 0.2, v + b * cell * 0.2)
            if (wet != null) {
              count++
              sum += wet
            }
          }
        if (count < 15) continue
        let f = (alpha - weights[k]) / (1 - weights[k])
        field[k] += (sum / count - field[k]) * f
        level[k] = field[k] * grid[k]
        weights[k] = alpha
        if (field[k] > 0.01 && waterId[k] < 0) waterId[k] = id
        updated++
      }
  }
  // Where a mapped approach still crosses open water, continue only the
  // visual deck along the existing centreline. Never cross a junction.
  for (let road of net.roads.filter(r => r.structure === 'bridge')) {
    let length = 0
    for (let i = 1; i < road.line.length; i++)
      length += Math.hypot(road.line[i].x - road.line[i - 1].x, road.line[i].z - road.line[i - 1].z)
    if (length < 80) continue
    for (let end of [0, 1]) {
      let anchor = road.line.at(end ? -1 : 0)
      let links = net.roads.filter(r => r !== road && (r.line[0] === anchor || r.line.at(-1) === anchor))
      if (links.length !== 1) continue
      let next = links[0]
      if (
        next.structure !== 'ground' ||
        next.unverified ||
        next.kind !== road.kind ||
        next.both !== road.both
      )
        continue
      let flip = next.line[0] !== anchor,
        line = flip ? next.line.slice().reverse() : next.line
      let max = Math.min(400, 0.32 * length),
        dist = 0,
        wet = 0,
        dry = 0,
        ready = false
      for (let i = 1; i < line.length && !ready; i++) {
        let a = line[i - 1],
          b = line[i],
          dx = b.x - a.x,
          dz = b.z - a.z,
          L = Math.hypot(dx, dz),
          steps = Math.ceil(L / 5)
        for (let k = 1; k <= steps; k++) {
          let t = k / steps,
            x = a.x + t * dx,
            z = a.z + t * dz
          dist += L / steps
          if (dist > max) {
            ready = true
            break
          }
          let value = sample(x * net.unit, z * net.unit)
          if (value == null) {
            ready = true
            break
          }
          if (value > 0.5) {
            wet = dist
            dry = 0
          } else dry += L / steps
          if (dry > 18 && wet === 0) {
            ready = true
            break
          }
          if (wet < 35 || dry < 16) continue
          let joint = { x, z },
            rest = [joint, ...line.slice(i)]
          if (Math.hypot(b.x - x, b.z - z) < 0.05) rest.splice(1, 1)
          if (rest.length < 2) {
            ready = true
            break
          }
          let extension = [...line.slice(1, i), joint]
          next.line = flip ? rest.reverse() : rest
          if (end) {
            road.line.push(...extension)
            road.apronEnd = dist
          } else {
            road.line.unshift(...extension.reverse())
            road.apronStart = dist
          }
          ready = true
          break
        }
      }
    }
  }

  // The bank extension can absorb a wet approach. Check both ends and the
  // midpoint against a single deck before removing a pending review.
  const audit = net.bridgeAudit
  audit.pending = audit.pending.filter(
    p =>
      !net.roads.some(r => {
        if (r.structure !== 'bridge') return false
        return [0, 0.5, 1].every(t => {
          let x = p.x + t * (p.lastX - p.x),
            z = p.z + t * (p.lastZ - p.z)
          return r.line.some((b, j) => {
            if (!j) return false
            let a = r.line[j - 1],
              dx = b.x - a.x,
              dz = b.z - a.z
            let u = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)))
            return Math.hypot(x - a.x - u * dx, z - a.z - u * dz) < 8
          })
        })
      }),
  )
  audit.review = audit.pending.length

  net.adjustedBanks = updated
  return weights
}

export { fitWater, filterVisibleDecks, inspectCrossings, bridgeShorelines }
