'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kirari-tool-refresh-'));
process.env.KIRARI_HOME = home;
process.env.KIRARI_DATA_DIR = home;
const { McpManager } = require('../src/mcp/mcpClient');
const mcp = require('../src/mcp/mcpManager');

async function test() {
    assert.equal(path.resolve(mcp.skillsFilePath()), path.join(home, "skills", "skills.json"));
    const reports = [];
    mcp.onToolsChanged(() => reports.push([...mcp.getLocalToolNames()]));
    const skill = { id: 'demo', name: 'demo', enabled: true, tools: [
        { name: 'run', exec: { kind: 'echo' } },
        { name: 'missing' },
        { name: 'bad', exec: { kind: 'http', url: 'https://' } },
        { name: 'local', exec: { kind: 'http', url: 'file:///private' } },
    ] };
    mcp.writeSkills([skill]);
    await Promise.all([mcp.refreshTools(), mcp.refreshTools({ immediate: true })]);
    assert.deepEqual(reports, [['skill__demo__run']]);

    let finish;
    McpManager.prototype.collectTools = () => new Promise(resolve => { finish = resolve; });
    const older = mcp.refreshTools({ immediate: true });
    McpManager.prototype.collectTools = async () => [];
    mcp.writeSkills([{ ...skill, enabled: false }]);
    await mcp.refreshTools({ immediate: true });
    finish([{ name: 'mcp__old__run', execute() {} }]);
    await older;
    assert.deepEqual(reports, [['skill__demo__run'], []]);
    mcp.writeSkills([]);
    await mcp.refreshTools({ immediate: true });
    assert.deepEqual(mcp.readSkills(), []);
    assert.equal(mcp.getLocalToolNames().size, 0);
}
test().finally(() => fs.rmSync(home, { recursive: true, force: true })).catch(error => { console.error(error); process.exitCode = 1; });
