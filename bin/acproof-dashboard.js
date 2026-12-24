#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { INSTALL_HELP, findAcproof } from '../src/acproof.js';
import { isAlive, openProject } from '../src/project.js';
import { startServer } from '../src/server.js';
import { Watcher } from '../src/watcher.js';

const USAGE = `Usage: acproof-dashboard [--port <n>] [--no-open] [--detach]

Shows the acproof project you are in on a local, read-only web page: whether the loop
runs, the feature and step it is on, the phases, and what waits on you.

  --port <n>   the port on 127.0.0.1 (default 4717, or the next free one)
  --no-open    do not open the browser
  --detach     run in the background, or open the one that already does; it ends when
               no page was open for 10 minutes
  --version    print the version
  --help       print this`;

const IDLE = 10 * 60_000;

const fail = (message, code = 1) => {
  console.error(message);
  process.exit(code);
};

let values;
try {
  ({ values } = parseArgs({
    options: {
      port: { type: 'string', default: '4717' },
      'no-open': { type: 'boolean', default: false },
      detach: { type: 'boolean', default: false },
      background: { type: 'boolean', default: false }, // how --detach starts itself
      version: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  }));
} catch (e) {
  fail(`${e.message}\n\n${USAGE}`, 64);
}
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
if (values.version) {
  console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  process.exit(0);
}
const port = Number(values.port);
if (!/^\d+$/.test(values.port) || port > 65_535) fail(`--port ${values.port} is not a port.\n\n${USAGE}`, 64);

try {
  const project = await openProject(process.cwd());
  const bin = findAcproof(project.root);
  if (!bin) fail(INSTALL_HELP);
  const record = project.records['acproof-dashboard'];
  if (values.detach) {
    const url = await running(record) ?? await startInBackground();
    console.log(`The acproof dashboard is at ${url}\nIt ends by itself when its page was closed for 10 minutes.`);
    if (!values['no-open']) openBrowser(url);
    process.exit(0);
  }
  let stop = () => {};
  const server = await startServer(new Watcher(project, bin), port, values.background ? { idle: IDLE, onIdle: () => stop() } : {});
  if (values.background) writeFileSync(record, `${JSON.stringify({ pid: process.pid, url: server.url })}\n`);
  console.log(`acproof dashboard for ${project.root}\n${server.url}  (Ctrl-C stops it)`);
  if (!values['no-open']) openBrowser(server.url);

  let closing = false;
  stop = async () => {
    if (closing) return;
    closing = true;
    if (values.background) rmSync(record, { force: true });
    await server.close(); // waits for an acproof plan under way: it removes its worktrees itself
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop);
} catch (e) {
  fail(e.message);
}

/** The address of this project's dashboard when it already runs in the background, else null. */
async function running(record) {
  try {
    const { pid, url } = JSON.parse(readFileSync(record, 'utf8'));
    if (!isAlive(pid)) return null;
    const r = await fetch(new URL('/api/snapshot', url), { signal: AbortSignal.timeout(5000) });
    return r.ok && 'loop' in await r.json() ? url : null;
  } catch {
    return null;
  }
}

/** Starts this command again as a process of its own, and resolves with its address. */
function startInBackground() {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--background', '--no-open', '--port', values.port], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => {
      out += d;
      const url = /http:\S+/.exec(out)?.[0];
      if (url) done(url);
    });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', failed);
    child.on('close', (code) => failed(new Error(err.trim() || `the dashboard ended with exit code ${code}`)));
  });
}

function openBrowser(url) {
  const [command, ...args] = { darwin: ['open'], win32: ['cmd', '/c', 'start', ''] }[process.platform] ?? ['xdg-open'];
  const child = spawn(command, [...args, url], { stdio: 'ignore', detached: true });
  child.on('error', () => {}); // the address is printed anyway
  child.unref();
}
