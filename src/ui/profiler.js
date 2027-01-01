import { state } from '../state.js'
import { T } from '../engine/math.js'
import { mapLights, aoEnabled } from '../engine/context.js'
import { invalidateHorizons } from '../engine/gtao.js'

const categories = { shadows: 'Ombres', ao: 'GTAO', clouds: 'Nuages', water: 'Eau', plants: 'Végétation' }
const number = new Intl.NumberFormat('fr-CA', { maximumFractionDigits: 0 })
const ms = value => Number.isFinite(value) ? value.toFixed(1) + ' ms' : '—'
const mib = bytes => (bytes / 1048576).toFixed(1) + ' Mio'

// Uniquement les ressources accessibles depuis la scène. Les secteurs partagent leurs attributs.
function footprint(renderer, scene) {
  const arrays = new Set(), maps = new Set(), materials = new Set()
  let buffers = 0, textures = 0
  function attribute(attr) {
    const data = attr?.array
    if (!data || arrays.has(data)) return
    arrays.add(data)
    buffers += data.byteLength
  }
  function texture(t) {
    if (!t?.isTexture || maps.has(t)) return
    maps.add(t)
    const img = t.image
    if (!img?.width || !img.height) return
    try {
      const bytes = T.TextureUtils.getByteLength(img.width, img.height, t.format, t.type)
      textures += bytes * (img.depth || 1) * (t.generateMipmaps ? 4 / 3 : 1)
    } catch {
      textures += img.data?.byteLength || 0
    }
  }
  scene.traverse(o => {
    if (o.geometry) {
      attribute(o.geometry.index)
      for (const attr of Object.values(o.geometry.attributes)) attribute(attr)
      attribute(o.instanceMatrix)
      attribute(o.instanceColor)
    }
    texture(o.shadow?.map?.texture)
    texture(o.shadow?.map?.depthTexture)
    for (const mat of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!mat || materials.has(mat)) continue
      materials.add(mat)
      for (const item of Object.values(mat)) texture(item)
      const uniforms = renderer.properties.get(mat).uniforms || mat.uniforms || {}
      for (const {value} of Object.values(uniforms)) {
        if (Array.isArray(value)) value.forEach(texture)
        else texture(value)
      }
    }
  })
  return { buffers, textures }
}

// Les résultats GPU arrivent plusieurs images après le rendu. Ne jamais attendre le pilote.
function makeTimer(gl) {
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2')
  const pending = []
  function reset() {
    for (const { query } of pending) gl.deleteQuery(query)
    pending.length = 0
  }
  function begin(row) {
    if (!ext || gl.isContextLost()) return false
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) reset()
    while (pending.length && gl.getQueryParameter(pending[0].query, gl.QUERY_RESULT_AVAILABLE)) {
      const item = pending.shift()
      item.row.gpu = gl.getQueryParameter(item.query, gl.QUERY_RESULT) / 1e6
      gl.deleteQuery(item.query)
    }
    if (pending.length >= 8 || gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY)) return false
    const query = gl.createQuery()
    if (!query) return false
    gl.beginQuery(ext.TIME_ELAPSED_EXT, query)
    pending.push({query, row})
    return true
  }
  return { begin, reset, supported: !!ext, end: () => gl.endQuery(ext.TIME_ELAPSED_EXT) }
}

