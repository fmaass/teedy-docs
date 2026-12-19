import { flushPromises } from '@vue/test-utils'

// Unit-test access to the menu on a file. The opened menu is not inside the card or the row but at the
// end of the page, so it is found through the button that controls it.

/** The button of the one file inside `scope`, a card or a row. */
export function fileMenuButton(scope: Element): HTMLButtonElement {
  const buttons = scope.querySelectorAll<HTMLButtonElement>('button[data-file-menu]')
  if (buttons.length !== 1) throw new Error(`expected one menu button, found ${buttons.length}`)
  return buttons[0]
}

export function openedFileMenu(scope: Element): HTMLElement | null {
  return document.getElementById(fileMenuButton(scope).getAttribute('aria-controls') ?? '')
}

/** Opens the menu of that file, or returns it when it is open already. */
export async function openFileMenu(scope: Element): Promise<HTMLElement> {
  // The menu cannot render before its page has been mounted and updated once.
  await flushPromises()
  if (!openedFileMenu(scope)) fileMenuButton(scope).click()
  await flushPromises()
  const menu = openedFileMenu(scope)
  if (!menu) throw new Error('the menu did not open')
  return menu
}

export function fileActions(menu: Element): (string | null)[] {
  return Array.from(menu.querySelectorAll('[role="menuitem"]'), (item) => item.getAttribute('aria-label'))
}

export async function chooseFileAction(scope: Element, label: string): Promise<void> {
  const menu = await openFileMenu(scope)
  const index = fileActions(menu).indexOf(label)
  if (index < 0) throw new Error(`no "${label}" among ${fileActions(menu).join(', ')}`)
  menu.querySelectorAll<HTMLElement>('[role="menuitem"] a')[index].click()
  await flushPromises()
}
