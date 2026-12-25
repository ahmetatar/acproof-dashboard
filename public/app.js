/** Draws the snapshots the server pushes. Text from the repository only ever goes in as text, never as HTML. */

const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
const STEPS = ['Spec', 'Approval', 'Build', 'Verify', 'Evaluate', 'Done'];

/** What a state is called. */
const STATES = {
  'no-spec': 'No spec yet',
  draft: 'Spec waits for approval',
  approved: 'Approved, not verified yet',
  'lock-broken': 'A locked file changed',
  stale: 'Changed since the last verify',
  failing: 'The last verify failed',
  unevaluated: 'Tests pass, not judged yet',
  'needs-human': 'Needs your sign-off',
  done: 'Done',
};
const VERDICTS = {
  pass: ['Passed', 'done'],
  fail: ['Failed', 'failing'],
  'needs-human': ['Needs your sign-off', 'needs-human'],
  pending: ['Tests pass, not judged yet', 'unevaluated'],
  unverified: ['Not verified', 'no-spec'],
};
const LOOP = { working: 'Agent working', waiting: 'Agent waiting', stopped: 'Agent stopped' };
const WHY = {
  prompt: 'A turn is under way',
  'sent-back': 'Sent back to finish the work',
  background: 'The evaluator or a verify is still running',
  extension: 'An extension waits on something, such as CI',
  'human-command': 'Your command has ended',
  'loop-off': 'The loop is turned off',
  cap: 'Reached the iteration limit',
  'no-change': 'Nothing changed since the last turn',
  ended: 'The agent ended its turn',
  interrupted: 'You interrupted it',
  'no-turn': 'No turn is under way',
  'api-error': 'An API error ended its turn',
  'session-end': 'The session ended',
};

/** What the agent does, by the acproof skill it took up; on a feature its step says it better (STEP_WORK). */
const SKILLS = { setup: 'Setting up', plan: 'Planning', spec: 'Writing specs', implement: 'Building', verify: 'Verifying' };
const STEP_WORK = { Build: 'Building', Verify: 'Verifying', Evaluate: 'Evaluating' };

/** Said under the state, for fun; what is really going on is always on the line below. */
const QUIPS = {
  working: ['Running in circles, on purpose', 'Leg day, again', 'Chasing green ticks', 'No snacks until it passes', 'Going nowhere, making progress', 'This wheel ships code'],
  waiting: ['Walking it off', 'A gentle lap while others work', 'Keeping its legs warm'],
  stopped: ['Napping in the wheel', 'Do not poke', 'Dreaming of green tests'],
  done: ['Look, no failing tests', 'Victory lap completed'],
  unknown: ['Is this thing on?'],
};
/** Who moves a feature on at each step. */
const OWNERS = { Spec: 'agent', Approval: 'you', Build: 'agent', Verify: 'agent', Evaluate: 'agent', Done: 'you' };

let snapshot = null;
let seenAt = null;
let online = true;
/** The feature the panel shows, and the AC it was opened for. */
let shown = null;
let shownAc = null;

// ── small helpers ───────────────────────────────────────────────────────────────────────────────────────────────────

/** An element with properties, data attributes and children (strings become text). */
function h(tag, { data = {}, ...props } = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  Object.assign(el.dataset, data);
  el.append(...children.filter((c) => c != null && c !== false));
  return el;
}

function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

function shape(tag, attributes) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v);
  return el;
}

/**
 * A title with places to break: after `_`, `/` and `.`, and by rough syllables (with a hyphen that shows only there) in
 * a word too long for a card. A shorter word is never split.
 */
const breakable = (title) => title.replace(/([_/.])(?=\w)/g, '$1\u200b').replace(/\p{L}{18,}/gu, (word) => word
  .replace(/(?<=\p{L}{3})(?<=[aeıioöuüâîûyàéèêáíóúäå])(?=[^aeıioöuüâîûyàéèêáíóúäå][aeıioöuüâîûyàéèêáíóúäå]\p{L}{2})/giu, '\u00ad')
  .replace(/(?<=\p{L}{2}[^aeıioöuüâîûyàéèêáíóúäå\u00ad])(?=[^aeıioöuüâîûyàéèêáíóúäå\u00ad][aeıioöuüâîûyàéèêáíóúäå]\p{L}{2})/giu, '\u00ad'));

/** Fills a bar, one segment per item; past `most` they would blur, so each then stands for more than one. */
function drawBar(el, done, total, most) {
  const shown = Math.min(total, most);
  keyed(el, Array.from({ length: shown }, (_, i) => i), String, () => h('i'), (x, i) => { x.className = i < Math.floor((done / total) * shown + 1e-9) ? 'on' : ''; });
}

/** An AC's id and title, told apart by their type. */
const acName = (id, title) => [h('span', { className: 'ac-id' }, id), ` ${title}`];

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

/** Text with its `code` spans as <code>. */
function inline(text) {
  return text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? h('code', {}, part) : part)).filter((p) => p !== '');
}

