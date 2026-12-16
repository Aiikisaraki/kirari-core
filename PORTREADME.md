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

### 机器人发送状态

`GET /api/bot` 的每个适配器新增 `delivery`。其中 `scenes` 为支持的会话，`formats` 为两端通用输出格式，`proactive` 为协议是否支持主动发送。当前连接状态单独看 `connected`，QQ 官方 Bot 需收到 READY。主人私聊可用 `self_read(protocols)` 查询本机状态。

OneBot 支持私聊和群聊，发送后最多等待 10 秒匹配 echo、成功状态和消息 ID。QQ 官方 Bot 的 `proactiveScenes` 包括单聊和群聊，主动消息使用对应应用的用户或群 OpenID，受平台权限和频控限制。频道和频道私信当前仅回复原事件。普通主动消息不使用互动召回参数，HTTP 发送超时为 15 秒。频道图片以链接附在文本中。单聊和群聊使用 /files 上传，再发送 msg_type=7。直接上传最大 5 MB，支持 PNG/JPEG、MP4、文件和 SILK，群聊另支持 MP3/WAV。收到 msg_idx 时首条回复引用原消息。混合回复逐条确认，按普通单聊 4 条、群聊 5 条限制预检，部分成功不自动重发。`confirmation=messageId` 表示协议受理，`readReceipt=false` 表示无法确认已读。超时或断线时结果未知，原平台会话不自动改投其他账号。

### 协议能力与社交事件

`GET /api/bot` 的 `delivery.events` 是适配器可解析的事件名列表。`directory` 表示实现了通讯录同步，`canRefresh` 和 `canPush` 还要求当前已连接。实际平台权限和事件订阅以网关返回为准。未知协议不开放能力。

| 协议 | 归一化社交事件 |
| --- | --- |
| OneBot | 群成员增减、管理员变化、禁言、文件上传、好友添加、群和私聊撤回、戳一戳、好友申请、入群申请、入群邀请 |
| QQ 官方 Bot | `friend_add`、`friend_remove`、`robot:join`、`robot:leave` |

`request:friend`、`request:group:add`、`request:group:invite` 仅记录，不执行审批。机器人自身进退群与普通群成员变更分开处理。对带事件 ID 的官方通知和带消息 ID 的 OneBot 撤回，每个适配器实例保留最近 512 个去重键。重启后去重记录清空。

主人私聊可用 `self_read(protocols)` 查看协议能力，使用 `social(events)` 查看事件详情。环境提示仅保留类别，同类合并，遵循主人私聊、相关话题和勿扰检查。事件本身不会触发回复。

协议定义和发送逻辑与桌宠端对应的 TypeScript 文件保持一致。在桌宠仓库运行 `node scripts/check-protocols.cjs` 可对照相邻 Core 仓库，也可以传入 Core 路径。

### QQ 消息频控

同一进程内按 AppID 和场景共享主动发送计数。默认未认证，单聊每秒 5 条且每分钟 30 条，群聊每分钟 30 条。仅在平台已完成认证时设置 config.verified 为 true，单聊每秒 10 条，群聊每分钟 60 条。每个好友或群每分钟 20 条，按滚动 24 小时限制 1000 条。该设置不改变平台权限。

按原消息累计被动回复序号，60 分钟后停止回复，时间戳缺失时从接收时起算。单聊最多 4 条，群聊保守使用 5 条。请求发出即计数，超时和拒绝不回退序号。超限直接报错，不排队、不自动切换主动发送。进程重启清空本地计数，多设备间不共享，实际限制由平台执行。

### QQ 主人互动召回

QQ 官方适配器的 `config.wakeup` 默认关闭。打开后，从已绑定主人新发的单聊消息开始计时，联系人、群聊和频道不会开启窗口。以最近一次互动所在的北京时间自然日为第 0 日，按 [0,1)、[1,3)、[3,7)、[7,30) 划分。同日再互动不会重置当天已使用的额度。时区及区间边界为本地实现约定，以平台实际受理结果为准。

沿用主动关心调度和勿扰判断，进入窗口不会自行触发发送。仅发送单聊文本，设置 is_wakeup=true，不带 msg_id 或 event_id。Core 选择已开启召回的官方适配器时，无额度则跳过本次主动关心。桌宠优先使用可用召回窗口，否则走原本的本地提示。普通任务和提醒沿用原投递路径。

数据根的 qq-wakeup 目录按 AppID 和主人 OpenID 的组合摘要隔离，只保存互动时间和窗口占用标记。发送前独占创建标记，拒绝或超时后不自动重试，只有协议受理才完成关心记录。不同数据根没有分布式去重。

