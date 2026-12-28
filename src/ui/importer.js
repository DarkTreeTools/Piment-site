import { state } from '../state.js'
import { clearIncidents, incidentReporter } from '../diagnostics.js'
import { loadRide } from './ride.js'
import { buildLand } from '../world/land.js'
import { $ } from './viewer.js'
import { parseGPX } from '../world/gpx.js'
import { automaticBike } from '../world/routing.js'

state.importNumber = 0
let privateSelection = false
let pendingFile
function promptImport(file) {
  pendingFile = file
  $('importTitle').textContent = file ? 'Importer ' + file.name : 'Importer un parcours'
  $('importOptions').showModal()
}
$('importer').onclick = () => promptImport()
$('importOptions').oncancel = () => {
  pendingFile = null
}
$('map').ondragover = e => {
  if (e.dataTransfer.types.includes('Files')) e.preventDefault()
}
$('map').ondrop = e => {
  e.preventDefault()
  if (!$('rideLoading').hidden || $('importOptions').open) return
  const files = e.dataTransfer.files
  if (files.length !== 1 || !/\.(gpx|kml|tcx)$/i.test(files[0].name)) {
    $('notice').textContent = 'Dépose un seul fichier GPX, TCX ou KML. ×'
    $('notice').hidden = false
    $('notice').onclick = () => {
      $('notice').hidden = true
    }
    return
  }
  promptImport(files[0])
}
$('cancelImport').onclick = () => {
  pendingFile = null
  $('importOptions').close()
}
function chooseGPX(privateMode) {
  privateSelection = privateMode
  $('importOptions').close()
  const file = pendingFile
  pendingFile = null
  if (file) return importWithRelief(file, privateMode)
  $('file').click()
}
$('choosePrivate').onclick = () => chooseGPX(true)
$('chooseOnline').onclick = () => chooseGPX(false)
const paintFrame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
async function importWithRelief(source, privateMode = false) {
  clearIncidents()
  const logIncident = incidentReporter()
  const id = ++state.importNumber,
    loading = $('rideLoading')
  loading.hidden = false
  $('notice').hidden = true
  $('loadStep').textContent = 'Lecture du parcours'
  for (let el of document.querySelectorAll('header,aside,nav,section,#map')) el.inert = true
  try {
    await paintFrame()
    if (source.size > 15000000) throw Error('Choisis un fichier de moins de 15 Mo.')
    const xml = typeof source === 'string' ? source : await source.text()
    let parsed = parseGPX(xml)
    if (id !== state.importNumber) return
    let terrain = null,
      offline = privateMode
    if (!privateMode) {
      $('loadStep').textContent = 'Valhalla · Vélo de route…'
      const matched = automaticBike(
        parsed.groups,
        () => id === state.importNumber,
        message => {
          $('loadStep').textContent = message
        },
      ).catch(error => {
        logIncident('Valhalla', error)
        return null
      })
      $('loadStep').textContent = 'Relief, biomes et cours d’eau…'
      await paintFrame()
      if (id !== state.importNumber) return
      try {
        terrain = await buildLand(xml, false, matched, false, $('bridgeLookup').checked, (done, total) => {
          if (id === state.importNumber && !offline)
            $('loadStep').textContent = 'Tuiles de la carte · ' + done + '/' + total
        })
      } catch (error) {
        if (error.source !== 'Mapzen') logIncident('Terrain en ligne', error)
        offline = true
      }
    }
    if (id !== state.importNumber) return
    if (offline) {
      $('loadStep').textContent = 'Préparation de la carte locale'
      try {
        terrain = await buildLand(xml, true, null, privateMode)
      } catch (error) {
        logIncident('Terrain local', error)
      }
    }
    if (id !== state.importNumber) return
    $('loadStep').textContent = 'Création de la scène 3D'
    await paintFrame()
    if (id !== state.importNumber) return
    if (terrain) terrain.privateMode = privateMode
    loadRide(xml, terrain, true)
    if (privateMode) {
      $('detail').firstChild.textContent =
        'Mode privé · ' +
        (terrain?.bundled ? 'Relief intégré' : terrain?.valid ? 'Relief estimé du GPX' : 'Tracé local') +
        ' '
      await paintFrame()
      return
    }
    if (offline && terrain?.bundled && $('detail'))
      $('detail').firstChild.textContent = 'Relief Mapzen intégré · Mode local '
    if (offline && !terrain?.bundled && $('reliefState'))
      $('reliefState').textContent = 'Mode local · Relief estimé à partir du GPX.'
    await paintFrame()
  } catch (err) {
    if (id === state.importNumber) {
      $('notice').textContent = err.message + ' ×'
      $('notice').hidden = false
      $('notice').onclick = () => ($('notice').hidden = true)
    }
  } finally {
    if (id === state.importNumber) {
      loading.hidden = true
      for (let el of document.querySelectorAll('header,aside,nav,section,#map')) el.inert = false
    }
  }
}
$('file').onchange = async e => {
  let f = e.target.files[0]
  if (!f) return
  e.target.value = ''
  await importWithRelief(f, privateSelection)
}

export { importWithRelief }