/** Keeps one child per item, in order, reusing the elements: focus, typed text and transitions survive an update. */
function keyed(parent, items, key, create, update) {
  const old = new Map([...parent.children].map((el) => [el.dataset.key, el]));
  items.forEach((item, i) => {
    const k = key(item);
    let el = old.get(k);
    old.delete(k);
    if (!el) {
      el = create(item);
      el.dataset.key = k;
    }
    update?.(el, item);
    if (parent.children[i] !== el) parent.insertBefore(el, parent.children[i] ?? null);
  });
  for (const el of old.values()) el.remove();
}

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const feature = (id) => snapshot?.features.find((f) => f.id === id);
const isHuman = (f) => !f.writing && (f.state === 'draft' || f.state === 'needs-human');
const stateLabel = (f) => (f.writing ? 'Spec being written' : f.merged ? 'Merged' : f.step === 'Verify' ? 'Verifying now' : STATES[f.state] ?? f.state);

/** What the agent does now, or null when that is not known. */
function work(s) {
  const f = feature(s.current);
  return (['implement', 'verify'].includes(s.skill) && f && STEP_WORK[f.step]) || SKILLS[s.skill] || null;
}

const loopLabel = (s) => (s.loop.state === 'working' && work(s)) || LOOP[s.loop.state];

/** Why the loop is in its state; what runs in the background by name, when that is known. */
function loopWhy(s) {
  if (s.loop.why === 'background') {
    if (s.agents.length) return `Waiting for: ${s.agents.map((a) => a.name.toLowerCase()).join(', ')}`;
    const rest = s.tasks.length ? s.tasks : s.running ? [s.running] : [];
    if (rest.length) return `Still running in the background: ${rest.join(', ')}`;
  }
  return WHY[s.loop.why] ?? s.loop.why;
}

/** The headline: the longer it is, the smaller it is set. */
function setHeadline(text) {
  setText($('headline-text'), breakable(text));
  $('headline').className = text.length > 34 ? 'longer' : text.length > 17 ? 'long' : '';
}

