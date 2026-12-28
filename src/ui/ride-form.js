import { changeTime } from './sky.js'
import { $ } from './viewer.js'
import { state } from '../state.js'
let joined = false
function toggle() {
  $('edit').hidden = !$('edit').hidden
  $('card').hidden = !$('edit').hidden
}
$('create').onclick = () => {
  if ($('edit').hidden) toggle()
}
$('cancel').onclick = toggle
$('join').onclick = () => {
  joined = !joined
  $('join').textContent = joined ? 'Quitter la ride' : 'Rejoindre la ride　→'
  $('count').textContent = 'Démo · ' + (joined ? 6 : 5) + ' / 8 cyclistes'
  $('people').lastElementChild.textContent = joined ? '+3' : '+2'
}
let speeds = [16, 21, 24, 28, 31, 35]
speeds.forEach((s, i) =>
  $('level').add(new Option((i ? '🌶️'.repeat(i) : '🫑') + ' ' + s + ' km/h', i, false, i == 3)),
)
$('edit').onsubmit = e => {
  e.preventDefault()
  let i = +$('level').value,
    s = speeds[i],
    m = Math.round((state.distanceKm * 60) / s)
  changeTime($('date').value)
  $('heat').textContent = (i ? '🌶️'.repeat(i) : '🫑') + ' ' + i + '/5'
  $('speed').textContent = s + ' km/h'
  $('duration').textContent = Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0')
  $('count').textContent = 'Démo · 1 / ' + $('places').value + ' cyclistes'
  $('people').innerHTML = '<i>Moi</i>'
  $('join').textContent = 'Modifier ma ride'
  $('join').onclick = toggle
  toggle()
}

export { speeds }
