import { readTile, saveTile, tileLifetime, expiry } from './tile-cache.js'
import { network } from './config.js'
import { incidentReporter } from './diagnostics.js'

// Cache borné aux réponses GET de petite taille. Aucun corps POST de parcours.
const cache = new Map()
export const clearCache = () => cache.clear()

export async function request(
  url,
  { timeoutMs = network.mapMs, cacheTile = false, source, ...options } = {},
) {
  const report = incidentReporter()
  const canCache = cacheTile && (!options.method || options.method === 'GET') && !options.headers
  if (canCache && cache.has(url)) {
    const entry = cache.get(url)
    if (entry.expires > Date.now()) return new Response(entry.bytes, { headers: entry.headers })
    cache.delete(url)
  }
  const lifetime = canCache ? tileLifetime(url) : 0
  if (lifetime) {
    const stored = await readTile(url)
    options.signal?.throwIfAborted()
    if (stored) return new Response(stored.bytes, { headers: { 'content-type': stored.type } })
  }
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const signal = AbortSignal.timeout(timeoutMs)
      const res = await fetch(url, {
        ...options,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: options.signal ? AbortSignal.any([options.signal, signal]) : signal,
      })
      if (res.ok) {
        const expires = expiry(res.headers, lifetime || 60000)
        if (lifetime && res.status === 200 && expires > Date.now() && !res.redirected) {
          const type = res.headers.get('content-type') || 'application/octet-stream'
          const bytes = await res.arrayBuffer()
          if (bytes.byteLength && bytes.byteLength <= 4000000 && !/text\/html/i.test(type))
            void saveTile(url, bytes, type, expires)
          return new Response(bytes, { headers: res.headers })
        }
        const size = Number(res.headers.get('content-length'))
        if (canCache && size > 0 && size <= 512 * 1024 && res.status === 200 && expires > Date.now()) {
          const bytes = await res.arrayBuffer()
          if (bytes.byteLength <= 512 * 1024) {
            if (cache.size >= 48) cache.delete(cache.keys().next().value)
            cache.set(url, { bytes, headers: res.headers, expires: Math.min(expires, Date.now() + 60000) })
          }
          return new Response(bytes, { headers: res.headers })
        }
        return res
      }
      const delay = res.headers.get('retry-after')
      if (
        attempt ||
        (res.status !== 429 && res.status < 500) ||
        (delay && !(Number(delay) * 1000 <= network.retryMs))
      )
        throw Error('HTTP ' + res.status)
      await res.body?.cancel()
      await new Promise(resolve => setTimeout(resolve, network.retryMs))
    }
  } catch (error) {
    if (source) report(source, error)
    throw error
  }
}
// Partage limité au même import. Chaque lecteur reçoit son propre corps de réponse.
const pendingByImport = new WeakMap()
export async function requestData(url, signal) {
  if (!signal) return request(url, { cacheTile: true })
  signal.throwIfAborted()
  let pending = pendingByImport.get(signal)
  if (!pending) {
    pending = new Map()
    pendingByImport.set(signal, pending)
  }
  const existing = pending.get(url)
  if (existing) return existing.then(response => response.clone())
  const job = request(url, { cacheTile: true, signal }).finally(() => pending.delete(url))
  pending.set(url, job)
  return job
}
