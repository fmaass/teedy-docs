import { activeLocaleTag } from '../uiLocale'

/**
 * All languages supported by Teedy's OCR engine (Tesseract).
 * Codes match Constants.SUPPORTED_LANGUAGES on the backend and the
 * tesseract-ocr-* packages installed in the Docker image.
 *
 * `tag` is the BCP 47 code Intl.DisplayNames names the language by, so the label follows the
 * UI language without a hand-maintained name table per locale. Tesseract's own codes are not
 * usable there: chi_sim/chi_tra are not language codes at all.
 */
export const SUPPORTED_LANGUAGES = [
  { value: 'eng', tag: 'en' },
  { value: 'deu', tag: 'de' },
  { value: 'fra', tag: 'fr' },
  { value: 'spa', tag: 'es' },
  { value: 'ita', tag: 'it' },
  { value: 'por', tag: 'pt' },
  { value: 'nld', tag: 'nl' },
  { value: 'pol', tag: 'pl' },
  { value: 'rus', tag: 'ru' },
  { value: 'ukr', tag: 'uk' },
  { value: 'ces', tag: 'cs' },
  { value: 'hun', tag: 'hu' },
  { value: 'fin', tag: 'fi' },
  { value: 'swe', tag: 'sv' },
  { value: 'dan', tag: 'da' },
  { value: 'nor', tag: 'no' },
  { value: 'lav', tag: 'lv' },
  { value: 'tur', tag: 'tr' },
  { value: 'ara', tag: 'ar' },
  { value: 'heb', tag: 'he' },
  { value: 'hin', tag: 'hi' },
  { value: 'tha', tag: 'th' },
  { value: 'vie', tag: 'vi' },
  { value: 'sqi', tag: 'sq' },
  { value: 'chi_sim', tag: 'zh-Hans' },
  { value: 'chi_tra', tag: 'zh-Hant' },
  { value: 'jpn', tag: 'ja' },
  { value: 'kor', tag: 'ko' },
] as const

export function languageLabel(code: string): string {
  const tag = SUPPORTED_LANGUAGES.find((l) => l.value === code)?.tag
  if (!tag) return code
  // Older engines lack Intl.DisplayNames and a broken ICU build can throw from it; a label
  // must never take the row or picker down with it, so any failure shows the raw code.
  if (typeof Intl.DisplayNames !== 'function') return code
  try {
    const name = new Intl.DisplayNames([activeLocaleTag()], { type: 'language' }).of(tag)
    // Names arrive lower-case in some locales (fr "anglais"); a column cell or a select
    // option reads as a label, so it starts upper-case in every language.
    return name ? name.charAt(0).toLocaleUpperCase(activeLocaleTag()) + name.slice(1) : code
  } catch {
    return code
  }
}

/** Options for a document-language picker, named in the UI language, in the list's order. */
export function languageOptions(): { label: string; value: string }[] {
  return SUPPORTED_LANGUAGES.map(({ value }) => ({ label: languageLabel(value), value }))
}
