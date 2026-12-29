import { incidentReporter } from '../diagnostics.js'

import { mercatorZ } from '../geo.js'
import { request } from '../services.js'
import { network, services } from '../config.js'
import { V, T } from '../engine/math.js'
const deckAxes = [
  [
    [-71.1442596, 46.8814513],
    [-71.1221957, 46.8771392],
  ],
  [
    [-73.5544662, 45.525682],
    [-73.5540291, 45.5254854],
    [-73.5539474, 45.5254504],
    [-73.5538636, 45.5254177],
    [-73.553778, 45.5253876],
    [-73.5536906, 45.5253601],
    [-73.5536018, 45.5253349],
    [-73.5535053, 45.5253097],
    [-73.5519414, 45.5248978],
    [-73.5514084, 45.524757],
    [-73.5512951, 45.5247271],
    [-73.5512139, 45.5247044],
    [-73.5511315, 45.5246804],
    [-73.5510634, 45.5246589],
    [-73.5509866, 45.5246297],
    [-73.5509036, 45.5245922],
    [-73.5508302, 45.5245591],
    [-73.5501304, 45.5242294],
    [-73.5490259, 45.523713],
    [-73.5472396, 45.5228759],
    [-73.547159, 45.5228399],
    [-73.5470765, 45.522806],
    [-73.5469922, 45.5227743],
    [-73.5469063, 45.5227449],
    [-73.5468188, 45.5227179],
    [-73.5467299, 45.5226931],
    [-73.5466398, 45.5226708],
    [-73.5465484, 45.5226509],
    [-73.5464827, 45.5226383],
    [-73.5464221, 45.5226275],
    [-73.5448976, 45.5223521],
    [-73.5412752, 45.5216856],
    [-73.5380536, 45.5211315],
    [-73.5367482, 45.5208977],
    [-73.5363701, 45.5208306],
    [-73.536204, 45.5208008],
    [-73.5360601, 45.5207768],
    [-73.5359416, 45.5207595],
    [-73.5358316, 45.5207451],
    [-73.535742, 45.5207342],
    [-73.5356632, 45.5207259],
    [-73.5355832, 45.5207177],
    [-73.5354887, 45.5207107],
    [-73.5353783, 45.5207027],
    [-73.5352561, 45.5206962],
    [-73.5351242, 45.5206906],
    [-73.5349977, 45.5206877],
    [-73.5348828, 45.5206866],
    [-73.5347173, 45.5206902],
    [-73.5346159, 45.5206947],
    [-73.53452, 45.5207001],
    [-73.5344427, 45.5207047],
    [-73.5343301, 45.5207129],
    [-73.5341904, 45.5207244],
    [-73.5339734, 45.5207429],
    [-73.5332929, 45.5208004],
    [-73.5278721, 45.5212586],
    [-73.5256261, 45.5214509],
    [-73.5252966, 45.521478],
    [-73.5246194, 45.5215345],
    [-73.5234046, 45.5216369],
    [-73.5222535, 45.5217349],
    [-73.5209296, 45.5218441],
    [-73.5202147, 45.5219061],
    [-73.5196895, 45.521948],
  ],
  [
    [-71.290437, 46.7498382],
    [-71.2861158, 46.7426555],
    [-71.2855124, 46.7416237],
  ],
  [
    [-73.1866324, 44.4885599],
    [-73.1866197, 44.4886181],
    [-73.1866061, 44.4887047],
    [-73.1865665, 44.4891399],
    [-73.1865109, 44.489675],
  ],
  [
    [-71.2934129, 46.7497115],
    [-71.2933092, 46.7497407],
    [-71.293152, 46.749785],
    [-71.2930488, 46.749814],
    [-71.2930272, 46.749778],
    [-71.2874702, 46.7404898],
    [-71.2875604, 46.7404628],
    [-71.2877104, 46.7404178],
    [-71.2878047, 46.7403895],
    [-71.2933942, 46.7496804],
    [-71.2934129, 46.7497115],
  ],
  [
    [-71.2846281, 46.7370916],
    [-71.2849231, 46.7368344],
    [-71.2826839, 46.734452],
    [-71.2823918, 46.7347244],
    [-71.2846281, 46.7370916],
  ],
  [
    [-73.5279899, 45.5130064],
    [-73.5279903, 45.5129649],
    [-73.5279906, 45.5129194],
    [-73.5306175, 45.5129187],
    [-73.5306175, 45.5129714],
    [-73.5306157, 45.5130075],
    [-73.5279899, 45.5130064],
  ],
]

