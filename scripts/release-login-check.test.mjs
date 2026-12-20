// Tests for the parts of scripts/release-login-check.mjs that need no browser and no server.
//
// Run: node --test scripts/release-login-check.test.mjs   (or scripts/test-release-login-check.sh)
//
// The login itself needs a live instance with single sign-on. What is tested here is what would
// cost a real account its login when wrong: the code, the moment it is typed, and the output.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CheckError, base32Decode, documentIdFromUrl, during, isSafeToTypeInto, msUntilFreshWindow,
  parseCredentials, readConfig, readCredentials, redactor, sameText, totp, waitForFreshWindow,
} from './release-login-check.mjs';

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), 'release-login-check.mjs');

// RFC 6238 gives its SHA1 seed as this text; authenticator secrets are written in base32.
const RFC_SEED = '12345678901234567890';
const base32Encode = (text) => [...Buffer.from(text)].map((byte) => byte.toString(2).padStart(8, '0')).join('')
  .match(/.{1,5}/g).map((bits) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(bits.padEnd(5, '0'), 2)]).join('');
const RFC_SECRET = base32Encode(RFC_SEED);

describe('totp', () => {
  // RFC 6238 appendix B, SHA1 column. The RFC prints eight digits; six digits are the same number
  // modulo 10^6, so they are its last six.
  for (const [seconds, eightDigits] of [
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ]) {
    test(`RFC 6238 vector at ${seconds} s`, () => {
      assert.equal(totp(RFC_SECRET, seconds * 1000), eightDigits.slice(-6));
    });
  }

  test('the code changes exactly at the window boundary', () => {
    assert.equal(totp(RFC_SECRET, 30_000), totp(RFC_SECRET, 59_999));
    assert.notEqual(totp(RFC_SECRET, 29_999), totp(RFC_SECRET, 30_000));
  });

  test('base32 is read as in RFC 4648', () => {
    assert.equal(base32Decode('MZXW6===').toString(), 'foo');
    assert.equal(base32Decode('MZXW6YTBOI======').toString(), 'foobar');
  });

  test('a secret may be written in lower case, in groups and with padding', () => {
    const grouped = `${RFC_SECRET.toLowerCase().replace(/(.{4})/g, '$1 ').trim()}====`;
    assert.deepEqual(base32Decode(grouped), Buffer.from(RFC_SEED));
  });

  test('a secret that is not base32 is refused without being repeated', () => {
    for (const bad of ['GEZDGNBV1', 'secret-value!', '']) {
      assert.throws(() => base32Decode(bad), (e) => e instanceof CheckError && (!bad || !e.message.includes(bad)));
    }
  });
});

describe('time window', () => {
  test('types at once with 15 s or more left, else waits for the next window', () => {
    assert.equal(msUntilFreshWindow(0), 0);
    assert.equal(msUntilFreshWindow(14_999), 0);
    assert.equal(msUntilFreshWindow(15_000), 0);
    assert.equal(msUntilFreshWindow(15_001), 14_999);
    assert.equal(msUntilFreshWindow(29_999), 1);
    assert.equal(msUntilFreshWindow(30_000), 0);
  });

  test('waits again when the timer fires early', async () => {
    let now = 20_000;
    const slept = [];
    await waitForFreshWindow({
      now: () => now,
      sleep: async (ms) => { slept.push(ms); now += slept.length === 1 ? ms - 3 : ms; },
    });
    assert.deepEqual(slept, [10_000, 3]);
    assert.equal(now, 30_000);
  });
});

describe('credentials file', () => {
  let dir;
  before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'login-check-test-')); });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const good = `TEEDY_CHECK_USER=someone\nTEEDY_CHECK_PASS=pass-canary\nTEEDY_CHECK_TOTP_SECRET=${RFC_SECRET}\n`;
  const write = (name, mode, text = good) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text);
    fs.chmodSync(file, mode);
    return file;
  };

  test('reads a file only its owner can read', () => {
    for (const mode of [0o600, 0o400]) {
      assert.deepEqual(readCredentials(write(`ok-${mode}`, mode)),
        { user: 'someone', pass: 'pass-canary', secret: RFC_SECRET, teedyUser: 'someone' });
    }
  });

  test('refuses every mode that lets the group or others in', () => {
    for (const mode of [0o640, 0o604, 0o620, 0o602, 0o610, 0o601, 0o644, 0o666]) {
      assert.throws(() => readCredentials(write(`bad-${mode}`, mode)), /chmod 600/, mode.toString(8));
    }
  });

  test('a link does not hide the mode of the file behind it', () => {
    const link = path.join(dir, 'link');
    fs.symlinkSync(write('open-target', 0o644), link);
    assert.throws(() => readCredentials(link), /chmod 600/);
  });

  test('refuses a missing file and a directory', () => {
    assert.throws(() => readCredentials(path.join(dir, 'absent')), CheckError);
    assert.throws(() => readCredentials(dir), CheckError);
  });

  test('names a missing or empty value, never the ones that are there', () => {
    const text = 'TEEDY_CHECK_USER=someone\nTEEDY_CHECK_PASS=\n';
    assert.throws(() => readCredentials(write('part', 0o600, text)), (e) => {
      assert.match(e.message, /TEEDY_CHECK_PASS, TEEDY_CHECK_TOTP_SECRET/);
      return !e.message.includes('someone');
    });
  });

  test('takes values literally apart from one pair of surrounding quotes', () => {
    assert.deepEqual(parseCredentials([
      '# TEEDY_CHECK_USER=comment', '', 'export TEEDY_CHECK_USER="a b"', "TEEDY_CHECK_PASS='x=#$y\"'\r",
      'TEEDY_CHECK_TOTP_SECRET="half',
    ].join('\n')), { user: 'a b', pass: 'x=#$y"', secret: '"half', teedyUser: 'a b' });
  });

  test("Teedy's own name for the account is optional and kept apart from the login name", () => {
    const { user, teedyUser } = parseCredentials(`${good}TEEDY_CHECK_TEEDY_USER=someone_0123\n`);
    assert.deepEqual({ user, teedyUser }, { user: 'someone', teedyUser: 'someone_0123' });
  });
});

