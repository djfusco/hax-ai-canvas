'use strict';
const { deflateRawSync } = require('node:zlib');
const table = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let n = i;
  for (let j = 0; j < 8; j++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  table[i] = n >>> 0;
}
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) crc = table[(crc ^ b) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function zip(files, { deflate = true } = {}) {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, body] of (Array.isArray(files) ? files : Object.entries(files))) {
    const filename = Buffer.from(name), content = Buffer.from(body);
    const packed = deflate ? deflateRawSync(content) : content, method = deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(content), 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x800, 8); entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(crc32(content), 16);
    entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(content.length, 24);
    entry.writeUInt16LE(filename.length, 28); entry.writeUInt32LE(offset, 42);
    parts.push(local, filename, packed);
    central.push(entry, filename);
    offset += local.length + filename.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(central.reduce((n, v) => n + v.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}
function site(theme = 'learn-two-theme') {
  return { title: 'Biology', metadata: { theme: { element: theme } }, items: [{
    id: 'home', title: 'Home', location: 'pages/home/index.html', slug: 'home',
    parent: null, order: 0, indent: 0, metadata: { files: [{ url: 'files/pixel.svg' }] },
  }] };
}
function course(options = {}) {
  const manifest = options.site || site(options.theme);
  const prefix = options.prefix || '';
  return zip({
    [prefix + 'site.json']: JSON.stringify(manifest),
    [prefix + 'pages/home/index.html']: '<p>Biology</p><img src="../../files/pixel.svg" alt="A cell">',
    [prefix + 'files/pixel.svg']: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
    [prefix + '.nojekyll']: '',
    ...options.files,
  }, options);
}
module.exports = { zip, site, course };