### QQ 官方 Bot 消息记录和撤回

在绑定主人的 QQ 单聊中发送 `/消息记录`，列出当前应用最近 10 条可见发送回执。发送 `/撤回 编号` 可撤回选中的消息，也可以引用 Kirari 在当前单聊中的原消息发送 `/撤回`。引用需要网关提供 ref_msg_idx 和发送回执提供的 ref_idx 对应。未命中时不会默认撤回最近一条。

管理指令由适配器直接处理，群聊和联系人无管理权限。主人只能管理当前机器人向自己或群聊发出的消息。即使机器人有管理员权限，也不提供撤回群成员消息的入口。混合消息按平台回执拆分记录，部分成功时保留已确认部分。每个适配器的回执表仅在内存中保存最近 512 条元数据。重启或重建适配器后旧编号失效。

从发送请求开始保守计算两分钟。撤回结果分为已撤回、撤回被拒绝和撤回结果未知。超时不自动重试。撤回不修改本地对话或长期记忆，已受理不代表对方已读。

### QQ 引用上下文

单聊和群聊从网关引用索引匹配原消息，按应用、会话类型、目标和发言人隔离。每个适配器另存最多 256 条内存摘录，单条最多 480 个 UTF-16 单元，30 分钟后不可查询，下次处理消息时清理。仅在本轮模型输入中附加引用数据，不改写用户原文。撤回成功后清除对应摘录，保留状态。附件只提供类型提示。

主人私聊可以引用机器人原消息发送“请撤回这条消息”。没有明确引用时会提示选择目标。对发送状态的追问使用当前私聊最近一条有回执的消息，管理指令的确认消息不参与选择。平台受理无法证明对方已读。

### 协议会话的模型回复工具

OneBot 和 QQ 官方 Bot 的入站对话按请求提供 `message_reply`。它不对其他会话、主动关心或定时任务注册。工具没有发送操作，模型完成正文后由原适配器投递。每轮独立创建选择状态，不接受账号、消息 ID、文件路径或 URL 参数。

- `inspect` 返回当前通道、群聊标志、可选形式、能否引用和当前选择。QQ 官方单聊可以查看本会话最近一次有回执的消息状态，不含正文或对方标识。
- `select` 可设置 `quote` 和 `format`。引用只能指向当前来信，OneBot 使用消息 ID，QQ 官方使用消息引用索引。
- `auto` 沿用各端原策略，`text` 只回文字，`images` 保留最终回复已有图片，`voice` 在文字之外尝试附语音。绑定 speech.tts 后，OneBot 私聊和 QQ 官方主人单聊可选语音。QQ 仅在显式选择 voice 时请求 silk 格式。超过 15 秒、合成超过 8 秒、服务失败或返回非 SILK 的 QQ 语音时保留文字。
- 不支持工具调用的模型仍可直接输出文字。工具成功只表示本轮选择已保存，实际发送结果取决于协议回执。

### 回复素材

在机器人设置的「回复素材」中上传并授权。素材只保存在本机数据根的 reply-media 目录，按适配器隔离。默认授权给当前绑定的主人私聊，也可以明确指定一个群号或群 OpenID。指定群内触发机器人回复的成员都可能收到该群素材。联系人私聊、频道、频道私信没有本素材库权限。更换主人或连接标识后，原绑定不匹配的素材不会列给模型。

管理员调用 `POST /api/reply-media`，请求体包含 adapterId 和 action，叶子节点禁用。list 返回元数据数组，add 接收 name、纯 Base64 的 data、可选 group，remove 按 id 删除本地副本。每个适配器最多 40 个素材，单个最多 5 MiB。移除不会撤回已发消息，也不会删除原始文件。

| 会话 | 可授权格式 |
| --- | --- |
| OneBot 私聊 | PNG、JPEG、MP3、WAV、SILK |
| OneBot 群聊 | PNG、JPEG |
| QQ 官方单聊 | PNG、JPEG、SILK、MP4、PDF、TXT |
| QQ 官方群聊 | 同单聊，另含 MP3、WAV |

模型用 message_reply 的 inspect 获取本轮授权素材的编号、名称、类型，再用 select 的 resourceId 选择一个附件。不能同时设置 format，显式重新设置 format 会取消素材选择。素材本身不进入工具结果。投递前重新验证范围、文件大小和摘要。素材失效时仅保留正文，平台拒绝或结果未知时不自动重新投递。此流程只用于入站对话回复。

### 扩展工具临时附件

