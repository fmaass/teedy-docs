#!/usr/bin/env node
// Release acceptance on a LIVE instance: a real single sign-on login works, and a saved change
// survives a reload. Nobody has to sit in front of it.
//
// It signs in as a dedicated test account through the identity provider (Authelia, password plus
// one-time code), creates one document, edits it, reloads, compares, deletes exactly that document
// and signs out. The account must be the expected one, must not be an administrator, and must have
// no documents, an empty trash and no tags: otherwise the run stops before it writes anything.
//
// USAGE
//   (cd docs-web/src/main/webapp && npm ci && npx playwright install chromium)    # once
//   TEEDY_CHECK_URL=https://docs.example.com TEEDY_CHECK_PROVIDER=https://login.example.com \
//   TEEDY_CHECK_VERSION=X.Y.Z TEEDY_CHECK_CREDENTIALS=/path/to/credentials \
//   scripts/release-login-check.mjs
//
// TEEDY_CHECK_PROVIDER is the address of the identity provider. The password and the code go to
// that address only, wherever Teedy redirects to.
//
// The credentials file belongs to the user running this, has mode 0600 and holds three lines:
//   TEEDY_CHECK_USER=...
//   TEEDY_CHECK_PASS=...
//   TEEDY_CHECK_TOTP_SECRET=...        (base32)
// and a fourth when Teedy's own user name for the account is not the login name. By default Teedy
// appends a suffix to the name it gets from the identity provider (docs.oidc_username_verbatim):
//   TEEDY_CHECK_TEEDY_USER=...         (as listed in Teedy's user settings)
//
// OUTPUT: one line per step, "ok" or "FAIL" with the reason. Exit 0 only if everything passed,
// 1 if a step failed, 2 if it refused to start.
//
// After a rejected password or code, find out why before running it again: each rejected attempt
// counts towards the lockout of the account. Leave a minute between two runs, because the identity
// provider accepts each code only once.

import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as sleepFor } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const CODE_PERIOD_MS = 30_000;
const CODE_MIN_LEFT_MS = 15_000;
const PAGE_TIMEOUT_MS = 30_000;
const RUN_TIMEOUT_MS = 5 * 60_000;
const CLEANUP_TIMEOUT_MS = 90_000;
const CREATE_SETTLE_MS = 30_000;

// The app is addressed by structure, not by label: the account's language decides the labels.
const TEEDY = {
  ssoButton: '.login-alt-actions button:has(.pi-sign-in)',
  header: '.action-bar',
  signOut: '.action-bar button:has(.pi-sign-out)',
  documentList: '.doc-list-page',
  titleField: '#edit-title',
  descriptionField: '#edit-desc .ql-editor',
  save: '.doc-edit-actions button:has(.pi-check)',
  documentView: '.doc-content-view',
  documentTitle: '.doc-header-main h1',
  description: '.doc-description',
};

// Ids that Authelia's portal gives its own form elements.
const IDP = {
  user: '#username-textfield',
  password: '#password-textfield',
  signIn: '#sign-in-button',
  codeDigits: '#otp-input input',
  otherMethods: '#methods-button',
  codeMethod: '#one-time-password-option button',
  consent: '#openid-consent-accept',
};
const PASSWORD_PATH = '/api/firstfactor';
const CODE_PATH = '/api/secondfactor/totp';
const SESSION_COOKIE = 'auth_token';
const CSRF_COOKIE = 'csrf_token';

/** A failure whose message I wrote myself. Only these messages are ever printed. */
export class CheckError extends Error {}

/**
 * Run browser work and replace whatever it throws. Playwright quotes typed values and full
 * addresses in its errors, so neither its message nor the error itself (as `cause`) goes any further.
 */
export async function during(what, action) {
  try {
    return await action();
  } catch (e) {
    if (e instanceof CheckError) throw e;
    throw new CheckError(`${e?.name === 'TimeoutError' ? 'timed out' : 'the browser reported an error'} while ${what}`);
  }
}

