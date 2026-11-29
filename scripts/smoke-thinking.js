// scripts/smoke-thinking.js
// 思考模式的回归测试（2026-11-26 报障，2026-11-30 定为最终实现）。
//
// 用户原话：「思考模式的开关在哪里，我感觉它只能一问一答，不能进一步推理，感觉略蠢」
//
// 四轮实测才定下来的结论（每一条都对应一次方向修正，别轻易推翻）：
//   · reasoning_effort 在这个代理上**无效**（none/low/high 随机重叠）→ 不用它
//   · thinking:{type:'disabled'} 是**唯一真正能关掉**思考的参数（reasoning_tokens 归 0）
//   · 开思考时复杂问题会吃 2700~12850 token，预算不足 → 正文 0 字 + 兜底模板话
//   · 关掉思考后复杂问题仍能答好（12s/1961字 vs 32s/2685字），快 3 倍且不截断
// 所以：off = 关思考（桌宠默认），auto/on = 开思考并给足预算。

const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const T = require(path.join(ROOT, 'src/services/reply/thinking'));

let checks = 0;
let failures = 0;
function section(t) { console.log('\n=== ' + t + ' ==='); }
function check(name, cond, detail) {
  checks += 1;
  if (cond) console.log('  \u2713 ' + name + (detail ? '  (' + detail + ')' : ''));
  else { failures += 1; console.log('  \u2717 ' + name + (detail ? '  (' + detail + ')' : '')); }
}

section('关思考：只有 thinking.type=disabled 真正有效');
check('off 关思考', T.shouldDisableThinking('off') === true);
check('auto 不关', T.shouldDisableThinking('auto') === false);
check('on 不关', T.shouldDisableThinking('on') === false);
check('未知值按不关处理（保守）', T.shouldDisableThinking('nonsense') === false);
const offParams = T.withReasoning({ model: 'x' }, 'off');
check('off 发 thinking.type=disabled', offParams.thinking && offParams.thinking.type === 'disabled', JSON.stringify(offParams.thinking));
check('off 不发 reasoning_effort（实测无效）', offParams.reasoning_effort === undefined);
const onParams = T.withReasoning({ model: 'x' }, 'on');
check('on 发 thinking.type=enabled', onParams.thinking && onParams.thinking.type === 'enabled');
const autoParams = T.withReasoning({ model: 'x' }, 'auto');
check('auto 不加任何 thinking 字段（用供应商默认）', autoParams.thinking === undefined);
check('所有档位都不发 reasoning_effort', ['off','auto','on'].every((m) => T.withReasoning({}, m).reasoning_effort === undefined));

section('token 预算托底（防「想了半天没说话」）');
check('off 保底 2500（关思考后够写完整回答）', T.tokensForMode(1500, 'off') === 2500, String(T.tokensForMode(1500, 'off')));
check('auto 保底 6000（实测思考要 2700+）', T.tokensForMode(1500, 'auto') === 6000, String(T.tokensForMode(1500, 'auto')));
check('on 保底 10000（实测最长 12850）', T.tokensForMode(1500, 'on') === 10000, String(T.tokensForMode(1500, 'on')));
check('用户配得更大时尊重配置', T.tokensForMode(20000, 'off') === 20000);
check('坏值回落到该模式保底', T.tokensForMode(0, 'auto') === 6000);
check('预算随档位单调递增', T.tokensForMode(1,'off') < T.tokensForMode(1,'auto') && T.tokensForMode(1,'auto') < T.tokensForMode(1,'on'));

section('截断与饿死判定');
check('finish=length 判截断', T.isTruncated('length') === true);
check('finish=stop 不算截断', T.isTruncated('stop') === false);
check('null 不算截断', T.isTruncated(null) === false);
check('空正文+长思考=饿死', T.starvedByReasoning('', 'x'.repeat(300)) === true);
check('支持传 token 数', T.starvedByReasoning('', 3000) === true);
check('有正文就不饿死', T.starvedByReasoning('有话说', 3000) === false);
check('短思考不误报', T.starvedByReasoning('', 50) === false);

section('参数形状安全');
const base = { model: 'm', messages: [], max_tokens: 2500 };
const merged = T.withReasoning(base, 'off');
check('原有字段全部保留', merged.model === 'm' && merged.max_tokens === 2500);
check('不修改入参对象', base.thinking === undefined);
check('只新增 thinking 一个键', Object.keys(merged).length === Object.keys(base).length + 1);

console.log('\n共 ' + checks + ' 项检查，失败 ' + failures + ' 项');
if (failures > 0) process.exitCode = 1;