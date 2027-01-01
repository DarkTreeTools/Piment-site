// Replay a real file import with local tiles only. No synthetic match, no
// edits to the importer, and no request (including the GPX) leaves Chrome.
const { chromium } = require('playwright')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')

const [reference, file, tiles, output] = process.argv.slice(2)
if (!output) throw Error('node tests/reference-route.cjs ../v040 trace.gpx ../tiles ../results')
const origin = 'http://127.0.0.1:43883'

async function inspect(browser,root,label) {
  const page = await browser.newPage({
    viewport:{width:1764,height:982}, reducedMotion:'reduce', serviceWorkers:'block',
  })
  const errors = [], hits = {}
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => {
    if (/shader error|INVALID_|GL_OUT_OF_MEMORY|context lost|Trying to use .* texture units/i.test(m.text()))
      errors.push(m.text())
  })
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin === origin) {
      const local = path.resolve(root,'.'+decodeURIComponent(url.pathname))
      if (!local.startsWith(path.resolve(root)+path.sep) || url.pathname.includes('/.')) return route.abort()
      try { return await route.fulfill({path:local}) }
      catch { return route.fulfill({status:404,body:''}) }
    }
    if (route.request().method() !== 'GET' ||
        !['tiles.openfreemap.org','s3.amazonaws.com'].includes(url.hostname))
      return route.fulfill({status:404,body:''})
    try {
      const key = createHash('sha256').update(url.href).digest('hex')
      const body = await fs.readFile(path.join(tiles,key))
      hits[url.hostname] = (hits[url.hostname] ?? 0) + 1
      return route.fulfill({ body, headers:{'access-control-allow-origin':'*'},
        contentType:url.pathname.endsWith('.png') ? 'image/png' : 'application/octet-stream' })
    } catch {
      errors.push('Missing tile from '+url.hostname)
      return route.fulfill({status:404,body:''})
    }
  })
  try {
    await page.goto(origin+'/index.html?test')
    await page.waitForFunction(()=>window.piment?.state.R)
    await page.locator('#file').setInputFiles(file)
    await page.waitForFunction(()=>piment.state.importNumber && document.getElementById('rideLoading').hidden,
      null,{timeout:180000})
    const result = await page.evaluate(async () => {
      const s = piment.state, land = s.detailSpec.land, renderer = s.R, gl = renderer.getContext()
      const { draw } = await import('/src/ui/viewer.js')
      const { cloudUniforms } = await import('/src/engine/clouds.js')
      if (!land || land.local || land.bundled) throw Error('Detailed terrain import failed')
      const models = {}, views = [], shots = {}
      land.scene.traverse(m => {
        if (m.isInstancedMesh && m.name.startsWith('Biome · '))
          models[m.name] = (models[m.name] ?? 0) + m.count
      })
      const features = {
        roads:land.network?.roads.length ?? 0, bridges:land.network?.decks.length ?? 0,
        rivers:land.waterTypes.filter(t=>t===2).length, water:land.waterTypes.filter(Boolean).length,
        ink:!!land.ink, clouds:cloudUniforms.cloudAmount.value, contour:land.frame.tracks?.length ?? 0,
        models,
      }
      // The first road in the graph can vary with tile completion order.
      // Use the actual GPX start as the common camera anchor. Close the
      // profiler while counting, since it also wraps renderBufferDirect.
      const start = s.pts[0].clone(), unit = s.detailSpec.unit
      const panel = document.getElementById('terrainProfiler')?.shadowRoot
      if (panel?.getElementById('open').hidden) panel.getElementById('close').click()
      const original = renderer.renderBufferDirect
      const submitted = {road:0,water:0,models:0}
      let triangles = 0
      renderer.renderBufferDirect = function(camera,scene,geometry,material,object,group) {
        const before = this.info.render.triangles
        original.apply(this,arguments)
        if (camera !== s.C || scene !== s.S || scene.overrideMaterial) return
        const n = this.info.render.triangles - before
        triangles += n
        if (object.userData.water) submitted.water += n
        if (object.userData.road || (object.name === 'Terrain · secteur' && group?.materialIndex > 0))
          submitted.road += n
        if (object.isInstancedMesh && object.name.startsWith('Biome · ')) submitted.models += n
      }
      for (const [name,zoom,x,z] of [['overview',.9],['middle',2],['start',16,400,-200],
        ['bank',80,310,-450],['pan',37,950,-450],['away',1.2],['far',.5],['return',80,310,-450]]) {
        s.zoom = zoom
        if (name==='far') s.target.set(0,1,0)
        if (x) s.target.set(start.x+unit*x,start.y,start.z+unit*z)
        for (let i=0; i<10; i++) { draw(); await new Promise(requestAnimationFrame) }
        triangles = 0
        draw()
        shots[name] = renderer.domElement.toDataURL()
        const near = land.sectors?.find(m => m.terrainNear)
        views.push({ name, triangles, level:land.featureMask?.overview, extra:land.lod?.nearExtra, visible:near?.visible, camera:s.C.position.toArray() })
        if (gl.getError() || gl.isContextLost()) throw Error('WebGL error in '+name)
      }
      renderer.renderBufferDirect = original
      if (land.featureMask?.select) {
        if (!panel.getElementById('open').hidden) panel.getElementById('open').click()
        panel.getElementById('wire').click()
        draw()
        shots.wire = renderer.domElement.toDataURL()
        if (!parseInt(panel.getElementById('tile-2').textContent) || gl.getError())
          throw Error('Close wireframe missing')
      }
      return { features, views, submitted, shots }
    })
    for (const [name,data] of Object.entries(result.shots)) {
      await fs.writeFile(path.join(output,label+'-'+name+'.png'),Buffer.from(data.split(',')[1],'base64'))
    }
    delete result.shots
    await fs.writeFile(path.join(output,label+'.json'),JSON.stringify({hits,errors,...result},null,2))
    assert.deepEqual(errors,[])
    assert.ok(hits['tiles.openfreemap.org'] && hits['s3.amazonaws.com'])
    return result
  } finally { await page.close() }
}

async function run() {
  await fs.mkdir(output,{recursive:true})
  const browser = await chromium.launch({channel:'chrome'})
  try {
    const a = await inspect(browser,reference,'reference')
    const b = await inspect(browser,process.cwd(),'candidate')
    const f = a.features
    assert.ok(f.roads && f.rivers && f.ink && f.clouds && f.contour && Object.keys(f.models).length,
      'Choose a reference route with visible roads, rivers, clouds and scenery')
    assert.deepEqual(b.features,f,'Reference feature counts changed')
    assert.deepEqual(b.views.map(v=>v.camera),a.views.map(v=>v.camera),'Camera mismatch')
    for (const [name,n] of Object.entries(b.submitted)) assert.ok(n>0,'No rendered triangles for '+name)
    for (const v of b.views) {
      if (['overview','away'].includes(v.name)) assert.ok(!v.extra && !v.visible)
      if (['bank','return'].includes(v.name)) assert.ok(v.extra>0 && v.visible)
    }
    assert.equal(b.views.at(-1).extra,b.views[3].extra,'Unstable subdivision on return')
    console.log('Far triangles',a.views.at(-2).triangles,b.views.at(-2).triangles)
    console.log('Reference import OK',f.roads,'roads',f.bridges,'bridges',f.rivers,'river cells')
  } finally { await browser.close() }
}
run().catch(error=>{ console.error(error); process.exitCode=1 })
