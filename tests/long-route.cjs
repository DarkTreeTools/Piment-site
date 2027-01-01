// End-to-end offline import. Run with Chrome and Playwright from the repository
// root. No real GPX is read. Every request outside the virtual site is blocked.
const assert = require('node:assert/strict')
const path = require('node:path')
const { chromium } = require('playwright')

const origin = 'http://127.0.0.1:43883'
async function main() {
  const steps = Number(process.argv[2] || 100000)
  const repeat = Number(process.argv[3] || 1)
  assert.ok(Number.isInteger(steps) && steps > 0 && steps <= 185000)
  assert.ok(Number.isInteger(repeat) && repeat > 0)
  const terrain = process.argv[4] || 'fallback'
  assert.ok(['fallback', 'dem', 'missing'].includes(terrain))
  const recover = process.argv.includes('--restore')
  const browser = await chromium.launch({channel:'chrome'})
  try {
    const page = await browser.newPage({viewport:{width:1366,height:768},reducedMotion:'reduce'})
    const errors = []
    // Lossless Terrarium tile with matching edges. No external service is contacted.
    const tile = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 256
      const context = canvas.getContext('2d')
      const image = context.createImageData(256,256)
      for (let y=0; y<256; y++) for (let x=0; x<256; x++) {
        const h = 32768 + 500 + 300*Math.sin(x*Math.PI/128)*Math.cos(y*Math.PI/128)
        image.data.set([h>>8, h&255, (h*256)&255, 255], 4*(x+y*256))
      }
      context.putImageData(image, 0, 0)
      return canvas.toDataURL().split(',')[1]
    })
    let requests = 0
    page.on('pageerror', e => errors.push(String(e)))
    page.on('console', message => {
      if (/THREE.WebGLProgram: Shader Error|GL_INVALID|WebGL: INVALID_/i.test(message.text()) ||
          (!recover && /context lost/i.test(message.text())))
        errors.push(message.text())
    })
    await page.context().route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.href.startsWith('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/')) {
        requests++
        if (terrain === 'dem' || (terrain === 'missing' && requests > 1))
          return route.fulfill({body:Buffer.from(tile,'base64'), contentType:'image/png', headers:{'access-control-allow-origin':'*'}})
      }
      if (url.origin !== origin) return route.fulfill({status:404,body:''})
      const file = path.resolve('.' + decodeURIComponent(url.pathname))
      if (!file.startsWith(process.cwd()+path.sep) || url.pathname.includes('/.')) return route.abort()
      try { await route.fulfill({path:file}) }
      catch { await route.fulfill({status:404,body:''}) }
    })
    await page.goto(origin + '/index.html?test')
    await page.waitForFunction(() => window.piment?.state.R)
    // Exercise rejection without constructing an oversized document.
    await page.evaluate(async () => {
      const tooLarge = {name:'too-large.gpx', size:32000001, text(){ throw Error('Unexpected read') }}
      await piment.importWithRelief(tooLarge)
      if (!document.getElementById('notice').textContent.includes('32 Mo')) throw Error('Missing GPX size check')
      const {parseGPX} = piment
      const tcxPoint=n=>'<Trackpoint><Position><LatitudeDegrees>45</LatitudeDegrees><LongitudeDegrees>'+n+'</LongitudeDegrees></Position><AltitudeMeters>12</AltitudeMeters></Trackpoint>'
      const examples = [
        '<TrainingCenterDatabase><Track>'+tcxPoint(1)+tcxPoint(2)+'</Track></TrainingCenterDatabase>',
        '<kml><LineString><coordinates>1,45,12 2,45,12</coordinates></LineString></kml>',
        '<g:gpx xmlns:g="urn:gpx"><g:rte><g:rtept lat="45" lon="1"><g:ele>12</g:ele></g:rtept><g:rtept lat="45" lon="2"><g:ele>12</g:ele></g:rtept></g:rte></g:gpx>',
      ]
      for (const xml of examples) {
        const route=parseGPX(xml)
        if (!route.valid || route.groups[0].length!==2 || route.lo!==12 || route.total<78000) throw Error('Invalid route')
      }
    })
    const client = await page.context().newCDPSession(page)
    for (let pass=1; pass<=repeat; pass++) {
      const input = await page.evaluate(({steps,pass}) => {
        const chunks=['<gpx version="1.1" creator="Piment" xmlns="http://www.topografix.com/GPX/1/1" xmlns:ext="urn:piment:test"><trk><name>Test '+pass+'</name><trkseg>']
        const step=1e6/steps/6371000*180/Math.PI
        let lat=45, lon=-76, xml=''
        for (let i=0; i<=steps; i++) {
          const t=i/steps, angle=.28*Math.sin(63*t)+.12*Math.sin(210*t)
          if (i) {
            const dy=step*Math.sin(angle)
            lon+=step*Math.cos(angle)/Math.cos((lat+dy*.5)*Math.PI/180)
            lat+=dy
          }
          const ele=420+290*Math.sin(21*t)+90*Math.sin(260*t)+14*Math.sin(4090*t)
          const time=new Date(Date.UTC(2026,6,15,15)+i*1000).toISOString()
          xml+='<trkpt lat="'+lat.toFixed(8)+'" lon="'+lon.toFixed(8)+'"><ele>'+ele.toFixed(2)+'</ele><time>'+time+'</time><extensions><ext:hr>138</ext:hr><ext:cad>74</ext:cad></extensions></trkpt>\n'
          if (i%1000===0) { chunks.push(xml); xml='' }
        }
        chunks.push(xml+'</trkseg></trk></gpx>')
        const file=new File(chunks,'test.gpx',{type:'application/gpx+xml'})
        const data=new DataTransfer()
        data.items.add(file)
        const picker=document.getElementById('file')
        picker.files=data.files
        const start=performance.now()
        picker.dispatchEvent(new Event('change'))
        return {start,bytes:file.size}
      },{steps,pass})
      await page.waitForFunction(n => piment.state.importNumber > n && document.getElementById('rideLoading').hidden,pass,{timeout:180000})
      const result = await page.evaluate(start => {
        const {state:s}=piment, land=s.detailSpec?.land, gl=s.R.getContext()
        const notice=document.getElementById('notice')
        return {
          ms:Math.round(performance.now()-start), notice:notice.hidden?'':notice.textContent,
          title:document.querySelector('h1')?.textContent,km:s.distanceKm,
          grid:land?.gridStep, local:land?.local, unified:!!land?.featureMask?.select,
          profile:(document.getElementById('area').getAttribute('d')?.match(/[LM]/g)||[]).length,
          error:gl.getError(),lost:gl.isContextLost(),memory:s.R.info.memory,
        }
      },input.start)
      await client.send('HeapProfiler.collectGarbage')
      const heap=await client.send('Runtime.getHeapUsage')
      console.log(JSON.stringify({pass,terrain,requests,points:steps+1,bytes:input.bytes,...result,heap:heap.usedSize,buffers:heap.backingStorageSize}))
      assert.ok(requests > 0)
      assert.equal(result.local, terrain === 'fallback' || (terrain === 'missing' && pass === 1))
      assert.equal(result.notice,'')
      assert.equal(result.title,'Test '+pass)
      assert.ok(Math.abs(result.km-1000)<.01)
      assert.equal(result.profile,steps+3)
      assert.ok(result.unified && !result.lost && !result.error)
      if (recover) await page.evaluate(require('./context-recovery.cjs'))
      assert.deepEqual(errors,[])
    }
  } finally {
    await browser.close()
  }
}
main().catch(error => { console.error(error); process.exitCode=1 })
