// Run in the synthetic import page with reduced motion. The renderer should
// redraw the same view after a context reset without changing the camera.
module.exports = async function checkRecovery() {
  const {state} = window.piment
  const {draw, mapLights} = await import('/src/ui/viewer.js')
  const canvas = state.R.domElement, gl = state.R.getContext()
  const frame = () => new Promise(requestAnimationFrame)
  function event(name) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(name + ' timeout')), 15000)
      canvas.addEventListener(name, () => {
        clearTimeout(timer)
        resolve()
      }, {once:true})
    })
  }
  function pixels() {
    draw()
    const data = new Uint8Array(canvas.width * canvas.height * 4)
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, data)
    if (gl.getError() || gl.isContextLost()) throw Error('WebGL error after recovery')
    return data
  }

  state.zoom = 6
  for (let i=0; i<30; i++) {
    draw()
    await frame()
  }
  const before = pixels()
  if (!before.some((v,i) => i%4===1 && v>80)) throw Error('Empty reference')
  for (let i=0; i<3; i++) {
    const extension = gl.getExtension('WEBGL_lose_context')
    if (!extension) throw Error('WEBGL_lose_context unavailable')
    const lost = event('webglcontextlost')
    extension.loseContext()
    await lost
    await new Promise(resolve => setTimeout(resolve, 250))
    const restored = event('webglcontextrestored')
    extension.restoreContext()
    await restored
    await frame()
    await frame()
    if (!mapLights.length || mapLights.some(light => !light.shadow.map))
      throw Error('Shadow maps not restored automatically')
    const after = pixels()
    let changed = 0
    for (let j=0; j<before.length; j++)
      if (Math.abs(before[j] - after[j]) > 8) changed++
    if (changed > before.length * .001) throw Error('Image changed after recovery')
  }
}
