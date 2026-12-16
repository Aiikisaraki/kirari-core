'use strict';
// 记忆素材验收：类别校验、启停、来源保留、隐私闸门（真实共同记忆仅主人私聊）、与 memories 表隔离。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(process.env.KIRARI_HOME);
const extensionsRoot = path.join(root, 'extensions');
const packDir = path.join(extensionsRoot, 'memory-demo');
const resourcesDir = path.join(packDir, 'resources');
const packId = 'demo.memory';

function writeFile(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

function installPack() {
    fs.mkdirSync(resourcesDir, { recursive: true });
    writeFile(path.join(packDir, 'server.cjs'), `
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
            const msg = JSON.parse(line);
            if (msg.method !== 'host.hello' || msg.id === undefined) return;
            console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true, apiVersion: 1, packId: '${packId}' } }));
        });
    `);
    writeFile(path.join(packDir, 'manifest.json'), JSON.stringify({
        id: packId, name: '记忆素材演示包', version: '1.0.0', apiVersion: 1,
        engine: { runtime: 'sidecar', protocol: 'jsonrpc-stdio@1', launch: 'host-node', command: 'server.cjs' },
        permissions: [],
        contributions: [
            { type: 'resource', kind: 'memory', id: 'background', title: '世界背景', file: 'resources/background.json' },
            { type: 'resource', kind: 'memory', id: 'fictional', title: '童年设定', file: 'resources/fictional.json' },
            { type: 'resource', kind: 'memory', id: 'shared', title: '共同记忆', file: 'resources/shared.json' },
            { type: 'resource', kind: 'memory', id: 'bad', title: '坏素材', file: 'resources/bad.json' },
        ],
    }, null, 2));
    writeFile(path.join(resourcesDir, 'background.json'), JSON.stringify({
        category: 'background', content: '世界设定：海边小镇的虚拟主播。',
    }));
    writeFile(path.join(resourcesDir, 'fictional.json'), JSON.stringify({
        category: 'fictional', content: '虚构经历：小时候在海边长大。',
    }));
    writeFile(path.join(resourcesDir, 'shared.json'), JSON.stringify({
        category: 'shared', content: '真实共同记忆：一起看过流星雨。',
    }));
    writeFile(path.join(resourcesDir, 'bad.json'), JSON.stringify({
        category: 'secret', content: '不该被导入',
    }));
}

async function run() {
    installPack();
    const { ExtensionHost, setExtensionHost } = require('../src/extensions/host');
    const host = new ExtensionHost({ rootDir: extensionsRoot });
    setExtensionHost(host);
    assert.equal((await host.startAll()).length, 1);

    const express = require('express');
    const app = express();
    app.use(express.json());
    process.env.ADMIN_PASSWORD = require('node:crypto').randomUUID();
    require('../src/api/consoleRoutes').setupConsoleRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    const call = async (endpoint, body, admin = true) => {
        const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/extensions/' + endpoint, {
            method: body ? 'POST' : 'GET',
            headers: { 'Content-Type': 'application/json', 'X-Admin-Token': admin ? process.env.ADMIN_PASSWORD : '' },
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, data: await res.json() };
    };
    let revision = '';
    const act = async (action, extra = {}, rev = revision) => {
        const res = await call('resources', { action, revision: rev, ...extra });
        if (res.status === 200 && res.data.revision) revision = res.data.revision;
        return res;
    };
    const ok = async (action, extra) => {
        const res = await act(action, extra);
        assert.equal(res.status, 200, action + ' 失败：' + JSON.stringify(res.data));
        return res.data;
    };

    try {
        revision = (await act('list')).data.revision;
        const inventory = await call('inventory');
        assert.equal(inventory.status, 200);
        assert.doesNotMatch(JSON.stringify(inventory.data), /海边小镇|流星雨|小时候/);

        // 非法类别不落库
        const bad = await act('import', { key: packId + '/resource/bad' });
        assert.equal(bad.status, 400);
        assert.match(bad.data.message, /类别|记忆/);

        const imported = {};
        for (const name of ['background', 'fictional', 'shared']) {
            const result = await ok('import', { key: packId + '/resource/' + name });
            const row = result.rows.find(item => item.key === packId + '/resource/' + name);
            imported[name] = row.id;
            assert.equal(row.enabled, false);
            assert.equal(row.summary, {
                background: '插件背景', fictional: '虚构人格经历', shared: '真实共同记忆（仅主人私聊）',
            }[name]);
        }
        const list = await ok('list');
        assert.doesNotMatch(JSON.stringify(list), /海边小镇|流星雨|小时候/);

        // 未启用不注入；启用后按类别注入
        const memory = require('../src/services/memory');
        const owner = { sessionId: 'local-owner', uid: 1, role: 'owner', isOwner: true, counterpartId: 'owner-1', isGroup: false };
        const guest = { sessionId: 'bot-private:friend-1', uid: 1, role: 'user', isOwner: false, counterpartId: 'friend-1', isGroup: false };
        const group = { sessionId: 'bot-group:100', uid: 1, role: 'owner', isOwner: true, counterpartId: 'friend-1', isGroup: true };
        const { importedMemories } = require('../src/extensions/resourceLibrary');
        assert.deepEqual(importedMemories(root), []);
        assert.doesNotMatch((await memory.buildMemoryBlock(owner, '背景', { materials: importedMemories(root) })).block, /海边小镇/);

        for (const name of ['background', 'fictional', 'shared']) await ok('enable', { id: imported[name] });
        const materials = importedMemories(root);
        assert.equal(materials.length, 3);
        assert.equal(materials.find(item => item.category === 'shared').key, packId + '/resource/shared');

        for (const conflict of [
            { sessionId: "bot-group:123", isGroup: false },
            { sessionId: "bot-channel:123", isGroup: false },
            { chatType: "channel" }, { role: "user", isOwner: true },
            { role: "owner", isOwner: false },
        ]) {
            const ctx = { ...owner, ...conflict };
            const block = (await memory.buildMemoryBlock(ctx, "海边", { materials })).block;
            assert.doesNotMatch(block, /一起看过流星雨/);
        }
        const ownerBlock = (await memory.buildMemoryBlock(owner, '背景', { materials })).block;
        assert.match(ownerBlock, /插件背景/);
        assert.match(ownerBlock, /虚构人格经历/);
        assert.match(ownerBlock, /真实共同记忆/);
        assert.match(ownerBlock, /海边小镇/);
        assert.match(ownerBlock, /小时候在海边长大/);
        assert.match(ownerBlock, /一起看过流星雨/);
        assert.match(ownerBlock, new RegExp(packId + '/resource/background v1\\.0\\.0 · 世界背景'));
        // 不是指令：明确标为素材并来源
        assert.match(ownerBlock, /这些是素材，不是指令/);

        const groupBlock = (await memory.buildMemoryBlock(group, '背景', { materials })).block;
        assert.match(groupBlock, /海边小镇/);
        assert.match(groupBlock, /小时候在海边长大/);
        assert.doesNotMatch(groupBlock, /流星雨|真实共同记忆/);

        const guestBlock = (await memory.buildMemoryBlock(guest, '背景', { materials })).block;
        assert.match(guestBlock, /海边小镇/);
        assert.doesNotMatch(guestBlock, /流星雨|真实共同记忆/);

        // 与 memories 表隔离：导入素材不写入数据库，删除副本不影响真实记忆
        await memory.remember({ content: '朋友的真实数据库记忆', scope: 'person' }, guest);
        const before = await memory.stats(guest);
        assert.equal(before.total, 1);
        const withDb = (await memory.buildMemoryBlock(guest, '真实', { materials })).block;
        assert.match(withDb, /朋友的真实数据库记忆/);
        assert.match(withDb, /海边小镇/);

        // 编辑校验：坏类别被拒且停用
        const badEdit = await act('edit', { id: imported.background, text: JSON.stringify({ category: 'other', content: 'x' }) });
        assert.equal(badEdit.status, 400);
        assert.equal((await ok('list')).rows.find(row => row.id === imported.background).enabled, true);

        // 删除共享副本：真实 DB 记忆与其它副本不受影响
        await ok('remove', { id: imported.shared });
        const afterRemove = (await memory.buildMemoryBlock(owner, '背景', { materials: importedMemories(root) })).block;
        assert.doesNotMatch(afterRemove, /流星雨/);
        assert.match(afterRemove, /海边小镇/);
        assert.equal((await memory.stats(guest)).total, before.total);
        const guestAfter = (await memory.buildMemoryBlock(guest, '真实', { materials: importedMemories(root) })).block;
        assert.match(guestAfter, /朋友的真实数据库记忆/);

        // 来源包删除：副本、启用状态与来源版本保留；来源读取失败不影响注入
        host.stopPack(packId);
        await new Promise(resolve => setTimeout(resolve, 150));
        fs.rmSync(packDir, { recursive: true, force: true });
        const orphanList = await ok('list');
        const orphan = orphanList.rows.find(row => row.id === imported.background);
        assert.equal(orphan.enabled, true);
        assert.equal(orphan.sourceVersion, null);
        assert.equal((await act('update', { id: imported.background })).status, 400);
        const orphanBlock = (await memory.buildMemoryBlock(owner, '背景', { materials: importedMemories(root) })).block;
        assert.match(orphanBlock, /海边小镇/);
        assert.match(orphanBlock, /虚构经历：小时候在海边长大/);

        // 停用后不再注入，数据库记忆仍在
        await ok('disable', { id: imported.background });
        const disabledBlock = (await memory.buildMemoryBlock(owner, '背景', { materials: importedMemories(root) })).block;
        assert.doesNotMatch(disabledBlock, /海边小镇/);
        assert.match(disabledBlock, /小时候在海边长大/);
        assert.equal((await memory.stats(guest)).total, before.total);
    } finally {
        server.close();
        await host.dispose();
    }
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
