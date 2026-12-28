const valLocal = 'http://127.0.0.1:8002',
  valDemo = 'https://valhalla1.openstreetmap.de'
function decodeRoadShape(encoded) {
  if (typeof encoded !== 'string') throw Error('Géométrie absente')
  let i = 0,
    lat = 0,
    lon = 0,
    out = []
  function delta() {
    let v = 0,
      shift = 0,
      b
    do {
      if (i >= encoded.length || shift > 30) throw Error('Géométrie invalide')
      b = encoded.charCodeAt(i++) - 63
      if (b < 0 || b > 63) throw Error('Coordonnée invalide')
      v |= (b & 31) << shift
      shift += 5
    } while (b >= 32)
    return v & 1 ? ~(v >>> 1) : v >>> 1
  }
  while (i < encoded.length) {
    lat += delta()
    lon += delta()
    if (Math.abs(lat) > 90000000 || Math.abs(lon) > 180000000) throw Error('Coordonnée hors limites')
    out.push({ lat: (lat * Math.PI) / 180e6, lon: (lon * Math.PI) / 180e6, id: lat + '/' + lon })
  }
  return out
}
async function matchBike(groups, host, current = () => true) {
  if (host === valLocal) {
    let status = await fetch(host + '/status', {
      signal: AbortSignal.timeout(1200),
      credentials: 'omit',
      redirect: 'error',
    }).then(r => r.json())
    if (!status.version && !status.tileset_last_modified) throw Error('Valhalla local absent')
  }
  let parts = []
  for (let group of groups) {
    if (parts.length) await new Promise(resolve => setTimeout(resolve, 1100))
    if (!current()) throw Error('Import remplacé')
    let step = Math.max(24, (group.at(-1).d - group[0].d) / 1450),
      last = -Infinity,
      shape = []
    for (let p of group) {
      if (p.d - last < step && p !== group.at(-1)) continue
      last = p.d
      shape.push({ lat: +((p.lat * 180) / Math.PI).toFixed(6), lon: +((p.lon * 180) / Math.PI).toFixed(6) })
    }
    let body = {
      shape,
      costing: 'bicycle',
      costing_options: { bicycle: { bicycle_type: 'Road' } },
      shape_match: 'map_snap',
      shape_format: 'polyline6',
      filters: {
        action: 'include',
        attributes: [
          'shape',
          'edge.begin_shape_index',
          'edge.end_shape_index',
          'edge.bridge',
          'edge.use',
          'edge.tunnel',
          'edge.road_class',
          'edge.surface',
          'edge.lane_count',
        ],
      },
    }
    let r = await fetch(host + '/trace_attributes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(host === valDemo ? { 'X-Client-Id': 'Piment-cyclisme-prototype' } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(35000),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    })
    if (!r.ok) throw Error('Valhalla HTTP ' + r.status)
    let result = await r.json(),
      points = decodeRoadShape(result.shape)
    if (!result.edges?.length) throw Error('Aucune route reconnue')
    parts.push(await repairBikeGaps({ points, edges: result.edges }, host, current))
  }
  return { parts, source: host === valLocal ? 'local' : 'public' }
}
function valNetwork(match, X, Z, cx, cy, s, unit, w, d) {
  let edges = new Map(),
    links = new Map()
  for (let part of match.parts) {
    let points = part.points.map(p => ({
      id: p.id,
      x: ((X(p) - cx) * s) / unit,
      z: ((Z(p) - cy) * s) / unit,
    }))
    for (let edge of part.edges) {
      let a = edge.begin_shape_index,
        b = edge.end_shape_index
      if (
        !Number.isInteger(a) ||
        !Number.isInteger(b) ||
        a < 0 ||
        b >= points.length ||
        b <= a ||
        ['ferry', 'rail_ferry', 'steps'].includes(edge.use)
      )
        continue
      points[a].crossing = points[b].crossing = true
      let structure = edge.bridge ? 'bridge' : edge.tunnel ? 'tunnel' : 'ground'
      for (let i = a; i < b; i++) {
        let u = points[i],
          v = points[i + 1]
        if (u.id === v.id || [u, v].some(p => Math.abs(p.x * unit) >= w / 2 || Math.abs(p.z * unit) >= d / 2))
          continue
        let key = structure + ':' + [u.id, v.id].sort().join('|'),
          old = edges.get(key)
        if (old) {
          if (u.id !== old.u.id) old.both = true
          continue
        }
        let kind = ['gravel', 'dirt', 'path', 'compacted'].includes(edge.surface)
          ? 'gravel'
          : edge.use === 'cycleway'
            ? 'cycleway'
            : edge.road_class === 'motorway'
              ? 'motorway'
              : edge.lane_count >= 4
                ? 'boulevard'
                : edge.road_class || 'road'
        let e = { u, v, structure, kind, both: false }
        edges.set(key, e)
        for (let p of [u, v]) {
          if (!links.has(p.id)) links.set(p.id, [])
          links.get(p.id).push(e)
        }
      }
    }
  }
  let roads = []
  for (let e of edges.values()) {
    if (e.used) continue
    e.used = true
    let line = [e.u, e.v]
    for (let reverse of [false, true]) {
      let p = reverse ? e.u : e.v,
        tail = []
      while (links.get(p.id).length === 2) {
        let next = links
          .get(p.id)
          .find(
            t =>
              !t.used &&
              t.kind === e.kind &&
              t.structure === e.structure &&
              t.both === e.both &&
              (t.both || (reverse ? t.v : t.u).id === p.id),
          )
        if (!next) break
        next.used = true
        p = next.u.id === p.id ? next.v : next.u
        tail.push(p)
      }
      line = reverse ? tail.reverse().concat(line) : line.concat(tail)
    }
    roads.push({ line, kind: e.kind, structure: e.structure, both: e.both })
  }
  return roads.length
    ? {
        roads,
        unit,
        gaps: [],
        remaining: match.parts.reduce((n, p) => n + (p.remaining || 0), 0),
        source: match.source,
      }
    : null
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
      target.copy(d[Math.floor(d.length / 2)])
      angle = Math.atan2(d[0].z - d.at(-1).z, d.at(-1).x - d[0].x) + 0.38
    } else target.set(d.x * net.unit, 0, d.z * net.unit)
    pitch = 0.58
    zoom = roadBase() / Math.max(280 * net.unit, span * 1.45)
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
async function automaticBike(groups, current) {
  let key
  try {
    let data = JSON.stringify(groups.map(g => g.map(p => [p.lat, p.lon])))
    let bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))
    key = 'piment.bike.v3.' + Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
    let hit = JSON.parse(sessionStorage.getItem(key))
    if (hit?.parts?.length && hit.parts.length === groups.length) return hit
  } catch {
    // volontaire : lecture du cache facultative
  }
  for (let host of [valLocal, valDemo]) {
    if (!current()) return null
    $('loadStep').textContent =
      host === valLocal ? 'Valhalla local · Vélo de route…' : 'Valhalla public · Envoi des coordonnées…'
    try {
      let result = await matchBike(groups, host, current)
      if (key && !result.parts.some(p => p.remaining))
        try {
          sessionStorage.setItem(key, JSON.stringify(result))
        } catch {
          // volontaire : écriture du cache facultative
        }
      return result
    } catch (error) {
      // Le serveur local est facultatif. Signaler uniquement l’échec du dernier recours.
      if (host === valDemo && current()) report('Valhalla', error)
    }
  }
  return null
}

