import { $, svg, draw } from './viewer.js'
import { fmt } from './format.js'
import { state } from '../state.js'
import { world } from '../config.js'
function bindProfile({ profile, total, valid, points, land }, summary) {
  $('area').setAttribute('d', profile)
  $('line').removeAttribute('d')
  Array.from($('info').children).forEach(
    (t, i) => (t.textContent = fmt((state.distanceKm * i) / 5) + (i === 5 ? ' km' : '')),
  )
  svg.onpointermove = e => {
    let rect = svg.getBoundingClientRect(),
      f = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      target = f * total
    let a = 0,
      b = points.length - 1
    while (a < b) {
      let m = (a + b) >> 1
      if (points[m].d < target) a = m + 1
      else b = m
    }
    let p = points[a],
      q = points[Math.max(0, a - 1)],
      t = p.d === q.d ? 1 : (target - q.d) / (p.d - q.d)
    state.activePoint = (q.display || q.v).clone().lerp(p.display || p.v, t)
    if (land && !land.local)
      state.activePoint.y = land.height(state.activePoint.x, state.activePoint.z) + world.clearance
    $('line').setAttribute('d', 'M' + 600 * f + ' 0v85')
    $('read').textContent =
      fmt(target / 1000) + ' km' + (valid ? ' · ' + fmt(q.e + (p.e - q.e) * t) + ' m' : '')
    draw()
  }
  svg.onpointerleave = () => {
    $('line').removeAttribute('d')
    $('read').textContent = summary
    state.activePoint = null
    draw()
  }
}
export { bindProfile }
