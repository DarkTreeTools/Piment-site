import { markRange } from './terrain-ranges.js'
import { T } from './math.js'
import { transitionTemplate, interpolate } from '../world/terrain-transition.js'

// One transient batch per landscape. No changes to the reference vertices,
// the picking BVH or the surface sampled by clouds.
export function createMorphBatch(scene, surface) {
  const material = Array.isArray(surface.material) ? surface.material[0] : surface.material
  const mesh = new T.Mesh(new T.BufferGeometry(), material)
  mesh.name = 'Terrain · secteur'
  mesh.terrainTransition = true
  mesh.visible = false
  mesh.frustumCulled = false
  mesh.renderOrder = surface.renderOrder
  scene.add(mesh)
  const source = surface.geometry.attributes
  const p = source.position.array, normals = source.normal.array
  const items = [], topology = []
  let size = 0, count = 0, capacity = 0
  function begin() {
    items.length = size = count = 0
  }
  function add(node, phase) {
    const template = transitionTemplate(node.n)
    items.push({ node, template, blend: phase * phase * (3 - 2 * phase) })
    size += template.vertices.length
    count += template.indices.length
  }
  function finish() {
    mesh.visible = count > 0
    if (!count) return 0
    mesh.castShadow = surface.castShadow
    mesh.receiveShadow = surface.receiveShadow
    if (capacity < size) {
      capacity = 2 ** Math.ceil(Math.log2(size))
      topology.length = 0
      mesh.geometry.dispose()
      const g = mesh.geometry = new T.BufferGeometry()
      const dynamic = (array, n, normalized = false) =>
        new T.BufferAttribute(array, n, normalized).setUsage(T.DynamicDrawUsage)
      g.setAttribute('position', dynamic(new Float32Array(3 * capacity), 3))
      g.setAttribute('normal', dynamic(new Float32Array(3 * capacity), 3))
      g.setAttribute('color', dynamic(new Uint8Array(3 * capacity), 3, true))
      g.setAttribute('soilFinish', dynamic(new Uint8Array(2 * capacity), 2, true))
      g.setIndex(dynamic(new Uint32Array(6 * capacity), 1))
      g.boundingSphere = new T.Sphere(new T.Vector3(), Infinity)
    }
    const g = mesh.geometry, { position, normal, color, soilFinish } = g.attributes
    // Every instance of a given template uses the same local indices.
    // Reuse identical template prefixes even when the nodes have changed.
    let base = 0, offset = 0, firstDirty = count, item = 0
    for (const { node, template, blend } of items) {
      const ids = node.ids, ref = ids[0]
      if (offset < firstDirty && topology[item] === template) {
        offset += template.indices.length
      } else {
        firstDirty = Math.min(firstDirty, offset)
        for (const i of template.indices) g.index.array[offset++] = base + i
      }
      topology[item++] = template
      for (const { coarse, fine } of template.vertices) {
        const a = interpolate(p, ids, coarse, 1), b = interpolate(p, ids, fine, 1)
        position.setXYZ(base, interpolate(p, ids, coarse, 0), a + (b - a) * blend,
          interpolate(p, ids, coarse, 2))
        for (let c = 0; c < 3; c++) {
          const from = interpolate(normals, ids, coarse, c)
          normal.array[3 * base + c] = from + blend * (interpolate(normals, ids, fine, c) - from)
          color.array[3 * base + c] = source.color.array[3 * ref + c]
        }
        soilFinish.array[2 * base] = source.soilFinish.array[2 * ref]
        soilFinish.array[2 * base + 1] = source.soilFinish.array[2 * ref + 1]
        base++
      }
    }
    g.setDrawRange(0, count)
    topology.length = item
    markRange(g.index, firstDirty, count)
    for (const attr of [position, normal, color, soilFinish]) {
      markRange(attr, 0, size * attr.itemSize)
    }
    return count / 3
  }
  function normalPass(active, normals) {
    mesh.material = active && !material.flatShading ? normals : material
  }
  return { begin, add, finish, normalPass }
}