function age(at) {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min ago`;
  return `${plural(Math.floor(s / 86_400), 'day')} ago`;
}
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// ── drawing ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function draw() {
  const s = snapshot;
  drawNotice();
  if (!s) return;
  setText($('project'), s.project.name);
  setText($('branch'), s.project.branch ?? '');
  setText($('phase-run'), s.phaseRun ? `Building phase ${s.phaseRun.phase}, switched feature ${plural(s.phaseRun.move, 'time')} (limit ${s.phaseRun.max})` : '');
  $('main').hidden = false;
  drawHero(s);
  drawLoop(s);
  drawTickets(s);
  drawPhases(s);
  if (shown) drawDetail();
  drawTitle(s);
}

function drawNotice() {
  const s = snapshot;
  const el = $('notice');
  let text = '';
  let bad = true;
  if (!online) {
    text = s
      ? `No connection to the dashboard. This is how things were at ${clock(seenAt)}. If it does not come back, start the dashboard again.`
      : 'No connection to the dashboard. Start it again.';
  } else if (s?.error) {
    text = `${s.loaded ? 'The features below are from before this problem' : 'The features cannot be read'} (${clock(s.error.at)}):\n${s.error.message}`;
  } else if (s?.busy) {
    bad = false;
    text = `${s.running ?? 'An acproof run'} is ${s.running ? 'running' : 'unfinished'}. The features update when it ends.`;
  } else if (!s?.loaded) {
    bad = false;
    text = 'Reading the plan…';
  }
  setText(el, text);
  el.hidden = !text;
  el.classList.toggle('bad', bad);
}

function drawHero(s) {
  const f = feature(s.current);
  const total = s.features.length;
  const done = s.features.filter((x) => x.state === 'done').length;
  $('steps').hidden = !f;
  $('measures').hidden = !f;
  const state = $('job-state');
  if (!f) {
    setText($('job-id'), s.project.branch ? `on ${s.project.branch}` : '');
    if (total) setHeadline(done === total ? `All ${plural(total, 'feature')} done` : `${done} of ${plural(total, 'feature')} done`);
    else setHeadline(s.loaded ? 'No features yet' : s.project.name);
    state.dataset.state = '';
    state.replaceChildren(SKILLS[s.skill] ? `${SKILLS[s.skill]}${s.skill === 'plan' ? ': the features and their order may still change.' : '.'}` : !total && s.loaded ? 'Plan them with the acproof:plan skill.' : total ? 'No feature branch is checked out.' : '');
    return;
  }
  setText($('job-id'), f.id);
  setHeadline(f.title);
  drawState(state, f);

  const at = STEPS.indexOf(f.step);
  const yours = isHuman(f) || s.waiting.some((w) => w.id === f.id);
  const runs = online && s.loop && s.loop.state !== 'stopped' && (!s.loop.feature || s.loop.feature === f.id);
  keyed($('steps'), STEPS, (x) => x, (x) => h('li', {}, h('span', { className: 'owner' }), h('span', { className: 'dot' }, icon('done')), h('span', { className: 'step-name' }, x)), (li, x) => {
    const i = STEPS.indexOf(x);
    const now = i === at;
    li.className = i < at ? 'past' : now ? 'now' : '';
    li.classList.toggle('end', now && x === 'Done');
    li.classList.toggle('turn', now && yours);
    li.classList.toggle('live', now && (yours || (runs && x !== 'Done')));
    if (now) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
    const owner = now && yours ? 'you' : OWNERS[x];
    li.dataset.owner = owner;
    setText(li.querySelector('.owner'), now && yours ? 'Your turn' : owner === 'you' ? 'You' : 'Agent');
  });

  setText($('ac-tally'), f.acs.length ? `${f.acsPassed} of ${f.acs.length} passed` : '');
  const dense = f.acs.length > 24;
  $('strip').classList.toggle('dense', dense);
  keyed($('strip'), f.acs, (a) => `${f.id}/${a.id}`, (a) => {
    const b = h('button', { type: 'button', className: 'patch', onclick: () => openDetail(f.id, a.id) });
    b.onpointerenter = b.onfocus = () => readAc(a.id);
    b.onpointerleave = b.onblur = () => readAc(null);
    return b;
  }, (b, a) => {
    const name = dense ? a.id.replace('AC-', '') : a.id;
    if (b.dataset.verdict !== a.verdict || b.textContent !== name) b.replaceChildren(icon(VERDICTS[a.verdict]?.[1] ?? 'no-spec'), name);
    b.dataset.verdict = a.verdict;
    b.setAttribute('aria-label', `${a.id} ${a.title}: ${VERDICTS[a.verdict]?.[0] ?? a.verdict}`);
  });
  if (dense && $('strip').dataset.of !== f.id) { // more than fit: start at the first one that is open
    const open = $('strip').children[f.acs.findIndex((a) => a.verdict !== 'pass')];
    $('strip').scrollTop = open ? open.offsetTop - $('strip').offsetTop - 4 : 0;
  }
  $('strip').dataset.of = f.id;
  readAc(null);

  const t = f.tasks;
  setText($('task-tally'), t.total ? `${t.done} of ${t.total} done` : '');
  drawBar($('task-bar'), t.done, t.total, 40);
  $('next-task').replaceChildren(...(f.state === 'done' && t.next
    ? ['Done is decided by the criteria, not by these boxes.']
    : t.next
    ? ['Next task: ', h('b', {}, ...acName(t.next.id, t.next.title))]
    : [t.total ? 'Every task is ticked off.' : 'No tasks written yet.']));
}

function drawState(el, f) {
  const key = `${f.state}/${stateLabel(f)}`;
  if (el.dataset.drawn === key && el.childNodes.length) return;
  el.dataset.drawn = key;
  el.dataset.state = f.state;
  el.replaceChildren(icon(f.merged ? 'merged' : f.state), stateLabel(f));
}

/** The line under the strip: the AC pointed at, else the first one that has not passed. */
function readAc(id) {
  const f = feature(snapshot.current);
  if (!f) return;
  const a = f.acs.find((x) => x.id === (id ?? null)) ?? f.acs.find((x) => x.verdict !== 'pass') ?? f.acs[0];
  $('readout').replaceChildren(...(a ? [`${VERDICTS[a.verdict]?.[0] ?? a.verdict}: `, h('b', {}, ...acName(a.id, a.title))] : ['No acceptance criteria written yet.']));
}

function drawLoop(s) {
  const l = s.loop;
  const state = l?.state ?? 'unknown';
  document.querySelector('.hero').dataset.loop = state;
  setText($('loop-state'), l ? loopLabel(s) : 'Loop state unknown');
  setText($('loop-why'), l ? loopWhy(s) : 'No signal yet. It needs an acproof that records the loop, and one prompt in Claude Code.');
  keyed($('helpers'), s.agents, (a) => `${a.id}/${a.at}`, (a) => {
    const robot = $('agent').content.firstElementChild.cloneNode(true);
    return h('li', { data: { pose: 'idle' } }, robot, h('span', {}, h('b', {}, a.name), h('span', { className: 'since' })));
  });
  $('helpers').hidden = !s.agents.length;
  drawAge();
  drawQuip();
  turnWheel();

  const it = s.iteration;
  // past 40 the segments blur: each then stands for more than one iteration
  const laps = Math.min(it?.max ?? 0, 40);
  $('laps').hidden = !laps;
  keyed($('laps'), Array.from({ length: laps }, (_, i) => i), String, () => h('i'), (el, i) => { el.className = i < Math.ceil((it.n / it.max) * laps) ? 'on' : ''; });
}

/** What the loop panel plays: the loop's state, or `done` when it stopped on a feature that is. */
function mood() {
  const state = snapshot?.loop?.state ?? 'unknown';
  return state === 'stopped' && feature(snapshot.current)?.state === 'done' ? 'done' : state;
}

/** A new line every eight seconds, while there is more than one. */
function drawQuip() {
  const lines = QUIPS[mood()];
  setText($('loop-quip'), lines[Math.floor(Date.now() / 8000) % lines.length]);
}

// ── the wheel ───────────────────────────────────────────────────────────────────────────────────────────────────────

const still = matchMedia('(prefers-reduced-motion: reduce)');
/** Degrees per second: a run while the agent works, a stroll while the loop waits, none once it stopped. */
const SPEED = { working: 210, waiting: 48 };
const wheel = { angle: 0, speed: 0, last: 0, frame: 0 };

/** Gets the wheel to the speed of the loop's state; it takes a moment to start and to run out, as wheels do. */
function turnWheel() {
  if (still.matches) {
    cancelAnimationFrame(wheel.frame);
    wheel.frame = 0;
    wheel.speed = 0;
    return pose();
  }
  if (!wheel.frame && wheel.speed !== wheelTarget()) {
    wheel.last = performance.now();
    wheel.frame = requestAnimationFrame(turn);
  }
  if (!wheel.frame) pose();
}

const wheelTarget = () => (online ? SPEED[snapshot?.loop?.state] ?? 0 : 0);

function turn(now) {
  const dt = Math.min(0.05, (now - wheel.last) / 1000);
  const target = wheelTarget();
  wheel.last = now;
  wheel.speed += (target - wheel.speed) * (1 - Math.exp(-dt * 1.6));
  if (target === 0 && wheel.speed < 5) wheel.speed = 0;
  wheel.angle = (wheel.angle + wheel.speed * dt) % 3600;
  drawWheel();
  // the legs go by the wheel, so that they start, slow down and stop with it
  $('runner').style.setProperty('--swing', Math.sin((wheel.angle * Math.PI) / 36).toFixed(3));
  pose();
  wheel.frame = wheel.speed || target ? requestAnimationFrame(turn) : 0;
}

/** The rungs go from the front rim to the rear one, so each is moved along the rim, not turned. */
function drawWheel() {
  $('spokes').setAttribute('transform', `rotate(${wheel.angle.toFixed(2)} 136 112)`);
  [...$('rungs').children].forEach((rung, i, all) => {
    const a = ((wheel.angle + (i * 360) / all.length) * Math.PI) / 180;
    rung.setAttribute('transform', `translate(${(112 + 100 * Math.cos(a)).toFixed(2)} ${(120 + 100 * Math.sin(a)).toFixed(2)})`);
  });
}

function pose() {
  const at = mood();
  const moving = wheel.speed > 0 || (still.matches && wheelTarget() > 0);
  const next = moving ? (wheel.speed > 90 || still.matches ? 'run' : 'stroll') : { stopped: 'sleep', done: 'cheer' }[at] ?? 'idle';
  if ($('runner').dataset.pose !== next) $('runner').dataset.pose = next;
}

$('runner').append($('agent').content.firstElementChild.cloneNode(true));
for (const [k, v] of Object.entries({ x: 68, y: 93, width: 104, height: 130 })) $('runner').firstElementChild.setAttribute(k, v);
$('rungs').append(...Array.from({ length: 28 }, () => shape('path', { d: 'M0 0l24-8' })));
drawWheel();
still.onchange = () => { if (snapshot) draw(); };

function drawAge() {
  (snapshot?.agents ?? []).forEach((a, i) => setText($('helpers').children[i].querySelector('.since'), `started ${age(a.at)}`));
  const at = snapshot?.loop?.at;
  const it = snapshot?.iteration;
  setText($('loop-age'), [it && `Iteration ${it.n} of ${it.max}`, at && `last signal ${age(at).replaceAll(' ', '\u00a0')}`].filter(Boolean).join(', ').replace(/^l/, 'L'));
}

const KIND = { approve: 'Approve', signoff: 'Sign off', merge: 'Review and merge', pull: 'Pull' };
/** What a pull request needs from you: the label, and the sentence. */
const NEEDS = {
  review: ['Review and merge', (p) => (p.ci === 'none' ? 'Done. No check ran on it: review it with that in mind, then merge it.' : 'Done, and CI passed. Review it, then merge it.')],
  ci: ['Look at CI', (p) => (p.ci === 'fail' ? 'Done here, but CI failed on GitHub.' : 'Done here, but CI was stopped before it had a result.')],
  conflict: ['Resolve conflict', (p) => `Done here, but it conflicts with ${p.base}.`],
  draft: ['Mark as ready', () => 'Done. Its pull request is still a draft.'],
  push: ['Push', (p) => `Done here, but ${plural(p.unpushed, 'commit')} ${p.unpushed === 1 ? 'is' : 'are'} not on GitHub yet. CI below is about the older code.`],
};
const pullOf = (w) => snapshot.pulls.find((p) => p.number === w.pull);
const ASK = {
  approve: () => 'Read the spec, then approve it.',
  signoff: (w) => w.reason,
  merge: (w) => (w.pull ? NEEDS[pullOf(w).needs][1](pullOf(w)) : snapshot.github.state === 'asking' ? 'Done. Asking GitHub for its pull request…'
    : snapshot.github.state === 'ok' ? 'Done. It has no open pull request. Review its branch, then merge it.' : 'Done. Review its branch, then merge it.'),
  pull: (w) => `Merged on GitHub as #${w.number}. Pull ${snapshot.project.base} to have it here.`,
};

