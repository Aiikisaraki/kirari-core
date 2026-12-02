// scripts/smoke-proactive-idle.js
// 「久未联系检查」的回归（2026-12-02 报障）。
//
// 线上日志：
//   [sched] 久未联系检查失败（已忽略）: no such column: uid
//
// 根因：SQL 写的是 `SELECT DISTINCT uid FROM api_tokens`，
// 但 api_tokens 表的列名是 **userid**（见 dbStorage.js 建表语句）。
// 结果「久未联系时她主动找你说话」从 11-25 上线起一直是坏的 ——
// 每 10 分钟失败一次，被 catch 吞成一条 warn，界面上完全看不出来。
//
// 这份测试钉住：这条 SQL 必须能在真实 schema 上跑通，且能取到 uid。

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kirari-pidle-'));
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

section('schema 事实：api_tokens 有 userid、没有 uid');
const cols = db.prepare('PRAGMA table_info(api_tokens)').all().map((c) => c.name);
check('有 userid 列', cols.includes('userid'), cols.slice(0, 6).join(','));
check('没有 uid 列（这正是原 bug）', !cols.includes('uid'));

section('原 SQL 会报错（复现）');
let oldErr = null;
try { db.prepare('SELECT DISTINCT uid FROM api_tokens ORDER BY uid LIMIT 10').all(); } catch (e) { oldErr = e.message; }
check('SELECT DISTINCT uid 确实报 no such column', !!oldErr && /no such column/.test(oldErr), oldErr || '');

section('修复后的 SQL 能跑通');
let newRows = null, newErr = null;
try { newRows = db.prepare('SELECT DISTINCT userid FROM api_tokens ORDER BY userid LIMIT 10').all(); } catch (e) { newErr = e.message; }
check('SELECT DISTINCT userid 不报错', newErr === null, newErr || 'ok');
check('空表时返回数组', Array.isArray(newRows));

section('源码静态检查：不能再出现裸 uid 列名');
const src = fs.readFileSync(path.join(ROOT, 'src/services/scheduledJobsService.js'), 'utf8');
check('不再有 SELECT DISTINCT uid FROM api_tokens', src.indexOf('DISTINCT uid FROM api_tokens') < 0);
check('改用了 userid', src.indexOf('DISTINCT userid FROM api_tokens') >= 0);
check('row.userid 被读取', src.indexOf('Number(row.userid)') >= 0);
check('空表回落到 uid=1', src.indexOf('rows = [{ userid: 1 }]') >= 0);

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
console.log('\n共 ' + checks + ' 项检查，失败 ' + failures + ' 项');
if (failures > 0) process.exitCode = 1;