const OpenAI = require("openai");

function analysisModel(id, uid) {
    if (!id) return null;
    const profile = require("../db/dbStorage").getModelProfile(uid, id);
    if (!profile?.key || !profile.endpoint || !profile.model) throw new Error("认知分析模型不可用，请重新选择");
    const baseURL = profile.endpoint.trim().replace(/\/chat\/completions\/?$/, "");
    const openai = new OpenAI({ apiKey: profile.key, baseURL, timeout: 30000, maxRetries: 0 });
    return { model: profile.model, openai };
}
module.exports = { analysisModel };