/** Second line of defence behind CheckError: masks every known secret in a line. */
export function redactor(values) {
  const known = new Set(values);
  const mask = (line) => [...known].sort((a, b) => b.length - a.length)
    .reduce((text, value) => text.replaceAll(value, '[hidden]'), String(line));
  mask.add = (value) => { known.add(value); };
  return mask;
}

// --- One-time code -----------------------------------------------------------------------------

export function base32Decode(secret) {
  const clean = secret.replace(/\s/g, '').replace(/=+$/, '').toUpperCase();
  if (!/^[A-Z2-7]+$/.test(clean)) throw new CheckError('TEEDY_CHECK_TOTP_SECRET is not base32');
  const bits = [...clean]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
}

/** RFC 6238: SHA1, 6 digits, 30 s. */
export function totp(secret, atMs) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(atMs / CODE_PERIOD_MS)));
  const mac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const number = mac.readUInt32BE(mac[mac.length - 1] & 0x0f) & 0x7fffffff;
  return String(number % 1_000_000).padStart(6, '0');
}

/** 0 when the current window has enough time left to type the code in, else the time to the next. */
export function msUntilFreshWindow(nowMs) {
  const left = CODE_PERIOD_MS - (nowMs % CODE_PERIOD_MS);
  return left >= CODE_MIN_LEFT_MS ? 0 : left;
}

export async function waitForFreshWindow({ now = Date.now, sleep = sleepFor } = {}) {
  // A loop, because a timer may fire a moment early, which is still inside the old window.
  for (let ms = msUntilFreshWindow(now()); ms > 0; ms = msUntilFreshWindow(now())) await sleep(ms);
}

// --- Input -------------------------------------------------------------------------------------

const CREDENTIAL_NAMES = {
  user: 'TEEDY_CHECK_USER',
  pass: 'TEEDY_CHECK_PASS',
  secret: 'TEEDY_CHECK_TOTP_SECRET',
};

/** NAME=value lines. Nothing is expanded: the file is read, never run. */
export function parseCredentials(text) {
  const found = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?(\w+)=(.*)$/.exec(line);
    if (match) found[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  const missing = Object.values(CREDENTIAL_NAMES).filter((name) => !found[name]);
  if (missing.length) throw new CheckError(`the credentials file has no value for ${missing.join(', ')}`);
  const credentials = Object.fromEntries(Object.entries(CREDENTIAL_NAMES).map(([key, name]) => [key, found[name]]));
  return { ...credentials, teedyUser: found.TEEDY_CHECK_TEEDY_USER || credentials.user };
}

export function readCredentials(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    throw new CheckError('the credentials file cannot be opened');
  }
  try {
    // Asked of the open file, so it cannot be swapped between the check and the read.
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new CheckError('the credentials file is not a regular file');
    if (stat.uid !== process.getuid()) throw new CheckError('the credentials file belongs to another user');
    if (stat.mode & 0o077) throw new CheckError('other users can access the credentials file; run chmod 600 on it');
    return parseCredentials(fs.readFileSync(fd, 'utf8'));
  } finally {
    fs.closeSync(fd);
  }
}

/** An encrypted page, or one served by this machine. */
export function isSafeToTypeInto(address) {
  const { protocol, hostname } = new URL(address);
  return protocol === 'https:' || (protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname));
}

function plainAddress(env, name) {
  let url;
  try {
    url = new URL(env[name]);
  } catch {
    throw new CheckError(`${name} is not an address`);
  }
  if (!isSafeToTypeInto(url.href) || url.username || url.password || url.search || url.hash) {
    throw new CheckError(`${name} must be a plain https address (http only on this machine)`);
  }
  return url;
}

// Each of these can print or store typed values, cookies or the keys of the connection, or move the
// browser to another machine.
const UNSAFE_ENV = ['DEBUG', 'PWDEBUG', 'npm_config_pwdebug', 'NODE_DEBUG', 'NODE_OPTIONS', 'SSLKEYLOGFILE', 'SELENIUM_REMOTE_URL'];

