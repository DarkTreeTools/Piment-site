// Dilater le parcours dans le plan de la carte, puis suivre le bord extérieur du masque.
export function contour(tracks, land, span, percent) {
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
      const u = Math.sign(x) * Math.min(Math.abs(x), land.w / 2 - 0.0001)
      const v = Math.sign(z) * Math.min(Math.abs(z), land.d / 2 - 0.0001)
      const outer = u !== x || v !== z
      const y = outer && percent <= 60 ? land.extension?.height(x, z) : undefined
      return { x, z, y: y ?? land.height(u, v), outside: outer && y == null }
    })
    loop.push(loop[0])
    loops.push(loop)
  }
  return loops
}
