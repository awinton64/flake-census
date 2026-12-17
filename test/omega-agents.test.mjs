import assert from 'node:assert/strict';
import test from 'node:test';

import { runOmegaAgents } from '../src/omega-agents.mjs';

const MODEL = 'nvidia/nemotron-3.5-lightning:free';
const fixture = {
  batches: 1, totalSamples: 3, totalPasses: 2, totalFailures: 1,
  cases: { 'seeded-example': { passes: 2, failures: 1, total: 3 } },
};

function streamed(delta, finishReason) {
  const event = { id: 'synthetic-completion', model: MODEL, choices: [{ index: 0, delta, finish_reason: finishReason }] };
  return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n', {
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function callTool(name) {
  return streamed({
    role: 'assistant',
    tool_calls: [{ index: 0, id: name + '_call', type: 'function', function: { name, arguments: '{}' } }],
  }, 'tool_calls');
}

test('both Omega roles call their tool and pass evidence across the handoff', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(init.redirect, 'error');
    assert.equal(body.model, MODEL);
    assert.deepEqual(body.provider, {
      only: ['nvidia'], allow_fallbacks: false, max_price: { prompt: 0, completion: 0 },
    });
    calls.push(body);
    switch (calls.length) {
      case 1: return callTool('read_case_counts');
      case 2:
        assert.match(JSON.stringify(body.messages), /seeded-example/);
        assert.match(JSON.stringify(body.messages), /replay/);
        return streamed({ content: 'Replay the healthy control.' }, 'stop');
      case 3: return callTool('read_analysis');
      case 4:
        assert.match(JSON.stringify(body.messages), /Replay the healthy control/);
        assert.match(JSON.stringify(body.messages), /seeded-example/);
        return streamed({ content: 'Morning note for the seeded fixture.' }, 'stop');
      default: assert.fail('unexpected model call');
    }
  };
  const result = await runOmegaAgents(fixture, { apiKey: 'synthetic-test-key', fetchImpl });
  assert.equal(calls.length, 4);
  assert.equal(result.replay, 'seeded-example');
  assert.equal(result.reportText, 'Morning note for the seeded fixture.');
  assert.deepEqual(result.requests.map(request => request.role), ['Analyst', 'Analyst', 'Reporter', 'Reporter']);
});

test('an answer without the evidence tool fails before starting a reporter', async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts++;
    return streamed({ content: 'Unverified analysis.' }, 'stop');
  };
  await assert.rejects(runOmegaAgents(fixture, { apiKey: 'synthetic-test-key', fetchImpl }), /required read and answer/);
  assert.equal(attempts, 1);
});
