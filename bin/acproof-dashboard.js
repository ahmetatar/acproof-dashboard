#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { INSTALL_HELP, findAcproof } from '../src/acproof.js';
import { openProject } from '../src/project.js';
import { startServer } from '../src/server.js';
import { Watcher } from '../src/watcher.js';

const USAGE = `Usage: acproof-dashboard [--port <n>] [--no-open]

Shows the acproof project you are in on a local, read-only web page: whether the loop
runs, the feature and step it is on, the phases, and what waits on you.

  --port <n>   the port on 127.0.0.1 (default 4717, or the next free one)
  --no-open    do not open the browser
  --version    print the version
  --help       print this`;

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
  const server = await startServer(new Watcher(project, bin), port);
  console.log(`acproof dashboard for ${project.root}\n${server.url}  (Ctrl-C stops it)`);
  if (!values['no-open']) openBrowser(server.url);

  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    await server.close(); // waits for an acproof plan under way: it removes its worktrees itself
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop);
} catch (e) {
  fail(e.message);
}

function openBrowser(url) {
  const [command, ...args] = { darwin: ['open'], win32: ['cmd', '/c', 'start', ''] }[process.platform] ?? ['xdg-open'];
  const child = spawn(command, [...args, url], { stdio: 'ignore', detached: true });
  child.on('error', () => {}); // the address is printed anyway
  child.unref();
}
