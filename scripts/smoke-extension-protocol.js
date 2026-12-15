'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ExtensionHost } = require('../src/extensions/host');
const registry = require('../src/capabilities/registry');
const rootDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'kirari-protocol-'));
const dir = path.join(rootDir, 'example');
fs.mkdirSync(dir);
const host = new ExtensionHost({ rootDir });
const packId = 'example.tools';

function install(names, published = names, hello = { ok: true, apiVersion: 1, packId }) {
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
        id: packId, name: 'Test', apiVersion: 1, version: '1.0.0',
        engine: { runtime: 'sidecar', protocol: 'jsonrpc-stdio@1', launch: 'host-node', command: 'index.cjs' },
        contributions: names.map(id => ({ type: 'capability', id })),
    }));
    const list = { capabilities: published.map(name => ({ name })) };
    fs.writeFileSync(path.join(dir, 'index.cjs'), `
        require('node:readline').createInterface({input:process.stdin}).on('line', line => {
            const {id, method, params} = JSON.parse(line);
            const result = method === 'host.hello' ? ${JSON.stringify(hello)} :
                method === 'capability.list' ? ${JSON.stringify(list)} :
                method === 'capability.call' ? params.args.value : null;
            console.log(JSON.stringify({ jsonrpc:'2.0', id, result }));
        });
    `);
}

async function run() {
    install(['demo'], ['demo'], { packId: 'another.pack' });
    assert.deepEqual(await host.startAll(), []);
    install(['demo'], ['undeclared']);
    assert.deepEqual(await host.startAll(), []);
    assert.equal(registry.has('test', 'undeclared'), false);
    install(['demo', 'self_read']);
    assert.deepEqual(await host.startAll(), []);
    assert.equal(registry.has('test', 'demo'), false);
    assert.equal(registry.resolve('test', 'self_read').scope, 'builtin');
    install(['demo']);
    const file = path.join(dir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    manifest.contributions.push(
        { type: 'resource', id: 'style', kind: 'persona', file: 'resources/style.md' },
        { type: 'resource', id: 'missing', kind: 'skill', file: 'resources/missing.md' },
    );
    fs.writeFileSync(file, JSON.stringify(manifest));
    fs.mkdirSync(path.join(dir, 'resources'));
    const resource = path.join(dir, 'resources', 'style.md');
    fs.writeFileSync(resource, 'private-content');
    const config = path.join(rootDir, 'config.json');
    fs.writeFileSync(config, '{"persona":"original"}');
    const { manageResources, importedSkills } = require('../src/extensions/resourceLibrary');
    const { discover } = require('../src/extensions/host');
    const libraryHome = fs.mkdtempSync(path.join(rootDir, 'library-'));
    const libraryRoot = path.join(libraryHome, 'extensions');
    fs.mkdirSync(libraryRoot);
    let revision = manageResources(libraryRoot, [], { action: 'list' }).revision;
    const runAction = (action, extra = {}, packs = discover(rootDir)) => {
        const result = manageResources(libraryRoot, packs, { action, revision, ...extra });
        revision = result.revision;
        return result;
    };
    const key = packId + '/resource/style';
    const imported = runAction('import', { key });
    assert.doesNotMatch(JSON.stringify(imported), /private-content/);
    const id = imported.rows[0].id;
    assert.equal(imported.rows[0].enabled, false);
    assert.throws(() => runAction('enable', { id, revision: 'stale' }));
    runAction('enable', { id });
    assert.equal(runAction('template', { id }).text, 'private-content');
    runAction('edit', { id, text: 'owner edit' });
    assert.throws(() => runAction('template', { id }));
    assert.throws(() => runAction('update', { id }));
    assert.equal(runAction('fresh', { id }).rows.length, 2);
    assert.equal(runAction('view', { id }, []).text, 'owner edit');
    assert.equal(runAction('list', {}, []).rows[0].sourceVersion, null);
    assert.equal(runAction('remove', { id }, []).rows.length, 1);
    const skillFile = path.join(dir, 'resources', 'missing.md');
    fs.writeFileSync(skillFile, '---\nname: demo\ndescription: Demo\n---\nBody');
    const skill = runAction('import', { key: packId + '/resource/missing' }).rows[1];
    runAction('enable', { id: skill.id });
    assert.equal(importedSkills(libraryHome)[0].body.trim(), 'Body');
    runAction('disable', { id: skill.id });
    assert.deepEqual(importedSkills(libraryHome), []);
    fs.unlinkSync(skillFile);
    const preview = host.inventory().packs[0].resources;
    assert.equal(preview[0].reason, '');
    assert.match(preview[1].reason, /文件缺失/);
    assert.doesNotMatch(JSON.stringify(preview), /private-content|style.md/);
    assert.equal(host.status().length, 0);
    assert.equal((await host.startAll()).length, 1);
    assert.equal(registry.inventory('test').find(t => t.name === 'demo').providerId, packId);
    assert.equal((await registry.dispatch('test', 'demo', { value: 'ok' })).content, 'ok');
    host.stopPack(packId);
    assert.deepEqual(host.inventory().packs[0].resources, preview);
    assert.equal(fs.readFileSync(config, 'utf8'), '{"persona":"original"}');
    assert.equal(fs.readFileSync(resource, 'utf8'), 'private-content');
    assert.equal(registry.has('test', 'demo'), false);
    assert.equal((await host.startAll()).length, 1);
}
run().finally(async () => {
    const child = host.packs.get(packId)?.child;
    const closed = child && child.exitCode === null ? require("node:events").once(child, "close") : null;
    host.dispose();
    await closed;
    await fs.promises.rm(rootDir, { recursive: true, force: true, maxRetries: 5 });

}).catch(error => { console.error(error); process.exitCode = 1; });
