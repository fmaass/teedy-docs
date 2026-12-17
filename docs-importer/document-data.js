'use strict';

// The Docker entrypoint writes TEEDY_ADDTAGS into a quoted YAML scalar, so the
// setting can arrive as the string 'false', which is truthy. Tags confer
// permissions, so anything that is not clearly true counts as false.
const toBoolean = (value) => {
  if (typeof value === 'boolean') {
    return value;
  }
  return typeof value === 'string' && value.trim().toLowerCase() === 'true';
};

// Builds the form body for PUT /api/document from the importer settings and the
// tags matched in the file name.
const buildDocumentData = ({ addtags, file, filename, lang, tag, foundtags }) => {
  if (toBoolean(addtags)) {
    return {
      title: filename,
      language: lang || 'eng',
      tags: foundtags
    };
  }
  const data = {
    title: file.replace(/^.*[\\\/]/, '').substring(0, 100),
    language: lang || 'eng'
  };
  // querystring turns an undefined value into an empty `tags=`, which the server
  // rejects with TagNotFound, so the key is left out when no import tag is set.
  if (tag) {
    data.tags = tag;
  }
  return data;
};

module.exports = { buildDocumentData, toBoolean };
