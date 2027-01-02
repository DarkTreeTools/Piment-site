import { createGpuMorph } from './gpu-morph.js'
import { createNearCache, separateFineFaces } from './near-terrain.js'
import { overviewMesh } from './overview.js'
import { markRange } from './terrain-ranges.js'
import { T } from './math.js'
import { unifiedTree, WATER, ROAD, BANK, RIVER } from '../world/unified-tree.js'
import { featureMaterials } from './feature-mask.js'
import { selectTerrain } from './terrain-lod.js'

// Spatial batches only bound draw calls and culling. Selection is global.
// A material receives one list of indices per batch, never a second tree.
export async function createUnifiedTerrain(hd, water, grid, ink, signal, morph, source) {
  const tree = unifiedTree(hd.geometry, water?.geometry, grid, hd.userData.dryCount)
  const { root, original, batches } = tree
  if (!root) throw Error('Terrain vide')
  const { mapWidth, mapDepth, cols, rows } = grid
  const sx = mapWidth / (cols - 1), sz = mapDepth / (rows - 1)
  const minEdge=Math.min(sx,sz)/2
  const mask = tree.points.length ? await featureMaterials(hd, water, grid, ink, tree.triangles, signal, tree.soil) : null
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
  const parts = [], streams = [], regions = []
  // One block owns complete index streams, including off-camera shadow casters.
  const blocks = []
  function reserve(node, slot, indices) {
    if (!indices?.length) return
    const stream = node.batch.lists[slot] ??= {
      slot, capacity:0, previous:[], next:[], hidden:[], selection:[], bounds:new T.Box3(),
    }
    stream.block = node.block
    if (slot < ROAD) node.block.fullSize += indices.length
    stream.capacity += indices.length
    const p = slot >= ROAD ? position : (slot === WATER ? water : hd).geometry.attributes.position
    for (const i of indices) {
      point.fromBufferAttribute(p,i)
      stream.bounds.expandByPoint(point)
      node.region.bounds.expandByPoint(point)
    }
  }
  const point = new T.Vector3()
  function prepare(node, region, block) {
    if (!block && node.n <= 128) {
      block = { root:node, bounds:new T.Box3(), fullSize:0, detailed:false }
      blocks.push(block)
    }
    node.block = block
    // A selected fan owns an immutable index list, even when its vertices
    // are shared with other levels. Fine lists intentionally have no level.
    if (node.fan) node.fan.lodSide = node.n
    // The largest selectable fan spans 16 cells. Use its entire subtree,
    // including cut road and bank vertices, to bound every possible LOD.
    if (node.n <= 16 && !region) {
      region = { bounds:new T.Box3(), visible:true, lists:[] }
      region.block = block
      regions.push(region)
    }
    node.region = region
    if (node.mixed) {
      // Slot zero contains every dry face, including the transition ring
      // around cut banks and roads. Pavement, walls and water stay separate.
      if (node.slots?.[0]?.length) {
        const faces=node.slots[0]
        node.slots[0]=separateFineFaces(faces,hd.geometry.attributes.position.array,minEdge)
        if (faces.length) {
          node.fine = faces
          node.fine.cut = true
          reserve(node,0,node.fine)
        }
      }
      node.slots?.forEach((indices, slot) => reserve(node, slot, indices))
      if (node.fan) {
        reserve(node, node.wet ? BANK : ROAD, node.fan)
        if (node.wet) reserve(node, RIVER, node.fan)
        // Only water-only samples lack a matching HD terrain vertex.
        const p = position.array, ids = node.fan
        for (let i = 0; node.wet && i < ids.length; i += 3) {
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
    if (node.fine) region.lists.push(node.fine)
    for (const child of node.children) prepare(child, region, block)
  }
  prepare(root)
  // The full terrain already carries HD normals. Keep them through both
  // morph paths instead of deriving lighting from the current triangles.
  materials[0].flatShading = false
  if (mask) mask.soil.flatShading = mask.bank.flatShading = false
  const gpu = createGpuMorph(hd.parent, hd, root)
  if (gpu) Object.assign(morph,gpu)
  for (const region of regions) region.block.bounds.union(region.bounds)
  // Reuse the bounds accumulated during construction. A lazy scan of the
  // entire HD vertex buffer would stall the first close tile.
  if (!hd.geometry.boundingBox) {
    const box=new T.Box3()
    for (const block of blocks) box.union(block.bounds)
    hd.geometry.boundingBox=box
  }
  for (let i=0; i<normal.count; i++) {
    const source = tree.normalSources[i]
    if (source >= 0) point.fromBufferAttribute(hd.geometry.attributes.normal,source)
    else point.fromBufferAttribute(normal,i).normalize()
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
    part.terrainNormals = slot === 0 || slot === ROAD || slot === BANK
    // Read the packed order, not traversal order (shadow-only lists follow).
    part.debugLevels = draw => {
      let start=0, end=0, side=0
      for (const list of stream.previous) {
        if (end >= stream.visibleCount) break
        const next = list.lodSide ?? 0
        if (next !== side) {
          if (end > start) draw(side,start,end-start)
          start=end
          side=next
        }
        end+=list.length
      }
      if (end > start) draw(side,start,end-start)
    }
    // Keep the complete index buffer for cascaded shadows and other cameras.
    part.onBeforeRender = (_, scene, camera) => {
      if (camera === mainCamera) geometry.setDrawRange(0, stream.visibleCount)
    }
    part.onAfterRender = () => geometry.setDrawRange(0, stream.fullCount)
    stream.geometry = geometry
    streams.push(stream)
    parts.push(part)
  })
  const stats = { roads:0, banks:0, saved:0, width:mask?.width ?? 0, height:mask?.height ?? 0 }
  const forest = [root]
  const close = createNearCache(hd,minEdge,grid)
  parts.push(close.mesh)
  const distant = new Map()
  let level = 0
  if (source && mask && water && root.n >= 64) {
    for (const side of [32,64]) {
      const pair = [mask.bank,mask.river].map((mat,i) => {
        const part = new T.Mesh(new T.BufferGeometry(),mat)
        part.geometry.setDrawRange(0,0)
        part.name = i ? 'Eau · secteur' : 'Terrain · secteur'
        part.unified = true
        part.overview = side
        part.userData.water = !!i
        part.terrainNormals = !i
        part.renderOrder = (i ? water : hd).renderOrder
        part.debugLevels = draw => draw(side,0,part.geometry.index.count)
        parts.push(part)
        return part
      })
      distant.set(side,{pair})
    }
  }
  let ready = false, submitted = 0, mainCamera
  // Track LOD in traversal order. Reordering the same triangles for the
  // camera must not invalidate the shadow maps or horizon caches.
  let changed = false
  function queue(stream, target, list) {
    const i = stream.cursor++
    if (stream.selection[i] !== list) {
      changed = true
      stream.selection[i] = list
    }
    stream[target].push(list)
  }
  function emit(node, indices) {
    const lists = node.batch.lists
    const target = node.region.visible ? 'next' : 'hidden'
    // Keep the original, coplanar surface in the shadow passes. Render
    // either that surface or its subdivision in the main camera, never both.
    if (node.fine && (!indices || indices === node.fine)) {
      queue(lists[0], node.region.near ? 'hidden' : target, node.fine)
      submitted += node.fine.length
      if (indices) return
    }
    if (!indices) {
      node.slots.forEach((list,slot) => {
        if (!list) return
        queue(lists[slot], target, list)
        submitted += list.length
      })
      return
    }
    if (node.mixed) {
      queue(lists[node.wet ? BANK : ROAD], target, indices)
      if (node.wet) queue(lists[RIVER], target, indices)
      stats.roads += node.roads
      stats.banks += node.banks
      stats.saved += node.faces - indices.length / 3 * (node.wet ? 2 : 1)
      if (node.wet) submitted += indices.length
    } else queue(lists[0], target, indices)
    submitted += indices.length
  }
  function select(view, vertical, focal, near, dt, lod, frustum, camera) {
    mainCamera = camera
    lod.nearBuilt=lod.nearPending=lod.nearBuildMs=0
    // Only bypass a subtree already at full detail. If even its farthest
    // point exceeds the refinement threshold, no descendant can coarsen.
    // Keep its last complete buffer for the other cameras.
    const scale = Math.max(sx,sz)*focal
    function farthest({min,max}) {
      return -view[14] - view[2]*(view[2] < 0 ? max.x : min.x)
        - view[6]*(view[6] < 0 ? max.y : min.y)
        - view[10]*(view[10] < 0 ? max.z : min.z)
    }
    const previousLevel = level
    if (distant.size) {
      let depth=Infinity
      for (const {bounds} of blocks) {
        if (bounds.isEmpty() || !frustum.intersectsBox(bounds)) continue
        const {min,max}=bounds
        depth=Math.min(depth,-view[14]-view[2]*(view[2]>0?max.x:min.x)
          -view[6]*(view[6]>0?max.y:min.y)-view[10]*(view[10]>0?max.z:min.z))
      }
      const spacing=scale/Math.max(near,depth)
      level=spacing < (level===64 ? .51 : .45) ? 64 : spacing < (level ? 6 : 5) ? 32 : 0
      if (level) {
        const batch=distant.get(level)
        if (!batch.geometry) {
          Object.assign(batch,overviewMesh(source,level))
          for (const part of batch.pair) {
            part.geometry=batch.geometry
            if (!part.userData.water) batch.bindShadow?.(part)
            if (batch.debugLevels) part.debugLevels=batch.debugLevels
          }
        }
        const shadowChanged=batch.update?.(view,scale,frustum)
        lod.nodes=batch.tiles.length
        lod.nearExtra=0
        lod.saved=stats.saved=original-2*Math.min(batch.geometry.drawRange.count,batch.geometry.index.count)/3
        stats.banks=tree.wetCells
        stats.roads=tree.roadCells
        lod.maxError=0
        return level!==previousLevel || !!shadowChanged
      }
    }
    for (const block of blocks) {
      block.stable = block.detailed && farthest(block.bounds) < scale / 3
      block.outside = block.stable && !frustum.intersectsBox(block.bounds)
      block.root.skipTerrain = block.stable && !block.wasOutside
      block.wasOutside = block.outside
      block.detailed = true
    }
    for (const region of regions) {
      if (region.block.outside) {
        region.wanted=region.near=false
        continue
      }
      const visible = frustum.intersectsBox(region.bounds)
      // Hysteresis in projected pixels per original cell. Require the
      // whole region to be inside the full-resolution part of the tree.
      const depth=visible ? farthest(region.bounds) : Infinity
      const refine = visible && depth < scale / (region.wanted ? 18 : 24)
      region.wanted=refine
      if (refine || depth < scale / 14) close.request(region,refine)
      if (visible !== region.visible) region.block.root.skipTerrain = false
      region.visible = visible
    }
    close.prepare(lod)
    for (const region of regions) {
      if (region.block.outside) continue
      const active=region.wanted && close.activate(region)
      if (active!==region.near) region.block.root.skipTerrain=false
      region.near=active
    }
    stats.roads = stats.banks = stats.saved = submitted = 0
    for (const block of blocks) {
      // A stable selection with the same visibility partition has the same
      // visible prefix and shadow tail. Rebuild on re-entry after culling.
      if (block.outside) block.root.skipTerrain = true
      if (block.root.skipTerrain) submitted += block.fullSize
    }
    changed = false
    for (const stream of streams) stream.cursor = stream.next.length = stream.hidden.length = 0
    selectTerrain(forest,sx,sz,view,vertical,focal,near,dt,morph,ready,lod,emit)
    for (const stream of streams) {
      if (stream.block.root.skipTerrain) {
        if (stream.block.outside) stream.visibleCount = 0
        continue
      }
      if (stream.cursor !== stream.selection.length) {
        changed = true
        stream.selection.length = stream.cursor
      }
      const { geometry, next, previous, hidden } = stream
      stream.visibleCount = 0
      for (const list of next) stream.visibleCount += list.length
      for (const list of hidden) next.push(list)
      // Immutable index lists retain identity across selections. Reuse
      // the common prefix already packed in the stream's CPU buffer.
      let first = 0, offset = 0
      while (first < next.length && next[first] === previous[first]) {
        offset += next[first++].length
      }
      if (first === next.length && first === previous.length) continue
      const index = geometry.index
      const start = offset
      // A matching tail is reusable only if it still starts at the same
      // destination offset. A shrinking draw range needs no tail upload.
      let last = next.length, end = offset
      for (let i = first; i < last; i++) end += next[i].length
      if (end === stream.fullCount) {
        let j = previous.length
        while (last > first && j > first && next[last-1] === previous[j-1]) {
          last--
          j--
        }
      }
      for (let i = first; i < last; i++) {
        const list = next[i]
        index.array.set(list, offset)
        offset += list.length
      }
      stream.fullCount = end
      geometry.setDrawRange(0,end)
      markRange(index, start, offset)
      stream.previous = next
      stream.next = previous
    }
    ready = true
    lod.nearExtra = close.finish(lod) / 3
    lod.saved = original - submitted / 3 - lod.nearExtra
    return changed || previousLevel!==level
  }
  // Read the live cut, including blocks reused without another selection.
  function debugTiles(draw) {
    if (level) {
      for (const [x,z,n] of distant.get(level).tiles) draw(x,z,n,n)
      return
    }
    function visit(node) {
      if (node.block?.outside || node.region?.visible === false) return
      const mixed = node.mixed
      const fan = mixed ? node.coarse && node.fan : node.phase === 0
      const moving = !mixed && node.phase > 0 && node.phase < 1
      if (fan || moving || node.slots || node.fine) {
        const detail = node.region.near && node.fine?.refined
        draw(node.cellX, node.cellZ, node.n, moving ? -1 : fan ? node.n : detail ? -2 : 0)
      } else for (const child of node.children) visit(child)
    }
    visit(root)
  }
  return { parts, stats, select, debugTiles, get overview() { return level } }
}
