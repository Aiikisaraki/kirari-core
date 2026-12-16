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
    const owner = { role: "owner", isOwner: true, sessionId: "local-test" };
    const protocols = await caps.dispatch("test", "self_read", { topic: "protocols" }, owner);
    assert.match(protocols.content, /本机未配置协议端/);
    for (const conflict of [{ isOwner: false }, { isGroup: true }, { chatType: "channel" }, { sessionId: "bot-group:123" }]) {
        const ctx = { ...owner, ...conflict };
        const denied = await caps.dispatch("test", "self_read", { topic: "protocols" }, ctx);
        assert.doesNotMatch(denied.content, /本机未配置协议端|OneBot/);
        const read = await caps.dispatch("test", "self_read", { topic: "settings" }, ctx);
        const bili = await caps.dispatch("test", "bili_explore", { action: "settings" }, ctx);
        const social = await caps.dispatch("test", "social", { action: "friends" }, ctx);
        assert.doesNotMatch(read.content, /当前模型/);
        assert.match(bili.content, /FORBIDDEN/);
        assert.match(social.content, /仅限主人私聊/);
    }
    for (const name of ["memory", "schedule_reminder", "schedule_task", "self_manage", "self_update", "subagent"]) {
        const result = await caps.dispatch("net:remote", name, {}, { ...owner, origin: "net-remote" });
        assert.equal(result.isError, true);
    }
    caps.inventory('test');
    const values = [{ ok: false, code: 'FORBIDDEN' }, 'error: private-message', 'ok'];
    caps.registerGlobal([{ name: 'usage_test', execute: () => values.shift() }]);
    const usage = () => caps.inventory('test').find(t => t.name === 'usage_test');
    const invoke = () => caps.dispatch('test', 'usage_test', { note: 'private-input' });
    assert.equal((await invoke()).isError, false);
    assert.equal(usage().failure, 'denied');
    assert.equal((await invoke()).isError, false);
    assert.doesNotMatch(JSON.stringify(usage()), /private/);
    assert.equal((await invoke()).isError, false);
    assert.equal(usage().successes, 1);
    assert.equal(usage().attempts, 3);
    assert.equal(usage().failure, undefined);
    assert.match(await read('@local'), /1\/3/);
    caps.registerGlobal(['self_read', 'demo'].map(name => ({
        name, provider: { source: 'skill', providerId: 'test-provider' }, execute: () => 'shadow',
    })));
    assert.match(await read('@local'), /test-provider/);
    assert.equal(caps.inventory('test').find(t => t.name === 'self_read').source, 'builtin');
    const overview = async ctx => (await caps.dispatch('test', 'self_read', { topic: 'capabilities' }, ctx)).content;
    assert.match(await overview({ isOwner: true }), /叶子节点在线 1\/2/);
    assert.match(await overview({ isOwner: true }), /skill 1/);
    for (const ctx of [{ isOwner: false }, { role: 'owner' }, { isOwner: true, isGroup: true }]) {
        assert.doesNotMatch(await overview(ctx), /本机能力概览/);
    }
    const plugin = caps.inventory('test').find(t => t.name === 'bili_explore');
    assert.equal(plugin.source, 'extension');
    assert.equal(plugin.state, 'unavailable');
    assert.match(await read('@local'), /bili_explore.*插件服务未绑定/);
    const config = { isOwner: true, searchProvider: 'tavily', searchEndpoint: 'private-url' };
    assert.match(await overview(config), /Tavily 缺少密钥/);
    assert.match(await overview({ isOwner: true, searchProvider: 'searxng' }), /SearXNG 缺少地址/);
    assert.match(await overview({ isOwner: true }), /UAPI 支持免密钥/);
    const ready = await overview({ ...config, searchKey: 'private-key', openai: { images: { generate() { throw Error(); } } } });
    assert.match(ready, /模型支持情况未验证/);
    assert.doesNotMatch(ready, /private-key|private-url/);
    assert.doesNotMatch(await overview({ ...config, isGroup: true }), /内置工具配置/);
    const original = routing.listDevices;
    routing.listDevices = () => { throw new Error('private'); };
    assert.match(await overview({ isOwner: true }), /节点状态未知/);
    routing.listDevices = original;
    assert.match(await read('leaf', {}, 2), /demo30/);
    assert.match(await read('studio'), /重复/);
    assert.doesNotMatch(await read('other'), /demo00/);
    assert.doesNotMatch(await read('leaf', { isGroup: true }), /studio/);
    assert.doesNotMatch(await read('leaf', { isOwner: false }), /studio/);
    assert.match(await read('@local'), /self_read/);
}
run().catch(error => { console.error(error); process.exitCode = 1; });
