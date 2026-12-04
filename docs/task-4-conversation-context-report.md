# Task-4：核心对话上下文接入报告

## 已完成
- 新增 `src/services/conversationContext.js` 宿主适配器：优先调用已安装 kirari-agent 的 `createConversationContext` / `withConversationContext`；旧 v0.5.0 tarball 尚未导出时使用结构相同的本地 fallback，不解构缺失 API。
- 普通 `conversationService` 从既有最近历史、当前 request、turn/session、scene/actor、触发来源构建唯一 `conversationContext`；能力 dispatch 原样保留所有 legacy ctx 字段，并附加 `conversationContext`。未将它塞进 OpenAI request 的 `messages` 字段。
- 主动 runner 通过 `localSession.currentSessionIdSync()` 获取本机 session，并由 `ownerIdentity.isOwnerLocalSession()` 明确验证；仅通过校验时读取最近 6 条历史。Guest/群/未知/非本机 session 无历史读取。将真实 owner session 作为 `parentSessionId`；背景 turn 使用独立 `presence:<uid>` 上下文标识，未伪造 owner 身份。最近历史在模型消息中位于当前 proactive prompt 之前，当前 prompt 保持最后一条 user 消息。
- 不含B站业务逻辑。

## 验证
- `node scripts/smoke-conversation-context.js`：11 checks passed。
- `node --check src/services/conversationContext.js`、`conversationService.js`、`app.js`：通过。
- context adapter require smoke：导出三个 adapter API，构建版本 1 成功。
- `git diff --check`：通过。

## 主动 AgentRunner 补齐
- 新增 `src/services/proactiveRunner.js`，通过共享 `AgentRunner` 驱动无工具的单轮 final 请求，最终回复按 AgentRunner 的 final 语义闭合；意外 continuation 明确失败，不做静默空转。模型 IO 仍由宿主注入 callback。
- 主动prompt和安全过滤后的历史都从同一个 `ConversationContext` 进入messages，遵守 request-first：system → chronological recent history → 当前request（当前请求始终是最后的user turn）；原始 owner session 仍仅作为 parentSessionId。
- 新增 `scripts/smoke-proactive-runner.js`，mock模型断言AgentRunner单次final、model callback次数、context透传和request-first顺序。

## 已知后续
共享 kirari-agent 新context factory导出尚未发布，adapter fallback应在依赖发布后删除。
