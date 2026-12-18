// turn-stats-bar 状态栏注入器（CDP 方案）
// 连接 Codex 桌面应用（需以 --remote-debugging-port=9222 启动），
// 在输入框上方注入一条单行中文状态栏，数据按“当前对话”读 rollout 文件，
// 不依赖 MCP widget，避免空白块与串线程。
import { readFileSync, readdirSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { execFile } from "node:child_process";
import path from "node:path";
import os from "node:os";

const CDP_PORT = process.env.TURN_STATS_CDP_PORT || "9224";
const HOST = `127.0.0.1:${CDP_PORT}`;
const POLL_MS = 2500;
const CODE_HOME = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const RATE_CARD_PATH = path.join(
  CODE_HOME,
  "codex-usage-tracker",
  "kernel-v1",
  "rate-card.json",
);
const SESSION_ROOTS = [
  path.join(CODE_HOME, "sessions"),
  path.join(CODE_HOME, "archived_sessions"),
];
const DEFAULT_MODEL = process.env.TURN_STATS_MODEL || "deepseek-v4-flash";

// ---------- 页面注入脚本（幂等，随 tick 重发） ----------
const INSTALL_SCRIPT = String.raw`
(function () {
  var VERSION = 61;
  if (window.__catStatuslineInstalled) {
    if (window.__catStatuslineVersion === VERSION) {
      try { window.__catStatuslineEnsure && window.__catStatuslineEnsure(); } catch (e) {}
      return;
    }
    try { if (window.__catStatuslineObserver) window.__catStatuslineObserver.disconnect(); } catch (e) {}
    try { if (window.__catStatuslineTpsObs) { window.__catStatuslineTpsObs.disconnect(); window.__catStatuslineTpsObs = null; } } catch (e) {}
    window.__lastStatuslineTps = null;
    window.__catStatuslineLastSampleAt = null;
    if (window.__catStatuslinePosTimer) { clearInterval(window.__catStatuslinePosTimer); window.__catStatuslinePosTimer = null; }
    var old = document.getElementById('cat-statusline');
    if (old) old.remove();
    var oldStyle = document.getElementById('cat-statusline-style');
    if (oldStyle) oldStyle.remove();
  }
  window.__catStatuslineVersion = VERSION;
  window.__catStatuslineInstalled = true;

  function ensureStyle() {
    if (document.getElementById('cat-statusline-style')) return;
    var st = document.createElement('style');
    st.id = 'cat-statusline-style';
    st.textContent =
      '#cat-statusline{position:fixed;left:12px;right:12px;bottom:6px;display:flex;align-items:center;padding:3px 12px 5px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Cascadia Mono",monospace;line-height:1.55;color:var(--color-token-text-secondary,#9aa1aa);white-space:nowrap;overflow:hidden;background:var(--color-token-bg-primary,#ffffff);border:1px solid color-mix(in srgb,var(--color-token-border,rgba(128,128,128,.28)) 55%,transparent);border-bottom:none;border-radius:10px 10px 0 0;user-select:none;z-index:2147483000;transition:bottom .12s ease}' + '#cat-statusline.csl-embedded{box-shadow:none}' + '#cat-statusline #cat-statusline-text{flex:1;min-width:0;overflow:hidden;display:flex;align-items:center;justify-content:space-between}' +
      '#cat-statusline .csl-off{opacity:.55}' +
      '#cat-statusline .csl-seg{display:inline-flex;align-items:baseline;gap:3px}' +
      '#cat-statusline.csl-incard{background:none;border:0;border-radius:0;box-shadow:none;backdrop-filter:none;z-index:auto}' + '#cat-statusline .csl-ico{opacity:.7;display:inline-flex;align-items:center}' + '#cat-statusline .csl-ico svg{display:block}' +
      '#cat-statusline .csl-lbl{opacity:.5;font-size:.92em}' +
      '#cat-statusline .csl-val{font-weight:600;color:var(--color-token-text-primary,#e6e8eb)}' +
      '#cat-statusline .csl-dot{opacity:.4;margin:0 7px}' +
      '#cat-statusline .csl-model .csl-val{color:#7fb8ff}' + '#cat-statusline .csl-tps.mid .csl-val{color:#4ade80}' + '#cat-statusline .csl-tps.fast .csl-val{color:#7fb8ff}' + '#cat-statusline .csl-tps.vfast .csl-val{color:#b8a8ff}' +
      '#cat-statusline .csl-ctx .csl-val{color:#4ade80}' +
      '#cat-statusline .csl-warn .csl-val{color:#f0b429}' +
      '#cat-statusline .csl-danger .csl-val{color:#ff6b6b}' +
      
      '#cat-statusline .csl-tools .csl-val{color:#7bd4a8}' + '#cat-statusline .csl-sub{opacity:.55;font-size:.92em;margin-left:3px}' + '#cat-statusline .csl-ctxbar{display:inline-block;width:44px;height:4px;margin-left:4px;background:rgba(128,128,128,.25);border-radius:2px;overflow:hidden;vertical-align:middle}' + '#cat-statusline .csl-ctxbar > span{display:block;height:100%;background:#4ade80;border-radius:2px;transition:width .4s ease}' + '#cat-statusline .csl-warn .csl-ctxbar > span{background:#f0b429}' + '#cat-statusline .csl-danger .csl-ctxbar > span{background:#ff6b6b}' + '#cat-statusline .csl-fail{color:#ff6b6b;font-weight:700;margin-left:4px;font-size:.92em}' +
      '#cat-statusline.csl-clip .csl-gear{-webkit-mask-image:none;mask-image:none}' + '#cat-statusline.csl-clip #cat-statusline-text{-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 26px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 26px),transparent)}' + '#cat-statusline .csl-gear{cursor:pointer;opacity:.75;margin-left:8px;font-size:16px;padding:4px 6px;border-radius:6px;line-height:1;min-width:28px;min-height:24px;display:inline-flex;align-items:center;justify-content:center}' +
      '#cat-statusline .csl-gear:hover{opacity:1}' +
      '#cat-statusline-settings{position:fixed;right:16px;bottom:110px;z-index:2147483001;background:var(--color-token-bg-primary,#ffffff);border:1px solid color-mix(in srgb,var(--color-token-border,rgba(128,128,128,.4)) 70%,transparent);border-radius:12px;padding:6px;box-shadow:0 12px 36px rgba(0,0,0,.22);width:236px;font-size:12px}' +
      '#cat-statusline-settings .csl-panel-title{display:flex;align-items:center;justify-content:space-between;font-weight:600;padding:8px 10px 10px;color:var(--color-token-text-primary,#1d1f24);border-bottom:1px solid color-mix(in srgb,var(--color-token-border,rgba(128,128,128,.3)) 50%,transparent);margin-bottom:4px}' +
      '#cat-statusline-settings .csl-close{background:transparent;border:none;color:var(--color-token-text-secondary,#9aa1aa);font-size:15px;line-height:1;cursor:pointer;padding:2px 4px;border-radius:4px}' +
      '#cat-statusline-settings .csl-close:hover{color:var(--color-token-text-primary,#1d1f24);background:rgba(128,128,128,.12)}' +
      '#cat-statusline-settings .csl-row{display:flex;align-items:center;gap:9px;padding:7px 10px;border-radius:7px;cursor:pointer;color:var(--color-token-text-primary,#1d1f24)}' +
      '#cat-statusline-settings .csl-row:hover{background:color-mix(in srgb,var(--color-token-border,rgba(128,128,128,.28)) 30%,transparent)}' +
      '#cat-statusline-settings .csl-row-icon{width:20px;display:inline-flex;align-items:center;justify-content:center;flex:none}' +
      '#cat-statusline-settings .csl-row-icon.csl-mono{font-family:ui-monospace,Menlo,monospace;font-size:10px;opacity:.6}' +
      '#cat-statusline-settings .csl-row-name{flex:1}' +
      '#cat-statusline-settings .csl-sep{height:1px;margin:4px 8px;background:color-mix(in srgb,var(--color-token-border,rgba(128,128,128,.3)) 50%,transparent)}' +
      '#cat-statusline-settings .csl-switch{margin-left:auto;position:relative;display:inline-block;width:30px;height:17px;flex:none}' +
      '#cat-statusline-settings .csl-switch input{appearance:none;-webkit-appearance:none;position:absolute;inset:0;width:100%;height:100%;margin:0;border-radius:9px;background:rgba(128,128,128,.35);transition:background .2s;cursor:pointer}' +
      '#cat-statusline-settings .csl-switch input:checked{background:#2c6ecb}' +
      '#cat-statusline-settings .csl-switch input::after{content:"";position:absolute;left:2px;top:2px;width:13px;height:13px;border-radius:50%;background:#fff;transition:transform .2s;box-shadow:0 1px 2px rgba(0,0,0,.25)}' +
      '#cat-statusline-settings .csl-switch input:checked::after{transform:translateX(13px)}' +
      '#cat-statusline-settings .csl-num{width:52px;background:transparent;border:1px solid rgba(128,128,128,.4);border-radius:6px;color:var(--color-token-text-primary,#1d1f24);padding:3px 6px;margin-left:auto;font-family:inherit}' +
      '#cat-statusline-settings .csl-sel{background:transparent;border:1px solid rgba(128,128,128,.4);border-radius:6px;color:var(--color-token-text-primary,#1d1f24);padding:3px 6px;margin-left:auto;font-family:inherit}';
    (document.head || document.documentElement).appendChild(st);
  }

  // 输入框可见容器：contenteditable 优先（切对话后 .ProseMirror 可能是 0x0 隐藏旧节点），
  // 再向上找明显圆角的祖先。rect 无效的候选一律排除，找不到返回 null（贴窗口底，绝不飞出视口）。
  function composerBox() {
    var candidates = document.querySelectorAll('[contenteditable="true"], .ProseMirror');
    var editor = null;
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      var r = el.getBoundingClientRect();
      if (r.width > 200 && r.height >= 20 && r.top >= 0 && r.bottom <= window.innerHeight + 60) { editor = el; break; }
    }
    if (!editor) return null;
    var walk = editor;
    for (var j = 0; walk && j < 8; j++, walk = walk.parentElement) {
      try {
        var cs = getComputedStyle(walk);
        var r2 = walk.getBoundingClientRect();
        if (parseFloat(cs.borderRadius) >= 10 && r2.width > 300 && r2.height > 40 && r2.top >= 0) return walk;
      } catch (e) {}
    }
    return editor;
  }

  function composerHost() {
    var pm = document.querySelector('.ProseMirror');
    if (pm) {
      var f = pm.closest('form');
      if (f) return f;
      var p = pm.parentElement;
      for (var i = 0; p && i < 6; i++, p = p.parentElement) {
        if (p.querySelector && p.querySelector('button[class*="size-token-button-compose"]')) return p;
      }
    }
    var send = document.querySelector('button[class*="size-token-button-compose"]');
    if (send) {
      var c = send.closest('form') || send.parentElement;
      return c;
    }
    return null;
  }

  // 输入卡片：圆角 >= 18 的可见祖先（ComposerLayoutRoot）
  function composerCard() {
    // Codex 切对话后保留隐藏的预渲染输入框实例（实测 3 个中仅 1 个可见），
    // 必须先筛可见实例再向上找卡片，否则隐藏实例 rect 全零导致圆角路径全失败
    var pm = [...document.querySelectorAll('.ProseMirror')].find(function (e) {
      try { var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; } catch (err) { return false; }
    });
    // 新版 DOM 里，最近的圆角祖先可能是 ComposerLayoutInput，
    // 它不包含参数行；这里优先锚定稳定的 ComposerLayoutRoot，
    // 避免旧逻辑把“卡片”误判成输入区，导致状态栏退回 body 兜底。
    var root = pm && pm.closest('[class*="ComposerLayoutRoot"]');
    if (root) {
      try {
        var rr = root.getBoundingClientRect();
        if (rr.width > 300 && rr.height > 40 && rr.top >= 0) return root;
      } catch (err) {}
    }
    var el = pm;
    for (var i = 0; el && i < 10; i++, el = el.parentElement) {
      try {
        var cs = getComputedStyle(el);
        var r = el.getBoundingClientRect();
        if (parseFloat(cs.borderRadius) >= 18 && r.width > 300 && r.height > 40 && r.top >= 0) return el;
      } catch (e) {}
    }
    // 兜底：圆角路径失败（新版/缩放/主题）时，从发送按钮向上找带 grid 定位类的
    // 单元格（col-start-3 row-start-2），其父元素即 Footer grid 容器（实测该层级
    // closest('form') 命中的是按钮小容器、rect 全零且无 row-start-2，不可用）
    var send = [...document.querySelectorAll('button[class*="size-token-button-compose"]')].find(function (b) {
      try { var r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; } catch (err) { return false; }
    });
    var g = send;
    while (g && g.parentElement) {
      var cls = (g.className || '').toString();
      if (cls.indexOf('col-start-') >= 0 && cls.indexOf('row-start-') >= 0) return g.parentElement;
      g = g.parentElement;
    }
    return null;
  }

  // 卡片内锚点：参数行所在的 grid 单元格。用 grid 定位类名（col-start-* row-start-*）
  // 做确定性锚点——按元素高度猜祖先会在布局变化时命中错误容器（实测踩坑）
  function paramRow() {
    // 完全 card 化：隐藏输入框实例也有自己的"完全访问"按钮，全局按钮搜索可能命中
    // 隐藏实例，其 grid 祖先不在可见 Footer 内，contains 校验失败导致回退窗口底部。
    // 一律在 composerCard（Footer grid）内按确定性定位类找：
    // 1) 左参数行单元格 col-start-1 row-start-2（文档钦定锚点）
    // 2) 发送按钮向上找任意 grid 单元格（两端单元格同一 grid，跨列 append 均安全）
    var card = composerCard();
    if (!card) return null;
    var cell = card.querySelector('[class*="col-start-1"][class*="row-start-2"]');
    if (cell) return cell;
    var send = [...card.querySelectorAll('button[class*="size-token-button-compose"]')].find(function (b) {
      try { var r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; } catch (err) { return false; }
    });
    var g = send;
    while (g && g.parentElement && g !== card) {
      var c2 = (g.className || '').toString();
      if (c2.indexOf('col-start-') >= 0 && c2.indexOf('row-start-') >= 0) return g;
      g = g.parentElement;
    }
    return null;
  }

  function ensure() {
    var node = document.getElementById('cat-statusline');
    if (!node) {
      node = document.createElement('div');
      node.id = 'cat-statusline';
      var txt = document.createElement('span');
      txt.id = 'cat-statusline-text';
      node.appendChild(txt);
    } else if (!document.getElementById('cat-statusline-text')) {
      // React 重渲染可能只删 text 子元素而不删 node（实测导致 update 静默失败、
      // 状态栏冻结在占位文案）——补建后再由下一次 update 填充
      var txt2 = document.createElement('span');
      txt2.id = 'cat-statusline-text';
      node.insertBefore(txt2, node.firstChild);
    }
    // 对话切换即时通知：页面侧一检测到 convId 变化就发标记，注入器立刻刷新
    var cur = resolveConvId();
    if (cur !== window.__catStatuslineLastConv) {
      window.__catStatuslineLastConv = cur;
      try { console.log('__catStatuslineRefresh'); } catch (e) {}
    }
    // in-card 形态（zcode v80 同款机制）：条挂输入卡片内部参数行之后自占一行，
    // position:static 跟随文档流、背景/边框/阴影全抹掉（卡片样式即条样式）；
    // React 重渲染删掉就重插（observer + 1.5s 定时兜底），锚点对比避免反复重排
    var card = composerCard();
    var row = paramRow();
    if (card && row && card.contains(row)) {
      // grid 布局正规的新开一行：条作为 grid 容器（Footer）的直接子元素 append 到末尾，
      // grid-column: 1 / -1 横跨全部列自占一整行——不挤占原有 item 的位置；
      // 破坏布局的是 insertBefore 挤占中间序列位置，append 末尾 + 跨列声明是安全的。
      // 被删即重插：observer + 1.5s 定时兜底。
      var gridEl = row.closest('[class*="ComposerLayoutFooter"]') || row.parentElement.parentElement;
      if (node.parentElement !== gridEl) gridEl.appendChild(node);
      node.style.gridColumn = '1 / -1';
      node.style.position = 'static';
      node.style.boxSizing = 'border-box';
      node.style.background = 'none';
      node.style.border = '0';
      node.style.borderRadius = '0';
      node.style.boxShadow = 'none';
      node.style.backdropFilter = 'none';
      node.style.padding = '1px 12px 3px';
      // 条宽锁定 = 参数行单元格宽度（面板内容区实际宽度，layout-mechanism 钦定）：
      // 条内容只影响自身内部收缩，不再反向参与轨道撑定——否则"内容变宽→装不下→
      // 隐次数→变窄→又装下→恢复"的反馈回路导致分级收缩来回振荡（实测显形）
      // 锚 = grid 容器宽度（面板决定，与条内容无关；左单元格仅 94px 是轨道
      // 按内容分配的结果，跨列条实际占满整行，不能拿它锁）
      // min-content 归零：grid item 默认 min-size 为内容 min-content，会把容器
      // 撑到内容宽（面板缩窄后溢出出横向滚动条，实测 min-width 736 溢出 8px）。
      // min-width:0 让条不撑容器；width:100% 占满轨道和——面板缩窄时条跟随缩，
      // 由分级收缩自适应，振荡与溢出同时消除（锁固定 px 方案废弃）
      node.style.width = '100%';
      node.style.minWidth = '0';
      node.style.maxWidth = 'none';
      node.classList.add('csl-incard');
    } else {
      // 兜底（宿主改版/无卡片）：胶囊条 fixed 横跨窗口底部
      if (node.parentElement !== document.body) document.body.appendChild(node);
      node.style.position = 'fixed';
      node.style.left = '12px';
      node.style.right = '12px';
      node.style.width = 'auto';
      node.style.bottom = '6px';
      node.style.borderRadius = '10px';
      node.style.border = '';
      node.style.background = '';
      node.style.padding = '3px 12px 5px';
      node.classList.remove('csl-incard');
    }
    node.style.display = 'flex';
    node.style.alignItems = 'center';
    node.style.zIndex = node.classList.contains('csl-incard') ? 'auto' : '2147483000';
  }

  window.__catStatuslineEnsure = ensure;
  if (!window.__catStatuslinePosTimer) {
    window.__catStatuslinePosTimer = setInterval(function () { try { ensure(); } catch (e) {} }, 1500);
  }
  // 帧级宽度跟随：面板尺寸一变立即重设条宽（width 取参数行 rect，见 ensure）
  if (!window.__catStatuslineResizeObserver || window.__catStatuslineResizeObserverVersion !== VERSION) {
    if (window.__catStatuslineResizeObserver) { try { window.__catStatuslineResizeObserver.disconnect(); } catch (e) {} }
    try {
      window.__catStatuslineResizeObserver = new ResizeObserver(function () { try { ensure(); } catch (e) {} });
      window.__catStatuslineResizeObserverVersion = VERSION;
      var card0 = composerCard();
      if (card0) window.__catStatuslineResizeObserver.observe(card0);
      window.__catStatuslineResizeObserver.observe(document.documentElement);
    } catch (e) {}
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function cslConf() {
    var d = { show: { tps: 1, turn: 1, session: 1, ctx: 1, tools: 1, today: 1 }, fontSize: 12, fmt: 'cn' };
    try {
      var c = JSON.parse(localStorage.getItem('cat-statusline-config') || '{}');
      if (c.show) for (var k in d.show) if (k in c.show) d.show[k] = !!c.show[k];
      if (c.fontSize) d.fontSize = Math.min(18, Math.max(9, parseInt(c.fontSize, 10) || 12));
      if (c.fmt) d.fmt = c.fmt === "cn" ? "cn" : "k";
    } catch (e) {}
    return d;
  }

  function calSvg() {
    var day = new Date().getDate();
    return '<svg viewBox="0 0 24 24" width="13" height="13">'
      + '<rect x="1" y="1" width="22" height="22" rx="4" fill="#f6f7f9" stroke="#c9ccd1" stroke-width="1.5"/>'
      + '<rect x="1" y="1" width="22" height="8" rx="4" fill="#ff5c5c"/>'
      + '<rect x="1" y="5" width="22" height="4" fill="#ff5c5c"/>'
      + '<text x="12" y="19" text-anchor="middle" font-size="11" font-weight="600" fill="#2a2c33" font-family="-apple-system,BlinkMacSystemFont,sans-serif">' + day + '</text>'
      + '</svg>';
  }
  var CSL_ITEMS = [
    ['tps', '生成速度', '⚡'],
    ['turn', '本轮', '💬'],
    ['session', '会话累计', '🗨'],
    ['ctx', '上下文', '▓'],
    ['tools', '工具调用', '🔧'],
    ['today', '今日合计', null],   // 日历 SVG 动态生成
  ];

  function toggleSettings() {
    var old = document.getElementById('cat-statusline-settings');
    if (old) { old.remove(); return; }
    var conf = cslConf();
    var html = '<div class="csl-panel-title">状态栏显示设置<button type="button" class="csl-close" data-done="1">×</button></div>';
    for (var i = 0; i < CSL_ITEMS.length; i++) {
      var it = CSL_ITEMS[i];
      var iconHtml = it[2] === null ? calSvg() : escapeHtml(it[2]);
      html += '<label class="csl-row"><span class="csl-row-icon">' + iconHtml + '</span>'
        + '<span class="csl-row-name">' + it[1] + '</span>'
        + '<span class="csl-switch"><input type="checkbox" data-k="' + it[0] + '"' + (conf.show[it[0]] ? ' checked' : '') + '/></span>'
        + '</label>';
    }
    html += '<div class="csl-sep"></div>';
    html += '<label class="csl-row"><span class="csl-row-icon csl-mono">Aa</span>'
      + '<span class="csl-row-name">字号</span>'
      + '<input class="csl-num" type="number" min="9" max="18" value="' + conf.fontSize + '" data-fs="1"/></label>';
    html += '<label class="csl-row"><span class="csl-row-icon csl-mono">123</span>'
      + '<span class="csl-row-name">数字格式</span>'
      + '<select class="csl-sel" data-fmt="1"><option value="k"' + (conf.fmt !== "cn" ? " selected" : "") + '>k / M</option><option value="cn"' + (conf.fmt === "cn" ? " selected" : "") + '>万 / 亿</option></select></label>';
    var panel = document.createElement('div');
    panel.id = 'cat-statusline-settings';
    panel.innerHTML = html;
    document.body.appendChild(panel);
    panel.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || !t.getAttribute) return;
      var c = cslConf();
      if (t.getAttribute('data-fs') !== null) {
        c.fontSize = Math.min(18, Math.max(9, parseInt(t.value, 10) || 12));
      } else if (t.getAttribute('data-fmt') !== null) {
        c.fmt = t.value === "cn" ? "cn" : "k";
      } else if (t.getAttribute('data-k')) {
        c.show[t.getAttribute('data-k')] = t.checked;
      } else { return; }
      localStorage.setItem('cat-statusline-config', JSON.stringify(c));
      try { window.__catStatuslineUpdate(window.__catStatuslineParts || [], window.__catStatuslineLastConvId); } catch (err) {}
    });
    panel.addEventListener('click', function (e) {
      if (e.target && e.target.getAttribute && e.target.getAttribute('data-done')) panel.remove();
    });
  }

  window.__catStatuslineUpdate = function (parts, convId) {
    var node = document.getElementById('cat-statusline');
    if (!node) return;
    if (convId != null && resolveConvId() !== convId) return;
    window.__catStatuslineParts = parts;
    window.__catStatuslineLastConvId = convId;
    var txt = document.getElementById('cat-statusline-text');
    if (!txt) {
      txt = document.createElement('span');
      txt.id = 'cat-statusline-text';
      node.insertBefore(txt, node.firstChild);
    }
    var conf = cslConf();
    node.style.fontSize = conf.fontSize + 'px';
    var arr = Array.isArray(parts) ? parts : [];
    var html = '';
    for (var i = 0; i < arr.length; i++) {
      var p = arr[i];
      if (!p || (p.key !== 'wait' && !conf.show[p.key])) continue;
      html += '<span class="csl-seg ' + (p.cls || '') + (p.tier ? ' ' + p.tier : '') + '" data-k="' + (p.key || '') + '"' + (p.detail && !p.tip ? ' title="' + escapeHtml(p.detail) + '"' : '') + '>'
        + (p.icon ? '<span class="csl-ico">' + (p.icon.indexOf('<svg') === 0 ? p.icon : escapeHtml(p.icon)) + '</span>' : '')
        + (p.label ? '<span class="csl-lbl">' + escapeHtml(p.label) + '</span>' : '')
        + '<span class="csl-val">' + escapeHtml(p.text) + '</span>'
        + (p.sub ? '<span class="csl-sub">' + escapeHtml(p.sub) + '</span>' : '')
        + (p.fail ? '<span class="csl-fail">🔴' + escapeHtml(p.fail) + '</span>' : '')
        + (p.bar !== undefined && p.bar !== null ? '<span class="csl-ctxbar"><span style="width:' + p.bar + '%"></span></span>' : '')
        + '</span>'
        + '<span class="csl-dot" data-dot="' + (p.key || '') + '">·</span>';
    }
    html += '<span class="csl-gear" title="显示设置">⚙</span>';
    txt.innerHTML = html;
    var gear = txt.querySelector('.csl-gear');
    if (gear) gear.onclick = toggleSettings;
    // 分级收缩 + 贪心恢复（zcode v66 思路）：装不下先隐次数/失败标，再按优先级隐整格；
    // 已收状态下若明显装得下则逐级放回（数字变小/窗口变宽后自适应恢复）。
    // 首测延迟一帧：innerHTML 写入后字体/布局未稳定，立即测会误判（实测踩坑）。
    try {
      var fitOnce = function () {
        var fits = function () { return txt.scrollWidth <= txt.clientWidth + 8; };
        var setSubs = function (show) {
          var subs = txt.querySelectorAll('.csl-sub, .csl-fail');
          for (var i = 0; i < subs.length; i++) subs[i].style.display = show ? '' : 'none';
        };
        var setDot = function (key, show) {
          var dt = txt.querySelector('.csl-dot[data-dot="' + key + '"]');
          if (dt) dt.style.display = show ? '' : 'none';
        };
        var setSeg = function (key, show) {
          var el = txt.querySelector('.csl-seg[data-k="' + key + '"]');
          if (el) el.style.display = show ? '' : 'none';
          setDot(key, show);
        };
        // 从全显开始贪心收缩
        for (var i = 0; i < arr.length; i++) setSeg(arr[i].key, true);
        setSubs(true);
        if (fits()) { node.classList.remove('csl-clip'); return true; }
        setSubs(false);
        if (fits()) { node.classList.remove('csl-clip'); return true; }
        var hideOrder = ['today', 'tps', 'session', 'turn'];
        for (var h = 0; h < hideOrder.length; h++) {
          setSeg(hideOrder[h], false);
          if (fits()) { node.classList.remove('csl-clip'); return true; }
        }
        node.classList.add('csl-clip');
        return false;
      };
      var fitGreedy = function () {
        // 已收状态先尝试恢复：明显宽裕（差 60px 以上）才重跑贪心，避免抖动
        var anyHidden = txt.querySelector('.csl-seg[data-k][style*="none"], .csl-dot[data-dot][style*="none"]');
        if (anyHidden && txt.scrollWidth < txt.clientWidth - 60) {
          if (fitOnce()) return;
        }
        fitOnce();
      };
      fitGreedy();
      requestAnimationFrame(function () { fitGreedy(); });   // 布局稳定后重测
    } catch (e) {}
    try { if (window.__cttKey && typeof window.__cttRender === 'function') window.__cttRender(window.__cttKey); } catch (e) {}
  };
  window.__catStatuslineSetOffline = function (off) {
    var node = document.getElementById('cat-statusline');
    if (node) node.classList.toggle('csl-off', !!off);
  };

  // ---------- 悬停明细浮层（zcode 自绘 tooltip 同款机制：document 级、fixed、随数据重画） ----------
  if (!document.getElementById('cat-statusline-tip')) {
    var tipEl = document.createElement('div');
    tipEl.id = 'cat-statusline-tip';
    document.body.appendChild(tipEl);
  }
  if (!document.getElementById('cat-statusline-tip-style')) {
    var tipSt = document.createElement('style');
    tipSt.id = 'cat-statusline-tip-style';
    tipSt.textContent = '#cat-statusline-tip{position:fixed;display:none;z-index:2147483647;min-width:250px;max-width:340px;background:var(--color-token-bg-primary,#fff);border:1px solid color-mix(in srgb,var(--color-token-border,rgba(128,128,128,.28)) 55%,transparent);border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.22);padding:12px 14px;font-family:inherit;font-size:12px;line-height:1.5;color:var(--color-token-text-primary,#e6e8eb);opacity:0;transform:translateY(3px);transition:opacity .14s ease,transform .14s ease;pointer-events:auto;white-space:normal}' +
      '#cat-statusline-tip.ctt-on{opacity:1;transform:none}' +
      '#cat-statusline-tip .ctt-title{font-size:13px;font-weight:700;margin-bottom:9px}' +
      '#cat-statusline-tip .ctt-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}' +
      '#cat-statusline-tip .ctt-cell{background:color-mix(in srgb,var(--color-token-border,rgba(128,128,128,.28)) 14%,transparent);border-radius:8px;padding:6px 9px}' +
      '#cat-statusline-tip .ctt-l{font-size:10.5px;opacity:.6;margin-bottom:1px}' +
      '#cat-statusline-tip .ctt-v{font-size:13.5px;font-weight:600;word-break:break-all}' +
      '#cat-statusline-tip .ctt-t{width:100%;border-collapse:collapse;margin-top:9px;font-size:11.5px}' +
      '#cat-statusline-tip .ctt-t th{text-align:right;font-weight:500;opacity:.55;padding:3px 4px;border-bottom:1px solid color-mix(in srgb,var(--color-token-border,rgba(128,128,128,.28)) 40%,transparent)}' +
      '#cat-statusline-tip .ctt-t th:first-child,#cat-statusline-tip .ctt-t td:first-child{text-align:left}' +
      '#cat-statusline-tip .ctt-t td{padding:4px}' +
      '#cat-statusline-tip .ctt-foot{margin-top:9px;font-size:10.5px;opacity:.55;line-height:1.55}';
    document.head.appendChild(tipSt);
  }
  function cttHTML(t) {
    var h = '<div class="ctt-title">' + escapeHtml(t.title || '') + '</div>';
    if (t.rows && t.rows.length) {
      h += '<div class="ctt-grid">';
      for (var i = 0; i < t.rows.length; i++) {
        h += '<div class="ctt-cell"><div class="ctt-l">' + escapeHtml(t.rows[i][0]) + '</div><div class="ctt-v">' + escapeHtml(t.rows[i][1]) + '</div></div>';
      }
      h += '</div>';
    }
    if (t.table && t.table.rows && t.table.rows.length) {
      h += '<table class="ctt-t"><tr>';
      for (var j = 0; j < t.table.head.length; j++) h += '<th>' + escapeHtml(t.table.head[j]) + '</th>';
      h += '</tr>';
      for (var r = 0; r < t.table.rows.length; r++) {
        h += '<tr>';
        for (var c = 0; c < t.table.rows[r].length; c++) h += '<td>' + escapeHtml(t.table.rows[r][c]) + '</td>';
        h += '</tr>';
      }
      h += '</table>';
    }
    if (t.foot) h += '<div class="ctt-foot">' + escapeHtml(t.foot) + '</div>';
    return h;
  }
  var cttHideT = null, cttShowT = null;
  window.__cttKey = null;
  window.__cttRender = function (key) {
    var parts = window.__catStatuslineParts || [];
    var p = null;
    for (var i = 0; i < parts.length; i++) if (parts[i] && parts[i].key === key) p = parts[i];
    var seg = document.querySelector('.csl-seg[data-k="' + key + '"]');
    var tipEl = document.getElementById('cat-statusline-tip');
    if (!p || !p.tip || !seg || !tipEl) { window.__cttHide(); return; }
    tipEl.innerHTML = cttHTML(p.tip);
    tipEl.style.visibility = 'hidden';
    tipEl.style.display = 'block';
    var r = seg.getBoundingClientRect();
    var tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
    var left = Math.min(Math.max(12, r.left + r.width / 2 - tw / 2), window.innerWidth - tw - 12);
    var top = r.bottom + 8;
    if (top + th > window.innerHeight - 12) top = Math.max(12, r.top - th - 8);
    tipEl.style.left = left + 'px';
    tipEl.style.top = top + 'px';
    tipEl.style.visibility = '';
    tipEl.classList.add('ctt-on');
    window.__cttKey = key;
  };
  window.__cttHide = function () {
    window.__cttKey = null;
    var tipEl = document.getElementById('cat-statusline-tip');
    if (tipEl) {
      tipEl.classList.remove('ctt-on');
      setTimeout(function () { if (!window.__cttKey) tipEl.style.display = 'none'; }, 160);
    }
  };
  // 委托挂 document：React 重渲染会单独删 text 元素（实测），绑在格子容器上
  // 可能永远挂不上——document 级 closest 匹配与 UI 生命周期完全解耦
  function cttSegOf(el) {
    while (el && !(el.classList && el.classList.contains('csl-seg'))) el = el.parentElement;
    return el && el.closest && el.closest('#cat-statusline') && el.dataset && el.dataset.k ? el : null;
  }
  document.addEventListener('mouseover', function (e) {
    var seg = cttSegOf(e.target);
    if (!seg || seg.dataset.k === window.__cttKey) return;
    clearTimeout(cttHideT);
    clearTimeout(cttShowT);
    cttShowT = setTimeout(function () { window.__cttRender(seg.dataset.k); }, 150);
  });
  document.addEventListener('mouseout', function (e) {
    var seg = cttSegOf(e.target);
    if (!seg) return;
    var to = e.relatedTarget;
    if (to && cttSegOf(to) === seg) return;   // 同一格子内移动
    clearTimeout(cttShowT);
    clearTimeout(cttHideT);
    cttHideT = setTimeout(function () { window.__cttHide(); }, 120);
  });
  (function () {
    var tipEl2 = document.getElementById('cat-statusline-tip');
    if (!tipEl2) return;
    tipEl2.addEventListener('mouseenter', function () { clearTimeout(cttHideT); });
    tipEl2.addEventListener('mouseleave', function () { window.__cttHide(); });
  })();
  window.addEventListener('scroll', function () { window.__cttHide(); }, true);
  window.addEventListener('keydown', function (e) { if (e.key === 'Escape') window.__cttHide(); });

  ensureStyle();
  ensure();
  // 只创建一次 observer；用 rAF 合并高频 DOM 变化，避免切换对话时反复重挂状态栏
  if (!window.__catStatuslineObserver || window.__catStatuslineObserverVersion !== VERSION) {
    if (window.__catStatuslineObserver) {
      try { window.__catStatuslineObserver.disconnect(); } catch (e) {}
    }
    var ensurePending = false;
    function scheduleEnsure() {
      if (ensurePending) return;
      ensurePending = true;
      (window.requestAnimationFrame || function (cb) { setTimeout(cb, 50); })(function () {
        ensurePending = false;
        try { ensure(); } catch (e) {}
      });
    }
    window.__catStatuslineObserver = new MutationObserver(scheduleEnsure);
    window.__catStatuslineObserver.observe(document.documentElement, { childList: true, subtree: true });
    window.__catStatuslineObserverVersion = VERSION;
  }

  // ---------- 读取当前对话（React fiber，来自 codex-app-transfer 验证过的方案） ----------
  var __CONVID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function fiberOf(el) {
    if (!el) return null;
    for (var k in el) { if (k.indexOf('__reactFiber$') === 0) return el[k]; }
    return null;
  }
  function convIdFromFiber(start) {
    if (!start) return null;
    var f = fiberOf(start), n = 0;
    while (f && n < 40) {
      var bags = [f.memoizedProps, f.memoizedState];
      for (var b = 0; b < bags.length; b++) {
        var bag = bags[b];
        if (bag && typeof bag === 'object') {
          for (var key in bag) {
            if (key === 'conversationId' || /[Cc]onversationId$/.test(key)) {
              var v = bag[key];
              if (typeof v === 'string' && __CONVID_RE.test(v)) return v;
            }
          }
        }
      }
      f = f.return; n++;
    }
    return null;
  }
  function sidebarConvId() {
    try {
      var active = document.querySelector('[data-app-action-sidebar-thread-selected="true"]');
      if (active) {
        var raw = active.getAttribute('data-app-action-sidebar-thread-id') || '';
        var id = raw.replace(/^local:/, '');
        if (__CONVID_RE.test(id)) return id;
        // 新版 Codex 侧栏线程 id 改为 local:client-new-thread:<客户端id>，与 rollout
        // uuid 不再一致（2026-11-30 实测，老线程仍是 local:<uuid>）——attr 解析失败时
        // 沿该条目自身 fiber 向上解析 conversationId / href，条目自证身份，仍以
        // "侧栏选中行"为唯一权威信号，不存在输入框 fiber 的残留串号问题
        var fk = null;
        for (var k in active) { if (k.indexOf('__reactFiber') === 0) { fk = k; break; } }
        if (fk) {
          var f = active[fk], depth = 0;
          while (f && depth < 40) {
            var p = f.memoizedProps;
            if (p && typeof p === 'object') {
              if (typeof p.conversationId === 'string' && __CONVID_RE.test(p.conversationId)) return p.conversationId;
              if (typeof p.href === 'string') {
                var hm = p.href.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
                if (hm) return hm[0];
              }
            }
            f = f.return; depth++;
          }
        }
      }
    } catch (e) {}
    return null;
  }
  function fiberConvId() {
    try {
      var pm = document.querySelector('.ProseMirror');
      var start = pm;
      for (var depth = 0; start && depth < 20; depth++, start = start.parentElement) {
        var f = fiberOf(start);
        if (!f) continue;
        var id = null;
        var n = 0;
        while (f && n < 120) {
          var bags = [f.memoizedProps, f.memoizedState];
          for (var b = 0; b < bags.length; b++) {
            var bag = bags[b];
            if (bag && typeof bag === 'object') {
              for (var key in bag) {
                if (key === 'conversationId' || /[Cc]onversationId$/.test(key)) {
                  var v = bag[key];
                  if (typeof v === 'string' && __CONVID_RE.test(v)) id = v;
                }
              }
            }
          }
          if (id) break;
          f = f.return; n++;
        }
        if (id) return id;
      }
    } catch (e) {}
    return null;
  }
  // 双来源校验：都存在且一致才用；若仅有一个来源（新对话尚未生成侧边栏条目等），
  // 用唯一来源；两个来源都存在但不一致 → null（fail-closed，绝不串对话）
  function resolveConvId() {
    // sidebar selected 是唯一权威信号：显示哪个对话它就指向哪个，切换对话同步移动；
    // 首页/新建对话页时 Codex 会清掉 selected（实测）→ 返回空 → 状态栏显示零值。
    // 不用输入框 fiber 兜底：组件 conversationId 残留旧对话 id（实测），是
    // "新建页串显旧数据"的唯一元凶；发送后侧栏条目出现前最多 2.5s 显示零值，语义正确。
    return sidebarConvId();
  }
  function readCtxUsage() {
    try {
      // 中文客户端 aria-label 为"上下文用量：xx%"，英文前缀选择器永远匹配不上（实测）；
      // 隐藏输入框实例也各带一个环（数值陈旧），只取可见的那个
      var ring = [...document.querySelectorAll(
        '[aria-label^="Context usage:"], [aria-label^="上下文用量："]'
      )].find(function (e) {
        try { var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; } catch (err) { return false; }
      });
      if (!ring) return null;
      var f = fiberOf(ring), n = 0;
      while (f && n < 25) {
        var bags = [f.memoizedProps, f.memoizedState];
        for (var b = 0; b < bags.length; b++) {
          var bag = bags[b];
          if (bag && typeof bag === 'object') {
            for (var key in bag) {
              var v = bag[key];
              if (v && typeof v === 'object' &&
                  typeof v.usedTokens === 'number' && typeof v.contextWindow === 'number') {
                return { used: v.usedTokens, win: v.contextWindow };
              }
            }
          }
        }
        f = f.return; n++;
      }
    } catch (e) {}
    return null;
  }

  // 对话流容器选择：Codex 桌面端同一窗口保留多个隐藏面板（0×0），document.querySelector
  // 按 DOM 顺序取第一个，实测命中隐藏面板——流式文本只在可见面板增长，滑窗永远算不出增量，
  // ⚡ 常驻 "—"（2026-11-30 实测）。与 readCtxUsage 同款策略：只取可见的那个。
  function visibleScroller() {
    var list = document.querySelectorAll('[class*="thread-scroll-container"]');
    for (var i = 0; i < list.length; i++) {
      try { var r = list[i].getBoundingClientRect(); if (r.width > 0 && r.height > 0) return list[i]; } catch (e) {}
    }
    return list[0] || null;
  }

  // ---------- 实时 tps：监听对话流文本增量（2s 滑窗，字符→token 粗估） ----------
  if (!window.__catStatuslineTpsObs) {
    var lastText = '';
    var lastAt = 0;
    var lastTps = null;
    var lastConv = null;
    function sample() {
      // 对话切换复位：旧对话全文长度会污染新对话首个增量（d 按全文差算）
      var conv = null;
      try { conv = sidebarConvId() || fiberConvId() || null; } catch (e) {}
      if (conv !== lastConv) {
        lastConv = conv;
        lastText = ''; lastAt = 0; lastTps = null;
      }
      // 对话流容器（zcode c2t 同款数据源）：语义类名稳定，实测主消息滚动区
      var scroller = visibleScroller();
      var text = scroller ? (scroller.innerText || '') : '';
      var now = Date.now();
      if (lastAt) {
        var dt = (now - lastAt) / 1000;
        var d = Math.max(0, text.length - lastText.length);
        if (dt > 0.5 && dt < 10 && d > 0) {
          // zcode c2t 同款：字符增量 ÷ 折算系数（系数由 Node 侧按最近完成轮自校准，
          // 无样本回退 2=中英混排量级）；思考期 reasoning 文本同样进滑窗
          var c2t = window.__catC2t || 2;
          lastTps = Math.round((d / dt / c2t) * 10) / 10;
          window.__catStatuslineTpsLastAt = now;
        }
        // 工具期/短停滞（d===0）：不清估算值——沿用最近有效值冻结显示，
        // 由 live 窗口（60s）决定何时回落文件精确值
      }
      lastText = text;
      lastAt = now;
      window.__lastStatuslineTps = lastTps;
    }
    window.__catStatuslineTpsLastAt = Date.now();
    window.__catStatuslineTpsObs = new MutationObserver(function () {
      var now = Date.now();
      if (now - (window.__catStatuslineLastSampleAt || 0) >= 2000) {
        window.__catStatuslineLastSampleAt = now;
        sample();
      }
    });
    var root = document.body || document.documentElement;
    window.__catStatuslineTpsObs.observe(root, { childList: true, subtree: true, characterData: true });
  }

  window.__catStatuslineRead = function () {
    // live 窗口 2s（zcode 同款）：字符停滞立即回落文件精确值，绝不显示陈旧估算
    var live = window.__catStatuslineTpsLastAt ? (Date.now() - window.__catStatuslineTpsLastAt < 2000) : false;
    var scroller = visibleScroller();
    var a = sidebarConvId();
    var b = fiberConvId();
    return {
      convId: resolveConvId(),
      sidebarId: a,
      fiberId: b,
      confident: !!(a && b && a === b),
      ctx: readCtxUsage(),
      textLen: scroller ? (scroller.innerText || '').length : null,
      lastTps: window.__lastStatuslineTps || null, live: live };
  };
})();
`;

// ---------- rollout 解析 ----------
function walkFiles(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(full, out);
    else if (e.isFile() && e.name.endsWith(".jsonl")) out.push(full);
  }
}

