function displayRoads(groups, scale, land, total) {
  // Compare in ground metres, independent of camera and vertical exaggeration.
  const unit = land ? scale / (40075017 * cos(groups[0][0].lat)) : scale
  const grid = new Map(),
    roads = [],
    step = Math.max(4, total / 180000),
    cell = step * 3
  const draped = land && !land.local
  const sample = (a, b, t) => {
    const p = a.clone().lerp(b, t)
    if (a.meters != null && b.meters != null) p.meters = a.meters + (b.meters - a.meters) * t
    if (draped) p.y = land.height(p.x, p.z) + 0.11
    return p
  }
  function find(x, z, dx, dz, len, at) {
    let ix = Math.floor(x / cell),
      iz = Math.floor(z / cell),
      hit = null,
      best = 4.5 ** 2
    for (let i = ix - 1; i <= ix + 1; i++)
      for (let j = iz - 1; j <= iz + 1; j++) {
        let bucket = grid.get(i + ',' + j)
        if (!bucket) continue
        for (let s of bucket) {
          let dot = (dx * s.dx + dz * s.dz) / (len * s.len)
          if (Math.abs(dot) < 0.88 || (dot > 0 && at - s.at < Math.max(10, step * 2))) continue
          let t = ((x - s.x) * s.dx + (z - s.z) * s.dz) / (s.len * s.len)
          if (t < -0.0001 || t > 1.0001) continue
          let d = (s.x + t * s.dx - x) ** 2 + (s.z + t * s.dz - z) ** 2
          if (d < best) {
            hit = s
            best = d
          }
        }
      }
    return hit
  }
  function snap(p, s) {
    let t = ((p.x / unit - s.x) * s.dx + (p.z / unit - s.z) * s.dz) / (s.len * s.len)
    return sample(s.a, s.b, Math.max(0, Math.min(1, t)))
  }
  for (let group of groups) {
    matchReturn(group, unit, sample)
    let line = null,
      join = null
    for (let i = 1; i < group.length; i++) {
      const A = group[i - 1],
        B = group[i],
        a = A.v,
        b = B.v
      if (B.shared) {
        line = null
        join = B.display
        continue
      }
      const length = Math.hypot(b.x - a.x, b.z - a.z) / unit
      if (length < 0.00001) continue
      const count = Math.ceil(length / step),
        dx = (b.x - a.x) / unit / count,
        dz = (b.z - a.z) / unit / count,
        len = length / count
      let prev = a
      for (let k = 1; k <= count; k++) {
        let next = k === count ? b : sample(a, b, k / count)
        let x = prev.x / unit,
          z = prev.z / unit,
          mx = x + dx / 2,
          mz = z + dz / 2,
          at = A.d + ((B.d - A.d) * (k - 0.5)) / count
        let hit = find(mx, mz, dx, dz, len, at)
        if (hit) {
          if (line && line.at(-1).distanceTo(prev) > 0.00001) line.push(prev)
          if (line && line.length > 1) {
            let end = snap(prev, hit)
            if (end.distanceTo(prev) < unit * 5) line[line.length - 1] = end
          }
          join = snap(next, hit)
          line = null
          if (k === count) B.display = join
        } else {
          if (!line) {
            line = [join || prev]
            roads.push(line)
            join = null
          }
          let key = Math.floor(mx / cell) + ',' + Math.floor(mz / cell)
          if (!grid.has(key)) grid.set(key, [])
          grid.get(key).push({ x, z, dx, dz, len, at, a: prev, b: next })
          if (k === count || (draped && line.at(-1).distanceTo(next) > 0.035)) line.push(next)
        }
        prev = next
      }
    }
  }
  return roads.filter(r => r.length > 1)
}

