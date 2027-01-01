import { importTimings } from '../performance.js'
import { state } from '../state.js'
import { clearIncidents, incidentReporter } from '../diagnostics.js'
import { loadRide } from './ride.js'
import { buildLand } from '../world/land.js'
import { $, setWaterPaused } from './viewer.js'
import { parseGPX } from '../world/gpx.js'
import { automaticBike } from '../world/routing.js'

state.importNumber = 0
let activeImport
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
async function importWithRelief(source, selectedAt) {
  activeImport?.abort()
  const controller = new AbortController()
  activeImport = controller
  const { signal } = controller
  clearIncidents()
  const logIncident = incidentReporter()
  const importId = ++state.importNumber,
    loading = $('rideLoading')
  const timing = importTimings(importId, selectedAt)
  timing.mark('Début du traitement')
  let status = 'Interrompu'
  setWaterPaused(true)
  loading.hidden = false
  $('notice').hidden = true
  $('loadStep').textContent = 'Lecture du parcours'
  for (let el of document.querySelectorAll('header,aside,nav,section,#map')) el.inert = true
  try {
    await paintFrame()
    if (source.size > 15000000) throw Error('Choisis un fichier de moins de 15 Mo.')
    const read = timing.begin('Lecture et analyse du fichier')
    const xml = typeof source === 'string' ? source : await source.text()
    const parsed = parseGPX(xml)
    read()
    if (importId !== state.importNumber) return
    let terrain = null,
      useFallback = false
    $('loadStep').textContent = 'Valhalla · Vélo de route…'
    const match = timing.begin('Recalage Valhalla ou cache')
    const matched = automaticBike(
      parsed.groups,
      () => importId === state.importNumber,
      message => {
        if (signal.aborted) return
        $('loadStep').textContent = message
      },
      signal,
    )
      .catch(error => {
        logIncident('Valhalla', error)
        return null
      })
      .finally(match)
    $('loadStep').textContent = 'Relief, biomes et cours d’eau…'
    await paintFrame()
    if (importId !== state.importNumber) return
    const landDone = timing.begin('Construction du paysage avec attentes')
    try {
      terrain = await buildLand(
        parsed,
        false,
        matched,
        false,
        (done, total) => {
          if (importId === state.importNumber && !useFallback)
            $('loadStep').textContent = 'Tuiles de la carte · ' + done + '/' + total
        },
        timing,
        signal,
      )
    } catch (error) {
      if (error.source !== 'Mapzen') logIncident('Terrain en ligne', error)
      useFallback = true
    }
    if (importId !== state.importNumber) return
    if (useFallback) {
      $('loadStep').textContent = 'Préparation de la carte locale'
      try {
        terrain = await buildLand(parsed, true, null, false, undefined, timing, signal)
      } catch (error) {
        logIncident('Terrain local', error)
      }
    }
    if (importId !== state.importNumber) return
    landDone()
    $('loadStep').textContent = 'Création de la scène 3D'
    await paintFrame()
    if (importId !== state.importNumber) return
    loadRide(parsed, terrain, true, timing)
    timing.mark('Scène complète soumise')
    await paintFrame()
    status = useFallback ? 'Secours' : 'Terminé'
  } catch (err) {
    status = 'Erreur'
    if (importId === state.importNumber) showImportError(err.message)
  } finally {
    controller.abort()
    if (activeImport === controller) activeImport = null
    if (importId === state.importNumber) {
      loading.hidden = true
      for (let el of document.querySelectorAll('header,aside,nav,section,#map')) el.inert = false
      if (status === 'Terminé' || status === 'Secours') {
        timing.mark('Commandes disponibles')
        // Une occasion de peinture après retrait du voile, sans bloquer l’import.
        paintFrame().then(() => {
          if (importId === state.importNumber) {
            timing.mark('Carte visible (estimation)')
            setWaterPaused(false)
          }
          timing.report(status)
        })
      } else {
        setWaterPaused(false)
        timing.report(status)
      }
    } else timing.report('Remplacé')
  }
}
export { importWithRelief }
