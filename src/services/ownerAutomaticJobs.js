const OWNER_UID = 1;
const BRIEF_SLOTS = [8, 16, 22];
const ownerBriefIds = BRIEF_SLOTS.map(slot => `brief:${OWNER_UID}:${slot}`);
const ownerPresenceId = `presence:tick:${OWNER_UID}`;

function isOwnerAutomaticJob(job) {
  if (job.uid !== OWNER_UID) return false;
  if (job.jobId === ownerPresenceId) return true;
  return job.kind === 'daily_brief' && ownerBriefIds.includes(job.jobId);
}

function retireLegacyAutomaticJobs(now = Date.now()) {
  const db = require('../db/dbStorage').getDb();
  return db.prepare(`
    UPDATE scheduled_jobs SET status = 'cancelled', updated_at = ?
    WHERE status = 'pending'
      AND kind IN ('daily_brief', 'presence_tick')
      AND (uid IS NOT ? OR (job_id != ? AND
        (kind != 'daily_brief' OR job_id NOT IN (?, ?, ?))))
  `).run(now, OWNER_UID, ownerPresenceId, ...ownerBriefIds).changes;
}

module.exports = { OWNER_UID, BRIEF_SLOTS, ownerPresenceId, isOwnerAutomaticJob, retireLegacyAutomaticJobs };
