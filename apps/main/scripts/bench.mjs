#!/usr/bin/env node
// Times the built app in Chromium (Playwright): how soon something is drawn,
// how soon the real morph is there, and how long the page is blocked while it
// loads, while the preview text is typed and while a variable font is built.
//
//   pnpm --dir apps/main exec vite build
//   node apps/main/scripts/bench.mjs [--dist apps/main/dist] [--fonts DIR]
//                                    [--out file.json] [--runs 3] [--delay 100]
//                                    [--shots DIR] [--text0 Intefair] [--keep DIR]
//
// --text0: the preview text the page starts with (to compare builds whose
// default text differs); --keep: where the exported fonts are copied.
//
// The fonts are not fetched from GitHub: requests for them are answered from
// --fonts (default $FONTICO_FONTS or ~/.cache/fontico-fonts, files named
// <font id>.ttf) after --delay ms, so two runs see the same network.
// "blocked" numbers come from a PerformanceObserver for `longtask` (main-thread
// tasks over 50 ms). Works on any build of the app: a build that does not mark
// its preview with data-morph is taken to be done when its outlines appear.

import fs from 'node:fs'
import path from 'node:path'
import { loadPlaywright } from '../../../packages/font-morph/scripts/playwright.mjs'
import { defaultFontsDir, routeFonts, serveDist } from './serve.mjs'

const args = {}
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) args[argv[i].slice(2)] = argv[i + 1]
const here = path.dirname(new URL(import.meta.url).pathname)
const dist = path.resolve(args.dist ?? path.join(here, '..', 'dist'))
const fontsDir = args.fonts ?? defaultFontsDir
const runs = Number(args.runs ?? 3)
const delay = Number(args.delay ?? 100)
const typed = args.text ?? 'Hamburg'

const { origin, close } = await serveDist(dist)

// Runs in the page before anything else.
function instrument() {
  const bench = { longtasks: [], drawn: [], ready: [], samples: [] }
  window.__bench = bench
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) bench.longtasks.push({ start: entry.startTime, duration: entry.duration })
    }).observe({ entryTypes: ['longtask'] })
  } catch { /* no longtask support */ }
  const look = () => {
    const now = performance.now()
    const preview = document.querySelector('svg.morph-preview')
    if (preview?.querySelector('path[d]')) bench.drawn.push(now)
    const state = preview?.getAttribute('data-morph')
    if (preview?.querySelector('path[d]') && (state === 'ready' || state === null)) bench.ready.push(now)
    if (document.querySelector('.slot-sample svg path')) bench.samples.push(now)
  }
  new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true })
}

const longest = (tasks, from, to = Infinity) => {
  const inside = tasks.filter((task) => task.start + task.duration > from && task.start < to)
  return {
    longest: Math.round(Math.max(0, ...inside.map((task) => task.duration))),
    total: Math.round(inside.reduce((sum, task) => sum + task.duration, 0)),
    count: inside.length
  }
}

// Waits until the preview has outlines, says it is ready (if it says anything)
// and has not changed for `quiet` ms. Returns the page time of its last change.
async function settled(page, quiet = 700, timeout = 120000) {
  const started = Date.now()
  for (;;) {
    const state = await page.evaluate(() => {
      const preview = document.querySelector('svg.morph-preview')
      const bench = window.__bench
      return {
        now: performance.now(),
        has: Boolean(preview?.querySelector('path[d]')),
        morph: preview?.getAttribute('data-morph') ?? null,
        last: Math.max(0, ...bench.drawn.slice(-1), ...bench.longtasks.slice(-1).map((task) => task.start + task.duration))
      }
    })
    if (state.has && (state.morph === null || state.morph === 'ready') && state.now - state.last > quiet) return state.last
    if (Date.now() - started > timeout) throw new Error(`preview did not settle: ${JSON.stringify(state)}`)
    await page.waitForTimeout(100)
  }
}

