import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

/**
 * The page and its data, on 127.0.0.1 only and read-only: nothing here can approve, sign off or start anything, since
 * whatever a page can request, the agent can too.
 */

const PUBLIC = new URL('../public/', import.meta.url);
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/theme.js': ['theme.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/archivo-latin.woff2': ['archivo-latin.woff2', 'font/woff2'],
  '/archivo-latin-ext.woff2': ['archivo-latin-ext.woff2', 'font/woff2'],
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-cache',
};
const KEEP_ALIVE = 25_000;
const PORTS_TRIED = 20;

/**
 * Starts the server on `port`, or on the next free one. 0: any free port.
 * @param {import('./watcher.js').Watcher} watcher
 * @param {number} port
 * @param {{ idle?: number, onIdle?: () => void }} [options] onIdle is called once no page was open for `idle` milliseconds
 * @returns {Promise<{ url: string, port: number, close: () => Promise<void> }>}
 */
export async function startServer(watcher, port, { idle, onIdle } = {}) {
  const streams = new Set();
  let timer = null;
  const rest = () => {
    clearTimeout(timer);
    if (onIdle && streams.size === 0) timer = setTimeout(onIdle, idle);
  };
  const server = createServer((req, res) => {
    answer(req, res, watcher, streams, rest).catch(() => res.destroy());
  });
  const last = port === 0 ? 0 : Math.min(port + PORTS_TRIED, 65_535);
  for (let p = port; ; p += 1) {
    try {
      await listen(server, p);
      break;
    } catch (e) {
      if (e.code !== 'EADDRINUSE') throw e;
      if (p >= last) throw new Error(`the ports ${port} to ${last} are all taken: pass another one with --port.`);
    }
  }
  rest();
  const actual = server.address().port;
  return {
    port: actual,
    url: `http://127.0.0.1:${actual}/`,
    async close() {
      onIdle = undefined;
      clearTimeout(timer);
      for (const res of streams) res.end();
      server.closeAllConnections();
      await new Promise((done) => { server.close(done); });
      await watcher.close();
    },
  };
}

function listen(server, port) {
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', fail);
      done();
    });
  });
}

async function answer(req, res, watcher, streams, rest) {
  const send = (status, body, headers = {}) => {
    res.writeHead(status, { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8', ...headers });
    res.end(body);
  };
  // a web page whose domain was pointed at 127.0.0.1 (DNS rebinding) sends its own name as Host
  const { port } = req.socket.address();
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return send(403, 'Forbidden\n');
  if (req.method !== 'GET') return send(405, 'Read-only: GET only\n', { Allow: 'GET' });

  const path = req.url.split('?')[0];
  if (path === '/api/snapshot') return send(200, await watcher.refresh(), { 'Content-Type': 'application/json; charset=utf-8' });
  if (path === '/api/events') return stream(res, watcher, streams, rest);
  if (!Object.hasOwn(FILES, path)) return send(404, 'Not found\n');
  const [file, type] = FILES[path];
  return send(200, readFileSync(new URL(file, PUBLIC)), { 'Content-Type': type });
}

/** Server-sent events: the last snapshot at once, then each new one. */
function stream(res, watcher, streams, rest) {
  res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8' });
  const push = (json) => res.write(`data: ${json}\n\n`);
  res.write('retry: 2000\n\n');
  if (watcher.json) push(watcher.json);
  const unsubscribe = watcher.subscribe(push);
  const beat = setInterval(() => res.write(': still here\n\n'), KEEP_ALIVE);
  streams.add(res);
  rest();
  res.on('close', () => {
    clearInterval(beat);
    unsubscribe();
    streams.delete(res);
    rest();
  });
}
