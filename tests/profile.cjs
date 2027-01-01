const {chromium}=require('playwright')
const fs=require('node:fs/promises')
const path=require('node:path')
const [file,out]=process.argv.slice(2)
async function main(){
 const geo=false
 const xml=await fs.readFile(file,'utf8')
 const browser=await chromium.launch({channel:'chrome'})
 try{
 const page=await browser.newPage({viewport:{width:1366,height:768},deviceScaleFactor:1,reducedMotion:'no-preference'})
 const origin='http://127.0.0.1:43883'
 const errors=[]
 page.on('pageerror',e=>{errors.push(String(e));console.error(e)})
 page.on('console',m=>{
   if(m.type()==='error' || /GL_INVALID|context lost/i.test(m.text()))errors.push(m.text())
   if(m.type()!=='warning') console.log(m.text().slice(0,200))
 })
 await page.route('**/*',async r=>{
   const u=new URL(r.request().url())
   if(u.origin!==origin)return r.abort()
   const f=path.resolve('.'+decodeURIComponent(u.pathname))
   if(!f.startsWith(process.cwd()+path.sep)||u.pathname.includes('/.'))return r.abort()
   try{
     if(u.pathname==='/src/engine/sectors.js'){
       const body=(await fs.readFile(f,'utf8')).replace('const now = performance.now()','const now = window.transitionMs ?? performance.now()')
       return await r.fulfill({body,contentType:'text/javascript'})
     }
     if(u.pathname==='/src/ui/viewer.js'){
       const body=(await fs.readFile(f,'utf8'))
         .replace('function queueDraw() {','function queueDraw() { if(window.manualRun)return;')
         .replace('function scheduleAmbient() {','function scheduleAmbient() { if(window.manualRun)return;')
       return await r.fulfill({body:body+'\nexport {limitZoom}',contentType:'text/javascript'})
     }
     await r.fulfill({path:f})
   }catch{await r.fulfill({status:404,body:''})}
 })
 await page.goto(origin+'/index.html?test&terrain=unified')
 await page.waitForFunction(()=>window.piment?.state.R)
 const download=page.waitForEvent('download',{timeout:0}).catch(()=>null)
 const meta=await page.evaluate(async ({xml,geo})=>{
  const {state:s,parseGPX}=piment
  const {buildLand}=await import('/src/world/land.js')
  const {loadRide}=await import('/src/ui/ride.js')
  const {draw,limitZoom}=await import('/src/ui/viewer.js')
  const {importTimings}=await import('/src/performance.js')
  const gl=s.R.getContext(),ext=gl.getExtension('WEBGL_debug_renderer_info')
  const gpu=ext&&gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
  if(!gpu||/swiftshader|llvmpipe|basic render/i.test(gpu))throw Error('GPU non confirmé')
  const start=performance.now(),parsed=parseGPX(xml),clock=importTimings(1)
  const info={geo,gpu,points:parsed.groups.flat().length,metres:parsed.total,min:parsed.lo,max:parsed.hi}
  console.log(JSON.stringify(info))
  const match={parts:parsed.groups.map(group=>({points:group.map((p,id)=>({...p,id})),edges:[{begin_shape_index:0,end_shape_index:group.length-1}]}))}
  const land=await buildLand(parsed,!geo,match,false,()=>{},clock,new AbortController().signal)
  loadRide(parsed,land,true,clock)
  const tick=()=>new Promise(requestAnimationFrame)
  draw()
  await tick()
  info.firstRAFms=performance.now()-start
  const panel=document.querySelector('#terrainProfiler').shadowRoot
  if(!panel.getElementById('open').hidden)panel.getElementById('open').click()
  panel.getElementById('clear').click()
  window.manualRun=true
  await tick();await tick()
  if(!land.featureMask?.select)throw Error("Quadtree inactif")
  const track=s.modelTracks.flat(),mid=track[Math.floor(track.length/4)]
  s.target.set(mid.x,mid.y,mid.z)
  const max=limitZoom(Infinity)
  Object.assign(info,{maxZoom:max,grid:land.gridStep,estimated:land.local,water:land.waterTypes.filter(Boolean).length,ink:!!land.ink})
  console.log(JSON.stringify(info))
  panel.getElementById('continuous').click()
  s.zoom=max
  for(let i=0;i<35;i++){draw();await tick()}
  const poses=[], durations=[]
  window.transitionMs=performance.now()
  function pose(i){
    s.zoom=max*Math.pow(.5/max,i/119)
    const k=Math.min(1,Math.max(0,Math.log2(s.zoom*2)/4))
    s.target.set(mid.x*k,mid.y*k+1-k,mid.z*k)
    window.transitionMs+=1000/30
    draw()
  }
  // Diagnostic du premier passage uniquement. Rétablir WebGL avant les mesures.
  const hooks=[],events=[]
  let frameIndex
  function instrument(){
    for(const key of ['compileShader','linkProgram','getProgramParameter','getShaderParameter',
     'getUniformLocation','useProgram','texStorage3D','texSubImage3D','drawElements',
     'drawArrays','drawElementsInstanced','drawArraysInstanced','bufferSubData','getError','getParameter']){
      const fn=gl[key]
      gl[key]=function(...args){
        const t=performance.now(),result=fn.apply(this,args),ms=performance.now()-t
        if(ms>=3||key==='linkProgram')events.push({frame:frameIndex,key,ms})
        return result
      }
      hooks.push(()=>{delete gl[key]})
    }
  }
  instrument()
  for(let pass=0;pass<5;pass++){
   if(pass===1)for(const restore of hooks)restore()
   for(let i=0;i<120;i++){
    frameIndex=i+1
    const begin=performance.now()
    pose(i)
    if(!pass)poses.push({zoom:s.zoom,position:s.C.position.toArray(),target:s.target.toArray(),fov:s.C.fov,aspect:s.C.aspect,near:s.C.near,far:s.C.far})
    await tick()
    durations.push(performance.now()-begin)
   }
   if(!pass)console.log(JSON.stringify(events.sort((a,b)=>b.ms-a.ms).slice(0,3)))
   s.zoom=max
   for(let i=0;i<30;i++){pose(0);await tick()}
  }
  if(gl.getError()||gl.isContextLost())throw Error('Erreur WebGL')
  panel.getElementById('export').click()
  panel.getElementById('close').click()
  const captures={},plants=[]
  // Comptage distinct du chronométrage. Sphères englobantes conservatrices.
  const {T}=await import('/src/engine/math.js')
  const frustum=new T.Frustum(), matrix=new T.Matrix4(), local=new T.Matrix4(), ball=new T.Sphere()
  const original=s.R.renderBufferDirect
  let counts
  s.R.renderBufferDirect=function(camera,scene,geometry,material,obj,group){
    const before=s.R.info.render.calls
    original.call(this,camera,scene,geometry,material,obj,group)
    if(camera!==s.C||scene!==s.S||scene.overrideMaterial||!obj.userData.plant||!obj.isInstancedMesh||s.R.info.render.calls===before)return
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
    if(!geometry.boundingSphere)geometry.computeBoundingSphere()
    const item=counts[obj.name]??={submitted:0,inside:0}
    item.submitted+=obj.count
    for(let j=0;j<obj.count;j++){
      obj.getMatrixAt(j,local)
      ball.copy(geometry.boundingSphere).applyMatrix4(local).applyMatrix4(obj.matrixWorld)
      if(frustum.intersectsSphere(ball))item.inside++
    }
  }
  for(let i=0;i<120;i++){
    counts={};plants.push(counts)
    pose(i)
    if([0,54,82,91,101,110,119].includes(i))captures[i+1]=s.R.domElement.toDataURL()
    await tick()
  }
  s.R.renderBufferDirect=original
  info.plants=plants
  info.bundled=land.bundled
  info.canvas=[gl.drawingBufferWidth,gl.drawingBufferHeight]
  info.shadow=s.R.shadowMap.enabled
  info.wind=document.querySelector('#cloudToggle').getAttribute('aria-pressed')
  if(gl.getError()||gl.isContextLost())throw Error('Erreur WebGL')
  return {...info,poses,durations,captures,events}
 },{xml,geo})
 const csv=await download
 await csv.saveAs(out+'.csv')
 for(const [n,img] of Object.entries(meta.captures))await fs.writeFile(out+'-'+n+'.png',Buffer.from(img.split(',')[1],'base64'))
 delete meta.captures
 await fs.writeFile(out+'.json',JSON.stringify({...meta,chrome:browser.version(),errors},null,2))
 if(errors.length)throw Error(errors[0])
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
