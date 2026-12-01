#!/usr/bin/env node
// Draws the thumbnails of the looks (src/looks.js): opens every look in the
// built app in Chromium (Playwright) and saves the preview the app drew, from
// the real fonts, as public/looks/<id>.svg. Run it after changing a look:
//
//   pnpm --dir apps/main exec vite build
//   node apps/main/scripts/look-thumbs.mjs [--dist apps/main/dist] [--out apps/main/public/looks]
//   pnpm --dir apps/main exec vite build      (again, to take the new files in)
//
// The fonts come from the google/fonts repository, as they do in the app.

import fs from 'node:fs'
import path from 'node:path'
import { loadPlaywright } from '../../../packages/font-morph/scripts/playwright.mjs'
import { serveDist } from './serve.mjs'
import { looks, lookThumbQuery } from '../src/looks.js'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) args[argv[i].slice(2)] = argv[i + 1]
const here = path.dirname(new URL(import.meta.url).pathname)
const dist = path.resolve(args.dist ?? path.join(here, '..', 'dist'))
const out = path.resolve(args.out ?? path.join(here, '..', 'public', 'looks'))
fs.mkdirSync(out, { recursive: true })

const { origin, close } = await serveDist(dist)
const { chromium } = await loadPlaywright()
const browser = await chromium.launch()
// A wide window: the looks are drawn as they are on a desktop.
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
let failures = 0

for (const look of looks) {
  const page = await context.newPage()
  await page.goto(`${origin}/?${lookThumbQuery(look)}`)
  try {
    await page.waitForFunction(() => document.querySelector('svg.morph-preview')?.getAttribute('data-morph') === 'ready', null, { timeout: 120000 })
    await page.waitForTimeout(300)
    const svg = await page.evaluate((fill) => {
      const preview = document.querySelector('svg.morph-preview')
      const copy = preview.cloneNode(true)
      copy.querySelectorAll('.skeleton-overlay').forEach((node) => node.remove())
      for (const name of [...copy.getAttributeNames()]) if (name !== 'viewBox') copy.removeAttribute(name)
      copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
      for (const node of copy.querySelectorAll('*')) {
        node.removeAttribute('class')
        if (node.getAttribute('fill') === 'currentColor') node.setAttribute('fill', fill)
      }
      // Morphed outlines are in the units of the drawing, where one unit is
      // far below a pixel of a thumbnail. (An outline with a transform is a
      // font's own, already in whole units; the transform stays as it is.)
      const short = (text) => text.replace(/-?\d+\.\d+/g, (number) => String(Math.round(Number(number))))
      for (const node of copy.querySelectorAll('[d]')) node.setAttribute('d', short(node.getAttribute('d')))
      return new XMLSerializer().serializeToString(copy)
    }, `#${new URLSearchParams(look.query).get('fg')}`)
    if (!/<path/.test(svg)) throw new Error('nothing was drawn')
    fs.writeFileSync(path.join(out, `${look.id}.svg`), `${svg}\n`)
    console.log(`ok   ${look.id} (${Math.round(svg.length / 1024)} KB)`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${look.id}: ${error.message.split('\n')[0]}`)
  }
  await page.close()
}

await browser.close()
close()
process.exit(failures ? 1 : 0)
