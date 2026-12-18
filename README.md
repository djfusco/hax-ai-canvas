# Course Consultant

A cloud app that helps a faculty member improve their whole course, not just
add AI to it. It reads an existing Canvas course, holds a structured
pedagogical conversation with the instructor (purpose, outcomes, assessment,
content, resources, engagement), and records proposed changes, each with its
reasoning, for the instructor to decide on. AI is considered within every
topic: AI-resilient assessment, AI-integrated learning, a course AI tutor, and
AI tools for the instructor.

Design: [`docs/superpowers/specs/2026-11-09-course-consultant.md`](docs/superpowers/specs/2026-11-09-course-consultant.md)
· Phase 1 plan: [`docs/superpowers/plans/2026-11-09-consultant-phase-1.md`](docs/superpowers/plans/2026-11-09-consultant-phase-1.md)

## What an instructor does
1. **Choose an AI model.** Course Consultant uses the instructor's own AI
   account: connect OpenRouter in one click or paste an OpenRouter key (for
   someone who was given one and has no OpenRouter account), or enter an
   OpenAI, Anthropic or Gemini key. The service never pays for or resells AI.
2. **Bring in the course**, one of four ways:
   - **Upload a Canvas export.** The browser reads only the export's text and
     structure. Videos and other media never leave the instructor's computer,
     so multi-gigabyte exports become a few megabytes. One optional exception,
     off by default: the instructor can tick "Include the pictures your pages
     show", which sends the small images (PNG, JPEG, GIF, WebP; 1 MiB each,
     6 MiB a course) that pages display, so the built site shows them.
   - **Use the browser extension** (`extension/`, Chrome, Edge and Firefox)
     to send the live course from Canvas using the instructor's existing
     sign-in. No token and no admin approval needed.
   - **Connect to Canvas** when the instructor's institution has registered
     Course Consultant (OAuth developer key): sign in, choose a course.
   - **Start from documents**: a syllabus, or a description of the course.
3. **Review the course map**: how the grade is actually weighted, graded work
   by week, rubric coverage, outcomes and which items address them, resources.
4. **Consult.** The consultant opens with a snapshot, asks about students and
   goals, then works through the topics in backward-design order (the
   instructor can jump). It asks before advising, then offers two or three
   options with trade-offs, citing the course itself and a named principle.
   Returning instructors see where they left off.
5. **Choose the changes.** Each proposed change is one line with a tick-box,
   ticked by default; opening a line shows the detail and lets the instructor
   edit its wording. One button, "Continue with the ticked changes", accepts
   the ticked ones and has AI draft the Course Improvement Plan (vision,
   revised outcomes, student AI policy, open questions), the course design and
   the revised documents. The plan and the design can be read or edited under
   "Plan and course design (optional)".
6. **Revised documents.** Generate a revised syllabus, assignments and
   rubrics that carry out the accepted changes. Each document is one line with
   a tick-box; one button, "Continue with the ticked documents", puts the
   ticked ones in the course. Opening a document shows it and its tools:
   **ask for changes** in plain language, or **rewrite** from the latest
   plan. Compare any revision with the original (before/after), restore
   earlier versions (the plan and each document keep their last ten), revise
   any page, or apply one instruction to many pages at once. A **course AI
   tutor kit** (system prompt, guardrails, sample questions) can be generated
   too. Every download and preview is gathered in step 5 under "Other
   options"; there, download the documents in use as Word + HTML (with the plan), or as a
   **Canvas import file (.imscc)**: pages, assignments (points, due dates,
   settings) and rubrics arrive as new, unpublished "(revised)" items in one
   module, and nothing already in the course changes.
7. **The course site.** The whole course in module order, using approved
   revised versions in place of originals. In Build, expand **Other options**
   for read-only previews: **Preview content here** checks content (including
   instructor material); **Preview HAX appearance** checks the student-facing
   theme without importing or editing. Neither is the Open in HAX action.