async function repairBikeGaps(part, host, current) {
  const { points, edges } = part,
    walk = []
  const distance = (a, b) =>
    6371000 * Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat + b.lat) * 0.5))
  let repairs = 0,
    attempts = 0,
    remaining = 0
  for (let i = 0; i < edges.length; i++) {
    let edge = edges[i],
      a = points[edges[i - 1]?.end_shape_index],
      b = points[edge.begin_shape_index]
    if (a && b && a.id !== b.id) {
      remaining++
      let direct = distance(a, b)
      if (direct < 1200 && attempts++ < 6) {
        await new Promise(resolve => setTimeout(resolve, 1100))
        if (!current()) throw Error('Import remplacé')
        try {
          let locations = [a, b].map(p => ({ lat: (p.lat * 180) / Math.PI, lon: (p.lon * 180) / Math.PI }))
          let body = {
            locations,
            costing: 'bicycle',
            costing_options: { bicycle: { bicycle_type: 'Road' } },
            directions_type: 'none',
          }
          let res = await fetch(host + '/route', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(host === valDemo ? { 'X-Client-Id': 'Piment-cyclisme-prototype' } : {}),
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(12000),
            credentials: 'omit',
            redirect: 'error',
            referrerPolicy: 'no-referrer',
          })
          if (!res.ok) throw Error('HTTP ' + res.status)
          let trip = (await res.json()).trip
          let line = decodeRoadShape(trip.legs[0].shape).filter((p, j, l) => !j || p.id !== l[j - 1].id)
          if (
            line.length < 2 ||
            distance(a, line[0]) > 1 ||
            distance(b, line.at(-1)) > 1 ||
            trip.summary?.has_ferry
          )
            throw Error('invalid endpoints')
          line[0] = a
          line[line.length - 1] = b
          let length = 0
          for (let j = 1; j < line.length; j++) length += distance(line[j - 1], line[j])
          // A snap to a dead end can make the router backtrack along the
          // incoming street. Only shorten large detours on identical network edges.
          let skip = 0
          if (length > direct * 2.5) {
            while (skip < line.length - 2 && skip < walk.length - 1) {
              let prev = walk[walk.length - 1 - skip]
              if (
                prev.b.id !== line[skip].id ||
                prev.a.id !== line[skip + 1].id ||
                prev.edge.bridge ||
                prev.edge.tunnel
              )
                break
              length -= distance(prev.a, prev.b)
              skip++
            }
          }
          if (length > Math.max(150, 3 * distance(line[skip], b))) throw Error('excessive detour')
          walk.length -= skip
          for (let j = skip + 1; j < line.length; j++)
            walk.push({ a: line[j - 1], b: line[j], edge: { use: 'road', repair: true } })
          repairs++
          remaining--
        } catch (error) {
          // Un détour refusé est normal, une erreur réseau ne l’est pas.
          if (current() && !['invalid endpoints', 'excessive detour'].includes(error.message))
            report('Valhalla', error)
        }
      }
    }
    for (let j = edge.begin_shape_index; j < edge.end_shape_index; j++) {
      if (points[j] && points[j + 1] && points[j].id !== points[j + 1].id)
        walk.push({ a: points[j], b: points[j + 1], edge })
    }
  }
  if (!repairs) return { ...part, remaining, repairs }
  let path = [],
    segments = []
  for (let step of walk) {
    if (path.at(-1)?.id !== step.a.id) path.push(step.a)
    let begin = path.length - 1
    path.push(step.b)
    segments.push({ ...step.edge, begin_shape_index: begin, end_shape_index: begin + 1 })
  }
  return { points: path, edges: segments, repairs, remaining }
}

