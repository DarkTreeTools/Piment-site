let revision = 0
function setupLand(xml, land) {
  const rev = ++revision,
    el = $('terrain')
  if (!land || land.local || land.privateMode) {
    el.innerHTML =
      '<small id="reliefState" role="status">Mode hors ligne · relief du parcours uniquement.</small>'
    if (land) {
      $('detail').firstChild.textContent = land.valid
        ? 'Relief estimé à partir du GPX '
        : 'Sans altitude · sol plat '
      el.insertAdjacentHTML('afterbegin', land.bio + '<div>' + land.notes + '</div>')
    }
    if (land?.privateMode) {
      $('reliefState').textContent = 'Aucun service cartographique interrogé.'
      return
    }
    bikeControls(el, xml, land)
    return
  }
  $('detail').firstChild.textContent =
    'Terrain ×' + fmt(reliefChoice) + ' · Profil GPX ' + (land.valid ? '(D+ brut)' : 'sans altitude') + ' '
  el.innerHTML =
    '<b></b><div></div><small>Relief simplifié · <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">Mapzen / AWS</a> · <a href="https://openfreemap.org/" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://openmaptiles.org/">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a></small><button>🌳 Affiner les forêts</button><small>Envoie les limites de la carte à Overpass (OSM).</small><button>Retour hors ligne</button>'
  el.firstChild.textContent = land.place || 'Paysage du parcours'
  el.children[1].textContent = land.notes
  el.lastChild.onclick = () => openLocal(xml)
  el.children[3].onclick = async function () {
    const logIncident = incidentReporter()
    this.disabled = true
    let msg = this.nextSibling
    msg.textContent = 'Recherche…'
    let box = land.box
    try {
      let q =
        '[out:json][timeout:12];(way["natural"="wood"]["leaf_type"](' +
        box +
        ');way["landuse"="forest"]["leaf_type"](' +
        box +
        '););out geom 1000;'
      let data = await requestData(
        'https://overpass-api.de/api/interpreter?data=' + encodeURIComponent(q),
      ).then(r => r.json())
      let names = [
        ...new Set(
          land
            .refine(data.elements)
            .map(
              o =>
                ({ broadleaved: 'feuillus', needleleaved: 'conifères', mixed: 'forêt mixte' })[
                  o.tags.leaf_type
                ],
            )
            .filter(Boolean),
        ),
      ]
      msg.textContent = names.length
        ? 'Types cartographiés dans le secteur : ' + names.join(', ')
        : 'Aucun type identifié ici. Les arbres restent symboliques.'
    } catch (error) {
      logIncident('Overpass', error)
      msg.textContent = 'Service forestier indisponible.'
      this.disabled = false
    }
  }
  el.insertAdjacentHTML('beforeend', land.bio)
  bikeControls(el, xml, land)
}
async function requestData(url) {
  let r = await fetch(url, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(20000),
  })
  if (!r.ok) throw Error('HTTP ' + r.status)
  return r
}
// Regional OpenStreetMap extract, ODbL, waterway=waterfall (centre for ways).
const mappedFalls = [
  [46.8907506, -71.1477383, 'Chute Montmorency', 83],
  [46.7147964, -71.2825625, 'Chutes de la Chaudière', 35],
  [47.0855085, -70.7861722, 'Chute de la Friponne', 25],
  [47.0856205, -70.785274, 'Chute de la Migmatite', 15],
  [46.864356, -71.2079193, '', 10],
  [47.0849381, -71.4093279, 'Chute à Pageau', 2],
  [46.9459941, -71.3012273, '', 0],
  [47.0855453, -70.7856916, 'Chute des Pins rouges', 0],
  [46.9924505, -71.2337267, '', 0],
  [46.9907361, -71.2313302, '', 0],
  [46.8837152, -71.1510844, '', 0],
  [46.9897633, -71.2270395, '', 0],
  [46.9820038, -71.0129462, '', 0],
  [46.9905859, -71.230675, '', 0],
  [46.8551826, -71.3553142, 'Chute Kabir Kouba', 0],
  [46.8309296, -71.3376313, '', 0],
  [46.9453809, -71.3025933, 'Chute Simons', 0],
  [47.0743745, -70.876087, '', 0],
  [47.0409138, -70.9639337, '', 0],
  [47.0730438, -70.8774277, 'Chute Sainte-Anne', 0],
  [47.0733602, -70.9013913, 'Chutes Jean Larose', 0],
  [47.0808508, -70.8219637, '', 0],
  [46.9948699, -71.283724, '', 0],
  [46.9858031, -71.0216, '', 0],
  [47.0499704, -71.4601067, 'la Surprise', 0],
  [47.0500225, -71.4602488, 'Chute en S', 0],
  [46.8141442, -70.7439195, '', 0],
  [46.8152495, -70.7447224, '', 0],
  [47.085258, -70.899991, '', 0],
  [46.9816731, -71.0125766, '', 0],
  [47.0670083, -70.9347238, 'Petite Chute', 0],
  [46.7311556, -71.1373483, '', 0],
  [46.7541035, -71.212924, '', 0],
  [46.8154574, -70.7451868, '', 0],
  [46.7148325, -71.2826642, 'Chutes de la Chaudière', 0],
  [46.7150249, -71.2818405, 'Chutes de la Chaudière', 0],
  [47.049984, -71.4604843, 'Le Slalom', 0],
  [46.8522724, -71.347548, '', 0],
]
function sceneryMap(cx, cy, s, w, d) {
  const lines = [],
    arteries = [],
    falls = [],
    channelsXY = [],
    inside = (x, z) => Math.abs(x) < w / 2 - 0.04 && Math.abs(z) < d / 2 - 0.04
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
  function waterfall(x, z, label, height) {
    if (!inside(x, z) || falls.some(p => distance(p, { x, z }) < 0.09)) return
    falls.push({
      x,
      z,
      label,
      height,
      model: height ? height + ' m' : 'Chute',
      label: label || 'Chute cartographiée',
    })
  }
  for (let [lat, lon, name, height] of mappedFalls)
    waterfall(
      (0.5 + lon / 360 - cx) * s,
      (0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / tau - cy) * s,
      name,
      height,
    )
  function tile(layers, x, z, size) {
    const channels = layers.waterway
    for (let i = 0; i < (channels?.length || 0); i++) {
      let f = channels.feature(i)
      if (
        f.type !== 2 ||
        !['river', 'stream'].includes(f.properties.class) ||
        f.properties.brunnel === 'tunnel'
      )
        continue
      for (let line of f.loadGeometry())
        for (let j = 1; j < line.length; j++) {
          let a = line[j - 1],
            b = line[j],
            k = size / f.extent
          channelsXY.push([x + a.x * k - w / 2, z + a.y * k - d / 2, (b.x - a.x) * k, (b.y - a.y) * k])
        }
    }

    const layer = layers.transportation
    for (let i = 0; i < (layer?.length || 0); i++) {
      const f = layer.feature(i),
        p = f.properties
      const arterial = ['motorway', 'trunk', 'primary', 'secondary'].includes(p.class)
      if (
        f.type !== 2 ||
        p.brunnel === 'tunnel' ||
        p.ford ||
        (!arterial && !(p.brunnel === 'bridge' && p.class === 'tertiary'))
      )
        continue
      for (let ring of f.loadGeometry()) {
        let line = []
        for (let a of ring) {
          let pt = { x: x + (size * a.x) / f.extent - w / 2, z: z + (size * a.y) / f.extent - d / 2 }
          if (!line.length || distance(pt, line.at(-1)) > 0.00001) line.push(pt)
        }
        if (line.length > 1) {
          if (p.brunnel === 'bridge') lines.push(line)
          if (arterial && !+p.ramp && !p.class.endsWith('_link')) arteries.push(line)
        }
      }
    }
  }
  // Sample the ungraded DEM along continuous wet transects. No landmark input.
  function detect(sample, wet, metre, pixel) {
    let found = [],
      r = Math.max(43 * metre, pixel * 1.25),
      stride = Math.max(0.009, r * 0.52)
    if (r / metre > 150) return found
    for (let x = -w / 2 + 2 * r; x < w / 2 - 2 * r; x += stride)
      for (let z = -d / 2 + 2 * r; z < d / 2 - 2 * r; z += stride) {
        if (!wet(x, z)) continue
        let centre = sample(x, z)
        if (!Number.isFinite(centre)) continue
        for (let j = 0; j < 8; j++) {
          let u = r * Math.cos((j * Math.PI) / 8),
            v = r * Math.sin((j * Math.PI) / 8)
          if (![-2, -1.5, -1, -0.5, 0.5, 1, 1.5, 2].every(t => wet(x + t * u, z + t * v))) continue
          let h = t => sample(x + t * u, z + t * v),
            a = h(-1),
            b = h(1),
            sign = Math.sign(a - b),
            drop = Math.abs(a - b)
          if (!(drop >= Math.max(12, (0.24 * r) / metre))) continue
          if (
            Math.abs(h(-2) - a) + Math.abs(h(2) - b) > drop * 0.74 ||
            Math.abs(centre - (a + b) / 2) > drop * 0.42
          )
            continue
          // Reject steep banks and narrow DEM spikes.
          if (![-1, 1].every(t => Math.abs(sample(x + t * v * 0.3, z - t * u * 0.3) - centre) < drop * 0.48))
            continue
          if (![a, b, h(-2), h(2)].every(Number.isFinite)) continue
          if (drop < Math.max(22, (0.43 * r) / metre)) continue
          const river = channelsXY.some(([X, Z, U, V]) => {
            const len = U * U + V * V
            if (!len || Math.abs(U * u + V * v) < 0.62 * r * Math.sqrt(len)) return false
            let t = Math.min(1, Math.max(0, ((x - X) * U + (z - Z) * V) / len))
            return Math.hypot(x - X - U * t, z - Z - V * t) < Math.max(pixel, 32 * metre)
          })
          if (river) found.push({ x, z, drop, dx: u * sign, dz: v * sign })
        }
      }
    const peaks = []
    for (let q of found.sort((a, b) => b.drop - a.drop))
      if (!peaks.some(p => distance(p, q) < Math.max(0.12, 4 * r))) peaks.push(q)
    return peaks
  }

  function render(scene, hd, net, unit, factor, raw, pixel, ink, roadFree) {
    const { sample, wetAt } = hd.userData,
      decks = [],
      pins = [],
      step = 0.012
    // Join clipped tile edges before testing water. Keep nearby parallel lanes separate.
    const paths = []
    for (let line of lines) {
      let again = true
      while (again) {
        again = false
        for (let i = 0; i < paths.length && !again; i++) {
          const other = paths[i]
          for (let a of [line, line.slice().reverse()]) {
            for (let b of [other, other.slice().reverse()]) {
              const u = a.at(-1),
                v = b[0],
                l = a.at(-2),
                r = b[1]
              if (distance(u, v) > Math.max(0.006, 10 * unit)) continue
              if (
                (u.x - l.x) * (r.x - v.x) + (u.z - l.z) * (r.z - v.z) <
                0.84 * distance(l, u) * distance(v, r)
              )
                continue
              line = a.concat(b.slice(1))
              paths.splice(i, 1)
              again = true
              break
            }
            if (again) break
          }
        }
      }
      paths.push(line)
    }
    // Follow the mapped arterial across feature boundaries, including approaches to a tagged span.
    const ends = new Map(),
      used = new Set(),
      key = p => Math.round(p.x * 500) + ',' + Math.round(p.z * 500)
    for (let a of arteries)
      for (let p of [a[0], a.at(-1)]) {
        let k = key(p)
        if (!ends.has(k)) ends.set(k, [])
        ends.get(k).push(a)
      }
    for (let a of arteries) {
      if (used.has(a)) continue
      let line = a.slice()
      used.add(a)
      for (let pass = 0; pass < 2; pass++) {
        line.reverse()
        while (true) {
          let p = line.at(-1),
            q = line.at(-2),
            best = 0.78,
            next = null,
            flip = false
          for (let other of ends.get(key(p)) || []) {
            if (used.has(other)) continue
            let reverse = key(p) !== key(other[0]),
              r = reverse ? other.at(-2) : other[1]
            let score =
              ((p.x - q.x) * (r.x - p.x) + (p.z - q.z) * (r.z - p.z)) / (distance(p, q) * distance(p, r))
            if (score > best) {
              next = other
              flip = reverse
              best = score
            }
          }
          if (!next) break
          used.add(next)
          for (let v of (flip ? next.slice().reverse() : next).slice(1))
            if (distance(v, line.at(-1)) > 0.00001) line.push(v)
        }
      }
      line.artery = true
      paths.push(line)
    }

    for (let path of paths.sort(
      (a, b) => +!!a.artery - +!!b.artery || distance(b[0], b.at(-1)) - distance(a[0], a.at(-1)),
    )) {
      let line = []
      for (let i = 1; i < path.length; i++) {
        let a = path[i - 1],
          b = path[i],
          n = Math.ceil(distance(a, b) / step)
        for (let j = 0; j < n; j++)
          line.push(new V(a.x + ((b.x - a.x) * j) / n, 0, a.z + ((b.z - a.z) * j) / n))
      }
      line.push(new V(path.at(-1).x, 0, path.at(-1).z))
      let wet = p => inside(p.x, p.z) && hd.userData.visibleWater(p.x, p.z)
      for (let i = 0; i < line.length;) {
        if (!wet(line[i])) {
          i++
          continue
        }
        let start = i
        while (i < line.length && wet(line[i])) i++
        let end = i - 1,
          L = distance(line[start], line[end])
        if (L < Math.max(0.041, 18 * unit)) continue
        if (path.artery) {
          if (start === 0 || i === line.length) continue
          // A road grazing a shoreline has water along only one side.
          let dx = (line[end].x - line[start].x) / L,
            dz = (line[end].z - line[start].z) / L,
            n = 0
          for (let t of [0.3, 0.5, 0.7]) {
            let m = line[Math.round(start + t * (end - start))]
            if ([-1, 1].every(sign => wet({ x: m.x + sign * 0.024 * dz, z: m.z - sign * 0.024 * dx }))) n++
          }
          if (n < 2) continue
          let travel = 0
          for (let k = start + 1; k <= end; k++) travel += distance(line[k], line[k - 1])
          if (L < travel * 0.985 || start < 2 || i + 1 >= line.length) continue
          if (wet(line[start - 2]) || wet(line[i + 1])) continue
          let straight = true
          for (let j = start - 1; j <= i + 1; j++) {
            let a = line[j - 1],
              b = line[j]
            if ((b.x - a.x) * dx + (b.z - a.z) * dz < 0.91 * distance(a, b)) {
              straight = false
              break
            }
          }
          if (!straight) continue
          let centre = line[Math.round((start + end) / 2)]
          const crosses = channelsXY.some(([x, z, u, v]) => {
            let det = dx * v - dz * u
            if (Math.abs(det) < 0.48 * Math.hypot(u, v) || !det) return false
            let a = x - line[start].x,
              b = z - line[start].z,
              t = (a * v - b * u) / det,
              j = (a * dz - b * dx) / det
            return t >= 0 && t <= L && j >= 0 && j <= 1
          })
          if (!crosses) {
            if (L < 0.12 || !hd.userData.lakeAt(centre.x, centre.z)) continue
            let reach = Math.max(0.08, Math.min(0.23, L * 0.8))
            if (
              ![-1, 1].every(sign =>
                [0.5, 1].every(t =>
                  wet({ x: centre.x + sign * t * reach * dz, z: centre.z - sign * t * reach * dx }),
                ),
              )
            )
              continue
          }
        }
        let deck = line.slice(Math.max(0, start - 2), end + 3)
        for (let sign of [-1, 1]) {
          let a = sign < 0 ? deck[0] : deck.at(-1),
            b = sign < 0 ? deck[1] : deck.at(-2),
            dir = a.clone().sub(b).normalize()
          for (let j = 0; j < 14 && wet(a); j++) {
            a = a.clone().addScaledVector(dir, step)
            if (sign < 0) deck.unshift(a)
            else deck.push(a)
          }
        }
        if (deck.some(p => !inside(p.x, p.z)) || wet(deck[0]) || wet(deck.at(-1))) continue
        let mid = deck[Math.floor(deck.length / 2)]
        if (
          path.artery &&
          deck.some(b => !roadFree(b) || decks.some(d => d.some(p => distance(p, b) < 0.085)))
        )
          continue
        if (
          [...(net?.decks || []), ...decks].some(d =>
            d.some(p => distance(p, mid) < Math.max(0.065, 55 * unit)),
          )
        )
          continue
        let length = 0
        deck.forEach((p, j) => {
          if (j) length += distance(p, deck[j - 1])
          p.s = length
        })
        let y0 = sample(deck[0].x, deck[0].z),
          y1 = sample(deck.at(-1).x, deck.at(-1).z)
        if (!Number.isFinite(y0 + y1) || Math.abs(y1 - y0) > length * (path.artery ? 0.29 : 0.68)) continue
        const W = Math.min(0.023, Math.max(0.012, unit * 16))
        for (let p of deck) {
          let t = p.s / length
          p.base = y0 * (1 - t) + y1 * t
          p.crown = 0.003 + Math.min(0.059, L * 0.092) * Math.sin(Math.PI * t)
          p.y = p.base + (p.crown * factor) / 4
        }
        Object.assign(deck, {
          width: W / (4 * unit),
          apronStart: 0,
          apronEnd: 0,
          inferred: !!path.artery,
          model: L / unit > 550 ? 'truss' : L / unit > 260 ? 'arch' : 'beam',
          scenic: true,
        })
        decks.push(deck)
        pins.push({
          x: mid.x,
          z: mid.z,
          y: mid.y,
          label: path.artery ? 'Pont de décor estimé' : 'Pont hors parcours',
          model: Math.round(length / unit) + ' m',
          span: length,
        })
      }
    }
    if (decks.length) {
      const group = new T.Group()
      scene.add(group)
      bridgeFrames({ unit, decks }, sample, group)
      const fit = scene.userData.fitBridgeFrames
      scene.userData.fitBridgeFrames = (ratio, ref) => {
        fit?.(ratio, ref)
        for (let deck of decks) for (let p of deck) p.y = p.base + (p.crown * ref) / ratio
        group.userData.fitBridgeFrames(ratio, ref)
      }
    }
    const candidates = raw ? detect(raw, wetAt, unit, pixel) : []
    for (let q of candidates) {
      let known = falls.find(p => distance(p, q) < Math.max(0.1, 190 * unit))
      if (known) {
        known.inferred = q.drop
        q.mapped = true
      }
    }
    const rapids = candidates.filter(q => !q.mapped)
    for (let p of falls) {
      p.y = sample(p.x, p.z)
      if (!Number.isFinite(p.y)) continue
      pins.push(p)
      if (p.label === 'Chute cartographiée' && !(p.height >= 10)) continue
      let best = 0,
        dx = 0,
        dz = 0,
        r = Math.max(0.067, Math.min(0.16, unit * 105))
      for (let j = 0; j < 32; j++) {
        let a = (tau * j) / 32,
          u = Math.cos(a) * r,
          v = Math.sin(a) * r
        if (!inside(p.x + u, p.z + v) || !inside(p.x - u, p.z - v)) continue
        let drop = sample(p.x - u, p.z - v) - sample(p.x + u, p.z + v)
        if (drop > best) {
          best = drop
          dx = u
          dz = v
        }
      }
      const match = candidates.find(q => q.mapped && distance(p, q) < Math.max(0.1, 190 * unit))
      if (match) {
        dx = match.dx
        dz = match.dz
      }
      if ((dx || dz) && wetAt(p.x, p.z)) rapids.push({ x: p.x, z: p.z, dx, dz, landmark: true })
      else if (match) rapids.push(match)
    }
    if (rapids.length && ink) {
      // A map-space mask on the water shader follows river banks at every relief.
      const W = Math.ceil(w * 120),
        H = Math.ceil(d * 120),
        bytes = new Uint8Array(W * H)
      for (let q of rapids) {
        const length = Math.hypot(q.dx, q.dz),
          u = q.dx / length,
          v = q.dz / length
        const span = q.landmark ? 0.115 : Math.min(0.14, Math.max(0.058, length * 1.25)),
          width = span * (q.landmark ? 0.72 : 0.58)
        const X = (q.x / w + 0.5) * W,
          Z = (q.z / d + 0.5) * H,
          n = Math.ceil(span * 150)
        for (let j = Math.max(0, Math.floor(Z) - n); j < Math.min(H, Z + n); j++)
          for (let i = Math.max(0, Math.floor(X) - n); i < Math.min(W, X + n); i++) {
            let x = ((i + 0.5 - X) * w) / W,
              z = ((j + 0.5 - Z) * d) / H
            let a = (x * u + z * v) / span,
              b = (z * u - x * v) / width
            b += 0.23 * Math.sin(5 * a + q.x * 11)
            let weight = Math.max(0, 1 - a * a - 1.38 * b * b) * (0.68 + 0.32 * Math.cos(8 * b + 2 * a + q.z))
            let k = i + W * j
            bytes[k] = Math.max(bytes[k], Math.round(255 * Math.sqrt(weight)))
          }
      }
      const foamMap = new T.DataTexture(bytes, W, H, T.RedFormat)
      foamMap.magFilter = foamMap.minFilter = T.LinearFilter
      foamMap.needsUpdate = true
      ink.userData.foam = foamMap
      hd.geometry.addEventListener('dispose', () => foamMap.dispose())
    }

    hd.userData.scenery = { pins, falls, decks, candidates, rapids }
  }
  return { tile, render, waterfall, falls }
}

