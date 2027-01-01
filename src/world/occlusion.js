import { aoEnabled } from '../engine/context.js'
import { T } from '../engine/math.js'
import { replaceShader } from '../shaders.js'

export const contactSize = 1024

// Opposite samples cancel on a plane. The short baseline catches graded banks,
// the longer one picks up valleys. Distances use the actual grid aspect ratio.
export function terrainContacts(grid, cols, rows, width, depth, coverage) {
  const n = contactSize,
    data = new Uint8Array(n * n * 2)
  const dx = width / (cols - 1),
    dz = depth / (rows - 1),
    diagonal = Math.hypot(dx, dz)
  function concavity(k, r) {
    const center = 2 * grid[k]
    const x = Math.max(0, grid[k - r] + grid[k + r] - center) / dx
    const z = Math.max(0, grid[k - r * cols] + grid[k + r * cols] - center) / dz
    const a = r * (cols + 1),
      b = r * (cols - 1)
    const cross =
      (Math.max(0, grid[k - a] + grid[k + a] - center) + Math.max(0, grid[k - b] + grid[k + b] - center)) /
      diagonal
    return (x + z + cross) / (4 * r)
  }
  for (let j = 0; j < n; j++) {
    const row = Math.round(((j + 0.5) * (rows - 1)) / n)
    if (row < 1 || row >= rows - 1) continue
    for (let i = 0; i < n; i++) {
      const col = Math.round(((i + 0.5) * (cols - 1)) / n),
        k = row * cols + col
      if (col < 1 || col >= cols - 1 || coverage[k] > 0.345) continue
      const near = concavity(k, 1)
      const far = row >= 4 && row < rows - 4 && col >= 4 && col < cols - 4 ? concavity(k, 4) : 0
      data[2 * (j * n + i)] = Math.round(135 * (1 - 1 / (1 + 2 * near + far)))
    }
  }
  return data
}

// Keep deck footprints in green so water excludes vegetation and terrain AO.
export function deckContacts(data, decks, width, depth) {
  const n = contactSize,
    dx = width / n,
    dz = depth / n
  for (const path of decks) {
    const radius = Math.max(path.halfWidth * 1.8, 1.35 * Math.max(dx, dz))
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1],
        b = path[i],
        vx = b.x - a.x,
        vz = b.z - a.z
      const length2 = vx * vx + vz * vz
      if (!length2) continue
      const left = Math.max(0, Math.floor((Math.min(a.x, b.x) - radius) / dx + n / 2))
      const right = Math.min(n - 1, Math.floor((Math.max(a.x, b.x) + radius) / dx + n / 2))
      const top = Math.max(0, Math.floor((Math.min(a.z, b.z) - radius) / dz + n / 2))
      const bottom = Math.min(n - 1, Math.floor((Math.max(a.z, b.z) + radius) / dz + n / 2))
      for (let row = top; row <= bottom; row++)
        for (let col = left; col <= right; col++) {
          const x = (col + 0.5 - n / 2) * dx - a.x,
            z = (row + 0.5 - n / 2) * dz - a.z
          const t = Math.max(0, Math.min(1, (x * vx + z * vz) / length2))
          const weight = Math.max(0, 1 - ((x - t * vx) ** 2 + (z - t * vz) ** 2) / (radius * radius))
          const index = 2 * (row * n + col) + 1
          data[index] = Math.max(data[index], Math.round(224 * weight * weight * (3 - 2 * weight)))
        }
    }
  }
}

export function applyContacts(ground, water, data, width, depth) {
  const texture = new T.DataTexture(data, contactSize, contactSize, T.RGFormat)
  texture.magFilter = T.LinearFilter
  texture.minFilter = T.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  ground.geometry.addEventListener('dispose', () => texture.dispose())
  function attach(material, waterOnly) {
    const compile = material.onBeforeCompile,
      key = material.customProgramCacheKey()
    material.customProgramCacheKey = () => key + (waterOnly ? '-deckAO' : '-groundAO')
    material.onBeforeCompile = function (shader, renderer) {
      compile.call(this, shader, renderer)
      shader.uniforms.aoEnabled = aoEnabled
      shader.uniforms.contactMap = { value: texture }
      shader.uniforms.contactSpan = { value: new T.Vector2(width, depth) }
      shader.vertexShader =
        'varying vec2 contactPosition;\n' +
        replaceShader(
          shader.vertexShader,
          '#include <begin_vertex>',
          '#include <begin_vertex>\ncontactPosition=position.xz;',
        )
      shader.fragmentShader =
        'varying vec2 contactPosition;uniform bool aoEnabled; uniform sampler2D contactMap;uniform vec2 contactSpan;\n' +
        replaceShader(
          shader.fragmentShader,
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
 vec2 contacts=texture2D(contactMap,contactPosition/contactSpan+.5).rg;
 float occlusionWeight=${waterOnly ? 'contacts.g' : 'max(contacts.r,contacts.g)'};
 if(aoEnabled) reflectedLight.indirectDiffuse*=1.-vec3(.68,.62,.5)*occlusionWeight;`,
        )
    }
  }
  for (const material of [ground.material].flat()) attach(material, false)
  if (water) attach(water.material, true)
}
