// Fonts named the way the app's slots name styles: "inter", "inter:700",
// "inter:700i", "inter:i". The file is <dir>/<id>.ttf, or <dir>/<id>-italic.ttf
// for an italic; a weight pins a variable font with instanceFont.
import fs from 'node:fs'
import path from 'node:path'

export function parseFontSpec(spec) {
  const [id, style = ''] = spec.split(':')
  const match = /^(\d+)?(i)?$/.exec(style)
  if (!match) throw new Error(`bad font spec ${spec}`)
  return { id, weight: match[1] ? Number(match[1]) : null, italic: Boolean(match[2]) }
}

export function fontSpecFile(dir, spec) {
  const { id, italic } = parseFontSpec(spec)
  return path.join(dir, `${id}${italic ? '-italic' : ''}.ttf`)
}

export function loadFontSpec(dir, spec, { parseFont, instanceFont }) {
  const { weight } = parseFontSpec(spec)
  const bytes = fs.readFileSync(fontSpecFile(dir, spec))
  const font = parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  return weight ? instanceFont(font, { wght: weight }) : font
}
