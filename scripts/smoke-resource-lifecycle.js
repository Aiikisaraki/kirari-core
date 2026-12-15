'use strict';
// 资源导入与生命周期验收：临时数据目录 + 演示扩展包 + 真实 HTTP 管理接口。
// 覆盖技能、人格模板、依赖、MCP 导入与授权、敏感字段掩码、来源移除、跨端刷新与冲突。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(process.env.KIRARI_HOME);
const extensionsRoot = path.join(root, 'extensions');
const packDir = path.join(extensionsRoot, 'demo');
const resourcesDir = path.join(packDir, 'resources');
const nativeMcpFile = path.join(root, 'mcp.json');
const configFile = path.join(root, 'config.json');
const importedFile = path.join(root, 'imported-resources.json');
const fakeServer = path.join(root, 'fake-mcp.cjs');
const packId = 'demo.resources';

function writeFile(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

function installPack() {
    fs.mkdirSync(resourcesDir, { recursive: true });
    fs.writeFileSync(fakeServer, `
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
            const msg = JSON.parse(line);
            if (msg.id === undefined) return;
            let result = {};
            if (msg.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.0.0' } };
            else if (msg.method === 'tools/list') result = { tools: [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] };
            else if (msg.method === 'tools/call') result = { content: [{ type: 'text', text: 'echo:' + (msg.params?.arguments?.text || '') }] };
            console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
        });
    `);
    writeFile(path.join(packDir, 'server.cjs'), `
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
            const msg = JSON.parse(line);
            if (msg.method !== 'host.hello' || msg.id === undefined) return;
            console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true, apiVersion: 1, packId: '${packId}' } }));
        });
    `);
    writeFile(path.join(packDir, 'manifest.json'), JSON.stringify({
        id: packId, name: '演示资源包', version: '1.0.0', apiVersion: 1,
        engine: { runtime: 'sidecar', protocol: 'jsonrpc-stdio@1', launch: 'host-node', command: 'server.cjs' },
        permissions: [],
        contributions: [
            { type: 'resource', kind: 'persona', id: 'calm', title: '安静陪伴', file: 'resources/calm.md' },
            { type: 'resource', kind: 'behavior', id: 'evening', title: '晚间问候', file: 'resources/evening.json', requires: ['calm'] },
            { type: 'resource', kind: 'skill', id: 'demo-skill', title: '演示技能', file: 'resources/skill.md', requires: ['calm'] },
            { type: 'resource', kind: 'mcp', id: 'local-tool', title: '演示 MCP', file: 'resources/mcp.json' },
            { type: 'resource', kind: 'mcp', id: 'remote', title: '远程 MCP', file: 'resources/remote.json' },
            { type: 'resource', kind: 'mcp', id: 'bad', title: '坏配置', file: 'resources/bad.json' },
            { type: 'resource', kind: 'memory', id: 'memory', title: '记忆素材', file: 'resources/memory.md' },
        ],
    }, null, 2));
    writeFile(path.join(resourcesDir, 'calm.md'), '温和而安静地陪伴。');
    writeFile(path.join(resourcesDir, 'evening.json'), '{"prompt":"晚上好，记得休息。"}');
    writeFile(path.join(resourcesDir, 'skill.md'),
        '---\nname: demo-skill\ndescription: 演示导入技能\n---\n按演示技能执行。');
    writeFile(path.join(resourcesDir, 'mcp.json'), JSON.stringify({
        mcpServers: { 'demo-local': {
            command: process.execPath, args: [fakeServer],
            env: { DEMO_TOKEN: 'secret-token-123' },
        } },
    }, null, 2));
    writeFile(path.join(resourcesDir, 'remote.json'), JSON.stringify({
        mcpServers: { 'demo-remote': {
            url: 'http://127.0.0.1:1/mcp?api_key=super-secret',
            headers: { Authorization: 'Bearer very-secret' },
        } },
    }, null, 2));
    writeFile(path.join(resourcesDir, 'bad.json'), '{"mcpServers":{"broken":{"url":"ftp://bad"}}}');
    writeFile(path.join(resourcesDir, 'memory.md'), '虚构人格经历，仅作背景。');
}

async function run() {
    installPack();
    writeFile(configFile, JSON.stringify({ basePersona: '原有人格' }));
    // 原生配置：名字故意与导入副本标题相同，验证重名策略；内容之后不得被导入改动。
    const nativeConfig = { mcpServers: { '演示 MCP': { url: 'https://native.invalid/mcp', disabled: true } } };
    writeFile(nativeMcpFile, JSON.stringify(nativeConfig, null, 2));
    const nativeBefore = fs.readFileSync(nativeMcpFile, 'utf8');

    const { ExtensionHost, setExtensionHost, discover } = require('../src/extensions/host');
    const { manageResources } = require('../src/extensions/resourceLibrary');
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
    const base = 'http://127.0.0.1:' + server.address().port + '/api/extensions/';
    const call = async (endpoint, body, admin = true, method) => {
        const res = await fetch(base + endpoint, {
            method: method || (body ? 'POST' : 'GET'),
            headers: { 'Content-Type': 'application/json', 'X-Admin-Token': admin ? process.env.ADMIN_PASSWORD : '' },
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, headers: res.headers, data: await res.json() };
    };
    let revision = '';
    const act = async (action, extra = {}, rev = revision, admin = true) => {
        const res = await call('resources', { action, revision: rev, ...extra }, admin);
        if (res.status === 200 && res.data.revision) revision = res.data.revision;
        return res;
    };
    const ok = async (action, extra, rev) => {
        const res = await act(action, extra, rev);
        assert.equal(res.status, 200, action + ' 失败：' + JSON.stringify(res.data));
        return res.data;
    };
    const rowOf = data => id => data.rows.find(row => row.id === id);
    const waitFor = async (check, label, ms = 8000) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
            if (check()) return;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.fail('等待超时：' + label);
    };

    try {
        // 权限、缓存与库存信息不泄漏正文/路径/密钥
        assert.equal((await call('resources', { action: 'list' }, false)).status, 401);
        const first = await act('list');
        assert.equal(first.status, 200);
        assert.equal(first.headers.get('cache-control'), 'no-store');
        assert.deepEqual(first.data.rows, []);
        revision = first.data.revision;
        const inventory = await call('inventory');
        assert.equal(inventory.status, 200);
        const text = JSON.stringify(inventory.data);
        assert.doesNotMatch(text, /secret-token-123|super-secret|very-secret|resources\/mcp\.json/);
        const preview = inventory.data.packs[0].resources;
        assert.equal(preview.find(item => item.key === packId + '/resource/local-tool').reason, '');

        // 导入：默认停用；坏 MCP 配置被拒绝且不落库
        const skillImport = await ok('import', { key: packId + '/resource/demo-skill' });
        const skillId = skillImport.rows[0].id;
        assert.equal(skillImport.rows[0].enabled, false);
        assert.doesNotMatch(JSON.stringify(skillImport), /按演示技能执行/);
        const badImport = await act('import', { key: packId + '/resource/bad' });
        assert.equal(badImport.status, 400);
        assert.match(badImport.data.message, /MCP/);
        assert.equal((await act('list')).data.rows.length, 1);

        // 重复导入同源资源被拒绝；复制创建独立副本（默认停用）
        assert.equal((await act('import', { key: packId + '/resource/demo-skill' })).status, 400);
        const skillCopy = await ok('copy', { id: skillId });
        const copyRow = rowOf(skillCopy)(skillCopy.rows[1].id);
        assert.equal(copyRow.enabled, false);
        assert.notEqual(copyRow.id, skillId);
        assert.match(copyRow.title, /副本/);
        await ok('remove', { id: copyRow.id });

        // 依赖：未启用人格时启用依赖它的技能被拒绝
        const personaImport = await ok('import', { key: packId + '/resource/calm' });
        const personaId = personaImport.rows.find(row => row.key.endsWith('/calm')).id;
        const depFail = await act('enable', { id: skillId });
        assert.equal(depFail.status, 400);
        assert.match(depFail.data.message, /依赖/);

        // 人格模板：启用后读取模板；读取模板不自动改写已保存人格
        await ok('enable', { id: personaId });
        const template = await ok('template', { id: personaId });
        assert.equal(template.text, '温和而安静地陪伴。');
        assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).basePersona, '原有人格');
        await ok('enable', { id: skillId });
        const depDisableFail = await act('disable', { id: personaId });
        assert.equal(depDisableFail.status, 400);
        assert.match(depDisableFail.data.message, /依赖/);
        // 技能：启用后 load_skill 能取到正文；停用后消失
        const skillMd = require('../src/skills/skillMd');
        assert.match(skillMd.loadBody('import-' + skillId), /按演示技能执行/);
        assert.match(skillMd.catalogBlock(), /import-/);
        await ok('disable', { id: skillId });
        assert.equal(skillMd.loadBody('import-' + skillId), undefined);
        await ok('disable', { id: personaId });

        // 冲突后刷新：旧 revision 被拒绝，且已有副本保持不变
        const conflict = await act('edit', { id: skillId, text: 'draft' }, 'stale-revision');
        assert.equal(conflict.status, 400);
        assert.match(conflict.data.message, /变更/);
        assert.equal((await ok('view', { id: skillId })).text.includes('按演示技能执行'), true);

        // MCP 导入：隐藏正文/密钥，只给安全摘要
        const mcpImport = await ok('import', { key: packId + '/resource/local-tool' });
        const mcpRow = mcpImport.rows.find(row => row.key.endsWith('/local-tool'));
        const mcpId = mcpRow.id;
        assert.equal(mcpRow.enabled, false);
        assert.match(mcpRow.summary, /^本地命令 · /);
        assert.doesNotMatch(JSON.stringify(mcpImport), /secret-token-123/);
        const mcpView = await ok('view', { id: mcpId });
        assert.match(mcpView.text, /••••••/);
        assert.doesNotMatch(mcpView.text, /secret-token-123/);

        // 未明确确认不允许启动 MCP；确认后才启动并真正发现工具
        const noConfirm = await act('enable', { id: mcpId });
        assert.equal(noConfirm.status, 400);
        assert.match(noConfirm.data.message, /确认/);
        assert.equal(rowOf(await ok('list'))(mcpId).enabled, false);
        await ok('enable', { id: mcpId, allowRun: true });
        const mcpManager = require('../src/mcp/mcpManager');
        await waitFor(() => mcpManager.getLocalToolNames().has('mcp__import-' + mcpId + '__echo'), '导入 MCP 工具注册');
        const health = mcpManager.discoveryHealth();
        assert.ok(health.some(([id]) => id === 'import-' + mcpId));
        // 原生 mcp.json 完全未被导入改动；导入 id 独立于原生条目
        assert.equal(fs.readFileSync(nativeMcpFile, 'utf8'), nativeBefore);
        const effective = mcpManager.readEffectiveMcpServers();
        assert.equal(effective.find(server => server.id === '演示 MCP').name, '演示 MCP');
        assert.equal(effective.find(server => server.id === 'import-' + mcpId).name, '演示 MCP · 导入');

        // 远程 MCP：查看掩码、编辑保存时回填原密钥，文本摘要不含密钥
        const remoteImport = await ok('import', { key: packId + '/resource/remote' });
        const remoteRow = remoteImport.rows.find(row => row.key.endsWith('/remote'));
        const remoteId = remoteRow.id;
        assert.equal(remoteRow.summary, 'HTTP · 127.0.0.1:1');
        const remoteMasked = await ok('view', { id: remoteId });
        assert.match(remoteMasked.text, /api_key=••••••/);
        assert.doesNotMatch(remoteMasked.text, /super-secret|very-secret/);
        const editedText = remoteMasked.text.replace('"Authorization": "••••••"', '"Authorization": "••••••", "X-Trace": "on"');
        assert.notEqual(editedText, remoteMasked.text);
        const edited = await ok('edit', { id: remoteId, text: editedText });
        const editedRow = rowOf(edited)(remoteId);
        assert.equal(editedRow.enabled, false);
        assert.equal(editedRow.modified, true);
        const stored = JSON.parse(fs.readFileSync(importedFile, 'utf8')).find(row => row.id === remoteId);
        assert.equal(JSON.parse(stored.text).mcpServers['demo-remote'].url, 'http://127.0.0.1:1/mcp?api_key=super-secret');
        assert.equal(JSON.parse(stored.text).mcpServers['demo-remote'].headers.Authorization, 'Bearer very-secret');
        assert.equal(JSON.parse(stored.text).mcpServers['demo-remote'].headers['X-Trace'], 'on');
        // 新加的敏感字段不能直接沿用掩码
        const addedMask = await act('edit', { id: remoteId, text: JSON.stringify({
            mcpServers: { 'demo-remote': {
                url: 'http://127.0.0.1:1/mcp',
                headers: { Authorization: 'Bearer very-secret', 'X-New': '••••••' },
            } },
        }) });
        assert.equal(addedMask.status, 400);

        // 已修改副本拒绝原位更新；另存来源新版保留原副本及启用状态
        const updateFail = await act('update', { id: remoteId });
        assert.equal(updateFail.status, 400);
        assert.match(updateFail.data.message, /另存/);
        const fresh = await ok('fresh', { id: remoteId });
        assert.equal(fresh.rows.length >= 2, true);
        const freshRow = fresh.rows.find(row => row.id !== remoteId && row.key.endsWith('/remote'));
        assert.equal(freshRow.enabled, false);
        assert.equal(rowOf(fresh)(remoteId).modified, true);
        await ok('remove', { id: freshRow.id });
        assert.equal(fs.existsSync(path.join(resourcesDir, 'remote.json')), true);

        // 停用 MCP：工具注销、进程释放，原生配置仍在
        const disable = await ok('disable', { id: mcpId });
        await waitFor(() => !mcpManager.getLocalToolNames().has('mcp__import-' + mcpId + '__echo'), '导入 MCP 工具注销');
        await waitFor(() => !mcpManager.discoveryHealth().some(([id]) => id === 'import-' + mcpId), '导入 MCP 连接释放');
        assert.equal(mcpManager.getLocalToolNames().size, 0);
        assert.equal(fs.readFileSync(nativeMcpFile, 'utf8'), nativeBefore);
        assert.equal(rowOf(disable)(mcpId).enabled, false);

        // 删除副本不影响来源文件
        await ok('remove', { id: remoteId });

        // 跨端刷新：另一“端”直接操作同一数据根，HTTP 列表与 revision 同步可见
        const other = manageResources(extensionsRoot, discover(extensionsRoot), {
            action: 'enable', id: personaId, revision,
        });
        revision = other.revision;
        const crossEnd = await ok('list');
        assert.equal(rowOf(crossEnd)(personaId).enabled, true);

        // 来源包删除：副本、启用状态与正文保留，来源版本变为不可用
        await ok('enable', { id: skillId });
        host.stopPack(packId);
        await new Promise(resolve => setTimeout(resolve, 150));
        fs.rmSync(packDir, { recursive: true, force: true });
        const orphan = await ok('list');
        const orphanSkill = rowOf(orphan)(skillId);
        assert.equal(orphanSkill.enabled, true);
        assert.equal(orphanSkill.sourceVersion, null);
        assert.match(skillMd.loadBody('import-' + skillId), /按演示技能执行/);
        assert.equal((await act('update', { id: skillId })).status, 400);
        assert.equal((await act('fresh', { id: skillId })).status, 400);
        // 删除副本只在副本库生效（来源已不存在）
        await ok('remove', { id: skillId });
        assert.equal(rowOf(await ok('list'))(skillId), undefined);

        // 资源库文件权限与明文存储提示：文件存在，且 UI API 永远不带原文
        assert.equal(fs.existsSync(importedFile), true);
        assert.doesNotMatch(JSON.stringify((await ok('list'))), /secret-token-123|very-secret|按演示技能执行/);
    } finally {
        server.close();
        await host.dispose();
        fs.rmSync(resourcesDir, { recursive: true, force: true });
        // 确保 fake MCP 子进程已退出：关闭可能的连接
        const mcp = require('../src/mcp/mcpManager');
        mcp.writeMcpServers([]);
        await mcp.refreshTools({ immediate: true }).catch(() => {});
    }
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