// Match long runs in reverse order, with ground distances independent of view scale.
function matchReturn(group, unit, sample) {
  const index = new Map(),
    bins = 32,
    reach = 14
  let run = [],
    previous = null
  function commit() {
    if (run.length) {
      let first = run[0],
        last = run.at(-1),
        span = last.d - first.d,
        reverse = first.s - last.s
      if (span >= 80 && reverse > span * 0.68 && reverse < span * 1.32) {
        let begin = first.i
        if (first.d - first.s < 135) {
          // Find the tip of the U-turn, retaining the full outbound length.
          let x = first.p.v.x + first.pt.x,
            z = first.p.v.z + first.pt.z,
            best = -1
          for (let j = first.i; j >= first.j; j--) {
            let v = group[j].v,
              score = (2 * v.x - x) ** 2 + (2 * v.z - z) ** 2
            if (score > best) {
              best = score
              begin = j
            }
          }
        }
        for (let i = begin + 1; i <= last.i; i++) group[i].shared = true
        for (let hit of run) if (hit.i > begin) hit.p.display = hit.pt
        for (let i = begin + 1; i <= last.i; i++)
          if (!group[i].display) group[i].display = group[i - 1].display || group[i - 1].v
      }
    }
    run = []
    previous = null
  }
  for (let i = 1; i < group.length; i++) {
    let p = group[i],
      a = group[i - 1],
      x = p.v.x / unit,
      z = p.v.z / unit,
      ix = Math.floor(x / bins),
      iz = Math.floor(z / bins)
    let best = null,
      score = Infinity
    for (let u = ix - 1; u <= ix + 1; u++)
      for (let v = iz - 1; v <= iz + 1; v++) {
        let list = index.get(u + ',' + v)
        if (!list) continue
        for (let seg of list) {
          if (p.d - seg.a.d < 24 || seg.b.shared) continue
          let t = Math.max(0, Math.min(1, ((x - seg.x) * seg.dx + (z - seg.z) * seg.dz) / seg.len2))
          let s = seg.a.d + t * (seg.b.d - seg.a.d)
          if (p.d - s < 24) continue
          let dist = (x - seg.x - t * seg.dx) ** 2 + (z - seg.z - t * seg.dz) ** 2
          if (dist > reach * reach) continue
          let err = previous ? Math.abs(p.d - previous.d - (previous.s - s)) : 0
          if (previous && err > 25 + 0.5 * (p.d - previous.d)) continue
          let cost = dist + 0.06 * err * err
          if (cost < score) {
            score = cost
            best = { i, j: seg.j, p, d: p.d, s, pt: sample(seg.a.v, seg.b.v, t) }
          }
        }
      }
    if (best) {
      run.push(best)
      previous = best
    } else if (previous && p.d - previous.d > 32) commit()
    const dx = x - a.v.x / unit,
      dz = z - a.v.z / unit,
      len2 = dx * dx + dz * dz
    if (len2 < 1e-7) continue
    let seg = { a, b: p, x: x - dx, z: z - dz, dx, dz, len2, j: i - 1 },
      steps = Math.ceil(Math.sqrt(len2) / bins),
      key = null
    for (let n = 0; n <= steps; n++) {
      let k = Math.floor((x - (dx * n) / steps) / bins) + ',' + Math.floor((z - (dz * n) / steps) / bins)
      if (k === key) continue
      key = k
      if (!index.has(k)) index.set(k, [])
      index.get(k).push(seg)
    }
  }
  commit()
}

