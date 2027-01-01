/* Node 24, Playwright et Chrome. Depuis la racine du dépôt :
   node tests/run-clouds.cjs <racine-v0.40> <répertoire-résultats> */
const {chromium} = require('playwright')
const http = require('node:http')
const fs = require('node:fs/promises')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const [reference, output] = process.argv.slice(2)
if (!reference || !output) throw Error('Préciser la référence et le dossier de sortie')
const mime = {'.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json','.wasm':'application/wasm'}
async function run(root, mode) {
  const server = http.createServer(async (req,res)=>{
    try {
      const route = decodeURIComponent(new URL(req.url,'http://localhost').pathname)
      const file = path.resolve(root,'.'+route)
      if (!file.startsWith(path.resolve(root)+path.sep) || route.includes('/.')) throw Error()
      const data = await fs.readFile(route==='/tests/clouds.browser.js'?path.join(__dirname,'clouds.browser.js'):file)
      res.setHeader('Content-Type',mime[path.extname(file)]||'application/octet-stream')
      res.end(data)
    } catch { res.writeHead(404).end() }
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  let browser
  try {
    browser = await chromium.launch({channel:'chrome',headless:true})
    const page = await browser.newPage({viewport:{width:900,height:620},deviceScaleFactor:1,reducedMotion:'reduce'})
    const origin = 'http://127.0.0.1:'+server.address().port
    await page.route('**/*', r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
    const errors=[]
    page.on('pageerror',e=>{console.error(e);errors.push(String(e))})
    page.on('console',m=>{
      if (/shader error|INVALID_|GL_OUT_OF_MEMORY|context lost/i.test(m.text()) || (m.type()==='error'&&!m.text().includes('Failed to load resource'))) {
        console.error(m.text()); errors.push(m.text())
      }
    })
    await page.goto(origin+'/index.html?test'+(mode==='unified'?'&terrain=unified':''))
    await page.waitForFunction(()=>window.piment?.state.R)
    const gpu = await page.evaluate(()=>{
      const gl=piment.state.R.getContext(), ext=gl.getExtension('WEBGL_debug_renderer_info')
      return ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
    })
    console.log(mode,browser.version(),gpu)
    if (!gpu || /swiftshader|llvmpipe|basic render/i.test(gpu)) throw Error('GPU matériel non confirmé')
    const result=await page.evaluate(async()=>{
      const data=await (await import('/tests/clouds.browser.js')).cloudRegression()
      const gl=piment.state.R.getContext()
      if(gl.getError() || gl.isContextLost()) throw Error('Erreur WebGL')
      return data
    })
    if(errors.length) throw Error(errors.join('\n'))
    await fs.writeFile(path.join(output,mode+'.json'),JSON.stringify({...result,gpu,chrome:browser.version()},null,2))
    return gpu+browser.version()
  } finally { server.close(); await browser?.close() }
}
async function main(){
  await fs.mkdir(output,{recursive:true})
  const gpu=await run(reference,'v040')
  for(const mode of ['classic','unified']){
    if(await run(process.cwd(),mode)!==gpu) throw Error('Configuration différente')
    execFileSync(process.execPath,['tests/compare-clouds.mjs',path.join(output,'v040.json'),path.join(output,mode+'.json')],{stdio:'inherit'})
  }
}
main().catch(e=>{console.error(e); process.exitCode=1})