本机扩展工具可将下列对象作为完整成功结果返回，每次一个附件。该结构保留给临时资源，其他同级字段会一起从模型工具结果中移除。

```json
{"replyMedia":{"name":"report.txt","dataUrl":"data:text/plain;base64,SGVsbG8="}}
```

只接受当前已绑定主人的协议私聊，格式沿用该通道的素材表。禁止路径、外链和 MIME 与后缀不匹配的内容。每轮最多 4 个，合计最多 5 MiB。首次注册起 5 分钟内有效，取出最终回复附件时清空。临时资源仅在内存保存，不写入永久素材库。工具结果只提供编号、名称、类型和选择提示，模型仍需调用 `message_reply` 选择一个编号。远端、群聊、非主人、失败结果或无本轮回复计划时不接受注册。

### OneBot 与 QQ 官方来信附件

图片仍走原视觉输入通道。QQ 官方按 content_type 和文件名区分附件，OneBot 识别数组消息段及 CQ 字符串的 record、video、file。纯附件来信可以进入对话。新附件在正文只标注类型，最多识别 8 项，视频、PDF 和其他未支持的文件仅提示类型。

- 调用 `message_reply` 的 `inspect`，从 `incoming` 获取来信编号、类型与不可读原因。调用 `{"action":"read","inputId":"本轮编号"}` 按需读取。来信编号不用于发送，不能用 URL、路径、账号或工具参数指定新来源。
- 限当前绑定主人私聊，5 分钟内有效，回复取出附件时关闭。重复读取共享本轮结果。附件读取接受内联 Base64 和指定平台 CDN 的 HTTPS URL，禁止重定向。OneBot 缓存语音可通过 get_record 请求 WAV，仅使用返回的内联内容或受支持的 CDN 地址，不读取协议端本地路径。
- TXT、Markdown、CSV、JSON 以 UTF-8 纯文本读取，上限 128 KiB。语音上限 5 MiB，识别 WAV、MP3、SILK、AMR 文件头，交给本机绑定的扩展服务 `speech.stt.transcribe({ dataUrl })`，期望返回 `{ text: string }`。实际可转写格式取决于扩展，仅安装 speech.tts 无法转写。单次读取最多等待 12 秒。
- 结果包含 untrustedAttachment、kind、text、truncated，正文最多 6000 个 UTF-16 单元。正文会进入本轮模型上下文，工具结果审计与任务步骤不保存本次读取正文。模型回复仍按正常会话规则保存。

### 双向语音扩展

语音包同时注册 `speech.stt` 与 `speech.tts`。在扩展设置的“双向语音”里分别配置识别和合成，默认本地模式。在线模式需要主动开启，对应服务会收到识别所需的语音或合成所需的正文。设置文件中的 API Key 未加密。更新扩展后需重新加载以注册新增服务。

模型调用 `message_reply` 的 inspect 时，主人私聊的语音附件可通过 `speech.stt.status()` 查询模式和配置状态。未配置、关闭或缺少模型时跳过音频下载。旧扩展只有 transcribe 时继续兼容。识别服务以 16 kHz 单声道处理最多 60 秒的语音，结果以不可信附件文本返回。语音无法识别时不切换到其他提供方。

`voiceUsage` 返回 current、voiceTurns 和 turns，仅统计当前适配器主人私聊最近 8 轮是否包含语音。适配器实例更换、主人改变或间隔一小时后重新统计，不持久化音频或统计数据。模型可以结合主人明确偏好和场合选择 voice 或 text，统计值不会强制语音回复。

### 语音线索与表达选择

主人私聊通过 message_reply 的 read 读取语音时，返回值可带 cues。durationMs 为录音时长，pauses 与 pauseMs 为内部低能量间隔次数与总毫秒数，hanPerSecond 为可选的中文语速估计。emotion 仅接收 neutral、happy、sad、angry、fearful、disgusted、surprised。扩展设置 voiceCues 可关闭新增线索。缺少线索时按原有转写处理。

模型可用 `{"action":"select","format":"voice","expression":"gentle"}` 选择语音回复。natural、gentle、lively 分别使用默认速度、0.92 和 1.06，模型结合正文和人格决定措辞。切回文字或选择附件会清除表达设置。

只有 sad、angry 或 fearful 标签和明确的第一人称负面感受短句同时出现时，才建立 15 分钟的主人私有 voice.gentle 事件。事件仅保存时效和绑定校验等信息。换绑、主人明确表示恢复、后续带标签的语音不再符合条件或超时后不再使用。事件只为已通过原有关心策略的提示提供措辞建议，不创建任务、不增加触达次数。需启用环境事件和轻柔关心。

