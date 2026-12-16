const assert = require("node:assert/strict");
const { SendTracker, deliveryCapabilities } = require("../src/bot/delivery");
const { OneBotAdapter } = require("../src/bot/onebotAdapter");
const { QQOfficialAdapter } = require("../src/bot/qqofficialAdapter");

async function run() {
    const bot = new OneBotAdapter({ id: "demo", config: {} });
    const notices = [];
    bot.onNotice = evt => notices.push(evt);
    for (const sub_type of ["add", "invite", "unknown"]) {
        await bot.handleFrame(JSON.stringify({ post_type: "request", request_type: "group",
            sub_type, group_id: 10, user_id: 20, flag: "secret", comment: "secret" }));
    }
    assert.deepEqual(notices.map(n => n.eventType), ["request:group:add", "request:group:invite"]);
    assert.ok(!JSON.stringify(notices).includes("secret"));
    assert.equal(bot.delivery.canRefresh, false);
    assert.equal(bot.delivery.directory, true);
    const frames = [];
    bot.ws = { readyState: 1, send: line => frames.push(JSON.parse(line)), close() {} };
    const send = () => bot.sendMessage({ senderId: "123" }, { text: "hello" });
    const ack = (i, id, retcode = 0) => bot.handleFrame(JSON.stringify({
        echo: frames[i].echo, status: "ok", retcode, data: { message_id: id },
    }));
    const first = send(), second = send();
    assert.notEqual(frames[0].echo, frames[1].echo);
    await ack(1, 22);
    await ack(0, 11);
    assert.equal((await first).messageId, "11");
    assert.equal((await second).messageId, "22");
    const denied = assert.rejects(send(), /retcode=5/);
    await ack(2, 33, 5);
    await denied;
    const missing = assert.rejects(send(), /消息 ID/);
    await ack(3);
    await missing;
    const { ReplyPlan, synthesizeReply } = require("../src/bot/replyPlan");
    const { ReplyMedia } = require("../src/bot/media");
    const library = new ReplyMedia(require("../src/dataDir").dataDir, "demo");
    const cfg = { id: "demo", type: "onebot", ownerAccount: "123", config: { wsUrl: "ws://test" } };
    const [item] = library.manage(cfg, { action: "add", name: "hello.png", data: "iVBORw0KGgo=" });
    const media = library.scope(() => cfg, { isGroup: false, conversationKey: "private:123", senderId: "123" });
    const picked = new ReplyPlan({ protocol: "onebot", group: false, voice: false, quote: false, media });
    assert.match(picked.run({ action: "inspect" }), /hello.png/);
    assert.match(picked.run({ action: "select", resourceId: item.id }), /尚未发送/);
    assert.match(picked.attachment().images[0], /^data:image/);
    library.manage(cfg, { action: "remove", id: item.id });
    assert.equal(picked.attachment(), undefined);
    const caps = require("../src/capabilities/registry");
    const temp = library.scope(() => cfg, { isGroup: false, conversationKey: "private:123", senderId: "123" });
    const turn = new ReplyPlan({ protocol: "onebot", group: false, voice: false, quote: false, media: temp });
    const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
    caps.registerGlobal([{ name: "demo_picture", provider: { source: "extension", providerId: "demo" },
        execute: async () => ({ replyMedia: { name: "picture.png", dataUrl } }) }]);
    const invoke = ctx => caps.dispatch("demo", "demo_picture", {}, ctx, turn);
    for (const ctx of [{}, { isOwner: true, isGroup: true }, { isOwner: true, origin: "net-remote" }]) {
        assert.doesNotMatch((await invoke(ctx)).content, /base64/);
        assert.equal(temp.items.length, 0);
    }
    const result = await invoke({ isOwner: true, isGroup: false });
    assert.doesNotMatch(result.content, /base64/);
    const { id } = JSON.parse(result.content).replyMedia;
    assert.match(turn.run({ action: "select", resourceId: id }), /尚未发送/);
    assert.deepEqual(turn.attachment(), { images: [dataUrl] });
    assert.equal(temp.resolve(id), undefined);
    caps.unregisterExtension("demo");
    const plan = new ReplyPlan({ protocol: "onebot", group: false, quote: true, voice: true });
    assert.match(plan.run({ action: "select", quote: true, format: "voice" }), /尚未发送/);
    const audio = await synthesizeReply({ synthesize: async () => ({
        dataUrl: "data:audio/wav;base64,YQ==", durationMs: 1000 }) }, "hello");
    const voice = bot.sendMessage({ senderId: "123", replyId: "77" }, { text: "hello", quote: plan.quote, audio });
    assert.deepEqual(frames[4].params.message.map(s => s.type), ["reply", "text", "record"]);
    await ack(4, 44);
    await voice;
    const closed = assert.rejects(send(), /断开/);
    bot.disconnect();
    await closed;
    const tracker = new SendTracker();
    await assert.rejects(tracker.send({}, () => {}, 5), /超时/);
    await assert.rejects(tracker.send({}, () => { throw Error(); }), /写入/);

    assert.equal(deliveryCapabilities("qqofficial").proactive, true);
    const qq = new QQOfficialAdapter({ id: "qq", config: {} });
    const received = qq.mapIncoming("C2C_MESSAGE_CREATE", { id: "upload", user_openid: "owner", attachments: [
        { filename: "message.txt", content_type: "text/plain", url: "data:text/plain;base64,aGVsbG8=" },
        { content_type: "audio/silk", url: "https://example.org/private" },
    ] });
    assert.deepEqual(received.images, []);
    assert.match(received.text, /语音/);
    const inbox = require("../src/bot/incomingMedia").inbox(received.parts, () => true);
    const reading = new ReplyPlan({ protocol: "qqofficial", group: false, quote: false, voice: false, inbox });
    const inputs = JSON.parse(reading.run({ action: "inspect" })).incoming;
    assert.match(inputs[1].unavailable, /speech.stt/);
    assert.equal(JSON.parse(await reading.execute({ action: "read", inputId: inputs[0].id })).text, "hello");
    reading.attachment();
    assert.match(await inbox.read(inputs[0].id), /^error/);
    qq.ws = { readyState: 1 };
    assert.equal(qq.connected, false);
    qq.handleFrame(JSON.stringify({ op: 0, t: "READY", d: {} }));
    assert.equal(qq.connected, true);
    assert.equal(qq.delivery.canRefresh, false);
    assert.equal(qq.delivery.canPush, true);
    qq.onNotice = evt => notices.push(evt);
    for (const t of ["GROUP_ADD_ROBOT", "GROUP_DEL_ROBOT", "FRIEND_ADD", "FRIEND_DEL"]) {
        const raw = JSON.stringify({ op: 0, t, id: t, d: { group_openid: "g", op_member_openid: "m", openid: "u" } });
        qq.handleFrame(raw);
        qq.handleFrame(raw);
    }
    assert.deepEqual(notices.slice(2).map(e => e.eventType), ["robot:join", "robot:leave", "friend_add", "friend_remove"]);
    const social = require("../src/services/social");
    const { environment } = require("../src/environment");
    assert.equal((await social.syncAdapter(qq)).reason, "unsupported");
    assert.ok(await social.recordEvent(notices[2]));
    const block = await social.buildEnvironmentBlock({ adapterId: "qq" });
    assert.match(block, /将机器人加入群/);
    assert.doesNotMatch(block, /OneBot|你在 0 个群/);
    const turns = [{ role: "user", content: "群里发生什么了" }];
    const later = Date.now() + 61000;
    assert.equal(environment.hint(turns, later, { audience: { isOwner: true, isGroup: true } }), undefined);
    const hint = environment.hint(turns, later, { audience: { isOwner: true, isGroup: false } });
    assert.match(hint.prompt, /近期有群动态/);
    assert.ok(hint.consume());
    qq.ensureToken = async () => "fake";
    const original = global.fetch;
    try {
        for (const [event, path] of [
            ["GROUP_AT_MESSAGE_CREATE", "v2/groups/g"],
            ["C2C_MESSAGE_CREATE", "v2/users/u"],
            ["AT_MESSAGE_CREATE", "channels/c"],
            ["DIRECT_MESSAGE_CREATE", "dms/d"],
        ]) {
            const data = { id: event, author: { id: "a", user_openid: "u", member_openid: "m" },
                group_openid: "g", channel_id: "c", guild_id: "d", content: "hello" };
            const msg = qq.mapIncoming(event, data);
            assert.ok(msg);
            assert.equal(qq.mapIncoming(event, data), null);
            global.fetch = async (url, opts) => {
                assert.equal(url, "https://api.bot.qq.com/" + path + "/messages");
                assert.equal(JSON.parse(opts.body).msg_id, event);
                return Response.json({ id: "ack" });
            };
            assert.equal((await qq.sendMessage(msg, { text: "ok" })).messageId, "ack");
        }
        for (const [isGroup, path] of [[true, "groups/g"], [false, "users/u"]]) {
            global.fetch = async (url, opts) => {
                assert.equal(url, "https://api.bot.qq.com/v2/" + path + "/messages");
                assert.deepEqual(JSON.parse(opts.body), { content: "hello", msg_type: 0 });
                return Response.json({ id: "sent" });
            };
            const receipt = await qq.sendMessage({ isGroup, senderId: "u", replyGroupId: "g" },
                { proactive: true, text: "hello" });
            assert.equal(receipt.messageId, "sent");
        }
        const careBot = new QQOfficialAdapter({ id: "care", config: { appId: "care", wakeup: true } });
        careBot.ws = { readyState: 1 };
        careBot.connected = true;
        careBot.ensureToken = async () => "fake";
        careBot.setOwner("owner");
        const care = () => careBot.sendMessage({ senderId: "owner" }, { text: "hello", proactive: true, care: true });
        await assert.rejects(care(), /召回窗口/);
        careBot.handleFrame(JSON.stringify({ op: 0, t: "C2C_MESSAGE_CREATE", d: {
            id: "care-in", author: { user_openid: "owner" }, content: "hello" } }));
        let calls = 0;
        global.fetch = async (_, opts) => {
            calls++;
            assert.deepEqual(JSON.parse(opts.body), { content: "hello", msg_type: 0, is_wakeup: true });
            return Response.json({ id: "wake" });
        };
        assert.equal((await care()).messageId, "wake");
        await assert.rejects(care(), /召回窗口/);
        assert.equal(calls, 1);
        const turns = [];
        careBot.onMessage = msg => turns.push(msg);
        for (const [id, sender] of [["a", "owner"], ["b", "owner"], ["c", "guest"]]) {
            careBot.handleFrame(JSON.stringify({ op: 0, t: "C2C_MESSAGE_CREATE", d: {
                id, author: { user_openid: sender }, content: id === "a" ? "secret" : "what?",
                message_scene: { ext: [{ msg_idx: id, ref_msg_idx: id === "a" ? undefined : "a" }] } } }));
        }
        assert.match(turns[1].qqContext, /secret/);
        assert.equal(turns[1].text, "what?");
        assert.doesNotMatch(turns[2].qqContext, /secret/);
        const lifecycleCalls = [];
        global.fetch = async (url, opts) => {
            lifecycleCalls.push([url, opts.method]);
            return opts.method === "DELETE" ? new Response(null, { status: 200 }) : Response.json({ id: "ack" });
        };
        const list = await careBot.history.command("/消息记录", "care", "owner", undefined,
            async () => "fake", () => true, () => {});
        const code = list.split(" ")[0];
        assert.match(code, /^[a-f0-9]{10}$/);
        await careBot.handleFrame(JSON.stringify({ op: 0, t: "C2C_MESSAGE_CREATE", d: {
            id: "withdraw", author: { user_openid: "owner" }, content: "/撤回 " + code } }));
        assert.deepEqual(lifecycleCalls[0], ["https://api.bot.qq.com/v2/users/owner/messages/wake", "DELETE"]);
        assert.equal(lifecycleCalls.length, 2);
        const sent = [];
        global.fetch = async (url, opts) => {
            sent.push(JSON.parse(opts.body));
            return Response.json(url.endsWith("/files") ? { file_info: "media" } : { id: "ok" });
        };
        const incoming = qq.mapIncoming("C2C_MESSAGE_CREATE", { id: "original", author: { user_openid: "u" },
            content: "hello", message_scene: { ext: [{ msg_idx: "REFIDX_test" }] } });
        await qq.sendMessage(incoming, { text: "ok", images: ["data:image/png;base64,YQ=="] });
        assert.equal(sent[0].srv_send_msg, false);
        assert.equal(sent[1].message_reference.message_id, "REFIDX_test");
        assert.deepEqual(sent[2], { msg_type: 7, media: { file_info: "media" }, msg_id: "original", msg_seq: 2 });
        await qq.sendMessage(incoming, { text: "more" });
        assert.equal(sent[3].msg_seq, 3);
        const expiredMsg = qq.mapIncoming("C2C_MESSAGE_CREATE", { id: "old", author: { user_openid: "u" },
            timestamp: new Date(Date.now() - 3700000).toISOString(), content: "old" });
        await assert.rejects(qq.sendMessage(expiredMsg, { text: "late" }), /60 分钟/);
        assert.equal(sent.length, 4);
        const reply = () => qq.sendMessage({ scene: "c2c", senderId: "u", msgId: "in" }, { text: "reply" });
        global.fetch = async () => Response.json({ code: 42, id: "ignored" });
        await assert.rejects(reply(), /code=42/);
        global.fetch = async () => Response.json({});
        await assert.rejects(reply(), /消息 ID/);
        let expired = false;
        qq.handleAuthFailure = () => { expired = true; };
        global.fetch = async () => new Response("", { status: 401 });
        await assert.rejects(reply(), /失效/);
        assert.ok(expired);
        await assert.rejects(qq.sendMessage({}, { text: "blocked" }), /被动回复/);
    } finally {
        global.fetch = original;
    }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
