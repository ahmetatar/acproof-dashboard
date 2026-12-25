# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
