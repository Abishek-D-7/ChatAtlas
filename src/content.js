/**
 * ChatAtlas Content Script
 *
 * 100% local, zero external requests, zero API costs.
 * Renders a Shadow-DOM sidebar so host page CSS never conflicts with ChatAtlas.
 */

(function () {
  'use strict';

  if (window.__CHATATLAS_LOADED__) return;
  window.__CHATATLAS_LOADED__ = true;

  const { detectAdapter, getScrollContainer } = window.ChatAtlasAdapters;
  const adapter = detectAdapter(window.location);

  // --- Constants ---
  const SIDEBAR_HOST_ID = 'chatatlas-root';
  const PAGE_STYLE_ID = 'chatatlas-page-styles';
  const STORAGE_KEYS = {
    bookmarks: 'chatatlas_bookmarks_v1',
    settings: 'chatatlas_settings_v1'
  };
  const MAX_HISTORY = 40;

  // --- State ---
  const state = {
    open: true,
    filterTab: 'all', // 'all' | 'saved'
    searchQuery: '',
    theme: 'auto', // 'auto' | 'light' | 'dark'
    conversationKey: adapter.getConversationKey(window.location),
    turns: [],
    activeTurnId: null,
    collapsedIds: new Set(),
    bookmarks: {}, // { [conversationKey]: { [turnId]: { questionPreview, savedAt } } }
    history: [], // Array<{ turnId: string | null, scrollTop: number }>
    historyIndex: -1,
    isNavigatingHistory: false,
    lastKnownUrl: window.location.href,
    scrollContainer: null,
    turnSignature: ''
  };

  // --- Local Storage Wrapper (chrome.storage.local with localStorage fallback) ---
  const storage = {
    async get(key, fallback) {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          const result = await chrome.storage.local.get(key);
          return result[key] !== undefined ? result[key] : fallback;
        }
      } catch (_) {
        // Fallback below
      }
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
      } catch (_) {
        // Fallback below
      }
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch (_) {
        // Ignore quota errors
      }
    }
  };

  // --- Minimal Host Page CSS (for collapsible responses & jump highlight) ---
  function injectPageStyles() {
    if (document.getElementById(PAGE_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = PAGE_STYLE_ID;
    style.textContent = `
      .chatatlas-response-bar {
        display: flex;
        align-items: center;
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
        gap: 5px;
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
        max-height: 0 !important;
        overflow: hidden !important;
        opacity: 0 !important;
        padding-top: 0 !important;
        padding-bottom: 0 !important;
        margin-top: 0 !important;
        margin-bottom: 0 !important;
        pointer-events: none !important;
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
        width: 312px;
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

      .sidebar.closed {
        transform: translateX(calc(100% + 24px));
        opacity: 0;
        pointer-events: none;
      }

      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 12px 10px;
        border-bottom: 1px solid var(--border);
        background: var(--bg-elev);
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
      }

      .brand-title {
        font-size: 13.5px;
        font-weight: 700;
        letter-spacing: -0.01em;
      }

      .brand-sub {
        font-size: 11px;
        color: var(--text-muted);
      }

      .icon-actions {
        display: flex;
        align-items: center;
        gap: 4px;
      }

      .icon-btn {
        appearance: none;
        border: 1px solid transparent;
        background: transparent;
        color: var(--text-muted);
        width: 28px;
        height: 28px;
        border-radius: 7px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        font-size: 14px;
        transition: background 120ms ease, color 120ms ease;
      }

      .icon-btn:hover:not(:disabled) {
        background: var(--bg-hover);
        color: var(--text);
      }

      .icon-btn:disabled {
        opacity: 0.35;
        cursor: default;
      }

      .controls {
        padding: 10px 12px 8px;
        display: flex;
        flex-direction: column;
        gap: 8px;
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
        font-size: 12.5px;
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
        font-size: 13px;
        padding: 2px 5px;
        display: none;
      }

      .search-clear.visible {
        display: inline-block;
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
        transition: background 120ms ease, color 120ms ease;
      }

      .tab-btn.active {
        background: var(--bg);
        color: var(--text);
        box-shadow: 0 1px 2px rgba(0,0,0,0.08);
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

      .turn-item {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 8px 9px;
        border-radius: 9px;
        border: 1px solid transparent;
        cursor: pointer;
        transition: background 110ms ease, border-color 110ms ease;
      }

      .turn-item:hover {
        background: var(--bg-hover);
      }

      .turn-item.active {
        background: var(--bg-active);
        border-color: var(--accent-soft);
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

      .turn-item.active .turn-num {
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
        flex-direction: column;
        gap: 2px;
        flex-shrink: 0;
      }

      .mini-btn {
        border: none;
        background: transparent;
        color: var(--text-muted);
        width: 22px;
        height: 22px;
        border-radius: 5px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        font-size: 12px;
        opacity: 0.65;
      }

      .turn-item:hover .mini-btn,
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

      .footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 12px;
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
    shell.innerHTML = `
      <button class="toggle-fab" id="fab" title="Open ChatAtlas (Alt+A)">
        <span>ChatAtlas</span>
        <span class="fab-count" id="fab-count">0</span>
      </button>

      <aside class="sidebar" id="sidebar" aria-label="ChatAtlas Conversation Navigator">
        <header class="header">
          <div class="brand">
            <span class="brand-dot" aria-hidden="true">A</span>
            <div class="brand-text">
              <span class="brand-title">ChatAtlas</span>
              <span class="brand-sub" id="adapter-label">${adapter.name} · 0 questions</span>
            </div>
          </div>
          <div class="icon-actions">
            <button class="icon-btn" id="btn-back" title="Back to previous position (Alt+[)" disabled>←</button>
            <button class="icon-btn" id="btn-forward" title="Forward (Alt+])" disabled>→</button>
            <button class="icon-btn" id="btn-theme" title="Toggle theme">◐</button>
            <button class="icon-btn" id="btn-close" title="Minimize ChatAtlas (Alt+A)">✕</button>
          </div>
        </header>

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
      adapterLabel: shadow.getElementById('adapter-label'),
      btnBack: shadow.getElementById('btn-back'),
      btnForward: shadow.getElementById('btn-forward'),
      btnTheme: shadow.getElementById('btn-theme'),
      btnClose: shadow.getElementById('btn-close'),
      searchInput: shadow.getElementById('search-input'),
      searchClear: shadow.getElementById('search-clear'),
      tabAll: shadow.getElementById('tab-all'),
      tabSaved: shadow.getElementById('tab-saved'),
      savedCount: shadow.getElementById('saved-count'),
      btnCollapseAll: shadow.getElementById('btn-collapse-all'),
      turnList: shadow.getElementById('turn-list'),
      statusText: shadow.getElementById('status-text')
    };

    bindUIEvents();
    applyOpenState();
  }

  function bindUIEvents() {
    ui.fab.addEventListener('click', () => setOpen(true));
    ui.btnClose.addEventListener('click', () => setOpen(false));
    ui.btnBack.addEventListener('click', navigateBack);
    ui.btnForward.addEventListener('click', navigateForward);
    ui.btnTheme.addEventListener('click', cycleTheme);

    ui.searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      ui.searchClear.classList.toggle('visible', state.searchQuery.length > 0);
      renderList();
    });

    ui.searchClear.addEventListener('click', () => {
      state.searchQuery = '';
      ui.searchInput.value = '';
      ui.searchClear.classList.remove('visible');
      renderList();
      ui.searchInput.focus();
    });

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
        state.searchQuery = '';
        ui.searchInput.value = '';
        ui.searchClear.classList.remove('visible');
        ui.searchInput.blur();
        renderList();
      }
    });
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
    const next = order[(order.indexOf(state.theme) + 1) % order.length];
    state.theme = next;
    ui.shell.setAttribute('data-theme', next);
    ui.statusText.textContent = `Theme: ${next}`;
    saveSettings();
  }

  async function saveSettings() {
    await storage.set(STORAGE_KEYS.settings, {
      open: state.open,
      theme: state.theme
    });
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
    const entry = {
      turnId: turnId || state.activeTurnId,
      scrollTop: getCurrentScrollTop()
    };

    // Trim forward entries when branching
    if (state.historyIndex < state.history.length - 1) {
      state.history = state.history.slice(0, state.historyIndex + 1);
    }

    const last = state.history[state.history.length - 1];
    if (last && Math.abs(last.scrollTop - entry.scrollTop) < 80 && last.turnId === entry.turnId) {
      return;
    }

    state.history.push(entry);
    if (state.history.length > MAX_HISTORY) {
      state.history.shift();
    }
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
      if (state.collapsedIds.has(turn.id)) {
        toggleCollapseTurn(turn.id, false);
      }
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

    ui.statusText.textContent = `History ${state.historyIndex + 1}/${state.history.length}`;
    renderList();
    setTimeout(() => {
      state.isNavigatingHistory = false;
    }, 350);
  }

  // --- Instant Navigation ---
  function jumpToTurn(turn) {
    // Save current reading position before jumping
    pushHistory(state.activeTurnId);

    // Ensure response is visible if user clicked a collapsed turn
    if (state.collapsedIds.has(turn.id)) {
      toggleCollapseTurn(turn.id, false);
    }

    const target = turn.responseEl || turn.questionEl;
    if (target) {
      (turn.questionEl || target).scrollIntoView({ behavior: 'smooth', block: 'start' });
      flashHighlight(target);
    }

    state.activeTurnId = turn.id;
    pushHistory(turn.id);
    renderList();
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
      ui.statusText.textContent = 'Bookmark removed';
    } else {
      conv[turn.id] = {
        questionPreview: turn.questionText.slice(0, 140),
        savedAt: Date.now()
      };
      ui.statusText.textContent = 'Saved bookmark';
    }
    state.bookmarks[state.conversationKey] = conv;
    await storage.set(STORAGE_KEYS.bookmarks, state.bookmarks);
    syncInlineBars();
    renderTabs();
    renderList();
  }

  // --- Collapsible Responses ---
  function countWords(text) {
    if (!text) return 0;
    return text.trim().split(/\s+/).filter(Boolean).length;
  }

  function toggleCollapseTurn(turnId, forceState) {
    const turn = state.turns.find((t) => t.id === turnId);
    if (!turn || !turn.responseEl) return;

    const shouldCollapse =
      typeof forceState === 'boolean' ? forceState : !state.collapsedIds.has(turnId);

    if (shouldCollapse) {
      state.collapsedIds.add(turnId);
      turn.responseEl.classList.add('chatatlas-collapsed-target');
    } else {
      state.collapsedIds.delete(turnId);
      turn.responseEl.classList.remove('chatatlas-collapsed-target');
    }

    syncInlineBars();
    updateCollapseAllLabel();
    renderList();
  }

  function toggleCollapseAll() {
    const collapsible = state.turns.filter((t) => t.responseEl);
    if (collapsible.length === 0) return;

    const allCollapsed = collapsible.every((t) => state.collapsedIds.has(t.id));
    for (const turn of collapsible) {
      if (allCollapsed) {
        state.collapsedIds.delete(turn.id);
        turn.responseEl.classList.remove('chatatlas-collapsed-target');
      } else {
        state.collapsedIds.add(turn.id);
        turn.responseEl.classList.add('chatatlas-collapsed-target');
      }
    }

    syncInlineBars();
    updateCollapseAllLabel();
    renderList();
    ui.statusText.textContent = allCollapsed ? 'All expanded' : 'All collapsed';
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
      const barId = `chatatlas-bar-${turn.id}`;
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

      bar.querySelector('[data-action="toggle"]').textContent = isCollapsed
        ? '▸ Expand response'
        : '▾ Collapse';
      bar.querySelector('[data-action="bookmark"]').textContent = saved ? '★ Saved' : '☆ Save';
      bar.querySelector('.chatatlas-meta').textContent = words > 0 ? `${words} words` : '';
      turn.responseEl.classList.toggle('chatatlas-collapsed-target', isCollapsed);
    }
  }

  // --- Search & Snippet Highlighting ---
  function escapeHtml(str) {
    return str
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
    const before = escapeHtml(text.slice(start, idx));
    const match = escapeHtml(text.slice(idx, idx + q.length));
    const after = escapeHtml(text.slice(idx + q.length, end));
    return `${prefix}${before}<mark>${match}</mark>${after}${suffix}`;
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
    ui.fabCount.textContent = String(count);
    ui.adapterLabel.textContent = `${adapter.name} · ${count} ${count === 1 ? 'question' : 'questions'}`;
  }

  function renderList() {
    if (!ui.turnList) return;
    const q = state.searchQuery.trim().toLowerCase();

    const filtered = state.turns.filter((turn) => {
      if (state.filterTab === 'saved' && !isBookmarked(turn.id)) return false;
      if (!q) return true;
      return (
        turn.questionText.toLowerCase().includes(q) ||
        turn.responseText.toLowerCase().includes(q)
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

    const fragment = document.createDocumentFragment();
    for (const turn of filtered) {
      const saved = isBookmarked(turn.id);
      const collapsed = state.collapsedIds.has(turn.id);
      const active = state.activeTurnId === turn.id;
      const responseMatchSnippet =
        q && !turn.questionText.toLowerCase().includes(q) && turn.responseText.toLowerCase().includes(q)
          ? buildSnippetHtml(turn.responseText, q)
          : '';

      const item = document.createElement('div');
      item.className = `turn-item${active ? ' active' : ''}`;
      item.setAttribute('data-turn-id', turn.id);
      item.innerHTML = `
        <span class="turn-num">${turn.index + 1}</span>
        <div class="turn-body">
          <div class="turn-q">${escapeHtml(turn.questionText)}</div>
          ${responseMatchSnippet ? `<div class="turn-snippet">${responseMatchSnippet}</div>` : ''}
        </div>
        <div class="turn-actions">
          <button type="button" class="mini-btn bookmark${saved ? ' active' : ''}" title="${saved ? 'Remove bookmark' : 'Bookmark this turn'}">${saved ? '★' : '☆'}</button>
          ${turn.responseEl ? `<button type="button" class="mini-btn collapse${collapsed ? ' active' : ''}" title="${collapsed ? 'Expand response' : 'Collapse response'}">${collapsed ? '▸' : '▾'}</button>` : ''}
        </div>
      `;

      item.addEventListener('click', (e) => {
        if (e.target.closest('.mini-btn')) return;
        jumpToTurn(turn);
      });

      item.querySelector('.bookmark').addEventListener('click', (e) => {
        e.stopPropagation();
        toggleBookmark(turn);
      });

      const collapseBtn = item.querySelector('.collapse');
      if (collapseBtn) {
        collapseBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleCollapseTurn(turn.id);
        });
      }

      fragment.appendChild(item);
    }

    ui.turnList.appendChild(fragment);
  }

  // --- Active Scroll Tracking ---
  let scrollRaf = null;
  function attachScrollListener() {
    const newContainer = getScrollContainer(state.turns[0]?.questionEl);
    if (newContainer === state.scrollContainer) return;

    if (state.scrollContainer) {
      state.scrollContainer.removeEventListener('scroll', onScroll);
    }
    state.scrollContainer = newContainer;
    if (state.scrollContainer) {
      state.scrollContainer.addEventListener('scroll', onScroll, { passive: true });
    }
  }

  function onScroll() {
    if (scrollRaf || state.turns.length === 0) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = null;
      let best = null;
      const threshold = 160;
      for (const turn of state.turns) {
        const rect = turn.questionEl.getBoundingClientRect();
        if (rect.top <= threshold) {
          best = turn;
        } else {
          break;
        }
      }
      const nextId = (best || state.turns[0]).id;
      if (nextId !== state.activeTurnId) {
        state.activeTurnId = nextId;
        const activeItems = ui.turnList?.querySelectorAll('.turn-item');
        if (activeItems) {
          activeItems.forEach((el) => {
            el.classList.toggle('active', el.getAttribute('data-turn-id') === nextId);
          });
        }
      }
    });
  }

  // --- Indexing & Automatic Updates ---
  function refreshTurns() {
    // Check for SPA conversation switch
    if (window.location.href !== state.lastKnownUrl) {
      state.lastKnownUrl = window.location.href;
      const nextKey = adapter.getConversationKey(window.location);
      if (nextKey !== state.conversationKey) {
        state.conversationKey = nextKey;
        state.collapsedIds.clear();
        state.history = [];
        state.historyIndex = -1;
        state.activeTurnId = null;
        state.turnSignature = '';
        updateHistoryButtons();
      }
    }

    const turns = adapter.getTurns();
    const signature = turns
      .map((t) => `${t.id}:${t.questionText.length}:${t.responseText.length}`)
      .join('|');

    if (signature === state.turnSignature) return;

    state.turnSignature = signature;
    state.turns = turns;

    if (!state.activeTurnId && turns.length > 0) {
      state.activeTurnId = turns[0].id;
    }

    attachScrollListener();
    syncInlineBars();
    updateCollapseAllLabel();
    renderHeaderCounts();
    renderTabs();
    renderList();
  }

  let debounceTimer = null;
  function scheduleRefresh() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(refreshTurns, 260);
  }

  function startObserver() {
    const observer = new MutationObserver((mutations) => {
      // Ignore mutations strictly inside ChatAtlas UI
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

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });

    // SPA navigation safety net
    window.addEventListener('popstate', scheduleRefresh);
    setInterval(() => {
      if (window.location.href !== state.lastKnownUrl) {
        scheduleRefresh();
      }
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
    const [savedBookmarks, savedSettings] = await Promise.all([
      storage.get(STORAGE_KEYS.bookmarks, {}),
      storage.get(STORAGE_KEYS.settings, { open: true, theme: 'auto' })
    ]);

    state.bookmarks = savedBookmarks || {};
    if (savedSettings) {
      if (typeof savedSettings.open === 'boolean') state.open = savedSettings.open;
      if (savedSettings.theme) state.theme = savedSettings.theme;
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
