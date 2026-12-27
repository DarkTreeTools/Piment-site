// Miniature neighbourhoods. Plot widths are tied to the building kit, not metres.
function urbanPaint(hd,w,d,nx,nz,cover,use,at,list,roads,courts){
 const span=4096,px=span/Math.max(w,d)
 const cv=document.createElement('canvas');cv.width=Math.round(w*px);cv.height=Math.round(d*px)
 const c=cv.getContext('2d'),sx=cv.width/w,sz=cv.height/d
 c.setTransform(sx,0,0,sz,cv.width/2,cv.height/2)
 function rect(x,z,a,b,color){c.fillStyle=color;c.fillRect(x,z,a,b)}
 const lawns=['#adbe88','#b6bd8b','#9db477','#c2c492','#92b08b','#b7c58a']
 const paving=['#c4beb1','#c5c2b8','#c6bbab','#b4bbba','#d0c5b2','#c2b9af']
 const hard=q=>Math.min(.91,([.08,.13,.32,.27,.54,.7,.86,.15][q?.style]??.28)+.36*(q?.strength||0))
 const base=['#b6c881','#b8c392','#c4c3a8','#bdc099','#c5c0ae','#bcbab4','#afb9b6','#b2c692']
 const map=(x,z)=>Math.floor((z/d+.5)*nz)*nx+Math.floor((x/w+.5)*nx)
 const mask=document.createElement('canvas');mask.width=nx;mask.height=nz
 let mc=mask.getContext('2d')
 for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){
  let k=i+j*nx
  if(cover[k]!==3)continue
  const q=at(i,j),tone=use[k]===2?'#a8b6b5':use[k]===3?'#dbc09c':base[q?.style??3]
  mc.fillStyle=tone;mc.fillRect(i,j,1,1)
 }
 c.drawImage(mask,-w/2,-d/2,w,d)
 // Retain the main OSM network; residential streets only orient plots.
 let major=new Path2D(),minor=new Path2D(),local=new Path2D(),segments=0,localSegments=0
 for(let [u,v,U,V,cls] of roads){
  let a=(u+.5)/nx*w-w/2,b=(v+.5)/nz*d-d/2,x=(U+.5)/nx*w-w/2,z=(V+.5)/nz*d-d/2
  if(cls==='local'){local.moveTo(a,b);local.lineTo(x,z);localSegments++;continue}
  let path=cls==='tertiary'?minor:major
  path.moveTo(a,b);path.lineTo(x,z);segments++
 }
 c.lineJoin=c.lineCap='round'
 c.globalCompositeOperation='source-atop'
 // Gardens grouped in large colour blocks, with orientation from nearby streets.
 for(let j=0;j<nz;j+=3)for(let i=0;i<nx;i+=3){
  let k=i+j*nx
  if(cover[k]!==3)continue
  let q=at(i,j),seed=propNoise(i,j,233)
  c.save();c.translate(((i+.5)/nx-.5)*w,((j+.5)/nz-.5)*d);c.rotate(-(q?.yaw||0))
  if(use[k]===2||use[k]===3){
   rect(-.066,-.05,.137,.11,use[k]===2?'#99aaab':'#d6b589')
   rect(-.062,-.046,.129,.102,use[k]===2?'#b9c4bf':'#e0c59e')
   if(seed>.63){
    rect(-.048,-.035,.096,.066,'#97a1a1')
    for(let v=-.04;v<.045;v+=.016)rect(v,-.034,.002,.019,'#eee0bd')
   }
  }else{
   if(propNoise(i,j,127)<hard(q)){
    rect(-.081,-.073,.156,.15,paving[Math.floor(seed*6)])
    rect(-.075,-.064,.14,.052,seed>.5?'#d2cabc':'#babcb6')
    rect(-.075,-.009,.14,.008,'#dcd4c5')
    if(propNoise(i,j,31)>hard(q)*.84){
     rect(-.072,.007,.094,.054,lawns[Math.floor(seed*6)])
     rect(-.072,.007,.094,.007,'#829671')
    }
   }else{
   rect(-.081,-.073,.156,.15,lawns[Math.floor(seed*6)])
   rect(-.076,.006,.15,.067,lawns[Math.floor(propNoise(i,j,23)*6)])
   if(seed<.42){
    rect(-.079,-.075,.008,.141,'#739656')
    rect(-.079,-.074,.11,.008,'#739656')
   }
   if(seed>.76){
    rect(-.057,-.057,.111,.047,'#88a957')
    for(let h=0;h<4;h++)rect(-.05+h*.027,-.052,.012,.038,'#aac763')
   }
   }
  }
  c.restore()
 }


 const strip=(x,z,a,b,color)=>{c.fillStyle=color;c.beginPath();c.roundRect(x,z,a,b,.006);c.fill()}
 for(let obj of list){
  let {x,z,yaw,name,size}=obj,k=map(x,z),noise=t=>propNoise(x,z,t),seed=noise(914)
  let factory=use[k]===2||/Atelier|Usine|Entrepôt|Silos|Cheminées|Distribution/.test(name),shop=use[k]===3||/Boutique|Tour|Sommet|Résidence|Marché|Dépanneur|Bistro|Station|Bureaux|Galerie marchande|Hôtel/.test(name)
  c.save();c.translate(x,z);c.rotate(-yaw)
  let scale=modelAssetScale*PIMENT_PROPS.scale*size/.4
  c.scale(scale,scale)
  let a=factory?.088:.062+.015*seed,b=factory?.079:.062+.014*noise(4)
  const paved=noise(409)<hard(at(k%nx,Math.floor(k/nx)))
  strip(-a,-b,2*a,2*b,factory?'#91a2a5':shop?'#d5af88':paved?paving[Math.floor(seed*6)]:lawns[Math.floor(seed*lawns.length)])
  if(factory||shop){
   rect(-a+.005,-b+.005,2*a-.01,2*b-.01,factory?'#b4bdbb':'#e7cba6')
   rect(-a,.034,2*a,.024,'#909b9e')
   for(let j=-a+.012;j<a-.008;j+=.018)rect(j,.04,.002,.016,'#f5e6be')
   rect(-.012,.034,.024,b-.034,'#f9dfad')
  }else{
   if(paved){
    rect(-a+.003,b-.017,2*a-.006,.013,'#e4d9c2')
    rect(-a+.004,-b+.004,2*a-.008,.024,'#9eb480')
    rect(.024,.022,.027,b-.039,'#a6a9a6')
   }else for(let j=-a;j<a-.014;j+=.034)rect(j,-b+.004,.014,2*b-.008,'rgba(255,250,187,.13)')
   rect(-.009,.022,.018,b-.018,'#f4dfb2')
   rect(.031,.017,.019,b-.016,'#c6bda9')
   strip(-a+.003,-b+.003,2*a-.006,.009,'#618757')
   if(seed>.48)strip(-a+.003,-b+.006,.009,b*1.55,'#678c54')
   if(seed<.4)for(let j=0;j<3;j++)rect(-a+.013+j*.013,-b+.017,.009,.013,j===1?'#bc7946':'#78934c')
   for(let j=0;j<3;j++){
    let xx=-a+.016+j*.012,zz=.039+noise(j)*.013
    c.beginPath();c.arc(xx,zz,.009,0,Math.PI*2);c.fillStyle=['#578351','#769a49','#457c54'][j];c.fill()
   }
  }
  c.restore()
 }
 c.strokeStyle='#ded8c8';c.lineWidth=.015;c.stroke(local)
 c.strokeStyle='#9fa3a1';c.lineWidth=.009;c.stroke(local)
 // Clip only the gardens and districts to the urban footprint.
 c.globalCompositeOperation='destination-in';c.drawImage(mask,-w/2,-d/2,w,d)
 // Sports markings share the ground surface, its lighting and its mipmaps.
 c.globalCompositeOperation='source-over'
 for(let {x,z,yaw,name} of courts){
  c.save();c.translate(x,z);c.rotate(-yaw)
  const r=.068*PIMENT_PROPS.scale/.8
  c.scale(r,r);c.lineWidth=.064;c.strokeStyle='#fff0cc'
  strip(-1,-.78,2,1.56,'#729951')
  if(name==='Tennis'){
   rect(-.89,-.57,1.78,1.14,'#398a76')
   c.strokeRect(-.78,-.45,1.56,.9)
   c.beginPath();c.moveTo(0,-.56);c.lineTo(0,.56);c.moveTo(-.45,0);c.lineTo(.45,0)
   for(let u of [-.45,.45]){c.moveTo(u,-.45);c.lineTo(u,.45)}
   c.stroke()
  }else{
   c.fillStyle='#d49b63';c.beginPath();c.moveTo(0,.62);c.arc(0,.62,1.23,-.75*Math.PI,-.25*Math.PI);c.closePath();c.fill()
   c.rotate(Math.PI*.25);rect(-.22,-.22,.44,.44,'#87ae59');c.strokeRect(-.39,-.39,.78,.78)
   for(let a of [-.39,.39])for(let b of [-.39,.39])rect(a-.065,b-.065,.13,.13,'#fff0cc')
  }
  c.restore()
 }

 const tex=new T.CanvasTexture(cv);tex.flipY=false;tex.anisotropy=4
 // Continuous road coverage, independent of land use and garden paint.
 const rc=document.createElement('canvas');rc.width=cv.width;rc.height=cv.height
 const ctx=rc.getContext('2d')
 ctx.setTransform(sx,0,0,sz,rc.width/2,rc.height/2)
 ctx.lineJoin=ctx.lineCap='round';ctx.strokeStyle='white'
 for(let [path,width] of [[minor,.014],[major,.023]]){
  ctx.lineWidth=width;ctx.stroke(path)
 }
 const bytes=ctx.getImageData(0,0,rc.width,rc.height).data,alpha=new Uint8Array(rc.width*rc.height)
 for(let i=0;i<alpha.length;i++)alpha[i]=bytes[4*i+3]
 const streets=new T.DataTexture(alpha,rc.width,rc.height,T.RedFormat)
 streets.magFilter=T.LinearFilter;streets.minFilter=T.LinearMipmapLinearFilter
 streets.generateMipmaps=true;streets.anisotropy=4;streets.needsUpdate=true
 rc.width=rc.height=1
 const mat=hd.material[0]||hd.material,compile=mat.onBeforeCompile
 const mix={value:1}
 hd.userData.quartier={mix,segments,localSegments,plots:list.length,courts}
 mat.onBeforeCompile=function(shader,r){
  compile.call(this,shader,r)
  shader.uniforms.streetMask={value:streets};shader.uniforms.cityAtlas={value:tex};shader.uniforms.citySpan={value:new T.Vector2(w,d)};shader.uniforms.cityBlend=mix
  shader.fragmentShader='uniform sampler2D streetMask; uniform sampler2D cityAtlas; uniform vec2 citySpan; uniform float cityBlend;\n'+shader.fragmentShader.replace('#include <roughnessmap_fragment>',`
  vec2 cityUV=groundPos.xz/citySpan+.5;
  vec4 district=texture2D(cityAtlas,cityUV);
  vec4 cityEdge=texture2D(cityAtlas,cityUV+edgeShift*.45,1.75);
  float cityMix=4.*cityEdge.a*(1.-cityEdge.a);
  district=mix(district,cityEdge,.6*cityMix);
  float weightCity=cityBlend*smoothstep(.035,.965,district.a+edgeNoise*.11*cityMix);
  vec3 enamel=pow(district.rgb,vec3(2.2))*(1.+textureTone*.68);
  diffuseColor.rgb=mix(diffuseColor.rgb,enamel,weightCity);
  float streetInk=cityBlend*texture2D(streetMask,groundPos.xz/citySpan+.5).r;
  diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.267,.304,.317),streetInk);
  #include <roughnessmap_fragment>`)
 }
 hd.geometry.addEventListener('dispose',()=>{tex.dispose();streets.dispose()})
}

