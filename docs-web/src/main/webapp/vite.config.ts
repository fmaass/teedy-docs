import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve, join } from 'path'
import { readdirSync, readFileSync } from 'fs'
import { answerFixture } from './src/dev/component-gallery/fixtureApi'
import { PDFJS_WASM_DIR, PDFJS_STANDARD_FONTS_DIR, PDFJS_CMAPS_DIR } from './src/utils/pdfjsAssets'

// pdf.js fetches these at render time instead of bundling them (see src/utils/pdfjsAssets.ts),
// so nothing in the module graph references them and Rollup would never emit them on its own.
// From wasm/ only the JPEG 2000 and JBIG2/CCITT decoders (WebAssembly plus the JS fallback pdf.js
// loads when WebAssembly is unavailable) and their licences ship: quickjs-eval is the sandbox for
// in-document JavaScript, which Teedy never enables, and qcms_bg.wasm (ICC colour) is only
// used when pdf.js fetches from its worker, which pdfjsAssetOptions turns off.
const PDFJS_SHIPPED = [
  { from: 'wasm', to: PDFJS_WASM_DIR, keep: /^(LICENSE_(PDFJS_)?)?(openjpeg|jbig2)/i },
  { from: 'standard_fonts', to: PDFJS_STANDARD_FONTS_DIR, keep: /./ },
  { from: 'cmaps', to: PDFJS_CMAPS_DIR, keep: /./ },
]
// A pdfjs-dist upgrade that renames or drops these would otherwise ship pages that render white
// or without their text.
const PDFJS_REQUIRED = [
  PDFJS_WASM_DIR + 'openjpeg.wasm',
  PDFJS_WASM_DIR + 'jbig2.wasm',
  PDFJS_STANDARD_FONTS_DIR + 'LiberationSans-Regular.ttf',
  PDFJS_CMAPS_DIR + 'Adobe-Japan1-UCS2.bcmap',
]
const PDFJS_CONTENT_TYPES: Record<string, string> = {
  '.wasm': 'application/wasm',
  '.js': 'text/javascript',
  '.ttf': 'font/ttf',
}

/** Served path (e.g. `pdfjs/wasm/jbig2.wasm`) to its file in node_modules; throws if incomplete. */
function pdfjsRuntimeFiles(): Map<string, string> {
  const pdfjsRoot = resolve(__dirname, 'node_modules/pdfjs-dist')
  const files = new Map<string, string>()
  for (const { from, to, keep } of PDFJS_SHIPPED) {
    for (const name of readdirSync(join(pdfjsRoot, from))) {
      if (keep.test(name)) files.set(to + name, join(pdfjsRoot, from, name))
    }
  }
  const missing = PDFJS_REQUIRED.filter((path) => !files.has(path))
  if (missing.length) throw new Error(`pdfjs-dist runtime assets missing: ${missing.join(', ')}`)
  return files
}

function pdfjsRuntimeAssets(): Plugin {
  return {
    name: 'teedy-pdfjs-runtime-assets',
    configureServer(server) {
      const files = pdfjsRuntimeFiles()
      server.middlewares.use((req, res, next) => {
        // Lookup by exact served path, so nothing outside the shipped set is reachable.
        const file = files.get((req.url ?? '').split('?')[0].replace(/^\//, ''))
        if (!file) return next()
        const type = PDFJS_CONTENT_TYPES[file.slice(file.lastIndexOf('.'))]
        res.setHeader('Content-Type', type ?? 'application/octet-stream')
        res.end(readFileSync(file))
      })
    },
    generateBundle() {
      for (const [fileName, file] of pdfjsRuntimeFiles()) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(file) })
      }
    },
  }
}

/** `npm run gallery`: answers the component gallery's API calls from fixtures and refuses all others. */
function galleryFixtureApi(): Plugin {
  return {
    name: 'teedy-gallery-fixture-api',
    apply: (_config, { command, mode }) => command === 'serve' && mode === 'gallery',
    configureServer(server) {
      // Registered before Vite's own proxy, so no call reaches a real backend.
      server.middlewares.use('/api', (req, res) => {
        const answer = answerFixture(req.method ?? 'GET', req.url ?? '/')
        if (!answer) server.config.logger.error(`No gallery fixture for ${req.method} /api${req.url}`)
        res.statusCode = answer?.status ?? 501
        res.setHeader('Content-Type', answer?.type ?? 'application/json')
        res.end(answer?.body ?? '{"type":"NoGalleryFixture"}')
      })
    },
  }
}

export default defineConfig({
  plugins: [vue(), pdfjsRuntimeAssets(), galleryFixtureApi()],
  base: './',
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // Split the large, stable vendor libraries out of the entry chunk. This
        // keeps the app-shell entry small and lets these rarely-changing deps be
        // cached independently across deploys. Theme presets, pdf.js, quill and
        // chart.js are already lazy-loaded (dynamic import) and are intentionally
        // NOT listed here so they stay in their own on-demand chunks.
        manualChunks: {
          'vendor-vue': ['vue', 'vue-router', 'pinia', '@vue/runtime-core', '@vue/reactivity'],
          'vendor-i18n': ['vue-i18n', '@intlify/core-base', '@intlify/message-compiler'],
          'vendor-query': ['@tanstack/vue-query', '@tanstack/query-core'],
          'vendor-http': ['axios'],
        },
      },
    },
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:8080/docs-web',
        changeOrigin: true,
      },
    },
  },
})
