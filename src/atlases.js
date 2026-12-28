function cyclingProfile(groups, project, valid) {
  const bins = new Map(),
    samples = [],
    lines = [],
    key = (i, j) => i + 100000 * j
  const median = a => a.sort((a, b) => a - b)[a.length >> 1]
  for (let group of groups) {
    let line = [],
      last = -Infinity
    for (let i = 0; i < group.length; i++) {
      let p = group[i]
      if (i && i < group.length - 1 && p.d - last < 5) continue
      let q = project(p)
      last = p.d
      if (valid) {
        let near = group.slice(Math.max(0, i - 3), i + 4).filter(a => Math.abs(a.d - p.d) < 35)
        q.e = median(near.map(a => a.e))
        let k = key(Math.floor(q.x / 40), Math.floor(q.z / 40))
        if (!bins.has(k)) bins.set(k, [])
        bins.get(k).push(q)
        samples.push(q)
      }
      line.push(q)
    }
    lines.push({ line })
  }
  function localGrid(w, d, nx, nz, unit) {
    let n = (nx + 1) * (nz + 1),
      v = new Float32Array(n),
      wt = new Float32Array(n)
    if (!samples.length) return v
    for (let p of samples) {
      let k = Math.round(((p.x * unit) / w + 0.5) * nx) + (nx + 1) * Math.round(((p.z * unit) / d + 0.5) * nz)
      v[k] += p.e
      wt[k]++
    }
    let mean = samples.reduce((a, p) => a + p.e, 0) / samples.length
    for (let i = 0; i < n; i++) v[i] = wt[i] ? v[i] / wt[i] : mean
    for (let pass = 0; pass < 110; pass++)
      for (let i = 0; i < n; i++)
        if (!wt[i]) {
          let x = i % (nx + 1),
            s = nx + 1
          v[i] =
            (v[x ? i - 1 : i] + v[x < nx ? i + 1 : i] + v[i < s ? i : i - s] + v[i + s < n ? i + s : i]) *
            0.25
        }
    return v
  }
  function bind(dem, unit, vertical, min, local) {
    if (!samples.length) return dem
    let offsets = []
    for (let i = 0; i < samples.length; i += Math.max(1, Math.floor(samples.length / 800))) {
      let p = samples[i]
      offsets.push(dem(p.x * unit, p.z * unit) / vertical + min - p.e)
    }
    let offset = local ? 0 : median(offsets)
    return (x, z) => {
      let h = dem(x, z),
        u = x / unit,
        v = z / unit,
        i = Math.floor(u / 40),
        j = Math.floor(v / 40),
        sum = 0,
        weight = 0
      for (let a = i - 1; a <= i + 1; a++)
        for (let b = j - 1; b <= j + 1; b++)
          for (let p of bins.get(key(a, b)) || []) {
            let r = (p.x - u) ** 2 + (p.z - v) ** 2
            if (r >= 1600) continue
            let t = (1 - r / 1600) ** 3 / (100 + r)
            sum += p.e * t
            weight += t
          }
      if (!weight) return h
      let target = (sum / weight + offset - min) * vertical
      return !local && Math.abs(target - h) > 70 * vertical ? h : target
    }
  }
  return { lines, localGrid, bind }
}

function finishRoadMaterials(list) {
  for (let m of [2, 3]) {
    list[m].customProgramCacheKey = () => 'piment-cycle-' + m
    list[m].onBeforeCompile = shader => {
      shader.vertexShader =
        'attribute vec3 roadInfo; attribute vec4 roadA,roadB; varying vec3 vRoad; varying vec4 ra,rb;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvRoad=roadInfo;ra=roadA;rb=roadB;',
        )
      shader.fragmentShader =
        'varying vec3 vRoad; varying vec4 ra,rb;\n' +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `
 #include <color_fragment>
 float lane=abs(vRoad.x);
 float aa=max(.007,fwidth(vRoad.x)*.6);
 float dashed=smoothstep(.38,.46,fract(vRoad.y*.65));
 float grain=fract(sin(dot(floor(vRoad.xy*vec2(34.,68.)),vec2(23.,83.)))*2437.);
 vec3 base=diffuseColor.rgb*max(0.,1.-ra.y-rb.z-rb.w)
 +ra.y*vec3(.094,.108,.124)+rb.z*vec3(.027,.068,.074)
 +rb.w*vec3(.48,.34,.195)*(.88+.24*grain);
 float singleLine=ra.z*(1.-smoothstep(.027,.027+aa,lane));
 float doubleLine=(ra.w+rb.x+rb.y)*(1.-smoothstep(.018,.018+aa,abs(lane-.048)));
 float bikeLine=rb.z*dashed*(1.-smoothstep(.085,.085+aa,lane));
 float white=(rb.x+rb.y)*dashed*(1.-smoothstep(.015,.015+aa,abs(lane-.49)));
 float visibility=vRoad.z*(1.-smoothstep(.08,.32,aa));
 base=mix(base,vec3(1.,.65,.06),clamp(singleLine+doubleLine,0.,1.)*visibility);
 base=mix(base,vec3(.93),white*visibility);
 diffuseColor.rgb=mix(base,vec3(.065,.86,.265),clamp(${m === 2 ? 'rb.z' : 'bikeLine*visibility'},0.,1.));
 `,
        )
    }
  }
}