function streetFronts(roads,w,d,nx,nz){
 const bins=new Map(),radii=new Map(),reach=.28,cell=x=>Math.floor(x/.4)
 for(let [u,v,U,V,cls] of roads){
  const x=(u+.5)/nx*w-w/2,z=(v+.5)/nz*d-d/2,dx=(U-u)*w/nx,dz=(V-v)*d/nz
  const len=Math.hypot(dx,dz)
  if(len<1e-6)continue
  const seg={x,z,dx:dx/len,dz:dz/len,len,half:cls==='local'?.0045:cls==='tertiary'?.007:.0115}
  for(let i=cell(Math.min(x,x+dx)-reach);i<=cell(Math.max(x,x+dx)+reach);i++)
  for(let j=cell(Math.min(z,z+dz)-reach);j<=cell(Math.max(z,z+dz)+reach);j++){
   let key=i+4096*j
   if(!bins.has(key))bins.set(key,[])
   bins.get(key).push(seg)
  }
 }
 // All house doors face local +Z. The horizontal envelope includes eaves.
 return function front(p,scale=.041){
  let {x,z,name,size=1}=p,near=bins.get(cell(x)+4096*cell(z))
  if(!near)return true
  if(!radii.has(name)){
   let geo=miniModel(name),a=geo.attributes.position,r=0
   for(let i=0;i<a.count;i++)r=Math.max(r,Math.hypot(a.getX(i),a.getZ(i)))
   radii.set(name,r);geo.dispose()
  }
  let radius=radii.get(name)*size*scale*modelAssetScale*PIMENT_PROPS.scale
  let best=reach
  for(let s of near){
   let a=x-s.x,b=z-s.z,t=a*s.dx+b*s.dz,side=a*s.dz-b*s.dx
   let beyond=Math.max(0,-t,t-s.len),distance=Math.hypot(side,beyond)
   if(distance<radius+s.half+.009)return false
   if((s.half===.0045&&distance>.15)||distance>=best||beyond>Math.abs(side)*.65)continue
   best=distance
   let sign=side>0?1:-1
   p.yaw=Math.atan2(-sign*s.dz,sign*s.dx)
   p.frontDistance=distance
  }
  return true
 }
}

