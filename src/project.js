import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { run } from './acproof.js';

/**
 * What the dashboard reads from a project: its settings, acproof's records in the git folder, the feature files. Its own
 * record there, acproof-dashboard, says where it runs in the background.
 */

const CONFIG_FILE = '.acproof/config.json';
const DEFAULTS = { base: 'main', featuresDir: 'docs/features', featureBranch: 'feature/', maxIterations: 10 };
const RECORDS = ['acproof-loop', 'acproof-stop', 'acproof-phase-run', 'acproof-run', 'acproof-test-swap', 'acproof-dashboard', 'acproof-pr.json', 'acproof-pr-wait.json', 'acproof-activity'];
const FEATURE_FILES = { spec: 'spec.md', tasks: 'tasks.md', progress: 'progress.md', report: 'report.json' };

async function git(root, args, input) {
  const r = await run('git', args, { cwd: root, input });
  if (r.code !== 0) throw new Error(`git ${args[0]}: ${r.err.trim() || `exit ${r.code}`}`);
  return r.out;
}

/**
 * The acproof project `cwd` is in. Throws, with what to do, when there is none.
 * @param {string} cwd
 */
export async function openProject(cwd) {
  const top = await run('git', ['rev-parse', '--show-toplevel'], { cwd });
  if (top.code !== 0) throw new Error('not inside a git repository. Run acproof-dashboard in a project that uses acproof.');
  const root = realpathSync(top.out.toString().trim());
  if (!existsSync(join(root, CONFIG_FILE))) {
    throw new Error(`acproof is not set up in ${root} (no ${CONFIG_FILE}). Set it up with the acproof:setup skill first.`);
  }
  // the git folder differs in a worktree, so git says where each record is
  const names = (await git(root, ['rev-parse', ...RECORDS.flatMap((n) => ['--git-path', n]), '--git-path', 'HEAD'])).toString().trim().split('\n');
  const paths = names.map((p) => (isAbsolute(p) ? p : join(root, p)));
  return new Project(root, Object.fromEntries(RECORDS.map((n, i) => [n, paths[i]])), paths.at(-1));
}

export class Project {
  constructor(root, records, headFile) {
    this.root = root;
    this.records = records;
    this.headFile = headFile;
  }

  /** config.json over acproof's defaults. Throws when it is not valid JSON. */
  config() {
    let raw;
    try {
      raw = JSON.parse(readFileSync(join(this.root, CONFIG_FILE), 'utf8'));
    } catch (e) {
      throw new Error(`${CONFIG_FILE} cannot be read: ${e.message}`);
    }
    const c = { ...DEFAULTS, ...raw };
    return { ...c, featuresDir: String(c.featuresDir).replace(/\/+$/, '') };
  }

  /** acproof's records, each null when it is not there or half written. run and prWait: only while the process lives. */
  readRecords() {
    const read = (name) => {
      try {
        const v = JSON.parse(readFileSync(this.records[name], 'utf8'));
        return v && typeof v === 'object' ? v : null;
      } catch {
        return null;
      }
    };
    const held = read('acproof-run');
    const wait = read('acproof-pr-wait.json');
    return {
      loop: read('acproof-loop'),
      stop: read('acproof-stop'),
      phaseRun: read('acproof-phase-run'),
      run: held && isAlive(held.pid) ? held : null,
      pr: read('acproof-pr.json'),
      prWait: wait && isAlive(wait.pid) ? wait : null,
      swapped: existsSync(this.records['acproof-test-swap']),
      activity: readText(this.records['acproof-activity']),
    };
  }

  /** The checked-out branch, or null on a detached HEAD. */
  async branch() {
    return (await git(this.root, ['branch', '--show-current'])).toString().trim() || null;
  }

  /**
   * A cheap value that changes when what `acproof plan` reads may have changed: the branches, the checked-out one, the
   * working tree, and the workflow's documents (an edit of a file that is already changed does not show in git status).
   * @param {string} featuresDir
   */
  async signature(featuresDir) {
    const [refs, status] = await Promise.all([
      git(this.root, ['for-each-ref', '--format=%(HEAD)%(refname) %(objectname)', 'refs/heads']),
      git(this.root, ['status', '--porcelain']),
    ]);
    const files = [this.headFile, join(this.root, CONFIG_FILE), join(this.root, featuresDir, 'PLAN.md')];
    for (const d of dirs(join(this.root, featuresDir))) {
      for (const f of [...Object.values(FEATURE_FILES), 'lock.json']) files.push(join(this.root, featuresDir, d, f));
    }
    return [refs, status, ...files.map(stamp)].join('\0');
  }

  /**
   * The files of each feature as text (null: not there), read where acproof read its state: the working tree when
   * `ref` is checked out, else the branch's last commit; nothing without a ref. specAt: when the working tree's spec.md
   * was last written.
   * @param {Array<{ id: string, ref: string | null }>} rows
   * @param {string} featuresDir
   * @param {string | null} branch the checked-out branch
   * @returns {Promise<Map<string, FeatureFiles>>}
   * @typedef {{ spec: string | null, tasks: string | null, progress: string | null, report: string | null, specAt: number | null }} FeatureFiles
   */
  async featureFiles(rows, featuresDir, branch) {
    const out = new Map(rows.map((r) => [r.id, { spec: null, tasks: null, progress: null, report: null, specAt: modified(join(this.root, featuresDir, r.id, FEATURE_FILES.spec)) }]));
    const wanted = [];
    for (const { id, ref } of rows) {
      if (!ref) continue;
      for (const [key, name] of Object.entries(FEATURE_FILES)) {
        const path = `${featuresDir}/${id}/${name}`;
        if (ref === branch) out.get(id)[key] = readText(join(this.root, path));
        else wanted.push({ id, key, object: `refs/heads/${ref}:${path}` });
      }
    }
    if (wanted.length) {
      const blobs = parseBatch(await git(this.root, ['cat-file', '--batch'], `${wanted.map((w) => w.object).join('\n')}\n`));
      wanted.forEach((w, i) => { out.get(w.id)[w.key] = blobs[i] ?? null; });
    }
    return out;
  }
}

/**
 * The answers of `git cat-file --batch`, in order: "<sha> <type> <size>\n<content>\n", or "<object> missing\n".
 * @param {Buffer} buffer
 * @returns {Array<string | null>}
 */
export function parseBatch(buffer) {
  const out = [];
  let at = 0;
  while (at < buffer.length) {
    const eol = buffer.indexOf(10, at);
    if (eol === -1) break;
    const header = /^[0-9a-f]+ (\w+) (\d+)$/.exec(buffer.toString('utf8', at, eol));
    at = eol + 1;
    if (!header) {
      out.push(null);
      continue;
    }
    const end = at + Number(header[2]);
    out.push(header[1] === 'blob' ? buffer.toString('utf8', at, end) : null);
    at = end + 1;
  }
  return out;
}

/** Whether a process lives. EPERM: it does, as another user's. */
export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function dirs(path) {
  try {
    return readdirSync(path, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch {
    return [];
  }
}

function modified(path) {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

function stamp(path) {
  try {
    const s = statSync(path);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return '-';
  }
}
