# acproof dashboard

A local, read-only page for a project that uses [acproof](https://github.com/ahmetatar/acproof): whether the loop runs,
which feature and step it is on, how far the phases are, and what waits on you.

```sh
npx @acproof/dashboard        # in the project
```

It opens `http://127.0.0.1:4717/`, or the next free port. `--port <n>` picks another one, `--no-open` leaves the
browser alone. Needs Node 20 or later, git, and acproof: the Claude Code plugin, `acproof` on the PATH, or
`ACPROOF_BIN` with the path of its `bin/acproof.js`.

## What it shows

- **The current feature**, from the checked-out branch: its step (Spec, Approval, Build, Verify, Evaluate, Done), its
  acceptance criteria and its tasks. The colours of a title are printed out of register, like a printer's first proof,
  and line up as the feature gets closer to done. The state is always written next to it.
- **The loop**: working, waiting or stopped, and why; the iteration of the run; the age of the last signal. A session
  that was killed cannot say so, and stays "working" with an old signal.
- **Waiting on you**: specs to approve, criteria to sign off, features to review and merge. It gives you the slash
  command to paste into Claude Code.
- **Phases**: every feature with its state, and lines to what it is built on. Click one for its criteria, the
  evaluator's reasons and the last progress note.

The loop's state needs an acproof that records it (`.git/acproof-loop`). Without that record the page says "unknown".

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
