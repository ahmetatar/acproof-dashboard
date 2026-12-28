# acproof dashboard

A local, read-only page for a project that uses [acproof](https://github.com/ahmetatar/acproof): whether the loop runs,
which feature and step it is on, how far the phases are, and what waits on you.

In Claude Code, with the plugin from acproof's marketplace:

```
/plugin install acproof-dashboard@acproof
/acproof-dashboard:open
```

The command starts the dashboard in the background, without a turn of the agent, and opens the browser. Typed again it
opens the same one. It ends by itself when its page was closed for 10 minutes.

Or from a terminal, without the plugin:

```sh
npx @acproof/dashboard        # in the project
```

It opens `http://127.0.0.1:4717/`, or the next free port. `--port <n>` picks another one, `--no-open` leaves the
browser alone, `--detach` runs it in the background as the command does. Needs Node 20 or later, git, and acproof: the
Claude Code plugin, `acproof` on the PATH, or `ACPROOF_BIN` with the path of its `bin/acproof.js`.

Esc, an API error and the end of a session run no Stop hook, so acproof cannot record them. The plugin has hooks that
do: they mark `.git/acproof-loop` as stopped. An interrupt needs Claude Code 2.1.335 or later.

## What it shows

- **The current feature**, from the checked-out branch, or the one whose spec is being written: its step (Spec, Approval, Build, Verify, Evaluate, Done)
  and its acceptance criteria. Its state is written next to it.
- **Whose step it is**: over every step, the agent or you. The step under way blinks, yellow when it is your turn.
- **The loop**: one line above the feature with what the agent does and why, the subagents at work, the iteration of the
  run, and the age of the last signal once it is a minute old. The page is lit blue while the agent has the turn, yellow
  when it is yours. Without the plugin above, a turn you interrupt stays "working" with
  an old signal; a Claude Code that was killed always does.
- **Acceptance criteria**: how many have passed, and all of them, the open ones first with the evaluator's reasons.
  While `acproof verify` runs, the one whose test runs is marked and each result shows as it comes (acproof 2.2 or later).
  The evaluator records its verdicts all at once, so while it works all that wait for it are marked.
  "Details" adds the reasons of those that passed and the last progress note.
- **What it does**: planning, writing specs, building, verifying or evaluating, and every subagent at work. A spec is
  written on the base, so its feature is shown once its `spec.md` was changed. This needs the plugin: its hooks
  record it in `.git/acproof-activity`. A dev server left in the background counts as the loop waiting; the page names it.
- **Waiting on you**: specs to approve, criteria to sign off, features to review and merge. It gives you the slash
  command to paste into Claude Code.
- **Pull requests**: above it, every open pull request on GitHub with its checks. One of a done feature is in the
  feature's row under "Waiting on you" when it needs you: to review and merge, or because CI failed, it conflicts, it is a draft or
  commits are not pushed. While CI runs, or the agent fixes it (the `pr` extension), it is not your turn. A feature merged
  on GitHub asks you to pull.
- **Phases**: every feature with its state, and lines to what it is built on (a dependency that another one
  implies has no line of its own; pointing at a card lights up all of them). On a narrow
  screen, phases that are done or not started are closed. Click a feature for its criteria, the
  evaluator's reasons and the last progress note.

The loop's state needs an acproof that records it (`.git/acproof-loop`). Without that record the page says "unknown".

Pull requests need the GitHub CLI (`gh`), logged in. It is asked once a minute, every 20 seconds while a check runs, and
only while a page is open. Without it, or without a network, the page says so and shows the rest. Nothing else uses the
network.

The page is light or dark as your system is, until you choose one at the top.

## What it does not do

It changes nothing. There is no approve or start button: whatever a page can request, the agent can request too, and
those decisions are yours. The server listens on 127.0.0.1 only, answers only GET, and refuses requests that came in
under another host name.

It reads the features with `acproof plan --json`, only while a page is open, only when the branches or the workflow's
files changed, and never while `acproof verify` or `acproof gates` runs. Its git calls take no locks, so the agent's
commits are not disturbed.

## Development

`npm test` runs against a checkout of acproof in `../acproof` or `ACPROOF_ROOT`. There are no dependencies and no build
step. The typeface is [Archivo](https://github.com/Omnibus-Type/Archivo) (SIL Open Font License,
`public/ARCHIVO-LICENSE.txt`). Changes go under "Unreleased" in `CHANGELOG.md`; a release is `gh workflow run bump.yml`.
