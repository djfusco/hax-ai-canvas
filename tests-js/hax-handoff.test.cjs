'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ORIGIN, message, flush, harness } = require('./helpers/hax-handoff-harness.cjs');

test('opens synchronously; offers only to the HAX tab and transfers only once after consent', async () => {
  const h = harness();
  const done = h.start();
  assert.equal(h.win.opened, ORIGIN + '/?handoff=1');
  await flush();
  assert.equal(h.requests[0].options.credentials, 'same-origin');
  assert.equal(h.requests[0].options.redirect, 'error');
  h.emit(message('ready', { versions: [1] }), 'https://evil.test');
  h.emit(message('ready', { versions: [1] }), ORIGIN, {});
  h.emit(message('ready', { versions: [1], version: 2 }));
  h.emit(message('consent', { allowed: true }));
  h.emit(message('result', { ok: true, name: 'premature' }));
  assert.equal(h.posted.length, 0);
  h.emit(message('ready', { versions: [1] }));
  assert.deepEqual(h.posted[0].data, message('offer', {
    title: 'Biology', generator: { name: 'Course Consultant', url: h.win.location.href },
    format: 'haxcms-zip', size: h.zip.size,
    kit: { supplier: h.win.location.origin + '/.well-known/kit-supplier.json', id: 'course-learn-two-theme' },
  }));
  h.emit(message('ready', { versions: [1] }));
  h.emit(message('result', { ok: true, name: 'still-premature' }));
  assert.equal(h.listeners.size, 1);
  h.emit(message('consent', { allowed: 'true' }));
  assert.equal(h.posted.length, 1);
  h.emit(message('consent', { allowed: true }));
  h.emit(message('consent', { allowed: true }));
  h.emit(message('consent', { allowed: false }));
  assert.equal(h.posted.length, 2);
  assert.equal(h.posted[1].data.data, h.zip);
  assert.ok(h.posted.every(p => p.origin === ORIGIN));
  h.emit(message('result', { ok: true, name: 'biology' }));
  assert.deepEqual(await done, { ok: true, name: 'biology' });
  assert.equal(h.requests[0].options.signal.aborted, true);
  h.clean();
});

test('a checker runtime failure is not misreported as a network failure or offered to HAX', async () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const context = {
    URL, Blob, AbortController,
    HaxZipPreflight: { check: async () => { throw new Error('checker runtime failed'); } },
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../python/app/static/hax-handoff.js'), 'utf8'), context);
  const h = harness();
  const done = context.HaxHandoff.open({
    zipUrl: '/course.zip', title: 'Biology', generatorUrl: h.win.location.href, win: h.win,
  });
  h.emit(message('ready', { versions: [1] }));
  const result = await done;
  assert.equal(result.error, 'checker-unavailable');
  assert.equal(result.problems[0].code, 'CHECK_FAILED');
  assert.equal(h.posted.length, 0);
  h.clean();
});

test('remembers ready when it arrives before the authenticated ZIP', async () => {
  const h = harness();
  let release;
  h.win.fetch = () => new Promise(resolve => { release = resolve; });
  const done = h.start({ title: 'x'.repeat(300) });
  h.emit(message('ready', { versions: [1] }));
  assert.equal(h.posted.length, 0);
  release({ ok: true, headers: new Headers({ 'content-type': 'application/zip' }), blob: async () => h.zip });
  await flush();
  assert.equal(h.posted[0].data.title.length, 200);
  h.emit(message('consent', { allowed: false }));
  assert.deepEqual(await done, { ok: false, error: 'declined' });
  assert.equal(h.posted.length, 1);
  h.clean();
});

test('blocked or throwing popups do not fetch the ZIP', async () => {
  for (const open of [() => null, () => { throw new Error('blocked'); }]) {
    const h = harness();
    h.win.open = open;
    assert.deepEqual(await h.start(), { ok: false, error: 'popup-blocked' });
    assert.equal(h.requests.length, 0);
    h.clean();
  }
});

test('closed tab and timeout clean up even during a pending download', async () => {
  for (const closed of [true, false]) {
    const h = harness();
    let release;
    h.win.fetch = () => new Promise(resolve => { release = resolve; });
    const done = h.start();
    h.tab.closed = closed;
    const callbacks = [...h.timers.values()];
    callbacks[closed ? 1 : 0]();
    assert.deepEqual(await done, { ok: false, error: closed ? 'closed' : 'timeout' });
    release({ ok: true, headers: new Headers({ 'content-type': 'application/zip' }), blob: async () => h.zip });
    await flush();
    assert.equal(h.posted.length, 0);
    h.clean();
  }
});

test('rejects failed downloads, login HTML, empty archives, and oversized ZIPs', async () => {
  for (const [response, expected] of [
    [{ ok: false }, 'download-failed'],
    [{ ok: true, headers: new Headers({ 'content-type': 'text/html' }) }, 'download-failed'],
    [{ ok: true, headers: new Headers({ 'content-type': 'application/zip' }),
      blob: async () => new Blob([]) }, 'download-failed'],
    [{ ok: true, headers: new Headers({ 'content-type': 'application/zip' }),
      blob: async () => ({ size: 100 * 1024 * 1024 + 1 }) }, 'too-large'],
    [null, 'download-failed'],
  ]) {
    const h = harness();
    h.win.fetch = async () => { if (!response) throw new Error('offline'); return response; };
    const done = h.start();
    h.emit(message('ready', { versions: [1] }));
    assert.deepEqual(await done, { ok: false, error: expected });
    assert.equal(h.posted.length, 0);
    h.clean();
  }
});

test('unsupported receiver, receiver rejection, and lost connection have terminal results', async () => {
  for (const error of ['unsupported-version', 'import-failed', 'connection-lost']) {
    const h = harness();
    const done = h.start();
    await flush();
    if (error === 'connection-lost') h.tab.postMessage = () => { throw new Error('lost'); };
    h.emit(message('ready', { versions: error === 'unsupported-version' ? [2] : [1] }));
    if (error === 'import-failed') h.emit(message('result', { ok: false, error }));
    assert.deepEqual(await done, { ok: false, error });
    h.clean();
  }
});

test('never fetches a ZIP from another origin', async () => {
  const h = harness();
  assert.deepEqual(await h.start({ zipUrl: 'https://evil.test/course.zip' }), { ok: false, error: 'invalid-source' });
  assert.equal(h.win.opened, undefined);
  assert.equal(h.requests.length, 0);
  h.clean();
});
