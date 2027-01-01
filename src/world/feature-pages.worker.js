import { featurePages } from './feature-pages.js'
import { waterField } from './water-field.js'

self.onmessage = ({ data: { triangles, width, height, bed, soil } }) => {
  const layers = bed ? 3 : 2
  const data = featurePages(triangles, width, height, layers + (soil?.layers ?? 0))
  // Keep one pair of texels per source cell even when SDF resolution differs.
  if (soil) data.set(soil.pixels, layers*4*width*height)
  if (bed) waterField(data, width, height, bed)
  self.postMessage(data, [data.buffer])
}
