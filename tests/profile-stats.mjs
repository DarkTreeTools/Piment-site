import fs from 'node:fs'
import assert from 'node:assert/strict'
const base=process.argv[2]
const meta=JSON.parse(fs.readFileSync(base+'.json'))
const [header,...lines]=fs.readFileSync(base+'.csv','utf8').trim().split(/\r?\n/)
const keys=header.replace(/^\uFEFF/,'').split(';')
const rows=lines.map(line=>{
 const values=line.split(';')
 return Object.fromEntries(keys.map((k,i)=>[k,values[i]]))
}).filter(r=>r.mode==='Continu')
assert.equal(rows.length,785)
assert.equal(meta.durations.length,600)
assert.equal(meta.errors.length,0)
const round=n=>+n.toFixed(2)
const stats=a=>{
 const sorted=a.filter(Number.isFinite).sort((x,y)=>x-y)
 const q=p=>sorted[Math.ceil(sorted.length*p)-1]
 return sorted.length ? {n:sorted.length,median:round(q(.5)),p95:round(q(.95)),p99:round(q(.99)),peak:round(q(1))}:null
}
const complete=meta.durations.map((ms,i)=>{
 const frame=i%120,pass=Math.floor(i/120)
 const row=rows[35+pass*150+frame]
 assert.equal(+row.zoom,meta.poses[frame].zoom)
 assert.equal(row.disabled,'')
 assert.equal(+row.width,meta.canvas[0])
 assert.equal(+row.height,meta.canvas[1])
 return {frame:frame+1,pass,ms,row}
})
function summarize(group){
 const series=key=>stats(group.map(x=>parseFloat(x.row[key])))
 return {fps:round(group.length*1000/group.reduce((s,x)=>s+x.ms,0)),frameMs:stats(group.map(x=>x.ms)),
 ...Object.fromEntries(['cpu','gpu','calls','shadowsCalls','triangles','plantsTris','geometryBytes','textureBytes'].map(k=>[k,series(k)]))}
}
const samples=complete.slice(120)
const vegetation=meta.plants.map((models,i)=>{
 const total=Object.values(models).reduce((a,b)=>a+b.submitted,0)
 const inside=Object.values(models).reduce((a,b)=>a+b.inside,0)
 return {frame:i+1,submitted:total,inside}
})
const result={vegetation,warmup:summarize(complete.slice(0,120)),all:summarize(samples),runs:[0,1,2,3].map(i=>summarize(samples.filter(x=>x.pass===i+1))),
 ranges:[[1,54],[55,82],[83,101],[102,120]].map(([a,b])=>({a,b,...summarize(samples.filter(x=>x.frame>=a&&x.frame<=b))}))}
fs.writeFileSync(base+'-stats.json',JSON.stringify(result,null,2))
console.log(result.all,result.runs.map(x=>x.fps),result.ranges.map(x=>[x.fps,x.cpu?.median,x.gpu?.median,x.frameMs.p95]))
