import { describe, it, expect } from 'vitest'
import { pdfjsAssetOptions } from './pdfjsAssets'

// pdf.js concatenates file names onto these URLs (`${wasmUrl}openjpeg.wasm`), so each must be an
// absolute directory URL with a trailing slash, under wherever Teedy itself is served (#340).
describe('pdfjsAssetOptions', () => {
  it('points at the shipped directories under an origin-root deployment', () => {
    expect(pdfjsAssetOptions('https://dms.example/')).toEqual({
      wasmUrl: 'https://dms.example/pdfjs/wasm/',
      standardFontDataUrl: 'https://dms.example/pdfjs/standard_fonts/',
      cMapUrl: 'https://dms.example/pdfjs/cmaps/',
      cMapPacked: true,
      useWorkerFetch: false,
    })
  })

  it('stays under the sub-path when Teedy is served below the origin root', () => {
    expect(pdfjsAssetOptions('https://example.org/teedy/')).toEqual({
      wasmUrl: 'https://example.org/teedy/pdfjs/wasm/',
      standardFontDataUrl: 'https://example.org/teedy/pdfjs/standard_fonts/',
      cMapUrl: 'https://example.org/teedy/pdfjs/cmaps/',
      cMapPacked: true,
      useWorkerFetch: false,
    })
  })

  it('ignores the hash route, so the share page resolves to the same files', () => {
    expect(pdfjsAssetOptions('https://example.org/teedy/#/share/doc-1/share-1')).toEqual({
      wasmUrl: 'https://example.org/teedy/pdfjs/wasm/',
      standardFontDataUrl: 'https://example.org/teedy/pdfjs/standard_fonts/',
      cMapUrl: 'https://example.org/teedy/pdfjs/cmaps/',
      cMapPacked: true,
      useWorkerFetch: false,
    })
  })

  it('defaults to the live document base', () => {
    expect(document.baseURI).toBe('http://localhost:3000/')
    expect(pdfjsAssetOptions()).toEqual({
      wasmUrl: 'http://localhost:3000/pdfjs/wasm/',
      standardFontDataUrl: 'http://localhost:3000/pdfjs/standard_fonts/',
      cMapUrl: 'http://localhost:3000/pdfjs/cmaps/',
      cMapPacked: true,
      useWorkerFetch: false,
    })
  })
})
