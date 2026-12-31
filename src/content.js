/**
 * ChatAtlas Content Script (v0.2.0)
 *
 * 100% local, zero external requests, zero API costs.
 * Renders a Shadow-DOM sidebar so host page CSS never conflicts with ChatAtlas.
 */

(function () {
  'use strict';

  if (window.__CHATATLAS_LOADED__) return;
  window.__CHATATLAS_LOADED__ = true;

  const { detectAdapter, getScrollContainer, extractCodeBlocks } = window.ChatAtlasAdapters;
  const adapter = detectAdapter(window.location);

  // --- Constants ---
  const SIDEBAR_HOST_ID = 'chatatlas-root';
  const PAGE_STYLE_ID = 'chatatlas-page-styles';
  const STORAGE_KEYS = {
    bookmarks: 'chatatlas_bookmarks_v1',
    settings: 'chatatlas_settings_v1',
    annotations: 'chatatlas_annotations_v1' // custom labels, notes, section dividers
  };
  const MAX_HISTORY = 40;
  const LONG_RESPONSE_WORDS = 400;
  const MIN_WIDTH = 260;
  const MAX_WIDTH = 540;

  // --- State ---
  const state = {
    open: true,
    side: 'right', // 'right' | 'left'
    width: 320,
    filterTab: 'all', // 'all' | 'saved'
    searchQuery: '',
    theme: 'auto', // 'auto' | 'light' | 'dark'
    autoCollapseLong: false,
    autoCollapsePrevious: false,
    settingsOpen: false,
    conversationKey: adapter.getConversationKey(window.location),
    turns: [],
    activeTurnId: null,
    collapsedIds: new Set(),
    autoCollapsedOnce: new Set(),
    expandedCodeTurnIds: new Set(),
    editingTurnId: null,
    editingDividerTurnId: null,
    bookmarks: {}, // { [convKey]: { [turnId]: { questionPreview, savedAt } } }
    annotations: {}, // { [convKey]: { [turnId]: { label?, note?, divider? } } }
    history: [],
    historyIndex: -1,
    isNavigatingHistory: false,
    lastKnownUrl: window.location.href,
    scrollContainer: null,
    scrollProgress: 0,
    turnSignature: '',
    searchMatches: [], // Array<Range> for CSS Custom Highlight API
    activeMatchIndex: -1
  };

  // --- Local Storage Wrapper ---
  const storage = {
    async get(key, fallback) {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          const result = await chrome.storage.local.get(key);
          return result[key] !== undefined ? result[key] : fallback;
        }
      } catch (_) {}
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch (_) {
        return fallback;
      }
    },
    async set(key, value) {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          await chrome.storage.local.set({ [key]: value });
          return;
        }
      } catch (_) {}
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch (_) {}
    }
  };

  // --- Host Page CSS (collapsible bars, jump ring, CSS Custom Highlights) ---
  function injectPageStyles() {
    if (document.getElementById(PAGE_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = PAGE_STYLE_ID;
    style.textContent = `
      .chatatlas-response-bar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        margin: 0 0 8px 0;
        padding: 4px 10px;
        border-radius: 8px;
        background: rgba(99, 102, 241, 0.08);
        border: 1px solid rgba(99, 102, 241, 0.22);
        font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 12px;
        line-height: 1.4;
        color: inherit;
        width: fit-content;
        max-width: 100%;
        z-index: 2;
      }
      .chatatlas-response-bar button {
        all: unset;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 6px;
        border-radius: 5px;
        font-weight: 500;
        opacity: 0.9;
        transition: background 120ms ease, opacity 120ms ease;
      }
      .chatatlas-response-bar button:hover {
        background: rgba(99, 102, 241, 0.16);
        opacity: 1;
      }
      .chatatlas-response-bar .chatatlas-sep {
        width: 1px;
        height: 12px;
        background: currentColor;
        opacity: 0.2;
      }
      .chatatlas-response-bar .chatatlas-meta {
        opacity: 0.7;
        font-size: 11px;
      }
      .chatatlas-collapsed-target {
        display: none !important;
      }
      .chatatlas-jump-highlight {
        outline: 2px solid #6366f1 !important;
        outline-offset: 6px;
        border-radius: 10px;
        transition: outline-color 600ms ease;
      }
      .chatatlas-jump-highlight-fade {
        outline: 2px solid rgba(99, 102, 241, 0) !important;
        outline-offset: 6px;
        border-radius: 10px;
        transition: outline-color 900ms ease;
      }
      ::highlight(chatatlas-match) {
        background-color: rgba(250, 204, 21, 0.42);
        color: inherit;
      }
      ::highlight(chatatlas-match-active) {
        background-color: rgba(249, 115, 22, 0.78);
        color: #ffffff;
      }
    `;
    document.head.appendChild(style);
  }

  // --- Shadow DOM Sidebar ---
  let hostEl = null;
  let shadow = null;
  let ui = {};

  function getSidebarCSS() {
    return `
      :host {
        all: initial;
        font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        color-scheme: light dark;
      }

      .atlas-shell {
        --bg: #ffffff;
        --bg-elev: #f6f7fb;
        --bg-hover: #eef0f7;
        --bg-active: #e0e7ff;
        --border: #e2e6f0;
        --text: #111827;
        --text-muted: #5b6476;
        --accent: #4f46e5;
        --accent-soft: rgba(79, 70, 229, 0.12);
        --bookmark: #d97706;
        --shadow: 0 12px 32px rgba(15, 23, 42, 0.14);
        --danger: #dc2626;
      }

      @media (prefers-color-scheme: dark) {
        .atlas-shell[data-theme="auto"] {
          --bg: #14161f;
          --bg-elev: #1b1e2a;
          --bg-hover: #242838;
          --bg-active: rgba(99, 102, 241, 0.22);
          --border: #2b3042;
          --text: #eef1f8;
          --text-muted: #98a2b8;
          --accent: #818cf8;
          --accent-soft: rgba(129, 140, 248, 0.16);
          --bookmark: #f59e0b;
          --shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
          --danger: #f87171;
        }
      }

      .atlas-shell[data-theme="dark"] {
        --bg: #14161f;
        --bg-elev: #1b1e2a;
        --bg-hover: #242838;
        --bg-active: rgba(99, 102, 241, 0.22);
        --border: #2b3042;
        --text: #eef1f8;
        --text-muted: #98a2b8;
        --accent: #818cf8;
        --accent-soft: rgba(129, 140, 248, 0.16);
        --bookmark: #f59e0b;
        --shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
        --danger: #f87171;
      }

      .toggle-fab {
        position: fixed;
        top: 72px;
        right: 16px;
        z-index: 2147483640;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 8px 12px;
        border-radius: 999px;
        border: 1px solid var(--border);
        background: var(--bg);
        color: var(--text);
        box-shadow: var(--shadow);
        cursor: pointer;
        font-size: 12.5px;
        font-weight: 600;
        transition: transform 140ms ease, background 140ms ease;
      }

      .atlas-shell[data-side="left"] .toggle-fab {
        right: auto;
        left: 16px;
      }

      .toggle-fab:hover {
        background: var(--bg-hover);
        transform: translateY(-1px);
      }

      .toggle-fab.hidden {
        display: none;
      }

      .fab-count {
        background: var(--accent-soft);
        color: var(--accent);
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 700;
      }

      .sidebar {
        position: fixed;
        top: 12px;
        right: 12px;
        bottom: 12px;
        width: 320px;
        max-width: calc(100vw - 24px);
        z-index: 2147483641;
        display: flex;
        flex-direction: column;
        background: var(--bg);
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 14px;
        box-shadow: var(--shadow);
        overflow: hidden;
        transition: transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 180ms ease;
      }

      .atlas-shell[data-side="left"] .sidebar {
        right: auto;
        left: 12px;
      }

      .sidebar.closed {
        transform: translateX(calc(100% + 24px));
        opacity: 0;
        pointer-events: none;
      }

      .atlas-shell[data-side="left"] .sidebar.closed {
        transform: translateX(calc(-100% - 24px));
      }

      .sidebar.resizing {
        transition: none;
        user-select: none;
      }

      .resize-handle {
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        width: 6px;
        cursor: ew-resize;
        z-index: 5;
      }

      .atlas-shell[data-side="left"] .resize-handle {
        left: auto;
        right: 0;
      }

      .resize-handle:hover,
      .sidebar.resizing .resize-handle {
        background: var(--accent-soft);
      }

      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 11px 10px 9px 12px;
        border-bottom: 1px solid var(--border);
        background: var(--bg-elev);
      }

      .progress-track {
        height: 2px;
        width: 100%;
        background: transparent;
        flex-shrink: 0;
      }

      .progress-fill {
        height: 100%;
        width: 0%;
        background: linear-gradient(90deg, #3b82f6, #6366f1);
        transition: width 120ms ease;
      }

      .brand {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }

      .brand-dot {
        width: 24px;
        height: 24px;
        border-radius: 7px;
        background: linear-gradient(135deg, #3b82f6, #4f46e5);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        color: #fff;
        font-size: 13px;
        font-weight: 800;
        flex-shrink: 0;
      }

      .brand-text {
        display: flex;
        flex-direction: column;
        line-height: 1.15;
        min-width: 0;
      }

      .brand-title {
        font-size: 13.5px;
        font-weight: 700;
        letter-spacing: -0.01em;
      }

      .brand-sub {
        font-size: 10.5px;
        color: var(--text-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .icon-actions {
        display: flex;
        align-items: center;
        gap: 2px;
      }

      .icon-btn {
        appearance: none;
        border: 1px solid transparent;
        background: transparent;
        color: var(--text-muted);
        width: 26px;
        height: 26px;
        border-radius: 7px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        font-size: 13px;
        transition: background 120ms ease, color 120ms ease;
      }

      .icon-btn:hover:not(:disabled),
      .icon-btn.active {
        background: var(--bg-hover);
        color: var(--text);
      }

      .icon-btn:disabled {
        opacity: 0.35;
        cursor: default;
      }

      .settings-panel {
        display: none;
        flex-direction: column;
        gap: 8px;
        padding: 10px 12px;
        background: var(--bg-elev);
        border-bottom: 1px solid var(--border);
        font-size: 12px;
      }

      .settings-panel.open {
        display: flex;
      }

      .setting-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        cursor: pointer;
        color: var(--text);
      }

      .setting-row input[type="checkbox"] {
        accent-color: var(--accent);
        cursor: pointer;
      }

      .export-row {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        padding-top: 4px;
        border-top: 1px solid var(--border);
      }

      .controls {
        padding: 9px 12px 8px;
        display: flex;
        flex-direction: column;
        gap: 7px;
        border-bottom: 1px solid var(--border);
      }

      .search-wrap {
        position: relative;
        display: flex;
        align-items: center;
      }

      .search-icon {
        position: absolute;
        left: 9px;
        color: var(--text-muted);
        font-size: 12px;
        pointer-events: none;
      }

      .search-input {
        width: 100%;
        box-sizing: border-box;
        padding: 7px 28px 7px 28px;
        border-radius: 8px;
        border: 1px solid var(--border);
        background: var(--bg-elev);
        color: var(--text);
        font-size: 12px;
        outline: none;
        transition: border-color 120ms ease, background 120ms ease;
      }

      .search-input:focus {
        border-color: var(--accent);
        background: var(--bg);
      }

      .search-clear {
        position: absolute;
        right: 6px;
        border: none;
        background: transparent;
        color: var(--text-muted);
        cursor: pointer;
        font-size: 12px;
        padding: 2px 5px;
        display: none;
      }

      .search-clear.visible {
        display: inline-block;
      }

      .match-bar {
        display: none;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        color: var(--text-muted);
        padding: 0 2px;
      }

      .match-bar.visible {
        display: flex;
      }

      .match-nav {
        display: inline-flex;
        gap: 4px;
      }

      .toolbar-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }

      .tabs {
        display: inline-flex;
        background: var(--bg-elev);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 2px;
        gap: 2px;
      }

      .tab-btn {
        border: none;
        background: transparent;
        color: var(--text-muted);
        font-size: 11.5px;
        font-weight: 600;
        padding: 4px 8px;
        border-radius: 6px;
        cursor: pointer;
      }

      .tab-btn.active {
        background: var(--bg);
        color: var(--text);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
      }

      .pill-btn {
        border: 1px solid var(--border);
        background: var(--bg-elev);
        color: var(--text-muted);
        font-size: 11px;
        font-weight: 600;
        padding: 4px 8px;
        border-radius: 7px;
        cursor: pointer;
        white-space: nowrap;
      }

      .pill-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .pill-btn.small {
        padding: 2px 6px;
        font-size: 10.5px;
      }

      .pill-btn.danger:hover {
        color: var(--danger);
        border-color: var(--danger);
      }

      .list {
        flex: 1;
        overflow-y: auto;
        padding: 8px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .list::-webkit-scrollbar {
        width: 6px;
      }

      .list::-webkit-scrollbar-thumb {
        background: var(--border);
        border-radius: 999px;
      }

      .empty-state {
        margin: auto 12px;
        text-align: center;
        color: var(--text-muted);
        font-size: 12.5px;
        line-height: 1.5;
        padding: 24px 8px;
      }

      .section-divider {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 8px 4px 2px;
        font-size: 10.5px;
        font-weight: 700;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: var(--accent);
      }

      .section-divider::before,
      .section-divider::after {
        content: '';
        flex: 1;
        height: 1px;
        background: var(--border);
      }

      .section-divider-label {
        cursor: pointer;
        white-space: nowrap;
        max-width: 180px;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .turn-card {
        display: flex;
        flex-direction: column;
        border-radius: 9px;
        border: 1px solid transparent;
        transition: background 110ms ease, border-color 110ms ease;
      }

      .turn-card:hover {
        background: var(--bg-hover);
      }

      .turn-card.active {
        background: var(--bg-active);
        border-color: var(--accent-soft);
      }

      .turn-item {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 7px 8px;
        cursor: pointer;
      }

      .turn-num {
        flex-shrink: 0;
        min-width: 20px;
        height: 20px;
        padding: 0 4px;
        border-radius: 6px;
        background: var(--bg-elev);
        color: var(--text-muted);
        font-size: 11px;
        font-weight: 700;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        margin-top: 1px;
      }

      .turn-card.active .turn-num {
        background: var(--accent);
        color: #fff;
      }

      .turn-body {
        flex: 1;
        min-width: 0;
      }

      .turn-q {
        font-size: 12.5px;
        font-weight: 500;
        line-height: 1.35;
        color: var(--text);
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
      }

      .turn-q.custom-label {
        font-weight: 600;
      }

      .turn-note {
        margin-top: 3px;
        font-size: 11px;
        color: var(--bookmark);
        line-height: 1.3;
        word-break: break-word;
      }

      .turn-meta {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 5px;
        margin-top: 4px;
      }

      .meta-chip {
        font-size: 10px;
        font-weight: 600;
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--bg-elev);
        color: var(--text-muted);
        border: 1px solid var(--border);
      }

      .meta-chip.code-chip {
        cursor: pointer;
        color: var(--accent);
        background: var(--accent-soft);
        border-color: transparent;
      }

      .meta-chip.code-chip:hover {
        filter: brightness(1.08);
      }

      .length-bar {
        flex: 1;
        min-width: 28px;
        max-width: 64px;
        height: 3px;
        border-radius: 999px;
        background: var(--border);
        overflow: hidden;
      }

      .length-bar-fill {
        height: 100%;
        background: var(--accent);
        opacity: 0.65;
        border-radius: 999px;
      }

      .turn-snippet {
        margin-top: 4px;
        font-size: 11px;
        line-height: 1.35;
        color: var(--text-muted);
        background: var(--bg-elev);
        border-radius: 5px;
        padding: 3px 6px;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }

      .turn-snippet mark {
        background: rgba(250, 204, 21, 0.35);
        color: inherit;
        border-radius: 2px;
        padding: 0 1px;
      }

      .turn-actions {
        display: flex;
        align-items: center;
        gap: 1px;
        flex-shrink: 0;
      }

      .mini-btn {
        border: none;
        background: transparent;
        color: var(--text-muted);
        width: 21px;
        height: 21px;
        border-radius: 5px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        font-size: 11.5px;
        opacity: 0.45;
      }

      .turn-card:hover .mini-btn,
      .mini-btn.active {
        opacity: 1;
      }

      .mini-btn:hover {
        background: var(--bg-elev);
        color: var(--text);
      }

      .mini-btn.bookmark.active {
        color: var(--bookmark);
      }

      .code-drawer {
        padding: 0 8px 8px 36px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .code-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 4px 7px;
        border-radius: 6px;
        background: var(--bg-elev);
        border: 1px solid var(--border);
        font-size: 11px;
      }

      .code-row-label {
        cursor: pointer;
        color: var(--text);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        flex: 1;
      }

      .code-row-label:hover {
        color: var(--accent);
      }

      .editor-box {
        padding: 0 8px 8px 36px;
        display: flex;
        flex-direction: column;
        gap: 5px;
      }

      .editor-input {
        width: 100%;
        box-sizing: border-box;
        padding: 5px 7px;
        border-radius: 6px;
        border: 1px solid var(--border);
        background: var(--bg);
        color: var(--text);
        font-size: 11.5px;
        outline: none;
        font-family: inherit;
      }

      .editor-input:focus {
        border-color: var(--accent);
      }

      .editor-actions {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 5px;
      }

      .footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 7px 12px;
        border-top: 1px solid var(--border);
        background: var(--bg-elev);
        font-size: 11px;
        color: var(--text-muted);
      }

      .local-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-weight: 600;
      }

      .local-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: #10b981;
      }
    `;
  }

  function buildSidebar() {
    if (document.getElementById(SIDEBAR_HOST_ID)) return;
    hostEl = document.createElement('div');
    hostEl.id = SIDEBAR_HOST_ID;
    shadow = hostEl.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = getSidebarCSS();
    shadow.appendChild(style);

    const shell = document.createElement('div');
    shell.className = 'atlas-shell';
    shell.setAttribute('data-theme', state.theme);
    shell.setAttribute('data-side', state.side);
    shell.innerHTML = `
      <button class="toggle-fab" id="fab" title="Open ChatAtlas (Alt+A)">
        <span>ChatAtlas</span>
        <span class="fab-count" id="fab-count">0</span>
      </button>

      <aside class="sidebar" id="sidebar" aria-label="ChatAtlas Conversation Navigator">
        <div class="resize-handle" id="resize-handle" title="Drag to resize"></div>
        <header class="header">
          <div class="brand">
            <span class="brand-dot" aria-hidden="true">A</span>
            <div class="brand-text">
              <span class="brand-title">ChatAtlas</span>
              <span class="brand-sub" id="adapter-label">${adapter.name} · 0 questions</span>
            </div>
          </div>
          <div class="icon-actions">
            <button class="icon-btn" id="btn-back" title="Back (Alt+[)" disabled>←</button>
            <button class="icon-btn" id="btn-forward" title="Forward (Alt+])" disabled>→</button>
            <button class="icon-btn" id="btn-dock" title="Dock left / right">⇄</button>
            <button class="icon-btn" id="btn-settings" title="Settings & Export">⚙</button>
            <button class="icon-btn" id="btn-theme" title="Toggle theme">◐</button>
            <button class="icon-btn" id="btn-close" title="Minimize (Alt+A)">✕</button>
          </div>
        </header>
        <div class="progress-track"><div class="progress-fill" id="progress-fill"></div></div>

        <div class="settings-panel" id="settings-panel">
          <label class="setting-row">
            <span>Auto-collapse long answers (&gt;${LONG_RESPONSE_WORDS}w)</span>
            <input type="checkbox" id="opt-auto-long" />
          </label>
          <label class="setting-row">
            <span>Collapse previous when asking new</span>
            <input type="checkbox" id="opt-auto-prev" />
          </label>
          <div class="export-row">
            <button class="pill-btn small" id="btn-export-md">Export .md</button>
            <button class="pill-btn small" id="btn-export-saved">Export Saved .md</button>
            <button class="pill-btn small" id="btn-export-json">Export .json</button>
          </div>
        </div>

        <div class="controls">
          <div class="search-wrap">
            <span class="search-icon" aria-hidden="true">⌕</span>
            <input
              type="text"
              class="search-input"
              id="search-input"
              placeholder="Search questions or answers… (Alt+/)"
              autocomplete="off"
              spellcheck="false"
            />
            <button class="search-clear" id="search-clear" title="Clear search">✕</button>
          </div>
          <div class="match-bar" id="match-bar">
            <span id="match-count">0 matches</span>
            <div class="match-nav">
              <button class="pill-btn small" id="btn-match-prev" title="Previous match">↑</button>
              <button class="pill-btn small" id="btn-match-next" title="Next match">↓</button>
            </div>
          </div>
          <div class="toolbar-row">
            <div class="tabs" role="tablist">
              <button class="tab-btn active" id="tab-all" role="tab">All</button>
              <button class="tab-btn" id="tab-saved" role="tab">Saved <span id="saved-count">0</span></button>
            </div>
            <button class="pill-btn" id="btn-collapse-all" title="Collapse or expand all responses">Collapse all</button>
          </div>
        </div>

        <div class="list" id="turn-list"></div>

        <footer class="footer">
          <span class="local-badge"><span class="local-dot"></span>Local only</span>
          <span id="status-text">Ready</span>
        </footer>
      </aside>
    `;

    shadow.appendChild(shell);
    document.documentElement.appendChild(hostEl);

    ui = {
      shell,
      fab: shadow.getElementById('fab'),
      fabCount: shadow.getElementById('fab-count'),
      sidebar: shadow.getElementById('sidebar'),
      resizeHandle: shadow.getElementById('resize-handle'),
      progressFill: shadow.getElementById('progress-fill'),
      adapterLabel: shadow.getElementById('adapter-label'),
      btnBack: shadow.getElementById('btn-back'),
      btnForward: shadow.getElementById('btn-forward'),
      btnDock: shadow.getElementById('btn-dock'),
      btnSettings: shadow.getElementById('btn-settings'),
      btnTheme: shadow.getElementById('btn-theme'),
      btnClose: shadow.getElementById('btn-close'),
      settingsPanel: shadow.getElementById('settings-panel'),
      optAutoLong: shadow.getElementById('opt-auto-long'),
      optAutoPrev: shadow.getElementById('opt-auto-prev'),
      btnExportMd: shadow.getElementById('btn-export-md'),
      btnExportSaved: shadow.getElementById('btn-export-saved'),
      btnExportJson: shadow.getElementById('btn-export-json'),
      searchInput: shadow.getElementById('search-input'),
      searchClear: shadow.getElementById('search-clear'),
      matchBar: shadow.getElementById('match-bar'),
      matchCount: shadow.getElementById('match-count'),
      btnMatchPrev: shadow.getElementById('btn-match-prev'),
      btnMatchNext: shadow.getElementById('btn-match-next'),
      tabAll: shadow.getElementById('tab-all'),
      tabSaved: shadow.getElementById('tab-saved'),
      savedCount: shadow.getElementById('saved-count'),
      btnCollapseAll: shadow.getElementById('btn-collapse-all'),
      turnList: shadow.getElementById('turn-list'),
      statusText: shadow.getElementById('status-text')
    };

    bindUIEvents();
    applyLayoutState();
    applyOpenState();
  }

  function applyLayoutState() {
    if (!ui.sidebar) return;
    ui.shell.setAttribute('data-side', state.side);
    ui.shell.setAttribute('data-theme', state.theme);
    ui.sidebar.style.width = `${state.width}px`;
    ui.optAutoLong.checked = state.autoCollapseLong;
    ui.optAutoPrev.checked = state.autoCollapsePrevious;
  }

  function bindUIEvents() {
    ui.fab.addEventListener('click', () => setOpen(true));
    ui.btnClose.addEventListener('click', () => setOpen(false));
    ui.btnBack.addEventListener('click', navigateBack);
    ui.btnForward.addEventListener('click', navigateForward);
    ui.btnTheme.addEventListener('click', cycleTheme);

    ui.btnDock.addEventListener('click', () => {
      state.side = state.side === 'right' ? 'left' : 'right';
      applyLayoutState();
      setStatus(`Docked ${state.side}`);
      saveSettings();
    });

    ui.btnSettings.addEventListener('click', () => {
      state.settingsOpen = !state.settingsOpen;
      ui.settingsPanel.classList.toggle('open', state.settingsOpen);
      ui.btnSettings.classList.toggle('active', state.settingsOpen);
    });

    ui.optAutoLong.addEventListener('change', (e) => {
      state.autoCollapseLong = e.target.checked;
      saveSettings();
      if (state.autoCollapseLong) {
        applyAutoCollapse(false);
        syncInlineBars();
        updateCollapseAllLabel();
        renderList();
      }
      setStatus(state.autoCollapseLong ? 'Auto-collapse long ON' : 'Auto-collapse long OFF');
    });

    ui.optAutoPrev.addEventListener('change', (e) => {
      state.autoCollapsePrevious = e.target.checked;
      saveSettings();
      setStatus(state.autoCollapsePrevious ? 'Collapse previous ON' : 'Collapse previous OFF');
    });

    ui.btnExportMd.addEventListener('click', () => exportConversation('md', false));
    ui.btnExportSaved.addEventListener('click', () => exportConversation('md', true));
    ui.btnExportJson.addEventListener('click', () => exportConversation('json', false));

    // Resizable sidebar drag handle
    let dragging = false;
    let startX = 0;
    let startWidth = 320;
    ui.resizeHandle.addEventListener('mousedown', (e) => {
      dragging = true;
      startX = e.clientX;
      startWidth = ui.sidebar.getBoundingClientRect().width;
      ui.sidebar.classList.add('resizing');
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const delta = state.side === 'right' ? startX - e.clientX : e.clientX - startX;
      const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + delta));
      state.width = Math.round(next);
      ui.sidebar.style.width = `${state.width}px`;
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      ui.sidebar.classList.remove('resizing');
      saveSettings();
    });

    // Search & CSS Custom Highlights
    ui.searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      ui.searchClear.classList.toggle('visible', state.searchQuery.length > 0);
      updatePageHighlights();
      renderList();
    });

    ui.searchClear.addEventListener('click', () => {
      clearSearch();
      ui.searchInput.focus();
    });

    ui.btnMatchPrev.addEventListener('click', () => stepPageMatch(-1));
    ui.btnMatchNext.addEventListener('click', () => stepPageMatch(1));

    ui.tabAll.addEventListener('click', () => {
      state.filterTab = 'all';
      renderTabs();
      renderList();
    });

    ui.tabSaved.addEventListener('click', () => {
      state.filterTab = 'saved';
      renderTabs();
      renderList();
    });

    ui.btnCollapseAll.addEventListener('click', toggleCollapseAll);

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.altKey && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault();
        setOpen(!state.open);
      } else if (e.altKey && e.key === '/') {
        e.preventDefault();
        setOpen(true);
        setTimeout(() => ui.searchInput && ui.searchInput.focus(), 40);
      } else if (e.altKey && e.key === '[') {
        if (state.historyIndex > 0) {
          e.preventDefault();
          navigateBack();
        }
      } else if (e.altKey && e.key === ']') {
        if (state.historyIndex < state.history.length - 1) {
          e.preventDefault();
          navigateForward();
        }
      } else if (e.key === 'Escape' && shadow.activeElement === ui.searchInput) {
        clearSearch();
        ui.searchInput.blur();
      }
    });
  }

  function clearSearch() {
    state.searchQuery = '';
    ui.searchInput.value = '';
    ui.searchClear.classList.remove('visible');
    clearPageHighlights();
    renderList();
  }

  function setStatus(text) {
    if (ui.statusText) ui.statusText.textContent = text;
  }

  function setOpen(open) {
    state.open = open;
    applyOpenState();
    saveSettings();
  }

  function applyOpenState() {
    if (!ui.sidebar) return;
    ui.sidebar.classList.toggle('closed', !state.open);
    ui.fab.classList.toggle('hidden', state.open);
  }

  function cycleTheme() {
    const order = ['auto', 'light', 'dark'];
    state.theme = order[(order.indexOf(state.theme) + 1) % order.length];
    ui.shell.setAttribute('data-theme', state.theme);
    setStatus(`Theme: ${state.theme}`);
    saveSettings();
  }

  async function saveSettings() {
    await storage.set(STORAGE_KEYS.settings, {
      open: state.open,
      theme: state.theme,
      side: state.side,
      width: state.width,
      autoCollapseLong: state.autoCollapseLong,
      autoCollapsePrevious: state.autoCollapsePrevious
    });
  }

  // --- Annotations (Custom Labels, Notes, Section Dividers) ---
  function getConversationAnnotations() {
    return state.annotations[state.conversationKey] || {};
  }

  function getTurnAnnotation(turnId) {
    return getConversationAnnotations()[turnId] || {};
  }

  async function saveTurnAnnotation(turnId, patch) {
    const conv = { ...getConversationAnnotations() };
    const next = { ...(conv[turnId] || {}), ...patch };
    if (!next.label) delete next.label;
    if (!next.note) delete next.note;
    if (!next.divider) delete next.divider;
    if (Object.keys(next).length === 0) {
      delete conv[turnId];
    } else {
      conv[turnId] = next;
    }
    state.annotations[state.conversationKey] = conv;
    await storage.set(STORAGE_KEYS.annotations, state.annotations);
    renderList();
  }

  // --- History (Back / Forward Reading Position) ---
  function getCurrentScrollTop() {
    const sc = state.scrollContainer || getScrollContainer(state.turns[0]?.questionEl);
    return sc ? sc.scrollTop : window.scrollY;
  }

  function scrollToTopValue(scrollTop) {
    const sc = state.scrollContainer || getScrollContainer(state.turns[0]?.questionEl);
    if (sc && sc !== document.scrollingElement && sc !== document.documentElement) {
      sc.scrollTo({ top: scrollTop, behavior: 'smooth' });
    } else {
      window.scrollTo({ top: scrollTop, behavior: 'smooth' });
    }
  }

  function pushHistory(turnId) {
    if (state.isNavigatingHistory) return;
    const entry = { turnId: turnId || state.activeTurnId, scrollTop: getCurrentScrollTop() };
    if (state.historyIndex < state.history.length - 1) {
      state.history = state.history.slice(0, state.historyIndex + 1);
    }
    const last = state.history[state.history.length - 1];
    if (last && Math.abs(last.scrollTop - entry.scrollTop) < 80 && last.turnId === entry.turnId) {
      return;
    }
    state.history.push(entry);
    if (state.history.length > MAX_HISTORY) state.history.shift();
    state.historyIndex = state.history.length - 1;
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    if (!ui.btnBack) return;
    ui.btnBack.disabled = state.historyIndex <= 0;
    ui.btnForward.disabled = state.historyIndex >= state.history.length - 1;
  }

  function navigateBack() {
    if (state.historyIndex <= 0) return;
    state.historyIndex--;
    restoreHistoryEntry(state.history[state.historyIndex]);
  }

  function navigateForward() {
    if (state.historyIndex >= state.history.length - 1) return;
    state.historyIndex++;
    restoreHistoryEntry(state.history[state.historyIndex]);
  }

  function restoreHistoryEntry(entry) {
    state.isNavigatingHistory = true;
    updateHistoryButtons();
    const turn = state.turns.find((t) => t.id === entry.turnId);
    if (turn) {
      state.activeTurnId = turn.id;
      if (state.collapsedIds.has(turn.id)) toggleCollapseTurn(turn.id, false);
      const target = turn.questionEl || turn.responseEl;
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        flashHighlight(target);
      } else {
        scrollToTopValue(entry.scrollTop);
      }
    } else {
      scrollToTopValue(entry.scrollTop);
    }
    setStatus(`History ${state.historyIndex + 1}/${state.history.length}`);
    renderList();
    setTimeout(() => { state.isNavigatingHistory = false; }, 350);
  }

  // --- Instant Navigation ---
  function jumpToTurn(turn) {
    pushHistory(state.activeTurnId);
    if (state.collapsedIds.has(turn.id)) toggleCollapseTurn(turn.id, false);
    const target = turn.responseEl || turn.questionEl;
    if (target) {
      (turn.questionEl || target).scrollIntoView({ behavior: 'smooth', block: 'start' });
      flashHighlight(target);
    }
    state.activeTurnId = turn.id;
    pushHistory(turn.id);
    renderList();
  }

  function jumpToCodeBlock(turn, block) {
    pushHistory(state.activeTurnId);
    if (state.collapsedIds.has(turn.id)) toggleCollapseTurn(turn.id, false);
    if (block.el) {
      block.el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      flashHighlight(block.el);
    }
    state.activeTurnId = turn.id;
    setStatus(`Jumped to ${block.lang} snippet`);
  }

  function flashHighlight(el) {
    el.classList.remove('chatatlas-jump-highlight', 'chatatlas-jump-highlight-fade');
    void el.offsetWidth;
    el.classList.add('chatatlas-jump-highlight');
    setTimeout(() => {
      el.classList.remove('chatatlas-jump-highlight');
      el.classList.add('chatatlas-jump-highlight-fade');
      setTimeout(() => el.classList.remove('chatatlas-jump-highlight-fade'), 950);
    }, 900);
  }

  // --- Bookmarks ---
  function getConversationBookmarks() {
    return state.bookmarks[state.conversationKey] || {};
  }

  function isBookmarked(turnId) {
    return Boolean(getConversationBookmarks()[turnId]);
  }

  async function toggleBookmark(turn) {
    const conv = { ...getConversationBookmarks() };
    if (conv[turn.id]) {
      delete conv[turn.id];
      setStatus('Bookmark removed');
    } else {
      conv[turn.id] = {
        questionPreview: turn.questionText.slice(0, 140),
        savedAt: Date.now()
      };
      setStatus('Saved bookmark');
    }
    state.bookmarks[state.conversationKey] = conv;
    await storage.set(STORAGE_KEYS.bookmarks, state.bookmarks);
    syncInlineBars();
    renderTabs();
    renderList();
  }

  // --- Collapsible Responses & Smart Auto-Collapse ---
  function countWords(text) {
    if (!text) return 0;
    return text.trim().split(/\s+/).filter(Boolean).length;
  }

  function setElementCollapsed(el, collapsed) {
    if (!el) return;
    el.classList.toggle('chatatlas-collapsed-target', collapsed);
    if (collapsed) {
      if (!el.hasAttribute('data-chatatlas-prev-display')) {
        el.setAttribute('data-chatatlas-prev-display', el.style.display || '');
      }
      el.style.setProperty('display', 'none', 'important');
    } else if (el.hasAttribute('data-chatatlas-prev-display')) {
      const prev = el.getAttribute('data-chatatlas-prev-display');
      el.removeAttribute('data-chatatlas-prev-display');
      if (prev) el.style.display = prev;
      else el.style.removeProperty('display');
    }
  }

  function toggleCollapseTurn(turnId, forceState) {
    const turn = state.turns.find((t) => t.id === turnId);
    if (!turn || !turn.responseEl) {
      setStatus('No response element matched for this turn');
      return;
    }
    const shouldCollapse =
      typeof forceState === 'boolean' ? forceState : !state.collapsedIds.has(turnId);
    if (shouldCollapse) {
      state.collapsedIds.add(turnId);
      setElementCollapsed(turn.responseEl, true);
    } else {
      state.collapsedIds.delete(turnId);
      setElementCollapsed(turn.responseEl, false);
    }
    syncInlineBars();
    updateCollapseAllLabel();
    renderList();
  }

  function toggleCollapseAll() {
    const collapsible = state.turns.filter((t) => t.responseEl);
    if (collapsible.length === 0) {
      setStatus(`0 responses matched on ${adapter.name}`);
      return;
    }
    const allCollapsed = collapsible.every((t) => state.collapsedIds.has(t.id));
    for (const turn of collapsible) {
      if (allCollapsed) {
        state.collapsedIds.delete(turn.id);
        setElementCollapsed(turn.responseEl, false);
      } else {
        state.collapsedIds.add(turn.id);
        setElementCollapsed(turn.responseEl, true);
      }
    }
    syncInlineBars();
    updateCollapseAllLabel();
    renderList();
    setStatus(
      allCollapsed
        ? `Expanded ${collapsible.length} ${collapsible.length === 1 ? 'response' : 'responses'}`
        : `Collapsed ${collapsible.length} ${collapsible.length === 1 ? 'response' : 'responses'}`
    );
  }

  function applyAutoCollapse(isNewTurnAdded) {
    if (state.autoCollapseLong) {
      for (const turn of state.turns) {
        if (!turn.responseEl || state.autoCollapsedOnce.has(turn.id)) continue;
        if (countWords(turn.responseText) > LONG_RESPONSE_WORDS) {
          state.collapsedIds.add(turn.id);
          state.autoCollapsedOnce.add(turn.id);
        }
      }
    }
    if (state.autoCollapsePrevious && isNewTurnAdded && state.turns.length > 1) {
      for (let i = 0; i < state.turns.length - 1; i++) {
        const prev = state.turns[i];
        if (prev.responseEl) state.collapsedIds.add(prev.id);
      }
    }
  }

  function updateCollapseAllLabel() {
    if (!ui.btnCollapseAll) return;
    const collapsible = state.turns.filter((t) => t.responseEl);
    const allCollapsed =
      collapsible.length > 0 && collapsible.every((t) => state.collapsedIds.has(t.id));
    ui.btnCollapseAll.textContent = allCollapsed ? 'Expand all' : 'Collapse all';
  }

  function syncInlineBars() {
    for (const turn of state.turns) {
      if (!turn.responseEl || !turn.responseEl.parentElement) continue;
      let bar = turn.responseEl.parentElement.querySelector(
        `.chatatlas-response-bar[data-turn-id="${CSS.escape(turn.id)}"]`
      );

      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'chatatlas-response-bar';
        bar.setAttribute('data-turn-id', turn.id);
        bar.innerHTML = `
          <button type="button" data-action="toggle"></button>
          <span class="chatatlas-sep"></span>
          <button type="button" data-action="bookmark"></button>
          <span class="chatatlas-meta"></span>
        `;
        turn.responseEl.parentElement.insertBefore(bar, turn.responseEl);

        bar.querySelector('[data-action="toggle"]').addEventListener('click', (e) => {
          e.stopPropagation();
          toggleCollapseTurn(turn.id);
        });
        bar.querySelector('[data-action="bookmark"]').addEventListener('click', (e) => {
          e.stopPropagation();
          toggleBookmark(turn);
        });
      }

      const isCollapsed = state.collapsedIds.has(turn.id);
      const saved = isBookmarked(turn.id);
      const words = countWords(turn.responseText);
      const codeCount = turn.codeBlocks ? turn.codeBlocks.length : 0;

      bar.querySelector('[data-action="toggle"]').textContent = isCollapsed
        ? '▸ Expand response'
        : '▾ Collapse';
      bar.querySelector('[data-action="bookmark"]').textContent = saved ? '★ Saved' : '☆ Save';
      const metaParts = [];
      if (words > 0) metaParts.push(`${words} words`);
      if (codeCount > 0) metaParts.push(`${codeCount} code`);
      bar.querySelector('.chatatlas-meta').textContent = metaParts.join(' · ');
      setElementCollapsed(turn.responseEl, isCollapsed);
    }
  }

  // --- In-Page Match Highlighting (CSS Custom Highlight API — safe for React/Vue) ---
  function clearPageHighlights() {
    state.searchMatches = [];
    state.activeMatchIndex = -1;
    if (typeof CSS !== 'undefined' && CSS.highlights) {
      CSS.highlights.delete('chatatlas-match');
      CSS.highlights.delete('chatatlas-match-active');
    }
    if (ui.matchBar) ui.matchBar.classList.remove('visible');
  }

  function updatePageHighlights() {
    const query = state.searchQuery.trim().toLowerCase();
    if (!query || query.length < 2) {
      clearPageHighlights();
      return;
    }

    const ranges = [];
    for (const turn of state.turns) {
      const roots = [turn.questionEl, turn.responseEl].filter(Boolean);
      for (const root of roots) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
          acceptNode(node) {
            if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
            const p = node.parentElement;
            if (p && (p.closest('.chatatlas-response-bar') || p.tagName === 'SCRIPT' || p.tagName === 'STYLE')) {
              return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
          }
        });
        let node;
        while ((node = walker.nextNode())) {
          const text = node.nodeValue.toLowerCase();
          let start = 0;
          let idx;
          while ((idx = text.indexOf(query, start)) !== -1) {
            const range = new Range();
            range.setStart(node, idx);
            range.setEnd(node, idx + query.length);
            ranges.push(range);
            start = idx + query.length;
            if (ranges.length >= 250) break;
          }
          if (ranges.length >= 250) break;
        }
      }
    }

    state.searchMatches = ranges;
    state.activeMatchIndex = ranges.length > 0 ? 0 : -1;

    if (typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined') {
      CSS.highlights.set('chatatlas-match', new Highlight(...ranges));
      if (state.activeMatchIndex >= 0) {
        CSS.highlights.set('chatatlas-match-active', new Highlight(ranges[0]));
      } else {
        CSS.highlights.delete('chatatlas-match-active');
      }
    }

    if (ui.matchBar) {
      ui.matchBar.classList.add('visible');
      ui.matchCount.textContent =
        ranges.length === 0 ? '0 matches' : `${state.activeMatchIndex + 1} / ${ranges.length} matches`;
    }
  }

  function stepPageMatch(dir) {
    const total = state.searchMatches.length;
    if (total === 0) return;
    state.activeMatchIndex = (state.activeMatchIndex + dir + total) % total;
    const range = state.searchMatches[state.activeMatchIndex];

    if (typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined') {
      CSS.highlights.set('chatatlas-match-active', new Highlight(range));
    }

    // Expand parent turn if collapsed
    const containerEl =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? range.startContainer
        : range.startContainer.parentElement;
    if (containerEl) {
      const ownerTurn = state.turns.find(
        (t) => (t.responseEl && t.responseEl.contains(containerEl)) || (t.questionEl && t.questionEl.contains(containerEl))
      );
      if (ownerTurn && state.collapsedIds.has(ownerTurn.id)) {
        toggleCollapseTurn(ownerTurn.id, false);
      }
      containerEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    ui.matchCount.textContent = `${state.activeMatchIndex + 1} / ${total} matches`;
  }

  // --- Export to Markdown / JSON ---
  function exportConversation(format, savedOnly) {
    const turns = savedOnly ? state.turns.filter((t) => isBookmarked(t.id)) : state.turns;
    if (turns.length === 0) {
      setStatus(savedOnly ? 'No saved turns to export' : 'Nothing to export');
      return;
    }

    const title = `${adapter.name} Conversation — ${new Date().toISOString().slice(0, 10)}`;
    const slug = `${adapter.name.toLowerCase()}-${savedOnly ? 'saved-' : ''}${Date.now()}`;
    let content = '';
    let mime = 'text/plain';
    let ext = format;

    if (format === 'json') {
      mime = 'application/json';
      const payload = {
        exportedBy: 'ChatAtlas',
        site: adapter.name,
        url: window.location.href,
        exportedAt: new Date().toISOString(),
        turns: turns.map((t) => {
          const ann = getTurnAnnotation(t.id);
          return {
            index: t.index + 1,
            label: ann.label || null,
            note: ann.note || null,
            divider: ann.divider || null,
            bookmarked: isBookmarked(t.id),
            question: t.questionText,
            response: t.responseText,
            codeBlocks: (t.codeBlocks || []).map((c) => ({ lang: c.lang, lines: c.lines, code: c.text }))
          };
        })
      };
      content = JSON.stringify(payload, null, 2);
    } else {
      mime = 'text/markdown';
      const lines = [`# ${title}`, '', `> Source: ${window.location.href}`, ''];
      for (const t of turns) {
        const ann = getTurnAnnotation(t.id);
        if (ann.divider) {
          lines.push(`---`, '', `## ${ann.divider}`, '');
        }
        const heading = ann.label ? `${t.index + 1}. ${ann.label}` : `Question ${t.index + 1}`;
        lines.push(`### ${heading}${isBookmarked(t.id) ? ' ★' : ''}`, '');
        if (ann.note) lines.push(`> **Note:** ${ann.note}`, '');
        lines.push(`**You:**`, '', t.questionText, '');
        if (t.responseText) {
          lines.push(`**${adapter.name}:**`, '', t.responseText, '');
        }
      }
      content = lines.join('\n');
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setStatus(`Exported ${turns.length} turns (.${ext})`);
  }

  // --- Helpers ---
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function buildSnippetHtml(text, query) {
    const lower = text.toLowerCase();
    const q = query.toLowerCase();
    const idx = lower.indexOf(q);
    if (idx === -1) return '';
    const start = Math.max(0, idx - 32);
    const end = Math.min(text.length, idx + q.length + 56);
    const prefix = start > 0 ? '…' : '';
    const suffix = end < text.length ? '…' : '';
    return `${prefix}${escapeHtml(text.slice(start, idx))}<mark>${escapeHtml(text.slice(idx, idx + q.length))}</mark>${escapeHtml(text.slice(idx + q.length, end))}${suffix}`;
  }

  // --- Rendering ---
  function renderTabs() {
    if (!ui.tabAll) return;
    ui.tabAll.classList.toggle('active', state.filterTab === 'all');
    ui.tabSaved.classList.toggle('active', state.filterTab === 'saved');
    const savedTotal = state.turns.filter((t) => isBookmarked(t.id)).length;
    ui.savedCount.textContent = String(savedTotal);
  }

  function renderHeaderCounts() {
    const count = state.turns.length;
    const respCount = state.turns.filter((t) => t.responseEl).length;
    ui.fabCount.textContent = String(count);
    ui.adapterLabel.textContent =
      count > 0
        ? `${adapter.name} · ${count} Q / ${respCount} A`
        : `${adapter.name} · 0 questions`;
  }

  function renderList() {
    if (!ui.turnList) return;
    const q = state.searchQuery.trim().toLowerCase();

    const filtered = state.turns.filter((turn) => {
      if (state.filterTab === 'saved' && !isBookmarked(turn.id)) return false;
      if (!q) return true;
      const ann = getTurnAnnotation(turn.id);
      return (
        turn.questionText.toLowerCase().includes(q) ||
        turn.responseText.toLowerCase().includes(q) ||
        (ann.label || '').toLowerCase().includes(q) ||
        (ann.note || '').toLowerCase().includes(q)
      );
    });

    ui.turnList.innerHTML = '';

    if (state.turns.length === 0) {
      ui.turnList.innerHTML = `
        <div class="empty-state">
          No messages detected yet.<br/>
          Start a conversation and ChatAtlas will automatically index every question.
        </div>
      `;
      return;
    }

    if (filtered.length === 0) {
      ui.turnList.innerHTML = `
        <div class="empty-state">
          ${state.filterTab === 'saved' && !q
            ? 'No bookmarked turns in this conversation yet.<br/>Click ☆ on any question or response to save it.'
            : `No matches for "<strong>${escapeHtml(state.searchQuery)}</strong>".`}
        </div>
      `;
      return;
    }

    const maxWords = Math.max(
      200,
      ...state.turns.map((t) => countWords(t.responseText))
    );

    const fragment = document.createDocumentFragment();
    for (const turn of filtered) {
      const ann = getTurnAnnotation(turn.id);
      const saved = isBookmarked(turn.id);
      const collapsed = state.collapsedIds.has(turn.id);
      const active = state.activeTurnId === turn.id;
      const words = countWords(turn.responseText);
      const lengthPct = Math.min(100, Math.round((words / maxWords) * 100));
      const codeBlocks = turn.codeBlocks || [];
      const codeExpanded = state.expandedCodeTurnIds.has(turn.id);
      const editing = state.editingTurnId === turn.id;
      const displayTitle = ann.label || turn.questionText;

      if (ann.divider) {
        const divEl = document.createElement('div');
        divEl.className = 'section-divider';
        divEl.innerHTML = `<span class="section-divider-label" title="Click to edit section divider">${escapeHtml(ann.divider)}</span>`;
        divEl.querySelector('.section-divider-label').addEventListener('click', () => {
          state.editingTurnId = state.editingTurnId === turn.id ? null : turn.id;
          renderList();
        });
        fragment.appendChild(divEl);
      }

      const responseMatchSnippet =
        q &&
        !displayTitle.toLowerCase().includes(q) &&
        !turn.questionText.toLowerCase().includes(q) &&
        turn.responseText.toLowerCase().includes(q)
          ? buildSnippetHtml(turn.responseText, q)
          : '';

      const card = document.createElement('div');
      card.className = `turn-card${active ? ' active' : ''}`;
      card.setAttribute('data-turn-id', turn.id);

      const metaHtml = [];
      if (words > 0) {
        metaHtml.push(`<span class="meta-chip">${words}w</span>`);
        metaHtml.push(`<span class="length-bar" title="Relative response length"><span class="length-bar-fill" style="width:${lengthPct}%"></span></span>`);
      }
      if (codeBlocks.length > 0) {
        metaHtml.push(
          `<button type="button" class="meta-chip code-chip" data-action="toggle-code" title="Show code snippets">&lt;/&gt; ${codeBlocks.length}</button>`
        );
      }

      card.innerHTML = `
        <div class="turn-item">
          <span class="turn-num">${turn.index + 1}</span>
          <div class="turn-body">
            <div class="turn-q${ann.label ? ' custom-label' : ''}" title="${escapeHtml(turn.questionText)}">${escapeHtml(displayTitle)}</div>
            ${ann.note ? `<div class="turn-note">${escapeHtml(ann.note)}</div>` : ''}
            ${metaHtml.length > 0 ? `<div class="turn-meta">${metaHtml.join('')}</div>` : ''}
            ${responseMatchSnippet ? `<div class="turn-snippet">${responseMatchSnippet}</div>` : ''}
          </div>
          <div class="turn-actions">
            <button type="button" class="mini-btn edit${ann.label || ann.note || ann.divider ? ' active' : ''}" title="Label, note, or section divider">✎</button>
            <button type="button" class="mini-btn bookmark${saved ? ' active' : ''}" title="${saved ? 'Remove bookmark' : 'Bookmark'}">${saved ? '★' : '☆'}</button>
            ${turn.responseEl ? `<button type="button" class="mini-btn collapse${collapsed ? ' active' : ''}" title="${collapsed ? 'Expand response' : 'Collapse response'}">${collapsed ? '▸' : '▾'}</button>` : ''}
          </div>
        </div>
      `;

      card.querySelector('.turn-item').addEventListener('click', (e) => {
        if (e.target.closest('.mini-btn') || e.target.closest('[data-action="toggle-code"]')) return;
        jumpToTurn(turn);
      });

      const codeToggleBtn = card.querySelector('[data-action="toggle-code"]');
      if (codeToggleBtn) {
        codeToggleBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (state.expandedCodeTurnIds.has(turn.id)) {
            state.expandedCodeTurnIds.delete(turn.id);
          } else {
            state.expandedCodeTurnIds.add(turn.id);
          }
          renderList();
        });
      }

      card.querySelector('.edit').addEventListener('click', (e) => {
        e.stopPropagation();
        state.editingTurnId = editing ? null : turn.id;
        renderList();
      });

      card.querySelector('.bookmark').addEventListener('click', (e) => {
        e.stopPropagation();
        toggleBookmark(turn);
      });

      const collapseBtn = card.querySelector('.collapse');
      if (collapseBtn) {
        collapseBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleCollapseTurn(turn.id);
        });
      }

      if (codeExpanded && codeBlocks.length > 0) {
        const drawer = document.createElement('div');
        drawer.className = 'code-drawer';
        for (const block of codeBlocks) {
          const row = document.createElement('div');
          row.className = 'code-row';
          row.innerHTML = `
            <span class="code-row-label" title="Jump to snippet">${escapeHtml(block.lang)} · ${block.lines}L</span>
            <button type="button" class="pill-btn small" data-action="copy">Copy</button>
          `;
          row.querySelector('.code-row-label').addEventListener('click', () => jumpToCodeBlock(turn, block));
          row.querySelector('[data-action="copy"]').addEventListener('click', async (e) => {
            e.stopPropagation();
            try {
              await navigator.clipboard.writeText(block.text);
              e.target.textContent = 'Copied!';
              setStatus(`Copied ${block.lang} snippet`);
              setTimeout(() => { e.target.textContent = 'Copy'; }, 1100);
            } catch (_) {
              setStatus('Clipboard blocked');
            }
          });
          drawer.appendChild(row);
        }
        card.appendChild(drawer);
      }

      if (editing) {
        const box = document.createElement('div');
        box.className = 'editor-box';
        box.innerHTML = `
          <input class="editor-input" data-field="label" placeholder="Custom label (optional)" value="${escapeHtml(ann.label || '')}" />
          <input class="editor-input" data-field="note" placeholder="Quick note (optional)" value="${escapeHtml(ann.note || '')}" />
          <input class="editor-input" data-field="divider" placeholder="Section divider above (e.g. Auth Fix)" value="${escapeHtml(ann.divider || '')}" />
          <div class="editor-actions">
            <button type="button" class="pill-btn small danger" data-action="clear">Clear</button>
            <button type="button" class="pill-btn small" data-action="cancel">Cancel</button>
            <button type="button" class="pill-btn small" data-action="save">Save</button>
          </div>
        `;
        const save = () => {
          const label = box.querySelector('[data-field="label"]').value.trim();
          const note = box.querySelector('[data-field="note"]').value.trim();
          const divider = box.querySelector('[data-field="divider"]').value.trim();
          state.editingTurnId = null;
          saveTurnAnnotation(turn.id, { label, note, divider });
          setStatus('Saved label/note');
        };
        box.querySelector('[data-action="save"]').addEventListener('click', save);
        box.querySelector('[data-action="cancel"]').addEventListener('click', () => {
          state.editingTurnId = null;
          renderList();
        });
        box.querySelector('[data-action="clear"]').addEventListener('click', () => {
          state.editingTurnId = null;
          saveTurnAnnotation(turn.id, { label: '', note: '', divider: '' });
          setStatus('Cleared annotations');
        });
        box.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') save();
          if (e.key === 'Escape') {
            state.editingTurnId = null;
            renderList();
          }
        });
        card.appendChild(box);
      }

      fragment.appendChild(card);
    }

    ui.turnList.appendChild(fragment);
  }

  // --- Active Scroll Tracking & Progress Bar ---
  let scrollRaf = null;
  function attachScrollListener() {
    const newContainer = getScrollContainer(state.turns[0]?.questionEl);
    if (newContainer === state.scrollContainer) return;
    if (state.scrollContainer) state.scrollContainer.removeEventListener('scroll', onScroll);
    state.scrollContainer = newContainer;
    if (state.scrollContainer) state.scrollContainer.addEventListener('scroll', onScroll, { passive: true });
  }

  function onScroll() {
    if (scrollRaf || state.turns.length === 0) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = null;
      const sc = state.scrollContainer || document.scrollingElement;
      if (sc && ui.progressFill) {
        const maxScroll = Math.max(1, sc.scrollHeight - sc.clientHeight);
        const pct = Math.min(100, Math.max(0, (sc.scrollTop / maxScroll) * 100));
        ui.progressFill.style.width = `${pct.toFixed(1)}%`;
      }

      let best = null;
      const threshold = 160;
      for (const turn of state.turns) {
        const rect = turn.questionEl.getBoundingClientRect();
        if (rect.top <= threshold) best = turn;
        else break;
      }
      const nextId = (best || state.turns[0]).id;
      if (nextId !== state.activeTurnId) {
        state.activeTurnId = nextId;
        ui.turnList?.querySelectorAll('.turn-card').forEach((el) => {
          el.classList.toggle('active', el.getAttribute('data-turn-id') === nextId);
        });
      }
    });
  }

  // --- Indexing & Automatic Updates ---
  function refreshTurns() {
    if (window.location.href !== state.lastKnownUrl) {
      state.lastKnownUrl = window.location.href;
      const nextKey = adapter.getConversationKey(window.location);
      if (nextKey !== state.conversationKey) {
        state.conversationKey = nextKey;
        state.collapsedIds.clear();
        state.autoCollapsedOnce.clear();
        state.expandedCodeTurnIds.clear();
        state.editingTurnId = null;
        state.history = [];
        state.historyIndex = -1;
        state.activeTurnId = null;
        state.turnSignature = '';
        clearPageHighlights();
        updateHistoryButtons();
      }
    }

    const prevCount = state.turns.length;
    const turns = adapter.getTurns().map((t) => ({
      ...t,
      codeBlocks: extractCodeBlocks(t.responseEl)
    }));

    const signature = turns
      .map((t) => `${t.id}:${t.questionText.length}:${t.responseText.length}:${t.codeBlocks.length}`)
      .join('|');

    if (signature === state.turnSignature) return;

    state.turnSignature = signature;
    state.turns = turns;

    if (!state.activeTurnId && turns.length > 0) state.activeTurnId = turns[0].id;

    applyAutoCollapse(turns.length > prevCount && prevCount > 0);
    attachScrollListener();
    syncInlineBars();
    updateCollapseAllLabel();
    renderHeaderCounts();
    renderTabs();
    if (state.searchQuery.trim().length >= 2) updatePageHighlights();
    renderList();
  }

  let debounceTimer = null;
  function scheduleRefresh() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(refreshTurns, 260);
  }

  function startObserver() {
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (hostEl && hostEl.contains(m.target)) continue;
        if (
          m.target &&
          m.target.classList &&
          (m.target.classList.contains('chatatlas-response-bar') ||
            m.target.closest?.('.chatatlas-response-bar'))
        ) {
          continue;
        }
        scheduleRefresh();
        return;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    window.addEventListener('popstate', scheduleRefresh);
    setInterval(() => {
      if (window.location.href !== state.lastKnownUrl) scheduleRefresh();
    }, 1000);
  }

  // --- Popup Messaging ---
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.type === 'CHATATLAS_GET_STATUS') {
        sendResponse({
          site: adapter.name,
          open: state.open,
          questionCount: state.turns.length,
          bookmarkCount: state.turns.filter((t) => isBookmarked(t.id)).length
        });
      } else if (msg && msg.type === 'CHATATLAS_TOGGLE_SIDEBAR') {
        setOpen(!state.open);
        sendResponse({ open: state.open });
      }
    });
  }

  // --- Initialize ---
  async function init() {
    const [savedBookmarks, savedSettings, savedAnnotations] = await Promise.all([
      storage.get(STORAGE_KEYS.bookmarks, {}),
      storage.get(STORAGE_KEYS.settings, {}),
      storage.get(STORAGE_KEYS.annotations, {})
    ]);

    state.bookmarks = savedBookmarks || {};
    state.annotations = savedAnnotations || {};
    if (savedSettings) {
      if (typeof savedSettings.open === 'boolean') state.open = savedSettings.open;
      if (savedSettings.theme) state.theme = savedSettings.theme;
      if (savedSettings.side === 'left' || savedSettings.side === 'right') state.side = savedSettings.side;
      if (typeof savedSettings.width === 'number') {
        state.width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, savedSettings.width));
      }
      if (typeof savedSettings.autoCollapseLong === 'boolean') {
        state.autoCollapseLong = savedSettings.autoCollapseLong;
      }
      if (typeof savedSettings.autoCollapsePrevious === 'boolean') {
        state.autoCollapsePrevious = savedSettings.autoCollapsePrevious;
      }
    }

    injectPageStyles();
    buildSidebar();
    refreshTurns();
    startObserver();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