async function northAtlas(cx, cy, s, w, d, minWidth) {
  const logIncident = incidentReporter()
  const lon = u => 360 * (cx + ((u - 0.5) * w) / s - 0.5),
    lat = v => (180 / PI) * Math.atan(Math.sinh(tau * (0.5 - cy - ((v - 0.5) * d) / s)))
  const bounds = [lon(0), lat(1), lon(1), lat(0)]
  if (bounds[0] > -50 || bounds[2] < -180 || bounds[1] > 84 || bounds[3] < 5) return null
  const nalURL =
    'https://tiledimageservices7.arcgis.com/oF9CDB4lUYF7Um9q/arcgis/rest/services/NA_NALCMS_landcover_2020v2_30m/ImageServer'
  const rivers =
    'https://services1.arcgis.com/V0HKtaD602PKtWJz/arcgis/rest/services/HydroRIVERS_NA/FeatureServer/29'
  const lakes =
    'https://services5.arcgis.com/caWDr9qv9f34KIAZ/arcgis/rest/services/HydroLAKES_Polygons/FeatureServer/0'
  const projection = proj4(
    'EPSG:4326',
    '+proj=laea +lat_0=45 +lon_0=-100 +x_0=0 +y_0=0 +ellps=WGS84 +units=m +no_defs',
  )
  const span = (Math.max(w, d) / s) * 40075017 * cos(lat(0.5) * rad)
  let z = Math.max(0, Math.min(10, Math.floor(Math.log2((30720 * 680) / span)))),
    res = 30720 / 2 ** z
  function pixel(u, v) {
    let [x, y] = projection.forward([lon(u), lat(v)])
    return [(x + 4410000) / res, (4310000 - y) / res]
  }
  let keys = new Set(),
    tiles = new Map(),
    fail = 0
  for (let j = 0; j <= 16; j++)
    for (let i = 0; i <= 16; i++) {
      let [x, y] = pixel(i / 16, j / 16)
      keys.add(Math.floor(x / 256) + ',' + Math.floor(y / 256))
    }
  const hydroCanvas = document.createElement('canvas')
  hydroCanvas.width = hydroCanvas.height = 1024
  const reaches = []
  const streamCanvas = hydroCanvas.cloneNode(false),
    counts = { rivers: null, lakes: null }
  async function hydro(url, isLake) {
    const brush = (isLake ? hydroCanvas : streamCanvas).getContext('2d')
    let field = isLake ? 'Hylak_id' : 'HYRIV_ID,DIS_AV_CMS,ORD_STRA,ORD_CLAS,UPLAND_SKM,NEXT_DOWN',
      key = isLake ? 'lakes' : 'rivers'
    let features = []
    for (let page = 0; page < 5; page++) {
      let q = new URLSearchParams({
        f: 'json',
        geometry: bounds.map(n => n.toFixed(5)).join(','),
        geometryType: 'esriGeometryEnvelope',
        inSR: 4326,
        outSR: 4326,
        spatialRel: 'esriSpatialRelIntersects',
        outFields: field,
        returnGeometry: true,
        maxAllowableOffset: Math.max(0.00001, (bounds[3] - bounds[1]) / 1800),
        geometryPrecision: 6,
        resultOffset: features.length,
        resultRecordCount: 1000,
      })
      let json = await requestData(url + '/query?' + q).then(r => r.json())
      if (!json.features) throw Error(json.error?.message || key)
      features.push(...json.features)
      if (!json.exceededTransferLimit || !json.features.length) break
      if (page === 4) counts.partial = true
    }
    const flowFor = isLake ? null : reachFlow(features)
    let retained = isLake ? null : mainReaches(features)
    counts[key] = features.length
    if (!isLake) counts.hidden = 0
    for (let f of features) {
      let paths = isLake ? f.geometry?.rings : f.geometry?.paths
      if (!paths) continue
      let width = isLake ? 0 : 4 * Math.sqrt(Math.max(0, Number(f.attributes.DIS_AV_CMS) || 0))
      if (!isLake && !retained.has(Number(f.attributes.HYRIV_ID))) {
        counts.hidden++
        continue
      }
      const current = isLake ? null : flowFor(f)
      let segments = []
      brush.beginPath()
      for (let path of paths) {
        let last = null
        for (let i = 0; i < path.length; i++) {
          let [L, A] = path[i],
            x = (((L / 360 + 0.5 - cx) * s) / w + 0.5) * 1024,
            y = (((0.5 - Math.asinh(Math.tan(A * rad)) / tau - cy) * s) / d + 0.5) * 1024
          if (i) {
            brush.lineTo(x, y)
            if (!isLake) segments.push([last[0], last[1], x, y])
          } else brush.moveTo(x, y)
          last = [x, y]
        }
      }
      if (isLake) brush.fill('evenodd')
      else {
        if (segments.length) reaches.push({ segments, q: +f.attributes.DIS_AV_CMS || 0, ...current })
        brush.lineWidth = Math.min(16, (Math.max(minWidth, width) * 1024) / span)
        brush.lineCap = brush.lineJoin = 'round'
        for (let [a, b, x, y] of segments) {
          let dx = (x - a) * w,
            dz = (y - b) * d,
            len = Math.hypot(dx, dz)
          if (!len) continue
          brush.strokeStyle =
            'rgb(' +
            Math.round(128 + (126 * current.sign * dx) / len) +
            ',' +
            Math.round(128 + (126 * current.sign * dz) / len) +
            ',' +
            Math.round(128 + 600 * (current.speed - 1)) +
            ')'
          brush.beginPath()
          brush.moveTo(a, b)
          brush.lineTo(x, y)
          brush.stroke()
        }
      }
    }
  }
  async function landcover() {
    await Lerc.load({ locateFile: () => lercURL })
    let jobs = Array.from(keys)
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        while (jobs.length) {
          let key = jobs.pop(),
            [x, y] = key.split(',')
          try {
            let buf = await requestData(nalURL + '/tile/' + z + '/' + y + '/' + x).then(r => r.arrayBuffer())
            let decoded = Lerc.decode(buf)
            tiles.set(key, decoded.pixels[0])
          } catch (e) {
            fail++
            logIncident('NALCMS', e)
          }
        }
      }),
    )
  }
  let state = await Promise.allSettled([landcover(), hydro(lakes, true), hydro(rivers, false)])
  state.forEach((job, i) => {
    if (job.status === 'rejected') logIncident(['NALCMS', 'HydroLAKES', 'HydroRIVERS'][i], job.reason)
  })
  let mask = hydroCanvas.getContext('2d').getImageData(0, 0, 1024, 1024).data,
    streams = streamCanvas.getContext('2d').getImageData(0, 0, 1024, 1024).data
  let cells = 0,
    wet = 0,
    classes = new Map()
  function sample(u, v) {
    let [x, y] = pixel(u, v),
      tile = tiles.get(Math.floor(x / 256) + ',' + Math.floor(y / 256)),
      code = tile?.[(Math.floor(y) & 255) * 256 + (Math.floor(x) & 255)] || 0
    let pos = 4 * (Math.floor(u * 1024) + 1024 * Math.floor(v * 1024)),
      water = mask[pos + 3] > 60 ? 1 : streams[pos + 3] > 60 ? 2 : 0
    if (water) wet++
    if (code > 0 && code <= 19) {
      cells++
      classes.set(code, (classes.get(code) || 0) + 1)
    } else code = 0
    return [
      code,
      water,
      water === 2 ? (streams[pos] - 128) / 126 : 0,
      water === 2 ? (streams[pos + 1] - 128) / 126 : 0,
      water === 2 ? 1 + (streams[pos + 2] - 128) / 600 : 1,
    ]
  }
  function summary() {
    let names = [
      '',
      'Conifères',
      'Taïga',
      'Feuillus tropicaux persistants',
      'Feuillus tropicaux caducs',
      'Feuillus',
      'Forêt mixte',
      'Arbustes tropicaux',
      'Arbustes',
      'Prairies tropicales',
      'Prairies',
      'Toundra arbustive',
      'Toundra herbacée',
      'Lichens et mousses',
      'Milieux humides',
      'Cultures',
      'Sol nu',
      'Bâti',
      'Eau',
      'Neige et glace',
    ]
    let main = [...classes]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([i]) => names[i])
      .join(' · ')
    let source = cells
      ? 'NALCMS 2020 · ' + res + ' m' + (fail ? ' · partiel' : '')
      : 'NALCMS indisponible · sources secondaires'
    let report =
      'HydroRIVERS · ' +
      (counts.rivers == null
        ? 'indisponible'
        : counts.rivers - counts.hidden + '/' + counts.rivers + ' tronçons retenus') +
      ' · Lacs HydroLAKES · ' +
      (counts.lakes ?? 'indisponible') +
      (counts.partial ? ' · partiel' : '')
    return (
      '<div style="margin-top:9px"><b>' +
      main +
      '</b><small>' +
      source +
      '<br>' +
      report +
      '</small></div><details><summary>Sources nord-américaines</summary><small>Occupation du sol adaptée de la <a href="https://www.cec.org/north-american-environmental-atlas/land-cover-30m-2020/">CCE, NALCMS 2020</a>. HydroSHEDS · <a href="https://www.hydrosheds.org/products/hydrorivers">HydroRIVERS</a> (Lehner et Grill, 2013) et <a href="https://www.hydrosheds.org/products/hydrolakes">HydroLAKES</a> (Messager et al., 2016). Copies ArcGIS <a href="https://www.arcgis.com/home/item.html?id=b200768835b84b1bb5e7f8af0e6564f4">rivières</a> et <a href="https://www.arcgis.com/home/item.html?id=859e495f61de4b708cf39409afeddd66">lacs</a>. Tronçons principaux sélectionnés selon le débit, le rang et le bassin versant. Largeur symbolique. Les plans d’eau cartographiés restent visibles.</small></details>'
    )
  }
  return { reaches, sample, summary, counts, classes, stats: () => [tiles.size, cells, wet, counts, res] }
}

