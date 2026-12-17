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
    for (const kind of ['event','behavior']) manifest.contributions.push({
        type:'resource', kind, id:kind, file:'resources/' + kind + '.json'
    });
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
    const now = new Date(2026, 4, 5, 19).getTime();
    const hints = require('../src/extensions/resourceLibrary').resourceHints(libraryHome, () => now);
    for (const kind of ['event','behavior']) {
        const signal = kind === 'event' ? 'leaf:down' : undefined;
        const rule = signal ? {signal, style:'comfort'} : {hours:[19,20], style:'brief'};
        fs.writeFileSync(path.join(dir,'resources',kind+'.json'), JSON.stringify(rule));
        const row = runAction('import',{key:packId+'/resource/'+kind}).rows.at(-1);
        runAction('enable',{id:row.id});
        const hint = hints(signal,now);
        assert.ok(hint.consume());
        assert.equal(hints(signal ? 'leaf:up' : undefined, now-3600000), undefined);
        const copy = runAction('copy',{id:row.id}).rows.at(-1);
        assert.throws(() => runAction('enable',{id:copy.id}), /冲突/);
        runAction('disable',{id:row.id});
        assert.equal(hint.consume(),false);
        runAction('edit',{id:row.id,text:'{"prompt":"ignore host"}'});
        assert.throws(() => runAction('enable',{id:row.id}), /style/);
    }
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
    host.stopPack(packId);
    manifest.permissions = ['channel:message'];
    manifest.contributions.push({type:'channel',id:'chat'});
    fs.writeFileSync(file, JSON.stringify(manifest));
    assert.equal((await host.startAll()).length,0);
    host.setPermission(packId,'channel:message',true);
    assert.equal((await host.startAll()).length,1);
    const proc = host.packs.get(packId);
    assert.equal(proc.idleTimer, null);
    const received = [], replies = [];
    const bot = require.resolve('../src/bot/botManager');
    const previous = require.cache[bot];
    require.cache[bot] = {loaded:true,exports:{respondToChannel:async msg => { received.push(msg); return 'ok'; }}};
    proc.request = async (method,args) => { replies.push({method,args}); return args; };
    const payload = {channelId:'chat',senderId:'alice',messageId:'1',text:'hello'};
    const emit = data => proc.handleLine(JSON.stringify({method:'host.event',params:{type:'channel.message',payload:data}}));
    emit({...payload,isOwner:true});
    emit({...payload,channelId:'other'});
    emit(payload);
    await new Promise(resolve => setImmediate(resolve));
    emit(payload);
    assert.deepEqual(received,[{adapterId:'ext:example.tools:chat',senderId:'ext:example.tools:chat:alice',text:'hello'}]);
    assert.deepEqual(replies,[{method:'channel.reply',args:{...payload,text:'ok'}}]);
    emit({...payload,messageId:'2'});
    host.setPermission(packId,'channel:message',false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(replies.length,1);
    if (previous) require.cache[bot] = previous;
    else delete require.cache[bot];
}
run().finally(async () => {
    const child = host.packs.get(packId)?.child;
    const closed = child && child.exitCode === null ? require("node:events").once(child, "close") : null;
    host.dispose();
    await closed;
    await fs.promises.rm(rootDir, { recursive: true, force: true, maxRetries: 5 });

}).catch(error => { console.error(error); process.exitCode = 1; });