function drawTickets(s) {
  drawPulls(s);
  $('waiting-none').hidden = s.waiting.length > 0 || !s.loaded;
  keyed($('tickets'), s.waiting, (w) => `${w.kind}/${w.id}/${w.ac ?? ''}/${w.pull ?? ''}`, (w) => {
    if (w.pull) return h('li', { className: 'ticket', data: { kind: w.kind } }, h('div', { className: 'lead' }, h('span', { className: 'you' }), h('p', { className: 'number' })), about(), pullSlip());
    const code = h('code');
    const copy = h('button', { type: 'button' }, 'Copy');
    copy.setAttribute('aria-live', 'polite');
    const li = h('li', { className: 'ticket', data: { kind: w.kind } }, h('span', { className: 'you' }, KIND[w.kind]), about());
    const action = h('div', { className: 'action' });
    let note = null;
    let hint = null;
    if (w.kind === 'signoff') {
      note = h('input', { type: 'text', autocomplete: 'off', placeholder: 'For example: opened it on a phone, it works' });
      hint = h('span', { className: 'hint', hidden: true }, 'Write what you checked first: acproof asks for it.');
      note.oninput = () => { hint.hidden = true; showCommand(code, commandOf(w, note.value)); };
      action.append(h('label', {}, 'What did you check and see?', note, hint));
    }
    copy.onclick = async () => {
      if (note && !cleanNote(note.value)) {
        hint.hidden = false;
        note.focus();
        return;
      }
      let done = 'Copied';
      try {
        await navigator.clipboard.writeText(commandOf(w, note?.value ?? ''));
      } catch {
        getSelection().selectAllChildren(code);
        done = 'Selected';
      }
      copy.textContent = done;
      setTimeout(() => { copy.textContent = 'Copy'; }, 1600);
    };
    showCommand(code, commandOf(w, ''));
    action.append(h('div', { className: 'command' }, code, copy));
    li.append(action);
    return li;
  }, (li, w) => {
    setText(li.querySelector('h3'), w.title);
    const what = li.querySelector('.what');
    if (w.ac) what.replaceChildren(...acName(w.ac, w.acTitle));
    what.hidden = !w.ac;
    setText(li.querySelector('.ask'), ASK[w.kind](w));
    if (!w.pull) return;
    const p = pullOf(w);
    li.dataset.needs = p.needs;
    setText(li.querySelector('.you'), NEEDS[p.needs][0]);
    drawPull(li, p);
  });
}

