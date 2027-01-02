import { T } from './math.js'
import { crown } from './overview.js'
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
  const box = new T.Box3(), corner = new T.Vector3()
  let mainCamera
  scene.traverse(mesh => {
    // Buildings also use only transform + tint. Cull their instances without
    // ever replacing their meshes with the simplified vegetation model.
    if (!mesh.isInstancedMesh || !mesh.instanceColor || mesh.count < 8 ||
        (!mesh.userData.plant && !mesh.name.startsWith('Biome ·'))) return
    const count = mesh.count
    const batch = { mesh, count, visible:count, bounds:new Float64Array(4 * count),
      box:new T.Box3(), previous:new T.Matrix4(), version:-1 }
    batches.push(batch)
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
    mesh.instanceColor.setUsage(T.DynamicDrawUsage)
    mesh.onBeforeRender = (_, scene, camera) => {
      mesh.count = camera === mainCamera ? batch.visible : count
    }
    mesh.onAfterRender = () => { mesh.count = count }
  })

  // In wide views the entire batch often lies within all six planes.
  function contains({ min, max }) {
    for (const plane of frustum.planes) {
      const n = plane.normal
      corner.set(n.x < 0 ? max.x : min.x, n.y < 0 ? max.y : min.y, n.z < 0 ? max.z : min.z)
      if (plane.distanceToPoint(corner) < 0) return false
    }
    return true
  }

  function inside(bounds, i) {
    sphere.center.fromArray(bounds, 4 * i)
    sphere.radius = bounds[4 * i + 3]
    return frustum.intersectsSphere(sphere)
  }

  function update(batch) {
    const { mesh, count, bounds, previous } = batch
    mesh.updateWorldMatrix(true, false)
    matrix.multiplyMatrices(view, mesh.matrixWorld)
    const geometry = mesh.geometry
    // Changing relief rescales the model, independently of its base position.
    if (geometry.attributes.position.version !== batch.version) {
      batch.version = geometry.attributes.position.version
      geometry.computeBoundingSphere()
      batch.box.makeEmpty()
      for (let i = 0; i < count; i++) {
        mesh.getMatrixAt(i, local)
        sphere.copy(geometry.boundingSphere).applyMatrix4(local)
        batch.box.union(sphere.getBoundingBox(box))
        sphere.center.toArray(bounds, 4 * i)
        bounds[4 * i + 3] = sphere.radius
      }
    } else if (previous.equals(matrix)) return
    previous.copy(matrix)
    frustum.setFromProjectionMatrix(matrix)
    if (contains(batch.box)) {
      batch.visible = count
      return
    }
    // Fill holes from the tail. Losing the first tree in a nearly full
    // view should move at most one other tree, not shift the entire grove.
    let visible = count, first = count, end = 0
    for (let i = 0; i < visible; i++) {
      if (inside(bounds, i)) continue
      do { visible-- } while (visible > i && !inside(bounds, visible))
      if (visible === i) break
      swap(bounds, i, visible, 4)
      swap(mesh.instanceMatrix.array, i, visible, 16)
      swap(mesh.instanceColor.array, i, visible, 3)
      if (first === count) {
        first = i
        end = visible + 1
      }
    }
    batch.visible = visible
    markRange(mesh.instanceMatrix, 16 * first, 16 * end)
    markRange(mesh.instanceColor, 3 * first, 3 * end)
  }

  // Spread the largest species over four bands instead of switching the
  // entire forest on the same frame. Hysteresis is per batch.
  const plants=batches.filter(b=>b.mesh.userData.plant).sort((a,b)=>b.count-a.count)
  plants.forEach((batch,i)=>{ batch.threshold=4.1+.42*(i%4) })
  return (camera,overview,spacing) => {
    let changed=false
    mainCamera = camera
    view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    for (const batch of batches) {
      const {mesh}=batch
      const proxy=mesh.userData.plant && (spacing>0
        ? spacing<batch.threshold-(batch.overview ? 0 : .62)
        : !!overview)
      if (proxy && !mesh.alternate && mesh.geometry.attributes.color) {
        mesh.alternate=crown(mesh.geometry)
        mesh.addEventListener('dispose',()=>mesh.alternate.dispose())
      }
      if (mesh.alternate && proxy!==!!batch.overview) {
        changed=true
        ;[mesh.geometry,mesh.alternate]=[mesh.alternate,mesh.geometry]
        mesh.boundingSphere=null
        batch.version=-1
        batch.overview=proxy
      }
      update(batch)
    }
    return changed
  }
}
