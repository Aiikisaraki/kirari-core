// Only host-owned labels enter prompts. No device IDs, raw errors or chat text are retained.
const { decideOutreach } = require('./services/presence/presencePolicy');
const network = /组网|节点|同步|掉线|重连|主机|设备/;
const topics = new Map([
    ["speech.tts", { match: /语音|朗读|音色|合成声音|tts/i, down: "语音合成进程异常", up: "语音合成进程已就绪，实际功能尚未验证" }],
    ["bili.explore", { match: /b站|哔哩哔哩|bilibili/i, down: "B站探索进程异常", up: "B站探索进程已就绪，实际功能尚未验证" }],
    ["leaf", { match: network, down: "本机与中心连接中断", up: "本机与中心已重新连接，不代表同步已完成" }],
    ["host", { match: network, down: "部分叶子节点离线", up: "当前已登记的叶子节点均在线，不代表同步已完成" }],
]);

class EnvironmentEvents {
    pending = new Map();
    link = "";
    offline;
    device = new Map();
    connecting = false;
    revision = 0;

    setDevice(signal, value) {
        if (this.device.get(signal) === value) return;
        this.device.set(signal, value);
        this.revision++;
    }

    get quiet() {
        return [...this.device.values()].some(Boolean);
    }

    observeNetwork(snap, now = Date.now()) {
        const role = snap?.role || "off";
        this.connecting = role === "leaf" && snap.leafStatus === "connecting";
        if (this.connecting && role === this.link) return;
        if (role !== this.link) {
            this.clear(this.link);
            this.link = role;
            this.offline = undefined;
        }
        let down;
        if (role === "host" && snap.members?.length) down = snap.members.some(m => !m.online);
        else if (role === "leaf" && ["connected", "fallback"].includes(snap.leafStatus || "")) down = snap.leafStatus === "fallback";
        else {
            this.clear(role);
            this.offline = undefined;
            return;
        }
        // Initial snapshots establish a baseline, never a recovery notification.
        if (this.offline !== undefined && this.offline !== down) this.update(role, down, now);
        this.offline = down;
    }

    describe() {
        const flag = (key) => !this.device.has(key) ? "未知" : this.device.get(key) ? "是" : "否";
        const link = this.connecting ? "正在连接中心" : this.link === "off" ? "未组网" : this.offline === undefined ? "连接状态未知" :
            this.link === "leaf" ? (this.offline ? "中心连接中断" : "已连接中心") :
            (this.offline ? "有叶子离线" : "已登记叶子均在线");
        return "组网：" + link + "。专注：" + flag("focus") + "，锁屏：" + flag("locked") +
            "，系统休眠：" + flag("suspended") + "。未知表示没有可靠信号。不能据此推断主人是否空闲或心情。";
    }

    update(service, failed, now = Date.now()) {
        if (!topics.has(service)) return;
        const previous = this.pending.get(service);
        if (previous?.failed === failed) return;
        if (!failed && previous?.failed && now - previous.at < 60000) {
            this.pending.delete(service);
            return;
        }
        this.pending.set(service, {
            at: now, failed,
            event: { source: 'environment', kind: service + (failed ? ':down' : ':up'), privacy: 'owner-private' },
        });
    }

    clear(service) {
        this.pending.delete(service);
    }

    ownerSignal(turns, now = Date.now()) {
        let gentle = false;
        let emotionResolved = false;
        for (const turn of [...turns].reverse()) {
            if (turn.role !== "user" || !turn.at || turn.at > now ||
                now - turn.at >= 3600000 || typeof turn.content !== "string") continue;
            const text = turn.content.trim();
            if (/^(?:现在)?(?:可以(?:主动)?找我(?:聊天)?了?|可以(?:继续)?聊了|不用再?免打扰了)[。！!~～]*$/.test(text)) {
                return "";
            }
            if (/^(?:请|现在|我想静静[，, ]*)?(?:先|暂时)?(?:别打扰我?|不要打扰我?|别发消息|让我静静)[。！!~～]*$/.test(text)) return "quiet";
            if (/^(?:我)?(?:现在)?(?:好多了|没事了|已经缓过来了)[。！!~～]*$/.test(text)) emotionResolved = true;
            if (!emotionResolved && /^我(?:现在|今天)?(?:有点|很|好|太)?(?:累|难过|疲惫|焦虑|烦躁)(?:了|[，。！!]|$)/.test(text)) gentle = true;
        }
        return gentle ? "gentle" : "";
    }

    hint(turns, now = Date.now(), context) {
        // 统一隐私/勿扰闸门：缺身份、群聊、联系人、设备静默、专注或安静时段一律不提示。
        const verdict = decideOutreach({
            event: { source: 'environment', kind: 'environment', privacy: 'owner-private' },
            audience: context && context.audience,
            enabled: !context || context.enabled !== false,
            focus: !!context && context.focus === true,
            inQuietHours: !!context && context.inQuietHours === true,
            deviceQuiet: this.quiet,
            ownerQuiet: !!context && context.ownerQuiet === true,
            moodQuiet: !!context && context.moodQuiet === true,
            careBlocked: context ? context.careBlocked : undefined,
        });
        if (!verdict.allowed) return;
        const user = turns.filter(t => t.role === "user" && typeof t.content === "string")
            .slice(-3).map(t => t.content).join(" ");
        for (const [service, event] of this.pending) {
            if (now - event.at >= 3600000) {
                this.pending.delete(service);
                continue;
            }
            if (service === "leaf" && this.connecting) continue;
            const topic = topics.get(service);
            if (now - event.at < 60000 || !topic.match.test(user)) continue;
            const revision = this.revision;
            return {
                prompt: "\n内部参考：" + (event.failed ? topic.down : topic.up) +
                    "。仅在主人仍需要这项功能且告知有帮助时自然提及。若主人表达疲惫、难过或不希望被打扰，优先尊重当下意愿，不必谈设备。不要猜测情绪或泄露技术细节，可以输出 SKIP。",
                consume: () => {
                    if ((service === "leaf" && this.connecting) || revision !== this.revision || this.pending.get(service) !== event || Date.now() - event.at >= 3600000) return false;
                    this.pending.delete(service);
                    return true;
                },
            };
        }
    }
}

const environment = new EnvironmentEvents();

module.exports = { EnvironmentEvents, environment };
