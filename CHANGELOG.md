# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.8.0] - 2026-12-28

### Added

- While `acproof verify` runs, the criteria show which one's test runs and how each before it ended (acproof 2.2 or
  later). While the evaluator works, the criteria that wait for it say so.

### Changed

- The open pull requests are above what waits on you, not under it.
- The phases stand closer together, which leaves the cards more room; the space between them only grows with the lines
  that run through it.
- The steps a feature is through are green, so that the one it is on, blue or yellow, stands out.

### Fixed

- A message no longer pushes the page down when it comes and up when it goes. What goes on is a line in the header, and
  a problem lies over the page under it, until it is gone or you hide it.

## [0.7.0] - 2026-12-28

### Changed

- The robot and its wheel are gone. What the loop does is one line above the feature, and the left side is the feature's
  acceptance criteria, the open ones first with the evaluator's reasons.

## [0.6.0] - 2026-12-28

### Changed

- The page no longer counts a feature's tasks: acproof 2.0 has no `tasks.md`.

## [0.5.0] - 2026-12-28

### Changed

- The page is a board that fits the window: the agent with its counts on the left, the feature and the phases in the
  middle, what waits on you and the pull requests on the right. Only a long list scrolls, inside its own panel. The side
  of whoever has the turn is lit, blue for the agent and yellow for you.
- "Waiting on you" says how many things wait.

## [0.4.0] - 2026-12-26

### Added

- A switch between light and dark. Without a choice the page follows the system.

### Changed

- The page has a new, quieter design, and says each thing once. It has Claude's warm colours,
  in which blue is the agent and yellow is you. The colour of the robot's wheel tells whether it
  works, stopped, is done or it is your turn.
- The acceptance criteria are one count with one list, which opens at the side with the open ones first. The tasks are a
  count and the next one.
- The subagents at work are a line of text below the tasks, and the phases come before what waits on you.
- What waits on you comes in cards of one height with one action each. A pull request's CI is said in words, with links to
  the checks that failed.

## [0.3.0] - 2026-12-25

### Added

- The page says what the agent does: planning, writing specs, building, verifying or evaluating. While a spec is written
  on the base, its feature is shown with its steps.
- Every subagent at work is shown by name, with when it started, as a small robot under the wheel.

### Fixed

- The robot slept while a test run, or an `/acproof:approve` that takes long, went on in the background. It now walks,
  and the page names what still runs.

## [0.2.0] - 2026-12-25

### Added

- "Waiting on you" shows the pull request of a done feature with its checks, and says what it needs: a review, a look at
  a failed CI, a conflict resolved, a push. It is not your turn while CI runs or the agent fixes it. The other open pull
  requests are listed below. This reads GitHub through the GitHub CLI (`gh`), only while a page is open.
- A done feature whose pull request was merged on GitHub asks you to pull instead of to merge.

## [0.1.0] - 2026-12-24

### Added

- `acproof-dashboard`: a local, read-only page for the acproof project you are in. It shows whether the loop runs, the
  current feature with its step, iteration, tasks and acceptance criteria, the phases with their dependencies, and what
  waits on you, with the command to copy.
- A Claude Code plugin, `acproof-dashboard`: `/acproof-dashboard:open` starts the page in the background, and its hooks record that the loop stopped when you interrupt the agent, an
  API error ends its turn or the session ends.
