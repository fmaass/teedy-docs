import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import PrimeVue from 'primevue/config'
import Dialog from 'primevue/dialog'
import en from '../locale/en.json'
import type { TagMergeReport } from '../api/tag'

// TEEDY-125 — merging tags from the management tree. The merge deletes every selected tag but
// one, so these tests pin the order: opening previews (a dry run), the confirm sends the very
// request that was previewed, and a target that has not been previewed cannot be confirmed.

const tagApiMock = vi.hoisted(() => ({ mergeTags: vi.fn() }))
vi.mock('../api/tag', () => tagApiMock)

import TagMergeDialog from './TagMergeDialog.vue'

const TAGS = [
  { id: 'tag-invoice', name: 'Invoice', path: 'Invoice' },
  { id: 'tag-invoices', name: 'invoices', path: 'invoices' },
  { id: 'tag-bill', name: 'Bill', path: 'Bill' },
]

const PREVIEW: TagMergeReport = {
  status: 'ok',
  dryRun: true,
  target: { id: 'tag-invoice', name: 'Invoice', documentCount: 4 },
  sources: [
    { id: 'tag-invoices', name: 'invoices', documentCount: 2 },
    { id: 'tag-bill', name: 'Bill', documentCount: 3 },
  ],
  documentCount: 7,
  synonyms: ['invoices', 'Bill'],
}

function mountDialog(tags: { id: string; name: string; path: string }[] = TAGS, realTransitions = false) {
  const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } })
  return mount(TagMergeDialog, {
    attachTo: document.body,
    props: { tags },
    // The dialog binds its Escape handler in the enter hook of its transition, which the test
    // utils stub by default; the Escape tests need the real one.
    global: { plugins: [i18n, PrimeVue], ...(realTransitions ? { stubs: { transition: false } } : {}) },
  })
}

