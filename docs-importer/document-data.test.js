'use strict';

// Tags confer permissions in Teedy, so a disabled "add tags from file name"
// setting that still sends the matched tags widens access. The Docker entrypoint
// writes TEEDY_ADDTAGS into a quoted YAML scalar, so the setting arrives as the
// string 'false', which is truthy.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const qs = require('node:querystring');

const { buildDocumentData } = require('./document-data');

// main.js sends this exact serialization; an empty `tags=` makes the server
// answer 400 TagNotFound, so the assertions look at the wire form.
const body = (data) => new URLSearchParams(qs.stringify(data));

const base = {
  file: '/import/sub/invoice #Team.pdf',
  filename: 'invoice .pdf',
  lang: 'eng',
  tag: '',
  foundtags: ['team-tag-id']
};

// The same js-yaml copy the preferences package parses the settings file with.
const yaml = require(require.resolve('js-yaml', { paths: [path.dirname(require.resolve('preferences'))] }));
const addtagsFromDockerEnv = (value) => {
  const template = fs.readFileSync(path.join(__dirname, 'pref'), 'utf8');
  return yaml.safeLoad(template.replace('env2', value)).importer.addtags;
};

for (const off of [false, 'false', 'FALSE', ' False ', undefined, '', 'no']) {
  test(`addtags ${JSON.stringify(off)} sends no file-name tags`, () => {
    const data = buildDocumentData({ ...base, addtags: off });
    assert.strictEqual(body(data).has('tags'), false);
    assert.strictEqual(data.title, 'invoice #Team.pdf');
  });
}

test('addtags off with an unset import tag sends no tags parameter', () => {
  assert.strictEqual(body(buildDocumentData({ ...base, addtags: false, tag: undefined })).has('tags'), false);
});

test('addtags off keeps only the configured import tag', () => {
  const data = buildDocumentData({ ...base, addtags: 'false', tag: 'import-tag-id' });
  assert.deepStrictEqual(body(data).getAll('tags'), ['import-tag-id']);
});

for (const on of [true, 'true', 'TRUE', ' True ']) {
  test(`addtags ${JSON.stringify(on)} sends the file-name tags`, () => {
    const data = buildDocumentData({ ...base, addtags: on });
    assert.deepStrictEqual(body(data).getAll('tags'), ['team-tag-id']);
    assert.strictEqual(data.title, 'invoice .pdf');
  });
}

test('TEEDY_ADDTAGS=false through the Docker settings template disables tags', () => {
  const addtags = addtagsFromDockerEnv('false');
  assert.strictEqual(addtags, 'false', 'the template no longer quotes the value; revisit this test');
  assert.strictEqual(body(buildDocumentData({ ...base, addtags })).has('tags'), false);
});

test('TEEDY_ADDTAGS=true through the Docker settings template enables tags', () => {
  const addtags = addtagsFromDockerEnv('true');
  assert.deepStrictEqual(body(buildDocumentData({ ...base, addtags })).getAll('tags'), ['team-tag-id']);
});
