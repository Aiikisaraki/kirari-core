'use strict';
// Run offline. Without an output path this only counts candidates.
const Database = require('better-sqlite3');
const fs = require('node:fs');

function inspect(db, apply) {
  const rows = db.prepare("SELECT id, subject, origin_session FROM memories WHERE subject LIKE 'person::%' AND deleted=0").all();
  const move = apply && db.prepare(`UPDATE memories SET subject='owner::local',
    about_person=CASE WHEN about_person=? THEN NULL ELSE about_person END WHERE id=?`);
  let eligible = 0;
  for (const row of rows) {
    const sid = row.origin_session || '';
    const key = row.subject.slice(8);
    // Account numbers and historic people.role alone never establish ownership.
    if (!/^(?:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|session_[\w-]+|console-[\w-]+)$/i.test(sid)) continue;
    if (key !== sid && !['_local', 'local', 'uid=1', 'uid:1', '__builtin__'].includes(key)) continue;
    if (apply) move.run(key, row.id);
    eligible++;
  }
  return { eligible, unchanged: rows.length - eligible, applied: apply };
}

async function migrate(input, output) {
  if (!input) throw new Error('Usage: node src/db/ownerMemoryCopy.js INPUT [NEW_COPY]');
  const source = new Database(input, { readonly: true, fileMustExist: true });
  let reserved = false;
  try {
    if (!output) return inspect(source, false);
    fs.closeSync(fs.openSync(output, 'wx', 0o600));
    reserved = true;
    await source.backup(output);
    const copy = new Database(output, { fileMustExist: true });
    try {
      const result = copy.transaction(() => {
        if (!copy.pragma('table_info(memories)').some(c => c.name === 'about_person')) {
          copy.exec('ALTER TABLE memories ADD COLUMN about_person TEXT');
        }
        return inspect(copy, true);
      })();
      if (copy.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('Invalid copy');
      return result;
    } finally { copy.close(); }
  } catch (error) {
    if (reserved) fs.rmSync(output, { force: true });
    throw error;
  } finally { source.close(); }
}

module.exports = migrate;
if (require.main === module) migrate(...process.argv.slice(2)).then(console.log).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
