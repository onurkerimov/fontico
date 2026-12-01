// One engine worker of the pool (see engine.js): parses fonts, lays out text
// and builds glyph masters away from the page.
import { serveEngine } from '@kerimov/font-morph/host'

serveEngine(self)
