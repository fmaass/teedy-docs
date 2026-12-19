import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, type Component } from 'vue'
import { i18n } from '../i18n'
import { provideReadableTagText } from '../composables/useReadableTagText'
import TagBadge from './TagBadge.vue'

/** The component inside the new shell, or outside of it. */
function styleOf(component: Component, props: Record<string, unknown>, selector: string, newShell: boolean) {
  const Frame = defineComponent({
    setup() {
      if (newShell) provideReadableTagText()
      return () => h(component, props)
    },
  })
  return mount(Frame, { global: { plugins: [i18n] } }).get<HTMLElement>(selector).element.style.color
}

const BLACK = 'rgb(0, 0, 0)'
const WHITE = 'rgb(255, 255, 255)'

describe('the text of a tag badge', () => {
  const badge = (color: string, newShell: boolean, extra = {}) =>
    styleOf(TagBadge, { name: 'Car', color, ...extra }, '.teedy-tag', newShell)

  it('is black or white in the new shell, whichever is easier to read', () => {
    expect(badge('#888888', true)).toBe(BLACK)
    expect(badge('#2aabd2', true)).toBe(BLACK)
    expect(badge('#2aabd2', true, { clickable: true })).toBe(BLACK)
    expect(badge('#1e7a97', true)).toBe(WHITE)
  })

  it('stays as it was everywhere else', () => {
    expect(badge('#888888', false)).toBe(WHITE)
    expect(badge('#2aabd2', false)).toBe(WHITE)
    expect(badge('#ffff00', false)).toBe('rgb(30, 30, 30)')
  })
})
