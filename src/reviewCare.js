const { Care } = require("./care");
const { homeDir } = require("./kirariHome");
const local = require("./session/localSession");
const { isOwnerLocalSession } = require("./services/ownerIdentity");

let timer;
let generation = 0;

function schedule(session, uid) {
    if (!session || session !== local.currentSessionIdSync() || !isOwnerLocalSession(session)) return;
    const token = ++generation;
    const valid = () => generation === token && session === local.currentSessionIdSync();
    clearTimeout(timer);
    timer = setTimeout(async () => {
        const connection = require("./ai/connectionAiContext");
        let ctx;
        try {
            const care = new Care(homeDir);
            const state = care.read();
            if (!state.afterChat || !valid()) return;
            const rows = await require("./session/sessionManager").getSessionMessages(session, 16);
            await care.review(rows, async input => {
                const model = require("./ai/analysisModel").analysisModel(state.analysisModel, uid);
                if (model) return require("./ai/memoryJudge").analyzeCareTurn(model, input);
                ctx = await connection.createConnectionAiContext(uid);
                return require("./ai/memoryJudge").analyzeCareTurn(ctx, input);
            }, require("./services/memory").isSensitive, valid, session);
        } catch {
            console.warn("[care] 对话后分析未完成");
        } finally {
            if (ctx) connection.cleanupConnectionAiContext(ctx);
        }
    }, 5000);
    timer.unref();
}
module.exports = { schedule };
