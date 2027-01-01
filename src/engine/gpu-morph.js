import { state } from '../state.js'
import { T } from './math.js'
import { transitionTemplate, interpolate } from '../world/terrain-transition.js'
import { markRange } from './terrain-ranges.js'

// One immutable atlas for all three templates. Each node keeps its own
// samples so normals on opposite sides of a material seam stay distinct.
function terrainAtlas(root, source) {
  const caps = state.R?.capabilities
  if (caps && (caps.maxTextureSize < 4096 || !caps.maxVertexTextures)) return null
  const pos = source.position.array, normal = source.normal.array
  const groups = new Map()
  let length = 0
  function collect(node) {
    if (node.ids) {
      const n = node.n
      if (!groups.has(n)) groups.set(n, { template:transitionTemplate(n), nodes:[], axes:[new Map(), new Map()] })
      const { nodes, template, axes } = groups.get(n)
      nodes.push(node)
      const offset = length
      length += node.ids.length
      // X and Z depend only on the grid column and row. Compute them
      // once in double precision to preserve the CPU boundary positions.
      const axis = (map, c) => {
        const key = pos[node.ids[0]*3+c]
        if (!map.has(key)) {
          map.set(key, length)
          length += template.vertices.length
        }
        return map.get(key)
      }
      node.gpuOffsets = [offset, axis(axes[0],0), axis(axes[1],2), node.ids[0]]
    }
    for (const child of node.children) collect(child)
  }
  collect(root)
  // Integer instance offsets are exactly representable up to 2^24.
  if (!length || length > 4096*4096) return null
  const width = 4096, height = Math.ceil(length/width)
  const data = new Float32Array(width*height*4)
  for (const group of groups.values()) {
    const { nodes, template, axes } = group
    for (const { ids, gpuOffsets:[offset,x,z] } of nodes) {
      for (let i=0; i<ids.length; i++) {
        const k = 4*(offset+i), j = 3*ids[i]
        data[k] = pos[j+1]
        data[k+1] = normal[j]
        data[k+2] = normal[j+1]
        data[k+3] = normal[j+2]
      }
      for (let a=0; a<2; a++) {
        const c = a*2
        if (!axes[a].delete(pos[3*ids[0]+c])) continue
        for (let i=0; i<template.vertices.length; i++)
          data[4*((a ? z : x)+i)] = interpolate(pos,ids,template.vertices[i].coarse,c)
      }
    }
    delete group.axes
  }
  const texture = new T.DataTexture(data,width,height,T.RGBAFormat,T.FloatType)
  texture.needsUpdate = true
  return { texture, groups }
}

function deform(material, texture) {
  const compile = material.onBeforeCompile, key = material.customProgramCacheKey()
  material.customProgramCacheKey = () => key + '-terrain-morph-v1'
  material.onBeforeCompile = function(shader, renderer) {
    compile.call(this, shader, renderer)
    shader.uniforms.terrainSamples = { value:texture }
    shader.vertexShader = `
uniform highp sampler2D terrainSamples;
attribute vec4 patchData;
attribute vec3 parentIDs, childIDs, parentWeights, childWeights;
vec4 terrainFetch(int id) {
  return texelFetch(terrainSamples,ivec2(id & 4095,id >> 12),0);
}
vec4 terrainPoint(vec3 ids, vec3 weights) {
  ivec3 i = ivec3(ids) + int(patchData.x);
  return terrainFetch(i.x)*weights.x + terrainFetch(i.y)*weights.y + terrainFetch(i.z)*weights.z;
}
` + shader.vertexShader.replace('void main() {', `void main() {
  vec4 coarseSample = terrainPoint(parentIDs,parentWeights);
  vec4 fineSample = terrainPoint(childIDs,childWeights);
  vec4 sampleValue = coarseSample + (fineSample-coarseSample)*patchData.w;
  vec3 terrainPosition = vec3(terrainFetch(int(patchData.y)+gl_VertexID).x,
                              sampleValue.x,terrainFetch(int(patchData.z)+gl_VertexID).x);
  #define position terrainPosition
  #define normal sampleValue.yzw
`)
  }
  return material
}