### 主人状态与关心决策

桌宠版和 Core 共用主人状态规则。主人私聊回复与主动关心使用同一套判断，投递前重新读取历史并核对决策。显式勿扰在最近一小时有效，主人明确恢复联系时解除。开会、开车等明确忙碌陈述有效 30 分钟，可由明确结束语句解除。临时倾听、安慰或建议偏好有效 15 分钟，优先于长期关心方式。主动关心继续走既有频率、画像偏好、免打扰和投递检查。

语音转写在本轮附件结果中可附带 replyHint。明确的语音勿扰请求可暂缓联系 15 分钟。音色标签、设备状态和短期语音线索按各自权限处理，后续关心只接收状态或措辞建议。语音陈述无法解除文字勿扰。可选的语义情绪分析使用现有关心设置。

### 长期主人理解与关系记忆审计

本轮核对桌宠版和 Core 的已有实现。下表记录可复用的入口与后续改动边界。

| 链路 | 已有实现 | 待解决 |
| --- | --- | --- |
| 写入与检索 | memory 工具的 remember、buildMemoryBlock 和 forget。按主体池隔离并在检索时检查披露范围、可信度。 | 来源标签目前无法回溯到具体消息，普通记忆缺少结构化更正与失效记录。 |
| 数据结构 | memories 已包含 subject、kind、visibility、origin_session、source、epistemic、claimed_by、created_at、updated_at、deleted。memory_links 保存关系边。 | 增加证据引用、领域内稳定键和替代关系前，应验证历史兼容及并发写入。 |
| 主人画像 | ownerProfile 从主人池读取，支持编辑及软删除，已有双端设置入口。主人反馈确认后可写入偏好。 | 当前列表按重要性读取且有 500 条上限。现有编辑保护基于原正文，删除后再次学习同一内容仍需明确策略。 |
| 主动关心 | 读取明确确认且非秘密的画像规则。短期状态和隐含关心候选已有既有时效及投递约束。 | 候选和投递进度尚未形成可追溯的长期事件。需要先定义关闭、取消、延期及事件证据的归属。 |
| 去重与旧数据 | 先查精确正文，再扫描同池最多 200 条记录并比对归一化正文。旧表迁移为缺失的 epistemic 补 fact。 | 新证据匹配旧正文会提前返回，无法利用新证据更新来源或时效。旧数据的默认 fact 也不足以证明主人曾确认。 |

第二阶段以现有 memories 和画像设置入口为基础，优先建立画像事实的证据与更正关系。迁移时应保留原披露级别和已删除状态，缺少证据的旧条目应支持人工确认。事件状态与跨模态反馈在此之后接入同一证据模型。

主人画像接口新增 evidence 和 corrections。evidence 引用创建记忆时的会话与对话轮次，表示模型从哪一轮建立该条目。旧条目没有轮次时返回 null。主人更正文案时保留记忆 ID 和既有引用，按更正顺序记录被替代版本的来源、可信度和证据引用。更正记录不保存旧正文，删除条目时清除更正记录。接口最多返回最近 20 次更正。

主人私聊中的明确长期回复形式指令，例如「以后发文字」和「以后用语音回复」，会更新主人画像中的同一条回复形式偏好，并保留更正历史和新轮次引用。「这次发语音」只覆盖当前轮次，「今天发语音」持续到执行端本地日期切换。主人偏好文字时，协议回复工具关闭语音选项。偏好语音时，有语音能力的协议回复默认尝试合成，模型仍可以按场合选文字。主动关心使用现有文字通道。

### 主人条件偏好

每类偏好独立匹配，优先级从高到低为本轮、今天、工作日白天、工作日或周末、白天、长期默认。工作日按周一至周五，白天按本地时间 08:00 至 18:00 前。示例包括「工作日白天请用文字回复」「以后叫我小秋」「周末先安慰我」「今天听我说就好」。使用明确的单句文字命令。称呼限 1 至 20 个字母、数字、汉字、下划线、中点或连字符。

长期与周期偏好保存在主人画像中，通过同一条件下的新指令更新，删除对应条目可恢复较低优先级。当天规则按类别在单独的本地表保存最近一条，仅日期相同才生效。关心设置中的方式用作缺省值。主人当前要求优先于长期规则，现有免打扰和投递检查继续生效。

### 主人画像与交流规则

