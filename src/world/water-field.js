// One extra array layer, split horizontally into two maps. Only static bed
// attributes go here. Velocity, biome tint and suspended dye stay in riverInk.
export function waterField(target, width, height, { positions, hydro, colors, span }) {
  const w = width / 2, h = height
  const offset = 4 * width * height * 2
  const byte = t => Math.min(255, Math.max(0, Math.round(t)))
  for (let i = 0; i < positions.length; i += 9) {
    const ax = (positions[i] / span[0] + .5) * w, az = (positions[i+2] / span[1] + .5) * h
    const bx = (positions[i+3] / span[0] + .5) * w, bz = (positions[i+5] / span[1] + .5) * h
    const cx = (positions[i+6] / span[0] + .5) * w, cz = (positions[i+8] / span[1] + .5) * h
    const det = (bx-ax)*(cz-az) - (bz-az)*(cx-ax)
    if (Math.abs(det) < 1e-12) continue
    const x0 = Math.max(0,Math.floor(Math.min(ax,bx,cx))), x1 = Math.min(w,Math.ceil(Math.max(ax,bx,cx)))
    const z0 = Math.max(0,Math.floor(Math.min(az,bz,cz))), z1 = Math.min(h,Math.ceil(Math.max(az,bz,cz)))
    for (let z=z0; z<z1; z++) for (let x=x0; x<x1; x++) {
      const u = ((x+.5-ax)*(cz-az) - (z+.5-az)*(cx-ax))/det
      const v = ((z+.5-az)*(bx-ax) - (x+.5-ax)*(bz-az))/det
      if (Math.min(u,v,1-u-v) < -1e-7) continue
      const k = offset+4*(z*width+x), q = k+4*w
      for (let c=0; c<3; c++) {
        const a = i+c
        const tone = (1-u-v)*colors[a]+u*colors[a+3]+v*colors[a+6]
        const info = (1-u-v)*hydro[a]+u*hydro[a+3]+v*hydro[a+6]
        // The water shader saturates offshore distance at 480 metres.
        target[k+c] = byte(tone * (c ? 255 : 510))
        target[q+c] = byte(c ? 128+100*info : 63*info)
      }
      target[k+3] = target[q+3] = 255
    }
  }
}
