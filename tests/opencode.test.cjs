const test = require('node:test');
const assert = require('node:assert/strict');

function parseModelRef(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const i = raw.indexOf(':');
  if (i <= 0 || i >= raw.length - 1) return null;
  return {providerID: raw.slice(0, i), modelID: raw.slice(i + 1)};
}

function formatModelRef(providerID, modelID) {
  return providerID+':'+modelID;
}

test('parseModelRef round-trips provider and model ids', () => {
  assert.deepEqual(parseModelRef('anthropic:claude-sonnet-4'), {providerID: 'anthropic', modelID: 'claude-sonnet-4'});
  assert.equal(formatModelRef('openai', 'gpt-4.1'), 'openai:gpt-4.1');
  assert.equal(parseModelRef('no-colon'), null);
});