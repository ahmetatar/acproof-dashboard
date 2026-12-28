import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAlive, parseBatch } from '../src/project.js';
import { buildSnapshot, parseAcs, parseLastNote, readAcs } from '../src/snapshot.js';

const SPEC = '# T\n<!-- e.g.\n### `AC-09` Example\n-->\n## Acceptance criteria\n\n### `AC-01` One\n\n- **Type:** `e2e`\n\n### `AC-02` Two\n';
const report = (acs, signoffs = {}) => JSON.stringify({ acs, signoffs });
const row = (id, state, extra = {}) => ({ id, title: id.toUpperCase(), dependsOn: [], phase: 0, state, ref: `feature/${id}`, ...extra });
const NONE = { loop: null, stop: null, phaseRun: null, run: null, swapped: false };
const snap = ({ rows = [], files = {}, records = {}, branch = 'main', ...rest } = {}) => buildSnapshot({
  name: 'shop', branch, config: { base: 'main', featureBranch: 'feature/', maxIterations: 10 },
  rows, files: new Map(Object.entries(files)), records: { ...NONE, ...records }, error: null, ...rest,
});

describe('the documents', () => {
  it('reads the ACs and the last progress entry', () => {
    assert.deepEqual(parseAcs(SPEC), [{ id: 'AC-01', title: 'One' }, { id: 'AC-02', title: 'Two' }]);
    assert.deepEqual(parseLastNote('# P\n<!--\n## example\n-->\n## day 1\n\n- a\n\n## day 2\n\n- b\n- c\n'), { title: 'day 2', body: '- b\n- c' });
    assert.equal(parseLastNote('# P\n<!--\n## example\n-->\n'), null);
    assert.equal(parseLastNote(null), null);
  });

  it('reads the answers of git cat-file --batch by their size in bytes', () => {
    const text = 'ığ\nabc missing\n';
    const size = Buffer.byteLength(text);
    assert.deepEqual(parseBatch(Buffer.from(`a1 blob ${size}\n${text}\nrefs/heads/x:y missing\nb2 blob 0\n\n`)), [text, null, '']);
  });
});

describe('the verdict of an AC', () => {
  const both = report([{ id: 'AC-01', verdict: 'pass', reason: 'ok' }, { id: 'AC-02', verdict: 'needs-human', reason: 'look' }]);
  const verdicts = (...args) => readAcs(...args).map((a) => a.verdict);

  it('counts a signed-off needs-human as passed', () => {
    assert.deepEqual(verdicts('needs-human', SPEC, both), ['pass', 'needs-human']);
    const signed = JSON.stringify({ ...JSON.parse(both), signoffs: { 'AC-02': { by: 'me' } } });
    const [, second] = readAcs('done', SPEC, signed);
    assert.deepEqual([second.verdict, second.signedOff], ['pass', true]);
    assert.deepEqual(verdicts('failing', SPEC, report([{ id: 'AC-01', verdict: 'fail' }], { 'AC-01': {} })), ['fail', 'unverified'], 'a sign-off does not turn a fail');
  });

  it('does not count a report that is not about the code as it is, a missing one, or a half-written one', () => {
    for (const state of ['no-spec', 'draft', 'approved', 'stale', 'lock-broken']) assert.deepEqual(verdicts(state, SPEC, both), ['unverified', 'unverified'], state);
    assert.deepEqual(verdicts('failing', SPEC, null), ['unverified', 'unverified']);
    assert.deepEqual(verdicts('failing', SPEC, both.slice(0, 20)), ['unverified', 'unverified']);
  });
});

