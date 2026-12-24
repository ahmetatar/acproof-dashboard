#!/usr/bin/env node
/**
 * Hook: acproof's Stop hook records when the loop stops, but it does not run when the user interrupts the agent, an API
 * error ends the turn or the session ends. This marks the loop's record (.git/acproof-loop) as stopped then. It touches
 * only a record of the same session that still says the loop runs, creates none, and always exits 0 without output.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const WHY = { Interrupt: 'interrupted', StopFailure: 'api-error', SessionEnd: 'session-end' };
/** A record newer than this is of a prompt sent while the hook ran. */
const startedAt = Date.now() - process.uptime() * 1000;

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const why = WHY[input.hook_event_name];
  const cwd = input.cwd || process.cwd();
  const git = spawnSync('git', ['rev-parse', '--git-path', 'acproof-loop'], { cwd, encoding: 'utf8' });
  if (why && git.status === 0) {
    const file = resolve(cwd, git.stdout.trim());
    const record = JSON.parse(readFileSync(file, 'utf8'));
    if (record.session === input.session_id && ['working', 'waiting'].includes(record.state) && record.at <= startedAt) {
      writeFileSync(file, `${JSON.stringify({ ...record, state: 'stopped', why, at: Date.now() })}\n`);
    }
  }
} catch {
  // no record or an unreadable one: there is nothing to mark
}
