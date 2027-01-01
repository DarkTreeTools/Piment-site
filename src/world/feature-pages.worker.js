import { featurePages } from './feature-pages.js'

self.onmessage = ({ data: { triangles, width, height } }) => {
  const data = featurePages(triangles, width, height)
  self.postMessage(data, [data.buffer])
}
