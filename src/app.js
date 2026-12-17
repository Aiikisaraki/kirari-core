/*
 * @Author: Aii如樱如月 morikawa@kimisui56.work
 * @Date: 2026-02-12 17:47:06
 * @LastEditors: Aii如樱如月 morikawa@kimisui56.work
 * @LastEditTime: 2026-07-16 23:55:55
 * @FilePath: \pet-api\src\app.js
 * @Description: 这是默认设置,请设置`customMade`, 打开koroFileHeader查看配置 进行设置: https://github.com/OBKoro1/koro1FileHeader/wiki/%E9%85%8D%E7%BD%AE
 */
// src/app.js

const dotenv = require("dotenv");

// 加载配置
dotenv.config();

const http = require("http");
const express = require("express");
const { setupHttpRoutes } = require("./api/routes");
const { setupWebSocket } = require("./websocket/socketServer");
const { findAvailablePort } = require("./utils/portHelper");
const corsMiddleware = require("./middleware/cors");
const contextPool = require("./ai/contextPool");
const scheduledJobsService = require("./services/scheduledJobsService");
const briefSchedule = require("./services/briefSchedule");
const netBootstrap = require("./net/bootstrap");
// 智能机器人助手本体（用户拍板：MCP + 机器人都搬进核心版）：
//   工具具体系启动时连 MCP server、注册本地工具；
//   机器人适配器启动时连 OneBot，收到消息直接走内核回复。
const mcpManager = require("./mcp/mcpManager");
const botManager = require("./bot/botManager");
// 在场感：她的主动搭话（目的机制）。runner 用 botManager 回发主人 QQ 私聊。
const presenceSchedule = require("./services/presence/presenceSchedule");
const { getBasePersona } = require("./services/modelConfigFile");
const consoleSite = require("./web/consoleSite");
const { dataDir, dataDirSource, dataDirDetail, migration } = require("./dataDir");
// 外部扩展包（与桌宠端同一套契约、同一个 ~/.kirari/extensions 目录）：
//   独立安装包装进来的能力（如本地语音合成 speech.tts），装一次两端都可用。
const { homeDir: kirariHomeDir } = require("./kirariHome");
const extensionHostModule = require("./extensions/host");

// 每日简报（"每日记忆"）的调度已迁到落库任务表（阶段 E）：
// 主人 08/16/22 三档各一条 daily_brief job，由 scheduledJobsService 统一扫描。
// 好处：重启不丢触发、停机跨档只补跑一次、生成过程留事件、三档不再靠进程内递归。
// 对话时的 ensureDailyBrief 仍是兜底（三档全错过时的首句也能拿到简报）。

// 绑定网卡（HOST）：
// - 默认 0.0.0.0（监听所有网卡），适合分离式 / 远程部署，开箱即用。
// - 本地模式由启动器（Electron 主进程）显式传入 HOST=127.0.0.1，仅监听回环，
//   既避免 Windows 上绑定 0.0.0.0 的 EACCES，也不把本地 API 暴露到局域网。
const HOST = process.env.HOST || "0.0.0.0";