describe('the snapshot', () => {
  it('puts every state on its step', () => {
    const want = { 'no-spec': 'Spec', draft: 'Approval', approved: 'Build', stale: 'Build', failing: 'Build', 'lock-broken': 'Build', unevaluated: 'Evaluate', 'needs-human': 'Evaluate', done: 'Done' };
    const s = snap({ rows: Object.keys(want).map((state) => row(state, state)) });
    assert.deepEqual(Object.fromEntries(s.features.map((f) => [f.state, f.step])), want);
  });

  it('shows Verify only for the feature a verify runs on', () => {
    const step = (what) => snap({ rows: [row('a', 'failing'), row('ab', 'approved')], records: { run: { pid: 1, what } } }).features.map((f) => f.step);
    assert.deepEqual(step('acproof verify a'), ['Verify', 'Build']);
    assert.deepEqual(step('acproof gates a'), ['Build', 'Build']);
  });

  it('shows how far the tests are while a verify runs, and until its report is read', () => {
    const files = { a: { spec: SPEC, report: report([{ id: 'AC-01', verdict: 'fail', reason: 'old' }]) }, b: { spec: SPEC } };
    const verdicts = (records) => snap({ rows: [row('a', 'failing'), row('b', 'approved')], files, records }).features.map((f) => f.acs.map((a) => a.verdict + a.reason));
    const run = { pid: 1, what: 'acproof verify a', tests: { 'AC-01': 'pass', 'AC-02': 'running' } };
    const idle = ['unverified', 'unverified'];
    assert.deepEqual(verdicts({ run }), [['test-pass', 'test-running'], idle]);
    assert.deepEqual(verdicts({ ended: run }), [['test-pass', 'test-running'], idle]);
    assert.deepEqual(verdicts({ run: { ...run, tests: { 'AC-01': 'fail' } } }), [['test-fail', 'unverified'], idle]);
    assert.deepEqual(verdicts({ run: { ...run, tests: undefined } }), [['failold', 'unverified'], idle], 'the gates run, or an older acproof');
  });

  it('takes the current feature from the checked-out branch', () => {
    const rows = [row('a', 'approved')];
    assert.equal(snap({ rows, branch: 'feature/a' }).current, 'a');
    for (const branch of ['main', null, 'feature/other', 'fix/a']) assert.equal(snap({ rows, branch }).current, null, String(branch));
  });

  it('shows the iteration count only of the session the loop record is of', () => {
    const at = (loop, stop) => snap({ rows: [row('a', 'approved')], branch: 'feature/a', records: { loop, stop } }).iteration;
    const loop = { session: 's1', state: 'working', why: 'sent-back', feature: 'a', at: 5 };
    assert.deepEqual(at(loop, { session: 's1', counts: { a: 3 } }), { n: 3, max: 10 });
    assert.equal(at(loop, { session: 's0', counts: { a: 3 } }), null);
    assert.equal(at(loop, { session: 's1', counts: { b: 3 } }), null);
    assert.equal(at(null, { session: 's1', counts: { a: 3 } }), null);
  });

  it('does not guess the loop state without a record it knows', () => {
    assert.equal(snap().loop, null);
    assert.equal(snap({ records: { loop: { state: 'flying' } } }).loop, null);
    assert.deepEqual(snap({ records: { loop: { session: 's', state: 'stopped', why: 'cap', feature: null, at: 5 } } }).loop, { state: 'stopped', why: 'cap', feature: null, at: 5 });
  });

  it('shows a phase run, before a session took it too', () => {
    assert.deepEqual(snap({ records: { phaseRun: { phase: 0 } } }).phaseRun, { phase: 0, move: 0, max: 10 });
    assert.deepEqual(snap({ records: { phaseRun: { phase: 1, session: 's', moves: 2 } } }).phaseRun, { phase: 1, move: 2, max: 10 });
  });

  it('counts each phase and lists what waits on the human', () => {
    const s = snap({
      rows: [row('a', 'done', { ref: 'main' }), row('b', 'done'), row('c', 'needs-human', { phase: 1 }), row('d', 'draft', { phase: 1 })],
      files: { c: { spec: SPEC, report: report([{ id: 'AC-01', verdict: 'pass' }, { id: 'AC-02', verdict: 'needs-human', reason: 'look' }]) } },
    });
    assert.deepEqual(s.phases, [{ n: 0, features: ['a', 'b'], done: 2 }, { n: 1, features: ['c', 'd'], done: 0 }]);
    assert.deepEqual(s.waiting.map((w) => [w.kind, w.id, w.command ?? w.branch]), [
      ['signoff', 'c', '/acproof:signoff c AC-02 --note'],
      ['approve', 'd', '/acproof:approve d'],
      ['merge', 'b', 'feature/b'],
    ]);
  });

  describe('with pull requests', () => {
    const pull = (extra = {}) => ({ number: 7, title: 'B', url: 'https://gh/7', branch: 'feature/b', base: 'main', sha: 'abc', fork: false, draft: false, conflict: false, unpushed: 0, checks: [{ name: 'test', state: 'pass', url: null }], ...extra });
    const check = (state) => ({ checks: [{ name: 'lint', state: 'pass', url: null }, { name: 'test', state, url: null }] });
    const on = (extra, records = {}, rest = {}) => snap({ rows: [row('b', 'done')], records, github: { state: 'ok', at: 1, pulls: [pull(extra)], merged: [] }, ...rest });

    it('waits on the human only when the pull request needs something from them', () => {
      const needs = (...args) => {
        const s = on(...args);
        assert.equal(s.waiting.length, s.pulls[0].needs ? 1 : 0);
        return s.pulls[0].needs;
      };
      assert.equal(needs({}), 'review');
      assert.equal(needs({ checks: [] }), 'review');
      assert.equal(needs(check('running')), null);
      assert.equal(needs(check('fail')), 'ci');
      assert.equal(needs(check('stopped')), 'ci');
      assert.equal(needs({ draft: true }), 'draft');
      assert.equal(needs({ conflict: true, ...check('running') }), 'conflict');
      assert.equal(needs({ unpushed: 2 }), 'push');
    });

    it('leaves a red pull request to the agent while the pr extension may fix it', () => {
      const of = (record, config) => on(check('fail'), { pr: { 'feature/b': { sha: 'abc', result: 'red', reds: 1, ...record } } }, config).pulls[0];
      assert.deepEqual([of({}).agent, of({}).needs], ['fixing', null]);
      assert.equal(of({ reds: 4 }).needs, 'ci', 'more than the 3 allowed');
      assert.equal(of({ gaveUp: true }).needs, 'ci');
      assert.equal(of({ sha: 'old' }).needs, 'ci', 'about another commit');
      const one = { config: { base: 'main', featureBranch: 'feature/', maxIterations: 10, extensions: { pr: { fixes: 1 } } } };
      assert.equal(of({ reds: 2 }, one).needs, 'ci');
      assert.equal(on(check('running'), { prWait: { pid: 1, sha: 'abc' } }).pulls[0].agent, 'waiting');
    });

    it('takes no pull request of a fork, or into another branch, for the feature', () => {
      for (const extra of [{ fork: true }, { base: 'next' }]) {
        const s = on(extra);
        assert.equal(s.pulls[0].feature, null);
        assert.equal(s.waiting[0].pull, null);
      }
    });

    it('asks to pull what was merged on GitHub', () => {
      const github = { state: 'ok', at: 1, pulls: [], merged: [{ number: 7, branch: 'feature/b' }] };
      const command = (branch) => snap({ rows: [row('b', 'done')], github, branch }).waiting.map((w) => [w.kind, w.command]);
      assert.deepEqual(command('main'), [['pull', 'git pull --ff-only']]);
      assert.deepEqual(command('feature/b'), [['pull', 'git fetch origin main:main']]);
    });
  });

  describe('what the agent does', () => {
    const LOOP = { session: 's1', state: 'working', why: 'prompt', feature: null, at: 5 };
    const lines = (...events) => `${events.map((e) => JSON.stringify({ session: 's1', at: 100, ...e })).join('\n')}\n{"half`;
    const does = (events, { loop = {}, records = {}, ...rest } = {}) => snap({ ...rest, records: { loop: { ...LOOP, ...loop }, activity: lines(...events), ...records } });
    const spec = { event: 'skill', name: 'spec' };
    const ended = { state: 'stopped', why: 'ended' };
    const start = { event: 'agent-start', id: 'a1', type: 'acproof:spec-reviewer' };
    const stop = (...tasks) => ({ event: 'stop', tasks });
    const shell = { id: 'b1', type: 'shell', label: 'Run the tests' };

    it('names the skill of this session, until it stops or ends', () => {
      assert.equal(does([{ event: 'skill', name: 'plan' }, spec]).skill, 'spec');
      assert.equal(does([spec, { event: 'skill', name: 'plan', session: 's2' }]).skill, 'spec');
      assert.equal(does([spec], { loop: ended }).skill, null);
      assert.equal(does([spec, { event: 'end' }]).skill, null);
      assert.equal(snap().skill, null);
    });

    it('shows the subagents that run, and forgets one the last Stop did not list', () => {
      assert.deepEqual(does([start]).agents, [{ id: 'a1', name: 'Spec reviewer', at: 100 }]);
      assert.deepEqual(does([start, { event: 'agent-end', id: 'a1' }]).agents, []);
      assert.deepEqual(does([start, { event: 'agent-end', id: 'a1' }, { ...start, at: 200 }]).agents.map((a) => a.at), [200], 'resumed');
      assert.deepEqual(does([start, stop()]).agents, []);
      assert.deepEqual(does([stop({ id: 'a2', type: 'subagent', agent: 'acproof:evaluator', label: 'x' })]).agents.map((a) => a.name), ['Evaluator']);
    });

    it('marks what waits for the evaluator while it works on the current feature', () => {
      const acs = report([{ id: 'AC-01', verdict: 'pending', reason: 'waiting' }, { id: 'AC-02', verdict: 'needs-human', reason: 'look' }]);
      const files = { a: { spec: SPEC, report: acs }, b: { spec: SPEC, report: acs } };
      const verdicts = (type) => does([{ ...start, type }], { rows: [row('a', 'unevaluated'), row('b', 'unevaluated')], files, branch: 'feature/a' }).features.map((f) => f.acs.map((a) => a.verdict));
      assert.deepEqual(verdicts('acproof:evaluator'), [['judging', 'needs-human'], ['pending', 'needs-human']]);
      assert.deepEqual(verdicts('acproof:spec-reviewer')[0], ['pending', 'needs-human']);
    });

    it('waits, not stopped, while something runs in the background', () => {
      const state = (events, extra) => { const s = does(events, extra); return [s.loop.state, s.loop.why, ...s.tasks]; };
      assert.deepEqual(state([stop(shell)], { loop: ended }), ['waiting', 'background', 'Run the tests']);
      assert.deepEqual(state([start], { loop: { state: 'stopped', why: 'human-command' } }), ['waiting', 'background']);
      assert.deepEqual(state([], { loop: { state: 'stopped', why: 'human-command' }, records: { run: { pid: 1, what: 'acproof approve a' } } }), ['waiting', 'background']);
      assert.deepEqual(state([stop(shell), stop()], { loop: ended }), ['stopped', 'ended']);
      assert.deepEqual(state([stop(shell)]), ['working', 'prompt', 'Run the tests']);
      for (const why of ['interrupted', 'api-error', 'session-end']) assert.deepEqual(state([start, stop(shell)], { loop: { state: 'stopped', why } }), ['stopped', why]);
    });

    it('shows the feature whose spec is written, first on Spec and then on Approval', () => {
      const rows = [row('a', 'draft'), row('b', 'draft'), row('c', 'approved'), row('d', 'no-spec')];
      const files = { a: { specAt: 150 }, b: { specAt: 90 }, c: { specAt: 300 }, d: { specAt: null } };
      const at = (events, extra) => {
        const s = does(events, { rows, files, ...extra });
        return [s.current, s.features[0].step, s.waiting.map((w) => w.id).join()];
      };
      assert.deepEqual(at([spec]), ['a', 'Spec', 'b']);
      assert.deepEqual(at([spec], { loop: ended }), ['a', 'Approval', 'a,b']);
      assert.deepEqual(at([spec, stop(shell)], { loop: ended }), ['a', 'Spec', 'b']);
      assert.deepEqual(at([{ ...spec, at: 200 }]), [null, 'Approval', 'a,b'], 'no spec was written since');
      assert.deepEqual(at([{ event: 'skill', name: 'plan' }]), [null, 'Approval', 'a,b']);
      assert.deepEqual(at([spec], { branch: 'feature/c' }), ['c', 'Approval', 'a,b'], 'the branch names the feature');
    });
  });

  it('says when nothing was read yet', () => {
    assert.equal(snap({ rows: null }).loaded, false);
    assert.equal(snap().loaded, true);
  });
});

it('a process that is gone is not alive', () => {
  assert.equal(isAlive(process.pid), true);
  assert.equal(isAlive(2 ** 30), false);
  for (const pid of [0, -1, '1', undefined]) assert.equal(isAlive(pid), false);
});
