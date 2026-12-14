// TriHelix Translate MV3 Service Worker.
// Handles local OpenAI SSE streaming (bypassing page CSP), context menus, keyboard shortcuts, and health checks.

import { loadSettings, saveSettings, buildTranslationMessages } from "./shared/config.js";
import { streamChatCompletion, probeEndpoint } from "./shared/sse.js";

const MENU_TRANSLATE_SEL = "trihelix-translate-selection";
const MENU_TRANSLATE_PAGE = "trihelix-translate-page";
const MENU_OPEN_PANEL = "trihelix-open-sidepanel";

function registerContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_TRANSLATE_SEL,
      title: "Translate selection with TriHelix (Local NPU)",
      contexts: ["selection"]
    });
    chrome.contextMenus.create({
      id: MENU_TRANSLATE_PAGE,
      title: "Toggle full-page bilingual translation",
      contexts: ["page"]
    });
    chrome.contextMenus.create({
      id: MENU_OPEN_PANEL,
      title: "Open TriHelix Translate side panel",
      contexts: ["page", "selection"]
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenus();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenus();
});

async function sendToActiveTab(tabId, message) {
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch {
    // Content script not yet injected (e.g. tab opened before extension install)
    try {
      await chrome.scripting.insertCSS({ target: { tabId }, files: ["content.css"] });
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
      await chrome.tabs.sendMessage(tabId, message);
    } catch {
      // Restricted chrome:// or extension page
    }
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === MENU_TRANSLATE_SEL && info.selectionText) {
    await sendToActiveTab(tab.id, {
      type: "TRANSLATE_SELECTION_POPOVER",
      text: info.selectionText
    });
  } else if (info.menuItemId === MENU_TRANSLATE_PAGE) {
    await sendToActiveTab(tab.id, { type: "TOGGLE_PAGE_TRANSLATE" });
  } else if (info.menuItemId === MENU_OPEN_PANEL) {
    if (info.selectionText) {
      await chrome.storage.local.set({ pendingSidePanelText: info.selectionText });
    }
    await chrome.sidePanel.open({ tabId: tab.id });
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  if (command === "toggle-page-translate") {
    await sendToActiveTab(tab.id, { type: "TOGGLE_PAGE_TRANSLATE" });
  } else if (command === "open-side-panel") {
    await chrome.sidePanel.open({ tabId: tab.id });
  }
});

// Streaming translation over long-lived chrome.runtime.Port (supports instant cancel on port disconnect!)
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "trihelix-stream") return;
  let activeController = null;

  port.onDisconnect.addListener(() => {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  });

  port.onMessage.addListener(async (msg) => {
    if (msg?.type === "ABORT") {
      if (activeController) {
        activeController.abort();
        activeController = null;
      }
      return;
    }
    if (msg?.type !== "TRANSLATE") return;

    if (activeController) activeController.abort();
    const controller = new AbortController();
    activeController = controller;

    const reqId = msg.reqId || 0;
    try {
      const settings = await loadSettings();
      const targetLang = msg.targetLang || settings.targetLang;
      const effectiveSettings = msg.settingsOverride
        ? { ...settings, ...msg.settingsOverride }
        : settings;
      const messages = buildTranslationMessages({
        text: msg.text || "",
        targetLang,
        settings: effectiveSettings
      });

      const res = await streamChatCompletion({
        endpointUrl: effectiveSettings.endpointUrl,
        apiKey: effectiveSettings.apiKey,
        model: effectiveSettings.model,
        messages,
        temperature: effectiveSettings.temperature,
        maxTokens: msg.maxTokens || effectiveSettings.maxTokens,
        signal: controller.signal,
        onDelta: (delta, fullText) => {
          try {
            port.postMessage({ type: "DELTA", reqId, delta, fullText });
          } catch {
            controller.abort();
          }
        }
      });

      try {
        port.postMessage({
          type: "DONE",
          reqId,
          text: res.text,
          ttftMs: Math.round(res.ttftMs),
          totalMs: Math.round(res.totalMs),
          approxTokens: res.approxTokens
        });
      } catch {
        // Port already closed
      }
    } catch (err) {
      if (err?.name === "AbortError") {
        try {
          port.postMessage({ type: "ABORTED", reqId });
        } catch {}
      } else {
        try {
          port.postMessage({
            type: "ERROR",
            reqId,
            error: err?.message || "Translation failed"
          });
        } catch {}
      }
    } finally {
      if (activeController === controller) activeController = null;
    }
  });
});

// One-shot messages for popup, sidepanel, and content script
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (msg?.type === "GET_SETTINGS") {
      sendResponse({ ok: true, settings: await loadSettings() });
    } else if (msg?.type === "SAVE_SETTINGS") {
      const settings = await saveSettings(msg.patch);
      sendResponse({ ok: true, settings });
    } else if (msg?.type === "PROBE_ENDPOINT") {
      const settings = await loadSettings();
      const url = msg.endpointUrl || settings.endpointUrl;
      const key = msg.apiKey !== undefined ? msg.apiKey : settings.apiKey;
      const status = await probeEndpoint(url, key);
      sendResponse({ ok: true, status });
    } else if (msg?.type === "OPEN_SIDEPANEL_WITH_TEXT") {
      if (msg.text) {
        await chrome.storage.local.set({ pendingSidePanelText: msg.text });
      }
      const tabId = sender?.tab?.id;
      if (tabId) {
        await chrome.sidePanel.open({ tabId });
      }
      sendResponse({ ok: true });
    } else if (msg?.type === "PAGE_ACTION") {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        sendResponse({ ok: false, error: "No active tab" });
        return;
      }
      await sendToActiveTab(tab.id, {
        type: msg.action,
        displayMode: msg.displayMode,
        targetLang: msg.targetLang
      });
      sendResponse({ ok: true });
    } else {
      sendResponse({ ok: false, error: "Unknown message type" });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err?.message || String(err) });
  });
  return true;
});
