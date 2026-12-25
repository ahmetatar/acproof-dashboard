import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

/**
 * The acproof CLI: where it is, and how it is run. The dashboard only ever runs its `acproof plan --json`, which changes
 * nothing in the project.
 */

/** Every child process gets this: a background `git status` must not take index.lock from the agent's commit. */
export const childEnv = () => ({ ...process.env, GIT_OPTIONAL_LOCKS: '0' });

export const INSTALL_HELP = [
  'acproof was not found. The dashboard looks for it in this order:',
  '  1. ACPROOF_BIN, the path of its bin/acproof.js',
  '  2. the Claude Code plugin: /plugin marketplace add ahmetatar/acproof, then /plugin install acproof@acproof',
  '  3. acproof on the PATH: npm install -g acproof',
].join('\n');

/**
 * The path of the acproof CLI, or null.
 * @param {string} root the project's root: a plugin installed for this project wins over one installed for the user
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function findAcproof(root, env = process.env) {
  if (env.ACPROOF_BIN) return existsSync(env.ACPROOF_BIN) ? env.ACPROOF_BIN : null;
  return fromPlugin(root, env) ?? fromPath(env);
}

function fromPlugin(root, env) {
  const file = join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'plugins', 'installed_plugins.json');
  let entries;
  try {
    entries = JSON.parse(readFileSync(file, 'utf8')).plugins['acproof@acproof'];
  } catch {
    return null;
  }
  if (!Array.isArray(entries)) return null;
  const found = entries
    .filter((e) => typeof e?.installPath === 'string')
    .filter((e) => !e.projectPath || real(e.projectPath) === root)
    .sort((a, b) => Number(Boolean(b.projectPath)) - Number(Boolean(a.projectPath)))
    .map((e) => join(e.installPath, 'bin', 'acproof.js'));
  return found.find((p) => existsSync(p)) ?? null;
}

function fromPath(env) {
  for (const dir of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const file = join(dir, 'acproof');
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // not here
    }
  }
  return null;
}

function real(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Runs a command and collects its output. Never rejects.
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string, input?: string, detached?: boolean, signal?: AbortSignal, timeout?: number }} options
 * @returns {Promise<{ code: number | null, out: Buffer, err: string, missing?: boolean }>} missing: there is no such command
 */
export function run(command, args, { cwd, input, detached = false, signal, timeout }) {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, env: childEnv(), detached, signal, timeout, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => done({ code: null, out: Buffer.alloc(0), err: e.message, missing: e.code === 'ENOENT' }));
    child.on('close', (code) => done({ code, out: Buffer.concat(out), err: Buffer.concat(err).toString() }));
    child.stdin.on('error', () => {}); // it ended before it read everything
    child.stdin.end(input);
  });
}

/**
 * `acproof plan --json`. It adds and removes a git worktree per feature branch, so it must always run to its end: it
 * gets its own process group (Ctrl-C in the terminal does not reach it) and no timeout.
 * @param {string} bin
 * @param {string} root
 * @returns {Promise<{ rows: PlanRow[] } | { error: string }>}
 * @typedef {{ id: string, title: string, dependsOn: string[], phase: number, state: string, ref: string | null }} PlanRow
 */
export async function readPlan(bin, root) {
  const js = /\.[cm]?js$/.test(bin);
  const r = await run(js ? process.execPath : bin, [...(js ? [bin] : []), 'plan', '--json'], { cwd: root, detached: true });
  if (r.code !== 0) return { error: r.err.trim() || `acproof plan exited ${r.code}` };
  try {
    const rows = JSON.parse(r.out.toString());
    if (!Array.isArray(rows)) throw new Error('not a list');
    return { rows };
  } catch (e) {
    return { error: `acproof plan --json printed something else than its features: ${e.message}` };
  }
}
