# ChatAtlas

A local, privacy-first Chrome Extension (Manifest V3) for navigating long AI conversations on **ChatGPT**, **Claude**, and **Gemini**—with zero API calls, zero external requests, and no build step required.

## Features (v0.2.0)

- **Conversation Navigator**: Automatically lists every question in a clean Shadow DOM sidebar with live active-turn tracking as you scroll.
- **Instant Navigation**: Click any question to jump straight to its response with a brief highlight ring.
- **Collapsible Responses**: Inline collapse/expand bar above each assistant response (with word & code-block counts), plus **Collapse all / Expand all** in the sidebar.
- **Smart Auto-Collapse**: Settings panel (`⚙`) toggles for auto-collapsing long responses (>400 words) and collapsing previous answers when you ask a new question.
- **Back & Forward History**: Return to your previous reading position after jumping around (`←` / `→` buttons or `Alt+[` / `Alt+]`).
- **Search & In-Page Highlighting**: Live filter across questions, answers, labels, and notes with non-destructive CSS Custom Highlight API highlighting inside the chat page and **Prev / Next match** (`↑` / `↓`) controls.
- **Code-Block Jump & Copy**: `</>` badge on turns containing code blocks—expand to jump straight to or copy any snippet with language and line count.
- **Reading Progress & Length Bars**: Thin scroll progress bar under the header plus word-count pills and proportional length bars on each item.
- **Custom Labels, Notes & Section Dividers**: Click `✎` on any turn to give it a short custom title, attach a note, or insert a chapter divider above it (all saved locally).
- **Bookmarks**: Save important turns from the sidebar or inline response bar and filter by **Saved**.
- **Export**: One-click local download to **Markdown** (full chat or bookmarked turns only) or **JSON** from the Settings panel (`⚙`).
- **Resizable & Dockable Sidebar**: Drag the inner edge to resize (260px–540px) or click `⇄` to dock left or right.
- **Automatic Updates**: Debounced `MutationObserver` + SPA route watcher detects new messages, streaming updates, and conversation switches without refreshing.
- **Light / Dark Theme**: Follows your system theme by default with a manual Auto / Light / Dark toggle (`◐`).

## Install Locally in Chrome

1. Open `chrome://extensions` in Chrome (or any Chromium browser).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this folder (`/home/student/ChatAtlas`).
4. Open a conversation on [chatgpt.com](https://chatgpt.com), [claude.ai](https://claude.ai), or [gemini.google.com](https://gemini.google.com).
5. Refresh the tab if it was already open—the ChatAtlas sidebar will appear on the right.

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Alt + A` | Toggle sidebar open / minimized |
| `Alt + /` | Open sidebar and focus search |
| `Alt + [` | Back to previous reading position |
| `Alt + ]` | Forward in reading history |
| `Esc` | Clear and blur search |

## Architecture

```text
ChatAtlas/
├── manifest.json       # Manifest V3 config (storage + activeTab only)
├── icons/              # 16, 48, 128px extension icons
├── src/
│   ├── adapters.js     # Site-specific DOM selectors (ChatGPT, Claude, Gemini, fallback)
│   ├── content.js      # Shadow DOM sidebar, history, search, bookmarks, collapsible bars
│   ├── popup.html      # Toolbar popup markup
│   ├── popup.css       # Toolbar popup styling (light/dark aware)
│   └── popup.js        # Active-tab stats & sidebar toggle
└── README.md
```

### Privacy Guarantee
ChatAtlas only requests `storage` and `activeTab` permissions. It has **no background service worker**, **no analytics**, and **no network requests**. All bookmarks and UI preferences stay inside your browser's local storage.

## Iterating & Troubleshooting

- **A site changed its layout and questions aren't showing up?** Edit the matching adapter in [`src/adapters.js`](src/adapters.js), save, and click the **Reload** icon on the ChatAtlas card in `chrome://extensions`.
- **After any code edit**, reload the extension in `chrome://extensions` and refresh your AI chat tab.
