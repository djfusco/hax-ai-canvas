'use strict';

// Explicit opt-in: opens the public HAX Workbench in an isolated browser profile.
// Only the synthetic fixture below is sent, never a user's saved workspace.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

let playwright;
try { playwright = require('playwright'); } catch (_) { /* optional browser tooling */ }
const ROOT = path.resolve(__dirname, '..');
const enabled = process.env.HAX_TEST_LIVE === '1' && playwright;

const MAKE_SITE = String.raw`
import base64, json, struct, sys, tempfile, zlib
from pathlib import Path
sys.path[:0] = ["python", "python/app"]
import course_site
def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
image = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
         + chunk(b"IDAT", zlib.compress(b"\x00\x14\x72\xac")) + chunk(b"IEND", b""))
items = [{"id": "home", "title": "Welcome", "type": "pages", "module": None, "audience": "student",
          "html": '<h2>Portable biology</h2><p>A synthetic course for interoperability testing.</p>'
                  '<img src="$IMS-CC-FILEBASE$/img/cell.png" alt="Cell diagram">'}]
with tempfile.TemporaryDirectory() as temp:
    result = course_site.package("synthetic-compliance-check", "Portable biology", items, Path(temp) / "site",
        theme_element=sys.argv[1],
        files=[("cell.png", "image/png", image)], stored={"web_resources/img/cell.png": "cell.png"},
        export_settings={"author": "Synthetic test fixture", "license": "CC0-1.0", "source": "",
                         "rights_confirmed": True})
    print(base64.b64encode(Path(result["path"]).read_bytes()).decode())
`;

async function sourceServer(theme) {
  const zip = Buffer.from(execFileSync(process.env.PYTHON || 'python3', ['-c', MAKE_SITE, theme],
    { cwd: ROOT, encoding: 'utf8' }).trim(), 'base64');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/course.zip') {
      res.writeHead(200, { 'Content-Type': 'application/zip' }).end(zip);
      return;
    }
    if (url.pathname.startsWith('/static/')) {
      const root = path.join(ROOT, 'python/app/static');
      const file = path.resolve(root, '.' + url.pathname.slice('/static'.length));
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': file.endsWith('.svg') ? 'image/svg+xml' : 'text/javascript' });
      fs.createReadStream(file).pipe(res);
      return;
    }
    if (url.pathname === '/.well-known/kit-supplier.json') {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const body = execFileSync(process.env.PYTHON || 'python3', ['-c',
        'import sys,json;sys.path.insert(0,"python");from kit_supplier import definition;print(json.dumps(definition(sys.argv[1])))',
        origin], { cwd: ROOT });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }).end(body);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><html lang="en">
      <meta charset="utf-8"><title>Synthetic course handoff</title>
      <script src="/static/vendor/hax-site-check.js"></script>
      <script src="/static/hax-zip-preflight.js"></script>
      <script src="/static/hax-handoff.js"></script>
      <button id="open" type="button">Open synthetic course in HAX</button>
      <script>
        document.getElementById('open').addEventListener('click', async () => {
          window.result = await HaxHandoff.open({zipUrl:'/course.zip', title:'Portable biology',
            generatorUrl: location.href, kitId:${JSON.stringify('course-' + theme)}});
        });
      </script></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

