const test = require('node:test');
const assert = require('node:assert/strict');
const { serializeToolResult } = require('../src/capabilities/registry');
const { extractVideoReferences } = require('../src/services/conversationContext');

// Shared conversion used by registry dispatch: structured successful tool output
// remains machine-readable for EventStore-backed ConversationReferences.
test('registry preserves strings and JSON-serializes structured tool results', () => {
  assert.equal(serializeToolResult('plain result'), 'plain result');
  assert.equal(serializeToolResult(undefined), 'undefined');
  assert.equal(serializeToolResult(Symbol('value')), 'Symbol(value)');
  const cyclic = {}; cyclic.self = cyclic;
  assert.equal(serializeToolResult(cyclic), '[object Object]');
  const structured = { ok: true, videos: [{ bvid: 'BVX', title: 'Sample', url: 'https://example.test/watch?v=BVX' }] };
  const content = serializeToolResult(structured);
  assert.equal(content, JSON.stringify(structured));
  assert.equal(content.includes('[object Object]'), false);
  const refs = extractVideoReferences([{ payload: { content, isError: false } }]);
  assert.deepEqual(refs, [{ id: 'BVX', kind: 'video', title: 'Sample', content: 'Sample', uri: 'https://example.test/watch?v=BVX' }]);
});
