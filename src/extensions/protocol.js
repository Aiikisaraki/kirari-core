// Generated from kirari-agent/src/extensionProtocol.ts. Do not edit.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ExtensionRecovery = exports.ChannelBridge = exports.ExtensionManifestError = exports.ALLOWED_PERMISSIONS = exports.EXTENSION_METHODS = exports.RESOURCE_KINDS = exports.EXTENSION_API_VERSION = void 0;
exports.parseManifest = parseManifest;
exports.validateHello = validateHello;
exports.validateCapabilityList = validateCapabilityList;
exports.inspectResources = inspectResources;
exports.hasChannel = hasChannel;
exports.serviceProbe = serviceProbe;
exports.checkBindings = checkBindings;
exports.capabilitySignature = capabilitySignature;
exports.monitorExtension = monitorExtension;
/** 宿主支持的扩展包 API 版本。破坏性变更时 +1。 */
exports.EXTENSION_API_VERSION = 1;
/**
 * 扩展包向宿主申报的一项贡献。
 * 宿主不会因为不认识某个 type 就拒绝加载整包 —— 未知贡献忽略即可，
 * 这样新包可以用上老宿主还不支持的贡献，而不至于完全不可用。
 */
exports.RESOURCE_KINDS = ["skill", "mcp", "persona", "memory", "event", "behavior"];
/**
 * JSON-RPC 方法名（写死，便于文档、测试与向后兼容判断）。
 *
 * 注意这里**没有**任何业务方法：宿主只调下面这些通用动词，
 * 具体能力通过 serviceId / capabilityName 参数表达。
 */
