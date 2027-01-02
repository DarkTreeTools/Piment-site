import { T } from './math.js'
import { sectorLOD } from './terrain-lod.js'

// Un triangle appartient à un seul secteur. Les sommets et les normales restent
// partagés, y compris sur les coutures, les chaussées et les rives.
export function splitSurface(source, step = 2, grid = null, morph = null, features = null) {
  const ids = source.userData.water ? features?.waterIds : features?.landIds
  const dryCount = grid ? source.userData.dryCount || 0 : 0
  const geometry = source.geometry
  const position = geometry.attributes.position
  const index = geometry.index?.array
  const count = index?.length ?? position.count
  const groups = geometry.groups.length ? geometry.groups : [{ start: 0, count, materialIndex: 0 }]
  const cells = new Map()
  const vertex = new T.Vector3()
  function cellKey(i) {
    if (ids?.[i / 3]) return 'near' + ids[i / 3]
    if (i < dryCount) i -= i % 6
    const k = index ? index[i] : i
    return Math.floor(position.getX(k) / step) + Math.floor(position.getZ(k) / step) * 65536
  }
  // Deux parcours pour allouer une seule fois les index à leur taille définitive.
  for (const group of groups) {
    for (let i = group.start; i < group.start + group.count; i += 3) {
      const key = cellKey(i)
      let cell = cells.get(key)
      if (!cell) {
        cell = { bounds: new T.Box3(), size: 0, dry: 0, groups: new Map(), region: ids?.[i / 3] }
        cells.set(key, cell)
      }
      cell.size += 3
      if (i < dryCount) cell.dry += 3
      let range = cell.groups.get(group.materialIndex)
      if (!range) {
        range = { count: 0, offset: 0 }
        cell.groups.set(group.materialIndex, range)
      }
      range.count += 3
    }
  }
  const meshes = []
  for (const cell of cells.values()) {
    const part = new T.BufferGeometry()
    for (const [name, attr] of Object.entries(geometry.attributes)) part.setAttribute(name, attr)
    cell.indices = new Uint32Array(cell.size)
    part.setIndex(new T.BufferAttribute(cell.indices, 1))
    let start = 0
    for (const [id, range] of cell.groups) {
      range.offset = start
      if (geometry.groups.length) part.addGroup(start, range.count, id)
      start += range.count
    }
    part.boundingBox = cell.bounds
    const mesh = new T.Mesh(part, source.material)
    if (cell.region) mesh.featureRegion = features.regions[cell.region - 1]
    if (cell.dry) mesh.userData.dryCount = cell.dry
    mesh.name = source.userData.water ? 'Eau · secteur' : 'Terrain · secteur'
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
        cell.indices[range.offset++] = k
        cell.bounds.expandByPoint(vertex.fromBufferAttribute(position, k))
      }
    }
  }
  for (const mesh of meshes) {
    const g = mesh.geometry
    g.boundingSphere = g.boundingBox.getBoundingSphere(new T.Sphere())
    if (mesh.userData.dryCount) mesh.terrainLOD = sectorLOD(g, mesh.userData.dryCount, grid, morph)
  }
  return meshes
}

export function installSectors(scene, surfaces, grid, morph, features) {
  const picking = new T.Group()
  picking.name = 'Pointage BVH'
  picking.visible = false
  scene.add(picking)
  const sectors = []
  for (const surface of surfaces) {
    const parts = features?.select ? [] : splitSurface(surface, 2, grid, morph, features)
    if (!features?.select && !parts.length) continue
    // Le pointage et la protection de la caméra gardent la surface complète.
    picking.add(surface)
    surface.userData.pickOnly = true
    for (const part of parts) {
      scene.add(part)
      sectors.push(part)
    }
  }
  if (features) {
    for (const part of features.parts) {
      scene.add(part)
      sectors.push(part)
    }
    features.landIds = features.waterIds = null
  }
  return sectors
}

const frustum = new T.Frustum(),
  view = new T.Matrix4(),
  matrix = new T.Matrix4()
export function updateSectors(land, camera, refreshShadows, height) {
  if (!land?.sectors) return
  land.scene.updateWorldMatrix(true, false)
  matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  // Tester les boîtes en coordonnées locales, même avec un relief amplifié.
  frustum.setFromProjectionMatrix(matrix.multiply(land.scene.matrixWorld))
  let changed = false
  if (land.lod) {
    view.multiplyMatrices(camera.matrixWorldInverse, land.scene.matrixWorld)
    const focal = height * camera.projectionMatrix.elements[5] / 2
    if (land.featureMask?.update?.(view, focal, land.scene.scale.y)) changed = true
    const stats = land.lod
    const now = performance.now()
    const dt = stats.moving ? Math.min(60, now - land.lastMorph) : 0
    land.lastMorph = now
    land.morph?.begin()
    stats.nodes = stats.saved = stats.maxError = stats.moving = 0
    if (land.featureMask?.select) {
      changed = land.featureMask.select(view.elements, land.scene.scale.y, focal, camera.near, dt, stats, frustum, camera)
    } else for (const part of land.sectors) {
      const tree = part.terrainLOD
      if (!tree || (!tree.stats.moving && !frustum.intersectsBox(part.geometry.boundingBox))) continue
      if (tree.select(view.elements, land.scene.scale.y, focal, camera.near, dt)) changed = true
      stats.moving += tree.stats.moving
      stats.nodes += tree.stats.nodes
      stats.saved += tree.stats.saved
      stats.maxError = Math.max(stats.maxError, tree.stats.maxError)
    }
    if (land.morph) {
      stats.saved -= land.morph.finish()
      changed ||= stats.moving > 0
    }
    refreshShadows ||= changed
  }
  const overview=land.featureMask?.overview || 0
  if (land.selectInstances?.(camera,overview,land.featureMask?.spacing)) {
    changed=refreshShadows=true
    land.lod.shadowBounds=null
  }
  for (const part of land.sectors) {
    if ((part.overview || 0) !== overview) {
      part.visible = false
      continue
    }
    if (part.unified && part.geometry.drawRange.count === 0) {
      part.visible = false
      continue
    }
    if (part.featureRegion && !!part.featureFar !== part.featureRegion.far) {
      part.visible = false
      continue
    }
    // Lorsque les cascades sont recalculées, Three teste les objets contre
    // chaque caméra d'ombre, y compris les crêtes situées derrière l'observateur.
    part.visible = (refreshShadows && part.castShadow) || frustum.intersectsBox(part.geometry.boundingBox)
  }
  return changed
}
