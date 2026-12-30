/**
 * ChatAtlas Site Adapters
 *
 * Isolates all site-specific DOM selectors from the core UI logic.
 * If ChatGPT, Claude, or Gemini updates its HTML structure, only this file
 * needs to be tweaked.
 *
 * Each adapter exposes:
 *   name: string
 *   match(url): boolean
 *   getConversationKey(location): string
 *   getTurns(): Array<{
 *     id: string,
 *     index: number,
 *     questionEl: Element,
 *     responseEl: Element | null,
 *     questionText: string,
 *     responseText: string
 *   }>
 */

(function () {
  'use strict';

  function normalizeText(el, maxLen = 4000) {
    if (!el) return '';
    const text = (el.innerText || el.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
    return text.length > maxLen ? text.slice(0, maxLen) : text;
  }

  function simpleHash(str) {
    let hash = 2166136261;
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function makeTurnId(index, questionText, el) {
    const attrId =
      el.getAttribute('data-message-id') ||
      el.getAttribute('data-testid') ||
      el.closest('[data-message-id]')?.getAttribute('data-message-id') ||
      el.id;
    if (attrId && attrId.length < 120) {
      return `msg-${attrId}`;
    }
    return `t-${index}-${simpleHash(questionText.slice(0, 120))}`;
  }

  function pairSequentialMessages(userEls, assistantEls) {
    // Combine and sort all nodes in document order
    const items = [];
    for (const el of userEls) items.push({ role: 'user', el });
    for (const el of assistantEls) items.push({ role: 'assistant', el });

    items.sort((a, b) => {
      if (a.el === b.el) return 0;
      const pos = a.el.compareDocumentPosition(b.el);
      return pos & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });

    const turns = [];
    for (const item of items) {
      if (item.role === 'user') {
        const questionText = normalizeText(item.el, 500);
        if (!questionText) continue;
        turns.push({
          id: makeTurnId(turns.length, questionText, item.el),
          index: turns.length,
          questionEl: item.el,
          responseEl: null,
          questionText,
          responseText: ''
        });
      } else if (item.role === 'assistant' && turns.length > 0) {
        const last = turns[turns.length - 1];
        if (!last.responseEl) {
          last.responseEl = item.el;
          last.responseText = normalizeText(item.el, 6000);
        } else {
          // Some UIs render multiple blocks per assistant turn; keep the first
          // container for collapsing and append text for search.
          const extra = normalizeText(item.el, 3000);
          if (extra) last.responseText = `${last.responseText} ${extra}`.slice(0, 8000);
        }
      }
    }
    return turns;
  }

  function getScrollContainer(sampleEl) {
    let el = sampleEl ? sampleEl.parentElement : document.scrollingElement;
    while (el && el !== document.body && el !== document.documentElement) {
      const style = window.getComputedStyle(el);
      const overflowY = style.overflowY;
      if (
        (overflowY === 'auto' || overflowY === 'scroll') &&
        el.scrollHeight > el.clientHeight + 40
      ) {
        return el;
      }
      el = el.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  // --- ChatGPT Adapter ---
  const ChatGPTAdapter = {
    name: 'ChatGPT',
    match(loc) {
      return /(^|\.)chatgpt\.com$|(^|\.)chat\.openai\.com$/i.test(loc.hostname);
    },
    getConversationKey(loc) {
      return `chatgpt:${loc.pathname}`;
    },
    getTurns() {
      // Primary: explicit message-author-role markers
      let userEls = Array.from(document.querySelectorAll('[data-message-author-role="user"]'));
      let assistantEls = Array.from(document.querySelectorAll('[data-message-author-role="assistant"]'));

      if (userEls.length > 0) {
        return pairSequentialMessages(userEls, assistantEls);
      }

      // Fallback: conversation turn articles
      const articles = Array.from(document.querySelectorAll('article[data-testid^="conversation-turn-"]'));
      const turns = [];
      for (let i = 0; i < articles.length; i++) {
        const art = articles[i];
        const isUser = art.querySelector('[data-message-author-role="user"]') || (i % 2 === 0);
        if (isUser) {
          const text = normalizeText(art, 500);
          if (!text) continue;
          turns.push({
            id: makeTurnId(turns.length, text, art),
            index: turns.length,
            questionEl: art,
            responseEl: null,
            questionText: text,
            responseText: ''
          });
        } else if (turns.length > 0 && !turns[turns.length - 1].responseEl) {
          turns[turns.length - 1].responseEl = art;
          turns[turns.length - 1].responseText = normalizeText(art, 6000);
        }
      }
      return turns;
    }
  };

  // --- Claude Adapter ---
  const ClaudeAdapter = {
    name: 'Claude',
    match(loc) {
      return /(^|\.)claude\.ai$/i.test(loc.hostname);
    },
    getConversationKey(loc) {
      return `claude:${loc.pathname}`;
    },
    getTurns() {
      const userEls = Array.from(
        document.querySelectorAll('[data-testid="user-message"], .font-user-message')
      ).filter((el, idx, arr) => !arr.some((other) => other !== el && other.contains(el)));

      const assistantEls = Array.from(
        document.querySelectorAll(
          '[data-testid="assistant-message"], .font-claude-message, .font-claude-response'
        )
      ).filter((el, idx, arr) => !arr.some((other) => other !== el && other.contains(el)));

      if (userEls.length > 0) {
        return pairSequentialMessages(userEls, assistantEls);
      }

      // Fallback using turn containers
      const blocks = Array.from(document.querySelectorAll('main [class*="group"]')).filter((el) =>
        el.querySelector('.whitespace-pre-wrap, .standard-markdown')
      );
      if (blocks.length >= 2) {
        const u = blocks.filter((_, i) => i % 2 === 0);
        const a = blocks.filter((_, i) => i % 2 === 1);
        return pairSequentialMessages(u, a);
      }
      return [];
    }
  };

  // --- Gemini Adapter ---
  const GeminiAdapter = {
    name: 'Gemini',
    match(loc) {
      return /(^|\.)gemini\.google\.com$/i.test(loc.hostname);
    },
    getConversationKey(loc) {
      return `gemini:${loc.pathname}`;
    },
    getTurns() {
      const userEls = Array.from(
        document.querySelectorAll('user-query, .user-query-container, [data-test-id="user-query"]')
      ).filter((el, idx, arr) => !arr.some((other) => other !== el && other.contains(el)));

      const assistantEls = Array.from(
        document.querySelectorAll('model-response, .model-response-container, message-content')
      ).filter((el, idx, arr) => !arr.some((other) => other !== el && other.contains(el)));

      if (userEls.length > 0) {
        return pairSequentialMessages(userEls, assistantEls);
      }
      return [];
    }
  };

  // --- Generic Fallback Adapter ---
  const GenericAdapter = {
    name: 'Chat',
    match() {
      return true;
    },
    getConversationKey(loc) {
      return `generic:${loc.hostname}${loc.pathname}`;
    },
    getTurns() {
      const userEls = Array.from(
        document.querySelectorAll('[data-role="user"], .user-message, .message.user')
      );
      const assistantEls = Array.from(
        document.querySelectorAll('[data-role="assistant"], .assistant-message, .message.assistant')
      );
      return pairSequentialMessages(userEls, assistantEls);
    }
  };

  const ADAPTERS = [ChatGPTAdapter, ClaudeAdapter, GeminiAdapter, GenericAdapter];

  function detectAdapter(loc = window.location) {
    return ADAPTERS.find((a) => a.match(loc)) || GenericAdapter;
  }

  window.ChatAtlasAdapters = {
    detectAdapter,
    getScrollContainer,
    normalizeText
  };
})();
