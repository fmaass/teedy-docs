import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'
import { createI18n } from 'vue-i18n'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import Tooltip from 'primevue/tooltip'
import en from '../../locale/en.json'
import { DocumentKey } from './documentKey'
import type { DocumentDetail } from '../../api/document'

// The share links of a document can carry a last day. The owner sets it when creating a link, changes or
// removes it later, and sees whether each link still works. The HTTP client is the dependency here; what is
// under test is what the view shows and what it sends.

const putMock = vi.fn()
const postMock = vi.fn()
vi.mock('../../api/client', () => ({
  default: {
    get: vi.fn(() => Promise.resolve({ data: {} })),
    put: (...args: unknown[]) => putMock(...args),
    post: (...args: unknown[]) => postMock(...args),
    delete: vi.fn(() => Promise.resolve({ data: { status: 'ok' } })),
  },
}))

import DocumentViewPermissions from './DocumentViewPermissions.vue'

beforeAll(() => {
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    })
  }
})

beforeEach(() => {
  putMock.mockReset()
  postMock.mockReset()
  putMock.mockResolvedValue({ data: { id: 'new', perm: 'READ', name: null, type: 'SHARE' } })
  postMock.mockResolvedValue({ data: { id: 's1', perm: 'READ', name: 'Tax office', type: 'SHARE' } })
})

type ShareAcl = { id: string; name: string | null; expiry_date?: string; expired?: boolean }

let mounted: VueWrapper | undefined
afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  document.body.innerHTML = ''
})

let queryClient: QueryClient

function mountView(shares: ShareAcl[]) {
  const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } })
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const doc = ref({
    id: 'doc-1',
    writable: true,
    acls: shares.map((share) => ({ perm: 'READ', type: 'SHARE', ...share })),
    inherited_acls: [],
  } as unknown as DocumentDetail)
  mounted = mount(DocumentViewPermissions, {
    // The calendar opens in an overlay appended to the body.
    attachTo: document.body,
    global: {
      plugins: [i18n, PrimeVue, ToastService, ConfirmationService, [VueQueryPlugin, { queryClient }]],
      provide: { [DocumentKey as symbol]: doc },
      directives: { tooltip: Tooltip },
    },
  })
  return mounted
}

function shareRow(wrapper: VueWrapper, name: string) {
  const row = wrapper.findAll('.share-row').find((one) => one.text().includes(name))
  if (!row) throw new Error(`no share row named ${name}`)
  return row
}

/**
 * Picks a day the way a person does: open the calendar from the field, page `monthsAhead` months on from the
 * month it opens on (today for an empty field, the saved day otherwise) and click the day. Returns the day
 * picked, as the server expects it.
 */
