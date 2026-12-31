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
      // Strategy 1: explicit data-message-author-role markers
      const userEls = Array.from(
        document.querySelectorAll('[data-message-author-role="user"]')
      ).filter((el, _, arr) => !arr.some((other) => other !== el && other.contains(el)));
      const assistantEls = Array.from(
        document.querySelectorAll('[data-message-author-role="assistant"]')
      ).filter((el, _, arr) => !arr.some((other) => other !== el && other.contains(el)));

      if (userEls.length > 0) {
        return pairSequentialMessages(userEls, assistantEls);
      }

      // Strategy 2: data-turn="user" / data-turn="assistant" (newer ChatGPT markup)
      const turnUsers = Array.from(document.querySelectorAll('[data-turn="user"]'));
      const turnAssistants = Array.from(document.querySelectorAll('[data-turn="assistant"]'));
      if (turnUsers.length > 0) {
        return pairSequentialMessages(turnUsers, turnAssistants);
      }

      // Strategy 3: conversation turn articles or sections
      const articles = Array.from(
        document.querySelectorAll(
          'article[data-testid^="conversation-turn-"], section[data-testid^="conversation-turn-"], [data-testid^="conversation-turn-"]'
        )
      ).filter((el, _, arr) => !arr.some((other) => other !== el && other.contains(el)));

      if (articles.length > 0) {
        const turns = [];
        for (let i = 0; i < articles.length; i++) {
          const art = articles[i];
          const srHeading = (art.querySelector('h4, h5, h6')?.textContent || '').toLowerCase();
          const hasUserAttr = Boolean(
            art.querySelector('[data-message-author-role="user"], [data-turn="user"]') ||
              art.getAttribute('data-turn') === 'user' ||
              srHeading.includes('you said')
          );
          const hasAssistantAttr = Boolean(
            art.querySelector('[data-message-author-role="assistant"], [data-turn="assistant"], .markdown') ||
              art.getAttribute('data-turn') === 'assistant' ||
              srHeading.includes('chatgpt said')
          );
          const isUser = hasUserAttr || (!hasAssistantAttr && i % 2 === 0);

          if (isUser) {
            const qNode =
              art.querySelector('.whitespace-pre-wrap, [data-message-author-role="user"]') || art;
            const text = normalizeText(qNode, 500);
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
        if (turns.length > 0) return turns;
      }

      // Strategy 4: fallback on user bubble / markdown prose inside <main>
      const main = document.querySelector('main') || document.body;
      const bubbleUsers = Array.from(main.querySelectorAll('.user-message-bubble-color, [class*="user-message"]'));
      const mdResponses = Array.from(main.querySelectorAll('.markdown'));
      if (bubbleUsers.length > 0) {
        return pairSequentialMessages(bubbleUsers, mdResponses);
      }

      return [];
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
      // Primary: pair inside each Gemini conversation turn container
      const containers = Array.from(document.querySelectorAll('.conversation-container'));
      if (containers.length > 0) {
        const turns = [];
        for (const box of containers) {
          const questionEl =
            box.querySelector('user-query, .user-query-container, [data-test-id="user-query"]');
          const responseEl =
            box.querySelector('model-response') ||
            box.querySelector('response-container') ||
            box.querySelector('.model-response-container, .response-container') ||
            box.querySelector('message-content, .markdown-main-panel') ||
            (box.nextElementSibling &&
            box.nextElementSibling.matches?.('model-response, response-container, .model-response-container')
              ? box.nextElementSibling
              : null);
          if (!questionEl) continue;
          const questionText = normalizeText(questionEl, 500);
          if (!questionText) continue;
          turns.push({
            id: makeTurnId(turns.length, questionText, box),
            index: turns.length,
            questionEl,
            responseEl: responseEl || null,
            questionText,
            responseText: responseEl ? normalizeText(responseEl, 6000) : ''
          });
        }
        if (turns.length > 0) return turns;
      }

      // Fallback: flat DOM scan in document order
      const userEls = Array.from(
        document.querySelectorAll('user-query, .user-query-container, [data-test-id="user-query"]')
      ).filter((el, idx, arr) => !arr.some((other) => other !== el && other.contains(el)));

      const assistantEls = Array.from(
        document.querySelectorAll(
          'model-response, response-container, .model-response-container, .response-container, message-content, .markdown-main-panel, [data-message-author-role="model"]'
        )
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

  function extractCodeBlocks(el) {
    if (!el) return [];
    const pres = Array.from(el.querySelectorAll('pre'));
    return pres
      .map((pre, i) => {
        const codeEl = pre.querySelector('code') || pre;
        const langMatch = (codeEl.className || '').match(/language-([a-zA-Z0-9_+#-]+)/);
        const raw = (codeEl.innerText || codeEl.textContent || '').trim();
        if (!raw) return null;
        return {
          index: i,
          lang: langMatch ? langMatch[1] : 'code',
          text: raw,
          lines: raw.split('\n').length,
          el: pre
        };
      })
      .filter(Boolean);
  }

  window.ChatAtlasAdapters = {
    detectAdapter,
    getScrollContainer,
    normalizeText,
    extractCodeBlocks
  };
})();
