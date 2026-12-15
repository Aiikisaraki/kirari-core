'use strict';
// 插件设置通用渲染的宿主契约：schema 校验、落盘、握手下发、运行中通知与 HTTP 接口。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(process.env.KIRARI_HOME);
const extensionsRoot = path.join(root, 'extensions');
const packId = 'demo.settings';
const dir = path.join(extensionsRoot, 'demo');
const waitFor = async (read, label) => {
    const end = Date.now() + 4000;
    while (Date.now() < end) {
        const text = read();
        if (text) return text;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('等待超时：' + label);
};

async function run() {
    fs.mkdirSync(dir, { recursive: true });
    const schema = {
        type: 'object',
        properties: {
            greeting: { type: 'string', title: '问候', minLength: 1, maxLength: 20, default: '你好' },
            volume: { type: 'integer', title: '音量', minimum: 0, maximum: 100, default: 50 },
            enabled: { type: 'boolean', title: '启用', default: true },
            style: { type: 'string', title: '风格', enum: ['auto', 'calm'], default: 'auto' },
            note: { type: 'string', title: '备注', format: 'textarea' },
            token: { type: 'string', title: '令牌', format: 'password' },
        },
        required: ['greeting'],
    };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
        id: packId, name: '设置演示包', version: '1.0.0', apiVersion: 1,
        engine: { runtime: 'sidecar', protocol: 'jsonrpc-stdio@1', launch: 'host-node', command: 'index.cjs' },
        permissions: [],
        contributions: [
            { type: 'settings', id: 'voice', title: '语音设置', description: '测试说明', schema },
            { type: 'settings', id: 'broken', title: '坏声明', schema: { type: 'object', properties: { list: { type: 'array' } } } },
        ],
    }, null, 2));
    fs.writeFileSync(path.join(dir, 'index.cjs'), `
        const fs = require('node:fs');
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
            const msg = JSON.parse(line);
            if (msg.method === 'host.hello' && typeof msg.id === 'number') {
                fs.writeFileSync('seen-hello.json', JSON.stringify(msg.params));
                console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true, apiVersion: 1, packId: ${JSON.stringify(packId)} } }));
            } else if (msg.method === 'settings.changed') {
                fs.appendFileSync('seen-changes.jsonl', JSON.stringify(msg.params) + '\\n');
            }
        });
    `);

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
    const base = 'http://127.0.0.1:' + server.address().port + '/api/extensions/settings';
    const call = async (method, body, admin = true) => {
        const res = await fetch(base, {
            method,
            headers: { 'Content-Type': 'application/json', 'X-Admin-Token': admin ? process.env.ADMIN_PASSWORD : '' },
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, data: await res.json() };
    };

    try {
        assert.equal((await call('GET', null, false)).status, 401);
        const initial = await call('GET');
        assert.equal(initial.status, 200);
        assert.deepEqual(initial.data.issues, []);
        const voice = initial.data.rows.find(row => row.id === 'voice');
        assert.equal(voice.packId, packId);
        assert.equal(voice.title, '语音设置');
        assert.equal(voice.description, '测试说明');
        assert.equal(voice.fields.length, 6);
        assert.deepEqual(voice.values, { greeting: '你好', volume: 50, enabled: true, style: 'auto' });
        assert.equal(voice.fields.find(field => field.key === 'token').secret, true);
        assert.equal(voice.fields.find(field => field.key === 'note').textarea, true);
        const broken = initial.data.rows.find(row => row.id === 'broken');
        assert.match(broken.error, /类型不受支持/);

        const hello = await waitFor(() => {
            const file = path.join(dir, 'seen-hello.json');
            return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
        }, '扩展握手');
        assert.deepEqual(JSON.parse(hello).settings.voice, { greeting: '你好', volume: 50, enabled: true, style: 'auto' });

        for (const [values, pattern] of [
            [{ greeting: '' }, /长度/],
            [{ greeting: '嗨', volume: 101 }, /最大值/],
            [{ greeting: '嗨', volume: 1.5 }, /整数/],
            [{ greeting: '嗨', style: 'loud' }, /可选值/],
            [{ greeting: '嗨', enabled: 'yes' }, /布尔/],
            [{ greeting: '嗨', extra: 1 }, /未声明/],
            [{ greeting: '嗨', volume: '80' }, /数字/],
        ]) {
            const bad = await call('POST', { packId, id: 'voice', values });
            assert.equal(bad.status, 400, JSON.stringify(values));
            assert.match(bad.data.message, pattern);
        }
        assert.equal(fs.existsSync(path.join(extensionsRoot, 'settings.json')), false);

        const saved = await call('POST', {
            packId, id: 'voice', values: { greeting: '嗨', volume: 80, enabled: false, style: 'calm', note: '多行\n备注', token: 'secret-value' },
        });
        assert.equal(saved.status, 200);
        assert.deepEqual(saved.data.rows.find(row => row.id === 'voice').values, {
            greeting: '嗨', volume: 80, enabled: false, style: 'calm', note: '多行\n备注', token: 'secret-value',
        });
        const stored = JSON.parse(fs.readFileSync(path.join(extensionsRoot, 'settings.json'), 'utf8'));
        assert.equal(stored[packId].voice.token, 'secret-value');
        const changed = await waitFor(() => {
            const file = path.join(dir, 'seen-changes.jsonl');
            return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
        }, '设置变更通知');
        assert.match(changed, /"settingsId":"voice"/);
        assert.match(changed, /"greeting":"嗨"/);
        assert.match(changed, /"token":"secret-value"/);
        assert.doesNotMatch(JSON.stringify((await call('GET')).data.issues), /secret-value/);
        assert.doesNotMatch(JSON.stringify(host.inventory()), /secret-value/);
    } finally {
        server.close();
        await host.dispose();
    }
}

// 附加：settings.json 损坏时 GET 报错、保存拒绝覆盖原文件；跨包保留其它设置。
async function corruption() {
    const { ExtensionHost } = require('../src/extensions/host');
    const host = new ExtensionHost({ rootDir: extensionsRoot });
    const settingsFile = path.join(extensionsRoot, 'settings.json');
    const good = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    fs.writeFileSync(settingsFile, '{');
    const listed = host.settingsChoices();
    assert.ok(listed.issues.some(item => item.includes('settings.json')));
    assert.match(listed.rows.find(row => row.id === 'voice').error, /settings\.json/);
    assert.throws(() => host.setSettings(packId, 'voice', { greeting: '嗨', volume: 80, enabled: false, style: 'calm' }), /settings\.json/);
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), '{');
    fs.writeFileSync(settingsFile, JSON.stringify({ ...good, 'other.pack': { x: { keep: true } } }));
    const okay = host.settingsChoices();
    assert.equal(okay.rows.find(row => row.id === 'voice').error, undefined);
    const after = host.setSettings(packId, 'voice', { greeting: '你好', volume: 50, enabled: true, style: 'auto' });
    assert.equal(after.greeting, '你好');
    const final = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assert.deepEqual(final['other.pack'], { x: { keep: true } });
}

run().then(corruption).then(() => { console.log('extension settings smoke: passed'); process.exit(0); },
    error => { console.error(error); process.exit(1); });