// rollout 索引：30 秒重建一次，避免每次切换对话都全盘扫目录
let rolloutIndex = new Map();
let rolloutIndexAt = 0;
const ROLLOUT_ID_RE = /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

function refreshRolloutIndex(force) {
  const now = Date.now();
  if (!force && rolloutIndex.size > 0 && now - rolloutIndexAt < 30000) return;
  const index = new Map();
  const files = [];
  for (const root of SESSION_ROOTS) walkFiles(root, files);
  for (const f of files) {
    const m = ROLLOUT_ID_RE.exec(f);
    if (!m) continue;
    const id = m[1];
    const existing = index.get(id);
    if (!existing) {
      index.set(id, f);
      continue;
    }
    try {
      if (statSync(f).mtimeMs > statSync(existing).mtimeMs) index.set(id, f);
    } catch {}
  }
  rolloutIndex = index;
  rolloutIndexAt = now;
}

function findRollout(convId) {
  refreshRolloutIndex(false);
  return rolloutIndex.get(convId) || null;
}

// rollout 缓存：按 convId 缓存路径与解析结果，文件 mtime 未变则不再重读
const rolloutCache = new Map();
function loadRollout(convId) {
  const cached = rolloutCache.get(convId);
  if (cached) {
    try {
      if (statSync(cached.path).mtimeMs === cached.mtimeMs) return cached;
    } catch {
      // file gone: fall through and re-resolve
    }
  }
  let path = findRollout(convId);
  if (!path) {
    // 可能是刚创建的新对话 rollout：强制重建一次索引
    refreshRolloutIndex(true);
    path = rolloutIndex.get(convId) || null;
  }
  if (!path) {
    rolloutCache.delete(convId);
    return null;
  }
  const parsed = parseRollout(path);
  // 空结果（还没有 token 统计）不缓存：文件刚创建瞬间可能读到空，
  // 缓存会导致之后一直显示“等待首次统计”；不缓存则每轮重读直到有数据。
  if (!parsed.last && !parsed.total) {
    rolloutCache.delete(convId);
    return { path, parsed };
  }
  const entry = { path, mtimeMs: statSync(path).mtimeMs, parsed };
  rolloutCache.set(convId, entry);
  return entry;
}

