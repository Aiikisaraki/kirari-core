// Host adapter for kirari-agent ConversationContext.
// Keep compatibility with installed v0.5.0 packages until the contract export ships.
const contract = (() => {
  try { return require('kirari-agent'); } catch { return {}; }
})();

function buildConversationContext(input) {
  const normalized = {
    version: 1,
    sessionId: String(input.sessionId || ''),
    ...(input.parentSessionId ? { parentSessionId: String(input.parentSessionId) } : {}),
    ...(input.turnId ? { turnId: String(input.turnId) } : {}),
    ...(input.actor ? { actor: input.actor } : {}),
    scene: input.scene,
    trigger: input.trigger,
    ...(typeof input.request === 'string' ? { request: input.request } : {}),
    recentTurns: Array.isArray(input.recentTurns) ? input.recentTurns.slice() : [],
    ...(Array.isArray(input.messages) ? { messages: input.messages.slice() } : {}),
    ...(Array.isArray(input.references) ? { references: input.references.slice() } : {}),
  };
  if (!normalized.sessionId) throw new Error('[conversation-context] sessionId must be non-empty');
  if (!normalized.scene || !normalized.scene.kind) throw new Error('[conversation-context] scene.kind is required');
  if (!normalized.trigger || !normalized.trigger.kind || !Number.isFinite(normalized.trigger.occurredAt)) {
    throw new Error('[conversation-context] trigger kind and occurredAt are required');
  }
  return typeof contract.createConversationContext === 'function'
    ? contract.createConversationContext(normalized)
    : normalized;
}

function isAuthorizedOwnerLocal(input) {
  const scene = input && input.scene;
  return !!scene && scene.chatType === 'local' && scene.trustedLocal === true && scene.isOwner === true &&
    !!String(input.sessionId || '') && String(input.sessionId) === String(input.localSessionId || '') && input.ownerLocalSession === true;
}

function extractVideoReferences(events, request = '') {
  const refs = [];
  const seen = new Set();
  for (const event of Array.isArray(events) ? events : []) {
    const payload = event && event.payload;
    if (!payload || payload.isError === true || typeof payload.content !== 'string') continue;
    let result;
    try { result = JSON.parse(payload.content); } catch { continue; }
    if (!result || typeof result !== 'object' || Array.isArray(result)) continue;
    // Accept only the generic successful structured-result shape; keep source-specific parsing out.
    if (!Array.isArray(result.videos)) continue;
    const explicitSuccess = result.success === true || result.ok === true;
    const validatedVideoList = !payload.isError && result.videos.length > 0 && result.videos.every((video) =>
      video && typeof video === 'object' && !Array.isArray(video) &&
      [video.uri, video.url, video.link].some((url) => typeof url === 'string' && /^https?:\/\//i.test(url)) &&
      (typeof video.id === 'string' || typeof video.bvid === 'string' || typeof video.title === 'string'),
    );
    if (!explicitSuccess && !validatedVideoList) continue;
    for (const video of result.videos) {
      if (!video || typeof video !== 'object') continue;
      const uri = [video.uri, video.url, video.link].find((v) => typeof v === 'string' && /^https?:\/\//i.test(v));
      if (!uri || seen.has(uri)) continue;
      seen.add(uri);
      const title = typeof video.title === 'string' && video.title.trim() ? video.title.trim() : '视频';
      refs.push({ id: String(video.id || video.bvid || uri), kind: 'video', title, content: typeof video.content === 'string' ? video.content : title, uri });
    }
  }
  return refs.slice(-8);
}

async function loadOwnerLocalTurns(input, loadRecentTurns) {
  const sessionId = String(input && input.sessionId || "").trim();
  const localSessionId = String(input && input.localSessionId || "").trim();
  const scene = input && input.scene || {};
  if (!sessionId || !localSessionId || sessionId !== localSessionId || scene.kind !== "local" || scene.chatType !== "local" || scene.trustedLocal !== true || scene.isOwner !== true || input.ownerLocalSession !== true) return [];
  if (typeof loadRecentTurns !== "function") return [];
  const limit = Math.min(6, Math.max(1, Number(input.limit) || 6));
  const turns = await loadRecentTurns(sessionId, limit);
  return (Array.isArray(turns) ? turns : [])
    .filter((m) => m && ["user", "assistant", "tool"].includes(m.role))
    .map((m) => ({ role: m.role, content: m.content, ...(Number.isFinite(m.timestamp) ? { at: m.timestamp } : {}) }));
}

function withConversationContext(legacy, conversationContext) {
  const next = { ...(legacy || {}), conversationContext };
  return typeof contract.withConversationContext === 'function'
    ? contract.withConversationContext(legacy || {}, conversationContext)
    : next;
}

module.exports = { buildConversationContext, loadOwnerLocalTurns, isAuthorizedOwnerLocal, extractVideoReferences, withConversationContext };
