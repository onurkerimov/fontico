// Playwright from the package, or a global install (under this node or another nvm one).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export async function loadPlaywright() {
  try {
    return await import('playwright')
  } catch {
    const candidates = [process.env.PLAYWRIGHT_MODULE, path.join(execSync('npm root -g').toString().trim(), 'playwright', 'index.mjs')]
    const nvm = path.join(os.homedir(), '.nvm', 'versions', 'node')
    if (fs.existsSync(nvm)) for (const version of fs.readdirSync(nvm)) candidates.push(path.join(nvm, version, 'lib', 'node_modules', 'playwright', 'index.mjs'))
    const found = candidates.find((candidate) => candidate && fs.existsSync(candidate))
    if (!found) throw new Error('Playwright not found: set PLAYWRIGHT_MODULE to its index.mjs')
    return import(pathToFileURL(found).href)
  }
}

