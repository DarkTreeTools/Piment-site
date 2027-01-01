import { createCanvas } from '../engine/context.js'
import { propNoise } from './town.js'
import { vegetation as PIMENT_PROPS, services, network } from '../config.js'
import { miniBatch } from './vegetation.js'
import { modelAssetScale, T } from '../engine/math.js'
import { replaceShader } from '../shaders.js'
import { incidentReporter } from '../diagnostics.js'
import { request } from '../services.js'
import { Lerc, lercURL } from '../../lib/lerc.js'
import { regionalManifest, regionalFile } from '../data.js'
import { mercatorZ } from '../geo.js'
import { projectedTiles } from './footprint.js'
// Parcel coordinates in the same horizontal plane as the road mesh.
function farmLandscape(scene, hd, w, d, nx, nz, cover, hints, clear, network, atlas, labels, faceStreet) {
  const plots = new Map(),
    out = [],
    soil = new Uint8Array(nx * nz * 4)
  const cellsOf = new Int32Array(nx * nz),
    { fields, crop } = atlas
  function cell(x, z) {
    return Math.floor((x / w + 0.5) * nx) + Math.floor((z / d + 0.5) * nz) * nx
  }
  function inside(x, z) {
    return Math.abs(x) < w / 2 - 0.08 && Math.abs(z) < d / 2 - 0.08
  }
  // Unlabelled regions are contiguous patches of matching crop, never a fixed checkerboard.
  for (let k = 0; k < cover.length; k++) {
    if (cover[k] !== 4 || cellsOf[k]) continue
    let id = labels[k],
      key = id || -k - 1
    if (!plots.has(key))
      plots.set(key, { key, cells: [], votes: new Uint32Array(11), feature: fields[id - 1] })
    let p = plots.get(key),
      list = [k]
    cellsOf[k] = key
    for (let i = 0; i < list.length; i++) {
      let q = list[i]
      p.cells.push(q)
      p.votes[hints[q] || crop[q]]++
      if (id) continue
      for (let a of [q - nx, q + nx, q % nx ? q - 1 : -1, q % nx === nx - 1 ? -1 : q + 1]) {
        if (
          cover[a] === 4 &&
          !labels[a] &&
          !cellsOf[a] &&
          !atlas.osm.blocked(q, a) &&
          (hints[a] || crop[a]) === (hints[q] || crop[q])
        ) {
          cellsOf[a] = key
          list.push(a)
        }
      }
    }
  }
  if (!plots.size && !fields.length) return
  const detail = createCanvas(),
    scale = 4
  detail.width = nx * scale
  detail.height = nz * scale
  const paint = detail.getContext('2d')
  function encode(kind, theta, tint) {
    return [kind * 20, Math.round(((theta / Math.PI + 1) % 1) * 255), tint]
  }

  // One orientation vote per field. Doubling angles treats 0 and 180 as identical.
  const sectors = new Map(),
    sector = 1.65
  function vote(x, z, theta, weight) {
    let i = Math.floor(x / sector),
      j = Math.floor(z / sector)
    for (let a = i - 1; a <= i + 1; a++)
      for (let b = j - 1; b <= j + 1; b++) {
        let key = a + 256 * b,
          v = sectors.get(key) || [0, 0, 0]
        let wt = weight / (1 + 2 * ((a - i) ** 2 + (b - j) ** 2))
        v[0] += wt * Math.cos(2 * theta)
        v[1] += wt * Math.sin(2 * theta)
        v[2] += wt
        sectors.set(key, v)
      }
  }
  function direction(x, z) {
    let v = sectors.get(Math.floor(x / sector) + 256 * Math.floor(z / sector))
    let angle = v && Math.hypot(v[0], v[1]) > 0.18 * v[2] ? Math.atan2(v[1], v[0]) * 0.5 : 0
    return (Math.round((angle * 12) / Math.PI) * Math.PI) / 12
  }
  for (let p of plots.values()) {
    let x = 0,
      z = 0,
      xx = 0,
      zz = 0,
      xz = 0,
      n = p.cells.length
    for (let k of p.cells) {
      let a = (((k % nx) + 0.5) / nx - 0.5) * w,
        b = ((Math.floor(k / nx) + 0.5) / nz - 0.5) * d
      x += a
      z += b
      xx += a * a
      zz += b * b
      xz += a * b
    }
    p.x = x / n
    p.z = z / n
    let h = xx - zz - (x * x - z * z) / n,
      g = 2 * (xz - (x * z) / n)
    let elongation = Math.hypot(g, h) / Math.max(0.00001, xx + zz - (x * x + z * z) / n)
    if (n > 1 || p.feature)
      vote(p.x, p.z, p.feature?.angle ?? Math.atan2(g, h) * 0.5, Math.min(50, n) * (0.15 + elongation))
  }
  for (let f of fields) f.angle = direction(f.rings[0][0], f.rings[0][1])
  const route = []
  for (let line of network?.paths || [])
    if (!network.decks.includes(line)) for (let i = 0; i < line.length; i += 3) route.push(line[i])
  let farms = [],
    drive = []
  const mapped = hd.userData.ruralSites || []
  const nearby = (x, z, r) => mapped.some(p => Math.hypot(p.x - x, p.z - z) < r)
  out.push(...mapped)
  for (let p of plots.values()) {
    let { cells, feature } = p,
      seed = cells[0],
      random = n => propNoise(seed % nx, Math.floor(seed / nx), n + 232),
      r = random(1)
    let kind = r < 0.24 ? 1 : r < 0.45 ? 2 : r < 0.59 ? 3 : r < 0.72 ? 4 : r < 0.85 ? 5 : r < 0.94 ? 6 : 7
    for (let t = 1; t <= 10; t++) if (p.votes[t] > cells.length * 0.35) kind = t
    kind = feature?.kind || kind
    let n = cells.length,
      theta = direction(p.x, p.z)
    let angle = -theta,
      c = Math.cos(theta),
      s = Math.sin(theta),
      a0 = Infinity,
      b0 = Infinity,
      a1 = -Infinity,
      b1 = -Infinity
    let edge = random(7),
      flip = true
    let col = encode(kind, theta, Math.round(95 + 100 * random(2)))
    if (feature) feature.color = col
    for (let k of cells) {
      let x = (((k % nx) + 0.5) / nx - 0.5) * w,
        z = ((Math.floor(k / nx) + 0.5) / nz - 0.5) * d
      let a = x * c + z * s,
        b = z * c - x * s
      a0 = Math.min(a0, a)
      a1 = Math.max(a1, a)
      b0 = Math.min(b0, b)
      b1 = Math.max(b1, b)
      let border = cellsOf[k + 1] !== p.key || cellsOf[k + nx] !== p.key
      soil.set(col, k * 4)
      soil[k * 4 + 3] = border ? 170 : 255
    }
    let A = a1 - a0 + w / nx,
      B = b1 - b0 + d / nz,
      u = (a0 - (w / nx) * 0.5) / A,
      v = (b0 - (d / nz) * 0.5) / B

    if (kind === 10 && A > 0.16 && A < 0.44 && random(94) < 0.32) {
      let q = cells[Math.floor(n / 2)],
        x = (((q % nx) + 0.5) / nx - 0.5) * w,
        z = ((Math.floor(q / nx) + 0.5) / nz - 0.5) * d
      for (let j = -1; j < 2; j++) {
        let pt = { x: x + c * j * 0.072, z: z + s * j * 0.072 }
        if (inside(pt.x, pt.z) && cellsOf[cell(pt.x, pt.z)] === p.key && clear(pt))
          out.push({
            ...pt,
            name: 'foin',
            size: 0.78,
            yaw: angle + Math.PI / 2,
            y: hd.userData.sample(pt.x, pt.z),
          })
      }
    }
    if (cells.length < 5 || Math.min(A, B) < 0.095) continue

    function point(a, b) {
      let x = (u + a) * A,
        z = (v + b) * B
      return { x: x * c - z * s, z: x * s + z * c }
    }
    function ok(q) {
      let { x, z } = q,
        k = cell(x, z)
      return (
        !nearby(x, z, 0.15) &&
        inside(x, z) &&
        cellsOf[k] === p.key &&
        clear(q) &&
        Number.isFinite(hd.userData.sample(x, z))
      )
    }
    let plantBudget = Math.floor(
      ((PIMENT_PROPS.vegetationDensity * PIMENT_PROPS.density * cells.length * w * d) / (nx * nz)) *
        (kind === 6 ? 44 : kind === 7 ? 52 : kind === 4 ? 17 : 10),
    )
    function add(name, a, b, size = 1, yaw = angle) {
      let q = point(a, b)
      if (!ok(q)) return
      if (
        (name === 'pommier' || name === 'vigne' || name === 'herbes' || name === 'fleurs') &&
        plantBudget-- <= 0
      )
        return
      out.push({ ...q, y: hd.userData.sample(q.x, q.z), name, size, yaw })
    }
    // Farmsteads only on sufficiently wide, level patches.
    let yard = false

    if (
      (kind === 8 || random(10) < 0.095 * PIMENT_PROPS.density) &&
      cells.length > 8 &&
      farms.length < Math.round(18 * PIMENT_PROPS.density)
    ) {
      let can = q => inside(q.x, q.z) && cover[cell(q.x, q.z)] === 4 && clear(q)
      let accessory =
        kind === 6 ? 'pommier' : kind === 7 ? 'vigne' : [4, 5, 10].includes(kind) ? 'foin' : null
      if (!accessory && (feature?.kind || hints[seed] || crop[seed]) && [1, 2, 3].includes(kind))
        accessory = 'silo'
      let candidates = [
        [-0.087, -0.037, 'grange', 1.1],
        [0.024, -0.055, accessory, 1],
        [0.094, 0.039, 'fermette', 1.06],
        [-0.036, 0.081, 'tracteur', 1.12],
      ]
      for (let k of cells.filter((_, i) => i % 6 === 0)) {
        let x = (((k % nx) + 0.5) / nx - 0.5) * w,
          z = ((Math.floor(k / nx) + 0.5) / nz - 0.5) * d,
          y = hd.userData.sample(x, z)
        if (nearby(x, z, 0.35) || farms.some(q => Math.hypot(q.x - x, q.z - z) < 1.6)) continue
        let pieces = candidates
          .filter(q => q[2])
          .map(([a, b, name, size]) => ({
            x: x + c * a - s * b,
            z: z + s * a + c * b,
            name,
            size,
            yaw: angle,
          }))
        if (
          !pieces.every(
            q =>
              can(q) &&
              Math.abs(hd.userData.sample(q.x, q.z) - y) < 0.049 &&
              [-0.05, 0.05].every(dx => [-0.05, 0.05].every(dz => can({ x: q.x + dx, z: q.z + dz }))),
          )
        )
          continue
        if (!pieces.every(p => faceStreet(p, 0.042))) continue
        for (let q of pieces) out.push({ ...q, y: hd.userData.sample(q.x, q.z) })
        farms.push({ x, z, kind, accessory, angle })
        yard = true

        let dist = 2.6,
          end
        for (let q of route) {
          let l = Math.hypot(q.x - x, q.z - z)
          if (l < dist) {
            dist = l
            end = q
          }
        }
        if (end) {
          let path = []
          for (let t = 0; t < 1; t += 0.012 / dist) {
            let X = x + t * (end.x - x),
              Z = z + t * (end.z - z)
            if (hd.userData.wetAt(X, Z) || cover[cell(X, Z)] === 2) {
              path = []
              break
            }
            path.push([X, Z])
          }
          for (let [X, Z] of path)
            for (let dx of [-0.012, 0, 0.012])
              for (let dz of [-0.012, 0, 0.012]) {
                let k = cell(X + dx, Z + dz)
                if (k >= 0 && k < nx * nz) drive.push([X + dx, Z + dz])
              }
        }
        break
      }
    }
    if (!yard && A > 0.27) {
      if (kind === 6 || kind === 7) {
        let step =
            (kind === 6 ? 0.152 : 0.14) / Math.sqrt(PIMENT_PROPS.density * PIMENT_PROPS.vegetationDensity),
          na = Math.ceil(A / step),
          nb = Math.ceil(B / step)
        for (let i = 1; i < na; i++)
          for (let j = 1; j < nb; j++) add(kind === 6 ? 'pommier' : 'vigne', i / na, j / nb, 0.85)
      } else if (kind === 5 && B > 0.26 && A > 0.48) {
        let animal = random(31) < 0.5 ? 'vache' : random(31) < 0.83 ? 'mouton' : 'cheval'
        let herd = Math.floor(6 * PIMENT_PROPS.density + random(62)),
          across = Math.max(3, Math.ceil(herd / 2))
        for (let i = 0; i < herd; i++)
          add(
            animal,
            0.2 + ((i % across) * 0.75) / across + random(43 + i) * 0.08,
            0.27 + Math.floor(i / across) * 0.32 + random(49 + i) * 0.13,
            1.06,
            random(57 + i) * 6.28,
          )
      } else if (kind === 10 && A >= 0.44) {
        let bales = Math.floor(4 * PIMENT_PROPS.density + random(63))
        for (let i = 1; i <= bales; i++)
          add('foin', i / (bales + 1), 0.38, 1, angle + (flip ? Math.PI / 2 : 0))
      } else if (kind === 4) {
        let attempts = plantBudget
        for (let i = 0; i < attempts; i++) add(i % 2 ? 'fleurs' : 'herbes', random(75 + i), random(85 + i))
      } else if (kind === 2 && random(4) < 0.25 * PIMENT_PROPS.density) add('epouvantail', 0.44, 0.49, 1.2)
    }
    if (cells.length > 20 && A > 0.52) {
      let name = kind === 5 ? 'cloture' : edge < 0.22 ? 'peuplier' : edge < 0.56 ? 'haie' : ''
      if (name) {
        let count = Math.floor(
          (PIMENT_PROPS.density * (name === 'cloture' ? 1 : PIMENT_PROPS.vegetationDensity) * A) /
            (name === 'peuplier' ? 0.19 : name === 'cloture' ? 0.106 : 0.13),
        )
        for (let i = 0; i < count; i++) add(name, (i + 0.5) / count, 0.045, 1)
      }
    }
  }
  miniBatch(scene, out, 0.042 * modelAssetScale)
  // Compose actual colours before filtering so a boundary cannot invent a third crop.
  const palette = [
    '#b8c886',
    '#dfc47e',
    '#9eba72',
    '#be9f79',
    '#bccd80',
    '#98be79',
    '#a5bf72',
    '#95b372',
    '#caba94',
    '#a5c479',
    '#cbcf85',
    '#b6c881',
  ]
  function tint(id, v) {
    const rgb = parseInt((palette[id] || palette[0]).slice(1), 16),
      gain = 0.96 + (0.08 * v) / 200
    return [16, 8, 0].map(n => Math.round(((rgb >> n) & 255) * gain))
  }
  const low = createCanvas()
  low.width = nx
  low.height = nz
  const cache = new Map()
  for (let i = 0; i < soil.length; i += 4) {
    if (!soil[i + 3]) continue
    let key = soil[i] * 256 + soil[i + 2]
    if (!cache.has(key)) cache.set(key, tint(soil[i] / 20, soil[i + 2]))
    soil.set(cache.get(key), i)
    soil[i + 3] = 255
  }
  low.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(soil.buffer), nx, nz), 0, 0)
  paint.imageSmoothingEnabled = true
  paint.drawImage(low, 0, 0, detail.width, detail.height)
  paint.scale(scale, scale)
  paint.lineWidth = 0.18
  paint.lineJoin = 'round'
  const patterns = new Map()
  for (let f of fields) {
    let [id, angle, v] = f.color || encode(f.kind || 4, f.angle, 155)
    id /= 20
    let key = [id, angle, Math.round(v / 25)].join('/')
    if (!patterns.has(key)) {
      let stripe = createCanvas()
      stripe.width = stripe.height = 10
      let brush = stripe.getContext('2d')
      brush.fillStyle = 'rgb(' + tint(id, v).join(',') + ')'
      brush.fillRect(0, 0, 10, 10)
      if ([1, 2, 3, 6, 7, 9].includes(id)) {
        brush.fillStyle = 'rgba(83,105,53,.105)'
        brush.fillRect(0, 0, 10, 4)
      }
      const pat = paint.createPattern(stripe, 'repeat')
      pat.setTransform(new DOMMatrix().rotate((angle * 180) / 255).scale(0.21))
      patterns.set(key, pat)
    }
    paint.fillStyle = patterns.get(key)
    paint.fill(f.path, 'evenodd')
    paint.strokeStyle = 'rgba(87,113,67,.28)'
    paint.stroke(f.path)
  }
  for (let p of farms) {
    paint.save()
    paint.translate((p.x / w + 0.5) * nx, (p.z / d + 0.5) * nz)
    paint.rotate(-p.angle)
    paint.fillStyle = '#adbf79'
    paint.fillRect(-3.25, -2.5, 6.5, 5)
    paint.fillStyle = '#d9c99e'
    paint.fillRect(-2.84, -1.85, 5.65, 3.7)
    paint.fillStyle = '#eee0bd'
    paint.fillRect(-0.45, -0.35, 2.4, 0.67)
    paint.fillStyle = '#78985e'
    paint.fillRect(-3, -2.23, 5.9, 0.21)
    paint.restore()
  }
  const tex = new T.CanvasTexture(detail)
  tex.flipY = false
  tex.magFilter = T.LinearFilter
  tex.minFilter = T.LinearMipmapLinearFilter

  const roads = createCanvas()
  roads.width = roads.height = 1024
  let brush = roads.getContext('2d')
  for (let [x, z] of drive) brush.fillRect((x / w + 0.5) * 1024 - 1, (z / d + 0.5) * 1024 - 1, 2, 2)
  let track = new T.CanvasTexture(roads)
  track.flipY = false
  const mat = hd.material[0] || hd.material,
    compile = mat.onBeforeCompile
  mat.customProgramCacheKey = () => 'fields-pastel-v2'
  mat.onBeforeCompile = function (shader) {
    compile.call(this, shader)
    shader.uniforms.farmMap = { value: tex }
    shader.uniforms.farmRoad = { value: track }
    shader.uniforms.farmExtent = { value: new T.Vector2(w, d) }
    shader.fragmentShader =
      'uniform sampler2D farmMap,farmRoad; uniform vec2 farmExtent;\n' +
      replaceShader(
        shader.fragmentShader,
        'vec2 uvSoil=groundPos.xz;',
        `
 vec2 uvSoil=groundPos.xz;
 vec2 fUV=uvSoil/farmExtent+.5;
 vec4 plot=texture2D(farmMap,fUV,.46);
 vec4 fieldEdge=texture2D(farmMap,fUV+edgeShift*.58,1.65);
 float fieldMix=4.*fieldEdge.a*(1.-fieldEdge.a);
 plot=mix(plot,fieldEdge,.62*fieldMix);
 float track=texture2D(farmRoad,fUV).a;
 vec3 meadow=sRGBTransferEOTF(plot).rgb;
 diffuseColor.rgb=mix(diffuseColor.rgb,meadow,smoothstep(.025,.975,plot.a+edgeNoise*.11*fieldMix));
 diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.77,.69,.49),track*.8);
 `,
      )
  }
  mat.addEventListener('dispose', () => {
    tex.dispose()
    track.dispose()
  })
  hd.userData.osmEdges = atlas.osm.stats
  hd.userData.farmCount = farms.length
  hd.userData.farmProps = farms
}

