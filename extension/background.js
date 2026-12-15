// TriHelix Translate MV3 Service Worker.
// Handles local OpenAI SSE streaming (bypassing page CSP), context menus, keyboard shortcuts,
// health checks, and on-demand NPU Wake (~0.55s) / Idle Auto-Sleep via Native Messaging.

import {
  loadSettings,
  saveSettings,
  buildTranslationMessages,
  isManagedLocalEndpoint
} from "./shared/config.js";
import { streamChatCompletion, probeEndpoint } from "./shared/sse.js";

const MENU_TRANSLATE_SEL = "trihelix-translate-selection";
const MENU_TRANSLATE_PAGE = "trihelix-translate-page";
const MENU_OPEN_PANEL = "trihelix-open-sidepanel";

const NATIVE_HOST_NAME = "com.trihelix.translate";
const IDLE_SLEEP_ALARM = "trihelix-idle-sleep";

let activeStreams = 0;
let pendingWakePromise = null;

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

/**
 * Send a one-shot command ("ping" | "status" | "start" | "stop") to the local
 * Native Messaging host (`com.trihelix.translate`).
 */
function callNativeHost(cmd) {
  return new Promise((resolve) => {
    if (!chrome.runtime?.sendNativeMessage) {
      resolve({ ok: false, hostMissing: true, error: "Native Messaging API unavailable" });
      return;
    }
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { cmd }, (response) => {
        const err = chrome.runtime.lastError;
        if (err) {
          const msg = err.message || "Native host unavailable";
          const hostMissing =
            /not found|forbidden|specified native messaging host/i.test(msg);
          resolve({ ok: false, hostMissing, error: msg });
          return;
        }
        resolve(response || { ok: false, error: "Empty response from native host" });
      });
    } catch (e) {
      resolve({ ok: false, hostMissing: true, error: e?.message || String(e) });
    }
  });
}

async function scheduleIdleSleep(settings) {
  const cfg = settings || (await loadSettings());
  await chrome.alarms.clear(IDLE_SLEEP_ALARM);
  const mins = Number(cfg.idleSleepMinutes) || 0;
  if (mins > 0 && isManagedLocalEndpoint(cfg.endpointUrl)) {
    chrome.alarms.create(IDLE_SLEEP_ALARM, { delayInMinutes: mins });
  }
}

async function clearIdleSleep() {
  await chrome.alarms.clear(IDLE_SLEEP_ALARM);
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== IDLE_SLEEP_ALARM) return;
  if (activeStreams > 0) return;
  const settings = await loadSettings();
  const mins = Number(settings.idleSleepMinutes) || 0;
  if (mins <= 0 || !isManagedLocalEndpoint(settings.endpointUrl)) return;
  await callNativeHost("stop");
});

/**
 * Deduplicated on-demand server wake: concurrent full-page translation blocks
 * share a single native-host `start` call (~0.55s cold load).
 */
async function ensureLocalServerRunning() {
  if (pendingWakePromise) return pendingWakePromise;
  pendingWakePromise = (async () => {
    const res = await callNativeHost("start");
    return res;
  })();
  try {
    return await pendingWakePromise;
  } finally {
    pendingWakePromise = null;
  }
}

async function sendToActiveTab(tabId, message) {
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch {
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

// Streaming translation over long-lived chrome.runtime.Port (supports instant cancel on port disconnect)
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
    activeStreams += 1;
    await clearIdleSleep();

    const reqId = msg.reqId || 0;
    let effectiveSettings = null;
    try {
      const settings = await loadSettings();
      const targetLang = msg.targetLang || settings.targetLang;
      effectiveSettings = msg.settingsOverride
        ? { ...settings, ...msg.settingsOverride }
        : settings;
      const messages = buildTranslationMessages({
        text: msg.text || "",
        targetLang,
        settings: effectiveSettings
      });

      const runStream = () =>
        streamChatCompletion({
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

      let res;
      try {
        res = await runStream();
      } catch (firstErr) {
        const canAutoWake =
          firstErr?.name !== "AbortError" &&
          effectiveSettings.autoWake !== false &&
          isManagedLocalEndpoint(effectiveSettings.endpointUrl) &&
          /failed to fetch|networkerror|fetch/i.test(firstErr?.message || "");
        if (!canAutoWake) throw firstErr;

        try {
          port.postMessage({
            type: "STATUS",
            reqId,
            status: "Waking XDNA 2 NPU (~0.55 s)…"
          });
        } catch {}

        const wakeRes = await ensureLocalServerRunning();
        if (!wakeRes?.ok) {
          if (wakeRes?.hostMissing) {
            throw new Error(
              "Local NPU server is asleep. Start it or run native-host/install-host.ps1 for 0.55s auto-wake."
            );
          }
          throw new Error(wakeRes?.error || firstErr.message);
        }
        if (controller.signal.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        res = await runStream();
      }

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
      activeStreams = Math.max(0, activeStreams - 1);
      if (activeStreams === 0 && effectiveSettings) {
        await scheduleIdleSleep(effectiveSettings);
      }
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
      if (msg.patch && "idleSleepMinutes" in msg.patch) {
        const st = await probeEndpoint(settings.endpointUrl, settings.apiKey);
        if (st.online) await scheduleIdleSleep(settings);
        else await clearIdleSleep();
      }
      sendResponse({ ok: true, settings });
    } else if (msg?.type === "PROBE_ENDPOINT") {
      const settings = await loadSettings();
      const url = msg.endpointUrl || settings.endpointUrl;
      const key = msg.apiKey !== undefined ? msg.apiKey : settings.apiKey;
      const status = await probeEndpoint(url, key);
      sendResponse({ ok: true, status });
    } else if (msg?.type === "SERVER_STATUS") {
      const settings = await loadSettings();
      const managedLocal = isManagedLocalEndpoint(settings.endpointUrl);
      const [status, hostPing] = await Promise.all([
        probeEndpoint(settings.endpointUrl, settings.apiKey),
        managedLocal ? callNativeHost("ping") : Promise.resolve({ ok: false })
      ]);
      sendResponse({
        ok: true,
        managedLocal,
        nativeHostAvailable: Boolean(hostPing?.ok),
        nativeHostError: hostPing?.ok ? null : hostPing?.error || null,
        status
      });
    } else if (msg?.type === "SERVER_START") {
      const settings = await loadSettings();
      const res = await ensureLocalServerRunning();
      if (res?.ok) {
        await scheduleIdleSleep(settings);
      }
      const status = await probeEndpoint(settings.endpointUrl, settings.apiKey);
      sendResponse({ ok: Boolean(res?.ok), result: res, status });
    } else if (msg?.type === "SERVER_STOP") {
      await clearIdleSleep();
      const settings = await loadSettings();
      const res = await callNativeHost("stop");
      const status = await probeEndpoint(settings.endpointUrl, settings.apiKey);
      sendResponse({ ok: Boolean(res?.ok), result: res, status });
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
