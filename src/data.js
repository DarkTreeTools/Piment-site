import { incidentReporter } from './diagnostics.js'
// Regional datasets (Québec) served next to the page and fetched on demand.
// data/manifest.json lists the available tiles:
//  - atlasNames  : bioclimatic domain names (index = pixel value)
//  - atlasKeys   : {"lat,lon": imageCount} 3° tiles, data/atlas/lat_lon_<i>.png (0 = cover, 1 = domain)
//  - fieldKeys   : ["x,y"] 0.1° parcel tiles, data/fields/x_y.bin (gzip)
let regionalManifestJob = null
function regionalManifest() {
  const logIncident = incidentReporter()
  return (regionalManifestJob ??= fetch('data/manifest.json')
    .then(r => {
      if (!r.ok) throw Error('HTTP ' + r.status)
      return r.json()
    })
    .catch(error => {
      logIncident('Données régionales', error)
      regionalManifestJob = null
      return { atlasNames: [], atlasKeys: {}, fieldKeys: [] }
    }))
}
const regionalFile = (folder, key, suffix) => 'data/' + folder + '/' + key.replace(',', '_') + suffix

export { regionalManifest, regionalFile }
