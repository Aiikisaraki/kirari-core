'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kirari-diagnose-'));
process.env.KIRARI_HOME = root;
process.env.KIRARI_DATA_DIR = root;

function checkEnvironment() {
    const { EnvironmentEvents } = require("../src/environment");
    const events = new EnvironmentEvents();
    const message = { role: "user", content: "先别打扰我", at: Date.now() };
    assert.equal(events.ownerSignal([message]), "quiet");
    assert.equal(events.ownerSignal([message], message.at + 3600000), "");
    assert.equal(events.ownerSignal([{ ...message, content: "我今天有点累" }]), "gentle");
    assert.equal(events.ownerSignal([{ ...message, role: "assistant" }]), "");
    const followUp = { ...message, at: message.at + 1, content: "谢谢" };
    assert.equal(events.ownerSignal([message, followUp], followUp.at), "quiet");
    assert.equal(events.ownerSignal([message, { ...followUp, content: "可以继续聊了" }], followUp.at), "");
    const tired = { ...message, content: "我今天有点累" };
    assert.equal(events.ownerSignal([tired, followUp], followUp.at), "gentle");
    assert.equal(events.ownerSignal([tired, { ...followUp, content: "我好多了" }], followUp.at), "");
    assert.equal(events.ownerSignal([{ ...tired, content: "我累积了不少经验" }]), "");
    const now = Date.now();
    const turns = [{ role: "user", content: "同步完成了吗" }];
    events.observeNetwork({ role: "leaf", leafStatus: "connected" }, now - 180000);
    assert.equal(events.hint(turns, undefined, { audience: { isOwner: true, isGroup: false } }), undefined);
    events.observeNetwork({ role: "leaf", leafStatus: "fallback" }, now - 120000);
    events.observeNetwork({ role: "leaf", leafStatus: "connecting" });
    assert.equal(events.hint(turns, undefined, { audience: { isOwner: true, isGroup: false } }), undefined);
    events.observeNetwork({ role: "leaf", leafStatus: "fallback" });
    const hint = events.hint(turns, undefined, { audience: { isOwner: true, isGroup: false } });
    assert.ok(hint?.prompt.includes("中断"));
    events.setDevice("locked", true);
    assert.equal(events.hint(turns, undefined, { audience: { isOwner: true, isGroup: false } }), undefined);
    events.setDevice("locked", false);
    assert.equal(hint?.consume(), false);
    events.observeNetwork({ role: "leaf", leafStatus: "connected" });
    assert.equal(events.hint(turns, undefined, { audience: { isOwner: true, isGroup: false } }), undefined);
    events.observeNetwork({ role: "host", members: [{ online: true }] });
    events.observeNetwork({ role: "host", members: [{ online: false }] }, now - 70000);
    assert.ok(events.hint(turns, undefined, { audience: { isOwner: true, isGroup: false } })?.prompt.includes("离线"));
    events.observeNetwork({ role: "off" });
    assert.equal(events.hint(turns, undefined, { audience: { isOwner: true, isGroup: false } }), undefined);
    assert.ok(events.describe().includes("专注：未知"));
}

