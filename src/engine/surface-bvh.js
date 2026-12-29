import { T } from './math.js'

// Les maillages statiques du sol et de l'eau sont déjà émis par cellules voisines.
// Regrouper des plages consécutives évite de réordonner les faces et les matériaux.
const leafSize = 32 * 3
const fanout = 4
const trees = new WeakMap()

export function indexSurface(mesh) {
  const g = mesh.geometry
  const position = g.attributes.position
  const index = g.index?.array
  const count = index?.length ?? position.count
  if (!count) return
  const levels = []
  let previous
  for (;;) {
    const length = previous ? Math.ceil(previous.length / (6 * fanout)) : Math.ceil(count / leafSize)
    const bounds = new Float32Array(length * 6)
    for (let i = 0; i < length; i++) {
      let x0 = Infinity,
        y0 = Infinity,
        z0 = Infinity
      let x1 = -Infinity,
        y1 = -Infinity,
        z1 = -Infinity
      if (!previous) {
        const end = Math.min(count, (i + 1) * leafSize)
        for (let j = i * leafSize; j < end; j++) {
          const k = index ? index[j] : j
          const x = position.getX(k),
            y = position.getY(k),
            z = position.getZ(k)
          x0 = Math.min(x0, x)
          y0 = Math.min(y0, y)
          z0 = Math.min(z0, z)
          x1 = Math.max(x1, x)
          y1 = Math.max(y1, y)
          z1 = Math.max(z1, z)
        }
      } else {
        const end = Math.min(previous.length, (i + 1) * fanout * 6)
        for (let j = i * fanout * 6; j < end; j += 6) {
          x0 = Math.min(x0, previous[j])
          y0 = Math.min(y0, previous[j + 1])
          z0 = Math.min(z0, previous[j + 2])
          x1 = Math.max(x1, previous[j + 3])
          y1 = Math.max(y1, previous[j + 4])
          z1 = Math.max(z1, previous[j + 5])
        }
      }
      const offset = i * 6
      bounds[offset] = x0
      bounds[offset + 1] = y0
      bounds[offset + 2] = z0
      bounds[offset + 3] = x1
      bounds[offset + 4] = y1
      bounds[offset + 5] = z1
    }
    levels.push(bounds)
    if (length === 1) break
    previous = bounds
  }
  trees.set(g, levels)
}

// Le changement d'amplification du relief agit sur matrixWorld, jamais sur le BVH.
export function pickSurface(caster, surfaces) {
  const ray = new T.Ray(),
    inverse = new T.Matrix4(),
    box = new T.Box3()
  const a = new T.Vector3(),
    b = new T.Vector3(),
    c = new T.Vector3(),
    hit = new T.Vector3()
  let best = Infinity,
    point
  function accept(p) {
    const distance = caster.ray.origin.distanceTo(p)
    if (distance < best && distance >= caster.near && distance <= caster.far) {
      best = distance
      point = p.clone()
    }
  }
  for (const mesh of surfaces) {
    if (!mesh.layers.test(caster.layers)) continue
    const g = mesh.geometry,
      levels = trees.get(g)
    if (!levels) {
      const first = caster.intersectObject(mesh, false)[0]
      if (first) accept(first.point)
      continue
    }
    ray.copy(caster.ray).applyMatrix4(inverse.copy(mesh.matrixWorld).invert())
    const position = g.attributes.position,
      index = g.index?.array
    const count = index?.length ?? position.count
    const groups = Array.isArray(mesh.material) ? g.groups : [{ start: 0, count }]
    function visit(level, i) {
      const bounds = levels[level],
        offset = i * 6
      box.min.fromArray(bounds, offset)
      box.max.fromArray(bounds, offset + 3)
      if (!ray.intersectsBox(box)) return
      if (level) {
        const end = Math.min((i + 1) * fanout, levels[level - 1].length / 6)
        for (let j = i * fanout; j < end; j++) visit(level - 1, j)
        return
      }
      for (const group of groups) {
        const start = Math.max(i * leafSize, group.start, g.drawRange.start)
        const end = Math.min(
          (i + 1) * leafSize,
          group.start + group.count,
          g.drawRange.start + g.drawRange.count,
          count,
        )
        if (start >= end) continue
        const mat = Array.isArray(mesh.material) ? mesh.material[group.materialIndex] : mesh.material
        for (let j = start; j < end; j += 3) {
          a.fromBufferAttribute(position, index ? index[j] : j)
          b.fromBufferAttribute(position, index ? index[j + 1] : j + 1)
          c.fromBufferAttribute(position, index ? index[j + 2] : j + 2)
          const found =
            mat.side === T.BackSide
              ? ray.intersectTriangle(c, b, a, true, hit)
              : ray.intersectTriangle(a, b, c, mat.side !== T.DoubleSide, hit)
          if (found) accept(hit.applyMatrix4(mesh.matrixWorld))
        }
      }
    }
    visit(levels.length - 1, 0)
  }
  return point
}