function quarryAtlas(w, d) {
  const W = Math.round(w * 96) + 2,
    H = Math.round(d * 96) + 2,
    sites = [],
    machines = []
  let c, dist
  function tile(layer, x, z, size) {
    for (let i = 0; i < (layer?.length || 0); i++) {
      const f = layer.feature(i)
      if (f.type !== 3 || f.properties.class !== 'quarry') continue
      if (!c) {
        let canvas = document.createElement('canvas')
        canvas.width = W
        canvas.height = H
        c = canvas.getContext('2d')
      }
      c.save()
      c.setTransform(size * 96, 0, 0, size * 96, 1 + x * 96, 1 + z * 96)
      c.beginPath()
      c.rect(0, 0, 1, 1)
      c.clip()
      c.beginPath()
      for (let ring of f.loadGeometry()) {
        ring.forEach((p, j) => c[j ? 'lineTo' : 'moveTo'](p.x / f.extent, p.y / f.extent))
        c.closePath()
      }
      c.fill('evenodd')
      c.restore()
    }
  }
  const index = (x, z) => 1 + Math.floor((x + w / 2) * 96) + (1 + Math.floor((z + d / 2) * 96)) * W
  const at = (x, z) => dist?.[index(x, z)] || 0
  function carve(grid, cols, rows, water, metre, factor) {
    if (!c) return
    const N = W * H,
      pixels = c.getImageData(0, 0, W, H).data,
      seen = new Uint8Array(N)
    c = null
    dist = new Float32Array(N)
    for (let k = W + 1; k < N - W - 1; k++)
      if (k % W && k % W !== W - 1 && pixels[4 * k + 3] > 90)
        dist[k] = 1 + Math.min(dist[k - 1], dist[k - W], dist[k - W + 1] + 0.414, dist[k - W - 1] + 0.414)
    for (let k = N - W - 2; k > W; k--)
      if (dist[k])
        dist[k] = Math.min(
          dist[k],
          1 + dist[k + 1],
          1 + dist[k + W],
          1.414 + dist[k + W - 1],
          1.414 + dist[k + W + 1],
        )
    for (let k = W; k < N - W; k++)
      if (dist[k] && !seen[k]) {
        let cells = [k],
          peak = k
        seen[k] = 1
        for (let i = 0; i < cells.length; i++) {
          let a = cells[i]
          if (dist[a] > dist[peak]) peak = a
          for (let b of [a - 1, a + 1, a - W, a + W])
            if (dist[b] && !seen[b]) {
              seen[b] = 1
              cells.push(b)
            }
        }
        const ha = cells.length / (96 * metre) ** 2 / 10000
        const point = k => ({ x: ((k % W) - 0.5) / 96 - w / 2, z: (Math.floor(k / W) - 0.5) / 96 - d / 2 })
        sites.push({
          ...point(peak),
          ha,
          candidates:
            ha >= PIMENT_PROPS.quarryMinHa ? cells.filter((v, i) => !(i % 5) && dist[v] >= 7).map(point) : [],
        })
      }
    for (let j = 1; j < rows - 1; j++)
      for (let i = 1; i < cols - 1; i++) {
        let k = i + j * cols,
          r = at((i / (cols - 1) - 0.5) * w, (j / (rows - 1) - 0.5) * d)
        if (!r || water[k] > 0.02) continue
        let t = Math.min(4, r / 5),
          a = Math.min(1, (t % 1) * 2)
        grid[k] -= (Math.floor(t) + a * a * (3 - 2 * a)) * Math.min(0.023, metre * factor * 12)
      }
  }
  function finish(hd, scene, clear) {
    hd.userData.quarries = { sites, machines }
    if (!dist) return
    const sample = hd.userData.sample
    for (let site of sites) {
      let best = site.candidates
        .map(p => {
          let { x, z } = p,
            y = sample(x, z),
            slope = 0
          for (let dx of [-0.055, 0, 0.055])
            for (let dz of [-0.055, 0, 0.055]) {
              if (!clear({ x: x + dx, z: z + dz })) return null
              slope = Math.max(slope, Math.abs(sample(x + dx, z + dz) - y))
            }
          return slope < 0.024 ? { x, z, y, slope } : null
        })
        .filter(Boolean)
        .sort((a, b) => a.slope - b.slope)
      delete site.candidates
      let count = 0
      for (let p of best) {
        if (machines.some(q => Math.hypot(p.x - q.x, p.z - q.z) < 0.16)) continue
        machines.push({ ...p, name: count ? 'pelle' : 'benne', yaw: count ? -0.85 : 0.32 })
        if (++count === 2) break
      }
    }
    miniBatch(scene, machines, 0.042 * modelAssetScale)
    const tex = new T.DataTexture(
      Uint8Array.from(dist, r => Math.min(255, r * 8)),
      W,
      H,
      T.RedFormat,
    )
    tex.magFilter = tex.minFilter = T.LinearFilter
    tex.needsUpdate = true
    const mat = hd.material[0] || hd.material,
      prev = mat.onBeforeCompile
    mat.onBeforeCompile = function (sh, r) {
      prev.call(this, sh, r)
      sh.uniforms.pitMap = { value: tex }
      sh.uniforms.pitSpan = { value: new T.Vector2(w, d) }
      sh.fragmentShader =
        'uniform sampler2D pitMap;uniform vec2 pitSpan;\n' +
        sh.fragmentShader.replace(
          '#include <roughnessmap_fragment>',
          `
    vec2 pitUV=((groundPos.xz+.5*pitSpan)*96.+1.)/(pitSpan*96.+2.);
    float pitRim=texture2D(pitMap,pitUV).r*31.875;
    float stepRock=min(4.,pitRim*.2);
    float bench=fract(stepRock);
    float facePit=(1.-smoothstep(.26,.58,bench))*(1.-step(3.999,stepRock));
    vec3 stone=mix(vec3(.43,.5,.555),vec3(.235,.295,.35),stepRock*.25);
    stone=mix(stone,vec3(.112,.15,.19),facePit*.86);
    float lip=smoothstep(.65,.79,bench)*(1.-smoothstep(.84,.99,bench));
    stone=mix(stone,vec3(.77,.79,.775),lip*.25);
    float vein=sin(groundPos.x*117.+groundPos.z*85.+2.8*sin(groundPos.z*29.));
    stone*=1.+textureTone*.86+.068*vein;
    stone=mix(stone,vec3(.58,.62,.65),.64*smoothstep(3.93,4.,stepRock));
    stone=mix(stone,vec3(.37,.405,.44),.26)*vec3(1.045,1.005,.965);
    diffuseColor.rgb=mix(diffuseColor.rgb,stone,smoothstep(.04,1.35,pitRim+edgeNoise*.19));
    #include <roughnessmap_fragment>`,
        )
    }
    hd.geometry.addEventListener('dispose', () => tex.dispose())
  }
  return { tile, at, carve, finish }
}

const bundledElevation = window.quebecElevation || {}
async function elevationImage(key) {
  const encoded = bundledElevation[key]
  if (encoded) {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
    return createImageBitmap(new Blob([bytes], { type: 'image/png' }), { colorSpaceConversion: 'none' })
  }
  const response = await requestData(
    'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/' + key + '.png',
  )
  return createImageBitmap(await response.blob(), { colorSpaceConversion: 'none' })
}