async function pickThroughCalendar(
  wrapper: VueWrapper,
  inputId: string,
  opensOn: Date,
  monthsAhead: number,
  day: number,
) {
  const input = wrapper.find(`#${inputId}`)
  await input.trigger('focus')
  await input.trigger('click')
  await flushPromises()
  for (let i = 0; i < Math.abs(monthsAhead); i++) {
    const button = document.querySelector<HTMLElement>(
      `.p-datepicker-panel ${monthsAhead > 0 ? '.p-datepicker-next-button' : '.p-datepicker-prev-button'}`,
    )
    if (!button) throw new Error('the calendar did not open')
    button.click()
    await flushPromises()
  }
  const cell = document.querySelector<HTMLElement>(
    `.p-datepicker-panel td[aria-label="${day}"]:not([data-p-other-month="true"]) span`,
  )
  if (!cell) throw new Error(`no day ${day} in the calendar`)
  cell.click()
  await flushPromises()
  const picked = new Date(opensOn.getFullYear(), opensOn.getMonth() + monthsAhead, day)
  return `${picked.getFullYear()}-${String(picked.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function sentParams(call: unknown[]): URLSearchParams {
  return call[1] as URLSearchParams
}

// The calendar opens on today's month or on the saved day, so every case runs once on the real clock and once
// with the clock in another month and year: an expectation tied to the month of the run would fail there.
for (const clock of [null, new Date(2027, 4, 10, 12)]) {
describe(`share link expiry (${clock ? 'clock set to May 2027' : 'real clock'})`, () => {
  beforeEach(() => {
    if (clock) {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(clock)
    }
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows the last day of a link that still works', () => {
    const wrapper = mountView([{ id: 's1', name: 'Tax office', expiry_date: '2027-01-31', expired: false }])
    const row = shareRow(wrapper, 'Tax office')
    expect(row.text()).toContain('Works through Jan 31, 2027')
    expect(row.find('.share-expired').exists()).toBe(false)
  })

  it('marks a link whose last day has passed as expired', () => {
    const wrapper = mountView([{ id: 's1', name: 'Tax office', expiry_date: '2026-12-01', expired: true }])
    const row = shareRow(wrapper, 'Tax office')
    expect(row.find('.share-expired').text()).toBe('Expired after Dec 1, 2026')
  })

  it('says that a link without a last day never expires', () => {
    const wrapper = mountView([{ id: 's1', name: 'Tax office' }])
    expect(shareRow(wrapper, 'Tax office').text()).toContain('Never expires')
  })

  it('creates a link with the chosen last day, as a calendar date', async () => {
    const wrapper = mountView([])
    await wrapper.find('input[placeholder="Link name (optional)"]').setValue('Tax office')
    // A day of the local calendar: a conversion through UTC would send the day before east of Greenwich.
    const picked = await pickThroughCalendar(wrapper, 'share-expiry-new', new Date(), 1, 28)
    await wrapper.findAll('button').find((one) => one.text() === 'Create link')!.trigger('click')
    await flushPromises()
    expect(putMock).toHaveBeenCalledTimes(1)
    expect(putMock.mock.calls[0][0]).toBe('/share')
    const params = sentParams(putMock.mock.calls[0])
    expect(params.get('id')).toBe('doc-1')
    expect(params.get('name')).toBe('Tax office')
    expect(params.get('expiry_date')).toBe(picked)
  })

  it('creates a link without a last day when none is chosen', async () => {
    const wrapper = mountView([])
    await wrapper.findAll('button').find((one) => one.text() === 'Create link')!.trigger('click')
    await flushPromises()
    expect(putMock).toHaveBeenCalledTimes(1)
    expect(sentParams(putMock.mock.calls[0]).has('expiry_date')).toBe(false)
  })

  it('changes the last day of an existing link', async () => {
    const wrapper = mountView([{ id: 's1', name: 'Tax office', expiry_date: '2026-12-01', expired: true }])
    await shareRow(wrapper, 'Tax office').find('button[aria-label="Change last day"]').trigger('click')
    await flushPromises()
    // The saved day is 2026-12-01, so the calendar opens on December 2026.
    const picked = await pickThroughCalendar(wrapper, 'share-expiry-s1', new Date(2026, 11, 1), 2, 15)
    expect(picked).toBe('2027-02-15')
    await shareRow(wrapper, 'Tax office').find('button[aria-label="Save last day"]').trigger('click')
    await flushPromises()
    expect(postMock).toHaveBeenCalledTimes(1)
    expect(postMock.mock.calls[0][0]).toBe('/share/s1')
    expect(sentParams(postMock.mock.calls[0]).get('expiry_date')).toBe(picked)
  })

  it('removes the last day so the link never expires', async () => {
    const wrapper = mountView([{ id: 's1', name: 'Tax office', expiry_date: '2026-12-01', expired: true }])
    await shareRow(wrapper, 'Tax office').find('button[aria-label="Never expire"]').trigger('click')
    await flushPromises()
    expect(postMock).toHaveBeenCalledTimes(1)
    expect(postMock.mock.calls[0][0]).toBe('/share/s1')
    expect(sentParams(postMock.mock.calls[0]).get('expiry_date')).toBe('')
  })

  it('offers no removal for a link that already never expires', () => {
    const wrapper = mountView([{ id: 's1', name: 'Tax office' }])
    const row = shareRow(wrapper, 'Tax office')
    expect(row.find('button[aria-label="Never expire"]').exists()).toBe(false)
    expect(row.find('button[aria-label="Set last day"]').exists()).toBe(true)
  })

  // A typed date that does not parse used to leave the field empty, and the link was created without any
  // last day. The day can only be picked from the calendar.
  it('takes no typed date in either field', async () => {
    const wrapper = mountView([{ id: 's1', name: 'Tax office', expiry_date: '2026-12-01', expired: true }])
    expect(wrapper.find('#share-expiry-new').attributes('readonly')).toBeDefined()
    await shareRow(wrapper, 'Tax office').find('button[aria-label="Change last day"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('#share-expiry-s1').attributes('readonly')).toBeDefined()
  })

  // Whether a document counts as shared depends on its links, so the document lists are refreshed too.
  it('refreshes the document lists after every change of a link', async () => {
    const wrapper = mountView([{ id: 's1', name: 'Tax office', expiry_date: '2026-12-01', expired: true }])
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const refreshedLists = () =>
      invalidate.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === '["documents"]').length

    await wrapper.findAll('button').find((one) => one.text() === 'Create link')!.trigger('click')
    await flushPromises()
    expect(refreshedLists()).toBe(1)

    await shareRow(wrapper, 'Tax office').find('button[aria-label="Never expire"]').trigger('click')
    await flushPromises()
    expect(refreshedLists()).toBe(2)

    await shareRow(wrapper, 'Tax office').find('button[aria-label="Change last day"]').trigger('click')
    await flushPromises()
    await pickThroughCalendar(wrapper, 'share-expiry-s1', new Date(2026, 11, 1), 1, 10)
    await shareRow(wrapper, 'Tax office').find('button[aria-label="Save last day"]').trigger('click')
    await flushPromises()
    expect(refreshedLists()).toBe(3)
  })
})
}
