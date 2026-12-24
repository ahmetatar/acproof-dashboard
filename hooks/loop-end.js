#!/usr/bin/env node
/**
 * Hook: acproof's Stop hook records when the loop stops, but it does not run when the user interrupts the agent, an API
 * error ends the turn or the session ends. This records it then. It always exits 0 without output.
 */
import { readFileSync } from 'node:fs';
import { markStopped } from './loop.js';

const WHY = { Interrupt: 'interrupted', StopFailure: 'api-error', SessionEnd: 'session-end' };
/** A record newer than this is of a prompt sent while the hook ran. */
const startedAt = Date.now() - process.uptime() * 1000;

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const why = WHY[input.hook_event_name];
  if (why) markStopped(input, why, (record) => record.at <= startedAt);
} catch {
  // not a hook's JSON
}
