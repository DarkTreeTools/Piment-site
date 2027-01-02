import test from 'node:test'
import assert from 'node:assert/strict'
import { T } from '../src/engine/math.js'
import { createInstanceSelection } from '../src/engine/instance-selection.js'

function grove(count) {
  const scene = new T.Group()
  const mesh = new T.InstancedMesh(new T.BoxGeometry(.5, 1, .5), new T.MeshBasicMaterial(), count)
  mesh.name = 'Biome · sapin'
  mesh.userData.plant = true
  const matrix = new T.Matrix4()
  for (let i=0; i<count; i++) {
    matrix.makeRotationY(i / 3).setPosition(i % 16, i % 4, i >> 4)
    mesh.setMatrixAt(i, matrix)
    mesh.setColorAt(i, new T.Color(i / 256, .5, 1))
  }
  scene.add(mesh)
  return { scene, mesh, select:createInstanceSelection(scene) }
}

test('main view and normal pass keep the same instances while shadow cameras keep all', () => {
  const {scene, mesh, select} = grove(256)
  const camera = new T.OrthographicCamera(-2, 2, 2, -2, .1, 30)
  const light = new T.OrthographicCamera()
  const frustum = new T.Frustum()
  const matrix = new T.Matrix4(), transform = new T.Matrix4(), sphere = new T.Sphere()
  const color = new T.Color()
  for (const [x,scale] of [[11,1], [3,2], [9,4], [40,1], [8,1]]) {
    camera.position.set(x,10,9)
    camera.lookAt(x,0,8)
    camera.updateMatrixWorld()
    scene.scale.y=scale
    mesh.geometry.scale(1,1/scale,1)
    mesh.boundingSphere=null
    select(camera)
    const version=mesh.instanceMatrix.version
    select(camera)
    assert.equal(mesh.instanceMatrix.version,version)
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(mesh.matrixWorld))
    const expected=new Set(), all=new Set()
    for(let j=0;j<256;j++){
      mesh.getMatrixAt(j, transform)
      mesh.getColorAt(j, color)
      const id=transform.elements[12]+16*transform.elements[14]
      assert.equal(color.r,id/256)
      all.add(id)
      if(frustum.intersectsSphere(sphere.copy(mesh.geometry.boundingSphere).applyMatrix4(transform))) expected.add(id)
    }
    assert.equal(all.size,256)
    for(const pass of [camera,camera,light]){
      mesh.onBeforeRender(null,scene,pass)
      const ids=new Set()
      for(let j=0;j<mesh.count;j++) {
        mesh.getColorAt(j,color)
        ids.add(color.r*256)
      }
      assert.deepEqual(ids,pass===camera?expected:all)
      mesh.onAfterRender()
      assert.equal(mesh.count,256)
    }
  }
})

test('one tree leaving a full batch swaps at most one pair', () => {
  const { mesh, select } = grove(128)
  const m = new T.Matrix4()
  mesh.setMatrixAt(0, m.makeTranslation(-50, 0, 0))
  const colors = mesh.instanceColor.array.slice()
  const camera = new T.OrthographicCamera(-20, 20, 20, -20, .1, 50)
  camera.position.set(0, 0, 20)
  camera.updateMatrixWorld()
  select(camera)
  mesh.onBeforeRender(null, null, camera)
  assert.equal(mesh.count, 127)
  mesh.onAfterRender()
  assert.equal(mesh.count, 128)
  const changed = colors.reduce((n, v, i) => n + (v !== mesh.instanceColor.array[i]), 0)
  assert.equal(changed, 2)
})

test('building batches retain the original model and restore shadow visibility',()=>{
  const {scene,mesh}=grove(64)
  mesh.userData.plant=false
  mesh.name='Biome · maison'
  const original=mesh.geometry, select=createInstanceSelection(scene)
  const camera=new T.OrthographicCamera(-2,2,2,-2,.1,50)
  camera.position.set(0,0,20)
  camera.updateMatrixWorld()
  select(camera,32,1)
  mesh.onBeforeRender(null,scene,camera)
  assert.ok(mesh.count>0 && mesh.count<64)
  assert.equal(mesh.geometry,original)
  mesh.onAfterRender()
  assert.equal(mesh.count,64)
})

test('forest refinement has independent bands with a stable return margin',()=>{
  const scene=new T.Group()
  const batches=[64,48,32,16].map(n=>grove(n).mesh)
  for (const mesh of batches) {
    const n=mesh.geometry.attributes.position.count
    mesh.geometry.setAttribute('color',new T.Float32BufferAttribute(new Float32Array(3*n).fill(1),3))
    scene.add(mesh)
  }
  const originals=batches.map(m=>m.geometry)
  const select=createInstanceSelection(scene), camera=new T.OrthographicCamera()
  const detailed=()=>batches.filter((mesh,i)=>mesh.geometry===originals[i]).length
  assert.equal(select(camera,32,1),true)
  assert.equal(detailed(),0)
  assert.equal(select(camera,32,4.25),true)
  assert.equal(detailed(),1)
  assert.equal(select(camera,32,3.9),false)
  assert.equal(detailed(),1)
  assert.equal(select(camera,32,5.6),true)
  assert.equal(detailed(),4)
  assert.equal(select(camera,32,3),true)
  assert.equal(detailed(),0)
})