function panel() {
  const host = document.createElement('div')
  host.id = 'terrainProfiler'
  const root = host.attachShadow({mode:'open'})
  root.innerHTML = `
<style>
:host{position:fixed;left:14px;top:78px;z-index:16;color:#ecf5f1;font:12px/1.35 system-ui;letter-spacing:0;text-align:left}
*{box-sizing:border-box} [hidden]{display:none!important}
main,button{border:1px solid #ffffff24;background:#10282df5;color:inherit;border-radius:9px}
main{width:min(278px,93vw);padding:14px;max-height:calc(100dvh - 118px);overflow:auto;scrollbar-width:thin;scrollbar-color:#506c70 transparent;box-shadow:0 6px 28px #07292e38;border-radius:16px}
header,.line,footer,.stats{display:flex;align-items:center;justify-content:space-between;gap:6px}
header{cursor:move;touch-action:none}b{font-size:14px}small,h4{font-size:10px;letter-spacing:1.2px;color:#a3c1bf;text-transform:uppercase}
h4{border-top:1px solid #ffffff21;padding-top:9px;margin:10px 0 5px}
.line{margin:3px 0;color:#c7dbd9}output{font:600 12px ui-monospace,monospace;color:#f1faf5}
#fps{font:600 28px ui-monospace,monospace;color:#94efbe}#phase{color:#94efbe}
.stats{margin-top:7px}canvas{width:100%;height:32px;display:block;margin:4px 0}
button{font:600 12px system-ui;cursor:pointer;background:#25454b;padding:6px 9px}
button:hover,button:focus-visible{background:#396168}button:disabled{opacity:.5}
#open{background:#112f34}#close{padding:4px 8px}#export{background:#a1edc5;color:#113638}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:8px 0 11px}
label{display:flex;align-items:center;gap:6px;cursor:pointer}input{accent-color:#94efbe;margin:0}
p{font-size:11px;margin:6px 0 0;color:#b4c9ca}
@media(max-height:650px){:host{top:45px}main{max-height:calc(100dvh - 66px)}}
</style>
<button id="open" hidden>Diagnostic · H</button>
<main aria-label="Diagnostic du terrain">
<header><b>Piment <small> / Lot 0</small></b><button id="close" title="Masquer et rétablir le rendu (H)">Masquer · H</button></header>
<div class="stats"><div><output id="fps">—</output> i/s</div><span id="phase">En attente</span></div>
<canvas width="480" height="64"></canvas>
<div id="times"></div>
<h4>Vue principale · triangles</h4><div id="mainStats"></div>
<h4>Ensemble des passes</h4><div id="all"></div>
<h4 id="resolution">Scène</h4><div id="memory"></div>
<h4>Géométrie</h4>
<label title="Triangles du terrain, des routes et de l’eau"><input type="checkbox" id="wire">Maillage · sol et rivières</label>
<div id="levels" hidden>
<p id="lodHint"></p>
<div class="grid" id="palette">
<span style="color:#80afff">◼ 32 × 32 <output id="tile32"></output></span><span style="color:#ff754f">◼ 64 × 64 <output id="tile64"></output></span>
<span style="color:#ffe342">◼ Proche · ½ <output id="tile-2"></output></span><span id="nearStep"></span>
<span>□ Détail <b id="tile0"></b></span><span style="color:#65faff">◼ Eau détaillée</span>
<span style="color:#39ed78">◼ 4 × 4 <output id="tile4"></output></span><span style="color:#ff9b23">◼ 8 × 8 <output id="tile8"></output></span>
<span style="color:#b187ff">◼ 16 × 16 <output id="tile16"></output></span><span style="color:#ff5097">◼ Morph. <output id="tile-1"></output></span>
</div></div>
<h4>Isoler les coûts</h4>
<div class="grid">${Object.entries({...categories, continuous:'Continu'}).map(([k,v])=>`<label><input type="checkbox" id="${k}" ${k==='continuous'?'':'checked'}>${v}</label>`).join('')}</div>
<footer><button id="clear">Réinitialiser</button><button id="export">Exporter CSV</button></footer>
<p id="hint"></p>
</main>`
  const $ = id => root.getElementById(id)
  function list(id,fields){
    for (const [key,label] of Object.entries(fields))
      $(id).insertAdjacentHTML('beforeend',`<div class="line">${label}<output id="${key}">—</output></div>`)
  }
  list('times',{interval:'Image · moy. / p95',cpu:'CPU · soumission',gpu:'GPU · rendu'})
  list('mainStats',{mainTris:'Total vue principale',terrain:'Terrain',roads:'Chaussée + ponts',waterTris:'Eau',plantsTris:'Végétation',tiles:'Secteurs sol / eau',lod:'Quadtree · nœuds',saved:'Triangles évités',error:'Erreur estimée'})
  list('all',{sdf:'SDF · cellules route / rive',sdfSaved:'Triangles évités SDF',triangles:'Triangles',calls:'Appels de dessin',shadowsCalls:'Dont appels ombres'})
  list('memory',{grid:'Pas X × Z',build:'Maillage détaillé',total:'Paysage avec attentes',geo:'Géométrie ≈',tex:'Textures ≈',units:'Samplers sol / limite frag.'})
  document.body.append(host)
  const head=root.querySelector('header')
  let drag
  head.onpointerdown=e=>{
    if(e.target.closest('button'))return
    const box=host.getBoundingClientRect()
    drag=[e.clientX-box.left,e.clientY-box.top]
    head.setPointerCapture(e.pointerId)
  }
  head.onpointermove=e=>{
    if(!head.hasPointerCapture(e.pointerId))return
    host.style.left=Math.max(0,Math.min(innerWidth-host.offsetWidth,e.clientX-drag[0]))+'px'
    host.style.top=Math.max(0,Math.min(innerHeight-host.offsetHeight,e.clientY-drag[1]))+'px'
  }
  window.addEventListener('resize',()=>{ host.style.left=host.style.top='' })
  return {root,$,main:root.querySelector('main'),graph:root.querySelector('canvas').getContext('2d')}
}