// One classified image per relevant country, parallel to relief. No per-field requests.
async function fieldAtlas(cx, cy, s, w, d, local, signal, loops) {
  const logIncident = incidentReporter()
  const X = x => 360 * (cx + x / s - 0.5),
    Y = z => (180 / Math.PI) * Math.atan(Math.sinh(2 * Math.PI * (0.5 - cy - z / s)))
  const west = X(-w / 2),
    east = X(w / 2),
    south = Y(d / 2),
    north = Y(-d / 2),
    tiles = [],
    fields = []
  const nx = 2 * Math.round(w * 10),
    nz = 2 * Math.round(d * 10),
    mx = nx * 2,
    mz = nz * 2
  const crop = new Uint8Array(nx * nz),
    sources = []
  async function raster(us) {
    let root = us ? services.usda.url : services.aac.url
    let p = new URLSearchParams({
      bbox: [west, south, east, north].join(','),
      bboxSR: 4326,
      imageSR: 3857,
      size: [mx, mz].join(','),
      format: 'lerc',
      pixelType: 'U8',
      interpolation: 'RSP_NearestNeighbor',
      renderingRule: '{"rasterFunction":"None"}',
      f: 'image',
    })
    if (us) p.set('time', Date.UTC(2024, 0, 1))
    let res = await request(root + '/exportImage?' + p, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
      timeoutMs: network.cropMs,
    })
    if (!res.ok) throw Error('HTTP ' + res.status)
    let bytes = await res.arrayBuffer()
    await Lerc.load({ locateFile: () => lercURL })
    let grid = Lerc.decode(bytes)
    if (grid.width !== mx || grid.height !== mz) throw Error('Dimensions invalides')
    const map = new Uint8Array(256)
    for (let [kind, values] of Object.entries(
      us
        ? {
            1: [21, 22, 23, 24, 25, 26, 27, 28, 31, 32],
            2: [1, 12, 13],
            3: [61],
            5: [176],
            6: [66, 67, 68, 72, 75, 76, 77],
            7: [69],
            9: [5],
            10: [36, 37],
          }
        : {
            1: [130, 131, 132, 133, 134, 135, 136, 137, 138, 145, 146, 153],
            2: [147],
            3: [124],
            5: [122],
            6: [188],
            7: [190],
            9: [158],
          },
    ))
      for (let v of values) map[v] = +kind
    let found = 0
    for (let i = 0; i < crop.length; i++) {
      let k = 2 * ((i % nx) + Math.floor(i / nx) * mx)
      let a = map[grid.pixels[0][k]],
        b = map[grid.pixels[0][k + 1]],
        c = map[grid.pixels[0][k + mx]],
        d = map[grid.pixels[0][k + mx + 1]]
      let t = a && (a === b || a === c || a === d) ? a : b && (b === c || b === d) ? b : c === d ? c : 0
      if (t && (!us || !crop[i])) {
        found++
        crop[i] = t
      }
    }
    if (found) sources.push(us ? 'USDA CDL 2024' : 'AAC 2024')
  }
  let jobs = []
  if (!local && north > 41.5 && west < -52 && east > -141)
    jobs.push(raster(false).catch(error => logIncident('AAC', error)))
  if (
    !local &&
    south < 49.5 &&
    north > 24 &&
    west < -66.8 &&
    east > -125 &&
    !(west > -76 && east < -69 && south > 46.1)
  )
    jobs.push(raster(true).catch(error => logIncident('USDA', error)))
  if ((east - west) * (north - south) < 1.6 && typeof DecompressionStream !== 'undefined') {
    const available = new Set((await regionalManifest()).fieldKeys)
    const selected = loops && projectedTiles(loops, p => ({ x: X(p.x) * 10, z: Y(p.z) * 10 }))
    for (let x = Math.floor(west * 10) - 1; x <= Math.floor(east * 10) + 1; x++)
      for (let y = Math.floor(south * 10) - 1; y <= Math.floor(north * 10) + 1; y++) {
        let key = x + ',' + y
        if (available.has(key) && (!selected || selected.has(key))) tiles.push([x, y, key])
      }
  }
  // Download all tiles in parallel, then decode them in a fixed order (last key first, as before):
  // the order of `fields` drives the farm layout, so it must not depend on network timing.
  async function read() {
    const order = tiles.splice(0).reverse()
    const downloads = order.map(([, , key]) =>
      request(regionalFile('fields', key, '.bin'), { signal })
        .then(r => {
          if (!r.ok) throw Error('HTTP ' + r.status)
          return r.arrayBuffer()
        })
        .catch(error => {
          logIncident('Parcelles', error)
          return null
        }),
    )
    for (let k = 0; k < order.length; k++) {
      let [x, y] = order[k],
        bytes = await downloads[k]
      if (!bytes) continue
      let buf = await new Response(
        new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),
      ).arrayBuffer()
      let view = new DataView(buf),
        i = 0
      while (i < buf.byteLength) {
        let kind = view.getUint8(i++),
          n = view.getUint8(i++),
          rings = [],
          l = Infinity,
          t = Infinity,
          r = -Infinity,
          b = -Infinity
        for (let j = 0; j < n; j++) {
          let count = view.getUint16(i, true)
          i += 2
          let ring = []
          for (let q = 0; q < count; q++, i += 4) {
            let lon = x / 10 + view.getInt16(i, true) / 20000,
              lat = y / 10 + view.getInt16(i + 2, true) / 30000
            l = Math.min(l, lon)
            t = Math.min(t, lat)
            r = Math.max(r, lon)
            b = Math.max(b, lat)
            ring.push(lon, lat)
          }
          rings.push(ring)
        }
        if (l > east || r < west || b < south || t > north) continue
        for (let ring of rings)
          for (let j = 0; j < ring.length; j += 2) {
            ring[j] = (0.5 + ring[j] / 360 - cx) * s
            ring[j + 1] = (mercatorZ((ring[j + 1] * Math.PI) / 180) - cy) * s
          }
        fields.push({ kind, rings })
      }
    }
  }
  if (tiles.length) jobs.push(read())
  await Promise.allSettled(jobs)
  fields.sort((a, b) => a.rings[0][0] - b.rings[0][0])
  return { fields, crop, sources: sources.sort() }
}

