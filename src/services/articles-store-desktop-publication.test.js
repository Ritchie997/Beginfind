const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const paths = require('../config/paths');
const originalContentDir = paths.CONTENT_DIR;
const tempContentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alltell-desktop-publication-'));
paths.CONTENT_DIR = tempContentDir;

const ftsPath = require.resolve('./articles-fts');
require.cache[ftsPath] = {
  id: ftsPath,
  filename: ftsPath,
  loaded: true,
  exports: { indexArticle: async () => {}, syncAllArticles: async () => {} }
};
const store = require('./articles-store');

test('Desktop publication marker is preserved through article updates', () => {
  const marker = '8d8dd137-8fc6-4f07-9866-e7cb730e756d';
  const created = store.createArticle({
    title: 'Offline article',
    content: { version: 1, blocks: [] },
    _desktop_publication_id: marker
  });

  assert.equal(created._desktop_publication_id, marker);
  assert.equal(store.findByDesktopPublicationId(marker).slug, created.slug);

  const updated = store.updateArticle(created.slug, {
    title: 'Updated offline article',
    _desktop_publication_id: 'cfe52ba1-f535-4d95-a0d3-cf7c80f0f3f5'
  });
  assert.equal(updated._desktop_publication_id, marker);
  assert.equal(store.findByDesktopPublicationId(marker).slug, created.slug);
  assert.equal(store.findByDesktopPublicationId('cfe52ba1-f535-4d95-a0d3-cf7c80f0f3f5'), null);
});

test.after(() => {
  store.invalidateCache();
  paths.CONTENT_DIR = originalContentDir;
  fs.rmSync(tempContentDir, { recursive: true, force: true });
});
