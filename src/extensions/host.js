// Core 与桌宠通过独立子进程运行扩展，使用相同的清单与 JSON-RPC 契约。
// 修改协议请编辑 kirari-agent/src/extensionProtocol.ts 并重新生成两端产物。

const { environment } = require("../environment");
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const { EXTENSION_API_VERSION, ALLOWED_PERMISSIONS, parseManifest, validateHello,
  inspectResources, validateCapabilityList, monitorExtension, capabilitySignature, ExtensionRecovery, serviceProbe, checkBindings, hasChannel, ChannelBridge, EXTENSION_METHODS } = require('./protocol');
const { normalizeSettingsSchema, validateSettingsValues } = require('./settingsSchema');

function readSettingsFile(rootDir) {
  const file = path.join(rootDir, 'settings.json');
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error();
    for (const [packId, settings] of Object.entries(raw)) {
      if (!packId || !settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error();
      for (const [id, values] of Object.entries(settings)) {
        if (!id || !values || typeof values !== 'object' || Array.isArray(values)) throw new Error();
      }
    }
    return raw;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error('settings.json 无法读取或格式错误，请先修复设置文件');
  }
}

function readGrants(rootDir) {
  const grants = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(rootDir, "grants.json"), "utf8").replace(/^\uFEFF/, ""));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
    for (const [id, list] of Object.entries(raw)) {
      if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(id) || !Array.isArray(list) ||
        list.some(permission => !ALLOWED_PERMISSIONS.includes(permission))) throw new Error();
      grants.set(id, list);
    }
  } catch (error) {
    if ((error).code !== "ENOENT") throw new Error("grants.json 无法读取或格式错误，请修复授权配置");
  }
  return grants;
}

function missingPermissions(manifest, rootDir) {
  const required = manifest.permissions || [];
  if (!required.length) return [];
  const granted = readGrants(rootDir).get(manifest.id) || [];
  return required.filter(permission => !granted.includes(permission));
}

/** 扫描扩展目录（一层子目录，各自带 manifest.json）。 */
function discover(rootDir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(rootDir, entry.name);
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf-8'));
    } catch (error) {
      if (error.code !== "ENOENT") out.push({ manifest: { id: entry.name, name: entry.name }, dir, error: "清单不可读" });
      continue;
    }
    try {
      out.push({ manifest: parseManifest(raw), dir, error: null });
    } catch (e) {
      out.push({ manifest: { id: entry.name, name: entry.name, dir }, dir, error: e.message });
    }
  }
  return out;
}

/** 一个已加载的扩展包：持有 sidecar 进程与挂起的 JSON-RPC 请求。 */
class ExtensionProcess {
  constructor(item, logger, rootDir) {
    this.manifest = item.manifest;
    this.dir = item.dir;
    this.rootDir = rootDir || path.dirname(item.dir);
    this.log = logger || console;
    this.child = null;
    this.buffer = '';
    this.pending = new Map();
    this.seq = 0;
    this.idleTimer = null;
    this.disposed = false;
    this.recovery = new ExtensionRecovery();
    this.lastError = '';
  }

  get packId() {
    return this.manifest.id;
  }