// Cartographic selection, independent of the estimated line width.
function mainReaches(features) {
  const byId = new Map(),
    keep = new Set()
  for (let f of features) {
    const a = f.attributes
    byId.set(Number(a.HYRIV_ID), a)
    const order = Number(a.ORD_STRA) || 0,
      flow = Number(a.DIS_AV_CMS) || 0,
      area = Number(a.UPLAND_SKM) || 0
    const main = Number(a.ORD_CLAS) === 1
    if (order >= 4 || flow >= 10 || (main && (order >= 3 || flow >= 2 || area >= 250)))
      keep.add(Number(a.HYRIV_ID))
  }
  // Follow each retained reach downstream in the loaded area, including narrow links.
  for (let id of keep) {
    let a = byId.get(id),
      next = Number(a?.NEXT_DOWN)
    if (next > 0 && byId.has(next) && !keep.has(next)) keep.add(next)
  }
  return keep
}

function reachFlow(features) {
  const byId = new Map(),
    upstream = new Map()
  for (const f of features) {
    const a = f.attributes,
      id = Number(a.HYRIV_ID),
      next = Number(a.NEXT_DOWN)
    byId.set(id, f)
    if (next > 0) {
      if (!upstream.has(next)) upstream.set(next, [])
      upstream.get(next).push(f)
    }
  }
  function ends(f) {
    const paths = f?.geometry?.paths || []
    return paths.flatMap(p => (p.length > 1 ? [p[0], p.at(-1)] : []))
  }
  return f => {
    const a = f.attributes,
      q = a.DIS_AV_CMS
    // A bounded artistic velocity, not a conversion of discharge to m/s.
    const speed =
      q == null || !Number.isFinite(+q) || +q < 0
        ? 1
        : 0.82 + 0.36 * Math.min(1, Math.log10(1 + Number(q)) / 4)
    const own = ends(f),
      down = ends(byId.get(Number(a.NEXT_DOWN)))
    const links = down.length ? down : (upstream.get(Number(a.HYRIV_ID)) || []).flatMap(ends)
    let sign = 1,
      verified = false
    if (own.length && links.length) {
      const first = own[0],
        last = own.at(-1),
        c = Math.cos((first[1] * Math.PI) / 180)
      const dist = p => Math.min(...links.map(b => Math.hypot((p[0] - b[0]) * c, p[1] - b[1])))
      const x = dist(first),
        y = dist(last)
      if (Math.min(x, y) < 0.001 && Math.abs(x - y) > 1e-6) {
        verified = true
        sign = (down.length ? x < y : x > y) ? -1 : 1
      }
    }
    return { speed, sign, verified }
  }
}

