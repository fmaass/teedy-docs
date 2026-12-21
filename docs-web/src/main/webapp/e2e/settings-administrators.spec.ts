import { test, expect, request as playwrightRequest, type APIRequestContext, type CleanupFixture } from './fixtures'
import { confirmDanger, deleteUserApi, expectResponseOk, expectShell, gotoRouteReady, ROUTE_ROOT, unique } from './helpers'
import { enterNewShell } from './shell'

// The Users page says who is an administrator and why, and adds or removes direct membership in the
// seeded administrators group. The page is the same in both shells; this spec looks at it in the new one.
test.beforeEach(({ page }) => enterNewShell(page.context()))

const PASSWORD = 'Password1e2e'

interface ListedGroup {
  id: string
  name: string
}

// Found by its id: an administrator may have renamed it.
async function seededGroupName(request: APIRequestContext): Promise<string> {
  const res = await request.get('/api/group')
  await expectResponseOk(res, 'list the groups')
  const groups: ListedGroup[] = (await res.json()).groups
  const seeded = groups.find((group) => group.id === 'administrators')
  expect(seeded, 'the seeded administrators group is listed with its id').toBeDefined()
  return seeded!.name
}

// What the account can do on its next request: an administrator-only read answers 200, else 403.
// A context of its own with no cookies, so the admin session of the page cannot answer for the account.
async function adminOnlyStatus(baseURL: string, username: string, cleanup: CleanupFixture): Promise<number> {
  const theirs = await playwrightRequest.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
  cleanup.defer(`dispose the request context of ${username}`, () => theirs.dispose())
  await expectResponseOk(
    await theirs.post('/api/user/login', { form: { username, password: PASSWORD, remember: 'false' } }),
    `sign in as ${username}`,
  )
  return (await theirs.get('/api/app/config_smtp')).status()
}

test('an administrator adds somebody to the administrators group and takes it back', async ({ page, request, cleanup, baseURL }) => {
  const username = unique('helper')
  await expectResponseOk(
    await request.put('/api/user', {
      form: { username, password: PASSWORD, email: `${username}@example.com`, storage_quota: '100000000' },
    }),
    `create ${username}`,
  )
  cleanup.defer('delete the user', () => deleteUserApi(request, username))
  const group = await seededGroupName(request)

  await gotoRouteReady(page, '/#/settings/users', ROUTE_ROOT.settingsUsers)
  await expectShell(page)
  await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible()
  const row = page.getByRole('row').filter({ hasText: username })
  await expect(row.locator('.user-admin')).toHaveCount(0)
  expect(await adminOnlyStatus(baseURL!, username, cleanup)).toBe(403)

  await row.getByRole('button', { name: `Make administrator (group ${group})` }).click()
  await confirmDanger(page)
  await expect(page.getByText(`Added to group ${group}`)).toBeVisible()
  await expect(row.locator('.user-admin')).toHaveText(`Through group: ${group}`)
  expect(await adminOnlyStatus(baseURL!, username, cleanup), 'the right holds on the next request').toBe(200)

  await row.getByRole('button', { name: `Remove from group ${group}` }).click()
  await confirmDanger(page)
  await expect(page.getByText(`Removed from group ${group}`)).toBeVisible()
  await expect(row.locator('.user-admin')).toHaveCount(0)
  expect(await adminOnlyStatus(baseURL!, username, cleanup), 'the right is gone on the next request').toBe(403)
})

test('the seeded administrator is shown as one by its own role, and the guest is offered nothing', async ({ page }) => {
  await gotoRouteReady(page, '/#/settings/users', ROUTE_ROOT.settingsUsers)
  await expectShell(page)
  const adminRow = page.getByRole('row').filter({ has: page.locator('.user-name', { hasText: /^\s*admin(\s|$)/ }) })
  await expect(adminRow.locator('.user-admin')).toContainText('By own role')

  const guestRow = page.getByRole('row').filter({ has: page.locator('.user-name', { hasText: /^\s*guest(\s|$)/ }) })
  await expect(guestRow).toHaveCount(1)
  await expect(guestRow.getByRole('button', { name: /^Make administrator/ })).toHaveCount(0)
  await expect(guestRow.getByRole('button', { name: /^Remove from group/ })).toHaveCount(0)
})
