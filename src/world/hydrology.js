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

export { reachFlow, mainReaches }