// Principal axis of polygon area, independent of vertex spacing.
function plotAngle(ring) {
  let a = 0,
    x = 0,
    z = 0,
    xx = 0,
    zz = 0,
    xz = 0
  for (let j = 0, i = ring.length - 2; j < ring.length; i = j, j += 2) {
    let u = ring[i],
      v = ring[i + 1],
      p = ring[j],
      q = ring[j + 1],
      k = u * q - v * p
    a += k
    x += k * (u + p)
    z += k * (v + q)
    xx += k * (u * u + u * p + p * p)
    zz += k * (v * v + v * q + q * q)
    xz += k * (2 * u * v + u * q + p * v + 2 * p * q)
  }
  if (Math.abs(a) < 1e-10) return 0
  x /= 3 * a
  z /= 3 * a
  return 0.5 * Math.atan2(xz / (6 * a) - 2 * x * z, (xx - zz) / (6 * a) - x * x + z * z)
}
function parcelGrid(atlas, nx, nz, w, d) {
  const labels = new Int32Array(nx * nz),
    { fields } = atlas
  if (!fields.length) return labels
  let cv = createCanvas()
  cv.width = nx
  cv.height = nz
  let ctx = cv.getContext('2d')
  for (let i = 0; i < fields.length; i++) {
    let f = fields[i],
      p = new Path2D(),
      id = i + 1
    f.angle = plotAngle(f.rings[0])
    for (let r of f.rings) {
      for (let j = 0; j < r.length; j += 2)
        p[j ? 'lineTo' : 'moveTo']((r[j] / w + 0.5) * nx, (r[j + 1] / d + 0.5) * nz)
      p.closePath()
    }
    f.path = p
    ctx.fillStyle = 'rgb(' + (id & 255) + ',' + ((id >> 8) & 255) + ',' + (id >> 16) + ')'
    ctx.fill(p, 'evenodd')
  }
  let rgba = ctx.getImageData(0, 0, nx, nz).data
  for (let k = 0; k < labels.length; k++) {
    let id = rgba[4 * k] + 256 * rgba[4 * k + 1] + 65536 * rgba[4 * k + 2]
    if (!id || rgba[4 * k + 3] < 80 || !fields[id - 1]) continue
    let x = (k % nx) + 0.5,
      z = Math.floor(k / nx) + 0.5
    if (ctx.isPointInPath(fields[id - 1].path, x, z, 'evenodd')) labels[k] = id
  }
  return labels
}

