'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const HaxHandoff = require('../python/app/static/hax-handoff.js');

const ORIGIN = 'https://browser.hax.cloud';
const message = (type, fields = {}) => ({ protocol: 'hax-handoff', version: 1, type, ...fields });
const flush = () => new Promise(resolve => setImmediate(resolve));

function harness() {
  const posted = [], listeners = new Set(), timers = new Map();
  const zip = new Blob(['PK test course zip'], { type: 'application/zip' });
  const tab = { closed: false, postMessage: (data, origin) => posted.push({ data, origin }) };
  let id = 0;
  const requests = [];
  const win = {
    location: new URL('http://localhost:8000/mentor'),
    open(url) { win.opened = url; return tab; },
    addEventListener(type, fn) { listeners.add(fn); },
    removeEventListener(type, fn) { listeners.delete(fn); },
    setTimeout(fn) { timers.set(++id, fn); return id; },
    setInterval(fn) { timers.set(++id, fn); return id; },
    clearTimeout(key) { timers.delete(key); },
    clearInterval(key) { timers.delete(key); },
    async fetch(url, options) {
      requests.push({ url, options });
      return { ok: true, headers: new Headers({ 'content-type': 'application/zip' }), blob: async () => zip };
    },
  };
  const emit = (data, origin = ORIGIN, source = tab) => {
    for (const listener of listeners) listener({ data, origin, source });
  };
  const start = (options = {}) => HaxHandoff.open({
    zipUrl: '/mentor/api/workspaces/course/documents/export?format=hax',
    title: 'Biology', generatorUrl: win.location.href, win, ...options,
  });
  const clean = () => {
    assert.equal(listeners.size, 0);
    assert.equal(timers.size, 0);
  };
  return { win, zip, tab, posted, listeners, timers, requests, emit, start, clean };
}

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
