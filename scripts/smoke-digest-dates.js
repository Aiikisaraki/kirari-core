// scripts/smoke-digest-dates.js
// 「她答不出『今天刷了什么』」的回归（2026-12-02 报障）。
//
// 用户原话：「今天没有刷视频嘛」
//   她答：「刷了，但今天能读出来的还是空的——所以只能跟你说『刷了』」
//        「这不叫印象，就是没东西可讲。」
//
// 查出来不是没注入：system prompt 里 6 条标题/BV/UP主全在（实测 9845 字）。
// 问题是摘要**没有日期**：块头写「你最近在B站看过什么」，6 条里前 3 条今天、
// 后 3 条昨天，混在一起。她说「最近」都对，被问「今天」就无从判断 ——
// 于是自己编了个「读出来是空的」的机制解释。
//
// 这份测试钉住：每条必须带日期标签，且措辞要能直接回答「今天」。

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kirari-digest-dates-'));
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
const dbStorage = require(path.join(ROOT, 'src/db/dbStorage'));
const db = dbStorage.getDb();
const dg = require(path.join(ROOT, 'src/services/biliDigest'));

const now = new Date('2026-12-02T12:00:00+08:00').getTime();
const utc = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const ins = (title, ms, bv) => db.prepare('INSERT INTO memories (subject,kind,content,visibility,source,importance,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
  .run('self::1', 'event', '[B站见闻·她自己的经历] 刷到《' + title + '》（测试） ' + bv, 'private', 'observed', 4, utc(ms), utc(ms));

ins('今天看的甲', now - 2 * 3600 * 1000, '（BV1aaaaaaaaa）');
ins('今天看的乙', now - 6 * 3600 * 1000, '（BV1bbbbbbbbb）');
ins('昨天看的丙', now - 30 * 3600 * 1000, '（BV1ccccccccc）');

section('每条必须带日期标签');
const block = dg.buildDigestBlock({ now, days: 3, limit: 10 });
check('今天的两条标 [今天]', block.includes('[今天] 《今天看的甲》') && block.includes('[今天] 《今天看的乙》'), '');
check('昨天那条标 [昨天]', block.includes('[昨天] 《昨天看的丙》'), '');
check('不再把三天混成「最近」一个笼统说法', !block.includes('【你最近在B站看过什么'), block.slice(0, 40));

section('措辞要能直接回答「今天」');
check('明确指导按「今天」标签作答', block.includes('就照标着「今天」的那几条答'));
check('明确昨天的不算今天', block.includes('别当成今天的说'));
check('禁止编造机制解释（本次 bug 的直接成因）', block.includes('不要编造') && block.includes('素材是空的'));

section('边界');
const olderOnly = dg.buildDigestBlock({ now: now + 30 * 24 * 3600 * 1000, days: 3, limit: 10 });
check('没有今天的条目时不出现 [今天]', !olderOnly.includes('[今天]'));
check('窗口内无数据返回空串', dg.buildDigestBlock({ now: now + 365 * 24 * 3600 * 1000, days: 1 }) === '');

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
console.log('\n共 ' + checks + ' 项检查，失败 ' + failures + ' 项');
if (failures > 0) process.exitCode = 1;