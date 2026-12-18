'use strict';

// End-to-end UI journey in Chromium against the real app, with a scripted
// fake AI provider (no network, no paid calls). Skips without Playwright.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PYTHON = process.env.PYTHON || 'python3';
const PORT = 6000 + Math.floor(Math.random() * 1000);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.CC_SCREENSHOTS || '';

let playwright = null;
try { playwright = require('playwright'); } catch (_) { /* optional */ }
if (playwright && process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
  const launch = playwright.chromium.launch.bind(playwright.chromium);
  playwright.chromium.launch = options => launch({ ...options, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
}

const SERVER = String.raw`
import json, sys
sys.path[:0] = ["python/app", "python", "tests"]
import ai_client

PROPOSAL = {"topic": "assessment", "title": "Add a graded outline before the essay",
            "change": "Students submit a one-page outline in week 1 for feedback.",
            "rationale": "Spreads the stakes and gives early feedback.", "principle": "Formative assessment",
            "evidence": [], "affected_items": [], "effort": "small", "ai_dimension": "resilient_assessment"}

SLOW_ONCE = []

class FakeAI:
    def __init__(self, provider, model=None, **kwargs):
        self.provider, self.model, self.capabilities = provider, model, kwargs.get("capabilities")
    def preflight_structured(self, *args, **kwargs):
        return {}
    def call_structured(self, system, prompt, schema, max_tokens=4096):
        if "building a complete course site" in system:
            keys = set(schema["properties"])
            if "weeks" in keys:
                ids = [line[2:].split(" | ")[0] for line in prompt.splitlines() if line.startswith("- ") and " | " in line]
                half = len(ids) // 2
                return json.dumps({"summary": "Two weeks: foundations, then argument.", "weeks": [
                    {"title": "Foundations", "theme": "Cells.", "objectives": ["Describe a cell."], "items": ids[:half],
                     "hours": 6, "instructor_focus": "Prior knowledge."},
                    {"title": "Argument", "theme": "Evidence.", "objectives": ["Argue from evidence."], "items": ids[half:],
                     "hours": 7, "instructor_focus": "Feedback."}]})
            if keys & {"home_html", "start_here_html", "instructor_guide_html"}:
                return json.dumps({"home_html": "<h2>Welcome to BIO 101</h2><p>Start with <a href=\"item:module--start\">Start here</a>.</p>",
                                   "start_here_html": "<h2>How this course works</h2><p>One week at a time.</p>",
                                   "instructor_guide_html": "<h2>Design</h2><p>Weekly rhythm.</p>"})
            if "overview_html" in keys:
                return json.dumps({"overview_html": "<p>This week builds the foundations.</p>",
                                   "instructor_notes_html": "<p>Bring examples.</p>"})
            if "pages" in keys:
                ids = [line.split()[1] for line in prompt.splitlines() if line.startswith("ITEM ")]
                return json.dumps({"pages": [{"item_id": i, "html": "<h2>Purpose</h2><p>Why this matters.</p>"} for i in ids]})
            return json.dumps({"html": "<p>Shorter page.</p>"})
        if "applying Understanding by Design" in system:
            graded = [row["item_id"] for row in json.loads(prompt.split("GRADED WORK IN THE COURSE:\n")[1].split("\n\nTASK:")[0])]
            understanding = "Students will understand that a scientific claim is only as strong as its evidence"
            return json.dumps({"big_ideas": ["Claims need evidence"], "understandings": [understanding],
                               "overarching_questions": ["What makes an explanation convincing?"],
                               "topical_questions": ["Why are cells so small?"], "knowledge": ["Cell parts"],
                               "skills": ["Argue from evidence"],
                               "misunderstandings": [{"misconception": "Bigger animals have bigger cells",
                                                      "pre_assess": "Ask for a prediction", "confront": "Compare sizes"}],
                               "evidence": [{"item_id": i, "kind": "quiz_test", "targets": [understanding] if n == 0 else [],
                                             "facets": ["explanation"], "problem": False, "note": "Checks recall."}
                                            for n, i in enumerate(graded)]})
        if "drafting a Course Improvement Plan" in system:
            return json.dumps({"vision": "A first-year course where students build arguments from evidence.",
                               "outcomes": [{"text": "Construct a scientific argument from evidence.", "note": "unchanged"}],
                               "ai_policy": "You may use AI to practise; cite any AI help.",
                               "open_questions": ["Keep the final exam?"]})
        if "QUICK AI VERSION" in prompt and "Topic: Engagement" in prompt and not SLOW_ONCE:
            SLOW_ONCE.append(1)  # the first Engagement turn is slow, so the test can cancel it
            import time
            time.sleep(4)
        if "QUICK AI VERSION" in prompt:
            return json.dumps({"reply": "I reviewed this topic and decided on the strongest options.",
                               "topic_updates": [], "proposed_changes": [PROPOSAL] if "Topic: Assessment" in prompt else [],
                               "next_topic": ""})
        if "INSTRUCTOR'S REQUEST" in prompt:
            return json.dumps({"title": "BIO 101 Syllabus", "html": "<h1>BIO 101 Syllabus</h1><p>Office hours added.</p>",
                               "summary_of_changes": "Added office hours.", "applied_proposals": []})
        if "revising a faculty member's course documents" in system:
            return json.dumps({"title": "BIO 101 Syllabus", "html": "<h1>BIO 101 Syllabus</h1><p>Essay outline due in week 1.</p>",
                               "summary_of_changes": "Added the outline checkpoint.", "applied_proposals": ["p-1"]})
        if "first session" in prompt:
            return json.dumps({"reply": "Here's what I see: **two modules** and weighted grading.\n- Labs are 30%\n- The essay has a rubric\nWho are your students?",
                               "topic_updates": [{"topic": "purpose", "status": "in_progress", "facts": [], "goals": [],
                                                  "open_questions": ["Who takes the course?"], "resolved_questions": []}],
                               "proposed_changes": [], "next_topic": ""})
        return json.dumps({"reply": "Thanks. One idea for the essay is an early outline.",
                           "topic_updates": [{"topic": "purpose", "status": "covered",
                                              "facts": [{"text": "First-year non-majors", "evidence": ["instructor"]}],
                                              "goals": [], "open_questions": [], "resolved_questions": ["Who takes the course?"]}],
                           "proposed_changes": [PROPOSAL], "next_topic": "outcomes"})
    def close(self):
        pass

ai_client.AIClient = FakeAI
import app as web
from model_capabilities import resolve_capabilities
import httpx
web.app.config.update(HAX_LITE_TRANSPORT=httpx.MockTransport(lambda request: httpx.Response(404, json={"error": "Not found"})))
web.app.config.update(MENTOR_DATA_ROOT=sys.argv[1], MODEL_DISCOVERY=lambda provider, saved: {
    # Deliberately out of order, as a provider sends them (newest first, not alphabetical).
    "models": [{"id": i, "name": n, "compatibility": "text", "capabilities": resolve_capabilities("openai", i)}
               for i, n in (("zeta-large", "Zeta Large"), ("gpt-4o", "GPT-4o"), ("beta-10", "beta 10"),
                            ("alpha-text", "Alpha Text"), ("beta-2", "Beta 2"))], "manual_allowed": False})
from werkzeug.serving import make_server
server = make_server("127.0.0.1", int(sys.argv[2]), web.app, threaded=True)
print("ready", flush=True)
server.serve_forever()
`;

const MAKE_EXPORT = String.raw`
import sys, zipfile
sys.path.insert(0, "tests")
from test_slim_import import text_entries
with zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr(zipfile.ZipInfo("web_resources/lecture one.mp4"), b"\0" * (2 * 1024 * 1024))
    z.writestr("web_resources/reading.pdf", b"%PDF-1.4 synthetic")
    for name, data in text_entries().items():
        z.writestr(name, data.replace("Welcome to cells.", "Welcome to cells. Thanks to Jane Smith.")
                   if name == "wiki_content/welcome.html" else data)
`;

function startApp(dataDir, extraEnv = {}) {
  const child = spawn(PYTHON, ['-c', SERVER, dataDir, String(PORT)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HAX_EXECUTION_MODE: 'local', ...extraEnv } });
  return new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(child); });
    child.on('exit', code => reject(new Error(`app exited ${code}: ${stderr}`)));
  });
}
async function acceptDialog(page) {
  const dialog = page.locator('dialog[open]');
  await dialog.waitFor();
  const message = await dialog.locator('#cc-dialog-description').textContent();
  await dialog.locator('button[type=submit]').click();
  await dialog.waitFor({ state: 'detached' });
  return message;
}

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true });
}

