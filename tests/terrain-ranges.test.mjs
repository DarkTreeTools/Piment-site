import test from 'node:test'
import assert from 'node:assert/strict'
import { BufferAttribute } from '../lib/three.core.js'
import { markRange } from '../src/engine/terrain-ranges.js'

test('an unchanged prefix and a shorter draw range require no transfer', () => {
  const a = new BufferAttribute(new Uint32Array(100), 1)
  markRange(a, 15, 15)
  assert.equal(a.version, 0)
  markRange(a, 12, 18)
  assert.deepEqual(a.updateRanges, [{ start:12, count:6 }])
})

test('off-camera edits are retained until the next upload', () => {
  const a = new BufferAttribute(new Uint32Array(100), 1)
  markRange(a, 30, 60)
  markRange(a, 12, 18)
  markRange(a, 57, 66)
  assert.deepEqual(a.updateRanges, [{ start:12, count:54 }])
  a.clearUpdateRanges()
  markRange(a, 24, 30)
  assert.deepEqual(a.updateRanges, [{ start:24, count:6 }])
})
