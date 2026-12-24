import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAlive, parseBatch } from '../src/project.js';
import { buildSnapshot, parseAcs, parseLastNote, parseTasks, readAcs } from '../src/snapshot.js';

const SPEC = '# T\n<!-- e.g.\n### `AC-09` Example\n-->\n## Acceptance criteria\n\n### `AC-01` One\n\n- **Type:** `e2e`\n\n### `AC-02` Two\n';
const report = (acs, signoffs = {}) => JSON.stringify({ acs, signoffs });
const row = (id, state, extra = {}) => ({ id, title: id.toUpperCase(), dependsOn: [], phase: 0, state, ref: `feature/${id}`, ...extra });
const NONE = { loop: null, stop: null, phaseRun: null, run: null, swapped: false };
const snap = ({ rows = [], files = {}, records = {}, branch = 'main', ...rest } = {}) => buildSnapshot({
  name: 'shop', branch, config: { base: 'main', featureBranch: 'feature/', maxIterations: 10 },
  rows, files: new Map(Object.entries(files)), records: { ...NONE, ...records }, error: null, ...rest,
});

describe('the documents', () => {
  it('reads tasks and leaves out the example in the template comment', () => {
    const text = '# Tasks\n<!-- e.g.\n- [ ] `T-01` Example\n-->\n- [x] `T-01` First\n  - **Covers:** `AC-01`\n- [ ] `T-02` Second `x`\n- [ ] `T-03` Third\n';
    assert.deepEqual(parseTasks(text), { done: 1, total: 3, next: { id: 'T-02', title: 'Second `x`' } });
    assert.deepEqual(parseTasks('- [X] `T-01` A\n'), { done: 1, total: 1, next: null });
    assert.deepEqual(parseTasks(null), { done: 0, total: 0, next: null });
  });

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
