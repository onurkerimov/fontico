// The page's side of the engine workers (see host.js): a small pool that
// builds one glyph per request, remembers what it built, and drops queued work
// nobody waits for any more. It imports nothing of the engine itself, so the
// page that uses it does not load the font parser or the outline analysis.
//
//   const pool = createEnginePool({ createWorker: () => new Worker(...), size: 4 })
//   await pool.addFont('inter', { buffer })              -> metrics, or rejects
//   await pool.addFont('inter@700', { base: 'inter', location: { wght: 700 }, slant: 0 })
//   await pool.text('inter', 'Hamburg')                  -> glyph outlines
//   await pool.glyph(['inter', 'lora'], 'a', { align })  -> masters or null
//   await pool.glyph(['inter', 'lora'], ['a', 'b'])      -> masters from inter's a to lora's b
//   pool.peek(['inter', 'lora'], 'a', { align })         -> masters, null or undefined
//   pool.keep('preview', keys)                           drop queued work not in keys
//   pool.warm()                                          start the workers now
//   pool.exportFont({ keys, characters, options, font }) -> { promise, cancel }
//
// A worker is anything with postMessage / terminate and onmessage / onerror
// handlers that answers { id, ...request } with { id, ok, result | error }.

export class CancelledError extends Error {
  constructor(message = 'Cancelled') {
    super(message)
    this.name = 'CancelledError'
    this.cancelled = true
  }
}

// One string per (fonts, options that change the outlines, character): the
// alignment options and the opt-outs of direct correspondence and contour
// joining (keys of the defaults are unchanged).
// `char` is a character, or [from, to] for two fonts: the first font's
// character and the second's. A pair of the same character is that character.
export function glyphKey(keys, char, options = {}) {
  return `${keys.join('|')}\n${optionsKey(options)}\n${charKey(char)}`
}

function charKey(char) {
  if (!Array.isArray(char)) return char
  return char[1] === undefined || char[1] === char[0] ? char[0] : `${char[0]}\n${char[1]}`
}

// What is posted to a worker: one character where both are the same.
const charOrPair = (char) => (Array.isArray(char) ? (char[1] === undefined || char[1] === char[0] ? char[0] : [char[0], char[1]]) : char)

function optionsKey(options) {
  const align = options.align ?? {}
  const on = ['xOffset', 'yOffset', 'xScale', 'yScale'].filter((name) => align[name])
  // The method only matters when something is fitted.
  return `${on.join(',')}${on.length ? `:${align.method ?? 'closest'}` : ''}${options.debug ? '+debug' : ''}${options.direct === false ? '-direct' : ''}${options.joins === false ? '-joins' : ''}`
}

// A worker that runs the host on the calling thread, for when real workers
// are not to be had. `loadHost` resolves to a module with createEngineHost.
export function inlineWorker(loadHost, defer = (run) => setTimeout(run, 0)) {
  const hostReady = Promise.resolve().then(loadHost).then((module) => module.createEngineHost())
  const worker = {
    onmessage: null,
    onerror: null,
    terminated: false,
    postMessage(data) {
      hostReady.then((host) => defer(() => {
        if (worker.terminated) return
        const { id, ...request } = data
        let reply
        try {
          reply = { id, ok: true, result: host.handle(request).result }
        } catch (error) {
          reply = { id, ok: false, error: String(error?.message ?? error) }
        }
        worker.onmessage?.({ data: reply })
      }), (error) => worker.onerror?.(error))
    },
    terminate() {
      worker.terminated = true
    }
  }
  return worker
}