export function readConfig(env) {
  const missing = ['TEEDY_CHECK_URL', 'TEEDY_CHECK_PROVIDER', 'TEEDY_CHECK_VERSION', 'TEEDY_CHECK_CREDENTIALS']
    .filter((name) => !env[name]);
  if (missing.length) throw new CheckError(`not set: ${missing.join(', ')}`);
  const unsafe = UNSAFE_ENV.filter((name) => env[name]);
  if (unsafe.length) throw new CheckError(`unset ${unsafe.join(', ')}: it can expose the credentials`);

  const provider = plainAddress(env, 'TEEDY_CHECK_PROVIDER');
  if (provider.pathname !== '/') throw new CheckError('TEEDY_CHECK_PROVIDER must be an address without a path');
  return {
    base: plainAddress(env, 'TEEDY_CHECK_URL').href.replace(/\/*$/, '/'),
    provider: provider.origin,
    version: env.TEEDY_CHECK_VERSION,
    credentials: env.TEEDY_CHECK_CREDENTIALS,
  };
}

// --- Comparisons -------------------------------------------------------------------------------

/** The description editor stores non-breaking spaces where spaces were typed. */
export function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const plain = (text) => text.replaceAll('\u00a0', ' ').trim();
  return plain(a) === plain(b);
}

export function documentIdFromUrl(address) {
  return /#\/document\/view\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[/?]|$)/i.exec(address)?.[1] ?? null;
}

// --- Browser -----------------------------------------------------------------------------------

const visible = (page, selector) => page.locator(selector).first().isVisible();

/** The name of the first condition that holds, or null when none did in time. */
async function firstOf(conditions, timeoutMs) {
  const end = Date.now() + timeoutMs;
  do {
    for (const [name, holds] of Object.entries(conditions)) {
      // A page in the middle of a navigation cannot answer; it is asked again.
      if (await holds().catch(() => false)) return name;
    }
    await sleepFor(150);
  } while (Date.now() < end);
  return null;
}

const ssoFailed = (page) => async () => /#\/login\?.*error=/.test(page.url());

/** Open the app and follow it to the password form, whether it redirects by itself or offers a button. */
async function openPasswordForm(page, base) {
  await during('opening the base URL', () => page.goto(base));
  const outcomes = {
    form: () => visible(page, IDP.password),
    signedIn: () => visible(page, TEEDY.header),
    failed: ssoFailed(page),
  };
  let outcome = await firstOf(outcomes, 10_000);
  let how = 'Teedy redirected to it';
  if (!outcome && await visible(page, TEEDY.ssoButton).catch(() => false)) {
    await during('clicking the SSO button', () => page.locator(TEEDY.ssoButton).click());
    how = 'reached through the SSO button';
  }
  outcome ??= await firstOf(outcomes, PAGE_TIMEOUT_MS);
  if (outcome === 'failed') throw new CheckError('Teedy could not start the SSO login');
  if (outcome === 'signedIn') throw new CheckError('Teedy opened signed in, without asking for a login');
  if (!outcome) throw new CheckError("the identity provider's password form did not appear");
  return how;
}

/** Send a credential once and read the answer to it. */
async function submitOnce(page, path, what, send) {
  const answer = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith(path));
  answer.catch(() => {}); // `send` may fail first
  await during(`entering the ${what}`, send);
  const response = await during(`waiting for the answer to the ${what}`, () => answer);
  // The page may have moved on already and taken the body with it; the next step notices a refusal then.
  const body = await response.json().catch(() => null);
  if (response.status() === 429) throw new CheckError(`the identity provider is throttling this account (${what})`);
  if (!response.ok() || body?.status === 'KO') {
    throw new CheckError(`the identity provider rejected the ${what}; not trying again, to avoid a lockout`);
  }
}

function requireProvider(page, provider) {
  if (new URL(page.url()).origin !== provider) {
    throw new CheckError('the login form is not on the address in TEEDY_CHECK_PROVIDER; nothing was typed into it');
  }
}

/** Whatever a page does, each credential leaves this browser at most once, and only for the provider. */
async function guardCredentials(context, provider, interrupt) {
  const sent = new Set();
  const endpoint = (url) => [PASSWORD_PATH, CODE_PATH].find((path) => url.pathname.endsWith(path));
  await context.route((url) => endpoint(url) !== undefined, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const url = new URL(route.request().url());
    if (url.origin !== provider) {
      interrupt('the page tried to send a credential to another address than TEEDY_CHECK_PROVIDER; blocked');
      return route.abort();
    }
    if (sent.has(endpoint(url))) return route.abort();
    sent.add(endpoint(url));
    return route.continue();
  });
}