// Map matching runs locally. Only vector-tile addresses leave the browser.
async function streetGraph(groups, template, X, Z, cx, cy, s, unit, geometryOnly = false) {
  const logIncident = incidentReporter()
  if (!template) return null
  const nodes = new Map(),
    segments = new Map(),
    grid = new Map(),
    needed = new Set(),
    cell = 48
  const zoom = 14,
    n = 2 ** zoom,
    limit = 76
  const key = (i, j) => i + ',' + j
  const coord = p => ({ x: ((X(p) - cx) * s) / unit, z: ((Z(p) - cy) * s) / unit, d: p.d })
  function addTile(x, y) {
    let pad = (50 * n * unit) / s
    for (let i = Math.floor(x - pad); i <= Math.floor(x + pad); i++)
      for (let j = Math.floor(y - pad); j <= Math.floor(y + pad); j++) needed.add(key(i, j))
  }
  for (let group of groups) {
    let prev = null
    for (let p of group) {
      let x = X(p) * n,
        y = Z(p) * n
      if (prev) {
        let steps = Math.min(limit, Math.ceil(Math.hypot(x - prev.x, y - prev.y) * 10))
        for (let j = 1; j < steps; j++)
          addTile(prev.x + ((x - prev.x) * j) / steps, prev.y + ((y - prev.y) * j) / steps)
      }
      addTile(x, y)
      prev = { x, y }
    }
  }
  function node(x, z) {
    let id = key(Math.round(x * 8192), Math.round(z * 8192))
    if (!nodes.has(id))
      nodes.set(id, { id, x: ((x / n - cx) * s) / unit, z: ((z / n - cy) * s) / unit, adj: [] })
    return nodes.get(id)
  }
  function link(a, b, kind, name, structure) {
    const id = a.id < b.id ? a.id + '|' + b.id : b.id + '|' + a.id
    if (a === b || segments.has(id)) return
    let dx = b.x - a.x,
      dz = b.z - a.z,
      len = Math.hypot(dx, dz)
    let edge = { a, b, dx, dz, len, kind, name, structure, passes: [] }
    segments.set(id, edge)
    a.adj.push(edge)
    b.adj.push(edge)
    let count = Math.ceil(len / (cell * 0.5)),
      previous
    for (let j = 0; j <= count; j++) {
      let k = key(Math.floor((a.x + (j / count) * dx) / cell), Math.floor((a.z + (j / count) * dz) / cell))
      if (k === previous) continue
      if (!grid.has(k)) grid.set(k, [])
      grid.get(k).push(edge)
      previous = k
    }
  }
  let list = [...needed].slice(0, limit),
    missing = needed.size - list.length
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      while (list.length) {
        let [i, j] = list.pop().split(',').map(Number)
        try {
          let tile = await requestData(
            template.replace('{z}', zoom).replace('{x}', i).replace('{y}', j),
          ).then(r => r.arrayBuffer())
          let layer = new TileReader(new BinaryReader(new Uint8Array(tile))).layers.transportation
          if (!layer) continue
          for (let k = 0; k < layer.length; k++) {
            let f = layer.feature(k),
              a = f.properties,
              kind = a.class
            if (
              f.type !== 2 ||
              ![
                'motorway',
                'trunk',
                'primary',
                'secondary',
                'tertiary',
                'minor',
                'service',
                'track',
                'path',
                'cycleway',
                'residential',
                'unclassified',
                'living_street',
                'pedestrian',
                'construction',
              ].includes(kind) ||
              a.subclass === 'steps'
            )
              continue
            for (let part of f.loadGeometry()) {
              let last
              for (let v of part) {
                let q = node(i + v.x / f.extent, j + v.y / f.extent)
                if (last) link(last, q, kind, a.name, a.brunnel || 'ground')
                last = q
              }
            }
          }
        } catch (error) {
          logIncident('OpenFreeMap', error)
          missing++
        }
      }
    }),
  )
  if (!segments.size) return null
  function candidates(p, heading, endpoint = false) {
    let reach = endpoint ? 2 : 1
    let ix = Math.floor(p.x / cell),
      iz = Math.floor(p.z / cell),
      out = [],
      seen = new Set()
    for (let x = ix - reach; x <= ix + reach; x++)
      for (let z = iz - reach; z <= iz + reach; z++) {
        for (let e of grid.get(key(x, z)) || []) {
          if (seen.has(e)) continue
          seen.add(e)
          let t = Math.max(0, Math.min(1, ((p.x - e.a.x) * e.dx + (p.z - e.a.z) * e.dz) / (e.len * e.len)))
          let q = { x: e.a.x + t * e.dx, z: e.a.z + t * e.dz, t, e }
          let dist = Math.hypot(p.x - q.x, p.z - q.z)
          if (dist > (endpoint ? 70 : 22)) continue
          let align = Math.abs(e.dx * heading.x + e.dz * heading.z) / e.len
          q.score = dist + 12 * (1 - align) + (e.kind === 'motorway' ? 12 : 0)
          if (endpoint ? !['motorway', 'trunk', 'construction'].includes(e.kind) : q.score < 25) out.push(q)
        }
      }
    return out.sort((a, b) => a.score - b.score).slice(0, endpoint ? 12 : 4)
  }
  function connect(p, q, len, repair = false) {
    if (p.e === q.e) return { cost: Math.abs(q.t - p.t) * p.e.len, steps: [[p.e, p.t, q.t]] }
    let bound = Math.min(repair ? 8000 : 900, len * 1.55 + (repair ? 100 : 25)),
      best = Infinity,
      steps = null,
      open = [],
      dist = new Map()
    function put(v, c, path) {
      if (c >= best || c > bound || c >= (dist.get(v) ?? Infinity)) return
      dist.set(v, c)
      open.push({ v, c, path })
    }
    put(p.e.a, p.t * p.e.len, [[p.e, p.t, 0]])
    put(p.e.b, (1 - p.t) * p.e.len, [[p.e, p.t, 1]])
    for (let visited = 0; open.length && visited < (repair ? 2200 : 180); visited++) {
      open.sort((a, b) => b.c - a.c)
      let { v, c, path } = open.pop()
      if (c > dist.get(v) || c >= best) continue
      if (v === q.e.a || v === q.e.b) {
        let t = v === q.e.a ? 0 : 1,
          cost = c + Math.abs(q.t - t) * q.e.len
        if (cost < best && cost <= bound) {
          best = cost
          steps = [...path, [q.e, t, q.t]]
        }
        continue
      }
      for (let e of v.adj) {
        let rev = e.b === v
        put(rev ? e.a : e.b, c + e.len, [...path, [e, +rev, +!rev]])
      }
    }
    return steps ? { cost: best, steps } : null
  }
  // Fill only short matching breaks where a connected set of vector-tile
  // edges follows the recorded corridor. This is geometry, not bike access.
  if (geometryOnly) {
    let trace = groups[0].map(coord),
      a = trace[0],
      b = trace.at(-1),
      D = Math.hypot(a.x - b.x, a.z - b.z)
    let close = p => candidates(p, { x: 0, z: 0 }, true).filter(q => Math.hypot(p.x - q.x, p.z - q.z) < 2)
    let best = null
    for (let u of close(a))
      for (let v of close(b)) {
        let route = connect(u, v, D, true)
        if (
          !route ||
          route.cost > D * 1.35 + 15 ||
          route.steps.some(([e]) => ['construction', 'motorway', 'trunk'].includes(e.kind))
        )
          continue
        let line = [a],
          kind = 'road',
          longest = 0
        for (let [e, t, f] of route.steps) {
          let length = e.len * Math.abs(t - f)
          if (length < 0.05) continue
          if (length > longest) {
            longest = length
            kind = e.kind
          }
          line.push({ x: e.a.x + f * e.dx, z: e.a.z + f * e.dz })
        }
        if (line.length < 2) continue
        line[line.length - 1] = b
        function fits(p, path) {
          for (let i = 1; i < path.length; i++) {
            let q = path[i - 1],
              dx = path[i].x - q.x,
              dz = path[i].z - q.z
            let t = Math.max(0, Math.min(1, ((p.x - q.x) * dx + (p.z - q.z) * dz) / (dx * dx + dz * dz || 1)))
            if (Math.hypot(p.x - q.x - t * dx, p.z - q.z - t * dz) < 18) return true
          }
          return false
        }
        if (!line.every(p => fits(p, trace)) || !trace.every(p => fits(p, line))) continue
        let cost = route.cost + 4 * (Math.hypot(a.x - u.x, a.z - u.z) + Math.hypot(b.x - v.x, b.z - v.z))
        if (!best || cost < best.cost)
          best = { line, kind, cost, both: false, structure: 'ground', unverified: true }
      }
    return best
  }

  let accepted = 0,
    total = 0,
    gaps = [],
    repairs = 0
  for (let group of groups) {
    let raw = group.map(coord),
      marks = [raw[0]]
    for (let i = 1; i < raw.length - 1; i++) {
      let a = raw[i - 1],
        b = raw[i],
        c = raw[i + 1]
      let turn = (b.x - a.x) * (c.x - b.x) + (b.z - a.z) * (c.z - b.z) < -0.8 * (b.d - a.d) * (c.d - b.d)
      if (turn && b.d - marks.at(-1).d < 12 && marks.length > 1) marks.pop()
      if (turn || b.d - marks.at(-1).d >= 24) marks.push(b)
    }
    if (marks.length > 1 && raw.at(-1).d - marks.at(-1).d < 8) marks.pop()
    marks.push(raw.at(-1))
    total += marks.at(-1).d - marks[0].d
    let prev = [],
      history = []
    for (let j = 0; j < marks.length; j++) {
      let p = marks[j],
        a = marks[Math.max(0, j - 1)],
        b = marks[Math.min(j + 1, marks.length - 1)]
      let dx = b.x - a.x,
        dz = b.z - a.z,
        r = Math.hypot(dx, dz) || 1
      if (r < 2) {
        dx = p.x - a.x
        dz = p.z - a.z
        r = Math.hypot(dx, dz) || 1
      }
      let options = candidates(p, { x: dx / r, z: dz / r }),
        length = p.d - a.d
      options.push({ score: 17 })
      for (let q of options) {
        q.cost = Infinity
        if (!j) {
          q.cost = q.score
          continue
        }
        for (let from of prev) {
          let route = from.e && q.e && length < 800 ? connect(from, q, length) : null
          let err = route ? Math.abs(route.cost - length) : Infinity
          if (err > Math.max(17, length * 0.38)) route = null
          let cost = from.cost + q.score + (route?.cost != null ? err * 0.95 : !q.e && !from.e ? 0 : 16)
          if (cost < q.cost) {
            q.cost = cost
            q.prev = from
            q.steps = route?.steps
          }
        }
      }
      prev = options
    }
    let end = prev.sort((a, b) => a.cost - b.cost)[0]
    while (end) {
      history.push(end)
      end = end.prev
    }
    history.reverse()
    // Bridge an entire run of uncertain fixes between two confirmed stretches.
    // Reuse the same edges before union so out-and-back legs share one mesh.
    const good = h => h.steps?.some(([e, t, u]) => Math.abs(u - t) * e.len > 0.01)
    for (let j = 1; j < history.length; j++) {
      if (!good(history[j])) {
        let k = j
        while (k + 1 < history.length && !good(history[k + 1])) k++
        let p = history[j - 1],
          q = history[k],
          span = marks[k].d - marks[j - 1].d
        // At either end only one anchor is known. Rank connected projections
        // using approach direction, endpoint offset and distance along the road.
        const first = j === 1,
          last = k === history.length - 1
        if (first || last) {
          function nearby(i, dir) {
            let a = marks[i],
              b = marks[i + dir],
              dx = b.x - a.x,
              dz = b.z - a.z,
              r = Math.hypot(dx, dz) || 1
            return candidates(a, { x: dx / r, z: dz / r }, true)
          }
          let starts = first ? nearby(0, 1) : [p],
            ends = last ? nearby(k, -1) : [q]
          let best = Infinity,
            choice
          for (let a of starts)
            for (let b of ends) {
              if (!a.e || !b.e) continue
              let cost = (first ? a.score : 0) + (last ? b.score : 0)
              if (cost >= best) continue
              let path = connect(a, b, span, true)
              if (!path || path.cost > Math.min(8000, span * 1.55 + 100)) continue
              if (!good(path) && ((first && last) || span > 75)) continue
              let score = cost + 0.55 * Math.abs(path.cost - span) + 0.12 * path.cost
              if (score < best) {
                best = score
                choice = path
              }
            }
          if (choice) {
            for (let [e, t, u] of choice.steps) if (Math.abs(t - u) * e.len > 0.01) e.passes.push([t, u])
            accepted += span
            repairs++
            j = k
            continue
          }
        }
        if (p.e && q.e) {
          let route = connect(p, q, span, true)
          if (route && route.cost <= Math.min(8000, span * 1.55 + 100) && good(route)) {
            for (let [e, t, u] of route.steps) if (Math.abs(t - u) * e.len > 0.01) e.passes.push([t, u])
            accepted += span
            repairs++
            j = k
            continue
          }
        }
        let line = [
          p.e ? { x: p.x, z: p.z } : marks[j - 1],
          ...marks.slice(j, k),
          q.e ? { x: q.x, z: q.z } : marks[k],
        ]
        // A broken graph can still contain usable street geometry. Keep both
        // confirmed ends fixed, and project nearby fixes without jumping blocks.
        let inferred = line.map((point, index) => {
          if ((index === 0 && !first) || (index === line.length - 1 && !last)) return point
          let u = line[Math.max(0, index - 1)],
            v = line[Math.min(line.length - 1, index + 1)]
          let dx = v.x - u.x,
            dz = v.z - u.z,
            len = Math.hypot(dx, dz) || 1
          let near = candidates(point, { x: dx / len, z: dz / len }).find(
            c => c.score < 16 && !['motorway', 'construction'].includes(c.e.kind),
          )
          return near ? { x: near.x, z: near.z } : point
        })
        gaps.push(inferred)
        j = k
        continue
      }
      accepted += marks[j].d - marks[j - 1].d
      for (let [e, t, u] of history[j].steps) if (Math.abs(t - u) * e.len > 0.01) e.passes.push([t, u])
    }
  }
  // Union the actually traversed portions of each edge. Keep direction independently.
  let parts = [],
    links = new Map()
  for (let e of segments.values()) {
    if (!e.passes.length) continue
    let spans = e.passes
      .map(([a, b]) => ({ l: Math.min(a, b), r: Math.max(a, b), dir: a < b ? 1 : 2 }))
      .sort((a, b) => a.l - b.l)
    let runs = []
    for (let p of spans) {
      let tail = runs.at(-1)
      if (tail && p.l <= tail.r + 0.02 / e.len) {
        tail.r = Math.max(tail.r, p.r)
        tail.dir |= p.dir
      } else runs.push(p)
    }
    for (let { l, r, dir } of runs) {
      let at = t => (t === 0 ? e.a : t === 1 ? e.b : { x: e.a.x + t * e.dx, z: e.a.z + t * e.dz })
      let a = at(l),
        b = at(r)
      if (dir === 2) [a, b] = [b, a]
      let seg = { a, b, structure: e.structure, both: dir === 3, kind: e.kind }
      parts.push(seg)
      for (let node of [a, b]) {
        if (!links.has(node)) links.set(node, [])
        links.get(node).push(seg)
      }
    }
  }
  let roads = []
  function chain(edge, start) {
    let lineKind = edge.kind,
      lineStructure = edge.structure,
      line = [start],
      p = start,
      backward = start === edge.b,
      both = edge.both
    while (edge && !edge.used) {
      edge.used = true
      p = p === edge.a ? edge.b : edge.a
      line.push(p)
      let around = links.get(p)
      if (around.length !== 2) break
      edge = around.find(
        k =>
          !k.used &&
          k.kind === edge.kind &&
          k.structure === edge.structure &&
          k.both === both &&
          (both || (backward ? k.b === p : k.a === p)),
      )
    }
    if (backward) line.reverse()
    roads.push({ line, both, kind: lineKind, structure: lineStructure })
  }
  for (let seg of parts)
    if (!seg.used) {
      for (let p of [seg.a, seg.b])
        if (
          links.get(p).length !== 2 ||
          links.get(p).some(e => e.both !== seg.both || e.structure !== seg.structure)
        ) {
          chain(seg, p)
          break
        }
    }
  for (let seg of parts) if (!seg.used) chain(seg, seg.a)
  return { roads, gaps, repairs, ratio: accepted / (total || 1), missing, unit, edgeCount: segments.size }
}