async function scenario(browser, name, query, shots) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true })
  const page = await context.newPage()
  await page.addInitScript(instrument)
  await routeFonts(page, { fontsDir, delay })
  const result = { name }

  await page.goto(`${origin}/?${query}${args.text0 ? `&text=${encodeURIComponent(args.text0)}` : ''}`)
  await settled(page)
  let bench = await page.evaluate(() => window.__bench)
  result.load = {
    fontSamplesMs: Math.round(bench.samples[0] ?? NaN),
    firstPreviewMs: Math.round(bench.drawn[0]),
    fullMorphMs: Math.round(bench.ready[0]),
    blocked: longest(bench.longtasks, 0)
  }
  if (shots) await page.screenshot({ path: path.join(shots, `${name}-loaded.png`) })

  // Typing a preview text, one key every 80 ms.
  await page.getByRole('button', { name: 'Options, export and share' }).click()
  await page.locator('#preview-text').click()
  // A text given in the link is replaced, as typing into the empty field would.
  if (args.text0) await page.keyboard.press('ControlOrMeta+a')
  const typeStart = await page.evaluate(() => performance.now())
  await page.keyboard.type(typed, { delay: 80 })
  const typeEnd = await page.evaluate(() => performance.now())
  const last = await settled(page)
  bench = await page.evaluate(() => window.__bench)
  result.typing = {
    keys: typed.length,
    typingMs: Math.round(typeEnd - typeStart),
    idealTypingMs: typed.length * 80,
    morphAfterLastKeyMs: Math.max(0, Math.round((bench.ready.filter((time) => time <= last + 1).slice(-1)[0] ?? last) - typeEnd)),
    blocked: longest(bench.longtasks, typeStart)
  }
  if (shots) await page.screenshot({ path: path.join(shots, `${name}-typed.png`) })

  // One more character once everything is built: only that glyph is new.
  const oneStart = await page.evaluate(() => performance.now())
  await page.keyboard.type('s')
  const oneLast = await settled(page)
  bench = await page.evaluate(() => window.__bench)
  result.oneMoreKey = {
    morphMs: Math.max(0, Math.round((bench.ready.filter((time) => time <= oneLast + 1).slice(-1)[0] ?? oneLast) - oneStart)),
    blocked: longest(bench.longtasks, oneStart)
  }

  // The variable font.
  const exportStart = await page.evaluate(() => performance.now())
  const started = Date.now()
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 300000 }),
    page.getByRole('button', { name: 'Variable font' }).click()
  ])
  const exportMs = Date.now() - started
  const file = await download.path()
  await page.waitForTimeout(300)
  bench = await page.evaluate(() => window.__bench)
  result.export = {
    durationMs: exportMs,
    bytes: fs.statSync(file).size,
    blocked: longest(bench.longtasks, exportStart),
    status: await page.locator('.menu-status').textContent().catch(() => '')
  }
  if (args.keep) fs.copyFileSync(file, path.join(args.keep, `${name}.ttf`))
  await context.close()
  return result
}

const { chromium } = await loadPlaywright()
const browser = await chromium.launch()
const shots = args.shots ?? null
if (shots) fs.mkdirSync(shots, { recursive: true })
if (args.keep) fs.mkdirSync(args.keep, { recursive: true })
const scenarios = {
  two: 'a=inter&b=playfair-display&mix=50',
  four: 'a=inter&b=playfair-display&fonts=4&a2=roboto&b2=merriweather&mix=50&mix2=50',
  // Italic (a synthetic slant) x weight x fonts: eight corners from two files.
  eight: 'a=inter&b=inter:o&fonts=8&a2=inter:700&b2=inter:700o&az=roboto&bz=roboto:o&a2z=roboto:700&b2z=roboto:700o&mix=50&mix2=50&mix3=50'
}
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const summary = {}
const all = []
for (const [name, query] of Object.entries(scenarios)) {
  if (args.only && !args.only.split(',').includes(name)) continue
  const results = []
  for (let run = 0; run < runs; run += 1) {
    results.push(await scenario(browser, name, query, run === 0 ? shots : null))
    console.error(name, run, JSON.stringify(results[run]))
  }
  all.push(...results)
  const pick = (get) => median(results.map(get))
  summary[name] = {
    'font samples drawn (ms)': pick((r) => r.load.fontSamplesMs),
    'first preview (ms)': pick((r) => r.load.firstPreviewMs),
    'full morph (ms)': pick((r) => r.load.fullMorphMs),
    'load: longest task (ms)': pick((r) => r.load.blocked.longest),
    'load: blocked in all (ms)': pick((r) => r.load.blocked.total),
    [`typing ${typed.length} keys: longest task (ms)`]: pick((r) => r.typing.blocked.longest),
    [`typing ${typed.length} keys: blocked in all (ms)`]: pick((r) => r.typing.blocked.total),
    [`typing ${typed.length} keys took (ms, ideal ${typed.length * 80})`]: pick((r) => r.typing.typingMs),
    'morph after the last key (ms)': pick((r) => r.typing.morphAfterLastKeyMs),
    'one more key: morph (ms)': pick((r) => r.oneMoreKey.morphMs),
    'one more key: longest task (ms)': pick((r) => r.oneMoreKey.blocked.longest),
    'export: duration (ms)': pick((r) => r.export.durationMs),
    'export: longest task (ms)': pick((r) => r.export.blocked.longest),
    'export: blocked in all (ms)': pick((r) => r.export.blocked.total)
  }
}
await browser.close()
close()
console.log(JSON.stringify(summary, null, 2))
if (args.out) fs.writeFileSync(args.out, JSON.stringify({ dist, runs, delay, summary, all }, null, 2))