export function createGpuMorph(scene, surface, root) {
  const source = surface.geometry.attributes
  const atlas = terrainAtlas(root,source)
  if (!atlas) return null
  const { texture, groups } = atlas
  const original = [surface.material].flat()[0]
  // Share the source shader hooks without serializing its texture metadata.
  const material = new T.MeshStandardMaterial().copy({ ...original, userData:{} })
  material.userData = { ...original.userData }
  material.onBeforeCompile = original.onBeforeCompile
  material.customProgramCacheKey = original.customProgramCacheKey.bind(original)
  deform(material,texture)
  const depth = deform(new T.MeshDepthMaterial({ depthPacking:T.RGBADepthPacking }),texture)
  const normals = deform(new T.MeshNormalMaterial({ side:T.DoubleSide,flatShading:original.flatShading }),texture)
  normals.allowOverride = false
  let wire
  const wireframe = base => {
    if (!wire) {
      wire = base.clone()
      wire.onBeforeCompile = base.onBeforeCompile
      deform(wire, texture)
    }
    return wire
  }
  material.addEventListener('dispose', () => { texture.dispose(); depth.dispose(); normals.dispose(); wire?.dispose() })
  for (const group of groups.values()) {
    const { nodes, template } = group
    const geometry = new T.InstancedBufferGeometry()
    const attr = (name,array,n,normalized=false) => {
      const a = new T.InstancedBufferAttribute(array,n,normalized).setUsage(T.DynamicDrawUsage)
      geometry.setAttribute(name,a)
      return a
    }
    group.patch = attr('patchData',new Float32Array(nodes.length*4),4)
    group.color = attr('color',new Uint8Array(nodes.length*3),3,true)
    group.finish = attr('soilFinish',new Uint8Array(nodes.length*2),2,true)
    for (const [name,side] of [['parent','coarse'],['child','fine']]) {
      const ids=[], weights=[]
      for (const vertex of template.vertices) {
        const {a,b,c,u,v,w} = vertex[side]
        ids.push(a,b,c)
        weights.push(u,v,w)
      }
      geometry.setAttribute(name+'IDs',new T.Float32BufferAttribute(ids,3))
      geometry.setAttribute(name+'Weights',new T.Float32BufferAttribute(weights,3))
    }
    geometry.setAttribute('position',new T.Float32BufferAttribute(new Float32Array(template.vertices.length*3),3))
    // Three chooses HAS_NORMAL and FLAT_SHADED from the geometry before
    // onBeforeCompile. Without this attribute the shadow normal bias is zero
    // on moving tiles. The shader replaces both attributes with atlas samples.
    const normals = new Float32Array(template.vertices.length * 3)
    for (let i = 1; i < normals.length; i += 3) normals[i] = 1
    geometry.setAttribute('normal', new T.Float32BufferAttribute(normals, 3))
    geometry.setIndex(new T.BufferAttribute(template.indices,1))
    geometry.boundingSphere = new T.Sphere(new T.Vector3(),Infinity)
    const mesh = group.mesh = new T.Mesh(geometry,material)
    mesh.name = 'Terrain · secteur'
    mesh.visible = mesh.frustumCulled = false
    mesh.renderOrder = surface.renderOrder
    mesh.customDepthMaterial = depth
    mesh.terrainWireframe = wireframe
    mesh.terrainTransition = true
    scene.add(mesh)
    // Once the complete atlas exists, only the source of the constant
    // colour and finish is needed. The CPU fallback keeps its original ids.
    for (const node of nodes) node.ids = null
    delete group.nodes
  }
  function begin() {
    for (const g of groups.values()) g.count = 0
  }
  function add(node,phase) {
    const g = groups.get(node.n), i = g.count++
    const [base,x,z,ref] = node.gpuOffsets
    g.patch.setXYZW(i,base,x,z,phase*phase*(3-2*phase))
    for (let j=0;j<3;j++) g.color.array[i*3+j] = source.color.array[ref*3+j]
    for (let j=0;j<2;j++) g.finish.array[i*2+j] = source.soilFinish.array[ref*2+j]
  }
  function finish() {
    let triangles = 0
    for (const {mesh,count,patch,color,finish} of groups.values()) {
      mesh.visible = count > 0
      if (!count) continue
      mesh.castShadow = surface.castShadow
      mesh.receiveShadow = surface.receiveShadow
      mesh.geometry.instanceCount = count
      triangles += count*mesh.geometry.index.count/3
      for (const a of [patch,color,finish]) markRange(a,0,count*a.itemSize)
    }
    return triangles
  }
  function normalPass(active) {
    for (const g of groups.values()) g.mesh.material = active ? normals : material
  }
  return { begin,add,finish,normalPass }
}