  ensureStarted(timeoutMs = 10000, recovering = false) {
    if (!recovering && this.recovery.status) return Promise.reject(new Error(this.recovery.status));
    if (this.disposed) return Promise.reject(new Error('pack unloaded'));
    if (this.starting) return this.starting;
    if (this.child && !this.child.killed) return Promise.resolve();

    this.starting = new Promise((resolve, reject) => {
      const engine = this.manifest.engine;
      const commandPath = path.join(this.dir, engine.command);
      // 桌宠端约定 launch=host-node 时用宿主 Node 跑 JS；核心版本身就是 Node，
      // 直接用 process.execPath，与桌宠端行为一致（同一份扩展包两端都能跑）。
      const isHostNode = (engine.launch || 'binary') === 'host-node';
      const child = isHostNode
        ? spawn(process.execPath, [commandPath, ...(engine.args || [])], {
            cwd: this.dir,
            env: { ...process.env, ...(engine.env || {}) },
            stdio: 'pipe',
            windowsHide: true,
          })
        : spawn(commandPath, engine.args || [], {
            cwd: this.dir,
            env: { ...process.env, ...(engine.env || {}) },
            stdio: 'pipe',
            windowsHide: true,
          });

      child.stdout.setEncoding('utf-8');
      this.buffer = '';
      child.stdout.on('data', chunk => { if (this.child === child) this.onData(chunk); });
      child.stderr.setEncoding('utf-8');
      child.stderr.on('data', (chunk) => {
        const text = String(chunk).trim();
        if (text) this.log.warn('[ext:' + this.packId + '] ' + text);
      });
      child.on('exit', (code) => {
        if (this.child !== child) return;
        clearTimeout(this.idleTimer);
        this.endMonitor?.();
        this.lastError = 'unexpected exit';
        this.recovery.failed();
        this.onHealth?.(true);
        this.log.warn('[ext] ' + this.packId + ' exited code=' + code);
        this.failAll('extension process exited (' + this.packId + ')');
        this.child = null;
      });
      child.on('error', (err) => {
        if (this.child !== child) return;
        this.endMonitor?.();
        this.lastError = 'spawn failed';
        this.log.warn('[ext] ' + this.packId + ' spawn failed: ' + err.message);
        this.failAll('extension spawn failed (' + this.packId + ')');
        this.child = null;
        reject(err);
      });

      this.child = child;
      let settings = {};
      try {
        const store = readSettingsFile(this.rootDir);
        for (const c of this.manifest.contributions) {
          if (c.type !== 'settings' || !c.schema) continue;
          try {
            settings[c.id] = validateSettingsValues(
              normalizeSettingsSchema(c.schema), (store[this.packId] || {})[c.id] || {}, { partial: true },
            );
          } catch { /* 声明或旧值无效时不阻断启动，设置页会提示 */ }
        }
      } catch { /* settings.json 损坏不影响扩展启动 */ }
      this.request(EXTENSION_METHODS.hello, {
        apiVersion: this.manifest.apiVersion,
        hostName: 'kirari-core',
        hostVersion: require('../../package.json').version,
        userDataDir: this.dir,
        ...(Object.keys(settings).length ? { settings } : {}),
      }, timeoutMs)
        .then(async reply => {
          validateHello(this.manifest, reply);
          if (this.toolSignature !== undefined) {
            const result = await this.request(EXTENSION_METHODS.capabilityList, null, 10000);
            if (capabilitySignature(validateCapabilityList(this.manifest, result)) !== this.toolSignature)
              throw new Error("扩展工具接口已变化，请手动重启");
          }
          if (this.child !== child || this.disposed) throw new Error("扩展握手已取消");
          this.endMonitor?.();
          this.endMonitor = monitorExtension(reply, () => this.pending.size > 0,
            () => this.request(EXTENSION_METHODS.ping, null, 5000),
            () => { if (this.child === child && !this.disposed) child.kill("SIGKILL"); });
          this.probe = serviceProbe(reply, (method, params, timeout) => {
            if (this.child !== child || child.killed || this.disposed) throw new Error("进程已变更");
            return this.request(method, params, timeout);
          });
          if (this.onChannel && hasChannel(this.manifest)) this.notify(EXTENSION_METHODS.channelReady, {});
          this.recovery.started();
          this.idle = false;
          if (this.lastError) this.onHealth?.(false);
          this.lastError = "";
          this.touch();
          resolve();
        })
        .catch((e) => {
          if (this.child === child) this.stop();
          reject(e);
        });
    });
    this.starting = this.starting.catch(error => {
      if (!this.disposed) {
        this.lastError = "startup failed";
        this.recovery.failed();
        this.onHealth?.(true);
      }
      throw error;
    }).finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  onData(chunk) {
    this.buffer += chunk;
    let idx = this.buffer.indexOf('\n');
    while (idx >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) this.handleLine(line);
      idx = this.buffer.indexOf('\n');
    }
  }

  handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      this.log.warn('[ext:' + this.packId + '] non-JSON output ignored (log to stderr)');
      return;
    }
    if (msg?.method === EXTENSION_METHODS.event && msg.params?.type === 'channel.message') {
      this.onChannel?.(msg.params.payload);
      return;
    }
    if (typeof msg.id === 'number') {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) pending.reject(new Error(msg.error.message || 'extension error'));
      else pending.resolve(msg.result);
    }
  }

  request(method, params, timeoutMs) {
    if (!this.child) return Promise.reject(new Error('extension not ready (' + this.packId + ')'));
    const id = ++this.seq;
    const t = timeoutMs || this.manifest.engine.requestTimeoutMs || 20000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('call timeout (' + method + ')'));
      }, t);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? null }) + '\n');
    });
  }

  /** 单向通知；进程未启动时忽略（下次握手会带最新设置）。 */
  notify(method, params) {
    if (!this.child) return;
    try {
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params: params ?? null }) + '\n');
    } catch { /* 进程已退出，忽略 */ }
  }

  /** 空闲回收：一段时间没请求就把进程收掉，下次自动拉起。 */
  touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (hasChannel(this.manifest)) return;
    const idle = this.manifest.engine.idleTimeoutMs || 5 * 60 * 1000;
    this.idleTimer = setTimeout(() => { this.recovery.sleep(); this.idle = true; this.stop(); }, idle);
    if (this.idleTimer.unref) this.idleTimer.unref();
  }

  async callCapability(name, args) {
    await this.ensureStarted();
    this.touch();
    return this.request(EXTENSION_METHODS.capabilityCall, { name, args: args ?? null });
  }

  async callService(serviceId, method, params, timeoutMs) {
    await this.ensureStarted();
    this.touch();
    return this.request(EXTENSION_METHODS.serviceCall, { serviceId, method, params: params ?? null }, timeoutMs);
  }

  stop() {
    this.endMonitor?.();
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (!this.child) return;
    const child = this.child;
    this.child = null;
    try {
      child.stdin.end();
    } catch { /* already dead */ }
    setTimeout(() => {
      try { child.kill(); } catch { /* already dead */ }
    }, 1000);
    this.failAll('extension process closed (' + this.packId + ')');
  }

  failAll(reason) {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
      this.pending.delete(id);
    }
  }
}

/** 扩展宿主。服务按 id 存取；get() 取不到返回 null（调用方走原路径）。 */
class ExtensionHost {
  constructor({ rootDir, logger } = {}) {
    this.rootDir = rootDir;
    this.log = logger || console;
    /** serviceId -> ExtensionProcess。没有包时是空 Map，getService() 恒为 null。 */
    this.services = new Map();
    this.packs = new Map();
    this.startingPacks = new Map();
    this.changing = new Set();
    this.changes = environment;
    this.startupIssues = [];
  }

