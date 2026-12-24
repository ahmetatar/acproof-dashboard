# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-24

### Added

- `acproof-dashboard`: a local, read-only page for the acproof project you are in. It shows whether the loop runs, the
  current feature with its step, iteration, tasks and acceptance criteria, the phases with their dependencies, and what
  waits on you, with the command to copy.
- A Claude Code plugin, `acproof-dashboard`: `/acproof-dashboard:open` starts the page in the background, and its hooks record that the loop stopped when you interrupt the agent, an
  API error ends its turn or the session ends.