function createServer() {
    const app = express();
    const server = http.createServer(app);

    // 数据根一句话说清：用户能立刻看到「读的是哪一份、从哪来」。
    console.log(`[data-dir] 数据根 = ${dataDir}（来源：${dataDirSource}）`);
    if (migration && migration.ran) {
        console.log(
            `[data-dir] 已把旧位置数据复制进新布局（来源：${migration.from || "无"}；` +
                `复制 ${migration.copied.length} 项，跳过已存在 ${migration.skipped.length} 项）` +
                `${migration.failed.length ? `，失败 ${migration.failed.length} 项（原件未动）` : ""}`,
        );
    }

    // 中间件
    // 头像上传是 base64（5MB 图片≈6.7MB 文本），只对这条路径放宽体积限制；
    // 它必须排在全局 express.json 之前，否则 100kb 的默认限制会先把请求挡掉。
    app.use("/api/reply-media", express.json({ limit: "7mb" }));
    app.use("/api/avatar/user", express.json({ limit: "8mb" }));
    app.use("/api/extensions/resources", express.json({ limit: "2mb" }));
    app.use(express.json());
    // CORS：放业务路由之前，处理跨域预检与响应头（独立网页前端 / 分离部署需要）。
    app.use(corsMiddleware);

    // Web 控制台静态页（web/ 目录构建产物），与 API 同端口共存。
    // 两个入口指向同一份产物：/（首页，不用记路径）和 /console/（老入口，保留）。
    // 没构建过就都不挂 —— 服务本体不依赖控制台的存在。
    const consoleReady = consoleSite.available();
    if (consoleReady) {
        app.use("/console", express.static(consoleSite.DIST, consoleSite.staticOptions()));
    }

    // 1. 挂载 HTTP 路由（首页 / 在这里面：控制台可用就送界面，否则回落到服务状态一行字）
    setupHttpRoutes(app);

    // 控制台的资源文件也在**根路径**下备一份：首页从 / 打开时，相对路径的
    // ./assets/xxx.js 就落在 /assets/xxx.js。放在 HTTP 路由之后注册，
    // 保证 /api、/health 这些永远优先于静态文件匹配。
    if (consoleReady) {
        app.use("/", express.static(consoleSite.DIST, consoleSite.staticOptions()));
        console.log("[console] 网页控制台已启用: /（/console/ 也可用）");
    }

    // 2. 挂载 WebSocket 逻辑
    setupWebSocket(server);

    async function startServer() {
        const DEFAULT_PORT = 9089;
        const envPort = process.env.PORT;
        let port;
        if (envPort) {
            // 由启动器（本地模式）或运维（分离部署）显式注入 PORT（严格模式），
            // 不再做端口偏移，避免本地打包后前端连接端口错位。
            port = Number(envPort);
        } else {
            // 未注入时默认监听 9089；若该端口被占用则向后试探若干候选端口。
            port = await findAvailablePort(DEFAULT_PORT, [3000, 3001, 8089, 5000]);
        }

        if (!port) {
            console.error("❌ 无法找到可用端口，请检查网络权限。");
            process.exit(1);
        }

        server.listen(port, HOST, () => {
            console.log(`
✨ 虚拟桌宠 API 服务启动成功！
✅ 运行地址: http://${HOST}:${port}
🖥️  网页控制台: http://127.0.0.1:${port}/${consoleReady ? "（首页直接进）" : "（未构建，先 npm run build）"}
📡 WebSocket: ws://${HOST}:${port}/ws
🏥 健康检查: http://${HOST}:${port}/health
            `);
            // 组网在主服务起来之后才启动：它是可选的，任何配置问题都只跳过组网，
            // 不阻断机器人接消息。角色由 .env 的 NET_ROLE 决定（默认 off）。
            netBootstrap.start();

            // 工具与机器人：服务真的在监听后才起，避免启动期报错掩盖监听失败。
            // 两者都是可选能力，失败只打警告、不影响 API 本体。
            mcpManager.initTools();
            botManager.initBots();

            // 外部扩展包：放在最后启动，不阻塞任何核心能力。
            // 没装包时 startAll() 立刻返回空数组；某个包坏了也只记警告。
            const extensionHost = new extensionHostModule.ExtensionHost({
                rootDir: require("path").join(kirariHomeDir, "extensions"),
            });
            extensionHostModule.setExtensionHost(extensionHost);
            extensionHost
                .startAll()
                .then((list) => {
                    if (!list.length) console.log("[ext] 暂无已启动的扩展包");
                })
                .catch((e) => console.warn("[ext] 扩展扫描失败（已忽略）:", e?.message || e));
            // B站生物钟：按作息自己醒来刷 B站（需 enabled + autoBrowse 双开；默认不动）
            try {
                require("./services/biliBiolock").start();
            } catch (e) {
                console.warn("[biolock] 启动失败（已忽略）:", e?.message || e);
            }
        });
    }

    startServer();
    // ── 在场感：她的主动搭话 ──────────────────────────────────────
    // runner：按目的机制提示词由共享 AgentRunner 收尾单轮 final（无工具的主动短消息），
    // 生成后回发主人 QQ 私聊。模型回 SKIP = 这轮不说（比硬找话好）。
    // 身份边界：状态按 uid 分键；回发只走 pushToOwnerPrivate（主人专属通道）。
    presenceSchedule.setPresenceRunner(async ({ prompt, uid }) => {
        const connectionAiContext = require("./ai/connectionAiContext");
        const sessionManager = require("./session/sessionManager");
        const localSession = require("./session/localSession");
        const ownerIdentity = require("./services/ownerIdentity");
        const { buildConversationContext, loadOwnerLocalTurns } = require("./services/conversationContext");
        const { runProactiveTurn } = require("./services/proactiveRunner");
        const modelConfigFile = require("./services/modelConfigFile");
        let ctx = null;
        try {
            ctx = await connectionAiContext.createConnectionAiContext(uid);
            // uid 不能证明本地会话身份；只有 localSession 真源 + ownerIdentity 双重确认后才读私聊历史。
            const localSessionId = String(localSession.currentSessionIdSync?.() || "").trim();
            const ownerLocal = !!localSessionId && ownerIdentity.isOwnerLocalSession(localSessionId);
            const { environment } = require("./environment");
            const { stillAppropriate } = require("./ownerState");
            const { currentBehavior } = require("./db/dbStorage");
            const { decideOutreach } = require("./services/presence/presencePolicy");
            // 主动搭话固定走 pushToOwnerPrivate（主人专属私聊通道），目标身份就是主人私聊；
            // ownerLocal 只决定能否读取本机桌面私聊历史，不改变投递对象。
            const audience = { isOwner: true, isGroup: false };
            const initialVerdict = decideOutreach({
                event: { source: "presence", kind: "presence-runner", privacy: "owner-private" },
                audience, ...presenceSchedule.presenceDecisionContext(uid, Date.now()), deviceQuiet: environment.quiet,
            });
            if (!initialVerdict.allowed) return false;
            const parentSessionId = ownerLocal ? localSessionId : undefined;
            const scene = { kind: ownerLocal ? "local" : "background", isOwner: ownerLocal };
            const recentTurns = await loadOwnerLocalTurns({
                sessionId: localSessionId, localSessionId, scene: { ...scene, trustedLocal: ownerLocal, chatType: "local" }, ownerLocalSession: ownerLocal, limit: 6,
            }, (id, limit) => sessionManager.getSessionMessages(id, limit));
            const care = new (require("./care").Care)(kirariHomeDir);
            const loadHistory = (limit) => ownerLocal ? sessionManager.getSessionMessages(localSessionId, limit) : Promise.resolve([]);
            const history = await loadHistory(500);
            const ownerProfile = ownerLocal
                ? await require("./services/memory").ownerProfile()
                : [];
            const decision = care.decide(history, Date.now(), ownerProfile,
                settings => environment.ownerState(history, { settings, behavior: currentBehavior(), ownerLocal: ownerLocal }));
            const baseline = decision.baseline;
            const careBlocked = decision.blocked ? (decision.state.reason || true) : false;
            const preMoodVerdict = decideOutreach({
                event: { source: "presence", kind: "presence-runner", privacy: "owner-private" },
                audience, ...presenceSchedule.presenceDecisionContext(uid, Date.now()),
                deviceQuiet: environment.quiet,
                ownerQuiet: baseline.ownerQuiet,
                careBlocked,
            });
            if (!preMoodVerdict.allowed) return false;
            const analysis = require("./ai/analysisModel").analysisModel(decision.state.analysisModel, uid) || ctx;
            const mood = decision.state.gentle && decision.state.semanticMood
                ? decision.cachedMood || await require("./ai/memoryJudge").judgeMood(analysis, history) : "";
            const state = environment.ownerState(history, { settings: decision.state, mood, behavior: currentBehavior(), ownerLocal: ownerLocal });
            const hintContext = {
                audience, ...presenceSchedule.presenceDecisionContext(uid, Date.now()),
                deviceQuiet: environment.quiet,
                ownerQuiet: state.ownerQuiet,
                moodQuiet: mood === "quiet",
                careBlocked,
            };
            const verdict = decideOutreach({
                event: { source: "presence", kind: "presence-runner", privacy: "owner-private" },
                ...hintContext,
            });
            if (!verdict.allowed || state.blocked) return false;
            const contactStyle = state.contactStyle + (decision.brief ? "\n主人偏好简短关心，只说一句。" : "");
            const inferred = !state.allowImplicit ? "" : await decision.infer(
                evidence => require("./ai/memoryJudge").judgeFollowUp(analysis, evidence),
                require("./services/memory").isSensitive,
                async id => ownerLocal && ownerIdentity.isOwnerLocalSession(id) ? sessionManager.getSessionMessages(id, 500) : [],
            );
            const relationOwner = ownerIdentity.getOwnerKey();
            const companion = !inferred && !decision.prompt && state.allowImplicit && ownerLocal && relationOwner
                ? require("./relationship").companionTopic(require("./db/dbStorage").getDb(), history) : undefined;
            const extensionHint = !companion && !inferred && state.allowEventHint && !decision.prompt && ownerLocal
                ? environment.hint(recentTurns, Date.now(), hintContext, require("./extensions/resourceLibrary").resourceHints(kirariHomeDir)) : undefined;
            const occurredAt = Date.now();
            const conversationContext = buildConversationContext({
                sessionId: "presence:" + String(uid),
                parentSessionId,
                actor: ownerLocal ? { id: ownerIdentity.getOwnerKey(), role: "owner" } : undefined,
                scene,
                trigger: { kind: "proactive", source: "presence", occurredAt },
                request: prompt,
                recentTurns,
            });
            const profile = modelConfigFile.getAgentProfile();
            const completion = await runProactiveTurn({
                context: {
                    ...conversationContext,
                    messages: [{
                        role: "system",
                        content: require("./services/reply/persona").buildPersonaBlock(getBasePersona()) + require("./services/reply/charter").buildCharter() + "\n\n请只输出你要说的话本身（一到两句，口语化）。如果实在没话说，只输出 SKIP 三个字母。\n不要 JSON、不要引号、不要解释、不要提到内部机制。" + contactStyle + inferred + decision.prompt + (companion?.prompt || "") + (extensionHint?.prompt || ""),
                    }],
                },
                profile,
                model: ctx.model,
                complete: ({ messages, model }) => ctx.openai.chat.completions.create({
                    model,
                    messages,
                    max_tokens: 200,
                    temperature: 0.9,
                }),
            });
            const text = (completion.choices?.[0]?.message?.content || "").trim();
            if (!text || /^SKIP$/i.test(text)) {
                companion?.defer();
                console.log("[presence] 她决定这轮不说话（SKIP）uid=" + uid);
                return false;
            }
            const speech = text.replace(/^["「『](.*).["」』]$/u, "$1").trim();
            if (!speech) return false;
            // 回发主人私聊（pushToOwnerPrivate 只服务主人，客人任务绝不误投）
            const { getOwnerKey } = require("./services/ownerIdentity");
            const ownerKey = getOwnerKey();
            if (!ownerKey) {
                console.warn("[presence] 查不到本机主人，这轮搭话放弃");
                return false;
            }
            const fresh = await loadHistory(500);
            if (ownerLocal && localSession.currentSessionIdSync() !== localSessionId) return false;
            const updated = environment.ownerState(fresh, { settings: decision.state, mood, behavior: currentBehavior(), ownerLocal: ownerLocal });
            if (!stillAppropriate(state, updated, !!inferred || !!companion, !!extensionHint)) return false;
            const finalVerdict = decideOutreach({
                event: { source: "presence", kind: "presence-delivery", privacy: "owner-private" },
                audience, ...presenceSchedule.presenceDecisionContext(uid, Date.now()),
                deviceQuiet: environment.quiet,
                ownerQuiet: updated.ownerQuiet,
                moodQuiet: mood === "quiet",
                careBlocked: decision.blocked ? (decision.state.reason || true) : false,
            });
            if (!finalVerdict.allowed) return false;
            const sendCompanion = () => {
              if (companion && relationOwner !== ownerIdentity.getOwnerKey()) return false;
                if (extensionHint && !extensionHint.consume()) return false;
                return botManager.pushToOwnerPrivate(ownerKey, speech, { waitForAdapter: true, care: true });
            };
            return await decision.deliver(fresh, () => companion ? companion.deliver(speech, sendCompanion) : sendCompanion());
        } catch (e) {
            console.warn("[presence] 主动搭话生成失败:", e?.message || e);
            return false;
        } finally {
            if (ctx) {
                try { connectionAiContext.cleanupConnectionAiContext(ctx); } catch { /* 忽略 */ }
            }
        }
    });
presenceSchedule.setFocusProvider(() => false); // 专注模式第二版接控制台设置
presenceSchedule.setQuietProvider(() => require("./environment").environment.quiet);
const routineCare = new (require("./care").Care)(kirariHomeDir);
setInterval(() => {
  try { routineCare.sampleScene(require("./environment").environment.scene()); }
  catch { console.warn("[care] 场景统计暂不可用"); }
}, 300000).unref();

    // 先停用旧账户的自动任务，再补齐唯一主人的任务。
    const { OWNER_UID, retireLegacyAutomaticJobs } = require("./services/ownerAutomaticJobs");
    try {
        retireLegacyAutomaticJobs();
    } catch (e) {
        // 扫描器仍会拦截旧自动任务。
        console.warn("[sched] 停用旧自动任务失败:", e?.message || e);
    }
    void briefSchedule.ensureJobs()
      .catch((e) => console.warn("[brief] 初始化简报任务失败:", e?.message || e));
    try {
        presenceSchedule.ensureJob(OWNER_UID);
    } catch (e) {
        console.warn("[presence] 初始化 tick 任务失败:", e?.message || e);
    }
    // 阶段 C：持久化定时任务调度器（提醒落库、重启补跑不丢；阶段 E 起也负责简报）。
    scheduledJobsService.start();
    // 回收闲置的 AI 上下文（HTTP 接入没有连接概念，靠空闲超时释放）。
    // 定时器已 unref，不会阻止进程退出。
    contextPool.startIdleSweeper();

    // 退出时释放所有上下文，避免 OpenAI 客户端的连接池悬挂。
    const shutdown = () => {
        console.log("[exit] 正在释放资源…");
        // 先退组网：主机退出后其他设备会自动转为独立工作（组网铁律：不留半死状态）
        netBootstrap.stop();
        botManager.stopAll();
        scheduledJobsService.stop();
        contextPool.invalidateAll();
        // 扩展包的子进程要主动收掉，否则会留孤儿进程
        extensionHostModule.getExtensionHost()?.dispose();
    };
    process.on("SIGINT", () => { shutdown(); process.exit(0); });
    process.on("SIGTERM", () => { shutdown(); process.exit(0); });
}

module.exports = { createServer };
