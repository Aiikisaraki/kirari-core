// src/services/biliDigest.js
// B 站「最近看过什么」：把当天她真正看过的内容整理成一块可直接注入 system 的东西。
//
// ── 为什么需要它（2026-11-25 用户报障）─────────────────────────────
//   「我今天问她看过什么，她依旧记不得东西，不知道视频名和视频内容，
//     啥都不记得，我感觉没什么有用价值啊」
//
// 这条链上其实有三处断裂，这里补的是第三处：
//   ① 扩展 0.3.0 重构时丢了 discover / explore → 每次醒来「未知方法：discover」，
//      **一条内容都没读到**（已在 kirari-ext-bili/lib/discover.cjs 补回）
//   ② 隐私正则把公开标题里的正常成分误杀 → 记忆只剩「刷到点东西」
//      （已拆出 scrubPublicTitle + publicContent 模式）
//   ③ ★ 就算写进了 memories 表，也**从来没被主动注入过**：
//      buildMemoryBlock 是按「当前这句问话」做相关度打分的，
//      用户问「你今天看过什么」，句子里的词跟记忆正文一个都不重合，
//      于是那段记忆根本不进上下文——她当然答不上来。
//
// ③ 是最隐蔽的一处：数据在库里，注入路径却只认「关键词命中」。
// 这件事没法靠调权重解决，只能给「她自己的经历」单开一条**时间线**注入。
//
// ── 参考实现 ────────────────────────────────────────────────────────
// dsh-bili-humanism 的「信笺 + 固定读取入口」：经历落盘成专用文档，
// 主提示里只留一个读取入口，模型按需读；不把全部内容堆进 system。
// 这里用的是同一思路的轻量版：当天见闻做成摘要块，常驻注入（很短），
// 完整条目留给 bili_explore 的 notesRecall / 记忆检索去取。
//
// 纪律：
//   · 只读库，不写库；失败返回空串，绝不阻塞对话；
//   · 只给主人本人的私聊注入（见闻是她和主人之间的经历，群里不该被搬出来）；
//   · 块要短：只放「最近看过的 N 条 + 标题 + 一句内容」，不放大段正文。

const dbStorage = require('../db/dbStorage');

/** 见闻记忆的标记前缀（写入端在 capabilities/builtin/bili_explore.js） */
const MARK = '[B站';
/** 默认最多列几条 */
const MAX_ITEMS = 6;
/** 标题最长字符数 */
const MAX_TITLE_CHARS = 60;

/**
 * 从一条记忆正文里抠出标题、分区、简介、作者与 BV。
 *
 * 写入格式（见 bili_explore.js）：
 *   [B站见闻·她自己的经历] 刷到《标题》（分区） 简介里说：… 作者是…（BV1xxx）
 *
 * @param {string} content 记忆正文
 * @returns {{bvid:string,title:string,category:string,desc:string,owner:string}|null}
 */
function parseNote(content) {
  const s = String(content || '');

  const bvid = (s.match(/BV[0-9A-Za-z]{10}/) || [''])[0];

  // ── 先判旧格式（0.3.0 及更早）：`刷到一个讲XXX的内容` ──────────────
  //
  // 顺序很重要：旧格式的标题**本身可能带《》**（如「讲《明日方舟》干员叙事…的内容」），
  // 若先按新格式抓《》，会抓到标题内部那对书名号、把后半截丢掉。
  // 旧格式的「讲…的内容」是明确边界，先用它切才准确。
  const legacy = s.match(/刷到一个讲(.{2,100}?)的内容/);
  if (legacy) {
    const t = String(legacy[1] || '').trim();
    if (t) {
      return { bvid: bvid, title: t.slice(0, MAX_TITLE_CHARS), category: '', desc: '', owner: '', legacy: true };
    }
  }

  // ── 新格式（0.4.0 起）：带《标题》、分区、作者、BV ──────────────────
  const titleMatch = s.match(/《(.{1,120})》/);
  if (titleMatch) {
    const title = titleMatch[1] || '';
    // 分区：只从标题结束之后找第一个短括号，避免把标题里的括号当分区
    const afterTitle = s.slice(s.indexOf(title + '》') + title.length + 1);
    const category = (afterTitle.match(/（([^）]{1,20})）/) || [])[1] || '';
    const desc = (s.match(/简介里说：([^；。（]{1,80})/) || [])[1] || '';
    const owner = (s.match(/作者是([^；。（]{1,30})/) || [])[1] || '';
    return { bvid: bvid, title: title.slice(0, MAX_TITLE_CHARS), category: category, desc: desc, owner: owner };
  }
  // 兜底：只有 BV 也算一条（至少能说出「哪个视频」）
  if (bvid) return { bvid: bvid, title: '', category: '', desc: '', owner: '', legacy: true };
  return null;
}

