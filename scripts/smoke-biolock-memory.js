// scripts/smoke-biolock-memory.js
// 回归：biolock 醒来刷 B 站后，见闻必须真的写进记忆。
//
// 2026-11-30 线上事故：
//   `[biolock] 写见闻记忆失败（单条）: uid is not defined` ×3
//   —— 写记忆逻辑用了 uid，但它定义在**后面**的分享段落（作用域错误），
//   三条见闻全部写入失败，她永远「素材是空的那一片」。
//
// 为什么上次没发现：只跑了 require 加载与语法检查，没真实执行 tick 的这条分支。
// 这次直接驱动 tick()，用桩替换扩展宿主与 memory，检查真实调用。

const fs = require('fs');
const os = require('os');
const path = require('path');

// 必须最先设数据根，避免写到用户真实库
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kirari-biolock-smoke-'));
process.env.KIRARI_HOME = tmp;
process.env.PET_API_DATA_DIR = tmp;

let checks = 0;
let failures = 0;
function section(t) { console.log('\n=== ' + t + ' ==='); }
function check(name, cond, detail) {
  checks += 1;
  if (cond) console.log('  \u2713 ' + name + (detail ? '  (' + detail + ')' : ''));
  else { failures += 1; console.log('  \u2717 ' + name + (detail ? '  (' + detail + ')' : '')); }
}

const ROOT = path.resolve(__dirname, '..');

// ── 桩：扩展宿主 + memory ────────────────────────────────────────
const remembered = [];
const warnMsgs = [];
const origWarn = console.warn;
console.warn = (...a) => { warnMsgs.push(a.join(' ')); };

const fakeRemembers = [
  { content: '[B站见闻·她自己的经历] 刷到《所罗门群岛第2集》（出行） 作者是OK哥环球探海记（BV1V1ZcY5ESQ）', scope: 'self', source: 'observed', kind: 'event', visibility: 'private', importance: 4, meta: { bvid: 'BV1V1ZcY5ESQ', text: '刷到《所罗门群岛第2集》' } },
  { content: '[B站见闻·她自己的经历] 刷到《我的世界克苏鲁全集》（单机游戏）（BV1GyZYYNErW）', scope: 'self', source: 'observed', kind: 'event', visibility: 'private', importance: 4, meta: { bvid: 'BV1GyZYYNErW', text: '刷到《我的世界克苏鲁全集》' } },
];
const fakeService = {
  execute: async ({ action }) => action !== 'discover' ? { ok: false, error: 'unexpected' } : {
    ok: true, audience: 'owner', personalized: true, totalCandidates: 100, videos: [],
    remember: fakeRemembers, shareTitles: ['所罗门群岛第2集', '我的世界克苏鲁全集'],
  },
  buildSharePrompt: async () => ({ prompt: 'smoke: 分享提示' }),
};

// 注入 require 缓存（把 host / memory / presenceSchedule 桩掉）
function stub(modPath, exportsObj) {
  const full = require.resolve(modPath);
  require.cache[full] = { id: full, filename: full, loaded: true, exports: exportsObj, children: [], paths: [] };
}

stub(path.join(ROOT, 'src/extensions/host'), {
  getExtensionHost: () => ({
    has: () => true,
    getService: () => fakeService,
  }),
});

stub(path.join(ROOT, 'src/services/memory'), {
  remember: async (payload, ctx) => { remembered.push({ payload, ctx }); return { ok: true, id: 1 }; },
});

stub(path.join(ROOT, 'src/services/presence/presenceSchedule'), {
  proactiveWithTiming: async () => ({ fired: false, reason: 'smoke:skipped' }),
});

(async () => {
  const dbStorage = require(path.join(ROOT, 'src/db/dbStorage'));
  const db = dbStorage.getDb();
  // 让 biolock 认为「现在该醒」：开关全开 + 生物钟配置给一个总是命中的窗口
  db.prepare("INSERT INTO settings_kv (key, value) VALUES ('bili_interaction', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(JSON.stringify({ enabled: true, autoBrowse: true, comment: false, dynamic: false, dm: false, like: false, coin: false, favorite: false }));
  db.prepare("INSERT INTO settings_kv (key, value) VALUES ('bili_biolock', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(JSON.stringify({ windows: [{ name: 'smoke', start: '00:00', end: '24:00', wakes: 99 }], skipChance: 0, quietStart: '00:00', quietEnd: '00:00' }));

  const biolock = require(path.join(ROOT, 'src/services/biliBiolock'));

  section('真实执行 tick()');
  const random = Math.random;
  try {
    Math.random = () => 0.5;
    await biolock.tick(new Date(2026, 11, 2, 12).getTime());
  } finally {
    Math.random = random;
  }

  section('写记忆是否真的发生');
  check('memory.remember 被调用', remembered.length > 0, remembered.length + ' 条');
  check('每条见闻都写了', remembered.length === fakeRemembers.length, remembered.length + '/' + fakeRemembers.length);
  if (remembered.length) {
    const ctx = remembered[0].ctx;
    check('ctx.uid 是有效数字（不是 undefined —— 就是这次事故现场）', typeof ctx.uid === 'number' && Number.isFinite(ctx.uid), String(ctx.uid));
    check('scope=self', remembered[0].payload.scope === 'self');
    check('importance=4', remembered[0].payload.importance === 4);
    check('正文带《标题》', remembered[0].payload.content.indexOf('《') >= 0, remembered[0].payload.content.slice(0, 50));
    check('正文带 BV 号', /BV[0-9A-Za-z]{10}/.test(remembered[0].payload.content));
    check('正文能被 biliDigest 解析', (() => {
      delete require.cache[require.resolve(path.join(ROOT, 'src/services/biliDigest'))];
      const dg = require(path.join(ROOT, 'src/services/biliDigest'));
      const p = dg.parseNote(remembered[0].payload.content);
      return !!p && !!p.bvid && !!p.title;
    })());
  }

  section('不得出现 uid 未定义告警');
  const uidErrors = warnMsgs.filter((m) => /uid is not defined|uid is not/.test(m));
  check('没有 uid 相关错误', uidErrors.length === 0, uidErrors.slice(0, 2).join(' | '));

  console.warn = origWarn;
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  console.log('\n共 ' + checks + ' 项检查，失败 ' + failures + ' 项');
  if (failures > 0) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exitCode = 1; });