function readRateCard() {
  try {
    const raw = readFileSync(RATE_CARD_PATH, "utf8");
    const card = JSON.parse(raw);
    return card.models || {};
  } catch {
    return {};
  }
}

// 指标图标：统一 SVG 绘制（字符 emoji 在不同字体下渲染不一致，此坑在悬浮窗版已踩过）。
// viewBox 0 0 24 24，样式表固定 17px，stroke 用 currentColor 自动适配明暗主题。
const CSL_ICONS = {
  bolt: '<path d="M13 2 4.5 13.5h6L11 22l8.5-11.5h-6L13 2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  bubble: '<path d="M4 5.5h16v11H9l-5 4v-15z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  chat: '<path d="M20 5H8L4 9v10h5l2-2h9V5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8 9.5h8M8 12.5h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  gauge: '<path d="M5 19a8.5 8.5 0 1 1 14 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M12 13.5 15.5 9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  wrench: '<path d="M14.5 6.5a4.5 4.5 0 0 1 5.7-4.3l-3.2 3.2 2.6 2.6L22.8 4.8a4.5 4.5 0 0 1-5.9 5.6L6.5 20.8a2 2 0 0 1-2.8-2.8L14.5 6.5z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>',
  calendar: '',
};
function cslIcon(name) {
  if (name === "calendar") {
    // 完全照抄悬浮窗版：白底灰描边 + 红色顶条 + 深色日期数字，13px
    var day = new Date().getDate();
    return '<svg viewBox="0 0 24 24" width="13" height="13" style="vertical-align:-1px">'
      + '<rect x="1" y="1" width="22" height="22" rx="4" fill="#f6f7f9" stroke="#c9ccd1" stroke-width="1.5"/>'
      + '<rect x="1" y="1" width="22" height="8" rx="4" fill="#ff5c5c"/>'
      + '<rect x="1" y="5" width="22" height="4" fill="#ff5c5c"/>'
      + '<text x="12" y="19" text-anchor="middle" font-size="11" font-weight="600" fill="#2a2c33" font-family="-apple-system,BlinkMacSystemFont,sans-serif">' + day + '</text>'
      + '</svg>';
  }
  return '<svg viewBox="0 0 24 24" width="17" height="17">' + (CSL_ICONS[name] || "") + '</svg>';
}


