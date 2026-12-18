/* Request diagnostics and read-only reconciliation. Never retries a mutation.
 * A lost response is not proof that an AI turn failed or was not saved.
 */
(function (root) {
  'use strict';

  class RequestError extends Error {
    constructor(message, { status = 0, code, ambiguous = false } = {}) {
      super(message);
      this.name = 'RequestError';
      this.status = status;
      this.code = code;
      this.ambiguous = ambiguous;
    }
  }

  function cancelled(error, signal) {
    if ((error && error.name === 'AbortError') || (signal && signal.aborted)) {
      const aborted = new Error('Request cancelled.');
      aborted.name = 'AbortError';
      throw aborted;
    }
  }

  function httpError(status, body, mutation) {
    const authored = body && typeof body.error === 'string' && body.error.trim();
    const reference = body && typeof body.request_id === 'string' && /^[a-f0-9]{16}$/.test(body.request_id)
      ? ` Reference: ${body.request_id}.` : '';
    const fallback = status === 401
      ? 'Your sign-in expired. Sign in again before continuing.'
      : status === 403
        ? 'This request was not authorized. Reload the page and check your sign-in.'
        : `The server or gateway could not complete the request (HTTP ${status}).`;
    return new RequestError((authored ? body.error.slice(0, 1000) : fallback) + reference, {
      status, code: authored ? 'SERVER_ERROR' : 'HTTP_ERROR',
      ambiguous: Boolean(mutation && !authored && (status >= 500 || status === 408)),
    });
  }

  async function request(path, init = {}, win = root) {
    const mutation = (init.method || 'GET').toUpperCase() !== 'GET';
    let response;
    try {
      response = await win.fetch(path, init);
    } catch (error) {
      cancelled(error, init.signal);
      throw new RequestError('The connection to Course Consultant was interrupted. Check your connection.'
        + (mutation ? ' This step may still be running on the server; the browser did not resend it.' : ''), {
        code: 'NETWORK_ERROR', ambiguous: mutation,
      });
    }
    let body;
    try {
      body = await response.json();
    } catch (error) {
      cancelled(error, init.signal);
      if (!response.ok) throw httpError(response.status, null, mutation);
      throw new RequestError('The server response was interrupted or was not valid JSON.'
        + (mutation ? ' Check saved progress before repeating this step.' : ' Reload and try again.'), {
        status: response.status, code: 'INVALID_RESPONSE', ambiguous: mutation,
      });
    }
    if (!response.ok) throw httpError(response.status, body, mutation);
    if (!body || typeof body !== 'object') {
      throw new RequestError('The server returned an unexpected response. Reload before continuing.', {
        status: response.status, code: 'INVALID_RESPONSE', ambiguous: mutation,
      });
    }
    return body;
  }

  async function recoverAutoTurn({ before, topic, read, signal }) {
    if (signal && signal.aborted) cancelled(new Error(), signal);
    // Exactly one GET supplied by the caller. Never calls POST or clears a lease.
    const view = await read();
    if (signal && signal.aborted) cancelled(new Error(), signal);
    const state = view && view.state;
    const previousTurns = before && before.state ? before.state.turns : 0;
    const status = state && state.topics && state.topics[topic] && state.topics[topic].status;
    const expectedTopics = before && before.topics;
    const outlineMatches = Array.isArray(expectedTopics) && expectedTopics.length > 0
      && Array.isArray(view && view.topics) && view.topics.length === expectedTopics.length
      && new Set(view.topics.map(t => t && t.id)).size === expectedTopics.length
      && view.topics.every(t => t && typeof t.id === 'string' && typeof t.label === 'string'
        && expectedTopics.some(previous => previous && previous.id === t.id)
        && ['not_started', 'in_progress', 'covered', 'skipped'].includes(
          state && state.topics && state.topics[t.id] && state.topics[t.id].status));
    const recovered = Boolean(outlineMatches && view.busy === false && Number.isSafeInteger(previousTurns)
      && Number.isSafeInteger(state && state.turns) && state.turns > previousTurns
      && ['covered', 'skipped'].includes(status));
    return { view, recovered };
  }

  const draftFields = {
    plan: ['outcomes', 'open_questions'],
    design: ['big_ideas', 'understandings', 'overarching_questions', 'topical_questions',
      'knowledge', 'skills', 'misunderstandings', 'evidence'],
  };
  const kinds = new Set(['syllabus', 'assignment', 'rubric', 'page', 'tutor']);
  const itemId = value => value === null || typeof value === 'string';

  function isSnapshot(view, kind) {
    if (!view || typeof view !== 'object' || typeof view.busy !== 'boolean') return false;
    if (kind === 'documents') {
      return Array.isArray(view.documents) && Array.isArray(view.targets)
        && view.documents.every(d => d && typeof d.id === 'string' && d.id
          && kinds.has(d.kind) && itemId(d.item_id) && ['draft', 'approved'].includes(d.status)
          && typeof d.html === 'string' && d.html.trim())
        && view.targets.every(t => t && kinds.has(t.kind) && itemId(t.item_id)
          && typeof t.title === 'string' && Array.isArray(t.proposals));
    }
    if (!Object.hasOwn(draftFields, kind)) return false;
    const draft = view[kind];
    return Boolean(draft && typeof draft === 'object' && !Array.isArray(draft)
      && draftFields[kind].every(field => Array.isArray(draft[field]))
      && (kind !== 'plan' || (typeof draft.vision === 'string' && typeof draft.ai_policy === 'string')));
  }

  function hasSavedDraft(view, kind) {
    if (!isSnapshot(view, kind)) return false;
    const draft = view[kind];
    return ['drafted_at', 'edited_at'].some(field => typeof draft[field] === 'string' && draft[field].trim())
      || draftFields[kind].some(field => draft[field].length > 0)
      || (kind === 'plan' && Boolean(draft.vision.trim() || draft.ai_policy.trim()));
  }

  function hasDocument(view, target, previousIds = []) {
    if (!isSnapshot(view, 'documents') || !target) return false;
    return view.documents.some(d => d.kind === target.kind && d.item_id === target.item_id
      && !previousIds.includes(d.id));
  }

  async function saveOnce({ write, read, isSaved, signal }) {
    if (signal && signal.aborted) cancelled(new Error(), signal);
    try {
      const view = await write();
      if (signal && signal.aborted) cancelled(new Error(), signal);
      if (view && view.busy === false && isSaved(view)) return view;
      throw new RequestError('The saved result could not be confirmed from the server response.', {
        code: 'INVALID_RESPONSE', ambiguous: true,
      });
    } catch (error) {
      cancelled(error, signal);
      if (!error.ambiguous) throw error;
      // Reconcile once. Never repeat write(), even if there is no saved result.
      let view;
      try {
        view = await read();
      } catch (checkError) {
        cancelled(checkError, signal);
        error.recoveryReadFailed = true;
        throw error;
      }
      if (signal && signal.aborted) cancelled(new Error(), signal);
      if (view && view.busy === false && isSaved(view)) return view;
      error.recoveryBusy = Boolean(view && view.busy === true);
      throw error;
    }
  }

  const api = { request, recoverAutoTurn, isSnapshot, hasSavedDraft, hasDocument, saveOnce, RequestError };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ConsultantRequests = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