async function audit(page, label) {
  if (!process.env.AXE_CORE_PATH) return;
  await page.addScriptTag({ path: process.env.AXE_CORE_PATH });
  const result = await page.evaluate(() => axe.run(document, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
  }));
  assert.deepEqual(result.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })), [], label);
}

async function openBuildOptions(page, attribution = false) {
  if (!await page.locator('#cc-build-other-options').evaluate(node => node.open)) {
    await page.locator('#cc-build-other-options > summary').click();
  }
  if (attribution && !await page.locator('#cc-build-attribution').evaluate(node => node.open)) {
    await page.locator('#cc-build-attribution > summary').click();
  }
}

async function prepareQuickCourse(page) {
  await page.goto(`${ORIGIN}/mentor`);
  await page.locator('#cc-intake').waitFor({ state: 'visible' });
  await page.click('#cc-ai-toggle');
  await page.click('.cc-provider[data-provider="openai"]');
  await page.fill('#cc-key', 'sk-test-only-fixture-key');
  await page.click('#cc-key-form button[type=submit]');
  await page.locator('#cc-models').waitFor({ state: 'visible' });
  await page.selectOption('#cc-model', 'gpt-4o');
  await page.click('#cc-model-use');
  await page.waitForFunction(() => document.querySelector('#cc-ai-label').textContent.includes('gpt-4o'));
  await page.fill('#cc-docs-title', 'Network recovery fixture');
  await page.fill('#cc-docs-notes', 'A synthetic course about evaluating evidence.');
  await page.click('#cc-docs-form button[type=submit]');
  await page.locator('#cc-course').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
}

async function documentCheckpoints(page, { missingPlanning = false, loseBeforeSave = false, busyOnLoss = false } = {}) {
  const emptyPlan = { version: 1, vision: '', outcomes: [], ai_policy: '', open_questions: [], drafted_at: null, edited_at: null };
  const emptyDesign = { version: 1, big_ideas: [], understandings: [], overarching_questions: [], topical_questions: [],
    knowledge: [], skills: [], misunderstandings: [], evidence: [], drafted_at: null, edited_at: null };
  const savedPlan = { ...emptyPlan, vision: 'Instructor-edited plan: keep this.',
    edited_at: '2026-12-18T00:00:00Z' };
  const savedDesign = { ...emptyDesign, knowledge: ['Instructor design: keep this.'],
    edited_at: '2026-12-18T00:00:00Z' };
  const doc = (id, kind, item_id, status = 'draft') => ({ id, kind, item_id, status,
    title: `${kind} ${item_id || ''}`, html: `<p>${id}: saved content.</p>`, summary: 'Saved fixture.',
    applied_proposals: [], created_at: '2026-12-18T00:00:00Z', updated_at: null });
  const state = {
    busy: false, plan: missingPlanning ? emptyPlan : savedPlan,
    design: missingPlanning ? emptyDesign : savedDesign,
    documents: [doc('doc-1', 'page', 'existing-page', 'approved')],
    calls: { plan: 0, design: 0, documents: [] }, dropped: false,
  };
  const targets = [
    { kind: 'syllabus', item_id: null, title: 'Syllabus', proposals: [] },
    { kind: 'page', item_id: 'existing-page', title: 'Existing page', proposals: ['p-1'] },
    { kind: 'page', item_id: 'missing-page', title: 'Missing page', proposals: ['p-1'] },
  ];
  const planView = () => ({ busy: state.busy, plan: state.plan, consulted: true, manual: [], proposals: [{
    id: 'p-1', topic: 'assessment', title: 'Accepted instructor change', change: 'Clarify the page.',
    rationale: 'Make expectations clear.', principle: 'Clarity', effort: 'small', ai_dimension: 'none', status: 'accepted',
  }] });
  const designView = () => ({ busy: state.busy, design: state.design, consulted: true,
    stem: 'Students will understand that', evidence_kinds: {}, graded: [] });
  const docsView = () => ({ busy: state.busy, documents: state.documents, targets, items: [] });
  await page.route('**/plan', route => route.fulfill({ json: planView() }));
  await page.route('**/consult/proposals/choose', route => route.fulfill({ json: planView() }));
  await page.route('**/design', route => route.fulfill({ json: designView() }));
  await page.route('**/documents', route => route.fulfill({ json: docsView() }));
  await page.route('**/plan/draft', async route => {
    state.calls.plan++;
    state.plan = savedPlan;
    await route.abort('internetdisconnected'); // result is saved; only the response is lost
  });
  await page.route('**/design/draft', async route => {
    state.calls.design++;
    state.design = savedDesign;
    await route.abort('internetdisconnected');
  });
  await page.route('**/documents/generate', async route => {
    const { kind, item_id } = route.request().postDataJSON();
    state.calls.documents.push(`${kind}:${item_id || ''}`);
    if (!state.dropped && loseBeforeSave) {
      state.dropped = true;
      state.busy = busyOnLoss;
      await route.abort('internetdisconnected');
      return;
    }
    state.documents = [...state.documents, doc(`doc-${state.documents.length + 1}`, kind, item_id)];
    if (!state.dropped) {
      state.dropped = true;
      await route.abort('internetdisconnected');
    } else await route.fulfill({ json: docsView() });
  });
  return state;
}

