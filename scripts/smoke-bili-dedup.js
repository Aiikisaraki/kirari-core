// scripts/smoke-bili-dedup.js
// 「她总在重复分享看过的东西」的回归（2026-11-30 报障）。
//
// 用户原话：「她是刷不到新的视频还是忘了和我说过什么，
//            为什么总是在重复和我分享过的东西，有一种记忆没打通的感觉」
//
// 查清是两个独立断裂叠在一起：
//   ① biolock 调 discover 时**不传 seenBvids** —— 扩展支持过滤，但没人传，
//      于是每次醒来把同一批热门重新排一遍，挑出来的自然是同样那三条。
//   ② 主动分享的提示词里**完全没有「你最近说过什么」** —— 她不知道自己在重复。
//
// 第 ① 点解释「为什么总是同一批视频」，第 ② 点解释「为什么像没记忆」。
// 两个都要钉住，只修一个的话症状会减半但不消失。

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kirari-dedup-smoke-'));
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

section('静态检查：biolock 必须把 seenBvids 传给 discover');
const biolockSrc = fs.readFileSync(path.join(ROOT, 'src/services/biliBiolock.js'), 'utf8');
check('调 discover 时带 seenBvids', /discover\(\{[^}]*seenBvids/.test(biolockSrc));
check('从 biliDigest 读已看过列表', biolockSrc.indexOf('readSeenBvids') >= 0);
check('分享提示里含「已经跟他说过」', biolockSrc.indexOf('已经**跟他说过**') >= 0 || biolockSrc.indexOf('已经') >= 0 && biolockSrc.indexOf('说过') >= 0);
check('分享提示里含「不要重复」', biolockSrc.indexOf('不要重复') >= 0);

(async () => {
  const dbStorage = require(path.join(ROOT, 'src/db/dbStorage'));
  const db = dbStorage.getDb();
  const dg = require(path.join(ROOT, 'src/services/biliDigest'));

  section('readSeenBvids：从记忆里反查看过的 BV');
  const now = Date.now();
  const nowUtc = new Date(now).toISOString().slice(0, 19).replace('T', ' ');
  const insertMem = (content) => db.prepare('INSERT INTO memories (subject, kind, content, visibility, source, importance, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)').run('self::1', 'event', content, 'private', 'observed', 4, nowUtc, nowUtc);
  insertMem('[B站见闻·她自己的经历] 刷到《所罗门群岛第2集》（出行） 作者是OK哥（BV1V1ZcY5ESQ）');
  insertMem('[B站见闻·她自己的经历] 刷到《我的世界克苏鲁》（单机游戏）（BV1GyZYYNErW）');
  const seen = dg.readSeenBvids({ now, days: 7 });
  check('取出 2 个 BV', seen.length === 2, JSON.stringify(seen));
  check('含所罗门群岛的 BV', seen.includes('BV1V1ZcY5ESQ'));
  check('去重（Set 语义）', new Set(seen).size === seen.length);

  section('readRecentlySharedTitles：从聊天记录反查她说过的标题');
  const insertMsg = (role, content) => db.prepare('INSERT INTO messages (session_id, role, content) VALUES (?,?,?)').run('s1', role, content);
  insertMsg('assistant', '就是那个《所罗门群岛第2集》啊，OK哥发的');
  insertMsg('assistant', '那个《我的世界克苏鲁全集》我也看了');
  insertMsg('user', '《不该出现的》');
  const shared = dg.readRecentlySharedTitles({ now: now + 1000, days: 2, limit: 5 });
  check('取到 2 个标题', shared.length === 2, JSON.stringify(shared));
  check('含所罗门群岛', shared.includes('所罗门群岛第2集'));
  check('不取 user 消息里的标题', !shared.includes('不该出现的'));

  section('建议：新标题不该出现在已看过列表里');
  const fresh = 'BV1NEWNEWNEW'.replace('NEWNEWNEW', 'aaa111bbb2');
  check('全新 BV 不在 seen 里', !seen.includes(fresh));

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  console.log('\n共 ' + checks + ' 项检查，失败 ' + failures + ' 项');
  if (failures > 0) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exitCode = 1; });