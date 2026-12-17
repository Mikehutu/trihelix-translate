// TriHelix Translate content script:
// 1. Shadow-DOM floating selection translate pill & streaming popover (zero CSS leakage, zero innerHTML).
// 2. Viewport-first full-page Bilingual / Replace DOM translator using IntersectionObserver.

(() => {
  if (window.__trihelixTranslateLoaded) return;
  window.__trihelixTranslateLoaded = true;

  const SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "CODE", "PRE", "KBD", "SAMP", "VAR",
    "SVG", "MATH", "CANVAS", "IFRAME", "TEXTAREA", "INPUT", "SELECT",
    "OPTION", "BUTTON", "AUDIO", "VIDEO", "IMG"
  ]);

  const BLOCK_SELECTOR = "p, h1, h2, h3, h4, h5, h6, li, blockquote, td, th, figcaption, dt, dd";

  const QUICK_LANGS = [
    "Finnish", "English", "German", "Chinese", "Japanese",
    "Spanish", "French", "Swedish", "Korean", "Russian", "Ukrainian", "Arabic"
  ];

  // =========================================================================
  // 1. Shadow DOM UI (Selection Pill + Streaming Popover)
  // =========================================================================
  let shadowHost = null;
  let shadowRoot = null;
  let pillBtn = null;
  let popoverEl = null;
  let popLangSelect = null;
  let popBodyEl = null;
  let popMetaEl = null;
  let popCopyBtn = null;
  let popPanelBtn = null;
  let activePort = null;
  let activeReqId = 0;
  let currentSelectedText = "";
  let cachedSettings = { targetLang: "Finnish", showSelectionPill: true, pageDisplayMode: "bilingual" };

  function refreshSettings() {
    try {
      chrome.runtime.sendMessage({ type: "GET_SETTINGS" }, (res) => {
        if (!chrome.runtime.lastError && res?.ok && res.settings) {
          cachedSettings = res.settings;
        }
      });
    } catch {
      // Extension reloaded
    }
  }
  refreshSettings();

  function ensureShadowUi() {
    if (shadowRoot) return;
    shadowHost = document.createElement("div");
    shadowHost.id = "trihelix-translate-root";
    shadowHost.style.all = "initial";
    shadowHost.style.position = "fixed";
    shadowHost.style.top = "0";
    shadowHost.style.left = "0";
    shadowHost.style.zIndex = "2147483647";
    shadowHost.style.pointerEvents = "none";
    document.documentElement.appendChild(shadowHost);

    shadowRoot = shadowHost.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      :host {
        color-scheme: light dark;
        --bg: #ffffff;
        --bg-elev: #f7f8f6;
        --text: #111815;
        --muted: #5f7068;
        --border: #e1e6e3;
        --accent: #0b6e5c;
        --accent-fg: #ffffff;
        --shadow: 0 12px 32px rgba(17, 24, 21, 0.14), 0 2px 6px rgba(17, 24, 21, 0.06);
      }
      @media (prefers-color-scheme: dark) {
        :host {
          --bg: #131917;
          --bg-elev: #0d1110;
          --text: #eef2f0;
          --muted: #8b9b94;
          --border: #242e2b;
          --accent: #2ec4a4;
          --accent-fg: #06211b;
          --shadow: 0 16px 40px rgba(0, 0, 0, 0.55);
        }
      }
      @supports (color: light-dark(white, black)) {
        :host {
          --bg: light-dark(#ffffff, #131917);
          --bg-elev: light-dark(#f7f8f6, #0d1110);
          --text: light-dark(#111815, #eef2f0);
          --muted: light-dark(#5f7068, #8b9b94);
          --border: light-dark(#e1e6e3, #242e2b);
          --accent: light-dark(#0b6e5c, #2ec4a4);
          --accent-fg: light-dark(#ffffff, #06211b);
        }
      }
      .pill {
        position: fixed;
        display: none;
        align-items: center;
        gap: 6px;
        padding: 5px 10px;
        border-radius: 999px;
        border: 1px solid var(--border);
        background: var(--bg);
        color: var(--text);
        font: 600 12px/1 system-ui, -apple-system, sans-serif;
        box-shadow: var(--shadow);
        cursor: pointer;
        pointer-events: auto;
        user-select: none;
      }
      .pill:hover {
        border-color: var(--accent);
      }
      .pill-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--accent);
      }
      .popover {
        position: fixed;
        display: none;
        flex-direction: column;
        width: min(400px, calc(100vw - 24px));
        max-height: min(360px, calc(100vh - 24px));
        border-radius: 12px;
        border: 1px solid var(--border);
        background: var(--bg);
        color: var(--text);
        font: 13px/1.5 system-ui, -apple-system, sans-serif;
        box-shadow: var(--shadow);
        pointer-events: auto;
        overflow: hidden;
      }
      .pop-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px;
        background: var(--bg-elev);
        border-bottom: 1px solid var(--border);
      }
      .pop-title {
        display: flex;
        align-items: center;
        gap: 6px;
        font-weight: 700;
        font-size: 12px;
      }
      .pop-controls {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      select.pop-lang {
        font: 500 12px/1.2 system-ui, -apple-system, sans-serif;
        padding: 3px 6px;
        border-radius: 6px;
        border: 1px solid var(--border);
        background: var(--bg);
        color: var(--text);
      }
      button.pop-btn {
        font: 500 11.5px/1 system-ui, -apple-system, sans-serif;
        padding: 5px 8px;
        border-radius: 6px;
        border: 1px solid var(--border);
        background: var(--bg);
        color: var(--text);
        cursor: pointer;
      }
      button.pop-btn:hover {
        border-color: var(--accent);
      }
      .pop-body {
        padding: 12px;
        overflow-y: auto;
        white-space: pre-wrap;
        word-break: break-word;
        min-height: 48px;
      }
      .pop-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 7px 10px;
        border-top: 1px solid var(--border);
        background: var(--bg-elev);
        font-size: 11px;
        color: var(--muted);
      }
      .pop-foot-actions {
        display: flex;
        gap: 6px;
      }
    `;
    shadowRoot.appendChild(style);

    // Floating pill button
    pillBtn = document.createElement("button");
    pillBtn.type = "button";
    pillBtn.className = "pill";
    const dot = document.createElement("span");
    dot.className = "pill-dot";
    const pillLabel = document.createElement("span");
    pillLabel.textContent = "Translate";
    pillBtn.append(dot, pillLabel);
    pillBtn.addEventListener("mousedown", (e) => e.preventDefault());
    pillBtn.addEventListener("click", () => {
      const rect = pillBtn.getBoundingClientRect();
      hidePill();
      openPopoverAndTranslate(currentSelectedText, rect.left, rect.bottom + 8);
    });
    shadowRoot.appendChild(pillBtn);

    // Popover card
    popoverEl = document.createElement("section");
    popoverEl.className = "popover";
    popoverEl.setAttribute("role", "dialog");
    popoverEl.setAttribute("aria-label", "TriHelix Translation");

    const head = document.createElement("div");
    head.className = "pop-head";

    const title = document.createElement("div");
    title.className = "pop-title";
    const tDot = document.createElement("span");
    tDot.className = "pill-dot";
    const tTxt = document.createElement("span");
    tTxt.textContent = "TriHelix NPU";
    title.append(tDot, tTxt);

    const controls = document.createElement("div");
    controls.className = "pop-controls";

    popLangSelect = document.createElement("select");
    popLangSelect.className = "pop-lang";
    popLangSelect.setAttribute("aria-label", "Target language");
    for (const lang of QUICK_LANGS) {
      const opt = document.createElement("option");
      opt.value = lang;
      opt.textContent = lang;
      popLangSelect.appendChild(opt);
    }
    popLangSelect.addEventListener("change", () => {
      cachedSettings.targetLang = popLangSelect.value;
      chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", patch: { targetLang: popLangSelect.value } });
      if (currentSelectedText) {
        startPopoverStream(currentSelectedText, popLangSelect.value);
      }
    });

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "pop-btn";
    closeBtn.textContent = "×";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.addEventListener("click", closePopover);

    controls.append(popLangSelect, closeBtn);
    head.append(title, controls);

    popBodyEl = document.createElement("div");
    popBodyEl.className = "pop-body";

    const foot = document.createElement("div");
    foot.className = "pop-foot";
    popMetaEl = document.createElement("span");
    popMetaEl.textContent = "Local NPU · 0% GPU";

    const actions = document.createElement("div");
    actions.className = "pop-foot-actions";

    popCopyBtn = document.createElement("button");
    popCopyBtn.type = "button";
    popCopyBtn.className = "pop-btn";
    popCopyBtn.textContent = "Copy";
    popCopyBtn.addEventListener("click", async () => {
      const txt = popBodyEl.textContent || "";
      if (!txt) return;
      try {
        await navigator.clipboard.writeText(txt);
        popCopyBtn.textContent = "Copied";
        setTimeout(() => { popCopyBtn.textContent = "Copy"; }, 1200);
      } catch {}
    });

    popPanelBtn = document.createElement("button");
    popPanelBtn.type = "button";
    popPanelBtn.className = "pop-btn";
    popPanelBtn.textContent = "Side Panel";
    popPanelBtn.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "OPEN_SIDEPANEL_WITH_TEXT", text: currentSelectedText });
      closePopover();
    });

    actions.append(popCopyBtn, popPanelBtn);
    foot.append(popMetaEl, actions);

    popoverEl.append(head, popBodyEl, foot);
    shadowRoot.appendChild(popoverEl);
  }

  function hidePill() {
    if (pillBtn) pillBtn.style.display = "none";
  }

  function closePopover() {
    if (activePort) {
      try { activePort.postMessage({ type: "ABORT" }); activePort.disconnect(); } catch {}
      activePort = null;
    }
    if (popoverEl) popoverEl.style.display = "none";
  }

  function clampCoords(x, y, width, height) {
    const pad = 12;
    const maxX = Math.max(pad, window.innerWidth - width - pad);
    const maxY = Math.max(pad, window.innerHeight - height - pad);
    return {
      left: Math.min(Math.max(pad, x), maxX),
      top: Math.min(Math.max(pad, y), maxY)
    };
  }

  function ensureLangOption(lang) {
    if (!popLangSelect) return;
    let found = false;
    for (const opt of popLangSelect.options) {
      if (opt.value === lang) { found = true; break; }
    }
    if (!found && lang) {
      const opt = document.createElement("option");
      opt.value = lang;
      opt.textContent = lang;
      popLangSelect.appendChild(opt);
    }
    popLangSelect.value = lang;
  }

  function startPopoverStream(text, targetLang) {
    if (activePort) {
      try { activePort.postMessage({ type: "ABORT" }); activePort.disconnect(); } catch {}
    }
    activeReqId += 1;
    const myReqId = activeReqId;
    popBodyEl.textContent = "Translating locally...";
    popMetaEl.textContent = `→ ${targetLang} · streaming...`;

    const port = chrome.runtime.connect({ name: "trihelix-stream" });
    activePort = port;
    let firstChunk = true;

    port.onMessage.addListener((msg) => {
      if (msg.reqId !== myReqId) return;
      if (msg.type === "STATUS") {
        popBodyEl.textContent = msg.status || "Waking local NPU…";
        popMetaEl.textContent = msg.status || "Waking…";
      } else if (msg.type === "DELTA") {
        if (firstChunk) {
          popBodyEl.textContent = "";
          firstChunk = false;
        }
        popBodyEl.textContent = msg.fullText;
      } else if (msg.type === "DONE") {
        popBodyEl.textContent = msg.text || "(empty)";
        const secs = Math.max(0.01, (msg.totalMs - msg.ttftMs) / 1000);
        const tps = msg.approxTokens > 1 ? ` · ${(msg.approxTokens / secs).toFixed(1)} tok/s` : "";
        popMetaEl.textContent = `TTFT ${msg.ttftMs} ms${tps}`;
        try { port.disconnect(); } catch {}
        if (activePort === port) activePort = null;
      } else if (msg.type === "ERROR") {
        popBodyEl.textContent = `Error: ${msg.error}\n\nMake sure TriHelix is running (./start.sh or .\\start.ps1).`;
        popMetaEl.textContent = "Offline / unreachable";
        try { port.disconnect(); } catch {}
        if (activePort === port) activePort = null;
      }
    });

    port.postMessage({
      type: "TRANSLATE",
      reqId: myReqId,
      text,
      targetLang
    });
  }

  function openPopoverAndTranslate(text, x, y) {
    ensureShadowUi();
    currentSelectedText = text;
    const lang = cachedSettings.targetLang || "Finnish";
    ensureLangOption(lang);
    const pos = clampCoords(x, y, 400, 220);
    popoverEl.style.left = `${pos.left}px`;
    popoverEl.style.top = `${pos.top}px`;
    popoverEl.style.display = "flex";
    startPopoverStream(text, lang);
  }

  // Show subtle selection pill when user highlights text
  document.addEventListener("mouseup", (e) => {
    if (shadowHost && (e.target === shadowHost || shadowHost.contains(e.target))) return;
    if (!cachedSettings.showSelectionPill) return;
    setTimeout(() => {
      const sel = window.getSelection();
      const text = sel ? sel.toString().trim() : "";
      if (!text || text.length < 2 || text.length > 4000) {
        hidePill();
        return;
      }
      if (sel.rangeCount === 0) return;
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      currentSelectedText = text;
      ensureShadowUi();
      const pos = clampCoords(rect.right - 20, rect.bottom + 6, 100, 32);
      pillBtn.style.left = `${pos.left}px`;
      pillBtn.style.top = `${pos.top}px`;
      pillBtn.style.display = "inline-flex";
    }, 20);
  });

  document.addEventListener("mousedown", (e) => {
    if (shadowHost && (e.target === shadowHost || shadowHost.contains(e.target))) return;
    hidePill();
    if (popoverEl && popoverEl.style.display === "flex") {
      closePopover();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      hidePill();
      closePopover();
    }
  });

  // =========================================================================
  // 2. Full-Page Viewport-First Bilingual / Replace Translator
  // =========================================================================
  let pageActive = false;
  let pageObserver = null;
  let pageQueue = [];
  let pageWorkerRunning = false;
  let pageActivePort = null;
  const originalTextMap = new WeakMap();
  const translatedNodes = new Set();

  function isTranslatableBlock(el) {
    if (!el || SKIP_TAGS.has(el.tagName)) return false;
    if (el.closest("code, pre, script, style, svg, nav, [contenteditable='true'], .trihelix-bilingual-block, #trihelix-translate-root")) {
      return false;
    }
    if (el.querySelector("p, h1, h2, h3, h4, h5, h6, blockquote")) {
      return false; // Prefer leaf text blocks so we don't duplicate containers
    }
    const text = (el.innerText || "").trim();
    if (text.length < 4 || text.length > 2500) return false;
    // Skip pure numbers/symbols
    if (!/[A-Za-z\u00C0-\u024F\u0400-\u04FF\u0600-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(text)) {
      return false;
    }
    return true;
  }

  function restorePage() {
    pageActive = false;
    pageQueue = [];
    if (pageObserver) {
      pageObserver.disconnect();
      pageObserver = null;
    }
    if (pageActivePort) {
      try { pageActivePort.postMessage({ type: "ABORT" }); pageActivePort.disconnect(); } catch {}
      pageActivePort = null;
    }
    document.querySelectorAll(".trihelix-bilingual-block").forEach((n) => n.remove());
    for (const el of translatedNodes) {
      if (originalTextMap.has(el)) {
        el.textContent = originalTextMap.get(el);
        originalTextMap.delete(el);
      }
      el.removeAttribute("data-trihelix-done");
    }
    translatedNodes.clear();
  }

  function translateBlockStreaming(el, displayMode, targetLang) {
    return new Promise((resolve) => {
      if (!pageActive || !el.isConnected) {
        resolve();
        return;
      }
      const sourceText = (el.innerText || "").trim();
      if (!sourceText) {
        resolve();
        return;
      }
      el.setAttribute("data-trihelix-done", "1");
      translatedNodes.add(el);

      let targetEl = null;
      if (displayMode === "replace") {
        originalTextMap.set(el, el.textContent);
        targetEl = el;
      } else {
        targetEl = document.createElement("span");
        targetEl.className = "trihelix-bilingual-block";
        targetEl.setAttribute("data-state", "loading");
        targetEl.textContent = "…";
        el.insertAdjacentElement("afterend", targetEl);
      }

      const port = chrome.runtime.connect({ name: "trihelix-stream" });
      pageActivePort = port;
      const reqId = Date.now() + Math.floor(Math.random() * 10000);

      port.onMessage.addListener((msg) => {
        if (msg.reqId !== reqId) return;
        if (msg.type === "DELTA") {
          if (displayMode !== "replace") targetEl.setAttribute("data-state", "streaming");
          targetEl.textContent = msg.fullText;
        } else if (msg.type === "DONE") {
          if (displayMode !== "replace") targetEl.setAttribute("data-state", "done");
          targetEl.textContent = msg.text;
          try { port.disconnect(); } catch {}
          if (pageActivePort === port) pageActivePort = null;
          resolve();
        } else if (msg.type === "ERROR" || msg.type === "ABORTED") {
          if (displayMode !== "replace") {
            targetEl.setAttribute("data-state", "error");
            targetEl.textContent = msg.type === "ERROR" ? `[TriHelix: ${msg.error}]` : "";
            if (msg.type === "ABORTED") targetEl.remove();
          }
          try { port.disconnect(); } catch {}
          if (pageActivePort === port) pageActivePort = null;
          resolve();
        }
      });

      port.postMessage({
        type: "TRANSLATE",
        reqId,
        text: sourceText,
        targetLang
      });
    });
  }

  async function drainPageQueue(displayMode, targetLang) {
    if (pageWorkerRunning) return;
    pageWorkerRunning = true;
    try {
      while (pageActive && pageQueue.length > 0) {
        const el = pageQueue.shift();
        if (!el || !el.isConnected || el.getAttribute("data-trihelix-done") === "1") continue;
        await translateBlockStreaming(el, displayMode, targetLang);
      }
    } finally {
      pageWorkerRunning = false;
    }
  }

  function startPageTranslation(displayModeOverride, targetLangOverride) {
    if (pageActive) restorePage();
    pageActive = true;
    const displayMode = displayModeOverride || cachedSettings.pageDisplayMode || "bilingual";
    const targetLang = targetLangOverride || cachedSettings.targetLang || "Finnish";

    const candidates = Array.from(document.querySelectorAll(BLOCK_SELECTOR)).filter(isTranslatableBlock);
    pageObserver = new IntersectionObserver(
      (entries) => {
        if (!pageActive) return;
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const el = entry.target;
            pageObserver.unobserve(el);
            if (el.getAttribute("data-trihelix-done") !== "1") {
              pageQueue.push(el);
            }
          }
        }
        drainPageQueue(displayMode, targetLang);
      },
      { rootMargin: "200px 0px" }
    );

    for (const el of candidates) {
      pageObserver.observe(el);
    }
  }

  // Listen for commands from background SW & popup
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    refreshSettings();
    if (msg?.type === "TRANSLATE_SELECTION_POPOVER") {
      const sel = window.getSelection();
      const text = (msg.text || (sel ? sel.toString() : "")).trim();
      if (text) {
        let x = window.innerWidth / 2 - 200;
        let y = 80;
        if (sel && sel.rangeCount > 0) {
          const r = sel.getRangeAt(0).getBoundingClientRect();
          if (r.width > 0 || r.height > 0) {
            x = r.left;
            y = r.bottom + 8;
          }
        }
        openPopoverAndTranslate(text, x, y);
      }
      sendResponse({ ok: true });
    } else if (msg?.type === "TOGGLE_PAGE_TRANSLATE") {
      if (pageActive) {
        restorePage();
      } else {
        startPageTranslation(msg.displayMode, msg.targetLang);
      }
      sendResponse({ ok: true, active: pageActive });
    } else if (msg?.type === "START_PAGE_TRANSLATE") {
      startPageTranslation(msg.displayMode, msg.targetLang);
      sendResponse({ ok: true, active: true });
    } else if (msg?.type === "RESTORE_PAGE") {
      restorePage();
      sendResponse({ ok: true, active: false });
    }
  });
})();
