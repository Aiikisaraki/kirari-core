'use strict';

// Run through test-core.cjs, which supplies an isolated SQLite home.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kirari-owner-jobs-'));
process.env.KIRARI_HOME = tmp;

const db = require('../src/db/dbStorage').getDb();
const { jobStore } = require('../src/session/jobStore');
const brief = require('../src/services/briefSchedule');
const presence = require('../src/services/presence/presenceSchedule');
const scheduler = require('../src/services/scheduledJobsService');
const now = Date.now();
const oldUid = 100001;
const history = [
  ['brief:100001:8', oldUid, 'daily_brief', now - 1000],
  ['presence:tick:100001', oldUid, 'daily_brief', now + 60000],
  ['brief:1:16-copy', 1, 'daily_brief', now - 1000],
  ['presence:tick:1-copy', 1, 'presence_tick', now - 1000],
];
const calls = [];
brief.fireDailyBrief = async job => calls.push(['brief', job.uid, job.jobId]);
presence.tickPresence = async uid => { calls.push(['presence', uid]); return { fired: false }; };
presence.tickProactive = async uid => calls.push(['idle', uid]);

function seed(jobId, uid, kind, dueAt, status = 'pending') {
  jobStore.save({
    jobId, sessionId: 'fixture', origin: 'core', uid, kind,
    title: 'fixture', payload: '', recurrence: 'daily',
    status, dueAt, createdAt: now, updatedAt: now,
  });
}

async function main() {
  db.prepare('INSERT INTO users (uid, username, password_hash) VALUES (?, ?, ?)').run(oldUid, 'legacy', '');
  db.prepare('INSERT INTO api_tokens (userid, token, view_password) VALUES (?, ?, ?)').run(oldUid, 'fixture', '');
  for (const row of history) seed(...row);
  seed('brief:1:8', 1, 'daily_brief', now - 1000);
  seed('presence:tick:1', 1, 'daily_brief', now - 1000);
  seed('legacy-contact-reminder', oldUid, 'reminder', now + 60000);
  seed('brief:100001:22', oldUid, 'daily_brief', now - 5000, 'fired');

  const { retireLegacyAutomaticJobs, OWNER_UID } = require('../src/services/ownerAutomaticJobs');
  assert.equal(retireLegacyAutomaticJobs(now), history.length);
  assert.equal(retireLegacyAutomaticJobs(now + 1), 0);
  for (const [jobId] of history) assert.equal(jobStore.get(jobId).status, 'cancelled');
  assert.equal(jobStore.get('legacy-contact-reminder').status, 'pending');
  assert.equal(jobStore.get('brief:100001:22').status, 'fired');

  assert.equal((await brief.ensureJobs(now)).created, 2);
  assert.equal((await brief.ensureJobs(now)).created, 0);
  presence.ensureJob(OWNER_UID, now);
  presence.ensureJob(OWNER_UID, now + 1);
  assert.equal(jobStore.get('brief:1:8').dueAt, now - 1000);
  assert.equal(jobStore.get('presence:tick:1').dueAt, now - 1000);
  assert.equal(jobStore.get('brief:100001:16'), undefined);

  // A legacy job arriving after startup still cannot reach a runner.
  seed('brief:100001:16', oldUid, 'daily_brief', now - 1000);
  await scheduler.scanOnce();
  await scheduler.scanOnce();
  await scheduler.tickProactiveIdle(now);
  assert.deepEqual(calls, [['brief', 1, 'brief:1:8'], ['presence', 1], ['idle', 1]]);
  assert.equal(jobStore.get('brief:100001:16').status, 'cancelled');
  assert.ok(jobStore.get('brief:1:8').dueAt > now);
  assert.ok(jobStore.get('presence:tick:1').dueAt > now);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE uid = ?').get(oldUid).n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM api_tokens WHERE userid = ?').get(oldUid).n, 1);
}

main().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
