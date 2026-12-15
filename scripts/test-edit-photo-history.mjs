import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

process.env.OPENAI_API_KEY = 'test-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service';
const require = createRequire(import.meta.url);
const handler = require('../server/edit-photo.js');
const id = 'a6a05000-1111-4111-8111-eeeeeeeeeeee';

function response() {
  return {
    code: 200, body: null, headers: {},
    status(code) { this.code = code; return this; },
    json(data) { this.body = data; return this; },
    setHeader(key, value) { this.headers[key] = value; },
  };
}

test('records the edited image and success only after the source and result are saved', async () => {
  const calls = [];
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    calls.push({ path, method: options.method || 'GET', body: options.body });
    if (path.endsWith('/auth/v1/user')) return new Response(JSON.stringify({ id: 'owner' }));
    if (path.includes('/profiles?')) return new Response(JSON.stringify([{ role: 'user' }]));
    if (path.includes('/photo_edit_attempts?') && options.headers?.Prefer === 'return=representation') {
      assert.match(path, /created_by=eq.owner&status=eq.pending/);
      return new Response(JSON.stringify([{ id, prompt: 'Сделать светлее', source_path: `${id}/source.jpg` }]));
    }
    if (path.includes('/object/authenticated/photo-edit-attempts/')) return new Response(jpeg);
    if (path.includes('/images/edits')) {
      const input = JSON.parse(options.body);
      assert.match(input.prompt, /Сделать светлее/);
      assert.match(input.images[0].image_url, /^data:image\/jpeg;base64,/);
      return new Response(JSON.stringify({ data: [{ b64_json: jpeg.toString('base64') }] }));
    }
    if (path.includes('/object/photo-edit-attempts/')) {
      assert.equal(options.method, 'POST');
      assert.deepEqual(Buffer.from(options.body), jpeg);
      return new Response('{}');
    }
    if (path.includes('www.cbr.ru')) return new Response('<ValCurs><Valute ID="R01235"><Nominal>1</Nominal><Value>80,00</Value></Valute></ValCurs>');
    if (path.includes('/photo_edit_attempts?') && options.method === 'PATCH') return new Response('{}');
    throw new Error(`Unexpected request: ${path}`);
  };
  try {
    const res = response();
    await handler({ method: 'POST', headers: { authorization: 'Bearer test-user' }, body: { attemptId: id } }, res);
    assert.equal(res.code, 200);
    assert.equal(res.body.resultPath, `${id}/result.jpg`);
    const savedImage = calls.findIndex(call => call.path.endsWith(`${id}/result.jpg`) && call.method === 'POST');
    const savedStatus = calls.findIndex(call => call.path.includes('/photo_edit_attempts?') && JSON.parse(call.body || '{}').status === 'success');
    assert.ok(savedImage >= 0 && savedStatus > savedImage);
  } finally { globalThis.fetch = oldFetch; }
});

test('rejects roles without access before reading or editing stored photos', async () => {
  const oldFetch = globalThis.fetch;
  const paths = [];
  globalThis.fetch = async url => {
    paths.push(String(url));
    if (String(url).endsWith('/auth/v1/user')) return new Response(JSON.stringify({ id: 'limited' }));
    if (String(url).includes('/profiles?')) return new Response(JSON.stringify([{ role: 'user_lite' }]));
    throw new Error('Should not access an attempt or image');
  };
  try {
    const res = response();
    await handler({ method: 'POST', headers: { authorization: 'Bearer test-user' }, body: { attemptId: id } }, res);
    assert.equal(res.code, 403);
    assert.equal(paths.length, 2);
  } finally { globalThis.fetch = oldFetch; }
});

test('failed generation is saved as an unsuccessful attempt', async () => {
  const oldFetch = globalThis.fetch;
  const patches = [];
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.endsWith('/auth/v1/user')) return new Response(JSON.stringify({ id: 'owner' }));
    if (path.includes('/profiles?')) return new Response(JSON.stringify([{ role: 'admin' }]));
    if (path.includes('/photo_edit_attempts?') && options.headers?.Prefer) {
      return new Response(JSON.stringify([{ id, prompt: 'Исправить', source_path: `${id}/source.jpg` }]));
    }
    if (path.includes('/object/authenticated/')) return new Response(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    if (path.includes('/images/edits')) return new Response('bad gateway', { status: 502 });
    if (path.includes('/photo_edit_attempts?') && options.method === 'PATCH') {
      patches.push(JSON.parse(options.body)); return new Response('{}');
    }
    throw new Error(`Unexpected request: ${path}`);
  };
  try {
    const res = response();
    await handler({ method: 'POST', headers: { authorization: 'Bearer test-user' }, body: { attemptId: id } }, res);
    assert.equal(res.code, 502);
    assert.equal(patches[0].status, 'error');
    assert.ok(patches[0].completed_at);
  } finally { globalThis.fetch = oldFetch; }
});

test('history displays five columns and is readable by both full roles', async () => {
  const [html, sql] = await Promise.all([
    readFile(new URL('../index.html', import.meta.url), 'utf8'),
    readFile(new URL('../sql/photo_edit_attempts.sql', import.meta.url), 'utf8'),
  ]);
  assert.match(html, /id="editPhotoHistoryBody"/);
  assert.match(html, /<th>Дата и время<\/th><th>Исходное фото<\/th><th>Задание<\/th><th>Результат<\/th><th>Статус<\/th>/);
  assert.match(sql, /photo_edit_attempts_read[\s\S]*?current_app_role\(\)\) in \('admin', 'user'\)/);
  const { state } = await import('../js/state.js');
  const { canAccessSection, isSectionHiddenFromNav } = await import('../js/roles.js');
  for (const role of ['admin', 'user']) {
    state.currentRole = role;
    assert.equal(canAccessSection('edit-photo'), true);
    assert.equal(isSectionHiddenFromNav('edit-photo'), false);
  }
  for (const role of ['user_lite', 'user_shop']) {
    state.currentRole = role;
    assert.equal(canAccessSection('edit-photo'), false);
    assert.equal(isSectionHiddenFromNav('edit-photo'), true);
  }
});
