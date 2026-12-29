/**
 * dsh-1501token-usage — Telemetry Query, Aggregation, Pricing, CSV Export & Live Watcher Service
 * Zero external dependencies (Node 24+ ESM).
 */

import {
  TOOL_MAP,
  canonicalModelId,
  computeCallSpeed,
  isVariantFingerprint,
} from './collector.js';

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatLocalDate(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatLocalTimestamp(epochSec) {
  const d = new Date(epochSec * 1000);
  return `${formatLocalDate(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function rangeBounds(rangeKey) {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const todayTs = Math.floor(todayStart.getTime() / 1000);
  const todayStr = formatLocalDate(todayStart);

  const shiftDays = (base, delta) => {
    const d = new Date(base.getTime());
    d.setDate(d.getDate() + delta);
    return d;
  };

  if (rangeKey === 'today') {
    const prev = shiftDays(todayStart, -1);
    return {
      startTs: todayTs, endTs: null,
      startDate: todayStr, endDate: null,
      prevStartTs: Math.floor(prev.getTime() / 1000), prevEndTs: todayTs,
    };
  }
  if (rangeKey === 'yesterday') {
    const s = shiftDays(todayStart, -1);
    const ps = shiftDays(todayStart, -2);
    return {
      startTs: Math.floor(s.getTime() / 1000), endTs: todayTs,
      startDate: formatLocalDate(s), endDate: todayStr,
      prevStartTs: Math.floor(ps.getTime() / 1000), prevEndTs: Math.floor(s.getTime() / 1000),
    };
  }
  if (rangeKey === '7d') {
    const s = shiftDays(todayStart, -6);
    const ps = shiftDays(s, -7);
    return {
      startTs: Math.floor(s.getTime() / 1000), endTs: null,
      startDate: formatLocalDate(s), endDate: null,
      prevStartTs: Math.floor(ps.getTime() / 1000), prevEndTs: Math.floor(s.getTime() / 1000),
    };
  }
  if (rangeKey === '15d') {
    const s = shiftDays(todayStart, -15);
    const ps = shiftDays(s, -15);
    return {
      startTs: Math.floor(s.getTime() / 1000), endTs: todayTs,
      startDate: formatLocalDate(s), endDate: todayStr,
      prevStartTs: Math.floor(ps.getTime() / 1000), prevEndTs: Math.floor(s.getTime() / 1000),
    };
  }
  if (rangeKey === '30d') {
    const s = shiftDays(todayStart, -29);
    const ps = shiftDays(s, -30);
    return {
      startTs: Math.floor(s.getTime() / 1000), endTs: null,
      startDate: formatLocalDate(s), endDate: null,
      prevStartTs: Math.floor(ps.getTime() / 1000), prevEndTs: Math.floor(s.getTime() / 1000),
    };
  }
  return {
    startTs: null, endTs: null,
    startDate: null, endDate: null,
    prevStartTs: null, prevEndTs: null,
  };
}

function round(val, digits) {
  const f = 10 ** digits;
  return Math.round((Number(val || 0) + Number.EPSILON) * f) / f;
}

function csvCell(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export class TelemetryService {
  constructor(store, collector, logger = null) {
    this.store = store;
    store.db.function('display_tps', { deterministic: true }, (out, duration, ttft) =>
      computeCallSpeed(out, duration, ttft)[0]);
    this.collector = collector;
    this.logger = logger;
    this._syncing = false;
    this._timer = null;
    this._lastFp = '';
    this._lastFullMs = 0;
    this._lastDbSig = '0:0';
    this._eventEpoch = Math.floor(Date.now() / 1000);
    this._eventSeq = 0;
    this._eventBacklog = [];
    this._subscribers = new Set();
  }

  get version() {
    return this._eventSeq;
  }

  subscribe(fn) {
    this._subscribers.add(fn);
    return () => this._subscribers.delete(fn);
  }

  _publishEvent(payload) {
    this._eventSeq += 1;
    const ev = { ...payload, seq: this._eventSeq, version: this._eventSeq };
    this._eventBacklog.push(ev);
    if (this._eventBacklog.length > 64) {
      this._eventBacklog.splice(0, this._eventBacklog.length - 64);
    }
    for (const fn of this._subscribers) {
      try { fn(ev); } catch {}
    }
  }

  pollEvents({ after = null, epoch = null } = {}) {
    const cursor = this._eventSeq;
    if (after === null || after === undefined || after === '') {
      return { cursor, epoch: this._eventEpoch, events: [], reset: false };
    }
    const afterNum = Number(after);
    const earliest = this._eventBacklog[0]?.seq ?? cursor + 1;
    const reset =
      !Number.isSafeInteger(afterNum) ||
      afterNum < 0 ||
      (epoch !== null && epoch !== undefined && epoch !== '' && Number(epoch) !== this._eventEpoch) ||
      afterNum > cursor ||
      afterNum < earliest - 1;
    if (reset) {
      return { cursor, epoch: this._eventEpoch, events: [], reset: true };
    }
    return {
      cursor,
      epoch: this._eventEpoch,
      events: this._eventBacklog.filter((e) => e.seq > afterNum),
      reset: false,
    };
  }

  _readDbSignature() {
    try {
      const row = this.store.db.prepare('SELECT COUNT(*) AS c, COALESCE(MAX(created_at), 0) AS m FROM request_logs').get();
      return `${Number(row?.c || 0)}:${Number(row?.m || 0)}`;
    } catch {
      return this._lastDbSig;
    }
  }

  syncNow(broadcast = true) {
    if (this._syncing) {
      return {
        skipped: true,
        changed: false,
        synced_at: Number(this.store.getMeta('last_sync_at', '0') || '0'),
      };
    }
    this._syncing = true;
    try {
      const before = this._readDbSignature();
      const res = this.collector.syncAll(true);
      const after = this._readDbSignature();
      this._lastDbSig = after;
      const changed = after !== before || res.total_inserted > 0 || res.total_updated > 0 || res.total_removed > 0;
      res.changed = changed;
      if (broadcast && changed) {
        this._publishEvent({ type: 'update', synced_at: res.synced_at });
      }
      return res;
    } finally {
      this._syncing = false;
    }
  }

  startBackgroundSync({ pollMs = 2500, fullSweepMs = 60_000 } = {}) {
    if (this._timer) return;
    try {
      this._lastFp = this.collector.computeWatchFingerprint();
    } catch {}
    this._lastFullMs = Date.now();

    this._timer = setInterval(() => {
      if (this._syncing) return;
      try {
        const now = Date.now();
        const fp = this.collector.computeWatchFingerprint();
        const needSync = fp !== this._lastFp || (now - this._lastFullMs) >= fullSweepMs;
        if (!needSync) return;
        this._lastFp = fp;
        if ((now - this._lastFullMs) >= fullSweepMs) this._lastFullMs = now;
        this.syncNow(true);
      } catch (err) {
        this.logger?.warn?.('dsh-1501token-usage: watcher error: %s', err?.message || String(err));
      }
    }, pollMs);
    this._timer.unref?.();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    this._subscribers.clear();
  }

  _appMetaInfo(appId) {
    const td = TOOL_MAP[appId];
    if (td) {
      return {
        id: td.id,
        name: td.name,
        short_name: td.short_name,
        accent: td.accent,
        category: td.category,
      };
    }
    const clean = String(appId || 'unknown');
    return {
      id: clean,
      name: clean.toUpperCase(),
      short_name: clean.slice(0, 3).toUpperCase(),
      accent: '#94A3B8',
      category: 'detected',
    };
  }

  queryOverview(rangeKey = 'today', appFilter = 'all') {
    const { startTs, endTs, startDate, endDate, prevStartTs, prevEndTs } = rangeBounds(rangeKey);
    const useHist = rangeKey === 'yesterday' || rangeKey === '15d' || rangeKey === '30d' || rangeKey === 'all';
    const db = this.store.db;

    // 1. Per-app totals (unfiltered by appFilter)
    const appTotals = new Map();
    let reqWhere = 'WHERE 1=1';
    const reqParams = [];
    if (startTs !== null) {
      reqWhere += ' AND created_at >= ?';
      reqParams.push(startTs);
    }
    if (endTs !== null) {
      reqWhere += ' AND created_at < ?';
      reqParams.push(endTs);
    }
    for (const r of db.prepare(`
      SELECT app_type,
             COUNT(*) AS reqs,
             SUM(total_tokens) AS tokens,
             SUM(total_cost_usd) AS cost_usd,
             SUM(cache_savings_usd) AS savings_usd
      FROM request_logs
      ${reqWhere}
      GROUP BY app_type
    `).all(...reqParams)) {
      appTotals.set(r.app_type, {
        requests: Number(r.reqs || 0),
        tokens: Number(r.tokens || 0),
        cost_usd: Number(r.cost_usd || 0),
        savings_usd: Number(r.savings_usd || 0),
      });
    }

    if (useHist) {
      let histWhere = `
        WHERE NOT EXISTS (
          SELECT 1 FROM request_logs r
          WHERE r.local_date = historical_daily_rollups.date
            AND r.app_type = historical_daily_rollups.app_type
        )
      `;
      const histParams = [];
      if (startDate !== null) {
        histWhere += ' AND date >= ?';
        histParams.push(startDate);
      }
      if (endDate !== null) {
        histWhere += ' AND date < ?';
        histParams.push(endDate);
      }
      for (const r of db.prepare(`
        SELECT app_type,
               SUM(request_count) AS reqs,
               SUM(total_tokens) AS tokens,
               SUM(total_cost_usd) AS cost_usd,
               SUM(cache_savings_usd) AS savings_usd
        FROM historical_daily_rollups
        ${histWhere}
        GROUP BY app_type
      `).all(...histParams)) {
        const cur = appTotals.get(r.app_type) || { requests: 0, tokens: 0, cost_usd: 0, savings_usd: 0 };
        cur.requests += Number(r.reqs || 0);
        cur.tokens += Number(r.tokens || 0);
        cur.cost_usd += Number(r.cost_usd || 0);
        cur.savings_usd += Number(r.savings_usd || 0);
        appTotals.set(r.app_type, cur);
      }
    }

    const pinnedIds = ['agy', 'codex', 'dsh', 'grok'];
    const extraIds = Array.from(appTotals.keys())
      .filter((k) => !pinnedIds.includes(k))
      .sort((a, b) => (appTotals.get(b)?.cost_usd || 0) - (appTotals.get(a)?.cost_usd || 0));
    const grokMeta = this.collector.inspectGrokSessions();
    const toolPills = [...pinnedIds, ...extraIds].map((aid) => {
      const meta = this._appMetaInfo(aid);
      const st = appTotals.get(aid) || { requests: 0, tokens: 0, cost_usd: 0, savings_usd: 0 };
      const pill = {
        ...meta,
        requests: st.requests,
        tokens: st.tokens,
        cost_usd: round(st.cost_usd, 4),
        pinned: pinnedIds.includes(aid),
      };
      if (aid === 'grok') pill.session_count = grokMeta.session_count || 0;
      return pill;
    });

    // 2. Filtered summary
    let fWhere = 'WHERE 1=1';
    const fParams = [];
    if (startTs !== null) {
      fWhere += ' AND created_at >= ?';
      fParams.push(startTs);
    }
    if (endTs !== null) {
      fWhere += ' AND created_at < ?';
      fParams.push(endTs);
    }
    if (appFilter && appFilter !== 'all') {
      fWhere += ' AND app_type = ?';
      fParams.push(appFilter);
    }

    const srow = db.prepare(`
      SELECT COUNT(*) AS reqs,
             COUNT(*) FILTER (WHERE is_priced = 0) AS unpriced,
             SUM(fresh_input_tokens) AS fresh_in,
             SUM(output_tokens) AS out_tok,
             SUM(cache_read_tokens) AS cr_tok,
             SUM(cache_creation_tokens) AS cc_tok,
             SUM(total_tokens) AS tot_tok,
             SUM(total_cost_usd) AS cost_usd,
             SUM(cache_savings_usd) AS savings_usd,
             AVG(CASE WHEN COALESCE(NULLIF(duration_ms, 0), latency_ms) > 0 THEN COALESCE(NULLIF(duration_ms, 0), latency_ms) END) AS avg_lat,
             AVG(CASE WHEN ttft_ms > 0 THEN ttft_ms END) AS avg_ttft,
             SUM(CASE WHEN COALESCE(NULLIF(duration_ms, 0), latency_ms) > 0 AND output_tokens > 0 THEN output_tokens ELSE 0 END) AS dur_out,
             SUM(CASE WHEN COALESCE(NULLIF(duration_ms, 0), latency_ms) > 0 AND output_tokens > 0 THEN COALESCE(NULLIF(duration_ms, 0), latency_ms) ELSE 0 END) AS dur_ms,
             SUM(CASE WHEN COALESCE(NULLIF(duration_ms, 0), latency_ms) > 0 AND ttft_ms > 0 AND output_tokens > 0
                       AND (COALESCE(NULLIF(duration_ms, 0), latency_ms) - ttft_ms) >= 50
                       AND ttft_ms * 20 < COALESCE(NULLIF(duration_ms, 0), latency_ms) * 19
                      THEN output_tokens ELSE 0 END) AS dec_out,
             SUM(CASE WHEN COALESCE(NULLIF(duration_ms, 0), latency_ms) > 0 AND ttft_ms > 0 AND output_tokens > 0
                       AND (COALESCE(NULLIF(duration_ms, 0), latency_ms) - ttft_ms) >= 50
                       AND ttft_ms * 20 < COALESCE(NULLIF(duration_ms, 0), latency_ms) * 19
                      THEN (COALESCE(NULLIF(duration_ms, 0), latency_ms) - ttft_ms) ELSE 0 END) AS dec_ms
      FROM request_logs
      ${fWhere}
    `).get(...fParams) || {};

    let reqs = Number(srow.reqs || 0);
    const unpriced = Number(srow.unpriced || 0);
    let freshIn = Number(srow.fresh_in || 0);
    let outTok = Number(srow.out_tok || 0);
    let crTok = Number(srow.cr_tok || 0);
    let ccTok = Number(srow.cc_tok || 0);
    let totTok = Number(srow.tot_tok || 0);
    let costUsd = Number(srow.cost_usd || 0);
    let savingsUsd = Number(srow.savings_usd || 0);
    const avgLat = Math.trunc(Number(srow.avg_lat || 0));
    const avgTtft = Math.trunc(Number(srow.avg_ttft || 0));
    const decMs = Number(srow.dec_ms || 0);
    const decOut = Number(srow.dec_out || 0);
    const durMs = Number(srow.dur_ms || 0);
    const durOut = Number(srow.dur_out || 0);
    let avgTps = null;
    if (decMs > 0 && decOut > 0) avgTps = round(decOut * 1000 / decMs, 1);
    else if (durMs > 0 && durOut > 0) avgTps = round(durOut * 1000 / durMs, 1);

    let hfWhere = `
      WHERE NOT EXISTS (
        SELECT 1 FROM request_logs r
        WHERE r.local_date = historical_daily_rollups.date
          AND r.app_type = historical_daily_rollups.app_type
      )
    `;
    const hfParams = [];
    if (useHist) {
      if (startDate !== null) {
        hfWhere += ' AND date >= ?';
        hfParams.push(startDate);
      }
      if (endDate !== null) {
        hfWhere += ' AND date < ?';
        hfParams.push(endDate);
      }
      if (appFilter && appFilter !== 'all') {
        hfWhere += ' AND app_type = ?';
        hfParams.push(appFilter);
      }
      const hrow = db.prepare(`
        SELECT SUM(request_count) AS reqs,
               SUM(fresh_input_tokens) AS fresh_in,
               SUM(output_tokens) AS out_tok,
               SUM(cache_read_tokens) AS cr_tok,
               SUM(cache_creation_tokens) AS cc_tok,
               SUM(total_tokens) AS tot_tok,
               SUM(total_cost_usd) AS cost_usd,
               SUM(cache_savings_usd) AS savings_usd
        FROM historical_daily_rollups
        ${hfWhere}
      `).get(...hfParams) || {};
      reqs += Number(hrow.reqs || 0);
      freshIn += Number(hrow.fresh_in || 0);
      outTok += Number(hrow.out_tok || 0);
      crTok += Number(hrow.cr_tok || 0);
      ccTok += Number(hrow.cc_tok || 0);
      totTok += Number(hrow.tot_tok || 0);
      costUsd += Number(hrow.cost_usd || 0);
      savingsUsd += Number(hrow.savings_usd || 0);
    }

    let prevCostUsd = null;
    if (prevStartTs !== null && prevEndTs !== null) {
      let pWhere = 'WHERE created_at >= ? AND created_at < ?';
      const pParams = [prevStartTs, prevEndTs];
      if (appFilter && appFilter !== 'all') {
        pWhere += ' AND app_type = ?';
        pParams.push(appFilter);
      }
      const prow = db.prepare(`SELECT SUM(total_cost_usd) AS c FROM request_logs ${pWhere}`).get(...pParams);
      prevCostUsd = Number(prow?.c || 0);
      if (rangeKey === '15d' || rangeKey === '30d') {
        const psDate = formatLocalDate(new Date(prevStartTs * 1000));
        const peDate = formatLocalDate(new Date(prevEndTs * 1000));
        let phWhere = `
          WHERE date >= ? AND date < ?
            AND NOT EXISTS (
              SELECT 1 FROM request_logs r
              WHERE r.local_date = historical_daily_rollups.date
                AND r.app_type = historical_daily_rollups.app_type
            )
        `;
        const phParams = [psDate, peDate];
        if (appFilter && appFilter !== 'all') {
          phWhere += ' AND app_type = ?';
          phParams.push(appFilter);
        }
        const phrow = db.prepare(`SELECT SUM(total_cost_usd) AS c FROM historical_daily_rollups ${phWhere}`).get(...phParams);
        prevCostUsd += Number(phrow?.c || 0);
      }
    }

    const cacheDenom = freshIn + crTok + ccTok;
    const cacheHitRatio = cacheDenom > 0 ? crTok / cacheDenom : 0;

    // 3. Model breakdown
    const modelAgg = new Map();
    const accumulateModel = (r) => {
      const m = r.model;
      let entry = modelAgg.get(m);
      if (!entry) {
        entry = {
          model: m, requests: 0, fresh_input: 0, output: 0, cache_read: 0,
          tokens: 0, cost_usd: 0, savings_usd: 0, apps: new Map(),
        };
        modelAgg.set(m, entry);
      }
      entry.requests += Number(r.reqs || 0);
      entry.fresh_input += Number(r.fi || 0);
      entry.output += Number(r.ot || 0);
      entry.cache_read += Number(r.cr || 0);
      entry.tokens += Number(r.tot || 0);
      const c = Number(r.cost || 0);
      entry.cost_usd += c;
      entry.savings_usd += Number(r.sav || 0);
      entry.apps.set(r.app_type, (entry.apps.get(r.app_type) || 0) + c + 1e-9);
    };

    for (const r of db.prepare(`
      SELECT model, app_type,
             COUNT(*) AS reqs,
             SUM(fresh_input_tokens) AS fi,
             SUM(output_tokens) AS ot,
             SUM(cache_read_tokens) AS cr,
             SUM(total_tokens) AS tot,
             SUM(total_cost_usd) AS cost,
             SUM(cache_savings_usd) AS sav
      FROM request_logs
      ${fWhere}
      GROUP BY model, app_type
    `).all(...fParams)) {
      accumulateModel(r);
    }

    if (useHist) {
      for (const r of db.prepare(`
        SELECT model, app_type,
               SUM(request_count) AS reqs,
               SUM(fresh_input_tokens) AS fi,
               SUM(output_tokens) AS ot,
               SUM(cache_read_tokens) AS cr,
               SUM(total_tokens) AS tot,
               SUM(total_cost_usd) AS cost,
               SUM(cache_savings_usd) AS sav
        FROM historical_daily_rollups
        ${hfWhere}
        GROUP BY model, app_type
      `).all(...hfParams)) {
        accumulateModel(r);
      }
    }

    const byModel = Array.from(modelAgg.values())
      .sort((a, b) => (b.cost_usd - a.cost_usd) || (b.tokens - a.tokens))
      .map((entry) => {
        let primaryApp = 'agy';
        let bestW = -1;
        for (const [a, w] of entry.apps.entries()) {
          if (w > bestW) { bestW = w; primaryApp = a; }
        }
        return {
          model: entry.model,
          requests: entry.requests,
          fresh_input: entry.fresh_input,
          output: entry.output,
          cache_read: entry.cache_read,
          tokens: entry.tokens,
          cost_usd: round(entry.cost_usd, 4),
          savings_usd: round(entry.savings_usd, 4),
          share_pct: costUsd > 0 ? round((entry.cost_usd / costUsd) * 100, 1) : 0,
          primary_app: primaryApp,
          accent: this._appMetaInfo(primaryApp).accent,
        };
      });

    // 4. App distribution
    let totalAllCost = 0;
    for (const st of appTotals.values()) totalAllCost += st.cost_usd;
    const byApp = Array.from(appTotals.entries())
      .sort((a, b) => (b[1].cost_usd - a[1].cost_usd) || (b[1].tokens - a[1].tokens))
      .map(([aid, st]) => ({
        ...this._appMetaInfo(aid),
        requests: st.requests,
        tokens: st.tokens,
        cost_usd: round(st.cost_usd, 4),
        savings_usd: round(st.savings_usd, 4),
        share_pct: totalAllCost > 0 ? round((st.cost_usd / totalAllCost) * 100, 1) : 0,
      }));

    // 5. Series
    const series = this._buildSeries(rangeKey, appFilter, startTs, endTs, startDate, endDate, useHist);

    // 6. Recent logs
    const recentLogs = db.prepare(`
      SELECT request_id, app_type, provider_label, model,
             fresh_input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens,
             total_tokens, input_token_semantics,
             input_cost_usd, output_cost_usd, cache_read_cost_usd, cache_creation_cost_usd,
             total_cost_usd, cache_savings_usd, latency_ms, ttft_ms, duration_ms, status_code, has_error, is_priced,
             reasoning_effort, request_model, backend_fingerprint, session_id, data_source, created_at
      FROM request_logs
      ${fWhere}
      ORDER BY created_at DESC
      LIMIT 20
    `).all(...fParams).map((r) => this._serializeLog(r));

    const totDbLogs = Number(db.prepare('SELECT COUNT(*) AS c FROM request_logs').get()?.c || 0);
    const totDbRollups = Number(db.prepare('SELECT SUM(request_count) AS c FROM historical_daily_rollups').get()?.c || 0);
    const totPricing = Number(db.prepare('SELECT COUNT(*) AS c FROM model_pricing').get()?.c || 0);

    return {
      range: rangeKey,
      app: appFilter,
      summary: {
        total_cost_usd: round(costUsd, 4),
        prev_cost_usd: prevCostUsd !== null ? round(prevCostUsd, 4) : null,
        total_tokens: totTok,
        fresh_input_tokens: freshIn,
        output_tokens: outTok,
        cache_read_tokens: crTok,
        cache_creation_tokens: ccTok,
        request_count: reqs,
        unpriced_requests: unpriced,
        cache_hit_ratio: round(cacheHitRatio, 4),
        cache_savings_usd: round(savingsUsd, 4),
        avg_cost_per_req: reqs > unpriced ? round(costUsd / (reqs - unpriced), 5) : 0,
        avg_latency_ms: avgLat,
        avg_ttft_ms: avgTtft,
        avg_tps: avgTps,
        active_models_count: byModel.length,
      },
      tool_pills: toolPills,
      series,
      by_model: byModel.slice(0, 18),
      by_app: byApp,
      recent_logs: recentLogs,
      meta: {
        last_sync_at: Number(this.store.getMeta('last_sync_at', '0') || '0'),
        standalone_mode: true,
        db_path: this.store.dbPath,
        db_granular_logs: totDbLogs,
        db_historical_requests: totDbRollups,
        db_pricing_models: totPricing,
      },
    };
  }

  _buildSeries(rangeKey, appFilter, startTs, endTs, startDate, endDate, useHist) {
    const db = this.store.db;
    const now = new Date();

    if (rangeKey === 'today' || rangeKey === 'yesterday') {
      const buckets = Array.from({ length: 24 }, (_, h) => ({
        label: `${pad2(h)}:00`,
        key: h,
        tokens: 0,
        cost_usd: 0,
        requests: 0,
        fresh_input: 0,
        output: 0,
        cache_read: 0,
        by_app: {},
      }));
      let where = 'WHERE created_at >= ?';
      const params = [startTs];
      if (endTs !== null) {
        where += ' AND created_at < ?';
        params.push(endTs);
      }
      if (appFilter !== 'all') {
        where += ' AND app_type = ?';
        params.push(appFilter);
      }
      for (const r of db.prepare(`
        SELECT created_at, app_type, total_tokens, total_cost_usd,
               fresh_input_tokens, output_tokens, cache_read_tokens
        FROM request_logs ${where}
      `).all(...params)) {
        const h = new Date(Number(r.created_at) * 1000).getHours();
        const b = buckets[h];
        if (!b) continue;
        b.tokens += Number(r.total_tokens || 0);
        b.cost_usd += Number(r.total_cost_usd || 0);
        b.requests += 1;
        b.fresh_input += Number(r.fresh_input_tokens || 0);
        b.output += Number(r.output_tokens || 0);
        b.cache_read += Number(r.cache_read_tokens || 0);
        const a = r.app_type;
        b.by_app[a] = round((b.by_app[a] || 0) + Number(r.total_cost_usd || 0), 4);
      }
      for (const b of buckets) b.cost_usd = round(b.cost_usd, 4);
      return { granularity: 'hour', points: buckets };
    }

    const dayMap = new Map();
    const ensureDay = (d) => {
      let b = dayMap.get(d);
      if (!b) {
        b = {
          label: d.slice(5),
          key: d,
          tokens: 0,
          cost_usd: 0,
          requests: 0,
          fresh_input: 0,
          output: 0,
          cache_read: 0,
          by_app: {},
        };
        dayMap.set(d, b);
      }
      return b;
    };

    if (rangeKey === '7d' || rangeKey === '15d' || rangeKey === '30d') {
      const startOff = rangeKey === '15d' ? 15 : rangeKey === '7d' ? 6 : 29;
      const endOff = rangeKey === '15d' ? 1 : 0;
      for (let i = startOff; i >= endOff; i--) {
        const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        ensureDay(formatLocalDate(dt));
      }
    }

    let where = 'WHERE 1=1';
    const params = [];
    if (startDate !== null) {
      where += ' AND local_date >= ?';
      params.push(startDate);
    }
    if (endDate !== null) {
      where += ' AND local_date < ?';
      params.push(endDate);
    }
    if (appFilter !== 'all') {
      where += ' AND app_type = ?';
      params.push(appFilter);
    }
    for (const r of db.prepare(`
      SELECT local_date, app_type, COUNT(*) AS reqs,
             SUM(total_tokens) AS tot, SUM(total_cost_usd) AS cost,
             SUM(fresh_input_tokens) AS fi, SUM(output_tokens) AS ot, SUM(cache_read_tokens) AS cr
      FROM request_logs ${where}
      GROUP BY local_date, app_type
    `).all(...params)) {
      const b = ensureDay(r.local_date);
      b.tokens += Number(r.tot || 0);
      b.cost_usd += Number(r.cost || 0);
      b.requests += Number(r.reqs || 0);
      b.fresh_input += Number(r.fi || 0);
      b.output += Number(r.ot || 0);
      b.cache_read += Number(r.cr || 0);
      const a = r.app_type;
      b.by_app[a] = round((b.by_app[a] || 0) + Number(r.cost || 0), 4);
    }

    if (useHist) {
      let hwhere = `
        WHERE NOT EXISTS (
          SELECT 1 FROM request_logs r
          WHERE r.local_date = historical_daily_rollups.date
            AND r.app_type = historical_daily_rollups.app_type
        )
      `;
      const hparams = [];
      if (startDate !== null) {
        hwhere += ' AND date >= ?';
        hparams.push(startDate);
      }
      if (endDate !== null) {
        hwhere += ' AND date < ?';
        hparams.push(endDate);
      }
      if (appFilter !== 'all') {
        hwhere += ' AND app_type = ?';
        hparams.push(appFilter);
      }
      for (const r of db.prepare(`
        SELECT date, app_type, SUM(request_count) AS reqs,
               SUM(total_tokens) AS tot, SUM(total_cost_usd) AS cost,
               SUM(fresh_input_tokens) AS fi, SUM(output_tokens) AS ot, SUM(cache_read_tokens) AS cr
        FROM historical_daily_rollups ${hwhere}
        GROUP BY date, app_type
      `).all(...hparams)) {
        const b = ensureDay(r.date);
        b.tokens += Number(r.tot || 0);
        b.cost_usd += Number(r.cost || 0);
        b.requests += Number(r.reqs || 0);
        b.fresh_input += Number(r.fi || 0);
        b.output += Number(r.ot || 0);
        b.cache_read += Number(r.cr || 0);
        const a = r.app_type;
        b.by_app[a] = round((b.by_app[a] || 0) + Number(r.cost || 0), 4);
      }
    }

    const sortedDays = Array.from(dayMap.keys()).sort().map((k) => dayMap.get(k));

    if (rangeKey === 'all' && sortedDays.length > 45) {
      const weekMap = new Map();
      for (const item of sortedDays) {
        const [yy, mm, dd] = item.key.split('-').map(Number);
        const dt = new Date(yy, mm - 1, dd);
        const wd = (dt.getDay() + 6) % 7; // Monday = 0
        dt.setDate(dt.getDate() - wd);
        const monday = formatLocalDate(dt);
        let wb = weekMap.get(monday);
        if (!wb) {
          wb = {
            label: monday.slice(5),
            key: monday,
            tokens: 0,
            cost_usd: 0,
            requests: 0,
            fresh_input: 0,
            output: 0,
            cache_read: 0,
            by_app: {},
          };
          weekMap.set(monday, wb);
        }
        wb.tokens += item.tokens;
        wb.cost_usd += item.cost_usd;
        wb.requests += item.requests;
        wb.fresh_input += item.fresh_input;
        wb.output += item.output;
        wb.cache_read += item.cache_read;
        for (const [a, v] of Object.entries(item.by_app)) {
          wb.by_app[a] = round((wb.by_app[a] || 0) + v, 4);
        }
      }
      const points = Array.from(weekMap.keys()).sort().map((k) => {
        const p = weekMap.get(k);
        p.cost_usd = round(p.cost_usd, 4);
        return p;
      });
      return { granularity: 'week', points };
    }

    for (const p of sortedDays) p.cost_usd = round(p.cost_usd, 4);
    return { granularity: 'day', points: sortedDays };
  }

  _serializeLog(r) {
    const meta = this._appMetaInfo(r.app_type);
    const fi = Number(r.fresh_input_tokens || 0);
    const cr = Number(r.cache_read_tokens || 0);
    const cc = Number(r.cache_creation_tokens || 0);
    const out = Number(r.output_tokens || 0);
    const promptTot = fi + cr + cc;
    const hitPct = promptTot > 0 ? round((cr / promptTot) * 100, 1) : 0;
    const durMs = Number(r.duration_ms || 0) || Number(r.latency_ms || 0);
    const ttftMs = Number(r.ttft_ms || 0);
    const [tps, overallTps] = computeCallSpeed(out, durMs, ttftMs);
    const reqModel = String(r.request_model || r.model || '').trim();
    const fp = String(r.backend_fingerprint || r.model || '').trim();
    const canon = canonicalModelId(fp || reqModel || r.model);
    const isVar = isVariantFingerprint(canon, fp);
    return {
      request_id: r.request_id,
      app_type: r.app_type,
      app_name: meta.name,
      app_short: meta.short_name,
      accent: meta.accent,
      provider_label: r.provider_label,
      model: r.model,
      request_model: reqModel,
      backend_fingerprint: fp,
      canonical_model: canon,
      is_variant: isVar,
      fresh_input_tokens: fi,
      output_tokens: out,
      cache_read_tokens: cr,
      cache_creation_tokens: cc,
      total_tokens: Number(r.total_tokens || 0),
      cache_hit_pct: hitPct,
      input_token_semantics: Number(r.input_token_semantics || 2),
      input_cost_usd: round(r.input_cost_usd, 6),
      output_cost_usd: round(r.output_cost_usd, 6),
      cache_read_cost_usd: round(r.cache_read_cost_usd, 6),
      cache_creation_cost_usd: round(r.cache_creation_cost_usd, 6),
      total_cost_usd: round(r.total_cost_usd, 6),
      cache_savings_usd: round(r.cache_savings_usd, 6),
      latency_ms: Number(r.latency_ms || 0),
      ttft_ms: ttftMs,
      duration_ms: durMs,
      tps,
      overall_tps: overallTps,
      status_code: r.status_code ? Number(r.status_code) : null,
      has_error: Boolean(r.has_error),
      is_priced: r.is_priced === null ? null : Boolean(r.is_priced),
      reasoning_effort: r.reasoning_effort || '',
      session_id: r.session_id || '',
      data_source: r.data_source || '',
      created_at: Number(r.created_at || 0),
    };
  }

  _logQuery({
    rangeKey = 'today',
    appFilter = 'all',
    modelFilter = '',
    fingerprintFilter = '',
    search = '',
    sort = 'time_desc',
  } = {}) {
    const { startTs, endTs } = rangeBounds(rangeKey);
    let where = 'WHERE 1=1';
    const params = [];
    if (startTs !== null) {
      where += ' AND created_at >= ?';
      params.push(startTs);
    }
    if (endTs !== null) {
      where += ' AND created_at < ?';
      params.push(endTs);
    }
    if (appFilter && appFilter !== 'all') {
      where += ' AND app_type = ?';
      params.push(appFilter);
    }
    if (modelFilter) {
      where += ' AND (model = ? OR request_model = ?)';
      params.push(modelFilter, modelFilter);
    }
    if (fingerprintFilter) {
      where += " AND COALESCE(NULLIF(backend_fingerprint, ''), model) = ?";
      params.push(fingerprintFilter);
    }
    if (search && search.trim()) {
      const like = `%${search.trim()}%`;
      where += ' AND (model LIKE ? OR request_model LIKE ? OR backend_fingerprint LIKE ? OR session_id LIKE ? OR app_type LIKE ? OR reasoning_effort LIKE ?)';
      params.push(like, like, like, like, like, like);
    }

    const orderMap = {
      time_desc: 'created_at DESC',
      cost_desc: 'total_cost_usd DESC, created_at DESC',
      tokens_desc: 'total_tokens DESC, created_at DESC',
      speed_desc: 'display_tps(output_tokens, COALESCE(NULLIF(duration_ms,0), latency_ms), ttft_ms) DESC, created_at DESC',
    };
    const orderSql = Object.hasOwn(orderMap, sort) ? orderMap[sort] : orderMap.time_desc;
    return { where, params, orderSql: orderSql + ', request_id DESC' };
  }

  queryLogs({ page = 1, pageSize = 40, ...filters } = {}) {
    const db = this.store.db;
    const { where, params, orderSql } = this._logQuery(filters);
    const safePage = Math.max(1, Math.trunc(Number(page) || 1));
    const safeSize = Math.min(200, Math.max(10, Math.trunc(Number(pageSize) || 40)));
    const offset = (safePage - 1) * safeSize;

    const total = Number(db.prepare(`SELECT COUNT(*) AS c FROM request_logs ${where}`).get(...params)?.c || 0);
    const rows = db.prepare(`
      SELECT request_id, app_type, provider_label, model,
             fresh_input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens,
             total_tokens, input_token_semantics,
             input_cost_usd, output_cost_usd, cache_read_cost_usd, cache_creation_cost_usd,
             total_cost_usd, cache_savings_usd, latency_ms, ttft_ms, duration_ms, status_code, has_error, is_priced,
             reasoning_effort, request_model, backend_fingerprint, session_id, data_source, created_at
      FROM request_logs ${where}
      ORDER BY ${orderSql}
      LIMIT ? OFFSET ?
    `).all(...params, safeSize, offset);

    const models = db.prepare('SELECT model FROM request_logs GROUP BY model ORDER BY COUNT(*) DESC LIMIT 60')
      .all()
      .map((r) => r.model);

    return {
      total,
      page: safePage,
      page_size: safeSize,
      models,
      items: rows.map((r) => this._serializeLog(r)),
    };
  }

  queryFingerprints({ rangeKey = '30d', appFilter = 'all', onlyVariants = false, search = '' } = {}) {
    const db = this.store.db;
    const { startTs, endTs } = rangeBounds(rangeKey);
    let where = 'WHERE 1=1';
    const params = [];
    if (startTs !== null) {
      where += ' AND created_at >= ?';
      params.push(startTs);
    }
    if (endTs !== null) {
      where += ' AND created_at < ?';
      params.push(endTs);
    }
    if (appFilter && appFilter !== 'all') {
      where += ' AND app_type = ?';
      params.push(appFilter);
    }

    const rows = db.prepare(`
      SELECT app_type,
             COALESCE(NULLIF(backend_fingerprint, ''), model) AS fp,
             COALESCE(NULLIF(request_model, ''), model) AS req_model,
             COUNT(*) AS calls,
             COUNT(DISTINCT NULLIF(session_id, '')) AS sessions,
             SUM(fresh_input_tokens) AS fi,
             SUM(output_tokens) AS ot,
             SUM(cache_read_tokens) AS cr,
             SUM(cache_creation_tokens) AS cc,
             SUM(total_tokens) AS tot_tok,
             SUM(total_cost_usd) AS cost_usd,
             MIN(created_at) AS first_seen,
             MAX(created_at) AS last_seen,
             SUM(CASE WHEN COALESCE(NULLIF(duration_ms, 0), latency_ms) > 0 AND output_tokens > 0 THEN 1 ELSE 0 END) AS dur_n,
             SUM(CASE WHEN COALESCE(NULLIF(duration_ms, 0), latency_ms) > 0 AND output_tokens > 0 THEN output_tokens ELSE 0 END) AS dur_out,
             SUM(CASE WHEN COALESCE(NULLIF(duration_ms, 0), latency_ms) > 0 AND output_tokens > 0 THEN COALESCE(NULLIF(duration_ms, 0), latency_ms) ELSE 0 END) AS dur_ms,
             SUM(CASE WHEN ttft_ms > 0 THEN 1 ELSE 0 END) AS ttft_n,
             SUM(CASE WHEN ttft_ms > 0 THEN ttft_ms ELSE 0 END) AS ttft_sum,
             SUM(CASE WHEN COALESCE(NULLIF(duration_ms, 0), latency_ms) > 0 AND ttft_ms > 0 AND output_tokens > 0
                       AND (COALESCE(NULLIF(duration_ms, 0), latency_ms) - ttft_ms) >= 50
                       AND ttft_ms * 20 < COALESCE(NULLIF(duration_ms, 0), latency_ms) * 19
                      THEN output_tokens ELSE 0 END) AS dec_out,
             SUM(CASE WHEN COALESCE(NULLIF(duration_ms, 0), latency_ms) > 0 AND ttft_ms > 0 AND output_tokens > 0
                       AND (COALESCE(NULLIF(duration_ms, 0), latency_ms) - ttft_ms) >= 50
                       AND ttft_ms * 20 < COALESCE(NULLIF(duration_ms, 0), latency_ms) * 19
                      THEN (COALESCE(NULLIF(duration_ms, 0), latency_ms) - ttft_ms) ELSE 0 END) AS dec_ms
      FROM request_logs
      ${where}
      GROUP BY app_type, fp, req_model
      ORDER BY calls DESC, tot_tok DESC
    `).all(...params);

    const allItems = [];
    let totCalls = 0, totPrompt = 0, totCr = 0;
    let totDurOut = 0, totDurMs = 0, totDecOut = 0, totDecMs = 0, totTtftSum = 0, totTtftN = 0;
    const uniqueFps = new Set();
    let variantRows = 0, variantCalls = 0;
    const qLow = String(search || '').trim().toLowerCase();

    for (const r of rows) {
      const fp = String(r.fp || 'unknown').trim();
      const reqM = String(r.req_model || fp).trim();
      const canon = canonicalModelId(fp || reqM);
      const isVar = isVariantFingerprint(canon, fp);
      const meta = this._appMetaInfo(r.app_type);
      const fi = Number(r.fi || 0);
      const ot = Number(r.ot || 0);
      const cr = Number(r.cr || 0);
      const cc = Number(r.cc || 0);
      const prompt = fi + cr + cc;
      const hitPct = prompt > 0 ? round((cr / prompt) * 100, 1) : 0;
      const durMs = Number(r.dur_ms || 0);
      const durOut = Number(r.dur_out || 0);
      const decMs = Number(r.dec_ms || 0);
      const decOut = Number(r.dec_out || 0);
      const ttftN = Number(r.ttft_n || 0);
      const ttftSum = Number(r.ttft_sum || 0);
      const overallTps = durMs > 0 && durOut > 0 ? round(durOut * 1000 / durMs, 1) : null;
      const decodeTps = decMs > 0 && decOut > 0 ? round(decOut * 1000 / decMs, 1) : null;
      const displayTps = decodeTps !== null ? decodeTps : overallTps;
      const avgTtft = ttftN > 0 ? Math.round(ttftSum / ttftN) : null;
      const callsN = Number(r.calls || 0);

      uniqueFps.add(fp);
      if (isVar) {
        variantRows++;
        variantCalls += callsN;
      }
      totCalls += callsN;
      totPrompt += prompt;
      totCr += cr;
      totDurOut += durOut;
      totDurMs += durMs;
      totDecOut += decOut;
      totDecMs += decMs;
      totTtftSum += ttftSum;
      totTtftN += ttftN;

      allItems.push({
        app_type: r.app_type,
        app_name: meta.name,
        accent: meta.accent,
        fingerprint: fp,
        request_model: reqM,
        canonical_model: canon,
        is_variant: isVar,
        calls: callsN,
        sessions: Number(r.sessions || 0),
        total_tokens: Number(r.tot_tok || 0),
        fresh_tokens: fi + cc + ot,
        output_tokens: ot,
        cache_read_tokens: cr,
        hit_pct: hitPct,
        cost_usd: round(r.cost_usd, 4),
        tps: displayTps,
        decode_tps: decodeTps,
        overall_tps: overallTps,
        avg_ttft_ms: avgTtft,
        speed_calls: Number(r.dur_n || 0),
        first_seen: Number(r.first_seen || 0),
        last_seen: Number(r.last_seen || 0),
      });
    }

    const filtered = allItems.filter((it) => {
      if (onlyVariants && !it.is_variant) return false;
      if (qLow) {
        return (
          it.fingerprint.toLowerCase().includes(qLow) ||
          it.request_model.toLowerCase().includes(qLow) ||
          it.canonical_model.toLowerCase().includes(qLow) ||
          it.app_name.toLowerCase().includes(qLow)
        );
      }
      return true;
    });

    let avgTps = null;
    if (totDecMs > 0 && totDecOut > 0) avgTps = round(totDecOut * 1000 / totDecMs, 1);
    else if (totDurMs > 0 && totDurOut > 0) avgTps = round(totDurOut * 1000 / totDurMs, 1);

    return {
      range: rangeKey,
      summary: {
        total_rows: allItems.length,
        unique_fingerprints: uniqueFps.size,
        variant_rows: variantRows,
        variant_calls: variantCalls,
        total_calls: totCalls,
        avg_hit_pct: totPrompt > 0 ? round((totCr / totPrompt) * 100, 1) : 0,
        avg_tps: avgTps,
        avg_ttft_ms: totTtftN > 0 ? Math.round(totTtftSum / totTtftN) : null,
      },
      items: filtered,
    };
  }

  queryTools() {
    let syncSummary = {};
    try {
      syncSummary = JSON.parse(this.store.getMeta('last_sync_summary', '{}'));
    } catch {}
    return {
      tools: this.collector.getToolRadar(),
      engine: {
        mode: 'standalone_direct',
        db_path: this.store.dbPath,
        last_sync_at: Number(this.store.getMeta('last_sync_at', '0') || '0'),
        last_summary: syncSummary,
      },
    };
  }

  queryPricing(search = '') {
    const db = this.store.db;
    const usageMap = new Map();
    for (const r of db.prepare('SELECT model, COUNT(*) AS reqs, SUM(total_cost_usd) AS cost FROM request_logs GROUP BY model').all()) {
      usageMap.set(String(r.model).toLowerCase(), { reqs: Number(r.reqs || 0), cost_usd: Number(r.cost || 0) });
    }
    let where = '';
    const params = [];
    if (search && search.trim()) {
      const like = `%${search.trim()}%`;
      where = 'WHERE model_id LIKE ? OR display_name LIKE ?';
      params.push(like, like);
    }
    const rows = db.prepare(`SELECT * FROM model_pricing ${where}`).all(...params);
    const items = rows.map((r) => {
      const u = usageMap.get(String(r.model_id).toLowerCase()) || { reqs: 0, cost_usd: 0 };
      return {
        model_id: r.model_id,
        display_name: r.display_name,
        input_cost_per_million: round(r.input_cost_per_million, 4),
        output_cost_per_million: round(r.output_cost_per_million, 4),
        cache_read_cost_per_million: round(r.cache_read_cost_per_million, 4),
        cache_creation_cost_per_million: round(r.cache_creation_cost_per_million, 4),
        source: r.source,
        used_requests: u.reqs,
        used_cost_usd: round(u.cost_usd, 4),
      };
    });
    items.sort((a, b) => (b.used_cost_usd - a.used_cost_usd) || (b.used_requests - a.used_requests) || a.model_id.localeCompare(b.model_id));
    return { total: items.length, items };
  }

  upsertPricing(payload = {}) {
    const modelId = String(payload.model_id || '').trim();
    if (!modelId) throw new Error('model_id is required');
    const displayName = String(payload.display_name || modelId).trim();
    const inC = Math.max(0, Number(payload.input_cost_per_million || 0));
    const outC = Math.max(0, Number(payload.output_cost_per_million || 0));
    const crC = Math.max(0, Number(payload.cache_read_cost_per_million || 0));
    const ccC = Math.max(0, Number(payload.cache_creation_cost_per_million || 0));
    const now = Math.floor(Date.now() / 1000);

    this.store.db.prepare(`
      INSERT INTO model_pricing(
        model_id, display_name,
        input_cost_per_million, output_cost_per_million,
        cache_read_cost_per_million, cache_creation_cost_per_million,
        source, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'custom', ?)
      ON CONFLICT(model_id) DO UPDATE SET
        display_name = excluded.display_name,
        input_cost_per_million = excluded.input_cost_per_million,
        output_cost_per_million = excluded.output_cost_per_million,
        cache_read_cost_per_million = excluded.cache_read_cost_per_million,
        cache_creation_cost_per_million = excluded.cache_creation_cost_per_million,
        source = 'custom',
        updated_at = excluded.updated_at
    `).run(modelId, displayName, inC, outC, crC, ccC, now);

    return { ok: true, model_id: modelId };
  }

  exportCsv(rangeKey = '30d', appFilter = 'all', filters = {}) {
    return Buffer.concat([...this.csvChunks({ ...filters, rangeKey, appFilter })]);
  }

  *csvChunks(filters) {
    const db = this.store.db;
    const { where, params, orderSql } = this._logQuery(filters);
    const lines = [
      [
        '\ufeffTimestamp', 'App', 'Source', 'Model', 'Effort',
        'FreshInputTokens', 'CacheReadTokens', 'CacheCreateTokens',
        'OutputTokens', 'TotalTokens', 'TotalCostUSD', 'CacheSavingsUSD',
        'LatencyMs', 'SessionID',
      ].join(','),
    ];

    const rows = db.prepare(`
      SELECT created_at, app_type, provider_label, model, reasoning_effort,
             fresh_input_tokens, cache_read_tokens, cache_creation_tokens,
             output_tokens, total_tokens, total_cost_usd, cache_savings_usd,
             latency_ms, session_id, is_priced
      FROM request_logs ${where}
      ORDER BY ${orderSql}
    `).iterate(...params);

    for (const r of rows) {
      lines.push([
        csvCell(formatLocalTimestamp(Number(r.created_at || 0))),
        csvCell(r.app_type),
        csvCell(r.provider_label),
        csvCell(r.model),
        csvCell(r.reasoning_effort),
        csvCell(r.fresh_input_tokens),
        csvCell(r.cache_read_tokens),
        csvCell(r.cache_creation_tokens),
        csvCell(r.output_tokens),
        csvCell(r.total_tokens),
        r.is_priced === 0 ? '' : csvCell(Number(r.total_cost_usd || 0).toFixed(6)),
        r.is_priced === 0 ? '' : csvCell(Number(r.cache_savings_usd || 0).toFixed(6)),
        csvCell(r.latency_ms),
        csvCell(r.session_id),
      ].join(','));
      if (lines.length >= 512) {
        yield Buffer.from(lines.join('\r\n') + '\r\n');
        lines.length = 0;
      }
    }
    if (lines.length) yield Buffer.from(lines.join('\r\n'));
  }
}
