// src/extensions/host.js
//
// 核心版（Node 服务）的扩展宿主 —— 与桌宠端 electron/extensions 同一套契约。
//
// 与桌宠端的差别：**进程内直跑，不是 sidecar**。
//   桌宠端把扩展放独立进程，是因为语音栈依赖（onnxruntime / torch）与 Electron ABI 冲突；
//   核心版本来就是 Node 服务，没有 ABI 问题，起子进程纯属浪费。
//   契约层面两者一致：同一份 manifest.json、同一批动词（service.call / capability.call），
//   同一个扩展包目录（~/.kirari/extensions/<pack-id>/，两端共享，装一次两端可用）。
//
// 宿主只认两个通用动词，不认识任何业务。语音包在这里就是 "speech.tts" 这个 id。

const { environment } = require("../environment");
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const EXTENSION_API_VERSION = 1;
const ALLOWED_PERMISSIONS = ["network", "filesystem:models", "filesystem:data", "microphone", "camera"];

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

/** 与桌宠端 manifest.ts 同一套校验规则（这里是 JS 实现）。 */
function parseManifest(raw, dir) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('manifest must be a JSON object');
  }
  const m = raw;
  const id = String(m.id || '').trim();
  if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(id)) {
    throw new Error('bad extension id: ' + id);
  }
  const version = String(m.version || '').trim();
  if (!/^\d+\.\d+\.\d+/.test(version)) {
    throw new Error('bad semver: ' + version);
  }
  const apiVersion = Number(m.apiVersion);
  if (!Number.isFinite(apiVersion)) throw new Error('apiVersion must be a number');
  if (apiVersion > EXTENSION_API_VERSION) {
    throw new Error('pack needs API v' + apiVersion + ', host supports v' + EXTENSION_API_VERSION);
  }
  const engine = m.engine || {};
  if (engine.runtime !== 'sidecar') throw new Error('unsupported runtime: ' + engine.runtime);
  if (engine.protocol !== 'jsonrpc-stdio@1') throw new Error('unsupported protocol: ' + engine.protocol);
  const command = String(engine.command || '');
  if (!command || path.isAbsolute(command) || command.includes('..')) {
    throw new Error('engine.command must be a relative path inside the pack');
  }
  const contributions = Array.isArray(m.contributions)
    ? m.contributions.filter((c) => c && typeof c.id === 'string')
    : [];
  const permissions = m.permissions === undefined ? [] : m.permissions;
  if (!Array.isArray(permissions) || permissions.some(p => !ALLOWED_PERMISSIONS.includes(p))) {
    throw new Error("权限声明无效或包含未知权限");
  }
  return { id, name: String(m.name || id), version, apiVersion, engine, contributions, permissions, dir };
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
      out.push({ manifest: parseManifest(raw, dir), dir, error: null });
    } catch (e) {
      out.push({ manifest: { id: entry.name, name: entry.name, dir }, dir, error: e.message });
    }
  }
  return out;
}

/** 一个已加载的扩展包：持有 sidecar 进程与挂起的 JSON-RPC 请求。 */
class ExtensionProcess {
  constructor(item, logger) {
    this.manifest = item.manifest;
    this.dir = item.dir;
    this.log = logger || console;
    this.child = null;
    this.buffer = '';
    this.pending = new Map();
    this.seq = 0;
    this.idleTimer = null;
    this.disposed = false;
    this.lastError = '';
  }

  get packId() {
    return this.manifest.id;
  }

