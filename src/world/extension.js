import { network, world } from '../config.js'
import { T } from '../engine/math.js'
import { createCanvas } from '../engine/context.js'
import { incidentReporter } from '../diagnostics.js'
import { missingTiles } from './footprint.js'
import { elevationPixels } from './terrain-tiles.js'

// Garder chaque sommet de la couture HD, puis espacer les échantillons hors du cadre.
function axis(length, cells) {
  const pad = Math.ceil((world.span * 0.6) / 0.07) + 2
  return Array.from({ length: 2 * pad + cells + 1 }, (_, k) => {
    const i = k - pad
    if (i < 0) return -length / 2 + i * 0.07
    if (i > cells) return length / 2 + (i - cells) * 0.07
    return (i / cells - 0.5) * length
  })
}

export async function extendTerrain(land, loops, signal, progress) {
  const { sideMesh, metre } = land.extensionSource
  const tiles = new Map(land.extensionSource.tiles)
  const { cx, cy, unit, tilesPerAxis: n, zoom } = land.frame
  const todo = [...missingTiles(loops, land.frame, tiles)]
  const total = todo.length,
    log = incidentReporter()
  let complete = 0,
    failed = 0
  progress(0, total)
  await Promise.all(
    Array.from({ length: Math.min(total, network.terrainWorkers) }, async () => {
      while (todo.length) {
        signal.throwIfAborted()
        const [key, [x, y]] = todo.shift()
        try {
          tiles.set(key, await elevationPixels(zoom + '/' + x + '/' + y, signal))
        } catch (error) {
          signal.throwIfAborted()
          failed++
          log('Relief périphérique', error)
        }
        progress(++complete, total)
      }
    }),
  )
  signal.throwIfAborted()
  if (total && failed === total) return
  const w = land.w / 2,
    d = land.d / 2
  const xs = axis(land.w, 2 * land.nx),
    zs = axis(land.d, 2 * land.nz)
  const cols = xs.length,
    rows = zs.length
  const heights = new Float32Array(cols * rows).fill(NaN)
  const ids = new Int32Array(cols * rows).fill(-1)
  const positions = [],
    indices = []
  // Rasteriser uniquement l'emprise bleue. La grille centrale reste inchangée.
  const canvas = createCanvas()
  const scale = 32,
    size = (canvas.width = canvas.height = Math.ceil(world.span * 2.4 * scale))
  const ctx = canvas.getContext('2d')
  ctx.translate(size / 2, size / 2)
  ctx.scale(scale, scale)
  ctx.lineWidth = 0.1
  for (const loop of loops) {
    ctx.beginPath()
    for (const p of loop) ctx.lineTo(p.x, p.z)
    ctx.fill()
    ctx.stroke()
  }
  const mask = ctx.getImageData(0, 0, size, size).data
  function sample(x, z) {
    const dx = Math.max(0, Math.abs(x) - w),
      dz = Math.max(0, Math.abs(z) - d)
    const dist = Math.hypot(dx, dz)
    let edge
    if (dist < 0.35) {
      const u = T.MathUtils.clamp(x, -w + 1e-7, w - 1e-7),
        v = T.MathUtils.clamp(z, -d + 1e-7, d - 1e-7)
      edge = land.hd.userData.sample(u, v)
      if (dist < 1e-7) return edge
    }
    const px = (cx * n + x / unit) * 256 - 0.5,
      py = (cy * n + z / unit) * 256 - 0.5
    let sum = 0,
      weight = 0
    for (let a = Math.floor(px); a <= Math.floor(px) + 1; a++)
      for (let b = Math.floor(py); b <= Math.floor(py) + 1; b++) {
        const data = tiles.get(Math.floor(a / 256) + ',' + Math.floor(b / 256))
        if (!data) continue
        const i = 4 * ((a & 255) + 256 * (b & 255)),
          f = (1 - Math.abs(a - px)) * (1 - Math.abs(b - py))
        sum += f * (data[i] * 256 + data[i + 1] + data[i + 2] / 256 - 32768)
        weight += f
      }
    if (!weight) return NaN
    const y = (sum / weight - land.min) * metre * land.factor
    return edge == null ? y : T.MathUtils.lerp(edge, y, T.MathUtils.smoothstep(dist, 0, 0.35))
  }
  for (let j = 0; j < rows; j++) {
    const z = zs[j],
      row = size * Math.floor(z * scale + size / 2)
    for (let i = 0; i < cols; i++) {
      const x = xs[i],
        k = j * cols + i
      if (Math.abs(x) < w - 1e-7 && Math.abs(z) < d - 1e-7) continue
      if (!mask[4 * (row + Math.floor(x * scale + size / 2)) + 3]) continue
      const y = sample(x, z)
      if (!Number.isFinite(y)) continue
      heights[k] = y
      ids[k] = positions.length / 3
      positions.push(x, y, z)
      if (!i || !j) continue
      const a = ids[k - cols - 1],
        b = ids[k - cols],
        c = ids[k - 1],
        e = ids[k]
      if (a >= 0 && b >= 0 && c >= 0) indices.push(a, c, b, b, c, e)
    }
  }
  if (!indices.length) return
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  const colors = new Float32Array(positions.length)
  const base = land.scene.userData.landMean || new T.Color(0x91ac66)
  const rock = new T.Color(0xb9aea3),
    color = new T.Color()
  for (let i = 0; i < positions.length / 3; i++) {
    const slope = 1 - geometry.attributes.normal.getY(i)
    color
      .copy(base)
      .lerp(rock, T.MathUtils.smoothstep(slope, 0.08, 0.55))
      .toArray(colors, 3 * i)
  }
  geometry.setAttribute('color', new T.BufferAttribute(colors, 3))
  const mesh = new T.Mesh(geometry, land.ground.material)
  mesh.name = 'Relief périphérique'
  mesh.userData.surface = true
  const height = heightLookup(xs, zs, heights)
  mesh.userData.peripheralHeight = height
  mesh.receiveShadow = true
  land.scene.add(mesh)
  if (!failed) sideMesh.visible = false
  land.extension = { count: total - failed, failed, height }
}

// Ne conserver que les hauteurs pour les guides, pas les pixels des tuiles.
function heightLookup(xs, zs, heights) {
  function lower(axis, value) {
    let lo = 0,
      hi = axis.length - 1
    while (hi - lo > 1) {
      const mid = (hi + lo) >> 1
      if (axis[mid] <= value) lo = mid
      else hi = mid
    }
    return lo
  }
  return (x, z) => {
    if (x < xs[0] || x > xs.at(-1) || z < zs[0] || z > zs.at(-1)) return
    const i = lower(xs, x),
      j = lower(zs, z),
      k = j * xs.length + i
    const u = (x - xs[i]) / (xs[i + 1] - xs[i]),
      v = (z - zs[j]) / (zs[j + 1] - zs[j])
    const a = heights[k],
      b = heights[k + 1],
      c = heights[k + xs.length],
      d = heights[k + xs.length + 1]
    const y = u + v <= 1 ? a * (1 - u - v) + b * u + c * v : d * (u + v - 1) + b * (1 - v) + c * (1 - u)
    return Number.isFinite(y) ? y : [a, b, c, d].find(Number.isFinite)
  }
}