function fmtK(n, mode) {
  n = Number(n) || 0;
  if (mode === "cn") {
    if (n >= 1e8) return (n / 1e8).toFixed(2).replace(/\.?0+$/, "") + "亿";
    if (n >= 1e4) return (n / 1e4).toFixed(1).replace(/\.0$/, "") + "万";
    return String(Math.round(n));
  }
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e5) return Math.round(n / 1e3) + "k";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return String(Math.round(n));
}

const TAIL_BYTES = 512 * 1024;

function parseRollout(file) {
  const st = statSync(file);
  let head = "";
  let body;
  if (st.size <= TAIL_BYTES) {
    body = readFileSync(file, "utf8");
  } else {
    // 大文件只读头部（会话 id）+ 尾部（最新 token 统计），避免全量解析卡顿
    const fd = openSync(file, "r");
    try {
      const headBuf = Buffer.alloc(4096);
      readSync(fd, headBuf, 0, 4096, 0);
      head = headBuf.toString("utf8");
      const tailBuf = Buffer.alloc(TAIL_BYTES);
      readSync(fd, tailBuf, 0, TAIL_BYTES, st.size - TAIL_BYTES);
      body = tailBuf.toString("utf8");
    } finally {
      closeSync(fd);
    }
  }
  const lines = body.split(/\r?\n/);
  let total = null;
  let last = null;
  let contextWindow = null;
  let sessionId = null;
  if (head) {
    const m = /"id"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/.exec(head);
    if (m) sessionId = m[1];
  }
  for (const line of lines) {
    if (!line) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (obj.type === "session_meta") {
      if (!sessionId && obj.payload?.id) sessionId = obj.payload.id;
      continue;
    }
    if (obj.type !== "event_msg" || obj.payload?.type !== "token_count") continue;
    const info = obj.payload.info || {};
    if (info.model_context_window) contextWindow = info.model_context_window;
    if (info.total_token_usage) total = info.total_token_usage;
    if (info.last_token_usage) last = info.last_token_usage;
  }
  return { total, last, contextWindow, sessionId };
}

