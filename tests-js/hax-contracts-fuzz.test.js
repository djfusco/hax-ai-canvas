'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const Ajv2020 = require('ajv/dist/2020').default;
const addFormats = require('ajv-formats');
const fc = require('fast-check');
const { ORIGIN, message, flush, harness } = require('./helpers/hax-handoff-harness.cjs');
const { course, zip, site } = require('./helpers/hax-zip.cjs');
const preflight = require('../python/app/static/hax-zip-preflight.js');
const { fuzzConfig } = require('./helpers/fuzz-config.cjs');
const root = path.resolve(__dirname, '..');
const vendor = path.join(root, 'python/app/static/vendor');
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
const schema = name => JSON.parse(fs.readFileSync(path.join(vendor, 'kit-schema', name + '.schema.json')));
ajv.addSchema(schema('lineage'));
const supplierSchema = ajv.compile(schema('kit-supplier'));
const handoffSchema = ajv.compile(schema('handoff-message'));
const fuzz = fuzzConfig({ defaultSeed: 20261218 });
const blob = content => new Blob([content], { type: 'application/zip' });

test('arbitrary attribution settings never crash validation or assign a license without permission', () => {
  const fields = fc.oneof(fc.jsonValue(), fc.record({
    author: fc.string({ maxLength: 220 }),
    license: fc.constantFrom('', 'CC-BY-4.0', 'CC-BY-SA-4.0', 'CC0-1.0', 'all-rights-reserved', 'invented'),
    source: fc.oneof(fc.webUrl(), fc.constant('javascript:alert(1)'), fc.string({ maxLength: 100 })),
    rights_confirmed: fc.oneof(fc.boolean(), fc.jsonValue()),
  }));
  fc.assert(fc.property(fc.array(fields, { minLength: 1, maxLength: 10 }), values => {
    const results = JSON.parse(execFileSync(process.env.PYTHON || 'python3', ['-c', `
import json,sys
sys.path.insert(0,"python")
from course_export_settings import validate
out=[]
for item in json.load(sys.stdin):
    try:
        out.append({"ok":True,"value":validate(item)})
    except ValueError:
        out.append({"ok":False})
print(json.dumps(out))
`], { cwd: root, input: JSON.stringify(values), encoding: 'utf8' }));
    for (const result of results.filter(r => r.ok)) {
      const value = result.value;
      assert.deepEqual(Object.keys(value).sort(), ['author', 'license', 'rights_confirmed', 'source']);
      assert.equal(typeof value.rights_confirmed, 'boolean');
      if (value.license) assert.ok(value.rights_confirmed && value.author);
      if (value.source) assert.match(value.source, /^https?:\/\//i);
      assert.ok(value.author.length <= 200);
      assert.ok(value.source.length <= 2048);
    }
  }), fuzz);
});

test('reviewed upstream checker, schemas and redistributed licenses have exact pinned hashes', () => {
  const provenance = JSON.parse(fs.readFileSync(path.join(vendor, 'hax-contracts.json')));
  for (const item of provenance.artifacts) {
    const data = fs.readFileSync(path.join(root, item.local));
    assert.equal(crypto.createHash('sha256').update(data).digest('hex'), item.sha256, item.local);
    assert.match(item.url, /\/[a-f0-9]{40}\//);
    assert.equal(item.license, 'Apache-2.0');
  }
});

function supplier(origin) {
  return JSON.parse(execFileSync(process.env.PYTHON || 'python3', ['-c',
    'import json,sys; sys.path.insert(0,"python"); import kit_supplier; print(json.dumps(kit_supplier.definition(sys.argv[1])))',
    origin], { cwd: root, encoding: 'utf8' }));
}
test('actual Python supplier passes pinned draft-2020-12 schema across deployment origins', () => {
  for (const origin of ['https://courses.example.edu', 'http://localhost:8000', 'http://127.0.0.1:8000', 'http://[::1]:8000']) {
    const data = supplier(origin);
    assert.equal(supplierSchema(data), true, JSON.stringify(supplierSchema.errors));
    assert.equal(new URL(data.identity.icon).origin, origin);
    const ids = data.kits.map(kit => kit.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(data.capabilities.buildsInBrowser.available, false);
    assert.equal(data.kits.every(kit => !kit.includes.customCode && !kit.includes.plugins.length), true);
    const corrupted = structuredClone(data);
    corrupted.capabilities.buildsInBrowser.available = 'false';
    assert.equal(supplierSchema(corrupted), false);
  }
});

test('bounded actual ZIP reader passes stored/deflated and folder-root courses including image inventory', async () => {
  for (const deflate of [true, false]) {
    for (const prefix of ['', 'course/']) {
      const result = await preflight.check(blob(course({ deflate, prefix })));
      assert.equal(result.ok, true, JSON.stringify(result.problems));
      assert.deepEqual(result.problems, []);
      assert.equal(result.theme, 'learn-two-theme');
    }
  }
});

test('official checker errors and warnings come from real archive paths and manifest', async () => {
  const invalid = site();
  invalid.items[0].location = '../private.html';
  let result = await preflight.check(blob(course({ site: invalid })));
  assert.equal(result.ok, false);
  assert.ok(result.problems.some(p => p.code === 'ITEM_LOCATION' && p.severity === 'error'));
  const missing = zip({ 'site.json': JSON.stringify(site()) });
  result = await preflight.check(blob(missing));
  assert.equal(result.ok, true);
  assert.deepEqual(result.problems.map(p => p.code), ['PAGE_MISSING', 'FILE_MISSING']);
  result = await preflight.check(blob(zip({ 'site.json': '{' })));
  assert.equal(result.problems[0].code, 'SITE_JSON_PARSE');
  result = await preflight.check(blob(zip({ 'pages/home/index.html': '<p>No manifest</p>' })));
  assert.equal(result.problems[0].code, 'SITE_JSON_MISSING');
});

test('ZIP limits reject malformed headers, traversal, symlinks, duplicate names and lying inflation claims', async () => {
  for (const unsafe of ['../site.json', '/site.json', 'a\\site.json', 'a/../site.json', 'a//site.json', 'https:site.json']) {
    const result = await preflight.check(blob(zip({ [unsafe]: '{}' })));
    assert.equal(result.ok, false);
    assert.equal(result.problems[0].code, 'ZIP_UNSAFE_PATH', unsafe);
  }
  const buffer = course({ deflate: false });
  const end = buffer.length - 22, central = buffer.readUInt32LE(end + 16);
  for (const mutate of [
    b => b.writeUInt32LE(0, 0),
    b => b.writeUInt16LE(1, central + 8),
    b => b.writeUInt32LE(0xa000 << 16 >>> 0, central + 38),
    b => { b.writeUInt32LE(1, central + 24); b.writeUInt32LE(1, 22); },
    b => b.writeUInt32LE(0xffffffff, central + 42),
    b => b.writeUInt32LE(256 * 1024 * 1024 + 1, central + 24),
  ]) {
    const broken = Buffer.from(buffer); mutate(broken);
    assert.equal((await preflight.check(blob(broken))).ok, false);
  }
  // Duplicate identical file names are rejected instead of map-overwritten.
  const duplicate = zip([['site.json', '{}'], ['site.json', '{}']]);
  assert.equal((await preflight.check(blob(duplicate))).problems[0].code, 'ZIP_UNSAFE_PATH');
  const lyingDeflate = course();
  const deflateCentral = lyingDeflate.readUInt32LE(lyingDeflate.length - 22 + 16);
  lyingDeflate.writeUInt32LE(1, deflateCentral + 24);
  lyingDeflate.writeUInt32LE(1, 22);
  assert.equal((await preflight.check(blob(lyingDeflate))).problems[0].code, 'ZIP_BUDGET');
  const badCrc = Buffer.from(buffer);
  badCrc.writeUInt32LE(123, 14); badCrc.writeUInt32LE(123, central + 16);
  assert.equal((await preflight.check(blob(badCrc))).problems[0].code, 'ZIP_INTEGRITY');
  const huge = await preflight.check({ size: 50 * 1024 * 1024 + 1 });
  assert.equal(huge.problems[0].code, 'ZIP_UPLOAD_TOO_LARGE');
  const controller = new AbortController(); controller.abort();
  assert.equal((await preflight.check(blob(buffer), { signal: controller.signal })).problems[0].code, 'ABORTED');
});

test('replayable arbitrary byte archives never bypass safe ZIP admission', async () => {
  await fc.assert(fc.asyncProperty(fc.uint8Array({ maxLength: 4096 }), async bytes => {
    const result = await preflight.check(blob(bytes));
    assert.equal(result.ok, false);
    assert.ok(result.problems.every(p => p.severity === 'error'));
  }), fuzz);
});

test('replayable malformed postMessages cannot offer, consent, transfer or end a handoff', async () => {
  const invalid = fc.oneof(fc.jsonValue(), fc.record({
    protocol: fc.constant('hax-handoff'), version: fc.constant(1),
    type: fc.constantFrom('ready', 'consent', 'result'),
    allowed: fc.jsonValue(), versions: fc.jsonValue(), ok: fc.jsonValue(),
    name: fc.jsonValue(), error: fc.jsonValue(),
  })).filter(value => !handoffSchema(value));
  await fc.assert(fc.asyncProperty(fc.array(invalid, { maxLength: 30 }), async values => {
    const h = harness(), done = h.start();
    for (const value of values) h.emit(value);
    await flush();
    assert.equal(h.posted.length, 0);
    assert.equal(h.listeners.size, 1);
    h.emit(message('ready', { versions: [1] }));
    assert.equal(h.posted.length, 1);
    assert.equal(handoffSchema(h.posted[0].data), true, JSON.stringify(handoffSchema.errors));
    for (const value of values) h.emit(value);
    assert.equal(h.posted.length, 1);
    assert.equal(h.listeners.size, 1);
    h.emit(message('consent', { allowed: false }));
    assert.equal((await done).error, 'declined');
    h.clean();
  }), fuzz);
});

test('replayable reordered/repeated state inputs preserve consent, peer binding, one transfer and cleanup', async () => {
  const incoming = fc.record({
    kind: fc.constantFrom('ready', 'allow', 'deny', 'ok', 'fail', 'bad-version'),
    peer: fc.boolean(), origin: fc.boolean(),
  });
  await fc.assert(fc.asyncProperty(fc.array(incoming, { maxLength: 50 }), async events => {
    const h = harness(), done = h.start();
    await flush();
    let allowed = false, offered = false, terminal = false;
    for (const event of events) {
      const data = {
        ready: message('ready', { versions: [1] }), allow: message('consent', { allowed: true }),
        deny: message('consent', { allowed: false }), ok: message('result', { ok: true, name: 'biology' }),
        fail: message('result', { ok: false, error: 'import-failed' }),
        'bad-version': message('ready', { versions: [2] }),
      }[event.kind];
      if (!terminal && event.peer && event.origin) {
        if (event.kind === 'allow' && offered) allowed = true;
        if (event.kind === 'ready') offered = true;
      }
      h.emit(data, event.origin ? ORIGIN : 'https://evil.test', event.peer ? h.tab : {});
      const payloads = h.posted.filter(p => p.data.type === 'payload');
      assert.ok(payloads.length <= 1);
      assert.ok(!payloads.length || allowed);
      for (const sent of h.posted) {
        assert.equal(sent.origin, ORIGIN);
        assert.equal(handoffSchema(sent.data), true, JSON.stringify(handoffSchema.errors));
      }
      terminal = h.listeners.size === 0;
    }
    if (h.timers.size) [...h.timers.values()][0]();
    await done;
    h.clean();
  }), fuzz);
});

test('preoffer ZIP failure, mismatched theme/custom code and warnings are surfaced', async () => {
  for (const [bytes, error] of [
    [Buffer.from('Not a ZIP'), 'not-a-zip'],
    [course({ site: { items: [] } }), 'invalid-site'],
    [course({ theme: 'clean-two' }), 'invalid-site'],
    [course({ files: { 'custom/build/custom.es6.js': 'throw 1' } }), 'invalid-site'],
  ]) {
    const h = harness(bytes), done = h.start();
    h.emit(message('ready', { versions: [1] }));
    const result = await done;
    assert.equal(result.error, error);
    assert.ok(result.problems.length);
    assert.equal(h.posted.length, 0);
    h.clean();
  }
  const h = harness(zip({ 'site.json': JSON.stringify(site()) })), done = h.start();
  h.emit(message('ready', { versions: [1] }));
  await flush();
  h.emit(message('consent', { allowed: false }));
  assert.deepEqual((await done).problems.map(p => p.code), ['PAGE_MISSING', 'FILE_MISSING']);
  h.clean();
});

test('ready and consent during preflight cannot offer or transfer an unvalidated ZIP', async () => {
  const h = harness();
  let release;
  const stalled = {
    size: h.zip.size,
    slice(start, end) {
      return { arrayBuffer: () => new Promise(resolve => {
        release = async () => resolve(await h.zip.slice(start, end).arrayBuffer());
      }) };
    },
  };
  h.win.fetch = async () => ({
    ok: true, headers: new Headers({ 'content-type': 'application/zip' }), blob: async () => stalled,
  });
  const done = h.start();
  await flush();
  h.emit(message('ready', { versions: [1] }));
  h.emit(message('consent', { allowed: true }));
  assert.equal(h.posted.length, 0);
  // Closing mid-check also prevents any late asynchronous offer.
  h.tab.closed = true;
  [...h.timers.values()][1]();
  assert.equal((await done).error, 'closed');
  await release();
  await flush();
  assert.equal(h.posted.length, 0);
  h.clean();
});

test('fetch streaming and content-length are bounded at the 50 MiB importer cap with cancellation', async () => {
  for (const byHeader of [true, false]) {
    const h = harness();
    let cancelled = false, reads = 0;
    const chunk = new Uint8Array(1024 * 1024);
    h.win.fetch = async () => ({
      ok: true,
      headers: new Headers({ 'content-type': 'application/zip',
        ...(byHeader ? { 'content-length': String(50 * 1024 * 1024 + 1) } : {}) }),
      body: new ReadableStream({
        pull(controller) { reads++; controller.enqueue(chunk); },
        cancel() { cancelled = true; },
      }),
    });
    const result = await h.start();
    assert.equal(result.error, 'too-large');
    assert.equal(h.posted.length, 0);
    assert.ok(reads <= (byHeader ? 1 : 52));
    if (!byHeader) assert.equal(cancelled, true);
    h.clean();
  }
});

test('invalid URL and Kit inputs never open a popup or fetch private data', async () => {
  for (const options of [
    { zipUrl: 'http://[' }, { zipUrl: '' }, { zipUrl: 'https://user:pass@localhost:8000/course.zip' },
    { generatorUrl: 'https://evil.test' }, { kitId: 'course-custom' },
  ]) {
    const h = harness();
    assert.equal((await h.start(options)).ok, false);
    assert.equal(h.requests.length, 0);
    assert.equal(h.win.opened, undefined);
    h.clean();
  }
});
