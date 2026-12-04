// Shared-context single-step adapter for proactive messages.
// The AgentRunner still owns turn finalization and its round breaker; this
// intentionally supplies no tools because proactive output is a short message.
const { AgentRunner } = require("kirari-agent");

async function runProactiveTurn(input) {
  const { context, profile, model, complete } = input || {};
  if (!context || !context.scene || !context.trigger) throw new Error("[proactiveRunner] ConversationContext required");
  if (typeof complete !== "function") throw new Error("[proactiveRunner] complete callback required");
  const runner = new AgentRunner(profile);
  return runner.run(async (round) => {
    if (round > 0) throw new Error("[proactiveRunner] unexpected continuation without tools");
    // Context.messages may contain the in-flight request and model system prompts.
    // Keep only system messages here; the host-selected history is authoritative,
    // and the current request is appended exactly once at the end.
    const systemMessages = (Array.isArray(context.messages) ? context.messages : [])
      .filter((message) => message && message.role === "system");
    const request = String(context.request || "");
    const turns = Array.isArray(context.recentTurns) ? context.recentTurns.slice() : [];
    // Some context builders include the just-arrived user turn in recentTurns.
    // Remove its last exact match so it is not duplicated before the final request.
    for (let i = turns.length - 1; i >= 0; i--) {
      const turn = turns[i];
      if (turn && turn.role === "user" && turn.content === request) {
        turns.splice(i, 1);
        break;
      }
    }
    turns.sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
    const messages = [
      ...systemMessages,
      ...turns.map((turn) => ({ role: turn.role, content: turn.content })),
      { role: "user", content: request },
    ];
    const value = await complete({ round, messages, model, conversationContext: context });
    return { kind: "final", value };
  });
}

module.exports = { runProactiveTurn };