8. **Build the course.** The AI turns the course, consultation, plan and revised
   documents into a finished week-by-week course that follows standard
   course-design practice (backward design, alignment, a steady weekly rhythm,
   Quality Matters, TILT, UDL, balanced workload): a home page, Start here, a
   course schedule, an overview and exact checklist (due dates, points, from
   the course, never from the AI) for every week, and an instructor section
   (guide, design decisions, weekly notes, "to do by hand in Canvas"). The
   instructor section, answer keys and unpublished items appear only in the
   instructor's own preview, the Canvas import file (unpublished) and the
   documents ZIP; they are left out of the HAX site ZIP, Publish to HAX Lite,
   the HAX-theme preview and the share link. The AI's weekly time estimate is
   shown to the instructor only, until they confirm or correct it in the
   structure. Two
   options: **Essential** (structure, front pages, weekly overviews and notes;
   course pages keep their content in a consistent layout) and **Full** (every
   course page reorganised into purpose / what to do / how it's graded / using
   AI / getting help, keeping the instructor's wording, with a "keeps N% of the
   original wording" measure). Review the proposed structure (rename weeks,
   move items) before building; afterwards edit, revise or restore any page.
   Both previews, the ZIP downloads and the Canvas import file (one module per
   section, for a new course) all use the built course.
   **Open in HAX** is the main action at the top of Build, not buried in the page
   list. It stays visible with readiness guidance and enables once every build
   step is complete. After building, the screen brings it into view and collapses
   the rebuild settings. **Other options** stays collapsed until needed and
   explains previews, downloads, attribution, and advanced HAX Lite publishing.
   **Open in HAX** opens [HAX Browser](https://browser.hax.cloud/) in a new tab and, after the
   person approves the import there, transfers the student-facing HAX ZIP directly
   between tabs using `hax-handoff` v1. Instructor-only pages are excluded; the
   selected theme and included pictures travel with the site. This creates an
   editable copy, not a public deployment or a synchronized connection. Keep both
   tabs open during the transfer and allow popups for Course Consultant. The
   importer limit is 50 MiB by default (the protocol ceiling is 100 MiB); downloading
   the ZIP remains available as a fallback.
   **Other options → Connect my HAX Lite server** is only for someone with a
   separate HAX Lite server address and account—not browser.hax.cloud. It copies the course site into that account
   as a new site, using HAX Lite's "connect and approve" flow: the person approves on their
   HAX Lite; Course Consultant's server exchanges the approval for a one-use pass, uploads the
   course-site ZIP and waits for the import. The pass is kept only for that request.
9. **Accessibility check.** Automatic WCAG 2.1 checks of what students would
   see (image descriptions, link text, headings, tables, frames, captions),
   with **Fix with AI** for any page. It states what automatic checks cannot
   judge.
10. **Share a read-only link** with a colleague or instructional designer:
   the plan and course site, no sign-in needed, revocable at any time
   (90-day maximum).

Before the quick AI version or bulk revisions, Course Consultant shows an
estimate of the AI requests and tokens, and the cost when the provider
publishes prices (OpenRouter).

**Course design.** On the Plan step the AI drafts the design behind the course by
Understanding by Design, as HAX's rules ask: big ideas, enduring understandings,
essential questions, predictable misunderstandings, and which of the course's
own graded work shows each understanding. The instructor edits it. A check with
no AI follows HAX's design standards and names the result (Aligned, Partial,
Activity-oriented, Coverage-bound): an understanding nothing assesses, no
authentic task on a real problem, understanding judged by tests alone, a week
that serves no understanding. The built course opens with the big ideas and
questions, and each week says which understanding it serves
(`python/course_design.py`).

**HAX-native pages.** Each week page opens with an essential question, lists its
objectives as OER Schema learning objectives, and ends with up to four practice
questions (multiple choice, true/false, self-check) written from that week's own
pages. The AI returns the questions as data and the app writes the HAX markup
from a closed, verified list of elements (`python/hax_elements.py`), so a page
never contains an invented tag. A question is kept only when the passage it
quotes is found in the course item it names; quiz items are never a source; the
instructor is told how many questions to review. HAX outputs get the real
elements; the plain preview, Word, the documents ZIP and the Canvas import file
get the same content as ordinary HTML. Page addresses are readable
(`week-1-cells`). Design and what was verified:
[`docs/superpowers/specs/2026-11-16-hax-native-course.md`](docs/superpowers/specs/2026-11-16-hax-native-course.md).

