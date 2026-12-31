// Artistic bottom visibility, not measured depth. Distances are in metres.
// Sample the static flow at generation time so bars stay fixed under the dye.
function smooth(x) {
  const t = Math.max(0, Math.min(1, x))
  return t * t * (3 - 2 * t)
}

export const shelfRange = 560

function grain(x, z) {
  let h = Math.imul(x, 374761393) + Math.imul(z, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function washAt(x, z) {
  const i = Math.floor(x),
    j = Math.floor(z)
  const a = smooth(x - i),
    b = smooth(z - j)
  return (
    (1 - b) * ((1 - a) * grain(i, j) + a * grain(i + 1, j)) +
    b * ((1 - a) * grain(i, j + 1) + a * grain(i + 1, j + 1))
  )
}

export function paintShoals(
  cols,
  rows,
  stepX,
  stepZ,
  offshore,
  slope,
  substrate,
  waterId,
  types,
  pixels,
  shelf = new Uint8Array(offshore.length),
  pigment,
) {
  if (pigment) pigment.fill(128)
  const grainSize = Math.max(62, 2.6 * Math.max(stepX, stepZ))
  const strideX = Math.max(1, Math.round(145 / stepX))
  const strideZ = Math.max(1, Math.round(145 / stepZ))
  for (let k = 0; k < offshore.length; k++) {
    const d = offshore[k]
    if (d > shelfRange) {
      shelf[k] = 0
      continue
    }
    if (!d && waterId[k] < 0) {
      shelf[k] = 0
      continue
    }
    const x = k % cols,
      z = Math.floor(k / cols)
    // Local clearance limits the shelf on both sides of narrow channels.
    let clearance = d
    if (x >= strideX) clearance = Math.max(clearance, offshore[k - strideX])
    if (x + strideX < cols) clearance = Math.max(clearance, offshore[k + strideX])
    if (z >= strideZ) clearance = Math.max(clearance, offshore[k - strideZ * cols])
    if (z + strideZ < rows) clearance = Math.max(clearance, offshore[k + strideZ * cols])
    const room = smooth((clearance - 35) / 145)
    const flat = 1 - slope[k] / 255
    const u = x * stepX,
      v = z * stepZ
    // Broad, warped washes at two scales. Never rotate world coordinates
    // by a changing direction field: that creates seams on tight bends.
    const curl = Math.sin(u * 0.0061 + v * 0.0097)
    const wash = smooth(
      0.5 +
        0.31 * Math.sin(u * 0.009 - v * 0.0047 + curl) +
        0.26 * Math.sin(v * 0.014 + u * 0.0053 - curl * 1.7),
    )
    // Discontinuous patches, including at the waterline. Broad gaps expose
    // the channel right up to the bank; smaller lobes can detach offshore.
    // Crossfade fixed scales. Scaling the coordinates themselves would
    // stretch the pattern across a change of channel width.
    const small = washAt(u / 95 + 0.3 * curl, v / 80 + 0.3 * wash)
    const large = washAt(u / 820 + 0.19 * curl, v / 610 + 0.22 * wash)
    const patch = small + room * (large - small)
    const detail = washAt((u + v) / 360 + 0.48 * wash, (v - u) / 510 + 0.31 * curl)
    // Bend the small flecks around the larger lobes. Band-limit the grain
    // to the mesh so distant terrain never turns into speckled triangles.
    const fine = washAt((u - 0.31 * v) / grainSize + 1.5 * detail, (v + 0.31 * u) / grainSize + 1.8 * patch)
    if (pigment) {
      const color = (0.26 + 0.19 * room) * patch + (0.27 + 0.11 * room) * detail + (0.47 - 0.3 * room) * fine
      pigment[k] = Math.round(255 * smooth(color))
    }
    const deposit = smooth((0.65 * patch + 0.35 * detail + 0.17 * (fine - 0.5) - 0.31) / 0.37)
    const width = 16 + flat * (22 + room * (115 + 320 * wash + 0.55 * substrate[k]))
    let visibility = (1 - smooth(d / width)) * (0.06 + 0.94 * deposit) * (0.62 + 0.38 * room)
    const lobe = smooth((0.48 * detail + 0.52 * patch + 0.13 * (fine - 0.5) - 0.48) / 0.32)
    visibility = Math.max(visibility, room * flat * lobe * (1 - smooth(d / 550)))
    const id = waterId[k]
    if (pixels && types[id] === 2 && room > 0 && flat > 0) {
      // Look back along the current for a spit or an island. Decay its
      // underwater extension gradually into the receiving channel.
      const dx = (pixels[4 * id] - 128) / 105
      const dz = (pixels[4 * id + 1] - 128) / 105
      for (let n = 1; n <= 3; n++) {
        const a = Math.round(x - (n * 122 * dx) / stepX)
        const b = Math.round(z - (n * 122 * dz) / stepZ)
        if (a < 0 || b < 0 || a >= cols || b >= rows) break
        const upstream = offshore[b * cols + a]
        const bar = (1 - smooth(upstream / 155)) * (1 - 0.19 * n) * flat * room
        visibility = Math.max(visibility, bar * (0.32 + 0.68 * deposit))
        if (!upstream) break
      }
    }
    shelf[k] = Math.round(255 * visibility * (1 - smooth((d - 390) / 170)))
  }
  // Feather nearest-bank changes and reuse the slope buffer for upload.
  for (let k = 0; k < shelf.length; k++) {
    if (
      !offshore[k] ||
      offshore[k] > shelfRange ||
      k < cols ||
      k >= shelf.length - cols ||
      k % cols === 0 ||
      k % cols === cols - 1
    )
      slope[k] = shelf[k]
    else slope[k] = (4 * shelf[k] + shelf[k - 1] + shelf[k + 1] + shelf[k - cols] + shelf[k + cols]) >> 3
  }
  return slope
}