const about = () => h('div', { className: 'about' }, h('h3'), h('p', { className: 'what' }), h('p', { className: 'ask' }));

// ── pull requests ───────────────────────────────────────────────────────────────────────────────────────────────────

const CI = {
  pass: ['CI passed', 'done'],
  fail: ['CI failed', 'failing'],
  stopped: ['CI stopped', 'lock-broken'],
  running: ['CI running', 'running'],
  none: ['No checks', 'no-spec'],
};
const GITHUB = {
  asking: () => 'Asking GitHub…',
  ok: (at) => `GitHub at ${clock(at)}`,
  failed: (at) => (at ? `GitHub does not answer. Pull requests are from ${clock(at)}.` : 'GitHub does not answer. Pull requests are not shown.'),
  'no-gh': () => 'To see pull requests and CI here, install the GitHub CLI (gh).',
  'no-login': () => 'To see pull requests and CI here, log in with gh auth login.',
  none: () => '',
};

/** A link to GitHub; without an address, only its text. */
function out(url, props, ...children) {
  return url ? h('a', { href: url, target: '_blank', rel: 'noreferrer', ...props }, ...children) : h('span', props, ...children);
}

const ciParts = () => [h('p', { className: 'ci' }), h('div', { className: 'checks', ariaHidden: 'true' }), h('p', { className: 'ci-line' })];

/** The pull request in a ticket: its CI and the way to it. */
const pullSlip = () => h('div', { className: 'slip' },
  ...ciParts(), h('p', { className: 'go' }));

/** Those that no ticket shows: CI runs, the agent is on it, its feature is not done, or it has none. */
function drawPulls(s) {
  setText($('github'), GITHUB[s.github.state]?.(s.github.at) ?? '');
  const inTickets = new Set(s.waiting.map((w) => w.pull));
  const rest = s.pulls.filter((p) => !inTickets.has(p.number));
  $('others').hidden = !rest.length;
  setText($('others-title'), rest.length < s.pulls.length ? 'Other open pull requests' : 'Open pull requests');
  setText($('others-tally'), String(rest.length));
  keyed($('pulls'), rest, (p) => String(p.number), () => h('li', { className: 'pull' },
    h('p', { className: 'number' }), h('div', { className: 'about' }, h('h4'), h('p', { className: 'route' })), h('div', {}, ...ciParts())), (li, p) => {
    drawPull(li, p);
    const title = li.querySelector('h4');
    if (title.textContent !== p.title) title.replaceChildren(out(p.url, {}, p.title));
  });
}

function drawPull(el, p) {
  setText(el.querySelector('.number'), `#${p.number}`);
  const [label, name] = CI[p.ci];
  const ci = el.querySelector('.ci');
  if (ci.dataset.ci !== p.ci) {
    ci.dataset.ci = p.ci;
    ci.replaceChildren(icon(name), label);
  }
  const strip = el.querySelector('.checks');
  // what is open comes first, so that each state is one block
  const order = ['fail', 'stopped', 'running', 'pass'];
  keyed(strip, [...p.checks].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state)).map((c, i) => ({ ...c, i })), (c) => String(c.i), () => h('i'), (x, c) => {
    x.dataset.check = c.state;
    x.title = c.name;
  });

  const passed = p.checks.filter((c) => c.state === 'pass').length;
  const open = p.checks.filter((c) => c.state === 'fail' || c.state === 'stopped');
  const line = [];
  if (open.length) {
    line.push(`${open.length} of ${plural(p.checks.length, 'check')} ${p.ci === 'fail' ? 'did not pass' : 'stopped'}: `);
    open.slice(0, 3).forEach((c, i) => line.push(i ? ', ' : '', out(c.url, {}, c.name)));
    if (open.length > 3) line.push(` and ${open.length - 3} more`);
  } else if (p.checks.length) line.push(`${passed} of ${plural(p.checks.length, 'check')} passed`);
  if (p.agent) line.push(line.length ? '. ' : '', p.agent === 'fixing' ? 'The agent is to fix it.' : 'The agent waits for it.');
  redraw(el.querySelector('.ci-line'), JSON.stringify([open, passed, p.checks.length, p.agent]), line);

  const route = el.querySelector('.route');
  if (route) redraw(route, JSON.stringify([p.branch, p.base, p.draft, p.conflict]), [h('span', {}, p.branch), ' → ', h('span', {}, p.base), p.draft ? ', draft' : '', p.conflict && ', ', p.conflict && h('b', {}, 'has conflicts')].filter(Boolean));
  const go = el.querySelector('.go');
  if (go) redraw(go, String(p.url), [out(p.url, {}, 'Open on GitHub', icon('out'))]);
}