function groundUnits(renderer,land){
  const mat=land?.hd?.material
  if(!mat)return '—'
  const program=renderer.properties.get(Array.isArray(mat)?mat[0]:mat).currentProgram?.program
  const gl=renderer.getContext()
  if(!program || gl.isContextLost())return '—'
  let count=0
  const types=new Set([gl.SAMPLER_2D,gl.SAMPLER_CUBE,gl.SAMPLER_2D_SHADOW,gl.SAMPLER_3D,gl.SAMPLER_2D_ARRAY,gl.SAMPLER_2D_ARRAY_SHADOW,gl.INT_SAMPLER_2D,gl.UNSIGNED_INT_SAMPLER_2D])
  for(let i=0,n=gl.getProgramParameter(program,gl.ACTIVE_UNIFORMS);i<n;i++){
    const u=gl.getActiveUniform(program,i)
    if(u&&types.has(u.type))count+=u.size
  }
  return count+' / '+renderer.capabilities.maxTextures
}

export function createProfiler(queueDraw) {
  const {root,$,main,graph}=panel()
  const r=state.R, gl=r.getContext()
  let timer=makeTimer(gl), currentLand, lastTime, lastUI=-Infinity, lastMemory=-Infinity
  const history=[], saved=[], hidden=[], terrainTiles=new Set(), waterTiles=new Set()
  let memory, samplers
  const allow=k=>main.hidden || $(k).checked
  let row
  const put=(id,v)=>{if($(id).textContent!==String(v))$(id).textContent=v}
  const disabled=()=>Object.keys(categories).filter(id=>!allow(id)).join('+')
  function hide(obj){
    if(obj.visible){hidden.push(obj);obj.visible=false}
  }
  function filterSectors(){
    if(!allow('water')) for(const o of currentLand?.sectors||[])if(o.userData.water)hide(o)
  }
  function reset(){
    timer.reset()
    lastTime=undefined
    history.length=0
    lastUI=lastMemory=-Infinity
  }
  function refresh(){
    reset()
    invalidateHorizons()
    r.shadowMap.needsUpdate=true
    for(const light of mapLights)light.shadow.needsUpdate=true
    queueDraw()
  }
  function toggle(){
    main.hidden=!main.hidden
    $('open').hidden=!main.hidden
    refresh()
  }
  $('close').onclick=$('open').onclick=toggle
  document.addEventListener('keydown',e=>{
    if(e.defaultPrevented||e.repeat||e.altKey||e.metaKey||e.ctrlKey||e.key.toLowerCase()!=='h')return
    const el=e.composedPath()[0]
    if(el.isContentEditable||el.matches('textarea,select,input:not([type=checkbox]):not([type=range])'))return
    e.preventDefault()
    toggle()
  })
  document.addEventListener('visibilitychange',()=>{reset();if(!document.hidden)queueDraw()})
  r.domElement.addEventListener('webglcontextrestored',()=>{timer=makeTimer(gl);refresh()})
  root.addEventListener('change',event=>{
    if(event.target!==$('wire'))return refresh()
    reset()
    queueDraw()
  })
  $('clear').onclick=()=>{
    saved.length=0
    for(const k of Object.keys(categories))$(k).checked=true
    $('continuous').checked=false
    $('wire').checked=false
    refresh()
  }
  $('export').onclick=()=>{
    if(!saved.length)return
    const columns=Object.keys(saved[0])
    const lines=saved.map(o=>columns.map(c=>o[c]??'').join(';'))
    const url=URL.createObjectURL(new Blob(['\ufeff'+[columns.join(';'),...lines].join('\r\n')],{type:'text/csv'}))
    const a=document.createElement('a')
    a.href=url
    a.download='Piment-lot0-'+Date.now()+'.csv'
    a.click()
    setTimeout(()=>URL.revokeObjectURL(url),5000)
  }
  function update(now){
    $('levels').hidden=!row.wire
    if(row.wire){
      const unified=!!currentLand?.featureMask?.select
      $('palette').hidden=!unified
      if(unified)put('nearStep','≈ '+(Math.max(row.stepX,row.stepZ)/2).toFixed(1).replace('.',',')+' m')
      put('lodHint',!currentLand?'Importer un parcours.':!unified?'Quadtree unifié inactif · ouvrir avec ?terrain=unified avant l’import.':
        row.nearExtra?'Proche · '+number.format(row.nearExtra)+' triangles ajoutés':
        row.lod4+row.lod8+row.lod16+row.lod32+row.lod64+row.transition===0?'Détail intégral · zoomer pour le niveau proche.':'Tuiles par niveau · côté en cellules')
    }
    const dt=history.map(h=>h.interval).filter(Number.isFinite)
    const mean=values=>values.reduce((a,b)=>a+b,0)/values.length
    const avg=mean(dt)
    const p95=dt.slice().sort((a,b)=>a-b)[Math.ceil(dt.length*.95)-1]
    put('fps',avg>0?Math.round(1000/avg):'—')
    put('interval',ms(avg)+' / '+ms(p95))
    put('phase',row.mode)
    put('cpu',ms(mean(history.map(h=>h.cpu))))
    put('gpu',timer.supported?ms(mean(history.map(h=>h.gpu).filter(Number.isFinite))):'Indisponible')
    graph.clearRect(0,0,480,64)
    dt.forEach((v,i)=>{
      graph.fillStyle=v>34?'#ff9875':v>18?'#fbd784':'#8ce9b9'
      graph.fillRect(480-(dt.length-i)*4,64-Math.min(v,64),3,64)
    })
    graph.fillStyle='#ffffff60'
    graph.fillRect(0,47,480,1)
    for(const name of ['mainTris','terrain','roads','waterTris','plantsTris','triangles','calls','shadowsCalls'])
      put(name,number.format(row[name]))
    put('tiles',row.landTiles+' / '+row.wetTiles)
    put('sdf',currentLand?.featureMask ? row.sdfRoads+' / '+row.sdfBanks : '—')
    put('sdfSaved',currentLand?.featureMask ? number.format(row.sdfSaved) : '—')
    put('lod',currentLand?.lod ? number.format(row.nodes) + (row.moving ? ' · ' + row.moving + ' en transition' : '') : 'Désactivé')
    put('saved',currentLand?.lod ? number.format(Math.max(0,row.saved)) : '—')
    put('error',currentLand?.lod && !currentLand.featureMask?.overview ? row.maxError.toFixed(2)+' px' : '—')
    put('resolution',row.width+' × '+row.height+' · scène')
    put('grid',currentLand?currentLand.gridStep.map(x=>x.toFixed(2)).join(' × ')+' m':'—')
    put('build',ms(row.meshMs))
    put('total',ms(row.landMs))
    put('geo',mib(memory.buffers))
    put('tex',mib(memory.textures))
    put('units',samplers)
    put('hint',row.wire?'Maillage actif · les mesures incluent le tracé des arêtes.':!currentLand?'Importer un GPX pour mesurer le terrain.':row.mode!=='Continu'?'Au repos, la vue est fixe ou limitée à environ 15 i/s. Cocher Continu pour mesurer sans cette limite.':'120 dernières images · CSV des 3 600 dernières. H rétablit le rendu normal.')
    lastUI=now
  }

  // Compter les commandes réellement soumises. Les passes normales, ombres et effets
  // contribuent au total, mais pas à la ventilation de la vue principale.
  const direct=r.renderBufferDirect
  // Draw the same index range while the sector's visible prefix is active.
  // The depth bias is in clip space and never changes the depth buffer.
  function lines(color){
    const mat=new T.MeshBasicMaterial({color,wireframe:true,depthWrite:false,fog:false})
    mat.onBeforeCompile=shader=>{
      shader.vertexShader=shader.vertexShader.replace('#include <project_vertex>',
        '#include <project_vertex>\ngl_Position.z -= 0.000002 * gl_Position.w;')
    }
    return mat
  }
  const groundLines=lines(0x152b32), waterLines=lines(0x65faff)
  const levels={4:lines(0x39ed78),8:lines(0xff9b23),16:lines(0xb187ff),32:lines(0x80afff),64:lines(0xff754f)}
  const transition=lines(0xff5097), closeLines=lines(0xffe342)
  function count(camera,scene,geometry,material,object,group){
    const info=r.info.render, before=info.triangles, calls=info.calls
    direct.call(r,camera,scene,geometry,material,object,group)
    if(!scene){row.shadowsCalls+=info.calls-calls;return}
    if(camera!==state.C||scene!==state.S||scene.overrideMaterial)return
    const n=info.triangles-before
    if(!n)return
    row.mainTris+=n
    if(row.wire && (object.name==='Terrain · secteur'||object.userData.water)){
      // Both distant SDF passes use the same fan. Outline it just once.
      if(!material.defines?.FEATURE_BED){
        const fine=object.userData.water ? waterLines : groundLines
        if(object.debugLevels){
          object.debugLevels((side,start,count)=>{
            if(side) row['lod'+side]+=count/3
            direct.call(r,camera,scene,geometry,levels[side]??fine,object,{start,count})
          })
        }else{
          const base=object.terrainTransition ? transition : object.terrainNear ? closeLines : fine
          if(object.terrainTransition)row.transition+=n
          direct.call(r,camera,scene,geometry,object.terrainWireframe?.(base)??base,object,group)
        }
      }
    }
    if(object.userData.water){row.waterTris+=n;waterTiles.add(object)}
    else if(object.name==='Terrain · secteur'){
      terrainTiles.add(object)
      if(object.userData.road || group?.materialIndex>0)row.roads+=n
      else row.terrain+=n
    }else if(object.userData.plant)row.plantsTris+=n
    else if(object.name==='Ponts · Piment'||object.name==='Tabliers indépendants')row.roads+=n
  }

  function measure(mode,draw){
    const land=state.detailSpec?.land
    if(currentLand!==land){
      currentLand=land
      reset()
      saved.length=0
      terrainTiles.clear()
      waterTiles.clear()
    }
    if(main.hidden||document.hidden||gl.isContextLost())return draw()
    const continuous=$('continuous').checked&&!!land&&document.getElementById('rideLoading').hidden
    const now=performance.now(),stamp=document.timeline.currentTime??now
    const dt=stamp-lastTime
    const hadAO=aoEnabled.value, hadShadows=r.shadowMap.enabled, auto=r.info.autoReset
    row={time:Math.round(now),mode:continuous?'Continu':mode,interval:dt>0?dt:null,cpu:null,gpu:null,
      width:r.domElement.width,height:r.domElement.height,mainTris:0,terrain:0,roads:0,waterTris:0,plantsTris:0,
      landTiles:0,wetTiles:0,calls:0,triangles:0,shadowsCalls:0,meshMs:land?.buildMs,landMs:land?.landscapeMs,
      stepX:land?.gridStep[0],stepZ:land?.gridStep[1],disabled:disabled(),ao:hadAO&&allow('ao'),
      zoom:state.zoom,angle:state.angle,pitch:state.pitch,relief:land?.scene.scale.y,
      targetX:state.target.x,targetY:state.target.y,targetZ:state.target.z,wire:$('wire').checked,
      lod4:0,lod8:0,lod16:0,lod32:0,lod64:0,transition:0}
    terrainTiles.clear()
    waterTiles.clear()
    const timed=timer.begin(row)
    const started=performance.now()
    try{
      aoEnabled.value=row.ao
      r.shadowMap.enabled=hadShadows&&allow('shadows')
      if(!allow('plants'))land?.scene.traverse(o=>{if(o.userData.plant)hide(o)})
      if(mode==='Repos')filterSectors()
      r.info.autoReset=false
      r.info.reset()
      r.renderBufferDirect=count
      draw()
      row.calls=r.info.render.calls
      row.triangles=r.info.render.triangles
      row.landTiles=terrainTiles.size
      const mask = land?.featureMask?.stats
      row.sdfRoads = mask?.roads ?? 0
      row.sdfBanks = mask?.banks ?? 0
      row.sdfSaved = mask?.saved ?? 0
      Object.assign(row,land?.lod ?? {nodes:0,saved:0,maxError:0,moving:0})
      row.wetTiles=waterTiles.size
      row.width=r.domElement.width
      row.height=r.domElement.height
    }finally{
      r.renderBufferDirect=direct
      r.info.autoReset=auto
      aoEnabled.value=hadAO
      r.shadowMap.enabled=hadShadows
      for(const obj of hidden)obj.visible=true
      hidden.length=0
      if(timed)timer.end()
    }
    row.cpu=performance.now()-started
    if(now-lastMemory>2500){
      memory=footprint(r,state.S)
      samplers=groundUnits(r,currentLand)
      lastMemory=now
    }
    row.geometryBytes=memory.buffers
    row.textureBytes=memory.textures
    row.groundSamplers=samplers.split(' / ')[0]
    row.fragmentLimit=r.capabilities.maxTextures
    lastTime=stamp
    if(dt!==0){
      if(history.length===120)history.shift()
      history.push(row)
    }
    if(saved.length===3600)saved.shift()
    saved.push(row)
    if(now-lastUI>250)update(now)
    if(continuous)queueDraw()
  }
  function drawTiles(ctx,project){
    const land=state.detailSpec?.land
    if(main.hidden || !$('wire').checked || !land?.featureMask?.debugTiles)return
    const {grid,zGrid}=land.source
    const {cols,rows,mapWidth,mapDepth}=grid
    const paths={}, totals={0:0,4:0,8:0,16:0,32:0,64:0,'-1':0,'-2':0}, pos=new T.Vector3()
    const palette={0:'#e1edf2',4:'#39ed78',8:'#ff9b23',16:'#b187ff',32:'#80afff',64:'#ff754f','-1':'#ff5097','-2':'#ffe342'}
    function point(x,z){
      return project(pos.set((x/(cols-1)-.5)*mapWidth,zGrid[z*cols+x],(z/(rows-1)-.5)*mapDepth))
    }
    land.featureMask.debugTiles((x,z,n,level)=>{
      const right=Math.min(cols-1,x+n), bottom=Math.min(rows-1,z+n)
      totals[level]++
      const path=paths[level]??=new Path2D()
      let last=false
      function link(i,j){
        const v=point(i,j)
        if(v.z < -1 || v.z > 1){last=false;return}
        if(last)path.lineTo(v.x,v.y)
        else path.moveTo(v.x,v.y)
        last=true
      }
      for(let i=x;i<right;i++)link(i,z)
      for(let j=z;j<bottom;j++)link(right,j)
      for(let i=right;i>x;i--)link(i,bottom)
      for(let j=bottom;j>=z;j--)link(x,j)
    })
    for(const [level,count] of Object.entries(totals))put('tile'+level,number.format(count))
    ctx.save()
    for(const [level,path] of Object.entries(paths)){
      ctx.globalAlpha=level==='0'?.45:1
      ctx.lineWidth=level==='0'?1:1.5
      ctx.strokeStyle=palette[level]
      ctx.stroke(path)
    }
    ctx.restore()
  }
  return {allow,measure,filterSectors,drawTiles}
}
