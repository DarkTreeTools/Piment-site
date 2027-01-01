import { featurePages } from './feature-pages.js'
import { waterField } from './water-field.js'

self.onmessage = ({ data: { triangles, width, height, bed } }) => {
  const data = featurePages(triangles, width, height, bed ? 3 : 2)
  if (bed) waterField(data, width, height, bed)
  self.postMessage(data, [data.buffer])
}
