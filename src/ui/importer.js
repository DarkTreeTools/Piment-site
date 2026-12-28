import { state } from '../state.js'
import { clearIncidents, incidentReporter } from '../diagnostics.js'
import { loadRide } from './ride.js'
import { buildLand } from '../world/land.js'
import { $ } from './viewer.js'
import { parseGPX } from '../world/gpx.js'
import { automaticBike } from '../world/routing.js'

state.importNumber = 0
// Le clic doit rester synchrone pour ouvrir le sélecteur natif, notamment sur Safari.
const fileInput = $('file')
$('importer').onclick = () => fileInput.click()
fileInput.onchange = () => {
  const file = fileInput.files[0]
  fileInput.value = ''
  if (file) return importWithRelief(file)
}
$('map').ondragover = event => {
  if (event.dataTransfer.types.includes('Files')) event.preventDefault()
}
$('map').ondrop = event => {
  event.preventDefault()
  if (!$('rideLoading').hidden) return
  const files = event.dataTransfer.files
  if (files.length !== 1 || !/\.(gpx|kml|tcx)$/i.test(files[0].name)) {
    showImportError('Dépose un seul fichier GPX, TCX ou KML.')
    return
  }
  return importWithRelief(files[0])
}
function showImportError(message) {
  const notice = $('notice')
  notice.textContent = message + ' ×'
  notice.hidden = false
  notice.onclick = () => {
    notice.hidden = true
  }
}
const paintFrame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
async function importWithRelief(source) {
  clearIncidents()
  const logIncident = incidentReporter()
  const importId = ++state.importNumber,
    loading = $('rideLoading')
  loading.hidden = false
  $('notice').hidden = true
  $('loadStep').textContent = 'Lecture du parcours'
  for (let el of document.querySelectorAll('header,aside,nav,section,#map')) el.inert = true
  try {
    await paintFrame()
    if (source.size > 15000000) throw Error('Choisis un fichier de moins de 15 Mo.')
    const xml = typeof source === 'string' ? source : await source.text()
    const parsed = parseGPX(xml)
    if (importId !== state.importNumber) return
    let terrain = null,
      useFallback = false
    $('loadStep').textContent = 'Valhalla · Vélo de route…'
    const matched = automaticBike(
      parsed.groups,
      () => importId === state.importNumber,
      message => {
        $('loadStep').textContent = message
      },
    ).catch(error => {
      logIncident('Valhalla', error)
      return null
    })
    $('loadStep').textContent = 'Relief, biomes et cours d’eau…'
    await paintFrame()
    if (importId !== state.importNumber) return
    try {
      terrain = await buildLand(xml, false, matched, $('bridgeLookup').checked, (done, total) => {
        if (importId === state.importNumber && !useFallback)
          $('loadStep').textContent = 'Tuiles de la carte · ' + done + '/' + total
      })
    } catch (error) {
      if (error.source !== 'Mapzen') logIncident('Terrain en ligne', error)
      useFallback = true
    }
    if (importId !== state.importNumber) return
    if (useFallback) {
      $('loadStep').textContent = 'Préparation de la carte locale'
      try {
        terrain = await buildLand(xml, true)
      } catch (error) {
        logIncident('Terrain local', error)
      }
    }
    if (importId !== state.importNumber) return
    $('loadStep').textContent = 'Création de la scène 3D'
    await paintFrame()
    if (importId !== state.importNumber) return
    loadRide(xml, terrain, true)
    if (useFallback && terrain?.bundled && $('detail'))
      $('detail').firstChild.textContent = 'Relief Mapzen intégré · Mode local '
    if (useFallback && !terrain?.bundled && $('reliefState'))
      $('reliefState').textContent = 'Mode local · Relief estimé à partir du GPX.'
    await paintFrame()
  } catch (err) {
    if (importId === state.importNumber) showImportError(err.message)
  } finally {
    if (importId === state.importNumber) {
      loading.hidden = true
      for (let el of document.querySelectorAll('header,aside,nav,section,#map')) el.inert = false
    }
  }
}
export { importWithRelief }
