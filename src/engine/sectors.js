import { T } from './math.js'

// Au-delà de cette part de triangles visibles, un seul appel par matériau coûte
// moins que la somme des secteurs (vue d’ensemble, recalcul des ombres).
const wholeShare = 0.8
// Taille à l’écran d’un sous-carré de grille, en pixels du tampon de dessin, au
// point visible le plus proche. Sous ce seuil, une cellule simplifiée reste
// plus petite qu’un pixel. L’écart entre les deux seuils évite les bascules répétées.
export const lodPixels = { coarseBelow: 0.8, detailAbove: 0.9 }
// Côté d’un secteur en unités de maquette.
const sectorStep = 2
export function sectorKey(x, z, step = sectorStep) {
  return Math.floor(x / step) + Math.floor(z / step) * 65536
}

// Un triangle appartient à un seul secteur. Les sommets et les normales restent
// partagés, y compris sur les coutures, les chaussées et les rives.
// Les secteurs lisent des plages d’un même tampon d’index, rangé par niveau de
// détail, par matériau puis par secteur : un appel par matériau pour chaque
// secteur et pour le maillage complet. geometry.userData.lod ajoute un niveau
// simplifié qui reprend les triangles non remplacés.
export function splitSurface(source, step = sectorStep) {
  const geometry = source.geometry
  const position = geometry.attributes.position
  const index = geometry.index?.array
  const count = index?.length ?? position.count
  const lod = geometry.userData.lod
  const grouped = geometry.groups.length > 0 || !!lod
  const groups = geometry.groups.length ? geometry.groups : [{ start: 0, count, materialIndex: 0 }]
  // Un sommet d’ancrage range tous les triangles d’une cellule simplifiable,
  // détaillés ou non, dans le même secteur.
  const anchorOf = t => (lod?.replaced[t / 3] ? lod.anchor[t / 3] : -1)
  const original = groups.map(g => ({ array: index, anchor: anchorOf, ...g }))
  // Chaque niveau : listes de triangles (tableau, début, nombre, matériau, filtre).
  const levels = [original]
  if (lod)
    levels.push([
      ...original.map(list => ({ ...list, keep: t => !lod.replaced[t / 3] })),
      {
        array: lod.coarse,
        anchor: t => lod.coarseAnchor[t / 3],
        start: 0,
        count: lod.coarse.length,
        materialIndex: lod.materialIndex,
      },
    ])
  const read = (array, i) => (array ? array[i] : i)
  function cellKey(list, i) {
    const pinned = list.anchor?.(i) ?? -1
    const k = pinned >= 0 ? pinned : read(list.array, i)
    return sectorKey(position.getX(k), position.getZ(k), step)
  }
  function* triangles(level) {
    for (const list of levels[level])
      for (let i = list.start; i < list.start + list.count; i += 3)
        if (!list.keep || list.keep(i)) yield [list, i]
  }
  const materials = []
  for (const group of groups)
    if (!materials.includes(group.materialIndex)) materials.push(group.materialIndex)
  if (lod && !materials.includes(lod.materialIndex)) materials.push(lod.materialIndex)
  // Deux parcours pour allouer une seule fois les index à leur taille définitive.
  const cells = new Map()
  levels.forEach((_, level) => {
    for (const [list, i] of triangles(level)) {
      const key = cellKey(list, i)
      let cell = cells.get(key)
      if (!cell) {
        cell = { bounds: new T.Box3(), ranges: new Map() }
        cells.set(key, cell)
      }
      const id = level * 65536 + list.materialIndex
      let range = cell.ranges.get(id)
      if (!range) {
        range = { count: 0, start: 0, offset: 0 }
        cell.ranges.set(id, range)
      }
      range.count += 3
    }
  })
  let total = 0
  const blocks = levels.map((_, level) =>
    materials.map(m => {
      const start = total
      for (const cell of cells.values()) {
        const range = cell.ranges.get(level * 65536 + m)
        if (!range) continue
        range.start = range.offset = total
        total += range.count
      }
      return { start, count: total - start, materialIndex: m }
    }),
  )
  const indices = new Uint32Array(total)
  const shared = new T.BufferAttribute(indices, 1)
  const vertex = new T.Vector3()
  levels.forEach((_, level) => {
    for (const [list, i] of triangles(level)) {
      const cell = cells.get(cellKey(list, i)),
        range = cell.ranges.get(level * 65536 + list.materialIndex)
      for (let j = i; j < i + 3; j++) {
        const k = read(list.array, j)
        indices[range.offset++] = k
        cell.bounds.expandByPoint(vertex.fromBufferAttribute(position, k))
      }
    }
  })
  const material = lod && !Array.isArray(source.material) ? [source.material] : source.material
  function shell() {
    const part = new T.BufferGeometry()
    for (const [name, attr] of Object.entries(geometry.attributes)) part.setAttribute(name, attr)
    part.setIndex(shared)
    return part
  }
  // Sans niveau simplifié, les deux niveaux partagent les mêmes plages.
  const both = list => (lod ? list : [list[0], list[0]])
  const name = source.userData.water ? 'Eau · secteur' : 'Terrain · secteur'
  const meshes = []
  for (const cell of cells.values()) {
    const part = shell()
    const byLevel = both(
      levels.map((_, level) =>
        materials.flatMap(m => {
          const range = cell.ranges.get(level * 65536 + m)
          return range ? [{ start: range.start, count: range.count, materialIndex: m }] : []
        }),
      ),
    )
    if (grouped) part.groups = byLevel[0]
    else part.setDrawRange(byLevel[0][0].start, byLevel[0][0].count)
    part.boundingBox = cell.bounds
    part.boundingSphere = cell.bounds.getBoundingSphere(new T.Sphere())
    const mesh = new T.Mesh(part, material)
    mesh.name = name
    mesh.userData.water = !!source.userData.water
    mesh.userData.lodGroups = byLevel
    mesh.renderOrder = source.renderOrder
    meshes.push(mesh)
  }
  if (!meshes.length) return meshes
  const bounds = new T.Box3()
  for (const mesh of meshes) bounds.union(mesh.geometry.boundingBox)
  const full = shell()
  const wholeGroups = both(blocks.map(list => list.filter(r => r.count)))
  if (grouped) full.groups = wholeGroups[0]
  else full.setDrawRange(0, total)
  full.boundingBox = bounds
  full.boundingSphere = bounds.getBoundingSphere(new T.Sphere())
  const whole = new T.Mesh(full, material)
  whole.name = name
  whole.userData.water = !!source.userData.water
  // Mêmes triangles que les secteurs : exclu des statistiques de scène.
  whole.userData.sectorWhole = true
  whole.userData.lodGroups = wholeGroups
  whole.userData.indices = wholeGroups.map(list => list.reduce((n, r) => n + r.count, 0))
  if (lod) whole.userData.quad = lod.quad
  whole.renderOrder = source.renderOrder
  whole.visible = false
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

function applyLevel(mesh, level) {
  if (mesh.geometry.groups.length) mesh.geometry.groups = mesh.userData.lodGroups[level]
}

const frustum = new T.Frustum(),
  matrix = new T.Matrix4(),
  box = new T.Box3(),
  shown = new Map()
// Choisit le niveau de détail de chaque secteur, puis les secteurs visibles.
// Les cellules simplifiées gardent les milieux des arêtes entre secteurs : deux
// secteurs voisins de niveaux différents restent jointifs.
export function updateSectors(land, camera, refreshShadows, pixels = 0) {
  if (!land?.sectors) return
  land.scene.updateWorldMatrix(true, false)
  matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  // Tester les boîtes en coordonnées locales, même avec un relief amplifié.
  frustum.setFromProjectionMatrix(matrix.multiply(land.scene.matrixWorld))
  const focal = pixels / (2 * Math.tan((camera.fov * Math.PI) / 360))
  const scale = land.scene.matrixWorld.getMaxScaleOnAxis()
  let largest = 0
  shown.clear()
  for (const part of land.sectors) {
    const inView = frustum.intersectsBox(part.geometry.boundingBox)
    const whole = part.userData.whole
    const quad = whole?.userData.quad
    let level = 0
    // Hors champ, un secteur ne sert qu’aux ombres : il garde sa géométrie complète.
    if (quad && pixels && inView) {
      box.copy(part.geometry.boundingBox).applyMatrix4(land.scene.matrixWorld)
      const size = (quad * scale * focal) / box.distanceToPoint(camera.position)
      largest = Math.max(largest, size)
      level = size < (part.userData.level ? lodPixels.detailAbove : lodPixels.coarseBelow) ? 1 : 0
    }
    part.userData.level = level
    applyLevel(part, level)
    // Lorsque les cascades sont recalculées, Three teste les objets contre
    // chaque caméra d'ombre, y compris les crêtes situées derrière l'observateur.
    part.visible = (refreshShadows && part.castShadow) || inView
    if (!whole) continue
    const g = part.geometry
    const drawn = g.groups.length ? g.groups.reduce((n, r) => n + r.count, 0) : g.drawRange.count
    const entry = shown.get(whole) ?? { drawn: 0, levels: 0 }
    if (part.visible) {
      entry.drawn += drawn
      entry.levels |= 1 << level
    }
    shown.set(whole, entry)
  }
  // Taille du plus grand sous-carré visible, pour le diagnostic.
  land.quadPixels = largest
  // Le maillage complet n’a qu’un niveau : il remplace les secteurs visibles
  // seulement s’ils partagent ce niveau.
  for (const [whole, { drawn, levels }] of shown) {
    const level = levels === 2 ? 1 : 0
    applyLevel(whole, level)
    whole.visible = levels !== 3 && drawn >= wholeShare * whole.userData.indices[level]
  }
  for (const part of land.sectors) if (part.userData.whole?.visible) part.visible = false
}

// Vrai si le triangle de ce secteur est dessiné, par le secteur ou par le maillage complet.
export function sectorDrawn(part) {
  return part.visible || !!part.userData.whole?.visible
}
