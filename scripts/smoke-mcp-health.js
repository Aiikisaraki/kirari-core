'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const { McpManager } = require('../src/mcp/mcpClient');

async function run() {
    const requests = [];
    let failed = true;
    const server = http.createServer((req, res) => {
        let data = '';
        req.on('data', chunk => data += chunk);
        req.on('end', () => {
            const { method, id } = JSON.parse(data);
            requests.push([req.url, method]);
            if (req.url === '/auth' && failed) {
                res.writeHead(401);
                return res.end('sensitive');
            }
            const result = method === 'tools/list' ? { tools: req.url === '/empty' ? [] : [{ name: 'demo' }] } : {};
            res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const manager = new McpManager();
    try {
        const base = 'http://127.0.0.1:' + server.address().port;
        const { runSkillTool } = require('../src/skills/skillTools');
        assert.equal(await runSkillTool({ exec: { kind: 'http', url: base + '/auth', method: 'POST' } }, {}), 'HTTP 401');
        manager.applyConfig(['ok', 'auth', 'empty', 'off'].map(id => ({
            id, transport: 'http', url: base + '/' + id, enabled: id !== 'off',
        })));
        const tools = await manager.collectTools();
        assert.deepEqual(tools.map(t => t.name), ['mcp__ok__demo']);
        assert.match(manager.health.get('auth'), /认证失败/);
        assert.match(manager.health.get('off'), /已停用/);
        assert.match(manager.health.get('empty'), /清单为空/);
        const other = manager.conns.get("ok");
        failed = false;
        requests.length = 0;
        const refreshed = await manager.collectTools("auth");
        assert.equal(manager.conns.get("ok"), other);
        assert.deepEqual(refreshed.map(t => t.name).sort(), ["mcp__auth__demo", "mcp__ok__demo"]);
        assert.ok(requests.every(([url, method]) => url === "/auth" && method !== "tools/call"));
        failed = true;
        assert.deepEqual((await manager.collectTools("auth")).map(t => t.name), ["mcp__ok__demo"]);
        await assert.rejects(manager.collectTools("off"));
        assert.doesNotMatch(JSON.stringify([...manager.health]), /sensitive|127\.0\.0\.1/);
    } finally {
        manager.closeAll();
        server.close();
    }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
