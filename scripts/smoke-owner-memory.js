'use strict';
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const memory = require('../src/services/memory');
const migrate = require('../src/db/ownerMemoryCopy');

async function test(dir) {
  const original = path.join(dir, 'legacy.db');
  const output = path.join(dir, 'copy.db');
  const db = new Database(original);
  db.exec(`CREATE TABLE memories(id INTEGER PRIMARY KEY,subject TEXT,origin_session TEXT,deleted INTEGER,visibility TEXT,content TEXT);
    INSERT INTO memories VALUES
    (1,'person::_local','session_abc',0,'secret','remember me'),
    (2,'person::old','bot-a-private:old',0,'private','contact'),
    (3,'person::_local','bot-a-private:_local',0,'private','spoof'),
    (4,'person::_local','session_abc',1,'private','deleted'),
    (5,'person::123','session_abc',0,'private','ambiguous');`);
  db.close();
  const before = fs.readFileSync(original);
  assert.equal((await migrate(original)).eligible, 1);
  assert.equal((await migrate(original, output)).eligible, 1);
  await assert.rejects(migrate(original, output), { code: 'EEXIST' });
  assert.equal((await migrate(output, path.join(dir, 'again.db'))).eligible, 0);
  const copy = new Database(output);
  try {
    const rows = copy.prepare('SELECT * FROM memories ORDER BY id').all();
    assert.deepEqual(rows.map(r => r.subject), ['owner::local','person::old','person::_local','person::_local','person::123']);
    const store = { listMemories: async subjects => rows.filter(r => !r.deleted && subjects.includes(r.subject)) };
    const owner = { store, role: 'owner', counterpartId: 'new', sessionId: 'bot-a-private:new' };
    assert.deepEqual((await memory.list(owner)).map(r => r.id), [1]);
    assert.deepEqual((await memory.list({ ...owner, role: 'user', counterpartId: 'old' })).map(r => r.id), [2]);
    assert.deepEqual(await memory.list({ ...owner, isGroup: true }), []);
    store.addMemory = async row => { rows.push({ ...row, id: 6 }); return 6; };
    await memory.remember({ content: 'favorite jasmine tea', visibility: 'secret' }, owner);
    assert.deepEqual((await memory.list({ ...owner, counterpartId: 'rebound' })).map(r => r.id), [1,6]);
  } finally { copy.close(); }
  assert.deepEqual(fs.readFileSync(original), before);
  const restored = new Database(original, { readonly: true });
  assert.equal(restored.prepare('SELECT subject FROM memories WHERE id=1').get().subject, 'person::_local');
  restored.close();
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-memory-'));
test(dir).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