exports.EXTENSION_METHODS = {
    /** host → sidecar：握手 */
    hello: "host.hello",
    /** host → sidecar：存活探测 */
    ping: "host.ping",
    /** host → sidecar：优雅退出 */
    dispose: "host.dispose",
    /** host → sidecar：调用某个服务的方法 { serviceId, method, params } */
    serviceCall: "service.call",
    /** host → sidecar：调用某个能力 { name, args } */
    capabilityCall: "capability.call",
    /** host → sidecar：拉取能力清单（含参数 schema） */
    capabilityList: "capability.list",
    /** sidecar → host：事件通知 { type, payload } */
    event: "host.event",
    channelReady: "channel.ready",
    channelReply: "channel.reply",
    /** host → sidecar：某项设置已更新 { settingsId, values }（无需应答） */
    settingsChanged: "settings.changed",
};
const ID_RE = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
/** 服务/能力 id 用点分层：speech.tts、speech.tts.chinese 之类 */
const CONTRIBUTION_ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
exports.ALLOWED_PERMISSIONS = [
    "network",
    "filesystem:models",
    "filesystem:data",
    "microphone",
    "camera",
    "channel:message",
];
const ALLOWED_CONTRIBUTIONS = ["service", "capability", "settings", "channel", "resource"];
/** 校验失败时抛这个，调用方据此给用户一句人话。 */
class ExtensionManifestError extends Error {
    constructor(message) {
        super(message);
        this.name = "ExtensionManifestError";
    }
}
exports.ExtensionManifestError = ExtensionManifestError;
function asString(v, field) {
    if (typeof v !== "string" || !v.trim()) {
        throw new ExtensionManifestError("字段 " + field + " 必须是非空字符串");
    }
    return v.trim();
}
function parseContributions(raw) {
    if (raw === undefined)
        return [];
    if (!Array.isArray(raw)) {
        throw new ExtensionManifestError("字段 contributions 必须是数组");
    }
    const out = [];
    const seen = new Set();
    let resourceCount = 0;
    for (const item of raw) {
        if (!item || typeof item !== "object" || Array.isArray(item))
            continue;
        const c = item;
        const type = String(c.type || "");
        // 未知贡献：忽略，不拒绝整包
        if (!ALLOWED_CONTRIBUTIONS.includes(type))
            continue;
        const id = asString(c.id, type + ".id");
        if (!CONTRIBUTION_ID_RE.test(id)) {
            throw new ExtensionManifestError("贡献 id 不合法：" + id);
        }
        if (type === "capability" && !/^[a-z0-9_-]{1,64}$/.test(id)) {
            throw new ExtensionManifestError("工具 id 仅支持 1 到 64 位小写字母、数字、下划线和连字符");
        }
        const key = type + "/" + id;
        if (seen.has(key))
            throw new ExtensionManifestError("重复贡献 " + key);
        seen.add(key);
        const title = typeof c.title === "string" && c.title.trim() ? c.title.trim() : id;
        const description = typeof c.description === "string" ? c.description : undefined;
        if (type === "resource") {
            if (++resourceCount > 256)
                throw new ExtensionManifestError("单包资源上限为 256 项");
            const kind = asString(c.kind, "resource.kind");
            if (!exports.RESOURCE_KINDS.includes(kind))
                throw new ExtensionManifestError("未知资源类型");
            const file = asString(c.file, "resource.file");
            const parts = file.split("/");
            if (parts[0] !== "resources" || parts.length < 2 ||
                parts.some(part => !part || /[\\:\x00-\x1f]|[. ]$/.test(part))) {
                throw new ExtensionManifestError("资源文件必须位于包内 resources 目录");
            }
            const requires = c.requires === undefined ? [] : c.requires;
            if (!Array.isArray(requires) || requires.some(id => typeof id !== "string" || !CONTRIBUTION_ID_RE.test(id))) {
                throw new ExtensionManifestError("资源依赖必须是包内资源 ID 数组");
            }
            out.push({ type, id, kind, file, title, requires: [...new Set(requires)] });
        }
        else if (type === "service")
            out.push({ type: "service", id, title, description });
        else if (type === "channel")
            out.push({ type: "channel", id, title, description });
        else if (type === "capability") {
            if (c.parameters !== undefined && (!c.parameters || typeof c.parameters !== "object" || Array.isArray(c.parameters))) {
                throw new ExtensionManifestError("工具参数必须为对象");
            }
            out.push({
                type: "capability",
                id,
                title,
                description,
                parameters: c.parameters && typeof c.parameters === "object" && !Array.isArray(c.parameters)
                    ? c.parameters
                    : undefined,
            });
        }
        else {
            out.push({
                type: "settings",
                id,
                title,
                description,
                schema: c.schema && typeof c.schema === "object" && !Array.isArray(c.schema)
                    ? c.schema
                    : undefined,
            });
        }
    }
    return out;
}
/**
 * 把任意 JSON 校验成 ExtensionManifest。
 * 不因未知字段报错（向前兼容：新包可以带宿主还不认识的提示字段）。
 */
