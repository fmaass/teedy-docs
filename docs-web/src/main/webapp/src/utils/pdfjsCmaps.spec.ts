// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import viteConfig from '../../vite.config'
import { pdfjsAssetOptions } from './pdfjsAssets'

// The real pdf.js reads a real PDF through the real helper, and can fetch only what the real build
// plugin ships. So this fails when an option, a file, or the match between their paths is missing.

const BASE = 'https://dms.example/teedy/'
const FIXTURE = resolve(import.meta.dirname, '../../e2e/fixtures/cjk-not-embedded.pdf')

/** The files the build adds for pdf.js, keyed by the URL they are served at under BASE. */
function shippedFiles(): Map<string, Uint8Array> {
  const plugin = (viteConfig.plugins as Plugin[]).find((p) => p.name === 'teedy-pdfjs-runtime-assets')
  const files = new Map<string, Uint8Array>()
  const context = {
    emitFile: (asset: { fileName: string; source: Uint8Array }) => files.set(BASE + asset.fileName, asset.source),
  }
  ;(plugin!.generateBundle as () => void).call(context)
  return files
}

async function extractText(options: object): Promise<{ text: string; requested: string[] }> {
  const files = shippedFiles()
  const requested: string[] = []
  class ShippedFilesFactory {
    constructor(private readonly urls: Record<string, string>) {}
    async fetch({ kind, filename }: { kind: string; filename: string }) {
      const url = this.urls[kind] + filename
      requested.push(url)
      const data = files.get(url)
      if (!data) throw new Error(`not shipped: ${url}`)
      return new Uint8Array(data)
    }
  }
  const task = getDocument({
    data: new Uint8Array(readFileSync(FIXTURE)),
    ...options,
    BinaryDataFactory: ShippedFilesFactory,
  })
  try {
    const page = await (await task.promise).getPage(1)
    const { items } = await page.getTextContent()
    return { text: items.map((item) => ('str' in item ? item.str : '')).join(''), requested }
  } finally {
    await task.destroy()
  }
}

describe('PDF text in a CJK font that is not embedded', () => {
  it('is readable with the options and files the app ships', async () => {
    const { text, requested } = await extractText(pdfjsAssetOptions(BASE))

    expect(text.replace(/\s/g, '')).toBe('三川')
    expect(requested).toEqual([
      `${BASE}pdfjs/cmaps/90ms-RKSJ-H.bcmap`,
      `${BASE}pdfjs/cmaps/Adobe-Japan1-UCS2.bcmap`,
    ])
  })

  it('is lost without the CMaps, so the fixture does depend on them', async () => {
    const { text } = await extractText({ ...pdfjsAssetOptions(BASE), cMapUrl: undefined })

    expect(text.trim()).toBe('')
  })
})