const themes = ['learn-two-theme', 'twenty-six-theme', 'clean-one'];
themes.forEach(theme =>
test(`live HAX imports ${theme}, preserves images, and supports mobile edit mode`,
  { skip: !enabled, timeout: 240000 }, async () => {
    const server = await sourceServer(theme);
    let browser;
    try {
      browser = await playwright.chromium.launch(process.env.HAX_TEST_BROWSER
        ? { executablePath: process.env.HAX_TEST_BROWSER } : {});
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      const [hax] = await Promise.all([context.waitForEvent('page'), page.click('#open')]);
      await hax.locator('#handoff').waitFor({ state: 'visible', timeout: 90000 });
      await hax.locator('#handoff-allow').click();
      await page.waitForFunction(() => window.result, null, { timeout: 120000 });
      const result = await page.evaluate(() => window.result);
      assert.equal(result.ok, true, JSON.stringify(result));
      const editor = hax.frameLocator('iframe#app');
      await editor.getByText('Portable biology', { exact: true }).first().waitFor({ timeout: 60000 });
      const image = editor.locator('img[alt="Cell diagram"]').first();
      await image.waitFor({ timeout: 60000 });
      await image.evaluate(img => img.complete || new Promise((resolve, reject) => {
        img.addEventListener('load', resolve, { once: true });
        img.addEventListener('error', () => reject(new Error('Imported image did not load')), { once: true });
      }));
      assert.ok(await image.evaluate(img => img.naturalWidth > 0), 'image bytes survive the real importer');
      for (const width of [360, 412, 1280]) {
        await hax.setViewportSize({ width, height: 900 });
        const frame = hax.frames().find(f => f !== hax.mainFrame());
        await frame.waitForFunction(tag => document.querySelector(tag), theme);
        const overflow = await frame.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(overflow <= 1, `imported site overflows at ${width}px: ${overflow}`);
      }
      await editor.locator('haxcms-site-editor-ui').waitFor({ state: 'attached', timeout: 60000 });
      const edit = editor.getByTestId('haxcms-site-editor-ui-edit-save');
      if (process.env.HAX_DEBUG) {
        console.log('Live editor controls', await editor.getByRole('button').allTextContents());
        console.log('Live titled controls', await editor.locator('[title], [aria-label]').evaluateAll(
          nodes => nodes.map(n => [n.tagName, n.getAttribute('title'), n.getAttribute('aria-label')]).slice(-100)));
      }
      await edit.first().waitFor({ state: 'visible', timeout: 60000 });
      await edit.first().click();
      if (process.env.HAX_DEBUG) {
        await hax.waitForTimeout(1000);
        const appFrame = hax.frames().find(f => f !== hax.mainFrame());
        console.log('After edit action', await appFrame.evaluate(() =>
          [...document.querySelectorAll('learn-two-theme,haxcms-site-editor-ui,haxcms-site-editor,hax-body,hax-tray')]
            .map(e => ({ tag: e.localName, editMode: e.editMode, haxEditMode: e.haxEditMode,
              attributes: e.getAttributeNames().filter(n => !/token|jwt/i.test(n))
                .map(n => [n, e.getAttribute(n)]), display: getComputedStyle(e).display }))));
      }
      await editor.locator(`${theme}[edit-mode]`).waitFor({ state: 'attached' });
      await editor.getByText('A synthetic course for interoperability testing.', { exact: true })
        .filter({ visible: true }).first().waitFor({ state: 'visible' });
      await hax.setViewportSize({ width: 360, height: 900 });
      const frame = hax.frames().find(f => f !== hax.mainFrame());
      await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'edit mode fits a phone');
      const editableParagraph = editor.getByText('A synthetic course for interoperability testing.', { exact: true })
        .filter({ visible: true }).first();
      const handle = await editableParagraph.elementHandle();
      try {
        await frame.waitForFunction(p => p.getBoundingClientRect().width >= 360 * 0.65, handle, { timeout: 10000 });
      } catch (_) {
        const paragraph = await editableParagraph.boundingBox();
        assert.fail(`mobile editing content is ${paragraph && paragraph.width}px wide at 360px`);
      }
      await hax.close();
      // A second handoff must respect a real refusal and leave the generator usable.
      const [declined] = await Promise.all([context.waitForEvent('page'), page.click('#open')]);
      await declined.locator('#handoff').waitFor({ state: 'visible', timeout: 90000 });
      await declined.locator('#handoff-decline').click();
      await page.waitForFunction(() => window.result && window.result.error === 'declined', null, { timeout: 30000 });
      assert.equal(await page.evaluate(() => window.result.ok), false);
      await declined.close();
    } finally {
      if (browser) await browser.close();
      await new Promise(resolve => server.close(resolve));
    }
  }));
