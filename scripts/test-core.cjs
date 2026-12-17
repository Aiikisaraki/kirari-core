'use strict';
// Run reviewed local smoke scripts only. Deployment probes must stay opt-in.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const suites = [
  'bili-compat',
  'bili-dedup', 'bili-digest', 'biolock-memory', 'conversation-context',
  'device-block', 'digest-dates', 'guest-delivery', 'adapter-delivery', 'adapter-loopback', 'identity-canonical',
  'identity-isolation', 'memory-disclosure', 'memory-judge', 'memory-materials', 'owner-memory', 'resource-lifecycle', 'tool-refresh', 'mcp-health', 'extension-health', 'extension-protocol', 'extension-settings', 'node-inspection', 'persona-file',
  'presence-policy', 'proactive-context', 'proactive-idle', 'proactive-runner', 'proactive', 'prompt-voice', 'social',
  'stale-jobs', 'thinking', 'tool-routing', 'voice-compat', 'work-report', 'workspace',
];
const root = path.resolve(__dirname, '..');
const selected = process.argv.length > 2 ? process.argv.slice(2) : suites;
for (const name of selected) {
  if (!suites.includes(name)) throw new Error('Unknown suite: ' + name);
}

function run(name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kirari-core-test-'));
  try {
    // Legacy migration can look beside src/ even with KIRARI_HOME set.
    const home = path.join(tmp, 'home');
    const file = 'smoke-' + name + '.js';
    fs.mkdirSync(home);
    fs.mkdirSync(path.join(tmp, 'scripts'));
    fs.cpSync(path.join(root, 'src'), path.join(tmp, 'src'), {recursive:true});
    fs.copyFileSync(path.join(root, 'package.json'), path.join(tmp, 'package.json'));
    fs.copyFileSync(path.join(__dirname, file), path.join(tmp, 'scripts', file));
    const env = {
      NODE_ENV:'test', NODE_PATH:path.join(root, 'node_modules'),
      KIRARI_HOME:home, KIRARI_DATA_DIR:home, PET_API_DATA_DIR:home,
      KIRARI_DESKTOP_DATA_DIR:path.join(tmp, 'desktop'),
      KIRARI_WORKSPACE:path.join(tmp, 'workspace'),
      TMP:tmp, TEMP:tmp, TMPDIR:tmp, HOME:tmp, USERPROFILE:tmp,
      APPDATA:tmp, LOCALAPPDATA:tmp,
    };
    for (const key of ['PATH','SystemRoot','ComSpec','PATHEXT','TZ','LANG']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const result = spawnSync(process.execPath, [path.join('scripts', file)], {
      cwd:tmp, env, timeout:60000, encoding:'utf8', windowsHide:true,
    });
    if (result.error || result.status !== 0) {
      console.error('FAIL', name, result.error || result.signal || result.status);
      console.error(result.stdout, result.stderr);
      return false;
    }
    console.log('PASS', name);
    return true;
  } finally {
    fs.rmSync(tmp, {recursive:true, force:true, maxRetries:3});
  }
}

const failed = selected.filter(name => !run(name));
console.log('Core smoke:', selected.length - failed.length, '/', selected.length);
if (failed.length) {
  console.error('Failed suites:', failed.join(', '));
  process.exitCode = 1;
}
