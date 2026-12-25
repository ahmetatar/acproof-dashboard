import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readChecks, readGithub, readPull } from '../src/github.js';
import { openProject } from '../src/project.js';
import { Watcher } from '../src/watcher.js';
import { ACPROOF, exampleRepo } from './helpers.js';

const GH = fileURLToPath(new URL('gh.js', import.meta.url));

it('reads the last run of each check, and links only to the web', () => {
  const run = (name, startedAt, status, conclusion, extra = {}) => ({ name, workflowName: 'CI', startedAt, status, conclusion, ...extra });
  const checks = readChecks([
    run('test', '2026-01-01T10:00:00Z', 'COMPLETED', 'FAILURE'),
    run('test', '2026-01-01T11:00:00Z', 'IN_PROGRESS', ''),
    run('lint', '2026-01-01T10:00:00Z', 'COMPLETED', 'SKIPPED', { detailsUrl: 'javascript:alert(1)' }),
    run('scan', '2026-01-01T10:00:00Z', 'COMPLETED', 'CANCELLED'),
    { context: 'deploy', state: 'ERROR', targetUrl: 'https://ci/1' },
    { context: 'old', state: 'PENDING' },
  ]);
  assert.deepEqual(checks.map((c) => [c.name, c.state, c.url]), [['deploy', 'fail', 'https://ci/1'], ['lint', 'pass', null], ['old', 'running', null], ['scan', 'stopped', null], ['test', 'running', null]]);
  assert.equal(readPull({ number: 1, mergeable: 'UNKNOWN' }).conflict, false);
});

describe('asking GitHub', () => {
  let repo;
  const env = { ...process.env };
  const ask = (done = []) => readGithub(repo.dir, { base: 'main', done });
  const pr = (extra) => ({ number: 3, title: 'T', url: 'https://gh/3', headRefName: 'feature/create-order', headRefOid: repo.git('rev-parse', 'feature/create-order'), baseRefName: 'main', ...extra });
  const say = (answer) => repo.write('.git/gh.json', JSON.stringify(answer));
  before(() => {
    repo = exampleRepo();
    repo.git('branch', 'feature/create-order');
    mkdirSync(join(repo.dir, '.git/bin'));
    symlinkSync(GH, join(repo.dir, '.git/bin/gh'));
    chmodSync(GH, 0o755);
    process.env.PATH = [join(repo.dir, '.git/bin'), dirname(process.execPath), env.PATH].join(delimiter);
    process.env.FAKE_GH = join(repo.dir, '.git/gh.json');
  });
  after(() => {
    Object.assign(process.env, env);
    delete process.env.FAKE_GH;
    repo.cleanup();
  });

  it('does not ask without a remote, and says why there is no answer', async () => {
    assert.deepEqual(await ask(), { state: 'none' });
    repo.git('remote', 'add', 'origin', 'https://github.com/x/y.git');
    for (const [fail, state] of [['none of the git remotes configured for this repository point to a known GitHub host.', 'none'], ['To get started with GitHub CLI, please run:  gh auth login', 'no-login'], ['HTTP 502', 'failed']]) {
      say({ fail });
      assert.deepEqual(await ask(), { state });
    }
    const path = process.env.PATH;
    process.env.PATH = join(repo.dir, '.git/none');
    mkdirSync(process.env.PATH);
    symlinkSync(findGit(path), join(process.env.PATH, 'git'));
    assert.deepEqual(await ask(), { state: 'no-gh' });
    process.env.PATH = path;
  });

  it('counts the commits that are not pushed, and tells a merged branch from one that went on', async () => {
    const pushed = pr({ mergedAt: new Date(Date.now() + 60_000).toISOString() });
    say({ open: [], merged: [pushed] });
    assert.equal((await ask(['feature/create-order'])).merged.length, 1);
    assert.equal((await ask([])).merged.length, 0);
    repo.git('switch', '-q', 'feature/create-order');
    repo.git('commit', '-q', '--allow-empty', '-m', 'more');
    repo.git('switch', '-q', 'main');
    assert.equal((await ask(['feature/create-order'])).merged.length, 0);
    say({ open: [pushed] });
    assert.equal((await ask()).pulls[0].unpushed, 1);
    say({ open: [pr({ headRefOid: 'f'.repeat(40) })] });
    assert.equal((await ask()).pulls[0].unpushed, 0, 'GitHub has commits that are not here');
  });

  it('is published to the page, and an answer that fails keeps the last one', async () => {
    say({ open: [pr()] });
    const watcher = new Watcher(await openProject(repo.dir), ACPROOF, { interval: 50 });
    const until = async (test) => {
      for (let i = 0; i < 300; i += 1) {
        const s = watcher.json && JSON.parse(watcher.json);
        if (s && test(s)) return s;
        await new Promise((r) => { setTimeout(r, 50); });
      }
      throw new Error('no such snapshot in 15 s');
    };
    watcher.subscribe(() => {});
    try {
      const s = await until((x) => x.pulls.length);
      assert.deepEqual([s.github.state, s.pulls[0].number, s.pulls[0].feature], ['ok', 3, 'create-order']);
      say({ fail: 'HTTP 502' });
      watcher.askAt = 0;
      const old = await until((x) => x.github.state === 'failed');
      assert.deepEqual([old.pulls.length, old.github.at], [1, s.github.at]);
    } finally {
      await watcher.close();
    }
  });
});

/** Where git is on a PATH. */
function findGit(path) {
  for (const dir of path.split(delimiter)) {
    try {
      readFileSync(join(dir, 'git'));
      return join(dir, 'git');
    } catch {
      // not here
    }
  }
  throw new Error('no git on the PATH');
}
