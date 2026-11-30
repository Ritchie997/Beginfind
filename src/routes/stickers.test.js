require('../config/env');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { Socket } = require('node:net');
const express = require('express');
const vm = require('node:vm');
const { stickersDb } = require('../db/connections');
const stickersRoutes = require('./stickers.routes');
const { createPagesRouter } = require('./pages.routes');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', stickersRoutes);
  app.use(createPagesRouter());
  return app;
}

function callApi(app, method, url, body, customHeaders = {}) {
  return new Promise((resolve) => {
    const payload = body !== undefined ? JSON.stringify(body) : '';
    const socket = new Socket();
    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(payload),
      ...customHeaders
    };
    const res = new http.ServerResponse(req);
    let resBody = '';
    res.write = (chunk) => { if (chunk) resBody += chunk; };
    res.end = (chunk) => {
      if (chunk) resBody += chunk;
      socket.destroy();
      let parsed = {};
      try { parsed = JSON.parse(resBody); } catch (_) {}
      resolve({ status: res.statusCode, body: parsed, rawBody: resBody });
    };
    app(req, res);
    if (payload) req.push(payload);
    req.push(null);
  });
}

test('GET /api/stickers/catalog returns approved sticker packs for unauthenticated guest', async () => {
  const app = createApp();
  const res = await callApi(app, 'GET', '/api/stickers/catalog');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body));
  res.body.forEach((pack) => {
    assert.equal(pack.status, 'approved');
    assert.equal(pack.subscribed, false);
    assert.equal(pack.isOwn, false);
  });
});

test('GET /stickers serves public stickers.html page', async () => {
  const app = createApp();
  const res = await callApi(app, 'GET', '/stickers');
  assert.equal(res.status, 200);
  assert.match(res.rawBody, /data-page="stickers"/);
  assert.match(res.rawBody, /sticker-pack-view\.js/);
  assert.match(res.rawBody, /sticker-store\.js/);
  assert.doesNotMatch(res.rawBody, /id="stickersCreateModal"/);
  assert.doesNotMatch(res.rawBody, /id="stickersCreateForm"/);
  assert.match(res.rawBody, /id="stickersMineGrid"/);
  assert.match(res.rawBody, /id="stickersManageModal"/);
  assert.match(res.rawBody, /id="stickersManageUploadBtn"/);
  assert.match(res.rawBody, /id="stickersManagePackTitle"/);
  assert.match(res.rawBody, /id="stickersManagePackDescription"/);
  assert.match(res.rawBody, /site\/stickers-client\.js/);
});