const profiles = ['suspension', 'truss', 'truss', 'beam', 'suspension', 'beam', 'beam']
async function identifyDecks(net, cx, cy, s, lookup) {
  const logIncident = incidentReporter()
  if (!net) return
  const unresolved = [],
    k = s / net.unit,
    rad = Math.PI / 180
  for (let road of net.roads) {
    if (road.structure !== 'bridge') continue
    let a = road.line[0],
      b = road.line.at(-1),
      p = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }
    let best = 42
    if (road.line.length > 2) p = road.line[Math.floor(road.line.length / 2)]
    for (let [i, axis] of deckAxes.entries()) {
      let prev
      for (let [lon, lat] of axis) {
        let x = (0.5 + lon / 360 - cx) * k,
          z = (mercatorZ(lat * rad) - cy) * k
        if (prev) {
          let dx = x - prev.x,
            dz = z - prev.z,
            t = Math.max(
              0,
              Math.min(1, ((p.x - prev.x) * dx + (p.z - prev.z) * dz) / (dx * dx + dz * dz || 1)),
            )
          let dist = Math.hypot(p.x - prev.x - t * dx, p.z - prev.z - t * dz)
          if (dist < best) {
            best = dist
            road.model = profiles[i]
            road.assetId = i
          }
        }
        prev = { x, z }
      }
    }
    if (!road.model) {
      road.model = 'beam'
      let mid = p
      unresolved.push({
        road,
        lon: (cx + mid.x / k - 0.5) * 360,
        lat: Math.atan(Math.sinh((0.5 - cy - mid.z / k) * 2 * Math.PI)) / rad,
      })
    }
  }
  if (!unresolved.length || !lookup) return
  let source = 'Overpass'
  const get = async url => {
    source = url.includes('wikidata.org') ? 'Wikidata' : 'Overpass'
    const response = await request(url, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      timeoutMs: network.bridgesMs,
    })
    if (!response.ok) throw Error('HTTP ' + response.status)
    return response.json()
  }
  try {
    let places = unresolved.slice(0, 40),
      query =
        '[out:json][timeout:8];(' +
        places
          .map(
            p =>
              'way(around:45,' +
              p.lat.toFixed(5) +
              ',' +
              p.lon.toFixed(5) +
              ')[~"^(bridge|man_made)$"~"^(yes|bridge|cantilever|viaduct)$"];',
          )
          .join('') +
        ');out geom;'
    let data = await get(services.overpass.url + encodeURIComponent(query)),
      ids = new Map()
    for (let p of places) {
      let best = 40,
        id,
        explicit
      for (let e of data.elements) {
        let t = e.tags,
          g = e.geometry || [],
          d = Infinity
        for (let j = 1; j < g.length; j++) {
          let x = (g[j - 1].lon - p.lon) * Math.cos(p.lat * rad),
            y = g[j - 1].lat - p.lat,
            u = (g[j].lon - g[j - 1].lon) * Math.cos(p.lat * rad),
            v = g[j].lat - g[j - 1].lat
          let f = Math.min(1, Math.max(0, -(x * u + y * v) / (u * u + v * v || 1)))
          d = Math.min(d, 111320 * Math.hypot(x + f * u, y + f * v))
        }
        if (d > 40) continue
        let type = t['bridge:structure'] || (t.bridge === 'cantilever' ? 'truss' : null)
        if (type && d < best) {
          explicit = type
          best = d
        }
        if (/^Q\d+$/.test(t.wikidata)) id = t.wikidata
      }
      if (explicit) p.road.model = explicit
      else if (id) {
        if (!ids.has(id)) ids.set(id, [])
        ids.get(id).push(p.road)
      }
    }
    if (ids.size) {
      let { entities } = await get(services.wikidata.url + encodeURIComponent([...ids.keys()].join('|')))
      for (let [id, roads] of ids) {
        let types = (entities[id]?.claims?.P31 || []).map(c => c.mainsnak.datavalue?.value?.id)
        for (let r of roads)
          r.model = types.includes('Q12570') ? 'suspension' : types.includes('Q1429218') ? 'truss' : 'beam'
      }
    }
  } catch (e) {
    logIncident(source, e)
  }
}
// OSM can split a single crossing at junctions or tile seams.
function uniqueSpans(net) {
  const main = new Map()
  for (let d of net.decks) {
    if (d.assetId == null) continue
    if (!main.has(d.assetId) || d.at(-1).s > main.get(d.assetId).at(-1).s) main.set(d.assetId, d)
  }
  for (let d of net.decks) if (main.has(d.assetId) && main.get(d.assetId) !== d) d.model = 'beam'
}
function bridgeFrames(net, terrainAt, scene) {
  uniqueSpans(net)
  let mesh, lastScale
  // Build in a fixed structural frame, calibrated to the original x4 view.
  // Only the elevations of the roadway and bearing surfaces follow terrain.
  function fitBridgeFrames(ratio, reference) {
    const scale = ratio / reference
    if (lastScale === scale) return
    lastScale = scale
    const sample = (x, z) => terrainAt(x, z) * scale
    const beams = [],
      up = new V(0, 1, 0)
    function beam(a, b, width, color, depth = width) {
      let axis = b.clone().sub(a),
        length = axis.length()
      if (length < 1e-6) return
      let q = new T.Quaternion().setFromUnitVectors(up, axis.normalize())
      let matrix = new T.Matrix4().compose(
        a.clone().lerp(b, 0.5),
        q,
        new V(width, length + 0.35 * width, depth),
      )
      beams.push({ matrix, color })
    }
    for (let path of net.decks) {
      const W = path.halfWidth
      if (path.scenic)
        for (let j = 1; j < path.length; j++) {
          const a = path[j - 1].clone(),
            b = path[j].clone()
          a.y = a.y * scale - W * 0.15
          b.y = b.y * scale - W * 0.15
          const dir = b.clone().sub(a),
            len = dir.length(),
            right = new V(dir.z, 0, -dir.x).normalize()
          dir.normalize()
          const rot = new T.Quaternion().setFromRotationMatrix(
            new T.Matrix4().makeBasis(right, dir.clone().cross(right), dir),
          )
          beams.push({
            matrix: new T.Matrix4().compose(a.lerp(b, 0.5), rot, new V(W * 2, W * 0.3, len + 0.0025)),
            color: 0x586370,
          })
        }
      let L = path.at(-1).s,
        main = L - path.apronStart - path.apronEnd
      const concrete = 0xc2bba5
      function at(s) {
        s = Math.max(0, Math.min(s, L))
        let l = 0,
          r = path.length - 1
        while (r - l > 1) {
          let m = (r + l) >> 1
          if (path[m].s < s) l = m
          else r = m
        }
        let p = path[l].clone().lerp(path[r], (s - path[l].s) / (path[r].s - path[l].s))
        p.y *= scale
        return p
      }
      function side(s, sign, h) {
        let v = at(s + 0.01).sub(at(s - 0.01))
        return at(s)
          .addScaledVector(new V(v.z, 0, -v.x).normalize(), sign * W * 1.055)
          .addScaledVector(up, h)
      }

      // MODELS

      const metres = main / net.unit,
        water = path.channel?.length || 0
      const model = metres < 65 ? 'beam' : path.model || 'beam',
        susp = ['suspension', 'simple-suspension'].includes(model),
        truss = model === 'truss',
        large = susp || truss || ['arch', 'cable-stayed'].includes(model)
      const boost = Math.min(1, Math.max(0, (metres - 180) / 650))
      const g = Math.min(W * (0.15 + 0.157 * boost), main * 0.028),
        h =
          (1 + 0.39 * boost) *
          Math.min(
            main * 0.23,
            Math.max(
              W * 3.2,
              Math.min(main, Math.max(main * 0.36, water * net.unit)) * (0.14 + 0.065 * boost),
            ),
          )
      const paint = truss ? 0x298067 : susp ? 0x255779 : 0x43556a

      const pt = (t, f, y = 0) => side(path.apronStart + t * main, f, y),
        bar = (a, b, w = g, c = paint) => beam(a, b, w, c)
      const n = Math.max(2, Math.min(160, Math.ceil(L / (W * 0.49))))
      for (let f of [-1, 1])
        for (let i = 0; i < n; i++) {
          let inset = Math.min(W * 0.28, L * 0.09),
            a = inset + ((L - 2 * inset) * i) / n,
            b = inset + ((L - 2 * inset) * (i + 1)) / n
          bar(side(a, f, -g * 0.6), side(b, f, -g * 0.6), g * 1.55, large ? paint : 0x657780)
          bar(side(a, f, g * 0.85), side(b, f, g * 0.85), g * 0.45, 0xeee5ce)
          bar(side(a, f, 0), side(a, f, g), g * 0.38, concrete)
        }
      function pier(t) {
        let a = pt(t, -1, -g * 1.65),
          b = pt(t, 1, -g * 1.65)
        bar(a, b, g * 1.65, concrete)
        for (let f of [-0.72, 0.72]) {
          let v = pt(t, f, -g * 1.6),
            base = v.clone(),
            floor = sample(v.x, v.z)
          if (!Number.isFinite(floor)) continue
          base.y = Math.min(v.y - g, floor - g * 2)
          bar(v, base, g * 2.25, concrete)
        }
      }
      // Concrete seats and flared wing walls finish the span at the bank.
      for (let end of [0, L]) {
        let joint = at(end),
          sign = end ? 1 : -1
        let touches = net.decks.some(
          d => d !== path && [d[0], d.at(-1)].some(p => Math.hypot(p.x - joint.x, p.z - joint.z) < net.unit),
        )
        if (touches) continue
        let depth = Math.min(0.13 * L, W * 0.56),
          inside = end - sign * depth
        let direction = at(end).sub(at(inside))
        direction.y = 0
        direction.normalize()
        let low = joint.y - g * 2
        for (let f of [-1, 0, 1]) {
          let q = side(inside, f, 0),
            floor = sample(q.x, q.z)
          if (Number.isFinite(floor)) low = Math.min(low, floor - g)
        }
        let drop = Math.min(W * 1.6, Math.max(g * 2, joint.y - low))

        let seat = end - sign * Math.min(depth * 0.63, W * 0.25)
        bar(side(seat, -0.96, -g * 1.16), side(seat, 0.96, -g * 1.16), g * 1.1, 0xbdb7a6)
        for (let j = 0; j < 10; j++) {
          let p = side(seat, (j - 4.5) * 0.18, -g * 1.25)
          bar(p, p.clone().addScaledVector(up, -drop), W * 0.196, 0xaca795)
        }
      }
      const half = Math.min(0.28, Math.max(0.075, ((water || metres) * 0.275) / metres))
      const mid =
        water > 30 ? Math.max(half + 0.12, Math.min(1 - half - 0.12, path.channel.centre / metres)) : 0.5
      const towers = [mid - half, mid + half]
      let [A, B] = towers
      for (let [lo, hi] of large
        ? [
            [0, A],
            [B, 1],
          ]
        : [[0, 1]]) {
        let count = Math.max(
          1,
          Math.min(24, Math.ceil(((hi - lo) * main) / Math.max((large ? 130 : 42) * net.unit, W * 4))),
        )
        for (let j = 0; j <= count; j++) {
          let t = lo + ((hi - lo) * j) / count
          if (t > 0 && t < 1) pier(t)
        }
      }
      if (!large) continue
      if (model !== 'arch')
        for (let t of towers) {
          for (let f of [-1, 1]) bar(pt(t, f), pt(t, f, h * 1.05), g * 1.85)
          for (let y of [0.56, 0.96]) bar(pt(t, -1, y * h), pt(t, 1, y * h), g * 1.3)
          for (let f of [-1, 1]) bar(pt(t, f, 0.56 * h), pt(t, -f, 0.96 * h), g * 0.53)
          if (truss && boost > 0.5) for (let f of [-1, 1]) bar(pt(t, f, h), pt(t, f, h * 1.19), g * 0.68)
        }
      for (let f of [-1, 1]) {
        if (truss) {
          let H = t => {
            let d = Math.min(Math.abs(t - A), Math.abs(t - B)),
              u = Math.max(0, 1 - d / ((B - A) * 0.46))
            return h * (0.22 + 0.78 * u * u)
          }
          for (let [l, r, count] of [
            [Math.max(0, A - (B - A) * 0.5), A, 8],
            [A, B, 18],
            [B, Math.min(1, B + (B - A) * 0.5), 8],
          ]) {
            if (r > B) bar(pt(r, f, H(r)), pt(r, f), g * 0.8)
            for (let i = 0; i < count; i++) {
              let a = l + ((r - l) * i) / count,
                b = l + ((r - l) * (i + 1)) / count,
                v = pt(a, f, H(a)),
                w = pt(b, f, H(b))
              bar(v, w, g * 1.17)
              bar(v, pt(a, f), g * 0.61)
              bar(i % 2 ? v : pt(a, f), i % 2 ? pt(b, f) : w, g * 0.78)
              if (f === 1 && i % 2 === 0) bar(v, pt(a, -1, H(a)), g * 0.64)
            }
          }
        } else {
          for (let [l, r, ya, yb] of [
            [Math.max(0, A - (B - A) * 0.55), A, 0.035, 1],
            [A, B, 1, 1],
            [B, Math.min(1, B + (B - A) * 0.55), 1, 0.035],
          ]) {
            if (model === 'arch' && l !== A) continue
            let prev
            for (let j = 0; j <= 24; j++) {
              let u = j / 24,
                t = l + (r - l) * u,
                y =
                  h *
                  (model === 'arch'
                    ? 4 * u * (1 - u)
                    : ya + (yb - ya) * u - (l === A ? 3.32 : 1.18) * u * (1 - u)),
                v = pt(t, f, y)
              if (model === 'cable-stayed') {
                if (j % 3 === 0) bar(pt(t, f), pt(t < (A + B) / 2 ? A : B, f, h), g * 0.44)
                continue
              }
              if (prev) bar(prev, v, g * 0.85)
              if (j % 2 === 0) bar(v, pt(t, f), g * 0.53)
              prev = v
            }
          }
        }
      }
    }
    if (!beams.length) return
    if (!mesh || mesh.instanceMatrix.count < beams.length) {
      if (mesh) {
        scene.remove(mesh)
        mesh.geometry.dispose()
        mesh.material.dispose()
        mesh.dispose()
      }
      mesh = new T.InstancedMesh(
        new T.BoxGeometry(),
        new T.MeshStandardMaterial({ roughness: 0.82 }),
        beams.length,
      )
      mesh.name = 'Ponts · Piment'
      mesh.userData.types = net.decks.map(d => d.model)
      mesh.castShadow = true
      scene.add(mesh)
    }
    mesh.count = beams.length
    mesh.scale.y = 1 / scale
    beams.forEach(({ matrix, color }, i) => {
      mesh.setMatrixAt(i, matrix)
      mesh.setColorAt(i, new T.Color(color).multiplyScalar(0.82))
    })
    mesh.instanceMatrix.needsUpdate = true
    mesh.instanceColor.needsUpdate = true
    mesh.boundingSphere = null
    mesh.boundingBox = null
  }
  scene.userData.fitBridgeFrames = fitBridgeFrames
  fitBridgeFrames(1, 1)
}
// Local GPX observations in horizontal metres. Reject isolated spikes before
// estimating the common vertical datum offset against the elevation tiles.

export { bridgeFrames, identifyDecks }
