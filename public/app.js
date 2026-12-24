/** Draws the snapshots the server pushes. Text from the repository only ever goes in as text, never as HTML. */

const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
const STEPS = ['Spec', 'Approval', 'Build', 'Verify', 'Evaluate', 'Done'];

/** What a state is called, and how far its plates are out of register (1: not started, 0: done). */
const STATES = {
  'no-spec': ['No spec yet', 1],
  draft: ['Spec waits for approval', 0.85],
  approved: ['Approved, not verified yet', 0.7],
  'lock-broken': ['A locked file changed', 0.7],
  stale: ['Changed since the last verify', 0.6],
  failing: ['The last verify failed', 0.55],
  unevaluated: ['Tests pass, not judged yet', 0.35],
  'needs-human': ['Needs your sign-off', 0.2],
  done: ['Done', 0],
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
};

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
const isHuman = (f) => f.state === 'draft' || f.state === 'needs-human';
const stateLabel = (f) => (f.merged ? 'Merged' : f.step === 'Verify' ? 'Verifying now' : STATES[f.state]?.[0] ?? f.state);
const register = (f) => (f.step === 'Verify' ? 0.45 : STATES[f.state]?.[1] ?? 1);

/** A title in its three plates, `r` out of register. A new title comes in from far out and settles. */
function setPlates(el, text, r) {
  if (el.parentElement.tagName === 'H1') el.parentElement.className = text.length > 34 ? 'longer' : text.length > 17 ? 'long' : '';
  const target = String(r);
  if (el.dataset.text !== text) {
    el.textContent = text;
    el.dataset.text = text;
    settle(el, 2.2, target);
  } else if (el.dataset.r !== target) {
    if (r === 0) settle(el, 3.5, target); // done: the plates part once more, then lock into place
    else el.style.setProperty('--r', target);
  }
  el.dataset.r = target;
}

function settle(el, from, to) {
  el.classList.add('set');
  el.style.setProperty('--r', String(from));
  getComputedStyle(el, '::before').translate; // applies the start before the transition is back on
  el.classList.remove('set');
  el.style.setProperty('--r', to);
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
  $('legend').hidden = s.features.length === 0;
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
      ? `No connection to the dashboard. This is how things were at ${clock(seenAt)}. If it does not come back, run acproof-dashboard again.`
      : 'No connection to the dashboard. Run acproof-dashboard again.';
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
  $('rings').style.setProperty('--r', String(f ? register(f) : total ? 1 - done / total : 1));
  if (!f) {
    setText($('job-id'), s.project.branch ? `on ${s.project.branch}` : '');
    if (total) setPlates($('headline-text'), done === total ? `All ${plural(total, 'feature')} done` : `${done} of ${plural(total, 'feature')} done`, 1 - done / total);
    else setPlates($('headline-text'), s.loaded ? 'No features yet' : s.project.name, 1);
    state.dataset.state = '';
    state.replaceChildren(!total && s.loaded ? 'Plan them with the acproof:plan skill.' : total ? 'No feature branch is checked out.' : '');
    return;
  }
  setText($('job-id'), f.id);
  setPlates($('headline-text'), f.title, register(f));
  drawState(state, f);

  const at = STEPS.indexOf(f.step);
  keyed($('steps'), STEPS, (x) => x, (x) => h('li', {}, h('span', { className: 'dot' }, icon('done')), x), (li, x) => {
    const i = STEPS.indexOf(x);
    li.className = i < at ? 'past' : i > at ? '' : x === 'Done' ? 'now end' : 'now';
    if (i === at) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
    const tag = li.querySelector('.you');
    if (i === at && isHuman(f)) { if (!tag) li.append(h('br'), h('span', { className: 'you' }, 'You')); }
    else if (tag) { tag.previousSibling.remove(); tag.remove(); }
  });

  setText($('ac-tally'), f.acs.length ? `${f.acsPassed} of ${f.acs.length} passed` : '');
  keyed($('strip'), f.acs, (a) => `${f.id}/${a.id}`, (a) => {
    const b = h('button', { type: 'button', className: 'patch', onclick: () => openDetail(f.id, a.id) });
    b.onpointerenter = b.onfocus = () => readAc(a.id);
    b.onpointerleave = b.onblur = () => readAc(null);
    return b;
  }, (b, a) => {
    if (b.dataset.verdict !== a.verdict) b.replaceChildren(icon(VERDICTS[a.verdict]?.[1] ?? 'no-spec'), a.id);
    b.dataset.verdict = a.verdict;
    b.setAttribute('aria-label', `${a.id} ${a.title}: ${VERDICTS[a.verdict]?.[0] ?? a.verdict}`);
  });
  readAc(null);

  const t = f.tasks;
  setText($('task-tally'), t.total ? `${t.done} of ${t.total} done` : '');
  keyed($('task-bar'), Array.from({ length: t.total }, (_, i) => i), String, () => h('i'), (el, i) => { el.className = i < t.done ? 'on' : ''; });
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
  $('loop').dataset.state = state;
  document.querySelector('.hero').dataset.loop = state;
  setText($('loop-state'), l ? LOOP[l.state] : 'Loop state unknown');
  setText($('loop-why'), l ? WHY[l.why] ?? l.why : 'No signal yet. It needs an acproof that records the loop, and one prompt in Claude Code.');
  drawAge();

  const it = s.iteration;
  const count = $('count');
  if (it) count.replaceChildren(h('b', {}, String(it.n)), `of ${it.max}`);
  else count.replaceChildren();
  const max = it?.max ?? 0;
  const ticks = $('ticks');
  // past 60 single ticks blur: each then stands for more than one iteration
  const shownTicks = Math.min(max, 60);
  if (ticks.childElementCount !== shownTicks) {
    ticks.replaceChildren(...Array.from({ length: shownTicks }, (_, i) => {
      const c = document.createElementNS(SVG, 'circle');
      const size = 100 / shownTicks;
      const gap = shownTicks === 1 ? 0 : Math.min(1.2, size / 3);
      for (const [k, v] of Object.entries({ cx: 120, cy: 120, r: 92, pathLength: 100, class: 'tick', transform: 'rotate(-90 120 120)', 'stroke-dasharray': `${size - gap} ${100 - size + gap}`, 'stroke-dashoffset': -(i * size + gap / 2) })) c.setAttribute(k, v);
      return c;
    }));
  }
  [...ticks.children].forEach((c, i) => c.classList.toggle('used', i < Math.ceil(((it?.n ?? 0) / max) * shownTicks)));
}

