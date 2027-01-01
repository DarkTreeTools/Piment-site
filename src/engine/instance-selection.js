import { T } from './math.js'
import { markRange } from './terrain-ranges.js'

function swap(array, a, b, width) {
  const end = (a + 1) * width
  for (let i = a * width, j = b * width; i < end; i++, j++) {
    const t = array[i]
    array[i] = array[j]
    array[j] = t
  }
}

// One draw per model. The full buffer is always available to shadow cameras.
// Only the main camera (including its normal pass) uses the visible prefix.
export function createInstanceSelection(scene) {
  const batches = []
  const local = new T.Matrix4(), view = new T.Matrix4(), matrix = new T.Matrix4()
  const frustum = new T.Frustum(), sphere = new T.Sphere()
  let mainCamera
  scene.traverse(mesh => {
    if (!mesh.isInstancedMesh || !mesh.userData.plant || mesh.count < 8) return
    const count = mesh.count
    const batch = { mesh, count, visible:count, bounds:new Float64Array(4 * count),
      previous:new T.Matrix4(), version:-1 }
    batches.push(batch)
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
    mesh.instanceColor.setUsage(T.DynamicDrawUsage)
    mesh.onBeforeRender = (_, scene, camera) => {
      mesh.count = camera === mainCamera ? batch.visible : count
    }
    mesh.onAfterRender = () => { mesh.count = count }
  })

  function update(batch) {
    const { mesh, count, bounds, previous } = batch
    mesh.updateWorldMatrix(true, false)
    matrix.multiplyMatrices(view, mesh.matrixWorld)
    const geometry = mesh.geometry
    // Changing relief rescales the model, independently of its base position.
    if (geometry.attributes.position.version !== batch.version) {
      batch.version = geometry.attributes.position.version
      geometry.computeBoundingSphere()
      for (let i = 0; i < count; i++) {
        mesh.getMatrixAt(i, local)
        sphere.copy(geometry.boundingSphere).applyMatrix4(local)
        sphere.center.toArray(bounds, 4 * i)
        bounds[4 * i + 3] = sphere.radius
      }
    } else if (previous.equals(matrix)) return
    previous.copy(matrix)
    frustum.setFromProjectionMatrix(matrix)
    let visible = 0, first = count, end = 0
    for (let i = 0; i < count; i++) {
      sphere.center.fromArray(bounds, 4 * i)
      sphere.radius = bounds[4 * i + 3]
      if (!frustum.intersectsSphere(sphere)) continue
      if (i !== visible) {
        swap(bounds, visible, i, 4)
        swap(mesh.instanceMatrix.array, visible, i, 16)
        swap(mesh.instanceColor.array, visible, i, 3)
        first = Math.min(first, visible)
        end = i + 1
      }
      visible++
    }
    batch.visible = visible
    markRange(mesh.instanceMatrix, 16 * first, 16 * end)
    markRange(mesh.instanceColor, 3 * first, 3 * end)
  }

  return camera => {
    mainCamera = camera
    view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    for (const batch of batches) update(batch)
  }
}
