import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findAcproof } from '../src/acproof.js';
import { openProject } from '../src/project.js';
import { startServer } from '../src/server.js';
import { Watcher } from '../src/watcher.js';
import { ACPROOF, exampleRepo } from './helpers.js';

const BIN = fileURLToPath(new URL('../bin/acproof-dashboard.js', import.meta.url));

/** A request with any Host and method: { status, body }. */
const ask = (port, path, { method = 'GET', host = `127.0.0.1:${port}` } = {}) => new Promise((done, fail) => {
  const req = request({ port, host: '127.0.0.1', path, method, headers: { Host: host } }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; });
    res.on('end', () => done({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', fail);
  req.end();
});

/** The snapshots pushed on /api/events: next(test) resolves with the first one, from now on or not read yet, that passes. */
function listen(port) {
  const seen = [];
  let wake = () => {};
  const req = request({ port, host: '127.0.0.1', path: '/api/events' }, (res) => {
    let text = '';
    res.on('data', (d) => {
      text += d;
      const parts = text.split('\n\n');
      text = parts.pop();
      for (const p of parts) if (p.startsWith('data: ')) seen.push(JSON.parse(p.slice(6)));
      wake();
    });
    res.on('error', () => {});
  });
  req.on('error', () => {});
  req.end();
  return {
    async next(test) {
      const end = Date.now() + 15_000;
      for (;;) {
        while (seen.length) {
          const s = seen.shift();
          if (test(s)) return s;
        }
        if (Date.now() > end) throw new Error('no such snapshot was pushed in 15 s');
        await new Promise((r) => { wake = r; setTimeout(r, 200); });
      }
    },
    close: () => req.destroy(),
  };
}

describe('the dashboard on a real project', () => {
  let repo;
  let server;
  let project;
  before(async () => {
    repo = exampleRepo();
    project = await openProject(join(repo.dir, 'src'));
    server = await startServer(new Watcher(project, ACPROOF, { interval: 100 }), 0);
  });
  after(async () => {
    await server?.close();
    repo?.cleanup();
  });

  it('serves the snapshot, read from the branch each feature is on, and leaves no worktree behind', async () => {
    repo.git('switch', '-q', '-c', 'feature/create-order');
    repo.write('docs/features/create-order/progress.md', '# P\n\n## today\n\n- **Did:** a note\n');
    repo.git('commit', '-qam', 'note');
    repo.git('switch', '-q', 'main');
    const s = JSON.parse((await ask(server.port, '/api/snapshot')).body);
    assert.equal(s.error, null);
    assert.equal(s.loop, null);
    assert.deepEqual(s.features.map((f) => [f.id, f.phase, f.ref, f.acs.length]), [['orders', 0, 'main', 2], ['create-order', 1, 'feature/create-order', 3]]);
    assert.equal(s.features[1].note.title, 'today', 'read from its own branch while main is checked out');
    assert.equal(repo.git('worktree', 'list').split('\n').length, 1);
  });

  it('pushes a change of the records, of the branch and of an uncommitted file', async () => {
    const page = listen(server.port);
    try {
      await page.next((s) => s.loaded);
      repo.record('acproof-loop', { session: 's1', state: 'working', why: 'prompt', feature: null, at: 1 });
      assert.equal((await page.next((s) => s.loop)).loop.state, 'working');
      repo.git('switch', '-q', 'feature/create-order');
      assert.equal((await page.next((s) => s.current)).project.branch, 'feature/create-order');
      const progress = 'docs/features/create-order/progress.md';
      repo.write(progress, `${repo.read(progress)}\n## day 8\n\n- **Did:** more\n`);
      await page.next((s) => s.features[1].note?.title === 'day 8');
      repo.write(progress, repo.read(progress).replace('day 8', 'day 9'));
      await page.next((s) => s.features[1].note?.title === 'day 9'); // git status says the same as before
    } finally {
      page.close();
      repo.git('checkout', '-q', '--', '.');
      repo.git('switch', '-q', 'main');
    }
  });

  it('keeps the last features while an acproof run holds the lock, and when the plan is broken', async () => {
    const plan = 'docs/features/PLAN.md';
    const page = listen(server.port);
    try {
      await page.next((s) => s.loaded && s.project.branch === 'main');
      const first = (s) => s.features[0].acs[0];
      const id = first(JSON.parse((await ask(server.port, '/api/snapshot')).body)).id;
      const feature = JSON.parse((await ask(server.port, '/api/snapshot')).body).features[0].id;
      repo.record('acproof-run', { pid: process.pid, what: `acproof verify ${feature}`, tests: { [id]: 'running' } });
      const busy = await page.next((s) => s.busy);
      assert.equal(first(busy).verdict, 'test-running');
      assert.deepEqual([busy.running, busy.features[0].step], [`acproof verify ${feature}`, 'Done']);
      repo.write(plan, `${repo.read(plan)}\n### \`late\` Late\n\nLater.\n`);
      await new Promise((r) => { setTimeout(r, 500); });
      assert.equal(JSON.parse((await ask(server.port, '/api/snapshot')).body).features.length, 2, 'the plan is not read during the run');
      repo.rm('.git/acproof-run');
      assert.equal(first(await page.next((s) => !s.busy)).verdict, 'test-running', 'not back to before the run while its result is read');
      const after = await page.next((s) => !s.busy && s.features.length === 3);
      assert.notEqual(first(after).verdict, 'test-running');
      repo.write(plan, repo.read(plan).replace('### `late` Late', '### `late` Late\n\n- **Depends:** `nobody`'));
      const broken = await page.next((s) => s.error);
      assert.match(broken.error.message, /nobody/);
      assert.equal(broken.features.length, 3);
      repo.git('checkout', '-q', '--', '.');
      await page.next((s) => !s.error && s.features.length === 2);
    } finally {
      page.close();
    }
  });

  it('runs acproof plan only when something it reads changed', async () => {
    const log = join(repo.dir, '.git/calls');
    const wrapper = join(repo.dir, '.git/counting-acproof');
    writeFileSync(wrapper, `#!/bin/sh\necho "$@ $GIT_OPTIONAL_LOCKS" >> '${log}'\nexec '${process.execPath}' '${ACPROOF}' "$@"\n`);
    chmodSync(wrapper, 0o755);
    const calls = () => (existsSync(log) ? spawnSync('cat', [log], { encoding: 'utf8' }).stdout.trim().split('\n') : []);
    const watcher = new Watcher(project, wrapper);
    await Promise.all([watcher.refresh(), watcher.refresh()]);
    repo.record('acproof-loop', { session: 's2', state: 'stopped', why: 'ended', feature: null, at: 2 });
    assert.equal(JSON.parse(await watcher.refresh()).loop.state, 'stopped');
    assert.deepEqual(calls(), ['plan --json 0']);
    repo.git('commit', '-q', '--allow-empty', '-m', 'more');
    await watcher.refresh();
    assert.equal(calls().length, 2);
    await watcher.close();
  });

  it('is read-only, and answers only to its own name', async () => {
    const { port } = server;
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) assert.equal((await ask(port, '/api/snapshot', { method })).status, 405, method);
    for (const host of ['evil.example', `evil.example:${port}`, '127.0.0.1', '127.0.0.1:1']) assert.equal((await ask(port, '/', { host })).status, 403, host);
    const page = await ask(port, '/', { host: `localhost:${port}` });
    assert.equal(page.status, 200);
    assert.match(page.headers['content-security-policy'], /^default-src 'self';/);
    for (const path of ['/app.js', '/theme.js', '/style.css', '/icon.svg', '/archivo-latin.woff2']) assert.equal((await ask(port, path)).status, 200, path);
    for (const path of ['/../package.json', '/%2e%2e/package.json', '/api', '/constructor']) assert.equal((await ask(port, path)).status, 404, path);
  });

  it('the page builds no HTML from text', () => {
    const js = spawnSync('cat', [fileURLToPath(new URL('../public/app.js', import.meta.url))], { encoding: 'utf8' }).stdout;
    assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });
});

it('takes the next port when one is taken', async () => {
  const other = createServer();
  await new Promise((r) => { other.listen(0, '127.0.0.1', r); });
  const taken = other.address().port;
  const server = await startServer({ close: async () => {} }, taken);
  assert.ok(server.port > taken && server.port <= taken + 20);
  await server.close();
  other.close();
});

describe('finding acproof', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acproof-dashboard-find-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (path) => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), '', { mode: 0o755 });
    return join(dir, path);
  };

  it('looks at ACPROOF_BIN, then the plugin, then the PATH', () => {
    const own = file('own.js');
    const onPath = file('bin/acproof');
    const user = file('user/bin/acproof.js');
    const local = file('local/bin/acproof.js');
    const env = { CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: join(dir, 'bin') };
    assert.equal(findAcproof('/p', env), onPath);
    mkdirSync(join(dir, 'claude/plugins'), { recursive: true });
    const install = (entries) => writeFileSync(join(dir, 'claude/plugins/installed_plugins.json'), JSON.stringify({ plugins: { 'acproof@acproof': entries } }));
    const forUser = { scope: 'user', installPath: join(dir, 'user') };
    install([forUser, { scope: 'project', projectPath: '/p', installPath: join(dir, 'local') }]);
    assert.equal(findAcproof('/p', env), local);
    assert.equal(findAcproof('/q', env), user, 'not the one of another project');
    install([{ scope: 'user', installPath: join(dir, 'gone') }]);
    assert.equal(findAcproof('/p', env), onPath, 'an install that is gone');
    assert.equal(findAcproof('/p', { ...env, ACPROOF_BIN: own }), own);
    assert.equal(findAcproof('/p', { ...env, ACPROOF_BIN: join(dir, 'nope') }), null, 'a wrong ACPROOF_BIN is not passed over');
    assert.equal(findAcproof('/p', { CLAUDE_CONFIG_DIR: dir, PATH: '' }), null);
  });
});