function text(selector: string): string {
  return (document.body.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

function button(selector: string): HTMLButtonElement | null {
  return document.body.querySelector(selector) as HTMLButtonElement | null
}

function rows(): string[] {
  return Array.from(document.body.querySelectorAll('.merge-source')).map(
    (row) => `${row.querySelector('.merge-source-name')?.textContent}: ${row.querySelector('.merge-source-count')?.textContent}`,
  )
}

async function chooseNewTarget(name: string) {
  const radio = document.body.querySelector('#merge-target-new') as HTMLInputElement
  radio.click()
  await flushPromises()
  const input = document.body.querySelector('.merge-new-name') as HTMLInputElement
  input.value = name
  input.dispatchEvent(new Event('input'))
  await flushPromises()
}

describe('TagMergeDialog — preview first, then the merge (TEEDY-125)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    tagApiMock.mergeTags.mockReset().mockResolvedValue({ data: PREVIEW })
  })

  it('previews a merge into the first selected tag on open, and merges nothing', async () => {
    mountDialog()
    await flushPromises()

    expect(tagApiMock.mergeTags).toHaveBeenCalledTimes(1)
    expect(tagApiMock.mergeTags).toHaveBeenCalledWith(['tag-invoices', 'tag-bill'], { id: 'tag-invoice' }, true)
  })

  it('names the document count of every tag that would go, and the target', async () => {
    mountDialog()
    await flushPromises()

    expect(rows()).toEqual(['invoices: 2 document(s)', 'Bill: 3 document(s)'])
    // The access policy is the union of the tags' ACLs, and the dialog says so before the confirm.
    expect(text('.merge-access')).toBe(en.ui.tag_merge.access)
    expect(text('.merge-summary')).toBe('Afterwards 7 document(s) you can see carry Invoice.')
  })

  it('merges only on the confirm, with the request that was previewed', async () => {
    const wrapper = mountDialog()
    await flushPromises()

    const executed = { ...PREVIEW, dryRun: false }
    tagApiMock.mergeTags.mockResolvedValueOnce({ data: executed })
    button('.merge-confirm-btn')!.click()
    await flushPromises()

    expect(tagApiMock.mergeTags).toHaveBeenCalledTimes(2)
    expect(tagApiMock.mergeTags).toHaveBeenLastCalledWith(['tag-invoices', 'tag-bill'], { id: 'tag-invoice' }, false)
    expect(wrapper.emitted('merged')?.[0]?.[0]).toEqual(executed)
    expect(text('.merge-result')).toBe('Merged into Invoice: 7 document(s) you can see.')
    expect(button('.merge-confirm-btn'), 'a finished merge cannot be run again').toBeNull()
  })

  it('re-previews when another selected tag becomes the target, then merges the rest into it', async () => {
    mountDialog()
    await flushPromises()

    ;(document.body.querySelector('#merge-target-tag-bill') as HTMLInputElement).click()
    await flushPromises()

    expect(tagApiMock.mergeTags).toHaveBeenLastCalledWith(['tag-invoice', 'tag-invoices'], { id: 'tag-bill' }, true)
    expect(tagApiMock.mergeTags, 'one preview on opening, one for the new choice').toHaveBeenCalledTimes(2)
    button('.merge-confirm-btn')!.click()
    await flushPromises()
    expect(tagApiMock.mergeTags).toHaveBeenLastCalledWith(['tag-invoice', 'tag-invoices'], { id: 'tag-bill' }, false)
  })

  it('merges every selected tag into a NEW tag only after that name was previewed', async () => {
    mountDialog()
    await flushPromises()

    await chooseNewTarget('  Receipts ')
    expect(button('.merge-confirm-btn'), 'a target that was not previewed cannot be confirmed').toBeNull()

    button('.merge-preview-btn')!.click()
    await flushPromises()
    expect(tagApiMock.mergeTags).toHaveBeenLastCalledWith(
      ['tag-invoice', 'tag-invoices', 'tag-bill'],
      { name: 'Receipts' },
      true,
    )

    button('.merge-confirm-btn')!.click()
    await flushPromises()
    expect(tagApiMock.mergeTags).toHaveBeenLastCalledWith(
      ['tag-invoice', 'tag-invoices', 'tag-bill'],
      { name: 'Receipts' },
      false,
    )
  })

  it('shows the server refusal and reports no merge', async () => {
    const wrapper = mountDialog()
    await flushPromises()

    tagApiMock.mergeTags.mockRejectedValueOnce({
      response: { data: { type: 'SynonymInUse', message: '"invoices" is already a synonym of the tag "Paper"' } },
    })
    button('.merge-confirm-btn')!.click()
    await flushPromises()

    expect(text('.merge-error')).toBe('"invoices" is already a synonym of the tag "Paper"')
    expect(wrapper.emitted('merged')).toBeUndefined()
    expect(text('.merge-result')).toBe('')
  })
})