// 全量正则扫描：实际模型名（turn_context 最新值）与工具调用次数；大文件仅正则不做逐行 JSON 解析
const extrasCache = new Map();
// 最近有效均值缓存（per conv）：当前轮失效（全段被剔/样本不足）时显示沿用值
const lastValidRate = new Map();

// 逐事件统计（悬浮窗版 codex-token-statusbar 算法）
function scanExtras(convId) {
  const entry = loadRollout(convId);
  if (!entry?.path) return null;
  let st;
  try { st = statSync(entry.path); } catch { return null; }
  const cached = extrasCache.get(convId);
  if (cached && cached.mtimeMs === st.mtimeMs) return cached.data;
  const d = {
    model: null, toolCalls: 0, toolFails: 0, turns: 0, requests: 0, turnReqs: 0,
    sessionTotal: 0, sessionOutput: 0, turnStartTotal: 0, turnStartOutput: 0,
    turnGenMs: 0, lastCountTs: null, lastOutput: null, lastRate: null,
    // 悬停明细聚合：本轮工具与 token 拆分 / 统计时间范围 / 按模型分组
    turnTools: 0, turnInput: 0, turnOutAgg: 0, turnCached: 0, turnReasoning: 0,
    firstTs: null, lastTs: null, models: {},
  };
  let curModel = null;
  try {
    const lines = readFileSync(entry.path, "utf8").split("\n");
    let lastCount = -1;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      if (line.includes('"task_started"')) {
        d.turns++;
      } else if (line.includes('"turn_context"')) {
        // 每轮开始写入当前模型：token_count 事件本身不带 model，按"最近 turn_context"归属
        try { const m = (JSON.parse(line).payload || {}).model; if (m) curModel = m; } catch { /* 跳过坏行 */ }
      } else if (line.includes('"token_count"')) {
        d.requests++;
        lastCount = i;
        try {
          const info = (JSON.parse(line).payload || {}).info || {};
          const total = info.total_token_usage || {};
          const last = info.last_token_usage || {};
          if (typeof total.total_tokens === "number") d.sessionTotal = total.total_tokens;
          if (typeof total.output_tokens === "number") d.sessionOutput = total.output_tokens;
          const g = d.models[curModel || "未知模型"] || (d.models[curModel || "未知模型"] = { tokens: 0, requests: 0 });
          // 净增量口径：（输入 - 缓存输入）+ 输出；last.total_tokens 含完整上下文重复计入不可累加
          g.tokens += ((last.input_tokens || 0) - (last.cached_input_tokens || 0)) + (last.output_tokens || 0);
          g.requests += 1;
          const nowTs = Date.parse(obj_ts(line));
          if (Number.isFinite(nowTs)) {
            if (d.firstTs === null) d.firstTs = nowTs;
            d.lastTs = nowTs;
            if (d.lastCountTs !== null && d.lastOutput !== null) {
              const delta = nowTs - d.lastCountTs;
              if (delta >= 200 && delta <= 60000 && d.lastOutput > 0) {
                d.lastRate = Math.round(d.lastOutput / delta * 1000 * 10) / 10;
              }
            }
            d.lastCountTs = nowTs;
            d.lastOutput = last.output_tokens || 0;
          }
        } catch { /* 跳过坏行 */ }
      } else if (line.includes('"function_call"')) {
        d.toolCalls++;
        if (line.includes('"status":"failed"')) d.toolFails++;
      }
      if (!d.model && line.includes('"model"')) {
        const mm = /"model"\s*:\s*"([^"]+)"/.exec(line);
        if (mm) d.model = mm[1];
      }
    }
    // 本轮边界倒推：从最后一个 token_count 向前找最近 task_started。
    // 新轮 task_started 已落盘但首个 token_count 未到时，lastCount 仍在上一轮内，
    // 边界停留上一轮——发送后保留上一轮的本轮/速度显示，新数据到达才切换。
    let turnStartLine = -1;
    for (let i = lastCount; i >= 0; i--) {
      if (lines[i] && lines[i].includes('"task_started"')) { turnStartLine = i; break; }
    }
    if (turnStartLine >= 0) {
      for (let i = turnStartLine - 1; i >= 0; i--) {
        if (lines[i] && lines[i].includes('"token_count"')) {
          try {
            const info = (JSON.parse(lines[i]).payload || {}).info || {};
            const t = info.total_token_usage || {};
            d.turnStartTotal = t.total_tokens || 0;
            d.turnStartOutput = t.output_tokens || 0;
          } catch { /* 跳过坏行 */ }
          break;
        }
      }
      for (let i = turnStartLine + 1; i < lines.length; i++) {
        if (!lines[i]) continue;
        if (lines[i].includes('"token_count"')) {
          d.turnReqs++;
          try {
            const li = ((JSON.parse(lines[i]).payload || {}).info || {}).last_token_usage || {};
            d.turnInput += li.input_tokens || 0;
            d.turnCached += li.cached_input_tokens || 0;
            d.turnOutAgg += li.output_tokens || 0;
            d.turnReasoning += li.reasoning_output_tokens || 0;
          } catch { /* 跳过坏行 */ }
        }
        if (lines[i].includes('"function_call"')) d.turnTools++;
        if (lines[i].includes('"item_completed"')) {
          try {
            const p = JSON.parse(lines[i]).payload || {};
            const it = (p.item || {}).type;
            const st = p.started_at_ms;
            const cp = p.completed_at_ms;
            // 单段 >300s 判定挂起/长闲置（item 时长含请求挂起，无法与生成区分），
            // 剔除出分母，避免长轮均值被稀释到零点几
            if ((it === "Reasoning" || it === "AgentMessage") && typeof st === "number" && typeof cp === "number" && cp > st && cp - st <= 300000) {
              d.turnGenMs += cp - st;
            }
          } catch { /* 跳过坏行 */ }
        }
      }
    }
  } catch { /* 读取失败保持空数据 */ }
  const turnOutput = Math.max(0, d.sessionOutput - d.turnStartOutput);
  // 分母下限 30s：样本不足或长轮挂起稀释（实测 0.3 tps）时不给均值——
  // 回退"最近有效均值"（上一个正常轮的值，zcode 回退 DB 最近一段同款），绝不显示 —
  d.turnRate = d.turnGenMs >= 30000 && turnOutput > 0 ? Math.round(turnOutput / d.turnGenMs * 1000 * 10) / 10 : null;
  if (d.turnRate !== null) {
    const lv = lastValidRate.get(convId) || (lastValidRate.set(convId, {}), lastValidRate.get(convId));
    lv.rate = d.turnRate;
    lv.at = Date.now();
  }
  d.turnTokens = Math.max(0, d.sessionTotal - d.turnStartTotal);
  extrasCache.set(convId, { mtimeMs: st.mtimeMs, data: d });
  return d;
}