describe('a server without a page', () => {
  it('says so once none was open for the time given, not while one is', async () => {
    const repo = exampleRepo();
    let idle = 0;
    const server = await startServer(new Watcher(await openProject(repo.dir), ACPROOF), 0, { idle: 300, onIdle: () => { idle += 1; } });
    const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
    try {
      const page = listen(server.port);
      await page.next(() => true);
      await wait(700);
      assert.equal(idle, 0);
      page.close();
      await wait(700);
      assert.equal(idle, 1);
    } finally {
      await server.close();
      repo.cleanup();
    }
  });
});

describe('the command', () => {
  it('refuses wrong arguments and a folder without acproof', () => {
    const run = (args, cwd = tmpdir()) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' });
    assert.equal(run(['--help']).status, 0);
    assert.equal(run(['--port', 'x']).status, 64);
    assert.equal(run(['--port', '70000']).status, 64);
    assert.equal(run(['--what']).status, 64);
    const r = run(['--no-open']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not inside a git repository/);
  });

  it('ends on Ctrl-C and lets a plan under way remove its worktree', async () => {
    const repo = exampleRepo();
    try {
      repo.git('switch', '-q', '-c', 'feature/orders');
      repo.git('commit', '-q', '--allow-empty', '-m', 'work');
      repo.git('switch', '-q', 'main');
      const child = spawn(process.execPath, [BIN, '--no-open', '--port', '0'], { cwd: repo.dir, env: { ...process.env, ACPROOF_BIN: ACPROOF }, detached: true });
      const port = await new Promise((done) => {
        let out = '';
        child.stdout.on('data', (d) => {
          out += d;
          const m = /127\.0\.0\.1:(\d+)/.exec(out);
          if (m) done(Number(m[1]));
        });
      });
      ask(port, '/api/snapshot').catch(() => {}); // cut off by the end of the server
      const worktrees = join(repo.dir, '.git/worktrees');
      const held = () => existsSync(worktrees) && readdirSync(worktrees).length > 0;
      for (let i = 0; i < 500 && !held(); i += 1) await new Promise((r) => { setTimeout(r, 10); });
      assert.ok(held(), 'the plan is under way');
      const ended = new Promise((done) => { child.on('exit', done); });
      process.kill(-child.pid, 'SIGINT'); // the whole group, as a terminal does
      assert.equal(await ended, 0);
      assert.equal(held(), false);
    } finally {
      repo.cleanup();
    }
  });
});
