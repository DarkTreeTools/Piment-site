import { T } from './math.js'

// Au-delà de cette part de triangles visibles, un seul appel par matériau coûte
// moins que la somme des secteurs (vue d’ensemble, recalcul des ombres).
const wholeShare = 0.8

// Un triangle appartient à un seul secteur. Les sommets et les normales restent
// partagés, y compris sur les coutures, les chaussées et les rives.
// Les secteurs lisent des plages d’un même tampon d’index, rangé par matériau puis
// par secteur. Le maillage complet lit ce tampon en entier, sans mémoire GPU supplémentaire.
export function splitSurface(source, step = 2) {
  const geometry = source.geometry
  const position = geometry.attributes.position
  const index = geometry.index?.array
  const count = index?.length ?? position.count
  const grouped = geometry.groups.length > 0
  const groups = grouped ? geometry.groups : [{ start: 0, count, materialIndex: 0 }]
  const cells = new Map()
  const vertex = new T.Vector3()
  function cellKey(i) {
    const k = index ? index[i] : i
    return Math.floor(position.getX(k) / step) + Math.floor(position.getZ(k) / step) * 65536
  }
  // Deux parcours pour allouer une seule fois les index à leur taille définitive.
  const materials = []
  for (const group of groups) {
    if (!materials.includes(group.materialIndex)) materials.push(group.materialIndex)
    for (let i = group.start; i < group.start + group.count; i += 3) {
      const key = cellKey(i)
      let cell = cells.get(key)
      if (!cell) {
        cell = { bounds: new T.Box3(), groups: new Map() }
        cells.set(key, cell)
      }
      let range = cell.groups.get(group.materialIndex)
      if (!range) {
        range = { count: 0, start: 0, offset: 0 }
        cell.groups.set(group.materialIndex, range)
      }
      range.count += 3
    }
  }
  const blocks = []
  let total = 0
  for (const id of materials) {
    const from = total
    for (const cell of cells.values()) {
      const range = cell.groups.get(id)
      if (!range) continue
      range.start = range.offset = total
      total += range.count
    }
    blocks.push({ start: from, count: total - from, materialIndex: id })
  }
  const indices = new Uint32Array(total)
  const shared = new T.BufferAttribute(indices, 1)
  function shell() {
    const part = new T.BufferGeometry()
    for (const [name, attr] of Object.entries(geometry.attributes)) part.setAttribute(name, attr)
    part.setIndex(shared)
    return part
  }
  const name = source.userData.water ? 'Eau · secteur' : 'Terrain · secteur'
  const meshes = []
  for (const cell of cells.values()) {
    const part = shell()
    for (const [id, range] of cell.groups) {
      if (grouped) part.addGroup(range.start, range.count, id)
      else part.setDrawRange(range.start, range.count)
    }
    part.boundingBox = cell.bounds
    const mesh = new T.Mesh(part, source.material)
    mesh.name = name
    mesh.userData.water = !!source.userData.water
    mesh.renderOrder = source.renderOrder
    meshes.push(mesh)
  }
  for (const group of groups) {
    for (let i = group.start; i < group.start + group.count; i += 3) {
      const cell = cells.get(cellKey(i)),
        range = cell.groups.get(group.materialIndex)
      for (let j = i; j < i + 3; j++) {
        const k = index ? index[j] : j
        indices[range.offset++] = k
        cell.bounds.expandByPoint(vertex.fromBufferAttribute(position, k))
      }
    }
  }
  const bounds = new T.Box3()
  for (const mesh of meshes) {
    const g = mesh.geometry
    g.boundingSphere = g.boundingBox.getBoundingSphere(new T.Sphere())
    bounds.union(g.boundingBox)
  }
  if (!meshes.length) return meshes
  const full = shell()
  if (grouped) for (const block of blocks) full.addGroup(block.start, block.count, block.materialIndex)
  full.boundingBox = bounds
  full.boundingSphere = bounds.getBoundingSphere(new T.Sphere())
  const whole = new T.Mesh(full, source.material)
  whole.name = name
  whole.userData.water = !!source.userData.water
  // Mêmes triangles que les secteurs : exclu des statistiques de scène.
  whole.userData.sectorWhole = true
  whole.renderOrder = source.renderOrder
  whole.visible = false
  whole.userData.indices = total
  for (const mesh of meshes) mesh.userData.whole = whole
  return meshes
}

export function installSectors(scene, surfaces) {
  const picking = new T.Group()
  picking.name = 'Pointage BVH'
  picking.visible = false
  scene.add(picking)
  const sectors = []
  for (const surface of surfaces) {
    const parts = splitSurface(surface)
    if (!parts.length) continue
    // Le pointage et la protection de la caméra gardent la surface complète.
    picking.add(surface)
    surface.userData.pickOnly = true
    scene.add(parts[0].userData.whole)
    for (const part of parts) {
      scene.add(part)
      sectors.push(part)
    }
  }
  return sectors
}

const frustum = new T.Frustum(),
  matrix = new T.Matrix4(),
  shown = new Map()
export function updateSectors(land, camera, refreshShadows) {
  if (!land?.sectors) return
  land.scene.updateWorldMatrix(true, false)
  matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  // Tester les boîtes en coordonnées locales, même avec un relief amplifié.
  frustum.setFromProjectionMatrix(matrix.multiply(land.scene.matrixWorld))
  shown.clear()
  for (const part of land.sectors) {
    // Lorsque les cascades sont recalculées, Three teste les objets contre
    // chaque caméra d'ombre, y compris les crêtes situées derrière l'observateur.
    part.visible = (refreshShadows && part.castShadow) || frustum.intersectsBox(part.geometry.boundingBox)
    const whole = part.userData.whole
    if (!whole) continue
    const g = part.geometry
    const drawn = g.groups.length ? g.groups.reduce((n, r) => n + r.count, 0) : g.drawRange.count
    shown.set(whole, (shown.get(whole) ?? 0) + (part.visible ? drawn : 0))
  }
  for (const [whole, drawn] of shown) whole.visible = drawn >= wholeShare * whole.userData.indices
  for (const part of land.sectors) if (part.userData.whole?.visible) part.visible = false
}

// Vrai si le triangle de ce secteur est dessiné, par le secteur ou par le maillage complet.
export function sectorDrawn(part) {
  return part.visible || !!part.userData.whole?.visible
}