/** Call the API from inside the page, with its cookies and the CSRF headers the app itself sends. */
async function api(page, base, method, path) {
  return during(`calling ${method} /api/${path.replace(/[?].*/, '')}`, () => page.evaluate(async ([address, verb]) => {
    const headers = {};
    for (const [cookie, header] of [['csrf_token', 'X-Csrf-Token'], ['__Host-csrf_proxy', 'X-Csrf-Proxy']]) {
      const pair = document.cookie.split('; ').find((entry) => entry.startsWith(`${cookie}=`));
      if (pair) headers[header] = decodeURIComponent(pair.slice(cookie.length + 1));
    }
    const response = await fetch(address, { method: verb, headers, cache: 'no-store', redirect: 'manual' });
    return { status: response.status, body: await response.json().catch(() => null) };
  }, [`${base}api/${path}`, method]));
}

async function apiOk(page, base, method, path) {
  const { status, body } = await api(page, base, method, path);
  if (status !== 200 || !body) throw new CheckError(`${method} /api/${path.replace(/[?].*/, '')} answered HTTP ${status}`);
  return body;
}

/** Where a document is now: 'active', 'trash' or 'gone', and its title as long as it has one. */
async function locate(page, base, id) {
  const { status, body } = await api(page, base, 'GET', `document/${id}`);
  if (status === 200 && body?.id === id) return { place: 'active', title: body.title };
  if (status !== 404) throw new CheckError(`reading the document answered HTTP ${status}`);
  const trash = await apiOk(page, base, 'GET', 'document/trash');
  const trashed = trash.documents.find((entry) => entry.id === id);
  return trashed ? { place: 'trash', title: trashed.title } : { place: 'gone' };
}

/** Trash and permanently delete one document, by id, and only if it carries the expected title. */
async function removeDocument(page, base, { id, title }) {
  for (const [place, path, next] of [['active', `document/${id}`, 'trash'], ['trash', `document/${id}/permanent`, 'gone']]) {
    const now = await locate(page, base, id);
    if (now.place !== place) continue; // an earlier attempt got this far
    if (!sameText(now.title, title)) throw new CheckError('the document does not carry the expected title; not deleting it');
    await apiOk(page, base, 'DELETE', path);
    const { place: reached } = await locate(page, base, id);
    if (reached !== next) throw new CheckError(`after deleting from '${place}' the document is '${reached}', not '${next}'`);
  }
  const { place } = await locate(page, base, id);
  if (place !== 'gone') throw new CheckError(`the document is still there ('${place}')`);
}

/** Everything the account has, in the list and in the trash. */
async function survey(page, base) {
  const list = await apiOk(page, base, 'GET', 'document/list?limit=100');
  const trash = await apiOk(page, base, 'GET', 'document/trash');
  return { documents: [...list.documents, ...trash.documents], active: list.total, trashed: trash.total, count: list.total + trash.total };
}

/**
 * Whether Teedy accepts a session, asked from a browser context that holds nothing but its cookies.
 * Only a clear answer counts, from this address and without a redirect: GET /api/user takes the CSRF
 * token as well, and a 403 for a missing one says nothing about the session.
 */
