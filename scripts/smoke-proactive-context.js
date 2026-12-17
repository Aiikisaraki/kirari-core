// scripts/smoke-proactive-context.js
// 2026-12-17 实机问题：她主动约主人晚上打游戏，主人引用回复「晚上没时间」，
// 而会话里的最近对话是 9 天前的地图话题，模型把「没时间」接到了旧话题上。
// 这里钉死三件事：主动消息写入会话历史、历史带时间戳、对话间隔提示。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
process.env.KIRARI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kirari-proactive-ctx-'));
if (!process.env.STORAGE_TYPE) process.env.STORAGE_TYPE = 'db';

let checks = 0;
let failures = 0;
function check(name, ok, detail = '') {
  checks++;
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}

async function main() {
  const { describeHistoryGap } = require(path.join(ROOT, 'src/historyGap'));
  const now = Date.parse('2026-12-17T02:00:00Z');
  check('间隔超过一天会提示，并写明天数',
    /9 天前/.test(describeHistoryGap([{ role: 'assistant', content: '这是哪款游戏的？', timestamp: '2026-12-08 01:16:52' }], now)),
    describeHistoryGap([{ timestamp: '2026-12-08 01:16:52' }], now).slice(0, 24));
  check('一天以内不提示', describeHistoryGap([{ role: 'user', content: 'hi', timestamp: '2026-12-17T01:30:00Z' }], now) === '');
  check('没有时间信息不提示', describeHistoryGap([{ role: 'user', content: 'hi' }], now) === '');
  check('以最晚的一条为准', /1 天前/.test(describeHistoryGap([
    { content: 'a', timestamp: '2026-12-01 00:00:00' }, { content: 'b', timestamp: '2026-12-16T02:00:00Z' }], now)));
  check('未来的时间不作数', describeHistoryGap([{ content: 'a', timestamp: '2026-12-20 00:00:00' }], now) === '');

  const botManager = require(path.join(ROOT, 'src/bot/botManager'));
  const sessionManager = require(path.join(ROOT, 'src/session/sessionManager'));
  const localSession = require(path.join(ROOT, 'src/session/localSession'));
  await botManager.rememberOwnerOutgoing('  主人，黑神话悟空今晚打吗？  ');
  const sid = await localSession.ensureLocalSessionId({ quiet: true });
  const rows = await sessionManager.getRecentMessages(sid, 5);
  const last = rows[rows.length - 1] || {};
  check('主动消息写入主人主会话（去掉首尾空白）',
    rows.some((r) => r.role === 'assistant' && r.content === '主人，黑神话悟空今晚打吗？'),
    JSON.stringify(rows.map((r) => [r.role, String(r.content).slice(0, 12)])).slice(0, 120));
  check('历史带时间戳，可用于判断对话间隔', typeof last.timestamp === 'string' && Number.isFinite(Date.parse(last.timestamp.replace(' ', 'T') + 'Z')), String(last.timestamp));
  check('刚写入的消息不会触发间隔提示', describeHistoryGap(rows, Date.now()) === '');

  console.log(`\n${failures ? 'FAIL' : 'PASS'} proactive-context\nchecks ${checks}, failures ${failures}`);
  if (failures) process.exitCode = 1;
}

main().catch((e) => { console.error('测试异常：', e); process.exitCode = 1; });
