import { createGrading } from './grading.js'
import { T } from './math.js'

// Three r188 compose la scène en lumière linéaire, puis applique AgX et sRGB une seule fois.
export const gradedRenderers = new WeakSet()

export function createRenderer() {
  const canvas = document.createElement('canvas')
  const options = { alpha: true, antialias: true }
  const context = canvas.getContext('webgl2', options)
  const hdr = !!(
    context?.getExtension('EXT_color_buffer_float') || context?.getExtension('EXT_color_buffer_half_float')
  )
  const renderer = new T.WebGLRenderer({
    ...options,
    canvas,
    context,
    outputBufferType: hdr ? T.HalfFloatType : T.UnsignedByteType,
  })
  renderer.outputColorSpace = T.SRGBColorSpace
  renderer.toneMapping = hdr ? T.AgXToneMapping : T.NoToneMapping
  if (hdr) {
    renderer.setEffects([createGrading()])
    gradedRenderers.add(renderer)
  }
  return renderer
}

// Légère compensation à faible hauteur solaire, sans éclaircir la nuit.
export function solarExposure(altitude) {
  const daylight = T.MathUtils.smoothstep(altitude, -7, 5)
  const highSun = T.MathUtils.smoothstep(altitude, 5, 45)
  return 1 + 0.62 * daylight - 0.52 * highSun
}