/** Replaces the children only when what they are drawn from changed: a focused link stays focused. */
function redraw(el, from, children) {
  if (el.dataset.from === from) return;
  el.dataset.from = from;
  el.replaceChildren(...children);
}

/** Each word in one piece: a line break inside `--note` would read as two. */
const showCommand = (code, text) => code.replaceChildren(...text.split(' ').flatMap((w, i) => (i ? [' ', h('span', {}, w)] : [h('span', {}, w)])));

/** The note goes through a shell inside double quotes: without what would end or expand it there. */
const cleanNote = (text) => text.replaceAll('"', "'").replace(/[`$\\!]/g, '').trim();
const commandOf = (w, note) => (w.kind === 'merge' ? w.branch : w.kind === 'signoff' ? `${w.command} "${cleanNote(note)}"` : w.command);

/**
 * The phases with their features in an order that keeps the links from crossing: each next to what it is linked to in
 * the column before, then the same from the other side.
 */
function untangled(s) {
  const phases = s.phases.map((p) => ({ ...p, features: [...p.features] }));
  const near = links();
  const sweep = (order, mine, other) => {
    for (const p of order) {
      const row = new Map(phases.flatMap((x) => x.features.map((id, i) => [id, i])));
      const pull = new Map(p.features.map((id) => {
        const rows = near.filter((l) => l[mine] === id).map((l) => row.get(l[other]));
        return [id, rows.length ? rows.reduce((a, b) => a + b) / rows.length : row.get(id)];
      }));
      p.features.sort((a, b) => pull.get(a) - pull.get(b));
    }
  };
  sweep(phases, 'to', 'from');
  sweep([...phases].reverse(), 'from', 'to');
  return phases;
}

/** On a narrow screen a phase can be closed. What the reader chose, by phase; else only the phases under way are open. */
const opened = new Map();

function underWay(s) {
  const states = (p) => p.features.map((id) => feature(id).state);
  const some = s.phases.filter((p) => p.features.includes(s.current) || (p.done < p.features.length && states(p).some((x) => x !== 'no-spec')));
  return new Set((some.length ? some : s.phases.filter((p) => p.done < p.features.length).slice(0, 1)).map((p) => p.n));
}

function drawPhases(s) {
  const active = underWay(s);
  keyed($('columns'), untangled(s), (p) => String(p.n), (p) => h('div', { className: 'phase' },
    h('div', { className: 'phase-head' }, h('h3', {}, `Phase ${p.n}`), h('p', { className: 'tally' }),
      h('button', { type: 'button', className: 'toggle', onclick: () => { opened.set(p.n, !(opened.get(p.n) ?? underWay(snapshot).has(p.n))); drawPhases(snapshot); } }), h('div', { className: 'bar', ariaHidden: 'true' })),
    h('ul', { className: 'cards' })), (el, p) => {
    setText(el.querySelector('.tally'), `${p.done} of ${plural(p.features.length, 'feature')} done`);
    drawBar(el.querySelector('.bar'), p.done, p.features.length, 24);
    const open = opened.get(p.n) ?? active.has(p.n);
    el.classList.toggle('closed', !open);
    const toggle = el.querySelector('.toggle');
    setText(toggle, open ? 'Hide' : 'Show');
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', `${open ? 'Hide' : 'Show'} the features of phase ${p.n}`);
    keyed(el.querySelector('.cards'), p.features, (id) => id, (id) => {
      const b = h('button', { type: 'button', className: 'card', data: { id }, onclick: () => openDetail(id) },
        h('span', { className: 'job-id' }, id),
        h('span', { className: 'card-title' }),
        h('span', { className: 'card-state' }), h('span', { className: 'card-deps' }));
      b.onpointerenter = b.onfocus = () => trace(id);
      b.onpointerleave = b.onblur = () => trace(null);
      return h('li', {}, b);
    }, (li, id) => {
      const f = feature(id);
      const b = li.firstElementChild;
      b.classList.toggle('current', id === s.current);
      setText(b.querySelector('.card-title'), breakable(f.title));
      b.title = f.title; // a long one is cut after four lines
      drawState(b.querySelector('.card-state'), f);
      const deps = f.dependsOn.length ? `After ${f.dependsOn.join(', ')}` : '';
      const line = b.querySelector('.card-deps');
      if (line.textContent !== deps) line.replaceChildren(...deps.split(' ').flatMap((w, i) => (i ? [' ', h('span', {}, w)] : [h('span', {}, w)])));
    });
  });
  widenGutters();
  drawLinks();
  showCurrent(s.current);
}

/** Gives the space between the columns room for its lanes, so that lines stay apart. */
function widenGutters() {
  const phase = new Map(snapshot.features.map((f) => [f.id, snapshot.phases.findIndex((p) => p.n === f.phase)]));
  const lanes = snapshot.phases.map((_, i) => new Set(links().filter((l) => phase.get(l.from) <= i && phase.get(l.to) > i).map((l) => l.from)).size);
  $('columns').style.setProperty('--lanes', Math.max(0, ...lanes));
}

/** Marks the sides on which there are more phases than fit. */
function markEdges() {
  const el = document.querySelector('.scroll');
  el.classList.toggle('more-left', el.scrollLeft > 8);
  el.classList.toggle('more-right', el.scrollLeft + el.clientWidth < el.scrollWidth - 8);
}
document.querySelector('.scroll').onscroll = markEdges;

/** Scrolls the phases sideways to the current feature when it changes, never on any other update. */
let scrolledTo = null;
function showCurrent(id) {
  if (id === scrolledTo) return;
  scrolledTo = id;
  const card = document.querySelector('.card.current');
  if (!card) return;
  const scroll = document.querySelector('.scroll');
  const [c, view] = [card.getBoundingClientRect(), scroll.getBoundingClientRect()];
  if (c.left < view.left || c.right > view.right) scroll.scrollLeft += c.left + c.width / 2 - view.left - view.width / 2;
}

/**
 * The direct links between features. A dependency that another one already implies is left out: the way to it goes
 * through that other one.
 */
function links() {
  return snapshot.features.flatMap((f) => {
    const implied = new Set(f.dependsOn.flatMap((d) => [...reach(d, (x) => x.dependsOn)]));
    return f.dependsOn.filter((d) => !implied.has(d) && feature(d)).map((d) => ({ from: d, to: f.id }));
  });
}

/**
 * Draws the links as right-angled lines with round corners. Between two columns every source has a lane of its own; a
 * link that skips a column passes it in the space between two cards.
 */
function drawLinks() {
  const box = $('phases').getBoundingClientRect();
  const columns = [...$('columns').children].map((c) => {
    const r = c.getBoundingClientRect();
    return { left: r.left - box.left, right: r.right - box.left, cards: [...c.querySelectorAll('.card')].map((card) => {
      const b = card.getBoundingClientRect();
      return { id: card.dataset.id, top: b.top - box.top, bottom: b.bottom - box.top, mid: b.top + Math.min(b.height / 2, 72) - box.top };
    }) };
  });
  const place = new Map(columns.flatMap((c, column) => c.cards.map((card) => [card.id, { ...card, column }])));
  const all = links().filter((l) => place.get(l.from)?.column < place.get(l.to)?.column);

  // the height at which a link passes each column between its two
  const passing = new Map();
  for (const l of all) {
    const [a, b] = [place.get(l.from), place.get(l.to)];
    l.stops = [a.mid];
    for (let c = a.column + 1; c < b.column; c++) {
      const { cards } = columns[c];
      const gaps = [...cards.slice(1).map((card, i) => (cards[i].bottom + card.top) / 2), cards.at(-1).bottom + 12];
      const gap = gaps.reduce((best, y) => (Math.abs(y - b.mid) < Math.abs(best - b.mid) ? y : best));
      const key = `${c}/${gap}`;
      if (!passing.has(key)) passing.set(key, [...new Set(all.map((x) => x.from))].filter((id) => all.some((x) => x.from === id && place.get(id).column < c && place.get(x.to).column > c)));
      const sharing = passing.get(key);
      l.stops.push(gap + (sharing.indexOf(l.from) - (sharing.length - 1) / 2) * Math.min(6, 16 / sharing.length));
    }
    l.stops.push(b.mid);
  }

  // lines that go up take the lanes from the top one on, lines that go down from the bottom one; and a line that leaves
  // at the height at which another arrives turns off before that one's lane: so none runs along another
  const laneOf = (column, id) => {
    const sources = new Map();
    for (const l of all) {
      const i = column - place.get(l.from).column;
      if (i < 0 || i >= l.stops.length - 1) continue;
      const s = sources.get(l.from) ?? { id: l.from, y: l.stops[i], rise: 0, ends: [] };
      s.rise += l.stops[i] - l.stops[i + 1];
      s.ends.push(l.stops[i + 1]);
      sources.set(l.from, s);
    }
    const up = [...sources.values()].filter((s) => s.rise > 0).sort((a, b) => a.y - b.y);
    const down = [...sources.values()].filter((s) => s.rise <= 0).sort((a, b) => b.y - a.y);
    const waiting = [...up, ...down];
    const lanes = [];
    while (waiting.length) {
      const free = waiting.findIndex((s) => !waiting.some((o) => o !== s && s.ends.some((y) => Math.abs(y - o.y) < 4)));
      lanes.push(...waiting.splice(Math.max(free, 0), 1)); // none is free in a ring: then the first
    }
    const [from, to] = [columns[column].right, columns[column + 1].left];
    return from + ((to - from) * (lanes.findIndex((s) => s.id === id) + 1)) / (lanes.length + 1);
  };

  const dots = new Map();
  const lines = all.map((l) => {
    const [a, b] = [place.get(l.from), place.get(l.to)];
    const points = [[columns[a.column].right, a.mid]];
    for (let c = a.column; c < b.column; c++) {
      const x = laneOf(c, l.from);
      points.push([x, l.stops[c - a.column]], [x, l.stops[c - a.column + 1]]);
    }
    points.push([columns[b.column].left, b.mid]);
    const line = shape('path', { d: rounded(points) });
    Object.assign(line.dataset, { from: l.from, to: l.to });
    line.classList.toggle('own', l.from === snapshot.current || l.to === snapshot.current);
    dots.set(`out/${l.from}`, { at: points[0], from: l.from, to: null });
    dots.set(`in/${l.to}`, { at: points.at(-1), from: l.to, to: l.to });
    return line;
  });
  lines.sort((a, b) => a.classList.contains('own') - b.classList.contains('own')); // the current feature's lie on top
  $('links').replaceChildren(...lines, ...[...dots.values()].map(({ at: [cx, cy], from, to }) => {
    const dot = shape('circle', { cx, cy, r: 4, class: to ? 'in' : 'out' });
    Object.assign(dot.dataset, { from, to: to ?? from });
    return dot;
  }));
}

/** A path through the points, all steps level or upright, with its corners rounded. */
function rounded(points) {
  const way = points.filter((p, i) => !i || Math.abs(p[0] - points[i - 1][0]) + Math.abs(p[1] - points[i - 1][1]) > 0.5);
  let d = `M${way[0]}`;
  for (let i = 1; i < way.length - 1; i++) {
    const [p, corner, n] = [way[i - 1], way[i], way[i + 1]];
    const near = (q) => {
      const length = Math.hypot(q[0] - corner[0], q[1] - corner[1]);
      const r = Math.min(10, length / 2) / length;
      return [corner[0] + (q[0] - corner[0]) * r, corner[1] + (q[1] - corner[1]) * r];
    };
    d += `L${near(p)}Q${corner} ${near(n)}`;
  }
  return `${d}L${way.at(-1)}`;
}

/** Lights up what a feature is built on and what is built on it, and dims the rest; nothing when it stands alone. */
function trace(id) {
  const lit = new Set(id ? [id, ...reach(id, (f) => f.dependsOn), ...reach(id, (f) => snapshot.features.filter((x) => x.dependsOn.includes(f.id)).map((x) => x.id))] : []);
  $('phases').classList.toggle('tracing', lit.size > 1);
  for (const card of document.querySelectorAll('.card')) card.classList.toggle('lit', lit.has(card.dataset.id));
  for (const l of $('links').children) l.classList.toggle('lit', lit.has(l.dataset.from) && lit.has(l.dataset.to));
}

function reach(id, next, found = new Set()) {
  for (const x of next(feature(id) ?? { id, dependsOn: [] })) {
    if (found.has(x)) continue;
    found.add(x);
    reach(x, next, found);
  }
  return found;
}

/** The tab says what matters when the page is in the background. */
function drawTitle(s) {
  const you = s.waiting.length;
  const loop = s.loop ? loopLabel(s) : null;
  document.title = [you ? `(${you}) Waiting on you` : loop, s.project.name].filter(Boolean).join(' · ');
}

// ── one feature ─────────────────────────────────────────────────────────────────────────────────────────────────────

function openDetail(id, ac = null) {
  shown = id;
  shownAc = ac;
  drawDetail();
  if (!$('detail').open) $('detail').showModal();
  $('detail').scrollTop = 0;
  $('detail').querySelector('.target-ac')?.scrollIntoView({ block: 'center' });
}

function drawDetail() {
  const f = feature(shown);
  if (!f) return $('detail').close();
  setText($('detail-id'), f.ref ? `${f.id} on ${f.ref}` : f.id);
  setText($('detail-text'), breakable(f.title));
  drawState($('detail-state'), f);
  $('detail-acs').replaceChildren(...(f.acs.length ? f.acs.map((a) => {
    const [label, name] = VERDICTS[a.verdict] ?? [a.verdict, 'no-spec'];
    return h('li', { className: a.id === shownAc ? 'target-ac' : '', data: { verdict: a.verdict } },
      icon(name),
      h('div', {}, h('b', {}, ...acName(a.id, a.title)), h('p', { className: 'verdict' }, a.signedOff ? 'Passed, signed off by a human' : label)),
      a.reason && h('p', { className: 'reason' }, ...inline(a.reason)));
  }) : [h('li', {}, icon('no-spec'), 'None written yet.')]));
  $('detail-note').replaceChildren(...(f.note ? drawNote(f.note) : ['No entry yet.']));
}

/** A progress entry: `- **Did:** ...` lines as terms, anything else as paragraphs. */
function drawNote(note) {
  const list = h('dl');
  for (const line of note.body.split('\n').filter((l) => l.trim())) {
    const m = /^- \*\*(.+?):?\*\*:?\s*(.*)$/.exec(line);
    if (m) list.append(h('dt', {}, m[1]), h('dd', {}, ...inline(m[2])));
    else if (list.lastElementChild?.tagName === 'DD') list.lastElementChild.append(' ', ...inline(line.trim()));
    else list.append(h('dd', {}, ...inline(line)));
  }
  return [h('p', { className: 'tally' }, note.title), list];
}

$('detail-close').onclick = () => $('detail').close();
$('detail').onclick = (e) => { if (e.target === $('detail')) $('detail').close(); };
$('detail').onclose = () => { shown = null; };

// ── the live connection ─────────────────────────────────────────────────────────────────────────────────────────────

const events = new EventSource('/api/events');
events.onopen = () => {
  online = true;
  if (snapshot) draw();
  else drawNotice();
};
events.onmessage = (e) => {
  online = true;
  snapshot = JSON.parse(e.data);
  seenAt = Date.now();
  draw();
};
events.onerror = () => {
  online = false;
  if (snapshot) draw();
  else drawNotice();
};
setInterval(() => {
  drawAge();
  if (snapshot) drawQuip();
}, 1000);
new ResizeObserver(() => {
  if (!snapshot) return;
  drawLinks();
  markEdges();
}).observe($('columns'));
drawNotice();
