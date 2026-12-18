/* Open a finished course in HAX Browser using hax-handoff v1.
 * The authenticated ZIP stays in this tab until HAX asks and the person agrees.
 * No public download URL, credentials, or instructor-only pages are handed over.
 */
(function (root) {
  'use strict';

  const TARGET = 'https://browser.hax.cloud/?handoff=1';
  const ORIGIN = 'https://browser.hax.cloud';
  // Handoff permits 100 MiB, but HAX's default importer permits only 50 MiB.
  const MAX_BYTES = 50 * 1024 * 1024;
  const WAIT_MS = 5 * 60 * 1000;
  const KITS = new Set(['learn-two-theme', 'twenty-six-theme', 'clean-one']
    .map(theme => 'course-' + theme));
  const ERRORS = new Set(['declined', 'too-large', 'not-a-zip', 'invalid-site',
    'timeout', 'import-failed', 'license-forbids-remix']);
  const preflight = typeof module === 'object' && module.exports
    ? require('./hax-zip-preflight.js') : root.HaxZipPreflight;
  const message = (type, fields = {}) => ({ protocol: 'hax-handoff', version: 1, type, ...fields });

  // Strict incoming subset of the pinned handoff schema. No arbitrary receiver
  // error text or extra fields get reflected into the UI. State checks remain
  // separate: schema-valid messages can still be premature or replayed.
  function validIncoming(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        data.protocol !== 'hax-handoff' || data.version !== 1) return false;
    const keys = ['protocol', 'version', 'type', '$schema'];
    if ('$schema' in data && typeof data.$schema !== 'string') return false;
    if (data.type === 'ready') {
      keys.push('versions');
      if (!Array.isArray(data.versions) || !data.versions.length || data.versions.length > 100 ||
          !data.versions.every(v => Number.isSafeInteger(v) && v > 0)) return false;
    } else if (data.type === 'consent') {
      keys.push('allowed');
      if (typeof data.allowed !== 'boolean') return false;
    } else if (data.type === 'result') {
      keys.push('ok', 'name', 'error');
      if (typeof data.ok !== 'boolean' || ('name' in data && typeof data.name !== 'string')) return false;
      if (data.ok ? (!data.name || 'error' in data) : !ERRORS.has(data.error)) return false;
    } else return false;
    return Object.keys(data).every(key => keys.includes(key));
  }

  // Call directly from a click: opening after the asynchronous fetch gets blocked.
  function open({ zipUrl, title, generatorUrl, kitId = 'course-learn-two-theme', win = root } = {}) {
    let source, generator;
    try {
      if (typeof zipUrl !== 'string' || !zipUrl) throw new Error('missing source');
      source = new URL(zipUrl, win.location.href);
      generator = new URL(generatorUrl || '/mentor', win.location.href);
      if (![source, generator].every(url => ['http:', 'https:'].includes(url.protocol) &&
          url.origin === win.location.origin && !url.username && !url.password)) throw new Error('foreign source');
    } catch (_) { return Promise.resolve({ ok: false, error: 'invalid-source' }); }
    if (!KITS.has(kitId)) return Promise.resolve({ ok: false, error: 'invalid-kit' });
    if (!preflight || typeof preflight.check !== 'function') {
      return Promise.resolve({ ok: false, error: 'checker-unavailable' });
    }
    return new Promise(resolve => {
      const controller = new AbortController();
      let tab, zip, ready = false, validated = false, offered = false, sent = false, done = false;
      let problems = [];
      let timer, watch;
      function end(result) {
        if (done) return;
        done = true;
        win.clearTimeout(timer);
        win.clearInterval(watch);
        win.removeEventListener('message', onMessage);
        controller.abort();
        // Release potentially large payloads even when a peer keeps its tab open.
        zip = null;
        tab = null;
        resolve(problems.length ? { ...result, problems } : result);
      }
      function send(data) {
        try { tab.postMessage(data, ORIGIN); }
        catch (_) { end({ ok: false, error: 'connection-lost' }); }
      }
      function offer() {
        if (done || !ready || !validated || !zip || offered) return;
        offered = true;
        send(message('offer', {
          generator: { name: 'Course Consultant', url: generator.href },
          title: String(title || 'Course site').slice(0, 200),
          format: 'haxcms-zip', size: zip.size,
          kit: { supplier: win.location.origin + '/.well-known/kit-supplier.json', id: kitId },
        }));
      }
      function onMessage(event) {
        if (done || !tab || event.source !== tab || event.origin !== ORIGIN) return;
        const data = event.data;
        if (!validIncoming(data)) return;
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
            end({ ok: false, error: data.error });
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
        let phase = 'download';
        try {
          const response = await win.fetch(source.href, {
            credentials: 'same-origin', signal: controller.signal, redirect: 'error',
          });
          if (!response.ok || !(response.headers.get('content-type') || '').startsWith('application/zip')) {
            end({ ok: false, error: 'download-failed' });
            return;
          }
          const length = Number(response.headers.get('content-length'));
          if (Number.isFinite(length) && length > MAX_BYTES) {
            end({ ok: false, error: 'too-large' }); return;
          }
          // Real fetch responses are streamed under the importer cap. The blob
          // fallback also supports older fetch adapters and unit-test harnesses.
          if (response.body && typeof response.body.getReader === 'function') {
            const reader = response.body.getReader(), parts = [];
            let size = 0;
            try {
              while (!done) {
                const chunk = await reader.read();
                if (chunk.done) break;
                size += chunk.value.byteLength;
                if (size > MAX_BYTES) {
                  end({ ok: false, error: 'too-large' }); return;
                }
                parts.push(chunk.value);
              }
            } finally {
              await reader.cancel().catch(() => {});
              reader.releaseLock();
            }
            if (done) return;
            zip = new Blob(parts, { type: 'application/zip' });
          } else zip = await response.blob();
          if (done) return;
          if (!zip.size || zip.size > MAX_BYTES) {
            end({ ok: false, error: zip.size ? 'too-large' : 'download-failed' });
            return;
          }
          phase = 'preflight';
          const checked = await preflight.check(zip, { signal: controller.signal });
          if (done) return;
          problems = checked.problems;
          if (!checked.ok) {
            end({ ok: false, error: problems.some(p => p.code === 'NOT_A_ZIP') ? 'not-a-zip' : 'invalid-site' });
            return;
          }
          if (checked.theme !== kitId.slice('course-'.length) ||
              problems.some(p => p.code === 'CUSTOM_CODE')) {
            problems = [...problems, { severity: 'error', code: 'KIT_CONTENT_MISMATCH',
              message: 'The ZIP theme or custom code does not match this hosted Kit.', path: 'metadata.theme.element' }];
            end({ ok: false, error: 'invalid-site' }); return;
          }
          validated = true;
          offer();
        } catch (_) {
          if (phase === 'preflight') {
            problems = [{ severity: 'error', code: 'CHECK_FAILED',
              message: 'The course could not be checked safely. Reload and try again, or download the ZIP.',
              path: '' }];
            end({ ok: false, error: 'checker-unavailable' });
          } else end({ ok: false, error: 'download-failed' });
        }
      })();
    });
  }

  const api = { open };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HaxHandoff = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
