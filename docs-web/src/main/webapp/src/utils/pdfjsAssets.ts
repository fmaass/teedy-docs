// pdf.js decodes JPEG 2000, JBIG2 and CCITT images (what scanners write) with decoders it loads
// at render time from `wasmUrl`: a WebAssembly module, or a JS fallback beside it when WebAssembly
// is unavailable. Without that URL it renders such images as nothing, leaving a WHITE page with
// only a console warning (#340). `standardFontDataUrl` lets it fall back to bundled font files for
// non-embedded standard fonts it cannot match with a system font. vite.config.ts serves and ships
// both pdfjs-dist directories under these paths, so this module names them for both sides.
export const PDFJS_WASM_DIR = 'pdfjs/wasm/'
export const PDFJS_STANDARD_FONTS_DIR = 'pdfjs/standard_fonts/'

export interface PdfjsAssetOptions {
  wasmUrl: string
  standardFontDataUrl: string
}

/**
 * The getDocument options that point pdf.js at the shipped decoders and fonts.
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
  }
}
