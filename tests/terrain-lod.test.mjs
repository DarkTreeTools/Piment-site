import test from 'node:test'
import assert from 'node:assert/strict'
import { sectorLOD } from '../src/engine/terrain-lod.js'

function fixture(n, skip = () => false, height = () => 0, grouped = true) {
  const size = n + 1, positions = [], cells = []
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) {
    positions.push(x - n / 2, height(x, z), z - n / 2)
    if (x < n && z < n && !skip(x, z)) {
      const i = z * size + x
      cells.push(i, i + size, i + 1, i + 1, i + size, i + size + 1)
    }
  }
  const range = { start: 0, count: cells.length + 3 }
  const index = {
    array: Uint32Array.from([...cells, 8, 4, 1]), count: cells.length + 3,
    clearUpdateRanges() {}, addUpdateRange() {},
  }
  const geometry = {
    attributes: {
      position: { array: Float32Array.from(positions) },
      color: { array: new Uint8Array(positions.length) },
      soilFinish: { array: new Uint8Array(size * size * 2) },
    },
    groups: grouped ? [range] : [], index,
    setDrawRange(start, count) { Object.assign(range, { start, count }) },
  }
  const tree = sectorLOD(geometry, cells.length, { cols: size, rows: size, mapWidth: n, mapDepth: n })
  const select = (distance, scale = 1) => tree.select({ 2: 0, 6: scale, 10: 0, 14: -distance }, scale, 100, .1)
  function validate() {
    const end = range.start + range.count
    assert.equal(end, index.count)
    assert.deepEqual([...index.array.slice(-3)], [8, 4, 1])
    const triangles = index.array.subarray(range.start, end - 3)
    let area = 0
    const boundary = arr => {
      const edges = new Set()
      for (let k = 0; k < arr.length; k += 3) {
        const a = arr[k], b = arr[k + 1], c = arr[k + 2]
        const twice = (b % size - a % size) * (Math.floor(c / size) - Math.floor(a / size))
          - (c % size - a % size) * (Math.floor(b / size) - Math.floor(a / size))
        assert.ok(twice < 0)
        if (arr === triangles) area -= twice / 2
        for (const [u, v] of [[a,b],[b,c],[c,a]]) {
          if (!edges.delete(v + '/' + u)) {
            assert.ok(!edges.has(u + '/' + v))
            edges.add(u + '/' + v)
          }
        }
      }
      return edges
    }
    assert.deepEqual(boundary(triangles), boundary(cells))
    assert.equal(area, cells.length / 6)
  }
  return { tree, select, validate }
}

test('16-cell planar patch reduces 512 triangles to 64 and restores the full grid', () => {
  const { tree, select, validate } = fixture(16)
  assert.ok(select(100))
  assert.equal(tree.stats.saved, 448)
  validate()
  assert.equal(select(100), false)
  assert.equal(select(40), false)
  assert.ok(select(20))
  assert.equal(tree.stats.saved, 0)
  validate()
  assert.equal(select(40), false)
  assert.ok(select(100))
  validate()
})

test('irregular dry mask and partial tiles retain all interior and exterior edges', () => {
  const { tree, select, validate } = fixture(37, (x, z) => x === z || x + z > 58, () => 0, false)
  for (const depth of [10, 80, 25, 150]) {
    select(depth)
    validate()
  }
  assert.ok(tree.stats.saved > 0)
})

test('projected error responds to exaggeration and protects a local peak', () => {
  const { tree, select, validate } = fixture(16, undefined, (x,z) => x === 5 && z === 5 ? .25 : 0)
  select(100)
  assert.equal(tree.stats.nodes, 1)
  select(100, 4)
  assert.ok(tree.stats.nodes > 1)
  assert.ok(tree.stats.maxError <= .48)
  validate()
})
