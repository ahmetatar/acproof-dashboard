#!/usr/bin/env node
/**
 * Hook on /acproof-dashboard:open: starts the dashboard and blocks the command with the address as the reason. The
 * agent gets no turn, so it costs nothing and acproof's loop does not start. acproof's own hook has taken the command for
 * a prompt by then and recorded that the loop works, with no Stop hook to come: that is put right here.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { markStopped } from './loop.js';

const startedAt = Date.now() - process.uptime() * 1000;
let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  // the hook's own folder is the project's too
}
const bin = fileURLToPath(new URL('../bin/acproof-dashboard.js', import.meta.url));
const r = spawnSync(process.execPath, [bin, '--detach'], { cwd: input.cwd || process.cwd(), encoding: 'utf8', timeout: 20_000 });
const reason = (r.status === 0 ? r.stdout : r.stderr)?.trim() || `the dashboard did not start (${r.error?.message ?? `exit ${r.status}`})`;
markStopped(input, 'no-turn', (record) => record.why === 'prompt' && record.at > startedAt - 10_000);
console.log(JSON.stringify({ decision: 'block', reason }));
