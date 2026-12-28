import { buildRide } from '../world/ride.js'
import { clearRide } from '../engine/scene.js'
import { state } from '../state.js'
import { marker, setRoadScale, initialPitch, mapPoint, draw } from './viewer.js'
import { unitsPerMetre } from '../geo.js'
import { buildLand } from '../world/land.js'
import { report, clearIncidents } from '../diagnostics.js'
import { bindProfile } from './profile.js'
import { showRide } from './panel.js'
import { tzlookup } from '../../lib/tz-lookup.js'
import { rad, instant, civil, lightScene } from './sky.js'
import { setupLand } from './terrain.js'
async function openLocal(xml) {
  clearIncidents()
  let id = ++state.importNumber
  loadRide(xml)
  let rev = state.revision
  try {
    let land = await buildLand(xml, true)
    if (id === state.importNumber && state.revision === rev && land.available) loadRide(xml, land)
  } catch (err) {
    if (id === state.importNumber) report('Terrain local', err)
  }
}

function loadRide(xml, land = null, freshImport = false) {
  const ride = buildRide(xml, land)
  const { rideGroup, modelTracks, w, d, valid, lo, vertical, scale, points } = ride
  state.modelTracks = modelTracks
  clearRide(marker)
  setRoadScale(land ? unitsPerMetre(scale, points[0].lat) : scale, land, valid, lo, vertical)
  state.S.add(rideGroup)
  state.tracks = land?.network?.paths || []
  state.custom = true
  state.pitch = initialPitch
  state.activePoint = null
  state.target.set(0, 1, 0)
  state.angle = 0
  state.zoom = 1
  state.extent = Math.max(19, Math.hypot(w, d) + 1)
  state.pts = [points[0].v]
  state.high = ride.high
  marker.position.copy(mapPoint(state.pts[0])).y += 0.17
  bindProfile(ride, showRide(ride))
  state.solarOrigin = points[0]
  try {
    state.zone = tzlookup(state.solarOrigin.lat / rad, state.solarOrigin.lon / rad)
    new Intl.DateTimeFormat('fr-CA', { timeZone: state.zone })
  } catch (error) {
    report('Fuseau horaire', error)
    state.zone = 'UTC'
  }
  if (!land || freshImport) {
    let stamp = state.solarOrigin.time
    if (stamp && /(Z|[+-]\d\d:\d\d)$/i.test(stamp) && Number.isFinite(Date.parse(stamp))) {
      state.solarDate = new Date(stamp)
      state.timeSource = 'Heure du GPX'
    } else if (
      stamp &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(stamp) &&
      Number.isFinite(Date.parse(stamp + 'Z'))
    ) {
      state.solarDate = instant(stamp.slice(0, 16))
      state.timeSource = 'Heure locale du GPX'
    } else {
      const year = civil(new Date()).slice(0, 4)
      state.solarDate = instant(year + '-07-15T15:00')
      state.timeSource = '15 juillet à 15 h par défaut · GPX sans heure'
    }
  }
  lightScene()
  setupLand(xml, land, openLocal)
  draw()
}

export { loadRide }
