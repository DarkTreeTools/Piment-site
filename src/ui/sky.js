import { updateGrading } from '../engine/grading.js'
import { daylight } from '../engine/daylight.js'
import { solarExposure } from '../engine/hdr.js'
import { V } from '../engine/math.js'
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
    light = daylight(a)
  updateGrading(a)
  state.R.toneMappingExposure = solarExposure(a.alt)
  sun.position.set(a.east, a.up, -a.north).multiplyScalar(35)
  domeUniforms.solarDir.value.copy(sun.position).normalize()
  domeUniforms.horizon.value.copy(light.horizon)
  domeUniforms.zenith.value.copy(light.zenith)
  sun.intensity = light.intensity
  sun.color.copy(light.direct)
  ambient.intensity = light.ambient
  ambient.color.copy(light.diffuse)
  ambient.groundColor.copy(light.bounce)
  state.S.userData.haze = {
    low: light.low,
    sky: light.sky,
    gold: light.gold,
    view: new V(),
    away: sun.position.clone().normalize().negate(),
  }
  document.body.style.background = light.backdrop.getStyle()
  state.S.traverse(o => {
    if (o.isMesh && o.name !== 'Ciel' && !o.userData.routeOverlay) {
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
  $('sunText').textContent = a.up > 0 ? '☀ Jour' : '☾ Nuit'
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