export function createEnginePool({
  createWorker,
  createFallbackWorker = null,
  size = 2,
  eagerFonts = true,
  glyphLimit = 4000,
  textLimit = 300,
  assembleChunk = 6
} = {}) {
  const sources = new Map() // key -> { source, metrics: Promise }
  const workers = []
  const queue = []
  const glyphs = new Map() // glyph key -> { value } once built, { job, promise } while not
  const texts = new Map()
  let nextId = 1
  let nextOrder = 1
  let startFailures = 0
  let useFallback = false
  let disposed = false
  const counts = { built: 0, cancelled: 0, cacheHits: 0, fontLoads: 0, requeued: 0 }

  function spawn() {
    let raw = null
    try {
      raw = useFallback ? createFallbackWorker() : createWorker()
    } catch {
      raw = null
    }
    if (!raw && !useFallback && createFallbackWorker) {
      useFallback = true
      try {
        raw = createFallbackWorker()
      } catch {
        raw = null
      }
    }
    if (!raw) return null
    const entry = { raw, pending: new Map(), fonts: new Map(), job: null, answered: false, dead: false }
    raw.onmessage = (event) => {
      const { id, ok, result, error } = event.data ?? {}
      const waiting = entry.pending.get(id)
      if (!waiting) return
      entry.pending.delete(id)
      entry.answered = true
      if (ok) waiting.resolve(result)
      else waiting.reject(new Error(error ?? 'Engine error'))
    }
    raw.onerror = (event) => {
      event?.preventDefault?.()
      retire(entry, new Error(`Engine worker failed${event?.message ? `: ${event.message}` : ''}`))
    }
    raw.onmessageerror = raw.onerror
    workers.push(entry)
    return entry
  }

  // A worker that broke: what it was doing goes back into the queue (twice at most),
  // and a worker that never answered counts against using real workers at all.
  function retire(entry, error) {
    if (entry.dead) return
    entry.dead = true
    workers.splice(workers.indexOf(entry), 1)
    try {
      entry.raw.terminate()
    } catch { /* already gone */ }
    if (!entry.answered && !useFallback) {
      startFailures += 1
      if (startFailures >= 2 && createFallbackWorker) useFallback = true
    }
    const job = entry.job
    entry.job = null
    if (job && !job.settled) {
      job.worker = null
      if (job.retries < 2 && !disposed) {
        job.retries += 1
        job.started = false
        counts.requeued += 1
        queue.push(job)
      } else settle(job, false, error)
    }
    for (const waiting of entry.pending.values()) waiting.reject(error)
    entry.pending.clear()
    pump()
  }

  function send(entry, message, transfer = []) {
    return new Promise((resolve, reject) => {
      if (entry.dead) {
        reject(new Error('Engine worker is gone'))
        return
      }
      const id = nextId
      nextId += 1
      entry.pending.set(id, { resolve, reject })
      try {
        entry.raw.postMessage({ id, ...message }, transfer)
      } catch (error) {
        entry.pending.delete(id)
        reject(error)
      }
    })
  }

  // Makes sure a worker has a font (and the font it is pinned from). The
  // worker takes its messages in order, so nothing waits for the answer here.
  function ensureFont(entry, key) {
    if (entry.fonts.has(key)) return entry.fonts.get(key)
    const known = sources.get(key)
    if (!known) return Promise.reject(new Error(`Font ${key} is not loaded`))
    const { source } = known
    let loading
    if (source.base !== undefined) {
      ensureFont(entry, source.base).catch(() => {})
      loading = send(entry, { op: 'font', key, base: source.base, location: source.location ?? null, slant: source.slant ?? 0 })
    } else loading = send(entry, { op: 'font', key, buffer: source.buffer })
    counts.fontLoads += 1
    entry.fonts.set(key, loading)
    loading.catch(() => entry.fonts.delete(key))
    return loading
  }

  function settle(job, ok, value) {
    if (job.settled) return
    job.settled = true
    if (ok) job.resolve(value)
    else job.reject(value)
  }

  function pump() {
    if (disposed) return
    for (;;) {
      if (!queue.length) return
      let entry = workers.find((candidate) => !candidate.job && !candidate.dead)
      if (!entry && workers.length < size) entry = spawn()
      if (!entry) {
        // No worker can be made at all: nothing will ever run.
        if (!workers.length) for (const job of queue.splice(0)) settle(job, false, new Error('No engine worker available'))
        return
      }
      let best = 0
      for (let index = 1; index < queue.length; index += 1) {
        if (queue[index].priority < queue[best].priority ||
          (queue[index].priority === queue[best].priority && queue[index].order < queue[best].order)) best = index
      }
      const [job] = queue.splice(best, 1)
      run(entry, job)
    }
  }

  function run(entry, job) {
    entry.job = job
    job.started = true
    job.worker = entry
    for (const key of job.needs) ensureFont(entry, key).catch(() => {})
    Promise.resolve()
      .then(() => job.run((message, transfer) => send(entry, message, transfer), entry))
      .then((value) => settle(job, true, value), (error) => {
        // retire() already took the job back when the worker itself broke.
        if (entry.dead && !job.settled) return
        settle(job, false, error)
      })
      .finally(() => {
        if (entry.job === job) entry.job = null
        pump()
      })
  }

  function enqueue({ priority, needs, run: runJob, owner = null }) {
    const job = { priority, needs, run: runJob, owners: new Set(owner ? [owner] : []), order: nextOrder, started: false, settled: false, retries: 0, worker: null }
    nextOrder += 1
    job.promise = new Promise((resolve, reject) => {
      job.resolve = resolve
      job.reject = reject
    })
    // Whoever asked may have stopped listening; that is not an error.
    job.promise.catch(() => {})
    if (disposed) settle(job, false, new CancelledError('The engine pool was closed'))
    else {
      queue.push(job)
      // Requests made in one go are queued before the first is picked, so
      // their priorities decide the order.
      Promise.resolve().then(pump)
    }
    return job
  }

  function remember(map, key, entry, limit) {
    map.delete(key)
    map.set(key, entry)
    if (map.size <= limit) return
    for (const [old, value] of map) {
      if (map.size <= limit) break
      if ('value' in value) map.delete(old)
    }
  }

  // ---- fonts

  function addFont(key, source) {
    const known = sources.get(key)
    if (known && sameSource(known.source, source)) return known.metrics
    for (const entry of workers) {
      if (entry.fonts.has(key)) {
        entry.fonts.delete(key)
        send(entry, { op: 'drop', key }).catch(() => {})
      }
    }
    const record = { source, metrics: null }
    sources.set(key, record)
    record.metrics = enqueue({ priority: 0, needs: [], run: (_, entry) => ensureFont(entry, key) }).promise
    // The other workers parse it meanwhile, each on its own thread, so the
    // glyphs that will be asked for next do not wait for that.
    if (eagerFonts) for (const entry of workers) if (!entry.dead) ensureFont(entry, key).catch(() => {})
    record.metrics.catch(() => {
      if (sources.get(key) === record) sources.delete(key)
    })
    return record.metrics
  }

  function sameSource(a, b) {
    if (a.buffer || b.buffer) return a.buffer === b.buffer
    return a.base === b.base && (a.slant ?? 0) === (b.slant ?? 0) && JSON.stringify(a.location ?? {}) === JSON.stringify(b.location ?? {})
  }

  function removeFont(key) {
    sources.delete(key)
    for (const entry of workers) {
      if (!entry.fonts.has(key)) continue
      entry.fonts.delete(key)
      send(entry, { op: 'drop', key }).catch(() => {})
    }
    for (const map of [glyphs, texts]) {
      for (const [name, value] of map) if ('value' in value && value.keys.includes(key)) map.delete(name)
    }
  }

  // ---- text and glyphs

  function text(key, line) {
    const name = `${key}\n${line}`
    const known = texts.get(name)
    if (known) {
      if ('value' in known) remember(texts, name, known, textLimit)
      return known.promise
    }
    const job = enqueue({ priority: 0, needs: [key], run: (post) => post({ op: 'text', key, text: line }) })
    const entry = { promise: job.promise, keys: [key] }
    texts.set(name, entry)
    job.promise.then((value) => {
      if (texts.get(name) !== entry) return
      entry.value = value
      remember(texts, name, entry, textLimit)
    }, () => {
      if (texts.get(name) === entry) texts.delete(name)
    })
    return job.promise
  }

  function peekText(key, line) {
    return texts.get(`${key}\n${line}`)?.value
  }

  // Built masters (or null), or undefined while they are not there. A build
  // with the overlay data answers a request without it too.
  function peek(keys, char, options = {}) {
    const exact = glyphs.get(glyphKey(keys, char, options))
    if (exact && 'value' in exact) return exact.value
    if (options.debug) return undefined
    const rich = glyphs.get(glyphKey(keys, char, { ...options, debug: true }))
    return rich && 'value' in rich ? rich.value : undefined
  }

  function glyph(keys, char, options = {}, { owner = 'preview', priority = 1 } = {}) {
    const name = glyphKey(keys, char, options)
    const ready = peek(keys, char, options)
    if (ready !== undefined) {
      counts.cacheHits += 1
      const exact = glyphs.get(name)
      if (exact) remember(glyphs, name, exact, glyphLimit)
      return (exact ?? glyphs.get(glyphKey(keys, char, { ...options, debug: true }))).promise
    }
    const waiting = glyphs.get(name)
    if (waiting) {
      waiting.job.owners.add(owner)
      waiting.job.priority = Math.min(waiting.job.priority, priority)
      return waiting.promise
    }
    const job = enqueue({
      priority,
      needs: keys,
      owner,
      run: (post) => post({
        op: 'glyph',
        keys,
        char: charOrPair(char),
        options: { align: options.align ?? null, debug: Boolean(options.debug) }
      })
    })
    job.name = name
    const entry = { job, promise: job.promise, keys }
    glyphs.set(name, entry)
    job.promise.then((value) => {
      counts.built += 1
      if (glyphs.get(name) !== entry) return
      delete entry.job
      entry.value = value
      remember(glyphs, name, entry, glyphLimit)
    }, () => {
      if (glyphs.get(name) === entry) glyphs.delete(name)
    })
    return job.promise
  }

  // Drops the queued glyph work of `owner` that is not in `wanted` (glyph
  // keys). What a worker has already started is left to finish: it is one
  // glyph, and its result is kept for the next time it is asked for.
  function keep(owner, wanted = []) {
    const names = wanted instanceof Set ? wanted : new Set(wanted)
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      const job = queue[index]
      if (!job.name || !job.owners.has(owner) || names.has(job.name)) continue
      job.owners.delete(owner)
      if (job.owners.size) continue
      queue.splice(index, 1)
      counts.cancelled += 1
      settle(job, false, new CancelledError())
    }
  }

  // ---- export

  let exports = 0

  // A variable font of `characters` in the fonts `keys` (two, three, four or
  // eight). options: what changes the outlines (align).
  // font: { familyName, instances, axis | axes }.
  // onProgress(done, total) counts the glyphs as they are there, cached or
  // built. Returns { promise, cancel }.
  function exportFont({ keys, characters, options = {}, font = {}, onProgress = null }) {
    exports += 1
    const owner = `export-${exports}`
    const wanted = [...new Set([...characters])]
    let cancelled = false
    let done = 0
    const promise = (async () => {
      onProgress?.(0, wanted.length)
      const metrics = await Promise.all(keys.map((key) => {
        const known = sources.get(key)
        if (!known) throw new Error(`Font ${key} is not loaded`)
        return known.metrics
      }))
      const built = await Promise.all(wanted.map((char) => glyph(keys, char, options, { owner, priority: 2 }).then((value) => {
        done += 1
        if (!cancelled) onProgress?.(done, wanted.length)
        // Only the outlines go into the file.
        return { char, glyph: value && { advances: value.advances, contours: value.contours.map((contour) => ({ masters: contour.masters })), flat: Boolean(value.flat) } }
      })))
      if (cancelled) throw new CancelledError()
      const job = `${owner}`
      return enqueue({
        priority: 0,
        needs: [],
        run: async (post) => {
          // In small messages, so posting them never holds the page up.
          for (let index = 0; index < built.length; index += assembleChunk) {
            if (cancelled) {
              post({ op: 'assemble', job, cancel: true }).catch(() => {})
              throw new CancelledError()
            }
            await post({ op: 'assemble', job, entries: built.slice(index, index + assembleChunk) })
          }
          return post({ op: 'assemble', job, finish: { metrics: metrics.map(({ unitsPerEm, ascender, descender }) => ({ unitsPerEm, ascender, descender })), options: font } })
        }
      }).promise
    })()
    promise.catch(() => {})
    return {
      promise,
      cancel() {
        cancelled = true
        keep(owner, [])
      }
    }
  }

  // Starts the workers before there is work for them (they take a moment to
  // load the engine), up to `count` or the size of the pool.
  function warm(count = size) {
    while (!disposed && workers.length < Math.min(count, size)) if (!spawn()) break
  }

  function dispose() {
    disposed = true
    const error = new CancelledError('The engine pool was closed')
    for (const job of queue.splice(0)) settle(job, false, error)
    for (const entry of [...workers]) {
      entry.dead = true
      if (entry.job) settle(entry.job, false, error)
      for (const waiting of entry.pending.values()) waiting.reject(error)
      entry.pending.clear()
      try {
        entry.raw.terminate()
      } catch { /* already gone */ }
    }
    workers.length = 0
  }

  return {
    addFont,
    removeFont,
    hasFont: (key) => sources.has(key),
    text,
    peekText,
    glyph,
    peek,
    keep,
    exportFont,
    warm,
    dispose,
    stats: () => ({
      ...counts,
      workers: workers.length,
      queued: queue.length,
      running: workers.filter((entry) => entry.job).length,
      glyphs: glyphs.size,
      fallback: useFallback
    })
  }
}