function obj_ts(line) {
  const m = /"timestamp":"([^"]+)"/.exec(line);
  return m ? m[1] : "";
}

// 今日新增：当日 0 点后逐条 token_count 的 last.total_tokens 累加（悬浮窗版口径）
const todayCache = { files: new Map(), data: null, scanAt: 0 };
function todaySummary() {
  if (todayCache.data && Date.now() - todayCache.scanAt < 60000) return todayCache.data;
  const now = new Date();
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  // 悬浮窗版口径：按文件 mtime ≥ 今日 0 点过滤（不看目录日期）——
  // 今天仍活跃的会话其 rollout 在创建日的目录里（实测踩坑：按今日目录找会漏掉）
  const monthDir = path.join(
    SESSION_ROOTS[0],
    String(now.getFullYear()).padStart(4, "0"),
    String(now.getMonth() + 1).padStart(2, "0"),
  );
  let files = [];
  try {
    for (const day of readdirSync(monthDir)) {
      const dayPath = path.join(monthDir, day);
      let dayFiles = [];
      try { dayFiles = readdirSync(dayPath).filter((f) => f.endsWith(".jsonl")); } catch { continue; }
      for (const f of dayFiles) {
        const full = path.join(dayPath, f);
        try { if (statSync(full).mtimeMs >= dayStart) files.push(full); } catch { continue; }
      }
    }
  } catch { return todayCache.data; }
  let tokens = 0, turns = 0, requests = 0;
  for (const full of files) {
    const f = path.basename(full);
    let st;
    try { st = statSync(full); } catch { continue; }
    const cached = todayCache.files.get(full);
    if (cached && cached.mtimeMs === st.mtimeMs) {
      tokens += cached.tokens; turns += cached.turns; requests += cached.requests;
      continue;
    }
    const fd = { tokens: 0, turns: 0, requests: 0 };
    try {
      const lines = readFileSync(full, "utf8").split("\n");
      for (const line of lines) {
        if (!line) continue;
        if (line.includes('"task_started"')) fd.turns++;
        if (line.includes('"token_count"')) {
          fd.requests++;
          const ts = Date.parse(obj_ts(line));
          if (!Number.isFinite(ts) || ts < dayStart) continue;
          const mm = /"last_token_usage":\{[^}]*"total_tokens":(\d+)/.exec(line);
          if (mm) fd.tokens += Number(mm[1]);
        }
      }
    } catch { /* 跳过坏文件 */ }
    todayCache.files.set(full, { mtimeMs: st.mtimeMs, ...fd });
    tokens += fd.tokens; turns += fd.turns; requests += fd.requests;
  }
  todayCache.data = { tokens, turns, requests };
  todayCache.scanAt = Date.now();
  return todayCache.data;
}

