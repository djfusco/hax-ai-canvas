/* Course Consultant front end: sign-in, AI model, course intake, course map,
 * consultation and proposed changes. DOM is built with textContent only. */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const confirmAction = (message, confirmLabel, destructive = false) =>
    ConsultantUI.confirm(message, { title: confirmLabel, confirmLabel, destructive });
  const PROVIDER_NAMES = { openrouter: 'OpenRouter', anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Google Gemini' };
  const TOPIC_STATE = { not_started: 'not started', in_progress: 'in progress', covered: 'covered', skipped: 'skipped' };
  const AI_DIMENSIONS = {
    none: 'No AI component', resilient_assessment: 'AI-resilient assessment', integrated_learning: 'AI-integrated learning',
    course_tutor: 'Course AI tutor', instructor_tools: 'AI for the instructor',
  };
  const store = {
    get(key) { try { return localStorage.getItem('cc-' + key); } catch (_) { return null; } },
    set(key, value) { try { localStorage.setItem('cc-' + key, value); } catch (_) { /* optional */ } },
  };

  const state = {
    session: null, workspaces: [], workspace: null, provider: store.get('provider'), models: null,
    consult: null, map: null, scan: null, slimAbort: null, busy: false, tab: 'course', showResume: true,
    entryTheme: new URLSearchParams(location.search).get('theme'),
  };

  // ── helpers ──────────────────────────────────────────────────────────────

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child !== null && child !== undefined) node.append(child);
    return node;
  }

  const CANCELLED = 'Cancelled. Everything finished before you cancelled is saved. The step that was running may still finish on the server; click the button again to continue from where it stopped.';
  function status(text) { $('cc-status').textContent = text || ''; }
  function showError(message) {
    $('cc-error').textContent = message || '';
    $('cc-error').hidden = !message;
    if (message) $('cc-error').scrollIntoView({ block: 'nearest' });
  }

  async function api(path, options = {}) {
    const init = { credentials: 'same-origin', method: options.method || 'GET', headers: {} };
    if (init.method !== 'GET') init.headers['X-Mentor-CSRF'] = state.session ? state.session.csrf : '';
    if (options.json !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.json);
    } else if (options.form) {
      init.body = options.form;
    }
    if (state.job && state.job.controller) init.signal = state.job.controller.signal; // Cancel stops waiting
    try {
      return await ConsultantRequests.request(path, init);
    } catch (error) {
      if (error.name === 'AbortError') throw new Error(CANCELLED);
      throw error;
    }
  }

  /** Run one task at a time with a status line. Resolves true on success. */
  async function run(label, task, done = '') {
    if (state.busy) return false;
    state.busy = true;
    showError('');
    status(label);
    document.body.setAttribute('aria-busy', 'true');
    try { await task(); status(done); return true; } catch (error) { status(''); showError(error.message); return false; } finally {
      state.busy = false;
      document.body.removeAttribute('aria-busy');
    }
  }

  function plural(n, word) { return `${n} ${word}${n === 1 ? '' : 's'}`; }

  function bytes(n) {
    if (!n) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
  }

  /** Minimal, safe rendering of the consultant's text: paragraphs, bullets, **bold**. */
  function richText(text) {
    const fragment = document.createDocumentFragment();
    let list = null;
    const inline = line => {
      const parts = line.split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
      return parts.map(part => part.startsWith('**') && part.endsWith('**') ? el('strong', { text: part.slice(2, -2) }) : part);
    };
    for (const raw of String(text).split('\n')) {
      const line = raw.trim();
      const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
      if (bullet) {
        if (!list) { list = el('ul', { class: 'cc-list' }); fragment.append(list); }
        list.append(el('li', {}, inline(bullet[1])));
      } else {
        list = null;
        if (line) fragment.append(el('p', {}, inline(line)));
      }
    }
    return fragment;
  }

  // ── session and sign-in ──────────────────────────────────────────────────

  async function loadSession() {
    state.session = await api('/mentor/api/session');
    const s = state.session;
    const needsInvite = s.invite_required;
    const needsAccount = !needsInvite && (s.account_required || s.login_required);
    $('cc-signin').hidden = !(needsInvite || needsAccount);
    $('cc-invite-form').hidden = !needsInvite;
    $('cc-email-form').hidden = !needsAccount;
    $('cc-app').hidden = needsInvite || needsAccount;
    return !(needsInvite || needsAccount);
  }

  $('cc-invite-form').addEventListener('submit', event => {
    event.preventDefault();
    run('Checking invitation…', async () => {
      await api('/mentor/api/login', { method: 'POST', json: { code: $('cc-invite').value } });
      await start();
    });
  });
  $('cc-email-form').addEventListener('submit', event => {
    event.preventDefault();
    run('Sending code…', async () => {
      await api('/mentor/api/auth/send-code', { method: 'POST', json: { email: $('cc-email').value.trim() } });
      $('cc-code-form').hidden = false;
      $('cc-code').focus();
    });
  });
  $('cc-code-form').addEventListener('submit', event => {
    event.preventDefault();
    run('Signing in…', async () => {
      await api('/mentor/api/auth/verify-code', { method: 'POST',
        json: { email: $('cc-email').value.trim(), code: $('cc-code').value.trim() } });
      await start();
    });
  });

  // ── AI provider and model ────────────────────────────────────────────────

  function configured(provider) {
    return (state.session.credentials || []).some(c => c.provider === provider && c.configured);
  }

  function renderAi() {
    const provider = state.provider;
    for (const card of document.querySelectorAll('.cc-provider[data-provider]')) {
      card.setAttribute('aria-checked', String(card.dataset.provider === provider));
    }
    const ready = provider && state.models && state.models.selected;
    $('cc-ai-dot').classList.toggle('ready', Boolean(ready));
    $('cc-ai-label').textContent = ready ? `${PROVIDER_NAMES[provider]} · ${state.models.selected}` : 'Choose an AI model';
    $('cc-ai-connect').hidden = !provider || configured(provider);
    $('cc-openrouter-connect').hidden = provider !== 'openrouter';
    // Every provider takes a pasted key; OpenRouter also offers one-click connect above the box.
    $('cc-key-form').hidden = !provider;
    $('cc-key-label').textContent = provider === 'openrouter' ? 'OpenRouter API key' : 'API key';
    $('cc-models').hidden = !provider || !configured(provider);
    if (provider && configured(provider) && state.models) {
      const select = $('cc-model');
      select.replaceChildren(el('option', { value: '', text: state.models.models.length ? 'Choose a model…' : 'Refresh to list models' }));
      const option = model => {
        const price = model.pricing && model.pricing.input_per_million !== undefined
          ? ` · $${model.pricing.input_per_million}/$${model.pricing.output_per_million} per M tokens` : '';
        const tag = { slow: ' (slow for this app)', limited: ' (small limits)' }[(model.advice || {}).tier] || '';
        return el('option', { value: model.id, text: (model.name || model.id) + tag + price, selected: model.id === state.models.selected });
      };
      const suggested = (state.models.suggested || []).map(id => state.models.models.find(m => m.id === id)).filter(Boolean);
      // Alphabetical by the name shown, so a model can be found in a long list (OpenRouter has
      // hundreds). Numbers sort as numbers: "GPT-4.1" before "GPT-10". Providers send their lists
      // newest first, which the server still uses to pick the recommended models.
      const sorted = [...state.models.models].sort((a, b) =>
        (a.name || a.id).localeCompare(b.name || b.id, undefined, { numeric: true, sensitivity: 'base' }));
      if (suggested.length) {
        select.append(el('optgroup', { label: 'Recommended for Course Consultant' }, ...suggested.map(option)),
          el('optgroup', { label: 'All models (A to Z)' }, ...sorted.map(option)));
      } else {
        select.append(...sorted.map(option));
      }
      renderModelNote();
    }
  }

  // Advice for the model highlighted in the list (or the one in use).
  function renderModelNote() {
    if (!state.models) return;
    const id = $('cc-model').value || state.models.selected;
    const model = state.models.models.find(m => m.id === id);
    const advice = model && model.advice;
    const label = { recommended: 'Recommended. ', ok: '', slow: 'Not ideal. ', small: 'Budget option. ', limited: 'Not recommended. ' };
    const parts = [];
    if (advice) parts.push(label[advice.tier] + advice.note);
    const capabilities = model && model.capabilities;
    if (capabilities && capabilities.input_limit) parts.push(`Reads up to about ${Math.round(capabilities.input_limit / 1000)}k tokens.`);
    if (!model && state.models.expired) parts.push('The model list has expired; refresh it to change models.');
    if (!id && (state.models.suggested || []).length) {
      parts.push('Not sure? Pick one under “Recommended for Course Consultant”: capable models that answer in a minute or two per step.');
    }
    $('cc-model-note').textContent = parts.join(' ');
  }
  $('cc-model').addEventListener('change', renderModelNote);

  async function loadModels() {
    state.models = null;
    if (state.provider && configured(state.provider)) {
      state.models = await api(`/mentor/api/providers/${state.provider}/models`);
      if (!state.models.models.length || state.models.expired) {
        state.models = await api(`/mentor/api/providers/${state.provider}/models/refresh`, { method: 'POST', json: {} });
      }
    }
    renderAi();
  }

  function aiReady() { return Boolean(state.provider && state.models && state.models.selected); }

  function requireAiPrompt() {
    try { requireAi(); } catch (error) { showError(error.message); }
  }

  // Approximate AI use for an action, as text for a confirm dialog.
  async function estimateText(action, count = 1, extra = {}) {
    try {
      const params = new URLSearchParams({ action, count: String(count), provider: state.provider || "", ...extra });
      const e = await api(`${base()}/estimate?${params}`);
      const range = ([a, b]) => (a === b ? a.toLocaleString() : `${a.toLocaleString()}–${b.toLocaleString()}`);
      const tokens = [e.input_tokens[0] + e.output_tokens[0], e.input_tokens[1] + e.output_tokens[1]];
      const lines = [`About ${range(e.requests)} AI request${e.requests[1] === 1 ? '' : 's'} and ${range(tokens)} tokens.`];
      if (e.cost_usd) lines.push(`Estimated cost: $${e.cost_usd[0].toFixed(2)}–$${e.cost_usd[1].toFixed(2)}.`);
      lines.push(e.note);
      return lines.join('\n');
    } catch (error) {
      return 'The cost estimate is not available right now.';
    }
  }

  function requireAi() {
    if (aiReady()) return true;
    $('cc-ai').hidden = false;
    $('cc-ai-toggle').setAttribute('aria-expanded', 'true');
    throw new Error('Choose an AI provider and model first.');
  }

  $('cc-ai-toggle').addEventListener('click', () => {
    const open = $('cc-ai').hidden;
    $('cc-ai').hidden = !open;
    $('cc-ai-toggle').setAttribute('aria-expanded', String(open));
  });
  for (const card of document.querySelectorAll('.cc-provider[data-provider]')) {
    card.addEventListener('click', () => run('Loading models…', async () => {
      state.provider = card.dataset.provider;
      store.set('provider', state.provider);
      await loadModels();
    }));
  }
  $('cc-openrouter').addEventListener('click', () => run('Opening OpenRouter…', async () => {
    const { url } = await api('/mentor/api/openrouter/start', { method: 'POST', json: {} });
    window.location.assign(url);
  }));
  $('cc-key-form').addEventListener('submit', event => {
    event.preventDefault();
    run('Saving key…', async () => {
      await api('/mentor/api/credentials', { method: 'POST', json: {
        provider: state.provider, api_key: $('cc-key').value.trim(), remember: $('cc-remember').checked } });
      $('cc-key').value = '';
      await loadSession();
      await loadModels();
    });
  });
  $('cc-model-refresh').addEventListener('click', () => run('Refreshing models…', async () => {
    state.models = await api(`/mentor/api/providers/${state.provider}/models/refresh`, { method: 'POST', json: {} });
    renderAi();
  }));
  $('cc-model-use').addEventListener('click', () => run('Saving model…', async () => {
    const model = $('cc-model').value;
    if (!model) throw new Error('Choose a model from the list.');
    await api(`/mentor/api/providers/${state.provider}/model`, { method: 'PUT',
      json: { model, version: state.models.version } });
    state.models = await api(`/mentor/api/providers/${state.provider}/models`);
    renderAi();
    $('cc-ai').hidden = true;
    $('cc-ai-toggle').setAttribute('aria-expanded', 'false');
  }));
  $('cc-forget').addEventListener('click', () => run('Disconnecting…', async () => {
    await api(`/mentor/api/credentials/${state.provider}`, { method: 'DELETE' });
    await loadSession();
    await loadModels();
  }));

  // ── workspaces ───────────────────────────────────────────────────────────

  function renderWorkspaces() {
    const select = $('cc-workspace');
    select.replaceChildren(...state.workspaces.map(w =>
      el('option', { value: w.id, text: w.title, selected: state.workspace && w.id === state.workspace.id })));
    select.hidden = !state.workspaces.length;
  }

  async function loadWorkspaces() {
    const values = await api('/mentor/api/workspaces');
    state.workspaces = Array.isArray(values) ? values : (values.workspaces || []);
    if (!state.workspaces.length) {
      const created = await api('/mentor/api/workspaces', { method: 'POST', json: { title: 'My course' } });
      state.workspaces = [created];
    }
    const remembered = store.get('workspace');
    const id = (state.workspaces.find(w => w.id === remembered) || state.workspaces[0]).id;
    await openWorkspace(id);
  }

  async function openWorkspace(id) {
    state.workspace = await api(`/mentor/api/workspaces/${encodeURIComponent(id)}`);
    store.set('workspace', id);
    state.showResume = true; // "where we left off" greets a returning instructor once
    renderWorkspaces();
    await refreshCourse();
  }

  $('cc-workspace').addEventListener('change', event => run('Opening course…', () => openWorkspace(event.target.value)));
  $('cc-new').addEventListener('click', () => run('Creating…', async () => {
    const title = await ConsultantUI.prompt('Give this course a name.', 'New course',
      { title: 'Name this course', inputLabel: 'Course name', confirmLabel: 'Create course' });
    if (!title) return;
    const created = await api('/mentor/api/workspaces', { method: 'POST', json: { title: title.slice(0, 200) } });
    state.workspaces.unshift(created);
    await openWorkspace(created.id);
    selectTab('course');
  }));

  $('cc-delete-course').addEventListener('click', async () => {
    if (!state.workspace) return;
    const title = (state.workspaces.find(w => w.id === state.workspace.id) || state.workspace).title;
    if (!await confirmAction(`Delete “${title}”?\n\nThis removes the course, the consultation, the plan, the documents `
      + 'and the built course. It cannot be undone, and its shared link stops working.', 'Delete course', true)) return;
    run('Deleting the course…', async () => {
      await api(`/mentor/api/workspaces/${encodeURIComponent(state.workspace.id)}`, { method: 'DELETE' });
      state.workspace = null;
      store.set('workspace', '');
      await loadWorkspaces(); // opens another course, or starts an empty one
      selectTab('course');
    }, 'The course was deleted.');
  });
  $('cc-delete-all').addEventListener('click', async () => {
    const typed = await ConsultantUI.prompt('Delete every course and every saved AI key?\n\nThis cannot be undone. '
      + 'Type DELETE to confirm.', '', { title: 'Delete all courses and keys', inputLabel: 'Type DELETE to confirm',
      confirmLabel: 'Delete all courses and keys', destructive: true });
    if (typed !== 'DELETE') return;
    run('Deleting everything…', async () => {
      await api('/mentor/api/account', { method: 'DELETE', json: { confirm: 'DELETE' } });
      store.set('workspace', '');
      if (state.session && state.session.account) {
        await api('/mentor/api/auth/logout', { method: 'POST', json: {} }).catch(() => {});
      }
      window.location.reload();
    });
  });

  // ── tabs ─────────────────────────────────────────────────────────────────

  function selectTab(name) {
    state.tab = name;
    for (const tab of ['course', 'consult', 'plan', 'docs', 'build']) {
      $('tab-' + tab).setAttribute('aria-selected', String(tab === name));
      $('tab-' + tab).tabIndex = tab === name ? 0 : -1;
      $('view-' + tab).hidden = tab !== name;
    }
    if (name === 'consult') renderConsult();
    if (name === 'plan') run('Loading the plan…', loadPlan);
    if (name === 'docs') run('Loading documents…', loadDocuments);
    if (name === 'build') run('Loading the course build…', loadBuild);
  }
  for (const tab of ['course', 'consult', 'plan', 'docs', 'build']) $('tab-' + tab).addEventListener('click', () => selectTab(tab));
  const tabNames = ['course', 'consult', 'plan', 'docs', 'build'];
  for (const [index, name] of tabNames.entries()) {
    $('tab-' + name).tabIndex = index ? -1 : 0;
    $('tab-' + name).addEventListener('keydown', event => {
      let next;
      if (event.key === 'ArrowRight') next = (index + 1) % tabNames.length;
      if (event.key === 'ArrowLeft') next = (index + tabNames.length - 1) % tabNames.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = tabNames.length - 1;
      if (next === undefined) return;
      event.preventDefault();
      selectTab(tabNames[next]);
      $('tab-' + tabNames[next]).focus();
    });
  }

  // ── course intake ────────────────────────────────────────────────────────

  async function refreshCourse() {
    const course = state.workspace.course;
    state.map = course ? await api(`/mentor/api/workspaces/${state.workspace.id}/course-map`) : null;
    state.consult = await api(`/mentor/api/workspaces/${state.workspace.id}/consult`);
    if (course) renderCourse();
    // Reveal only after rendering, so the panel never shows half-filled.
    $('cc-intake').hidden = Boolean(course);
    $('cc-course').hidden = !course;
    renderPlanCount();
    if (state.tab === 'consult') renderConsult();
    if (state.tab === 'plan') await loadPlan();
    if (state.tab === 'docs') await loadDocuments();
    if (state.tab === 'build') await loadBuild();
  }

  function intakeForm() {
    const form = new FormData();
    form.append('revision', String(state.workspace.revision));
    form.append('instructor_name', $('cc-instructor').value.trim());
    return form;
  }

  async function afterImport(workspace) {
    state.workspace = workspace;
    if (state.entryTheme) await applyEntryTheme(await api(base() + '/build'));
    const index = state.workspaces.findIndex(w => w.id === workspace.id);
    if (index >= 0) state.workspaces[index] = workspace;
    renderWorkspaces();
    resetSlim();
    await refreshCourse();
  }

  function resetSlim() {
    if (state.slimAbort) state.slimAbort.abort();
    state.scan = null;
    state.slimAbort = null;
    $('cc-slim').hidden = true;
    $('cc-export').value = '';
  }

  $('cc-export').addEventListener('change', () => {
    const file = $('cc-export').files[0];
    if (!file) return;
    showError('');
    state.slimAbort = new AbortController();
    $('cc-slim').hidden = false;
    $('cc-slim-import').hidden = true;
    $('cc-docs').hidden = true;
    $('cc-slim-progress').value = 0;
    $('cc-slim-text').textContent = `Reading ${file.name} (${bytes(file.size)}) on your computer…`;
    SlimExport.scanExport(file, {
      signal: state.slimAbort.signal,
      onProgress: p => {
        if (p.phase === 'reading' && p.total) $('cc-slim-progress').value = p.done / p.total;
      },
    }).then(scan => {
      state.scan = { file, scan };
      $('cc-slim-progress').value = 1;
      $('cc-slim-text').textContent = `Found ${scan.stats.keptEntries} course text files. ${scan.inventory.length} media files `
        + `(${bytes(scan.stats.skippedBytes)}) stay on your computer and are listed by name only.`;
      const list = $('cc-docs-list');
      list.replaceChildren(...scan.documents.map(doc => el('label', {},
        el('input', { type: 'checkbox', value: doc.path }), `${doc.name} (${bytes(doc.bytes)})`)));
      $('cc-docs').hidden = !scan.documents.length;
      $('cc-images').hidden = !scan.images.length;
      $('cc-images-include').checked = false;
      $('cc-images-label').textContent = `${scan.images.length} picture${scan.images.length === 1 ? '' : 's'} (${bytes(scan.imageBytes)})`
        + (scan.imagesLeftOut ? `; ${scan.imagesLeftOut} more are too large to include` : '');
      $('cc-slim-import').hidden = false;
    }).catch(error => {
      if (!/cancelled/.test(error.message)) showError(error.message);
      resetSlim();
    });
  });
  $('cc-slim-cancel').addEventListener('click', resetSlim);
  $('cc-slim-import').addEventListener('click', () => run('Importing your course…', async () => {
    const { file, scan } = state.scan;
    const include = [...$('cc-docs-list').querySelectorAll('input:checked')].map(i => i.value);
    const { blob, summary } = await SlimExport.buildSlimPackage(file, scan, {
      includeDocuments: include, includeImages: !$('cc-images').hidden && $('cc-images-include').checked });
    // Send in pieces under 4 MB: hosting platforms cap request size.
    const piece = 3.5 * 1024 * 1024;
    const total = Math.max(1, Math.ceil(blob.size / piece));
    const uploadId = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
    for (let index = 0; index < total; index++) {
      status(`Uploading ${bytes(summary.slimBytes)} (from a ${bytes(summary.archiveBytes)} export): part ${index + 1} of ${total}…`);
      const chunk = new FormData();
      chunk.append('upload_id', uploadId);
      chunk.append('index', String(index));
      chunk.append('total', String(total));
      chunk.append('chunk', blob.slice(index * piece, (index + 1) * piece), 'part');
      await api(`/mentor/api/workspaces/${state.workspace.id}/intake/chunks`, { method: 'POST', form: chunk });
    }
    status('Importing your course…');
    const form = intakeForm();
    form.append('upload_id', uploadId);
    await afterImport(await api(`/mentor/api/workspaces/${state.workspace.id}/intake/export`, { method: 'POST', form }));
  }));
  // Institutional Canvas connection (only when an administrator configured it).
  let canvasLoad = 0;
  async function loadCanvas() {
    const generation = ++canvasLoad;
    const info = await api('/mentor/api/canvas/institutions').catch(() => ({ institutions: [] }));
    if (generation !== canvasLoad) return;
    $('cc-canvas-card').hidden = !info.institutions.length;
    if (!info.institutions.length) return;
    $('cc-institution').replaceChildren(...info.institutions.map(i => el('option', { value: i.id, text: i.name })));
    $('cc-canvas-connect').hidden = Boolean(info.connected);
    $('cc-canvas-pick').hidden = true;
    $('cc-canvas-import').disabled = true;
    if (info.connected) {
      const { courses } = await api('/mentor/api/canvas/courses');
      if (generation !== canvasLoad) return;
      $('cc-canvas-course').replaceChildren(...courses.map(c => el('option', { value: String(c.id),
        text: [c.name, c.term].filter(Boolean).join(' · ') })));
      $('cc-canvas-import').disabled = !courses.length;
      $('cc-canvas-pick').hidden = false;
    }
  }
  $('cc-canvas-go').addEventListener('click', () => run('Opening Canvas…', async () => {
    const { url } = await api('/mentor/api/canvas/connect', { method: 'POST', json: { institution: $('cc-institution').value } });
    window.location.assign(url);
  }));
  $('cc-canvas-import').addEventListener('click', () => run('Reading your course from Canvas… this can take a minute', async () => {
    await afterImport(await api(`/mentor/api/workspaces/${state.workspace.id}/intake/canvas`, { method: 'POST', json: {
      course_id: $('cc-canvas-course').value, revision: state.workspace.revision,
      instructor_name: $('cc-instructor').value.trim() } }));
  }));
  $('cc-canvas-disconnect').addEventListener('click', () => run('Disconnecting…', async () => {
    await api('/mentor/api/canvas/disconnect', { method: 'POST', json: {} });
    await loadCanvas();
  }));

  $('cc-docs-form').addEventListener('submit', event => {
    event.preventDefault();
    run('Reading your documents…', async () => {
      const form = intakeForm();
      form.append('title', $('cc-docs-title').value.trim());
      form.append('notes', $('cc-docs-notes').value.trim());
      for (const file of $('cc-docs-files').files) form.append('documents', file);
      await afterImport(await api(`/mentor/api/workspaces/${state.workspace.id}/intake/documents`, { method: 'POST', form }));
    });
  });
  $('cc-replace').addEventListener('click', async () => {
    if (!await confirmAction('Replace this course?\n\nKept: the consultation, the proposed changes and the plan.\n'
      + 'Cleared: the revised documents and the built course, because they were written for the old course\'s pages. '
      + 'Download anything you want to keep first.', 'Replace course', true)) return;
    $('cc-intake').hidden = false;
    $('cc-course').hidden = true;
  });
  $('cc-start-consult').addEventListener('click', () => selectTab('consult'));

  // Accessibility check (no AI); "Fix with AI" drafts a revision for review.
  function renderAccessibility(report) {
    $('cc-a11y-summary').textContent = report.items_with_issues
      ? `${report.errors} errors, ${report.warnings} warnings in ${report.items_with_issues} of ${report.items_checked} pages`
      : `No problems found in ${report.items_checked} pages`;
    const rows = report.items.map(entry => el('div', { class: 'cc-a11y-item' },
      el('div', { class: 'cc-head' }, el('strong', { text: entry.title }),
        entry.fixable ? el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Fix with AI',
          onclick: () => run(`Fixing ${entry.title}…`, async () => {
            requireAi();
            await api(`/mentor/api/workspaces/${state.workspace.id}/documents/generate`, { method: 'POST', json: {
              provider: state.provider, kind: entry.id === 'syllabus' ? 'syllabus' : 'page',
              item_id: entry.id === 'syllabus' ? null : entry.id, instruction: entry.fix_instruction } });
          }, `Draft fix for “${entry.title}” is in Revised documents. Review and approve it, then check again.`) }) : null),
      el('ul', { class: 'cc-list' }, entry.issues.map(issue => el('li', {},
        el('span', { class: 'cc-tag' + (issue.severity === 'error' ? ' warn' : ''), text: issue.severity }), ' ',
        `${issue.message} ×${issue.count} (WCAG ${issue.wcag})`)))));
    $('cc-a11y-results').replaceChildren(
      ...rows,
      report.videos_without_captions.length ? el('p', { class: 'cc-banner',
        text: `Course videos with no caption file: ${report.videos_without_captions.join(', ')}. Add captions in Canvas or your video platform.` }) : null,
      el('p', { class: 'cc-muted', text: report.limitations }));
  }
  $('cc-a11y-run').addEventListener('click', () => run('Checking accessibility…', async () => {
    renderAccessibility(await api(`/mentor/api/workspaces/${state.workspace.id}/accessibility`));
  }));

  function renderPageCheck(report) {
    const s = report.summary;
    $('cc-pagecheck-summary').textContent = `${s.pages_with_findings} of ${s.pages_checked} pages to look at`
      + (s.weeks ? `; ${s.no_response} of ${s.weeks} weeks with nothing to answer` : '');
    const yes = flag => el('span', { class: 'cc-tag' + (flag ? ' good' : ' warn'), text: flag ? 'yes' : 'no' });
    $('cc-pagecheck-results').replaceChildren(
      el('p', { class: 'cc-banner', text: report.overall }),
      ...(report.weeks.length ? [el('div', { class: 'cc-a11y-item' }, el('strong', { text: 'Each week' }),
        el('ul', { class: 'cc-list' }, report.weeks.map(w => el('li', {},
          el('strong', { text: w.title + ': ' }),
          el('span', { class: 'cc-tag' + (w.rating === 'Complete' ? ' good' : ' warn'), text: w.rating }), ' ',
          w.missing.length ? `Missing: ${w.missing.join('; ')}. ` : '',
          'Students respond ', yes(w.udl.action), ' · a goal and a prompt to reflect ', yes(w.udl.engagement),
          ' · more than text ', yes(w.udl.representation)))),
        el('p', { class: 'cc-muted', text: `No response: ${report.fixes.no_response} Text only: ${report.fixes.text_only}` }))] : []),
      ...report.pages.map(page => el('div', { class: 'cc-a11y-item' }, el('strong', { text: page.title }),
        el('ul', { class: 'cc-list' }, page.findings.map(f => el('li', {}, f.detail + ' ', el('em', { text: f.fix })))))),
      el('details', { class: 'cc-muted' }, el('summary', { text: 'What this check cannot judge' }),
        el('ul', { class: 'cc-list' }, report.not_checked.map(text => el('li', { text })))),
      el('p', { class: 'cc-muted', text: report.source }));
  }
  $('cc-pagecheck-run').addEventListener('click', () => run('Checking the pages…', async () => {
    renderPageCheck(await api(`/mentor/api/workspaces/${state.workspace.id}/page-check`));
  }));

  function renderQuality(report) {
    const { pass, warn, fail } = report.summary;
    $('cc-quality-summary').textContent = `${pass} passed, ${warn} to review, ${fail} failed`;
    const label = { pass: 'pass', warn: 'review', fail: 'fail' };
    $('cc-quality-results').replaceChildren(
      ...report.groups.map(group => el('div', { class: 'cc-a11y-item' }, el('strong', { text: group.name }),
        el('ul', { class: 'cc-list' }, group.checks.map(check => el('li', {},
          el('span', { class: 'cc-tag' + (check.status === 'pass' ? ' good' : ' warn'), text: label[check.status] }), ' ',
          el('strong', { text: check.check }), ': ', check.detail))))),
      el('p', { class: 'cc-muted', text: report.note }));
  }
  $('cc-quality-run').addEventListener('click', () => run('Checking quality…', async () => {
    renderQuality(await api(`/mentor/api/workspaces/${state.workspace.id}/quality`));
  }));

  // HAX-theme preview: a signed link to a sandboxed page that loads HAX's components.
  for (const button of document.querySelectorAll('.cc-hax-preview')) {
    button.addEventListener('click', () => {
      const tab = window.open('about:blank', '_blank'); // open now, so popup blockers allow it
      run('Preparing the HAX preview…', async () => {
        const { url } = await api(`/mentor/api/workspaces/${state.workspace.id}/hax-preview`, { method: 'POST', json: {} });
        if (tab) {
          tab.opener = null; // the preview cannot reach back to this page
          tab.location.href = url;
        } else {
          window.location.assign(url);
        }
      }).then(ok => { if (!ok && tab) tab.close(); });
    });
  }

  // ── progress panel for long, multi-step jobs (pinned at the top, with Cancel) ──
  // The site header is sticky too; keep the panel just below it (its height wraps on phones).
  const measureHeader = () => {
    const header = document.querySelector('.app-header');
    document.documentElement.style.setProperty('--cc-header-h', `${header ? header.offsetHeight : 0}px`);
  };
  measureHeader();
  window.addEventListener('resize', measureHeader);
  function minutes(ms) {
    const s = Math.round(ms / 1000);
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  }
  function renderJob() {
    const job = state.job;
    $('cc-progress').hidden = !job;
    if (!job) return;
    $('cc-progress').dataset.finished = String(Boolean(job.finished));
    const now = job.finished || Date.now();
    $('cc-progress-title').textContent = job.title;
    $('cc-progress-time').textContent = job.finished
      ? `${job.outcome} after ${minutes(now - job.started)}`
      : `running for ${minutes(now - job.started)}` + (job.stepStarted ? ` · this step ${minutes(now - job.stepStarted)}` : '');
    $('cc-progress-cancel').textContent = job.finished ? 'Close' : (job.cancelled ? 'Cancelling…' : 'Cancel');
    $('cc-progress-cancel').disabled = Boolean(job.cancelled && !job.finished);
    const icon = { pending: '○', active: '◐', done: '✓', failed: '✕', skipped: '–' };
    $('cc-progress-steps').replaceChildren(...job.steps.map(s => el('li', { 'data-status': s.status },
      el('span', { class: 'cc-progress-icon', 'aria-hidden': 'true', text: icon[s.status] }),
      el('span', {}, el('strong', { text: s.label }), s.detail ? el('span', { class: 'cc-muted', text: ' ' + s.detail }) : null))));
  }
  function startJob(title, labels) {
    state.job = { title, steps: labels.map(label => ({ label, status: 'pending', detail: '' })), started: Date.now(),
      stepStarted: null, cancelled: false, finished: null, controller: new AbortController() };
    clearInterval(state.jobTimer);
    state.jobTimer = setInterval(renderJob, 1000);
    renderJob();
  }
  function jobStep(index, detail) {
    const job = state.job;
    job.steps.forEach((s, i) => { if (i < index && s.status === 'active') s.status = 'done'; });
    if (job.steps[index].status !== 'active') job.stepStarted = Date.now();
    job.steps[index].status = 'active';
    job.steps[index].detail = detail || '';
    renderJob();
    if (job.cancelled) throw new Error(CANCELLED);
  }
  function endJob(outcome, error) {
    const job = state.job;
    if (!job) return;
    clearInterval(state.jobTimer);
    job.finished = Date.now();
    job.controller = null; // later requests are not tied to this job
    job.outcome = outcome;
    for (const s of job.steps) {
      if (s.status === 'active') s.status = error ? 'failed' : 'done';
      if (error && s.status === 'failed' && error.message !== CANCELLED) s.detail = error.message;
    }
    renderJob();
  }
  $('cc-progress-cancel').addEventListener('click', () => {
    const job = state.job;
    if (!job) return;
    if (job.finished) { state.job = null; renderJob(); return; }
    job.cancelled = true;
    job.controller.abort();
    renderJob();
  });

  /**
   * Quick AI version, in two parts with the instructor's decision between them.
   * Part 1 (quickVersion): the AI advises on every topic and proposes changes. It decides nothing.
   * Part 2 (quickDocuments): after the instructor accepts the changes they want, the AI drafts the
   * plan and writes documents, all as drafts for the instructor to approve.
   */
  async function quickVersion() {
    requireAi();
    const workspaceId = state.workspace.id;
    const ws = () => `/mentor/api/workspaces/${workspaceId}`;
    startJob('Quick AI version', ['Consultation: the advisor works through each topic']);
    try {
      // 1. The advisor works through every topic not yet covered.
      let view = await api(ws() + '/consult');
      const open = () => view.state ? view.topics.filter(t => !['covered', 'skipped'].includes(view.state.topics[t.id].status)).length : view.topics.length;
      const topicLine = current => view.topics.map(t => {
        const status = view.state ? view.state.topics[t.id].status : 'not_started';
        const mark = ['covered', 'skipped'].includes(status) ? '✓' : (t.id === current ? '…' : '');
        return t.label + (mark ? ' ' + mark : '');
      }).join(' · ');
      let guard = 0;
      while (open() && guard++ < 8) {
        const current = view.state ? view.state.current_topic : view.topics[0].id;
        const label = view.topics.find(t => t.id === current).label;
        jobStep(0, `now: ${label}. ${topicLine(current)}`);
        status(`Quick AI version: advising on ${label}…`);
        try {
          view = await api(ws() + '/consult', { method: 'POST', json: { mode: 'auto', provider: state.provider } });
        } catch (error) {
          if (error.message === CANCELLED) throw error;
          if (error.ambiguous) {
            jobStep(0, `Connection interrupted on ${label}. Checking saved progress without repeating the AI request…`);
            let checked;
            try {
              checked = await ConsultantRequests.recoverAutoTurn({
                before: view, topic: current, signal: state.job.controller.signal,
                read: () => api(ws() + '/consult'),
              });
            } catch (checkError) {
              if (checkError.message === CANCELLED || checkError.name === 'AbortError') throw new Error(CANCELLED);
              error.message += ' Saved progress could not be checked.';
            }
            if (checked && checked.recovered) {
              view = checked.view;
            } else {
              error.message += checked && checked.view && checked.view.busy
                ? ' The server is still working on this turn. Wait for it to finish, then click Quick AI version again.'
                : ' Completed topics are saved. When the connection is stable, click Quick AI version again to continue from saved progress.';
              throw error;
            }
          } else {
            error.message += ' Completed topics are saved. Resolve the reported issue, then click Quick AI version again to continue.';
            throw error;
          }
        }
        state.consult = view;
      }
      jobStep(0, topicLine(null));
      endJob('Finished');
    } catch (error) {
      endJob(error.message === CANCELLED ? 'Cancelled' : 'Stopped', error);
      throw error;
    }
    // The instructor decides: nothing is accepted for them.
    state.quickPending = true;
    selectTab('plan'); // its own loader is skipped while this task runs, so load here
    state.plan = await api(ws() + '/plan');
    renderPlan();
    renderPlanCount();
  }

  /** Part 2: draft the plan and write documents from the changes the instructor accepted. */
  async function quickDocuments() {
    requireAi();
    const workspaceId = state.workspace.id;
    const ws = () => `/mentor/api/workspaces/${workspaceId}`;
    startJob('Plan and documents', ['Draft the improvement plan and the course design', 'Write revised documents (as drafts)']);
    const signal = state.job.controller.signal;
    const readSaved = async kind => {
      const view = await api(ws() + '/' + kind);
      if (!ConsultantRequests.isSnapshot(view, kind)) {
        throw new Error('The saved ' + kind + ' could not be read safely. Reload before continuing.');
      }
      if (view.busy) throw new Error('The server is still working on this course. Wait for it to finish before continuing.');
      return view;
    };
    const draftMissing = async kind => {
      const saved = await readSaved(kind);
      if (ConsultantRequests.hasSavedDraft(saved, kind)) return saved;
      status(`Drafting the ${kind === 'plan' ? 'improvement plan' : 'course design'}…`);
      return ConsultantRequests.saveOnce({
        signal,
        write: () => api(ws() + '/' + kind + '/draft', { method: 'POST', json: { provider: state.provider } }),
        read: () => api(ws() + '/' + kind),
        isSaved: view => ConsultantRequests.hasSavedDraft(view, kind),
      });
    };
    try {
      jobStep(0, 'Checking saved work; existing plans and designs will be kept.');
      state.plan = await draftMissing('plan');
      state.design = await draftMissing('design');
      // The syllabus, then assessments touched by accepted changes, with rubrics.
      const docs = await readSaved('documents');
      state.docs = docs;
      const have = new Set(docs.documents.map(d => `${d.kind}:${d.item_id || ''}`));
      const wanted = docs.targets.filter(t => t.kind === 'syllabus' || t.proposals.length).slice(0, 13)
        .filter(t => !have.has(`${t.kind}:${t.item_id || ''}`));
      for (const [index, target] of wanted.entries()) {
        if (ConsultantRequests.hasDocument(state.docs, target)) continue;
        jobStep(1, `${index + 1} of ${wanted.length}: ${target.title}`);
        status(`Writing ${target.title} (${index + 1} of ${wanted.length})…`);
        const previousIds = state.docs.documents.map(d => d.id);
        state.docs = await ConsultantRequests.saveOnce({
          signal,
          write: () => api(ws() + '/documents/generate', { method: 'POST',
            json: { provider: state.provider, kind: target.kind, item_id: target.item_id } }),
          read: () => api(ws() + '/documents'),
          isSaved: view => ConsultantRequests.hasDocument(view, target, previousIds),
        });
      }
      jobStep(1, wanted.length ? 'Drafts saved; existing documents kept.' : 'Already written; saved documents kept.');
      endJob('Finished');
    } catch (error) {
      if (error.name === 'AbortError') error = new Error(CANCELLED);
      if (error.message !== CANCELLED) {
        error.message += error.recoveryBusy
          ? ' The server is still working on this step; wait for it to finish.'
          : error.recoveryReadFailed ? ' Saved progress could not be checked while the connection was interrupted.' : '';
        error.message += ' Saved plans, designs and drafts are kept. Once the connection is stable, open Plan and choose Continue plan and documents.';
      }
      endJob(error.message === CANCELLED ? 'Cancelled' : 'Stopped', error);
      throw error;
    }
    state.quickPending = false;
    renderPlanCount();
    selectTab('docs'); // its own loader is skipped while this task runs, so load here
    renderDocuments();
  }
  $('cc-quick').addEventListener('click', async () => {
    if (!aiReady()) { requireAiPrompt(); return; }
    if (state.busy) { showError('Something is still running. Wait for it to finish, or cancel it at the top of the page.'); return; }
    const cost = await estimateText('quick');
    if (!await confirmAction('Start the quick AI version?\n\nThe AI will work through the consultation itself, from your '
      + 'course, and propose changes with its assumptions marked. It decides nothing: you then choose which changes '
      + 'to accept, and it drafts the plan and documents for you to review. It takes a few minutes; progress shows at '
      + 'the top of the page, where you can cancel.\n\n' + cost, 'Start quick AI version')) return;
    run('Starting the quick AI version…', quickVersion,
      'The advisor has finished. Untick any change you do not want, then continue.');
  });
  // One step for the instructor's choice: save which changes are ticked, then draft from them.
  $('cc-quick-continue').addEventListener('click', async () => {
    if (state.busy) { showError('Something is still running. Wait for it to finish, or cancel it at the top of the page.'); return; }
    const accepted = [...$('cc-proposals').querySelectorAll('.cc-pick:checked')].map(input => input.dataset.id);
    if (!accepted.length) { showError('Tick at least one change to continue.'); return; }
    run('Saving your choices…', async () => {
      state.plan = await api(base() + '/consult/proposals/choose', { method: 'POST', json: { accepted } });
      state.picks = {};
      if (state.consult && state.consult.state) state.consult.state.proposals = state.plan.proposals;
      renderPlan();
      renderPlanCount();
      requireAi();
      await quickDocuments();
    }, 'Drafts are ready. Untick any document you do not want used, then continue.');
  });


  // ── course map ───────────────────────────────────────────────────────────

  function section(title, ...children) {
    return el('article', { class: 'cc-card' }, el('h2', { text: title }), ...children);
  }

  function renderCourse() {
    const course = state.workspace.course;
    const map = state.map;
    $('cc-course-title').textContent = course.title;
    const sourceLabel = { export: 'Canvas export', extension: 'Canvas (extension)', canvas: 'Canvas (connected)',
      documents: 'Your documents' }[course.source] || course.source;
    const counts = course.counts || {};
    $('cc-course-meta').textContent = [sourceLabel, map.course.code, map.course.term,
      ['pages', 'assignments', 'quizzes', 'discussions'].filter(k => counts[k]).map(k => `${counts[k]} ${k}`).join(', ')]
      .filter(Boolean).join(' · ');
    const removed = course.privacy ? course.privacy.total : 0;
    $('cc-privacy').textContent = removed
      ? `We removed ${removed} likely student detail${removed === 1 ? '' : 's'} (such as emails and names in class posts) before saving.`
      : 'No student details were found to remove. Grades, submissions and student replies are never imported.';

    const container = $('cc-map');
    container.replaceChildren();
    const grid = el('div', { class: 'cc-map' });
    container.append(grid);

    // Grading
    const grading = map.grading;
    const rows = map.assessments.slice(0, 40).map(a => el('tr', {},
      el('td', {}, a.title, ' ', el('span', { class: 'cc-tag', text: a.type }),
        a.rubric ? ' ' : null, a.rubric ? el('span', { class: 'cc-tag', text: 'rubric' }) : null),
      el('td', { class: 'num', text: a.grade_share === null ? '–' : `${a.grade_share}%` }),
      el('td', {}, el('div', { class: 'cc-bar-track' },
        el('div', { class: 'cc-bar-fill', style: `width:${Math.min(100, (a.grade_share || 0) * 2)}%` })))));
    grid.append(section('How the grade is made up',
      el('p', { class: 'cc-muted', text: grading.weighted_groups
        ? 'Weighted groups: ' + grading.groups.filter(g => g.weight !== null).map(g => `${g.name} ${g.weight}%`).join(', ')
        : 'Total points' }),
      map.assessments.length ? el('table', { class: 'cc-table' },
        el('thead', {}, el('tr', {}, el('th', { text: 'Graded item' }), el('th', { class: 'num', text: 'Share' }), el('th', { text: '' }))),
        el('tbody', {}, rows)) : el('p', { text: 'No graded items were found.' }),
      map.assessment_summary.high_stakes.length
        ? el('p', {}, el('span', { class: 'cc-tag warn', text: 'High stakes' }), ' ' + map.assessment_summary.high_stakes.join(', ')) : null));

    // Workload
    if (map.workload.length) {
      // Fill empty weeks between the first and last due week so gaps are visible.
      const byWeek = Object.fromEntries(map.workload.map(w => [w.week, w]));
      const first = map.workload[0].week;
      const last = map.workload[map.workload.length - 1].week;
      const weeks = [];
      for (let n = first; n <= last && weeks.length < 40; n++) {
        weeks.push(byWeek[n] || { week: n, graded_items: 0, grade_share: 0, titles: [] });
      }
      const peak = Math.max(...weeks.map(w => w.grade_share || w.graded_items), 1);
      grid.append(section('Graded work by week',
        el('div', { class: 'cc-weeks', role: 'img', 'aria-label': map.workload.map(w =>
          `Week ${w.week}: ${w.graded_items} items, ${w.grade_share}% of grade`).join('; ') },
          weeks.map(w => el('div', { class: 'cc-week', title: `${w.titles.join(', ')}` },
            el('div', { style: `height:${Math.max(4, 90 * (w.grade_share || w.graded_items) / peak)}px` }), `W${w.week}`))),
        map.assessment_summary.undated.length
          ? el('p', { class: 'cc-muted', text: `No due date: ${map.assessment_summary.undated.join(', ')}` }) : null));
    }

    // Outcomes
    const outcomes = map.outcomes;
    grid.append(section('Learning outcomes',
      outcomes.length ? el('ul', { class: 'cc-list' }, outcomes.map(o => el('li', {}, o.title, ' ',
        el('span', { class: 'cc-tag' + (o.aligned_items.length + o.proposed_items.length ? '' : ' warn'),
          text: plural(o.aligned_items.length + o.proposed_items.length, 'linked item')
            + (o.proposed_items.length ? ' (proposed)' : '') }))))
        : el('p', { text: 'No learning outcomes were found in Canvas.' }),
      el('p', { class: 'cc-muted', text: map.alignment_status === 'proposed'
        ? 'Links marked “proposed” were suggested by AI; you’ll confirm them in the consultation.'
        : 'AI can propose which assignments address each outcome, or find outcomes stated in your syllabus.' }),
      el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Map outcomes with AI',
        onclick: () => run('Mapping outcomes…', async () => {
          requireAi();
          state.map = await api(`/mentor/api/workspaces/${state.workspace.id}/course-map/align`,
            { method: 'POST', json: { provider: state.provider } });
          renderCourse();
        }) })));

    // Structure and resources
    const resources = map.resources;
    const media = Object.entries(resources.media).map(([kind, v]) => `${v.files} ${kind} (${bytes(v.bytes)})`);
    grid.append(section('Structure and resources',
      el('ul', { class: 'cc-list' },
        el('li', { text: `${map.structure.modules.length} modules` + (map.structure.items_outside_modules
          ? `; ${map.structure.items_outside_modules} items outside modules` : '') }),
        media.length ? el('li', { text: 'Media: ' + media.join(', ') }) : null,
        Object.keys(resources.link_domains).length ? el('li', { text: 'Links to: ' + Object.keys(resources.link_domains).slice(0, 8).join(', ') }) : null,
        resources.external_tools.length ? el('li', { text: 'Tools: ' + resources.external_tools.slice(0, 8).join(', ') }) : null,
        ...resources.syllabus_readings.slice(0, 4).map(r => el('li', { text: 'Reading: ' + r })))));
  }

  // ── consultation ─────────────────────────────────────────────────────────

  function renderConsult() {
    const view = state.consult;
    if (!view) return;
    const hasCourse = Boolean(state.workspace && state.workspace.course);
    const consultState = view.state;
    const current = consultState ? consultState.current_topic : 'purpose';
    $('cc-topics').replaceChildren(...view.topics.map(topic => {
      const topicState = consultState ? consultState.topics[topic.id].status : 'not_started';
      return el('li', {}, el('button', { type: 'button', 'aria-current': String(topic.id === current),
        onclick: () => run('Switching topic…', async () => {
          state.consult = await api(`/mentor/api/workspaces/${state.workspace.id}/consult/settings`,
            { method: 'POST', json: { topic: topic.id } });
          renderConsult();
        }) }, el('span', { text: topic.label }), el('span', { class: 'cc-topic-state ' + topicState, text: TOPIC_STATE[topicState] })));
    }));
    $('cc-directness').value = consultState ? consultState.directness : 'balanced';
    const messages = $('cc-messages');
    messages.replaceChildren();
    if (!hasCourse) {
      messages.append(el('p', { class: 'cc-banner', text: 'Bring in your course first (step 1).' }));
    }
    if (state.showResume && view.resume && view.messages.length) {
      messages.append(el('div', { class: 'cc-msg assistant' }, richText(view.resume)));
    }
    for (const message of view.messages) {
      messages.append(el('div', { class: 'cc-msg ' + (message.role === 'user' ? 'user' : 'assistant') }, richText(message.content)));
    }
    const started = consultState && consultState.turns > 0;
    const remaining = consultState ? view.topics.filter(t => t.id !== current &&
      ['not_started', 'in_progress'].includes(consultState.topics[t.id].status)).length : 0;
    $('cc-next-topic').hidden = !hasCourse || !started || !remaining;
    $('cc-begin').hidden = !hasCourse || started;
    $('cc-composer').hidden = !hasCourse || !started;
  }

  async function consultTurn(body, pendingText) {
    requireAi();
    const messages = $('cc-messages');
    if (pendingText) messages.append(el('div', { class: 'cc-msg user' }, richText(pendingText)));
    const pending = el('div', { class: 'cc-msg pending', text: 'The consultant is thinking…' });
    messages.append(pending);
    pending.scrollIntoView({ block: 'nearest' });
    try {
      state.consult = await api(`/mentor/api/workspaces/${state.workspace.id}/consult`,
        { method: 'POST', json: { provider: state.provider, ...body } });
      state.showResume = false;
    } finally {
      pending.remove();
    }
    renderConsult();
    renderPlanCount();
    const last = $('cc-messages').lastElementChild;
    if (last) last.scrollIntoView({ block: 'nearest' });
  }

  $('cc-begin-btn').addEventListener('click', () => run('Starting the consultation…', () => consultTurn({ mode: 'opening' })));
  $('cc-next-topic').addEventListener('click', () => {
    const label = $('cc-topics').querySelector('button[aria-current=true] span');
    run('Moving to the next topic…', () => consultTurn({ mode: 'advance' },
      `I'm done with ${label ? label.textContent : 'this topic'}. Let's move on.`));
  });
  $('cc-composer').addEventListener('submit', event => {
    event.preventDefault();
    const message = $('cc-message').value.trim();
    if (!message) return;
    run('Waiting for the consultant…', async () => {
      await consultTurn({ message }, message);
      $('cc-message').value = '';
    });
  });
  $('cc-message').addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) $('cc-composer').requestSubmit();
  });
  $('cc-directness').addEventListener('change', event => run('Saving…', async () => {
    state.consult = await api(`/mentor/api/workspaces/${state.workspace.id}/consult/settings`,
      { method: 'POST', json: { directness: event.target.value } });
  }));

  // ── plan ─────────────────────────────────────────────────────────────────

  const STATUS_LABELS = { proposed: 'Undecided', accepted: 'Accepted', rejected: 'Rejected', deferred: 'Deferred' };

  function proposals() {
    return (state.consult && state.consult.state && state.consult.state.proposals) || [];
  }

  function renderPlanCount() {
    const waiting = proposals().filter(p => p.status === 'proposed').length;
    $('cc-plan-count').textContent = String(waiting);
    $('cc-plan-count').hidden = !waiting;
  }

  function base() { return `/mentor/api/workspaces/${state.workspace.id}`; }

  async function loadPlan() {
    state.plan = await api(base() + '/plan');
    renderPlan();
    state.design = await api(base() + '/design');
    renderDesign();
  }

  // ── course design (Understanding by Design) ──────────────────────────────

  function renderDesign() {
    const view = state.design;
    if (!view) return;
    const d = view.design;
    const stem = new RegExp('^' + view.stem + '\\s*', 'i');
    const short = text => text.replace(stem, '');
    $('cc-design-ideas').value = d.big_ideas.join('\n');
    $('cc-design-understandings').value = d.understandings.map(short).join('\n');
    $('cc-design-overarching').value = d.overarching_questions.join('\n');
    $('cc-design-topical').value = d.topical_questions.join('\n');
    $('cc-design-knowledge').value = d.knowledge.join('\n');
    $('cc-design-skills').value = d.skills.join('\n');
    $('cc-design-wrong').value = d.misunderstandings.map(m => [m.misconception, m.pre_assess, m.confront].join(' | ')).join('\n');
    $('cc-design-draft').textContent = d.drafted_at || d.edited_at ? 'Draft the design again' : 'Draft the design with AI';
    const audit = view.audit;
    $('cc-design-rating').hidden = !audit;
    $('cc-design-unchecked').hidden = !audit;
    if (audit) {
      $('cc-design-rating').replaceChildren(el('strong', { text: audit.rating + '. ' }), audit.summary);
      const label = { pass: 'Met', warn: 'Gap', todo: 'Later' };
      $('cc-design-checks').replaceChildren(...(audit.rating === 'Not designed yet' ? [] : audit.checks.map(c =>
        el('li', {}, el('span', { class: 'cc-tag' + (c.status === 'pass' ? ' good' : c.status === 'warn' ? ' warn' : ''),
          text: label[c.status] }), ' ', el('strong', { text: c.name + '. ' }), c.detail))));
      $('cc-design-unchecked-list').replaceChildren(...audit.not_checked.map(text => el('li', { text })));
    }
    const titles = Object.fromEntries(view.graded.map(g => [g.id, g.title]));
    const rows = d.evidence.length ? d.evidence : view.graded.map(g => ({ item_id: g.id, kind: 'quiz_test', targets: [], facets: [], problem: false, note: '' }));
    $('cc-design-evidence').replaceChildren(...(d.understandings.length ? rows.map(e => el('fieldset', { class: 'cc-evidence', 'data-item': e.item_id },
      el('legend', { text: titles[e.item_id] || e.item_id }),
      el('label', {}, 'Kind of evidence ', el('select', { class: 'cc-evidence-kind' },
        Object.entries(view.evidence_kinds).map(([value, text]) => el('option', { value, text, selected: value === e.kind })))),
      el('label', {}, el('input', { type: 'checkbox', class: 'cc-evidence-problem', checked: Boolean(e.problem) }),
        ' A real problem, not an exercise'),
      e.note ? el('p', { class: 'cc-muted', text: e.note }) : null,
      ...d.understandings.map(u => el('label', {}, el('input', { type: 'checkbox', class: 'cc-evidence-target', value: u,
        checked: e.targets.includes(u) }), ' ' + short(u)))))
      : [el('p', { class: 'cc-banner', text: 'Write the understandings first; then say which graded work shows each one.' })]));
  }

  function designFromForm() {
    const lines = id => $(id).value.split('\n').map(l => l.trim()).filter(Boolean);
    const previous = Object.fromEntries(state.design.design.evidence.map(e => [e.item_id, e]));
    return {
      big_ideas: lines('cc-design-ideas'), understandings: lines('cc-design-understandings'),
      overarching_questions: lines('cc-design-overarching'), topical_questions: lines('cc-design-topical'),
      knowledge: lines('cc-design-knowledge'), skills: lines('cc-design-skills'),
      misunderstandings: lines('cc-design-wrong').map(line => {
        const [misconception, pre_assess, confront] = line.split('|').map(part => part.trim());
        return { misconception, pre_assess: pre_assess || '', confront: confront || '' };
      }),
      evidence: [...$('cc-design-evidence').querySelectorAll('fieldset[data-item]')].map(box => ({
        ...(previous[box.dataset.item] || { facets: [], note: '' }), item_id: box.dataset.item,
        kind: box.querySelector('.cc-evidence-kind').value, problem: box.querySelector('.cc-evidence-problem').checked,
        targets: [...box.querySelectorAll('.cc-evidence-target:checked')].map(input => input.value) })),
    };
  }

  $('cc-design-form').addEventListener('submit', event => {
    event.preventDefault();
    run('Saving the design…', async () => {
      state.design = await api(base() + '/design', { method: 'PUT', json: designFromForm() });
      renderDesign();
    }, 'Design saved. The check below is up to date.');
  });
  $('cc-design-draft').addEventListener('click', async () => {
    if (!aiReady()) { requireAiPrompt(); return; }
    const d = state.design && state.design.design;
    if (d && d.understandings.length && !await confirmAction('Draft the design again? This replaces what is written below.', 'Replace design draft', true)) return;
    run('Drafting the course design… this can take a minute or two', async () => {
      state.design = await api(base() + '/design/draft', { method: 'POST', json: { provider: state.provider } });
      renderDesign();
    }, 'Design drafted. Read it, correct anything that is not your course, and save.');
  });

  function decide(id, status, edits = {}) {
    return run('Saving…', async () => {
      state.plan = await api(`${base()}/consult/proposals/${encodeURIComponent(id)}`, { method: 'POST', json: { status, ...edits } });
      if (state.consult && state.consult.state) state.consult.state.proposals = state.plan.proposals;
      renderPlan();
      renderPlanCount();
    });
  }

  // A change is one row: a tick-box (use it or not) and a line that opens to show the detail.
  function proposalCard(p, topics) {
    const picks = (state.picks ||= {});
    const pick = el('input', { type: 'checkbox', class: 'cc-pick', 'data-id': p.id, 'aria-label': `Use this change: ${p.title}`,
      checked: p.id in picks ? picks[p.id] : (p.status === 'accepted' || p.status === 'proposed') });
    pick.addEventListener('change', () => { picks[p.id] = pick.checked; });
    const body = el('div', { class: 'cc-pick-body' });
    const tag = { accepted: ['Accepted', ' good'], rejected: ['Not used', ''], deferred: ['Set aside', ''] }[p.status];
    const card = el('details', { class: 'cc-proposal cc-status-' + p.status },
      el('summary', {}, el('strong', { text: p.title }), ' ',
        tag ? el('span', { class: 'cc-tag' + tag[1], text: tag[0] }) : null, ' ',
        p.manual_work && p.manual_work !== 'none' ? el('span', { class: 'cc-tag warn', text: 'Needs hand-work in Canvas' }) : null),
      body);
    const view = () => {
      body.replaceChildren(
        el('p', { class: 'cc-muted' }, topics[p.topic] || p.topic, ' · ', `${p.effort} effort`,
          p.ai_dimension !== 'none' ? ` · ${AI_DIMENSIONS[p.ai_dimension]}` : ''),
        el('p', { text: p.change }),
        p.manual_work && p.manual_work !== 'none' ? el('p', { class: 'cc-banner' },
          el('strong', { text: 'You do this part by hand in Canvas. ' }), MANUAL_WORK[p.manual_work]) : null,
        el('dl', {}, el('dt', { text: 'Why' }), el('dd', { text: p.rationale }),
          el('dt', { text: 'Principle' }), el('dd', { text: p.principle })),
        el('div', { class: 'cc-row' },
          el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Edit wording', onclick: edit })));
    };
    const edit = () => {
      const title = el('input', { value: p.title, maxlength: 200, 'aria-label': 'Title' });
      const change = el('textarea', { rows: 3, maxlength: 2000, 'aria-label': 'Change' });
      change.value = p.change;
      const rationale = el('textarea', { rows: 2, maxlength: 2000, 'aria-label': 'Why' });
      rationale.value = p.rationale;
      body.replaceChildren(el('label', { text: 'Title' }), title, el('label', { text: 'Change' }), change,
        el('label', { text: 'Why' }), rationale,
        el('div', { class: 'cc-row' },
          el('button', { type: 'button', class: 'cc-btn', text: 'Save and accept', onclick: () =>
            decide(p.id, 'accepted', { title: title.value, change: change.value, rationale: rationale.value }) }),
          el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Cancel', onclick: view })));
      title.focus();
    };
    view();
    return el('div', { class: 'cc-pick-row' }, pick, card);
  }

  const MANUAL_WORK = {
    new_item: 'This change needs an assignment, quiz, discussion or page that is not in your course yet. Course Consultant revises what exists; it cannot add it for you.',
    grading_change: 'This change alters points, grade weights or due dates. Course Consultant keeps those as they are in your course; set the new values in Canvas.',
    both: 'This change needs a new item and different points, weights or dates. Course Consultant revises what exists; add the item and set the values in Canvas.',
  };

  function renderPlan() {
    if (!state.plan) return;
    const waiting = state.plan.proposals.filter(p => p.status === 'proposed').length;
    const acceptedCount = state.plan.proposals.filter(p => p.status === 'accepted').length;
    $('cc-quick-continue').hidden = !state.plan.proposals.length;
    $('cc-quick-continue').textContent = ConsultantRequests.hasSavedDraft(state.plan, 'plan')
      ? 'Continue drafting the plan and documents' : 'Continue with the ticked changes';
    $('cc-decide-note').textContent = waiting
      ? `${plural(waiting, 'new proposed change')}. Ticked changes are used when you continue; nothing is used before that.`
      : (acceptedCount ? `${plural(acceptedCount, 'change')} in use. Change the ticks and continue again to update them.` : '');
    const topics = Object.fromEntries((state.consult ? state.consult.topics : []).map(t => [t.id, t.label]));
    const order = { proposed: 0, accepted: 1, deferred: 2, rejected: 3 };
    const list = [...state.plan.proposals].sort((a, b) => order[a.status] - order[b.status]);
    $('cc-proposals').replaceChildren(...(list.length ? list.map(p => proposalCard(p, topics))
      : [el('p', { class: 'cc-banner', text: 'No proposed changes yet. They appear as the consultation goes on.' })]));
    const plan = state.plan.plan;
    $('cc-plan-vision').value = plan.vision || '';
    $('cc-plan-outcomes').value = plan.outcomes.map(o => o.text).join('\n');
    $('cc-plan-policy').value = plan.ai_policy || '';
    $('cc-plan-questions').value = plan.open_questions.join('\n');
    const accepted = state.plan.proposals.filter(p => p.status === 'accepted').length;
    $('cc-plan-note').textContent = !state.plan.consulted
      ? 'Hold the consultation first; the plan is drafted from it.'
      : `${accepted} accepted change${accepted === 1 ? '' : 's'} will shape the plan.`
        + (plan.drafted_at ? ' Drafting again replaces the text below.' : '');
    $('cc-plan-draft').disabled = !state.plan.consulted;
    const history = plan.history || [];
    $('cc-plan-history-row').hidden = !history.length;
    $('cc-plan-history').replaceChildren(...history.map((v, index) => el('option', { value: String(index),
      text: `${new Date(v.at).toLocaleString()}: ${(v.vision || '').slice(0, 60) || 'earlier version'}` })).reverse());
  }

  $('cc-plan-draft').addEventListener('click', () => run('Drafting the plan… this can take a minute', async () => {
    requireAi();
    if (state.plan.plan.vision && !await confirmAction('Replace the current plan text with a new draft?', 'Replace plan draft', true)) return;
    state.plan = await api(base() + '/plan/draft', { method: 'POST', json: { provider: state.provider } });
    renderPlan();
  }));
  $('cc-plan-restore').addEventListener('click', () => run('Restoring the plan…', async () => {
    state.plan = await api(base() + '/plan/restore', { method: 'POST', json: { version: Number($('cc-plan-history').value) } });
    renderPlan();
  }, 'Earlier version restored. The text it replaced is in the history too.'));
  $('cc-plan-form').addEventListener('submit', event => {
    event.preventDefault();
    const lines = id => $(id).value.split('\n').map(l => l.trim()).filter(Boolean);
    run('Saving the plan…', async () => {
      const notes = Object.fromEntries(state.plan.plan.outcomes.map(o => [o.text, o.note]));
      state.plan = await api(base() + '/plan', { method: 'PUT', json: {
        vision: $('cc-plan-vision').value, ai_policy: $('cc-plan-policy').value,
        outcomes: lines('cc-plan-outcomes').map(text => ({ text, note: notes[text] || '' })),
        open_questions: lines('cc-plan-questions') } });
      renderPlan();
    }, 'Plan saved.');
  });

  // ── revised documents ────────────────────────────────────────────────────

  async function loadDocuments() {
    state.docs = await api(base() + '/documents');
    renderDocuments();
  }

  function renderDocuments() {
    const view = state.docs;
    const select = $('cc-target');
    const kinds = { syllabus: 'Syllabus', assignment: 'Assignment', rubric: 'Rubric', page: 'Page', tutor: 'AI tutor kit' };
    select.replaceChildren(...view.targets.map((t, index) => el('option', { value: String(index),
      text: (t.kind === 'syllabus' ? 'Revised syllabus' : t.kind === 'tutor' ? 'Course AI tutor kit (instructions for an AI tutor, student guide)'
        : `${kinds[t.kind]}: ${t.title.replace(/^Rubric: /, '')}`)
        + (t.proposals.length ? ` (applies ${plural(t.proposals.length, 'accepted change')})` : '') })));
    $('cc-generate').disabled = !view.targets.length;
    $('cc-docs-next').textContent = view.documents.length ? 'Continue with the ticked documents →' : 'Next: build the course →';
    const checked = new Set([...$('cc-bulk-items').querySelectorAll('input:checked')].map(i => i.value));
    $('cc-bulk-items').replaceChildren(...view.items.map(item => el('label', {},
      el('input', { type: 'checkbox', value: item.id, checked: checked.has(item.id) }), ` ${item.title} `,
      el('span', { class: 'cc-tag', text: item.kind }))));
    $('cc-documents').replaceChildren(...(view.documents.length ? [...view.documents].reverse().map(documentCard)
      : [el('p', { class: 'cc-banner', text: 'No revised documents yet. They are written when you continue from step 3. You can build the course without them.' })]));
  }

  // A document is one row: a tick-box (use it in the course or not) and a line that opens to show it.
  function documentCard(d) {
    const picks = (state.docPicks ||= {});
    const pick = el('input', { type: 'checkbox', class: 'cc-pick', 'data-id': d.id, 'aria-label': `Use this document: ${d.title}`,
      checked: d.id in picks ? picks[d.id] : (d.status === 'approved' || !d.set_aside) });
    pick.addEventListener('change', () => { picks[d.id] = pick.checked; });
    const card = el('div', { class: 'cc-pick-body' });
    const box = el('details', { class: 'cc-document' },
      el('summary', {}, el('strong', { text: d.title }), ' ',
        el('span', { class: 'cc-tag' + (d.status === 'approved' ? ' good' : ''), text: d.status === 'approved' ? 'In use' : 'Draft' })),
      card);
    box.addEventListener('toggle', () => { if (box.open && !card.childNodes.length) preview(); });
    const preview = () => {
      const frame = el('div', { class: 'cc-doc-body' });
      // Server-sanitized HTML is shown in an isolated, script-less frame.
      const iframe = el('iframe', { sandbox: '', title: d.title, class: 'cc-doc-frame' });
      iframe.srcdoc = `<!doctype html><meta charset=utf-8><style>body{font:15px/1.5 system-ui;margin:12px;color:#1d2330}
        table{border-collapse:collapse}td,th{border:1px solid #ccd;padding:6px;vertical-align:top;text-align:left}
        @media (prefers-color-scheme:dark){body{background:#1d2129;color:#e7eaf0}}</style>${d.html}`;
      frame.append(iframe);
      card.replaceChildren(
        d.summary ? el('p', { class: 'cc-muted', text: d.summary }) : null,
        frame,
        askForm(d),
        el('div', { class: 'cc-row' },
          el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Compare with original', onclick: compareView }),
          (d.versions || []).length ? el('button', { type: 'button', class: 'cc-btn cc-btn-quiet',
            text: `History (${d.versions.length})`, onclick: historyView }) : null,
          el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Edit HTML', onclick: edit }),
          el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Rewrite from latest plan', onclick: async () => {
            if (await confirmAction(`Rewrite “${d.title}” from scratch using your latest plan and accepted changes?`, 'Rewrite document', true)) {
              run('Rewriting… this can take a minute', async () => {
                requireAi();
                state.docs = await api(base() + '/documents/generate', { method: 'POST', json: {
                  provider: state.provider, kind: d.kind, item_id: d.item_id, replace_id: d.id } });
                renderDocuments();
              });
            }
          } }),
          el('a', { class: 'cc-btn cc-btn-quiet', href: `${base()}/documents/${d.id}/export?format=docx`, download: '', text: 'Word' }),
          el('a', { class: 'cc-btn cc-btn-quiet', href: `${base()}/documents/${d.id}/export`, download: '', text: 'HTML' }),
          el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Delete', onclick: async () => {
            if (await confirmAction(`Delete “${d.title}”?`, 'Delete document', true)) run('Deleting…', async () => {
              state.docs = await api(`${base()}/documents/${d.id}`, { method: 'DELETE' });
              renderDocuments();
            });
          } })));
    };
    const frameOf = (html, extra = '') => {
      const iframe = el('iframe', { sandbox: '', title: d.title, class: 'cc-doc-frame' });
      iframe.srcdoc = `<!doctype html><meta charset=utf-8><style>body{font:15px/1.6 system-ui;margin:12px;color:#1d2330}
        table{border-collapse:collapse}td,th{border:1px solid #ccd;padding:6px;vertical-align:top;text-align:left}
        ins{background:#d9f5e3;text-decoration:none}del{background:#fde2e2;color:#7a1f1f}${extra}
        @media (prefers-color-scheme:dark){body{background:#1d2129;color:#e7eaf0}ins{background:#1f4a32}del{background:#4a1f1f;color:#ffd0d0}}</style>${html}`;
      return iframe;
    };
    const compareView = () => run('Comparing…', async () => {
      const result = await api(`${base()}/documents/${d.id}/compare`);
      const back = el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Back', onclick: preview });
      if (!result.has_original) {
        card.replaceChildren(el('h2', { text: d.title }), el('p', { class: 'cc-banner',
          text: 'This is a new document; there is no original in your course to compare with.' }), back);
        return;
      }
      let mode = 'changes';
      const holder = el('div', { class: 'cc-compare' });
      const show = () => {
        holder.replaceChildren(...(mode === 'changes' ? [frameOf(result.diff_html)]
          : [el('div', {}, el('h3', { text: 'Original' }), frameOf(result.original_html)),
             el('div', {}, el('h3', { text: 'Revised' }), frameOf(result.revised_html))]));
        holder.classList.toggle('cc-side-by-side', mode !== 'changes');
      };
      show();
      card.replaceChildren(el('div', { class: 'cc-head' }, el('h2', { text: `${d.title}: compared with the original` })),
        el('p', { class: 'cc-muted', text: `${result.words_added} words added, ${result.words_removed} removed. `
          + 'Highlighted: green added, red removed.' }),
        el('div', { class: 'cc-row' },
          el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Highlighted changes', onclick: () => { mode = 'changes'; show(); } }),
          el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Side by side', onclick: () => { mode = 'side'; show(); } })),
        holder, el('div', { class: 'cc-row' }, back));
    });
    const historyView = () => {
      const versions = (d.versions || []).map((v, index) => ({ ...v, index })).reverse();
      card.replaceChildren(el('h2', { text: `${d.title}: earlier versions` }),
        el('p', { class: 'cc-muted', text: 'Restoring brings a version back as a draft; the current text is kept as a version too.' }),
        ...versions.map(v => el('div', { class: 'cc-version' },
          el('div', { class: 'cc-head' }, el('strong', { text: `${v.title || d.title} · ${new Date(v.at).toLocaleString()}` }),
            el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Restore', onclick: () => run('Restoring…', async () => {
              state.docs = await api(`${base()}/documents/${d.id}/restore`, { method: 'POST', json: { version: v.index } });
              renderDocuments();
            }) })),
          frameOf(v.html || ''))),
        el('div', { class: 'cc-row' }, el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Back', onclick: preview })));
    };
    const edit = () => {
      const title = el('input', { value: d.title, maxlength: 240, 'aria-label': 'Title' });
      const html = el('textarea', { rows: 16, class: 'cc-code', 'aria-label': 'Document HTML' });
      html.value = d.html;
      card.replaceChildren(el('label', { text: 'Title' }), title,
        el('label', { text: 'Content (HTML: headings, paragraphs, lists, tables)' }), html,
        el('p', { class: 'cc-muted', text: 'Saving returns the document to draft so you can review it before approving.' }),
        el('div', { class: 'cc-row' },
          el('button', { type: 'button', class: 'cc-btn', text: 'Save', onclick: () => change(d.id, { title: title.value, html: html.value }) }),
          el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Cancel', onclick: preview })));
    };
    // Re-opened after a change so the reader stays where they were.
    if ((state.docOpen ||= {})[d.id]) { box.open = true; preview(); }
    box.addEventListener('toggle', () => { state.docOpen[d.id] = box.open; });
    return el('div', { class: 'cc-pick-row' }, pick, box);
  }

  function askForm(d) {
    const box = el('textarea', { rows: 2, maxlength: 4000, class: 'cc-ask-input',
      placeholder: 'Ask for changes, e.g. “Make the rubric 4 levels” or “Add a peer-review step”',
      'aria-label': `Ask for changes to ${d.title}` });
    const form = el('form', { class: 'cc-ask' }, box, el('button', { type: 'submit', class: 'cc-btn', text: 'Ask for changes' }));
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!box.value.trim()) return;
      run('Revising… this can take a minute', async () => {
        requireAi();
        state.docs = await api(`${base()}/documents/${d.id}/revise`, { method: 'POST',
          json: { provider: state.provider, instruction: box.value } });
        renderDocuments();
      }, 'Revised. Read it; it is used in the course while it stays ticked.');
    });
    return form;
  }

  function change(id, body) {
    return run('Saving…', async () => {
      state.docs = await api(`${base()}/documents/${id}`, { method: 'PUT', json: body });
      renderDocuments();
    });
  }

  // ── 5. Build the finished course ─────────────────────────────────────────
  // One step for the instructor's choice: save which documents are ticked, then go on to build.
  $('cc-docs-next').addEventListener('click', () => {
    const documents = (state.docs && state.docs.documents) || [];
    if (!documents.length) { selectTab('build'); return; }
    const approved = [...$('cc-documents').querySelectorAll('.cc-pick:checked')].map(input => input.dataset.id);
    run('Saving your choices…', async () => {
      state.docs = await api(base() + '/documents/choose', { method: 'POST', json: { approved } });
      state.docPicks = {};
      renderDocuments();
    }).then(saved => { if (saved) selectTab('build'); });
  });
  $('cc-build-theme').addEventListener('change', event => run('Saving the theme…', async () => {
    await api(base() + '/site-theme', { method: 'PUT', json: { theme: event.target.value } });
    state.build.theme = event.target.value;
  }, 'Theme saved. The HAX preview and the downloaded course site use it.'));
  const FRAME_STYLE = `<!doctype html><meta charset=utf-8><style>body{font:15px/1.55 system-ui;margin:12px;color:#1d2330}
    table{border-collapse:collapse}td,th{border:1px solid #ccd;padding:6px;vertical-align:top;text-align:left}
    .item-facts{list-style:none;padding:8px 12px;border:1px solid #dce4ee;border-radius:8px;display:flex;flex-wrap:wrap;gap:4px 16px}
    @media (prefers-color-scheme:dark){body{background:#1d2129;color:#e7eaf0}}</style>`;
  state.buildMode = 'essential';

  async function loadBuild() {
    state.build = await api(base() + '/build');
    await applyEntryTheme(state.build);
    if (state.build.build) state.buildMode = state.build.build.mode;
    renderBuild();
    await loadExportSettings();
    estimateBuildOptions();
  }
  async function applyEntryTheme(view) {
    const theme = state.entryTheme;
    if (!theme) return;
    // Only the server's offered variants can select a theme; query input never
    // becomes a module URL, export request, handoff or arbitrary persisted value.
    if ((view.themes || []).some(option => option.id === theme)) {
      if (view.theme !== theme) {
        await api(base() + '/site-theme', { method: 'PUT', json: { theme } });
      }
      view.theme = theme;
    }
    state.entryTheme = null;
    const url = new URL(location.href);
    url.searchParams.delete('theme');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }
  function renderExportSettings(value) {
    $('cc-export-author').value = value.author || '';
    $('cc-export-license').value = value.license || '';
    $('cc-export-source').value = value.source || '';
    $('cc-export-rights').checked = value.rights_confirmed === true;
  }
  async function loadExportSettings() {
    $('cc-export-settings-status').textContent = '';
    $('cc-export-settings-error').hidden = true;
    renderExportSettings({});
    const form = $('cc-export-settings');
    for (const control of form.elements) control.disabled = true;
    try {
      renderExportSettings(await api(base() + '/site-export-settings'));
      for (const control of form.elements) control.disabled = false;
    } catch (error) {
      $('cc-export-settings-error').textContent = 'Could not load attribution and permissions. Reopen the Build tab to retry. ' + error.message;
      $('cc-export-settings-error').hidden = false;
    }
  }
  $('cc-export-settings').addEventListener('submit', event => {
    event.preventDefault();
    $('cc-export-settings-error').hidden = true;
    $('cc-export-settings-status').textContent = '';
    run('Saving export attribution…', async () => {
      try {
        const value = await api(base() + '/site-export-settings', { method: 'PUT', json: {
          author: $('cc-export-author').value.trim(), license: $('cc-export-license').value,
          source: $('cc-export-source').value.trim(), rights_confirmed: $('cc-export-rights').checked,
        } });
        renderExportSettings(value);
        $('cc-export-settings-status').textContent = 'Attribution and permissions saved for future exports.';
      } catch (error) {
        $('cc-export-settings-error').textContent = error.message;
        $('cc-export-settings-error').hidden = false;
        throw error;
      }
    });
  });
  async function estimateBuildOptions() {
    for (const mode of ['essential', 'full']) {
      const text = await estimateText('build_' + mode);
      document.querySelector(`.cc-build-cost[data-mode="${mode}"]`).textContent = text.split('\n').slice(0, 2).join(' ');
    }
  }

  function buildFinished(view) {
    return Boolean(view && view.ready && view.build && Array.isArray(view.steps) && !view.steps.length);
  }

  function renderBuild() {
    const view = state.build;
    if (!view) return;
    const build = view.build;
    for (const card of document.querySelectorAll('.cc-provider[data-mode]')) {
      card.setAttribute('aria-checked', String(card.dataset.mode === state.buildMode));
    }
    $('cc-build-preview').href = base() + '/site/index.html';
    const themes = $('cc-build-theme');
    themes.replaceChildren(...(view.themes || []).map(t => el('option', { value: t.id,
      text: `Theme: ${t.name}${t.id === 'learn-two-theme' ? ' (recommended)' : ''}`, selected: t.id === view.theme })));
    const blueprint = build && build.blueprint;
    $('cc-build-structure').hidden = !blueprint;
    $('cc-build-pages').hidden = !view.ready;
    const finished = buildFinished(view);
    $('cc-build-title').textContent = finished ? 'Your finished course' : 'Build the course';
    $('cc-build-intro').hidden = finished;
    $('cc-build-open-hax').disabled = !finished;
    $('cc-build-delivery').dataset.ready = String(finished);
    $('cc-build-delivery-state').textContent = finished
      ? 'Ready to open. All build steps are complete.'
      : view.ready && view.steps.length
        ? `${plural(view.steps.length, 'build step')} left. Finish the build below to enable Open in HAX.`
        : 'Complete the build steps below to enable Open in HAX.';
    $('cc-build-downloads').hidden = !view.ready;
    const setup = $('cc-build-setup');
    if (state.buildSetupWorkspace !== state.workspace.id || state.buildWasFinished !== finished) {
      setup.open = !finished;
      state.buildSetupWorkspace = state.workspace.id;
      state.buildWasFinished = finished;
    }
    $('cc-build-setup-label').textContent = finished ? 'Rebuild or adjust the course' : 'Build steps';
    $('cc-build-propose').textContent = blueprint ? 'Propose a new structure' : 'Propose the week-by-week structure';
    const manual = view.manual || [];
    $('cc-build-manual').hidden = !manual.length;
    $('cc-build-manual-list').replaceChildren(...manual.map(t => el('li', {}, el('strong', { text: t.title }), `: ${t.label}.`)));
    if (blueprint) {
      $('cc-build-summary').textContent = `${build.mode === 'full' ? 'Full' : 'Essential'} build. ${blueprint.summary}`;
      renderWeeks(blueprint, view.item_titles);
      $('cc-build-run').textContent = !view.steps.length ? 'Built' : (view.ready || build.done.length
        ? `Continue building (${view.steps.length} step${view.steps.length === 1 ? '' : 's'} left)` : 'Build the course');
      $('cc-build-run').disabled = !view.steps.length;
      $('cc-build-estimate').textContent = view.steps.length
        ? 'You will see the estimated AI use before it starts.' : 'Every step is built. Rebuild a page by asking for changes below.';
    }
    if (view.ready) renderBuildPages(build);
    $('cc-build-imscc').href = base() + '/documents/export?format=imscc';
    $('cc-build-zip').href = base() + '/documents/export?format=hax';
    $('cc-build-docs').href = base() + '/documents/export';
    // Every download lives here, so the plan and the revised documents are offered here too.
    $('cc-plan-word').href = base() + '/plan/export?format=docx';
    $('cc-plan-html').href = base() + '/plan/export?format=html';
    $('cc-docs-imscc').href = base() + '/documents/export?format=imscc&scope=revised';
    $('cc-docs-imscc').setAttribute('aria-disabled', String(!view.approved_documents));
    $('cc-docs-imscc').classList.toggle('cc-disabled', !view.approved_documents);
  }

  function renderWeeks(blueprint, titles) {
    const weeks = blueprint.weeks;
    // Where an item can go: Start here ('s'), a week (number), additional resources ('0'), instructor only ('i').
    const options = selected => [el('option', { value: 's', text: 'Start here', selected: selected === 's' }),
      ...weeks.map(w => el('option', { value: String(w.number), text: `Week ${w.number}`, selected: String(w.number) === String(selected) })),
      el('option', { value: '0', text: 'Additional resources', selected: selected === '0' }),
      el('option', { value: 'i', text: 'Instructor only', selected: selected === 'i' })];
    const itemRow = (id, place) => el('li', {}, el('span', { text: titles[id] || id }), ' ',
      el('select', { 'data-item': id, class: 'cc-build-move', 'aria-label': `Where to put ${titles[id] || id}` }, options(place)));
    const group = (heading, ids, place, note) => ids.length ? el('div', { class: 'cc-build-week' }, el('strong', { text: heading }),
      note ? el('p', { class: 'cc-muted', text: note }) : null, el('ol', { class: 'cc-list' }, ids.map(id => itemRow(id, place)))) : '';
    $('cc-build-weeks').replaceChildren(
      group('Start here (orientation)', blueprint.start_items || [], 's'),
      ...weeks.map(w => el('div', { class: 'cc-build-week' },
        el('div', { class: 'cc-row' }, el('label', { for: `cc-week-${w.number}`, text: `Week ${w.number}` }),
          el('input', { id: `cc-week-${w.number}`, class: 'cc-week-title', value: w.title, maxlength: 160 }),
          el('label', { for: `cc-week-hours-${w.number}`, class: 'cc-muted', text: 'Student hours (rough AI estimate)' }),
          el('input', { id: `cc-week-hours-${w.number}`, class: 'cc-week-hours', type: 'number', min: 0.5, max: 60, step: 0.5,
            value: w.hours || '' }),
          el('label', { class: 'cc-muted' },
            el('input', { id: `cc-week-hours-shown-${w.number}`, type: 'checkbox', checked: Boolean(w.hours_shown) }),
            ' Show to students')),
        w.theme ? el('p', { class: 'cc-muted', text: w.theme }) : null,
        (w.understandings || []).length ? el('p', { class: 'cc-muted', text: 'Serves: ' + w.understandings
          .map(u => u.replace(/^Students will understand that\s*/i, '')).join(' · ') }) : null,
        w.objectives.length ? el('ul', { class: 'cc-list' }, w.objectives.map(o => el('li', { text: o }))) : null,
        el('ol', { class: 'cc-list' }, w.items.map(id => itemRow(id, w.number))))),
      group('Additional resources (not in a week)', blueprint.unplaced, '0'),
      group('Instructor only (students never see these)', blueprint.instructor_items || [], 'i',
        'Includes items titled for instructors (such as “For Instructors” or “KEEP HIDDEN”) and items unpublished in Canvas.'));
  }

  function buildPageCard(p) {
    const label = { ai: 'AI-written', instructor: 'Edited by you' }[p.built_by] || p.built_by;
    const body = el('div', {});
    const box = el('details', { class: 'cc-a11y-item cc-build-page' },
      el('summary', {}, el('strong', { text: p.title }), ' ',
        p.audience === 'instructor' ? el('span', { class: 'cc-tag warn', text: 'Instructor only' }) : null, ' ',
        el('span', { class: 'cc-tag' + (p.built_by === 'ai' ? ' ai' : ' good'), text: label }), ' ',
        typeof p.kept === 'number' ? el('span', { class: 'cc-tag', text: `keeps ${Math.round(p.kept * 100)}% of the original wording` }) : null, ' ',
        p.practice ? el('span', { class: 'cc-tag warn', text: `${p.practice} AI practice question${p.practice === 1 ? '' : 's'}: check the answers` }) : null),
      body);
    const fill = () => {
      const iframe = el('iframe', { sandbox: '', title: p.title, class: 'cc-doc-frame' });
      iframe.srcdoc = FRAME_STYLE + (p.preview_html || p.html);
      const ask = el('textarea', { rows: 2, maxlength: 4000, 'aria-label': `Ask for changes to ${p.title}`,
        placeholder: 'Ask for changes, e.g. “Shorter, and add a reading check before the quiz”' });
      const form = el('form', { class: 'cc-ask' }, ask, el('button', { type: 'submit', class: 'cc-btn', text: 'Ask for changes' }));
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (!ask.value.trim()) return;
        run('Revising the page… this can take a minute', async () => {
          requireAi();
          state.build = await api(`${base()}/build/pages/${encodeURIComponent(p.id)}/revise`, { method: 'POST',
            json: { provider: state.provider, instruction: ask.value } });
          renderBuild();
        }, `Revised “${p.title}”.`);
      });
      const edit = el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Edit HTML', onclick: () => {
        const area = el('textarea', { rows: 14, class: 'cc-code', 'aria-label': `HTML of ${p.title}` });
        area.value = p.html;
        body.replaceChildren(area, el('div', { class: 'cc-row' },
          el('button', { type: 'button', class: 'cc-btn', text: 'Save', onclick: () => run('Saving…', async () => {
            state.build = await api(`${base()}/build/pages/${encodeURIComponent(p.id)}`, { method: 'PUT', json: { html: area.value } });
            renderBuild();
          }, `Saved “${p.title}”.`) }),
          el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Cancel', onclick: fill })));
      } });
      const versions = (p.history || []).map((h, i) => el('option', { value: String(i),
        text: `${h.at ? h.at.slice(0, 16).replace('T', ' ') : 'Earlier version'} (${({ ai: 'AI', instructor: 'you' })[h.built_by] || h.built_by})` })).reverse();
      const select = el('select', { 'aria-label': `Earlier versions of ${p.title}` }, ...versions);
      const restore = el('button', { type: 'button', class: 'cc-btn cc-btn-quiet', text: 'Restore this version',
        onclick: () => run('Restoring…', async () => {
          state.build = await api(`${base()}/build/pages/${encodeURIComponent(p.id)}/restore`, { method: 'POST',
            json: { index: Number(select.value) } });
          renderBuild();
        }, `Restored “${p.title}”.`) });
      body.replaceChildren(iframe, form, el('div', { class: 'cc-row' }, edit, versions.length ? select : null, versions.length ? restore : null));
    };
    box.addEventListener('toggle', () => { if (box.open && !body.childNodes.length) fill(); });
    return box;
  }

  function renderBuildPages(build) {
    const rank = p => p.id === 'home' ? 0 : p.id === 'start-here' ? 1 : p.audience === 'instructor'
      ? 10000 + (p.week || 0) : 100 * (p.week || 0) + (p.kind === 'week' ? 0 : 1);
    const pages = [...build.pages].sort((a, b) => rank(a) - rank(b));
    $('cc-build-list').replaceChildren(
      el('p', { class: 'cc-muted', text: `${pages.length} pages written for the course. You do not need to review them here: every page can be edited in HAX after you open the course there. Open a page below only if you want to read or change it now.` }),
      ...pages.map(buildPageCard));
  }

  /** Run the remaining build steps, front pages first, then weekly overviews, then course pages. */
  async function buildCourse() {
    requireAi();
    const group = id => (id.startsWith('front') ? 0 : /-items-/.test(id) ? 2 : 1);
    const pending = [...state.build.steps].sort((a, b) => group(a.id) - group(b.id));
    const labels = ['Home, Start here and the instructor guide', 'Weekly overviews and instructor notes', 'Course pages, reorganised'];
    const used = [...new Set(pending.map(s => group(s.id)))];
    startJob('Building the course', used.map(g => labels[g]));
    try {
      for (const step of pending) {
        const g = group(step.id);
        const inGroup = pending.filter(s => group(s.id) === g);
        jobStep(used.indexOf(g), `${inGroup.indexOf(step) + 1} of ${inGroup.length}: ${step.label}`);
        status(`Building the course: ${step.label}…`);
        state.build = await api(base() + '/build/step', { method: 'POST', json: { provider: state.provider, step: step.id } });
      }
      endJob('Finished');
    } catch (error) {
      endJob(error.message === CANCELLED ? 'Cancelled' : 'Stopped', error);
      throw error;
    }
    renderBuild();
    if (buildFinished(state.build)) $('cc-build-delivery').scrollIntoView({ block: 'start' });
  }

  for (const card of document.querySelectorAll('.cc-provider[data-mode]')) {
    card.addEventListener('click', () => { state.buildMode = card.dataset.mode; renderBuild(); });
  }
  $('cc-build-propose').addEventListener('click', async () => {
    if (!aiReady()) { requireAiPrompt(); return; }
    if (state.build && state.build.build
      && !await confirmAction('Propose a new structure? This replaces the current structure and any pages built so far.', 'Replace course structure', true)) return;
    run('Proposing the week-by-week structure… this can take a minute or two', async () => {
      state.build = await api(base() + '/build/blueprint', { method: 'POST', json: { provider: state.provider, mode: state.buildMode } });
      renderBuild();
    }, 'Structure proposed. Review the weeks, move items if you like, then build the course.');
  });
  $('cc-build-save').addEventListener('click', async () => {
    const blueprint = state.build.build.blueprint;
    if (state.build.ready && !await confirmAction('Saving changes to the structure clears the pages built so far.', 'Save structure and clear pages', true)) return;
    run('Saving the structure…', async () => {
      const weeks = blueprint.weeks.map(w => ({ title: $(`cc-week-${w.number}`).value.trim() || w.title, theme: w.theme,
        objectives: w.objectives, hours: Number($(`cc-week-hours-${w.number}`).value) || null,
        hours_shown: $(`cc-week-hours-shown-${w.number}`).checked,
        instructor_focus: w.instructor_focus, understandings: w.understandings || [], items: [] }));
      const start = [], instructor = [];
      for (const select of $('cc-build-weeks').querySelectorAll('select[data-item]')) {
        const place = select.value;
        if (place === 's') start.push(select.dataset.item);
        else if (place === 'i') instructor.push(select.dataset.item);
        else if (Number(place) > 0) weeks[Number(place) - 1].items.push(select.dataset.item);
      }
      state.build = await api(base() + '/build/blueprint', { method: 'PUT',
        json: { weeks, start_items: start, instructor_items: instructor } });
      renderBuild();
    }, 'Structure saved. Build the course when you are ready.');
  });
  $('cc-build-run').addEventListener('click', async () => {
    if (!aiReady()) { requireAiPrompt(); return; }
    if (state.busy) { showError('Something is still running. Wait for it to finish, or cancel it at the top of the page.'); return; }
    const cost = await estimateText('build_' + state.build.build.mode, 1, { structure: 'current' });
    if (!await confirmAction('Build the course now? Progress shows at the top of the page, where you can cancel; '
      + 'finished steps are kept.\n\n' + cost, 'Build course')) return;
    run('Building the course…', buildCourse,
      'Course built. Use Open in HAX at the top to continue editing. Previews and downloads are under Other options.');
  });
  $('cc-build-open-hax').addEventListener('click', () => {
    if (state.busy || !state.build || !state.build.ready || state.build.steps.length) return;
    const button = $('cc-build-open-hax');
    button.disabled = true;
    $('cc-hax-preflight').hidden = true;
    $('cc-hax-preflight-problems').replaceChildren();
    run('Preparing your course… approve the import in the HAX tab when it opens.', async () => {
      const result = await HaxHandoff.open({
        zipUrl: base() + '/documents/export?format=hax',
        title: $('cc-course-title').textContent,
        generatorUrl: window.location.origin + '/mentor',
        kitId: 'course-' + state.build.theme,
      });
      const problems = result.problems || [];
      $('cc-hax-preflight').hidden = !problems.length;
      $('cc-hax-preflight-summary').textContent = problems.some(problem => problem.severity === 'error')
        ? 'The ZIP cannot be offered to HAX. Fix these errors before trying again.'
        : 'The ZIP can be imported, but review these warnings; some content may not carry over.';
      $('cc-hax-preflight-problems').replaceChildren(...problems.map(problem => el('li', {},
        el('strong', { text: problem.severity === 'error' ? 'Error: ' : 'Warning: ' }),
        problem.message, problem.path ? ` (${problem.path})` : '')));
      if (!result.ok) {
        const errors = {
          'popup-blocked': 'Allow popups for this app, then click Open in HAX again.',
          'download-failed': 'Could not prepare the course ZIP. Check your connection and sign-in, then try again.',
          'too-large': 'This ZIP exceeds HAX’s default 50 MiB import limit.',
          'closed': 'The HAX tab was closed before the import finished.',
          'declined': 'You declined the import in HAX. No course ZIP was transferred.',
          'timeout': 'HAX did not finish the handoff in time. Keep both tabs open and try again.',
          'unsupported-version': 'HAX Browser does not support this handoff version.',
          'connection-lost': 'The connection to the HAX tab was lost. Try opening it again.',
          'invalid-site': 'HAX’s site check found errors in this course ZIP. Review the import check below.',
          'not-a-zip': 'The generated file is not a readable ZIP. Download it to inspect the package or try building again.',
          'preflight-failed': 'The course ZIP could not be checked. Try again; Open in HAX is not offered without a successful check.',
          'checker-unavailable': 'The official HAX checker could not run. Reload before trying Open in HAX again.',
          'invalid-kit': 'The selected Kit is not available. Choose one of the offered HAX themes.',
        };
        throw new Error((errors[result.error] || 'HAX could not import the course site.')
          + ' You can still use Other options → Download course site (ZIP).');
      }
    }, 'Your course copy is open in HAX. Continue in the HAX tab; changes there do not update this course.')
      .finally(() => { button.disabled = !buildFinished(state.build); });
  });
  // Publish to HAX Lite: the server checks the HAX Lite, keeps the approval details, and sends the
  // browser to HAX Lite to approve; HAX Lite returns to /mentor/hax-lite/callback to finish.
  const haxLiteToggle = open => {
    $('cc-hax-lite').hidden = !open;
    $('cc-hax-lite-open').setAttribute('aria-expanded', String(open));
    if (open) {
      try { $('cc-hax-lite-address').value ||= localStorage.getItem('cc-hax-lite-address') || ''; } catch (_) { /* optional */ }
      $('cc-hax-lite-address').focus();
    }
  };
  $('cc-hax-lite-open').addEventListener('click', () => haxLiteToggle($('cc-hax-lite').hidden));
  $('cc-hax-lite-cancel').addEventListener('click', () => haxLiteToggle(false));
  $('cc-hax-lite').addEventListener('submit', event => {
    event.preventDefault();
    run('Checking your HAX Lite…', async () => {
      const address = $('cc-hax-lite-address').value.trim();
      const { authorize_url } = await api(base() + '/hax-lite/start', { method: 'POST', json: {
        address, slug: $('cc-hax-lite-slug').value.trim(), title: $('cc-hax-lite-title').value.trim() } });
      try { localStorage.setItem('cc-hax-lite-address', address); } catch (_) { /* optional */ }
      status('Opening HAX Lite to approve publishing…');
      window.location.assign(authorize_url);
    });
  });

  $('cc-build-discard').addEventListener('click', async () => {
    if (!await confirmAction('Discard the built course? The previews and downloads go back to your course with its revised documents.', 'Discard built course', true)) return;
    run('Discarding…', async () => {
      state.build = await api(base() + '/build', { method: 'DELETE' });
      renderBuild();
    }, 'The built course was discarded.');
  });

  // Read-only share link.
  function renderShare(share) {
    $('cc-share-on').hidden = !share.enabled;
    $('cc-share-start').hidden = Boolean(share.enabled);
    $('cc-share-url').value = share.url || '';
  }
  $('cc-share').addEventListener('toggle', () => {
    if ($('cc-share').open) api(base() + '/share').then(renderShare).catch(error => showError(error.message));
  });
  $('cc-share-start').addEventListener('click', () => run('Creating the link…', async () => {
    renderShare(await api(base() + '/share', { method: 'POST', json: {} }));
  }, 'Link created. Anyone with it can read the plan and course site.'));
  $('cc-share-stop').addEventListener('click', async () => {
    if (!await confirmAction('Turn off sharing? The link stops working for everyone who has it.', 'Turn off sharing', true)) return;
    run('Turning off sharing…', async () => {
      renderShare(await api(base() + '/share', { method: 'DELETE' }));
    }, 'Sharing is off. The old link no longer works.');
  });
  $('cc-share-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('cc-share-url').value);
      status('Link copied.');
    } catch (error) {
      $('cc-share-url').select();
      status('Select the link and copy it.');
    }
  });

  $('cc-bulk-all').addEventListener('click', () => $('cc-bulk-items').querySelectorAll('input').forEach(i => { i.checked = true; }));
  $('cc-bulk-none').addEventListener('click', () => $('cc-bulk-items').querySelectorAll('input').forEach(i => { i.checked = false; }));
  $('cc-bulk-run').addEventListener('click', () => {
    const ids = [...$('cc-bulk-items').querySelectorAll('input:checked')].map(i => i.value);
    const instruction = $('cc-bulk-instruction').value.trim();
    if (!instruction) { showError('Write the instruction first.'); return; }
    if (!ids.length) { showError('Choose at least one page.'); return; }
    if (!aiReady()) { requireAiPrompt(); return; }
    estimateText('bulk', ids.length).then(async cost => {
    if (ids.length > 1 && !await confirmAction(`Revise ${ids.length} pages?\n\n${cost}`, 'Revise selected pages')) return;
    run('Revising pages…', async () => {
      requireAi();
      for (const [index, id] of ids.entries()) {
        status(`Revising page ${index + 1} of ${ids.length}…`);
        state.docs = await api(base() + '/documents/generate', { method: 'POST',
          json: { provider: state.provider, kind: 'page', item_id: id, instruction } });
      }
      renderDocuments();
    }, `Revised ${ids.length} page${ids.length === 1 ? '' : 's'}. Review and approve each draft below.`);
  });
  });

  $('cc-generate').addEventListener('click', () => run('Writing the document… this can take a minute', async () => {
    requireAi();
    const target = state.docs.targets[Number($('cc-target').value)];
    state.docs = await api(base() + '/documents/generate', { method: 'POST',
      json: { provider: state.provider, kind: target.kind, item_id: target.item_id } });
    renderDocuments();
  }));
  $('cc-docs-imscc').addEventListener('click', event => {
    if ($('cc-docs-imscc').getAttribute('aria-disabled') === 'true') {
      event.preventDefault();
      showError('No revised documents are in use yet. Tick at least one in step 4 and continue.');
    }
  });

  // ── start ────────────────────────────────────────────────────────────────

  async function start() {
    if (!(await loadSession())) return;
    if (new URLSearchParams(location.search).get('provider') === 'openrouter') {
      state.provider = 'openrouter';
      store.set('provider', 'openrouter');
      $('cc-ai').hidden = false;
      history.replaceState(null, '', location.pathname);
    }
    await loadModels().catch(error => showError(error.message));
    if (new URLSearchParams(location.search).get('canvas') === 'connected') history.replaceState(null, '', location.pathname);
    await loadWorkspaces();
    await loadCanvas().catch(error => showError(error.message));
  }

  run('Loading…', start);
})();