function drawAge() {
  const at = snapshot?.loop?.at;
  const it = snapshot?.iteration;
  setText($('loop-age'), [it && `Iteration ${it.n} of ${it.max}`, at && `last signal ${age(at)}`].filter(Boolean).join(', ').replace(/^l/, 'L'));
}

const KIND = { approve: 'Approve', signoff: 'Sign off', merge: 'Review and merge' };
const ASK = {
  approve: () => 'Read the spec, then approve it.',
  signoff: (w) => w.reason,
  merge: () => 'Done on its own branch:',
};

function drawTickets(s) {
  $('waiting-none').hidden = s.waiting.length > 0 || !s.loaded;
  keyed($('tickets'), s.waiting, (w) => `${w.kind}/${w.id}/${w.ac ?? ''}`, (w) => {
    const code = h('code');
    const copy = h('button', { type: 'button' }, 'Copy');
    copy.setAttribute('aria-live', 'polite');
    const li = h('li', { className: 'ticket', data: { kind: w.kind } }, h('span', { className: 'you' }, KIND[w.kind]), h('h3'), h('p', { className: 'what' }), h('p', { className: 'ask' }));
    let note = null;
    let hint = null;
    if (w.kind === 'signoff') {
      note = h('input', { type: 'text', autocomplete: 'off', placeholder: 'For example: opened it on a phone, it works' });
      hint = h('span', { className: 'hint', hidden: true }, 'Write what you checked first: acproof asks for it.');
      note.oninput = () => { hint.hidden = true; showCommand(code, commandOf(w, note.value)); };
      li.append(h('label', {}, 'What did you check and see?', note, hint));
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
    li.append(h('div', { className: 'command' }, code, copy));
    return li;
  }, (li, w) => {
    setText(li.querySelector('h3'), w.title);
    const what = li.querySelector('.what');
    if (w.ac) what.replaceChildren(...acName(w.ac, w.acTitle));
    what.hidden = !w.ac;
    setText(li.querySelector('.ask'), ASK[w.kind](w));
  });
}

/** Each word in one piece: a line break inside `--note` would read as two. */
const showCommand = (code, text) => code.replaceChildren(...text.split(' ').flatMap((w, i) => (i ? [' ', h('span', {}, w)] : [h('span', {}, w)])));

/** The note goes through a shell inside double quotes: without what would end or expand it there. */
const cleanNote = (text) => text.replaceAll('"', "'").replace(/[`$\\!]/g, '').trim();
const commandOf = (w, note) => (w.kind === 'merge' ? w.branch : w.kind === 'signoff' ? `${w.command} "${cleanNote(note)}"` : w.command);

function drawPhases(s) {
  keyed($('columns'), s.phases, (p) => String(p.n), (p) => h('div', { className: 'phase' },
    h('div', { className: 'phase-head' }, h('h3', {}, `Phase ${p.n}`), h('p', { className: 'tally' }), h('div', { className: 'bar', ariaHidden: 'true' })),
    h('ul', { className: 'cards' })), (el, p) => {
    setText(el.querySelector('.tally'), `${p.done} of ${plural(p.features.length, 'feature')} done`);
    keyed(el.querySelector('.bar'), p.features.map((_, i) => i), String, () => h('i'), (x, i) => { x.className = i < p.done ? 'on' : ''; });
    keyed(el.querySelector('.cards'), p.features, (id) => id, (id) => {
      const b = h('button', { type: 'button', className: 'card', data: { id }, onclick: () => openDetail(id) },
        h('span', { className: 'job-id' }, id),
        h('span', { className: 'card-title' }, h('span', { className: 'plates' })),
        h('span', { className: 'card-state' }), h('span', { className: 'card-deps' }));
      b.onpointerenter = b.onfocus = () => trace(id);
      b.onpointerleave = b.onblur = () => trace(null);
      return h('li', {}, b);
    }, (li, id) => {
      const f = feature(id);
      const b = li.firstElementChild;
      b.classList.toggle('current', id === s.current);
      setPlates(b.querySelector('.plates'), f.title, register(f));
      drawState(b.querySelector('.card-state'), f);
      setText(b.querySelector('.card-deps'), f.dependsOn.length ? `After ${f.dependsOn.join(', ')}` : '');
    });
  });
  drawLinks();
}

/** A line from each feature to those built on it. */
function drawLinks() {
  const box = $('phases').getBoundingClientRect();
  const cards = new Map([...document.querySelectorAll('.card')].map((c) => [c.dataset.id, c.getBoundingClientRect()]));
  const links = snapshot.features.flatMap((f) => f.dependsOn.filter((d) => cards.has(d)).map((d) => [d, f.id]));
  $('links').replaceChildren(...links.map(([from, to]) => {
    const [a, b] = [cards.get(from), cards.get(to)];
    const [x1, y1, x2, y2] = [a.right - box.left, a.top + a.height / 2 - box.top, b.left - box.left, b.top + b.height / 2 - box.top];
    const bend = Math.max(18, (x2 - x1) / 2);
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`);
    Object.assign(path.dataset, { from, to });
    return path;
  }));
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
  const loop = s.loop ? LOOP[s.loop.state] : null;
  document.title = [you ? `(${you}) Waiting on you` : loop, s.project.name].filter(Boolean).join(' · ');
}

// ── one feature ─────────────────────────────────────────────────────────────────────────────────────────────────────

function openDetail(id, ac = null) {
  shown = id;
  shownAc = ac;
  $('detail-text').dataset.text = '';
  drawDetail();
  if (!$('detail').open) $('detail').showModal();
  $('detail').scrollTop = 0;
  $('detail').querySelector('.target-ac')?.scrollIntoView({ block: 'center' });
}

function drawDetail() {
  const f = feature(shown);
  if (!f) return $('detail').close();
  setText($('detail-id'), f.ref ? `${f.id} on ${f.ref}` : f.id);
  setPlates($('detail-text'), f.title, register(f));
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
  drawNotice();
};
events.onmessage = (e) => {
  online = true;
  snapshot = JSON.parse(e.data);
  seenAt = Date.now();
  draw();
};
events.onerror = () => {
  online = false;
  drawNotice();
};
setInterval(drawAge, 1000);
new ResizeObserver(() => { if (snapshot) drawLinks(); }).observe($('columns'));
drawNotice();