async function isSessionAlive(browser, base, cookies) {
  const context = await during('opening a separate browser context', () => browser.newContext());
  try {
    const page = await during('asking Teedy about the session', async () => {
      await context.addCookies(cookies);
      const opened = await context.newPage();
      // A page of the same origin to ask from, without the app, which would go on to the login.
      await opened.goto(`${base}api/app`);
      return opened;
    });
    if (new URL(page.url()).origin !== new URL(base).origin) throw new CheckError('Teedy redirected the question about the session');
    const { anonymous } = await apiOk(page, base, 'GET', 'user');
    if (typeof anonymous !== 'boolean') throw new CheckError('Teedy did not say whether the session is valid');
    return !anonymous;
  } finally {
    await context.close().catch(() => {});
  }
}

/** Sign out in the app and follow it to the identity provider, which ends its own session. */
async function endSession(page, base) {
  await during('signing out', async () => {
    await page.goto(`${base}#/document`);
    await page.locator(TEEDY.documentList).waitFor();
    const [answer] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/api/user/logout')),
      page.locator(TEEDY.signOut).click(),
    ]);
    if (!answer.ok()) throw new CheckError(`signing out answered HTTP ${answer.status()}`);
  });
  // Whether the provider did end it is decided by the caller, who opens Teedy again.
  await firstOf({ teedy: () => visible(page, '.login-page'), provider: () => visible(page, IDP.password) }, 20_000);
}

const sessionCookies = async (context, base) => (await context.cookies(base))
  .filter(({ name }) => name === SESSION_COOKIE || name === CSRF_COOKIE);

/** Type the saved form away and return the id of the document that opens. */
async function saveAndOpen(page) {
  await during('clicking Save', () => page.locator(TEEDY.save).click());
  const opened = await firstOf({
    document: async () => documentIdFromUrl(page.url()) !== null && await visible(page, TEEDY.documentView),
  }, PAGE_TIMEOUT_MS);
  if (!opened) throw new CheckError('the document did not open after Save');
  return documentIdFromUrl(page.url());
}

// --- The run -----------------------------------------------------------------------------------

async function signIn({ page, base, provider, credentials, mask, step }) {
  await step('login form', async () => {
    if ((await page.context().cookies()).length !== 0) throw new CheckError('the browser did not start without cookies');
    return `started with 0 cookies; ${await openPasswordForm(page, base)}`;
  });

  await step('password', async () => {
    requireProvider(page, provider);
    await submitOnce(page, PASSWORD_PATH, 'password', async () => {
      await page.locator(IDP.user).fill(credentials.user);
      await page.locator(IDP.password).fill(credentials.pass);
      await page.locator(IDP.signIn).click();
    });
    return 'accepted on the first attempt';
  });

  await step('one-time code', async () => {
    const next = await firstOf({
      code: () => visible(page, IDP.codeDigits),
      skipped: () => visible(page, TEEDY.header),
      other: async () => await visible(page, IDP.otherMethods) && !await visible(page, IDP.codeDigits),
    }, PAGE_TIMEOUT_MS);
    if (next === 'skipped') throw new CheckError('the identity provider did not ask for a one-time code');
    if (next === 'other' && !await firstOf({ code: () => visible(page, IDP.codeDigits) }, 3_000)) {
      await during('choosing the one-time code', async () => {
        await page.locator(IDP.otherMethods).click();
        await page.locator(IDP.codeMethod).click();
        await page.locator(IDP.codeDigits).first().waitFor();
      });
    }
    if (!next) throw new CheckError('the identity provider did not ask for a one-time code in time');

    await submitOnce(page, CODE_PATH, 'one-time code', async () => {
      await page.locator(IDP.codeDigits).first().click();
      await waitForFreshWindow();
      requireProvider(page, provider); // only now: the page had time to move on
      const code = totp(credentials.secret, Date.now());
      mask.add(code);
      // The form sends itself with the last digit.
      await page.keyboard.type(code, { delay: 80 });
    });
    return 'accepted on the first attempt';
  });

  await step('back in Teedy', async () => {
    const arrived = {
      list: () => visible(page, TEEDY.documentList),
      failed: ssoFailed(page),
    };
    let outcome = await firstOf({ ...arrived, consent: () => visible(page, IDP.consent) }, PAGE_TIMEOUT_MS);
    if (outcome === 'consent') {
      await during('accepting the consent question', () => page.locator(IDP.consent).click());
      outcome = await firstOf(arrived, PAGE_TIMEOUT_MS);
    }
    if (outcome === 'failed') throw new CheckError('Teedy refused the login that the identity provider had accepted');
    if (!outcome) throw new CheckError('the document list did not open after the login');
    return 'the document list opened';
  });
}

