import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ACPROOF, exampleRepo } from './helpers.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));

describe('the hooks that see the loop end', () => {
  let repo;
  const working = { session: 's1', state: 'working', why: 'prompt', feature: 'orders', at: 1000 };
  const loop = () => JSON.parse(repo.read('.git/acproof-loop'));

  /** Runs the command hooks.json has for the event, as Claude Code does. */
  const fire = (event, { cwd = repo.dir, session = 's1' } = {}) => {
    const { command } = read('hooks/hooks.json').hooks[event][0].hooks[0];
    const r = spawnSync('sh', ['-c', command], { cwd, env: { ...process.env, CLAUDE_PLUGIN_ROOT: ROOT }, encoding: 'utf8', input: JSON.stringify({ hook_event_name: event, session_id: session, cwd }) });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  };

  before(() => { repo = exampleRepo(); });
  after(() => repo.cleanup());
  beforeEach(() => repo.record('acproof-loop', working));

  for (const [event, why] of [['Interrupt', 'interrupted'], ['StopFailure', 'api-error'], ['SessionEnd', 'session-end']]) {
    it(`${event}: stopped, ${why}`, () => {
      const from = Date.now();
      fire(event);
      const { at, ...rest } = loop();
      assert.deepEqual(rest, { session: 's1', state: 'stopped', why, feature: 'orders' });
      assert.ok(at >= from);
    });
  }

  it('ends a loop that waits, and works from a subfolder', () => {
    repo.record('acproof-loop', { ...working, state: 'waiting', why: 'background' });
    mkdirSync(join(repo.dir, 'deep/er'), { recursive: true });
    fire('SessionEnd', { cwd: join(repo.dir, 'deep/er') });
    assert.equal(loop().why, 'session-end');
  });

  it('leaves the loop of another session alone', () => {
    fire('SessionEnd', { session: 's2' });
    assert.deepEqual(loop(), working);
  });

  it('keeps the reason of a loop that had stopped', () => {
    const stopped = { ...working, state: 'stopped', why: 'cap' };
    repo.record('acproof-loop', stopped);
    fire('SessionEnd');
    assert.deepEqual(loop(), stopped);
  });

  it('does not stop the turn of a prompt sent while it ran', () => {
    const next = { ...working, at: Date.now() + 60_000 };
    repo.record('acproof-loop', next);
    fire('Interrupt');
    assert.deepEqual(loop(), next);
  });

  it('makes no record where there is none, and passes over a broken one', () => {
    repo.rm('.git/acproof-loop');
    fire('Interrupt');
    assert.equal(existsSync(join(repo.dir, '.git/acproof-loop')), false);
    repo.write('.git/acproof-loop', '{"sess');
    fire('Interrupt');
    assert.equal(repo.read('.git/acproof-loop'), '{"sess');
    fire('SessionEnd', { cwd: '/' });
  });

  it('understands the record acproof itself writes', () => {
    repo.rm('.git/acproof-loop');
    const r = spawnSync(process.execPath, [ACPROOF, 'hook'], { cwd: repo.dir, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: repo.dir, prompt: 'go' }) });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(loop().state, 'working');
    fire('Interrupt');
    assert.equal(loop().state, 'stopped');
  });
});

it('the plugin and the package have one version', () => {
  assert.equal(read('.claude-plugin/plugin.json').version, read('package.json').version);
});