async function run() {
    checkEnvironment();
    const { ExtensionHost, setExtensionHost } = require('../src/extensions/host');
    const { paths } = require('../src/dataDir');
    assert.equal(path.resolve(paths.skillsJson), path.join(root, 'skills', 'skills.json'));
    fs.mkdirSync(path.dirname(paths.skillsJson), { recursive: true });
    fs.writeFileSync(paths.skillsJson, JSON.stringify({ skills: [
        { id: 'demo', name: 'demo', enabled: true, tools: [{ name: 'run', exec: { kind: 'echo' } }] },
        { id: 'off', name: 'disabled-demo', enabled: false },
        { id: 'bad', name: 'broken-demo', tools: [{ name: 'test', exec: { kind: 'http' } }] },
    ] }));
    const dir = path.join(root, 'packs', 'broken');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{"private":"never-print"}');
    const host = new ExtensionHost({ rootDir: path.dirname(dir) });
    for (const [folder, id, service] of [
        ["one", "demo.one", "speech.tts"], ["two", "demo.two", "speech.tts"],
        ["three", "demo.same", "unique.a"], ["four", "demo.same", "unique.b"],
    ]) {
        const pack = path.join(path.dirname(dir), folder);
        fs.mkdirSync(pack, { recursive: true });
        fs.writeFileSync(path.join(pack, "manifest.json"), JSON.stringify({
            permissions: id === "demo.two" ? ["network", "filesystem:data"] : [],
            id, name: id, version: "1.0.0", apiVersion: 1,
            engine: { runtime: "sidecar", command: "demo.js", launch: "host-node", protocol: "jsonrpc-stdio@1" },
            contributions: [{ type: "service", id: service },
                ...(id === "demo.two" ? [{ type: "service", id: "bili.explore" }] : [])],
        }));
        fs.writeFileSync(path.join(pack, "demo.js"), `
            require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
                const { id } = JSON.parse(line);
                console.log(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));
            });
        `);
    }
    const turns = [{ role: "user", content: "能发语音吗" }];
    const now = Date.now();
    const changes = host.changes;
    changes.update("speech.tts", true, now - 90000);
    assert.equal(changes.hint([{ role: "user", content: "天气" }], undefined, { audience: { isOwner: true, isGroup: false } }), undefined);
    const fault = changes.hint(turns, undefined, { audience: { isOwner: true, isGroup: false } });
    assert.ok(fault?.prompt.includes("异常"));
    changes.update("speech.tts", false, now - 10000);
    assert.equal(fault?.consume(), false);
    assert.equal(changes.hint(turns, undefined, { audience: { isOwner: true, isGroup: false } }), undefined);
    const recovery = changes.hint(turns, now + 65000, { audience: { isOwner: true, isGroup: false } });
    assert.ok(recovery?.prompt.includes("已就绪"));
    assert.equal(recovery?.consume(), true);
    assert.equal(changes.hint(turns, now + 65000, { audience: { isOwner: true, isGroup: false } }), undefined);
    changes.update("speech.tts", true, now - 20000);
    changes.update("speech.tts", false, now);
    assert.equal(changes.hint(turns, now + 65000, { audience: { isOwner: true, isGroup: false } }), undefined);
    await host.startAll();
    assert.equal(host.startupIssues.length, 3);
    assert.match(host.startupIssues.join(), /重复声明/);
    assert.match(host.startupIssues.join(), /扩展 ID 重复/);
    assert.deepEqual(host.status(), []);
    setExtensionHost(host);
    const express = require('express');
    const app = express();
    app.use(express.json());
    process.env.ADMIN_PASSWORD = require('node:crypto').randomUUID();
    require('../src/api/consoleRoutes').setupConsoleRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    const request = (endpoint, body, admin = true) => fetch(
        'http://127.0.0.1:' + server.address().port + '/api/extensions/' + endpoint, {
            headers: { 'Content-Type': 'application/json', 'X-Admin-Token': admin ? process.env.ADMIN_PASSWORD : '' },
            method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        });
    assert.equal((await request('resources', { action: 'list' }, false)).status, 401);
    const library = await request('resources', { action: 'list' });
    assert.equal(library.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await library.json()).rows, []);
    assert.equal((await request('inventory', undefined, false)).status, 401);
    assert.equal((await request('permissions', {}, false)).status, 401);
    assert.equal((await request('providers', { key: 'service/speech.tts', id: 'fake' })).status, 400);
    const report = await (await request('inventory')).json();
    assert.equal(report.packs.length, 5);
    assert.doesNotMatch(JSON.stringify(report), /never-print|demo.js/);
    const preferences = path.join(path.dirname(dir), "providers.json");
    const speech = async () => (await host.inventory()).services.find(item => item.key === "service/speech.tts");
    try {
        fs.writeFileSync(preferences, "{");
        assert.deepEqual((await speech()).reasons.includes("提供者配置不可读"), true);
        assert.deepEqual(await host.startAll(), []);
        assert.deepEqual(host.startupIssues.join().includes("providers.json"), true);
        fs.writeFileSync(preferences, JSON.stringify({ "service/speech.tts": "demo.missing" }));
        assert.deepEqual((await speech()).reasons.includes("未发现指定提供者的服务声明"), true);
        assert.deepEqual(await host.startAll(), []);
        assert.deepEqual(host.startupIssues.join().includes("demo.missing"), true);
        assert.equal((await request('providers', { key: 'service/speech.tts', id: 'demo.two' })).status, 200);
        const grants = path.join(path.dirname(dir), "grants.json");
        fs.writeFileSync(grants, "{");
        assert.deepEqual(await host.startAll(), []);
        assert.match(host.startupIssues.join(), /grants.json/);
        fs.writeFileSync(grants, JSON.stringify({ "demo.two": ["network"] }));
        assert.deepEqual(await host.startAll(), []);
        assert.match(host.startupIssues.join(), /缺少授权 filesystem:data/);
        const change = (permission, allow) => request('permissions', { id: 'demo.two', permission, allow });
        assert.equal((await change('camera', true)).status, 400);
        assert.equal((await change('filesystem:data', true)).status, 200);
        const pending = host.startAll();
        host.setPermission('demo.two', 'network', false);
        assert.deepEqual(await pending, []);
        assert.equal(host.has('speech.tts'), false);
        assert.equal((await change('network', true)).status, 200);
        const chosen = await host.startAll();
        assert.deepEqual(chosen.map(item => item.packId), ["demo.two"]);
        assert.deepEqual(host.get("speech.tts").packId, "demo.two");
        const control = action => request('control', { id: 'demo.two', action });

        const bili = () => require("../src/capabilities/registry").inventory("test").find(tool => tool.name === "bili_explore");
        assert.equal(bili().providerId, "demo.two");
        assert.equal(bili().source, "extension");
        const inspectEnvironment = async (isOwner, isGroup) =>
            (await require("../src/capabilities/registry").dispatch("test", "self_read", { topic: "environment" }, { isOwner, isGroup })).content;
        assert.match(await inspectEnvironment(true, false), /锁屏/);
        assert.doesNotMatch(await inspectEnvironment(true, true), /锁屏/);
        assert.doesNotMatch(await inspectEnvironment(false, false), /锁屏/);
        const inspectPack = async (ctx = { isOwner: true, isGroup: false }) =>
            (await require("../src/capabilities/registry").dispatch("test", "self_read", { topic: "extensions" }, ctx)).content;
        assert.ok((await inspectPack()).includes("运行中"));
        assert.deepEqual((await inspectPack()).includes('当前提供者 "demo.two"'), true);
        for (const ctx of [{ isOwner: true, isGroup: true }, { isOwner: false, isGroup: false }]) {
            assert.doesNotMatch(await inspectPack(ctx), /demo.two/);
        }
        fs.writeFileSync(preferences, JSON.stringify({ "service/speech.tts": "demo.one" }));
        const mismatch = await speech();
        assert.deepEqual([mismatch.selected, mismatch.provider], ["demo.one", "demo.two"]);
        fs.writeFileSync(preferences, JSON.stringify({ "service/speech.tts": "demo.two" }));
        const before = host.getService("speech.tts");
        assert.deepEqual(await speech(), { key: "service/speech.tts", provider: "demo.two", selected: "demo.two", state: "running", reasons: [] });
        assert.equal((await control('restart')).status, 200);
        await assert.rejects(before.test(), /unloaded/);
        assert.equal((await control('stop')).status, 200);
        assert.equal(host.has("speech.tts"), false);
        assert.deepEqual((await speech()).state, "unbound");
        assert.equal(bili().state, "unavailable");
        assert.ok((await inspectPack()).includes("上次：运行中"));
        assert.equal((await control('start')).status, 200);
        assert.deepEqual(host.status().map(p => p.packId), ['demo.two']);
        assert.ok((await inspectPack()).includes("上次：未启动"));
        const old = host.getService("speech.tts");
        assert.equal((await change('network', false)).status, 200);
        assert.ok((await inspectPack()).includes("缺少授权 network"));
        assert.equal(host.has('speech.tts'), false);
        assert.equal((await control('start')).status, 400);
        assert.match(JSON.stringify(host.inventory()), /缺少授权 network/);
        fs.unlinkSync(grants);
        await assert.rejects(old.test(), /unloaded/);
        assert.deepEqual(await host.startAll(), []);
    } finally {
        server.close();
        await host.dispose();
        fs.unlinkSync(preferences);
    }
    setExtensionHost(host);
    const registry = require('../src/capabilities/registry');
    const inspect = async ctx => (await registry.dispatch('test', 'self_read', { topic: 'diagnose' }, ctx)).content;
    const mcp = require('../src/mcp/mcpManager');
    mcp.writeMcpServers([{ id: 'off', name: 'off', enabled: false, transport: 'http', url: 'https://example.invalid/private' }]);
    await mcp.refreshTools({ immediate: true });
    const text = await inspect({ isOwner: true });
    assert.match(text, /已停用，当前登记 0 个/);
    assert.doesNotMatch(text, /example.invalid/);
    assert.match(text, /工具配置 1\/1，当前登记 1 个/);
    assert.match(text, /工具配置 0\/1，当前登记 0 个/);
    assert.match(text, /disabled-demo/);
    assert.match(text, /0\/1/);
    assert.match(text, /清单无效/);
    assert.match(text, /缺少授权 network/);
    assert.doesNotMatch(text, /never-print/);
    for (const ctx of [{ role: 'admin' }, { isOwner: true, isGroup: true }, { isOwner: false }]) {
        assert.doesNotMatch(await inspect(ctx), /disabled-demo|broken-demo|清单无效|缺少授权/);
    }
}
run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
