/**
 * dsh-1501token-usage — Standalone Zero-Dependency Local AI Telemetry Collector (Node 24+ ESM)
 *
 * Pure local read-only telemetry engine using Node 24 built-ins (`node:sqlite`, `node:zlib`):
 * 1. Maintains local SQLite WAL store (`usage.db`) & auto-seeds built-in 286+ model pricing catalog.
 * 2. Direct read-only local log readers (never modifies or locks host tool files):
 *    - Antigravity (~/.gemini/antigravity + antigravity-cli transcripts & conversations/*.db protobuf)
 *    - Codex (~/.codex/sessions + archived_sessions JSONL with inclusive cache calibration)
 *    - DeepSeek Harness ($DSH_HOME/sessions or ~/.dsh/sessions Zstd JSONL)
 *    - Claude Code (~/.claude/projects JSONL with streaming chunk deduplication)
 *    - Grok Build (~/.grok/agent-host-daemon/sessions SQLite read-only activity probe)
 * 3. Cross-platform (Windows / macOS / Linux) 16-tool adapter registry for auto-discovery.
 * 4. Exact token semantics normalization, prompt-cache savings, decode speed (tok/s), TTFT,
 *    and backend model fingerprint / A-B canary variant detection.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const HOME = os.homedir();
export const PLATFORM = process.platform; // 'win32' | 'darwin' | 'linux'

export function getDshHome() {
  const envHome = process.env.DSH_HOME;
  if (typeof envHome === 'string' && envHome.trim().length > 0) {
    return envHome.trim();
  }
  return path.join(HOME, '.dsh');
}

function getAppDataRoots() {
  if (PLATFORM === 'win32') {
    const roaming = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
    const local = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
    return { roaming, local, config: roaming, share: local };
  }
  if (PLATFORM === 'darwin') {
    const appSupport = path.join(HOME, 'Library', 'Application Support');
    return { roaming: appSupport, local: appSupport, config: appSupport, share: path.join(HOME, '.local', 'share') };
  }
  const config = process.env.XDG_CONFIG_HOME || path.join(HOME, '.config');
  const share = process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share');
  return { roaming: config, local: share, config, share };
}

const ROOTS = getAppDataRoots();

function dedupePaths(list) {
  const out = [];
  const seen = new Set();
  for (const p of list) {
    if (!p) continue;
    const norm = path.normalize(p);
    const key = PLATFORM === 'win32' ? norm.toLowerCase() : norm;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(norm);
    }
  }
  return out;
}

export function getBuiltinPricingPath() {
  return path.resolve(__dirname, '..', 'assets', 'default_pricing.json');
}

function buildToolRegistry() {
  const dshHome = getDshHome();
  const vsCodeGlobalStorage = path.join(ROOTS.roaming, 'Code', 'User', 'globalStorage');

  return [
    // ── 4 Core Tools ──────────────────────────────────────────────────────
    {
      id: 'agy',
      name: 'Antigravity',
      short_name: 'AGY',
      vendor: 'Google DeepMind',
      category: 'core',
      accent: '#60A5FA',
      description: '本机直读脑区会话日志、后端模型指纹与真实生成速度',
      description_en: 'Reads local brain transcripts, backend model fingerprints & real decode speed',
      paths: dedupePaths([
        path.join(HOME, '.gemini', 'antigravity', 'brain'),
        path.join(HOME, '.gemini', 'antigravity-cli', 'brain'),
      ]),
      log_format: 'JSONL + Protobuf DB',
      direct_reader: true,
    },
    {
      id: 'codex',
      name: 'Codex',
      short_name: 'CDX',
      vendor: 'OpenAI',
      category: 'core',
      accent: '#34D399',
      description: '本机直读 Codex 会话与归档日志，自动校准缓存计费口径',
      description_en: 'Reads Codex session & archived logs with inclusive cache billing calibration',
      paths: dedupePaths([
        path.join(HOME, '.codex', 'sessions'),
        path.join(HOME, '.codex', 'archived_sessions'),
        path.join(HOME, '.codex'),
      ]),
      log_format: 'JSONL (rollout-*.jsonl)',
      direct_reader: true,
    },
    {
      id: 'dsh',
      name: 'DeepSeek Harness',
      short_name: 'DSH',
      vendor: 'DeepSeek',
      category: 'core',
      accent: '#818CF8',
      description: '本机直读 .dsh 压缩会话日志，解析模型指纹与流式输出速度',
      description_en: 'Reads compressed .dsh Zstd session logs for fingerprints & streaming speed',
      paths: dedupePaths([
        path.join(dshHome, 'sessions'),
        path.join(HOME, '.deepseek-harness'),
        path.join(ROOTS.local, 'DeepSeekHarness'),
      ]),
      log_format: 'Zstd JSONL (session.v4.jsonl.zstd)',
      direct_reader: true,
    },
    {
      id: 'grok',
      name: 'Grok Build',
      short_name: 'GRK',
      vendor: 'xAI',
      category: 'core',
      accent: '#F59E0B',
      description: '自动探测本地会话库（官方本地库暂未落盘精确 Token 字段）',
      description_en: 'Auto-detects local sessions (official SQLite does not persist token counts yet)',
      paths: dedupePaths([
        path.join(HOME, '.grok', 'agent-host-daemon', 'sessions'),
        path.join(HOME, '.grok'),
        path.join(ROOTS.roaming, 'Grok Bot'),
      ]),
      log_format: 'SQLite CAS (session.sqlite)',
      direct_reader: false,
    },
    // ── Additional Tools Auto-Detected on Machine ─────────────────────────
    {
      id: 'claude',
      name: 'Claude Code',
      short_name: 'CLD',
      vendor: 'Anthropic',
      category: 'detected',
      accent: '#E89268',
      description: '本机直读 ~/.claude/projects 会话 JSONL（流式分片自动去重）',
      description_en: 'Reads ~/.claude/projects JSONL directly with streaming chunk deduplication',
      paths: dedupePaths([
        path.join(HOME, '.claude', 'projects'),
        path.join(HOME, '.claude'),
      ]),
      log_format: 'JSONL (*.jsonl)',
      direct_reader: true,
    },
    {
      id: 'claude-desktop',
      name: 'Claude Desktop',
      short_name: 'CDS',
      vendor: 'Anthropic',
      category: 'detected',
      accent: '#D97757',
      description: '已检测到本地桌面端安装目录，预留会话读取适配器',
      description_en: 'Local desktop installation detected; session adapter reserved',
      paths: dedupePaths([
        path.join(ROOTS.local, 'Claude'),
        path.join(ROOTS.roaming, 'Claude'),
        path.join(HOME, 'Claude'),
      ]),
      log_format: 'Desktop Local Storage',
      direct_reader: false,
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      short_name: 'OPC',
      vendor: 'OpenCode',
      category: 'detected',
      accent: '#38BDF8',
      description: '已预留 SQLite 会话读取接口（~/.local/share/opencode）',
      description_en: 'Reserved SQLite session reader interface (~/.local/share/opencode)',
      paths: dedupePaths([
        path.join(HOME, '.local', 'share', 'opencode', 'opencode.db'),
        path.join(ROOTS.roaming, 'ai.opencode.desktop'),
      ]),
      log_format: 'SQLite (opencode.db)',
      direct_reader: false,
    },
    {
      id: 'cursor',
      name: 'Cursor',
      short_name: 'CUR',
      vendor: 'Anysphere',
      category: 'detected',
      accent: '#A78BFA',
      description: '已检测到本地安装目录，预留状态库解析适配器',
      description_en: 'Local Cursor directory detected; state DB adapter reserved',
      paths: dedupePaths([
        path.join(HOME, '.cursor'),
        path.join(ROOTS.roaming, 'Cursor'),
      ]),
      log_format: 'SQLite (state.vscdb)',
      direct_reader: false,
    },
    {
      id: 'workbuddy',
      name: 'WorkBuddy',
      short_name: 'WKB',
      vendor: 'WorkBuddy',
      category: 'detected',
      accent: '#2DD4BF',
      description: '已探测到本地项目目录，预留项目日志直读接口',
      description_en: 'Local WorkBuddy directory detected; project log adapter reserved',
      paths: dedupePaths([
        path.join(HOME, '.workbuddy', 'projects'),
        path.join(HOME, '.workbuddy'),
      ]),
      log_format: 'JSONL (*.jsonl)',
      direct_reader: false,
    },
    {
      id: 'zcode',
      name: 'ZCode',
      short_name: 'ZCD',
      vendor: 'ZCode',
      category: 'detected',
      accent: '#FB7185',
      description: '已探测到本地数据目录，预留 SQLite 直读接口',
      description_en: 'Local ZCode data directory detected; SQLite reader reserved',
      paths: dedupePaths([
        path.join(HOME, '.zcode', 'cli', 'db', 'db.sqlite'),
        path.join(HOME, '.zcode'),
      ]),
      log_format: 'SQLite (db.sqlite)',
      direct_reader: false,
    },
    // ── Reserved Standard Interfaces ──────────────────────────────────────
    {
      id: 'gemini-cli',
      name: 'Gemini CLI',
      short_name: 'GCL',
      vendor: 'Google',
      category: 'reserved',
      accent: '#4F8EF7',
      description: '预留标准接口：安装使用后自动扫描 chats/*.json',
      description_en: 'Reserved interface: auto-detects chats/*.json once installed',
      paths: dedupePaths([path.join(HOME, '.gemini', 'tmp')]),
      log_format: 'JSON (chats/*.json)',
      direct_reader: false,
    },
    {
      id: 'cline',
      name: 'Cline / Roo Code',
      short_name: 'CLN',
      vendor: 'VS Code Ext',
      category: 'reserved',
      accent: '#22C55E',
      description: '预留标准接口：自动扫描 VS Code 扩展任务统计',
      description_en: 'Reserved interface: auto-detects VS Code extension task logs',
      paths: dedupePaths([
        path.join(vsCodeGlobalStorage, 'saoudrizwan.claude-dev', 'tasks'),
        path.join(vsCodeGlobalStorage, 'rooveterinaryinc.roo-cline', 'tasks'),
      ]),
      log_format: 'JSON (api_conversation_history.json)',
      direct_reader: false,
    },
    {
      id: 'copilot',
      name: 'GitHub Copilot',
      short_name: 'CPL',
      vendor: 'GitHub',
      category: 'reserved',
      accent: '#94A3B8',
      description: '预留标准接口：支持 Copilot CLI / 扩展会话统计',
      description_en: 'Reserved interface: detects Copilot CLI & extension logs',
      paths: dedupePaths([
        path.join(HOME, '.copilot'),
        path.join(ROOTS.local, 'github-copilot'),
        path.join(ROOTS.config, 'github-copilot'),
      ]),
      log_format: 'JSONL (session logs)',
      direct_reader: false,
    },
    {
      id: 'windsurf',
      name: 'Windsurf',
      short_name: 'WDS',
      vendor: 'Codeium',
      category: 'reserved',
      accent: '#06B6D4',
      description: '预留标准接口：支持 Cascade 会话用量读取',
      description_en: 'Reserved interface: detects Windsurf Cascade session telemetry',
      paths: dedupePaths([
        path.join(HOME, '.codeium', 'windsurf'),
        path.join(ROOTS.roaming, 'Windsurf'),
      ]),
      log_format: 'Local Storage / Telemetry',
      direct_reader: false,
    },
    {
      id: 'aider',
      name: 'Aider',
      short_name: 'AID',
      vendor: 'Aider',
      category: 'reserved',
      accent: '#10B981',
      description: '预留标准接口：解析 .aider.analytics.jsonl 用量',
      description_en: 'Reserved interface: detects .aider.analytics.jsonl usage logs',
      paths: dedupePaths([
        path.join(HOME, '.aider.analytics.jsonl'),
        path.join(HOME, '.aider'),
      ]),
      log_format: 'JSONL (analytics)',
      direct_reader: false,
    },
    {
      id: 'openclaw',
      name: 'OpenClaw',
      short_name: 'OCW',
      vendor: 'OpenClaw',
      category: 'reserved',
      accent: '#F97316',
      description: '预留标准接口：解析 Agent 会话成本日志',
      description_en: 'Reserved interface: detects OpenClaw agent cost logs',
      paths: dedupePaths([path.join(HOME, '.openclaw')]),
      log_format: 'JSONL / SQLite',
      direct_reader: false,
    },
  ];
}

export const TOOL_REGISTRY = buildToolRegistry();
export const TOOL_MAP = Object.fromEntries(TOOL_REGISTRY.map((t) => [t.id, t]));

export function parseIsoTs(tsVal) {
  if (tsVal === null || tsVal === undefined) return Math.floor(Date.now() / 1000);
  if (typeof tsVal === 'number' && Number.isFinite(tsVal)) {
    let v = tsVal;
    if (v > 1e12) v /= 1000;
    return Math.floor(v);
  }
  const s = String(tsVal).trim();
  if (!s) return Math.floor(Date.now() / 1000);
  if (/^\d+$/.test(s)) {
    const v = Number(s);
    return v > 1e12 ? Math.floor(v / 1000) : Math.floor(v);
  }
  const ms = Date.parse(s);
  if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  return Math.floor(Date.now() / 1000);
}

export function inferReasoningEffort(model, explicit = '') {
  if (explicit && String(explicit).trim()) return String(explicit).trim().toLowerCase();
  const m = String(model || '').toLowerCase();
  for (const lvl of ['xhigh', 'high', 'medium', 'low', 'minimal']) {
    if (m.endsWith(`-${lvl}`) || m.includes(`-${lvl}-`)) return lvl;
  }
  return '';
}

const EFFORT_OR_MODE_TOKENS = new Set([
  'low', 'medium', 'med', 'high', 'xhigh', 'max', 'minimal', 'min',
  'fast', 'thinking', 'think', 'tiered', 'standard', 'default',
  'lightning', 'ultrafast', 'agy', 'cursor',
]);

export function canonicalModelId(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'unknown';
  let low = s.toLowerCase().replace(/\.+$/, '');
  if (low.includes('/')) low = low.slice(low.lastIndexOf('/') + 1);
  if (low.includes('gemini')) {
    if (low.includes('orchestrator')) {
      if (low.includes('neon')) return 'gemini-pro-orchestrator-neon';
      if (low.includes('argon')) return 'gemini-pro-orchestrator-argon';
      return 'gemini-pro-orchestrator';
    }
    if (low.includes('flash-worker')) return 'gemini-flash-worker';
    for (const fam of ['neon', 'helium', 'hydrogen', 'argon', 'carbon']) {
      if (low.includes(fam)) return `gemini-4-${fam}`;
    }
  }
  const claude = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[.-](\d{1,2})(?=-|$))?(?=-|$)/.exec(low);
  if (claude) {
    const [, family, major, minor] = claude;
    return `claude-${family}-${major}${minor ? '-' + minor : ''}`;
  }
  if (low.includes('gpt-6.3') || low.includes('gpt-6-3')) {
    if (low.includes('astra')) return 'gpt-6.3-astra';
  }
  if (low.includes('gpt-6.2') || low.includes('gpt-6-2')) {
    if (low.includes('astra')) return 'gpt-6.2-astra';
    if (low.includes('sol')) return 'gpt-6.2-sol';
  }
  if (low.includes('gpt-6.1') || low.includes('gpt-6-1')) {
    if (low.includes('terra')) return 'gpt-6.1-terra';
    if (low.includes('sol')) return 'gpt-6.1-sol';
  }
  if (low.includes('gpt-6-luna') || low.includes('gpt-6.0-luna')) return 'gpt-6-luna';
  if (low.includes('deepseek-v4.1-flash') || low === 'deepseek-flash') return 'deepseek-v4.1-flash';
  if (low.includes('deepseek-v4-flash')) return 'deepseek-v4-flash';
  if (low.includes('grok-4.7')) return 'grok-4.7';
  if (low.includes('grok-4.5')) return 'grok-4.5';
  for (const suf of ['-xhigh', '-high', '-medium', '-low', '-minimal', '-fast']) {
    if (low.endsWith(suf)) return low.slice(0, -suf.length);
  }
  return low;
}

export function isVariantFingerprint(canonicalId, fingerprint) {
  const fp = String(fingerprint || '').trim();
  const canon = String(canonicalId || '').trim();
  if (!fp || !canon || fp.toLowerCase() === 'unknown' || canon.toLowerCase() === 'unknown') return false;
  const lowFp = fp.toLowerCase().replace(/\.+$/, '');
  const lowCanon = canon.toLowerCase().replace(/\.+$/, '');
  if (lowFp === lowCanon || fp.includes(' ') || fp.includes('(')) return false;
  const short = lowFp.includes('/') ? lowFp.slice(lowFp.lastIndexOf('/') + 1) : lowFp;
  if (short === lowCanon) return false;
  const normShort = short.replace(/\./g, '-');
  const normCanon = lowCanon.replace(/\./g, '-');
  if (normShort === normCanon) return false;
  const cToks = new Set(normCanon.split(/[-_]/).filter(Boolean));
  const sToks = normShort.split(/[-_]/).filter(Boolean);
  if (sToks.every((t) => cToks.has(t))) return false;
  return sToks.some((t) => !cToks.has(t) && !EFFORT_OR_MODE_TOKENS.has(t));
}

export function computeCallSpeed(outputTokens, durationMs, ttftMs = 0) {
  const out = Number(outputTokens || 0);
  const dur = Number(durationMs || 0);
  const ttft = Number(ttftMs || 0);
  if (out <= 0 || dur <= 0 || dur > 86_400_000) return [null, null];
  const overall = Math.round((out * 1000.0 / dur) * 10) / 10;
  let decode = null;
  if (ttft > 0 && (dur - ttft) >= 50 && (ttft * 20) < (dur * 19)) {
    decode = Math.round((out * 1000.0 / (dur - ttft)) * 10) / 10;
  }
  return [decode !== null ? decode : overall, overall];
}

export function localDateStr(epochSec) {
  const d = new Date(epochSec * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function computeNormalizedTokens(rawInput, output, cacheRead, cacheCreation, semantics) {
  const ri = Math.max(0, Math.trunc(Number(rawInput) || 0));
  const out = Math.max(0, Math.trunc(Number(output) || 0));
  const cr = Math.max(0, Math.trunc(Number(cacheRead) || 0));
  const cc = Math.max(0, Math.trunc(Number(cacheCreation) || 0));
  const fresh = semantics === 1 ? Math.max(0, ri - cr) : ri;
  return [fresh, fresh + cr + cc + out];
}

// ── Compact Protobuf Wire Parser for Antigravity conversations/<cid>.db ─────

const AGY_MODEL_BLOB_RE = /(gemini-[0-9a-z.-]+|claude-[0-9a-z.-]+|gpt-[0-9a-z.-]+|swe-[0-9a-z.-]+)/g;
const AGY_IGNORE_MODELS = new Set(['gemini-code-assist', 'gemini-api', 'claude-code']);

function pbReadVarint(buf, pos) {
  let res = 0n;
  let shift = 0n;
  const n = buf.length;
  while (pos < n) {
    const b = buf[pos++];
    res |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      const num = res <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(res) : Number.MAX_SAFE_INTEGER;
      return [num, pos];
    }
    shift += 7n;
    if (shift > 63n) return [null, n];
  }
  return [null, n];
}

function pbParseDurationMs(chunk) {
  let p = 0;
  const n = chunk.length;
  let seconds = 0;
  let nanos = 0;
  while (p < n) {
    const [tag, p1] = pbReadVarint(chunk, p);
    p = p1;
    if (tag === null) break;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 0) {
      const [val, p2] = pbReadVarint(chunk, p);
      p = p2;
      if (val === null) break;
      if (field === 1) seconds = val;
      else if (field === 2) nanos = val;
    } else if (wire === 2) {
      const [ln, p2] = pbReadVarint(chunk, p);
      p = p2;
      if (ln === null || p + ln > n) break;
      p += ln;
    } else if (wire === 1) {
      p += 8;
    } else if (wire === 5) {
      p += 4;
    } else {
      break;
    }
  }
  const totalMs = Math.round(seconds * 1000 + nanos / 1_000_000);
  return totalMs > 0 && totalMs <= 86_400_000 ? totalMs : null;
}

function isPrintableAscii(str) {
  if (!str) return false;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 32 || c >= 127) return false;
  }
  return true;
}

function parseAgyGenMetadataBlob(blob) {
  const info = {};
  let pos = 0;
  const n = blob.length;
  let f1Chunk = null;

  while (pos < n) {
    const [tag, p1] = pbReadVarint(blob, pos);
    pos = p1;
    if (tag === null) break;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 0) {
      [, pos] = pbReadVarint(blob, pos);
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 2) {
      const [ln, p2] = pbReadVarint(blob, pos);
      pos = p2;
      if (ln === null || pos + ln > n) break;
      if (field === 1) {
        f1Chunk = blob.subarray(pos, pos + ln);
        break;
      }
      pos += ln;
    } else if (wire === 5) {
      pos += 4;
    } else {
      break;
    }
  }

  if (f1Chunk) {
    let p = 0;
    const fn = f1Chunk.length;
    while (p < fn) {
      const [tag, p1] = pbReadVarint(f1Chunk, p);
      p = p1;
      if (tag === null) break;
      const field = tag >>> 3;
      const wire = tag & 7;
      if (wire === 0) {
        [, p] = pbReadVarint(f1Chunk, p);
      } else if (wire === 1) {
        p += 8;
      } else if (wire === 2) {
        const [ln, p2] = pbReadVarint(f1Chunk, p);
        p = p2;
        if (ln === null || p + ln > fn) break;
        const chunk = f1Chunk.subarray(p, p + ln);
        p += ln;
        if (field === 11) {
          const v = pbParseDurationMs(chunk);
          if (v !== null) info.ttft_ms = v;
        } else if (field === 12) {
          const v = pbParseDurationMs(chunk);
          if (v !== null) info.stream_ms = v;
        } else if (field === 17) {
          let ep = 0;
          const en = chunk.length;
          while (ep < en) {
            const [etag, ep1] = pbReadVarint(chunk, ep);
            ep = ep1;
            if (etag === null) break;
            const ef = etag >>> 3;
            const ew = etag & 7;
            if (ew === 2) {
              const [eln, ep2] = pbReadVarint(chunk, ep);
              ep = ep2;
              if (eln === null || ep + eln > en) break;
              const echunk = chunk.subarray(ep, ep + eln);
              ep += eln;
              if (ef === 3 && echunk.toString('utf8').trim()) info.has_error = true;
            } else if (ew === 0) {
              [, ep] = pbReadVarint(chunk, ep);
            } else if (ew === 1) {
              ep += 8;
            } else if (ew === 5) {
              ep += 4;
            } else {
              break;
            }
          }
        } else if (field === 19) {
          const s = chunk.toString('utf8').trim().replace(/\.+$/, '');
          if (isPrintableAscii(s)) info.actual_model = s;
        } else if (field === 20) {
          let mp = 0;
          const mn = chunk.length;
          let mk = null;
          let mv = null;
          while (mp < mn) {
            const [mtag, mp1] = pbReadVarint(chunk, mp);
            mp = mp1;
            if (mtag === null) break;
            const mf = mtag >>> 3;
            const mw = mtag & 7;
            if (mw === 2) {
              const [mln, mp2] = pbReadVarint(chunk, mp);
              mp = mp2;
              if (mln === null || mp + mln > mn) break;
              const mchunk = chunk.subarray(mp, mp + mln);
              mp += mln;
              if (mf === 1) mk = mchunk.toString('utf8');
              else if (mf === 2) mv = mchunk.toString('utf8');
            } else if (mw === 0) {
              [, mp] = pbReadVarint(chunk, mp);
            } else if (mw === 1) {
              mp += 8;
            } else if (mw === 5) {
              mp += 4;
            } else {
              break;
            }
          }
          if (mk === 'last_step_index' && mv !== null) {
            const parsed = Number.parseInt(mv, 10);
            if (Number.isFinite(parsed)) info.last_step_index = parsed;
          }
        } else if (field === 4) {
          info.has_usage = true;
          let up = 0;
          const un = chunk.length;
          while (up < un) {
            const [utag, up1] = pbReadVarint(chunk, up);
            up = up1;
            if (utag === null) break;
            const uf = utag >>> 3;
            const uw = utag & 7;
            if (uw === 0) {
              const [uval, up2] = pbReadVarint(chunk, up);
              up = up2;
              if (uval === null) break;
              if (uf === 2) info.in_tokens = uval;
              else if (uf === 3) info.out_tokens = uval;
            } else if (uw === 2) {
              const [uln, up2] = pbReadVarint(chunk, up);
              up = up2;
              if (uln === null) break;
              up += uln;
            } else if (uw === 1) {
              up += 8;
            } else if (uw === 5) {
              up += 4;
            } else {
              break;
            }
          }
        }
      } else if (wire === 5) {
        p += 4;
      } else {
        break;
      }
    }
  }

  const ttftMs = info.ttft_ms || 0;
  const streamMs = info.stream_ms || 0;
  if (ttftMs || streamMs) info.duration_ms = ttftMs + streamMs;

  if (!info.actual_model) {
    const sample = (f1Chunk || blob.subarray(0, 4096)).toString('latin1');
    AGY_MODEL_BLOB_RE.lastIndex = 0;
    let m;
    while ((m = AGY_MODEL_BLOB_RE.exec(sample)) !== null) {
      const cand = m[1].trim().replace(/\.+$/, '');
      if (cand.length > 7 && !AGY_IGNORE_MODELS.has(cand.toLowerCase())) {
        info.actual_model = cand;
        break;
      }
    }
  }
  return info;
}

function loadAgyConvGenMetadata(convDbPath) {
  const empty = { by_next_step: new Map(), by_exact_step: new Map(), by_tokens: new Map() };
  if (!fs.existsSync(convDbPath)) return empty;
  let con;
  try {
    con = new DatabaseSync(convDbPath, { readOnly: true });
    con.exec('PRAGMA busy_timeout = 1500');
    const rows = con.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();
    con.close();
    con = null;

    for (const row of rows) {
      const raw = row.data;
      if (!raw) continue;
      const blob = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      const info = parseAgyGenMetadataBlob(blob);
      if (!info || Object.keys(info).length === 0) continue;
      if (info.last_step_index !== undefined) {
        empty.by_next_step.set(info.last_step_index + 1, info);
        empty.by_exact_step.set(info.last_step_index, info);
      }
      if (info.in_tokens !== undefined && info.out_tokens !== undefined) {
        const key = `${info.in_tokens}:${info.out_tokens}`;
        let bucket = empty.by_tokens.get(key);
        if (!bucket) {
          bucket = [];
          empty.by_tokens.set(key, bucket);
        }
        bucket.push(info);
      }
    }
    return empty;
  } catch {
    try { con?.close(); } catch {}
    return empty;
  }
}

// ── File System Walk Helpers ────────────────────────────────────────────────

function walkFiles(rootDir, matchFn, maxDepth = 6) {
  const results = [];
  if (!rootDir || !fs.existsSync(rootDir)) return results;
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && matchFn(entry.name, full)) {
        results.push(full);
      }
    }
  }
  walk(rootDir, 0);
  return results;
}

function decompressZstdBestEffort(filePath) {
  const raw = fs.readFileSync(filePath);
  if (raw.length === 0) return '';
  const chunks = [];
  let offset = 0;
  let truncated = false;
  while (offset < raw.length) {
    const slice = offset === 0 ? raw : raw.subarray(offset);
    try {
      const res = zlib.zstdDecompressSync(slice, { info: true });
      if (res.buffer && res.buffer.length > 0) chunks.push(res.buffer);
      const consumed = Number(res.engine?.bytesWritten || 0);
      if (consumed <= 0) break;
      offset += consumed;
    } catch {
      // An active writer can leave a partial trailing frame. Flush synchronously
      // without requiring an end marker, and consume only complete JSONL records.
      try {
        const partial = zlib.zstdDecompressSync(slice, {
          finishFlush: zlib.constants.ZSTD_e_flush,
        });
        if (partial.length > 0) chunks.push(partial);
      } catch {}
      truncated = true;
      break;
    }
  }
  if (chunks.length === 0) return '';
  const combined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
  if (truncated) {
    const lastNl = combined.lastIndexOf(10);
    return lastNl >= 0 ? combined.subarray(0, lastNl + 1).toString('utf8') : '';
  }
  return combined.toString('utf8');
}

// ── UsageStore (Node 24 node:sqlite WAL) ────────────────────────────────────

const CLAUDE_PRICE_ALIASES = new Map([
  ['claude-sonnet-4-5', 'claude-sonnet-4-5-20250929'],
  ['claude-opus-4-5', 'claude-opus-4-5-20251101'],
  ['claude-haiku-4-5', 'claude-haiku-4-5-20251001'],
  ['claude-sonnet-4', 'claude-sonnet-4-20250514'],
  ['claude-opus-4', 'claude-opus-4-20250514'],
  ['claude-opus-4-1', 'claude-opus-4-1-20250805'],
]);

export class UsageStore {
  constructor(dbPath, pricingFilePath = getBuiltinPricingPath()) {
    this.dbPath = dbPath;
    this.pricingFilePath = pricingFilePath;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this._initSchema();
  }

  close() {
    try {
      this.db?.close();
    } catch {}
  }

  _initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS request_logs (
        request_id TEXT PRIMARY KEY,
        app_type TEXT NOT NULL,
        provider_label TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL,
        fresh_input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        input_token_semantics INTEGER NOT NULL DEFAULT 2,
        input_cost_usd REAL NOT NULL DEFAULT 0,
        output_cost_usd REAL NOT NULL DEFAULT 0,
        cache_read_cost_usd REAL NOT NULL DEFAULT 0,
        cache_creation_cost_usd REAL NOT NULL DEFAULT 0,
        total_cost_usd REAL NOT NULL DEFAULT 0,
        cache_savings_usd REAL NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        ttft_ms INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        status_code INTEGER NOT NULL DEFAULT 0,
        has_error INTEGER NOT NULL DEFAULT 0,
        is_priced INTEGER,
        reasoning_effort TEXT NOT NULL DEFAULT '',
        request_model TEXT NOT NULL DEFAULT '',
        backend_fingerprint TEXT NOT NULL DEFAULT '',
        session_id TEXT NOT NULL DEFAULT '',
        data_source TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        local_date TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_req_created ON request_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_req_app_created ON request_logs(app_type, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_req_date_app ON request_logs(local_date, app_type);
      CREATE INDEX IF NOT EXISTS idx_req_model ON request_logs(model);
      CREATE INDEX IF NOT EXISTS idx_req_fp ON request_logs(backend_fingerprint);

      CREATE TABLE IF NOT EXISTS historical_daily_rollups (
        date TEXT NOT NULL,
        app_type TEXT NOT NULL,
        model TEXT NOT NULL,
        request_count INTEGER NOT NULL DEFAULT 0,
        fresh_input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        total_cost_usd REAL NOT NULL DEFAULT 0,
        cache_savings_usd REAL NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'rollup',
        PRIMARY KEY (date, app_type, model, source)
      );
      CREATE INDEX IF NOT EXISTS idx_hist_date ON historical_daily_rollups(date);

      CREATE TABLE IF NOT EXISTS model_pricing (
        model_id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        input_cost_per_million REAL NOT NULL DEFAULT 0,
        output_cost_per_million REAL NOT NULL DEFAULT 0,
        cache_read_cost_per_million REAL NOT NULL DEFAULT 0,
        cache_creation_cost_per_million REAL NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'builtin',
        updated_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS file_sync_state (
        file_path TEXT PRIMARY KEY,
        mtime_ns TEXT NOT NULL DEFAULT '0',
        file_size INTEGER NOT NULL DEFAULT 0,
        last_synced_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    const cols = new Set(
      this.db.prepare('PRAGMA table_info(request_logs)').all().map((r) => r.name),
    );
    const migrations = [
      ['has_error', 'INTEGER NOT NULL DEFAULT 0'],
      ['is_priced', 'INTEGER'],
      ['ttft_ms', 'INTEGER NOT NULL DEFAULT 0'],
      ['duration_ms', 'INTEGER NOT NULL DEFAULT 0'],
      ['request_model', "TEXT NOT NULL DEFAULT ''"],
      ['backend_fingerprint', "TEXT NOT NULL DEFAULT ''"],
    ];
    for (const [colName, colDef] of migrations) {
      if (!cols.has(colName)) {
        this.db.exec(`ALTER TABLE request_logs ADD COLUMN ${colName} ${colDef}`);
      }
    }
    this.seedBuiltinPricing();
    // Revisit available files once. Keep rows whose sources have been removed.
    if (!this.getMeta('usage_reconciliation_v1')) {
      this.db.exec('DELETE FROM file_sync_state');
      this.setMeta('usage_reconciliation_v1', '1');
    }
    if (!this.getMeta('dsh_zstd_multiframe_v1')) {
      this.db.exec("DELETE FROM file_sync_state WHERE file_path LIKE '%.jsonl.zstd'");
      this.setMeta('dsh_zstd_multiframe_v1', '1');
    }
  }

  seedBuiltinPricing() {
    if (!this.pricingFilePath || !fs.existsSync(this.pricingFilePath)) return 0;
    let catalog;
    try {
      catalog = JSON.parse(fs.readFileSync(this.pricingFilePath, 'utf8'));
    } catch {
      return 0;
    }
    if (!Array.isArray(catalog) || catalog.length === 0) return 0;
    const now = Math.floor(Date.now() / 1000);

    const stmt = this.db.prepare(`
      INSERT INTO model_pricing(
        model_id, display_name,
        input_cost_per_million, output_cost_per_million,
        cache_read_cost_per_million, cache_creation_cost_per_million,
        source, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'builtin', ?)
      ON CONFLICT(model_id) DO UPDATE SET
        display_name = excluded.display_name,
        input_cost_per_million = excluded.input_cost_per_million,
        output_cost_per_million = excluded.output_cost_per_million,
        cache_read_cost_per_million = excluded.cache_read_cost_per_million,
        cache_creation_cost_per_million = excluded.cache_creation_cost_per_million,
        source = 'builtin',
        updated_at = excluded.updated_at
      WHERE model_pricing.source != 'custom'
    `);

    this.db.exec('BEGIN');
    let count = 0;
    try {
      this.db.exec("UPDATE model_pricing SET source = 'builtin' WHERE source IN ('cc_switch', 'inferred')");
      for (const item of catalog) {
        if (!item || typeof item !== 'object' || !item.model_id) continue;
        stmt.run(
          String(item.model_id).trim(),
          String(item.display_name || item.model_id).trim(),
          Number(item.input_cost_per_million || 0),
          Number(item.output_cost_per_million || 0),
          Number(item.cache_read_cost_per_million || 0),
          Number(item.cache_creation_cost_per_million || 0),
          now,
        );
        count++;
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return count;
  }

  getMeta(key, defaultValue = '') {
    const row = this.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key);
    return row ? String(row.value) : defaultValue;
  }

  setMeta(key, value) {
    this.db.prepare(
      'INSERT INTO app_meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(key, String(value));
  }

  loadPricingMap() {
    const rows = this.db.prepare('SELECT * FROM model_pricing').all();
    const map = new Map();
    for (const r of rows) {
      map.set(String(r.model_id).toLowerCase(), { ...r });
    }
    return map;
  }

  resolvePricing(model, pricingMap) {
    const key = String(model || '').trim().toLowerCase();
    if (!key || key === 'unknown') return null;
    const tail = key.slice(key.lastIndexOf('/') + 1);
    for (const id of new Set([key, tail])) {
      if (pricingMap.has(id)) return pricingMap.get(id);
      const base = id.replace(/-(?:xhigh|high|medium|low|minimal|fast|tiered|\d{8}|\d{4}-\d{2}-\d{2})$/, '');
      if (pricingMap.has(base)) return pricingMap.get(base);
    }
    // Only alias known undated Claude releases to their dated catalog entries.
    const dated = CLAUDE_PRICE_ALIASES.get(tail);
    return dated ? pricingMap.get(dated) ?? null : null;
  }

  estimateCosts(model, freshInput, output, cacheRead, cacheCreate, pricingMap) {
    return this.costsAtRate(this.resolvePricing(model, pricingMap), freshInput, output, cacheRead, cacheCreate);
  }

  costsAtRate(p, freshInput, output, cacheRead, cacheCreate) {
    if (!p) return [0, 0, 0, 0, 0, 0];
    const inRate = Number(p.input_cost_per_million || 0);
    const outRate = Number(p.output_cost_per_million || 0);
    const crRate = Number(p.cache_read_cost_per_million || 0);
    const ccRate = Number(p.cache_creation_cost_per_million || 0);
    const ic = freshInput * inRate / 1_000_000;
    const oc = output * outRate / 1_000_000;
    const crc = cacheRead * crRate / 1_000_000;
    const ccc = cacheCreate * ccRate / 1_000_000;
    const tot = ic + oc + crc + ccc;
    const savings = Math.max(0, (cacheRead * inRate / 1_000_000) - crc);
    return [ic, oc, crc, ccc, tot, savings];
  }
}

// ── TelemetryCollector ──────────────────────────────────────────────────────

const COST_FIELDS = [
  'input_cost_usd', 'output_cost_usd', 'cache_read_cost_usd',
  'cache_creation_cost_usd', 'total_cost_usd', 'cache_savings_usd',
];
const REQUEST_FIELDS = [
  'request_id', 'app_type', 'provider_label', 'model',
  'fresh_input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_creation_tokens',
  'total_tokens', 'input_token_semantics', ...COST_FIELDS, 'is_priced',
  'latency_ms', 'ttft_ms', 'duration_ms', 'status_code', 'has_error',
  'reasoning_effort', 'request_model', 'backend_fingerprint', 'session_id',
  'data_source', 'created_at', 'local_date',
];
const INSERT_REQUEST = `INSERT INTO request_logs (${REQUEST_FIELDS.join(', ')})
  VALUES (${REQUEST_FIELDS.map(k => ':' + k).join(', ')})`;
const UPDATE_REQUEST = `UPDATE request_logs SET
  ${REQUEST_FIELDS.slice(1).map(k => k + ' = :' + k).join(', ')}
  WHERE request_id = :request_id`;

function cumulativeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  if (Number.isSafeInteger(usage.total_tokens) && usage.total_tokens > 0) return usage.total_tokens;
  if (Number.isSafeInteger(usage.input_tokens) && Number.isSafeInteger(usage.output_tokens)) {
    const total = usage.input_tokens + usage.output_tokens;
    return total > 0 ? total : null;
  }
  return null;
}

export class TelemetryCollector {
  constructor(store) {
    this.store = store;
  }

  syncAll(includeDirect = true) {
    const t0 = Date.now();
    const result = {
      started_at: Math.floor(t0 / 1000),
      mode: 'standalone_direct',
      direct_adapters: {},
      total_inserted: 0,
      total_updated: 0,
      total_removed: 0,
      errors: [],
    };

    if (includeDirect) {
      const pricingMap = this.store.loadPricingMap();
      const adapters = [
        ['agy', () => this._scanAntigravityDirect(pricingMap)],
        ['codex', () => this._scanCodexDirect(pricingMap)],
        ['dsh', () => this._scanDshDirect(pricingMap)],
        ['claude', () => this._scanClaudeDirect(pricingMap)],
      ];
      for (const [name, fn] of adapters) {
        try {
          const info = fn();
          result.direct_adapters[name] = info;
          result.total_inserted += Number(info.inserted || 0);
          result.total_updated += Number(info.updated || 0);
          result.total_removed += Number(info.removed || 0);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          result.direct_adapters[name] = { error: msg };
          result.errors.push(`${name} direct scan: ${msg}`);
        }
      }
    }

    const now = Math.floor(Date.now() / 1000);
    result.elapsed_ms = Date.now() - t0;
    result.synced_at = now;
    this.store.setMeta('last_sync_at', String(now));
    this.store.setMeta('last_sync_summary', JSON.stringify(result));
    return result;
  }

  computeWatchFingerprint() {
    const parts = [];
    const cutoffMs = Date.now() - 86_400_000;
    const dshHome = getDshHome();

    const agyRoots = [
      ['agy', path.join(HOME, '.gemini', 'antigravity', 'brain')],
      ['agyc', path.join(HOME, '.gemini', 'antigravity-cli', 'brain')],
    ];
    for (const [tag, brainRoot] of agyRoots) {
      if (!fs.existsSync(brainRoot)) continue;
      let latest = 0n;
      let totalSize = 0;
      let cnt = 0;
      try {
        for (const ent of fs.readdirSync(brainRoot, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue;
          const fp = path.join(brainRoot, ent.name, '.system_generated', 'logs', 'transcript_full.jsonl');
          try {
            const st = fs.statSync(fp, { bigint: true });
            if (Number(st.mtimeMs) >= cutoffMs) {
              cnt++;
              totalSize += Number(st.size);
              if (st.mtimeNs > latest) latest = st.mtimeNs;
            }
          } catch {}
        }
      } catch {}
      parts.push(`${tag}:${cnt}:${latest}:${totalSize}`);
    }

    const convsDir = path.join(HOME, '.gemini', 'antigravity', 'conversations');
    if (fs.existsSync(convsDir)) {
      let latest = 0n;
      let totalSize = 0;
      let cnt = 0;
      try {
        for (const ent of fs.readdirSync(convsDir, { withFileTypes: true })) {
          if (!ent.isFile() || !ent.name.endsWith('.db')) continue;
          try {
            const st = fs.statSync(path.join(convsDir, ent.name), { bigint: true });
            if (Number(st.mtimeMs) >= cutoffMs) {
              cnt++;
              totalSize += Number(st.size);
              if (st.mtimeNs > latest) latest = st.mtimeNs;
            }
          } catch {}
        }
      } catch {}
      parts.push(`agydb:${cnt}:${latest}:${totalSize}`);
    }

    const walkSpecs = [
      ['codex', path.join(HOME, '.codex', 'sessions'), (n) => n.endsWith('.jsonl')],
      ['codexa', path.join(HOME, '.codex', 'archived_sessions'), (n) => n.endsWith('.jsonl')],
      ['dsh', path.join(dshHome, 'sessions'), (n) => n.endsWith('.jsonl.zstd')],
      ['claude', path.join(HOME, '.claude', 'projects'), (n) => n.endsWith('.jsonl')],
    ];
    for (const [tag, root, pred] of walkSpecs) {
      if (!fs.existsSync(root)) continue;
      let latest = 0n;
      let totalSize = 0;
      let cnt = 0;
      for (const fp of walkFiles(root, pred, 5)) {
        try {
          const st = fs.statSync(fp, { bigint: true });
          if (Number(st.mtimeMs) >= cutoffMs) {
            cnt++;
            totalSize += Number(st.size);
            if (st.mtimeNs > latest) latest = st.mtimeNs;
          }
        } catch {}
      }
      parts.push(`${tag}:${cnt}:${latest}:${totalSize}`);
    }
    return parts.join('|');
  }

  _fileNeedsScan(filePath) {
    const st = fs.statSync(filePath, { bigint: true });
    const mtimeStr = st.mtimeNs.toString();
    const size = Number(st.size);
    const row = this.store.db.prepare('SELECT mtime_ns, file_size FROM file_sync_state WHERE file_path = ?').get(filePath);
    if (row && String(row.mtime_ns) === mtimeStr && Number(row.file_size) === size) {
      return [false, mtimeStr, size];
    }
    return [true, mtimeStr, size];
  }

  _markFileScanned(filePath, mtimeStr, size) {
    this.store.db.prepare(`
      INSERT INTO file_sync_state(file_path, mtime_ns, file_size, last_synced_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(file_path) DO UPDATE SET
        mtime_ns = excluded.mtime_ns,
        file_size = excluded.file_size,
        last_synced_at = excluded.last_synced_at
    `).run(filePath, String(mtimeStr), Number(size), Math.floor(Date.now() / 1000));
  }

  _request(pricingMap, {
    id, app, model, input, output, read, create, timestamp, session,
    requestModel = model, fingerprint = model, effort = '', duration = 0, ttft = 0,
    status = 0, failed = false,
  }) {
    const semantics = app === 'codex' ? 1 : 2;
    const [fresh, total] = computeNormalizedTokens(input, output, read, create, semantics);
    const price = this.store.resolvePricing(model, pricingMap);
    const costs = this.store.costsAtRate(price, fresh, output, read, create);
    return {
      request_id: id, app_type: app, provider_label: 'direct_local', model,
      fresh_input_tokens: fresh, output_tokens: output, cache_read_tokens: read,
      cache_creation_tokens: create, total_tokens: total, input_token_semantics: semantics,
      ...Object.fromEntries(COST_FIELDS.map((key, i) => [key, costs[i]])),
      is_priced: price ? 1 : 0,
      latency_ms: duration, ttft_ms: ttft, duration_ms: duration,
      status_code: status, has_error: Number(failed),
      reasoning_effort: inferReasoningEffort(model, effort), request_model: requestModel,
      backend_fingerprint: fingerprint, session_id: session, data_source: 'direct_local:' + app,
      created_at: timestamp, local_date: localDateStr(timestamp),
    };
  }

  _runBatch(counts, rows, duplicates = []) {
    if (!rows.length && !duplicates.length) return;
    const db = this.store.db;
    const find = db.prepare('SELECT * FROM request_logs WHERE request_id = ?');
    const insert = db.prepare(INSERT_REQUEST);
    const update = db.prepare(UPDATE_REQUEST);
    db.exec('BEGIN');
    try {
      for (const row of rows) {
        // A malformed usage counter must not roll back valid records from the same file.
        if (![row.output_tokens, row.cache_read_tokens, row.cache_creation_tokens, row.total_tokens]
          .every(n => Number.isSafeInteger(n) && n >= 0)) continue;
        const prev = find.get(row.request_id);
        if (!prev) {
          insert.run(row);
          counts.inserted++;
          continue;
        }
        if (prev.data_source !== row.data_source || prev.total_tokens > row.total_tokens) continue;
        // A replaced rollout can reuse ordinals. Never rewrite a different request.
        if (row.app_type === 'codex' && row.created_at !== prev.created_at) continue;
        const sameUsage = prev.fresh_input_tokens === row.fresh_input_tokens &&
          prev.output_tokens === row.output_tokens && prev.cache_read_tokens === row.cache_read_tokens &&
          prev.cache_creation_tokens === row.cache_creation_tokens;
        if (sameUsage) {
          // Preserve historical rates, including known costs from pre-migration stores.
          const legacyPrice = prev.is_priced === null && prev.total_cost_usd > 0 && row.is_priced;
          if (prev.model === row.model && (prev.is_priced === row.is_priced || legacyPrice)) {
            for (const key of COST_FIELDS) row[key] = prev[key];
          }
          row.created_at = prev.created_at;
          row.local_date = prev.local_date;
          if (row.app_type === 'claude') row.session_id = prev.session_id;
        }
        if (row.app_type === 'agy' && row.backend_fingerprint === row.model &&
            prev.backend_fingerprint && prev.backend_fingerprint !== prev.model) {
          row.backend_fingerprint = prev.backend_fingerprint;
        }
        if (!row.has_error) {
          for (const key of ['duration_ms', 'latency_ms', 'ttft_ms']) {
            if (!row[key]) row[key] = prev[key];
          }
        }
        if (REQUEST_FIELDS.some(key => prev[key] !== row[key])) {
          update.run(row);
          counts.updated++;
        }
      }
      if (duplicates.length) {
        // Match the legacy ordinal AND usage so a truncated source cannot erase unrelated history.
        const remove = db.prepare(`DELETE FROM request_logs WHERE request_id = ?
          AND data_source = 'direct_local:codex' AND is_priced IS NULL AND created_at = ?
          AND fresh_input_tokens = ? AND output_tokens = ? AND cache_read_tokens = ? AND cache_creation_tokens = ?`);
        for (const params of duplicates) counts.removed += Number(remove.run(...params).changes);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  _scanAntigravityDirect(pricingMap) {
    const roots = [
      path.join(HOME, '.gemini', 'antigravity'),
      path.join(HOME, '.gemini', 'antigravity-cli'),
    ];
    const entries = [];
    for (const root of roots) {
      const brain = path.join(root, 'brain');
      const convs = path.join(root, 'conversations');
      if (!fs.existsSync(brain)) continue;
      let dirs;
      try {
        dirs = fs.readdirSync(brain, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const fp = path.join(brain, d.name, '.system_generated', 'logs', 'transcript_full.jsonl');
        if (fs.existsSync(fp)) {
          entries.push([fp, path.join(convs, `${d.name}.db`), d.name]);
        }
      }
    }

    if (this.store.getMeta('agy_gen_meta_v2', '0') !== '1') {
      this.store.db.exec("DELETE FROM file_sync_state WHERE file_path LIKE '%transcript_full.jsonl'");
      this.store.setMeta('agy_gen_meta_v2', '1');
    }

    let filesScanned = 0;
    const counts = { inserted: 0, updated: 0, removed: 0 };
    for (const [fp, convDb, convId] of entries) {
      let st;
      let dbMtime = 0n;
      let dbSize = 0;
      try {
        st = fs.statSync(fp, { bigint: true });
        if (fs.existsSync(convDb)) {
          const dst = fs.statSync(convDb, { bigint: true });
          dbMtime = dst.mtimeNs;
          dbSize = Number(dst.size);
        }
      } catch {
        continue;
      }
      const combMtime = (st.mtimeNs ^ (dbMtime >> 1n)).toString();
      const combSize = Number(st.size) + dbSize;
      const prev = this.store.db.prepare('SELECT mtime_ns, file_size FROM file_sync_state WHERE file_path = ?').get(fp);
      if (prev && String(prev.mtime_ns) === combMtime && Number(prev.file_size) === combSize) continue;

      const gmData = loadAgyConvGenMetadata(convDb);
      const usedGm = new Set();
      const batch = [];
      let rawText;
      try {
        rawText = fs.readFileSync(fp, 'utf8');
      } catch {
        continue;
      }
      const lines = rawText.split(/\r?\n/);
      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx];
        if (!line.includes('output_tokens') && !line.includes('input_tokens')) continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        if (!obj || typeof obj !== 'object') continue;
        const inp = Math.trunc(Number(obj.input_tokens || 0));
        const out = Math.trunc(Number(obj.output_tokens || 0));
        const cr = Math.trunc(Number(obj.cache_read_tokens || 0));
        const cc = Math.trunc(Number(obj.cache_creation_tokens || 0));
        if (inp === 0 && out === 0 && cr === 0 && cc === 0) continue;

        const stepIdx = obj.step_index !== undefined && obj.step_index !== null ? obj.step_index : idx;
        let gmEntry = null;
        if (typeof stepIdx === 'number' && Number.isInteger(stepIdx)) {
          const cand1 = gmData.by_next_step.get(stepIdx);
          if (cand1 && !usedGm.has(cand1)) {
            if (!cand1.has_usage || (cand1.in_tokens === inp && cand1.out_tokens === out)) {
              gmEntry = cand1;
            }
          }
          if (!gmEntry) {
            const cand2 = gmData.by_exact_step.get(stepIdx);
            if (cand2 && !usedGm.has(cand2) && cand2.has_usage && cand2.in_tokens === inp && cand2.out_tokens === out) {
              gmEntry = cand2;
            }
          }
        }
        if (!gmEntry) {
          const bucket = gmData.by_tokens.get(`${inp}:${out}`);
          if (bucket && bucket.length > 0) {
            for (let bI = 0; bI < bucket.length; bI++) {
              if (!usedGm.has(bucket[bI])) {
                gmEntry = bucket.splice(bI, 1)[0];
                break;
              }
            }
          }
        }
        if (gmEntry) usedGm.add(gmEntry);

        const reqId = `agy:${convId}:${stepIdx}`;
        const model = String(obj.model || gmEntry?.actual_model || '').trim() || 'unknown';
        const backendFp = gmEntry?.actual_model || model;
        const httpCode = Number(obj.http_status ?? obj.http_status_code ?? obj.status_code);
        const status = Number.isInteger(httpCode) && httpCode >= 100 && httpCode <= 599 ? httpCode : 0;
        const isErr = Boolean(obj.error || obj.error_code || gmEntry?.has_error || status >= 400);
        const ttftMs = isErr ? 0 : Math.trunc(Number((gmEntry && gmEntry.ttft_ms) || 0));
        const durMs = isErr ? 0 : Math.trunc(Number((gmEntry && gmEntry.duration_ms) || 0));
        const ts = parseIsoTs(obj.created_at);
        batch.push(this._request(pricingMap, {
          id: reqId, app: 'agy', model, input: inp, output: out, read: cr, create: cc,
          timestamp: ts, session: convId, fingerprint: backendFp, duration: durMs, ttft: ttftMs,
          status, failed: isErr,
        }));
      }

      this._runBatch(counts, batch);
      this._markFileScanned(fp, combMtime, combSize);
      filesScanned++;
    }
    return { files_found: entries.length, files_scanned: filesScanned, ...counts };
  }

  _scanCodexDirect(pricingMap) {
    const files = [
      ...walkFiles(path.join(HOME, '.codex', 'sessions'), (n) => n.endsWith('.jsonl'), 5),
      ...walkFiles(path.join(HOME, '.codex', 'archived_sessions'), (n) => n.endsWith('.jsonl'), 5),
    ];
    if (this.store.getMeta('codex_speed_v2', '0') !== '1') {
      this.store.db.exec("DELETE FROM file_sync_state WHERE file_path LIKE '%rollout-%'");
      this.store.setMeta('codex_speed_v2', '1');
    }

    let filesScanned = 0;
    const counts = { inserted: 0, updated: 0, removed: 0 };
    const uuidRe = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/;

    for (const fp of files) {
      let needs, mtimeStr, size;
      try {
        [needs, mtimeStr, size] = this._fileNeedsScan(fp);
      } catch {
        continue;
      }
      if (!needs) continue;

      const base = path.basename(fp, '.jsonl');
      const mUuid = uuidRe.exec(base);
      const threadId = mUuid ? mUuid[1] : base;
      let currentModel = 'unknown';
      let currentEffort = '';
      let tokenEventSeq = 0;
      let lastSnapshot = null;
      const duplicates = [];
      let lastReqStartMs = 0;
      let firstRespMs = 0;
      const batch = [];

      let rawText;
      try {
        rawText = fs.readFileSync(fp, 'utf8');
      } catch {
        continue;
      }

      for (const line of rawText.split(/\r?\n/)) {
        if (
          !line.includes('token_count') &&
          !line.includes('session_meta') &&
          !line.includes('turn_context') &&
          !line.includes('task_started') &&
          !line.includes('tool_call_output') &&
          !line.includes('function_call_output') &&
          !line.includes('reasoning') &&
          !line.includes('agent_message')
        ) {
          continue;
        }
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        const t = obj.type;
        const payload = obj.payload;
        if (!payload || typeof payload !== 'object') continue;

        let evMs = 0;
        if (typeof obj.timestamp === 'string' && obj.timestamp) {
          const parsedMs = Date.parse(obj.timestamp);
          if (Number.isFinite(parsedMs)) evMs = parsedMs;
        }

        if (t === 'session_meta' || t === 'turn_context') {
          if (payload.model) currentModel = String(payload.model).trim() || 'unknown';
          if (payload.effort) currentEffort = String(payload.effort);
          if (t === 'turn_context' && evMs) {
            lastReqStartMs = evMs;
            firstRespMs = 0;
          }
          continue;
        }
        if (t === 'response_item') {
          const pt = payload.type;
          if ((pt === 'custom_tool_call_output' || pt === 'function_call_output') && evMs) {
            lastReqStartMs = evMs;
            firstRespMs = 0;
          } else if (
            (pt === 'reasoning' || pt === 'message' || pt === 'function_call' || pt === 'custom_tool_call') &&
            evMs && !firstRespMs
          ) {
            firstRespMs = evMs;
          }
          continue;
        }
        if (t === 'event_msg' && payload.type === 'task_started') {
          if (evMs) {
            lastReqStartMs = evMs;
            firstRespMs = 0;
          }
          continue;
        }
        if (t === 'event_msg' && payload.type === 'token_count') {
          const info = payload.info;
          const usage = info && typeof info === 'object' ? info.last_token_usage : null;
          if (!usage || typeof usage !== 'object') continue;
          const rawIn = Math.trunc(Number(usage.input_tokens || 0));
          const cr = Math.trunc(Number(usage.cached_input_tokens || 0));
          const cc = Math.trunc(Number(usage.cache_write_input_tokens || 0));
          const out = Math.trunc(Number(usage.output_tokens || 0));
          if (rawIn === 0 && out === 0) continue;

          // Keep the old raw event ordinal even for skipped snapshots. This
          // preserves IDs of later requests when upgrading an existing store.
          tokenEventSeq++;
          const reqId = `codex_session:thread-v1:${threadId}:${tokenEventSeq}`;
          const ts = evMs ? Math.floor(evMs / 1000) : parseIsoTs(obj.timestamp);
          const cumulative = cumulativeUsage(info.total_token_usage);
          // An equal total after a reset can still describe a different request.
          const snapshot = cumulative === null ? null : [cumulative, rawIn, out, cr, cc].join(':');
          const repeated = snapshot !== null && snapshot === lastSnapshot;
          lastSnapshot = snapshot;
          if (repeated) {
            duplicates.push([reqId, ts, Math.max(0, rawIn - cr), out, cr, cc]);
            continue;
          }
          let durMs = 0;
          let ttftMs = 0;
          if (evMs && lastReqStartMs && evMs > lastReqStartMs) {
            const dCand = evMs - lastReqStartMs;
            if (dCand >= 200 && dCand <= 300_000) {
              durMs = dCand;
              if (firstRespMs && lastReqStartMs < firstRespMs && firstRespMs < evMs) {
                ttftMs = firstRespMs - lastReqStartMs;
              }
            }
          }
          if (evMs) {
            lastReqStartMs = evMs;
            firstRespMs = 0;
          }

          batch.push(this._request(pricingMap, {
            id: reqId, app: 'codex', model: currentModel, input: rawIn, output: out,
            read: cr, create: cc, timestamp: ts, session: threadId, effort: currentEffort,
            duration: durMs, ttft: ttftMs,
          }));
        }
      }

      this._runBatch(counts, batch, duplicates);
      this._markFileScanned(fp, mtimeStr, size);
      filesScanned++;
    }
    return { files_found: files.length, files_scanned: filesScanned, ...counts };
  }

  _scanDshDirect(pricingMap) {
    if (typeof zlib.zstdDecompressSync !== 'function') {
      return { files_found: 0, files_scanned: 0, inserted: 0, skipped: 'zstd_unavailable_in_node' };
    }
    const root = path.join(getDshHome(), 'sessions');
    const files = walkFiles(root, (n) => n.endsWith('.jsonl.zstd'), 5);
    let filesScanned = 0;
    const counts = { inserted: 0, updated: 0, removed: 0 };

    const cutoffRow = this.store.db.prepare("SELECT MAX(date) AS d FROM historical_daily_rollups WHERE app_type = 'dsh'").get();
    const rollupCutoff = cutoffRow && cutoffRow.d ? String(cutoffRow.d) : '';
    const cutoffEpoch = rollupCutoff ? Math.floor(Date.parse(`${rollupCutoff}T00:00:00`) / 1000) || 0 : 0;

    for (const fp of files) {
      let needs, mtimeStr, size;
      try {
        [needs, mtimeStr, size] = this._fileNeedsScan(fp);
      } catch {
        continue;
      }
      if (!needs) continue;
      if (cutoffEpoch && Number(BigInt(mtimeStr) / 1_000_000_000n) < cutoffEpoch) {
        this._markFileScanned(fp, mtimeStr, size);
        continue;
      }

      let sessionId = path.basename(path.dirname(fp));
      let currentModel = 'unknown';
      let currentEffort = '';
      let lastStepStartMs = 0;
      const batch = [];

      let text;
      try {
        text = decompressZstdBestEffort(fp);
      } catch {
        continue;
      }
      if (!text) continue;

      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        if (
          !line.includes('"model/selection"') &&
          !line.includes('"assistant/message"') &&
          !line.includes('"step/start"') &&
          !line.includes('"session"')
        ) {
          continue;
        }
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        const t = obj.type;
        if (t === 'session' && obj.id) {
          sessionId = String(obj.id);
          continue;
        }
        if (t === 'step/start') {
          if (obj.time) lastStepStartMs = Math.trunc(Number(obj.time));
          continue;
        }
        const data = obj.data;
        if (!data || typeof data !== 'object') continue;
        if (t === 'model/selection') {
          if (data.model) currentModel = String(data.model).trim() || 'unknown';
          if (data.reasoningEffort) currentEffort = String(data.reasoningEffort);
          continue;
        }
        if (t === 'assistant/message') {
          const usage = data.usage;
          if (!usage || typeof usage !== 'object') continue;
          const inp = Math.trunc(Number(usage.inputTokens ?? usage.input_tokens ?? 0));
          const out = Math.trunc(Number(usage.outputTokens ?? usage.output_tokens ?? 0));
          const cr = Math.trunc(Number(usage.cacheReadTokens ?? usage.cache_read_tokens ?? 0));
          const cc = Math.trunc(Number(
            usage.cacheCreationTokens ?? usage.cacheWriteTokens ?? usage.cache_creation_tokens ?? 0,
          ));
          if (inp === 0 && out === 0 && cr === 0 && cc === 0) continue;

          const msg = data.message && typeof data.message === 'object' ? data.message : {};
          const msgId = String(msg.id || '');
          if (!msgId) continue;

          const msgTimeMs = Math.trunc(Number(obj.time || 0));
          const ts = parseIsoTs(msgTimeMs);
          const ldate = localDateStr(ts);
          if (rollupCutoff && ldate <= rollupCutoff) continue;

          let respModel = currentModel;
          let firstChunkMs = 0;
          let lastChunkMs = msgTimeMs;
          const stream = data.stream;
          if (Array.isArray(stream)) {
            for (const cw of stream) {
              if (cw && typeof cw === 'object') {
                const ct = cw.time || cw.time0;
                if (ct && !firstChunkMs) firstChunkMs = Math.trunc(Number(ct));
              }
            }
            for (let i = stream.length - 1; i >= 0; i--) {
              const cw = stream[i];
              if (cw && typeof cw === 'object') {
                const ct = cw.time;
                if (ct && Math.trunc(Number(ct)) > lastChunkMs) lastChunkMs = Math.trunc(Number(ct));
                const ck = cw.chunk;
                if (ck && typeof ck === 'object' && ck.type === 'finish') {
                  const rs = ck.replayState;
                  const resp = rs && typeof rs === 'object' ? rs.response : null;
                  if (resp && typeof resp === 'object' && resp.model) {
                    respModel = String(resp.model);
                  }
                  break;
                }
              }
            }
          }

          let durMs = 0;
          let ttftMs = 0;
          if (lastStepStartMs > 0 && lastChunkMs > lastStepStartMs) {
            const dCand = lastChunkMs - lastStepStartMs;
            if (dCand > 0 && dCand < 600_000) {
              durMs = dCand;
              if (firstChunkMs > lastStepStartMs && firstChunkMs < lastChunkMs) {
                ttftMs = firstChunkMs - lastStepStartMs;
              }
            }
          }

          const reqId = `dsh:${msgId}`;
          batch.push(this._request(pricingMap, {
            id: reqId, app: 'dsh', model: respModel, input: inp, output: out,
            read: cr, create: cc, timestamp: ts, session: sessionId, requestModel: currentModel,
            effort: currentEffort, duration: durMs, ttft: ttftMs,
          }));
        }
      }

      this._runBatch(counts, batch);
      this._markFileScanned(fp, mtimeStr, size);
      filesScanned++;
    }
    return { files_found: files.length, files_scanned: filesScanned, ...counts };
  }

  _scanClaudeDirect(pricingMap) {
    const root = path.join(HOME, '.claude', 'projects');
    const files = walkFiles(root, (n) => n.endsWith('.jsonl'), 5);
    let filesScanned = 0;
    const counts = { inserted: 0, updated: 0, removed: 0 };

    const cutoffRow = this.store.db.prepare(
      "SELECT MAX(date) AS d FROM historical_daily_rollups WHERE app_type IN ('claude', 'claude-desktop')",
    ).get();
    const rollupCutoff = cutoffRow && cutoffRow.d ? String(cutoffRow.d) : '';

    for (const fp of files) {
      let needs, mtimeStr, size;
      try {
        [needs, mtimeStr, size] = this._fileNeedsScan(fp);
      } catch {
        continue;
      }
      if (!needs) continue;

      const sessionId = path.basename(fp, '.jsonl');
      const byMsgId = new Map();
      let rawText;
      try {
        rawText = fs.readFileSync(fp, 'utf8');
      } catch {
        continue;
      }
      const lines = rawText.split(/\r?\n/);
      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx];
        if (!line.includes('"usage"')) continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        const msg = obj.message;
        if (!msg || typeof msg !== 'object') continue;
        const usage = msg.usage;
        if (!usage || typeof usage !== 'object') continue;
        const inp = Math.trunc(Number(usage.input_tokens || 0));
        const out = Math.trunc(Number(usage.output_tokens || 0));
        const cr = Math.trunc(Number(usage.cache_read_input_tokens || 0));
        const cc = Math.trunc(Number(usage.cache_creation_input_tokens || 0));
        if (inp === 0 && out === 0 && cr === 0 && cc === 0) continue;

        const ts = parseIsoTs(obj.timestamp);
        const ldate = localDateStr(ts);
        if (rollupCutoff && ldate <= rollupCutoff) continue;

        const msgId = String(msg.id || obj.uuid || `${sessionId}:${idx}`);
        const reqId = `claude_direct:${msgId}`;
        const model = String(msg.model || '').trim() || 'unknown';
        const row = this._request(pricingMap, {
          id: reqId, app: 'claude', model, input: inp, output: out,
          read: cr, create: cc, timestamp: ts, session: sessionId,
        });
        const prev = byMsgId.get(msgId);
        if (!prev || row.total_tokens >= prev.total_tokens) byMsgId.set(msgId, row);
      }

      this._runBatch(counts, Array.from(byMsgId.values()));
      this._markFileScanned(fp, mtimeStr, size);
      filesScanned++;
    }
    return { files_found: files.length, files_scanned: filesScanned, ...counts };
  }

  inspectGrokSessions() {
    const sdir = path.join(HOME, '.grok', 'agent-host-daemon', 'sessions');
    let sessionCount = 0;
    let latestTs = null;
    const installed = fs.existsSync(sdir);
    if (installed) {
      try {
        for (const ent of fs.readdirSync(sdir, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue;
          try {
            const st = fs.statSync(path.join(sdir, ent.name, 'session.sqlite'));
            if (!st.isFile()) continue;
            sessionCount++;
            latestTs = Math.max(latestTs ?? 0, Math.floor(st.mtimeMs / 1000));
          } catch {}
        }
      } catch {}
    }
    return { installed, session_count: sessionCount, latest_ts: latestTs };
  }

  getToolRadar() {
    const grokInfo = this.inspectGrokSessions();
    const reqStats = new Map();
    for (const r of this.store.db.prepare(`
      SELECT app_type,
             COUNT(*) AS reqs,
             SUM(total_tokens) AS tokens,
             SUM(total_cost_usd) AS cost_usd,
             MAX(created_at) AS last_active
      FROM request_logs
      GROUP BY app_type
    `).all()) {
      reqStats.set(r.app_type, r);
    }

    const histStats = new Map();
    for (const r of this.store.db.prepare(`
      SELECT app_type,
             SUM(request_count) AS reqs,
             SUM(total_tokens) AS tokens,
             SUM(total_cost_usd) AS cost_usd,
             MAX(date) AS last_date
      FROM historical_daily_rollups
      WHERE NOT EXISTS (
        SELECT 1 FROM request_logs r
        WHERE r.local_date = historical_daily_rollups.date
          AND r.app_type = historical_daily_rollups.app_type
      )
      GROUP BY app_type
    `).all()) {
      histStats.set(r.app_type, r);
    }

    return TOOL_REGISTRY.map((tool) => {
      const matchedPath = tool.paths.find((p) => fs.existsSync(p)) || '';
      let installed = Boolean(matchedPath);
      const rs = reqStats.get(tool.id) || {};
      const hs = histStats.get(tool.id) || {};
      const totalReqs = Number(rs.reqs || 0) + Number(hs.reqs || 0);
      const totalTokens = Number(rs.tokens || 0) + Number(hs.tokens || 0);
      const totalCost = Number(rs.cost_usd || 0) + Number(hs.cost_usd || 0);
      let lastActive = rs.last_active || null;
      let extra = {};

      if (tool.id === 'grok') {
        extra = grokInfo;
        if (grokInfo.installed) {
          installed = true;
          lastActive = grokInfo.latest_ts;
        }
      }

      let status = 'reserved';
      if (totalReqs > 0 && tool.direct_reader) status = 'active_direct';
      else if (totalReqs > 0) status = 'active_synced';
      else if (tool.id === 'grok' && grokInfo.session_count > 0) status = 'session_only';
      else if (installed) status = 'detected_idle';

      return {
        id: tool.id,
        name: tool.name,
        short_name: tool.short_name,
        vendor: tool.vendor,
        category: tool.category,
        accent: tool.accent,
        description: tool.description,
        description_en: tool.description_en,
        log_format: tool.log_format,
        installed,
        detected_path: matchedPath || tool.paths[0] || '',
        direct_reader: tool.direct_reader,
        status,
        total_requests: totalReqs,
        total_tokens: totalTokens,
        total_cost_usd: Math.round(totalCost * 10000) / 10000,
        last_active: lastActive,
        last_hist_date: hs.last_date || null,
        extra,
      };
    });
  }
}