  ensureStarted(timeoutMs = 10000) {
    if (this.disposed) return Promise.reject(new Error('pack unloaded'));
    if (this.child && !this.child.killed) return Promise.resolve();
    if (this.starting) return this.starting;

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
      child.stdout.on('data', (chunk) => this.onData(chunk));
      child.stderr.setEncoding('utf-8');
      child.stderr.on('data', (chunk) => {
        const text = String(chunk).trim();
        if (text) this.log.warn('[ext:' + this.packId + '] ' + text);
      });
      child.on('exit', (code) => {
        if (this.child !== child) return;
        this.lastError = 'unexpected exit';
        this.onHealth?.(true);
        this.log.warn('[ext] ' + this.packId + ' exited code=' + code);
        this.failAll('extension process exited (' + this.packId + ')');
        this.child = null;
      });
      child.on('error', (err) => {
        if (this.child !== child) return;
        this.lastError = 'spawn failed';
        this.log.warn('[ext] ' + this.packId + ' spawn failed: ' + err.message);
        this.failAll('extension spawn failed (' + this.packId + ')');
        this.child = null;
        reject(err);
      });

      this.child = child;
      const timer = setTimeout(() => {
        reject(new Error('handshake timeout (' + this.packId + ')'));
      }, timeoutMs);

      this.request('host.hello', {
        apiVersion: this.manifest.apiVersion,
        hostName: 'kirari-core',
        hostVersion: null,
        userDataDir: this.dir,
      })
        .then(() => {
          clearTimeout(timer);
          this.idle = false;
          if (this.lastError) this.onHealth?.(false);
          this.lastError = "";
          this.touch();
          resolve();
        })
        .catch((e) => {
          clearTimeout(timer);
          reject(e);
        });
    });
    this.starting = this.starting.finally(() => {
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

  /** 空闲回收：一段时间没请求就把进程收掉，下次自动拉起。 */
  touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const idle = this.manifest.engine.idleTimeoutMs || 5 * 60 * 1000;
    this.idleTimer = setTimeout(() => { this.idle = true; this.stop(); }, idle);
    if (this.idleTimer.unref) this.idleTimer.unref();
  }

  async callService(serviceId, method, params, timeoutMs) {
    await this.ensureStarted();
    this.touch();
    return this.request('service.call', { serviceId, method, params: params ?? null }, timeoutMs);
  }

  stop() {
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
      const proc = new ExtensionProcess(item, this.log);
      this.startingPacks.set(proc.packId, proc);
      try {
        await proc.ensureStarted();
        if (proc.disposed) continue;
        for (const c of item.manifest.contributions) {
          if (c.type === 'service') {
            this.services.set(c.id, proc);
          }
        }
        this.packs.set(proc.packId, proc);
        proc.onHealth = failed => {
          for (const [key, owner] of this.services) {
            if (owner === proc) this.changes.update(key, failed);
          }
        };
        if (target && !restart) proc.onHealth(false);
        this.log.info('[ext] loaded ' + proc.packId + '@' + item.manifest.version);
      } catch (e) {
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

  inventory() {
    const found = discover(this.rootDir);
    const live = this.status();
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
      const keys = contributions.map(c => c.type + "/" + c.id);
      const active = live.find(p => p.packId === id && this.packs.get(id)?.dir === dir);
      const reasons = [];
      if (error) reasons.push("清单无效");
      else {
        if (!fs.existsSync(path.join(dir, manifest.engine.command))) reasons.push("缺少入口文件");
        if (found.filter(item => !item.error && item.manifest.id === id).length > 1) reasons.push("扩展 ID 重复");
        try {
          const missing = missingPermissions(manifest, this.rootDir);
          if (missing.length) reasons.push("缺少授权 " + missing.join(", "));
          const choices = this.readPreferences();
          for (const key of keys) {
            const selected = choices.get(key);
            if (selected && selected !== id) reasons.push(key + " 已指定 " + selected);
            if (!selected && (claims.get(key) || 0) > 1) reasons.push(key + " 声明冲突，请选择提供者");
          }
        } catch {
          reasons.push("请检查授权和提供者配置");
        }
      }
      const state = !active ? "未启动" : active.error ? "异常" : active.idle ? "休眠" :
        active.running ? "运行中" : "未运行";
      return { id, name, version: error ? undefined : version, keys, state, reasons, active: !!active };
    });
    return { packs, issues: this.startupIssues };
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

  writeConfig(name, data) {
    const file = path.join(this.rootDir, name);
    const temp = file + "." + process.pid + "." + Date.now();
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), { flag: "wx" });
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