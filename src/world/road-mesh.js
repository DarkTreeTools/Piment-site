import { T } from '../engine/math.js'
import { bridgeFrames } from './bridges.js'
import { featureStep } from './feature-density.js'
// Découpe du terrain et des tabliers dans des tampons indépendants.
export function buildRoadMesh({
  network,
  mapWidth,
  mapDepth,
  columns,
  grid,
  heightScale,
  waterCoverage,
  halfWidth,
  edge,
  cellWidth,
  cellDepth,
  cellDiagonal,
  margin,
  radius,
  cells,
  bridges,
  elevation,
  refinement,
  query,
  conform,
  pinned,
}) {
  const graded = grid
  const wet = new Map()

  // Use the ungraded DEM to expose a retaining face only on steep fill slopes.
  const dxGrid = cellWidth,
    dzGrid = cellDepth,
    unit = network.unit,
    retaining = (network.retaining = { segments: 0, maxMetres: 0 })
  function wallDrop(x, z, q) {
    const seg = q?.nearest
    if (
      !seg ||
      !network.metresAt ||
      q.end < 0 ||
      (seg.start && q.alongRoad < 65 * unit) ||
      (seg.finish && seg.length - q.alongRoad < 65 * unit) ||
      seg.a.noWall ||
      seg.b.noWall
    )
      return 0
    const t = q.progress,
      dx = x - seg.a.x - t * seg.vx,
      dz = z - seg.a.z - t * seg.vz
    const run = Math.hypot(dx, dz)
    if (run < unit) return 0
    const ground = elevation(x, z),
      rise = network.metresAt(q.y) - network.metresAt(ground)
    if (!(rise > 3) || rise < (0.27 * run) / unit) return 0
    const k = Math.round((x + mapWidth / 2) / dxGrid) + Math.round((z + mapDepth / 2) / dzGrid) * columns
    if (waterCoverage?.[k] > 0.12) return 0
    const gate = Math.min(1, (rise - 3) / 4, ((rise * unit) / run - 0.27) / 0.18)
    return (q.y - ground) * Math.min(0.9, 18 / rise) * gate * gate * (3 - 2 * gate)
  }
  function outerGrade(h, q, r, x, z) {
    const value = conform(h, q.y, r)
    return r > edge && r < radius ? value - wallDrop(x, z, q) * (1 - (r - edge) / margin) : value
  }
  const groups = [[], [], [], [], [], []],
    cache = new Map(),
    ids = new Map()
  function cut(k, color, extra, deck = false, shore = null) {
    if (cache.size > 65000) {
      cache.clear()
      ids.clear()
    }
    function layer(level) {
      function point(u, v) {
        let key = (u + v * columns * 64) * 2 + level
        if (cache.has(key)) return cache.get(key)
        let x = u * cellWidth - mapWidth / 2,
          z = v * cellDepth - mapDepth / 2,
          q = query(x, z, level)
        let a = Math.floor(u),
          b = Math.floor(v),
          i = a + b * columns,
          f = u - a,
          g = v - b
        let h =
          f + g <= 1
            ? graded[i] * (1 - f - g) + graded[i + 1] * f + graded[i + columns] * g
            : graded[i + columns + 1] * (f + g - 1) + graded[i + columns] * (1 - f) + graded[i + 1] * (1 - g)
        if (!Number.isFinite(h)) h = graded[i]
        let natural = h
        if (!level && q.end >= 0) h = outerGrade(h, q, q.r, x, z)
        let p = { u, v, x, z, info: q, natural, r: q.r, end: q.end, y: level ? q.y : h, key }
        cache.set(key, p)
        return p
      }
      function id(p) {
        if (p.lastColor === color && p.lastIndex !== undefined) return p.lastIndex
        const key = p.key + '|' + color

        if (!ids.has(key)) {
          let index = extra(p.x, p.y, p.z, color)
          ids.set(key, index)
        }

        p.lastColor = color
        return (p.lastIndex = ids.get(key))
      }
      function emit(poly, m) {
        if (shore && m === 0 && poly.length >= 3) {
          shore(poly, color)
          return
        }
        if (!color && !m) {
          if (!wet.has(k)) wet.set(k, [])
          wet.get(k).push(poly)
          return
        }
        if (poly.length < 3) return
        function fan(vertices) {
          for (let j = 2; j < vertices.length; j++) {
            let a = id(vertices[0]),
              b = id(vertices[j - 1]),
              c = id(vertices[j])
            if (a !== b && b !== c && a !== c) groups[m].push(a, b, c)
          }
        }
        fan(poly)
      }
      function split(poly, r, m) {
        let inside = [],
          outside = [],
          cuts = []
        let a = poly.at(-1)
        for (let b of poly) {
          if (a.r <= r !== b.r <= r) {
            let t = (r - a.r) / (b.r - a.r),
              x = a.x + t * (b.x - a.x),
              z = a.z + t * (b.z - a.z)
            let p =
              t === 0
                ? a
                : t === 1
                  ? b
                  : {
                      x,
                      z,
                      y: a.y + t * (b.y - a.y),
                      r,
                      key: level + ':' + x.toFixed(10) + ':' + z.toFixed(10),
                    }
            if (!level && t > 0 && t < 1) {
              p.natural = a.natural + t * (b.natural - a.natural)
              p.info = query(x, z, 0)
              p.y = outerGrade(p.natural, p.info, r, x, z)
            }
            inside.push(p)
            outside.push(p)
            cuts.push(p)
          }
          ;(b.r <= r ? inside : outside).push(b)
          a = b
        }
        if (!level && m === 1 && cuts.length === 2) {
          const foot = cuts.map(a => {
            const drop = wallDrop(a.x, a.z, a.info)
            if (!(drop > unit * 0.1)) return a
            const b = { ...a, key: 'bank:' + a.key, y: a.y - drop }
            outside[outside.indexOf(a)] = b
            retaining.maxMetres = Math.max(retaining.maxMetres, network.metresAt(a.y) - network.metresAt(b.y))
            return b
          })
          const [a, b] = cuts,
            [c, d] = foot
          if ((a !== c || b !== d) && Math.hypot(a.x - b.x, a.z - b.z) > 1e-8) {
            // Separate vertices for the hard crest and a buried, darker toe.
            const top = p => extra(p.x, p.y, p.z, 0xb6ab96)
            const toe = p =>
              extra(p.x, p.y - (p === a || p === b ? 0 : 0.45 * unit * heightScale), p.z, 0x716d63)
            const i = top(a),
              j = top(b),
              k = toe(c),
              o = toe(d)
            if (a !== c) groups[5].push(i, j, k)
            if (b !== d) groups[5].push(k, j, o)
            retaining.segments++
          }
        }
        if (level && m === 1 && cuts.length === 2) {
          let [a, b] = cuts,
            c = extra(a.x, a.y - 0.025, a.z, color),
            d = extra(b.x, b.y - 0.025, b.z, color)
          groups[4].push(id(a), id(b), c, c, id(b), d)
        }
        emit(inside, m)
        return outside
      }
      function tri(a, b, c, len, depth) {
        let lo = Math.min(a.r, b.r, c.r),
          hi = Math.max(a.r, b.r, c.r)
        if (lo > radius + len * refinement * 0.72) {
          if (!level) emit([a, b, c], 0)
          return
        }
        // Bisect shared hypotenuses, including the neighbour on the other side.
        let nearJunction =
          Math.min(Math.abs(a.end), Math.abs(b.end), Math.abs(c.end)) < halfWidth * 1.1 ||
          (depth < 10 &&
            Math.min(a.r, c.r) <= edge + len * refinement &&
            (a.info?.nearest?.a.shared < 0 || c.info?.nearest?.a.shared < 0))
        const localScale = Math.min(1, a.info?.chosenWidth ?? 1, c.info?.chosenWidth ?? 1)
        if (
          depth < 10 &&
          len > featureStep(halfWidth*localScale,nearJunction) &&
          Math.min(a.r, c.r) <= radius + len * refinement
        ) {
          let m = point((a.u + c.u) / 2, (a.v + c.v) / 2)
          tri(b, m, a, len * Math.SQRT1_2, depth + 1)
          tri(c, m, b, len * Math.SQRT1_2, depth + 1)
          return
        }
        let poly = [a, b, c]
        if (poly.some(p => p.end < 0)) {
          let cropped = [],
            rest = [],
            prev = c
          for (let next of poly) {
            if (prev.end < 0 !== next.end < 0) {
              let t = prev.end / (prev.end - next.end),
                mix = k => prev[k] + t * (next[k] - prev[k])
              let x = mix('x'),
                z = mix('z')
              cropped.push({
                x,
                z,
                y: mix('y'),
                natural: mix('natural'),
                r: mix('r'),
                key: 'cap' + x.toFixed(10) + ':' + z.toFixed(10),
              })

              if (!level) {
                let seam = cropped.at(-1),
                  q = query(x, z, 0)
                seam.y = conform(seam.natural, q.y, seam.r)
              }
              rest.push(cropped.at(-1))
            }
            if (next.end >= 0) cropped.push(next)
            else rest.push(next)
            prev = next
          }
          if (!level) emit(rest, 0)
          poly = cropped
          if (poly.length < 3) return
        }
        if (hi <= halfWidth * 0.88) {
          emit(poly, 3)
          return
        }
        if (lo <= halfWidth * 0.88) poly = split(poly, halfWidth * 0.88, 3)
        if (poly.length && lo <= halfWidth) poly = split(poly, halfWidth, 2)
        if (poly.length && lo <= edge) poly = split(poly, edge, 1)
        if (!level && lo < radius && hi > edge) {
          for (let r of [edge + margin / 3, edge + (2 * margin) / 3, radius]) {
            if (poly.length && lo < r && hi > r) poly = split(poly, r, 0)
          }
        }
        if (!level) emit(poly, 0)
      }
      let u = k % columns,
        v = Math.floor(k / columns),
        a = point(u, v),
        b = point(u + 1, v),
        c = point(u, v + 1),
        e = point(u + 1, v + 1)
      tri(b, a, c, cellDiagonal, 0)
      tri(c, e, b, cellDiagonal, 0)
    }
    layer(deck ? 1 : 0)
  }
  return {
    pinned,
    cells,
    wet,
    cut,
    // Non-pavement faces only. Preserve the asphalt, walls and deck groups.
    appendGround(target) {
      for (const id of groups[0]) target.push(id)
      groups[0].length = 0
    },
    finish(indices, used, g) {
      let out = new Uint32Array(used + groups.reduce((s, a) => s + a.length, 0))
      out.set(indices.subarray(0, used))
      groups.forEach((a, m) => {
        out.set(a, used)
        if (a.length || !m) g.addGroup(m ? used : 0, a.length + (m ? 0 : used), m)
        used += a.length
      })

      return out
    },
    materials(mat) {
      let list = [
        mat,
        // Shoulder, edge paint, worn asphalt and exposed deck sides.
        ...[
          [0x887962, 0.89],
          [0xe6dec6, 0.66],
          [0x484e58, 0.81],
          [0x56585c, 0.84],
        ].map(([color, roughness]) => new T.MeshStandardMaterial({ color, roughness, side: T.DoubleSide })),
        new T.MeshStandardMaterial({
          vertexColors: true,
          color: 0xd5d5d5,
          roughness: 0.87,
          side: T.DoubleSide,
        }),
      ]

      list.dispose = () => list.forEach(m => m.dispose())
      return list
    },
    align(sample, scene) {
      if (network.decks.length) {
        // Independent vertex and index buffers. Never subdivide ground for a span.

        groups.forEach(a => (a.length = 0))
        cache.clear()
        ids.clear()
        let pos = [],
          g = new T.BufferGeometry()
        for (let k of bridges) cut(k, 1, (x, y, z) => pos.push(x, y, z) / 3 - 1, true)
        let indices = this.finish(new Uint32Array(), 0, g)
        g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
        g.setIndex(new T.BufferAttribute(indices, 1))
        let deck = new T.Mesh(g, this.materials(new T.MeshBasicMaterial()))
        deck.receiveShadow = true
        g.computeVertexNormals()
        deck.name = 'Tabliers indépendants'
        scene.add(deck)
        // The line between the two bearings follows the shore elevations.
        // Preserve the signed height above that line at the x4 display scale.
        const vertices = g.attributes.position,
          initial = vertices.array.slice()
        const offsets = new Float32Array(vertices.count),
          profiles = new Map()
        for (const path of network.decks) {
          const a = path[0].y,
            b = path.at(-1).y,
            len = path.at(-1).s
          const points = path.map(p => ({ p, y: p.y, crown: p.y - (a + ((b - a) * p.s) / len) }))
          profiles.set(path, points)
        }
        const baseY = initial.slice()
        for (let i = 0; i < vertices.count; i++) {
          const q = query(vertices.getX(i), vertices.getZ(i), 1)
          if (!q.nearest) continue
          const { a, b } = q.nearest
          const path = network.paths[q.nearest.branch - 1]
          const t = q.alongRoad / path.at(-1).s
          let crown = a.y + (b.y - a.y) * q.progress - (path[0].y + (path.at(-1).y - path[0].y) * t)
          let skin = initial[3 * i + 1] - q.y
          offsets[i] = Math.max(0, crown) + skin
          baseY[3 * i + 1] -= Math.min(0, crown)
        }
        let previous
        scene.userData.fitDeckProfile = (ratio, reference) => {
          const adjustment = reference / ratio - 1
          if (previous === adjustment) return
          previous = adjustment
          for (let i = 0; i < vertices.count; i++)
            vertices.setY(i, baseY[3 * i + 1] + offsets[i] * adjustment)
          vertices.needsUpdate = true
          g.computeVertexNormals()
          g.boundingBox = null
          g.boundingSphere = null
          for (const points of profiles.values())
            for (const { p, y, crown } of points)
              p.y =
                y -
                Math.min(0, crown) +
                Math.max(0, crown) * adjustment +
                Math.min(0.0003, 0.35 * network.unit)
        }

        bridgeFrames(network, sample, scene)
      }
      for (let arr of network.paths) for (let p of arr) p.y += Math.min(0.0003, 0.35 * network.unit)
    },
  }
}
