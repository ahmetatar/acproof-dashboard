import { run } from './acproof.js';

/**
 * The open pull requests and their checks, asked of GitHub through its CLI (gh), which has the login. Read only, and
 * the only thing here that uses the network.
 */

/** The most pull requests asked for. */
export const LIMIT = 50;
const TIMEOUT = 30_000;
const FIELDS = 'number,title,url,headRefName,headRefOid,baseRefName,isDraft,isCrossRepository,mergeable,statusCheckRollup';
const MERGED_FIELDS = 'number,url,headRefName,headRefOid,baseRefName,isCrossRepository,mergedAt';

const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE']);
const STOPPED = new Set(['CANCELLED', 'ACTION_REQUIRED', 'STALE']);

/**
 * What GitHub says now. Never rejects.
 * @param {string} root
 * @param {{ base: string, done: string[], signal?: AbortSignal }} options done: the branches of features that are done
 *   and not on the base here; one without an open pull request may have been merged on GitHub
 * @returns {Promise<{ state: 'ok', pulls: Pull[], merged: Merged[] } | { state: 'none' | 'no-gh' | 'no-login' | 'failed' }>}
 *   none: the project is not on GitHub
 */
export async function readGithub(root, { base, done, signal }) {
  const remotes = await run('git', ['remote'], { cwd: root });
  if (!remotes.out.toString().trim()) return { state: 'none' };
  const list = (state, limit, fields) => run('gh', ['pr', 'list', '--state', state, '--limit', String(limit), '--json', fields], { cwd: root, signal, timeout: TIMEOUT });
  try {
    const open = await list('open', LIMIT, FIELDS);
    if (open.code !== 0) return { state: problem(open) };
    const pulls = JSON.parse(open.out.toString()).map(readPull);
    const own = (p) => !p.fork && p.base === base;
    const without = done.filter((b) => !pulls.some((p) => own(p) && p.branch === b));
    let merged = [];
    if (without.length) {
      const r = await list('merged', LIMIT, MERGED_FIELDS);
      if (r.code !== 0) return { state: problem(r) };
      merged = JSON.parse(r.out.toString()).map(readMerged).filter((p) => own(p) && without.includes(p.branch));
    }
    const tips = await readTips(root);
    for (const p of pulls) p.unpushed = own(p) && tips.has(p.branch) ? await commitsAfter(root, p) : 0;
    const current = [];
    for (const p of merged) {
      // a branch that went on after its merge, as a reopened feature's does, is not merged
      if (p.at >= (tips.get(p.branch) ?? Infinity) && !await commitsAfter(root, p)) current.push(p);
    }
    return { state: 'ok', pulls, merged: current };
  } catch {
    return { state: 'failed' };
  }
}

function problem({ code, missing, err }) {
  if (missing) return 'no-gh';
  if (/none of the git remotes|no git remotes/i.test(err)) return 'none';
  return code === 4 || /gh auth login|HTTP 401/i.test(err) ? 'no-login' : 'failed';
}

/** When each local branch got its last commit, in milliseconds. */
async function readTips(root) {
  const r = await run('git', ['for-each-ref', '--format=%(committerdate:unix) %(refname:lstrip=2)', 'refs/heads'], { cwd: root });
  return new Map(r.out.toString().split('\n').filter(Boolean).map((l) => [l.slice(l.indexOf(' ') + 1), Number(l.split(' ', 1)[0]) * 1000]));
}

/** How many commits the local branch has that the pull request has not; 0 when its head is not here: GitHub is ahead. */
async function commitsAfter(root, { sha, branch }) {
  const r = await run('git', ['rev-list', '--count', `${sha}..refs/heads/${branch}`], { cwd: root });
  return r.code === 0 ? Number(r.out.toString()) : 0;
}

const webUrl = (url) => (/^https?:\/\//.test(url ?? '') ? url : null);

/**
 * @typedef {{ number: number, title: string, url: string | null, branch: string, base: string, sha: string,
 *   fork: boolean, draft: boolean, conflict: boolean, checks: Check[], unpushed: number }} Pull
 * @typedef {{ name: string, state: 'pass' | 'fail' | 'stopped' | 'running', url: string | null }} Check
 * @typedef {{ number: number, url: string | null, branch: string, base: string, sha: string, fork: boolean, at: number }} Merged
 */
const common = (p) => ({ number: p.number, url: webUrl(p.url), branch: p.headRefName, base: p.baseRefName, sha: p.headRefOid, fork: Boolean(p.isCrossRepository) });
const readMerged = (p) => ({ ...common(p), at: Date.parse(p.mergedAt) || 0 });

/** @returns {Pull} */
export function readPull(p) {
  return { ...common(p), title: String(p.title ?? ''), draft: Boolean(p.isDraft), conflict: p.mergeable === 'CONFLICTING', checks: readChecks(p.statusCheckRollup), unpushed: 0 };
}

/**
 * The last run of each check: a check run (GitHub Actions) has a status and a conclusion, a commit status has a state.
 * @returns {Check[]}
 */
export function readChecks(rollup) {
  const last = new Map();
  for (const c of rollup ?? []) {
    const name = c.name ?? c.context ?? 'check';
    const key = `${c.workflowName ?? ''}/${name}`;
    const at = Date.parse(c.startedAt) || 0;
    if (last.has(key) && last.get(key).at > at) continue;
    const result = c.status && c.status !== 'COMPLETED' ? '' : c.conclusion || c.state;
    const state = PASSED.has(result) ? 'pass' : FAILED.has(result) ? 'fail' : STOPPED.has(result) ? 'stopped' : 'running';
    last.set(key, { at, check: { name, state, url: webUrl(c.detailsUrl ?? c.targetUrl) } });
  }
  return [...last.values()].map((x) => x.check).sort((a, b) => a.name.localeCompare(b.name));
}
