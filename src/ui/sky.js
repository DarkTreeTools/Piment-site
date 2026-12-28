import { T, V } from '../engine/math.js'
import { state } from '../state.js'
import { createDome, sunAngles } from '../engine/sky.js'
import { $, sun, draw } from './viewer.js'
import { prepareMist } from '../engine/atmosphere.js'
import { rad } from '../geo.js'
const ambient = state.S.children.find(m => m.isHemisphereLight)
state.solarOrigin = { lat: 46.86 * rad, lon: -71.13 * rad }
state.solarDate = new Date('2027-06-12T12:30:00Z')
state.timeSource = 'Démo'

state.zone = 'America/Toronto'
function civil(d) {
  let f = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: state.zone,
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
  prepareMist(state.S)
  let a = sunAngles(state.solarDate, state.solarOrigin),
    day = Math.min(1, Math.max(0, (a.alt + 8) / 20))
  sun.position.set(a.east, a.up, -a.north).multiplyScalar(35)
  domeUniforms.solarDir.value.copy(sun.position).normalize()
  const tint = domeUniforms.charcoal.value.setHex(0x30353c),
    mean = state.detailSpec?.land?.scene?.userData.landMean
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
  state.S.userData.haze = {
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
  state.S.traverse(o => {
    if (o.isMesh && o.name !== 'Ciel') {
      o.castShadow = !o.userData.water
      o.receiveShadow = true
    }
  })
  state.R.shadowMap.needsUpdate = true
  $('when').textContent = state.solarDate.toLocaleString('fr-CA', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: state.zone,
  })
  $('date').value = $('solarInput').value = civil(state.solarDate)
  const clock = $('solarInput').value.slice(11, 16)
  $('solarHour').textContent = clock
  $('solarRange').value = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))
  $('sunText').textContent =
    (a.up > 0 ? '☀ Soleil' : '☾ Nuit') + ' · ' + a.alt.toFixed(1) + '° · azimut ' + Math.round(a.az) + '°'
  $('source').textContent = state.timeSource + ' · ' + state.zone.replaceAll('_', ' ') + ' · ' + a.source
  draw()
}
function changeTime(value) {
  if (!value) return
  state.solarDate = instant(value.slice(0, 16))
  state.timeSource = 'Départ choisi'
  lightScene()
}
$('solarInput').onchange = e => changeTime(e.target.value)
$('nowSun').onclick = () => {
  state.solarDate = new Date()
  state.timeSource = 'Maintenant'
  lightScene()
}
lightScene()

export { changeTime, rad, instant, civil, lightScene }
