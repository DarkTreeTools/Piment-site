import { $ } from './viewer.js'

export function setupLand(land) {
  const el = $('terrain')
  el.replaceChildren()
  if (land?.place) {
    const place = document.createElement('b')
    place.textContent = land.place
    el.append(place)
  }
}