function parseManifest(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ExtensionManifestError("manifest 必须是 JSON 对象");
    }
    const m = raw;
    const id = asString(m.id, "id");
    if (!ID_RE.test(id)) {
        throw new ExtensionManifestError("扩展包 id 不合法：" + id + "（应为反向域名风格小写标识）");
    }
    const name = asString(m.name, "name");
    const version = asString(m.version, "version");
    if (!VERSION_RE.test(version)) {
        throw new ExtensionManifestError("版本号不是 semver：" + version);
    }
    const apiVersion = m.apiVersion;
    if (typeof apiVersion !== "number" || !Number.isSafeInteger(apiVersion) || apiVersion < 1) {
        throw new ExtensionManifestError("字段 apiVersion 必须是正整数");
    }
    if (apiVersion > exports.EXTENSION_API_VERSION) {
        throw new ExtensionManifestError("扩展包要求 API v" + apiVersion + "，当前宿主只支持到 v" + exports.EXTENSION_API_VERSION + "，请升级宿主");
    }
    const engineRaw = m.engine;
    if (!engineRaw || typeof engineRaw !== "object" || Array.isArray(engineRaw)) {
        throw new ExtensionManifestError("字段 engine 必须是对象");
    }
    const e = engineRaw;
    if (e.runtime !== "sidecar") {
        throw new ExtensionManifestError("不支持的 runtime：" + String(e.runtime) + "（目前只有 sidecar）");
    }
    if (e.protocol !== "jsonrpc-stdio@1") {
        throw new ExtensionManifestError("不支持的协议：" + String(e.protocol) + "（目前只有 jsonrpc-stdio@1）");
    }
    let launch;
    if (e.launch !== undefined) {
        if (e.launch !== "host-node" && e.launch !== "binary") {
            throw new ExtensionManifestError("不支持的 launch：" + String(e.launch) + "（只有 host-node / binary）");
        }
        launch = e.launch;
    }
    const command = asString(e.command, "engine.command");
    if (/^(?:[A-Za-z]:|[\\/])/.test(command) || command.includes("..") || command.includes("\0")) {
        throw new ExtensionManifestError("engine.command 只允许扩展包目录内的相对路径");
    }
    if (e.args !== undefined && (!Array.isArray(e.args) || e.args.some(a => typeof a !== "string"))) {
        throw new ExtensionManifestError("engine.args 必须是字符串数组");
    }
    const args = e.args;
    let env;
    if (e.env && typeof e.env === "object" && !Array.isArray(e.env)) {
        env = {};
        for (const [k, v] of Object.entries(e.env)) {
            // 只允许扩展包自己的键；宿主关键变量一律不让改
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
                continue;
            if (/^(PATH|NODE_OPTIONS|ELECTRON|LD_|DYLD_|__proto__)/i.test(k))
                continue;
            env[k] = String(v);
        }
    }
    const rawTimeout = Number(e.requestTimeoutMs);
    const requestTimeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : undefined;
    const rawIdle = Number(e.idleTimeoutMs);
    const idleTimeoutMs = Number.isFinite(rawIdle) && rawIdle > 0 ? rawIdle : undefined;
    if (m.permissions !== undefined && (!Array.isArray(m.permissions) ||
        m.permissions.some(p => !exports.ALLOWED_PERMISSIONS.includes(p)))) {
        throw new ExtensionManifestError("权限声明无效或包含未知权限");
    }
    const permissions = m.permissions;
    const resRaw = m.resources;
    let resources;
    if (resRaw && typeof resRaw === "object" && !Array.isArray(resRaw)) {
        const r = resRaw;
        const ram = Number(r.minRamMb);
        resources = {
            minRamMb: Number.isFinite(ram) ? ram : undefined,
            gpuRecommended: r.gpuRecommended === true,
        };
    }
    return {
        id,
        name,
        version,
        apiVersion,
        description: typeof m.description === "string" ? m.description : undefined,
        engine: {
            runtime: "sidecar",
            protocol: "jsonrpc-stdio@1",
            launch,
            command,
            args,
            env,
            requestTimeoutMs,
            idleTimeoutMs,
        },
        contributions: parseContributions(m.contributions),
        permissions,
        resources,
    };
}
/** v1 兼容早期空应答与 pack/api 别名。已声明的身份和版本必须一致。 */
function validateHello(manifest, result) {
    if (!result || typeof result !== "object" || Array.isArray(result))
        throw new Error("握手应答无效");
    const reply = result;
    if (reply.ok !== undefined && reply.ok !== true)
        throw new Error("扩展拒绝握手");
    for (const key of ["packId", "pack"]) {
        if (key in reply && reply[key] !== manifest.id)
            throw new Error("握手扩展 ID 不一致");
    }
    for (const key of ["apiVersion", "api"]) {
        if (key in reply && reply[key] !== manifest.apiVersion)
            throw new Error("握手 API 版本不一致");
    }
}
/** 运行时只可发布清单中同名的工具，清单中的说明和参数优先。 */
function validateCapabilityList(manifest, result) {
    const list = result?.capabilities;
    if (!Array.isArray(list))
        throw new Error("工具清单应答无效");
    const declared = new Map(manifest.contributions.filter(c => c.type === "capability").map(c => [c.id, c]));
    if (list.length !== declared.size)
        throw new Error("工具清单与声明数量不一致");
    return list.map(item => {
        const name = item?.name;
        const contribution = declared.get(name);
        if (!contribution)
            throw new Error("工具名无效、未声明或重复");
        declared.delete(name);
        const parameters = contribution.parameters ?? item.parameters;
        if (parameters !== undefined && (!parameters || typeof parameters !== "object" || Array.isArray(parameters))) {
            throw new Error("工具参数格式无效");
        }
        return { name, parameters, description: contribution.description ??
                (typeof item.description === "string" ? item.description : contribution.title) };
    });
}
/** 只返回声明元数据。依赖按包解析，绝不从主人配置或其他包隐式补齐。 */
function inspectResources(manifest, duplicate, exists) {
    const resources = manifest.contributions.filter(c => c.type === "resource");
    const byId = new Map(resources.map(r => [r.id, r]));
    const states = new Map();
    function check(id) {
        if (duplicate)
            return "扩展 ID 重复";
        const item = byId.get(id);
        if (!item)
            return "缺少包内依赖";
        if (states.has(id))
            return states.get(id);
        states.set(id, "循环依赖");
        let reason = "";
        for (const dep of item.requires) {
            reason = check(dep);
            if (reason)
                break;
        }
        if (!reason && !exists(item.file))
            reason = "文件缺失或路径不可用";
        states.set(id, reason);
        return reason;
    }
    return resources.map(item => ({
        key: manifest.id + "/resource/" + item.id, title: item.title, kind: item.kind,
        requires: item.requires, reason: check(item.id),
    }));
}
function hasChannel(manifest) {
    return !!manifest.permissions?.includes("channel:message") && manifest.contributions.some(c => c.type === "channel");
}
class ChannelBridge {
    seen = new Set();
    busy = new Set();
    manifest;
    constructor(manifest) { this.manifest = manifest; }
    async receive(payload, respond, reply) {
        if (!this.manifest.permissions?.includes("channel:message") || !payload || typeof payload !== "object")
            return false;
        const { channelId, senderId, messageId, text } = payload;
        if (Object.keys(payload).length !== 4 || !this.manifest.contributions.some(c => c.type === "channel" && c.id === channelId)
            || ![messageId, senderId].every(id => typeof id === "string" && /^[a-zA-Z0-9._-]{1,128}$/.test(id))
            || typeof text !== "string" || !text.trim() || text.length > 4096)
            return false;
        const adapterId = "ext:" + this.manifest.id + ":" + channelId;
        const contact = adapterId + ":" + senderId;
        const key = contact + ":" + messageId;
        if (this.seen.has(key) || this.busy.has(contact) || this.busy.size >= 4)
            return false;
        this.busy.add(contact);
        this.seen.add(key);
        if (this.seen.size > 1024)
            this.seen.delete(this.seen.values().next().value);
        try {
            const speech = await respond({ adapterId, senderId: contact, text });
            if (!speech?.trim() || speech.length > 8192)
                return false;
            const ack = await reply({ channelId, senderId, messageId, text: speech });
            return ack?.messageId === messageId;
        }
        finally {
            this.busy.delete(contact);
        }
    }
}
exports.ChannelBridge = ChannelBridge;
// 仅协商过的服务允许只读检查。探测绑定本次握手，不调用会唤醒进程的服务代理。
const healthLabels = new Map([
    ["local", "本地模型文件已发现，推理未验证"],
    ["online", "在线配置已填写，连接与鉴权未验证"],
    ["external", "服务接口响应正常，外部连接与登录未验证"],
    ["disabled", "功能已关闭"],
    ["missing", "缺少本地模型或音色库"],
    ["incomplete", "在线配置不完整或地址无效"],
    ["dependency", "缺少本地运行依赖"],
]);
function serviceProbe(hello, request) {
    const ids = hello?.serviceChecks;
    const inFlight = new Map();
    return (serviceId) => {
        if (!Array.isArray(ids) || !ids.includes(serviceId))
            return Promise.resolve("扩展未声明自检支持");
        const pending = inFlight.get(serviceId);
        if (pending)
            return pending;
        const check = Promise.resolve().then(() => request(exports.EXTENSION_METHODS.serviceCall, { serviceId, method: "health", params: { args: [] } }, 2000))
            .then(raw => {
            const result = raw;
            if (result?.serviceId !== serviceId || typeof result.status !== "string")
                return "自检响应无效";
            return healthLabels.get(result.status) ?? "自检响应无效";
        }).catch(() => "自检失败或超时").finally(() => inFlight.delete(serviceId));
        inFlight.set(serviceId, check);
        return check;
    };
}
async function checkBindings(services, resolve) {
    return Promise.all(services.map(async (service) => {
        let health = "未检查";
        if (service.provider && service.state === "running" && !service.reasons.length) {
            const probe = resolve(service.provider);
            if (probe) {
                health = await probe(service.key.slice("service/".length));
                if (resolve(service.provider) !== probe)
                    health = "进程已变更，请刷新";
            }
        }
        return { ...service, health };
    }));
}
// 只恢复已注册的实例，不重放业务请求。稳定运行一分钟才清空短期崩溃次数。
class ExtensionRecovery {
    retry;
    timer;
    attempts = 0;
    stableSince;
    phase = "ready";
    delays = [1000, 3000, 10000];
    enable(retry) {
        this.retry = retry;
        this.started();
    }
    get status() {
        if (this.phase === "exhausted")
            return "自动恢复已暂停，请检查配置并手动重启";
        if (this.phase === "ready")
            return "";
        return (this.phase === "waiting" ? "等待自动恢复" : "正在自动恢复") +
            "（" + this.attempts + "/" + this.delays.length + "）";
    }
    started() {
        this.stableSince = Date.now();
        this.phase = "ready";
    }
    sleep() { this.stableSince = undefined; }
    failed() {
        const retry = this.retry;
        if (!retry || this.phase !== "ready")
            return;
        if (this.stableSince !== undefined && Date.now() - this.stableSince >= 60000)
            this.attempts = 0;
        this.stableSince = undefined;
        const delay = this.delays[this.attempts];
        if (delay === undefined) {
            this.phase = "exhausted";
            return;
        }
        this.attempts++;
        this.phase = "waiting";
        this.timer = setTimeout(async () => {
            if (this.retry !== retry)
                return;
            this.phase = "retrying";
            try {
                await retry();
                if (this.retry === retry && this.phase === "retrying")
                    this.started();
            }
            catch {
                if (this.retry !== retry)
                    return;
                this.phase = "ready";
                this.failed();
            }
        }, delay);
        this.timer.unref?.();
    }
    cancel() {
        clearTimeout(this.timer);
        this.retry = undefined;
        this.phase = "ready";
    }
}
exports.ExtensionRecovery = ExtensionRecovery;
// 已注册的工具会保留原调用代理。重启后若接口变化，必须由宿主完整重载。
function capabilitySignature(tools) {
    return JSON.stringify([...tools].sort((a, b) => a.name.localeCompare(b.name)));
}
// 仅检查主动声明 heartbeat 的进程。心跳不刷新业务闲置计时。
function monitorExtension(hello, busy, ping, hung) {
    if (hello?.heartbeat !== true)
        return () => { };
    let cancelled = false;
    let misses = 0;
    let timer;
    function schedule() {
        timer = setTimeout(async () => {
            if (!busy()) {
                try {
                    const result = await ping();
                    misses = result?.ok === true ? 0 : misses + 1;
                }
                catch {
                    misses++;
                }
            }
            else
                misses = 0;
            if (cancelled)
                return;
            if (misses >= 2 && !busy())
                hung();
            else
                schedule();
        }, 15000);
        timer.unref?.();
    }
    schedule();
    return () => { cancelled = true; clearTimeout(timer); };
}
