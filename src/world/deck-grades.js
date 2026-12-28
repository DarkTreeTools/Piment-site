// Ajuste les tabliers et leurs approches avant de modeler le terrain.
export function alignDecks({
  network,
  mapWidth,
  mapDepth,
  columns,
  rows,
  heightScale,
  waterCoverage,
  waterLevel,
  halfWidth,
  elevation,
  portalKey,
}) {
  // Account for vertical exaggeration and water height across the full deck.
  // A linear clearance envelope keeps the ramps and span continuous.
  for (let deck of network.decks) {
    let length = deck.at(-1).s,
      clearance =
        length < 80 * network.unit
          ? Math.min(length * 0.1, network.unit * 5)
          : Math.max(0.012, network.unit * 18)

    for (let i = 0; i < deck.length; i++) {
      let p = deck[i],
        a = deck[Math.max(0, i - 1)],
        b = deck[Math.min(i + 1, deck.length - 1)]
      let norm = Math.hypot(b.x - a.x, b.z - a.z) || 1
      let floor = -Infinity
      for (let t of [-1, 0, 1]) {
        let q = (t * deck.halfWidth * 1.125) / norm
        floor = Math.max(floor, elevation(p.x + q * (b.z - a.z), p.z - q * (b.x - a.x)))
      }
      p.y = Math.max(p.y, floor + clearance * (0.4 + 0.6 * Math.sin((Math.PI * p.s) / length)))
    }
    for (let step of [1, -1])
      for (let i = step > 0 ? 1 : deck.length - 2; i >= 0 && i < deck.length; i += step) {
        let p = deck[i],
          q = deck[i - step]
        p.y = Math.max(p.y, q.y - 0.22 * Math.abs(p.s - q.s))
      }
    // A short beam deck follows a single grade, not individual DEM samples.
    if (length < 200 * network.unit) {
      let start = deck[0].y,
        slope = Math.max(-0.08, Math.min(0.08, (deck.at(-1).y - start) / length))
      for (let p of deck) start = Math.max(start, p.y - slope * p.s)
      for (let p of deck) p.y = start + slope * p.s
    }
    // Large crossings use vertical metres, independent of the horizontal map scale.
    // Compute the target from the median water level along the main channel.
    const wet = deck.channel?.length || 0,
      span = length / network.unit,
      vertical = network.unit * heightScale
    if (wet >= 150 && span >= 200) {
      let mid = Math.max(0.32, Math.min(0.68, deck.channel.centre / span)),
        levels = []
      for (let p of deck) {
        if (Math.abs(p.s / length - mid) > (0.32 * wet) / span) continue
        let k =
          Math.round((p.x / mapWidth + 0.5) * (columns - 1)) +
          columns * Math.round((p.z / mapDepth + 0.5) * (rows - 1))
        if (waterCoverage[k] > 0.345 && Number.isFinite(waterLevel[k])) levels.push(waterLevel[k])
      }
      if (levels.length) {
        levels.sort((a, b) => a - b)
        let water = levels[levels.length >> 1],
          peak = deck.reduce((a, b) => (Math.abs(a.s / length - mid) < Math.abs(b.s / length - mid) ? a : b))
        let weight = Math.min(1, (wet - 150) / 400),
          desired = Math.min(
            44,
            9 + Math.sqrt(wet) * 1.04 + Math.min(9, (Math.abs(deck[0].y - deck.at(-1).y) / vertical) * 0.45),
          )
        let lift = Math.min(span * 0.016, Math.max(0, (water - peak.y) / vertical + desired)) * weight
        // Preserve high bank elevations and reserve enough road for the transition.

        function allowance(tip) {
          let metres = 0
          for (let a of network.paths)
            if (
              !network.decks.includes(a) &&
              [a[0], a.at(-1)].some(q => Math.hypot(q.x - tip.x, q.z - tip.z) < 1e-6)
            )
              metres = Math.max(metres, a.at(-1).s / network.unit)
          return Math.min(7, metres * 0.017, lift * 0.32)
        }
        let left = allowance(deck[0]),
          right = allowance(deck.at(-1))
        for (let p of deck) {
          let t = p.s / length,
            u = t < mid ? t / mid : (1 - t) / (1 - mid)
          let approach = left * (1 - t) + right * t
          let crown = approach + (lift - left * (1 - mid) - right * mid) * Math.sin(u * Math.PI * 0.5) ** 2
          p.y += vertical * crown
        }
      }
    }

    for (let end of [deck[0], deck.at(-1)])
      for (let arr of network.paths) {
        if (network.decks.includes(arr)) continue
        for (let tip of [arr[0], arr.at(-1)]) {
          if (Math.hypot(tip.x - end.x, tip.z - end.z) > 1e-6) continue
          let delta = end.y - tip.y
          for (let p of arr) {
            let t = Math.max(
              0,
              1 -
                Math.abs(p.s - tip.s) / Math.min(arr.at(-1).s, Math.max(halfWidth * 4, Math.abs(delta) * 4)),
            )
            p.y += delta * t * t * (3 - 2 * t)
          }
        }
      }
    for (let p of deck) if (network.metresAt) p.meters = network.metresAt(p.y)
  }

  // Weld split bridge segments at a common elevation before terrain grading.
  const joints = new Map()
  for (let d of network.paths)
    for (let tip of [d[0], d.at(-1)]) {
      let id = portalKey({ x: tip.x / network.unit, z: tip.z / network.unit })
      if (!joints.has(id)) joints.set(id, [])
      joints.get(id).push({ d, tip })
    }
  for (let links of joints.values()) {
    if (links.length < 2 || !links.some(l => network.decks.includes(l.d))) continue
    let height = Math.max(...links.map(l => l.tip.y))
    for (let { d, tip } of links) {
      let delta = height - tip.y
      if (delta <= 0) continue
      let run = Math.min(d.at(-1).s, Math.max(70 * network.unit, delta * 6))
      for (let p of d) {
        let t = Math.max(0, 1 - Math.abs(p.s - tip.s) / run)
        p.y += delta * t * t * (3 - 2 * t)
      }
    }
  }
  // Fair the approach in metres. Preserve both endpoints and use the
  // signed grade of the deck as the tangent at the joint.
  for (let links of joints.values()) {
    let deck = links.find(l => network.decks.includes(l.d))
    if (!deck) continue
    let edge = deck.tip,
      other = deck.d[0] === edge ? deck.d[1] : deck.d.at(-2)
    let slope = Math.max(
      -0.12,
      Math.min(0.12, (edge.y - other.y) / Math.max(1e-8, Math.abs(edge.s - other.s))),
    )
    for (let { d, tip } of links) {
      if (network.decks.includes(d)) continue
      let pts = tip === d[0] ? d : d.slice().reverse(),
        dist = p => Math.abs(p.s - tip.s)
      let stop = pts.findIndex(p => dist(p) >= Math.max(230 * network.unit, halfWidth * 7))
      if (stop < 0) stop = pts.length - 1
      if (stop < 2) continue
      let end = pts[stop],
        len = dist(end),
        dy = end.y - edge.y
      let tail = pts[Math.max(0, stop - 3)],
        exit = (end.y - tail.y) / (len - dist(tail) || 1)
      const clampSlope = v =>
        Math.sign(dy) * Math.max(0, Math.min(Math.sign(dy) * v * len, 1.6 * Math.abs(dy)))
      for (let j = 0; j < stop; j++) {
        let p = pts[j],
          t = dist(p) / len
        p.y =
          edge.y +
          dy * t * t * (3 - 2 * t) +
          t * (1 - t) * ((1 - t) * clampSlope(slope) - t * clampSlope(exit))
      }
    }
  }

  // Match the grade of both sides at a bearing. Preserve clearance by
  // raising the low side of a concave transition rather than cutting the deck.
  for (let links of joints.values()) {
    if (links.length !== 2 || !links.some(l => network.decks.includes(l.d))) continue
    const arms = links.map(({ d, tip }) => {
      let pts = tip === d[0] ? d : d.slice().reverse()
      let run = Math.min(64 * network.unit, d.at(-1).s * 0.46)
      let dist = p => Math.abs(p.s - tip.s)
      let stop = pts.findIndex(p => dist(p) >= run)
      return { pts, dist, stop, run: dist(pts[stop]) }
    })
    if (arms.some(a => a.stop < 2)) continue
    let [a, b] = arms,
      y = a.pts[0].y,
      ga = (a.pts[a.stop].y - y) / a.run,
      gb = (b.pts[b.stop].y - y) / b.run
    let common = (ga - gb) * 0.5
    for (let arm of arms) {
      let { pts, dist, stop, run } = arm,
        dy = pts[stop].y - y
      let slope = (pts[stop].y - pts[stop - 1].y) / (run - dist(pts[stop - 1]) || 1)
      for (let j = 1; j < stop; j++) {
        let p = pts[j],
          t = dist(p) / run
        p.y =
          y +
          dy * t * t * (3 - 2 * t) +
          run * t * (1 - t) * ((1 - t) * (arm === a ? common : -common) - t * slope)
      }
    }
  }
}
