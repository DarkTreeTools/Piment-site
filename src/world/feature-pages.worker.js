import { featurePages } from './feature-pages.js'
import { waterField } from './water-field.js'

self.onmessage = ({ data: { triangles, width, height, bed, soil } }) => {
  const data = featurePages(triangles, width, height, (bed ? 3 : 2) + (soil ? 1 : 0))
  if (soil) {
    const { pixels, cols, rows } = soil
    const offset = data.length - 4*width*height
    for (let y=0; y<height; y++) {
      const row = Math.floor((y+.5)*rows/height)*cols
      for (let x=0; x<width; x++) {
        const src = 4*(row+Math.floor((x+.5)*cols/width))
        const dst = offset+4*(y*width+x)
        for (let c=0; c<4; c++) data[dst+c] = pixels[src+c]
      }
    }
  }
  if (bed) waterField(data, width, height, bed)
  self.postMessage(data, [data.buffer])
}
