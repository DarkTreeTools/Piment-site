import { state } from '../state.js'
import { $, roadBase, draw, setRelief } from './viewer.js'
import { fmt } from './format.js'

import { incidentReporter } from '../diagnostics.js'
import { requestData } from '../services.js'
import { services } from '../config.js'

function setupLand(land) {
  const el = $('terrain')
  el.replaceChildren()
  if (land?.place) {
    const place = document.createElement('b')
    place.textContent = land.place
    el.append(place)
  }
  if (land && !land.local) addForestButton(el, land)
  addRouteInfo(el, land)
}

function addForestButton(el, land) {
  const button = document.createElement('button')
  button.textContent = '🌳 Affiner les forêts'
  const msg = document.createElement('small')
  msg.setAttribute('role', 'status')
  el.append(button, msg)
  button.onclick = async function () {
    const logIncident = incidentReporter()
    this.disabled = true
    msg.textContent = 'Recherche…'
    let box = land.box
    try {
      let q =
        '[out:json][timeout:12];(way["natural"="wood"]["leaf_type"](' +
        box +
        ');way["landuse"="forest"]["leaf_type"](' +
        box +
        '););out geom 1000;'
      let data = await requestData(services.overpass.url + encodeURIComponent(q)).then(r => r.json())
      if (land !== state.detailSpec?.land) return
      const ways = land.refine(data.elements)
      setRelief(state.reliefChoice)
      draw()
      let names = [
        ...new Set(
          ways
            .map(
              o =>
                ({ broadleaved: 'feuillus', needleleaved: 'conifères', mixed: 'forêt mixte' })[
                  o.tags.leaf_type
                ],
            )
            .filter(Boolean),
        ),
      ]
      msg.textContent = names.length
        ? 'Types cartographiés dans le secteur : ' + names.join(', ')
        : 'Aucun type identifié ici. Les arbres restent symboliques.'
    } catch (error) {
      logIncident('Overpass', error)
      msg.textContent = 'Service forestier indisponible.'
      this.disabled = false
    }
  }
}

function addRouteInfo(el, land) {
  const net = land?.network
  const box = document.createElement('div')
  if (land?.hd?.userData.towns?.pins?.length) box.append(landmarkMenu(land.hd.userData.towns))
  if (land?.hd?.userData.scenery?.pins.length) {
    const places = landmarkMenu(land.hd.userData.scenery)
    places.options[0].text = 'Chutes et ponts hors parcours'
    box.append(places)
  }
  for (let [a, b, preview] of net?.unverified || []) {
    let warning = document.createElement('div')
    warning.style.cssText = 'background:#fff0d6;padding:8px;color:#804000;border-radius:8px'
    warning.textContent =
      'Du km ' +
      fmt(a / 1000) +
      ' au km ' +
      fmt(b / 1000) +
      (preview ? ' · Passage à vérifier.' : ' · Accès à vélo à vérifier.')
    box.append(warning)
  }
  el.append(box)
}

function landmarkMenu(t) {
  let select = document.createElement('select')
  select.style.cssText =
    'max-width:100%;font:600 13px system-ui;padding:9px;border-radius:12px;margin:5px 0;color:#153e3e;background:#fffcf2'
  select.add(new Option('Explorer les repères · ' + t.pins.length, ''))
  for (let [i, p] of t.pins.entries()) select.add(new Option(p.label || p.model, i))
  select.onchange = () => {
    if (!select.value) return
    let p = t.pins[+select.value]
    state.target.set(p.x, p.y, p.z)
    state.pitch = p.height != null ? 0.85 : 0.62
    state.angle = -0.42
    state.zoom =
      roadBase() /
      (p.span
        ? Math.max(0.85, p.span * 1.6)
        : p.height != null
          ? 0.72
          : Math.max(1.42, 560 * state.detailSpec.unit))
    draw()
  }
  return select
}

export { setupLand }