async function biomeAtlas(cx, cy, s, w, d, privateMode = false) {
  const logIncident = incidentReporter()
  const { atlasNames: names, atlasKeys: tiles } = privateMode
      ? { atlasNames: [], atlasKeys: {} }
      : await regionalManifest(),
    cache = new Map(),
    domains = new Map(),
    counts = new Map()
  const lon = u => 360 * (cx + ((u - 0.5) * w) / s - 0.5),
    lat = v => (180 / PI) * Math.atan(Math.sinh(tau * (0.5 - cy - ((v - 0.5) * d) / s)))
  let start = x => 3 * Math.floor(x / 3)
  for (let a = start(lat(1)); a <= start(lat(0)); a += 3)
    for (let b = start(lon(0)); b <= start(lon(1)); b += 3) {
      let key = a + ',' + b
      if (!tiles[key] || cache.size >= 12) continue
      let x = Math.max(0, Math.floor((lon(0) - b) * 750)),
        y = Math.max(0, Math.floor((a + 3 - lat(0)) * 750))
      let W = Math.min(2250, Math.ceil((lon(1) - b) * 750)) - x,
        H = Math.min(2250, Math.ceil((a + 3 - lat(1)) * 750)) - y
      if (!W || !H) continue
      let data = []
      try {
        for (let i = 0; i < tiles[key]; i++) {
          let img = new Image()
          img.src = regionalFile('atlas', key, '_' + i + '.png')
          await img.decode()
          let c = document.createElement('canvas')
          c.width = W
          c.height = H
          let ctx = c.getContext('2d')
          ctx.drawImage(img, -x, -y)
          let rgba = ctx.getImageData(0, 0, W, H).data,
            arr = new Uint8Array(W * H)
          for (let i = 0; i < arr.length; i++) arr[i] = rgba[i * 4]
          data.push(arr)
          c.width = 0
        }
      } catch (error) {
        logIncident('Atlas des biomes', error)
        continue
      }
      cache.set(key, { x, y, W, data })
    }
  function sample(u, v) {
    let L = lon(u),
      A = lat(v),
      a = start(A),
      b = start(L),
      tile = cache.get(a + ',' + b)
    if (!tile) return [0, 0]
    let j = (Math.floor((a + 3 - A) * 750) - tile.y) * tile.W + Math.floor((L - b) * 750) - tile.x
    let dom = tile.data[1][j],
      cover = tile.data[0][j]
    if (dom) domains.set(dom, (domains.get(dom) || 0) + 1)
    if (cover) counts.set(cover, (counts.get(cover) || 0) + 1)
    return [
      dom,
      { 10: 2, 20: 5, 30: 6, 40: 4, 50: 3, 60: 7, 70: 8, 80: 1, 90: 9, 95: 2, 100: 10 }[cover] || 0,
    ]
  }
  function summary() {
    let labels = [...domains]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([k]) => names[k])
    if (!counts.size) return ''
    return (
      '<details open><summary><b>' +
      (labels.join(' · ') || 'Occupation du sol') +
      '</b></summary><small>' +
      (counts.size ? 'WorldCover 2021 · aperçu ≈ 150 m' : 'WorldCover indisponible ici') +
      '<br>' +
      (labels.length
        ? 'Formes des arbres estimées selon le domaine régional.'
        : 'Arbres stylisés selon les données disponibles.') +
      '</small></details><details><summary>Sources des biomes</summary><small>© Gouvernement du Québec, MRNF · <a href="https://www.donneesquebec.ca/recherche/dataset/systeme-hierarchique-de-classification-ecologique-du-territoire">Domaines bioclimatiques</a> rastérisés. © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium · <a href="https://esa-worldcover.org/en/data-access">v200 réduite</a> · <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a></small></details>'
    )
  }
  return { sample, summary, counts }
}
let importNumber = 0
async function openLocal(xml) {
  clearIncidents()
  let id = ++importNumber
  loadRide(xml)
  let rev = revision
  try {
    let land = await buildLand(xml, true)
    if (id === importNumber && revision === rev && land.available) loadRide(xml, land)
  } catch (err) {
    if (id === importNumber) report('Terrain local', err)
  }
}
