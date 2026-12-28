import './ui/sky.js'
import { importWithRelief } from './ui/importer.js'
import { parseGPX } from './world/gpx.js'
import { biomeAtlas } from './world/atlases.js'
import { fieldAtlas } from './world/farm.js'
import { incidents } from './diagnostics.js'
import { state } from './state.js'
import { serviceNames } from './services.js'

if (new URLSearchParams(location.search).has('test')) {
  window.piment = { importWithRelief, parseGPX, biomeAtlas, fieldAtlas, incidents, state }
}

document.getElementById('importer').title = 'Mode privé ou carte enrichie · ' + serviceNames
