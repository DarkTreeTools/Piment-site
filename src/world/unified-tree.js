import { transitionGrid } from './transition-grid.js'
import { terrainPyramid } from './terrain-pyramid.js'

// Face slots 0..5 keep the original ground material groups. Water uses
// slot 6. Slots 7..9 reference the shared distant surface.
export const WATER = 6, ROAD = 7, BANK = 8, RIVER = 9

// The array width is even, so paired texels never straddle a row or layer.
// The second texel replaces the habitat sampler on distant materials.
export function packSoil(pixels, labels, grid, width, height) {
  const { nx, nz, cols, rows } = grid
  if (width % 2 || cols-1 !== 2*nx || rows-1 !== 2*nz ||
      labels.length !== nx*nz || pixels.length !== (cols-1)*(rows-1)*8)
    throw Error('Inconsistent terrain palette dimensions')
  for (let z=0; z<rows-1; z++) for (let x=0; x<cols-1; x++)
    pixels[8*(z*(cols-1)+x)+5] = labels[(z>>1)*nx+(x>>1)]
  return { pixels, layers:Math.ceil(pixels.length/(width*height*4)) }
}

export function unifiedTree(ground, water, grid, dryCount, source) {
  const { cols, rows, mapWidth, mapDepth } = grid
  const sx = mapWidth / (cols - 1), sz = mapDepth / (rows - 1)
  const gx = (cols - 1) / 2, gz = (rows - 1) / 2
  const leaves = new Map(), batches = new Map(), triangles = []
  const points = [], normalSources = [], colors = [], hydro = [], tones = []
  const key = (x,z) => z * cols + x
  // Preserve the local linear palette and finish instead of stretching
  // a single sample across a mixed fan. Store linear RGB before any overlays.
  const soil = new Uint8Array((cols-1)*(rows-1)*8)
  const { color, soilFinish } = ground.attributes
  let original = 0, roadCells = 0, wetCells = 0
  const seen = new Uint8Array((cols-1)*(rows-1))
  function collect(g, start, count, slot) {
    const p = g.attributes.position.array, ix = g.index?.array
    const mask = [0, 2, 6, 14, 0, 0, 1][slot]
    for (let i = start; i < start + count; i += 3) {
      const a = ix ? ix[i] : i, b = ix ? ix[i+1] : i+1, c = ix ? ix[i+2] : i+2
      const x = Math.floor((p[3*a] + p[3*b] + p[3*c]) / (3*sx) + gx)
      const z = Math.floor((p[3*a+2] + p[3*b+2] + p[3*c+2]) / (3*sz) + gz)
      if (!slot && soilFinish && x >= 0 && z >= 0 && x < cols-1 && z < rows-1) {
        const k = 8*(z*(cols-1)+x)
        for (let j=0; j<3; j++) soil[k+j] = color.array[3*a+j]
        soil[k+3] = soilFinish.array[2*a]
        soil[k+4] = soilFinish.array[2*a+1]
      }
      const id = key(Math.max(0, Math.min(cols-2, x)) & ~3, Math.max(0, Math.min(rows-2, z)) & ~3)
      let leaf = leaves.get(id)
      if (!leaf) {
        leaf = { slots: [], count: 0, road: false, wet: false, locked: false }
        leaves.set(id, leaf)
      }
      ;(leaf.slots[slot] ??= []).push(a,b,c)
      leaf.count++
      original++
      if (slot === 4 || slot === 5) leaf.locked = true
      if (!mask) continue
      const cell=z*(cols-1)+x, flag=slot===WATER ? 1 : 2
      if (!(seen[cell]&flag)) {
        if (flag===1) wetCells++
        else roadCells++
        seen[cell]|=flag
      }
      if (slot === WATER) leaf.wet = true
      else leaf.road = true
      triangles.push(p[3*a]/mapWidth+.5, p[3*a+2]/mapDepth+.5,
        p[3*b]/mapWidth+.5, p[3*b+2]/mapDepth+.5, p[3*c]/mapWidth+.5, p[3*c+2]/mapDepth+.5, mask)
    }
  }
  if (ground.groups.length) {
    for (const g of ground.groups) collect(ground, g.start, g.count, g.materialIndex)
  } else collect(ground, 0, ground.index.count, 0)
  if (water) collect(water, 0, water.attributes.position.count, WATER)

  function batch(x,z) {
    const id = key(x & ~127, z & ~127)
    if (!batches.has(id)) batches.set(id, { x: x & ~127, z: z & ~127, lists: [] })
    return batches.get(id)
  }
  // A single fan crosses material boundaries. Retain all original tile edge
  // samples so a neighbour can independently return to its full mesh.
  function support(node, x, z, blocks) {
    const n = node.n, border = new Map()
    const coverage = new Float64Array(n*n), corners = new Uint8Array(n*n)
    const kinds = new Uint8Array(n*n)
    let nearest = Infinity, centerSource, centerHeight, tint, wetInfo, wetTone
    let low = Infinity, high = -Infinity, faces = 0, wet = false
    for (const block of blocks) {
      faces += block.count
      wet ||= block.wet
      for (let slot = 0; slot < block.slots.length; slot++) {
        const list = block.slots[slot]
        if (!list) continue
        const liquid = slot === WATER
        const attr = (liquid ? water : ground).attributes, p = attr.position.array
        if (liquid && !wetInfo) {
          const k = list[0] * 3
          wetInfo = attr.hydro.array.slice(k,k+3)
          wetTone = attr.color.array.slice(k,k+3)
        }
        if (!liquid && (!tint || !slot)) tint = attr.color.array.slice(3*list[0],3*list[0]+3)
        for (let i = 0; i < list.length; i += 3) {
          const a = list[i]*3, b = list[i+1]*3, c = list[i+2]*3
          const u = Math.floor((p[a]+p[b]+p[c])/(3*sx)+gx)-x
          const v = Math.floor((p[a+2]+p[b+2]+p[c+2])/(3*sz)+gz)-z
          const cell = u + v*n
          const area = Math.abs((p[b]-p[a])*(p[c+2]-p[a+2])-(p[c]-p[a])*(p[b+2]-p[a+2]))/(2*sx*sz)
          if (area < 1e-10) continue
          coverage[cell] += area
          const kind = liquid ? 1 : 2
          kinds[cell] |= kind | (slot && !liquid ? 4 : 0)
          for (let j = i; j < i + 3; j++) {
            const k = list[j]*3, h = p[k+1]
            const dx = p[k]/sx+gx-x, dz = p[k+2]/sz+gz-z
            if (Math.min(dx,n-dx,dz,n-dz) < -.0002) return
            if (Math.abs(dx-Math.round(dx)) < .0001 && Math.abs(dz-Math.round(dz)) < .0001)
              corners[cell] |= kind
            const dist = (dx-n/2)**2 + (dz-n/2)**2
            const source = liquid ? -1 : list[j]
            if (dist < nearest) {
              nearest = dist
              centerHeight = h
              centerSource = source
            } else if (dist === nearest && centerSource < 0 && !liquid) centerSource = source
            low = Math.min(low,h)
            high = Math.max(high,h)
            if (Math.min(dx,n-dx,dz,n-dz) > .0001) continue
            const id = Math.round(dx*1e5) + 2000001*Math.round(dz*1e5)
            const old = border.get(id)
            if (old && Math.abs(old.y-h) > .0001) return
            if (old && old.source < 0 && !liquid) old.source = source
            if (!old) border.set(id, { source, x:p[k], y:h, z:p[k+2], angle:Math.atan2(dz-n/2,dx-n/2) })
          }
        }
      }
    }
    let roads = 0, banks = 0
    for (let i=0; i<coverage.length; i++) {
      if (Math.abs(coverage[i]-1) > .001) return
      if ((kinds[i]&3) === 3 && corners[i] !== 3) return
      if (kinds[i]&4) roads++
      if (kinds[i]&1) banks++
    }
    if (nearest > 1e-7 || border.size < n*4 || border.size*(wet ? 2 : 1) >= faces) return
    const ring = [...border.values()].sort((a,b) => b.angle-a.angle)
    const start = points.length / 3
    node.x = (x+n/2-gx)*sx
    node.z = (z+n/2-gz)*sz
    node.y = (high+low)/2
    node.halfHeight = (high-low)/2
    node.error = high-low
    node.roads = roads
    node.banks = banks
    node.faces = faces
    node.wet = wet
    node.fan = new Uint32Array(3*ring.length)
    for (const q of [{ x:node.x, y:centerHeight, z:node.z, source:centerSource }, ...ring]) {
      points.push(q.x,q.y,q.z)
      normalSources.push(q.source)
      colors.push(...(tint ?? [91,112,62]))
      tones.push(...(wetTone ?? [0,0,0]))
      hydro.push(...(wetInfo ?? [0,0,0]))
    }
    for (let i=0; i<ring.length; i++)
      node.fan.set([start,start+i+1,start+1+(i+1)%ring.length],3*i)
  }

  function tile(x,z,n) {
    const leaf = n === 4 ? leaves.get(key(x,z)) : null
    if (n === 4 && !leaf) return null
    const node = { mixed:true, children:[], n, coarse:false }
    if (n > 16) return node
    node.batch = batch(x,z)
    if (leaf) {
      node.slots = leaf.slots
    }
    if (x+n >= cols || z+n >= rows) return node
    const blocks = []
    let feature = false
    for (let j=z; j<z+n; j+=4) for (let i=x; i<x+n; i+=4) {
      const block = leaves.get(key(i,j))
      if (!block || (block.locked && (n!==16 || block.slots[4]))) return node
      blocks.push(block)
      feature ||= block.road || block.wet
    }
    if (source && n===16) {
      const tile=transitionGrid(x,z,n,blocks,ground,water,source)
      if (tile) {
        const start=points.length/3
        for (let i=0;i<tile.sources.length;i++) {
          const k=3*i
          points.push(tile.positions[k],tile.positions[k+1],tile.positions[k+2])
          normalSources.push(tile.sources[i])
          colors.push(91,112,62)
          tones.push(0,0,0)
          hydro.push(0,0,0)
        }
        const indices=Uint32Array.from(tile.indices,id=>start+id)
        indices.lodSide=8
        node.mid={indices,wet:tile.wet,narrow:tile.narrow,faces:tile.faces,roads:tile.roads,banks:tile.banks}
      }
    }
    if (feature && !blocks.some(b=>b.locked)) support(node,x,z,blocks)
    return node
  }
  const { forest } = terrainPyramid(ground.attributes, ground.index.array.subarray(0,dryCount),
    grid, true, { tile, batch })
  return { soil, root:forest[0], batches:[...batches.values()], original, roadCells, wetCells, triangles:Float32Array.from(triangles),
    normalSources:Int32Array.from(normalSources), points:Float32Array.from(points), colors:Uint8Array.from(colors),
    hydro:Float32Array.from(hydro), tones:Float32Array.from(tones) }
}
