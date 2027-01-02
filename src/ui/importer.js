import { importTimings } from '../performance.js'
import { updateHorizons, invalidateHorizons } from '../engine/gtao.js'
import { updateSectors } from '../engine/sectors.js'
import { state } from '../state.js'
import { clearIncidents, incidentReporter } from '../diagnostics.js'
import { loadRide } from './ride.js'
import { buildLand } from '../world/land.js'
import { $, draw } from './viewer.js'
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
const prepSteps = [
  [0, 'Checking the route…'],
  [5, 'Waxing the chain…'],
  [20, 'Pumping up the tires…'],
  [36, 'Checking the brakes…'],
  [50, 'Filling the bottles…'],
  [62, 'Packing snacks…'],
  [73, 'Cleaning the lenses…'],
  [83, 'Buckling the helmet…'],
  [94, 'Clipping in…'],
  [100, 'Let’s ride!'],
]
// Keep the decoded XML and the parser document out of the asynchronous
// landscape build. A newly selected file may supersede a pending read.
async function readRoute(source, signal) {
  const xml = typeof source === 'string' ? source : await source.text()
  signal.throwIfAborted()
  return parseGPX(xml)
}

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
  loading.hidden = false
  $('notice').hidden = true
  let percent = 0
  function advance(value, detail) {
    if (signal.aborted) return
    percent = Math.max(percent, Math.round(value))
    const step = prepSteps.findLast(([start]) => percent >= start)[1]
    if ($('loadStep').textContent !== step) $('loadStep').textContent = step
    $('rideProgress').value = percent
    $('loadPercent').textContent = percent + '%'
    $('loadDetail').textContent = detail
  }
  advance(0, 'Reading your route')
  for (let el of document.querySelectorAll('header,aside,nav,section,#map')) el.inert = true
  try {
    await paintFrame()
    signal.throwIfAborted()
    const maxMB = /\.gpx$/i.test(source.name) ? 32 : 15
    if (source.size > maxMB * 1000000) throw Error(`Choisis un fichier de ${maxMB} Mo ou moins.`)
    const read = timing.begin('Lecture et analyse du fichier')
    const parsed = await readRoute(source, signal)
    read()
    if (importId !== state.importNumber) return
    let terrain = null,
      useFallback = false
    const match = timing.begin('Recalage Valhalla ou cache')
    const matched = automaticBike(
      parsed.groups,
      () => importId === state.importNumber,
      message => {
        if (signal.aborted) return
        $('loadDetail').textContent = message
      },
      signal,
    )
      .catch(error => {
        logIncident('Valhalla', error)
        return null
      })
      .finally(match)
    advance(5, 'Locating the terrain')
    const landscape = (value, detail) => {
      advance(value, detail)
      return paintFrame()
    }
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
          if (!useFallback) advance(5 + (45 * done) / total, 'Map tiles · ' + done + ' / ' + total)
        },
        timing,
        signal,
        landscape,
      )
    } catch (error) {
      if (error.source !== 'Mapzen') logIncident('Terrain en ligne', error)
      useFallback = true
    }
    if (importId !== state.importNumber) return
    if (useFallback) {
      advance(5, 'Switching to the offline map')
      try {
        terrain = await buildLand(parsed, true, null, false, undefined, timing, signal, landscape)
      } catch (error) {
        logIncident('Terrain local', error)
      }
    }
    if (importId !== state.importNumber) return
    landDone()
    advance(94, 'Rendering the 3D map')
    await paintFrame()
    if (importId !== state.importNumber) return
    loadRide(parsed, terrain, true, timing)
    // compileAsync alone misses HDR variants and the first upload of HD
    // vertex buffers. Prime the visible sectors behind the loading screen,
    // at the actual camera pose, then restore the normal cut before paint.
    if (terrain?.featureMask?.overview) {
      advance(98, 'Preparing terrain details')
      await paintFrame()
      if (importId !== state.importNumber) return
      const height=state.R.domElement.height*12
      // Touch both sets of buffers while the import screen is visible.
      // A later first-use upload on a road tile would block the zoom.
      try {
        for (const pass of ['detail','grid']) {
          terrain.lod.prime=pass
          updateSectors(terrain,state.C,true,height)
          invalidateHorizons()
          updateHorizons(state.R,state.S,state.C,terrain)
          state.R.render(state.S,state.C)
        }
      } finally {
        terrain.lod.prime=false
        invalidateHorizons()
      }
      draw()
      timing.mark('Terrain détaillé préparé')
    }
    timing.mark('Scène complète soumise')
    advance(100, 'Your map is ready')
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
          if (importId === state.importNumber) timing.mark('Carte visible (estimation)')
          timing.report(status)
        })
      } else timing.report(status)
    } else timing.report('Remplacé')
  }
}
export { importWithRelief }
