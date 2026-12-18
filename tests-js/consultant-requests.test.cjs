'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { request, recoverAutoTurn } = require('../python/app/static/consultant-requests.js');

function response(status, body, failure) {
  return { status, ok: status >= 200 && status < 300, async json() {
    if (failure) throw failure;
    return body;
  } };
}
const topics = [{ id: 'purpose', label: 'Purpose' }, { id: 'outcomes', label: 'Outcomes' }];
const before = { topics, state: { turns: 2, topics: {
  purpose: { status: 'in_progress' }, outcomes: { status: 'not_started' },
} } };
const saved = { topics, busy: false, state: { turns: 3, topics: {
  purpose: { status: 'covered' }, outcomes: { status: 'in_progress' },
} } };

test('valid JSON objects and arrays pass through without extra fetches or changed request options', async () => {
  for (const body of [{ ok: true }, []]) {
    let calls = 0;
    const init = { method: 'POST', credentials: 'same-origin', headers: { 'X-Mentor-CSRF': 'test-only' } };
    const result = await request('/api', init, { fetch: async (path, options) => {
      calls++;
      assert.equal(path, '/api');
      assert.equal(options, init);
      return response(200, body);
    } });
    assert.equal(result, body);
    assert.equal(calls, 1);
  }
});

test('transport failure is actionable, ambiguous only for mutations, and is never replayed', async () => {
  for (const method of ['GET', 'POST']) {
    let calls = 0;
    await assert.rejects(request('/api', { method }, { fetch: async () => {
      calls++;
      throw new TypeError('Failed to fetch raw private transport detail');
    } }), error => {
      assert.equal(error.code, 'NETWORK_ERROR');
      assert.equal(error.ambiguous, method === 'POST');
      assert.match(error.message, /connection.*interrupted/);
      assert.doesNotMatch(error.message, /raw private/);
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('authored 502 errors and safe log references survive without exposing gateway pages', async () => {
  await assert.rejects(request('/consult', { method: 'POST' }, {
    fetch: async () => response(502, { error: 'The selected model returned no answer text.',
      code: 'CONSULTATION_FAILED', request_id: '1234567890abcdef' }),
  }), error => {
    assert.equal(error.status, 502);
    assert.equal(error.ambiguous, false);
    assert.match(error.message, /selected model returned no answer/);
    assert.match(error.message, /1234567890abcdef/);
    return true;
  });
  for (const status of [401, 403, 502, 504]) {
    await assert.rejects(request('/consult', { method: 'POST' }, {
      fetch: async () => response(status, null, new SyntaxError('<html>private gateway details</html>')),
    }), error => {
      assert.equal(error.status, status);
      assert.equal(error.ambiguous, status >= 500);
      assert.doesNotMatch(error.message, /html|private gateway/);
      return true;
    });
  }
});

test('broken success bodies are not silently accepted as an empty object', async () => {
  for (const failure of [new SyntaxError('truncated JSON'), new TypeError('network changed')]) {
    await assert.rejects(request('/consult', { method: 'POST' }, {
      fetch: async () => response(200, null, failure),
    }), error => error.code === 'INVALID_RESPONSE' && error.ambiguous);
  }
  for (const body of [null, 'login page', true, 1]) {
    await assert.rejects(request('/consult', { method: 'POST' }, {
      fetch: async () => response(200, body),
    }), error => error.code === 'INVALID_RESPONSE');
  }
});

test('cancellation remains distinct during fetch and body reading', async () => {
  const controller = new AbortController();
  controller.abort();
  for (const duringBody of [true, false]) {
    await assert.rejects(request('/consult', { method: 'POST', signal: controller.signal }, {
      fetch: async () => {
        if (!duringBody) throw new Error('aborted transport');
        return response(200, null, new Error('aborted body'));
      },
    }), error => error.name === 'AbortError');
  }
});

test('recovery performs one read and requires saved progress for the attempted topic', async () => {
  let calls = 0;
  const result = await recoverAutoTurn({ before, topic: 'purpose', read: async () => { calls++; return saved; } });
  assert.equal(result.recovered, true);
  assert.equal(result.view, saved);
  assert.equal(calls, 1);
  for (const value of [
    { ...saved, busy: true },
    { ...saved, state: { ...saved.state, turns: 2 } },
    { ...saved, state: { ...saved.state, turns: '3' } },
    { ...saved, state: { ...saved.state, topics: before.state.topics } },
    { ...saved, topics: [topics[0], topics[0]] },
    { ...saved, topics: [] }, {}, null,
  ]) {
    assert.equal((await recoverAutoTurn({ before, topic: 'purpose', read: async () => value })).recovered, false);
  }
});

test('cancelled recovery never starts a state read or accepts a late read', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(recoverAutoTurn({ before, topic: 'purpose', signal: controller.signal,
    read: async () => { assert.fail('cancelled recovery performed a read'); } }), { name: 'AbortError' });
  const during = new AbortController();
  await assert.rejects(recoverAutoTurn({ before, topic: 'purpose', signal: during.signal,
    read: async () => { during.abort(); return saved; } }), { name: 'AbortError' });
});