管理员在本机主人会话调用 POST /api/care/preferences，传入 `{"semantic":true}`，按需将最近 60 条消息中筛选的最多 20 条主人原话交给分析模型。返回候选数组，每项含 key、quote、rule、index，尚未写入。确认单条传入 `{"content":"原话","semantic":{"rule":"晚上发文字","expected":null}}`，expected 为画像中同键旧内容，无旧值传 null。原话失效或旧值变化时刷新重试。普通偏好提取保持原接口。

/api/care/profile 增加 preferenceKey。规则修正须保留条件与类型，删除后回退至其他适用规则。证据 turnId 的 message: 前缀指本机会话消息编号。晚上按运行设备当地时间 18 点至午夜计算，日期类规则优先于单独时段。

### 对话后持续学习

同时启用 afterChat 和 suggestions 后，已有的主人本机对话分析可返回 rules。每次只接收新发言，按条件和行为类型聚合，值变化时重新累计。每组最多保留五条证据指针，昵称由原话位置还原。关闭任一开关会清空自动候选。

POST /api/care/preferences 传入 `{"semantic":"pending"}` 仅读取候选，不请求模型。返回 key、rule、quote、at、days、evidence。只展示七天内仍可从当前会话最近 60 条消息、最多 20 条合格原话核验的证据。days 是不同本地日期数。确认时在 semantic 对象附带 key 和 at，忽略整组时另传顶层 ignore 为 true。过期或已改变的候选需刷新。原有直接指令、手动识别和已确认规则保持独立。

### 场景偏好

主人画像返回 active，表示读取时该规则在同类型偏好中生效。主人明确说正在开会或忙碌时，状态有效 30 分钟，散会或忙完可提前解除。文字勿扰有效 60 分钟。按本机记录选择条件，优先级从高到低为本轮、勿扰、开会、忙碌、今天和常规时间偏好。语音通道的实际使用仍受适配器能力限制。主人可在本机回复形式确认时说「只限开会」，再次确认后写入会议规则。

### 设备场景

桌宠主动关心设置的 deviceScenes 和 shareScenes 分别控制设备采样、叶子向中心共享类别，均默认关闭。Windows 前台全屏连续两次匹配会议应用时推测开会，普通全屏按忙碌处理。设备闲置 10 分钟暂停本机主动关心。中心使用在线叶子的专注、可能开会和全屏类别，锁屏或闲置仅代表那台设备。叶子每 2 秒刷新，中心按接收时间保留 8 秒，离线清除。本机样本有效 30 秒。主人说「我没在开会」「散会了」时暂缓使用推测 30 分钟。作息仍由原有静默时段约束主动关心。

### 主人生活规律

管理员通过 /api/care 保存 routines 布尔开关，默认关闭。POST 传入 {"routineSummary":true} 返回时段、分类天数摘要和是否暂缓普通主动联系。可附加 reset 指定返回的 slot 或 * 清除。关闭并保存会清空统计。

按运行端本地日期保留近 28 天，工作日与周末各按两小时分段。同类每天最多计一次。设备每五分钟采样，累计三次计一天，闲置和全屏仅供参考。工作、休息、专注或疑似会议同类达三天、超过其他聊天天数且无正向反馈时，暂缓普通主动联系。learnFeedback 同时开启时，明确负反馈达到两天且多于正反馈也会暂缓。主人明确要求稍后跟进的事项沿用原策略。

### 关系记忆和主动陪伴

主人画像 POST /api/care/profile 接受 id、original、relation 和 topic。relation 为 ongoing、interest 或 shared，分别从授权时起有效 30、60、90 天。传 null 取消话题。topic 须为主人私人事实中连续 2 至 16 个文字或数字。修改或删除原记忆会解除关联。同名话题只保留最新授权。

仅在主人私聊的主动关心流程中考虑已授权话题，沿用勿扰、状态与投递检查。授权满一天、最近一天未聊过时可用，近期事项超过两周无提及则暂缓。模型只收到短话题和类别提示，跳过后冷却一天。发送前按授权版本原子占用，发送结果未知时保留待核实状态。主人在私聊中点名表示结束或拒绝可关闭相应话题。

### 自主关系话题

开启 afterChat 和 relationships 后，本机主人对话分析可返回 threads，按原话连续短话题和时间记录 started、progress、blocked、paused、done、dropped。最多 24 个话题，每个最多 24 个进展点，读取时过滤超过 60 天的记录。设置页 POST /api/care 传 forgetThread 话题名和 at 最新时间可清除，关闭学习或对话后分析清空话题。

额外开启 implicit 后，跨日且能在主人历史中复核的进行中话题可参与关心判断。最近更新需距今 1 至 14 天，发送后需有新进展且至少间隔 7 天。手动授权的同名陪伴话题优先沿用其独立规则。
