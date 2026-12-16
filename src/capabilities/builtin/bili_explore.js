const { privateToolOwner } = require("../../services/presence/presencePolicy");
// src/capabilities/builtin/bili_explore.js
// 插件调用入口：bili_explore（Core 兼容层）。
//
// B 站专属业务（动作路由、参数校验、互动开关校验、见闻清洗与记忆素材格式、
// 分享提示词）已迁移到扩展包 kirari-ext-bili。宿主只保留：
//   · 能力声明（给模型看的兼容入口）；
//   · 主人私聊/群聊权限与功能总开关（宿主配置）；
//   · 宿主内置记忆、闲时活动与主动分享通道的通用接线。
const { defineCapability } = require('kirari-agent');
const memory = require('../../services/memory');
const extensionHostModule = require('../../extensions/host');
const dbStorage = require('../../db/dbStorage');
const biliSettings = require('../../services/biliSettings');
const activityStore = require('../../services/activityStore');

const SERVICE_ID = 'bili.explore';
const CHANNELS = { enabled: '总开关', autoBrowse: '自主闲逛', comment: '评论', dynamic: '动态', dm: '私信', like: '点赞', coin: '投币', favorite: '收藏' };

function ctxOf(ctx = {}) {
  return { sessionId: ctx.sessionId, uid: ctx.uid, role: ctx.role || null, counterpartId: ctx.counterpartId || null,
    isGroup: typeof ctx.isGroup === 'boolean' ? ctx.isGroup : null, platform: ctx.platform || null };
}

const capability = defineCapability({
  id: 'bili_explore', name: 'bili_explore', kind: 'tool', scope: 'builtin',
  description:
    'B站探索由 bili.explore 插件提供，入口已注册不代表插件已绑定。让她自己去 B 站逛逛（只读）+ 管理互动开关。' +
    '只读：popular 热门、search 搜索、opus 专栏文章、liveInfo/liveList 直播、musicSearch 音乐、' +
    'subtitles 字幕、comments 评论、explore 搜片并写记忆、loginStatus/qrGenerate/qrPoll 扫码登录。' +
    'debrief 六路看懂一条视频（封面/简介/字幕/弹幕热区/热评），round 跑一轮完整浏览（选片→粗看→深读，返回带来源素材）；' +
    '**没素材就跳过是正常的**：round 返回 skipped=true 时不要编内容。' +
    'discover 自主发现（不看关键词，优先用她登录账号的推荐流找有趣内容）；' +
    '刷B站是低优先级闲时活动，可被任何事打断；问「你在干嘛」她会如实说在刷B站。' +
    'activity 动作查/停当前闲时活动（action=activity, stop=true 清除）。' +
    '互动：like/coin/favorite/comment（视频）与 opusLike/opusCoin/opusFavorite（专栏）——' +
    '必须先确认对应开关已开启，且 B 站输出只谈当前话题、只表达看法态度，不引用记忆。' +
    '只有主人能在私聊触发，客人/群聊会被拒绝。主人私聊可看 BV号/链接/视频名。' +
    'reviewList/reviewDecide 管理待审核的评论；评论默认进审核队列，主人批准后才真发。' +
    'settings 查六个开关（comment/dynamic/dm/like/coin/favorite，默认全关）；' +
    'setInteraction 改开关必须二次确认：先不带 confirm 调用，等用户明确说「确认」再带 confirm=true 调用。',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [
        'popular','search','explore','settings','setInteraction',
        'subtitles','comments','opus','liveInfo','liveList','musicSearch',
        'loginStatus','qrGenerate','qrPoll','logout',
        'like','coin','favorite','comment','opusLike','opusCoin','opusFavorite','reviewList','reviewDecide','debrief','round','receipts','discover','activity',
      ], description: '动作。' },
      keyword: { type: 'string', description: 'search/explore/musicSearch 的关键词。' },
      count: { type: 'number', description: 'popular/liveList 取几条。' },
      takeaway: { type: 'string', description: 'explore 时她自己的感受（第一人称）。' },
      bvid: { type: 'string', description: '视频 BV 号（互动/字幕/评论用）。' },
      opusId: { type: 'string', description: '专栏文章 ID。' },
      roomId: { type: 'number', description: '直播间 ID。' },
      text: { type: 'string', description: '评论内容（只谈当前话题、表达态度，不引用记忆）。' },
      channel: { type: 'string', enum: Object.keys(CHANNELS), description: 'setInteraction 的开关名。' },
      enabled: { type: 'boolean', description: 'setInteraction 的目标状态。' },
      confirm: { type: 'boolean', description: 'setInteraction 二次确认；必须用户明确说「确认」才为 true。' },
      reviewId: { type: 'string', description: 'reviewDecide 的审核条目 id（先用 reviewList 查）。' },
      approve: { type: 'boolean', description: 'reviewDecide：true 批准，false 拒绝。' },
      maxVideos: { type: 'number', description: 'round 每轮候选数，默认 5。' },
      deepCount: { type: 'number', description: 'round 深读几条，默认 2。' },
      keywords: { type: 'array', items: { type: 'string' }, description: 'round 的口味关键词。' },
      avoidWords: { type: 'array', items: { type: 'string' }, description: 'round 要避开的词。' },
    },
    required: ['action'],
  },
  tags: ['builtin', 'bili', 'mutating'],
  timeoutMs: 30000, truncateChars: 6000,
});

