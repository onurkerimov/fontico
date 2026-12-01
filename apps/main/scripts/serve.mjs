// Shared by the Playwright scripts here: serves a built app from a folder and
// answers the app's font requests from local files instead of GitHub.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' }

export const defaultFontsDir = process.env.FONTICO_FONTS ?? path.join(os.homedir(), '.cache', 'fontico-fonts')

// Resolves to { origin, close }.
export async function serveDist(dist) {
  const server = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, 'http://x').pathname)
    let file = path.join(dist, name)
    if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html')
    response.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' })
    fs.createReadStream(file).pipe(response)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }
}

// Answers requests for google/fonts files from `fontsDir` (files named
// <font id>.ttf) after `delay` ms. `blocked`: font directories (as in
// google/fonts, e.g. "roboto") that answer 404 for as long as blocked() says so.
export async function routeFonts(page, { fontsDir = defaultFontsDir, delay = 100, blocked = () => [] } = {}) {
  const local = new Map(fs.readdirSync(fontsDir)
    .filter((name) => name.endsWith('.ttf'))
    .map((name) => [name.slice(0, -4).replace(/[^a-z0-9]/g, ''), path.join(fontsDir, name)]))
  const headers = { 'access-control-allow-origin': '*' }
  await page.route('https://raw.githubusercontent.com/**', async (route) => {
    const [, , , , license, directory, fileName = ''] = decodeURIComponent(new URL(route.request().url()).pathname).split('/')
    await new Promise((resolve) => setTimeout(resolve, delay))
    const file = local.get(directory)
    // Only the families' default (roman) files are kept locally.
    if (license !== 'ofl' || !file || /Italic/.test(fileName) || blocked().includes(directory)) return route.fulfill({ status: 404, body: 'Not found', headers })
    return route.fulfill({ status: 200, body: fs.readFileSync(file), contentType: 'font/ttf', headers })
  })
}