function townGrid(nx,nz){
 let scenery
// Read only z14 tiles already fetched by the route and land renderers.
const tileKeys=new Set(),landmarks=[],patches=[]
const landmarkTypes=new Map(Object.entries({
 hospital:['Hôpital',10],school:['École',7],university:['École',7],college:['École',6],
 church:['Clocher',9],cathedral:['Basilique',11],basilica:['Basilique',11],
 fire_station:['Caserne',8],townhall:['Mairie',10],library:['Bibliothèque',8],
 stadium:['Aréna',5],ice_rink:['Aréna',8],lighthouse:['Phare',10],
 supermarket:['Marché',5],mall:['Galerie marchande',5],hotel:['Hôtel',5],fuel:['Station',4],
 convenience:['Dépanneur',3],restaurant:['Bistro',2],tennis:['Tennis',5],
 baseball:['Baseball',5],windmill:['moulin',10],barn:['grange',8],farmhouse:['fermette',8],silo:['silo',8]
}))
function detailTile(layers,i,j,cx,cy,s,w,d){
 const key=i+','+j
 if(tileKeys.has(key))return
 tileKeys.add(key)
 const extent=s/16384,left=(i/16384-cx)*s,top=(j/16384-cy)*s
 let streets=layers.transportation
 for(let k=0;k<(streets?.length||0);k++){
  let f=streets.feature(k),p=f.properties
  if(f.type!==2||p.brunnel||!['minor','residential','unclassified','living_street'].includes(p.class))continue
  for(let line of f.loadGeometry())lane(line.map(a=>[((left+extent*a.x/f.extent)/w+.5)*nx-.5,((top+extent*a.y/f.extent)/d+.5)*nz-.5]))
 }
 let buildings=layers.building,poi=layers.poi
 const bins=new Map()
 for(let k=0;k<(buildings?.length||0);k++){
  let f=buildings.feature(k),p=f.properties
  if(f.type!==3||+p.render_min_height>0)continue
  let unit=extent/f.extent
  for(let ring of f.loadGeometry()){
   let area=0,x=0,z=0
   for(let l=0,m=ring.length-1;l<ring.length;m=l++){
    let a=ring[m],b=ring[l],cross=a.x*b.y-b.x*a.y
    area+=cross;x+=(a.x+b.x)*cross;z+=(a.y+b.y)*cross
   }
   if(area<=0)continue
   x/=3*area;z/=3*area
   if(x<0||z<0||x>=f.extent||z>=f.extent)continue
   let u=Math.floor(x/f.extent*8),v=Math.floor(z/f.extent*8),id=u+v*8
   if(!bins.has(id))bins.set(id,{x:left+(u+.5)*extent/8,z:top+(v+.5)*extent/8,side:extent/8,area:0,low:0,mid:0,tall:0,count:0})
   let b=bins.get(id),a=area*.5*unit*unit
   b.area+=a;b.count++
   b[p.render_height>=20?'tall':p.render_height>=9?'mid':'low']+=a
  }
 }
 patches.push(...bins.values())
 for(let k=0;k<(poi?.length||0);k++){
  let f=poi.feature(k),p=f.properties
  if(f.type!==1)continue
  let type=p.man_made||p.subclass||p.class,entry=landmarkTypes.get(type)
  if(p.sport==='tennis'||p.sport==='baseball')entry=landmarkTypes.get(p.sport)
  if(/^(place_of_worship|christian|church)$/.test(type)&&/église|basilique|cathédrale|chapelle|church/i.test(p.name||''))entry=[/cathédrale|basilique/i.test(p.name)?'Basilique':'Clocher',10]
  let fall=type==='waterfall'||(type==='attraction'&&/^(chutes? |cascades? )| falls?$/i.test(p.name||''))
  if(!entry&&!fall)continue
  let pt=f.loadGeometry()[0]?.[0]
  if(!pt||pt.x<0||pt.y<0||pt.x>=f.extent||pt.y>=f.extent)continue
  let x=left+extent*pt.x/f.extent,z=top+extent*pt.y/f.extent
  if(Math.abs(x)>=w/2||Math.abs(z)>=d/2)continue
  if(fall){scenery?.waterfall(x,z,p.name||'',parseFloat(p.height)||0);continue}
  landmarks.push({x,z,model:entry[0],rank:entry[1],label:p.name||'',type})
 }
}

 const roads=[],lanes=[]
 function lane(points){
  let length=0
  for(let i=1;i<points.length;i++)length+=Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1])
  if(length>2.8)lanes.push({points,length})
 }
 const cols=Math.ceil(nx/10),rows=Math.ceil(nz/10),towns=new Map(),zones=[]
 for(let j=0;j<rows;j++)for(let i=0;i<cols;i++)zones.push({i,j,u:i*10+5,v:j*10+5,rx:0,rz:0,length:0,places:[],sites:[],port:false})
 const at=(u,v)=>u<0||v<0||u>=nx||v>=nz?null:zones[Math.floor(u/10)+cols*Math.floor(v/10)]
 function street(x,z,X,Z,cls){
 if(['motorway','primary','trunk','secondary','tertiary'].includes(cls))roads.push([x,z,X,Z,cls])
 let dx=X-x,dz=Z-z,ds=dx*dx+dz*dz
 if(ds<1e-6)return
 let len=Math.sqrt(ds),n=Math.ceil(len/5),q=(dx*dx-dz*dz)/ds,r=2*dx*dz/ds
 for(let i=0;i<n;i++){
 let region=at(x+(i+.5)*dx/n,z+(i+.5)*dz/n)
 if(!region)continue
 region.rx+=(q*q-r*r)*len/n;region.rz+=2*q*r*len/n;region.length+=len/n
 }
 }
 function place(a,u,v){
 let key=Math.round(u*4)+':'+Math.round(v*4)+a.class
 towns.set(key,{u,v,type:a.class,name:a.name||'',rank:+a.rank||99,pop:+a.population||0})
 }
 const use=new Uint8Array(nx*nz)
 function render(scene,hd,w,d,cover,metre,clear){
 // Keep whole local streets, selecting the longest per neighbourhood cell.
 const used=new Set()
 for(let {points} of lanes.sort((a,b)=>b.length-a.length||a.points[0][0]-b.points[0][0]||a.points[0][1]-b.points[0][1])){
  let [u,v]=points[Math.floor(points.length/2)],key=Math.floor(u/6)+1024*Math.floor(v/6)
  if(used.has(key)||u<0||v<0||u>=nx||v>=nz||cover[Math.round(u)+nx*Math.round(v)]!==3)continue
  used.add(key)
  for(let j=1;j<points.length;j++)roads.push([...points[j-1],...points[j],'local'])
 }
 const front=streetFronts(roads,w,d,nx,nz)
 let start=performance.now(),list=[],summary={},centres=[],nearWater=[]
 let cell=w/nx/metre
 for(let p of towns.values()){
 let km={city:10,town:4,village:2.4,hamlet:1.2,suburb:3}[p.type]||2
 p.radius=Math.min(100,Math.max(6,km*1000/cell))
 let a=Math.ceil(p.radius/10)+1
 for(let j=Math.max(0,Math.floor(p.v/10)-a);j<rows&&j<=Math.floor(p.v/10)+a;j++)
 for(let i=Math.max(0,Math.floor(p.u/10)-a);i<cols&&i<=Math.floor(p.u/10)+a;i++)zones[j*cols+i].places.push(p)
 }
 const map=(x,z)=>Math.floor((z/d+.5)*nz)*nx+Math.floor((x/w+.5)*nx)

 for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){
 let k=j*nx+i
 if(cover[k]===1){if(use[k]===4)nearWater.push([i,j]);continue}
 if(cover[k]!==3)continue
 let x=((i+.5)/nx-.5)*w,z=((j+.5)/nz-.5)*d
 if(!clear({x,z}))continue
 let zone=at(i,j)
 zone.sites.push({x,z,i,j,k})
 }
 for(let [x,z] of nearWater)for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++){let q=at(x+a*7,z+b*7);if(q)q.port=true}
 // Choose settlement scale from named places, then specialise by local land use.
 for(let q of zones){
 if(!q.sites.length)continue
 let nearest=null,score=1,industry=0,commerce=0
 for(let p of q.places){
 let dist=Math.hypot(q.u-p.u,q.v-p.v)/p.radius
 if(dist<score){score=dist;nearest=p}
 }
 for(let p of q.sites){industry+=use[p.k]===2;commerce+=use[p.k]===3}
 let dense=q.sites.length>=42||q.length>65
 let big=nearest?.type==='city'&&(nearest.pop>=500000||nearest.rank<=3||q.length>170&&commerce>8)
 let type=nearest?.type
 q.style=industry>=Math.max(2,q.sites.length*.35)?6:
 q.port&&type!=='city'&&type!=='suburb'&&!dense?7:
 type==='hamlet'?0:type==='village'?1:type==='town'?(score<.58?2:3):
 type==='suburb'?3:type==='city'&&score<.64?(big&&score<.31&&dense?5:4):
 type==='city'||dense?3:q.length>25?2:q.sites.length>16?1:0
 q.place=nearest;q.score=score
 q.yaw=Math.hypot(q.rx,q.rz)>.02*q.length?-Math.round(Math.atan2(q.rz,q.rx)*6/Math.PI)*Math.PI/24:0
 }
 const names=['Hameau','Village','Petite ville','Banlieue','Ville moyenne','Métropole','Industrie','Village côtier']
 const families=[
 ['Cottage','chalet','Pignon','Pierre','Galerie'],
 ['Bourg','Cottage','Mansarde','Galerie','Lucarnes','Pierre','Pignon','Jumelé'],
 ['Boutique','Duplex','Bourg','Jumelé','Brique','Rangée','Dépanneur','Triplex','Pignon'],
 ['Pavillon','Bungalow','Jumelé','Rangée','Galerie','Pignon','Lucarnes','chalet','Bungalow','Pavillon'],
 ['Résidence','Duplex','Triplex','Brique','Balcons','Escalier','Cour','Rangée','Mansarde','Triplex','Bistro','Bureaux'],
 ['Tour','Verrière','Bureaux','Hôtel','Gradins','Résidence','Balcons'],
 cityKit.Industrie,
 ['Marinière','Cottage','Galerie','Pignon','Pierre']
 ]
 const occupation=new Map()
 function admit(x,z,r,high){
 let i=Math.floor(x/.25),j=Math.floor(z/.25)
 if(Math.abs(x)+r>w*.5||Math.abs(z)+r>d*.5)return false
 for(let a=i-1;a<=i+1;a++)for(let b=j-1;b<=j+1;b++)
 for(let p of occupation.get(a+b*1024)||[])if((x-p.x)**2+(z-p.z)**2<(r+p.r)**2)return false
 let y=hd.userData.sample(x,z)
 if(!Number.isFinite(y))return false
 let pad=r+(high?.115:0)
 for(let dx of [-pad,0,pad])for(let dz of [-pad,0,pad]){
 let X=x+dx,Z=z+dz
 if(!clear({x:X,z:Z})||Math.abs(X)>=w/2||Math.abs(Z)>=d/2||Math.abs(hd.userData.sample(X,Z)-y)>.075+pad*.26)return false
 }
 let id=i+j*1024
 if(!occupation.has(id))occupation.set(id,[])
 occupation.get(id).push({x,z,r});return true
 }
 // Estimate built coverage using small areas, without treating unobserved
 // districts as empty. Height classes describe massing, not building use.
 for(let p of patches){
  let q=at((p.x/w+.5)*nx,(p.z/d+.5)*nz)
  if(!q)continue
  let a=q.built??={area:0,low:0,mid:0,tall:0,count:0,observed:0}
  for(let key of ['area','low','mid','tall','count'])a[key]+=p[key]
  a.observed+=p.side*p.side
 }
 const measured=[],pins=[],stats={tiles:tileKeys.size,footprints:0,measured:0,fill:0,peak:1}
 for(let q of zones){
  let b=q.built
  if(b)stats.footprints+=b.count
  if(q.style==null)continue
  let city=[2,3,4,5].includes(q.style)
  let roads=Math.min(1,q.length/150),pop=Math.min(1,Math.log10(1+(q.place?.pop||0))/5.8)
  let built=b?Math.min(1,b.area/Math.max(.045,b.observed)/.32):0
  let strength=b?.count>=6?.58*built+.25*roads+.17*pop:.36*roads+.14*pop
  q.strength=strength; q.mult=city?1+PIMENT_PROPS.densityBoost*strength:1
  stats.peak=Math.max(stats.peak,q.mult)
  if(b?.count>=6)measured.push(q)
  q.pins=0
 }
 // Retain exact point positions. Omit markers when roads, water, steep
 // terrain or a previously selected landmark occupy their footprint.
 landmarks.sort((a,b)=>b.rank-a.rank||Number(!!b.label)-Number(!!a.label)||a.x-b.x||a.z-b.z)
 const courts=[],ruralSites=hd.userData.ruralSites=[]
 for(let site of landmarks){
  let {x,z,model,rank,label}=site,k=map(x,z),q=at(k%nx,Math.floor(k/nx))
  if(['moulin','grange','fermette','silo','Tennis','Baseball'].includes(model)){
   let rural={x,z,y:hd.userData.sample(x,z),name:model,yaw:q?.yaw||0,type:site.type}
   if((!['fermette','grange'].includes(model)||front(rural,.042))&&admit(x,z,.14*PIMENT_PROPS.scale,false)){
    const ground=['Tennis','Baseball'].includes(model)
    ;(ground?courts:ruralSites).push(rural)
   }
   continue
  }
  if(!q||q.style==null||cover[k]!==3||q.pins>=Math.max(1,Math.floor(q.sites.length*.068)))continue
  if(label&&pins.some(p=>p.label===label&&Math.hypot(p.x-x,p.z-z)<.65))continue
  let size=rank>=8?1.06:.91
  
  let y=hd.userData.sample(x,z),variant=propNoise(x,z,900)>.5?1:0
  let item={x,y,z,name:model+'~'+variant,yaw:q.yaw,size}
  if(!front(item)||!admit(x,z,.067*size*PIMENT_PROPS.scale,false))continue
  list.push(item)
  pins.push({...site,y});q.pins++
  let key=names[q.style];summary[key]=(summary[key]||0)+1
 }
 stats.pins=pins.length;stats.districts=measured.length

 const available=zones.filter(q=>q.style!=null)
 // Spread fractional density across districts of the same type.
 available.sort((a,b)=>propNoise(a.i,a.j,84)-propNoise(b.i,b.j,84))
 // Buildings per unit of buildable model area, in the same order as names.
 const density=[6,10,15,12,19,25,8,9],remaining=new Float64Array(names.length)
 const cellArea=w*d/(nx*nz)
 for(let q of available){
 let style=q.style,rotation=q.yaw,seed=propNoise(q.i,q.j,110)
 remaining[style]+=q.mult*q.sites.length*cellArea*density[style]*PIMENT_PROPS.density*([2,3,4,5,6].includes(style)?PIMENT_PROPS.cityDensity:1)
 let limit=Math.floor(remaining[style])
 remaining[style]-=limit
 limit=Math.max(0,limit-q.pins)
 if(!limit)continue
 let u=q.u+4*seed-2,v=q.v+4*propNoise(q.i,q.j,111)-2
 let centre=q.sites.reduce((a,b)=>Math.hypot(a.i-u,a.j-v)<Math.hypot(b.i-u,b.j-v)?a:b)

 let count=0
 for(let m=0;m<10+q.sites.length&&count<limit;m++){
 let a=[0,-1,1,0,-1,1,0,-1,1,2][m]*(.143+.032*seed),b=[0,0,0,1,1,1,-1,-1,-1,0][m]*(.152+.035*propNoise(q.i,q.j,112))
 let x=centre.x+a*Math.cos(rotation)+b*Math.sin(rotation),z=centre.z-a*Math.sin(rotation)+b*Math.cos(rotation)
 if(m>=10){let site=q.sites[m-10];x=site.x;z=site.z}
 let k=map(x,z)
 if(cover[k]!==3||at(k%nx,Math.floor(k/nx))!==q)continue
 let r=propNoise(q.i,q.j,250+m),kind=style
 let options=families[kind],name=options[Math.floor(r*options.length)]
 let high=kind===5||kind===4
 let size=(.87+.16*seed)*(kind===5?.84+.26*r:1)
 
 // Sample the observed mixture by occupied area. Keep large institutions
 // reserved for mapped points; fallback buildings are generic silhouettes.
 let pick=arr=>arr[Math.floor(propNoise(k,m,118)*arr.length)],mass=q.built
 if(kind===6||use[k]===2)name=pick(cityKit.Industrie)
 else if(use[k]===3)name=pick(['Boutique','Marché','Galerie marchande','Bureaux'])
 else if(mass?.count>=6&&mass.area>0){
  let draw=propNoise(k,m,823)*mass.area
  name=draw<mass.tall?pick(['Verrière','Gradins','Tour','Bureaux','Sommet']):
   draw<mass.tall+mass.mid?pick(['Résidence','Balcons','Cour','Triplex','Brique','Bureaux']):
   kind===4||kind===5?pick(['Rangée','Duplex','Escalier','Brique','Triplex','Mansarde']):pick(families[kind])
  
 }


 let variant=propNoise(k,8,742)>.5?1:0
 name+='~'+variant
 let item={x,y:hd.userData.sample(x,z),z,name,yaw:rotation,size:size*(.94+.12*propNoise(k,1,89))}
 if(!front(item)||!admit(x,z,(kind===6?.094:.065)*size*PIMENT_PROPS.scale,high))continue
 if(kind!==6&&use[k]!==2&&use[k]!==3&&mass?.count>=6&&mass.area>0)stats.measured++
 else stats.fill++
 if(!count)centres.push({x,z,y:item.y,style:names[kind],place:q.place?.name||''})
 list.push(item);count++;summary[names[kind]]=(summary[names[kind]]||0)+1


 }
 // Carry at most one unplaced building to the next district of the same urban type.
 if(style>=2&&style<=6&&limit>count)remaining[style]+=.8
 }
 stats.aligned=list.filter(p=>p.frontDistance).length
 hd.userData.frontSample=list.filter(p=>p.frontDistance&&/Cottage|Pavillon|Duplex|Bourg|Marinière|Pignon|Galerie|Triplex/.test(p.name)).slice(0,120)
 urbanPaint(hd,w,d,nx,nz,cover,use,at,list,roads,courts)
 miniBatch(scene,list,.041*modelAssetScale)
 hd.userData.towns={stats,pins,models:[...new Set(list.map(p=>p.name.split("~")[0]))],summary,centres,ms:Math.round(performance.now()-start),places:towns.size,districts:available.length,density}
 return front
 }
 return {street,lane,place,use,render,detailTile,set scenery(v){scenery=v}}
}


