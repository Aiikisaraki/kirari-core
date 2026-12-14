'use strict';
const assert = require('node:assert/strict');
const caps = require('../src/capabilities/registry');
const routing = require('../src/services/toolRouting');
const toolNames = Array.from({ length: 31 }, (_, i) => ({ name: 'demo' + String(i).padStart(2, '0') }));
const leaf = { deviceId: 'leaf', name: 'studio', online: true, caps: { toolNames } };
routing.listDevices = () => [leaf, { ...leaf, deviceId: 'other', online: false }];

async function read(node, ctx = {}, page = 1) {
    const result = await caps.dispatch('test', 'self_read', { topic: 'nodes', node, page },
        { isOwner: true, sourceDeviceId: 'leaf', ...ctx });
    return result.content;
}

async function run() {
    assert.match(await read('leaf', {}, 2), /demo30/);
    assert.match(await read('studio'), /重复/);
    assert.doesNotMatch(await read('other'), /demo00/);
    assert.doesNotMatch(await read('leaf', { isGroup: true }), /studio/);
    assert.doesNotMatch(await read('leaf', { isOwner: false }), /studio/);
    assert.match(await read('@local'), /self_read/);
}
run().catch(error => { console.error(error); process.exitCode = 1; });
