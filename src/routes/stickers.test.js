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
  assert.match(res.rawBody, /id="stickersCreateModal"/);
  assert.match(res.rawBody, /id="stickersCreateForm"/);
  assert.match(res.rawBody, /id="stickersMineGrid"/);
  assert.match(res.rawBody, /id="stickersManageModal"/);
  assert.match(res.rawBody, /id="stickersManageUploadBtn"/);
  assert.match(res.rawBody, /site\/stickers-client\.js/);
});

test('public stickers create button opens a modal and submits without admin navigation', async () => {
  const listeners = {};
  const modal = {
    hidden: true,
    setAttribute(name, value) { this[name] = value; }
  };
  const elements = {
    stickersHeroCreateBtn: { focus() {} },
    stickersCreateModal: modal,
    stickersCreateForm: { id: 'stickersCreateForm', reset() {} },
    stickersCreateError: { hidden: true, textContent: '' },
    stickersCreateTitle: { value: 'Мой набор', focus() {} },
    stickersCreateDescription: { value: 'Описание' },
    stickersCreateSubmitBtn: { disabled: false, textContent: 'Создать' }
  };
  const document = {
    readyState: 'loading',
    body: { dataset: { page: 'stickers' }, appendChild() {} },
    addEventListener(type, callback) { listeners[type] = callback; },
    getElementById(id) { return elements[id] || null; }
  };
  let request;
  let successMessage;
  let openedPackId;
  const window = {
    authManager: { getToken: () => 'user-token' },
    SiteStickers: { async showMineAndOpen(packId) { openedPackId = packId; } },
    addEventListener() {},
    showMessageOnPage(message, type) { successMessage = { message, type }; },
    location: { assign(url) { this.href = url; } }
  };
  const context = vm.createContext({
    document,
    window,
    fetch: async (url, options) => {
      request = { url, options };
      return { status: 201, ok: true, json: async () => ({ id: 42 }) };
    }
  });
  const clientPath = path.resolve(__dirname, '../../public/site/stickers-client.js');
  vm.runInContext(fs.readFileSync(clientPath, 'utf8'), context);
  window.SiteStickers.showMineAndOpen = async (packId) => { openedPackId = packId; };

  listeners.click({
    target: { id: '', closest: (selector) => selector === '#stickersHeroCreateBtn' ? elements.stickersHeroCreateBtn : null },
    preventDefault() {}
  });
  assert.equal(modal.hidden, false);

  await listeners.submit({
    target: elements.stickersCreateForm,
    preventDefault() {}
  });
  assert.equal(request.url, '/api/stickers/packs');
  assert.equal(request.options.headers.Authorization, 'Bearer user-token');
  assert.deepEqual(JSON.parse(request.options.body), { title: 'Мой набор', description: 'Описание' });
  assert.equal(modal.hidden, true);
  assert.equal(successMessage.type, 'success');
  assert.equal(openedPackId, 42);
  assert.equal(window.location.href, undefined);
});

test('public stickers page opens the new draft in its own management modal', async () => {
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
  class TestFormData {
    append(name, value) { uploadedFields.push([name, value]); }
  }
  const window = {
    authManager: { getToken: () => 'user-token' },
    stickerStore: { mountPage() {}, setFilter() {}, refresh() {} },
    addEventListener() {},
    removeEventListener() {},
    showMessageOnPage() {},
    setTimeout,
    clearTimeout,
    location: { assign() {} }
  };
  const context = vm.createContext({
    document,
    window,
    FormData: TestFormData,
    fetch: async (url, options) => {
      requests.push(url);
      if (url.endsWith('/stickers') && options.method === 'POST') {
        return { ok: true, status: 201, json: async () => ({ id: 21, alias: 'wave' }) };
      }
      const body = url.endsWith('/mine')
        ? [{ id: 7, title: 'Мой черновик', description: '', status: 'draft', stickersCount: 0, stickers: [] }]
        : { id: 7, title: 'Мой черновик', description: '', slug: 'my-draft', status: 'draft', isOwn: true, stickers: [] };
      return { ok: true, status: 200, json: async () => body };
    }
  });
  const clientPath = path.resolve(__dirname, '../../public/site/stickers-client.js');
  vm.runInContext(fs.readFileSync(clientPath, 'utf8'), context);

  await window.SiteStickers.showMineAndOpen(7);

  assert.deepEqual(requests, ['/api/stickers/mine', '/api/stickers/packs/7']);
  assert.equal(makeElement('stickersMineGrid').hidden, false);
  assert.equal(makeElement('stickersManageModal').hidden, false);
  assert.equal(makeElement('stickersManageTitle').textContent, 'Мой черновик');
  assert.match(makeElement('stickersManageFooter').innerHTML, /data-manage-action="publish"/);
  assert.equal(makeElement('stickersManageUpload').hidden, false);

  const file = { name: 'wave.png', size: 1024 };
  makeElement('stickersManageFile').files = [file];
  makeElement('stickersManageModal').handlers.change({ target: makeElement('stickersManageFile') });
  makeElement('stickersManageAlias').value = 'wave';
  await makeElement('stickersManageUploadBtn').handlers.click();

  assert.equal(requests[2], '/api/stickers/packs/7/stickers');
  assert.deepEqual(uploadedFields, [['sticker', file], ['alias', 'wave']]);
  assert.equal(requests[3], '/api/stickers/packs/7');
  assert.equal(requests[4], '/api/stickers/mine');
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
