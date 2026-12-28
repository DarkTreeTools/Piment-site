const rad = PI / 180,
  ambient = S.children.find(m => m.isHemisphereLight)
let solarOrigin = { lat: 46.86 * rad, lon: -71.13 * rad },
  solarDate = new Date('2027-06-12T12:30:00Z'),
  timeSource = 'Démo'

let zone = 'America/Toronto'
function civil(d) {
  let f = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(d)
      .map(o => [o.type, o.value]),
  )
  return f.year + '-' + f.month + '-' + f.day + 'T' + f.hour + ':' + f.minute
}
function instant(value) {
  let utc = Date.parse(value + 'Z'),
    t = utc
  for (let j = 0; j < 3; j++) t += utc - Date.parse(civil(new Date(t)) + 'Z')
  return new Date(t)
}
function sunAngles(d, p) {
  let day = (+d - Date.UTC(2020, 0, 1)) / 86400000,
    i = Math.floor(day),
    t = day - i,
    D = +d / 86400000 - 10957.5
  let ra, dec, source
  if (i >= 0 && i + 1 < database.length) {
    let [a, b] = database[i],
      [c, e] = database[i + 1]
    ra = a + (((c - a + 540) % 360) - 180) * t
    dec = (b + (e - b) * t) * rad
    source = 'NASA/JPL Horizons'
  } else {
    let m = (357.529 + 0.98560028 * D) * rad,
      L = (280.459 + 0.98564736 * D + 1.915 * sin(m) + 0.02 * sin(2 * m)) * rad,
      eps = (23.439 - 0.00000036 * D) * rad
    ra = Math.atan2(cos(eps) * sin(L), cos(L)) / rad
    dec = Math.asin(sin(eps) * sin(L))
    source = 'Estimation hors base'
  }
  let hour = (280.46061837 + 360.98564736629 * D - ra) * rad + p.lon
  let east = -cos(dec) * sin(hour),
    north = sin(dec) * cos(p.lat) - cos(dec) * cos(hour) * sin(p.lat),
    up = sin(dec) * sin(p.lat) + cos(dec) * cos(hour) * cos(p.lat)
  return {
    east,
    north,
    up,
    az: (Math.atan2(east, north) / rad + 360) % 360,
    alt: Math.asin(up) / rad,
    source,
  }
}

function createDome() {
  const uniforms = {
    solarDir: (S.userData.airSun ??= { value: new V(0, 1, 0) }),
    charcoal: { value: new T.Color() },
  }
  const material = new T.ShaderMaterial({
    uniforms,
    side: T.BackSide,
    depthWrite: false,
    vertexShader: `
 varying vec3 skyDir;
 void main(){
 skyDir=position;
 vec4 p=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);
 gl_Position=p.xyww;
 }`,
    fragmentShader: `
 ${clearAirGLSL()}
 uniform vec3 solarDir,charcoal;
 varying vec3 skyDir;
 void main(){
 vec3 d=normalize(skyDir);
 float s=solarDir.y,day=smoothstep(-.095,.16,s);
 vec3 sky=clearAir(d,solarDir,1.);
 sky*=vec3(1.)+vec3(-.045,.085,.19)*day*smoothstep(.015,.52,d.y);
  vec3 light=exp(-vec3(.052,.121,.286)/sqrt(max(s,0.)*max(s,0.)+.004));
 float chord=length(d-solarDir);
 float above=smoothstep(-.00025,.00025,d.y)*smoothstep(-.005,0.,s);
 float halo=.35/(1.+180.*chord*chord)+2.2/(1.+12500.*chord*chord);
 float aa=max(.00015,fwidth(chord));
 float disc=1.-smoothstep(.00465-aa,.00465+aa,chord);

 sky+=above*(light*halo+disc*vec3(1.6,1.15,.63));
 vec3 base=charcoal*(.55+.45*day)*(.78+.22*(1.+min(0.,d.y)));
 gl_FragColor=vec4(mix(base,sky,smoothstep(-.89,.025,d.y)),1.);
 #include <colorspace_fragment>
 }`,
  })
  const dome = new T.Mesh(new T.SphereGeometry(1, 40, 24), material)
  dome.frustumCulled = false
  dome.renderOrder = 999
  dome.name = 'Ciel'
  S.add(dome)
  return uniforms
}
const domeUniforms = createDome()
let sliderFrame = 0
$('solarRange').oninput = () => {
  let m = +$('solarRange').value,
    time = String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0')
  $('solarHour').textContent = time
  cancelAnimationFrame(sliderFrame)
  sliderFrame = requestAnimationFrame(() => changeTime($('solarInput').value.slice(0, 10) + 'T' + time))
}

function lightScene() {
  prepareMist(S)
  let a = sunAngles(solarDate, solarOrigin),
    day = Math.min(1, Math.max(0, (a.alt + 8) / 20))
  sun.position.set(a.east, a.up, -a.north).multiplyScalar(35)
  domeUniforms.solarDir.value.copy(sun.position).normalize()
  const tint = domeUniforms.charcoal.value.setHex(0x30353c),
    mean = detailSpec?.land?.scene?.userData.landMean
  if (mean)
    tint.lerp(
      mean.clone().multiplyScalar(0.04 / Math.max(0.02, mean.r * 0.213 + mean.g * 0.715 + mean.b * 0.072)),
      0.38,
    )
  sun.intensity = a.up <= 0 ? 0 : Math.min(2.35, Math.sqrt(a.up) * 3.1)
  sun.color.set(0xff963e).lerp(new T.Color(0xfff8ea), Math.min(1, Math.max(0, a.alt / 32)))
  ambient.intensity = 0.45 + day * 1.08
  ambient.color.set(0x8196e0).lerp(new T.Color(0xffffff), day)

  let low = day * (1 - T.MathUtils.smoothstep(a.alt, 2, 32))
  S.userData.haze = {
    low,
    sky: new T.Color(0x243451).lerp(new T.Color(0xc2e3ec), day),
    gold: new T.Color(0xffce9b),
    view: new V(),
    away: sun.position.clone().normalize().negate(),
  }
  document.body.style.background = new T.Color(0x152844)
    .lerp(new T.Color(0xa7deeb), day)
    .lerp(new T.Color(0xffd5ad), 0.32 * low)
    .getStyle()
  S.traverse(o => {
    if (o.isMesh && o.name !== 'Ciel') {
      o.castShadow = !o.userData.water
      o.receiveShadow = true
    }
  })
  R.shadowMap.needsUpdate = true
  $('when').textContent = solarDate.toLocaleString('fr-CA', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: zone,
  })
  $('date').value = $('solarInput').value = civil(solarDate)
  const clock = $('solarInput').value.slice(11, 16)
  $('solarHour').textContent = clock
  $('solarRange').value = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))
  $('sunText').textContent =
    (a.up > 0 ? '☀ Soleil' : '☾ Nuit') + ' · ' + a.alt.toFixed(1) + '° · azimut ' + Math.round(a.az) + '°'
  $('source').textContent = timeSource + ' · ' + zone.replaceAll('_', ' ') + ' · ' + a.source
  draw()
}
function changeTime(value) {
  if (!value) return
  solarDate = instant(value.slice(0, 16))
  timeSource = 'Départ choisi'
  lightScene()
}
$('solarInput').onchange = e => changeTime(e.target.value)
$('nowSun').onclick = () => {
  solarDate = new Date()
  timeSource = 'Maintenant'
  lightScene()
}
lightScene()