test('Plan and documents recovers a saved draft and preserves existing plans, designs and approvals',
  { skip: !playwright, timeout: 90000 }, async () => {
    const app = await startApp(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-document-recovery-')));
    let browser;
    try {
      browser = await playwright.chromium.launch();
      const page = await browser.newPage();
      await prepareQuickCourse(page);
      const saved = await documentCheckpoints(page);
      const original = JSON.stringify({ plan: saved.plan, design: saved.design, approved: saved.documents[0] });
      await page.click('#tab-plan');
      await page.locator('#cc-quick-continue').waitFor({ state: 'visible' });
      assert.match(await page.textContent('#cc-quick-continue'), /Continue drafting the plan and documents/);
      await page.click('#cc-quick-continue');
      await page.waitForFunction(() => document.querySelector('#cc-status').textContent.startsWith('Drafts are ready'));
      assert.deepEqual(saved.calls, { plan: 0, design: 0, documents: ['syllabus:', 'page:missing-page'] });
      assert.equal(saved.documents.length, 3, 'lost response must not duplicate the saved syllabus');
      assert.equal(JSON.stringify({ plan: saved.plan, design: saved.design, approved: saved.documents[0] }), original);
      assert.equal(await page.locator('.cc-document').count(), 3);
      assert.equal(await page.locator('.cc-document .cc-tag:has-text("In use")').count(), 1);
      assert.equal(await page.locator('.cc-document .cc-tag:has-text("Draft")').count(), 2);
      await page.click('#tab-plan');
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      await page.click('#cc-quick-continue');
      await page.waitForFunction(() => document.querySelector('#cc-status').textContent.startsWith('Drafts are ready'));
      assert.equal(saved.calls.documents.length, 2, 'a second run does no AI work when targets are already saved');
    } finally {
      if (browser) await browser.close();
      app.kill();
    }
  });

test('Plan and documents resumes only missing work after a lost unsaved or still-running document request',
  { skip: !playwright, timeout: 90000 }, async () => {
    const app = await startApp(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-document-resume-')));
    let browser;
    try {
      browser = await playwright.chromium.launch();
      for (const busyOnLoss of [false, true]) {
        const context = await browser.newContext();
        const page = await context.newPage();
        await prepareQuickCourse(page);
        const saved = await documentCheckpoints(page, { missingPlanning: true, loseBeforeSave: true, busyOnLoss });
        await page.click('#tab-plan');
        await page.locator('#cc-quick-continue').waitFor({ state: 'visible' });
        await page.click('#cc-quick-continue');
        await page.waitForFunction(() => document.querySelector('#cc-progress-time').textContent.startsWith('Stopped'));
        assert.deepEqual(saved.calls, { plan: 1, design: 1, documents: ['syllabus:'] },
          'saved plan/design response loss must not duplicate their AI writes');
        assert.match(await page.textContent('#cc-error'), /Saved plans, designs and drafts are kept/);
        assert.equal(saved.documents.length, 1);
        if (busyOnLoss) {
          assert.match(await page.textContent('#cc-error'), /server is still working/);
          await page.click('#cc-quick-continue');
          await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
          assert.equal(saved.calls.documents.length, 1, 'an active server lease blocks new work');
        }
        saved.busy = false;
        await page.click('#tab-course');
        await page.click('#tab-plan');
        await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
        await page.click('#cc-quick-continue');
        await page.waitForFunction(() => document.querySelector('#cc-status').textContent.startsWith('Drafts are ready'));
        assert.deepEqual(saved.calls, { plan: 1, design: 1,
          documents: ['syllabus:', 'syllabus:', 'page:missing-page'] },
        'only explicit resume repeats the previously unsaved target, never the saved plan/design');
        assert.equal(saved.documents.length, 3);
        assert.equal(saved.documents[0].status, 'approved');
        await context.close();
      }
    } finally {
      if (browser) await browser.close();
      app.kill();
    }
  });

test('Quick AI recovers a saved turn after a lost response without repeating the topic',
  { skip: !playwright, timeout: 90000 }, async () => {
    const app = await startApp(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-quick-recovery-')));
    let browser;
    try {
      browser = await playwright.chromium.launch();
      const page = await browser.newPage();
      await prepareQuickCourse(page);
      let posts = 0, gets = 0, dropped = false;
      await page.route('**/consult', async route => {
        if (route.request().method() === 'POST') {
          posts++;
          if (!dropped) {
            dropped = true;
            const response = await route.fetch(); // the real route saves the fake AI's turn
            assert.equal(response.status(), 200);
            await route.abort('internetdisconnected'); // only the response is lost
            return;
          }
        } else gets++;
        await route.continue();
      });
      await page.click('#cc-quick');
      await acceptDialog(page);
      await page.waitForFunction(() => document.querySelector('#cc-status').textContent.includes('The advisor has finished'));
      assert.equal(posts, 6, 'the saved first topic must not produce a second AI POST');
      assert.ok(gets >= 2, 'lost response is reconciled with a read-only GET');
      assert.equal(await page.locator('#cc-error').isHidden(), true);
      const state = await page.evaluate(async () => {
        const workspaces = await (await fetch('/mentor/api/workspaces')).json();
        return (await (await fetch(`/mentor/api/workspaces/${workspaces[0].id}/consult`)).json()).state;
      });
      assert.equal(state.turns, 6);
      assert.ok(Object.values(state.topics).every(t => ['covered', 'skipped'].includes(t.status)));
      assert.ok(state.proposals.every(p => p.status === 'proposed'), 'recovery never accepts proposals');
    } finally {
      if (browser) await browser.close();
      app.kill();
    }
  });

test('Quick AI reports interrupted, busy, authored and proxy failures without replaying POSTs',
  { skip: !playwright, timeout: 90000 }, async () => {
    const app = await startApp(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-quick-failures-')));
    let browser;
    try {
      browser = await playwright.chromium.launch();
      for (const kind of ['network', 'busy', 'authored', 'proxy']) {
        const context = await browser.newContext();
        const page = await context.newPage();
        await prepareQuickCourse(page);
        let posts = 0, gets = 0;
        await page.route('**/consult', async route => {
          if (route.request().method() === 'POST') {
            posts++;
            if (kind === 'authored') {
              await route.fulfill({ status: 502, json: { error: 'The AI provider is limiting requests right now.',
                code: 'CONSULTATION_FAILED', request_id: '1234567890abcdef' } });
            } else if (kind === 'proxy') {
              await route.fulfill({ status: 502, contentType: 'text/html',
                body: '<html>private gateway diagnostic text</html>' });
            } else await route.abort('internetdisconnected');
            return;
          }
          gets++;
          if (kind === 'busy' && gets > 1) {
            const response = await route.fetch();
            await route.fulfill({ json: { ...await response.json(), busy: true } });
          } else await route.continue();
        });
        await page.click('#cc-quick');
        await acceptDialog(page);
        await page.waitForFunction(() => document.querySelector('#cc-progress-time').textContent.startsWith('Stopped'));
        const error = await page.locator('#cc-error').textContent();
        assert.equal(posts, 1, `${kind}: the browser must never retry the failed AI step`);
        assert.doesNotMatch(error, /Failed to fetch|private gateway diagnostic/);
        if (kind === 'authored') {
          assert.match(error, /provider is limiting requests/);
          assert.match(error, /1234567890abcdef/);
          assert.equal(gets, 1, 'an authored failure is not an ambiguous lost response');
        } else {
          assert.equal(gets, 2, 'ambiguous failure gets exactly one read-only state check');
          assert.match(error, kind === 'busy' ? /server is still working/ : /saved progress/);
        }
        assert.equal(await page.locator('body').getAttribute('aria-busy'), null);
        await context.close();
      }
    } finally {
      if (browser) await browser.close();
      app.kill();
    }
  });

test('callback and extension intake screens share accessible DDD chrome',
  { skip: !playwright, timeout: 90000 }, async () => {
    const app = await startApp(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-callback-ui-')));
    let browser;
    try {
      browser = await playwright.chromium.launch();
      const page = await browser.newPage();
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        for (const width of [360, 1280]) {
          await page.setViewportSize({ width, height: 900 });
          for (const route of ['openrouter/callback', 'canvas/callback', 'hax-lite/callback', 'import/extension']) {
            await page.goto(`${ORIGIN}/mentor/${route}`);
            await page.locator('.handoff').waitFor();
            assert.equal(await page.locator('h1').count(), 1);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
              `${route} fits ${width}px in ${colorScheme}`);
            await audit(page, `${route}: ${colorScheme}, ${width}px`);
          }
        }
      }
    } finally {
      if (browser) await browser.close();
      app.kill();
    }
  });

test('Kit entry selects an offered theme once and never exports automatically',
  { skip: !playwright, timeout: 60000 }, async () => {
    const app = await startApp(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-kit-theme-')));
    const browser = await playwright.chromium.launch();
    try {
      const page = await browser.newPage();
      const requests = [], themeWrites = [];
      let selected = 'learn-two-theme';
      page.on('request', request => {
        if (/documents\/export|hax-preview|hax-lite\/start/.test(request.url())) requests.push(request.url());
      });
      await page.route('**/build', route => route.fulfill({ json: {
        ready: false, build: null, steps: [], theme: selected,
        themes: [{ id: 'learn-two-theme', name: 'Learn' }, { id: 'clean-one', name: 'Clean' }],
      } }));
      await page.route('**/site-theme', async route => {
        selected = route.request().postDataJSON().theme;
        themeWrites.push(selected);
        await route.fulfill({ json: { theme: selected } });
      });
      await page.route('**/site-export-settings', route => route.fulfill({
        json: { author: '', license: '', source: '', rights_confirmed: false },
      }));
      await page.goto(`${ORIGIN}/mentor?theme=clean-one`);
      await page.locator('#cc-intake').waitFor({ state: 'visible' });
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      assert.deepEqual(themeWrites, [], 'the entry URL alone does not modify a workspace');
      await page.click('#tab-build');
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      assert.equal(await page.inputValue('#cc-build-theme'), 'clean-one');
      assert.deepEqual(themeWrites, ['clean-one']);
      assert.equal(new URL(page.url()).searchParams.has('theme'), false);
      await openBuildOptions(page);
      await page.selectOption('#cc-build-theme', 'learn-two-theme');
      await page.waitForFunction(() => /Theme saved/.test(document.querySelector('#cc-status').textContent));
      await page.click('#tab-course');
      await page.click('#tab-build');
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      assert.equal(await page.inputValue('#cc-build-theme'), 'learn-two-theme');
      assert.deepEqual(themeWrites, ['clean-one', 'learn-two-theme'], 'entry never overrides a later selection');
      await page.goto(`${ORIGIN}/mentor?theme=${encodeURIComponent('https://untrusted.example/theme.js')}`);
      await page.locator('#cc-intake').waitFor({ state: 'visible' });
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      await page.click('#tab-build');
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      assert.deepEqual(themeWrites, ['clean-one', 'learn-two-theme'], 'unoffered query values are ignored');
      assert.equal(await page.inputValue('#cc-build-theme'), 'learn-two-theme');
      // A fresh Kit entry is also honored after import, before any Build-tab visit.
      await page.goto(`${ORIGIN}/mentor?theme=clean-one`);
      await page.locator('#cc-intake').waitFor({ state: 'visible' });
      await page.fill('#cc-docs-title', 'Theme entry course');
      await page.fill('#cc-docs-notes', 'Students learn how to make an argument from evidence.');
      await page.click('#cc-docs-form button[type=submit]');
      await page.locator('#cc-course').waitFor({ state: 'visible' });
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      assert.equal(themeWrites.at(-1), 'clean-one');
      assert.equal(themeWrites.length, 3);
      assert.deepEqual(requests, [], 'entry never exports, previews or hands off a course automatically');
    } finally {
      await browser.close();
      app.kill();
    }
  });

test('Open in HAX is the primary above-the-fold action with explained secondary options',
  { skip: !playwright, timeout: 90000 }, async () => {
    const app = await startApp(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-build-actions-')));
    let browser;
    try {
      browser = await playwright.chromium.launch();
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
      let complete = false;
      await page.route('**/build', route => route.fulfill({ json: {
        ready: true, theme: 'learn-two-theme', themes: [{ id: 'learn-two-theme', name: 'Learn Two' }],
        steps: complete ? [] : [{ id: 'week-1', label: 'Week one' }],
        build: { mode: 'essential', pages: Array.from({ length: 40 }, (_, i) => ({
          id: `page-${i}`, title: `Review page ${i + 1}`, html: '<p>Saved synthetic course content.</p>',
          audience: 'student', built_by: 'instructor', week: 1, kind: 'page',
        })) }, manual: [],
      } }));
      await page.goto(`${ORIGIN}/mentor`);
      await page.locator('#cc-intake').waitFor({ state: 'visible' });
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      await page.click('#tab-build');
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      assert.equal(await page.locator('#cc-build-open-hax').count(), 1);
      assert.equal(await page.locator('#cc-build-open-hax').isVisible(), true);
      assert.equal(await page.locator('#cc-build-open-hax').isDisabled(), true);
      assert.match(await page.textContent('#cc-build-delivery-state'), /1 build step left/);
      assert.equal(await page.locator('#cc-build-setup').evaluate(node => node.open), true);
      assert.equal(await page.locator('#cc-build-other-options').evaluate(node => node.open), false);
      assert.equal(await page.locator('#cc-build-preview').isHidden(), true);
      assert.equal(await page.locator('#cc-hax-lite-open').isHidden(), true);
      await page.evaluate(() => {
        HaxHandoff.open = async options => { globalThis.handoffOptions = options; return { ok: true, name: 'fixture' }; };
        document.getElementById('cc-build-open-hax').click();
      });
      assert.equal(await page.evaluate(() => Boolean(globalThis.handoffOptions)), false,
        'incomplete builds must not open a tab or start a handoff');
      complete = true;
      await page.click('#tab-course');
      await page.click('#tab-build');
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      assert.equal(await page.locator('#cc-build-open-hax').isEnabled(), true);
      assert.equal(await page.locator('#cc-build-setup').evaluate(node => node.open), false);
      assert.match(await page.textContent('#cc-build-delivery-state'), /All build steps are complete/);
      assert.equal(await page.locator('#cc-build-list .cc-build-page').count(), 40);
      assert.equal(await page.locator('#cc-build-open-hax').evaluate(button =>
        Boolean(button.closest('#cc-build-delivery'))
        && !button.closest('#cc-build-pages') && !button.closest('details')), true);
      for (const [width, colorScheme, height] of [[1280, 'light', 900], [360, 'dark', 667]]) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.evaluate(() => scrollTo(0, 0));
        await page.waitForFunction(() => scrollY === 0);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `hax-primary-${colorScheme}-${width}.png`) });
        const placement = await page.locator('#cc-build-open-hax').evaluate(button => {
          const r = button.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { top: r.top, bottom: r.bottom, viewport: innerHeight, hit: hit && (hit.id || hit.localName),
            visible: r.top >= 0 && r.bottom <= innerHeight && button.contains(hit) };
        });
        assert.equal(placement.visible, true,
          `primary action is visible and unobscured at ${width}px without scrolling: ${JSON.stringify(placement)}`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          'long build content must not cause sideways scrolling');
        await audit(page, `primary HAX action: ${colorScheme}, ${width}px`);
      }
      await page.click('#cc-build-open-hax');
      await page.waitForFunction(() => document.querySelector('#cc-status').textContent.includes('Your course copy is open in HAX'));
      assert.equal(await page.evaluate(() => handoffOptions.kitId), 'course-learn-two-theme');
      await page.locator('#cc-build-other-options > summary').focus();
      await page.keyboard.press('Enter');
      await page.locator('#cc-build-preview').waitFor({ state: 'visible' });
      assert.match(await page.textContent('#cc-build-preview-title'), /Preview without editing/);
      assert.match(await page.textContent('#cc-build-downloads'), /not a HAX Browser import/);
      assert.match(await page.textContent('#cc-hax-lite-option-title'), /own HAX Lite server/);
      assert.equal(await page.locator('#cc-hax-lite-open').evaluate(node => node.classList.contains('cc-btn-quiet')), true);
      await page.click('#cc-hax-lite-open');
      await page.locator('#cc-hax-lite-address').waitFor({ state: 'visible' });
      await page.click('#cc-hax-lite-cancel');
      assert.equal(await page.locator('#cc-hax-lite').isHidden(), true);
      await audit(page, 'expanded secondary destinations on a dark phone');
      // Manually reopening completed build settings must not immediately close them.
      await page.locator('#cc-build-setup > summary').click();
      await page.click('.cc-provider[data-mode=full]');
      assert.equal(await page.locator('#cc-build-setup').evaluate(node => node.open), true);
      complete = false;
      await page.click('#tab-course');
      await page.click('#tab-build');
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      assert.equal(await page.locator('#cc-build-open-hax').isDisabled(), true);
      assert.equal(await page.locator('#cc-build-setup').evaluate(node => node.open), true);
    } finally {
      if (browser) await browser.close();
      app.kill();
    }
  });

test('DDD keyboard, dialogs, settings, partial/completed build and mobile dark mode',
  { skip: !playwright, timeout: 90000 }, async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ddd-ui-'));
    const app = await startApp(dataDir);
    const browser = await playwright.chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
      const nativeDialogs = [], errors = [];
      page.on('dialog', dialog => { nativeDialogs.push(dialog.message()); dialog.dismiss(); });
      page.on('pageerror', error => errors.push(error.message));
      let complete = false, saved = { author: '', license: '', source: '', rights_confirmed: false }, puts = 0;
      let rejectSave = false;
      await page.route('**/site-export-settings', async route => {
        if (route.request().method() === 'PUT') {
          puts++;
          if (rejectSave) {
            await route.fulfill({ status: 400, json: { error: 'Confirm permission before applying this license.' } });
            return;
          }
          saved = route.request().postDataJSON();
        }
        await route.fulfill({ json: saved });
      });
      await page.route('**/build', route => route.fulfill({ json: {
        ready: true, theme: 'learn-two-theme', themes: [{ id: 'learn-two-theme', name: 'Learn' }],
        steps: complete ? [] : [{ id: 'week-1', label: 'Week one' }],
        build: { mode: 'essential', pages: [] }, manual: [],
      } }));
      await page.goto(`${ORIGIN}/mentor`);
      await page.locator('#cc-intake').waitFor({ state: 'visible' });
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      await page.keyboard.press('Tab');
      assert.equal(await page.locator('.skip-link').evaluate(node => node === document.activeElement), true);
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('#main-content').evaluate(node => node === document.activeElement), true);
      await audit(page, 'light intake');
      await page.click('#cc-ai-toggle');
      await page.locator('[data-provider=openrouter]').focus();
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(() => document.querySelector('[data-provider=anthropic]').getAttribute('aria-checked') === 'true');
      assert.equal(await page.locator('[role=radiogroup]').first().locator('[tabindex="0"]').count(), 1);
      const heights = await page.locator('#cc-ai .cc-provider').evaluateAll(nodes => nodes.map(node => node.offsetHeight));
      assert.equal(new Set(heights).size, 1, 'provider cards have equal heights');
      await page.click('#cc-ai-toggle');

      // Prompt: Escape cancels, restores focus and makes no workspace.
      const before = await page.locator('#cc-workspace option').count();
      await page.click('#cc-new');
      await page.locator('#cc-dialog-input').waitFor();
      assert.equal(await page.locator('#cc-dialog-input').evaluate(node => node === document.activeElement), true);
      await audit(page, 'prompt dialog');
      await page.keyboard.press('Escape');
      await page.locator('dialog').waitFor({ state: 'detached' });
      assert.equal(await page.locator('#cc-new').evaluate(node => node === document.activeElement), true);
      assert.equal(await page.locator('#cc-workspace option').count(), before);
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      await page.click('#cc-new');
      await page.fill('#cc-dialog-input', 'Test course');
      await acceptDialog(page);
      await page.waitForFunction(() => document.querySelector('#cc-workspace').selectedOptions[0].textContent === 'Test course');
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      await page.click('#cc-data summary');
      await page.click('#cc-delete-course');
      const cancel = page.locator('dialog button[type=button]');
      await cancel.waitFor();
      assert.equal(await cancel.evaluate(node => node === document.activeElement), true);
      assert.equal(await page.locator('dialog .cc-btn-danger').textContent(), 'Delete course');
      await page.keyboard.press('Shift+Tab');
      assert.equal(await page.locator('dialog button[type=submit]').evaluate(node => node === document.activeElement), true, 'focus wraps inside modal');
      await page.keyboard.press('Escape');
      await page.locator('dialog').waitFor({ state: 'detached' });
      assert.equal(await page.locator('#cc-delete-course').evaluate(node => node === document.activeElement), true);

      await page.locator('#tab-course').focus();
      await page.keyboard.press('End');
      await openBuildOptions(page, true);
      await page.locator('#cc-export-author:not(:disabled)').waitFor();
      assert.equal(await page.locator('#tab-build').getAttribute('aria-selected'), 'true');
      assert.equal(await page.locator('[role=tab][tabindex="0"]').count(), 1);
      assert.equal(await page.locator('#cc-build-pages').isVisible(), true);
      assert.equal(await page.locator('#cc-build-open-hax').isVisible(), true, 'the primary destination stays discoverable');
      assert.equal(await page.locator('#cc-build-open-hax').isDisabled(), true, 'partial-ready is not finished');
      assert.equal(await page.locator('#cc-export-license').inputValue(), '');
      assert.equal(puts, 0, 'loading does not implicitly save attribution or rights');
      await page.fill('#cc-export-author', 'Faculty Example');
      await page.selectOption('#cc-export-license', 'all-rights-reserved');
      await page.fill('#cc-export-source', 'https://example.edu/source');
      await page.check('#cc-export-rights');
      assert.equal(puts, 0, 'editing requires explicit save');
      await page.click('#cc-export-settings button[type=submit]');
      await page.waitForFunction(() => /saved for future exports/.test(document.querySelector('#cc-export-settings-status').textContent));
      assert.deepEqual(saved, { author: 'Faculty Example', license: 'all-rights-reserved',
        source: 'https://example.edu/source', rights_confirmed: true });
      assert.match(await page.locator('#cc-export-settings-help').textContent(), /does not grant public remix rights/);
      rejectSave = true;
      await page.click('#cc-export-settings button[type=submit]');
      await page.locator('#cc-export-settings-error').waitFor({ state: 'visible' });
      assert.match(await page.locator('#cc-export-settings-error').textContent(), /Confirm permission/);
      rejectSave = false;
      complete = true;
      await page.click('#tab-course');
      await page.click('#tab-build');
      await page.locator('#cc-build-open-hax').waitFor({ state: 'visible' });
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
      await page.evaluate(() => { HaxHandoff.open = async options => {
        globalThis.lastHandoff = options;
        return { ok: false, error: 'invalid-site', problems: [{ severity: 'error', message: '<script>bad</script>', path: 'site.json' }] };
      }; });
      await page.click('#cc-build-open-hax');
      await page.locator('#cc-hax-preflight').waitFor({ state: 'visible' });
      assert.equal(await page.evaluate(() => lastHandoff.kitId), 'course-learn-two-theme');
      assert.match(await page.locator('#cc-hax-preflight-problems').textContent(), /<script>bad<\/script>/);
      assert.equal(await page.locator('#cc-hax-preflight-problems script').count(), 0);
      await audit(page, 'light build and settings with preflight error');
      await shot(page, 'ddd-build-light');
      await page.setViewportSize({ width: 360, height: 800 });
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile build has no sideways scroll');
      await audit(page, 'mobile dark build and settings');
      await shot(page, 'ddd-build-dark-mobile');
      await page.click('#tab-course');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile intake has no sideways scroll');
      await audit(page, 'mobile dark intake');
      await page.click('#cc-new');
      await page.locator('dialog[open]').waitFor();
      await audit(page, 'mobile dark dialog');
      await shot(page, 'ddd-dialog-dark-mobile');
      await page.keyboard.press('Escape');
      assert.deepEqual(nativeDialogs, []);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      app.kill();
    }
  });

