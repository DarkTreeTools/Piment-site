// Construit le parcours, sa géométrie et son profil sans modifier la scène active.
import { world, vegetation as PIMENT_PROPS } from '../config.js'
import { T, V, modelAssetScale } from '../engine/math.js'
import { displayRoads, modelRoad } from './tracks.js'
import { incidents } from '../diagnostics.js'
export function buildRide(parsed, land) {
  const { total, lo, hi, valid, name } = parsed
  const groups = parsed.groups.map(group =>
    group.map(point => ({ ...point, ...land?.frame.projected.get(point) })),
  )
  const points = groups.flat()
  let { left, right, top, bottom } = land?.frame.bounds ?? {
    left: Infinity,
    right: -Infinity,
    top: Infinity,
    bottom: -Infinity,
  }
  if (!land)
    for (const p of points) {
      left = Math.min(left, p.x)
      right = Math.max(right, p.x)
      top = Math.min(top, p.z)
      bottom = Math.max(bottom, p.z)
    }
  let gain = 0
  let scale = land?.frame.mapScale ?? world.span / Math.max(right - left, bottom - top),
    vertical = valid ? Math.min(world.maxExaggeration * scale, world.maxHeight / Math.max(1, hi - lo)) : 0
  let routes = []
  let rideGroup = new T.Group(),
    profile = '',
    walls = [],
    summit = points[0]
  for (let g of groups) {
    let last
    for (let p of g) {
      if (valid && p.e > summit.e) summit = p
      p.v = new V(
        (p.x - (left + right) / 2) * scale,
        world.base + (valid ? (p.e - lo) * vertical : 0),
        (p.z - (top + bottom) / 2) * scale,
      )
      if (valid) p.v.meters = p.e
      if (land && !land.local) p.v.y = land.height(p.v.x, p.v.z) + world.clearance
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
  const modelTracks = land?.network?.roads.length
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
    rideGroup.add(new T.Mesh(wall, new T.MeshStandardMaterial({ color: 0x468961, side: T.DoubleSide })))
  function prop(shape, color, x, y, z) {
    let m = new T.Mesh(shape, new T.MeshStandardMaterial({ color, flatShading: true }))
    m.position.set(x, y, z)
    if (shape.type === 'BoxGeometry') m.userData.surface = true
    rideGroup.add(m)
  }
  let w = (right - left) * scale + 2.2,
    d = (bottom - top) * scale + 2.2
  if (land) {
    w = land.w
    d = land.d
    rideGroup.add(land.scene)
  } else {
    let seed = 34
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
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
  return {
    rideGroup,
    modelTracks,
    w,
    d,
    high: summit.display || summit.v,
    name,
    valid,
    hi,
    lo,
    total,
    gain,
    vertical,
    scale,
    profile,
    points,
    land,
    nearStart: (summit.display || summit.v).distanceTo(points[0].v) < 1.7,
    incidents: incidents(),
  }
}
