/** Pure: the lines that hooks/activity.js wrote → what the session is doing. */

/**
 * @param {string | null} text .git/acproof-activity
 * @param {string | undefined} session the loop record's
 * @returns {Activity} agents: the subagents that run. tasks: what else ran in the background when the last turn ended.
 * @typedef {{ skill: { name: string, at: number } | null, agents: Array<{ id: string, name: string, at: number }>, tasks: string[] }} Activity
 */
export function readActivity(text, session) {
  let skill = null;
  let tasks = [];
  const agents = new Map();
  for (const line of (text ?? '').split('\n')) {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue; // empty or half written
    }
    if (!e || !session || e.session !== session) continue;
    if (e.event === 'skill') skill = { name: String(e.name), at: e.at };
    else if (e.event === 'agent-start') agents.set(e.id, { id: e.id, name: agentName(e.type), at: e.at });
    else if (e.event === 'agent-end') agents.delete(e.id);
    else if (e.event === 'stop' && Array.isArray(e.tasks)) {
      // the list is complete: an agent that is not on it ended without saying so
      const running = e.tasks.filter((t) => t.type === 'subagent');
      for (const id of agents.keys()) if (!running.some((t) => t.id === id)) agents.delete(id);
      for (const t of running) if (!agents.has(t.id)) agents.set(t.id, { id: t.id, name: agentName(t.agent), at: e.at });
      tasks = e.tasks.filter((t) => t.type !== 'subagent').map((t) => String(t.label));
    } else if (e.event === 'end') {
      skill = null;
      tasks = [];
      agents.clear();
    }
  }
  return { skill, agents: [...agents.values()], tasks };
}

/** `acproof:spec-reviewer` → `Spec reviewer`. */
function agentName(type) {
  const name = String(type || 'subagent').split(':').at(-1).replace(/[-_]+/g, ' ');
  return name[0].toUpperCase() + name.slice(1);
}
