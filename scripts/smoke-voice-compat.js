'use strict';
// 语音宿主兼容层烟测：音色库管理迁到 speech.tts 插件后，宿主路由只做代理与权限判断。
const assert = require('node:assert/strict');
const { setExtensionHost } = require('../src/extensions/host');
const voiceRoutes = require('../src/extensions/voiceRoutes');

async function run() {
    const calls = [];
    const libs = [{ id: 'aishell3', name: '测试音色库', installed: false, sources: [], license: '', description: '', sizeBytes: 1 }];
    const service = {
        async listLibs() { calls.push(['listLibs']); return libs; },
        async downloadLib(id) { calls.push(['downloadLib', id]); return { ok: true }; },
        async removeLib(id) { calls.push(['removeLib', id]); return { ok: true }; },
        async progress() { calls.push(['progress']); return '下载 50%'; },
        async cancelDownload(id) { calls.push(['cancelDownload', id]); return true; },
    };
    setExtensionHost({ getService: (id) => id === 'speech.tts' ? service : null });
    try {
        assert.deepEqual(await voiceRoutes.listVoiceLibs(), libs);
        assert.deepEqual(await voiceRoutes.downloadVoiceLib('aishell3'), { ok: true });
        assert.deepEqual(await voiceRoutes.removeVoiceLib('aishell3'), { ok: true });
        assert.equal(await voiceRoutes.progress(), '下载 50%');
        assert.equal(await voiceRoutes.cancelVoiceDownload('aishell3'), true);
        assert.deepEqual(calls, [
            ['listLibs'], ['downloadLib', 'aishell3'], ['removeLib', 'aishell3'], ['progress'], ['cancelDownload', 'aishell3'],
        ]);
    } finally {
        setExtensionHost(null);
    }
    // 没安装/没加载语音插件：列表降级为空，写入类动作明确报错
    assert.deepEqual(await voiceRoutes.listVoiceLibs(), []);
    assert.match((await voiceRoutes.downloadVoiceLib('x')).error, /未安装/);
    assert.match((await voiceRoutes.removeVoiceLib('x')).error, /未安装/);
    assert.equal(await voiceRoutes.cancelVoiceDownload('x'), false);
    assert.equal(await voiceRoutes.progress(), '');
    console.log('voice compat smoke: passed');
}

run().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
