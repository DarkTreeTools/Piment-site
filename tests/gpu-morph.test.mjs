import { state } from '../src/state.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { T } from '../src/engine/math.js'
import { createGpuMorph } from '../src/engine/gpu-morph.js'
import { transitionTemplate } from '../src/world/terrain-transition.js'

function sample() {
  const scene = new T.Scene(), g = new T.BufferGeometry()
  const positions = [], normals = []
  for (let z=0;z<=16;z++) for (let x=0;x<=16;x++) {
    positions.push(x, x*z/32, z)
    normals.push(0,1,0)
  }
  g.setAttribute('position', new T.Float32BufferAttribute(positions,3))
  g.setAttribute('normal', new T.Float32BufferAttribute(normals,3))
  g.setAttribute('color', new T.Uint8BufferAttribute(new Uint8Array(289*3).fill(127),3,true))
  g.setAttribute('soilFinish', new T.Uint8BufferAttribute(new Uint8Array(289*2).fill(93),2,true))
  const surface = new T.Mesh(g,new T.MeshStandardMaterial({ vertexColors:true }))
  const children = [4,8,16].map(n => ({ n, children:[],
    ids:Int32Array.from({length:(n+1)**2},(_,i)=>Math.floor(i/(n+1))*17+i%(n+1)) }))
  const morph = createGpuMorph(scene,surface,{children})
  return { morph,scene,children,surface }
}

test('GPU batches preserve topology, interpolation and material attributes at all sizes',()=>{
  const { morph,scene,children,surface } = sample()
  surface.castShadow = true
  morph.begin()
  for (const node of children) morph.add(node,.25)
  assert.equal(morph.finish(),children.reduce((s,n)=>s+transitionTemplate(n.n).indices.length/3,0))
  for (const [i,mesh] of scene.children.entries()) {
    const g = mesh.geometry
    assert.ok(mesh.visible && mesh.castShadow)
    assert.equal(g.instanceCount,1)
    assert.deepEqual(g.index.array,transitionTemplate(children[i].n).indices)
    assert.equal(g.attributes.patchData.getW(0),.15625)
    assert.equal(g.attributes.soilFinish.array[0],93)
    assert.equal(g.attributes.color.array[0],127)
  }
  morph.begin()
  assert.equal(morph.finish(),0)
  assert.ok(scene.children.every(o=>!o.visible))
})

test('color, depth and AO use the same vertex deformation and release the shared atlas',()=>{
  const { scene,morph }=sample()
  const mesh=scene.children[0], color=mesh.material
  morph.normalPass(true)
  const normal=mesh.material
  assert.equal(normal.allowOverride,false)
  morph.normalPass(false)
  assert.equal(mesh.material,color)
  let atlas
  for(const [key,m] of [['standard',color],['depth',mesh.customDepthMaterial],['normal',normal]]){
    const shader={uniforms:{},vertexShader:T.ShaderLib[key].vertexShader}
    m.onBeforeCompile(shader)
    assert.match(shader.vertexShader,/vec3 terrainPosition/)
    atlas ??= shader.uniforms.terrainSamples.value
    assert.equal(shader.uniforms.terrainSamples.value,atlas)
  }
  let disposed=false
  atlas.addEventListener('dispose',()=>{disposed=true})
  color.dispose()
  assert.ok(disposed)
})

test('GPU normals follow the shading mode in both passes', () => {
  const {scene,morph}=sample()
  for (const mesh of scene.children) {
    assert.equal(mesh.material.flatShading, false)
    const { normal, position } = mesh.geometry.attributes
    assert.equal(normal.count, position.count)
    assert.equal(normal.itemSize, 3)
  }
  morph.normalPass(true)
  for (const mesh of scene.children) assert.equal(mesh.material.flatShading,false)
})

test('only the GPU path releases the temporary per-patch source grids', t => {
  const original = state.R
  t.after(() => { state.R = original })
  const gpu = sample()
  for (const child of gpu.children) {
    assert.equal(child.ids, null)
    assert.equal(child.gpuOffsets[3], 0)
  }
  state.R = {capabilities:{maxTextureSize:2048, maxVertexTextures:1}}
  const cpu = sample()
  assert.equal(cpu.morph, null)
  for (const child of cpu.children) assert.equal(child.ids.length,(child.n+1)**2)
})
