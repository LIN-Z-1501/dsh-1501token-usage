import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

// The collector resolves the home directory at module load time.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-test-'));
for (const key of ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'APPDATA', 'LOCALAPPDATA']) {
  process.env[key] = root;
}
process.env.DSH_HOME = path.join(root, '.dsh');
assert.equal(os.homedir(), root);
const { createRuntime } = await import('../lib/index.js');
const { canonicalModelId } = await import('../lib/collector.js');
const timestamp = '2026-01-10T12:00:00Z';
const files = {
  codex: '.codex/sessions/rollout-example.jsonl',
  claude: '.claude/projects/sample/session.jsonl',
  dsh: '.dsh/sessions/sample/session.v4.jsonl.zstd',
  agy: '.gemini/antigravity/brain/sample/.system_generated/logs/transcript_full.jsonl',
  grok: '.grok/agent-host-daemon/sessions/sample/session.sqlite',
};

const runtimes = [];
function runtime(dbPath = ':memory:') {
  const rt = createRuntime({ dbPath });
  runtimes.push(rt);
  return rt.service;
}

afterEach(() => {
  for (const rt of runtimes.splice(0)) rt.dispose();
  for (const filename of Object.values(files)) fs.rmSync(path.join(root, filename), { force: true });
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

function append(app, record) {
  const file = path.join(root, files[app]);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, Buffer.isBuffer(record) ? record : JSON.stringify(record) + '\n');
  return file;
}

function sync(service) {
  const result = service.syncNow();
  assert.deepEqual(result.errors, []);
  return result;
}

const context = { timestamp, type: 'turn_context', payload: { model: 'gpt-5.4' } };
function codex(total) {
  const info = { last_token_usage: { input_tokens: 10000, cached_input_tokens: 3000, output_tokens: 1000 } };
  if (total !== undefined) info.total_token_usage = { total_tokens: total };
  return { timestamp, type: 'event_msg', payload: { type: 'token_count', info } };
}

function claude(output, model = 'claude-sonnet-4-6') {
  const usage = { input_tokens: 0, cache_read_input_tokens: 1000, cache_creation_input_tokens: 1000, output_tokens: output };
  return { timestamp, message: { id: 'msg1', model, usage } };
}

test('Codex skips repeated snapshots while retaining the original event ordinals', () => {
  const service = runtime();
  append('codex', context);
  append('codex', codex(11000));
  sync(service);
  const repeated = codex(11000);
  repeated.timestamp = '2026-01-10T12:00:02Z';
  repeated.payload.rate_limits = {};
  append('codex', repeated);
  assert.equal(sync(service).changed, false);
  append('codex', codex(22000));
  assert.equal(sync(service).total_inserted, 1);
  const { items } = service.queryLogs({ rangeKey: 'all' });
  assert.deepEqual(items.map(r => r.request_id.split(':').at(-1)), ['3', '1']);
  assert.equal(service.queryOverview('all').summary.total_tokens, 22000);
});

test('Codex counts equal per-request usage across resets and missing cumulative counters', () => {
  const service = runtime();
  for (const total of [11000, 22000, 11000, undefined, undefined]) append('codex', codex(total));
  assert.equal(sync(service).total_inserted, 5);
  append('codex', { type: 'other' });
  const result = sync(service);
  assert.equal(result.total_inserted, 0);
  assert.equal(result.total_updated, 0);
  assert.equal(result.changed, false);
});

test('Claude streaming updates cost, timing of sync does not affect final totals', () => {
  const service = runtime();
  const file = append('claude', claude(10));
  sync(service);
  const previous = service.queryOverview('all').summary;
  const version = service.version;
  append('claude', claude(1000));
  const result = sync(service);
  assert.equal(result.total_inserted, 0);
  assert.equal(result.total_updated, 1);
  assert.equal(service.version, version + 1);
  const summary = service.queryOverview('all').summary;
  assert.equal(summary.request_count, 1);
  assert.equal(summary.output_tokens, 1000);
  assert.ok(summary.total_cost_usd > previous.total_cost_usd);
  const fresh = runtime();
  sync(fresh);
  assert.deepEqual(fresh.queryOverview('all').summary, summary);
  fs.writeFileSync(file, JSON.stringify(claude(10)));
  assert.equal(sync(service).changed, false);
  assert.deepEqual(service.queryOverview('all').summary, summary);
});

test('overview, log and fingerprint cache hits include cache creation', () => {
  const service = runtime();
  append('claude', claude(10));
  sync(service);
  assert.equal(service.queryLogs({ rangeKey: 'all' }).items[0].cache_hit_pct, 50);
  assert.equal(service.queryFingerprints({ rangeKey: 'all' }).summary.avg_hit_pct, 50);
  assert.equal(service.queryOverview('all').summary.cache_hit_ratio, 0.5);
});

test('ambiguous model prefixes are not prices and an explicit zero rate is valid', () => {
  const service = runtime();
  const { store } = service;
  const prices = store.loadPricingMap();
  for (const id of ['gpt-4', 'deepseek-v4', 'gpt-5.7', 'unknown']) assert.equal(store.resolvePricing(id, prices), null);
  assert.equal(store.resolvePricing('openai/gpt-5.4-high', prices).model_id, 'gpt-5.4');
  assert.equal(store.resolvePricing('claude-sonnet-4-5', prices).model_id, 'claude-sonnet-4-5-20250929');
  service.upsertPricing({ model_id: 'free-model', input_cost_per_million: 0 });
  append('claude', claude(12, 'free-model'));
  append('codex', codex(11000));
  sync(service);
  const { summary, recent_logs } = service.queryOverview('all');
  assert.equal(summary.unpriced_requests, 1);
  assert.equal(summary.total_cost_usd, 0);
  assert.equal(recent_logs.find(r => r.app_type === 'claude').is_priced, true);
  assert.equal(recent_logs.find(r => r.app_type === 'codex').model, 'unknown');
  assert.deepEqual(service.exportCsv('all', 'codex').toString().split('\n')[1].split(',').slice(10, 12), ['', '']);
});

test('Claude versions cannot span a release date', () => {
  assert.equal(canonicalModelId('claude-sonnet-4-5-20250929'), 'claude-sonnet-4-5');
  assert.equal(canonicalModelId('claude-opus-4-5-20251101'), 'claude-opus-4-5');
  assert.equal(canonicalModelId('claude-opus-4-20250514'), 'claude-opus-4');
  assert.equal(canonicalModelId('vendor/claude-opus-4.7'), 'claude-opus-4-7');
});

test('log ordering and streamed CSV use the same display speed and filters', async () => {
  const service = runtime();
  const insert = service.store.db.prepare(`INSERT INTO request_logs
    (request_id, app_type, model, backend_fingerprint, session_id, created_at, local_date, duration_ms, ttft_ms, output_tokens)
    VALUES (?, 'dsh', ?, ?, ?, unixepoch(), date('now','localtime'), ?, ?, 100)`);
  insert.run('A', 'model', 'fp', 'match1', 10000, 9000);
  insert.run('B', 'model', 'fp', 'match2', 2000, 0);
  insert.run('C', 'model', 'fp', 'other', 3000, 0);
  insert.run('D', 'model', 'different', 'match3', 2000, 0);
  insert.run('E', 'other', 'fp', 'match4', 2000, 0);
  const filters = '?range=all&app=dsh&model=model&fingerprint=fp&q=match&sort=speed_desc';
  const get = suffix => {
    const route = runtimes[0].routes.find(r => r.path.endsWith(suffix));
    return route.fetch(new Request('http://localhost' + route.path + filters));
  };
  const logs = await (await get('/logs')).json();
  assert.deepEqual(logs.items.map(r => r.tps), [100, 50]);
  const csv = await (await get('/export/csv')).text();
  assert.deepEqual(csv.trim().split('\r\n').slice(1).map(row => row.split(',').at(-1)), ['match1', 'match2']);
});

test('CSV streams all 25,001 requests plus header', async () => {
  const service = runtime();
  service.store.db.exec(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<25001)
    INSERT INTO request_logs(request_id,app_type,model,created_at,local_date)
    SELECT x,'dsh','test',unixepoch(),date('now','localtime') FROM n`);
  const route = runtimes[0].routes.find(r => r.path.endsWith('/export/csv'));
  const response = await route.fetch(new Request('http://localhost' + route.path + '?range=all'));
  assert.equal((await response.text()).trim().split('\r\n').length, 25002);
});

test('Grok discovery exposes only aggregate file metadata', () => {
  const service = runtime();
  const file = append('grok', Buffer.alloc(0));
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE ItemTable(key TEXT,value TEXT); INSERT INTO ItemTable VALUES('agentHost:listingProjection','{\"title\":\"private\"}')");
  db.close();
  const extra = service.queryTools().tools.find(t => t.id === 'grok').extra;
  assert.deepEqual(extra, { installed: true, session_count: 1, latest_ts: Math.floor(fs.statSync(file).mtimeMs / 1000) });
});

test('Antigravity separates application errors from HTTP status and ignores no-op updates', () => {
  const service = runtime();
  const entry = { created_at: timestamp, input_tokens: 100, output_tokens: 100, error_code: 500 };
  append('agy', entry);
  append('agy', { ...entry, http_status: 429 });
  sync(service);
  const { items } = service.queryLogs({ rangeKey: 'all' });
  assert.deepEqual(items.map(r => [r.has_error, r.status_code]), [[true, 429], [true, null]]);
  append('agy', { type: 'other' });
  assert.equal(sync(service).changed, false);
});

test('DSH imports complete records before an unfinished Zstd frame, then catches up', () => {
  const service = runtime();
  const frame = id => zstdCompressSync(JSON.stringify({
    type: 'assistant/message', time: Date.parse(timestamp),
    data: { message: { id }, usage: { inputTokens: 100, outputTokens: 30 } },
  }) + '\n');
  const last = frame('second');
  const split = Math.floor(last.length / 2);
  append('dsh', Buffer.concat([frame('first'), last.subarray(0, split)]));
  assert.equal(sync(service).total_inserted, 1);
  append('dsh', last.subarray(split));
  assert.equal(sync(service).total_inserted, 1);
  assert.equal(service.queryOverview('all').summary.unpriced_requests, 2);
});

test('upgrade reconciles legacy duplicate IDs once and retains unrelated history and prices', () => {
  const dbPath = path.join(root, 'migration.db');
  const original = runtime(dbPath);
  append('codex', context);
  append('codex', codex(11000));
  append('codex', codex(11000));
  append('codex', codex(22000));
  append('claude', claude(1000));
  sync(original);
  const previousCost = original.queryOverview('all', 'codex').summary.total_cost_usd;
  original.upsertPricing({ model_id: 'gpt-5.4', input_cost_per_million: 999 });
  // Simulate v1.0.0, including a fully up-to-date file cursor and a partial Claude row.
  original.store.db.exec(`
    ALTER TABLE request_logs DROP COLUMN has_error;
    ALTER TABLE request_logs DROP COLUMN is_priced;
    DELETE FROM app_meta WHERE key = 'usage_reconciliation_v1';
    INSERT INTO request_logs (request_id, app_type, model, data_source, created_at, local_date,
      fresh_input_tokens, output_tokens, cache_read_tokens, total_tokens)
    SELECT 'codex_session:thread-v1:rollout-example:2', app_type, model, data_source, created_at, local_date,
      fresh_input_tokens, output_tokens, cache_read_tokens, total_tokens
    FROM request_logs WHERE request_id = 'codex_session:thread-v1:rollout-example:1';
    INSERT INTO request_logs (request_id, app_type, model, created_at, local_date, total_tokens)
    VALUES ('missing-source', 'dsh', 'old', 1, '1970-01-01', 123);
    UPDATE request_logs SET output_tokens = 10, total_tokens = 2010 WHERE app_type = 'claude';
  `);
  runtimes.pop().dispose();
  const upgraded = runtime(dbPath);
  const result = sync(upgraded);
  assert.equal(result.total_removed, 1);
  assert.equal(result.total_inserted, 0);
  assert.equal(upgraded.queryOverview('all', 'codex').summary.total_cost_usd, previousCost);
  assert.equal(upgraded.queryOverview('all', 'codex').summary.total_tokens, 22000);
  assert.equal(upgraded.queryOverview('all', 'claude').summary.output_tokens, 1000);
  assert.equal(upgraded.queryOverview('all', 'dsh').summary.total_tokens, 123);
  runtimes.pop().dispose();
  const repeat = sync(runtime(dbPath));
  assert.equal(repeat.changed, false);
  assert.equal(repeat.direct_adapters.codex.files_scanned, 0);
  assert.equal(repeat.direct_adapters.claude.files_scanned, 0);
});
