// Builds the variable font off the main thread.
// In:  { buffers: [ArrayBuffer], fonts: [{ buffer: index, location: {...} | null }], options }
// Out: { type: 'progress', done, total } while it works, then
//      { type: 'done', bytes, glyphCount, skipped, flat } or { type: 'error', message }.
import { exportVariableFont, exportVariableFontGrid, instanceFont, parseFont } from '@kerimov/font-morph'

self.onmessage = (event) => {
  const { buffers, fonts, options } = event.data
  try {
    const parsed = buffers.map((buffer) => parseFont(buffer))
    const masters = fonts.map(({ buffer, location }) => (location ? instanceFont(parsed[buffer], location) : parsed[buffer]))
    let last = 0
    const onProgress = (done, total) => {
      const now = Date.now()
      if (done !== total && now - last < 60) return
      last = now
      self.postMessage({ type: 'progress', done, total })
    }
    const result = masters.length === 4
      ? exportVariableFontGrid(masters, { ...options, onProgress })
      : exportVariableFont(masters[0], masters[1], { ...options, onProgress })
    self.postMessage({
      type: 'done',
      bytes: result.bytes,
      glyphCount: result.glyphCount,
      skipped: result.skipped,
      flat: result.flat ?? []
    }, [result.bytes.buffer])
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error?.message ?? error) })
  }
}
