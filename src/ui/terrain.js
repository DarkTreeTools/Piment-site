import { state } from '../state.js'
import { $, roadBase, draw, setRelief } from './viewer.js'
import { fmt } from './format.js'

import { incidentReporter } from '../diagnostics.js'
import { requestData } from '../services.js'
import { services } from '../config.js'

state.revision = 0
function setupLand(xml, land, openLocal) {
  ++state.revision
  const el = $('terrain')
  if (!land || land.local || land.privateMode) {
    el.innerHTML =
      '<small id="reliefState" role="status">Mode hors ligne · relief du parcours uniquement.</small>'
    if (land) {
      $('detail').firstChild.textContent = land.valid
        ? 'Relief estimé à partir du GPX '
        : 'Sans altitude · sol plat '
      el.insertAdjacentHTML('afterbegin', land.bio + '<div>' + land.notes + '</div>')
    }
    if (land?.privateMode) {
      $('reliefState').textContent = 'Aucun service cartographique interrogé.'
      return
    }
    bikeControls(el, xml, land)
    return
  }
  $('detail').firstChild.textContent =
    'Terrain ×' +
    fmt(state.reliefChoice) +
    ' · Profil GPX ' +
    (land.valid ? '(D+ brut)' : 'sans altitude') +
    ' '
  el.innerHTML =
    '<b></b><div></div><small>Relief simplifié · <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">Mapzen / AWS</a> · <a href="https://openfreemap.org/" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://openmaptiles.org/">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a></small><button>🌳 Affiner les forêts</button><small>Envoie les limites de la carte à Overpass (OSM).</small><button>Retour hors ligne</button>'
  el.firstChild.textContent = land.place || 'Paysage du parcours'
  el.children[1].textContent = land.notes
  el.lastChild.onclick = () => openLocal(xml)
  el.children[3].onclick = async function () {
    const logIncident = incidentReporter()
    this.disabled = true
    let msg = this.nextSibling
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
  el.insertAdjacentHTML('beforeend', land.bio)
  bikeControls(el, xml, land)
}

function bridgePicker(net) {
  let menu = document.createElement('select'),
    audit = net.bridgeAudit,
    choices = []
  menu.style.cssText =
    'width:auto;max-width:100%;background:#fffdf4;color:#163b39;border-radius:18px;padding:9px 12px;font:600 14px system-ui'
  let count = net.decks.length,
    review = audit?.review || 0
  menu.add(
    new Option(
      count +
        ' pont' +
        (count === 1 ? '' : 's') +
        ' détecté' +
        (count === 1 ? '' : 's') +
        (review ? ' · ' + review + ' à vérifier' : '') +
        (!audit || audit.unknownMetres || net.missing || net.remaining || net.ratio < 0.999
          ? ' · couverture partielle'
          : ''),
      '-1',
    ),
  )
  for (let d of net.decks.slice().sort((a, b) => b.at(-1).s - a.at(-1).s)) {
    let name =
      {
        beam: 'Poutres',
        truss: 'Treillis',
        suspension: 'Suspendu',
        arch: 'Arc',
        'cable-stayed': 'Haubans',
        'simple-suspension': 'Suspendu',
      }[d.model] || 'Poutres'
    menu.add(
      new Option(
        name +
          ' · ' +
          Math.round(d.at(-1).s / net.unit) +
          ' m' +
          (d.detectedBy === 'water' ? ' · estimé' : ''),
        choices.length,
      ),
    )
    choices.push(d)
  }
  for (let p of audit?.pending || []) {
    menu.add(new Option('À vérifier · eau sur ' + Math.round(p.length) + ' m', choices.length))
    choices.push(p)
  }
  menu.onchange = () => {
    let d = choices[+menu.value]
    if (!d) return
    let span = 0
    if (Array.isArray(d)) {
      span = d.at(-1).s
      state.target.copy(d[Math.floor(d.length / 2)])
      state.angle = Math.atan2(d[0].z - d.at(-1).z, d.at(-1).x - d[0].x) + 0.38
    } else state.target.set(d.x * net.unit, 0, d.z * net.unit)
    state.pitch = 0.58
    state.zoom = roadBase() / Math.max(280 * net.unit, span * 1.45)
    draw()
  }
  return menu
}

function bikeControls(el, xml, land) {
  let net = land?.network,
    box = document.createElement('div')
  box.style.cssText = 'padding:8px 0;line-height:1.4'
  let label = document.createElement('strong')
  label.textContent = net?.source
    ? 'Valhalla ' + net.source + ' · Vélo de route · © OpenStreetMap'
    : net?.roads.length
      ? 'OpenStreetMap · ' + Math.round(net.ratio * 100) + ' % du trajet associé au réseau'
      : 'Guide GPX seul · Aucune chaussée cartographiée'
  if (net?.remaining) label.textContent += ' · Connexions manquantes : ' + net.remaining
  if (land?.hd?.userData.towns?.pins?.length) box.append(landmarkMenu(land.hd.userData.towns))
  if (net?.decks) box.append(bridgePicker(net))
  if (land?.hd?.userData.scenery?.pins.length) {
    const places = landmarkMenu(land.hd.userData.scenery)
    places.options[0].text = 'Chutes et ponts hors parcours'
    box.append(places)
  }
  box.append(label)
  if (net?.previews) label.textContent += ' · Raccords simulés non vérifiés : ' + net.previews
  for (let [a, b, preview] of net?.unverified || []) {
    let warning = document.createElement('div')
    warning.style.cssText = 'background:#fff0d6;padding:8px;color:#804000;border-radius:8px'
    warning.textContent =
      'Du km ' +
      fmt(a / 1000) +
      ' au km ' +
      fmt(b / 1000) +
      (preview
        ? ' · Raccord simulé. Route et accès vélo non vérifiés.'
        : ' · Liaison cartographique OSM. Passage à vélo non confirmé par Valhalla.')
    box.append(warning)
  }
  if (net?.paths?.length) {
    let names = [
        'Autres routes',
        'Rues locales',
        'Routes secondaires',
        'Routes principales',
        'Boulevards',
        'Autoroutes',
        'Pistes cyclables',
        'Chemins non asphaltés',
      ],
      stats = new Map()
    for (let line of net.paths) stats.set(line.style, (stats.get(line.style) || 0) + line.at(-1).s / net.unit)
    let key = document.createElement('details'),
      summary = document.createElement('summary')
    summary.textContent = 'Distance par type de voie'
    key.append(summary)
    for (let [type, m] of [...stats].sort((a, b) => b[1] - a[1])) {
      let item = document.createElement('div')
      item.textContent = names[type] + ' · ' + fmt(m / 1000) + ' km'
      key.append(item)
    }
    let text = document.createElement('small')
    text.textContent = 'Longueur cartographiée, tronçons communs comptés une seule fois.'
    key.append(text)
    box.append(key)
  }
  let note = document.createElement('small')
  note.textContent =
    net?.source === 'public'
      ? 'Valhalla public · Coordonnées seules, sans heure ni altitude.'
      : net?.source
        ? 'Traitement Valhalla local.'
        : 'Valhalla indisponible ou trajet non reconnu.'
  box.append(note)
  el.append(box)
}

function landmarkMenu(t) {
  let select = document.createElement('select')
  select.style.cssText =
    'max-width:100%;font:600 13px system-ui;padding:9px;border-radius:12px;margin:5px 0;color:#153e3e;background:#fffcf2'
  select.add(new Option('Explorer les repères · ' + t.pins.length, ''))
  for (let [i, p] of t.pins.entries())
    select.add(new Option((p.label || p.model) + (p.label ? ' · ' + p.model : ''), i))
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
