// Même filtre séparable sur le fil principal et dans le worker.
// Traiter les bords séparément évite les modulos au cœur de chaque passe.
export function smoothGrid(input, passes, cols) {
  const a = input.slice(),
    N = a.length,
    b = new Float32Array(N)
  for (let pass = 0; pass < passes; pass++) {
    for (let first = 0; first < N; first += cols) {
      const last = first + cols - 1
      b[first] = (2 * a[first] + a[first] + a[first + 1]) * 0.25
      for (let k = first + 1; k < last; k++) b[k] = (2 * a[k] + a[k - 1] + a[k + 1]) * 0.25
      b[last] = (2 * a[last] + a[last - 1] + a[last]) * 0.25
    }
    for (let k = 0; k < N; k++)
      a[k] = (2 * b[k] + b[k < cols ? k : k - cols] + b[k >= N - cols ? k : k + cols]) * 0.25
  }
  return a
}

// Preserve narrow mapped channels at their centre, without expanding every
// wet sample into a 3x3 square.
export function channelFloor(mapped, k, cols) {
  const c = mapped[k]
  if (c < 0.025) return 0
  const flank = Math.max(mapped[k - 1], mapped[k + 1], mapped[k - cols], mapped[k + cols])
  const ridge = Math.min(1, c / Math.max(0.09, flank))
  return 0.85 * ridge
}

// A diagonal pair alone is disconnected on one of the mesh diagonals.
// Raise the two intervening corners only if the channel turns across them.
// A lone neighbour stays below the waterline and rounds the dry bank.
export function channelSupport(channel, k, cols) {
  const across = Math.max(channel[k - 1], channel[k + 1])
  const along = Math.max(channel[k - cols], channel[k + cols])
  return Math.max(channel[k], 0.32 * Math.max(across, along), 0.63 * Math.min(across, along))
}

// The bridge, terrain and shore mesh all use the same 0.345 contour.
// For reliable polygons move that contour toward half pixel coverage.
export function bankCoverage(coverage, confidence, breadth) {
  const wide = Math.min(1, Math.max(0, (breadth - 0.12) * 4))
  return coverage - 0.14 * confidence * wide
}

// Les cinq positions d'échantillonnage ne dépendent que de leur axe.
function offsets(length, res) {
  const out = new Int32Array(length * 5)
  for (let i = 0; i < length; i++)
    for (let a = -2; a <= 2; a++)
      out[i * 5 + a + 2] = Math.min(res - 1, Math.max(0, Math.floor(((i + a * 0.2) * res) / (length - 1))))
  return out
}

function calculate({ cols, rows, res, mappedTiles, x0, y0, unit, mapWidth, mapDepth, metres, rgba }) {
  const N = cols * rows,
    mapped = new Float32Array(N)
  const xs = offsets(cols, res),
    ys = offsets(rows, res)
  const tileX = Array.from({ length: cols }, (_, i) => Math.floor(x0 + ((i / (cols - 1)) * mapWidth) / unit))
  for (let j = 0; j < rows; j++) {
    const tileY = Math.floor(y0 + ((j / (rows - 1)) * mapDepth) / unit)
    let previous = -1,
      covered = false
    for (let i = 0; i < cols; i++) {
      if (i === 0 || previous !== tileX[i]) {
        previous = tileX[i]
        covered = mappedTiles.has(previous + ',' + tileY)
      }
      if (!covered) continue
      let sum = 0
      for (let b = 0; b < 5; b++) {
        const base = ys[j * 5 + b] * res
        for (let a = 0; a < 5; a++) sum += rgba[4 * (base + xs[i * 5 + a]) + 3]
      }
      mapped[j * cols + i] = sum / 6375
    }
  }
  const nearby = smoothGrid(mapped, 12, cols)
  const steps = new Int16Array(N).fill(-1),
    queue = new Int32Array(N)
  let head = 0,
    tail = 0,
    range = Math.min(48, Math.max(6, Math.ceil((310 * metres * (cols - 1)) / mapWidth)))
  for (let k = 0; k < N; k++)
    if (mapped[k] > 0.06) {
      steps[k] = 0
      queue[tail++] = k
    }
  while (head < tail) {
    let k = queue[head++],
      x = k % cols
    if (steps[k] >= range) continue
    for (let q of [k - cols, k + cols, x ? k - 1 : -1, x < cols - 1 ? k + 1 : -1]) {
      if (steps[q] === -1) {
        steps[q] = steps[k] + 1
        queue[tail++] = q
      }
    }
  }

  return { mapped, nearby, steps, range }
}

// Le module se lance lui-même pour utiliser la même URL versionnée que la page.
if (typeof document === 'undefined' && typeof self !== 'undefined') {
  self.onmessage = ({ data }) => {
    const result = calculate(data)
    self.postMessage(result, [result.mapped.buffer, result.nearby.buffer, result.steps.buffer])
  }
}

export function prepareShoreGrid(parameters, context, signal) {
  const pixels = () => context.getImageData(0, 0, parameters.res, parameters.res).data
  return new Promise(resolve => {
    let worker, timer
    function finish(result) {
      clearTimeout(timer)
      worker?.terminate()
      signal.removeEventListener('abort', cancel)
      resolve(result)
    }
    function cancel() {
      finish(null)
    }
    if (signal.aborted) return cancel()
    try {
      worker = new Worker(import.meta.url, { type: 'module', name: 'Piment - rives' })
      signal.addEventListener('abort', cancel, { once: true })
      worker.onmessage = event => finish(event.data)
      worker.onerror = event => {
        event.preventDefault()
        cancel()
      }
      worker.onmessageerror = cancel
      timer = setTimeout(cancel, 15000)
      const rgba = pixels()
      worker.postMessage({ ...parameters, rgba }, [rgba.buffer])
    } catch {
      cancel()
    }
  }).then(result => {
    if (result || signal.aborted) return result
    // Le canvas reste disponible si le navigateur refuse le worker.
    return { ...calculate({ ...parameters, rgba: pixels() }), fallback: true }
  })
}