  async startAll(target, restart = false) {
    const found = discover(this.rootDir);
    if (!target) this.startupIssues.length = 0;
    if (target && found.filter(item => !item.error && item.manifest.id === target).length !== 1) {
      throw new Error("扩展不存在或 ID 重复");
    }
    const issues = target ? [] : this.startupIssues;
    let preferences;
    try {
      preferences = this.readPreferences();
    } catch {
      if (target) throw new Error("请检查 providers.json");
      issues.push("providers.json 无法读取或格式错误，已暂停启动扩展，请修复配置");
      return this.status();
    }
    const blocked = new Set();
    const providers = new Map();
    for (const item of found) {
      const id = item.manifest.id;
      const label = JSON.stringify(String(id).slice(0, 64));
      if (item.error) {
        issues.push(label + " 清单无效，请检查 manifest.json 和 API 版本");
      } else {
        if (!fs.existsSync(path.join(item.dir, item.manifest.engine.command))) {
          blocked.add(item);
          issues.push(label + " 缺少入口文件，请检查安装包");
          continue;
        }
        const keys = ["pack/" + id];
        for (const c of item.manifest.contributions) {
          if (c.type !== "service" && c.type !== "capability") continue;
          const key = c.type + "/" + c.id;
          const selected = preferences.get(key);
          if (selected && selected !== id) {
            // 进程按整包启动，不能只禁用包内的某一项贡献。
            blocked.add(item);
            continue;
          }
          keys.push(key);
        }
        for (const key of keys) {
          const previous = providers.get(key);
          if (previous) {
            blocked.add(previous);
            blocked.add(item);
            const reason = key.startsWith("pack/") ? "扩展 ID 重复" : "重复声明 " + JSON.stringify(key.slice(0, 96));
            issues.push(JSON.stringify(previous.manifest.id) + " 与 " + label + " " + reason + "，已阻止启动");
          } else {
            providers.set(key, item);
          }
        }
      }
    }
    for (const [key, selected] of preferences) {
      const provider = providers.get(key);
      if (!provider || blocked.has(provider)) {
        issues.push(key + " 指定的扩展 " + selected + " 不可用，已禁止自动替代");
      }
    }
    for (const item of found) {
      if (target && item.manifest.id !== target) continue;
      if (blocked.has(item)) {
        if (target) throw new Error("请先解决扩展冲突或检查入口文件");
        continue;
      }
      if (target && restart && !item.error) {
        if (missingPermissions(item.manifest, this.rootDir).length) throw new Error("授权不足，无法重启");
        this.stopPack(target);
      }
      const label = JSON.stringify(String(item.manifest.id).slice(0, 64));
      if (item.error) {
        this.log.warn('[ext] ' + item.manifest.id + ' unavailable: ' + item.error);
        continue;
      }
      if (this.packs.has(item.manifest.id) || this.startingPacks.has(item.manifest.id)) continue;
      if (item.manifest.contributions.some(c => c.type === 'service' && this.services.has(c.id))) {
        issues.push(label + " 服务已被运行中的扩展占用，已跳过");
        continue;
      }
      try {
        const missing = missingPermissions(item.manifest, this.rootDir);
        if (missing.length) {
          issues.push(label + " 缺少授权 " + missing.join(", "));
          continue;
        }
      } catch (error) {
        issues.push(label + " " + error.message);
        continue;
      }
    const proc = new ExtensionProcess(item, this.log, this.rootDir);
      this.startingPacks.set(proc.packId, proc);
      try {
        await proc.ensureStarted();
        if (proc.disposed) continue;
        if (item.manifest.contributions.some(c => c.type === "capability")) {
          const result = await proc.request(EXTENSION_METHODS.capabilityList, null);
          if (proc.disposed) continue;
          const tools = validateCapabilityList(item.manifest, result);
          proc.toolSignature = capabilitySignature(tools);
          const registry = require("../capabilities/registry");
          for (const tool of tools) {
            const count = registry.registerGlobal([{
              ...tool, provider: { source: "extension", providerId: proc.packId },
              execute: args => proc.callCapability(tool.name, args),
            }]);
            if (!count) throw new Error("工具名称冲突或无效 " + tool.name);
            proc.registeredTools = true;
          }
        }
        for (const c of item.manifest.contributions) {
          if (c.type === 'service') {
            this.services.set(c.id, proc);
          }
        }
        this.packs.set(proc.packId, proc);
        const bridge = new ChannelBridge(item.manifest);
        proc.onChannel = payload => {
          const child = proc.child;
          const current = () => child && !proc.starting && !child.killed && !proc.disposed && proc.child === child && this.packs.get(proc.packId) === proc;
          if (!current()) return;
          void bridge.receive(payload, msg => require("../bot/botManager").respondToChannel(msg),
            async response => current() ? proc.request(EXTENSION_METHODS.channelReply, response, 15000) : undefined)
            .catch(() => this.log.warn("[ext] 协议端消息处理失败 " + proc.packId));
        };
        if (hasChannel(item.manifest)) proc.notify(EXTENSION_METHODS.channelReady, {});
        proc.onHealth = failed => {
          for (const [key, owner] of this.services) {
            if (owner === proc) this.changes.update(key, failed);
          }
        };
        proc.recovery.enable(async () => {
          const found = discover(this.rootDir).filter(pack => !pack.error && pack.manifest.id === proc.packId);
          if (this.packs.get(proc.packId) !== proc || proc.disposed || found.length !== 1 ||
              found[0].dir !== item.dir || JSON.stringify(found[0].manifest) !== JSON.stringify(item.manifest) ||
              !this.inventory().packs.some(pack => pack.id === proc.packId && !pack.reasons.length) ||
              missingPermissions(item.manifest, this.rootDir).length) throw new Error("恢复条件已变化");
          await proc.ensureStarted(10000, true);
        });
        if (target && !restart) proc.onHealth(false);
        this.log.info('[ext] loaded ' + proc.packId + '@' + item.manifest.version);
      } catch (e) {
        if (proc.registeredTools) require("../capabilities/registry").unregisterExtension(proc.packId);
        proc.stop();
        if (proc.disposed) continue;
        issues.push(label + " 启动或注册失败，请检查运行环境和宿主日志");
        this.log.warn('[ext] ' + proc.packId + ' start failed: ' + e.message);
      } finally {
        if (this.startingPacks.get(proc.packId) === proc) this.startingPacks.delete(proc.packId);
      }
    }
    return this.status();
  }

