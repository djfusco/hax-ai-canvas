/* Course Consultant ZIP admission. Uses platform streams, no remote runtime code.
 * Archive mechanics reviewed against haxcms-nodejs boundedZip.js at
 * 6cc2ded219040b093dbd4f51ec074c9232688789 and this project's slim-export.js.
 * All entries are streamed under actual byte limits; only site.json is retained.
 * Site acceptance rules belong to the unmodified official HAXSiteCheck dependency.
 */
(function (root) {
  'use strict';
  const checker = typeof module === 'object' && module.exports
    ? require('./vendor/hax-site-check.js') : root.HAXSiteCheck;
  const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
  const MAX_RATIO = 100;
  const MIN_BUDGET = 32 * 1024 * 1024;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    table[i] = value >>> 0;
  }
  const problem = (code, message, path = '') => ({ severity: 'error', code, message, path });
  class ZipError extends Error {
    constructor(code, message, path = '') { super(message); this.problem = problem(code, message, path); }
  }
  function abort(signal) {
    if (signal && signal.aborted) throw new ZipError('ABORTED', 'The HAX handoff was cancelled.');
  }
  function safePath(path) {
    const body = path.endsWith('/') ? path.slice(0, -1) : path;
    return !!body && path.length <= checker.LIMITS.maxPathLength &&
      !/[\\:\u0000-\u001f\u007f?#]/.test(path) &&
      body.split('/').every(part => part && part !== '.' && part !== '..');
  }
  async function bytes(blob, start, length) {
    if (start < 0 || length < 0 || start + length > blob.size) {
      throw new ZipError('ZIP_TRUNCATED', 'The ZIP archive is truncated.');
    }
    return new Uint8Array(await blob.slice(start, start + length).arrayBuffer());
  }
  const view = data => new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = (data, offset) => data.getUint16(offset, true);
  const u32 = (data, offset) => data.getUint32(offset, true);

  async function inventory(blob, signal) {
    abort(signal);
    if (blob.size < 22) throw new ZipError('NOT_A_ZIP', 'This is not a complete ZIP archive.');
    const tail = await bytes(blob, Math.max(0, blob.size - 65557), Math.min(blob.size, 65557));
    const tv = view(tail);
    let end = -1;
    for (let at = tail.length - 22; at >= 0; at--) {
      if (u32(tv, at) === 0x06054b50 && at + 22 + u16(tv, at + 20) === tail.length) {
        end = at; break;
      }
    }
    if (end < 0) throw new ZipError('NOT_A_ZIP', 'The ZIP directory is missing.');
    const count = u16(tv, end + 10), size = u32(tv, end + 12), offset = u32(tv, end + 16);
    if (u16(tv, end + 4) || u16(tv, end + 6) || u16(tv, end + 8) !== count ||
        count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
      throw new ZipError('ZIP_UNSUPPORTED', 'Split archives and ZIP64 are not supported.');
    }
    if (count > checker.LIMITS.maxZipEntries) {
      throw new ZipError('ZIP_TOO_MANY_ENTRIES', 'The ZIP has more than 10,000 entries.');
    }
    if (offset + size !== blob.size - tail.length + end ||
        size > checker.LIMITS.maxZipEntries * (46 + checker.LIMITS.maxPathLength + 65535)) {
      throw new ZipError('ZIP_DIRECTORY', 'The ZIP directory is malformed.');
    }
    const central = await bytes(blob, offset, size), cv = view(central);
    const entries = [], names = new Set();
    const budget = Math.min(checker.LIMITS.maxInflatedBytes, Math.max(MIN_BUDGET, blob.size * MAX_RATIO));
    let at = 0, total = 0;
    for (let i = 0; i < count; i++) {
      abort(signal);
      if (at + 46 > size || u32(cv, at) !== 0x02014b50) {
        throw new ZipError('ZIP_DIRECTORY', 'The ZIP directory is malformed.');
      }
      const flags = u16(cv, at + 8), method = u16(cv, at + 10);
      const compressed = u32(cv, at + 20), inflated = u32(cv, at + 24);
      const nameLength = u16(cv, at + 28), extraLength = u16(cv, at + 30);
      const next = at + 46 + nameLength + extraLength + u16(cv, at + 32);
      if (next > size) throw new ZipError('ZIP_DIRECTORY', 'A ZIP directory entry is truncated.');
      const nameBytes = central.slice(at + 46, at + 46 + nameLength);
      const name = decoder.decode(nameBytes);
      if (!safePath(name) || names.has(name) || ((u32(cv, at + 38) >>> 16) & 0xf000) === 0xa000) {
        throw new ZipError('ZIP_UNSAFE_PATH', 'The ZIP contains a duplicate, unsafe path or symlink.', name);
      }
      if ((flags & ~0x080e) || ![0, 8].includes(method) || u16(cv, at + 34) ||
          compressed === 0xffffffff || inflated === 0xffffffff || u32(cv, at + 42) === 0xffffffff) {
        throw new ZipError('ZIP_UNSUPPORTED', 'Encrypted, split or unsupported ZIP entries cannot be imported.', name);
      }
      names.add(name);
      total += inflated;
      if (total > budget) throw new ZipError('ZIP_BUDGET', 'The ZIP expands beyond the safe import byte budget.');
      entries.push({ name, nameBytes, flags, method, compressed, inflated,
        crc: u32(cv, at + 16), local: u32(cv, at + 42), directory: offset });
      at = next;
    }
    if (at !== size) throw new ZipError('ZIP_DIRECTORY', 'The ZIP directory contains unexpected records.');
    return entries;
  }

  async function readEntry(blob, entry, retain, signal) {
    abort(signal);
    const header = await bytes(blob, entry.local, 30), hv = view(header);
    const nameLength = u16(hv, 26), extraLength = u16(hv, 28);
    const start = entry.local + 30 + nameLength + extraLength;
    if (u32(hv, 0) !== 0x04034b50 || u16(hv, 6) !== entry.flags ||
        u16(hv, 8) !== entry.method || start + entry.compressed > entry.directory ||
        nameLength !== entry.nameBytes.length) {
      throw new ZipError('ZIP_HEADER', 'The ZIP file header does not match its directory.', entry.name);
    }
    const localName = await bytes(blob, entry.local + 30, nameLength);
    if (!localName.every((b, i) => b === entry.nameBytes[i]) ||
        (!(entry.flags & 8) && (u32(hv, 14) !== entry.crc ||
          u32(hv, 18) !== entry.compressed || u32(hv, 22) !== entry.inflated))) {
      throw new ZipError('ZIP_HEADER', 'The ZIP file header does not match its directory.', entry.name);
    }
    if (retain && entry.inflated > MAX_MANIFEST_BYTES) {
      throw new ZipError('SITE_JSON_TOO_LARGE', 'site.json exceeds the 8 MiB preflight limit.', entry.name);
    }
    let stream = blob.slice(start, start + entry.compressed).stream();
    if (entry.method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader(), chunks = [];
    let actual = 0, crc = 0xffffffff;
    try {
      while (true) {
        abort(signal);
        const { value, done } = await reader.read();
        if (done) break;
        actual += value.length;
        // Directory claims can only lower the streaming budget, never raise it.
        if (actual > entry.inflated || (retain && actual > MAX_MANIFEST_BYTES)) {
          throw new ZipError('ZIP_BUDGET', 'A ZIP entry expands beyond its declared size.', entry.name);
        }
        for (const byte of value) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
        if (retain) chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (actual !== entry.inflated || ((crc ^ 0xffffffff) >>> 0) !== entry.crc) {
      throw new ZipError('ZIP_INTEGRITY', 'A ZIP entry failed its size or CRC integrity check.', entry.name);
    }
    if (!retain) return null;
    const content = new Uint8Array(actual);
    let at = 0;
    for (const chunk of chunks) { content.set(chunk, at); at += chunk.length; }
    return decoder.decode(content);
  }

  async function check(blob, { signal } = {}) {
    if (!checker || typeof checker.checkHaxSite !== 'function') {
      return { ok: false, problems: [problem('CHECKER_UNAVAILABLE', 'The official HAX checker is not loaded.')] };
    }
    try {
      if (!blob || !Number.isSafeInteger(blob.size) || !blob.size) {
        throw new ZipError('NOT_A_ZIP', 'The downloaded ZIP is empty or unreadable.');
      }
      if (blob.size > checker.LIMITS.defaultMaxUploadBytes) {
        throw new ZipError('ZIP_UPLOAD_TOO_LARGE', 'HAX imports ZIPs up to 50 MiB by default; use a smaller course.');
      }
      const entries = await inventory(blob, signal);
      const files = Object.create(null);
      for (const entry of entries) files[entry.name] = entry.inflated;
      const prefix = checker.siteRoot(entries.map(entry => entry.name));
      let siteJson;
      for (const entry of entries) {
        const text = await readEntry(blob, entry, prefix !== null && entry.name === prefix + 'site.json', signal);
        if (text !== null) siteJson = text;
      }
      abort(signal);
      const result = checker.checkHaxSite({ siteJson, files, zipBytes: blob.size });
      let site;
      try { site = JSON.parse(siteJson); } catch (_) {}
      return { ...result, theme: site && site.metadata && site.metadata.theme && site.metadata.theme.element };
    } catch (error) {
      return { ok: false, problems: [error.problem ||
        problem('NOT_A_ZIP', 'The ZIP could not be decoded safely.')] };
    }
  }
  const api = Object.freeze({ check, MAX_MANIFEST_BYTES });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HaxZipPreflight = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