function townInfo(hd){
 const t=hd.userData.towns,a=t?.stats
 if(!a)return ''
 return '<details><summary>Paysages urbains · '+hd.userData.quartier.plots+' miniatures · '+hd.userData.quartier.courts.length+' terrains de sport</summary>'+a.pins+' repères positionnés avec OpenStreetMap. '+a.districts+' secteurs avec données de bâti. Les autres emplacements et les styles sont illustratifs. Densité locale estimée selon le bâti, les rues et la population disponible.<br><a href="Collection.html" target="_blank" rel="noopener">Collection 3D</a></details>'
}
function landmarkMenu(t){
 let select=document.createElement('select')
 select.style.cssText='max-width:100%;font:600 13px system-ui;padding:9px;border-radius:12px;margin:5px 0;color:#153e3e;background:#fffcf2'
 select.add(new Option('Explorer les repères · '+t.pins.length,''))
 for(let [i,p] of t.pins.entries())select.add(new Option((p.label||p.model)+(p.label?' · '+p.model:''),i))
 select.onchange=()=>{
  if(!select.value)return
  let p=t.pins[+select.value]
  target.set(p.x,p.y,p.z);pitch=p.height!=null?.85:.62;angle=-.42
  zoom=roadBase()/(p.span?Math.max(.85,p.span*1.6):p.height!=null?.72:Math.max(1.42,560*detailSpec.unit))
  draw()
 }
 return select
}
