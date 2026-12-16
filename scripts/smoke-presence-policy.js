'use strict';
// 统一事件 / 隐私 / 勿扰决策烟测：与桌宠 presencePolicy.spec.ts 对齐。
const assert = require('node:assert/strict');
const { decideOutreach, isOwnerPrivate, OWNER_PRIVATE } = require('../src/services/presence/presencePolicy');
const proactive = require('../src/services/presence/proactive');
const { EnvironmentEvents } = require('../src/environment');

function run() {
    const { assessOwner, stillAppropriate } = require("../src/ownerState");
    const envState = new EnvironmentEvents();
    const planned = assessOwner([], {}, 5000000);
    envState.observeVoice("neutral", "我在开车", () => true, 5000000);
    assert.equal(stillAppropriate(planned, envState.ownerState([], {}, 5000001), false, false), false);
    assert.equal(envState.ownerState([], { current: "可以继续聊了" }, 5000002).blocked, false);
    const listening = assessOwner([], { current: "听我说就好", settings: { gentle: true, events: true, response: "advice" } });
    assert.match(listening.reply, /先听/);
    assert.equal(listening.allowImplicit, false);
    const voice = new EnvironmentEvents();
    const nowVoice = 5000000;
    let bound = true;
    const valid = () => bound;
    voice.observeVoice("sad", "天气不错", valid, nowVoice);
    assert.equal(voice.voiceTone(nowVoice), "");
    voice.observeVoice("neutral", "我很难过", valid, nowVoice);
    assert.equal(voice.voiceTone(nowVoice), "");
    voice.observeVoice("sad", "我很难过。", valid, nowVoice);
    assert.match(voice.voiceTone(nowVoice), /温和/);
    assert.equal(voice.ownerSignal([], nowVoice), "");
    voice.ownerSignal([{ role: "user", content: "我好多了", at: nowVoice + 1 }], nowVoice + 2);
    assert.equal(voice.voiceTone(nowVoice + 2), "");
    voice.observeVoice("angry", "我好生气", valid, nowVoice);
    assert.equal(voice.voiceTone(nowVoice + 900000), "");
    voice.observeVoice("sad", "我难过", valid, nowVoice);
    bound = false;
    assert.equal(voice.voiceTone(nowVoice), "");
    for (const conflict of [
        { role: "owner", isOwner: false }, { role: "user", trustedLocal: true },
        { isOwner: true, chatType: "channel" }, { isOwner: true, sessionId: "bot-group:123" },
    ]) {
        const audience = { isGroup: false, ...conflict };
        assert.equal(isOwnerPrivate(audience), false);
    }
    assert.equal(isOwnerPrivate(OWNER_PRIVATE), true);
    assert.equal(isOwnerPrivate({ role: 'owner', isGroup: false }), true);
    assert.equal(isOwnerPrivate({ isOwner: true, isGroup: true }), false);
    assert.equal(isOwnerPrivate({ isOwner: false, isGroup: false }), false);
    assert.equal(isOwnerPrivate({ isOwner: true }), false);
    assert.equal(isOwnerPrivate(undefined), false);
    assert.equal(decideOutreach({ audience: undefined }).allowed, false);
    assert.match(decideOutreach({ audience: { isOwner: true, isGroup: true }, enabled: true }).reason, /隐私/);

    const base = { audience: OWNER_PRIVATE, enabled: true };
    assert.equal(decideOutreach({ ...base, careBlocked: '刚刚聊过', deviceQuiet: true }).reason, '刚刚聊过');
    assert.equal(decideOutreach({ ...base, careBlocked: true }).reason, '当前不宜主动联系');
    assert.equal(decideOutreach({ ...base, ownerQuiet: true, moodQuiet: true }).reason, '主人明确希望安静');
    assert.equal(decideOutreach({ ...base, moodQuiet: true, deviceQuiet: true }).reason, '主人情绪状态需要保持安静');
    assert.match(decideOutreach({ ...base, deviceQuiet: true, focus: true }).reason, /设备/);
    assert.match(decideOutreach({ ...base, focus: true, inQuietHours: true }).reason, /专注模式/);
    assert.equal(decideOutreach({ ...base, inQuietHours: true, dailyMax: 1, usedToday: 1 }).reason, '安静时段');
    assert.match(decideOutreach({ ...base, dailyMax: 3, usedToday: 3 }).reason, /今天已经主动说过 3 次/);
    assert.equal(decideOutreach({ ...base, enabled: false }).reason, '主动联系关着');
    assert.equal(decideOutreach({ ...base, chance: 0 }).reason, '这一轮没掷中');
    assert.equal(decideOutreach({ ...base, chance: 0.5, rng: () => 0.9 }).allowed, false);
    assert.equal(decideOutreach({ ...base, chance: 0.5, rng: () => 0.1 }).allowed, true);
    assert.equal(decideOutreach(base).allowed, true);

    const cfg = { enabled: true, focus: false, dailyMax: 3 };
    const today = '2026-12-16';
    const now = Date.now();
    const anon = proactive.gate({ cfg, ledger: null, today, inQuietHours: false, focus: false, now, chance: 1 });
    assert.equal(anon.fire, false);
    assert.match(anon.reason, /隐私/);
    const group = proactive.gate({
        cfg, ledger: null, today, inQuietHours: false, focus: false, now, chance: 1,
        audience: { isOwner: true, isGroup: true },
    });
    assert.equal(group.fire, false);
    const device = proactive.gate({
        cfg, ledger: null, today, inQuietHours: false, focus: false, now, chance: 1,
        audience: OWNER_PRIVATE, deviceQuiet: true,
    });
    assert.equal(device.fire, false);
    assert.match(device.reason, /设备/);
    const ok = proactive.gate({ cfg, ledger: null, today, inQuietHours: false, focus: false, now, chance: 1, audience: OWNER_PRIVATE });
    assert.equal(ok.fire, true);

    // 环境提示：同一套隐私/勿扰闸门
    const events = new EnvironmentEvents();
    events.observeNetwork({ role: 'host', members: [{ online: true }] }, now - 200000);
    events.observeNetwork({ role: 'host', members: [{ online: false }] }, now - 70000);
    const turns = [{ role: 'user', content: '组网同步了吗' }];
    const owner = { audience: { isOwner: true, isGroup: false } };
    assert.equal(events.hint(turns, now), undefined);
    assert.equal(events.hint(turns, now, { audience: { isOwner: false, isGroup: false } }), undefined);
    assert.equal(events.hint(turns, now, { audience: { isOwner: true, isGroup: true } }), undefined);
    for (const flag of [{ ownerQuiet: true }, { moodQuiet: true }, { inQuietHours: true }, { focus: true }, { careBlocked: '刚刚聊过' }]) {
        assert.equal(events.hint(turns, now, { ...owner, ...flag }), undefined);
    }
    events.setDevice('focus', true);
    assert.equal(events.hint(turns, now, owner), undefined);
    events.setDevice('focus', false);
    assert.ok(events.hint(turns, now, owner)?.prompt.includes('离线'));
    console.log('presence policy smoke: passed');
}

run();
