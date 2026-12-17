import { ref } from 'vue'

// The active UI locale, mirrored out of vue-i18n by setLocale (its only writer). Formatters
// read it from here rather than from i18n.ts so that importing a date or language-name
// helper does not construct the vue-i18n instance: a component spec that stubs vue-i18n
// can still render a date. It is a Vue ref, so a render that formats with it re-runs on a
// runtime language switch.
const uiLocale = ref('en')

export function setUiLocale(locale: string): void {
  uiLocale.value = locale
}

/**
 * The active UI locale as a BCP 47 tag for Intl. The app's locale ids use an underscore
 * (zh_CN, sq_AL), which Intl rejects with a RangeError, so every date, number or language
 * name the UI formats goes through this.
 */
export function activeLocaleTag(): string {
  return uiLocale.value.replace('_', '-')
}