const fmt = n => n.toLocaleString('fr-CA', { maximumFractionDigits: 2 })
function parseGPX(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml'),
    all = (el, key) => Array.from(el.getElementsByTagNameNS('*', key))
  if (doc.documentElement.localName !== 'gpx' || all(doc, 'parsererror').length)
    throw Error('Fichier GPX illisible.')
  let parts = all(doc, 'trkseg'),
    key = 'trkpt'
  if (!parts.length) {
    parts = all(doc, 'rte')
    key = 'rtept'
  }
  let total = 0,
    lo = Infinity,
    hi = -Infinity,
    valid = true,
    x = 0,
    z = 0,
    prev
  const groups = parts
    .map(seg => {
      let first = true,
        out = []
      for (let el of all(seg, key)) {
        let lat = el.getAttribute('lat')?.trim(),
          lon = el.getAttribute('lon')?.trim(),
          e = all(el, 'ele')[0]?.textContent.trim()
        if (!lat || !lon || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180))
          throw Error('Coordonnées GPS invalides.')
        lat = (Number(lat) * PI) / 180
        lon = (Number(lon) * PI) / 180
        if (prev) {
          let dx = 6371000 * Math.atan2(sin(lon - prev.lon), cos(lon - prev.lon)) * cos((lat + prev.lat) / 2),
            dz = 6371000 * (prev.lat - lat)
          x += dx
          z += dz
          if (!first) {
            let d = Math.hypot(dx, dz)
            if (d < 0.01) continue
            total += d
          }
        }
        if (!e || !Number.isFinite(+e)) valid = false
        else {
          lo = Math.min(lo, +e)
          hi = Math.max(hi, +e)
        }
        prev = {
          time: first ? all(el, 'time')[0]?.textContent.trim() : null,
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
      return out
    })
    .filter(g => g.length > 1)
  if (total < 1 || !groups.length) throw Error('Aucune trace ou route exploitable dans ce GPX.')
  return {
    groups,
    total,
    lo,
    hi,
    valid,
    name: (all(doc, 'name')[0]?.textContent.trim() || 'Ma ride').slice(0, 55),
  }
}
function loadRide(xml, land = null, freshImport = false) {
  const { groups, total, lo, hi, valid, name } = parseGPX(xml),
    points = groups.flat()
  if (land)
    points.forEach(p => {
      p.x = land.X(p)
      p.z = land.Z(p)
    })
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity,
    gain = 0
  for (let p of points) {
    left = Math.min(left, p.x)
    right = Math.max(right, p.x)
    top = Math.min(top, p.z)
    bottom = Math.max(bottom, p.z)
  }
  let scale = 14 / Math.max(right - left, bottom - top),
    vertical = valid ? Math.min(12 * scale, 2.7 / Math.max(1, hi - lo)) : 0
  let routes = []
  let world = new T.Group(),
    profile = '',
    walls = [],
    summit = points[0]
  for (let g of groups) {
    let last
    for (let p of g) {
      if (valid && p.e > summit.e) summit = p
      p.v = new V(
        (p.x - (left + right) / 2) * scale,
        0.44 + (valid ? (p.e - lo) * vertical : 0),
        (p.z - (top + bottom) / 2) * scale,
      )
      if (valid) p.v.meters = p.e
      if (land && !land.local) p.v.y = land.height(p.v.x, p.v.z) + 0.11
      if (last && valid) gain += Math.max(0, p.e - last.e)
      profile +=
        (last ? 'L' : 'M') +
        ((600 * p.d) / total).toFixed(2) +
        ' ' +
        (valid ? 78 - (71 * (p.e - lo)) / Math.max(1, hi - lo) : 78).toFixed(2) +
        ' '
      last = p
    }
    profile += 'L' + (600 * last.d) / total + ' 88L' + (600 * g[0].d) / total + ' 88Z '
  }
  routes = displayRoads(groups, scale, land, total)
  modelTracks = land?.network?.roads.length
    ? land.network.paths
    : routes.map(line => modelRoad(line, land && !land.local))
  if (!land?.network?.roads.length) for (let line of modelTracks) for (let p of line) p.mode = 3
  if (!land)
    for (let track of modelTracks)
      for (let i = 1; i < track.length; i++) {
        let a = track[i - 1],
          b = track[i],
          c = a.clone().setY(0),
          d = b.clone().setY(0)
        for (let v of [a, b, c, b, c, d]) walls.push(...v.toArray())
      }
  let wall = new T.BufferGeometry()
  wall.setAttribute('position', new T.Float32BufferAttribute(walls, 3))
  wall.computeVertexNormals()
  if (!land || land.local)
    world.add(new T.Mesh(wall, new T.MeshStandardMaterial({ color: 0x468961, side: T.DoubleSide })))
  function prop(shape, color, x, y, z) {
    let m = new T.Mesh(shape, new T.MeshStandardMaterial({ color, flatShading: true }))
    m.position.set(x, y, z)
    if (shape.type === 'BoxGeometry') m.userData.surface = true
    world.add(m)
  }
  let w = (right - left) * scale + 2.2,
    d = (bottom - top) * scale + 2.2
  if (land) {
    w = land.w
    d = land.d
    world.add(land.scene)
  } else {
    prop(new T.BoxGeometry(w, 0.48, d), 0x94cc57, 0, -0.24, 0)
    prop(new T.BoxGeometry(w + 0.08, 0.3, d + 0.08), 0xd5ab79, 0, -0.62, 0)
    for (let i = 0; i < 260 * PIMENT_PROPS.vegetationDensity * PIMENT_PROPS.density; i++) {
      let x = (rand() - 0.5) * (w - 0.6),
        z = (rand() - 0.5) * (d - 0.6),
        h = (0.25 + rand() * 0.43) * PIMENT_PROPS.vegetationScale * modelAssetScale * PIMENT_PROPS.scale
      if (points.some(p => Math.hypot(p.v.x - x, p.v.z - z) < 0.55)) continue
      prop(new T.ConeGeometry(h * 0.32, h, 6), i % 2 ? 0x19765a : 0x428959, x, h / 2, z)
    }
  }
  for (let m of [...S.children])
    if (!m.isLight && m !== marker && m.name !== 'Ciel') {
      S.remove(m)
      m.traverse(o => {
        o.geometry?.dispose()
        o.material?.dispose()
      })
    }
  setRoadScale(land ? scale / (40075017 * cos(points[0].lat)) : scale, land, valid, lo, vertical)
  S.add(world)
  tracks = land?.network?.paths || []
  custom = true
  pitch = initialPitch
  activePoint = null
  target.set(0, 1, 0)
  angle = 0
  zoom = 1
  extent = Math.max(19, Math.hypot(w, d) + 1)
  pts = [points[0].v]
  high = summit.display || summit.v
  marker.position.copy(mapPoint(pts[0])).y += 0.17
  $('start').textContent = '⚑ Départ'
  $('peak').hidden = !valid || hi === lo || high.distanceTo(pts[0]) < 1.7
  $('peak').textContent = '▲ ' + fmt(hi) + ' m'
  distanceKm = total / 1000
  let dist = fmt(distanceKm) + ' km',
    up = valid ? fmt(Math.round(gain)) + ' m D+' : 'D+ indisponible',
    summary = dist + ' · ' + up
  document.querySelectorAll('h1').forEach(t => (t.textContent = name))
  document.querySelector('#card small').textContent = 'Vélo de route · GPX'
  let stats = document.querySelectorAll('#card article b')
  stats[1].textContent = dist
  stats[2].textContent = valid ? up : '—'
  let minutes = Math.round((distanceKm * 60) / speeds[+$('level').value])
  $('duration').textContent = Math.floor(minutes / 60) + ' h ' + String(minutes % 60).padStart(2, '0')
  $('detail').hidden = false
  $('detail').textContent =
    (valid
      ? 'D+ brut · relief ×' + fmt(vertical / scale)
      : 'Altitudes absentes ou incomplètes · tracé à plat') + ' · Décor fictif '
  let back = document.createElement('button')
  back.textContent = 'Fermer le parcours'
  back.onclick = () => location.reload()
  $('detail').append(back)
  $('summary').textContent = $('read').textContent = summary
  $('area').setAttribute('d', profile)
  $('line').removeAttribute('d')
  Array.from($('info').children).forEach(
    (t, i) => (t.textContent = fmt((distanceKm * i) / 5) + (i === 5 ? ' km' : '')),
  )
  svg.onpointermove = e => {
    let rect = svg.getBoundingClientRect(),
      f = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      target = f * total
    let a = 0,
      b = points.length - 1
    while (a < b) {
      let m = (a + b) >> 1
      if (points[m].d < target) a = m + 1
      else b = m
    }
    let p = points[a],
      q = points[Math.max(0, a - 1)],
      t = p.d === q.d ? 1 : (target - q.d) / (p.d - q.d)
    activePoint = (q.display || q.v).clone().lerp(p.display || p.v, t)
    if (land && !land.local) activePoint.y = land.height(activePoint.x, activePoint.z) + 0.11
    $('line').setAttribute('d', 'M' + 600 * f + ' 0v85')
    $('read').textContent =
      fmt(target / 1000) + ' km' + (valid ? ' · ' + fmt(q.e + (p.e - q.e) * t) + ' m' : '')
    draw()
  }
  svg.onpointerleave = () => {
    $('line').removeAttribute('d')
    $('read').textContent = summary
    activePoint = null
    draw()
  }
  solarOrigin = points[0]
  try {
    zone = tzlookup(solarOrigin.lat / rad, solarOrigin.lon / rad)
    new Intl.DateTimeFormat('fr-CA', { timeZone: zone })
  } catch (error) {
    report('Fuseau horaire', error)
    zone = 'UTC'
  }
  if (!land || freshImport) {
    let stamp = solarOrigin.time
    if (stamp && /(Z|[+-]\d\d:\d\d)$/i.test(stamp) && Number.isFinite(Date.parse(stamp))) {
      solarDate = new Date(stamp)
      timeSource = 'Heure du GPX'
    } else if (
      stamp &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(stamp) &&
      Number.isFinite(Date.parse(stamp + 'Z'))
    ) {
      solarDate = instant(stamp.slice(0, 16))
      timeSource = 'Heure locale du GPX'
    } else {
      const year = civil(new Date()).slice(0, 4)
      solarDate = instant(year + '-07-15T15:00')
      timeSource = '15 juillet à 15 h par défaut · GPX sans heure'
    }
  }
  lightScene()
  setupLand(xml, land)
  draw()
}
let privateSelection = false
$('importer').onclick = () => $('importOptions').showModal()
$('cancelImport').onclick = () => $('importOptions').close()
function chooseGPX(privateMode) {
  privateSelection = privateMode
  $('importOptions').close()
  $('file').click()
}
$('choosePrivate').onclick = () => chooseGPX(true)
$('chooseOnline').onclick = () => chooseGPX(false)
const paintFrame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
async function importWithRelief(source, privateMode = false) {
  clearIncidents()
  const logIncident = incidentReporter()
  const id = ++importNumber,
    loading = $('rideLoading')
  loading.hidden = false
  $('notice').hidden = true
  $('loadStep').textContent = 'Lecture du GPX'
  for (let el of document.querySelectorAll('header,aside,nav,section,#map')) el.inert = true
  try {
    await paintFrame()
    if (source.size > 15000000) throw Error('Choisis un GPX de moins de 15 Mo.')
    const xml = typeof source === 'string' ? source : await source.text()
    let parsed = parseGPX(xml)
    if (id !== importNumber) return
    let terrain = null,
      offline = privateMode
    if (!privateMode) {
      $('loadStep').textContent = 'Valhalla · Vélo de route…'
      const matched = automaticBike(parsed.groups, () => id === importNumber).catch(error => {
        logIncident('Valhalla', error)
        return null
      })
      $('loadStep').textContent = 'Relief, biomes et cours d’eau…'
      await paintFrame()
      if (id !== importNumber) return
      try {
        terrain = await buildLand(xml, false, matched)
      } catch (error) {
        if (error.source !== 'Mapzen') logIncident('Terrain en ligne', error)
        offline = true
      }
    }
    if (id !== importNumber) return
    if (offline) {
      $('loadStep').textContent = 'Préparation de la carte locale'
      try {
        terrain = await buildLand(xml, true, null, privateMode)
      } catch (error) {
        logIncident('Terrain local', error)
      }
    }
    if (id !== importNumber) return
    $('loadStep').textContent = 'Création de la scène 3D'
    await paintFrame()
    if (id !== importNumber) return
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
    if (id === importNumber) {
      $('notice').textContent = err.message + ' ×'
      $('notice').hidden = false
      $('notice').onclick = () => ($('notice').hidden = true)
    }
  } finally {
    if (id === importNumber) {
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
