import { services } from './config.js'

const limit = 150_000_000
const day = 86400000
let opening
// Uniquement les tuiles publiques à grille fixe, sans requête liée au tracé.
export function tileLifetime(url) {
  if (typeof url !== 'string' || url.includes('?')) return 0
  if (url.startsWith(services.osm.url + 'planet/') && url.endsWith('.pbf')) return 7 * day
  if (url.startsWith(services.terrain.url) && url.endsWith('.png')) return 90 * day
  if (url.startsWith(services.cover.url + '/tile/')) return 30 * day
  return 0
}

function database() {
  if (!globalThis.indexedDB) return null
  return (opening ??= new Promise(resolve => {
    const job = indexedDB.open('piment-geography', 1)
    job.onupgradeneeded = () => {
      const db = job.result
      db.createObjectStore('tiles')
      const meta = db.createObjectStore('meta', { keyPath: 'url' })
      meta.createIndex('used', 'used')
      meta.createIndex('expires', 'expires')
      db.createObjectStore('usage')
    }
    job.onerror = job.onblocked = () => resolve(null)
    job.onsuccess = () => {
      const db = job.result
      db.onversionchange = () => {
        db.close()
        opening = null
      }
      resolve(db)
    }
  }))
}

export async function readTile(url) {
  try {
    const db = await database()
    if (!db) return null
    return await new Promise(resolve => {
      const tx = db.transaction(['meta', 'tiles'], 'readwrite')
      tx.onabort = () => resolve(null)
      const meta = tx.objectStore('meta')
      const lookup = meta.get(url)
      lookup.onsuccess = () => {
        const entry = lookup.result
        if (!entry || entry.expires <= Date.now()) return resolve(null)
        entry.used = Date.now()
        meta.put(entry)
        const data = tx.objectStore('tiles').get(url)
        data.onsuccess = () => resolve(data.result || null)
      }
    })
  } catch {
    return null
  }
}

// Une transaction commune à tous les onglets maintient le budget en octets.
// Supprimer les entrées périmées avant les moins récemment consultées.
export async function saveTile(url, bytes, type, expires) {
  try {
    const db = await database()
    if (!db) return
    const tx = db.transaction(['meta', 'tiles', 'usage'], 'readwrite')
    const meta = tx.objectStore('meta'),
      tiles = tx.objectStore('tiles'),
      usage = tx.objectStore('usage')
    const previous = meta.get(url),
      total = usage.get('bytes')
    total.onsuccess = () => {
      const used = Date.now(),
        size = bytes.byteLength
      let sum = (total.result || 0) - (previous.result?.size || 0) + size
      meta.put({ url, used, size, expires })
      tiles.put({ bytes, type }, url)
      function prune(expired) {
        const cursor = expired
          ? meta.index('expires').openCursor(IDBKeyRange.upperBound(used))
          : meta.index('used').openCursor()
        cursor.onsuccess = () => {
          const item = cursor.result
          if (item && (expired || sum > limit)) {
            sum -= item.value.size
            tiles.delete(item.primaryKey)
            item.delete()
            item.continue()
          } else if (expired && sum > limit) prune(false)
          else usage.put(sum, 'bytes')
        }
      }
      prune(true)
    }
  } catch {
    /* Le stockage local est facultatif. */
  }
}

export function expiry(headers, lifetime) {
  const policy = headers.get('cache-control') || ''
  if (/no-store|private|no-cache/i.test(policy) || headers.get('vary') === '*') return 0
  const maxAge = policy.match(/(?:^|,)\s*max-age\s*=\s*"?([0-9]+)/i)
  const now = Date.now()
  if (maxAge) return now + Math.min(lifetime, (Number(maxAge[1]) - Number(headers.get('age') || 0)) * 1000)
  const expires = headers.get('expires')
  return expires ? Math.min(Date.parse(expires), now + lifetime) : now + lifetime
}