// 官方线程级累计（state_5.threads.tokens_used）：Codex 自己维护的权威数字，
// 60s 缓存避免每 tick 查库；无值（第三方网关/读取失败）回退 rollout 统计
const officialTokensCache = new Map();
// fire-and-forget：sqlite3 可能被 Codex 主进程的库锁阻塞（实测导致 await 挂起、
// 整个 tick 循环卡死无日志）——查询结果只写缓存，tick 永不等它；缓存 60s 过期重试
function officialTokensRefresh(convId) {
  if (!convId || !/^[0-9a-f-]{36}$/i.test(convId)) return;
  const c = officialTokensCache.get(convId);
  if (c && Date.now() - c.at < 60000) return;
  officialTokensCache.set(convId, { v: c ? c.v : null, at: Date.now() });
  execFile(
    "sqlite3",
    [path.dirname(SESSION_ROOTS[0]) + "/state_5.sqlite",
     `select tokens_used from threads where rollout_path like '%${convId}%' and archived=0 limit 1`],
    { timeout: 5000 },
    (err, stdout) => {
      const v = err ? null : (parseInt(String(stdout).trim(), 10) || null);
      officialTokensCache.set(convId, { v, at: Date.now() });
    },
  );
}

// c2t 自校准状态（zcode 同源同频）：每 conv 记录上次流文本长度与会话累计输出，
// 两个 tick 间的增量比例即为折算系数（最近完成轮的真实字符/token 比供下轮估算）
const c2tState = new Map();
function buildLine(convId, ctx, tps, rates, fmt, live, convTextLen, official) {
  const entry = convId ? loadRollout(convId) : null;
  const rollout = entry?.path ?? null;
  let parsed = entry?.parsed ?? { total: null, last: null, contextWindow: null, sessionId: null };
  // 严格身份校验：文件内 session_meta.id 必须等于当前对话，否则按无数据处理
  if (parsed.sessionId && parsed.sessionId !== convId) {
    parsed = { total: null, last: null, contextWindow: null, sessionId: null };
  }
  const stats = convId ? scanExtras(convId) : null;
  const last = parsed.last || {};
  const total = parsed.total || {};
  // 上下文兜底：最新请求输入量 ≈ 当前上下文已用，窗口取 token_count 的 model_context_window
  const ctxUsed = ctx?.used ?? (Number(last.input_tokens) > 0 ? Number(last.input_tokens) : null);
  const ctxWin = ctx?.win ?? (Number(parsed.contextWindow) > 0 ? Number(parsed.contextWindow) : null);
  const effCtx = ctxUsed !== null && ctxWin !== null ? { used: ctxUsed, win: ctxWin } : ctx;
  const hasLast = (Number(last.input_tokens) || 0) + (Number(last.output_tokens) || 0) > 0;

  const hasData = !!(convId && rollout && last.input_tokens);
  if (!hasData) {
    if (!convId) return { parts: [{ key: "wait", text: "新对话" }], hasData };
    // 零值格子：与有数据对话完全同构（💬0 0次 / 🗨0 0轮 0次），避免
    // "有数据=完整格子、无数据=一行占位文字"的两套显示逻辑（用户实测反馈）；
    // 今日合计是全局值照常显示，上下文/速度无数据源显示占位
    const today0 = todaySummary();
    return {
      parts: [
        { key: "tps", cls: "csl-tps", icon: "⚡", text: "—", sub: "", detail: "等待首个请求完成后显示生成速度" },
        { key: "turn", cls: "csl-turn", icon: "💬", text: fmtK(0, fmt), sub: "0次", detail: "本轮尚无请求数据" },
        { key: "session", cls: "csl-session", icon: "🗨", text: fmtK(0, fmt), sub: "0轮 0次", detail: "会话尚无累计数据" },
        { key: "ctx", cls: "csl-ctx", icon: "▓", label: "上下文", text: "—", sub: "", bar: 0, detail: "等待首个请求后显示窗口占用" },
        { key: "tools", cls: "csl-tools", icon: "🔧", text: "0", sub: "", fail: 0, detail: "本会话工具调用 0 次" },
        { key: "today", cls: "csl-today", icon: cslIcon("calendar"), text: fmtK(today0?.tokens ?? 0, fmt), sub: `${today0?.turns ?? 0}轮 ${today0?.requests ?? 0}次`, detail: "今日所有会话合计 token / 轮数 / 请求次数" },
      ],
      hasData,
    };
  }

  const cachedIn = Number(last.cached_input_tokens) || 0;
  const reasoning = Number(last.reasoning_output_tokens) || 0;
  const turnTok = stats?.turnTokens ?? 0;
  const totalTok = Number(total.total_tokens || 0);
  const today = todaySummary();
  // 悬停明细：label:value 行组 + 可选表；缓存命中按"cached / 总输入"计
  const pct = (c, i) => (i > 0 ? Math.round((100 * c) / i) : null);
  const fmtTs = (ts) => (ts ? new Date(ts).toLocaleString("zh-CN", { hour12: false }) : null);
  const inPct = pct(Number(last.cached_input_tokens) || 0, Number(last.input_tokens) || 0);
  const sinPct = pct(Number(total.cached_input_tokens) || 0, Number(total.input_tokens) || 0);
  const turnInAgg = stats?.turnInput ?? 0;
  const turnCacheAgg = stats?.turnCached ?? 0;
  const tAggPct = pct(turnCacheAgg, turnInAgg);
  const tier = (function () { const r = live && tps ? tps : stats?.turnRate; return r >= 120 ? "vfast" : r >= 60 ? "fast" : r >= 25 ? "mid" : ""; })();
  // c2t 校准（zcode 同源）：本 tick 与上 tick 间的输出增量与流文本增量之比。
  // 双增量均有效（>200）才采纳，避免滚动/复位污染；每 conv 独立。
  let c2tCur = null;
  if (convId && convTextLen != null && stats) {
    const cs = c2tState.get(convId) || (c2tState.set(convId, { prevText: null, prevOut: 0, c2t: null }), c2tState.get(convId));
    const dText = convTextLen - (cs.prevText ?? convTextLen);
    const dOut = stats.sessionOutput - cs.prevOut;
    if (cs.prevText !== null && dText > 200 && dOut > 200) cs.c2t = dText / dOut;
    cs.prevText = convTextLen;
    cs.prevOut = stats.sessionOutput;
    c2tCur = cs.c2t;
  }
  const parts = [
    {
      key: "tps", cls: "csl-tps", tier,
      icon: "⚡",
      text: live && tps ? `≈${tps} tps` : (stats?.turnRate !== null && stats?.turnRate !== undefined ? `≈${stats.turnRate} tps` : (convId && (lastValidRate.get(convId) || {}).rate != null ? `≈${lastValidRate.get(convId).rate} tps` : "—")), sub: live && tps ? "" : "",
      detail: live && tps ? "正在生成：实时估算值（字符增量 ÷ c2t 校准系数）" : "本轮生成速度 = 本轮新增 output ÷ 纯生成时长（工具等待不计）",
      tip: {
        title: "生成速度",
        rows: [
          ["实时估算", live && tps ? `≈${tps} t/s` : "—"],
          ["本轮均值", stats?.turnRate != null ? `≈${stats.turnRate} t/s` : (convId && (lastValidRate.get(convId) || {}).rate != null ? `≈${lastValidRate.get(convId).rate} t/s（沿用上一轮）` : "—")],
          ["纯生成时长", stats?.turnGenMs ? (stats.turnGenMs / 1000).toFixed(1) + "s" : "—"],
          ["本轮输出", fmtK(stats?.turnOutAgg ?? 0, fmt) + " token"],
          ["本轮请求", String(stats?.turnReqs ?? 0)],
          ["折算系数", c2tCur ? c2tCur.toFixed(2) + " 字/token" : "默认 2（未校准）"],
        ],
        foot: "实时估算 = 对话流字符增量 ÷ c2t 校准系数（每完成一轮用真实输出校准）；均值 = 新增输出 ÷ 纯生成时长，工具等待不计；纯生成时长累计不足 30s 不显示均值",
      },
    },
    {
      key: "turn", cls: "csl-turn",
      icon: "💬",
      text: fmtK(turnTok, fmt), sub: `${stats?.turnReqs ?? 0}次`,
      detail: `本轮：输入 ${fmtK(last.input_tokens || 0, fmt)}（缓存 ${fmtK(cachedIn, fmt)}）→ 输出 ${fmtK(last.output_tokens || 0, fmt)}（含推理 ${fmtK(reasoning, fmt)}）`,
      tip: {
        title: "本轮",
        rows: [
          ["总用量", fmtK(turnTok, fmt)],
          ["输入", fmtK(turnInAgg, fmt) + (tAggPct !== null ? " · 缓存 " + tAggPct + "%" : "")],
          ["输出", fmtK(stats?.turnOutAgg ?? 0, fmt) + (stats?.turnReasoning ? "（推理 " + fmtK(stats.turnReasoning, fmt) + "）" : "")],
          ["请求次数", String(stats?.turnReqs ?? 0)],
          ["工具调用", String(stats?.turnTools ?? 0)],
          ["纯生成时长", stats?.turnGenMs ? (stats.turnGenMs / 1000).toFixed(1) + "s" : "—"],
        ],
        foot: "本轮边界按最后一条统计倒推：新请求未产生数据前保留上一轮显示",
      },
    },
    {
      key: "session", cls: "csl-session",
      icon: "🗨",
      text: fmtK(official ?? totalTok, fmt), sub: `${stats?.turns ?? 0}轮 ${stats?.requests ?? 0}次`,
      detail: official != null ? "官方线程累计（含官方计量口径）" : "当前对话累计 token / 对话轮数 / 请求次数",
      tip: {
        title: "会话累计",
        rows: [
          ["官方累计", official != null ? fmtK(official, fmt) : "—"],
          ["rollout 累计", fmtK(totalTok, fmt)],
          ["输入", fmtK(Number(total.input_tokens) || 0, fmt) + (sinPct !== null ? " · 缓存 " + sinPct + "%" : "")],
          ["输出", fmtK(Number(total.output_tokens) || 0, fmt) + (Number(total.reasoning_output_tokens) ? "（推理 " + fmtK(Number(total.reasoning_output_tokens), fmt) + "）" : "")],
          ["轮数 / 请求", `${stats?.turns ?? 0} 轮 · ${stats?.requests ?? 0} 次`],
          ["工具调用", String(stats?.toolCalls ?? 0) + (stats?.toolFails ? "（失败 " + stats.toolFails + "）" : "")],
          ["上下文窗口", fmtK(Number(parsed.contextWindow) || 0, fmt) || "—"],
        ],
        table: Object.keys(stats?.models || {}).length ? {
          head: ["模型", "Token", "请求"],
          rows: Object.entries(stats.models).sort((a, b) => b[1].tokens - a[1].tokens)
            .map(([m, g]) => [m, fmtK(g.tokens, fmt), String(g.requests)]),
        } : null,
        foot: stats?.firstTs ? "时间范围 " + fmtTs(stats.firstTs) + " — " + fmtTs(stats.lastTs) : null,
      },
    },
  ];
  if (effCtx && effCtx.win) {
    const used = Number(effCtx.used) || 0;
    const win = Number(effCtx.win) || 0;
    const pct = win > 0 ? (100 * used) / win : null;
    // 悬浮窗版分档：60% 黄、85% 红
    const cls = pct !== null && pct >= 85 ? "csl-danger" : pct !== null && pct >= 60 ? "csl-warn" : "csl-ctx";
    parts.push({
      key: "ctx", cls,
      icon: "▓",
      label: "上下文",
      text: pct === null ? "—" : pct.toFixed(1) + "%",
      sub: "",
      bar: pct === null ? 0 : Math.min(100, pct),
      detail: `窗口 ${fmtK(win, fmt)} · 已用 ${fmtK(used, fmt)}（${pct === null ? "—" : pct.toFixed(1) + "%"}）`,
      tip: {
        title: "上下文",
        rows: [
          ["窗口", fmtK(win, fmt)],
          ["已用", `${fmtK(used, fmt)}（${pct === null ? "—" : pct.toFixed(1) + "%"}）`],
          ["剩余", fmtK(Math.max(0, win - used), fmt)],
        ],
      },
    });
  }
  parts.push({
    key: "tools", cls: "csl-tools",
    icon: "🔧",
    text: String(stats?.toolCalls ?? 0), sub: "",
    fail: stats?.toolFails ?? 0,
    detail: `本会话工具调用 ${stats?.toolCalls ?? 0} 次${stats?.toolFails ? `，失败 ${stats.toolFails} 次` : ""}`,
    tip: {
      title: "工具调用",
      rows: [
        ["会话累计", String(stats?.toolCalls ?? 0) + " 次"],
        ["失败", String(stats?.toolFails ?? 0) + " 次"],
        ["本轮调用", String(stats?.turnTools ?? 0) + " 次"],
      ],
      foot: "按 rollout function_call 事件计数，失败按 status=failed",
    },
  });
  parts.push({
    key: "today", cls: "csl-today",
    icon: cslIcon("calendar"),
    text: fmtK(today?.tokens ?? 0, fmt), sub: `${today?.turns ?? 0}轮 ${today?.requests ?? 0}次`,
    detail: "今日所有会话合计 token / 轮数 / 请求次数",
    tip: {
      title: "今日合计",
      rows: [
        ["合计 token", fmtK(today?.tokens ?? 0, fmt)],
        ["轮数 / 请求", `${today?.turns ?? 0} 轮 · ${today?.requests ?? 0} 次`],
      ],
      foot: "今日 0 点后所有会话 rollout 的请求用量累加（悬浮窗口径）",
    },
  });
  return { parts, hasData, c2t: c2tCur || null };
}

