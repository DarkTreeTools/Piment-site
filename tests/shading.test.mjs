import test from 'node:test'
import assert from 'node:assert/strict'
import { state } from '../src/state.js'
import { mapLights } from '../src/engine/context.js'
import { T } from '../src/engine/math.js'
import { alignMapShadows } from '../src/engine/shadows.js'

test('unified shadows restore fixed projections and bias after switching from legacy', t => {
  const original = state.R
  t.after(() => { state.R = original; mapLights.length = 0 })
  state.R = { shadowMap:{needsUpdate:true} }
  for (let i=0; i<3; i++) mapLights.push(new T.DirectionalLight())
  const focus = new T.Vector3(1,2,3)
  function sample() {
    alignMapShadows(focus)
    return mapLights.map(({shadow}) => [
      ...shadow.camera.projectionMatrix.elements, shadow.bias, shadow.normalBias, shadow.radius,
    ])
  }
  const baseline = sample()
  alignMapShadows(focus,20)
  assert.notEqual(mapLights[0].shadow.camera.right,.35)
  assert.deepEqual(sample(),baseline)
  state.R.shadowMap.needsUpdate = false
  sample()
  assert.equal(state.R.shadowMap.needsUpdate,false)
  focus.x += 1
  sample()
  assert.equal(state.R.shadowMap.needsUpdate,true)
})
