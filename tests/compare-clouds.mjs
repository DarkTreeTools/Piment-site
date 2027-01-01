// Both runs must use the same renderer, viewport and browser version.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const [baselinePath, currentPath] = process.argv.slice(2)
assert.ok(baselinePath && currentPath, 'node tests/compare-clouds.mjs reference.json candidate.json')
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const baseline = read(baselinePath)
const current = read(currentPath)
const { frames: a } = baseline
const { frames: b } = current
const views = [
  'day', 'clear', 'half', 'highOnly', 'noShadows', 'contourOnly', 'oblique',
  'wind', 'paused', 'calm', 'resumed', 'night', 'narrow',
]

assert.ok(baseline.falls.length > 0 && baseline.falls[0] > 35)
assert.deepEqual(current.falls, baseline.falls, 'Raw elevation or waterfall detection changed')
for (const view of views) {
  assert.match(a[view], /^[0-9a-f]{64}$/)
  assert.equal(b[view], a[view], 'Changed RGBA pixels in ' + view)
}
assert.equal(new Set(views.slice(0, 6).map(key => b[key])).size, 6, 'Missing coverage or shadow response')
assert.notEqual(b.oblique, b.wind, 'No cloud movement')
assert.equal(b.wind, b.paused, 'Pause changed the image')
assert.equal(b.wind, b.calm, 'Wind at zero changed the image')
assert.notEqual(b.calm, b.resumed, 'Wind did not resume')
assert.notEqual(b.night, b.resumed, 'No night response')
assert.notEqual(b.night, b.narrow, 'No response to fade width')
assert.equal(b.panel, a.day, 'Opening diagnostics changed the image')
assert.equal(b.disabled, a.clear, 'Disabling clouds did not restore the clear image')
assert.equal(b.restored, a.day, 'Hiding diagnostics did not restore clouds')
console.log('13 cloud views, 3 diagnostic controls and waterfall heights match v0.40.')
