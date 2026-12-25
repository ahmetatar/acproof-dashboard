import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

describe('the hook that records what the agent does', () => {
  const FILE = '.git/acproof-activity';
  let repo;
  const fire = (input, cwd = repo.dir) => {
    const r = spawnSync(process.execPath, [join(ROOT, 'hooks/activity.js')], { cwd, encoding: 'utf8', input: JSON.stringify({ session_id: 's1', cwd, ...input }) });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  };
  const events = () => (existsSync(join(repo.dir, FILE)) ? repo.read(FILE).trim().split('\n').map((l) => { const { session, at, ...e } = JSON.parse(l); return e; }) : []);

  before(() => { repo = exampleRepo(); });
  after(() => repo.cleanup());
  beforeEach(() => repo.rm(FILE));

  it('is registered for each of its events', () => {
    const { hooks } = read('hooks/hooks.json');
    for (const event of ['PreToolUse', 'UserPromptExpansion', 'SubagentStart', 'SubagentStop', 'Stop', 'SessionStart', 'SessionEnd']) {
      assert.ok(hooks[event].some((g) => /hooks\/activity\.js"$/.test(g.hooks[0].command)), event);
    }
  });

  it('records the skills of acproof, called or typed, but not those of a subagent or of others', () => {
    const skill = (name, extra) => fire({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: name }, ...extra });
    skill('acproof:spec');
    skill('optic:look');
    skill('acproof:verify', { agent_id: 'a1' });
    fire({ hook_event_name: 'UserPromptExpansion', command_name: 'acproof:plan' });
    assert.deepEqual(events(), [{ event: 'skill', name: 'spec' }, { event: 'skill', name: 'plan' }]);
  });

  it('records subagents, what a Stop leaves running, and the end', () => {
    fire({ hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'acproof:evaluator' }, join(repo.dir, 'src'));
    fire({ hook_event_name: 'SubagentStop', agent_id: 'a1' });
    fire({ hook_event_name: 'Stop', background_tasks: [{ id: 'b1', type: 'shell', status: 'running', command: 'npm test' }] });
    fire({ hook_event_name: 'Stop' });
    fire({ hook_event_name: 'SessionEnd' });
    assert.deepEqual(events(), [
      { event: 'agent-start', id: 'a1', type: 'acproof:evaluator' },
      { event: 'agent-end', id: 'a1' },
      { event: 'stop', tasks: [{ id: 'b1', type: 'shell', label: 'npm test' }] },
      { event: 'end' },
    ]);
  });

  it('writes nothing outside a project of acproof, and shortens a long record when a session starts', () => {
    fire({ hook_event_name: 'SessionEnd' }, tmpdir());
    repo.write(FILE, `${JSON.stringify({ event: 'end', pad: 'x'.repeat(1000) })}\n`.repeat(300));
    fire({ hook_event_name: 'SessionStart' });
    assert.equal(events().length, 200);
  });
});

describe('/acproof-dashboard:open', () => {
  let repo;
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: ROOT, ACPROOF_BIN: ACPROOF, PATH: '' };
  /** Runs the hook with no browser to open: PATH holds only git. */
  const open = (cwd, session = 's1') => {
    const [{ matcher, hooks }] = read('hooks/hooks.json').hooks.UserPromptExpansion;
    assert.equal(matcher, 'acproof-dashboard:open');
    assert.match(hooks[0].command, /hooks\/open\.js"$/);
    const r = spawnSync(process.execPath, [join(ROOT, 'hooks/open.js')], { cwd, env, encoding: 'utf8', input: JSON.stringify({ cwd, session_id: session }) });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const record = () => JSON.parse(repo.read('.git/acproof-dashboard'));

  before(() => {
    repo = exampleRepo();
    const bin = join(repo.dir, '.git/only-git');
    mkdirSync(bin);
    symlinkSync(spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim(), join(bin, 'git'));
    env.PATH = bin;
  });
  after(() => repo.cleanup());

  it('starts it in the background, then finds the same one, and it cleans up when it ends', async () => {
    const first = open(repo.dir);
    assert.equal(first.decision, 'block', 'the agent gets no turn');
    const { pid, url } = record();
    try {
      assert.ok(first.reason.includes(url), first.reason);
      assert.equal((await fetch(url)).status, 200);
      assert.equal(open(repo.dir).reason, first.reason);
      assert.equal(record().pid, pid);
    } finally {
      process.kill(pid, 'SIGTERM');
    }
    for (let i = 0; i < 500 && existsSync(join(repo.dir, '.git/acproof-dashboard')); i += 1) await new Promise((r) => { setTimeout(r, 10); });
    assert.equal(existsSync(join(repo.dir, '.git/acproof-dashboard')), false);
  });

  it('takes back the prompt that acproof recorded for the command, and no other turn', () => {
    const loop = () => JSON.parse(repo.read('.git/acproof-loop'));
    const prompt = { session: 's1', state: 'working', why: 'prompt', feature: null, at: Date.now() };
    const { reason } = open(repo.dir);
    try {
      repo.record('acproof-loop', { ...prompt, at: Date.now() });
      open(repo.dir);
      assert.deepEqual([loop().state, loop().why], ['stopped', 'no-turn']);
      for (const other of [{ ...prompt, session: 's2', at: Date.now() }, { ...prompt, at: 1000 }, { ...prompt, state: 'waiting', why: 'background', at: Date.now() }]) {
        repo.record('acproof-loop', other);
        open(repo.dir);
        assert.deepEqual(loop(), other);
      }
    } finally {
      assert.match(reason, /127/);
      process.kill(record().pid, 'SIGTERM');
    }
  });

  it('says why it did not start', () => {
    assert.match(open(tmpdir()).reason, /not inside a git repository/);
  });
});

it('the plugin and the package have one version', () => {
  assert.equal(read('.claude-plugin/plugin.json').version, read('package.json').version);
});
