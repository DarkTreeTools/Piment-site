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