// TEEDY-125 acceptance review: what the user confirms must be unambiguous and complete.
describe('TagMergeDialog — an informed confirmation (TEEDY-125)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    tagApiMock.mergeTags.mockReset().mockResolvedValue({ data: PREVIEW })
  })

  it('tells two tags of the same name apart by their place in the tree', async () => {
    const twins = [
      { id: 'tag-personal-2024', name: '2024', path: 'Personal/2024' },
      { id: 'tag-business-2024', name: '2024', path: 'Business/2024' },
    ]
    tagApiMock.mergeTags.mockResolvedValue({
      data: {
        status: 'ok',
        dryRun: true,
        target: { id: 'tag-personal-2024', name: '2024', documentCount: 5 },
        sources: [{ id: 'tag-business-2024', name: '2024', documentCount: 3 }],
        documentCount: 8,
        synonyms: [],
      } satisfies TagMergeReport,
    })
    mountDialog(twins)
    await flushPromises()

    const labels = Array.from(document.body.querySelectorAll('.merge-target-option label')).map((l) => l.textContent?.trim())
    expect(labels).toEqual(['Personal/2024', 'Business/2024', 'A new tag'])
    expect(rows()).toEqual(['Business/2024: 3 document(s)'])
    expect(text('.merge-target-count')).toBe('Personal/2024 already carries 5 document(s) you can see.')
    expect(text('.merge-summary')).toBe('Afterwards 8 document(s) you can see carry Personal/2024.')
  })

  it('keeps naming the target by its path after the tree drops the selection', async () => {
    const twins = [
      { id: 'tag-personal-2024', name: '2024', path: 'Personal/2024' },
      { id: 'tag-business-2024', name: '2024', path: 'Business/2024' },
    ]
    const report: TagMergeReport = {
      status: 'ok',
      dryRun: true,
      target: { id: 'tag-personal-2024', name: '2024', documentCount: 5 },
      sources: [{ id: 'tag-business-2024', name: '2024', documentCount: 3 }],
      documentCount: 8,
      synonyms: [],
    }
    tagApiMock.mergeTags.mockResolvedValue({ data: report })
    const wrapper = mountDialog(twins)
    await flushPromises()

    tagApiMock.mergeTags.mockResolvedValueOnce({ data: { ...report, dryRun: false } })
    button('.merge-confirm-btn')!.click()
    await flushPromises()
    // The tree clears its selection on `merged`, which empties this prop under the open result.
    await wrapper.setProps({ tags: [] })
    await flushPromises()

    expect(text('.merge-result')).toBe('Merged into Personal/2024: 8 document(s) you can see.')
  })

  it("names the target's own documents next to the ones merged in", async () => {
    mountDialog()
    await flushPromises()
    expect(text('.merge-target-count')).toBe('Invoice already carries 4 document(s) you can see.')
    expect(rows()).toEqual(['invoices: 2 document(s)', 'Bill: 3 document(s)'])
    expect(text('.merge-summary')).toBe('Afterwards 7 document(s) you can see carry Invoice.')
  })

  it('says the merge cannot be undone, that access is combined, that rules follow, and what the counts cover', async () => {
    mountDialog()
    await flushPromises()
    expect(text('.merge-irreversible')).toBe(en.ui.tag_merge.irreversible)
    expect(text('.merge-access')).toBe(en.ui.tag_merge.access)
    expect(text('.merge-rules')).toBe(en.ui.tag_merge.rules)
    expect(text('.merge-visibility')).toBe(en.ui.tag_merge.visibility)
    expect(en.ui.tag_merge.irreversible).toMatch(/cannot be undone/)
    expect(en.ui.tag_merge.access).toMatch(/other documents/)
    expect(en.ui.tag_merge.rules).toMatch(/tagging rules/)
    // The counts come from what the caller may read, while the merge re-tags every document.
    expect(en.ui.tag_merge.visibility).toMatch(/only documents you can see/)
    expect(en.ui.tag_merge.visibility).toMatch(/cannot see .* too/)
  })
})