async function completeMappedRoads(mapped, matched, groups, template, X, Z, cx, cy, s) {
  const logIncident = incidentReporter()
  if (!mapped?.remaining || !matched) return fillTileGaps(mapped)
  const ends = roadEnds(mapped)
  let used = 0
  for (let i = 0; i < matched.parts.length; i++) {
    let { edges, points } = matched.parts[i],
      group = groups[i]
    if (!group) continue
    for (let j = 1; j < edges.length; j++) {
      let a = points[edges[j - 1].end_shape_index],
        b = points[edges[j].begin_shape_index]
      if (!a || !b || a.id === b.id) continue
      let dist = (p, q) => (Math.hypot(X(p) - X(q), Z(p) - Z(q)) * s) / mapped.unit
      if (dist(a, b) > 500 || ++used > 6) continue
      let l = -1,
        r = -1,
        cost = Infinity
      for (let k = 0; k < group.length; k++) {
        if (dist(a, group[k]) > 40) continue
        for (let m = k + 1; m < group.length && group[m].d - group[k].d < 750; m++) {
          let err = dist(a, group[k]) + dist(b, group[m])
          if (err < cost && dist(b, group[m]) < 40) {
            cost = err
            l = k
            r = m
          }
        }
      }
      if (l < 0) continue
      let link = await streetGraph(
        [[a, ...group.slice(l + 1, r), b]],
        template,
        X,
        Z,
        cx,
        cy,
        s,
        mapped.unit,
        true,
      ).catch(error => {
        logIncident('OpenFreeMap', error)
        return null
      })
      let start = ends.find(e => e.point.id === a.id),
        end = ends.find(e => e.point.id === b.id)
      if (!start || !end) continue
      if (!link) {
        let guide = group.slice(l + 1, r).map(p => ({
          x: start.point.x + ((X(p) - X(a)) * s) / mapped.unit,
          z: start.point.z + ((Z(p) - Z(a)) * s) / mapped.unit,
        }))
        link = previewConnector(start, end, guide)
      }
      if (!link) continue
      link.line[0] = start.point
      link.line[link.line.length - 1] = end.point
      mapped.roads.push(link)
      mapped.remaining--
      ;(mapped.unverified ??= []).push([group[l].d, group[r].d, !!link.preview])
    }
  }
}

