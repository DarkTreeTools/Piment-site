import { V } from './math.js'
import { state } from '../state.js'
import { reliefRatio } from './context.js'

const floors = new WeakMap()
function groundBelow(mesh, x, z) {
  mesh.updateWorldMatrix(true, false)
  let g = mesh.geometry,
    p = g.attributes.position,
    idx = g.index
  if (!g.boundingBox) g.computeBoundingBox()
  let b = g.boundingBox,
    local = mesh.worldToLocal(new V(x, 0, z))
  x = local.x
  z = local.z
  if (x < b.min.x || x > b.max.x || z < b.min.z || z > b.max.z) return -Infinity
  let sx = 96 / Math.max(1e-8, b.max.x - b.min.x),
    sz = 96 / Math.max(1e-8, b.max.z - b.min.z)
  const ix = n => Math.min(95, Math.floor((n - b.min.x) * sx)),
    iz = n => Math.min(95, Math.floor((n - b.min.z) * sz))
  let grid = floors.get(g)
  if (!grid) {
    grid = Array.from({ length: 9216 }, () => [])
    for (let k = 0; k < (idx ? idx.count : p.count); k += 3) {
      let a = idx ? idx.getX(k) : k,
        c = idx ? idx.getX(k + 1) : k + 1,
        d = idx ? idx.getX(k + 2) : k + 2
      let X = p.getX(a),
        Z = p.getZ(a),
        u = p.getX(c) - X,
        v = p.getZ(c) - Z,
        r = p.getX(d) - X,
        s = p.getZ(d) - Z,
        det = u * s - v * r
      if (Math.abs(det) < 1e-13) continue
      let tri = { a, c, d, X, Z, u, v, r, s, det },
        right = ix(Math.max(X, p.getX(c), p.getX(d))),
        bottom = iz(Math.max(Z, p.getZ(c), p.getZ(d)))
      for (let j = iz(Math.min(Z, p.getZ(c), p.getZ(d))); j <= bottom; j++)
        for (let i = ix(Math.min(X, p.getX(c), p.getX(d))); i <= right; i++) grid[i + 96 * j].push(tri)
    }
    floors.set(g, grid)
  }
  let y = -Infinity
  for (let t of grid[ix(x) + 96 * iz(z)]) {
    let a = ((x - t.X) * t.s - (z - t.Z) * t.r) / t.det,
      b = ((z - t.Z) * t.u - (x - t.X) * t.v) / t.det
    if (a >= -1e-6 && b >= -1e-6 && a + b <= 1.000001)
      y = Math.max(y, (1 - a - b) * p.getY(t.a) + a * p.getY(t.c) + b * p.getY(t.d))
  }
  return isFinite(y) ? mesh.localToWorld(new V(x, y, z)).y : -Infinity
}
function protectCamera() {
  let pos = state.C.position,
    margin = Math.max(0.018, state.C.near * 2.5)
  let floor = state.custom ? -0.04 : -0.26
  function probe(mesh) {
    if (!mesh.visible || (!mesh.userData.surface && !mesh.userData.hd)) return
    for (let [dx, dz] of [
      [0, 0],
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const x = pos.x + dx * state.C.near,
        z = pos.z + dz * state.C.near
      const sample = mesh.userData.hd ? mesh.userData.sample : mesh.userData.peripheralHeight
      const y = sample ? (sample(x, z) ?? -Infinity) * reliefRatio : groundBelow(mesh, x, z)
      floor = Math.max(floor, y)
    }
  }
  state.S.traverse(probe)
  let lift = floor + margin - pos.y
  if (lift > 0) {
    pos.y += lift
    state.target.y += lift / reliefRatio
  }
}

export { protectCamera }