// TEEDY-125 acceptance review: once the merge is sent it cannot be called back, so nothing on the
// dialog may look as if it could — and it must stay mounted to hand the result to the tree.
describe('TagMergeDialog — while the merge runs (TEEDY-125)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    tagApiMock.mergeTags.mockReset().mockResolvedValue({ data: PREVIEW })
  })

  function escape() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))
  }

  it('closes on Escape before the merge is sent', async () => {
    const wrapper = mountDialog(TAGS, true)
    await flushPromises()
    escape()
    await flushPromises()
    expect(wrapper.emitted('close')).toBeDefined()
  })

  it('offers no way out and no target change until the server answers', async () => {
    const wrapper = mountDialog(TAGS, true)
    await flushPromises()
    let answer: (value: unknown) => void = () => {}
    tagApiMock.mergeTags.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))

    button('.merge-confirm-btn')!.click()
    await flushPromises()
    expect(tagApiMock.mergeTags).toHaveBeenLastCalledWith(['tag-invoices', 'tag-bill'], { id: 'tag-invoice' }, false)

    expect(text('.merge-running')).toBe(en.ui.tag_merge.running)
    expect(button('.merge-close-btn')!.disabled).toBe(true)
    expect(document.body.querySelector('.p-dialog-close-button')).toBeNull()
    for (const radio of document.body.querySelectorAll<HTMLInputElement>('.merge-target-option input')) {
      expect(radio.disabled).toBe(true)
    }
    escape()
    button('.merge-close-btn')!.click()
    await flushPromises()
    expect(wrapper.emitted('close')).toBeUndefined()

    const executed = { ...PREVIEW, dryRun: false }
    answer({ data: executed })
    await flushPromises()
    expect(wrapper.emitted('merged')?.[0]?.[0]).toEqual(executed)
    expect(text('.merge-running')).toBe('')
    expect(button('.merge-close-btn')!.disabled).toBe(false)
  })

  it('keeps the dialog open when the dialog itself asks to close while the merge runs', async () => {
    const wrapper = mountDialog()
    await flushPromises()
    let answer: (value: unknown) => void = () => {}
    tagApiMock.mergeTags.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    button('.merge-confirm-btn')!.click()
    await flushPromises()

    // PrimeVue's own close(), the path every built-in way out of the dialog ends in.
    const dialog = wrapper.findComponent(Dialog)
    ;(dialog.vm as unknown as { close: () => void }).close()
    await flushPromises()
    expect(wrapper.emitted('close')).toBeUndefined()
    expect(dialog.props('visible')).toBe(true)
    expect(document.body.querySelector('.tag-merge-dialog')).not.toBeNull()

    answer({ data: { ...PREVIEW, dryRun: false } })
    await flushPromises()
    ;(dialog.vm as unknown as { close: () => void }).close()
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('refuses its own close while the merge runs, and closes once it has answered', async () => {
    const wrapper = mountDialog()
    await flushPromises()
    let answer: (value: unknown) => void = () => {}
    tagApiMock.mergeTags.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    button('.merge-confirm-btn')!.click()
    await flushPromises()

    const close = (wrapper.vm as unknown as { close: () => void }).close
    close()
    await flushPromises()
    expect(wrapper.emitted('close')).toBeUndefined()
    expect(document.body.querySelector('.tag-merge-dialog')).not.toBeNull()

    answer({ data: { ...PREVIEW, dryRun: false } })
    await flushPromises()
    close()
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('can be closed again after the server refused the merge', async () => {
    const wrapper = mountDialog()
    await flushPromises()
    tagApiMock.mergeTags.mockRejectedValueOnce({ response: { data: { type: 'SynonymInUse', message: 'refused' } } })
    button('.merge-confirm-btn')!.click()
    await flushPromises()

    const dialog = wrapper.findComponent(Dialog)
    ;(dialog.vm as unknown as { close: () => void }).close()
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('sends one merge however often the confirm is pressed while it runs', async () => {
    mountDialog()
    await flushPromises()
    let answer: (value: unknown) => void = () => {}
    tagApiMock.mergeTags.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    const confirm = button('.merge-confirm-btn')!
    confirm.click()
    await flushPromises()
    confirm.click()
    await flushPromises()
    expect(tagApiMock.mergeTags.mock.calls.filter((call) => call[2] === false)).toHaveLength(1)
    answer({ data: { ...PREVIEW, dryRun: false } })
    await flushPromises()
  })

  // A double-click lands both clicks before the page re-renders, so the button is still enabled
  // for the second one.
  it('sends one merge when the confirm is pressed twice before the page updates', async () => {
    mountDialog()
    await flushPromises()
    let answer: (value: unknown) => void = () => {}
    tagApiMock.mergeTags.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    const confirm = button('.merge-confirm-btn')!
    confirm.click()
    confirm.click()
    await flushPromises()
    expect(tagApiMock.mergeTags.mock.calls.filter((call) => call[2] === false)).toHaveLength(1)
    answer({ data: { ...PREVIEW, dryRun: false } })
    await flushPromises()
  })

  it('locks the new name and sends no second request on Enter while a merge into a new tag runs', async () => {
    mountDialog()
    await flushPromises()
    await chooseNewTarget('Receipts')
    const input = document.body.querySelector('.merge-new-name') as HTMLInputElement
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()
    expect(tagApiMock.mergeTags).toHaveBeenLastCalledWith(['tag-invoice', 'tag-invoices', 'tag-bill'], { name: 'Receipts' }, true)

    let answer: (value: unknown) => void = () => {}
    tagApiMock.mergeTags.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    button('.merge-confirm-btn')!.click()
    await flushPromises()
    const calls = tagApiMock.mergeTags.mock.calls.length
    expect(tagApiMock.mergeTags).toHaveBeenLastCalledWith(['tag-invoice', 'tag-invoices', 'tag-bill'], { name: 'Receipts' }, false)

    expect(input.disabled).toBe(true)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()
    expect(tagApiMock.mergeTags).toHaveBeenCalledTimes(calls)

    answer({ data: { ...PREVIEW, target: { id: 'tag-receipts', name: 'Receipts', documentCount: 7 }, dryRun: false } })
    await flushPromises()
    expect(text('.merge-result')).toBe('Merged into Receipts: 7 document(s) you can see.')
  })
})

// Only the preview of the target chosen last may be shown or confirmed: a slower answer for an
// earlier choice must neither stand in for it nor block it.
describe('TagMergeDialog — previews that cross a change of target', () => {
  type Deferred = { resolve: (value: unknown) => void; reject: (reason: unknown) => void }

  function pending(): Deferred {
    const deferred: Deferred = { resolve: () => {}, reject: () => {} }
    tagApiMock.mergeTags.mockImplementationOnce(
      () => new Promise((resolve, reject) => Object.assign(deferred, { resolve, reject })),
    )
    return deferred
  }

  const BILL_PREVIEW: TagMergeReport = {
    status: 'ok',
    dryRun: true,
    target: { id: 'tag-bill', name: 'Bill', documentCount: 3 },
    sources: [
      { id: 'tag-invoice', name: 'Invoice', documentCount: 4 },
      { id: 'tag-invoices', name: 'invoices', documentCount: 2 },
    ],
    documentCount: 7,
    synonyms: ['Invoice', 'invoices'],
  }

  function choose(id: string) {
    ;(document.body.querySelector(`#merge-target-${id}`) as HTMLInputElement).click()
  }

  beforeEach(() => {
    document.body.innerHTML = ''
    tagApiMock.mergeTags.mockReset().mockResolvedValue({ data: PREVIEW })
  })

  it('previews the new target even when it is chosen while an earlier preview is still out', async () => {
    const first = pending()
    mountDialog()
    await flushPromises()
    const second = pending()
    choose('tag-bill')
    await flushPromises()
    expect(tagApiMock.mergeTags).toHaveBeenLastCalledWith(['tag-invoice', 'tag-invoices'], { id: 'tag-bill' }, true)

    first.resolve({ data: PREVIEW })
    await flushPromises()
    expect(button('.merge-confirm-btn'), "the first target's answer is not the second's preview").toBeNull()
    expect(text('.merge-summary')).toBe('')

    second.resolve({ data: BILL_PREVIEW })
    await flushPromises()
    expect(text('.merge-target-count')).toBe('Bill already carries 3 document(s) you can see.')
    expect(button('.merge-confirm-btn')).not.toBeNull()
  })

  it('shows no error of a preview that was overtaken by a change of target', async () => {
    const first = pending()
    mountDialog()
    await flushPromises()
    const second = pending()
    choose('tag-bill')
    await flushPromises()

    first.reject({ response: { data: { type: 'NotFound', message: 'stale refusal' } } })
    await flushPromises()
    expect(text('.merge-error')).toBe('')

    second.resolve({ data: BILL_PREVIEW })
    await flushPromises()
    expect(text('.merge-error')).toBe('')
    expect(text('.merge-target-count')).toBe('Bill already carries 3 document(s) you can see.')
  })

  it('lets a new tag be previewed after leaving a target whose preview was still out', async () => {
    const first = pending()
    mountDialog()
    await flushPromises()
    await chooseNewTarget('Receipts')
    first.resolve({ data: PREVIEW })
    await flushPromises()

    expect(button('.merge-preview-btn')!.disabled).toBe(false)
    button('.merge-preview-btn')!.click()
    await flushPromises()
    expect(tagApiMock.mergeTags).toHaveBeenLastCalledWith(['tag-invoice', 'tag-invoices', 'tag-bill'], { name: 'Receipts' }, true)
  })

  it('still shows the refusal of the preview for the target chosen now', async () => {
    tagApiMock.mergeTags.mockRejectedValueOnce({ response: { data: { type: 'NotFound', message: 'current refusal' } } })
    mountDialog()
    await flushPromises()
    expect(text('.merge-error')).toBe('current refusal')
    expect(button('.merge-confirm-btn')).toBeNull()
  })

  it('sends one preview when the same new name is asked for again while it is out', async () => {
    mountDialog()
    await flushPromises()
    await chooseNewTarget('Receipts')
    const out = pending()
    const input = document.body.querySelector('.merge-new-name') as HTMLInputElement
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()
    expect(tagApiMock.mergeTags.mock.calls.filter((call) => 'name' in call[1])).toHaveLength(1)
    out.resolve({ data: PREVIEW })
    await flushPromises()
    expect(button('.merge-confirm-btn')).not.toBeNull()
  })

  it('shows no earlier preview after returning to a target until it is previewed afresh', async () => {
    mountDialog()
    await flushPromises()
    expect(button('.merge-confirm-btn')).not.toBeNull()

    choose('new')
    await flushPromises()
    const again = pending()
    choose('tag-invoice')
    await flushPromises()
    expect(tagApiMock.mergeTags).toHaveBeenLastCalledWith(['tag-invoices', 'tag-bill'], { id: 'tag-invoice' }, true)
    expect(button('.merge-confirm-btn'), 'the old preview of this target is not revived').toBeNull()
    expect(text('.merge-summary')).toBe('')

    again.resolve({ data: PREVIEW })
    await flushPromises()
    expect(button('.merge-confirm-btn')).not.toBeNull()
  })

  // A new tag's name is as much the target as the radio choice: editing it changes what the
  // confirm would send, so whatever was shown or asked for the name before no longer applies.
  function rename(name: string) {
    const input = document.body.querySelector('.merge-new-name') as HTMLInputElement
    input.value = name
    input.dispatchEvent(new Event('input'))
    return flushPromises()
  }

  function pressEnter() {
    const input = document.body.querySelector('.merge-new-name') as HTMLInputElement
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    return flushPromises()
  }

  const merges = () => tagApiMock.mergeTags.mock.calls.filter((call) => call[2] === false)

  it('shows no refusal of a preview for a new name that was edited while it was out', async () => {
    mountDialog()
    await flushPromises()
    await chooseNewTarget('Receipts')
    const out = pending()
    await pressEnter()
    await rename('Receipt')

    out.reject({ response: { data: { type: 'ValidationError', message: 'stale refusal' } } })
    await flushPromises()
    expect(text('.merge-error')).toBe('')
  })

  it('neither offers nor later revives the answer for a new name that was edited while it was out', async () => {
    mountDialog()
    await flushPromises()
    await chooseNewTarget('Receipts')
    const out = pending()
    await pressEnter()
    await rename('Receipt')
    expect(button('.merge-preview-btn')!.disabled, 'the edited name can be previewed at once').toBe(false)

    out.resolve({ data: PREVIEW })
    await flushPromises()
    expect(button('.merge-confirm-btn')).toBeNull()
    expect(text('.merge-summary')).toBe('')

    await rename('Receipts')
    expect(button('.merge-confirm-btn'), 'the answer that came in under the other name is not revived').toBeNull()
    expect(text('.merge-summary')).toBe('')
  })

  it('shows no earlier preview of a new name after it was edited and edited back', async () => {
    mountDialog()
    await flushPromises()
    await chooseNewTarget('Receipts')
    await pressEnter()
    expect(button('.merge-confirm-btn')).not.toBeNull()

    const calls = tagApiMock.mergeTags.mock.calls.length
    await rename('Receipt')
    await rename('Receipts')
    expect(tagApiMock.mergeTags, 'a new name is previewed on request, not while it is typed').toHaveBeenCalledTimes(calls)
    expect(button('.merge-confirm-btn'), 'the old preview of this name is not revived').toBeNull()
    expect(text('.merge-summary')).toBe('')

    const again = pending()
    await pressEnter()
    expect(button('.merge-confirm-btn')).toBeNull()
    again.resolve({ data: PREVIEW })
    await flushPromises()
    expect(button('.merge-confirm-btn')).not.toBeNull()
  })

  it('offers no confirm while the preview of the same new name is asked for again', async () => {
    mountDialog()
    await flushPromises()
    await chooseNewTarget('Receipts')
    await pressEnter()
    expect(button('.merge-confirm-btn')!.disabled).toBe(false)

    const again = pending()
    await pressEnter()
    expect(tagApiMock.mergeTags.mock.calls.filter((call) => call[2] === true && 'name' in call[1])).toHaveLength(2)
    expect(button('.merge-confirm-btn')?.disabled ?? true, 'no confirm until the fresh answer is in').toBe(true)
    expect(text('.merge-summary'), 'the counts being refreshed are not shown as current').toBe('')
    button('.merge-confirm-btn')?.click()
    await flushPromises()
    expect(merges()).toHaveLength(0)

    again.resolve({ data: PREVIEW })
    await flushPromises()
    expect(button('.merge-confirm-btn')!.disabled).toBe(false)
    expect(text('.merge-summary')).not.toBe('')
  })

  it('keeps the preview of a new name when only spaces around it change', async () => {
    mountDialog()
    await flushPromises()
    await chooseNewTarget('Receipts')
    await pressEnter()
    const calls = tagApiMock.mergeTags.mock.calls.length

    await rename('Receipts ')
    expect(button('.merge-confirm-btn')?.disabled, 'the request sent would be the same').toBe(false)
    expect(tagApiMock.mergeTags).toHaveBeenCalledTimes(calls)
  })

  it('shows the refusal of a preview asked for again and offers no confirm on the earlier counts', async () => {
    mountDialog()
    await flushPromises()
    await chooseNewTarget('Receipts')
    await pressEnter()
    const again = pending()
    await pressEnter()

    again.reject({ response: { data: { type: 'ValidationError', message: 'refused now' } } })
    await flushPromises()
    expect(text('.merge-error')).toBe('refused now')
    expect(button('.merge-confirm-btn')).toBeNull()
    expect(text('.merge-summary')).toBe('')
  })

  it('sends one refresh when the same new name is asked for twice after its preview', async () => {
    mountDialog()
    await flushPromises()
    await chooseNewTarget('Receipts')
    await pressEnter()
    const again = pending()
    await pressEnter()
    await pressEnter()
    expect(tagApiMock.mergeTags.mock.calls.filter((call) => 'name' in call[1])).toHaveLength(2)

    again.resolve({ data: PREVIEW })
    await flushPromises()
    expect(button('.merge-confirm-btn')!.disabled).toBe(false)
  })

  // Two input events, or an edit and its Enter, can land before the page re-renders: a paste, an
  // input method committing text, an autofill. Each must count on its own, not only their net effect.
  function typeNow(name: string) {
    const input = document.body.querySelector('.merge-new-name') as HTMLInputElement
    input.value = name
    input.dispatchEvent(new Event('input'))
  }

  it('shows no earlier preview of a new name edited away and back before the page updates', async () => {
    mountDialog()
    await flushPromises()
    await chooseNewTarget('Receipts')
    await pressEnter()
    expect(button('.merge-confirm-btn')).not.toBeNull()

    typeNow('Receipt')
    typeNow('Receipts')
    await flushPromises()
    expect(button('.merge-confirm-btn'), 'the old preview of this name is not revived').toBeNull()
    expect(text('.merge-summary')).toBe('')

    const again = pending()
    await pressEnter()
    again.resolve({ data: PREVIEW })
    await flushPromises()
    expect(button('.merge-confirm-btn')).not.toBeNull()
  })

  it('shows the preview of a new name asked for in the same moment it was typed', async () => {
    mountDialog()
    await flushPromises()
    await chooseNewTarget('Receipts')
    await pressEnter()

    const out = pending()
    typeNow('Bills')
    ;(document.body.querySelector('.merge-new-name') as HTMLInputElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    )
    await flushPromises()
    expect(tagApiMock.mergeTags).toHaveBeenLastCalledWith(['tag-invoice', 'tag-invoices', 'tag-bill'], { name: 'Bills' }, true)

    out.resolve({ data: { ...PREVIEW, target: { name: 'Bills', documentCount: 0 } } })
    await flushPromises()
    expect(text('.merge-summary'), 'the answer to the request for this very name is shown').toBe('Afterwards 7 document(s) you can see carry Bills.')
    expect(button('.merge-confirm-btn')).not.toBeNull()
  })

  it('shows the refusal of a preview asked for in the same moment its name was typed', async () => {
    mountDialog()
    await flushPromises()
    await chooseNewTarget('Receipts')
    await pressEnter()

    const out = pending()
    typeNow('Bills')
    ;(document.body.querySelector('.merge-new-name') as HTMLInputElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    )
    await flushPromises()
    out.reject({ response: { data: { type: 'ValidationError', message: 'refused for Bills' } } })
    await flushPromises()
    expect(text('.merge-error')).toBe('refused for Bills')
    expect(button('.merge-confirm-btn')).toBeNull()
  })
})
