// pdf.js decodes JPEG 2000, JBIG2 and CCITT images (what scanners write) with decoders it loads
// at render time from `wasmUrl`: a WebAssembly module, or a JS fallback beside it when WebAssembly
// is unavailable. Without that URL it renders such images as nothing, leaving a WHITE page with
// only a console warning (#340). `standardFontDataUrl` lets it fall back to bundled font files for
// non-embedded standard fonts it cannot match with a system font. `cMapUrl` holds the tables that
// turn the codes of a predefined Chinese, Japanese or Korean encoding into characters; without them
// text in such a font is not drawn at all. vite.config.ts serves and ships the three pdfjs-dist
// directories under these paths, so this module names them for both sides.
export const PDFJS_WASM_DIR = 'pdfjs/wasm/'
export const PDFJS_STANDARD_FONTS_DIR = 'pdfjs/standard_fonts/'
export const PDFJS_CMAPS_DIR = 'pdfjs/cmaps/'

export interface PdfjsAssetOptions {
  wasmUrl: string
  standardFontDataUrl: string
  cMapUrl: string
  cMapPacked: true
  useWorkerFetch: false
}

/**
 * The getDocument options that point pdf.js at the shipped decoders, fonts and CMaps.
 *
 * Resolved against the document base rather than the origin root so the URLs follow Teedy when
 * it is served under a sub-path. The router uses hash history, so the base stays the app root on
 * every route, the anonymous share page included. pdf.js joins file names directly onto these
 * values, hence the trailing slash it requires.
 */
export function pdfjsAssetOptions(base: string = document.baseURI): PdfjsAssetOptions {
  return {
    wasmUrl: new URL(PDFJS_WASM_DIR, base).href,
    standardFontDataUrl: new URL(PDFJS_STANDARD_FONTS_DIR, base).href,
    cMapUrl: new URL(PDFJS_CMAPS_DIR, base).href,
    // The shipped files are the compressed `.bcmap` ones.
    cMapPacked: true,
    // Once all three URLs are set, pdf.js would fetch from its worker by default. It then also wants
    // the ICC colour module qcms_bg.wasm, which is not shipped, and would request it in vain.
    useWorkerFetch: false,
  }
}
