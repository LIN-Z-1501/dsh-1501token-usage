/**
 * DeepSeek Harness Web/Desktop Client entry for `dsh-1501token-usage`.
 *
 * - Registers a clean sidebar entry in `sidebar.footer.action` (order: -255, shortcut Alt+U)
 *   showing the 1501 telemetry glyph, localized label, and live today's spend badge
 * - Mounts a full-page overlay in `shell.overlay` hosting the self-contained dashboard iframe
 * - Live-syncs DSH host theme (dark/light) & locale (zh/en) into the dashboard via postMessage
 */
(function (root) {
  var loader = root.__ModuleLoader__;
  if (!loader || typeof loader.load !== 'function') return;

  loader.load({
    id: 'dsh-1501token-usage',
    factory: function (hostRequire) {
      var module = { exports: {} };
      var exports = module.exports;
      Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

      var React = (hostRequire && hostRequire('react')) || root.React || {};
      React = React.default || React;
      var h = React.createElement;
      var useState = React.useState;
      var useEffect = React.useEffect;
      var useRef = React.useRef;
      var useSyncExternalStore = React.useSyncExternalStore;

      var API_BASE = '/api/dsh-1501token-usage';
      var SIDEBAR_ORDER = -255;
      var STYLE_ID = 'dsh-1501token-usage-css';

      var CSS = [
        '.tu1501-side-entry{display:flex;align-items:center;gap:9px;width:100%;min-width:0;min-height:36px;padding:5px 10px 5px 8px;border:0;border-radius:9px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;flex:1 0 100%;transition:background 120ms ease,color 120ms ease}',
        '.tu1501-side-entry:hover{background:color-mix(in srgb,currentColor 7.5%,transparent)}',
        '.tu1501-side-entry:focus-visible{outline:2px solid #FF6B2C;outline-offset:2px}',
        '.tu1501-side-entry[aria-expanded="true"]{background:color-mix(in srgb,#FF6B2C 15%,transparent)}',
        '.tu1501-side-entry.is-rail{flex:0 0 auto;width:auto;padding:6px;justify-content:center}',
        '.tu1501-side-mark{display:grid;place-items:center;width:20px;height:20px;flex:none;transition:transform 180ms cubic-bezier(0.22,1,0.36,1)}',
        '.tu1501-side-entry:hover .tu1501-side-mark{transform:scale(1.07)}',
        '.tu1501-side-label{font-size:13px;font-weight:600;letter-spacing:0.02em;line-height:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
        '.tu1501-side-badge{margin-left:auto;flex:none;display:inline-flex;align-items:center;gap:5px;font-family:"JetBrains Mono","Cascadia Mono",Consolas,monospace;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1;opacity:0.72;transition:opacity 120ms ease,color 120ms ease}',
        '.tu1501-side-entry:hover .tu1501-side-badge{opacity:0.96}',
        '.tu1501-side-entry[aria-expanded="true"] .tu1501-side-badge{opacity:1;color:#FF6B2C}',
        '.tu1501-side-dot{width:6px;height:6px;border-radius:50%;background:#FF6B2C;box-shadow:0 0 8px rgba(255,107,44,0.75);flex:none}',
        '.tu1501-overlay{position:absolute;inset:var(--dsh-frame-top-clearance,0px) 0 0 0;z-index:13;isolation:isolate;pointer-events:auto;display:flex;flex-direction:column;background:#0A0B0D;overflow:hidden}',
        '.tu1501-overlay.is-light{background:#F4F6F9}',
        '.tu1501-iframe{width:100%;height:100%;border:0;display:block;flex:1;background:transparent}',
      ].join('\n');

      function detectHostTheme() {
        try {
          var html = document.documentElement;
          var body = document.body;
          if (
            (html && (html.hasAttribute('data-ds-dark-theme') || html.getAttribute('data-theme') === 'dark' || html.classList.contains('dark'))) ||
            (body && (body.hasAttribute('data-ds-dark-theme') || body.getAttribute('data-theme') === 'dark' || body.classList.contains('dark')))
          ) {
            return 'dark';
          }
          if (
            (html && (html.getAttribute('data-theme') === 'light' || html.classList.contains('light'))) ||
            (body && (body.getAttribute('data-theme') === 'light' || body.classList.contains('light')))
          ) {
            return 'light';
          }
          if (body && typeof getComputedStyle === 'function') {
            var bg = getComputedStyle(body).backgroundColor || '';
            var m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
            if (m) {
              var alpha = m[4] === undefined ? 1 : Number(m[4]);
              if (alpha > 0.1) {
                var lum = (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000;
                return lum < 128 ? 'dark' : 'light';
              }
            }
          }
          if (typeof window.matchMedia === 'function') {
            return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
          }
        } catch (e) {}
        return 'dark';
      }

      function detectHostLang(ctx) {
        try {
          var loc = ctx && typeof ctx.get === 'function' ? ctx.get('locale') : (ctx && ctx.locale);
          var candidate =
            (loc && (loc.current || loc.locale || loc.language || (typeof loc.get === 'function' ? loc.get() : ''))) ||
            (document.documentElement && document.documentElement.lang) ||
            navigator.language ||
            'zh';
          var low = String(candidate).toLowerCase();
          return low.startsWith('zh') ? 'zh' : 'en';
        } catch (e) {
          return 'zh';
        }
      }

      function renderMark() {
        return h('svg', { width: 18, height: 18, viewBox: '0 0 64 64', fill: 'none', 'aria-hidden': 'true' },
          h('rect', { width: 64, height: 64, rx: 16, fill: '#FF6B2C' }),
          h('rect', { x: 13, y: 34, width: 9, height: 17, rx: 2.5, fill: '#0B0D11' }),
          h('rect', { x: 27.5, y: 23, width: 9, height: 28, rx: 2.5, fill: '#0B0D11' }),
          h('rect', { x: 42, y: 13, width: 9, height: 38, rx: 2.5, fill: '#0B0D11' }),
        );
      }

      function createUiStore(ctx) {
        var state = {
          open: false,
          theme: detectHostTheme(),
          lang: detectHostLang(ctx),
          todayCostUsd: null,
          todayReqs: 0,
        };
        var listeners = new Set();

        function notify() {
          listeners.forEach(function (fn) {
            try { fn(); } catch (e) {}
          });
        }

        return {
          subscribe: function (fn) {
            listeners.add(fn);
            return function () { listeners.delete(fn); };
          },
          getSnapshot: function () { return state; },
          setState: function (patch) {
            var changed = false;
            var keys = Object.keys(patch);
            for (var i = 0; i < keys.length; i++) {
              var k = keys[i];
              if (state[k] !== patch[k]) { changed = true; break; }
            }
            if (!changed) return;
            state = Object.assign({}, state, patch);
            notify();
          },
          refreshBadge: function () {
            fetch(API_BASE + '/overview?range=today&app=all', { cache: 'no-store' })
              .then(function (r) { return r.ok ? r.json() : null; })
              .then(function (d) {
                if (!d || !d.summary) return;
                var nextCost = Number(d.summary.total_cost_usd || 0);
                var nextReqs = Number(d.summary.request_count || 0);
                if (state.todayCostUsd !== nextCost || state.todayReqs !== nextReqs) {
                  state = Object.assign({}, state, { todayCostUsd: nextCost, todayReqs: nextReqs });
                  notify();
                }
              })
              .catch(function () {});
          },
        };
      }

      function formatSidebarSpend(costUsd) {
        if (costUsd === null || costUsd === undefined) return '';
        try {
          var cur = localStorage.getItem('1501_currency') || 'USD';
          var fx = parseFloat(localStorage.getItem('1501_fx') || '7.25') || 7.25;
          var v = cur === 'CNY' ? costUsd * fx : costUsd;
          var sym = cur === 'CNY' ? '¥' : '$';
          return sym + (v >= 100 ? v.toFixed(1) : v.toFixed(2));
        } catch (e) {
          return '$' + Number(costUsd).toFixed(2);
        }
      }

      function apply(ctx) {
        var store = createUiStore(ctx);

        function openShell() {
          store.setState({
            open: true,
            theme: detectHostTheme(),
            lang: detectHostLang(ctx),
          });
          store.refreshBadge();
        }
        function closeShell() {
          store.setState({ open: false });
          store.refreshBadge();
        }
        function toggleOpen() {
          if (store.getSnapshot().open) closeShell();
          else openShell();
        }

        function mountEffects() {
          var styleEl = document.getElementById(STYLE_ID);
          if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = STYLE_ID;
            document.head.appendChild(styleEl);
          }
          if (styleEl.textContent !== CSS) styleEl.textContent = CSS;

          store.refreshBadge();
          var badgeTimer = setInterval(function () {
            if (document.visibilityState === 'visible') store.refreshBadge();
          }, 20000);

          var syncHostSignals = function () {
            store.setState({
              theme: detectHostTheme(),
              lang: detectHostLang(ctx),
            });
          };

          var mo = null;
          if (typeof MutationObserver === 'function') {
            mo = new MutationObserver(syncHostSignals);
            if (document.documentElement) {
              mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-ds-dark-theme', 'lang', 'style'] });
            }
            if (document.body) {
              mo.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-ds-dark-theme', 'style'] });
            }
          }

          var mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
          if (mq && mq.addEventListener) mq.addEventListener('change', syncHostSignals);

          var onKeyDown = function (e) {
            if (e.isComposing) return;
            if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'u' || e.key === 'U')) {
              e.preventDefault();
              toggleOpen();
            } else if (e.key === 'Escape' && store.getSnapshot().open) {
              closeShell();
            }
          };

          var onMessage = function (ev) {
            if (ev.origin !== window.location.origin) return;
            var data = ev.data;
            if (!data || typeof data !== 'object') return;
            if (data.type === 'dsh-1501token-usage:close') {
              closeShell();
            } else if (data.type === 'dsh-1501token-usage:theme-changed' && (data.theme === 'dark' || data.theme === 'light')) {
              store.setState({ theme: data.theme });
            } else if (data.type === 'dsh-1501token-usage:spend-update' && typeof data.todayCostUsd === 'number') {
              store.setState({ todayCostUsd: data.todayCostUsd });
            }
          };

          window.addEventListener('keydown', onKeyDown);
          window.addEventListener('message', onMessage);
          window.addEventListener('dsh-1501token-usage:open', openShell);
          window.addEventListener('dsh-1501token-usage:close', closeShell);

          return function () {
            clearInterval(badgeTimer);
            if (mo) mo.disconnect();
            if (mq && mq.removeEventListener) mq.removeEventListener('change', syncHostSignals);
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('message', onMessage);
            window.removeEventListener('dsh-1501token-usage:open', openShell);
            window.removeEventListener('dsh-1501token-usage:close', closeShell);
            styleEl && styleEl.remove();
          };
        }

        if (ctx && typeof ctx.effect === 'function') {
          ctx.effect(mountEffects, 'dsh-1501token-usage: client effects');
        } else {
          mountEffects();
        }

        function SideEntryComponent(props) {
          var wide = props && props.wide !== false;
          var snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
          var isZh = snap.lang === 'zh';
          var label = 'Token Usage';
          var spend = formatSidebarSpend(snap.todayCostUsd);
          var tip = isZh
            ? '1501 Token Usage · 跨工具用量、速度与指纹 (Alt+U)'
            : '1501 Token Usage · Multi-tool cost, speed & fingerprints (Alt+U)';

          return h('button', {
            type: 'button',
            className: ['tu1501-side-entry', wide ? 'is-wide' : 'is-rail', snap.open ? 'is-active' : ''].filter(Boolean).join(' '),
            title: tip,
            'aria-label': label,
            'aria-expanded': Boolean(snap.open),
            onClick: toggleOpen,
          },
            h('span', { className: 'tu1501-side-mark' }, renderMark()),
            wide ? h('span', { className: 'tu1501-side-label' }, label) : null,
            wide
              ? h('span', { className: 'tu1501-side-badge' },
                  snap.open ? h('span', { className: 'tu1501-side-dot' }) : null,
                  spend || 'Live',
                )
              : null,
          );
        }

        function OverlayHost() {
          var snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
          var iframeRef = useRef(null);
          var initialUrlRef = useRef(null);

          useEffect(function () {
            if (!snap.open) return;
            var frame = iframeRef.current;
            if (frame && frame.contentWindow) {
              try {
                frame.contentWindow.postMessage({
                  type: 'dsh-1501token-usage:host-sync',
                  theme: snap.theme,
                  lang: snap.lang,
                }, window.location.origin);
              } catch (e) {}
            }
          }, [snap.open, snap.theme, snap.lang]);

          if (!snap.open) {
            initialUrlRef.current = null;
            return null;
          }
          if (!initialUrlRef.current) {
            initialUrlRef.current = API_BASE + '/ui?embed=1&hostTheme=' + encodeURIComponent(snap.theme) + '&hostLang=' + encodeURIComponent(snap.lang);
          }

          return h('div', {
            className: 'tu1501-overlay' + (snap.theme === 'light' ? ' is-light' : ''),
            role: 'dialog',
            'aria-label': '1501 Token Usage',
          },
            h('iframe', {
              ref: iframeRef,
              className: 'tu1501-iframe',
              src: initialUrlRef.current,
              title: '1501 Token Usage Dashboard',
              onLoad: function () {
                var frame = iframeRef.current;
                if (frame && frame.contentWindow) {
                  try {
                    frame.contentWindow.postMessage({
                      type: 'dsh-1501token-usage:host-sync',
                      theme: store.getSnapshot().theme,
                      lang: store.getSnapshot().lang,
                    }, window.location.origin);
                  } catch (e) {}
                }
              },
            }),
          );
        }

        if (ctx && ctx.slots && typeof ctx.slots.inject === 'function' && typeof ctx.slots.register === 'function') {
          ctx.slots.inject('sidebar.footer.action', function () {
            return ctx.slots.register({
              name: 'sidebar.footer.action',
              id: 'token-usage-1501-entry',
              order: SIDEBAR_ORDER,
              label: '1501 Token Usage',
            }, SideEntryComponent);
          });

          ctx.slots.inject('shell.overlay', function () {
            return ctx.slots.register({
              name: 'shell.overlay',
              id: 'token-usage-1501-overlay',
              order: 9996,
            }, OverlayHost);
          });
        }
      }

      exports.name = 'dsh-1501token-usage';
      exports.inject = ['slots'];
      exports.apply = apply;
      return module.exports;
    },
  });
})(typeof window !== 'undefined' ? window : globalThis);
