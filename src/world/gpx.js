import { localOffset } from '../geo.js'

// Formats XML lus en mémoire. Aucune résolution de lien distant KML.
function readSegments(doc, all) {
  const root = doc.documentElement.localName
  const value = (node, key) => node.getElementsByTagNameNS('*', key)[0]?.textContent.trim()
  if (root === 'TrainingCenterDatabase') {
    return all(doc, 'Track').map(track =>
      all(track, 'Trackpoint')
        .filter(p => all(p, 'Position').length)
        .map(p => ({
          lat: value(p, 'LatitudeDegrees'),
          lon: value(p, 'LongitudeDegrees'),
          e: value(p, 'AltitudeMeters'),
          time: value(p, 'Time'),
        })),
    )
  }
  if (root === 'kml') {
    return all(doc, 'LineString').map(line => {
      const coords = value(line, 'coordinates')
      if (!coords) return []
      return coords.split(/\s+/).map(point => {
        const [lon, lat, e] = point.split(',')
        return { lat, lon, e }
      })
    })
  }
  if (root !== 'gpx') throw Error('Format inconnu. Utilise un GPX, TCX ou KML.')
  const tracks = all(doc, 'trkseg')
  const tag = tracks.length ? 'trkpt' : 'rtept'
  // Consume the native XML collection directly. A long activity may have
  // hundreds of thousands of samples, including timestamp and sensor tags.
  function* points(seg) {
    let first = true
    for (const p of seg.getElementsByTagNameNS('*', tag)) {
      yield {
        lat: p.getAttribute('lat')?.trim(),
        lon: p.getAttribute('lon')?.trim(),
        e: value(p, 'ele'),
        time: first ? value(p, 'time') : null,
      }
      first = false
    }
  }
  return (tracks.length ? tracks : all(doc, 'rte')).map(points)
}

function parseGPX(xml, Parser = DOMParser) {
  const doc = new Parser().parseFromString(xml, 'application/xml'),
    all = (el, key) => Array.from(el.getElementsByTagNameNS('*', key))
  if (!doc.documentElement || all(doc, 'parsererror').length) throw Error('Fichier XML illisible.')
  const parts = readSegments(doc, all)
  let total = 0,
    lo = Infinity,
    hi = -Infinity,
    valid = true,
    x = 0,
    z = 0,
    prev
  const groups = parts
    .map(seg => {
      const before = { prev, x, z, valid, lo, hi }
      let first = true,
        out = []
      for (let { lat, lon, e, time } of seg) {
        if (!lat || !lon || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180))
          throw Error('Coordonnées GPS invalides.')
        lat = (Number(lat) * Math.PI) / 180
        lon = (Number(lon) * Math.PI) / 180
        if (prev) {
          const { dx, dz } = localOffset(prev, lat, lon)
          if (!first) {
            let d = Math.hypot(dx, dz)
            if (d < 0.01) continue
            total += d
          }
          x += dx
          z += dz
        }
        if (!e || !Number.isFinite(+e)) valid = false
        else {
          lo = Math.min(lo, +e)
          hi = Math.max(hi, +e)
        }
        prev = {
          time: first ? time : null,
          lat,
          lon,
          x,
          z,
          e: +e,
          d: total,
        }
        out.push(prev)
        first = false
      }
      // Discarded one-point segments must not influence the profile or origin.
      if (out.length < 2) ({ prev, x, z, valid, lo, hi } = before)
      return out
    })
    .filter(g => g.length > 1)
  if (total < 1 || !groups.length) throw Error('Aucune trace ou route exploitable dans ce fichier.')
  return {
    groups,
    total,
    lo,
    hi,
    valid,
    name: (
      all(doc, 'name')[0]?.textContent.trim() ||
      all(doc, 'Name')[0]?.textContent.trim() ||
      'Ma ride'
    ).slice(0, 55),
  }
}

export { parseGPX }
