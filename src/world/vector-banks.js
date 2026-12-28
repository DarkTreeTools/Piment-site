// MVT groups each outer ring with the following holes, wound in reverse.
export function appendWater(polygons, rings, extent) {
  let outerSign, polygon
  for (const ring of rings) {
    let area = 0
    let a = ring.at(-1)
    for (const b of ring) {
      area += a.x * b.y - b.x * a.y
      a = b
    }
    if (!area) continue
    outerSign ??= Math.sign(area)
    if (Math.sign(area) === outerSign) {
      polygon = []
      polygons.push(polygon)
    }
    polygon.push(ring.map(p => [p.x / extent, p.y / extent]))
  }
}

function side(a, b, p) {
  return (b.z - a.z) * (p.x - a.x) - (b.x - a.x) * (p.z - a.z)
}

// Clip the existing water triangle to a clockwise vector triangle. Interpolate
// the original surface plane so the two sides of a cut share their elevation.
function clip(points, triangle) {
  let a = triangle[2]
  for (const b of triangle) {
    const output = []
    let p = points.at(-1)
    let d = side(a, b, p)
    for (const q of points) {
      const e = side(a, b, q)
      if ((d < 0 && e > 0) || (d > 0 && e < 0)) {
        const t = d / (d - e)
        output.push({
          x: p.x + t * (q.x - p.x),
          z: p.z + t * (q.z - p.z),
          h: p.h + t * (q.h - p.h),
          dist: 0,
          seaM: 0,
        })
      }
      if (e >= 0) output.push(q)
      p = q
      d = e
    }
    if (output.length < 3) return []
    points = output
    a = b
  }
  return points
}

export function cutWater(face, pieces) {
  const area = side(...face)
  if (area <= 0) return null
  const water = [], ground = []
  let total = 0
  for (const { triangle, dry } of pieces) {
    const poly = clip(face, triangle)
    for (let i = 2; i < poly.length; i++) {
      const size = side(poly[0], poly[i - 1], poly[i])
      if (size <= 0) continue
      total += size
      const out = dry ? ground : water
      out.push(poly[0], poly[i - 1], poly[i])
    }
  }
  // Incomplete tiles or invalid triangulation must never open a hole.
  if (!ground.length || Math.abs(total - area) > area * 1e-6) return null
  return { water, ground: water.length ? ground : face }
}

// Work alongside the terrain build. Once the mesh needs the result, allow
// only a short additional wait before falling back to the existing banks.
export function prepareVectors(parameters, signal) {
  let worker, timer, finish
  const result = new Promise(resolve => {
    finish = cells => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      worker?.terminate()
      worker = null
      resolve(cells)
    }
    function cancel() {
      finish(null)
    }
    if (signal.aborted) return cancel()
    try {
      const url = new URL('./vector-worker.js', import.meta.url)
      url.search = new URL(import.meta.url).search
      worker = new Worker(url, { type: 'module', name: 'Piment - contours OSM' })
      worker.onmessage = event => finish(event.data)
      worker.onmessageerror = cancel
      worker.onerror = event => {
        event.preventDefault()
        cancel()
      }
      signal.addEventListener('abort', cancel, { once: true })
      timer = setTimeout(cancel, 4000)
      worker.postMessage(parameters)
    } catch {
      cancel()
    }
  })
  return () => {
    if (worker) {
      clearTimeout(timer)
      timer = setTimeout(() => finish(null), 80)
    }
    return result
  }
}
