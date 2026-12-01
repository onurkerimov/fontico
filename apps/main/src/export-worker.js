// Builds the variable font off the main thread.
// In:  { buffers: [ArrayBuffer], fonts: [{ buffer: index, location: {...} | null, slant }], options }
// Out: { type: 'progress', done, total } while it works, then
//      { type: 'done', bytes, glyphCount, skipped, flat } or { type: 'error', message }.
import { exportVariableFont, exportVariableFontGrid, instanceFont, parseFont, slantFont } from '@kerimov/font-morph'

self.onmessage = (event) => {
  const { buffers, fonts, options } = event.data
  try {
    const parsed = buffers.map((buffer) => parseFont(buffer))
    const masters = fonts.map(({ buffer, location, slant }) => {
      const font = location ? instanceFont(parsed[buffer], location) : parsed[buffer]
      return slant ? slantFont(font, slant) : font
    })
    let last = 0
    const onProgress = (done, total) => {
      const now = Date.now()
      if (done !== total && now - last < 60) return
      last = now
      self.postMessage({ type: 'progress', done, total })
    }
    const result = masters.length >= 3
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
