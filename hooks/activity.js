#!/usr/bin/env node
/**
 * Hook: records in .git/acproof-activity what acproof's own records do not say: which of its skills the agent took up,
 * which subagents run, and what still runs in the background when a turn ends. One JSON line per event, only ever
 * appended, since subagents start and end at the same time; src/activity.js reads it. It always exits 0 without output.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Past this size a new session keeps only the last lines. */
const MOST = 256 * 1024;
const KEEP = 200;

/** @returns {object | null} the event to record, or null */
function eventOf(input) {
  const skill = (name) => (/^acproof:/.test(name ?? '') ? { event: 'skill', name: name.slice('acproof:'.length) } : null);
  switch (input.hook_event_name) {
    case 'PreToolUse': return input.agent_id ? null : skill(input.tool_input?.skill);
    case 'UserPromptExpansion': return skill(input.command_name);
    case 'SubagentStart': return { event: 'agent-start', id: input.agent_id, type: input.agent_type };
    case 'SubagentStop': return { event: 'agent-end', id: input.agent_id };
    case 'Stop': return Array.isArray(input.background_tasks) ? { event: 'stop', tasks: input.background_tasks.map(task) } : null;
    case 'SessionEnd': return { event: 'end' };
    default: return null;
  }
}

const task = (t) => ({ id: t.id, type: t.type, agent: t.agent_type, label: String(t.description || t.command || t.name || t.type || '').slice(0, 120) });

try {
  const at = Math.round(Date.now() - process.uptime() * 1000);
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const cwd = input.cwd || process.cwd();
  const git = spawnSync('git', ['rev-parse', '--show-toplevel', '--git-path', 'acproof-activity'], { cwd, encoding: 'utf8' });
  const [root, path] = git.stdout.trim().split('\n');
  if (git.status === 0 && existsSync(join(root, '.acproof/config.json'))) {
    const file = resolve(cwd, path);
    if (input.hook_event_name === 'SessionStart') {
      if (existsSync(file) && statSync(file).size > MOST) writeFileSync(file, `${readFileSync(file, 'utf8').trimEnd().split('\n').slice(-KEEP).join('\n')}\n`);
    } else {
      const event = eventOf(input);
      if (event) appendFileSync(file, `${JSON.stringify({ session: input.session_id, at, ...event })}\n`);
    }
  }
} catch {
  // display only: never hold the agent up
}