// Visual-only infill, bounded to one short gap within a single GPX segment.
function previewConnector(start, end, guide, unit = 1) {
  if (!start || !end || start.point === end.point) return null
  const a = start.point,
    b = end.point,
    dist = (p, q) => Math.hypot(p.x - q.x, p.z - q.z)
  let D = dist(a, b)
  if (D < 1 || D > 500) return null
  let anchors = [a]
  for (let p of guide) if (dist(p, anchors.at(-1)) >= 12 && dist(p, b) >= 12) anchors.push(p)
  anchors.push(b)
  let total = anchors.slice(1).reduce((s, p, i) => s + dist(p, anchors[i]), 0)
  if (total > Math.min(750, 2 * D + 40)) return null
  function direction(p, q) {
    let l = dist(p, q) || 1
    return { x: (q.x - p.x) / l, z: (q.z - p.z) / l }
  }
  let line = [a]
  for (let i = 1; i < anchors.length; i++) {
    let p = anchors[i - 1],
      q = anchors[i],
      l = dist(p, q),
      direct = direction(p, q)
    let left = i === 1 ? direction(start.next, p) : direction(anchors[i - 2], q)
    let right = i === anchors.length - 1 ? direction(q, end.next) : direction(p, anchors[i + 1])
    let steps = Math.max(4, Math.ceil(l / 5))
    function handle(v) {
      let dot = v.x * direct.x + v.z * direct.z
      return {
        x: v.x * Math.min(36, l / 3) * Math.max(0, 1 + Math.min(0, dot)),
        z: v.z * Math.min(36, l / 3) * Math.max(0, 1 + Math.min(0, dot)),
      }
    }
    let u = handle(left),
      v = handle(right)
    for (let k = 1; k < steps; k++) {
      let t = k / steps,
        h = 1 - t
      function value(axis) {
        return (
          p[axis] * h * h * h +
          3 * (p[axis] + u[axis]) * t * h * h +
          3 * (q[axis] - v[axis]) * t * t * h +
          q[axis] * t * t * t
        )
      }
      line.push({ x: value('x'), z: value('z') })
    }
    line.push(q)
  }
  return {
    line,
    kind: start.kind === end.kind ? start.kind : 'road',
    structure: 'ground',
    preview: true,
    unverified: true,
    both: false,
  }
}
function roadEnds(mapped) {
  let list = []
  for (let r of mapped.roads) {
    if (r.unverified) continue
    for (let i of [0, r.line.length - 1])
      list.push({ point: r.line[i], next: r.line[i ? i - 1 : 1], kind: r.kind })
  }
  return list
}
function fillTileGaps(mapped) {
  if (!mapped?.gaps?.length) return
  let ends = roadEnds(mapped)
  for (let g of mapped.gaps) {
    let find = p => ends.find(e => Math.hypot(e.point.x - p.x, e.point.z - p.z) < 0.1)
    let link = previewConnector(find(g[0]), find(g.at(-1)), g.slice(1, -1))
    if (link) {
      mapped.roads.push(link)
      mapped.previews = (mapped.previews || 0) + 1
    }
  }
}

// Distance to the union of travelled segments. Cut the terrain and pavement
// together so a junction has one surface even when several paths meet.