  async controlPack(id, action) {
    if (typeof id !== "string" || !id || !["start", "stop", "restart"].includes(action)) {
      throw new Error("无效的扩展操作");
    }
    if (this.changing.has(id) || this.startingPacks.has(id)) throw new Error("扩展正在切换，请稍后重试");
    this.changing.add(id);
    try {
      const active = this.packs.has(id);
      if (action === "start" ? active : !active) throw new Error("状态已变化，请刷新");
      if (action === "stop") {
        this.stopPack(id);
        return;
      }
      await this.startAll(id, action === "restart");
      if (!this.packs.has(id)) throw new Error("启动失败，请检查授权、服务占用和宿主日志");
    } finally {
      this.changing.delete(id);
    }
  }

  async diagnose() {
    const report = this.inventory();
    const services = await checkBindings(report.services, id => {
      const proc = this.packs.get(id);
      return proc?.child && !proc.child.killed && !proc.disposed && !proc.starting ? proc.probe : undefined;
    });
    return { ...report, services };
  }

  inventory() {
    const found = discover(this.rootDir);
    const live = this.status();
    let choices;
    try { choices = this.readPreferences(); } catch { /* 保留运行状态，标记配置不可读 */ }
    const claims = new Map();
    for (const item of found) {
      if (item.error || !fs.existsSync(path.join(item.dir, item.manifest.engine.command))) continue;
      for (const c of item.manifest.contributions) {
        if (c.type !== "service" && c.type !== "capability") continue;
        const key = c.type + "/" + c.id;
        claims.set(key, (claims.get(key) || 0) + 1);
      }
    }
    const packs = found.map(({ manifest, dir, error }) => {
      const { id, name, version, contributions = [] } = manifest;
      const duplicate = found.filter(item => !item.error && item.manifest.id === id).length > 1;
      const resources = error ? [] : inspectResources(manifest, duplicate, file => {
          try {
              let current = dir;
              for (const part of file.split("/")) {
                  current = path.join(current, part);
                  if (fs.lstatSync(current).isSymbolicLink()) return false;
              }
              return fs.statSync(current).isFile();
          } catch { return false; }
      });
      const keys = contributions.map(c => c.type + "/" + c.id);
      const active = live.find(p => p.packId === id && this.packs.get(id)?.dir === dir);
      const reasons = [];
      if (error) reasons.push("清单无效");
      else {
        if (!fs.existsSync(path.join(dir, manifest.engine.command))) reasons.push("缺少入口文件");
        if (duplicate) reasons.push("扩展 ID 重复");
        try {
          const missing = missingPermissions(manifest, this.rootDir);
          if (missing.length) reasons.push("缺少授权 " + missing.join(", "));
          if (!choices) throw new Error("Invalid preferences");
          for (const key of keys) {
            const selected = choices.get(key);
            if (selected && selected !== id) reasons.push(key + " 已指定 " + selected);
            if (!selected && (claims.get(key) || 0) > 1) reasons.push(key + " 声明冲突，请选择提供者");
          }
        } catch {
          reasons.push("请检查授权和提供者配置");
        }
      }
      const state = !active ? "未启动" : active.error ? (this.packs.get(id)?.recovery.status || "异常") : active.idle ? "休眠" :
        active.running ? "运行中" : "未运行";
      return { id, name, version: error ? undefined : version, keys, resources, state, reasons, active: !!active };
    });
    // 以实际服务注册为准，配置变更或磁盘文件移除后旧进程可能仍在运行。
    const bindings = new Map([...this.services].map(([id, proc]) => ["service/" + id, proc.packId]));
    const keys = new Set([...bindings.keys(), ...packs.flatMap(pack => pack.keys), ...(choices?.keys() ?? [])]);
    const services = [...keys].filter(key => /^service\/[a-z0-9._-]+$/.test(key)).sort().map(key => {
        const selected = choices?.get(key) ?? null;
        const provider = bindings.get(key) ?? null;
        const active = live.find(item => item.packId === provider);
        const state = !provider ? "unbound" : !active ? "unknown" : active.error ? "error" :
            active.idle ? "idle" : active.running ? "running" : "stopped";
        const candidates = packs.filter(pack => pack.keys.includes(key) && (!selected || pack.id === selected));
        const reasons = new Set();
        const recovery = provider && this.packs.get(provider)?.recovery.status;
        if (recovery) reasons.add(recovery);
        if (!choices) reasons.add("提供者配置不可读");
        if (selected && !candidates.length) reasons.add("未发现指定提供者的服务声明");
        if (provider && selected && provider !== selected) reasons.add("当前绑定与指定提供者不一致");
        if (!provider) {
            for (const pack of candidates) for (const reason of pack.reasons) reasons.add(reason);
            if (!reasons.size) reasons.add("尚未绑定，请检查扩展启动状态");
        } else if (!packs.some(pack => pack.active && pack.id === provider && pack.keys.includes(key))) {
            reasons.add("当前绑定与磁盘清单不一致");
        }
        return { key, selected, provider, state, reasons: [...reasons] };
    });
    return { packs, services, issues: this.startupIssues };
  }

