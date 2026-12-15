// src/extensions/voiceRoutes.js
//
// 语音扩展的 HTTP 兼容入口：音色库列表 / 下载 / 删除 / 进度。
// 音色目录与下载逻辑已迁到 kirari-ext-voice 插件，由 speech.tts 服务的
// listLibs / downloadLib / removeLib / progress / cancelDownload 方法提供；
// 宿主只保留鉴权、路由与“是否安装/是否加载”的权限判断。

const { getExtensionHost } = require("./host");

const DEFAULT_PACK = "com.akisaki.voice.aishell3";

function tts() {
  const host = getExtensionHost();
  if (!host) return null;
  const svc = host.getService("speech.tts");
  return svc && typeof svc.listLibs === "function" ? svc : null;
}

function resolvePackDir(packId = DEFAULT_PACK) {
  const host = getExtensionHost();
  if (!host) return null;
  const found = require("./host").discover(host.rootDir);
  const hit = found.find((f) => f.manifest && f.manifest.id === packId && !f.error);
  return hit ? hit.dir : null;
}

async function listVoiceLibs() {
  const svc = tts();
  if (!svc) return [];
  return await svc.listLibs();
}

async function downloadVoiceLib(libId) {
  const svc = tts();
  if (!svc) return { ok: false, error: "语音扩展包未安装或未加载" };
  return await svc.downloadLib(String(libId || ""));
}

async function removeVoiceLib(libId) {
  const svc = tts();
  if (!svc) return { ok: false, error: "语音扩展包未安装或未加载" };
  return await svc.removeLib(String(libId || ""));
}

async function progress() {
  const svc = tts();
  if (!svc) return "";
  try { return await svc.progress(); } catch { return ""; }
}

async function cancelVoiceDownload(libId) {
  const svc = tts();
  if (!svc) return false;
  try { return await svc.cancelDownload(String(libId || "")); } catch { return false; }
}

/** 把语音相关端点挂到 express app 上（setupHttpRoutes 内调用）。 */
function setupVoiceRoutes(app) {
  app.get("/api/extensions/installed", (_req, res) => {
    try {
      const host = require("./host").getExtensionHost();
      const packs = host ? host.status().map((p) => ({ packId: p.packId, contributions: p.contributions || [] })) : [];
      const serviceIds = [];
      for (const p of packs) for (const c of (p.contributions || [])) if (c.type === "service" && c.id) serviceIds.push(c.id);
      return res.json({ ok: true, packs, serviceIds });
    } catch (e) { return res.status(500).json({ ok: false, message: e?.message || "读取失败" }); }
  });

  app.get("/api/extensions/voices", async (_req, res) => {
    try {
      return res.json({ ok: true, libs: await listVoiceLibs() });
    } catch (e) {
      return res.status(500).json({ ok: false, message: e?.message || "读取失败" });
    }
  });

  app.post("/api/extensions/voices/:libId/download", async (req, res) => {
    const result = await downloadVoiceLib(String(req.params.libId || ""));
    return res.json(result);
  });

  app.delete("/api/extensions/voices/:libId", async (req, res) => {
    return res.json(await removeVoiceLib(String(req.params.libId || "")));
  });

  app.get("/api/extensions/voices/progress", async (_req, res) => {
    return res.json({ progress: await progress() });
  });
}

module.exports = { setupVoiceRoutes, listVoiceLibs, downloadVoiceLib, removeVoiceLib, cancelVoiceDownload, progress };
