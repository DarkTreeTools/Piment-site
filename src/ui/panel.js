import { $ } from './viewer.js'
import { speeds } from './ride-form.js'
import { fmt } from './format.js'
import { state } from '../state.js'
function showRide({ name, valid, hi, lo, nearStart, total, gain, vertical, scale }) {
  $('start').textContent = '⚑ Départ'
  $('peak').hidden = !valid || hi === lo || nearStart
  $('peak').textContent = '▲ ' + fmt(hi) + ' m'
  state.distanceKm = total / 1000
  let dist = fmt(state.distanceKm) + ' km',
    up = valid ? fmt(Math.round(gain)) + ' m D+' : 'D+ indisponible',
    summary = dist + ' · ' + up
  document.querySelectorAll('h1').forEach(t => (t.textContent = name))
  let stats = document.querySelectorAll('#card article b')
  stats[1].textContent = dist
  stats[2].textContent = valid ? up : '—'
  let minutes = Math.round((state.distanceKm * 60) / speeds[+$('level').value])
  $('duration').textContent = Math.floor(minutes / 60) + ' h ' + String(minutes % 60).padStart(2, '0')
  $('detail').hidden = false
  $('detail').textContent =
    (valid
      ? 'D+ brut · relief ×' + fmt(vertical / scale)
      : 'Altitudes absentes ou incomplètes · tracé à plat') + ' · Décor fictif '
  let back = document.createElement('button')
  back.textContent = 'Fermer le parcours'
  back.onclick = () => location.reload()
  $('detail').append(back)
  $('summary').textContent = $('read').textContent = summary
  return summary
}
export { showRide }