test('admin sticker manager uses the pack modal for creation and inline details', () => {
  const adminHtmlPath = path.resolve(__dirname, '../../public/views/stickers.html');
  const adminHtml = fs.readFileSync(adminHtmlPath, 'utf8');
  const adminClient = fs.readFileSync(path.resolve(__dirname, '../../public/stickers-manager.js'), 'utf8');
  assert.doesNotMatch(adminHtml, /id="stickersCreateModal"/);
  assert.match(adminHtml, /id="stickersPackDetails"/);
  assert.match(adminHtml, /id="stickersPackEditTitle"/);
  assert.match(adminHtml, /id="stickersPackEditDescription"/);
  assert.match(adminHtml, /id="stickersPackSaveDetailsBtn"/);
  assert.doesNotMatch(adminClient, /prompt\('Новое название набора'/);
  assert.doesNotMatch(adminClient, /prompt\('Описание набора/);
});

test('public stickers page creates a draft and uploads a sticker in one modal', async () => {
  const elements = {};
  const makeElement = (id) => {
    if (!elements[id]) {
      elements[id] = {
        id,
        hidden: ['stickersMineGrid', 'stickersMineCountBadge', 'stickersManageModal'].includes(id),
        value: '',
        textContent: '',
        innerHTML: '',
        dataset: {},
        handlers: {},
        classList: { toggle() {} },
        addEventListener(type, callback) { this.handlers[type] = callback; },
        removeEventListener() {},
        setAttribute(name, value) { this[name] = value; },
        querySelectorAll() { return []; },
        focus() {}
      };
    }
    return elements[id];
  };
  const allChip = makeElement('allChip');
  allChip.dataset.filter = 'all';
  const ownChip = makeElement('ownChip');
  ownChip.dataset.filter = 'own';
  const document = {
    readyState: 'complete',
    body: { dataset: { page: 'stickers' } },
    addEventListener() {},
    getElementById: makeElement,
    querySelector(selector) {
      return selector === '.stickers-status-line' ? makeElement('statusLine') : ownChip;
    },
    querySelectorAll() { return [allChip, ownChip]; }
  };
  const requests = [];
  const uploadedFields = [];
  let successMessage;
  class TestFormData {
    append(name, value) { uploadedFields.push([name, value]); }
  }
  const window = {
    authManager: { getToken: () => 'user-token' },
    stickerStore: { mountPage() {}, setFilter() {}, refresh() {} },
    addEventListener() {},
    removeEventListener() {},
    showMessageOnPage(message, type) { successMessage = { message, type }; },
    setTimeout,
    clearTimeout,
    location: { assign() {} }
  };
  const context = vm.createContext({
    document,
    window,
    FormData: TestFormData,
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (url === '/api/stickers/packs' && options.method === 'POST') {
        return { ok: true, status: 201, json: async () => ({ id: 42 }) };
      }
      if (url.endsWith('/stickers') && options.method === 'POST') {
        return { ok: true, status: 201, json: async () => ({ id: 21, alias: 'wave' }) };
      }
      const body = url.endsWith('/mine')
        ? [{ id: 42, title: 'Мой черновик', description: 'Описание', status: 'draft', stickersCount: 0, stickers: [] }]
        : { id: 42, title: 'Мой черновик', description: 'Описание', slug: 'my-draft', status: 'draft', isOwn: true, stickers: [] };
      return { ok: true, status: 200, json: async () => body };
    }
  });
  const clientPath = path.resolve(__dirname, '../../public/site/stickers-client.js');
  vm.runInContext(fs.readFileSync(clientPath, 'utf8'), context);

  makeElement('stickersHeroCreateBtn').handlers.click({ preventDefault() {} });
  assert.equal(makeElement('stickersManageModal').hidden, false);
  assert.equal(makeElement('stickersManageUpload').hidden, true);
  makeElement('stickersManagePackTitle').value = 'Мой черновик';
  makeElement('stickersManagePackDescription').value = 'Описание';
  await makeElement('stickersManageSaveDetails').handlers.click();

  assert.deepEqual(requests.slice(0, 3).map((request) => request.url), [
    '/api/stickers/packs',
    '/api/stickers/mine',
    '/api/stickers/packs/42'
  ]);
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    title: 'Мой черновик',
    description: 'Описание'
  });
  assert.equal(requests[0].options.headers.Authorization, 'Bearer user-token');
  assert.equal(makeElement('stickersMineGrid').hidden, false);
  assert.equal(makeElement('stickersManageModal').hidden, false);
  assert.equal(makeElement('stickersManageTitle').textContent, 'Мой черновик');
  assert.match(makeElement('stickersManageFooter').innerHTML, /data-manage-action="publish"/);
  assert.equal(makeElement('stickersManageUpload').hidden, false);
  assert.equal(successMessage.type, 'success');

  const file = { name: 'wave.png', size: 1024 };
  makeElement('stickersManageFile').files = [file];
  makeElement('stickersManageModal').handlers.change({ target: makeElement('stickersManageFile') });
  makeElement('stickersManageAlias').value = 'wave';
  await makeElement('stickersManageUploadBtn').handlers.click();

  assert.equal(requests[3].url, '/api/stickers/packs/42/stickers');
  assert.deepEqual(uploadedFields, [['sticker', file], ['alias', 'wave']]);
  assert.equal(requests[4].url, '/api/stickers/packs/42');
  assert.equal(requests[5].url, '/api/stickers/mine');

  makeElement('stickersManagePackTitle').value = 'Новое название';
  makeElement('stickersManagePackDescription').value = 'Обновлённое описание';
  await makeElement('stickersManageSaveDetails').handlers.click();

  assert.equal(requests[6].url, '/api/stickers/packs/42');
  assert.equal(requests[6].options.method, 'PUT');
  assert.deepEqual(JSON.parse(requests[6].options.body), {
    title: 'Новое название',
    description: 'Обновлённое описание'
  });
  assert.equal(requests[7].url, '/api/stickers/packs/42');
  assert.equal(requests[8].url, '/api/stickers/mine');
});

test('GET /api/stickers/packs/:id allows guest viewing of approved pack and denies draft', async () => {
  const app = createApp();
  // Insert a test approved pack and a test draft pack
  const packIdApproved = await new Promise((resolve, reject) => {
    stickersDb.run(
      "INSERT INTO sticker_packs (slug, title, author_id, author_name, status) VALUES ('test-approved-pack', 'Test Approved', 99999, 'Tester', 'approved')",
      function (err) { if (err) reject(err); else resolve(this.lastID); }
    );
  });
  const packIdDraft = await new Promise((resolve, reject) => {
    stickersDb.run(
      "INSERT INTO sticker_packs (slug, title, author_id, author_name, status) VALUES ('test-draft-pack', 'Test Draft', 99999, 'Tester', 'draft')",
      function (err) { if (err) reject(err); else resolve(this.lastID); }
    );
  });

  try {
    const resApproved = await callApi(app, 'GET', `/api/stickers/packs/${packIdApproved}`);
    assert.equal(resApproved.status, 200);
    assert.equal(resApproved.body.title, 'Test Approved');
    assert.equal(resApproved.body.status, 'approved');
    assert.equal(resApproved.body.subscribed, false);

    const resDraft = await callApi(app, 'GET', `/api/stickers/packs/${packIdDraft}`);
    assert.equal(resDraft.status, 403);
  } finally {
    await new Promise((resolve) => {
      stickersDb.run("DELETE FROM sticker_packs WHERE id IN (?, ?)", [packIdApproved, packIdDraft], () => resolve());
    });
  }
});
