/* Open a finished course in HAX Browser using hax-handoff v1.
 * The authenticated ZIP stays in this tab until HAX asks and the person agrees.
 * No public download URL, credentials, or instructor-only pages are handed over.
 */
(function (root) {
  'use strict';

  const TARGET = 'https://browser.hax.cloud/?handoff=1';
  const ORIGIN = 'https://browser.hax.cloud';
  const MAX_BYTES = 100 * 1024 * 1024;
  const WAIT_MS = 5 * 60 * 1000;
  const message = (type, fields = {}) => ({ protocol: 'hax-handoff', version: 1, type, ...fields });

  // Call directly from a click: opening after the asynchronous fetch gets blocked.
  function open({ zipUrl, title, generatorUrl, win = root }) {
    const source = new URL(zipUrl, win.location.href);
    if (source.origin !== win.location.origin) return Promise.resolve({ ok: false, error: 'invalid-source' });
    return new Promise(resolve => {
      const controller = new AbortController();
      let tab, zip, ready = false, offered = false, sent = false, done = false;
      let timer, watch;
      function end(result) {
        if (done) return;
        done = true;
        win.clearTimeout(timer);
        win.clearInterval(watch);
        win.removeEventListener('message', onMessage);
        controller.abort();
        resolve(result);
      }
      function send(data) {
        try { tab.postMessage(data, ORIGIN); }
        catch (_) { end({ ok: false, error: 'connection-lost' }); }
      }
      function offer() {
        if (done || !ready || !zip || offered) return;
        offered = true;
        send(message('offer', {
          generator: { name: 'Course Consultant', url: generatorUrl },
          title: String(title || 'Course site').slice(0, 200),
          format: 'haxcms-zip', size: zip.size,
        }));
      }
      function onMessage(event) {
        if (done || !tab || event.source !== tab || event.origin !== ORIGIN) return;
        const data = event.data;
        if (!data || data.protocol !== 'hax-handoff' || data.version !== 1) return;
        if (data.type === 'ready' && !offered) {
          if (!Array.isArray(data.versions) || !data.versions.includes(1)) {
            end({ ok: false, error: 'unsupported-version' });
            return;
          }
          ready = true;
          offer();
        } else if (data.type === 'consent' && offered && !sent) {
          if (data.allowed === true) {
            sent = true;
            send(message('payload', { data: zip }));
          } else if (data.allowed === false) end({ ok: false, error: 'declined' });
        } else if (data.type === 'result' && offered) {
          if (data.ok === true && sent && typeof data.name === 'string' && data.name) {
            end({ ok: true, name: data.name });
          } else if (data.ok === false) {
            end({ ok: false, error: typeof data.error === 'string' ? data.error : 'import-failed' });
          }
        }
      }
      win.addEventListener('message', onMessage);
      try { tab = win.open(TARGET, '_blank'); }
      catch (_) { end({ ok: false, error: 'popup-blocked' }); return; }
      if (!tab) { end({ ok: false, error: 'popup-blocked' }); return; }
      timer = win.setTimeout(() => end({ ok: false, error: 'timeout' }), WAIT_MS);
      watch = win.setInterval(() => {
        if (tab.closed) end({ ok: false, error: 'closed' });
      }, 1000);
      // Remember ready even if it arrives before this download has finished.
      (async () => {
        try {
          const response = await win.fetch(source.href, {
            credentials: 'same-origin', signal: controller.signal, redirect: 'error',
          });
          if (!response.ok || !(response.headers.get('content-type') || '').startsWith('application/zip')) {
            end({ ok: false, error: 'download-failed' });
            return;
          }
          zip = await response.blob();
          if (done) return;
          if (!zip.size || zip.size > MAX_BYTES) {
            end({ ok: false, error: zip.size ? 'too-large' : 'download-failed' });
            return;
          }
          offer();
        } catch (_) { end({ ok: false, error: 'download-failed' }); }
      })();
    });
  }

  const api = { open };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HaxHandoff = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
