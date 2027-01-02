import { packSoil } from '../world/unified-tree.js'
import { T } from './math.js'
import { replaceShader } from '../shaders.js'
import { featureProfiles } from '../world/feature-profiles.js'

function generate(triangles, width, height, signal, bed, soil) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../world/feature-pages.worker.js?v=28686ac4a3db', import.meta.url), { type: 'module' })
    function close() {
      signal.removeEventListener('abort', cancel)
      worker.terminate()
    }
    function cancel() { close(); reject(signal.reason) }
    worker.onmessage = e => { close(); resolve(e.data) }
    worker.onerror = e => { close(); reject(new Error(e.message || 'SDF worker')) }
    signal.addEventListener('abort', cancel, { once: true })
    worker.postMessage({ triangles, width, height, bed, soil }, soil ? [triangles.buffer, soil.pixels.buffer] : [triangles.buffer])
  })
}

function maskMaterial(mat, texture, span, wet, bank = false, palette = null) {
  const compile = mat.onBeforeCompile
  mat.customProgramCacheKey = () => 'piment-feature-' + (palette ? 'palette-' + palette.layers + '-' : '') + (wet ? 'water' : bank ? 'bank' : 'road')
  mat.onBeforeCompile = function (s, renderer) {
    compile.call(this, s, renderer)
    s.uniforms.featureField = { value: texture }
    s.uniforms.featureSpan = { value: span }
    s.vertexShader = 'varying vec2 featureUV; uniform vec2 featureSpan;\n' +
      replaceShader(s.vertexShader, '#include <begin_vertex>',
        '#include <begin_vertex>\nfeatureUV=position.xz/featureSpan+.5;')
    const field = `varying vec2 featureUV; uniform highp sampler2DArray featureField;
`
    const coverageShader = `
 vec2 fp = featureUV * vec2(textureSize(featureField,0).xy);
 float footprint = max(length(dFdx(fp)), length(dFdy(fp)));
 vec4 dist = (textureLod(featureField,vec3(featureUV,0.),0.)-.5)*8.;
 // Integrate the footprint in screen space. A single isotropic mip
 // washes out thin roads and rounds off the inside of river bends.
 vec2 du = dFdx(featureUV)*.25, dv = dFdy(featureUV)*.25;
 float level = max(0.,log2(max(.001,footprint)) - 1.3);
 vec4 coverage = .25*(
    textureLod(featureField,vec3(featureUV+du+dv,1.),level)
   +textureLod(featureField,vec3(featureUV-du+dv,1.),level)
   +textureLod(featureField,vec3(featureUV+du-dv,1.),level)
   +textureLod(featureField,vec3(featureUV-du-dv,1.),level));
 float aa = max(.38, .55*footprint);
 vec4 feature = mix(1.-smoothstep(vec4(-aa),vec4(aa),dist),coverage,smoothstep(.8,2.,footprint));
 // Keep sub-texel channels continuous when magnifying the coverage map.
 // Apply the same threshold on both sides of the water/ground cut.
 feature.r=max(feature.r,smoothstep(.06,.36,coverage.r)*(1.-smoothstep(.6,1.4,footprint)));
 ${wet ? 'if(feature.r < .5) discard;' : `
 ${bank ? 'if(feature.r >= .5) discard;' : 'feature.r = 0.;'}
 vec3 roadWeight = vec3(max(0.,feature.g-feature.b),max(0.,feature.b-feature.a),feature.a);
`}
`
    const paint = wet ? '' : `
 // Blend subpixel paint in perceptual space before lighting.
 vec3 featureBase = sqrt(max(diffuseColor.rgb,vec3(0.))) * (1.-feature.g)
   + sqrt(vec3(.246,.191,.122))*roadWeight.x + sqrt(vec3(.791,.730,.565))*roadWeight.y
   + sqrt(vec3(.065,.076,.098))*roadWeight.z;
 featureBase *= featureBase;
 diffuseColor.rgb=mix(featureBase,vec3(.035,.224,.297),feature.r);`
    if (!palette) {
      s.fragmentShader = field + replaceShader(s.fragmentShader, '#include <color_fragment>',
        '#include <color_fragment>\n' + coverageShader + paint)
      return
    }
    // The original ground shader is already at the fragment sampler limit.
    // Replace its habitat mask with the exact cell label from the array.
    const sample = `
 ivec2 gridSize = ivec2(naturalGrid)*2;
 ivec2 ij = clamp(ivec2(featureUV*vec2(gridSize)),ivec2(0),gridSize-1);
 int address = 2*(ij.y*gridSize.x+ij.x);
 ivec3 dims = textureSize(featureField,0);
 int line = address/dims.x;
 ivec3 tile = ivec3(address%dims.x,line%dims.y,dims.z-${palette.layers}+line/dims.y);
 vec4 groundCell = texelFetch(featureField,tile,0);
 vec4 groundMeta = texelFetch(featureField,tile+ivec3(1,0,0),0);
 if(groundCell.a>0.) diffuseColor.rgb=groundCell.rgb;
 vec2 localFinish=groundCell.a>0. ? vec2(groundCell.a,groundMeta.r) : vec2(1.,.84);
`
    const frag = replaceShader(s.fragmentShader, '#include <color_fragment>', '#include <color_fragment>\n'+sample)
    // Paint only after the natural, farm, town and quarry layers.
    s.fragmentShader = field + replaceShader(frag, '#include <metalnessmap_fragment>',
      '#include <metalnessmap_fragment>\n'+coverageShader+paint)
  }
  return mat
}