async function dispatch(args, ctx) {
  if (!privateToolOwner(ctx)) return { ok: false, code: "FORBIDDEN", error: "只有主人能在私聊里让我去 B 站" };
  const a = args || {};
  const action = String(a.action || '');
  // 总闸：B站功能被关掉后，除查看/修改开关本身外，所有动作一律拒绝
  const bs = biliSettings.read();
  if (!bs.enabled && !['settings', 'setInteraction'].includes(action)) {
    return { ok: false, disabled: true, error: 'B站功能总开关已关闭。要让我去B站，先说「开启B站」（需确认）。' };
  }
  const c = ctxOf(ctx);

  if (action === 'settings') return { ok: true, ...bs };
  if (action === 'setInteraction') {
    const channel = String(a.channel || '');
    if (!CHANNELS[channel]) return { ok: false, error: '未知开关: ' + channel };
    if (a.confirm !== true) return { ok: false, needConfirm: true, pending: { channel, enabled: !!a.enabled },
      message: '确定' + (a.enabled ? '开启' : '关闭') + 'B站' + CHANNELS[channel] + '？请回复「确认」生效。' };
    const next = biliSettings.setOne(channel, !!a.enabled);
    return { ok: true, settings: next, message: 'B站' + CHANNELS[channel] + '已' + (a.enabled ? '开启' : '关闭') + '，设置界面已同步' };
  }
  if (action === 'activity') {
    if (a.stop === true) { activityStore.clear(c.uid || 1); return { ok: true, activity: null, message: '闲逛已停下' }; }
    const cur = activityStore.get(c.uid || 1);
    return { ok: true, activity: cur, description: activityStore.describe(c.uid || 1) };
  }

  let host = extensionHostModule.getExtensionHost();
  for (let i = 0; i < 10 && (!host || !host.has(SERVICE_ID)); i++) {
    await new Promise((r) => setTimeout(r, 300)); host = extensionHostModule.getExtensionHost();
  }
  if (!host || !host.has(SERVICE_ID)) return { ok: false, error: 'B站扩展包未安装或未加载' };
  const svc = host.getService(SERVICE_ID);
  if (!svc || typeof svc.execute !== 'function') return { ok: false, error: 'B站扩展包版本过旧，请更新扩展' };

  // 宿主只提供通用材料（联系人名单），B站动作与安全清洗全部由插件处理。
  let knownPersons = [];
  try {
    const people = await dbStorage.listPeople ? await dbStorage.listPeople() : [];
    knownPersons = (people || []).filter((p) => p && ['owner', 'family', 'friend'].includes(p.role))
      .flatMap((p) => [p.displayName, p.alias, p.personKey].filter(Boolean).map((x) => String(x))).filter((x) => x.length >= 2);
  } catch {}
  const browsing = action === 'discover' || action === 'round';
  if (browsing) activityStore.start('刷B站', c.uid || 1);
  const result = await svc.execute({ action, input: a, settings: bs, knownPersons, uid: c.uid || 1 });
  if (!result || typeof result !== 'object') return { ok: false, error: 'B站扩展返回无效结果' };
  const rest = { ...result };
  const plans = result.remember;
  delete rest.remember;
  delete rest.activity;
  if (Array.isArray(plans)) {
    const written = [];
    for (const plan of plans.slice(0, 50)) {
      if (!plan || typeof plan.content !== 'string' || !plan.content.trim() || plan.content.length > 4000) continue;
      const r = await memory.remember({
        content: plan.content,
        scope: 'self',
        source: 'observed',
        kind: ['fact', 'preference', 'event', 'rule'].includes(plan.kind) ? plan.kind : 'event',
        visibility: ['public', 'private', 'secret'].includes(plan.visibility) ? plan.visibility : 'private',
        importance: Math.max(1, Math.min(5, Number(plan.importance) || 3)),
      }, ctx);
      if (r && r.ok) written.push({ id: r.id, text: plan.meta && plan.meta.text, bvid: plan.meta && plan.meta.bvid });
    }
    if (action === 'discover' || action === 'explore') rest.written = written;
  }
  return rest;
}

function serviceProvider() {
  return extensionHostModule.getExtensionHost()?.get(SERVICE_ID)?.packId;
}

module.exports = { capability, dispatch, serviceProvider };