async function checkAccount({ page, base, version, credentials, step }) {
  await step('version', async () => {
    const { current_version: served } = await apiOk(page, base, 'GET', 'app');
    if (served !== version) throw new CheckError(`expected ${version}, the instance serves ${served}`);
    return served;
  });

  await step('account', async () => {
    const user = await apiOk(page, base, 'GET', 'user');
    if (user.anonymous !== false) throw new CheckError('the session is anonymous');
    if (user.username !== credentials.teedyUser) {
      throw new CheckError('Teedy signed in another account than the expected one; nothing was written '
        + "(if Teedy's name for the account differs from the login name, set TEEDY_CHECK_TEEDY_USER)");
    }
    if (!Array.isArray(user.base_functions)) throw new CheckError('the account came without its permissions');
    if (user.base_functions.includes('ADMIN')) throw new CheckError('the account is an administrator; nothing was written');
    const { active, trashed } = await survey(page, base);
    const tags = (await apiOk(page, base, 'GET', 'tag/list')).tags?.length;
    if (active !== 0 || trashed !== 0 || tags !== 0) {
      throw new CheckError(`the account sees ${active} documents, ${trashed} in the trash and ${tags} tags instead of none; nothing was written`);
    }
    return 'the expected one, not an administrator; sees 0 documents, 0 in the trash and 0 tags';
  });
}

async function changeDocument({ page, base, created, step }) {
  await step('create', async () => {
    await during('opening the form for a new document', async () => {
      await page.goto(`${base}#/document/add`);
      await page.locator(TEEDY.titleField).fill(created.title);
    });
    created.id = await saveAndOpen(page);
    // Before the reload below, which would drop a request that is still open.
    if (!await createsSettled(created)) throw new CheckError(NO_CLEAR_ANSWER);
    return `document ${created.id}`;
  });

  await step('save and reload', async () => {
    const text = `Saved by the release login check ${randomBytes(4).toString('hex')}`;
    await during('opening the document for editing', () => page.goto(`${base}#/document/edit/${created.id}`));
    // The form is filled, and the editor replaced, once the document has been read.
    const title = page.locator(TEEDY.titleField);
    if (!await firstOf({ loaded: async () => sameText(await title.inputValue({ timeout: 1_000 }), created.title) }, PAGE_TIMEOUT_MS)) {
      throw new CheckError('the form did not load the document');
    }
    await during('writing the description', () => page.locator(TEEDY.descriptionField).fill(text));
    if (await saveAndOpen(page) !== created.id) throw new CheckError('another document opened after Save');

    await during('reloading the page', async () => {
      await page.reload();
      await page.locator(TEEDY.documentView).waitFor();
    });
    const shownTitle = await during('reading the title', () => page.locator(TEEDY.documentTitle).innerText());
    if (!sameText(shownTitle, created.title)) throw new CheckError('the page shows another title after the reload');
    if (!await visible(page, TEEDY.description)) throw new CheckError('the page shows no description after the reload');
    const shownText = await during('reading the description', () => page.locator(TEEDY.description).innerText());
    if (!sameText(shownText, text)) throw new CheckError('the page shows another description after the reload');

    const stored = await apiOk(page, base, 'GET', `document/${created.id}`);
    const storedText = await during('reading the stored description', () => page.evaluate(
      (html) => new DOMParser().parseFromString(html, 'text/html').body.textContent, stored.description ?? ''));
    if (!sameText(stored.title, created.title)) throw new CheckError('the API returns another title');
    if (!sameText(storedText, text)) throw new CheckError('the API returns another description');
    return 'title and description are the same in the page and in the API';
  });

  await step('delete', async () => {
    await removeDocument(page, base, created);
    const { count } = await survey(page, base);
    if (count !== 0) throw new CheckError(`its document is gone, but the account still has ${count} in the list and the trash`);
    created.gone = true;
    return 'trashed and permanently deleted; reading it answers 404, and the account has no documents';
  });
}