// Rasterize intersections with links between neighbouring plot cells.
// Cutting links preserves narrow fields and does not duplicate rendered roads.
function osmFieldEdges(nx, nz) {
  const east = new Array(nx * nz),
    south = new Array(nx * nz),
    land = new Uint8Array(nx * nz)
  const stats = { routes: 0, eau: 0, haies: 0, parcelles: 0 }
  const crops = {
    meadow: 4,
    pasture: 5,
    orchard: 6,
    vineyard: 7,
    farmyard: 8,
    farmland: 11,
    farm: 11,
    agriculture: 11,
  }
  const paths = new Set([
    'motorway',
    'trunk',
    'primary',
    'secondary',
    'tertiary',
    'minor',
    'residential',
    'unclassified',
    'track',
    'service',
    'living_street',
  ])
  function tile(layers, x0, z0, dx, dz, urban) {
    for (let key of ['transportation', 'waterway', 'landuse', 'landcover', 'barrier', 'water']) {
      let layer = layers[key]
      if (!layer) continue
      for (let i = 0; i < layer.length; i++) {
        let f = layer.feature(i),
          a = f.properties,
          k = a.class,
          sub = a.subclass,
          t = crops[sub] || crops[k]
        if (a.brunnel === 'tunnel') continue
        if (a.brunnel === 'bridge') {
          if (urban && key === 'transportation' && f.type === 2 && paths.has(k))
            for (let line of f.loadGeometry())
              for (let j = 1; j < line.length; j++) {
                let a = line[j - 1],
                  b = line[j]
                urban.street(
                  x0 + (dx * a.x) / f.extent - 0.5,
                  z0 + (dz * a.y) / f.extent - 0.5,
                  x0 + (dx * b.x) / f.extent - 0.5,
                  z0 + (dz * b.y) / f.extent - 0.5,
                  k,
                )
              }
          continue
        }
        let urbanCode =
          f.type === 3 && urban
            ? key === 'landuse'
              ? { residential: 1, industrial: 2, commercial: 3, retail: 3, port: 2 }[k] || 0
              : key === 'water' && ['ocean', 'sea'].includes(k)
                ? 4
                : 0
            : 0
        let type = urbanCode
          ? 'urban'
          : f.type === 3 && t
            ? 'parcelles'
            : k === 'hedge' || sub === 'hedge'
              ? 'haies'
              : key === 'transportation' && f.type === 2 && (paths.has(k) || sub === 'track')
                ? 'routes'
                : key === 'waterway' &&
                    f.type === 2 &&
                    ['canal', 'stream', 'river', 'ditch', 'drain'].includes(k)
                  ? 'eau'
                  : null
        if (!type) continue
        let E = f.extent,
          parts = f.loadGeometry()
        if (
          type === 'routes' &&
          urban &&
          ['minor', 'residential', 'unclassified', 'living_street'].includes(k)
        )
          for (let line of parts)
            urban.lane(line.map(p => [x0 + (dx * p.x) / E - 0.5, z0 + (dz * p.y) / E - 0.5]))
        if (!urbanCode)
          for (let part of parts) {
            let a = part[0]
            for (let b of part.slice(1)) {
              if (
                (a.x < 0 && b.x < 0) ||
                (a.x > E && b.x > E) ||
                (a.y < 0 && b.y < 0) ||
                (a.y > E && b.y > E) ||
                (f.type === 3 &&
                  ((a.x === b.x && (a.x === 0 || a.x === E)) || (a.y === b.y && (a.y === 0 || a.y === E))))
              ) {
                a = b
                continue
              }
              let u = x0 + (dx * a.x) / E - 0.5,
                v = z0 + (dz * a.y) / E - 0.5,
                X = x0 + (dx * b.x) / E - 0.5,
                Z = z0 + (dz * b.y) / E - 0.5
              a = b
              if (type === 'routes' && urban && k !== 'track') urban.street(u, v, X, Z, k)
              for (let j = Math.max(0, Math.ceil(Math.min(v, Z))); j < Math.min(nz, Math.max(v, Z)); j++) {
                let col = Math.floor(u + ((j - v) * (X - u)) / (Z - v))
                if (col >= 0 && col < nx - 1) east[j * nx + col] = type
              }
              for (let i = Math.max(0, Math.ceil(Math.min(u, X))); i < Math.min(nx, Math.max(u, X)); i++) {
                let row = Math.floor(v + ((i - u) * (Z - v)) / (X - u))
                if (row >= 0 && row < nz - 1) south[row * nx + i] = type
              }
            }
          }
        if (urbanCode || type === 'parcelles') {
          let rows = new Map()
          for (let part of parts)
            for (let j = 1; j < part.length; j++) {
              let a = part[j - 1],
                b = part[j],
                v = z0 + (dz * a.y) / E - 0.5,
                Z = z0 + (dz * b.y) / E - 0.5
              for (let y = Math.max(0, Math.ceil(Math.min(v, Z))); y < Math.min(nz, Math.max(v, Z)); y++) {
                if (!rows.has(y)) rows.set(y, [])
                rows.get(y).push(x0 + (dx * (a.x + ((b.x - a.x) * (y - v)) / (Z - v))) / E - 0.5)
              }
            }
          for (let [j, pts] of rows) {
            pts.sort((a, b) => a - b)
            for (let r = 1; r < pts.length; r += 2)
              for (let i = Math.max(0, Math.ceil(pts[r - 1])); i < Math.min(nx, pts[r]); i++) {
                let id = j * nx + i
                if (urbanCode) {
                  if (urbanCode === 2 || urban.use[id] !== 2)
                    urban.use[id] = Math.max(urban.use[id], urbanCode)
                } else if (!land[id] || t < land[id]) land[id] = t
              }
          }
        }
      }
    }
  }
  function blocked(i, j) {
    let type = (Math.abs(i - j) === 1 ? east : south)[Math.min(i, j)]
    return !!type
  }
  function count(cover, labels) {
    for (let i = 0; i < cover.length; i++)
      if (cover[i] === 4 && !labels[i]) {
        if (east[i] && cover[i + 1] === 4 && !labels[i + 1]) stats[east[i]]++
        if (south[i] && cover[i + nx] === 4 && !labels[i + nx]) stats[south[i]]++
      }
    return Object.values(stats).reduce((a, b) => a + b, 0)
  }
  return { tile, blocked, land, stats, count }
}

// One district per 10x10 land cells; accumulate street headings modulo 90 degrees.

export { fieldAtlas, osmFieldEdges, parcelGrid, farmLandscape }
