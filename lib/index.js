/**
 * Host entry for `dsh-1501token-usage` (DeepSeek Harness official bundle plugin).
 *
 * - Mounts `/api/dsh-1501token-usage/*` routes via `ctx.connection.fetch` (with `ctx.webServer` fallback)
 * - Stores local SQLite WAL telemetry database under `$DSH_HOME/storages/dsh-1501token-usage/usage.db`
 * - Runs a lightweight 2.5s stat watcher with cursor-based live event polling (never holds open /api streams)
 * - Optionally registers read-only DSH Agent tools (`token_usage_overview`, `token_usage_fingerprints`)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TelemetryCollector, UsageStore, getDshHome } from './collector.js';
import { TelemetryService } from './service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const name = 'dsh-1501token-usage';
export const inject = ['connection'];

const API_BASE = '/api/dsh-1501token-usage';
const WEB_HTML_PATH = path.resolve(__dirname, '..', 'web', 'index.html');
const ICON_SVG_PATH = path.resolve(__dirname, '..', 'icon.svg');

const NO_STORE_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
};

function jsonResponse(data, status = 200) {
  return Response.json(data, { status, headers: NO_STORE_HEADERS });
}

function getQuery(request) {
  const url = new URL(request.url, 'http://127.0.0.1');
  return (key, fallback = '') => {
    const val = url.searchParams.get(key);
    return val === null || val === '' ? fallback : val;
  };
}

function logFilters(q, defaultRange) {
  return {
    rangeKey: q('range', defaultRange),
    appFilter: q('app', 'all'),
    modelFilter: q('model', ''),
    fingerprintFilter: q('fingerprint', ''),
    search: q('q', ''),
    sort: q('sort', 'time_desc'),
  };
}

async function readJsonBody(request) {
  const text = await request.text();
  if (!text || !text.trim()) return {};
  return JSON.parse(text);
}

function readUiHtml() {
  return fs.readFileSync(WEB_HTML_PATH, 'utf8');
}

function readIconSvg() {
  return fs.readFileSync(ICON_SVG_PATH, 'utf8');
}

export function createRuntime({ config = {}, logger = null, dbPath = null } = {}) {
  const resolvedDbPath = dbPath || path.join(getDshHome(), 'storages', 'dsh-1501token-usage', 'usage.db');
  const store = new UsageStore(resolvedDbPath);
  const collector = new TelemetryCollector(store);
  const service = new TelemetryService(store, collector, logger);

  const routes = [
    {
      path: `${API_BASE}/ui`,
      methods: ['GET'],
      async fetch() {
        return new Response(readUiHtml(), {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-cache',
            'referrer-policy': 'no-referrer',
          },
        });
      },
    },
    {
      path: `${API_BASE}/icon.svg`,
      methods: ['GET'],
      async fetch() {
        return new Response(readIconSvg(), {
          status: 200,
          headers: {
            'content-type': 'image/svg+xml; charset=utf-8',
            'cache-control': 'public, max-age=3600',
          },
        });
      },
    },
    {
      path: `${API_BASE}/health`,
      methods: ['GET'],
      async fetch() {
        return jsonResponse({
          ok: true,
          app: '1501 TOKEN USAGE',
          plugin: 'dsh-1501token-usage',
          version: '1.0.0',
          data_version: service.version,
        });
      },
    },
    {
      path: `${API_BASE}/events`,
      methods: ['GET'],
      async fetch(request) {
        const q = getQuery(request);
        const after = q('after', '');
        const epoch = q('epoch', '');
        return jsonResponse(service.pollEvents({
          after: after === '' ? null : after,
          epoch: epoch === '' ? null : epoch,
        }));
      },
    },
    {
      path: `${API_BASE}/overview`,
      methods: ['GET'],
      async fetch(request) {
        const q = getQuery(request);
        return jsonResponse(service.queryOverview(q('range', 'today'), q('app', 'all')));
      },
    },
    {
      path: `${API_BASE}/logs`,
      methods: ['GET'],
      async fetch(request) {
        const q = getQuery(request);
        return jsonResponse(service.queryLogs({
          ...logFilters(q, 'today'),
          page: Number(q('page', '1')) || 1,
          pageSize: Number(q('page_size', '40')) || 40,
        }));
      },
    },
    {
      path: `${API_BASE}/fingerprints`,
      methods: ['GET'],
      async fetch(request) {
        const q = getQuery(request);
        const ov = q('only_variants', '0');
        return jsonResponse(service.queryFingerprints({
          rangeKey: q('range', '30d'),
          appFilter: q('app', 'all'),
          onlyVariants: ov === '1' || ov === 'true' || ov === 'yes',
          search: q('q', ''),
        }));
      },
    },
    {
      path: `${API_BASE}/tools`,
      methods: ['GET'],
      async fetch() {
        return jsonResponse(service.queryTools());
      },
    },
    {
      path: `${API_BASE}/pricing`,
      methods: ['GET', 'POST'],
      async fetch(request) {
        if (request.method === 'POST') {
          const body = await readJsonBody(request);
          return jsonResponse(service.upsertPricing(body));
        }
        const q = getQuery(request);
        return jsonResponse(service.queryPricing(q('q', '')));
      },
    },
    {
      path: `${API_BASE}/sync`,
      methods: ['POST'],
      async fetch() {
        const result = service.syncNow(true);
        return jsonResponse({ ok: true, result });
      },
    },
    {
      path: `${API_BASE}/export/csv`,
      methods: ['GET'],
      async fetch(request) {
        const q = getQuery(request);
        const filters = logFilters(q, '30d');
        const { rangeKey: range, appFilter: app } = filters;
        const body = ReadableStream.from(service.csvChunks(filters));
        const safeRange = range.replace(/[^a-z0-9_-]/gi, '');
        const safeApp = app.replace(/[^a-z0-9_-]/gi, '');
        return new Response(body, {
          status: 200,
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="1501-token-usage-${safeRange}-${safeApp}.csv"`,
            'cache-control': 'no-store',
          },
        });
      },
    },
  ];

  const pollMs = Math.max(1000, Number(config.pollMs || 2500));
  const fullSweepMs = Math.max(10_000, Number(config.fullSweepMs || 60_000));

  function start() {
    if (config.autoSyncOnStart !== false) {
      setTimeout(() => {
        try {
          const res = service.syncNow(true);
          logger?.info?.(
            'dsh-1501token-usage: initial sync complete (%dms, inserted=%d)',
            res.elapsed_ms || 0,
            res.total_inserted || 0,
          );
        } catch (err) {
          logger?.warn?.('dsh-1501token-usage: initial sync warning: %s', err?.message || String(err));
        }
      }, 300).unref?.();
    }
    service.startBackgroundSync({ pollMs, fullSweepMs });
  }

  function dispose() {
    service.stop();
    store.close();
  }

  return { store, collector, service, routes, start, dispose };
}

function registerAgentTools(ctx, service) {
  const toolsSvc = ctx?.tools;
  if (!toolsSvc || typeof toolsSvc.register !== 'function') return;

  const toolDefs = [
    {
      name: 'token_usage_overview',
      description: 'Read local multi-tool AI token usage, estimated spend (USD), cache hit rate, cache savings, and top models across DeepSeek Harness, Antigravity, Codex, and Claude Code.',
      parameters: {
        type: 'object',
        properties: {
          range: {
            type: 'string',
            enum: ['today', 'yesterday', '7d', '15d', '30d', 'all'],
            description: 'Time window (default: today).',
          },
          app: {
            type: 'string',
            description: 'Optional tool filter: all, dsh, agy, codex, claude, grok (default: all).',
          },
        },
      },
      async execute(args = {}) {
        const range = typeof args.range === 'string' ? args.range : 'today';
        const app = typeof args.app === 'string' ? args.app : 'all';
        const ov = service.queryOverview(range, app);
        const s = ov.summary;
        const lines = [
          `1501 Token Usage (${range} · ${app}):`,
          `- Total Cost: $${Number(s.total_cost_usd).toFixed(4)} (Cache Savings: $${Number(s.cache_savings_usd).toFixed(4)})`,
          `- Requests: ${s.request_count} | Total Tokens: ${s.total_tokens.toLocaleString('en-US')} (Fresh: ${s.fresh_input_tokens.toLocaleString('en-US')}, Cache Read: ${s.cache_read_tokens.toLocaleString('en-US')}, Output: ${s.output_tokens.toLocaleString('en-US')})`,
          `- Cache Hit Rate: ${(s.cache_hit_ratio * 100).toFixed(1)}% | Avg Decode Speed: ${s.avg_tps ? `${s.avg_tps} tok/s` : 'N/A'}`,
        ];
        if (s.unpriced_requests) lines.push(`- Excluded from cost: ${s.unpriced_requests} unpriced requests`);
        if (ov.by_model.length > 0) {
          lines.push('- Top Models:');
          for (const m of ov.by_model.slice(0, 6)) {
            lines.push(`  * ${m.model}: $${m.cost_usd.toFixed(4)} (${m.requests} reqs, ${m.share_pct}%)`);
          }
        }
        return { text: lines.join('\n'), data: ov };
      },
    },
    {
      name: 'token_usage_fingerprints',
      description: 'Inspect backend model fingerprints, A/B canary variants, decode speed (tok/s), TTFT, and cache hit rate captured from local AI tool logs.',
      parameters: {
        type: 'object',
        properties: {
          range: {
            type: 'string',
            enum: ['today', 'yesterday', '7d', '15d', '30d', 'all'],
            description: 'Time window (default: 7d).',
          },
          only_variants: {
            type: 'boolean',
            description: 'Only list canary / A-B variant fingerprints.',
          },
        },
      },
      async execute(args = {}) {
        const res = service.queryFingerprints({
          rangeKey: typeof args.range === 'string' ? args.range : '7d',
          onlyVariants: Boolean(args.only_variants),
        });
        const s = res.summary;
        const lines = [
          `Model Fingerprints (${res.range}): ${s.unique_fingerprints} unique, ${s.variant_rows} variants (${s.variant_calls} calls), avg speed ${s.avg_tps ? `${s.avg_tps} tok/s` : 'N/A'}, avg hit ${s.avg_hit_pct}%`,
        ];
        for (const it of res.items.slice(0, 12)) {
          lines.push(
            `- [${it.app_name}] ${it.fingerprint}${it.is_variant ? ' [VARIANT]' : ''}: ${it.calls} calls, ${it.tps ? `${it.tps} tok/s` : 'N/A'}, hit ${it.hit_pct}%, $${it.cost_usd.toFixed(4)}`,
          );
        }
        return { text: lines.join('\n'), data: res };
      },
    },
  ];

  for (const def of toolDefs) {
    try {
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => toolsSvc.register(def), `dsh-1501token-usage: tool ${def.name}`);
      } else {
        toolsSvc.register(def);
      }
    } catch (err) {
      ctx?.logger?.warn?.('dsh-1501token-usage: register tool %s skipped: %s', def.name, err?.message || String(err));
    }
  }
}

export function apply(ctx, rawConfig = {}) {
  const rt = createRuntime({ config: rawConfig, logger: ctx?.logger });

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => rt.dispose(), 'dsh-1501token-usage: lifecycle');
  }

  // Register HTTP routes on DSH connection.fetch (supports Desktop, Web & Remote Gateway)
  if (ctx?.connection?.fetch && typeof ctx.connection.fetch.register === 'function') {
    for (const route of rt.routes) {
      ctx.effect(() => ctx.connection.fetch.register({
        path: route.path,
        methods: route.methods,
        requestBody: 'buffered',
        async fetch(request) {
          try {
            return await route.fetch(request);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            ctx?.logger?.warn?.('dsh-1501token-usage: route %s error: %s', route.path, msg);
            return jsonResponse({ error: msg }, 500);
          }
        },
      }), `dsh-1501token-usage: route ${route.path}`);
    }
  }

  // Register optional read-only AI tools when `tools` service is active
  try {
    if (typeof ctx?.inject === 'function') {
      ctx.inject(['tools'], (tctx) => registerAgentTools(tctx, rt.service));
    }
  } catch {}

  rt.start();
  ctx?.logger?.info?.('dsh-1501token-usage: mounted at %s/ui', API_BASE);
}
