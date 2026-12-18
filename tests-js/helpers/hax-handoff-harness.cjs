'use strict';
const assert = require('node:assert/strict');
const HaxHandoff = require('../../python/app/static/hax-handoff.js');
const { course } = require('./hax-zip.cjs');
const ORIGIN = 'https://browser.hax.cloud';
const message = (type, fields = {}) => ({ protocol: 'hax-handoff', version: 1, type, ...fields });
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));
};
function harness(bytes = course({ deflate: false })) {
  const posted = [], listeners = new Set(), timers = new Map(), requests = [];
  const zip = new Blob([bytes], { type: 'application/zip' });
  const tab = { closed: false, postMessage: (data, origin) => posted.push({ data, origin }) };
  let id = 0;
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
module.exports = { ORIGIN, message, flush, harness };
