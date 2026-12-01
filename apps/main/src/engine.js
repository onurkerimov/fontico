// The page's connection to the engine. Fonts are fetched here (in parallel,
// kept in the Cache API between visits) and handed to a pool of workers that
// parse them, lay out text and build the glyph masters; the page itself never
// loads the font parser or the outline analysis.
import { createEnginePool, inlineWorker } from '@kerimov/font-morph/pool'

// One worker fewer than there are cores, so the page keeps one to itself.
export const workerCount = Math.max(1, Math.min(6, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1))

export const pool = createEnginePool({
  size: workerCount,
  createWorker: () => new Worker(new URL('./engine-worker.js', import.meta.url), { type: 'module' }),
  // No workers (an old browser, a blocked script): the engine runs here, one
  // glyph per task.
  createFallbackWorker: () => inlineWorker(() => import('@kerimov/font-morph/host'))
})

// The workers load the engine while the first fonts are on their way.
pool.warm()

const fontStore = 'fontico-fonts-v1'
const fetchTimeout = 20000
const keptFonts = 16
// Fetched fonts by id, most recently used last: Promise<record>.
const fontCache = new Map()

function googleFontDirectory(family) {
  return family.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

function fallbackGoogleFontFileName(option) {
  const stem = option.family.replace(/[^a-z0-9]+/gi, '')
  const axes = option.axes?.filter((axis) => axis !== 'ital') ?? []
  if (axes.length) return `${stem}[${axes.join(',')}].ttf`
  return `${stem}-Regular.ttf`
}

function googleFontRawUrl(option, license = 'ofl') {
  if (!option.directory || !option.fileName) return null
  return `https://raw.githubusercontent.com/google/fonts/main/${license}/${option.directory}/${encodeURIComponent(option.fileName)}`
}

async function openStore() {
  try {
    return globalThis.caches ? await globalThis.caches.open(fontStore) : null
  } catch {
    return null
  }
}

async function fetchBuffer(url) {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), fetchTimeout)
  try {
    const response = await fetch(url, { signal: abort.signal })
    if (!response.ok) throw new Error(`${response.status} for ${url}`)
    const buffer = await response.arrayBuffer()
    if (!buffer.byteLength) throw new Error(`Empty file at ${url}`)
    return { buffer }
  } finally {
    clearTimeout(timer)
  }
}

// The font file: from the Cache API when it was fetched before, else from the
// google/fonts repository. Most families are under ofl/; when that misses, the
// other two licence folders are tried together.
async function fetchGoogleFontFile(option) {
  const resolved = {
    ...option,
    directory: option.directory ?? googleFontDirectory(option.family),
    fileName: option.fileName ?? fallbackGoogleFontFileName(option)
  }
  const stored = `${globalThis.location?.origin ?? ''}/__fonts/${encodeURIComponent(option.id)}/${encodeURIComponent(resolved.fileName)}`
  const store = await openStore()
  try {
    const hit = await store?.match(stored)
    if (hit) {
      const buffer = await hit.arrayBuffer()
      if (buffer.byteLength) return { buffer, fileName: resolved.fileName, cached: true }
    }
  } catch { /* fetch it again */ }

  const licenses = option.license ? [option.license] : ['ofl', 'apache', 'ufl']
  const attempt = (license) => {
    const url = googleFontRawUrl(resolved, license)
    return url ? fetchBuffer(url) : Promise.reject(new Error('No file name'))
  }
  let found = null
  try {
    found = await attempt(licenses[0])
  } catch {
    if (licenses.length > 1) found = await Promise.any(licenses.slice(1).map(attempt)).catch(() => null)
  }
  if (!found) throw new Error(`No TTF found for ${option.family}`)
  // Kept for the next visit; a full or unavailable cache is not an error.
  store?.put(stored, new Response(found.buffer.slice(0), { headers: { 'content-type': 'font/ttf' } })).catch(() => {})
  return { buffer: found.buffer, fileName: resolved.fileName, cached: false }
}

// Fetches a font of the catalog and has a worker parse it. Resolves to
// { id, family, fileName, category, key, buffer, metrics }; rejects when the
// file cannot be fetched or parsed (and can then be asked for again).
export function loadGoogleFont(option) {
  const known = fontCache.get(option.id)
  if (known) {
    fontCache.delete(option.id)
    fontCache.set(option.id, known)
    return known
  }
  const loaded = fetchGoogleFontFile(option)
    .then(async ({ buffer, fileName }) => ({
      id: option.id,
      family: option.family,
      fileName,
      category: option.category,
      key: option.id,
      buffer,
      metrics: await pool.addFont(option.id, { buffer })
    }))
    .catch((error) => {
      if (fontCache.get(option.id) === loaded) fontCache.delete(option.id)
      console.warn(`Font ${option.family} did not load:`, error?.message ?? error)
      pool.removeFont(option.id)
      throw error
    })
  fontCache.set(option.id, loaded)
  if (fontCache.size > keptFonts) {
    const oldest = fontCache.keys().next().value
    fontCache.delete(oldest)
    pool.removeFont(oldest)
  }
  return loaded
}

// Makes sure the workers can be given a font again after the pool forgot it
// (fonts are dropped from the pool when many others were loaded since), and
// registers a font pinned at a weight: { key, base, location }.
export function ensureInPool(record) {
  if (!record) return
  if (record.base) {
    ensureInPool(record.base)
    pool.addFont(record.key, { base: record.base.key, location: record.location }).catch(() => {})
  } else if (record.buffer) pool.addFont(record.key, { buffer: record.buffer }).catch(() => {})
}
