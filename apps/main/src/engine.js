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
const keptFonts = 32
// Fetched font files by file key, most recently used last: Promise<record>.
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
// other licence folders are tried together. fileName / license: a file of the
// family other than its default one (a style, see slots.js).
async function fetchGoogleFontFile(option, fileName = null, license = null) {
  const resolved = {
    ...option,
    directory: option.directory ?? googleFontDirectory(option.family),
    fileName: fileName ?? option.fileName ?? fallbackGoogleFontFileName(option)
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

  const licenses = [...new Set([license ?? option.license, 'ofl', 'apache', 'ufl'].filter(Boolean))]
  const attempt = (folder) => {
    const url = googleFontRawUrl(resolved, folder)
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

// One file of a family, fetched and parsed by a worker (several slots can
// share it). source: { option, resolved: { fileName, license }, fileKey }.
// Resolves to { key, fileName, buffer, metrics }; rejects when the file
// cannot be fetched or parsed (and can then be asked for again).
export function loadFontFile(source) {
  const key = source.fileKey
  const known = fontCache.get(key)
  if (known) {
    fontCache.delete(key)
    fontCache.set(key, known)
    return known
  }
  const loaded = fetchGoogleFontFile(source.option, source.resolved.fileName, source.resolved.license)
    .then(async ({ buffer, fileName }) => ({
      key,
      fileName,
      buffer,
      metrics: await pool.addFont(key, { buffer })
    }))
    .catch((error) => {
      if (fontCache.get(key) === loaded) fontCache.delete(key)
      console.warn(`Font file ${key} did not load:`, error?.message ?? error)
      pool.removeFont(key)
      throw error
    })
  fontCache.set(key, loaded)
  if (fontCache.size > keptFonts) {
    const oldest = fontCache.keys().next().value
    fontCache.delete(oldest)
    pool.removeFont(oldest)
  }
  return loaded
}

// The font of a slot once its file is in: the file as it is, or pinned at the
// style's location and / or slanted, which a worker does: the record only
// says which file and how. The same object for the same value and file.
const styledRecords = new Map()
export function styledRecord(value, label, resolved, file) {
  const name = `${value}|${file.key}`
  let record = styledRecords.get(name)
  if (!record || record.file !== file) {
    const location = resolved.location ?? null
    const slant = resolved.slant ?? 0
    const styled = Boolean(location || slant)
    record = {
      id: value,
      family: label,
      file,
      key: styled ? `${file.key}#${JSON.stringify(location ?? {})}#${slant}` : file.key,
      base: styled ? file : null,
      buffer: styled ? null : file.buffer,
      location,
      slant,
      synthetic: Boolean(slant),
      metrics: file.metrics
    }
    styledRecords.set(name, record)
    if (styledRecords.size > 200) styledRecords.delete(styledRecords.keys().next().value)
  }
  return record
}

// Makes sure the workers can be given a font (again, after the pool forgot it:
// files are dropped from the pool when many others were loaded since), and
// registers a styled font: its file plus the location and the slant.
export function ensureInPool(record) {
  if (!record) return
  if (record.base) {
    ensureInPool(record.base)
    pool.addFont(record.key, { base: record.base.key, location: record.location, slant: record.slant }).catch(() => {})
  } else if (record.buffer) pool.addFont(record.key, { buffer: record.buffer }).catch(() => {})
}