// ---------- CDP 客户端（多页面会话） ----------
let refreshRequested = false;

class CdpSession {
  constructor(target) {
    this.target = target;
    this.ws = null;
    this.msgId = 0;
    this.pending = new Map();
    this.state = makeConvState();
  }
  async connect() {
    this.ws = await openWs(this.target.webSocketDebuggerUrl, this);
    await this.send("Runtime.enable", {}).catch(() => {});
  }
  send(method, params) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error("未连接");
    const id = ++this.msgId;
    this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP 超时: ${method}`));
      }, 10000);
    });
  }
  async evaluate(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "eval error");
    }
    return r.result?.value;
  }
  close() {
    try { if (this.ws) this.ws.close(); } catch {}
  }
}

function openWs(url, session) {
  return new Promise((resolve, reject) => {
    const sock = new WebSocket(url);
    let opened = false;
    // onclose 兜底：页面刷新/拒绝连接时可能既不触发 open 也不触发 error，
    // Promise 永久 pending 会让主循环卡死（实测），5s 超时 + close 双保险
    const timer = setTimeout(() => {
      if (!opened) { try { sock.close(); } catch {} reject(new Error("CDP 连接超时")); }
    }, 5000);
    sock.onopen = () => { opened = true; clearTimeout(timer); resolve(sock); };
    sock.onerror = () => { clearTimeout(timer); reject(new Error("CDP WebSocket 连接失败")); };
    sock.onclose = () => { clearTimeout(timer); if (!opened) reject(new Error("CDP 连接被关闭")); };
    sock.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.method === "Runtime.consoleAPICalled") {
        try {
          if ((m.params?.args || []).some((a) => a?.value === "__catStatuslineRefresh")) {
            refreshRequested = true;
          }
        } catch {}
        return;
      }
      if (m.id !== undefined && session.pending.has(m.id)) {
        const p = session.pending.get(m.id);
        session.pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message || "CDP error"));
        else p.resolve(m.result);
      }
    };
  });
}

async function listMainTargets() {
  const res = await fetch(`http://${HOST}/json`);
  const list = await res.json();
  // Codex 新版所有页面 URL 都带 initialRoute 参数，不能再排除；
  // 只排除明确的辅助页面（头像悬浮层等）
  return (list || []).filter(
    (t) => t.type === "page" && (t.webSocketDebuggerUrl || "").length > 0 && !/avatar-overlay/.test(t.url || ""),
  );
}

// ---------- 主循环（每个页面一个独立会话，支持多窗口） ----------
const sessions = new Map();

function makeConvState() {
  return { activeConvId: null, pendingConvId: null, pendingCount: 0, lastTps: null };
}

// 任意有效对话 id 立即切换（页面侧有写入守卫兜底，防串号）。切换瞬间清空 tps。
function resolveConv(state, candidate) {
  if (candidate === state.activeConvId) {
    state.pendingConvId = null;
    state.pendingCount = 0;
    return state.activeConvId;
  }
  if (candidate !== null) {
    state.activeConvId = candidate;
    state.pendingConvId = null;
    state.pendingCount = 0;
    state.lastTps = null;
    return state.activeConvId;
  }
  state.pendingConvId = null;
  state.pendingCount = 0;
  return null;
}

async function syncSessions() {
  const targets = await listMainTargets();
  const ids = new Set(targets.map((t) => t.id));
  for (const [id, sess] of sessions) {
    if (!ids.has(id)) {
      sess.close();
      sessions.delete(id);
      console.log("[turn-stats-bar] 关闭页面", id.slice(0, 8));
    }
  }
  for (const t of targets) {
    if (sessions.has(t.id)) continue;
    const sess = new CdpSession(t);
    try {
      await sess.connect();
      sessions.set(t.id, sess);
      console.log("[turn-stats-bar] 连接页面", t.id.slice(0, 8), t.url.slice(0, 60));
    } catch (e) {
      console.log("[turn-stats-bar] 连接失败", t.id.slice(0, 8), e.message);
    }
  }
}

async function tickSession(sess) {
  const read = await sess.evaluate(
    `${INSTALL_SCRIPT}; window.__catStatuslineRead ? window.__catStatuslineRead() : null;`,
  );
  if (read?.lastTps) sess.state.lastTps = read.lastTps;
  sess.state.live = !!read?.live;
  const convId = resolveConv(sess.state, read?.convId ?? null);
  const ctx = read?.ctx || null;
  const rates = readRateCard();
  // 渲染侧配置（localStorage）同步到数据侧：目前用到数字格式 k/万
  let fmt = "k";
  try {
    const rawConf = await sess.evaluate(
      "(function(){ try { return JSON.parse(localStorage.getItem('cat-statusline-config')||'{}').fmt || 'k'; } catch(e){ return 'k'; } })()",
    );
    if (rawConf === "cn") fmt = "cn";
  } catch { /* 保持默认 */ }
  officialTokensRefresh(convId);
  const official = (officialTokensCache.get(convId) || {}).v ?? null;
  const { parts, hasData, c2t } = buildLine(convId, ctx, sess.state.lastTps, rates, fmt, sess.state.live, read?.textLen ?? null, official);
  if (c2t != null) {
    await sess.evaluate(`window.__catC2t = ${JSON.stringify(c2t)};`).catch(() => {});
  }
  await sess.evaluate(
    `window.__catStatuslineUpdate(${JSON.stringify(parts)}, ${JSON.stringify(convId)}); window.__catStatuslineSetOffline(${hasData ? "false" : "true"});`,
  );
}

async function tick() {
  await syncSessions();
  for (const [id, sess] of sessions) {
    try {
      await tickSession(sess);
    } catch (e) {
      sess.close();
      sessions.delete(id);
      console.log("[turn-stats-bar] 页面失效，重连:", id.slice(0, 8), e.message);
    }
  }
}

async function main() {
  console.log(`[turn-stats-bar] 注入器启动，等待 Codex 调试端口 ${CDP_PORT} ...`);
  for (;;) {
    try {
      await tick();
    } catch (e) {
      console.log("[turn-stats-bar] 重试:", e.message);
    }
    // 500ms 切片等待：页面通知“对话已切换”时立即刷新，不等下一次轮询
    const until = Date.now() + POLL_MS;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 500));
      if (refreshRequested) {
        refreshRequested = false;
        break;
      }
    }
  }
}

main();
