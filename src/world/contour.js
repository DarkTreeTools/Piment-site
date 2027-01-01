// Dilater le parcours dans le plan de la carte, puis suivre le bord extérieur du masque.
export function outline(tracks, span, percent) {
  // Garder une bordure vide autour du trait, même au-delà de 50 % du grand axe.
  const size = Math.max(800, 420 + 8 * percent),
    scale = 400 / span,
    center = size / 2
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')
  ctx.translate(center, center)
  ctx.scale(scale, scale)
  ctx.lineJoin = ctx.lineCap = 'round'
  ctx.lineWidth = (2 * span * percent) / 100
  for (const track of tracks) {
    ctx.beginPath()
    for (const p of track) ctx.lineTo(p.x, p.z)
    ctx.stroke()
  }
  const data = ctx.getImageData(0, 0, size, size).data
  const filled = k => data[4 * k + 3] >= 128
  return traceLoops(size, scale, center, filled)
}

function traceLoops(size, scale, center, filled) {
  const edges = new Map()
  function add(a, b) {
    if (!edges.has(a)) edges.set(a, [])
    edges.get(a).push(b)
  }
  for (let k = size; k < size * (size - 1); k++) {
    if (!filled(k)) continue
    if (!filled(k - size)) add(k, k + 1)
    if (!filled(k + 1)) add(k + 1, k + size + 1)
    if (!filled(k + size)) add(k + size + 1, k + size)
    if (!filled(k - 1)) add(k + size, k)
  }
  const loops = []
  while (edges.size) {
    const start = edges.keys().next().value
    let k = start,
      area = 0
    const path = []
    do {
      const next = edges.get(k)
      const end = next.pop()
      if (!next.length) edges.delete(k)
      area += (k % size) * (Math.floor(end / size) - Math.floor(k / size))
      path.push(k)
      k = end
    } while (k !== start)
    // Les boucles du GPX restent dégagées. Lisser les marches de la grille.
    if (area <= 0) continue
    const loop = path.map((_, i) => {
      let x = 0,
        z = 0
      for (let j = -4; j <= 4; j++) {
        const p = path[(i + j + path.length) % path.length]
        x += p % size
        z += Math.floor(p / size)
      }
      x = (x / 9 - center) / scale
      z = (z / 9 - center) / scale
      return { x, z }
    })
    loop.push(loop[0])
    loops.push(loop)
  }
  return loops
}

export function contour(tracks, land, span, percent, field) {
  // Les guides suivent les mêmes seuils RG 16 bits que les deux shaders.
  let loops
  if (field) {
    const { width, data } = field
    const threshold = Math.round((percent * 65535) / 100)
    loops = traceLoops(
      width,
      width / (2.4 * span),
      width / 2,
      k => data[k * 4] * 256 + data[k * 4 + 1] <= threshold,
    )
  } else loops = outline(land.frame.tracks || tracks, span, percent)
  return loops.map(loop =>
    loop.map(({ x, z }) => {
      const u = Math.sign(x) * Math.min(Math.abs(x), land.w / 2 - 0.0001)
      const v = Math.sign(z) * Math.min(Math.abs(z), land.d / 2 - 0.0001)
      const y = land.hd?.userData.sample(u, v)
      return {
        x,
        z,
        y: Number.isFinite(y) ? y : land.height(u, v),
        outside: u !== x || v !== z || (!!land.frame.loops && percent > 60),
      }
    }),
  )
}

export function footprintMask(frame, nx, nz) {
  if (!frame.loops) return () => true
  const canvas = document.createElement('canvas')
  canvas.width = nx
  canvas.height = nz
  const ctx = canvas.getContext('2d')
  ctx.translate(nx / 2, nz / 2)
  ctx.scale(nx / frame.mapWidth, nz / frame.mapDepth)
  for (const loop of frame.loops) {
    ctx.beginPath()
    for (const p of loop) ctx.lineTo(p.x, p.z)
    ctx.fill()
  }
  const pixels = ctx.getImageData(0, 0, nx, nz).data
  return (x, z) => {
    const i = Math.floor((x / frame.mapWidth + 0.5) * nx),
      j = Math.floor((z / frame.mapDepth + 0.5) * nz)
    return i >= 0 && j >= 0 && i < nx && j < nz && pixels[4 * (j * nx + i) + 3] >= 128
  }
}
