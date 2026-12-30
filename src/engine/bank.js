import { T } from './math.js'
import { world } from '../config.js'

// Même ciel diffus des deux côtés du bord, y compris à contre-jour.
export const bankGLSL = `
uniform vec2 bankRange;
vec3 bankColor(vec3 ray, vec3 solar){
 float day=smoothstep(-.105,.19,solar.y);
 float warm=smoothstep(-.16,-.02,solar.y)*(1.-smoothstep(.04,.45,solar.y));
 float facing=max(0.,dot(ray,solar));
 vec3 tint=mix(vec3(.009,.016,.038),vec3(.77,1.04,1.42),day);
 tint=mix(tint,vec3(1.25,.54,.32),warm*(.28+.54*facing));
 return tint*(.84+.16*smoothstep(-1.,.05,ray.y)) + day*.22*facing*facing;
}
`
export const bankRange = { value: new T.Vector2() }
export const bankField = { value: null }
let current

// Transformée de distance euclidienne séparable, enveloppe inférieure de paraboles.
function distances(data, n, stride, step) {
  const f = new Float32Array(n),
    sites = new Int32Array(n),
    start = new Float64Array(n)
  for (let line = 0; line < n; line++) {
    const offset = line * step
    let k = 0
    start[0] = -Infinity
    for (let i = 0; i < n; i++) {
      f[i] = data[offset + i * stride]
      if (!i) continue
      let cross
      for (;;) {
        const j = sites[k]
        cross = (f[i] - f[j]) / (2 * (i - j)) + (i + j) / 2
        if (cross > start[k]) break
        k--
      }
      sites[++k] = i
      start[k] = cross
    }
    const last = k
    k = 0
    for (let i = 0; i < n; i++) {
      while (k < last && start[k + 1] < i) k++
      data[offset + i * stride] = f[sites[k]] + (i - sites[k]) ** 2
    }
  }
}

function makeField(tracks) {
  const n = 1024,
    scale = n / 2.4
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = n
  const ctx = canvas.getContext('2d')
  ctx.translate(n / 2, n / 2)
  for (const track of tracks) {
    ctx.beginPath()
    for (const p of track) ctx.lineTo((p.x * scale) / world.span, (p.z * scale) / world.span)
    ctx.stroke()
  }
  const pixels = ctx.getImageData(0, 0, n, n).data
  const d = new Float32Array(n * n)
  for (let i = 0; i < d.length; i++) d[i] = pixels[i * 4 + 3] > 48 ? 0 : 4 * n * n
  distances(d, n, 1, n)
  distances(d, n, n, 1)
  // Bruit multiscalaire fixe dans le repère du terrain.
  let seed = 571
  const noise = Float32Array.from(
    { length: 65536 },
    () => (seed = (Math.imul(seed, 1664525) + 1013904223) | 0) / 2147483648,
  )
  function sample(x, y) {
    const u = x | 0,
      v = y | 0,
      j = u + 256 * v
    x -= u
    y -= v
    x *= x * (3 - 2 * x)
    y *= y * (3 - 2 * y)
    return (
      (noise[j] * (1 - x) + noise[j + 1] * x) * (1 - y) + (noise[j + 256] * (1 - x) + noise[j + 257] * x) * y
    )
  }
  for (let i = 0; i < d.length; i++) {
    const x = i % n,
      y = (i / n) | 0
    const detail =
      0.5 * sample(x / 34, y / 34) +
      0.29 * sample(x / 15, y / 15) +
      0.15 * sample(x / 8, y / 8) +
      0.06 * sample(x / 5, y / 5)
    // Déformer la distance une seule fois. Le bruit de silhouette reste indépendant
    // du détail de densité, avec une amplitude réduite près du tracé.
    const radius = Math.sqrt(d[i]) / scale
    const warp = 10 * sample(x / 77 + 12, y / 77 + 64)
    const rolling =
      0.66 * sample((x + warp) / 48 + 83, (y - warp) / 48 + 42) +
      0.25 * sample(x / 22 + 52, y / 22 + 83) +
      0.09 * sample(x / 11 + 102, y / 11 + 12)
    const shift = 0.068 * rolling * T.MathUtils.smoothstep(radius, 0, 0.26)
    // À 60 % le terrain s'arrête. Rentrer progressivement les lobes du bord
    // et retrouver une amplitude libre dans les nuages au-delà du terrain.
    const edge = T.MathUtils.smoothstep(radius, 0.45, 0.6) * (1 - T.MathUtils.smoothstep(radius, 0.6, 0.82))
    const offset = shift + edge * (0.036 - 0.5 * shift)
    const code = Math.min(65535, Math.round((radius + offset) * 65535))
    pixels[4 * i] = code >> 8
    pixels[4 * i + 1] = code & 255
    pixels[4 * i + 2] = 128 + 127 * detail
    pixels[4 * i + 3] = 255
  }
  const tex = new T.DataTexture(new Uint8Array(pixels.buffer), n, n)
  tex.minFilter = tex.magFilter = T.LinearFilter
  tex.needsUpdate = true
  return tex
}

export function updateBank(land, margin, width) {
  const tracks = land?.frame?.tracks
  if (current !== tracks) {
    bankField.value?.dispose()
    bankField.value = tracks ? makeField(tracks) : null
    current = tracks
  }
  bankRange.value.set(margin / 100, tracks ? Math.min(width, 60 - margin) / 100 : 0)
}
