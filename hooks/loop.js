import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Marks acproof's loop record (.git/acproof-loop) as stopped, when it is of this session, still says that the loop
 * runs, and `ours` accepts it. Never makes a record and never throws.
 * @param {{ session_id?: string, cwd?: string }} input the hook's JSON
 * @param {string} why
 * @param {(record: { state: string, why: string, at: number }) => boolean} ours
 */
export function markStopped(input, why, ours) {
  try {
    const cwd = input.cwd || process.cwd();
    const git = spawnSync('git', ['rev-parse', '--git-path', 'acproof-loop'], { cwd, encoding: 'utf8' });
    if (git.status !== 0) return;
    const file = resolve(cwd, git.stdout.trim());
    const record = JSON.parse(readFileSync(file, 'utf8'));
    if (record.session !== input.session_id || !['working', 'waiting'].includes(record.state) || !ours(record)) return;
    writeFileSync(file, `${JSON.stringify({ ...record, state: 'stopped', why, at: Date.now() })}\n`);
  } catch {
    // no record or an unreadable one: there is nothing to mark
  }
}
