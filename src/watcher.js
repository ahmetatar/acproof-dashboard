import { basename } from 'node:path';
import { readPlan } from './acproof.js';
import { readGithub } from './github.js';
import { buildSnapshot } from './snapshot.js';

/**
 * Keeps the snapshot current. A refresh is cheap (two git reads and some stats); `acproof plan` runs only when what it
 * depends on changed, one at a time, and never while an acproof run may have swapped the test roots. GitHub is asked next
 * to that, so that a slow network holds nothing up.
 */

/** Milliseconds between two questions to GitHub, and while a check runs. */
const ASK_GITHUB = 60_000;
const ASK_GITHUB_RUNNING = 20_000;

export class Watcher {
  /**
   * @param {import('./project.js').Project} project
   * @param {string} bin the acproof CLI
   * @param {{ interval?: number }} [options] interval: milliseconds between two refreshes
   */
  constructor(project, bin, { interval = 2000 } = {}) {
    this.project = project;
    this.bin = bin;
    this.interval = interval;
    this.rows = null;
    this.files = new Map();
    this.config = null;
    this.branch = null;
    this.signature = null;
    this.planError = null;
    this.readError = null;
    this.ended = null; // the last run, until what it wrote is read: else the page goes back to before it for a moment
    this.json = null;
    this.listeners = new Set();
    this.refreshing = null;
    this.timer = null;
    this.github = { state: 'asking', at: null, pulls: [], merged: [] };
    this.asking = null;
    this.askAt = 0;
    this.askedFor = null;
    this.closing = new AbortController();
  }

  /**
   * Calls `listener` with every new snapshot, as JSON. The project is watched while there is at least one.
   * @param {(json: string) => void} listener
   * @returns {() => void} stops it
   */
  subscribe(listener) {
    this.listeners.add(listener);
    if (!this.timer) this.#next(0);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size) return;
      clearTimeout(this.timer);
      this.timer = null;
    };
  }

  #next(delay) {
    this.timer = setTimeout(async () => {
      await this.refresh();
      this.#askGithub();
      if (this.listeners.size) this.#next(this.interval);
    }, delay);
  }

  /** Asks GitHub when it is time, or at once when another feature is done; publishes the answer when it is there. */
  #askGithub() {
    if (this.asking || !this.rows || this.closing.signal.aborted) return;
    const { base } = this.config;
    const done = this.rows.filter((r) => r.state === 'done' && r.ref && r.ref !== base).map((r) => r.ref);
    const key = done.join('\0');
    if (Date.now() < this.askAt && key === this.askedFor) return;
    this.askedFor = key;
    this.asking = readGithub(this.project.root, { base, done, signal: this.closing.signal }).then((answer) => {
      // without an answer the last one stays, with its time
      this.github = answer.state === 'ok' ? { ...answer, at: Date.now() } : answer.state === 'failed' ? { ...this.github, state: 'failed' } : { at: null, pulls: [], merged: [], ...answer };
      const running = this.github.pulls.some((p) => p.checks.some((c) => c.state === 'running'));
      this.askAt = Date.now() + (running ? ASK_GITHUB_RUNNING : ASK_GITHUB);
      this.asking = null;
      if (!this.closing.signal.aborted) this.#publish(this.project.readRecords());
    });
  }

  /** Reads what changed and returns the snapshot as JSON. Never rejects; two calls at once share one refresh. */
  refresh() {
    this.refreshing ??= this.#refresh().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  async #refresh() {
    let records = this.project.readRecords();
    try {
      this.config = this.project.config();
      if (records.run) this.ended = records.run;
      if (!isBusy(records)) {
        const signature = await this.project.signature(this.config.featuresDir);
        if (signature !== this.signature) {
          this.#publish(records); // the loop's state does not wait for the plan
          await this.#readFeatures(signature);
          records = this.project.readRecords();
        }
        this.ended = null;
      }
      this.readError = null;
    } catch (e) {
      this.readError = keepTime(this.readError, e.message);
    }
    return this.#publish(records);
  }

  async #readFeatures(signature) {
    const plan = await readPlan(this.bin, this.project.root);
    if (isBusy(this.project.readRecords())) return; // a run started meanwhile: the states may be of swapped tests
    this.signature = signature;
    if (plan.error) {
      this.planError = keepTime(this.planError, plan.error);
      return;
    }
    const branch = await this.project.branch();
    this.files = await this.project.featureFiles(plan.rows, this.config.featuresDir, branch);
    this.branch = branch;
    this.rows = plan.rows;
    this.planError = null;
  }

  #publish(records) {
    if (!this.config) this.config = { base: 'main', featureBranch: 'feature/', maxIterations: 10 };
    const json = JSON.stringify(buildSnapshot({
      name: basename(this.project.root),
      branch: this.branch,
      config: this.config,
      rows: this.rows,
      files: this.files,
      records: { ...records, ended: this.ended },
      github: this.github,
      error: this.readError ?? this.planError,
    }));
    if (json !== this.json) {
      this.json = json;
      for (const listener of this.listeners) listener(json);
    }
    return json;
  }

  /** Stops watching; resolves once a refresh under way has ended, so no worktree of `acproof plan` is left behind. */
  async close() {
    clearTimeout(this.timer);
    this.timer = null;
    this.listeners.clear();
    this.closing.abort();
    await this.asking;
    await this.refreshing;
  }
}

const isBusy = (records) => Boolean(records.run) || records.swapped;

/** An error that is still the same keeps the time it was first seen. */
const keepTime = (before, message) => (before?.message === message ? before : { message, at: Date.now() });