**Videos, review and the page check.** An embedded YouTube or Vimeo video becomes
HAX's video player (other embedded frames are removed, as before). Each week
brings back one practice question from the week before and one from three weeks
before, and a closing Course review page samples every week: recalling an idea
again after a gap is what makes it stick. A Page check (step 5, no AI) applies
HAX's own page audits to what students will see: paragraphs and lists too dense
to read, each week against the events of instruction ("Presentational" when
students only read), and whether students can respond, see a goal and meet more
than text (`python/page_audit.py`).

**Quick AI version.** Instead of talking it through, the instructor can have
the AI work through every consultation topic from the course evidence
(assumptions marked) and propose changes. It decides nothing: the instructor
unticks any change they do not want and continues, and the AI then drafts
the plan and writes revised documents as drafts; the instructor unticks any
document they do not want before building the course.

**What it cannot do for you.** Course Consultant revises pages, assignments
and documents that already exist. It cannot add an assignment, split or
replace one, or change points, grade weights or due dates. Every proposed
change records whether it needs that work; such changes are flagged on the
proposal, in the plan ("To do by hand in Canvas"), on the build screen and in
the built course's instructor section, so a revised syllabus is not mistaken
for a Canvas course that already matches it.

**If Quick AI loses its connection.** A failed browser response does not prove
the server failed to save the turn. Quick AI makes one read-only state check
and continues only when the saved turn count advanced and that topic is complete.
It never automatically resends the failed AI step. Otherwise it stops with
saved-progress guidance; wait if the server is still working, then run Quick AI
again on the same course. Completed topics are skipped; do not reimport or delete
the course to recover. Server-authored consultation failures include a safe
reference matching a `Consultation failed reference=...` deployment log entry.
A JSON 502 can describe a provider or response-validation error; an HTML 502
can come from a gateway. `ERR_NETWORK_CHANGED` is a browser connection failure,
not evidence of a particular provider failure or timeout.

The **Plan and documents** stage also resumes from saved checkpoints. It keeps
existing plans, designs and drafts (including instructor edits and approvals),
and writes only missing document targets. A lost generation response is checked
with one read-only GET; the browser never automatically repeats that write.
Use **Plan → Continue plan and documents** after the connection is stable and any
server work has finished. Explicit per-item redraft controls are still available
when replacing saved work is intentional.

