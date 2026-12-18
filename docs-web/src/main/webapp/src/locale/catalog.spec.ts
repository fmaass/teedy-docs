import { describe, it, expect } from 'vitest'
import en from './en.json'
import de from './de.json'
import el from './el.json'
import es from './es.json'
import fr from './fr.json'
import it_ from './it.json'
import pl from './pl.json'
import pt from './pt.json'
import ru from './ru.json'
import sq_AL from './sq_AL.json'
import zh_CN from './zh_CN.json'
import zh_TW from './zh_TW.json'

// The locale key-set gate only proves every catalog HAS a key; a value pasted over from
// en.json passes it while the UI stays English (TEEDY-240: de.json shipped "Logout" and
// "Workflow"). These checks pin the translated values the parity gate cannot see.

type Catalog = Record<string, unknown>

function lookup(catalog: Catalog, path: string): unknown {
  return path.split('.').reduce<unknown>((node, key) => (node as Catalog | undefined)?.[key], catalog)
}

describe('German catalog carries German values the ticket found in English', () => {
  it.each([
    ['index.logout', 'Abmelden'],
    ['ui.workflow.tab', 'Arbeitsablauf'],
  ])('%s is "%s"', (path, expected) => {
    expect(lookup(de, path)).toBe(expected)
  })
})

const NON_ENGLISH: Record<string, Catalog> = { de, el, es, fr, it: it_, pl, pt, ru, sq_AL, zh_CN, zh_TW }

describe('PrimeVue aria-labels are translated in every non-English catalog', () => {
  const ariaKeys = Object.keys(lookup(en, 'primevue.aria') as Catalog)

  it('wires at least the DataTable selection labels', () => {
    expect(ariaKeys).toEqual(expect.arrayContaining(['select_all', 'unselect_all', 'select_row', 'unselect_row']))
  })

  // A value may only equal the English one where the language really spells it the same.
  const SAME_AS_ENGLISH: Record<string, string[]> = { fr: ['page_label'] }

  it.each(Object.entries(NON_ENGLISH))('%s translates every primevue.aria value', (name, catalog) => {
    for (const key of ariaKeys) {
      const value = lookup(catalog, `primevue.aria.${key}`)
      expect(typeof value, key).toBe('string')
      if (SAME_AS_ENGLISH[name]?.includes(key)) continue
      expect(value, key).not.toBe(lookup(en, `primevue.aria.${key}`))
    }
  })
})

// #315 — the duplicate-name warning must not read as ownership ("you already have") nor as a
// statement about every tag on the server: it speaks only of the tags the user can see.
describe('the duplicate-tag warning names only the tags the user can see', () => {
  it('English wording', () => {
    expect(lookup(en, 'ui.tag_duplicate.notice')).toBe(
      'A tag named “{name}” already exists among the tags you can see ({path}). ' +
        'Creating it again adds a second, separate tag.',
    )
  })

  it('German wording', () => {
    expect(lookup(de, 'ui.tag_duplicate.notice')).toBe(
      'Unter den Tags, die du sehen kannst, gibt es bereits einen Tag namens „{name}“ ({path}). ' +
        'Legst du ihn erneut an, entsteht ein zweiter, separater Tag.',
    )
  })

  it.each(Object.entries(NON_ENGLISH))('%s translates every ui.tag_duplicate value', (_name, catalog) => {
    for (const key of ['notice', 'notice_several', 'more']) {
      const value = lookup(catalog, `ui.tag_duplicate.${key}`)
      expect(typeof value, key).toBe('string')
      expect(value, key).not.toBe(lookup(en, `ui.tag_duplicate.${key}`))
    }
  })
})
