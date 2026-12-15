# Kirari Core 接口合约

> 当前实现版本：`1.1.0`
> 通信方式：WebSocket 为主，REST 为辅
> 数据格式：JSON

这份文档描述当前源码实际提供的接口。桌面端本地模式的端口由客户端动态注入，示例中的 `9089` 仅代表后端直接运行时的默认端口。

## 接口总览

| 类型 | 路径 | 方法 | 说明 |
| --- | --- | --- | --- |
| WebSocket | `/ws` | 连接 | 实时对话、图片、工具和知识库桥接 |
| REST | `/health` | GET | 健康检查 |
| REST | `/config` | GET | 客户端能力和默认配置 |
| REST | `/api/profile` | GET / PUT | 读取或更新模型配置档案 |
| REST | `/`（首页；`/console/` 也可用） | GET | Web 控制台页面，口令在页面里输入 |
| REST | `/api/*`、`/api/net/*` | 多种 | 控制台接口（需 `X-Admin-Token`，见[控制台接口](#web-控制台接口)） |
| REST | `/api/trajectory` | GET | 会话事件轨迹（只读、需 `X-Admin-Token`，见[事件流与投影](#事件流与投影)） |
| REST | `/v1/chat` | POST | 机器人接入主入口（`Authorization: Bearer <BOT_TOKEN>`） |
| REST | `/api-client/register` | POST | legacy 客户端注册 |
| REST | `/api-token/*` | 多种 | legacy Token 管理接口 |

> 注册登录（`/api/auth/register|login|me`）已整体下线并从代码中删除：
> 管理配置走 Web 控制台（单一管理口令 `ADMIN_PASSWORD`），机器人接入走 `POST /v1/chat` +
> `BOT_TOKEN`，桌面本地模式走内置账户令牌。

## 地址与认证

直接运行后端时：

```text
HTTP:      http://<host>:<port>
WebSocket: ws://<host>:<port>/ws?token=<token>
```

默认端口是 `9089`，默认监听地址是 `0.0.0.0`。如果没有显式设置 `PORT` 且默认端口被占用，服务会尝试候选端口。桌面整合版会把 `HOST=127.0.0.1` 和动态端口注入后端，实际地址以启动日志或客户端状态为准。

WebSocket 在握手阶段校验令牌：

- 本地内置账户：使用 `X-Builtin-Token` 对应的令牌值作为 URL 中的 `token`。

示例：

```text
ws://127.0.0.1:9089/ws?token=<builtin-token>
```

令牌无效或缺失时，WebSocket 升级会被拒绝。连接身份由令牌决定，消息中的 `userid` 不会改变当前身份。

## WebSocket 消息

### 普通消息

客户端发送：

```json
{
    "type": "user_message",
    "session_id": "desktop-main",
    "content": "你好，绮莉",
    "images": [],
    "locationScope": null,
    "kbContext": []
}
```

字段说明：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `type` | string | 否 | 客户端通常填写 `user_message`；当前服务主要按内容字段处理 |
| `session_id` | string | 否 | 会话标识；缺省时由服务端生成 |
| `content` | string | 与图片二选一 | 文本内容，不能为空 |
| `images` | string[] | 与文字二选一 | 图片数据或数据 URL；服务端会解码和尺寸检查 |
| `locationScope` | string / null | 否 | 机器人适配器使用的隔离范围 |
| `kbContext` | object[] | 否 | 客户端私人知识库检索结果 |

文本和图片都为空时返回 `INVALID_MESSAGE`。客户端传入的 `userid` 仅为历史字段，不应作为认证或会话身份依据。

### 服务端回复

```json
{
    "type": "pet_response",
    "speech": "主人好呀，今天也一起加油。",
    "action": "idle",
    "mood": "curious",
    "emotion": "happy",
    "source": "model",
    "model": "模型名称",
    "timestamp": 1700000000000
}
```

- `speech`：回复文本。
- `action`、`mood`：桌宠动作和基础情绪。
- `emotion`：可选的情绪动画提示。
- `source`：`model` 或 `fallback`。
- `model`：模型路径可能返回，降级路径通常没有。
- `timestamp`：服务端生成的时间戳。

### 错误回复

```json
{
    "type": "error",
    "code": "MODEL_NOT_CONFIGURED",
    "message": "大模型尚未配置",
    "timestamp": 1700000000000
}
```

当前主要错误码：

| 错误码 | 说明 |
| --- | --- |
| `INVALID_MESSAGE` | 文本和图片均为空 |
| `MODEL_NOT_CONFIGURED` | 当前账户没有完整的模型服务配置 |
| `MODEL_IMAGE_TOO_LARGE` | 图片无法通过服务端尺寸或解码检查 |
| `PROCESS_ERROR` | 未预期的处理错误 |

### 桌面端桥接消息

这些消息由桌面端在已认证连接中使用：

| 类型 | 方向 | 作用 |
| --- | --- | --- |
| `register_tools` | 客户端 → 服务端 | 注册桌面端托管工具 |
| `tool_result` | 客户端 → 服务端 | 回传工具执行结果 |
| `register_skills` | 客户端 → 服务端 | 注册技能说明 |
| `register_persona` | 客户端 → 服务端 | 注册用户自定义人格 |
| `kb_response` | 客户端 → 服务端 | 回传私人知识库检索结果 |

服务端可能向客户端发送工具调用或知识库请求，客户端应按 `requestId` 回传对应结果。具体工具字段由注册内容决定。

## REST 接口

### `GET /health`

无需账户认证。

```json
{
    "status": "ok",
    "message": "虚拟桌宠服务运行正常",
    "version": "0.8.1",
    "uptime": 123
}
```

### `GET /config`

无需账户认证。

```json
{
    "default_action": "idle",
    "max_message_length": 200,
    "supports_tts": false,
    "mode": "fallback",
    "version": "0.8.1"
}
```

### `GET /api/profile`

使用以下任一种凭证：

- `X-Builtin-Token: <builtin-token>`

返回当前账户的模型配置档案。密钥只返回掩码和是否已配置状态，不返回完整密钥。

### `PUT /api/profile`

请求示例：

```json
{
    "model": "模型名称",
    "endpoint": "https://example.com/v1",
    "key": "新的模型服务密钥"
}
```

模型名和地址可更新；`key` 为空时保留原值。提交真实密钥时请使用 HTTPS，并避免写入日志。
字段约定与桌面端 config.json 完全一致（endpoint / key / searchKey / searchEndpoint / searchProvider）。

## Web 控制台接口

页面入口是服务根路径 `/`（`/console/` 同样可用，两个入口指向同一份 `web/dist` 产物）。
页面本身不带鉴权 —— 打开后在页面里输入管理口令，之后所有接口都带
`X-Admin-Token: <ADMIN_PASSWORD>`。没配 `ADMIN_PASSWORD` 时控制台整体禁用，
接口返回 `503 ADMIN_PASSWORD_NOT_CONFIGURED`。

| 路径 | 方法 | 说明 |
| --- | --- | --- |
| `/api/status` | GET | 版本、运行时长、`brainReady`（当前生效模型三件套是否齐全）、组网快照 |
| `/api/settings` | GET / PUT | 模型与搜索配置（PUT 会按组网白名单传播） |
| `/api/models` `/api/models/:id` `/api/models/active` | 多种 | 多套模型的增删改与「设为当前」 |
| `/api/persona` | GET / PUT | 自定义基础人格（`config.json` 的 `basePersona`，与桌宠版同一字段） |
| `/api/theme` | GET / PUT | 外观主题（`pet-client.config.json` 的 `theme`，与桌宠版同一字段） |
| `/api/pet-name` | GET / PUT | 助手备注名（`petName`，与桌宠版同一字段） |
| `/api/avatar/user` | GET / POST / DELETE | 我的头像。文件存数据目录 `user-avatar/`，配置里只存 `useravatar://avatar<ext>` 引用（与桌宠版同格式） |
| `/api/skills` `/api/skills/:id` | 多种 | 技能（`skills.json`） |
| `/api/mcp` `/api/mcp/:id` `/api/mcp/probe` | 多种 | MCP 外部工具服务 + 连通性探测 |
| `/api/kb` `/api/kb/:id` `/api/kb/probe` | 多种 | 私人知识库条目与远程源（`knowledge.json`） |
| `/api/bot` `/api/bot/:id` | 多种 | 机器人适配器（`pet-client.config.json` 的 `adapters[]`，与桌宠版同一份） |
| `/api/session` | GET | 本机会话 id（`local-session.json`，与桌宠版同一段对话） |
| `/api/history` | GET / DELETE | 聊天记录（默认本机会话）；DELETE = 清空，两端一起清。读的是 **UI 投影缓存**，真源见[事件流与投影](#事件流与投影)；清空在事件流里记为 `session_cleared`，历史仍可审计 |
| `/api/trajectory` | GET | 会话事件轨迹（只读，append-only `session_events`）。支持 `sessionId` / `fromSeq` / `toSeq` / `turnId` / `types` / `limit` / `project=modelMessages` |
| `/api/chat` | POST | 聊天，SSE 事件流：`start` / `delta` / `done` / `error` |
| `/api/net/*` | 多种 | 组网全量入口（state / addresses / host / pairing / join / resume / stop / sync …） |
| `/api/data-info` | GET | 排错用：当前数据目录与各配置文件路径 |

## 事件流与投影

> 阶段 A（可观测）：把「模型看到的东西」收归一条 append-only 事件流。
> 完成标志是杀掉进程重启后，能从 `session_events` 逐字重建出当时发给模型的 messages。

### 语义

- `session_events` 表是会话的**唯一真源**，只追加、不删不改。清空 / 合并 / 500 条裁剪
  分别记为 `session_cleared` / `messages_merged` / `messages_pruned` tombstone 事件。
- `messages` 表降级为 **UI 投影缓存**：表结构、`GET/DELETE /api/history` 与两端读历史
  的代码完全不变，事件流旁路记录真源。阶段 A 不做「由投影回写 messages」，避免双写。
- 核心版与桌宠版是**两个进程直写同一个 `pet_sessions.db`**：两端各自执行共享包
  `kirari-agent` 导出的同一份 DDL，靠 `origin`（`core` / `desktop`）区分来源，
  `seq INTEGER PRIMARY KEY AUTOINCREMENT` 由 SQLite 文件锁分配，是跨进程单调的因果序。
  `UNIQUE(origin, event_id)` 保证批量 flush 重试幂等。
- 事件写入是**旁路**：入内存队列、批量 flush、`user_message` 即时落库、每轮 `finally`
  强制 flush；写失败只告警、队列保留待重试，绝不冒泡影响回复。不新增 `.env` 字段。

### 事件类型

`turn_start` / `turn_end`、`context_inject`（四段 system 注入，各自带来源与顺序）、
`request`（调用模型前 messages 数组的逐字深拷贝，`callSite: "main"`）、
`assistant_attempt` / `assistant_delta`、`tool_call` / `tool_result`、
`user_message` / `assistant_message` / `external_message`、
`session_cleared` / `messages_merged` / `messages_pruned` 等。
新增类型只能追加，已有类型 payload 语义只读（靠 `schema_ver` 回放老事件）。

### `GET /api/trajectory`

复用控制台鉴权（`X-Admin-Token`），**只读**，不写库，也不改 `/api/history` 与 `POST /api/chat`。

| 参数 | 说明 |
| --- | --- |
| `sessionId` | 缺省用本机会话 id |
| `fromSeq` / `toSeq` | seq 区间（`fromSeq` 为开区间），用于增量消费 |
| `turnId` | 只看某一轮 |
| `types` | 逗号分隔的事件类型白名单 |
| `limit` | 1–2000，缺省 500 |
| `project=modelMessages` | 附带「当时发给模型的 messages」投影结果 |

```bash
curl -H "X-Admin-Token: <ADMIN_PASSWORD>" \
  "http://127.0.0.1:9089/api/trajectory?types=request&project=modelMessages"
```

```json
{
    "sessionId": "desktop-main",
    "schemaVersion": 1,
    "events": [ { "seq": 12, "origin": "core", "type": "request", "payload": {} } ],
    "nextSeq": 12,
    "truncated": false,
    "modelMessages": []
}
```

`events` 按 seq 升序；`truncated` 为 true 时用 `nextSeq` 作为下一页 `fromSeq` 继续拉。
`deriveModelMessages()` 只取最后一条 `callSite === "main"` 的 `request`，把
`payload.messages` 直接还原 —— 这是「逐字重建」的权威路径，不是事后拼出来的。

开关：`settings_kv.events_enabled`，值 `"0"` 关闭记录，缺省启用；读失败按启用处理。

## legacy 接口

以下接口只为旧客户端兼容保留：

- `POST /api-client/register`
- `GET /api-token/status`
- `POST /api-token`
- `POST /api-token/model`
- `POST /api-token/endpoint`
- `POST /api-token/verify`

这些接口需要客户端 ed25519 签名头：

```text
X-Client-Id
X-Client-Timestamp
X-Client-Nonce
X-Client-Signature
```

新客户端和新功能应使用 `/api/profile` 与 `POST /v1/chat`，不要继续扩展 legacy 接口。

## 最小联调

启动服务后，先确认：

```bash
curl http://127.0.0.1:9089/health
curl http://127.0.0.1:9089/config
```

然后使用带令牌的 WebSocket 客户端连接：

```bash
wscat -c "ws://127.0.0.1:9089/ws?token=<builtin-token>"
```

连接成功后发送 JSON 消息。端口不是 `9089` 时，以服务启动日志显示的端口替换示例值。

## 安全边界

- `.env`、模型密钥、内置令牌、会话密钥、生产数据库和用户数据不得提交到仓库。
- 独立部署建议使用 HTTPS/WSS、反向代理和访问控制，不要直接把管理接口暴露到公网。
- `/api/trajectory` 会返回**完整模型输入**（system prompt、历史消息、工具结果、注入内容），
  仅供本机排错与验收，**绝不对公网开放**；生产环境应额外限制来源 IP 或直接关闭该路由。
- 不要把 `X-Builtin-Token` 用作公网服务的长期认证方案。
- 第三方模型、天气、搜索和知识源服务有各自的费用、速率和使用限制。

## 在场感机制（1.1.0 新增）

她现在有一个**持续存在的内在状态**：驱动（想有人陪/想关心你/想玩点什么…，半衰期 8 小时）、
心情（带惯性的评价结论）、亲密度、以及"多久没和你说话"的计时。这些状态会：

1. **注入 system**：主人本人的会话里，每轮带一段【此刻的你】（心情/间隔/此刻想要什么/惦记的事）
   与【此刻的说话节奏】（深夜或心情低落时回复限 40 字、允许"嗯。"这类短回）。
2. **主动搭话**：`presence:tick:<uid>` 任务按 2.5–5h 区间随机、每日 ≤4 次、安静时段 23:30–08:00
   的闸门触发；她按"素材 → 需求 → 目标假设（带置信度/风险）→ 加权抽签"选一个念头，写成一句人话
   回发到主人 QQ 私聊。模型可以回 SKIP（这比硬找话好）。
3. **反馈学习**：她主动开口后，你下一条消息的极性会更新那个目标的置信度——
   正面 +0.15（确认），负面 −0.25 并拉黑该话题一周。

### 身份边界（重要）

状态按 `uid` 分键存于 `settings_kv`（`presence_state:<uid>`）。写入与注入的门控：

| 链路 | 是否写入/注入 |
| --- | --- |
| 桌面端本机会话（trustedLocal / isOwnerLocalSession） | ✅ |
| QQ 主人私聊（botManager `isOwnerAccount && !isGroup`） | ✅ |
| QQ 群聊 | ❌（群是对外场合，不写主人的亲密度） |
| 客人私聊 / 组网会话 | ❌ |

**记忆四池（person/self/scene/global）与披露分级未改动**——在场感是新增层，不碰任何既有记忆逻辑。

### 统一事件、隐私与勿扰决策

环境事件（扩展服务/组网变化）与主动行为（随机 presence tick、聊完补话、久未联系、自定义主动开口）统一经过 `src/services/presence/presencePolicy.js`；桌宠端对称实现为 `electron/ai/presence/presencePolicy.ts`。所有主动内容都带 `event.source/kind/privacy`，并必须提供目标会话身份 `audience`：

- 只有 `isGroup === false` 且已确认主人身份（`isOwner`、`role=owner` 或 `trustedLocal`）才放行；缺身份、群聊、频道、联系人一律拒绝。
- 依次检查：隐私边界 → 主动开关关闭 → 关心决策阻断（画像暂停/近期反馈/低频/刚聊过/作息不及）→ 主人明确“别打扰” → 语义情绪需要安静 → 设备专注/锁屏/休眠 → 专注模式 → 安静时段 → 当日上限 → 随机抽样。任一阻断都返回可记录的 `reason`。
- 主动消息在模型调用前和真正投递前都重新走同一决策；期间设备进入静默、收到主人“别打扰”或会话身份改变都会放弃本轮，不记账、不投递。
- 环境提示与环境事件共用同一闸门，同样携带 `privacy: owner-private`；`environment.hint` 未传主人私聊身份或处于任何勿扰状态时不返回提示。

### 调试

- 状态摘要：`node -e "const {loadOrInitPresenceState}=require('./src/services/presence/stateStore'); console.log(loadOrInitPresenceState(Date.now(), 1))"`
- 控制台 API（规划中）：`GET /api/presence/status` 将返回 `summarizePresence()` 的一行摘要与今日开口次数。

## 人格行为偏好

控制台管理员可向 `POST /api/care/persona-suggestion` 提交 `{"persona":"人格草稿"}`。返回可选的 response、sparse 和 gap，仅供预览，不写入设置。
向 `POST /api/care` 提交 `{"behavior":{"response":"listen","sparse":true,"gap":45}}` 单独保存三项偏好。response 支持 auto、listen、comfort、advice，gap 为 0 到 180 的整数分钟。保留其他设置和当前关心状态。

## 扩展服务绑定

管理员通过 `GET /api/extensions/inventory` 获取的 `services` 数组按服务键 `key` 排序。每项包含指定提供者 `selected`、实际绑定包 `provider`（无值为 null）、进程状态 `state` 和检查结果 `reasons`。状态包括 unbound、unknown、error、idle、running、stopped。查询不会唤醒进程或验证外部服务。配置不可读时 selected 为 null，并在 reasons 中说明。

### 随包资源

管理员查询 `GET /api/extensions/inventory` 时，每个包的 resources 数组提供 key、kind、title、requires 和 reason。reason 为空表示文件与依赖检查通过。该接口不返回资源文件路径或正文，也不触发导入。

### 导入与管理扩展资源

控制台管理员调用 `POST /api/extensions/resources`。请求 `{"action":"list"}` 获取 rows 和 revision。view 与 template 按副本 id 返回正文，template 仅允许已启用的人格模板。响应禁止缓存。

写操作携带最新 revision。import 传来源 key。enable、disable、update、fresh、copy、remove、edit 传副本 id，edit 另传 text。fresh 另存来源新版本，copy 复制本地内容。写入返回更新后的列表。来源文件、已保存的人格和原生技能不随副本变动。

kind=mcp 的副本正文为标准 MCP JSON（单个服务）。rows 对其附带 summary（仅 host 或命令名与参数个数，不含密钥）；view 把 env、headers 与 URL 查询参数的值显示为 `••••••`，edit 保存时还原保持掩码的字段。启用 MCP 副本必须另传 `allowRun: true`，否则不启动。启用的副本只在运行时以 `import-<副本 UUID>` 合并进 MCP 配置，不写回 mcp.json；启用状态或配置变化时自动重连并刷新已注册工具。原生 mcp.json、副本源文件与停用后的副本内容都保持不变。

kind=memory 的副本正文为标准 JSON `{"category":"background|fictional|shared","content":"..."}`，正文最长 20000 字符。rows 附带 summary（插件背景 / 虚构人格经历 / 真实共同记忆（仅主人私聊））。启用的记忆素材不会写入 memories 表，而是在构建对话记忆段时注入：插件背景与虚构人格经历可用于所有场合，真实共同记忆只在已确认主人私聊时注入，群聊与联系人一律看不到；注入内容带类别提示与来源键、版本、标题，并有条数和总长度上限。删除副本只停止该素材的注入，不改动主人已有记忆或来源文件；来源包移除后副本照常保留。事件、主动行为两类目前仍只保存文本副本。

### 插件设置

管理员通过 `GET /api/extensions/settings` 获取 `{ rows, issues }`。每行对应扩展清单里一个 `settings` 贡献：`packId`、`packName`、`packVersion`、`id`、`title`、`description`、`active`、`fields`（规范化后的字段定义）、`values`（默认值合并当前已保存值）与可能的 `error`。原始 schema 只支持 string/number/integer/boolean（string 可带 enum、textarea/password、长度范围；数字带最小/最大值），不支持的声明在行上给出错误。

保存使用 `POST /api/extensions/settings`，请求 `{"packId": "...", "id": "...", "values": {...}}`。宿主按声明严格校验类型、范围、必填和未知字段，通过后写入扩展根目录 `settings.json`（保留其它包及其它设置项），返回更新后的 `{ rows, issues }`；校验失败返回 400，不写文件。保存后向运行中的扩展进程发送 `settings.changed` 通知（`{settingsId, values}`），下次启动握手的 `host.hello.settings` 也会带上最新值；设置值不会进入扩展清单、日志或模型上下文。

### 语音与 B 站兼容入口

`GET /api/extensions/voices*` 与桌宠 `voice:*` IPC 保留音色库列表/下载/删除/进度兼容形状，但目录与下载逻辑已迁到 `speech.tts` 插件的 `listLibs` / `downloadLib` / `removeLib` / `progress` / `cancelDownload`。流式 TTS 由插件 `streamChunk` / `cancelStream` 提供，宿主侧消费助手按句返回音频块。

内置 `bili_explore` 工具只保留能力声明、主人私聊/群聊权限、总开关/互动开关、闲时活动与宿主记忆/主动通道接线；B 站动作路由与业务校验通过 `bili.explore` 服务的 `execute`、`buildSharePrompt` 完成。

### 组网成员与同步进度

`GET /api/net/state` 的 `members` 提供每台节点的真实 `online`、持久化的 `runtime`、`lastSeenAt`、最后已知 `capabilities`（离线时 `stale: true`，仅展示不路由）以及 `sync`（配置下发期望/已确认版本、应用时间、失败原因、已接收离线补传条数）。叶子侧额外提供 `leafSync`（待补传条数、最近应用配置版本/时间/错误、最近补传确认时间）。配置下发必须由叶子回 `config_ack` 后才算同步完成；离线补传以主机确认入库为进度。`GET /api/net/devices` 与控制台组网页同步展示这些字段。
