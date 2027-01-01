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
const lod = !!current.lod?.day
if (b.farClear) {
  assert.notEqual(b.farClear, b.farSediment, 'Suspended dye did not affect distant water')
  assert.equal(current.atlas.farClear, current.atlas.farSediment)
}
const views = [
  'day', 'clear', 'half', 'highOnly', 'noShadows', 'contourOnly', 'oblique',
  'wind', 'paused', 'calm', 'resumed', 'night', 'narrow',
]

assert.ok(baseline.falls.length > 0 && baseline.falls[0] > 35)
assert.deepEqual(current.falls, baseline.falls, 'Raw elevation or waterfall detection changed')
for (const view of views) {
  assert.match(a[view], /^[0-9a-f]{64}$/)
  assert.match(b[view], /^[0-9a-f]{64}$/)
  if (!lod) assert.equal(b[view], a[view], 'Changed RGBA pixels in ' + view)
  if (lod && view !== 'clear') {
    assert.match(baseline.atlas[view], /^[0-9a-f]{64}$/)
    assert.equal(current.atlas[view], baseline.atlas[view], 'Cloud or shadow atlas changed in ' + view)
  }
}
assert.equal(new Set(views.slice(0, 6).map(key => b[key])).size, 6, 'Missing coverage or shadow response')
assert.notEqual(b.oblique, b.wind, 'No cloud movement')
// During a zoom the ground keeps morphing even when the wind stops.
// Check the cloud pass itself until the terrain settles.
const animation = current.lod?.transition ? current.atlas : b
assert.equal(animation.wind, animation.paused, 'Pause changed the clouds')
assert.equal(animation.wind, animation.calm, 'Wind at zero changed the clouds')
if (current.lod?.transition) {
  assert.ok(current.lod.transition.moving > 0)
  assert.equal(current.atlas.transition, baseline.atlas.oblique)
  assert.notEqual(b.oblique, b.transition, 'No change during terrain interpolation')
  assert.notEqual(current.atlas.calm, current.atlas.resumed)
}
assert.notEqual(b.calm, b.resumed, 'Wind did not resume')
assert.notEqual(b.night, b.resumed, 'No night response')
assert.notEqual(b.night, b.narrow, 'No response to fade width')
assert.equal(b.panel, b.day, 'Opening diagnostics changed the image')
assert.equal(b.disabled, b.clear, 'Disabling clouds did not restore the clear image')
assert.equal(b.restored, b.day, 'Hiding diagnostics did not restore clouds')
if (lod) {
  if (current.lod.day.sdf) {
    const far = current.lod.day.sdf, near = current.lod.near.sdf
    assert.ok(far.roads > 0 && far.banks > 0 && far.saved > 0)
    assert.ok(near.roads < far.roads && near.banks < far.banks)
  }
  assert.ok(current.lod.day.saved > 0, 'No reduction on test route')
  for (const stats of Object.values(current.lod)) assert.ok(stats.maxError <= .48)
  assert.equal(current.atlas.restored, baseline.atlas.day)
  console.log('Cloud and shadow atlases match v0.40. Terrain stats:', current.lod.day, current.lod.oblique)
} else console.log('13 cloud views, 3 diagnostic controls and waterfall heights match v0.40.')
