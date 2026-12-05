// Fonts named the way the app's slots name styles: "inter", "inter:700",
// "inter:700i", "inter:i", "inter:o". The file is <dir>/<id>.ttf, or
// <dir>/<id>-italic.ttf for an italic; a weight pins a variable font with
// instanceFont; "o" slants the upright font the way the app's synthetic
// slant does.
import fs from 'node:fs'
import path from 'node:path'
import { slantFont } from '../src/font-styles.js'

export function parseFontSpec(spec) {
  const [id, style = ''] = spec.split(':')
  const match = /^(\d+)?([io])?$/.exec(style)
  if (!match) throw new Error(`bad font spec ${spec}`)
  return { id, weight: match[1] ? Number(match[1]) : null, italic: match[2] === 'i', slant: match[2] === 'o' }
}

export function fontSpecFile(dir, spec) {
  const { id, italic } = parseFontSpec(spec)
  return path.join(dir, `${id}${italic ? '-italic' : ''}.ttf`)
}

export function loadFontSpec(dir, spec, { parseFont, instanceFont }) {
  const { weight, slant } = parseFontSpec(spec)
  const bytes = fs.readFileSync(fontSpecFile(dir, spec))
  const font = parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  const instanced = weight ? instanceFont(font, { wght: weight }) : font
  return slant ? slantFont(instanced) : instanced
}
