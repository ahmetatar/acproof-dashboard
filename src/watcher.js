import { basename } from 'node:path';
import { readPlan } from './acproof.js';
import { buildSnapshot } from './snapshot.js';

/**
 * Keeps the snapshot current. A refresh is cheap (two git reads and some stats); `acproof plan` runs only when what it
 * depends on changed, one at a time, and never while an acproof run may have swapped the test roots.
 */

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
    this.json = null;
    this.listeners = new Set();
    this.refreshing = null;
    this.timer = null;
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
      if (this.listeners.size) this.#next(this.interval);
    }, delay);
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
      if (!isBusy(records)) {
        const signature = await this.project.signature(this.config.featuresDir);
        if (signature !== this.signature) {
          this.#publish(records); // the loop's state does not wait for the plan
          await this.#readFeatures(signature);
          records = this.project.readRecords();
        }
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
      records,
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
    await this.refreshing;
  }
}

const isBusy = (records) => Boolean(records.run) || records.swapped;

/** An error that is still the same keeps the time it was first seen. */
const keepTime = (before, message) => (before?.message === message ? before : { message, at: Date.now() });
