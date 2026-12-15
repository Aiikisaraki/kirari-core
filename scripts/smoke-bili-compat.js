'use strict';
// B 站宿主兼容层烟测：权限/总开关/宿主设置留在宿主，业务动作由插件 execute 处理，
// 记忆只按插件返回的通用 remember 计划写入。
const assert = require('node:assert/strict');
const biliSettings = require('../src/services/biliSettings');
const activityStore = require('../src/services/activityStore');
const dbStorage = require('../src/db/dbStorage');
const { setExtensionHost } = require('../src/extensions/host');
const builtin = require('../src/capabilities/builtin/bili_explore');

async function run() {
    const requests = [];
    let sharePromptCalled = null;
    const service = {
        async execute(request) {
            requests.push(request);
            if (request.action === 'discover') {
                return {
                    ok: true, audience: 'owner', personalized: false, videos: [{ bvid: 'BV1test', title: '测试视频' }],
                    remember: [{
                        content: '[B站见闻·她自己的经历] 看到一个测试（BV1test）', scope: 'self', source: 'observed',
                        kind: 'event', visibility: 'private', importance: 4, meta: { text: '看到一个测试', bvid: 'BV1test' },
                    }],
                    shareTitles: ['测试视频'], activity: '刷B站', inner: 'kept',
                };
            }
            if (request.action === 'like') return { ok: true, kind: 'like', target: 'BV1test' };
            if (request.action === 'explore') return { ok: true, keyword: '测试', videos: [], remember: [] };
            return { ok: false, error: 'unexpected action' };
        },
        async buildSharePrompt(input) {
            sharePromptCalled = input;
            return { prompt: '这是插件生成的分享提示词' };
        },
    };
    const fakeHost = {
        has: (id) => id === 'bili.explore',
        get: (id) => id === 'bili.explore' ? { packId: 'com.akisaki.bili.explore' } : null,
        getService: (id) => id === 'bili.explore' ? service : null,
    };
    setExtensionHost(fakeHost);
    const owner = { sessionId: 'local-owner', uid: 1, role: 'owner', isOwner: true, counterpartId: 'owner-1', isGroup: false };

    // 默认总开关关闭：除开关本身外拒绝
    const disabled = await builtin.dispatch({ action: 'discover' }, owner);
    assert.equal(disabled.disabled, true);
    assert.match(disabled.error, /总开关/);
    const viewDefault = await builtin.dispatch({ action: 'settings' }, owner);
    assert.equal(viewDefault.enabled, false);
    assert.equal(requests.length, 0);
    assert.equal(builtin.serviceProvider(), 'com.akisaki.bili.explore');

    biliSettings.write({ enabled: true, autoBrowse: true, comment: true, like: true, coin: false, favorite: false, dynamic: false, dm: false });
    // 隐私：只有主人私聊
    assert.match((await builtin.dispatch({ action: 'discover' }, { ...owner, role: 'user' })).error, /只有主人/);
    assert.match((await builtin.dispatch({ action: 'discover' }, { ...owner, isGroup: true })).error, /只有主人/);
    assert.equal(requests.length, 0);

    // 宿主设置：二次确认 + 写入设置
    const pending = await builtin.dispatch({ action: 'setInteraction', channel: 'like', enabled: false }, owner);
    assert.equal(pending.needConfirm, true);
    assert.equal(biliSettings.read().like, true);
    const changed = await builtin.dispatch({ action: 'setInteraction', channel: 'like', enabled: false, confirm: true }, owner);
    assert.equal(changed.ok, true);
    assert.equal(changed.settings.like, false);

    // 宿主活动查询/停止
    activityStore.start('刷B站', 1);
    assert.equal((await builtin.dispatch({ action: 'activity' }, owner)).activity.name, '刷B站');
    assert.equal((await builtin.dispatch({ action: 'activity', stop: true }, owner)).activity, null);
    assert.equal(activityStore.get(1), null);

    // discover：业务交给插件，宿主写记忆并接回 written / shareTitles
    const discovered = await builtin.dispatch({ action: 'discover', count: 2 }, owner);
    assert.equal(discovered.ok, true);
    assert.equal(discovered.written.length, 1);
    assert.equal(discovered.written[0].bvid, 'BV1test');
    assert.equal(discovered.shareTitles[0], '测试视频');
    assert.equal(discovered.remember, undefined);
    assert.equal(discovered.inner, 'kept');
    assert.equal(requests.at(-1).action, 'discover');
    assert.equal(requests.at(-1).settings.autoBrowse, true);
    assert.equal(requests.at(-1).input.count, 2);
    assert.ok(Array.isArray(requests.at(-1).knownPersons));
    const rows = dbStorage.getDb().prepare('SELECT content FROM memories').all();
    assert.ok(rows.some((row) => String(row.content).includes('[B站见闻·她自己的经历] 看到一个测试（BV1test）')));

    // 写互动由插件按宿主传入的 settings 检查
    await builtin.dispatch({ action: 'setInteraction', channel: 'like', enabled: true, confirm: true }, owner);
    const liked = await builtin.dispatch({ action: 'like', bvid: 'BV1test' }, owner);
    assert.equal(liked.ok, true);
    assert.equal(requests.at(-1).action, 'like');
    assert.equal(requests.at(-1).settings.like, true);

    // explore 的 remember 为空时 written 为空数组
    const explored = await builtin.dispatch({ action: 'explore', keyword: '测试' }, owner);
    assert.deepEqual(explored.written, []);
    assert.equal(explored.keyword, '测试');
    assert.equal(sharePromptCalled, null);
    console.log('bili compat smoke: passed');
}

run().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
