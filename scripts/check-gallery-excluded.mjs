#!/usr/bin/env node
// Fails if the development-only component gallery reached a production frontend build.
//
//   node scripts/check-gallery-excluded.mjs <build output> [<webapp directory>]
//
// The gallery is kept out by a lazy import inside an `import.meta.env.DEV` branch. Moving that import
// one line up, or importing a fixture from application code, ships it without failing any test, so the
// finished output is searched for its traces.
//
// Exit codes: 0 clean, 1 a trace was found, 2 nothing could be concluded.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

// Each trace names the source file that has to contain it. Searching for a string the gallery no longer
// uses would pass forever, so a rename has to be repeated here.
const TRACES = [
  { what: 'the route', text: '__component-gallery', source: 'src/router/index.ts' },
  { what: 'the chunk name', text: 'ComponentGallery', source: 'src/router/index.ts' },
  { what: 'the marker', text: 'teedy-gallery-only', source: 'src/dev/component-gallery/fixtures.ts' },
]

function inconclusive(message) {
  console.error(`FAIL: ${message}`)
  process.exit(2)
}

const output = process.argv[2]
const webapp =
  process.argv[3] ??
  join(dirname(fileURLToPath(import.meta.url)), '../docs-web/src/main/webapp')
if (!output) inconclusive('usage: check-gallery-excluded.mjs <build output> [<webapp directory>]')

for (const { what, text, source } of TRACES) {
  const path = join(webapp, source)
  if (!existsSync(path) || !readFileSync(path, 'utf8').includes(text)) {
    inconclusive(`${source} no longer contains ${what} "${text}"; update the traces in this script.`)
  }
}

const files = existsSync(output)
  ? readdirSync(output, { recursive: true })
      .map((name) => join(output, name))
      .filter((path) => statSync(path).isFile())
  : []
const scripts = files.filter((path) => path.endsWith('.js') && statSync(path).size > 0)
if (!existsSync(join(output, 'index.html')) || scripts.length === 0) {
  inconclusive(`${output} is not a finished frontend build (no index.html, or no non-empty script).`)
}

const leaks = []
for (const path of files) {
  const name = relative(output, path)
  const content = readFileSync(path)
  for (const { what, text } of TRACES) {
    if (name.includes(text) || content.includes(text)) leaks.push(`  ${name}: ${what} "${text}"`)
  }
}

if (leaks.length) {
  console.error('FAIL: the development-only component gallery is in the production build:')
  console.error(leaks.join('\n'))
  process.exit(1)
}
console.log(`no trace of the component gallery in ${files.length} files.`)