  readPreferences() {
    const preferences = new Map();
    const file = path.join(this.rootDir, "providers.json");
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid preferences");
      for (const [key, value] of Object.entries(raw)) {
        if (!/^(service|capability)\/[a-z0-9._-]+$/.test(key) ||
            typeof value !== "string" || !/^[a-z0-9][a-z0-9._-]{2,63}$/.test(value)) {
          throw new Error("Invalid provider");
        }
        preferences.set(key, value);
      }
    } catch (error) {
      if ((error).code !== "ENOENT") {
        throw new Error("无法读取 providers.json，请检查文件格式和权限");
      }
    }
    return preferences;
  }

  providerChoices() {
    const found = discover(this.rootDir);
    const choices = new Map();
    const preferences = this.readPreferences();
    const seen = new Set();
    const duplicates = new Set();
    for (const { manifest, error } of found) {
      if (error) continue;
      if (seen.has(manifest.id)) duplicates.add(manifest.id);
      seen.add(manifest.id);
    }
    for (const { manifest, dir, error } of found) {
      if (error || duplicates.has(manifest.id) || !fs.existsSync(path.join(dir, manifest.engine.command))) continue;
      for (const c of manifest.contributions) {
        if (c.type !== "service" && c.type !== "capability") continue;
        const key = c.type + "/" + c.id;
        if (!choices.has(key)) choices.set(key, new Set());
        choices.get(key).add(manifest.id);
      }
    }
    for (const key of preferences.keys()) if (!choices.has(key)) choices.set(key, new Set());
    return Array.from(choices, ([key, ids]) => ({
      key, candidates: [...ids].sort(), selected: preferences.get(key) || "",
    }));
  }

  chooseProvider(key, id) {
    const row = (this.providerChoices()).find(item => item.key === key);
    if (!row || typeof id !== "string" || (id && !row.candidates.includes(id))) {
      throw new Error("提供者已变化，请重新打开设置");
    }
    const preferences = this.readPreferences();
    if (id) preferences.set(key, id);
    else preferences.delete(key);
    this.writeConfig("providers.json", Object.fromEntries(preferences));
  }

  permissionChoices() {
    const grants = readGrants(this.rootDir);
    const packs = (discover(this.rootDir)).filter(item => !item.error);
    // 卸载或重复 ID 时仍可撤销历史授权，不能新增。
    const ids = new Set([...grants.keys(), ...packs.map(item => item.manifest.id)]);
    return [...ids].flatMap(id => {
      const matching = packs.filter(item => item.manifest.id === id);
      const permissions = matching.length === 1 ? matching[0].manifest.permissions || [] : [];
      const granted = grants.get(id) || [];
      return [...new Set([...permissions, ...granted])].map(permission => ({
        id, permission, granted: granted.includes(permission),
        requested: permissions.some(p => p === permission),
      }));
    });
  }

  setPermission(id, permission, allow) {
    const rows = this.permissionChoices();
    if (typeof allow !== "boolean" || !rows.some(row => row.id === id &&
      row.permission === permission && (!allow || row.requested))) throw new Error("无效的扩展权限");
    const grants = readGrants(this.rootDir);
    const next = new Set(grants.get(id));
    if (allow) next.add(permission);
    else next.delete(permission);
    if (next.size) grants.set(id, [...next]);
    else grants.delete(id);
    this.writeConfig("grants.json", Object.fromEntries(grants));
    const active = this.packs.get(id) || this.startingPacks.get(id);
    if (!allow && active?.manifest.permissions?.includes(permission)) {
      this.startupIssues.push(JSON.stringify(id) + " 已撤销授权 " + permission + "，扩展已停用");
      this.stopPack(id);
    }
  }

  /** 通用插件设置：按清单里的 settings 贡献返回字段定义、当前值与错误。 */
  settingsChoices() {
    const found = discover(this.rootDir);
    const issues = [];
    let store = {};
    let storeError = '';
    try {
      store = readSettingsFile(this.rootDir);
    } catch (error) {
      storeError = error.message || 'settings.json 无法读取';
      issues.push(storeError);
    }
    const counts = new Map();
    for (const item of found) {
      if (!item.error) counts.set(item.manifest.id, (counts.get(item.manifest.id) || 0) + 1);
    }
    const rows = [];
    for (const item of found) {
      if (item.error) continue;
      const { manifest } = item;
      const duplicate = (counts.get(manifest.id) || 0) > 1;
      for (const c of manifest.contributions) {
        if (c.type !== 'settings') continue;
        let fields = [];
        let values = {};
        let error = '';
        if (duplicate) error = '扩展 ID 重复，设置不生效';
        else if (!c.schema) error = '扩展未声明设置结构';
        else {
          try {
            const schema = normalizeSettingsSchema(c.schema);
            fields = schema.fields;
            if (storeError) error = storeError;
            else {
              try {
                values = validateSettingsValues(schema, ((store[manifest.id] || {})[c.id]) || {}, { partial: true });
              } catch {
                error = '已保存的设置与当前声明不符，请重新填写并保存';
                values = validateSettingsValues(schema, {}, { partial: true });
              }
            }
          } catch (e) {
            error = e.message || '设置声明无效';
          }
        }
        rows.push({
          packId: manifest.id, packName: manifest.name, packVersion: manifest.version,
          id: c.id, title: c.title, description: c.description,
          fields, values, ...(error ? { error } : {}), active: !!this.packs.get(manifest.id),
        });
      }
    }
    return { rows, issues };
  }

  /** 校验并保存某项插件设置；只在校验通过后落盘并通知运行中的扩展进程。 */
  setSettings(packId, id, values) {
    const found = discover(this.rootDir).filter(item => !item.error && item.manifest.id === packId);
    if (found.length !== 1) throw new Error('扩展不存在或 ID 重复');
    const contribution = found[0].manifest.contributions.find(c => c.type === 'settings' && c.id === id);
    if (!contribution) throw new Error('找不到插件设置声明');
    if (!contribution.schema) throw new Error('扩展未声明设置结构');
    const schema = normalizeSettingsSchema(contribution.schema);
    const clean = validateSettingsValues(schema, values);
    const store = readSettingsFile(this.rootDir);
    store[packId] = store[packId] || {};
    store[packId][id] = clean;
    this.writeConfig('settings.json', store);
    const proc = this.packs.get(packId) || this.startingPacks.get(packId);
    proc?.notify(EXTENSION_METHODS.settingsChanged, { settingsId: id, values: clean });
    return clean;
  }

  writeConfig(name, data) {
    const file = path.join(this.rootDir, name);
    const temp = file + "." + process.pid + "." + Date.now();
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), { flag: "wx", mode: 0o600 });
    try {
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }

  stopPack(id) {
    const proc = this.packs.get(id) || this.startingPacks.get(id);
    if (!proc) return;
    this.startingPacks.delete(id);
    this.packs.delete(id);
    for (const [key, owner] of this.services) {
      if (owner === proc) {
        this.changes.clear(key);
        this.services.delete(key);
      }
    }
    proc.disposed = true;
    proc.recovery.cancel();
    if (proc.registeredTools) require("../capabilities/registry").unregisterExtension(proc.packId);
    proc.stop();
  }

  has(serviceId) {
    return this.services.has(serviceId);
  }

  get(serviceId) {
    return this.services.get(serviceId) || null;
  }

  /** 取一个「可 await 方法」的服务对象；没有扩展提供时返回 null。 */
  getService(serviceId, conversationContext) {
    const proc = this.services.get(serviceId);
    if (!proc) return null;
    return new Proxy({}, {
      get: (_t, prop) => {
        if (typeof prop !== 'string') return undefined;
        if (prop === 'then' || prop === 'catch' || prop === 'finally') return undefined;
        return (...args) => {
          const params = { args };
          if (conversationContext !== undefined) params.conversationContext = conversationContext;
          return proc.callService(serviceId, prop, params);
        };
      },
    });
  }

  status() {
    return [...this.packs.values()].map((p) => ({
      packId: p.packId,
      name: p.manifest.name,
      version: p.manifest.version,
      running: !!p.child,
      idle: p.idle,
      error: p.lastError,
      contributions: p.manifest.contributions,
      permissions: p.manifest.permissions || [],
    }));
  }

  dispose() {
    for (const id of [...this.packs.keys(), ...this.startingPacks.keys()]) this.stopPack(id);
    this.packs.clear();
    this.services.clear();
  }
}

// ── 单例（与桌宠端 setExtensionHost/getExtensionHost 同一约定）──────────
let currentHost = null;

function setExtensionHost(host) {
  currentHost = host;
}

function getExtensionHost() {
  return currentHost;
}

function getService(serviceId, conversationContext) {
  return currentHost ? currentHost.getService(serviceId, conversationContext) : null;
}

module.exports = {
  EXTENSION_API_VERSION,
  ExtensionHost,
  ExtensionProcess,
  discover,
  parseManifest,
  setExtensionHost,
  getExtensionHost,
  getService,
};
