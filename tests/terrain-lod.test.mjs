import test from 'node:test'
import assert from 'node:assert/strict'
import { sectorLOD } from '../src/engine/terrain-lod.js'
import { transitionTemplate, interpolate } from '../src/world/terrain-transition.js'

function fixture(n, skip = () => false, height = () => 0, grouped = true, morph = null) {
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
  const tree = sectorLOD(geometry, cells.length, { cols: size, rows: size, mapWidth: n, mapDepth: n }, morph)
  const select = (distance, scale = 1, dt = 0) => tree.select({ 2: 0, 6: scale, 10: 0, 14: -distance }, scale, 100, .1, dt)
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

for (const n of [4, 8, 16]) test('shared overlay covers the entire ' + n + ' patch exactly once', () => {
  const { vertices, indices } = transitionTemplate(n)
  const ids = Array.from({ length: (n + 1) ** 2 }, (_, k) => k)
  const values = ids.flatMap(k => [k % (n + 1), Math.sin(k), Math.floor(k / (n + 1))])
  const edges = new Set()
  let area = 0
  for (const p of vertices) {
    for (const weights of [p.coarse, p.fine]) {
      assert.ok(Math.min(weights.u, weights.v, weights.w) > -1e-9)
      assert.ok(Math.abs(interpolate(values, ids, weights, 0) - p.x) < 1e-8)
      assert.ok(Math.abs(interpolate(values, ids, weights, 2) - p.z) < 1e-8)
    }
    if (p.x === 0 || p.x === n || p.z === 0 || p.z === n)
      assert.ok(Math.abs(interpolate(values, ids, p.coarse, 1) - interpolate(values, ids, p.fine, 1)) < 1e-8)
  }
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3)
    const x = vertices[a], y = vertices[b], z = vertices[c]
    const twice = (y.z - x.z) * (z.x - x.x) - (y.x - x.x) * (z.z - x.z)
    assert.ok(twice > 0)
    area += twice / 2
    for (const [u, v] of [[a,b],[b,c],[c,a]]) {
      if (!edges.delete(v + '/' + u)) {
        assert.ok(!edges.has(u + '/' + v))
        edges.add(u + '/' + v)
      }
    }
  }
  assert.ok(Math.abs(area - n * n) < 1e-7)
  assert.equal(edges.size, n * 4)
  assert.ok(indices.length <= vertices.length * 6)
})

test('a camera cut restores close detail without waiting for a second frame', () => {
  const { tree, select, validate } = fixture(16, undefined, (x,z) => x === 5 && z === 5 ? .25 : 0, true,
    { add() { assert.fail('unexpected intermediate surface') } })
  select(100)
  select(3, 1, 0)
  assert.equal(tree.stats.saved, 0)
  assert.equal(tree.stats.maxError, 0)
  validate()
})

for (const hz of [30, 60, 120]) test('reversible transitions settle at ' + hz + ' Hz', () => {
  const phases = []
  const { tree, select, validate } = fixture(16, undefined, undefined, true, {
    add(node, phase) { phases.push([node.n, phase]) },
  })
  select(100)
  for (let i = 0; i < 30; i++) {
    phases.length = 0
    select(20, 1, 90)
    select(100, 1, 45)
    assert.deepEqual(phases, [[16, .5], [16, .25]])
    select(100, 1, 45)
    assert.equal(tree.stats.saved, 448)
  }
  for (const distance of [20, 100]) {
    for (let i = 0; i < hz; i++) select(distance, 1, 1000 / hz)
    assert.equal(tree.stats.moving, 0)
    assert.equal(tree.stats.saved, distance === 20 ? 0 : 448)
    validate()
  }
})
