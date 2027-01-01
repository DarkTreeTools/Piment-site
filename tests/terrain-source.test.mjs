import test from 'node:test'
import assert from 'node:assert/strict'
import { createFeatureIndex } from '../src/world/feature-index.js'
import { terrainGrid, createElevation, createDetailGrid, surfaceQueries, classification } from '../src/world/terrain-source.js'

test('1000 positions across both reference triangles and the footprint', () => {
  const grid = terrainGrid({ mapWidth: 1, mapDepth: 1 }, 0.025)
  const { cols, rows, nx, nz } = grid
  const zGrid = Float32Array.from({ length: cols * rows }, (_, i) => Math.sin(i))
  const inside = (x, z) => x + z < 0.8
  const water = new Uint8Array(nx * nz)
  const { sample } = surfaceQueries(grid, inside, zGrid, water, {})
  for (let i = 0; i < 1000; i++) {
    const x = ((383 * i) % 1000 + 0.5) / 1000 - 0.5
    const z = ((791 * i) % 1000 + 0.5) / 1000 - 0.5
    if (!inside(x, z)) {
      assert.equal(sample(x, z), -Infinity)
      continue
    }
    const u = (x + 0.5) * (cols - 1), v = (z + 0.5) * (rows - 1)
    const k = Math.floor(u) + cols * Math.floor(v)
    const a = u % 1, b = v % 1
    const expected = zGrid[k] * Math.max(0, 1 - a - b) + zGrid[k + 1] * Math.min(a, 1 - b)
      + zGrid[k + cols] * Math.min(b, 1 - a) + zGrid[k + cols + 1] * Math.max(0, a + b - 1)
    assert.ok(Math.abs(sample(x, z) - expected) < 1e-12)
  }
  assert.equal(sample(0.5, 0), -Infinity)
  assert.equal(sample(0, 0), zGrid[(zGrid.length - 1) / 2])
})

test('Terrarium seam and coarse water corrections feed the detail grid', () => {
  const frame = { mapWidth: 0.2, mapDepth: 0.2, unit: 1, x0: 0.9, y0: 0.2 }
  const grid = terrainGrid(frame, 0.01)
  const tile = h => Uint8Array.from({ length: 256 * 256 * 4 }, (_, i) => [128, h, 128, 255][i % 4])
  const tiles = new Map([['0,0', tile(10)], ['1,0', tile(20)]])
  const dem = createElevation(frame, grid, null, false, tiles, () => true)
  assert.equal(dem.min, 10.5)
  assert.equal(dem.max, 20.5)
  assert.equal(dem.sampleMetres(2, 1), 15.5)
  dem.heights[0] = 12.5
  const { zGrid } = createDetailGrid(grid, dem, false, [])
  assert.equal(zGrid[0], Math.fround(2 * grid.metre * dem.factor))
})

test('road and deck meet at a tile boundary, including the shoulder', () => {
  const index = createFeatureIndex(20, 20)
  const joint = { x: 0, z: 0, y: 2 }
  const road = [{ x: -9, z: 0, y: 1 }, joint], deck = [joint, { x: 9, z: 0, y: 2 }]
  index.addRoads({ paths: [road, deck], decks: [deck], halfWidth: 0.25 }, () => 1)
  const hits = index.query({ minX: 0, maxX: 0, minZ: 0.25, maxZ: 0.25 })
  assert.deepEqual(hits.map(f => f.kind), ['road', 'bridge'])
  assert.equal(hits[0].b, hits[1].a)
  assert.equal(index.query({ minX: -8, maxX: 8, minZ: -1, maxZ: 1 }).length, 2)
})

test('water includes holes and enclosing rings, without leaking past tile edges', () => {
  const index = createFeatureIndex(20, 20)
  const box = (a, b) => [[a,a],[a,b],[b,b],[b,a],[a,a]].map(([x,y]) => ({ x, y }))
  const rings = [box(-1, 11), box(4, 6)]
  index.addWater(rings, 10, -5, -5, 10, 'detail')
  rings[1][0].x = 0
  const [f] = index.query({ minX: 0, maxX: 1, minZ: 0, maxZ: 1 })
  assert.equal(f.rings[1][0], -1)
  assert.equal(f.layer, 'detail')
  assert.equal(index.query({ minX: 5.1, maxX: 6, minZ: 0, maxZ: 1 }).length, 0)
})

test('wet banks, visible water and land classification remain distinct', () => {
  const grid = terrainGrid({ mapWidth: 0.1, mapDepth: 0.1 }, 1)
  const field = v => new Float32Array(25).fill(v)
  const water = Uint8Array.of(0, 0, 0, 1)
  const q = surfaceQueries(grid, () => true, field(0), water, {
    coverage: field(0.2), contour: field(0.4), baseGrade: field(2), originalLevel: field(0), gap: 1,
  })
  assert.ok(q.lakeAt(0, 0) && q.wetAt(0, 0) && !q.visibleWater(0, 0))
  const c = classification(grid, [0,0,0,5], water, new Float32Array(8), [0,0,0,1])
  assert.equal(c.classAt(0, 0), 1)
  assert.equal(c.treeAt(0, 0), 5)
  assert.deepEqual(c.waterAt(0, 0), [1, 0, 0])
})

test('outside terrain queries never wrap to adjacent map rows', () => {
  const grid = terrainGrid({ mapWidth:1, mapDepth:1 }, .01)
  const { nx, nz, rows, cols } = grid
  const mask = new Uint8Array(nx * nz).fill(1)
  const coverage = new Float32Array(rows * cols).fill(1)
  const { lakeAt, wetAt } = surfaceQueries(grid, () => true, [], mask, {coverage})
  const { treeAt } = classification(grid, mask, mask, [], mask)
  for (const [x,z] of [[-.6,0],[.6,0],[0,-.6],[0,.6]]) {
    assert.equal(lakeAt(x,z),false)
    assert.equal(wetAt(x,z),false)
    assert.equal(treeAt(x,z),0)
  }
  assert.equal(wetAt(.5,.5),true)
  assert.equal(lakeAt(-.5,-.5),true)
  assert.equal(treeAt(.499,0),1)
})