test('instructor journey: model, export upload, course map, consultation, proposals',
  { skip: !playwright, timeout: 120000 }, async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ui-'));
    const exportPath = path.join(dataDir, 'bio101.imscc');
    execFileSync(PYTHON, ['-c', MAKE_EXPORT, exportPath], { cwd: ROOT });
    const app = await startApp(dataDir);
    const browser = await playwright.chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${ORIGIN}/mentor`);
      await page.locator('#cc-app').waitFor({ state: 'visible' });
      await page.locator('#cc-intake').waitFor({ state: 'visible' });
      assert.match(await page.locator('#cc-ai-label').textContent(), /Choose an AI model/);

      // AI model
      await page.click('#cc-ai-toggle');
      await page.click('.cc-provider[data-provider="openai"]');
      await page.fill('#cc-key', 'sk-test-only');
      await page.click('#cc-key-form button[type=submit]');
      await page.locator('#cc-models').waitFor({ state: 'visible' });
      await page.selectOption('#cc-model', 'gpt-4o');
      await page.click('#cc-model-use');
      await page.waitForFunction(() => document.querySelector('#cc-ai-label').textContent.includes('gpt-4o'));
      await shot(page, '1-intake');

      // Export upload, slimmed in the page
      await page.setInputFiles('#cc-export', exportPath);
      await page.locator('#cc-slim-import').waitFor({ state: 'visible' });
      assert.match(await page.locator('#cc-slim-text').textContent(), /media files .* stay on your computer/);
      await page.check('#cc-docs-list input[value="web_resources/reading.pdf"]');
      await page.click('#cc-slim-import');
      await page.locator('#cc-course').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#cc-course-title').textContent(), 'Biology 101: Cells');
      assert.match(await page.locator('#cc-privacy').textContent(), /removed 1 likely student detail/);
      const mapText = await page.locator('#cc-map').textContent();
      assert.match(mapText, /Essays 40%/);
      assert.match(mapText, /Lab.*30%/);
      assert.match(mapText, /Construct a scientific argument/);
      await shot(page, '2-course-map');

      // Accessibility check finds the uncaptioned video; Fix with AI drafts a revision.
      await page.click('#cc-a11y summary');
      await page.click('#cc-a11y-run');
      await page.locator('.cc-a11y-item').first().waitFor();
      assert.match(await page.locator('#cc-a11y-results').textContent(), /Video or audio has no captions track/);
      await page.click('.cc-a11y-item button:has-text("Fix with AI")');
      await page.waitForFunction(() => document.querySelector('#cc-status').textContent.includes('is in Revised documents'));

      // Consultation
      await page.click('#cc-start-consult');
      await page.click('#cc-begin-btn');
      await page.locator('#cc-composer').waitFor({ state: 'visible' });
      const opening = page.locator('.cc-msg.assistant').first();
      assert.equal(await opening.locator('strong').textContent(), 'two modules');
      assert.equal(await opening.locator('li').count(), 2);
      await page.fill('#cc-message', 'Mostly first-year non-majors.');
      await page.click('#cc-composer button[type=submit]');
      await page.waitForFunction(() => document.querySelectorAll('.cc-msg.assistant').length === 2);
      assert.match(await page.locator('#cc-topics').textContent(), /Purpose and learnerscovered/);
      assert.equal(await page.locator('#cc-topics button[aria-current=true] span').first().textContent(), 'Outcomes');
      assert.equal(await page.locator('#cc-plan-count').textContent(), '1');
      // Done with Outcomes: move on without more questions.
      await page.click('#cc-next-topic');
      await page.waitForFunction(() => document.querySelectorAll('.cc-msg.assistant').length === 3);
      assert.match(await page.locator('.cc-msg.user').last().textContent(), /I'm done with Outcomes/);
      assert.match(await page.locator('#cc-topics').textContent(), /Outcomescovered/);
      await shot(page, '3-consultation');

      // Plan: decide, draft, edit
      await page.click('#tab-plan');
      await page.locator('.cc-proposal').first().waitFor();
      assert.match(await page.locator('#cc-proposals').textContent(), /Add a graded outline before the essay.*AI-resilient assessment/s);
      // The change is ticked by default; its wording is edited behind the opened line.
      assert.equal(await page.locator('#cc-proposals .cc-pick').first().isChecked(), true);
      assert.equal(await page.locator('.cc-proposal button').first().isVisible(), false, 'tools stay folded until the change is opened');
      await page.locator('.cc-proposal > summary').first().click();
      await page.click('.cc-proposal button:has-text("Edit wording")');
      await page.click('.cc-proposal button:has-text("Save and accept")');
      await page.locator('.cc-proposal .cc-tag:has-text("Accepted")').waitFor();
      assert.equal(await page.locator('#cc-plan-count').isHidden(), true);
      await page.click('#cc-plan-details > summary');
      await page.click('#cc-plan-draft');
      await page.waitForFunction(() => document.querySelector('#cc-plan-vision').value.includes('build arguments'));
      await page.fill('#cc-plan-questions', 'Keep the final exam?\nAdd a lab practical?');
      await page.click('#cc-plan-form button[type=submit]');
      await page.waitForFunction(() => document.querySelector('#cc-status').textContent.includes('Plan saved'));
      const planHtml = await page.evaluate(async () => (await fetch(
        `/mentor/api/workspaces/${document.querySelector('#cc-workspace').value}/plan/export?format=html`)).text());
      assert.match(planHtml, /Add a lab practical\?/);
      assert.match(planHtml, /Add a graded outline before the essay/);
      await shot(page, '4-plan');

      // Revised documents
      await page.click('#tab-docs');
      await page.locator('#cc-target option').first().waitFor({ state: 'attached' });
      assert.match(await page.locator('#cc-target option').first().textContent(), /Revised syllabus \(applies 1 accepted change\)/);
      const existing = await page.locator('.cc-document').count(); // the accessibility fix draft
      await page.click('#cc-docs-more > summary');
      await page.click('#cc-generate');
      await page.waitForFunction(n => document.querySelectorAll('.cc-document').length === n + 1, existing);
      const newest = page.locator('.cc-document').first(); // newest first
      await newest.locator('summary').click();
      assert.equal(await newest.frameLocator('.cc-doc-frame').locator('h1').textContent(), 'BIO 101 Syllabus');
      await page.click('#cc-docs-next');
      await page.locator('#view-build').waitFor({ state: 'visible' });
      await page.click('#tab-docs');
      await page.locator('.cc-document').first().locator('.cc-tag:has-text("In use")').waitFor();
      const zip = await page.evaluate(async () => {
        const response = await fetch(document.querySelector('#cc-build-docs').href);
        return { status: response.status, type: response.headers.get('content-type'), size: (await response.arrayBuffer()).byteLength };
      });
      assert.deepEqual([zip.status, zip.type], [200, 'application/zip']);
      assert.ok(zip.size > 1000);
      await shot(page, '5-documents');

      // Returning later shows where we left off
      await page.reload();
      await page.locator('#cc-course').waitFor({ state: 'visible' });
      await page.click('#tab-consult');
      assert.match(await page.locator('#cc-messages').textContent(), /Welcome back.*Covered so far: Purpose and learners/s);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      app.kill();
    }
  });

test('mobile width has no horizontal scroll', { skip: !playwright, timeout: 60000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ui-'));
  const app = await startApp(dataDir);
  const browser = await playwright.chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 800 } });
    await page.goto(`${ORIGIN}/mentor`);
    await page.locator('#cc-intake').waitFor({ state: 'visible' });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    await shot(page, '6-mobile');
    assert.ok(overflow <= 0, `page scrolls horizontally by ${overflow}px`);
  } finally {
    await browser.close();
    app.kill();
  }
});

// A fake Canvas on a different site (localhost vs 127.0.0.1): real OAuth redirects.
function fakeCanvas() {
  const http = require('node:http');
  const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/extension_bundle.json'), 'utf8'));
  const c = '/api/v1/courses/101';
  const routes = {
    '/api/v1/courses': [{ id: 101, name: 'Biology 101: Cells', course_code: 'BIO-101', term: { name: 'Fall 2026' } }],
    [c]: fixture.course, [c + '/modules']: fixture.modules, [c + '/pages']: fixture.pages, [c + '/pages/welcome']: fixture.pages[0],
    [c + '/assignments']: fixture.assignments, [c + '/assignment_groups']: fixture.assignment_groups,
    [c + '/quizzes']: fixture.quizzes, [c + '/quizzes/31/questions']: fixture.quizzes[0].questions,
    [c + '/discussion_topics']: fixture.discussion_topics, [c + '/files']: fixture.files,
    [c + '/outcome_group_links']: fixture.outcomes.map(outcome => ({ outcome })),
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/login/oauth2/auth') {
      const back = new URL(url.searchParams.get('redirect_uri'));
      back.searchParams.set('code', 'good-code');
      back.searchParams.set('state', url.searchParams.get('state'));
      res.writeHead(302, { Location: back.href }).end();
      return;
    }
    if (url.pathname === '/login/oauth2/token') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const ok = req.method === 'DELETE' || new URLSearchParams(body).get('code') === 'good-code';
        res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json' }).end(JSON.stringify(ok ? { access_token: 'tok-1' } : {}));
      });
      return;
    }
    if (req.headers.authorization !== 'Bearer tok-1') { res.writeHead(401).end('{}'); return; }
    const route = routes[url.pathname];
    if (!route) { res.writeHead(404).end('{}'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('while(1);' + JSON.stringify(route));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('institutional Canvas connection: connect, choose a course, import', { skip: !playwright, timeout: 90000 }, async () => {
  const canvas = await fakeCanvas();
  const canvasOrigin = `http://localhost:${canvas.address().port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ui-'));
  const app = await startApp(dataDir, {
    HAX_CANVAS_INSTITUTIONS: JSON.stringify([{ id: 'state-u', name: 'State University', base_url: canvasOrigin,
      client_id: '1700001', client_secret_env: 'CANVAS_SECRET_STATE' }]),
    CANVAS_SECRET_STATE: 'secret-value',
  });
  const browser = await playwright.chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${ORIGIN}/mentor`);
    await page.locator('#cc-canvas-card').waitFor({ state: 'visible' });
    await page.click('#cc-canvas-go');
    await page.waitForURL(`${ORIGIN}/mentor`);
    await page.locator('#cc-canvas-pick').waitFor({ state: 'visible' });
    assert.match(await page.locator('#cc-canvas-course').textContent(), /Biology 101: Cells · Fall 2026/);
    await page.click('#cc-canvas-import');
    await page.locator('#cc-course').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#cc-course-title').textContent(), 'Biology 101: Cells');
    assert.match(await page.locator('#cc-course-meta').textContent(), /Canvas \(connected\)/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    app.kill();
    canvas.close();
  }
});

test('quick AI version, site preview and asking for changes', { skip: !playwright, timeout: 120000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ui-'));
  const exportPath = path.join(dataDir, 'bio101.imscc');
  execFileSync(PYTHON, ['-c', MAKE_EXPORT, exportPath], { cwd: ROOT });
  const app = await startApp(dataDir);
  const browser = await playwright.chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const dialogs = [];
    page.on('dialog', () => assert.fail('native browser dialogs must not be used'));
    await page.goto(`${ORIGIN}/mentor`);
    await page.locator('#cc-intake').waitFor({ state: 'visible' });
    await page.click('#cc-ai-toggle');
    // OpenRouter offers both ways in: one-click connect, or a pasted key for someone given one.
    await page.click('.cc-provider[data-provider="openrouter"]');
    assert.equal(await page.locator('#cc-openrouter').isVisible(), true, 'one-click connect is still offered');
    assert.equal(await page.locator('#cc-key-form').isVisible(), true, 'and a key can be pasted');
    assert.equal(await page.textContent('#cc-key-label'), 'OpenRouter API key');
    await page.fill('#cc-key', 'sk-or-test-only-fixture-key');
    await page.click('#cc-key-form button[type=submit]');
    await page.locator('#cc-models').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#cc-ai-connect').isHidden(), true, 'connected: the connect options are put away');
    assert.equal(await page.inputValue('#cc-key'), '', 'the key is not left in the box');
    assert.match(await page.textContent('#cc-model'), /GPT-4o/, 'the model list loads for a pasted key');
    // The recommended model comes first; then every model from A to Z, with 2 before 10.
    const groups = await page.$$eval('#cc-model optgroup', nodes => nodes.map(group =>
      [group.label, [...group.querySelectorAll('option')].map(option => option.textContent.split(' ·')[0].replace(/ \(.*\)$/, ''))]));
    assert.deepEqual(groups, [['Recommended for Course Consultant', ['GPT-4o']],
      ['All models (A to Z)', ['Alpha Text', 'Beta 2', 'beta 10', 'GPT-4o', 'Zeta Large']]]);
    await page.click('#cc-forget');
    await page.locator('#cc-openrouter').waitFor({ state: 'visible' });
    // The other providers still show only the key box.
    await page.click('.cc-provider[data-provider="openai"]');
    assert.equal(await page.locator('#cc-openrouter').isHidden(), true);
    assert.equal(await page.textContent('#cc-key-label'), 'API key');
    await page.fill('#cc-key', 'sk-test-only-fixture-key');
    await page.click('#cc-key-form button[type=submit]');
    await page.locator('#cc-models').waitFor({ state: 'visible' });
    await page.selectOption('#cc-model', 'gpt-4o');
    await page.click('#cc-model-use');
    await page.setInputFiles('#cc-export', exportPath);
    await page.locator('#cc-slim-import').waitFor({ state: 'visible' });
    await page.click('#cc-slim-import');
    await page.locator('#cc-course').waitFor({ state: 'visible' });

    // Quick AI version from the course screen: the progress panel shows each step and can cancel.
    await page.click('#cc-quick');
    dialogs.push(await acceptDialog(page));
    await page.locator('#cc-progress').waitFor({ state: 'visible' });
    await page.waitForFunction(() => /now: Engagement/.test(document.querySelector('#cc-progress-steps').textContent));
    assert.match(await page.textContent('#cc-progress-steps'), /Purpose and learners ✓/);
    await page.click('#cc-progress-cancel');
    await page.waitForFunction(() => /^Cancelled after/.test(document.querySelector('#cc-progress-time').textContent));
    assert.match(await page.textContent('#cc-error'), /Cancelled\. Everything finished before you cancelled is saved/);
    await page.click('#cc-progress-cancel'); // Close
    assert.equal(await page.locator('#cc-progress').isHidden(), true);
    // The server finishes the cancelled turn; starting again resumes where it stopped.
    await page.waitForTimeout(4500);
    await page.click('#cc-quick');
    dialogs.push(await acceptDialog(page));
    // The advisor stops at the plan: it proposes, and the instructor decides.
    await page.locator('#view-plan').waitFor({ state: 'visible', timeout: 60000 });
    assert.match(dialogs[0], /About 8–20 AI requests and [\d,]+–[\d,]+ tokens\./, 'quick confirm shows the estimate');
    assert.match(dialogs.at(-1), /About 2–14 AI requests/, 'the second run only estimates what is left');
    await page.waitForFunction(() => document.querySelector('#cc-status').textContent.includes('The advisor has finished'));
    assert.match(await page.textContent('#cc-progress-time'), /^Finished after/);
    assert.equal(await page.locator('.cc-proposal .cc-tag:has-text("Accepted")').count(), 0, 'the AI accepts nothing itself');
    assert.equal(await page.locator('#cc-plan-count').isHidden(), false, 'changes wait for the instructor');
    assert.equal(await page.locator('#cc-accept-all, #cc-approve-all, #cc-docs-zip, #cc-preview-course').count(), 0);
    assert.equal(await page.locator('#cc-proposals .cc-pick:not(:checked)').count(), 0, 'every proposed change starts ticked');
    assert.match(await page.textContent('#cc-quick-continue'), /Continue with the ticked changes/);
    await page.click('#cc-quick-continue');
    await page.locator('#view-docs').waitFor({ state: 'visible', timeout: 60000 });
    await page.waitForFunction(() => document.querySelector('#cc-status').textContent.includes('Drafts are ready'));
    // AI-written documents are drafts until the instructor approves them.
    await page.locator('.cc-document .cc-tag:has-text("Draft")').first().waitFor();
    assert.equal(await page.locator('.cc-document .cc-tag:has-text("In use")').count(), 0);
    assert.equal(await page.locator('#cc-documents .cc-pick:not(:checked)').count(), 0, 'every draft starts ticked');
    assert.equal(await page.locator('#cc-plan-count').isHidden(), true, 'no undecided changes remain');
    await shot(page, '7-quick-docs');

    // The preview opens the whole course site in a new tab, using the approved syllabus.
    // Tab 4 points to step 5, where the course site is previewed and downloaded.
    assert.equal(await page.locator('#view-docs #cc-docs-preview').count(), 0);
    await page.click('#cc-docs-next');
    await page.locator('#view-build').waitFor({ state: 'visible' });
    await page.click('#tab-docs');
    await page.locator('.cc-document .cc-tag:has-text("In use")').first().waitFor();
    assert.equal(await page.locator('.cc-document .cc-tag:has-text("Draft")').count(), 0, 'continuing puts the ticked drafts in use');
    await page.click('#tab-build');
    await page.locator('#view-build').waitFor({ state: 'visible' });
    await openBuildOptions(page);
    const [site] = await Promise.all([context.waitForEvent('page'), page.click('#cc-build-preview')]);
    await site.waitForLoadState();
    assert.match(await site.content(), /Private student-view preview/);
    assert.match(await site.locator('body').textContent(), /BIO 101 Syllabus.*Week 1.*Essay/s);
    await shot(site, '8-site-preview');
    await site.close();
    await page.click('#tab-docs');
    await page.locator('#view-docs').waitFor({ state: 'visible' });
    await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));

    // Ask for a change to the syllabus; it returns to draft for review.
    assert.equal(await page.locator('.cc-ask-input').count(), 0, 'document tools stay folded until a document is opened');
    await page.locator('.cc-document > summary').first().click();
    await page.fill('.cc-ask-input', 'Add my office hours');
    await page.click('.cc-ask button[type=submit]');
    await page.locator('.cc-document .cc-tag:has-text("Draft")').waitFor();
    assert.equal(await page.frameLocator('.cc-doc-frame').locator('p').first().textContent(), 'Office hours added.');

    // Compare with the original syllabus: changes are highlighted.
    await page.click('.cc-document button:has-text("Compare with original")');
    await page.locator('.cc-document .cc-compare').waitFor();
    assert.ok(await page.frameLocator('.cc-compare .cc-doc-frame').locator('ins').count() > 0);
    await page.click('.cc-document button:has-text("Side by side")');
    assert.equal(await page.locator('.cc-compare .cc-doc-frame').count(), 2);
    await page.click('.cc-document button:has-text("Back")');
    // History: restore the approved version from before the requested change.
    await page.click('.cc-document button:has-text("History (1)")');
    await page.click('.cc-document .cc-version button:has-text("Restore")');
    await page.waitForFunction(() => document.querySelector('.cc-document') &&
      document.querySelector('.cc-document button') && [...document.querySelectorAll('.cc-document button')].some(b => b.textContent === 'History (1)'));
    assert.equal(await page.frameLocator('.cc-document .cc-doc-frame').first().locator('p').first().textContent(), 'Essay outline due in week 1.');

    // Bulk: revise a page with one instruction.
    const before = await page.locator('.cc-document').count();
    if (!await page.locator('#cc-docs-more').evaluate(node => node.open)) await page.click('#cc-docs-more > summary');
    await page.click('.cc-bulk summary');
    await page.fill('#cc-bulk-instruction', 'Add a short why-this-matters introduction.');
    await page.check('#cc-bulk-items label:has-text("Welcome") input');
    await page.click('#cc-bulk-run');
    await page.waitForFunction(n => document.querySelectorAll('.cc-document').length === n + 1, before);

    // Share a read-only link (step 5); a visitor without the instructor's cookies can open it.
    await page.click('#tab-build');
    assert.equal(await page.locator('#cc-hax-lite-open').isVisible(), true, 'advanced publishing remains available under Other options');
    assert.equal(await page.locator('#cc-build-open-hax').isDisabled(), true, 'Open in HAX requires a finished build');
    await openBuildOptions(page);
    await page.click('#cc-share summary');
    await page.click('#cc-share-start');
    await page.locator('#cc-share-on').waitFor({ state: 'visible' });
    const shared = await page.inputValue('#cc-share-url');
    const visitor = await (await browser.newContext()).newPage();
    await visitor.goto(shared);
    await visitor.click('text=Improvement plan');
    await visitor.locator('h1').first().waitFor();
    await page.click('#cc-share-stop');
    await acceptDialog(page);
    await page.locator('#cc-share-start').waitFor({ state: 'visible' });
    assert.equal((await visitor.goto(shared)).status(), 404, 'turned-off link stops working');
    await visitor.context().close();

    // Automatic quality check of the advisor's work (step 4).
    await page.click('#tab-docs');
    await page.click('#cc-quality summary');
    await page.click('#cc-quality-run');
    await page.locator('#cc-quality-results .cc-a11y-item').first().waitFor();
    assert.match(await page.textContent('#cc-quality-summary'), /\d+ passed, \d+ to review, \d+ failed/);

    // Build the finished course: choose Full, propose the structure, move an item, build, review.
    await page.click('#tab-build');
    await page.waitForFunction(() => /About \d/.test(document.querySelector('.cc-build-cost[data-mode="full"]').textContent));
    await page.click('.cc-provider[data-mode="full"]');
    assert.equal(await page.getAttribute('.cc-provider[data-mode="full"]', 'aria-checked'), 'true');
    assert.equal(await page.getAttribute('.cc-provider[data-provider="openai"]', 'aria-checked'), 'true', 'AI choice unchanged');
    await page.click('#cc-build-propose');
    await page.locator('#cc-build-structure').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.cc-build-week').count() >= 2, true);
    await page.fill('#cc-week-1', 'Foundations of cells');
    await page.locator('#cc-build-weeks select[data-item]').first().selectOption('2');
    await page.click('#cc-build-save');
    await page.waitForFunction(() => document.querySelector('#cc-status').textContent.includes('Structure saved'));
    assert.equal(await page.inputValue('#cc-week-1'), 'Foundations of cells');
    assert.equal(await page.locator('#cc-build-open-hax').isDisabled(), true);
    await page.click('#cc-build-run');
    await acceptDialog(page);
    await page.locator('#cc-build-pages').waitFor({ state: 'visible', timeout: 60000 });
    assert.match(await page.textContent('#cc-progress-time'), /^Finished after/);
    assert.equal(await page.textContent('#cc-build-run'), 'Built');
    assert.equal(await page.locator('#cc-build-open-hax').isVisible(), true);
    await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
    assert.equal(await page.locator('#cc-build-start').isHidden(), true, 'finished build controls collapse');
    assert.equal(await page.locator('#cc-progress').evaluate(node => getComputedStyle(node).position), 'static',
      'a finished progress panel must not obscure the primary action');
    assert.equal(await page.locator('#cc-build-open-hax').evaluate(node => {
      const r = node.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight;
    }), true, 'finishing a build brings Open in HAX into view');
    // A cross-origin receiver exercises the real popup, authenticated ZIP fetch and Blob transfer.
    // No external service or actual course data is used by this regression test.
    await context.route('https://browser.hax.cloud/**', route => route.fulfill({
      contentType: 'text/html',
      body: `<script>
        const msg = (type, fields = {}) => ({protocol: 'hax-handoff', version: 1, type, ...fields});
        addEventListener('message', async event => {
          if (event.source !== opener) return;
          if (event.data.type === 'offer') {
            window.offer = event.data;
            opener.postMessage(msg('consent', {allowed: true}), event.origin);
          } else if (event.data.type === 'payload') {
            window.zipSize = event.data.data.size;
            window.zipBytes = btoa(String.fromCharCode(...new Uint8Array(await event.data.data.arrayBuffer())));
            opener.postMessage(msg('result', {ok: true, name: 'biology'}), event.origin);
          }
        });
        opener.postMessage(msg('ready', {versions: [1]}), ${JSON.stringify(ORIGIN)});
      </script>`,
    }));
    const [hax] = await Promise.all([context.waitForEvent('page'), page.click('#cc-build-open-hax')]);
    await page.waitForFunction(() => document.querySelector('#cc-status').textContent.includes('Your course copy is open in HAX'));
    assert.equal(await page.locator('#cc-build-open-hax').isEnabled(), true);
    const handed = await hax.evaluate(() => ({ size: zipSize, offered: offer.size, zip: zipBytes }));
    assert.equal(handed.size, handed.offered);
    const imported = JSON.parse(execFileSync(PYTHON, ['-c', `
import base64, io, json, sys, zipfile
with zipfile.ZipFile(io.BytesIO(base64.b64decode(sys.stdin.read()))) as z:
    site = json.loads(z.read("site.json"))
    print(json.dumps({"titles": [i["title"] for i in site["items"]],
                      "audiences": [i["metadata"]["audience"] for i in site["items"]],
                      "pages_exist": all(i["location"] in z.namelist() for i in site["items"])}))
`], { input: handed.zip, encoding: 'utf8' }));
    assert.ok(imported.pages_exist);
    assert.ok(imported.titles.length > 0);
    assert.ok(imported.audiences.every(a => a !== 'instructor'));
    await hax.close();
    await page.locator('.cc-build-page summary').first().click();
    await page.locator('.cc-build-page .cc-doc-frame').first().waitFor();
    assert.ok(await page.locator('.cc-build-page:has-text("Instructor only")').count() > 0);
    const built = await page.context().newPage();
    await built.goto(ORIGIN + await page.getAttribute('#cc-build-preview', 'href'));
    assert.match(await built.textContent('body'), /Welcome to BIO 101/);
    assert.match(await built.textContent('nav'), /Week 1: Foundations of cells/);
    await built.click('text=Week 1: Foundations of cells');
    assert.match(await built.textContent('main'), /This week's checklist/);
    await shot(built, '9-built-week');
    await built.close();
    await shot(page, '8-build');
    // Page check: HAX's own page audits, on what students will see.
    await page.click('#cc-pagecheck summary');
    await page.click('#cc-pagecheck-run');
    await page.locator('#cc-pagecheck-results .cc-banner').waitFor();
    assert.match(await page.textContent('#cc-pagecheck-summary'), /\d+ of \d+ pages to look at; 2 of 2 weeks with nothing to answer/);
    assert.match(await page.textContent('#cc-pagecheck-results'), /Single-path/);
    assert.match(await page.textContent('#cc-pagecheck-results'), /Missing: .*Ask the learner to do something/);

    // Publish to HAX Lite: the form asks for the address, path and title; a HAX Lite with publishing
    // switched off gives a clear message.
    await page.click('#cc-hax-lite-open');
    await page.fill('#cc-hax-lite-address', 'https://lite.test');
    await page.fill('#cc-hax-lite-slug', 'bio-101');
    await page.click('#cc-hax-lite button[type=submit]');
    await page.waitForFunction(() => /does not accept published sites/.test(document.querySelector('#cc-error').textContent));

    // The plan shows the accepted changes, and each can still be changed.
    await page.click('#tab-plan');
    // The course design was drafted with the plan, and is checked against the design standards.
    await page.waitForFunction(() => /Activity-oriented/.test(document.querySelector('#cc-design-rating').textContent));
    if (!await page.locator('#cc-plan-details').evaluate(node => node.open)) await page.click('#cc-plan-details > summary');
    assert.match(await page.inputValue('#cc-design-understandings'), /^a scientific claim is only as strong as its evidence$/);
    assert.match(await page.textContent('#cc-design-checks'), /No graded work asks students to do the subject on a real problem/);
    assert.match(await page.textContent('#cc-design-checks'), /The weekly plan serves the understandings/);
    // Marking the first graded work as an authentic problem and saving clears that gap.
    await page.selectOption('#cc-design-evidence fieldset >> nth=0 >> .cc-evidence-kind', 'performance_task');
    await page.check('#cc-design-evidence fieldset >> nth=0 >> .cc-evidence-problem');
    await page.click('#cc-design-form button[type=submit]');
    await page.waitForFunction(() => document.querySelector('#cc-status').textContent.includes('Design saved'));
    assert.doesNotMatch(await page.textContent('#cc-design-checks'), /No graded work asks students to do the subject/);
    await page.locator('.cc-proposal .cc-tag:has-text("Accepted")').first().waitFor();
    // Unticking changes takes effect only on continuing, and at least one change must stay ticked.
    const ticks = page.locator('#cc-proposals .cc-pick');
    const total = await ticks.count();
    await ticks.first().uncheck();
    await page.click('#cc-quick-continue');
    if (total === 1) {
      assert.match(await page.textContent('#cc-error'), /Tick at least one change/);
    } else {
      await page.locator('.cc-proposal .cc-tag:has-text("Not used")').first().waitFor({ state: 'attached' });
      await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
    }
    // The consultation shows the advisor's notes and can continue.
    await page.click('#tab-consult');
    assert.match(await page.locator('#cc-messages').textContent(), /Quick AI version: Purpose and learners/);
    assert.equal(await page.locator('#cc-composer').isVisible(), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    app.kill();
  }
});
