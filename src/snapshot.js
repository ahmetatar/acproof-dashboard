import { readActivity } from './activity.js';

/** Pure: what was read from the project → the snapshot the page draws. No file, git or clock access here. */

export const STEPS = ['Spec', 'Approval', 'Build', 'Verify', 'Evaluate', 'Done'];

const STEP_OF = {
  'no-spec': 'Spec',
  draft: 'Approval',
  approved: 'Build',
  stale: 'Build',
  failing: 'Build',
  'lock-broken': 'Build',
  unevaluated: 'Evaluate',
  'needs-human': 'Evaluate',
  done: 'Done',
};

/** The states in which report.json is about the code and the approval as they are now. */
const REPORT_COUNTS = new Set(['failing', 'unevaluated', 'needs-human', 'done']);

/** Why the loop stopped when no Stop hook ran: what the last one listed says nothing about now. */
const CUT_OFF = new Set(['interrupted', 'api-error', 'session-end']);

const NO_GITHUB = { state: 'none', at: null, pulls: [], merged: [] };

/** The templates keep their examples in HTML comments. */
const withoutComments = (text) => text.replace(/<!--[\s\S]*?-->/g, '');

/**
 * @param {string | null} text spec.md
 * @returns {Array<{ id: string, title: string }>}
 */
