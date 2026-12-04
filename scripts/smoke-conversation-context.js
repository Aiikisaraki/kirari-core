// Smoke tests for conversation references and owner-local privacy gate.
const assert = require("node:assert/strict");
const { buildConversationContext, loadOwnerLocalTurns, isAuthorizedOwnerLocal, extractVideoReferences, withConversationContext } = require("../src/services/conversationContext");

async function main() {
  const ctx = buildConversationContext({
    sessionId: "console-test", turnId: "turn-1", request: "把前一个视频发给我",
    recentTurns: [{ role: "assistant", content: "我看到一个视频" }],
    messages: [{ role: "system", content: "sys" }, { role: "user", content: "把视频发给我" }],
    scene: { kind: "local", isOwner: true },
    trigger: { kind: "user_message", source: "console", occurredAt: 123 },
  });
  assert.equal(ctx.request, "把前一个视频发给我");
  assert.equal(ctx.recentTurns[0].content, "我看到一个视频");
  const legacy = { uid: 1, sessionId: "console-test", openai: { marker: true } };
  const wrapped = withConversationContext(legacy, ctx);
  assert.equal(wrapped.uid, 1);
  assert.equal(wrapped.openai, legacy.openai);
  assert.equal(wrapped.conversationContext, ctx);

  const event = (content, isError = false) => ({ payload: { content: JSON.stringify(content), isError } });
  const refs = extractVideoReferences([
    event({ ok: true, videos: [{ bvid: "BVX", title: "Sample", url: "https://example.test/watch?v=BVX" }] }),
    event({ success: true, videos: [{ id: "x", title: "Sample", uri: "https://example.test/watch?v=BVX" }] }),
    event({ ok: false, videos: [{ url: "https://invalid.test" }] }),
    event({ ok: true, videos: [{ url: "https://bad.test" }] }, true),
  ], "随便问个问题");
  assert.deepEqual(refs, [{ id: "BVX", kind: "video", title: "Sample", content: "Sample", uri: "https://example.test/watch?v=BVX" }]);
  assert.deepEqual(extractVideoReferences([{ payload: { content: "not-json" } }]), []);

  let calls = 0;
  const load = async (id, limit) => { calls++; assert.equal(id, "local-session-1"); assert.equal(limit, 6); return [
    { role: "user", content: "发这个视频" }, { role: "system", content: "must filter" },
  ]; };
  const authorized = { sessionId: "local-session-1", localSessionId: "local-session-1", ownerLocalSession: true, scene: { chatType: "local", trustedLocal: true, isOwner: true } };
  assert.equal(isAuthorizedOwnerLocal(authorized), true);
  assert.equal(isAuthorizedOwnerLocal({ sessionId: "local-session-1", localSessionId: "local-session-1", scene: null }), false);
  assert.equal(isAuthorizedOwnerLocal({ ...authorized, scene: { isOwner: true } }), false);
  const safe = await loadOwnerLocalTurns({ sessionId: "local-session-1", localSessionId: "local-session-1", ownerLocalSession: true, scene: { kind: "local", chatType: "local", trustedLocal: true, isOwner: true } }, load);
  assert.deepEqual(safe, [{ role: "user", content: "发这个视频" }]);
  assert.equal(calls, 1);
  const guest = await loadOwnerLocalTurns({ sessionId: "bot-onebot-private:123", localSessionId: "local-session-1", scene: { kind: "private", isOwner: false } }, load);
  assert.deepEqual(guest, []);
  const wrongSession = await loadOwnerLocalTurns({ sessionId: "synthetic", localSessionId: "local-session-1", scene: { kind: "local", isOwner: true } }, load);
  assert.deepEqual(wrongSession, []);
  const omittedScene = await loadOwnerLocalTurns({ sessionId: "local-session-1", localSessionId: "local-session-1", ownerLocalSession: true }, load);
  assert.deepEqual(omittedScene, []);
  assert.equal(calls, 1, "omitted or denied scenes must not read private history");
  console.log("conversation context smoke: 14 checks passed");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
