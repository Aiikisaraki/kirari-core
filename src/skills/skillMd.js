const { importedSkills } = require("../extensions/resourceLibrary");
const { validSkillTool } = require("./toolValidation");
// src/skills/skillMd.js
// 阶段 D：SKILL.md 渐进披露装载器（core 侧）。
//
// 目录约定：<数据根>/skills/<skillId>/SKILL.md（逻辑名 skillsRoot / skillsJson，
// 见 src/kirariHome.js 的 LAYOUT）。扫描这些文件，用共享包的
// parseSkillMarkdown 严格解析；进 system 的只有「name: description」目录摘要，
// 模型需要时用 load_skill(name) 才把正文注入——装十个技能也不再 full-load 吃 token。
//
// 仍然兼容旧的 skills.json prompt 型技能：若没有 SKILL.md，则将 skills.json 里的
// prompt 直接作为一个「正文即指令」的技能纳入（渐进迁移，不破坏存量配置）。

const fs = require('fs');
const path = require('path');
const { parseSkillMarkdown, skillCatalogLine } = require('kirari-agent');
const { paths } = require('../dataDir');

const SKILLS_ROOT = paths.skillsRoot;
const SKILLS_JSON = paths.skillsJson;

let cache = null; // { parsed: ParsedSkill[] }，配置变更时由 invalidate() 清空

/** 扫描 <dataDir>/skills/*\/SKILL.md，解析为 ParsedSkill[]（失败只 warn 跳过）。 */
function inspectSkills(registered) {
    const issues = [];
    const parsed = scanSkillMd(issues, registered);
    const names = new Set();
    for (const skill of parsed) {
        const name = skill.meta.name;
        if (names.has(name)) issues.push(JSON.stringify(name) + " 技能同名，请检查目录和配置");
        names.add(name);
    }
    return ["磁盘可解析技能 " + parsed.length + " 个，按名称可区分 " + names.size + " 个", ...issues];
}

function scanSkillMd(issues = [], registered) {
  const parsed = [];
  if (fs.existsSync(SKILLS_ROOT)) {
    let entries = [];
    try {
      entries = fs.readdirSync(SKILLS_ROOT, { withFileTypes: true });
    } catch { issues.push("技能目录读取失败，请检查访问权限"); }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const file = path.join(SKILLS_ROOT, ent.name, 'SKILL.md');
      if (!fs.existsSync(file)) continue;
      try {
        // 第三参数 = 兜底名字（目录名）。Claude Code 等实现允许 SKILL.md 只写
        // description、以目录名当技能名；传入后这类技能也能直接用。
        parsed.push(parseSkillMarkdown(fs.readFileSync(file, 'utf8'), file, ent.name));
      } catch (e) {
        issues.push(JSON.stringify(ent.name) + " 的 SKILL.md 解析失败，请检查文件和头部字段");
        console.warn(`[skillMd] 解析失败（跳过）：${file} — ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  // 兼容旧 skills.json prompt 型：包成一个「正文即指令」的技能（标 source=json）。
  if (fs.existsSync(SKILLS_JSON)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(SKILLS_JSON, 'utf8'));
      if (!Array.isArray(cfg.skills)) issues.push("skills.json 缺少 skills 数组");
      for (const s of Array.isArray(cfg.skills) ? cfg.skills : []) {
        if (!s || typeof s !== "object") {
          issues.push("技能配置项格式错误");
          continue;
        }
        const label = JSON.stringify(String(s.name || s.id || "skill").slice(0, 64));
        if (s.enabled === false) {
          issues.push(label + " 已停用");
          continue;
        }
        if (Array.isArray(s.tools)) {
          const valid = s.tools.filter(validSkillTool).length;
          issues.push(label + " 工具配置 " + valid + "/" + s.tools.length +
              (registered ? "，当前登记 " + (registered.get(s.id) ?? 0) + " 个" : "") +
            (valid < s.tools.length ? "，请检查工具名、执行方式和 HTTP 地址" : ""));
        } else if (!String(s.prompt || "").trim()) {
          issues.push(label + " 缺少提示词或工具定义");
        }
        if (!s.prompt || !String(s.prompt).trim()) continue;
        const name = String(s.name || s.id || 'skill').slice(0, 64);
        const description = String(s.description || '').slice(0, 200) || name;
        // 用 SKILL.md 语法包一层，交给共享包统一解析，保持单一解析路径。
        const md = `---\nname: ${name}\ndescription: ${description.replace(/\n/g, ' ')}\n---\n${s.prompt}`;
        try {
          parsed.push(parseSkillMarkdown(md, `skills.json:${name}`));
        } catch { issues.push(JSON.stringify(name) + " 的提示词解析失败"); }
      }
    } catch { issues.push("skills.json 读取失败，请检查 JSON 格式"); }
  }
  return parsed;
}

/** 取全部解析好的技能（带缓存）。 */
function getSkills() {
  if (!cache) cache = { parsed: scanSkillMd() };
    const base = cache.parsed;
    const names = new Set(base.map(skill => skill.meta.name));
    return [...base, ...importedSkills(path.dirname(SKILLS_ROOT)).filter(skill => !names.has(skill.meta.name))];
}

/** 配置变更后调用，令缓存失效。 */
function invalidate() {
  cache = null;
}

/**
 * 生成进 system 的目录摘要（不含正文）。
 *
 * 每条描述截到 160 字：标准技能常写几百字的触发条件，全文进目录会白烧 token，
 * 而目录的用途只是让模型认出「要不要加载」。真正需要全文时走 load_skill。
 */
const CATALOG_DESC_MAX = 160;

function catalogBlock() {
  const skills = getSkills();
  if (!skills.length) return '';
  return '\n\n# 可用技能（需要时用 load_skill 加载完整说明）\n' + skills.map((s) => skillCatalogLine(s, CATALOG_DESC_MAX)).join('\n');
}

/** 按 name 查正文（load_skill 用）；大小写敏感，找不到返回 undefined。 */
function loadBody(name) {
  return getSkills().find((s) => s.meta.name === name)?.body;
}

/** 目录里是否有这个技能（供 load_skill 的能力描述动态提示，可选）。 */
function hasSkill(name) {
  return getSkills().some((s) => s.meta.name === name);
}

module.exports = {
  inspectSkills,
  SKILLS_ROOT,
  getSkills,
  invalidate,
  catalogBlock,
  loadBody,
  hasSkill,
};
