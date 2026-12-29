/**
 * Standalone local preview server for `dsh-1501token-usage`.
 * Runs the exact same Host routes (`lib/index.js`) over Node's `node:http`
 * so you can inspect Dark/Light & ZH/EN UI directly in any browser without launching DSH.
 *
 * Usage:
 *   node scripts/dev-server.mjs [--port 1515]
 */

import http from 'node:http';
import { pipeline } from 'node:stream/promises';
import { createRuntime } from '../lib/index.js';

const args = process.argv.slice(2);
let port = 1515;
const pIdx = args.indexOf('--port');
if (pIdx >= 0 && args[pIdx + 1]) port = Number(args[pIdx + 1]) || 1515;

const rt = createRuntime({
  config: { autoSyncOnStart: false, pollMs: 2500, fullSweepMs: 60_000 },
  logger: {
    info: (...a) => console.log('[info]', ...a),
    warn: (...a) => console.warn('[warn]', ...a),
  },
});

console.log('[dsh-1501token-usage] Running initial local log sync...');
const syncRes = rt.service.syncNow(false);
console.log(
  `[dsh-1501token-usage] Sync done in ${syncRes.elapsed_ms}ms | inserted=${syncRes.total_inserted} | adapters=${JSON.stringify(syncRes.direct_adapters)}`,
);
rt.start();

const routeMap = new Map(rt.routes.map((r) => [r.path, r]));

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    if (urlObj.pathname === '/' || urlObj.pathname === '') {
      res.writeHead(302, { location: '/api/dsh-1501token-usage/ui' });
      res.end();
      return;
    }
    const route = routeMap.get(urlObj.pathname);
    if (!route || !route.methods.includes(req.method || 'GET')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }

    const chunks = [];
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      for await (const c of req) chunks.push(c);
    }
    const bodyBuf = chunks.length ? Buffer.concat(chunks) : undefined;
    const fetchReq = new Request(urlObj.toString(), {
      method: req.method,
      headers: req.headers,
      body: bodyBuf,
    });
    const fetchRes = await route.fetch(fetchReq);
    const outHeaders = {};
    fetchRes.headers.forEach((v, k) => { outHeaders[k] = v; });
    res.writeHead(fetchRes.status, outHeaders);
    if (fetchRes.body) await pipeline(fetchRes.body, res);
    else res.end();
  } catch (err) {
    if (res.headersSent) return res.destroy();
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: err?.message || String(err) }));
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[dsh-1501token-usage] Preview server ready at http://127.0.0.1:${port}/api/dsh-1501token-usage/ui`);
});

process.on('SIGINT', () => {
  rt.dispose();
  server.close(() => process.exit(0));
});