**Deleting data.** "Delete this course" removes a course and everything made
from it; "Delete all my courses and saved AI keys" removes everything stored
for the person. An account can hold up to 25 courses. Replacing a course
keeps the consultation and the plan and clears the revised documents and the
built course (they were written for the old course's pages). Automatic
deletion of inactive courses is not built yet (see `docs/todo.md`).

## Privacy
- Grades, submissions, student discussion replies and class lists are never
  imported, by either intake path.
- Before anything is stored or sent to an AI provider, likely student
  information is removed: student IDs, links to user profiles, names in class
  contexts ("Thanks to Jane", "Priya's post"), and emails and phone numbers.
  Emails and phone numbers are kept in the syllabus and on contact and
  support pages (titles such as "Contact your instructor", "Getting help",
  "Welcome"), where they belong to staff and offices. Titles, question banks,
  rubric ratings and outcome descriptions are covered too; file names are
  not. The instructor sees what was removed. This is a safeguard, not a
  guarantee.
- Pictures are only stored when the instructor ticks the box at upload. They
  are kept with the course, never sent to an AI provider, not checked for
  student information (the upload step says so), served only to the
  instructor, in the HAX site they download or publish, and through a share
  link they create, and deleted when the course is replaced or deleted. A
  picture or file that was not included appears in the built course as a
  short note ("Image not included: …") instead of a broken image or dead link.
- Uploaded export packages are processed in a temporary directory and never
  kept. Course models, conversations and proposals are stored per user.
- The extension's permissions and exact data use are in
  [`extension/PRIVACY.md`](extension/PRIVACY.md).

## How it is built
| Part | Where |
|---|---|
| Course model (one format for every intake path) | `python/course_model.py` |
| Slim export import (rubrics, weights, outcomes, module rules, settings) | `python/slim_import.py`, `python/imscc_import.py` |
| Browser export slimming (no dependencies; ZIP64; never reads media) | `python/app/static/slim-export.js` |
| Browser extension and its import | `extension/`, `python/canvas_api_import.py` |
| Student-information stripping | `python/privacy_strip.py` |
| Course map and AI outcome alignment | `python/course_map.py` |
| Consultation engine | `python/consultation.py` |
| Improvement plan (decisions, AI draft, Word/HTML) | `python/improvement_plan.py` |
| Revised documents (syllabus, assignment, rubric; exports) | `python/revised_documents.py` |
| Institutional Canvas connection (OAuth2, server-side reader) | `python/canvas_oauth.py`, `python/canvas_collect.py` |
| Whole-course site (preview, download) | `python/course_site.py` |
| Building the finished course | `python/course_build.py` |
| Model suggestions | `python/model_advice.py` |
| Canvas import package (.imscc) | `python/canvas_package.py` |
| Publish to HAX Lite | `python/hax_lite_publish.py` |
| HAX elements a page may use, and their plain form | `python/hax_elements.py` |
| Course design (Understanding by Design) and its check | `python/course_design.py` |
| Included pictures, and notes for what cannot be shown | `python/course_files.py` |
| Page check (HAX's chunking, instructional-events and UDL audits) | `python/page_audit.py` |
| Accessibility checks | `python/accessibility.py` |
| AI cost estimate | `python/cost_estimate.py` |
| Real-course evaluation (whole pipeline, real model) and a browser check of the built site | `scripts/evaluate_consultant.py`, `scripts/slim_export.cjs`, `scripts/check_site.cjs`, `python/quality_checks.py` |
| HAX-theme preview and static HAX site files | `python/hax_preview.py` |
| AI providers (OpenAI, Anthropic, Gemini, OpenRouter, gateways) | `python/ai_client.py`, `python/model_capabilities.py`, `python/provider_models.py` |
| Web app and API | `python/app/mentor_routes.py`, `python/app/templates/consultant.html`, `python/app/static/consultant.js` |
| Storage (Postgres in the cloud, SQLite in development) | `python/mentor_store.py`, `python/hosted_data.py` |

Every AI response is validated before it is used: known topics, statuses and
course IDs only, length limits, and proposals stored as *proposed* only. Models
never accept their own proposals, and AI-written documents are drafts until
the instructor approves them. Prompts are fitted to each model's limits from
its catalog. Long texts are shortened for a prompt: the consultation and the
syllabus revision tell the model how much was left out; other steps use the
first 12,000-20,000 characters of a page (see `docs/todo.md`). AI-written
and imported HTML is sanitized, including markup hidden in comments and CDATA
sections. All AI attempts for one step share one time budget, so a retry
cannot outlive the hosting platform's request limit.

### API (all under `/mentor/api/workspaces/<id>`)
| Route | Purpose |
|---|---|
| `POST /intake/export` | Slim package (multipart `package`) |
| `POST /intake/extension` | Extension bundle (multipart `bundle`) |
| `POST /intake/documents` | Documents and/or a description |
| `GET /course-map`, `POST /course-map/align` | Course map; AI outcome alignment |
| `GET /consult`, `POST /consult`, `POST /consult/settings` | Consultation state, a turn (`mode: opening` or `message`), topic/advice style |
| `POST /consult/proposals/<id>` | Instructor decision on a proposal (accept, reject, defer, reopen; optional edits) |
| `GET/PUT /plan`, `POST /plan/draft`, `GET /plan/export?format=docx\|html` | Improvement plan |
| `GET /documents`, `POST /documents/generate`, `PUT/DELETE /documents/<id>` | Revised documents |
| `GET /documents/<id>/export?format=docx\|html`, `GET /documents/export?format=zip\|hax\|imscc` | Downloads (approved only for packages) |
| `GET /documents/<id>/compare`, `POST /documents/<id>/restore`, `POST /plan/restore` | Before/after and version history |
| `GET /accessibility` | Accessibility report |
| `GET /page-check` | HAX's page audits on what students will see |
| `GET /estimate?action=quick\|turn\|plan\|document\|bulk&count=n&provider=p` | AI use and cost estimate |
| `GET/POST/DELETE /share` → `/mentor/shared/<signed>/` | Read-only share link |
| `POST /hax-lite/start` → HAX Lite approval → `/mentor/hax-lite/callback` → `POST /mentor/api/hax-lite/finish` | Publish to HAX Lite (see `HAX_LITE_PUBLISH_CONTRACT.md` in haxiam-orchestrator) |
| `GET /build`, `POST /build/blueprint` (`mode: essential\|full`), `PUT /build/blueprint` | Build the course: state, propose the structure, edit it |
| `POST /build/step` (`step: front\|week-N\|week-N-items-K`), `DELETE /build` | Build one step; discard the built course |
| `PUT /build/pages/<id>`, `POST /build/pages/<id>/revise\|restore` | Edit, revise or restore a built page |
| `POST /intake/canvas` | Import a course through the institutional Canvas connection |
| `POST /consult` with `mode: auto` / `advance` | Quick AI version advisor turn / move on to the next topic |
| `POST /consult/proposals/accept-all` | The instructor accepts every undecided proposal |
| `POST /documents/approve-all` | The instructor approves every draft document |
| `POST /consult/proposals/choose` (`accepted: [ids]`), `POST /documents/choose` (`approved: [ids]`) | The instructor's ticked choices, saved in one step |
| `GET/PUT /design`, `POST /design/draft` | Course design, its check against the design standards, and an AI draft |
| `DELETE /mentor/api/workspaces/<id>`, `DELETE /mentor/api/account` (`{"confirm": "DELETE"}`) | Delete a course; delete everything stored for the person |
| `POST /documents/<id>/revise` | Revise a document from an instruction |
| `GET /site/...` | Private preview of the whole course site |
| `POST /hax-preview` → `/mentor/hax/<signed>/` | HAX-theme preview (signed two-hour link, sandboxed origin) |

The HAX-theme preview loads HAX's web components from `HAX_CDN_URL`
(default `https://cdn.hax.cloud/cdn/`). Third-party scripts run under a
Content-Security-Policy `sandbox` without same-origin, so they cannot see or
use the instructor's session.

Institutional Canvas connection (under `/mentor/api/canvas`): `institutions`,
`connect`, `exchange`, `courses`, `disconnect`. Configure participating
institutions with `HAX_CANVAS_INSTITUTIONS` (JSON; see `python/canvas_oauth.py`)
and one client-secret environment variable per institution. The redirect URI
to register in Canvas is `https://<your-origin>/mentor/canvas/callback`.

## Development
Python 3.12 and Node 22.

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt -r requirements-test.txt
HAX_NO_BROWSER=1 python3 python/app/app.py     # http://127.0.0.1:5050/mentor
```

Development mode stores data in SQLite under `python/mentor_data/`. Load
`extension/` unpacked in Chrome to try the extension against it.

### Tests
```bash
python3 -m unittest discover -s tests          # Python
npm ci
npm run precheck                              # pinned contracts + Node + Python
npm run test:fuzz                             # reproducible contract/ZIP/message properties
```
Set `CC_TEST_POSTGRES_DSN` to a disposable PostgreSQL database to also run
the storage tests against real Postgres. Optional browser tests use Playwright's Chromium
and a scripted fake AI provider; no test makes paid AI calls. The live HAX test is
disabled unless explicitly enabled and sends only its synthetic fixture, never a
saved workspace. Install the pinned `requirements.txt`:
newer Anthropic SDKs than `anthropic==0.86.0` break the client.

Replay property failures with `HAX_FUZZ_SEED`, `HAX_FUZZ_PATH`, and optionally
`HAX_FUZZ_RUNS` (the default seed is fixed). For browser UI/accessibility checks,
make Playwright and its Chromium available, set `AXE_CORE_PATH` to a local
axe-core 4.11 script, then run `node --test tests-js/consultant-ui.test.cjs`.
The audit covers light/dark intake, dialogs, build/settings, and phone layouts.
The separate live receiver test is:
```bash
HAX_TEST_LIVE=1 node --test tests-js/hax-live.test.cjs
```
`HAX_TEST_BROWSER` may point to an existing Chromium executable for that live
test. It checks actual HAX consent, import, image preservation, desktop/phone
viewing, mobile editing, and refusal. It uses an isolated browser profile and
does not publish anything.

### HAX Kit contracts
Course Consultant is a **hosted Kit supplier**, not a file pack or the HAX editor.
`/.well-known/kit-supplier.json` is public, cookie-free JSON with CORS enabled.
Its three verified theme variants enter through `/mentor?theme=<offered-theme>`; only an
allowlisted choice is applied, once, and entry never automatically exports a
course. `buildsInBrowser` is false: the app's server and selected AI provider
process course content. The generator is free; the chosen AI provider may charge.
Learn Two, Twenty Six and Clean One passed real receiver and phone-edit checks.
Clean Two is not offered: the deployed editor left only 224px of content width
at a 360px viewport. Existing saved Clean Two selections fall back to Learn Two;
course content is unchanged. Reintroducing that theme requires a review branch
that adds it to the live acceptance suite and verifies the upstream fix first.

Before a ZIP is offered, a bounded reader checks its actual inventory, expanded
bytes and integrity, then runs HAX's unmodified official site checker. Errors
stop the offer; warnings are shown. The pinned checker and Kit schemas include
their licenses and SHA-256 provenance under `python/app/static/vendor/`.
`python3 scripts/hax-contracts.py --check` verifies local bytes;
`--upstream-check` verifies pinned upstream bytes; `--target-check` detects drift
against the deployed browser.hax.cloud checker without executing remote code.
Updating a pin requires review, not silently copying new acceptance rules.

Exports use stable site names and per-page `metadata.files` so retained images
and public design assets survive real HAX imports. Unused/instructor-only assets
are excluded. Static downloads include an offline reading view and direct-route
fallbacks. Unit manifests in `files/ubd/` follow PRAW's manifest contract but remain
explicit **drafts** where the original course lacks assessment, validity, GRASPS
or WHERETO decisions; no missing instructional decisions are fabricated or marked
as passing.

Attribution and licensing are explicit owner-scoped settings. No CC license is
assumed, a license choice requires an author and permission confirmation, and
replacing the source course clears that confirmation. Attribution is retained
both visibly and as a declared asset, because the current Workbench importer
initializes site-wide author/license settings independently. Review those
Workbench settings before publishing. A private copy is not automatic public
remix permission; no source lineage is invented.

The public app uses DDD tokens, upstream fonts and the shared DDD indicator,
accessible in-app confirmations, keyboard navigation, dark mode and reduced
motion. HAXcms admin/editor-only rules do not require this standalone generator
to imitate the Workbench. Certification/signing and trust-list approval remain
external processes; this app does not claim “HAX approved” or certified status.

### Browser extension release
```bash
npm run build:extension -- --origin https://your-course-consultant-site                    # Chrome, Edge
npm run build:extension -- --origin https://your-course-consultant-site --browser firefox  # Firefox
```
See [`extension/README.md`](extension/README.md).

## Deployment
Vercel (one Python function) with Neon Postgres and Neon Auth email sign-in.
Step-by-step setup, environment variables, **your own email sender (SMTP)**
and the post-deployment smoke test: [`docs/deployment.md`](docs/deployment.md).
Outstanding set-up, testing and clean-up tasks: [`docs/todo.md`](docs/todo.md).

## Known limitations
- **Not yet tested against real Canvas.** Export parsing and the extension's
  API calls follow Canvas's formats and documentation; validate with real
  courses (see the Phase 1 plan, Task 12), especially New Quizzes.
- **Upload size.** Slim packages (up to 48 MiB) and extension bundles (up to
  16 MiB) are sent in pieces under 4 MB, because hosting platforms cap request
  size, and assembled server-side.
- **Firefox** is validated by build checks and the bridge hand-off tested in
  Chromium, not in Firefox itself; run `npx web-ext lint` and try it in
  Firefox before publishing.
- **HAX-theme preview** was tested with HAX's own built components served
  locally; it relies on `cdn.hax.cloud` sending CORS headers for the sandboxed
  page. If a deployment shows a blank HAX preview, host HAX's build (from the
  `@haxtheweb/haxcms-nodejs` package's `dist/public`) and set `HAX_CDN_URL`.
  Run `tests-js/hax-preview.test.cjs` with `HAX_TEST_CDN_DIR` pointing at it.
- **Institutional connection** is OAuth2 only; LTI 1.3 (launching from inside
  Canvas) needs an institution's registration to build and test.
- **Canvas import package** follows the Canvas Common Cartridge format and
  round-trips through this app's importer; try it on a sandbox course before
  importing into a live one.
- **Quality evaluation** needs a real AI key; `scripts/evaluate_consultant.py`
  runs it and writes a report for a person to review.
