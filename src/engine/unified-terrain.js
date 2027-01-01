import { T } from './math.js'
import { unifiedTree, WATER, ROAD, BANK, RIVER } from '../world/unified-tree.js'
import { featureMaterials } from './feature-mask.js'
import { selectTerrain } from './terrain-lod.js'

// Spatial batches only bound draw calls and culling. Selection is global.
// A material receives one list of indices per batch, never a second tree.
export async function createUnifiedTerrain(hd, water, grid, ink, signal, morph) {
  const tree = unifiedTree(hd.geometry, water?.geometry, grid, hd.userData.dryCount)
  const { root, original, batches } = tree
  if (!root) throw Error('Terrain vide')
  const { mapWidth, mapDepth, cols, rows } = grid
  const sx = mapWidth / (cols - 1), sz = mapDepth / (rows - 1)
  const mask = tree.points.length ? await featureMaterials(hd, water, grid, ink, tree.triangles, signal) : null
  signal.throwIfAborted()
  const position = new T.BufferAttribute(tree.points, 3)
  const color = new T.BufferAttribute(tree.colors, 3, true)
  const tones = new T.BufferAttribute(tree.tones, 3), hydro = new T.BufferAttribute(tree.hydro, 3)
  const normal = new T.BufferAttribute(new Float32Array(tree.points.length), 3)
  const materials = [hd.material].flat()
  materials[WATER] = water?.material
  materials[ROAD] = mask?.soil
  materials[BANK] = mask?.bank
  materials[RIVER] = mask?.river
  const parts = [], streams = []
  function reserve(node, slot, indices) {
    if (!indices?.length) return
    const stream = node.batch.lists[slot] ??= {
      slot, capacity:0, previous:[], next:[], bounds:new T.Box3(),
    }
    stream.capacity += indices.length
    const p = slot >= ROAD ? position : (slot === WATER ? water : hd).geometry.attributes.position
    for (const i of indices) stream.bounds.expandByPoint(point.fromBufferAttribute(p,i))
  }
  const point = new T.Vector3()
  function prepare(node) {
    if (node.mixed) {
      node.slots?.forEach((indices, slot) => reserve(node, slot, indices))
      if (node.fan) {
        reserve(node, node.wet ? BANK : ROAD, node.fan)
        if (node.wet) reserve(node, RIVER, node.fan)
        const p = position.array, ids = node.fan
        for (let i = 0; i < ids.length; i += 3) {
          const a = 3*ids[i], b = 3*ids[i+1], c = 3*ids[i+2]
          const ux = p[b]-p[a], uy = p[b+1]-p[a+1], uz = p[b+2]-p[a+2]
          const vx = p[c]-p[a], vy = p[c+1]-p[a+1], vz = p[c+2]-p[a+2]
          for (let j = i; j < i+3; j++) {
            const k = 3*ids[j]
            normal.array[k] += uy*vz-uz*vy
            normal.array[k+1] += uz*vx-ux*vz
            normal.array[k+2] += ux*vy-uy*vx
          }
        }
      }
    } else if (node.fine) reserve(node, 0, node.fine)
    for (const child of node.children) prepare(child)
  }
  prepare(root)
  for (let i=0; i<normal.count; i++) {
    point.fromBufferAttribute(normal,i).normalize()
    normal.setXYZ(i,point.x,point.y,point.z)
  }
  for (const batch of batches) batch.lists.forEach(stream => {
    const { slot, capacity, bounds } = stream
    const wet = slot === WATER || slot === RIVER
    const geometry = new T.BufferGeometry()
    if (slot >= ROAD) {
      geometry.setAttribute('position',position)
      geometry.setAttribute('normal',normal)
      geometry.setAttribute('color',wet ? tones : color)
      if (wet) geometry.setAttribute('hydro',hydro)
    } else {
      const source = wet ? water : hd
      for (const [k,v] of Object.entries(source.geometry.attributes)) geometry.setAttribute(k,v)
    }
    const index = new T.BufferAttribute(new Uint32Array(capacity),1).setUsage(T.DynamicDrawUsage)
    geometry.setIndex(index)
    geometry.setDrawRange(0,0)
    geometry.boundingBox = bounds
    geometry.boundingSphere = bounds.getBoundingSphere(new T.Sphere())
    const part = new T.Mesh(geometry, materials[slot])
    part.name = wet ? 'Eau · secteur' : 'Terrain · secteur'
    part.userData.water = wet
    part.userData.road = slot > 0 && slot < WATER
    part.renderOrder = (wet ? water : hd).renderOrder
    part.unified = true
    stream.geometry = geometry
    streams.push(stream)
    parts.push(part)
  })
  const stats = { roads:0, banks:0, saved:0, width:mask?.width ?? 0, height:mask?.height ?? 0 }
  const forest = [root]
  let ready = false, submitted = 0
  function emit(node, indices) {
    const lists = node.batch.lists
    if (!indices) {
      node.slots.forEach((list,slot) => {
        lists[slot].next.push(list)
        submitted += list.length
      })
      return
    }
    if (node.mixed) {
      lists[node.wet ? BANK : ROAD].next.push(indices)
      if (node.wet) lists[RIVER].next.push(indices)
      stats.roads += node.roads
      stats.banks += node.banks
      stats.saved += node.faces - indices.length / 3 * (node.wet ? 2 : 1)
      if (node.wet) submitted += indices.length
    } else lists[0].next.push(indices)
    submitted += indices.length
  }
  function select(view, vertical, focal, near, dt, lod) {
    stats.roads = stats.banks = stats.saved = submitted = 0
    for (const stream of streams) stream.next.length = 0
    selectTerrain(forest,sx,sz,view,vertical,focal,near,dt,morph,ready,lod,emit)
    let changed = false
    for (const stream of streams) {
      const { geometry, next, previous } = stream
      if (previous.length === next.length && next.every((v,i) => v === previous[i])) continue
      changed = true
      const index = geometry.index
      let offset = 0
      for (const list of next) {
        index.array.set(list, offset)
        offset += list.length
      }
      geometry.setDrawRange(0,offset)
      if (offset) {
        index.clearUpdateRanges()
        index.addUpdateRange(0,offset)
        index.needsUpdate = true
      }
      stream.previous = next
      stream.next = previous
    }
    ready = true
    lod.saved = original - submitted / 3
    return changed
  }
  return { parts, stats, select }
}