describe('configuration', () => {
  const env = { TEEDY_CHECK_URL: 'https://docs.example', TEEDY_CHECK_PROVIDER: 'https://login.example', TEEDY_CHECK_VERSION: '1.2.3', TEEDY_CHECK_CREDENTIALS: '/x' };

  test('accepts a complete environment and keeps a context path', () => {
    assert.equal(readConfig(env).base, 'https://docs.example/');
    assert.equal(readConfig({ ...env, TEEDY_CHECK_URL: 'https://docs.example/teedy' }).base, 'https://docs.example/teedy/');
  });

  test('refuses each missing value by name', () => {
    for (const name of Object.keys(env)) {
      assert.throws(() => readConfig({ ...env, [name]: '' }), new RegExp(name));
    }
  });

  test('refuses an address that would send the session in the clear', () => {
    assert.throws(() => readConfig({ ...env, TEEDY_CHECK_URL: 'http://docs.example' }), CheckError);
    assert.throws(() => readConfig({ ...env, TEEDY_CHECK_URL: 'https://u:p@docs.example' }), CheckError);
    assert.throws(() => readConfig({ ...env, TEEDY_CHECK_URL: 'nonsense' }), CheckError);
  });

  test('takes the provider as a bare origin only', () => {
    assert.equal(readConfig({ ...env, TEEDY_CHECK_PROVIDER: 'https://Login.example:443/' }).provider, 'https://login.example');
    for (const bad of ['http://login.example', 'https://login.example/path', 'https://u:p@login.example', 'login.example']) {
      assert.throws(() => readConfig({ ...env, TEEDY_CHECK_PROVIDER: bad }), /TEEDY_CHECK_PROVIDER/, bad);
    }
  });

  test('refuses the switches that can expose what is typed', () => {
    for (const name of ['DEBUG', 'PWDEBUG', 'npm_config_pwdebug', 'NODE_DEBUG', 'NODE_OPTIONS', 'SSLKEYLOGFILE', 'SELENIUM_REMOTE_URL']) {
      assert.throws(() => readConfig({ ...env, [name]: 'x' }), new RegExp(`unset ${name}:`));
    }
  });

  test('an address is safe when encrypted or on this machine', () => {
    assert.equal(isSafeToTypeInto('https://login.example/?rd=x'), true);
    assert.equal(isSafeToTypeInto('http://localhost:9091/'), true);
    assert.equal(isSafeToTypeInto('http://127.0.0.1/'), true);
    assert.equal(isSafeToTypeInto('http://login.example/'), false);
    assert.equal(isSafeToTypeInto('http://localhost.evil.example/'), false);
    assert.equal(isSafeToTypeInto('about:blank'), false);
  });
});

describe('text comparison', () => {
  test('a non-breaking space counts as a space, and the ends are trimmed', () => {
    assert.equal(sameText('a\u00a0b\u00a0c d\n', 'a b c\u00a0d'), true);
  });

  test('every other difference counts', () => {
    for (const other of ['', 'a b', 'a bc', 'A b c', 'a  b c', 'a b c d', null, undefined]) {
      assert.equal(sameText(other, 'a b c'), false, String(other));
    }
    assert.equal(sameText(undefined, undefined), false);
  });
});

describe('document id', () => {
  const id = '01234567-89ab-cdef-0123-456789abcdef';

  test('comes from the address of the opened document only', () => {
    assert.equal(documentIdFromUrl(`https://docs.example/#/document/view/${id}/content`), id);
    assert.equal(documentIdFromUrl(`https://docs.example/#/document/view/${id}`), id);
    for (const hash of ['#/document', '#/document/add', `#/document/edit/${id}`, '#/document/view/edit', `#/document/view/${id}0`]) {
      assert.equal(documentIdFromUrl(`https://docs.example/${hash}`), null, hash);
    }
  });
});

describe('output', () => {
  test('a browser error never passes its own text on', async () => {
    const leaky = Object.assign(new Error('fill("pass-canary") https://x/?code=code-canary'), { name: 'TimeoutError' });
    await assert.rejects(during('filling in the form', async () => { throw leaky; }), (e) => {
      assert.equal(e.message, 'timed out while filling in the form');
      assert.equal(e.cause, undefined);
      return e instanceof CheckError && !e.stack.includes('canary');
    });
  });

  test('known secrets are masked, those added later included', () => {
    const mask = redactor(['pass.canary', 'user']);
    mask.add('123456');
    assert.equal(mask('x pass.canary user 123456 passXcanary'), 'x [hidden] [hidden] [hidden] passXcanary');
  });

  test('a refused start prints names only and does not exit 0', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'login-check-test-')), 'creds');
    try {
      fs.writeFileSync(file, 'TEEDY_CHECK_PASS=pass-canary\n', { mode: 0o644 });
      fs.chmodSync(file, 0o644);
      const run = spawnSync(process.execPath, [TOOL], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, TEEDY_CHECK_URL: 'https://docs.invalid', TEEDY_CHECK_PROVIDER: 'https://login.invalid', TEEDY_CHECK_VERSION: '1.2.3', TEEDY_CHECK_CREDENTIALS: file },
      });
      assert.equal(run.status, 2);
      assert.match(run.stdout, /^FAIL +start: .*chmod 600/);
      assert.ok(!`${run.stdout}${run.stderr}`.includes('canary'));
    } finally {
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
    }
  });
});