export function parseAcs(text) {
  return [...withoutComments(text ?? '').matchAll(/^### `(AC-\d+)`[ \t]*(.*)$/gm)].map((m) => ({ id: m[1], title: m[2].trim() }));
}

/**
 * The last entry of progress.md.
 * @param {string | null} text
 * @returns {{ title: string, body: string } | null}
 */
export function parseLastNote(text) {
  const last = withoutComments(text ?? '').split(/^## /m).slice(1).at(-1);
  if (!last) return null;
  const [title, ...body] = last.split('\n');
  return { title: title.trim(), body: body.join('\n').trim() };
}

/**
 * The spec's ACs with the verdict that counts: `pass` (also signed off by a human), `fail`, `needs-human`, `pending`
 * (its tests pass, the evaluator has not judged it) or `unverified` (no report about the code as it is).
 * @param {string} state the feature's state
 * @param {string | null} spec spec.md
 * @param {string | null} report report.json
 */
export function readAcs(state, spec, report) {
  let r = null;
  if (REPORT_COUNTS.has(state)) {
    try {
      r = JSON.parse(report ?? 'null');
    } catch {
      // half written: the next refresh reads it whole
    }
  }
  const judged = new Map((Array.isArray(r?.acs) ? r.acs : []).map((a) => [a.id, a]));
  return parseAcs(spec).map(({ id, title }) => {
    const ac = judged.get(id);
    if (!ac) return { id, title, verdict: 'unverified', reason: '', signedOff: false };
    const signedOff = ac.verdict === 'needs-human' && Boolean(r.signoffs?.[id]);
    return { id, title, verdict: signedOff ? 'pass' : ac.verdict, reason: String(ac.reason ?? ''), signedOff };
  });
}

/**
 * The ACs while something works on them. A verify that runs says how far their tests are, and what an earlier report said
 * no longer counts: `test-running`, `test-pass`, `test-fail`, or `unverified` for one whose turn has not come. The
 * evaluator takes them in any order and records all its verdicts at once, so all that wait for it are `judging`.
 * @param {ReturnType<typeof readAcs>} acs
 * @param {{ tests: Record<string, string> | null | undefined, judging: boolean }} now tests: null before the first one runs
 */
function liveAcs(acs, { tests, judging }) {
  if (tests) return acs.map((a) => ({ ...a, verdict: Object.hasOwn(tests, a.id) ? `test-${tests[a.id]}` : 'unverified', reason: '', signedOff: false }));
  return judging ? acs.map((a) => (a.verdict === 'pending' ? { ...a, verdict: 'judging', reason: '' } : a)) : acs;
}

/**
 * @param {{
 *   name: string,
 *   branch: string | null,
 *   config: { base: string, featureBranch: string, maxIterations: number },
 *   rows: import('./acproof.js').PlanRow[] | null,
 *   files: Map<string, import('./project.js').FeatureFiles>,
 *   records: { loop: any, stop: any, phaseRun: any, run: any, ended?: any, swapped: boolean, pr?: any, prWait?: any, activity?: string | null },
 *   github?: { state: string, at: number | null, pulls: import('./github.js').Pull[], merged: import('./github.js').Merged[] },
 *   error: { message: string, at: number } | null,
 * }} input rows: null before the first plan was read. records.ended: the run that just ended, until its report is read
 */
export function buildSnapshot({ name, branch, config, rows, files, records, github = NO_GITHUB, error }) {
  const running = records.run ? String(records.run.what ?? 'acproof') : null;
  const run = records.run ?? records.ended;
  const verifying = /\bverify\s+(\S+)/.exec(run?.what ?? '')?.[1] ?? null;

  const recorded = readLoop(records.loop);
  const activity = readActivity(records.activity, records.loop?.session);
  const cutOff = CUT_OFF.has(recorded?.why);
  const agents = cutOff ? [] : activity.agents;
  const tasks = cutOff ? [] : activity.tasks;
  // acproof lets the agent stop while a test run or a human's command goes on in the background: the work has not ended
  const loop = recorded?.state === 'stopped' && !cutOff && (agents.length || tasks.length || running)
    ? { ...recorded, state: 'waiting', why: 'background' }
    : recorded;
  const active = Boolean(loop) && loop.state !== 'stopped';

  const onBranch = branch?.startsWith(config.featureBranch) ? branch.slice(config.featureBranch.length) : null;
  const checkedOut = (rows ?? []).some((r) => r.id === onBranch) ? onBranch : null;
  const specced = checkedOut ? null : speccedFeature(rows ?? [], files, activity.skill);
  const current = checkedOut ?? specced;

  const features = (rows ?? []).map((row) => {
    const f = files.get(row.id) ?? {};
    const writing = active && row.id === specced;
    const step = writing ? 'Spec' : STEP_OF[row.state] ?? 'Build';
    const acs = liveAcs(readAcs(row.state, f.spec, f.report), {
      tests: verifying === row.id ? run.tests : null,
      judging: row.id === current && agents.some((a) => a.name === 'Evaluator'),
    });
    return {
      id: row.id,
      title: row.title || row.id,
      dependsOn: row.dependsOn ?? [],
      phase: row.phase,
      state: row.state,
      writing,
      ref: row.ref,
      step: step === 'Build' && verifying === row.id ? 'Verify' : step,
      merged: row.state === 'done' && row.ref === config.base,
      acs,
      acsPassed: acs.filter((a) => a.verdict === 'pass').length,
      note: parseLastNote(f.progress),
    };
  });

  const phases = [...new Set(features.map((f) => f.phase))].sort((a, b) => a - b).map((n) => {
    const ids = features.filter((f) => f.phase === n);
    return { n, features: ids.map((f) => f.id), done: ids.filter((f) => f.state === 'done').length };
  });

  const fixes = config.extensions?.pr?.fixes ?? 3;
  const pulls = github.pulls.map((p) => buildPull(p, features, config.base, records, fixes));

  return {
    project: { name, branch, base: config.base },
    loaded: rows !== null,
    error,
    loop,
    skill: active ? activity.skill?.name ?? null : null,
    agents,
    tasks,
    running,
    busy: Boolean(records.run) || records.swapped,
    iteration: iteration(records, current, config.maxIterations),
    phaseRun: Number.isInteger(records.phaseRun?.phase)
      ? { phase: records.phaseRun.phase, move: records.phaseRun.moves ?? 0, max: config.maxIterations }
      : null,
    current,
    features,
    phases,
    github: { state: github.state, at: github.at },
    pulls,
    waiting: waitingOnHuman(features, pulls, github.merged, { branch, base: config.base }),
  };
}

/**
 * The feature whose spec the spec skill works on, for a branch that names none (specs are written on the base): the one
 * whose spec.md was written last since the skill started. Null before one was: never guessed.
 */
function speccedFeature(rows, files, skill) {
  if (skill?.name !== 'spec') return null;
  const written = rows
    .filter((r) => STEPS.indexOf(STEP_OF[r.state]) < STEPS.indexOf('Build') && files.get(r.id)?.specAt >= skill.at)
    .sort((a, b) => files.get(b.id).specAt - files.get(a.id).specAt);
  return written[0]?.id ?? null;
}

/** The loop's record, or null when there is none or it is not one: never guessed. */
function readLoop(loop) {
  if (!loop || !['working', 'waiting', 'stopped'].includes(loop.state)) return null;
  return { state: loop.state, why: String(loop.why ?? ''), feature: loop.feature ?? null, at: Number(loop.at) || null };
}

/** How often the loop sent the agent back on the current feature; the count belongs to the session that made it. */
function iteration({ loop, stop }, current, max) {
  if (!current || !loop || !stop || stop.session !== loop.session) return null;
  const n = stop.counts?.[current];
  return Number.isInteger(n) ? { n, max } : null;
}

/**
 * A pull request with its feature, its CI as one state, what the pr extension's agent does about it, and what it needs
 * from the human (null: nothing now). The extension's records count only for the commit that the pull request is at.
 */
function buildPull({ checks, fork, sha, ...p }, features, base, records, fixes) {
  const own = !fork && p.base === base;
  const has = (state) => checks.some((c) => c.state === state);
  const ci = !checks.length ? 'none' : ['fail', 'stopped', 'running'].find(has) ?? 'pass';
  const last = !fork && records.pr?.[p.branch]?.sha === sha ? records.pr[p.branch] : null;
  const fixing = last && !last.gaveUp && ((last.result === 'conflict' && p.conflict) || (last.result === 'red' && ci === 'fail' && last.reds <= fixes));
  const agent = fixing ? 'fixing' : !fork && records.prWait?.sha === sha ? 'waiting' : null;
  const needs = agent ? null
    : p.unpushed ? 'push'
    : p.conflict ? 'conflict'
    : ci === 'fail' || ci === 'stopped' ? 'ci'
    : ci === 'running' ? null
    : p.draft ? 'draft' : 'review';
  return { ...p, feature: (own && features.find((f) => f.ref === p.branch)?.id) || null, ci, checks, agent, needs };
}

/**
 * What only the human can move on, in build order: approvals and sign-offs first, then the merges. A sign-off's command
 * ends at --note, which acproof requires: the page adds what the human writes. A done feature whose pull request needs
 * nothing from the human now (CI runs, the agent fixes it) is not here; one merged on GitHub only has to be pulled.
 */
function waitingOnHuman(features, pulls, merged, { branch, base }) {
  const out = [];
  for (const f of features) {
    if (f.state === 'draft' && !f.writing) out.push({ kind: 'approve', id: f.id, title: f.title, command: `/acproof:approve ${f.id}` });
    if (f.state !== 'needs-human') continue;
    for (const ac of f.acs.filter((a) => a.verdict === 'needs-human')) {
      out.push({ kind: 'signoff', id: f.id, title: f.title, ac: ac.id, acTitle: ac.title, reason: ac.reason, command: `/acproof:signoff ${f.id} ${ac.id} --note` });
    }
  }
  for (const f of features) {
    if (f.state !== 'done' || f.merged) continue;
    const pull = pulls.find((p) => p.feature === f.id);
    const gone = !pull && merged.find((p) => p.branch === f.ref);
    if (gone) out.push({ kind: 'pull', id: f.id, title: f.title, number: gone.number, command: branch === base ? 'git pull --ff-only' : `git fetch origin ${base}:${base}` });
    else if (!pull || pull.needs) out.push({ kind: 'merge', id: f.id, title: f.title, branch: f.ref, pull: pull?.number ?? null });
  }
  return out;
}
