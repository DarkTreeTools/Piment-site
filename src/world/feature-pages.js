// Non-overlapping final terrain faces, in normalized map coordinates.
// The same labels drive both the distance field and the coverage pyramid.
export function rasterFeatures(triangles, width, height) {
  const labels = new Uint8Array(width * height)
  for (let i = 0; i < triangles.length; i += 7) {
    const ax = triangles[i] * width, az = triangles[i + 1] * height
    const bx = triangles[i + 2] * width, bz = triangles[i + 3] * height
    const cx = triangles[i + 4] * width, cz = triangles[i + 5] * height
    const first = Math.max(0, Math.ceil(Math.min(az, bz, cz) - .5))
    const last = Math.min(height, Math.ceil(Math.max(az, bz, cz) - .5))
    for (let j = first; j < last; j++) {
      const z = j + .5
      const ab = (az > z) !== (bz > z), bc = (bz > z) !== (cz > z)
      const ac = ax + (cx - ax) * (z - az) / (cz - az)
      const x = ab ? ax + (bx - ax) * (z - az) / (bz - az) : ac
      const y = bc ? bx + (cx - bx) * (z - bz) / (cz - bz) : ac
      const left = Math.max(0, Math.ceil(Math.min(x, y) - .5))
      const end = Math.min(width, Math.ceil(Math.max(x, y) - .5))
      if (end > left) labels.fill(triangles[i + 6], j * width + left, j * width + end)
    }
  }
  return labels
}

// Negative inside. Fractions of a texel seed a truncated chamfer transform.
// Channels are water, shoulder envelope, painted edge envelope and asphalt.
export function featurePages(triangles, w, h, layers = 2) {
  const labels = rasterFeatures(triangles, w * 2, h * 2)
  const n = w * h, result = new Uint8Array(4 * layers * n)
  const d = new Float32Array(n)
  for (let channel = 0; channel < 4; channel++) {
    const bit = 1 << channel
    for (let j = 0, k = 0; j < h; j++) for (let i = 0; i < w; i++, k++) {
      const a = j * w * 4 + 2 * i, b = a + 2 * w
      const coverage = ((labels[a] & bit) + (labels[a + 1] & bit)
        + (labels[b] & bit) + (labels[b + 1] & bit)) / (4 * bit)
      result[4 * (n + k) + channel] = Math.round(255 * coverage)
      d[k] = coverage === 0 ? 4 : coverage === 1 ? -4 : .5 - coverage
    }
    for (const dir of [1, -1]) {
      for (let k = dir === 1 ? 0 : n - 1; k >= 0 && k < n; k += dir) {
        const s = d[k] < 0 ? -1 : 1
        let best = s * d[k]
        const left = dir === 1 ? k % w > 0 : k % w < w - 1
        const right = dir === 1 ? k % w < w - 1 : k % w > 0
        const up = k - w * dir
        if (left) best = Math.min(best, Math.max(.5, 1 + s * d[k - dir]))
        if (up >= 0 && up < n) {
          best = Math.min(best, Math.max(.5, 1 + s * d[up]))
          if (left) best = Math.min(best, Math.max(.707, 1.414 + s * d[up - dir]))
          if (right) best = Math.min(best, Math.max(.707, 1.414 + s * d[up + dir]))
        }
        d[k] = s * best
      }
    }
    for (let k = 0; k < n; k++) result[4 * k + channel] = Math.round(127.5 + 31.875 * d[k])
  }
  return result
}
