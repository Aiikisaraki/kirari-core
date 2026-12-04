const test = require('node:test');
const assert = require('node:assert/strict');
const { ExtensionHost, setExtensionHost, getService } = require('../src/extensions/host');

test('getService forwards args and only its explicit conversation context', async () => {
  const host = new ExtensionHost();
  const calls = [];
  host.services.set('example.service', {
    callService: async (...args) => { calls.push(args); return 'ok'; },
  });

  const context = { conversationId: 'c-1', userId: 'u-1' };
  await host.getService('example.service', context).run(1, 'two');
  await host.getService('example.service').run('legacy');
  assert.deepEqual(calls, [
    ['example.service', 'run', { args: [1, 'two'], conversationContext: context }],
    ['example.service', 'run', { args: ['legacy'] }],
  ]);

  setExtensionHost(host);
  await getService('example.service', context).other(true);
  assert.deepEqual(calls[2], ['example.service', 'other', { args: [true], conversationContext: context }]);
  setExtensionHost(null);
});