async function signOut({ browser, page, base, step }) {
  await step('sign out', async () => {
    // Only in this variable, so that the server can be asked about the session after the browser has
    // dropped the cookies. Asking before as well shows that the question tells the two states apart.
    let session = await sessionCookies(page.context(), base);
    if (!await isSessionAlive(browser, base, session)) throw new CheckError('the session does not work outside its own browser context');
    await endSession(page, base);
    const alive = await isSessionAlive(browser, base, session);
    session = null;
    if (alive) throw new CheckError('Teedy still accepts the session after the sign-out');

    const fresh = await during('opening a new page', () => page.context().newPage());
    await openPasswordForm(fresh, base);
    return 'the server ended the session; opening Teedy asks for the password again';
  });
}

/** Keep the answer to every create request. An interrupted page must not hide that one was sent. */
function watchCreates(context, created) {
  context.on('request', (request) => {
    if (request.method() !== 'PUT' || !new URL(request.url()).pathname.endsWith('/api/document')) return;
    const entry = { clear: false };
    entry.settled = request.response().then(async (response) => {
      const status = response.status();
      const body = await response.json();
      // Either the document is stored, or Teedy itself refused it (its errors carry a type). After
      // anything else, such as a timeout reported by a proxy, the document may still be stored later.
      entry.clear = status === 200 ? Boolean(body.id)
        : status >= 400 && status < 500 && ![408, 425, 429].includes(status) && typeof body.type === 'string';
    }).catch(() => {});
    created.requests.push(entry);
  });
}

/** Wait, for a limited time, for the answers to the create requests. True if all of them are clear. */
async function createsSettled(created) {
  const answers = Promise.all(created.requests.map((entry) => entry.settled));
  await Promise.race([answers, sleepFor(CREATE_SETTLE_MS, null, { ref: false })]);
  return created.requests.every((entry) => entry.clear);
}

const NO_CLEAR_ANSWER = 'a request that creates the document got no clear answer';

/**
 * After a failure: remove every document that carries this run's title, each by its id. Returns
 * what happened, or throws when something is left or may be left.
 */
async function cleanUp(context, base, created) {
  try {
    const page = await during('opening a new page', async () => {
      const opened = await context.newPage();
      await opened.goto(base);
      await opened.locator(TEEDY.header).waitFor();
      return opened;
    });
    // Without a clear answer to each request, a document may turn up later: look for some time, and
    // do not claim that nothing is left.
    const clear = created.requests.every((entry) => entry.clear);
    const end = Date.now() + CREATE_SETTLE_MS;
    let removed = 0;
    for (;;) {
      for (const { id, title } of (await survey(page, base)).documents) {
        if (!sameText(title, created.title)) continue;
        await removeDocument(page, base, { id, title: created.title });
        removed += 1;
      }
      if (clear || Date.now() >= end) break;
      await sleepFor(1_000);
    }
    const { count } = await survey(page, base);
    if (count !== 0) throw new CheckError(`${count} documents are left in the account`);
    if (!clear) throw new CheckError(`${removed} removed, but ${NO_CLEAR_ANSWER}`);
    return `${removed} removed; nothing is left`;
  } catch (e) {
    throw new CheckError(`${e instanceof CheckError ? e.message : 'unexpected error'}; ${mayBeLeft(created)}`);
  }
}

