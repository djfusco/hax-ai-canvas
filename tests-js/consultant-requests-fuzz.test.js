'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fc = require('fast-check');
const { fuzzConfig } = require('./helpers/fuzz-config.cjs');
const { request, recoverAutoTurn, isSnapshot, hasSavedDraft, hasDocument, saveOnce } =
  require('../python/app/static/consultant-requests.js');
const fuzz = fuzzConfig({ defaultSeed: 20261219 });

test('arbitrary document checkpoints never cause an ambiguous write to be repeated', async () => {
  const target = { kind: 'assignment', item_id: 'a-1' };
  await fc.assert(fc.asyncProperty(fc.jsonValue(), async view => {
    let writes = 0, reads = 0;
    assert.equal(typeof isSnapshot(view, 'documents'), 'boolean');
    assert.equal(typeof hasSavedDraft(view, 'plan'), 'boolean');
    assert.equal(typeof hasSavedDraft(view, 'design'), 'boolean');
    try {
      const saved = await saveOnce({
        write: async () => { writes++; const error = new Error('Lost response'); error.ambiguous = true; throw error; },
        read: async () => { reads++; return view; },
        isSaved: value => hasDocument(value, target, ['doc-existing']),
      });
      assert.equal(saved.busy, false);
      assert.ok(isSnapshot(saved, 'documents'));
      assert.ok(saved.documents.some(d => d.id !== 'doc-existing' && d.kind === target.kind && d.item_id === target.item_id));
    } catch (error) {
      assert.equal(error.message, 'Lost response');
    }
    assert.equal(writes, 1);
    assert.equal(reads, 1);
  }), fuzz);
});

test('arbitrary JSON response bodies are accepted only as API objects/arrays and never retried', async () => {
  await fc.assert(fc.asyncProperty(fc.jsonValue(), async body => {
    let calls = 0;
    const result = request('/api', { method: 'POST' }, { fetch: async () => {
      calls++;
      return { ok: true, status: 200, json: async () => body };
    } });
    if (body && typeof body === 'object') assert.equal(await result, body);
    else await assert.rejects(result, error => error.code === 'INVALID_RESPONSE' && error.ambiguous);
    assert.equal(calls, 1);
  }), fuzz);
});

test('arbitrary transport rejections produce bounded authored diagnostics, never a replay', async () => {
  await fc.assert(fc.asyncProperty(fc.jsonValue(), async failure => {
    let calls = 0;
    await assert.rejects(request('/api', { method: 'POST' }, { fetch: async () => {
      calls++;
      throw failure;
    } }), error => {
      assert.ok(['AbortError', 'RequestError'].includes(error.name));
      assert.ok(error.message.length < 300);
      return true;
    });
    assert.equal(calls, 1);
  }), fuzz);
});

test('arbitrary saved state cannot recover an unfinished topic or active lease', async () => {
  const topics = [{ id: 'purpose', label: 'Purpose' }, { id: 'outcomes', label: 'Outcomes' }];
  const before = { topics, state: { turns: 2 } };
  const status = fc.constantFrom('covered', 'skipped', 'in_progress', 'not_started', 'invented');
  const structured = fc.record({
    busy: fc.boolean(), topics: fc.constant(topics),
    state: fc.record({
      turns: fc.oneof(fc.integer({ min: -1, max: 10 }), fc.string()),
      topics: fc.record({ purpose: fc.record({ status }), outcomes: fc.record({ status }) }),
    }),
  });
  await fc.assert(fc.asyncProperty(fc.oneof(fc.jsonValue(), structured), async view => {
    let reads = 0;
    const result = await recoverAutoTurn({ before, topic: 'purpose',
      read: async () => { reads++; return view; } });
    assert.equal(reads, 1);
    assert.equal(typeof result.recovered, 'boolean');
    if (result.recovered) {
      assert.equal(view.busy, false);
      assert.ok(Number.isSafeInteger(view.state.turns) && view.state.turns > 2);
      assert.ok(['covered', 'skipped'].includes(view.state.topics.purpose.status));
      assert.deepEqual(view.topics, topics);
    }
  }), fuzz);
});