/**
 * 把毫秒时间戳转成库里的 UTC 字符串（YYYY-MM-DD HH:MM:SS）。
 * created_at 用的是 SQLite 的 CURRENT_TIMESTAMP，那是 **UTC**，
 * 所以这里必须 toISOString 而不是本地时间，否则时区偏 8 小时、筛不到当天。
 */
function toDbTime(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * 取最近 N 天的见闻条目，按时间倒序，最多 limit 条。
 *
 * @param {object} [opts]
 * @param {number} [opts.now] 当前毫秒（测试注入）
 * @param {number} [opts.days=1] 往回看几天（1 = 只有今天）
 * @param {number} [opts.limit] 最多几条
 * @param {string} [opts.subject] 只取某个池（默认不限制，见闻都写在 self:: 池）
 * @returns {Array<object>}
 */
function readRecentNotes(opts) {
  const o = opts || {};
  const now = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
  const days = Math.max(1, Number(o.days) || 1);
  const limit = Math.max(1, Math.min(20, Number(o.limit) || MAX_ITEMS));
  const since = toDbTime(now - days * 24 * 3600 * 1000);
  let rows = [];
  try {
    const db = dbStorage.getDb();
    const sql =
      'SELECT content, created_at FROM memories WHERE deleted = 0 AND content LIKE ? AND created_at >= ?' +
      ' ORDER BY created_at DESC, id DESC LIMIT ?';
    rows = db.prepare(sql).all(MARK + '%', since, limit);
  } catch (e) {
    console.warn('[biliDigest] 读见闻失败（已忽略）:', e && e.message ? e.message : e);
    return [];
  }
  const out = [];
  for (const row of rows) {
    const n = parseNote(row.content);
    if (n) {
      n.at = String(row.created_at || '');
      out.push(n);
    }
  }
  return out;
}

/**
 * 告诉她「最近看过什么」。返回可直接拼进 system 的段落；没内容返回空串。
 *
 * 措辞要点：
 *   · 只陈事实，不要求她一定要说；
 *   · 明确「想不起细节就说想不起」，别让她编（编了比忘更糟）；
 *   · 明确这是她自己的经历，不是别人告诉她的。
 *
 * @param {object} [opts] 同 readRecentNotes
 * @returns {string}
 */
function buildDigestBlock(opts) {
  const notes = readRecentNotes(opts);
  if (!notes.length) return '';
  const o = opts || {};
  const nowMs = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();

  // ── 给每条标注「是哪天的」（2026-12-02 用户报障）───────────────────
  //
  // 用户问：「今天没有刷视频嘛」，她答：
  //   「刷了，但今天能读出来的还是空的——所以只能跟你说『刷了』，具体哪条说不上来」
  //
  // 查出来不是没注入：system prompt 里 6 条标题、BV、UP 主全在（实测 9845 字）。
  // 问题是摘要没有日期：块头写「你最近在B站看过什么」，6 条里前 3 条是今天、
  // 后 3 条是昨天，混在一起。她说「最近」都对，但被问「今天」就无从判断 ——
  // 于是自己编了个「读出来是空的」的机制解释。**她不是不记得，是没被告知哪条是哪天。**
  const dayKey = (ms) => {
    const d = new Date(ms);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  const todayKey = dayKey(nowMs);
  const yesterdayKey = dayKey(nowMs - 24 * 3600 * 1000);

  // at 是库里 UTC 字符串（YYYY-MM-DD HH:MM:SS），先转成本地日期再比。
  const labelFor = (at) => {
    if (!at) return '';
    const ms = Date.parse(String(at).replace(' ', 'T') + 'Z');
    if (!Number.isFinite(ms)) return '';
    const k = dayKey(ms);
    if (k === todayKey) return '今天';
    if (k === yesterdayKey) return '昨天';
    return k.slice(5).replace('-', '月') + '日';
  };

  const hasToday = notes.some((n) => labelFor(n.at) === '今天');
  const lines = [
    '',
    '',
    '【你' + (hasToday ? '今天和最近' : '最近') + '在B站看过什么 · 你自己的经历】',
  ];
  for (const n of notes) {
    const lb = labelFor(n.at);
    let line = '· ' + (lb ? '[' + lb + '] ' : '') + '《' + n.title + '》';
    if (n.category) line += '（' + n.category + '）';
    if (n.owner) line += ' — ' + n.owner;
    if (n.bvid) line += ' ' + n.bvid;
    lines.push(line);
    if (n.desc && n.desc !== '-' && n.desc.length >= 4) lines.push('  ' + n.desc);
  }
  lines.push(
    '这些是你自己刷到的，不是别人告诉你的。' +
      '**被问「今天刷了什么」时，就照标着「今天」的那几条答**；' +
      '标着「昨天」或更早的，是以前看的，别当成今天的说。' +
      '记得标题就报标题，记得内容就讲内容。' +
      '**细节真想不起来就说想不起来，不要编**：说「具体讲啥我记不清了」比编一个假的强。' +
      '**不要编造「读不出来/素材是空的」这类机制解释** —— 上面列的就是你看到的全部，有就说有，没有就说没有。',
  );
  return lines.join('\n');
}/**
 * 取出「她最近看过的一批 BV 号」，用来让 discover 跳过重复内容。
 *
 * ── 为什么需要它（2026-11-30 用户报障）────────────────────────────
 *   「她是刷不到新的视频还是忘了和我说过什么，为什么总是在重复分享过的」
 *
 * 根因查清了：扩展的 discover **支持** seenBvids 过滤（lib/discover.cjs 第 73 行），
 * 但 biolock 调用时从来不传 —— 每次醒来都把同一批热门重新排一遍，
 * 挑出来的自然是同样那三条。用户看到的就是「天天说所罗门群岛」。
 *
 * 这不是「模型忘了自己说过」，是**她根本没有「看过什么」这个态**。
 * 记忆里有记录，但记录只用来给她「说」和「注入提示词」，没回流到「下次别再看」。
 *
 * 所以这里把记忆里的 BV 反查出来，交给 discover 去重。
 * 取最近 N 天的：太久的无所谓（用户也不会记得），但近几天的一定要跳过。
 *
 * @param {object} [opts]
 * @param {number} [opts.now] 当前毫秒（测试注入）
 * @param {number} [opts.days=7] 往回看几天
 * @returns {string[]} BV 号数组（可能为空）
 */
function readSeenBvids(opts) {
  const o = opts || {};
  const now = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
  const days = Math.max(1, Number(o.days) || 7);
  const since = toDbTime(now - days * 24 * 3600 * 1000);
  let rows = [];
  try {
    const db = dbStorage.getDb();
    rows = db
      .prepare(
        'SELECT content FROM memories WHERE deleted = 0 AND content LIKE ? AND created_at >= ?' + ' ORDER BY id DESC LIMIT 200',
      )
      .all(MARK + '%', since);
  } catch (e) {
    console.warn('[biliDigest] 读已看过列表失败（已忽略）:', e && e.message ? e.message : e);
    return [];
  }
  const out = new Set();
  for (const row of rows) {
    const m = String(row.content || '').match(/BV[0-9A-Za-z]{10}/);
    if (m) out.add(m[0]);
  }
  return [...out];
}
/**
 * 取「最近已经跟主人说过的 B 站内容标题」，用于防重复分享。
 *
 * ── 为什么需要它（2026-11-30 用户报障）────────────────────────────
 *   「为什么总是在重复和我分享过的东西，就有一种记忆没打通的感觉」
 *
 * 查清是两个独立断裂叠在一起：
 *   ① biolock 调 discover 不传 seenBvids → 每次醒来挑的还是同一批（已修）
 *   ② 主动分享的提示词里**完全没有「你最近说过什么」** → 她不知道自己在重复。
 *
 * 第 ② 点才是「记忆没打通」的直接观感来源：她的记忆库里有「看过什么」，
 * 却没有「跟他说过什么」这条线。所以这里从聊天记录里反查最近分享过的标题，
 * 拼进提示词让她自己避开——不是硬拦，是让她知情。
 *
 * @param {object} [opts]
 * @param {number} [opts.now] 当前毫秒
 * @param {number} [opts.days=2] 往回看几天
 * @param {number} [opts.limit=6] 最多几条
 * @returns {string[]} 标题数组（可能为空）
 */
function readRecentlySharedTitles(opts) {
  const o = opts || {};
  const now = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
  const days = Math.max(1, Number(o.days) || 2);
  const limit = Math.max(1, Math.min(20, Number(o.limit) || 6));
  const since = toDbTime(now - days * 24 * 3600 * 1000);
  let rows = [];
  try {
    const db = dbStorage.getDb();
    // 只取 assistant 发出去的话，且带《》的（那是分享的视频标题格式）
    rows = db
      .prepare(
        "SELECT content FROM messages WHERE role = 'assistant' AND timestamp >= ? ORDER BY id DESC LIMIT 80",
      )
      .all(since);
  } catch (e) {
    console.warn('[biliDigest] 读最近分享失败（已忽略）:', e && e.message ? e.message : e);
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    const s = String(row.content || '');
    // 匹配她引用的视频标题（《标题》）
    const re = /《([^》]{2,60})》/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      const t = m[1].trim();
      if (t && !seen.has(t)) { seen.add(t); out.push(t); }
      if (out.length >= limit) return out;
    }
  }
  return out;
}module.exports = { readRecentNotes, buildDigestBlock, readSeenBvids, readRecentlySharedTitles, parseNote, toDbTime, MARK, MAX_ITEMS };