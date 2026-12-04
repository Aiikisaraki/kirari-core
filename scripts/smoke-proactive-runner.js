// AgentRunner adapter smoke: single final path, request-first history order.
const assert = require("node:assert/strict");
const { runProactiveTurn } = require("../src/services/proactiveRunner");
const profile = { maxRounds: 3, webSearchCap: 0, correctionWebSearchCap: 0, maxTokens: 200, timeoutFloorMs: 1000, timeoutPerRoundMs: 0, timeoutCapMs: 1000 };

async function main() {
  let calls = 0;
  let observed;
  const context = {
    version: 1, sessionId: "presence:1", parentSessionId: "owner-local-session",
    scene: { kind: "local", isOwner: true },
    trigger: { kind: "proactive", source: "presence", occurredAt: 1 },
    request: "现在把刚才那条视频发给我",
    messages: [
      { role: "system", content: "system" },
      { role: "user", content: "旧消息不应从messages重复拼接" },
      { role: "user", content: "现在把刚才那条视频发给我" },
    ],
    recentTurns: [
      { role: "assistant", content: "我刚看了一条动画视频", at: 100 },
      { role: "user", content: "哪条？发我看看", at: 200 },
      { role: "assistant", content: "你要我把视频链接发给你", at: 300 },
      { role: "user", content: "那你发我吧", at: 400 },
    ],
  };
  const value = await runProactiveTurn({
    context, profile, model: "mock",
    complete: async (input) => { calls++; observed = input; return "这是视频链接"; },
  });
  assert.equal(value, "这是视频链接");
  assert.equal(calls, 1, "single final response must close on first AgentRunner round");
  assert.deepEqual(observed.messages.map((m) => m.content), [
    "system",
    "我刚看了一条动画视频",
    "哪条？发我看看",
    "你要我把视频链接发给你",
    "那你发我吧",
    "现在把刚才那条视频发给我",
  ]);
  assert.equal(observed.messages.filter((m) => m.role === "user" && m.content === context.request).length, 1, "current request appears exactly once");
  assert.deepEqual(observed.messages.map((m) => m.role), ["system", "assistant", "user", "assistant", "user", "user"]);
  assert.equal(observed.conversationContext, context);
  assert.equal(observed.round, 0);
  console.log("proactive AgentRunner smoke: 6 checks passed");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
