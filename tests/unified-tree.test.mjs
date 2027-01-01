import test from 'node:test'
import assert from 'node:assert/strict'
import { packSoil, unifiedTree, WATER } from '../src/world/unified-tree.js'
import { selectTerrain } from '../src/engine/terrain-lod.js'
import { rasterFeatures } from '../src/world/feature-pages.js'

function scene(n, { hole = false, wall = false, peak = false, painted = false } = {}) {
  const grid = { cols:n+1, rows:n+1, mapWidth:n, mapDepth:n }
  const points = [], land = [], road = [], water = []
  for (let z=0; z<=n; z++) for (let x=0; x<=n; x++)
    points.push(x-n/2, peak && x===2 && z===1 ? 3 : 0, z-n/2)
  for (let z=0; z<n; z++) for (let x=0; x<n; x++) {
    if (hole && z===1 && x===2) continue
    const a=z*(n+1)+x, b=a+1, c=a+n+1, d=c+1
    const faces = [a,c,b,b,c,d]
    if (z===1) road.push(...faces)
    else if (z===3) {
      for (const id of faces) water.push(...points.slice(3*id,3*id+3))
    } else land.push(...faces)
  }
  const index = [...land,...road]
  const groups = [{ start:0, count:land.length, materialIndex:0 },
    { start:land.length, count:road.length, materialIndex:3 }]
  if (wall) {
    groups.push({ start:index.length, count:3, materialIndex:5 })
    index.push(0,1,0)
  }
  const geometry = { groups, index:{array:new Uint32Array(index),count:index.length}, attributes:{
    position:{array:new Float32Array(points)}, color:{array:new Uint8Array(points.length)},
    soilFinish:{array:new Uint8Array(points.length/3*2)},
  }}
  if (painted) {
    for (let i=0; i<points.length/3; i++) {
      geometry.attributes.color.array.set([i%(n+1) < 8 ? 0 : 120,80,100],3*i)
      geometry.attributes.soilFinish.array.set([128,210],2*i)
    }
  }
  const pool = { attributes:{ position:{array:new Float32Array(water),count:water.length/3},
    color:{array:new Float32Array(water.length)}, hydro:{array:new Float32Array(water.length)} } }
  return unifiedTree(geometry,pool,grid,land.length)
}

function choose(tree, depth) {
  const active = [], stats = {}
  const view = { 2:0, 6:1, 10:0, 14:-depth }
  selectTerrain([tree.root],1,1,view,1,100,.01,0,null,false,stats,
    (node, indices) => active.push({node,indices}))
  return active
}

test('a single selected fan spans ground, asphalt and water with no internal cut', () => {
  const tree = scene(16)
  const active = choose(tree,100)
  assert.equal(active.length,1)
  const {node,indices} = active[0]
  assert.equal(node, tree.root)
  assert.equal(node.roads,16)
  assert.equal(node.banks,16)
  assert.equal(indices.length,64*3)
  const mask = rasterFeatures(tree.triangles,16,16)
  assert.deepEqual([mask[1],mask[17],mask[49]],[0,14,1])
  let area = 0
  for (let k=0; k<indices.length; k+=3) {
    const p=tree.points, a=indices[k]*3, b=indices[k+1]*3, c=indices[k+2]*3
    const twice=(p[b+2]-p[a+2])*(p[c]-p[a])-(p[b]-p[a])*(p[c+2]-p[a+2])
    assert.ok(twice>0)
    area += twice/2
  }
  assert.equal(area,256)
})

test('zoom restores all original faces once, with distinct water and road material slots', () => {
  const tree = scene(19)
  for (let i=0;i<5;i++) {
    choose(tree,200)
    const active = choose(tree,5)
    let count=0, road=0, water=0
    for (const {node,indices} of active) {
      if (indices) count += indices.length/3
      else node.slots.forEach((list,slot) => {
        count += list.length/3
        if (slot===3) road += list.length/3
        if (slot===WATER) water += list.length/3
      })
    }
    assert.equal(count,tree.original)
    assert.equal(road,38)
    assert.equal(water,38)
  }
})

test('holes, retaining faces and high relief force local subdivision', () => {
  for (const opts of [{hole:true},{wall:true},{peak:true}]) {
    const tree=scene(16,opts)
    const active=choose(tree,100)
    assert.ok(active.length>1)
    assert.ok(active.some(({node,indices}) => node.mixed && indices))
    assert.ok(active.some(({node,indices}) => node.mixed && !indices))
  }
})

test('mixed tiles keep per-cell soil gain and roughness without painting road or water', () => {
  const { soil } = scene(16, { painted:true })
  const sample = (x,z) => [...soil.slice(8*(16*z+x),8*(16*z+x)+5)]
  assert.deepEqual(sample(0,0), [0,80,100,128,210])
  assert.deepEqual(sample(12,0), [120,80,100,128,210])
  assert.deepEqual(sample(12,1), [0,0,0,0,0])
  assert.deepEqual(sample(12,3), [0,0,0,0,0])
})

test('land cover labels align with 2x2 cells across atlas rows and layers', () => {
  const grid = {nx:3,nz:2,cols:7,rows:5}
  const labels = Uint8Array.of(130,3,5,6,7,143)
  const cells = new Uint8Array(6*4*8).fill(45)
  const { pixels,layers } = packSoil(cells,labels,grid,10,2)
  assert.equal(layers,3)
  for (let i=0; i<24; i++) {
    const k = 8*i
    assert.equal(pixels[k+5],labels[Math.floor(i/12)*3+Math.floor((i%6)/2)])
    assert.deepEqual([...pixels.slice(k,k+5)],[45,45,45,45,45])
  }
  assert.throws(()=>packSoil(cells,labels,grid,9,2),/dimensions/)
})

test('mixed fans reuse corresponding HD terrain samples, never water indices', () => {
  const tree = scene(16)
  assert.equal(tree.normalSources.length, tree.points.length/3)
  for (let i=0; i<tree.normalSources.length; i++) {
    const x = tree.points[3*i]+8, z = tree.points[3*i+2]+8
    assert.equal(tree.normalSources[i], z*17+x)
  }
})