export async function prepareFeatureMask(hd, water, grid, ink, signal) {
  const { landIds, waterIds, regions, triangles } =
    featureProfiles(hd.geometry, water?.geometry, grid, hd.userData.dryCount)
  if (!regions.length) return null
  const { soil, bank, river, width, height } = await featureMaterials(hd, water, grid, ink, triangles, signal)
  const { mapWidth: w, mapDepth: d, cols, rows } = grid
  return legacyRegions({ landIds, waterIds, regions, soil, bank, river, width, height, w, d, cols, rows })
}

export async function featureMaterials(hd, water, grid, ink, triangles, signal, pixels) {
  const { mapWidth: w, mapDepth: d, cols, rows } = grid
  const scale = Math.min(4, 2048 / Math.max(cols - 1, rows - 1))
  const width = 2 * Math.ceil((cols - 1) * scale / 2), height = Math.round((rows - 1) * scale)
  const attr = water?.geometry.attributes
  const bed = attr && { positions: attr.position.array, colors: attr.color.array, hydro: attr.hydro.array, span:[w,d] }
  const ground = [hd.material].flat()[0]
  const palette = pixels && packSoil(pixels, ground.userData.mask.image.data, grid, width, height)
  const data = await generate(triangles, width, height, signal, bed, palette)
  const texture = new T.DataArrayTexture(data, width, height, (bed ? 3 : 2) + (palette?.layers ?? 0))
  texture.generateMipmaps = true
  texture.minFilter = T.LinearMipmapLinearFilter
  texture.magFilter = T.LinearFilter
  texture.needsUpdate = true
  hd.geometry.addEventListener('dispose', () => texture.dispose())
  const span = new T.Vector2(w, d)
  const soil = new T.MeshStandardMaterial({
    vertexColors: true, side: T.DoubleSide, roughness: .84, flatShading: true,
  })
  const bank = soil.clone()
  if (palette) for (const mat of [soil,bank]) {
    mat.userData.soilFinish = true
    mat.userData.featureSoil = true
    mat.onBeforeCompile = ground.onBeforeCompile
  }
  maskMaterial(soil, texture, span, false, false, palette)
  maskMaterial(bank, texture, span, false, true, palette)
  let river
  if (water) {
    // Reuse the original compile hook, including deck contacts, foam, HDR
    // and the very same live current texture updated by viewer.renderMap.
    river = water.material.clone()
    river.onBeforeCompile = water.material.onBeforeCompile
    river.defines = { ...water.material.defines, FEATURE_BED: 1 }
    maskMaterial(river, texture, span, true)
  }
  return { soil, bank, river, width, height }
}

function legacyRegions({ landIds, waterIds, regions, soil, bank, river, width, height, w, d, cols, rows }) {
  const parts = []
  for (const region of regions) {
    const geometry = new T.BufferGeometry()
    geometry.setAttribute('position', new T.Float32BufferAttribute(region.points, 3))
    geometry.setAttribute('color', new T.Uint8BufferAttribute(region.colors, 3, true))
    geometry.setIndex(region.indices)
    geometry.computeVertexNormals()
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    region.sphere = geometry.boundingSphere
    region.reduced = region.indices.length / 3 * (region.wet ? 2 : 1)
    function add(g, mat, isWater) {
      const mesh = new T.Mesh(g, mat)
      mesh.name = isWater ? 'Eau Â· secteur' : 'Terrain Â· secteur'
      mesh.userData.water = isWater
      mesh.featureRegion = region
      mesh.featureFar = true
      parts.push(mesh)
    }
    add(geometry, region.wet ? bank : soil, false)
    if (region.wet) {
      const pool = new T.BufferGeometry()
      pool.setIndex(geometry.index)
      pool.setAttribute('position', geometry.attributes.position)
      pool.setAttribute('normal', geometry.attributes.normal)
      pool.setAttribute('color', new T.Float32BufferAttribute(region.tones, 3))
      pool.setAttribute('hydro', new T.Float32BufferAttribute(region.hydro, 3))
      pool.boundingBox = geometry.boundingBox
      pool.boundingSphere = geometry.boundingSphere
      add(pool, river, true)
    }
    region.points = region.colors = region.indices = region.tones = region.hydro = null
  }
  const stats = { roads: 0, banks: 0, saved: 0, width, height }
  const cell = Math.max(w / (cols - 1), d / (rows - 1))
  function update(view, focal, vertical) {
    const m = view.elements
    let changed = false
    stats.roads = stats.banks = stats.saved = 0
    for (const region of regions) {
      const { center: p, radius } = region.sphere
      const depth = -(m[2]*p.x + m[6]*p.y + m[10]*p.z + m[14]) - radius * Math.max(1, vertical)
      const far = depth > 0 && cell * focal / depth < (region.far ? 1.45 : 1.1)
        && region.relief * vertical * focal / depth < (region.far ? .48 : .36)
      if (region.far !== far) changed = true
      region.far = far
      if (far) {
        stats.roads += region.roads
        if (region.wet) stats.banks += region.count
        stats.saved += region.original - region.reduced
      }
    }
    return changed
  }
  return { landIds, waterIds, regions, parts, stats, update }
}
