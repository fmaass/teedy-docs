'use strict';

// ora throws on an unknown spinner name the moment a spinner is created, and
// main.js creates one before every network call and every upload. A name the
// installed cli-spinners no longer ships therefore crashes the importer on its
// first file, while the stdin-closed CI smoke of the binary exits before any
// spinner starts. main.js names its spinner once, in SPINNER; anything other than
// that exact form is rejected here rather than parsed, so the check cannot be
// talked around by a cleverer expression.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ora = require('ora');

const lines = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').split(/\r?\n/);

test('main.js declares SPINNER once, as a plain string ora knows', () => {
  const declarations = lines.filter((line) => /\bSPINNER\s*=/.test(line));
  assert.strictEqual(declarations.length, 1, 'SPINNER must be assigned exactly once');
  const match = /^const SPINNER = '([a-zA-Z0-9]+)';$/.exec(declarations[0]);
  assert.ok(match, `SPINNER declaration is not a plain string literal: ${declarations[0]}`);
  assert.doesNotThrow(() => ora({ text: 'check', spinner: match[1], isEnabled: false }), `unknown spinner '${match[1]}'`);
});

test('every spinner option in main.js is exactly `spinner: SPINNER`', () => {
  const optionLines = [];
  lines.forEach((line, index) => {
    if (/["']?\bspinner["']?\s*:/.test(line)) optionLines.push(index);
  });
  assert.ok(optionLines.length > 0, 'no spinner option found in main.js');

  for (const index of optionLines) {
    const line = lines[index];
    const exact = /^\s*spinner: SPINNER(,?)$/.exec(line);
    assert.ok(exact, `main.js:${index + 1} is not exactly \`spinner: SPINNER\`: ${line.trim()}`);
    // Without a trailing comma the option must close the object on the next line,
    // so nothing can continue the expression there.
    if (exact[1] === '') {
      assert.match(lines[index + 1] || '', /^\s*\}/, `main.js:${index + 2} must close the ora options`);
    }
  }
});