const mayBeLeft = (created) => `a document may be left on the server: ${created.id ?? 'id unknown'}, titled '${created.title}'`;

function loadChromium() {
  try {
    const require = createRequire(new URL('../docs-web/src/main/webapp/package.json', import.meta.url));
    return require('@playwright/test').chromium;
  } catch {
    throw new CheckError('Playwright is not installed; run npm ci in docs-web/src/main/webapp');
  }
}

async function main() {
  let mask = redactor([]);
  const say = (verdict, step, text) => console.log(mask(`${verdict.padEnd(4)} ${step}: ${text}`));

  let config;
  let credentials;
  let chromium;
  try {
    config = readConfig(process.env);
    credentials = readCredentials(config.credentials);
    mask = redactor(Object.values(credentials));
    base32Decode(credentials.secret);
    chromium = loadChromium();
  } catch (e) {
    say('FAIL', 'start', e instanceof CheckError ? e.message : 'unexpected error');
    return 2;
  }

  // Anything that ends the run early takes the way through the cleanup, like a failed step.
  let interrupt;
  const interrupted = new Promise((_, reject) => { interrupt = (why) => reject(new CheckError(why)); });
  interrupted.catch(() => {});
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => interrupt('interrupted'));
  for (const event of ['uncaughtException', 'unhandledRejection']) process.on(event, () => interrupt('unexpected error'));
  const timer = setTimeout(() => interrupt('the run took too long'), RUN_TIMEOUT_MS);

  const created = { title: `Release login check ${randomBytes(6).toString('hex')} - safe to delete`, id: null, requests: [], gone: false };
  let current = 'browser';
  let over = false;
  const step = async (name, action) => {
    if (over) throw new CheckError('the run is over');
    current = name;
    const result = await action();
    if (!over) say('ok', name, result);
  };

  let browser;
  let context;
  let page;
  const flow = async () => {
    await during('starting Chromium (npx playwright install chromium installs it)', async () => {
      browser = await chromium.launch({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
      context = await browser.newContext();
      context.setDefaultTimeout(PAGE_TIMEOUT_MS);
      await guardCredentials(context, config.provider, interrupt);
      watchCreates(context, created);
      page = await context.newPage();
    });
    const run = { browser, page, base: config.base, provider: config.provider, version: config.version, credentials, mask, created, step };
    await signIn(run);
    await checkAccount(run);
    await changeDocument(run);
    await signOut(run);
  };

  let exitCode = 0;
  try {
    await Promise.race([flow(), interrupted]);
  } catch (e) {
    over = true;
    exitCode = 1;
    say('FAIL', current, e instanceof CheckError ? e.message : 'unexpected error');
    // Closing the page drops a create request without stopping it on the server, so its answer comes first.
    await createsSettled(created);
    await page?.close().catch(() => {}); // ends whatever the flow still had under way
    if (created.requests.length && !created.gone) {
      try {
        const tooLong = sleepFor(CLEANUP_TIMEOUT_MS, null, { ref: false }).then(() => {
          throw new CheckError(`timed out; ${mayBeLeft(created)}`);
        });
        say('ok', 'cleanup', await Promise.race([cleanUp(context, config.base, created), tooLong]));
      } catch (problem) {
        say('FAIL', 'cleanup', problem instanceof CheckError ? problem.message : 'unexpected error');
      }
    }
    // Last, because the cleanup needs the session.
    const signedIn = context && (await sessionCookies(context, config.base).catch(() => [])).some(({ name }) => name === SESSION_COOKIE);
    if (signedIn) {
      try {
        await endSession(await during('opening a new page', () => context.newPage()), config.base);
        say('ok', 'sign out after the failure', 'done');
      } catch (problem) {
        say('FAIL', 'sign out after the failure', problem instanceof CheckError ? problem.message : 'unexpected error');
      }
    }
  } finally {
    clearTimeout(timer);
    await browser?.close().catch(() => {});
  }
  return exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exit(await main());
}
