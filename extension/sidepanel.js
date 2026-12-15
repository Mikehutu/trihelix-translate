import {
  LANGUAGES,
  PROMPT_MODES,
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings
} from "./shared/config.js";

const npuPill = document.getElementById("npuPill");
const spLang = document.getElementById("spLang");
const spMode = document.getElementById("spMode");
const spInput = document.getElementById("spInput");
const spOutput = document.getElementById("spOutput");
const spTelemetry = document.getElementById("spTelemetry");
const btnTranslate = document.getElementById("btnTranslate");
const btnStop = document.getElementById("btnStop");
const btnClear = document.getElementById("btnClear");
const btnCopy = document.getElementById("btnCopy");

const glossaryForm = document.getElementById("glossaryForm");
const glSource = document.getElementById("glSource");
const glTarget = document.getElementById("glTarget");
const glossaryList = document.getElementById("glossaryList");

const settingsForm = document.getElementById("settingsForm");
const setEndpoint = document.getElementById("setEndpoint");
const setModel = document.getElementById("setModel");
const modelSuggestions = document.getElementById("modelSuggestions");
const setApiKey = document.getElementById("setApiKey");
const setTemp = document.getElementById("setTemp");
const setMaxTokens = document.getElementById("setMaxTokens");
const setPageMode = document.getElementById("setPageMode");
const setCustomPrompt = document.getElementById("setCustomPrompt");
const setSystemPrompt = document.getElementById("setSystemPrompt");
const setShowPill = document.getElementById("setShowPill");
const setAutoWake = document.getElementById("setAutoWake");
const setIdleSleep = document.getElementById("setIdleSleep");
const settingsStatus = document.getElementById("settingsStatus");

let currentSettings = { ...DEFAULT_SETTINGS };
let activePort = null;
let activeReqId = 0;

// Populate selects safely (no innerHTML)
for (const lang of LANGUAGES) {
  const opt = document.createElement("option");
  opt.value = lang;
  opt.textContent = lang;
  spLang.appendChild(opt);
}
for (const [key, info] of Object.entries(PROMPT_MODES)) {
  const opt = document.createElement("option");
  opt.value = key;
  opt.textContent = info.label;
  spMode.appendChild(opt);
}

// Tab switching
document.querySelectorAll(".tab").forEach((tabBtn) => {
  tabBtn.addEventListener("click", () => {
    const target = tabBtn.dataset.tab;
    document.querySelectorAll(".tab").forEach((b) => {
      const isAct = b.dataset.tab === target;
      b.classList.toggle("active", isAct);
      b.setAttribute("aria-selected", String(isAct));
    });
    document.querySelectorAll(".panel").forEach((p) => {
      p.hidden = p.id !== `tab-${target}`;
    });
  });
});

function renderGlossary() {
  glossaryList.replaceChildren();
  const items = Array.isArray(currentSettings.glossary) ? currentSettings.glossary : [];
  if (items.length === 0) {
    const empty = document.createElement("li");
    empty.className = "meta";
    empty.textContent = "No custom terms yet.";
    glossaryList.appendChild(empty);
    return;
  }
  items.forEach((item, idx) => {
    const li = document.createElement("li");
    li.className = "glossary-item";

    const pair = document.createElement("label");
    pair.className = "glossary-pair";

    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = item.enabled !== false;
    chk.addEventListener("change", async () => {
      const next = [...items];
      next[idx] = { ...item, enabled: chk.checked };
      currentSettings = await saveSettings({ glossary: next });
      renderGlossary();
    });

    const srcSpan = document.createElement("span");
    srcSpan.textContent = item.source;
    const arrow = document.createElement("span");
    arrow.className = "glossary-arrow";
    arrow.textContent = "→";
    const tgtSpan = document.createElement("span");
    tgtSpan.textContent = item.target;

    pair.append(chk, srcSpan, arrow, tgtSpan);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn";
    delBtn.textContent = "Remove";
    delBtn.addEventListener("click", async () => {
      const next = items.filter((_, i) => i !== idx);
      currentSettings = await saveSettings({ glossary: next });
      renderGlossary();
    });

    li.append(pair, delBtn);
    glossaryList.appendChild(li);
  });
}

function hydrateUi(settings) {
  currentSettings = settings;
  spLang.value = settings.targetLang || "Finnish";
  spMode.value = settings.promptMode || "standard";
  setEndpoint.value = settings.endpointUrl || DEFAULT_SETTINGS.endpointUrl;
  setModel.value = settings.model || DEFAULT_SETTINGS.model;
  setApiKey.value = settings.apiKey || "";
  setTemp.value = String(settings.temperature ?? 0.0);
  setMaxTokens.value = String(settings.maxTokens ?? 1024);
  setPageMode.value = settings.pageDisplayMode || "bilingual";
  setCustomPrompt.value = settings.customPrompt || DEFAULT_SETTINGS.customPrompt;
  setSystemPrompt.value = settings.systemPrompt || "";
  setShowPill.checked = settings.showSelectionPill !== false;
  setAutoWake.checked = settings.autoWake !== false;
  setIdleSleep.value = String(settings.idleSleepMinutes ?? 5);
  renderGlossary();
}

function updateHealthBadge(endpointUrl, apiKey) {
  npuPill.className = "pill pill-checking";
  npuPill.textContent = "Checking…";
  chrome.runtime.sendMessage(
    { type: "PROBE_ENDPOINT", endpointUrl, apiKey },
    (res) => {
      const st = res?.status;
      if (st?.online) {
        npuPill.className = "pill pill-online";
        if (st.isTriHelix && st.npu) {
          npuPill.textContent = "XDNA 2 NPU · 0% GPU";
        } else if (st.isTriHelix) {
          npuPill.textContent = "TriHelix CPU";
        } else {
          npuPill.textContent = "Endpoint Online";
        }
        modelSuggestions.replaceChildren();
        for (const m of st.models || []) {
          const opt = document.createElement("option");
          opt.value = m;
          modelSuggestions.appendChild(opt);
        }
        settingsStatus.textContent = `Connected! Available models: ${(st.models || []).join(", ") || "(unknown)"}`;
      } else {
        npuPill.className = "pill pill-offline";
        npuPill.textContent = "Offline";
        settingsStatus.textContent = `Unreachable: ${st?.error || "Start TriHelix with ./start.sh or .\\start.ps1"}`;
      }
    }
  );
}

function setStreamingState(isStreaming) {
  btnTranslate.disabled = isStreaming;
  btnStop.hidden = !isStreaming;
}

function startTranslation() {
  const text = spInput.value.trim();
  if (!text) return;

  if (activePort) {
    try { activePort.postMessage({ type: "ABORT" }); activePort.disconnect(); } catch {}
  }
  activeReqId += 1;
  const reqId = activeReqId;
  spOutput.textContent = "";
  spTelemetry.textContent = `Streaming → ${spLang.value}…`;
  setStreamingState(true);

  const port = chrome.runtime.connect({ name: "trihelix-stream" });
  activePort = port;

  port.onMessage.addListener((msg) => {
    if (msg.reqId !== reqId) return;
    if (msg.type === "STATUS") {
      spTelemetry.textContent = msg.status || "Waking local NPU…";
    } else if (msg.type === "DELTA") {
      spOutput.textContent = msg.fullText;
    } else if (msg.type === "DONE") {
      spOutput.textContent = msg.text;
      const genSec = Math.max(0.01, (msg.totalMs - msg.ttftMs) / 1000);
      const tps = msg.approxTokens > 1 ? ` · ${(msg.approxTokens / genSec).toFixed(1)} tok/s` : "";
      spTelemetry.textContent = `TTFT ${msg.ttftMs} ms · ${msg.totalMs} ms total${tps}`;
      setStreamingState(false);
      try { port.disconnect(); } catch {}
      if (activePort === port) activePort = null;
    } else if (msg.type === "ABORTED") {
      spTelemetry.textContent = "Cancelled";
      setStreamingState(false);
    } else if (msg.type === "ERROR") {
      spOutput.textContent = `Error: ${msg.error}\n\nCheck Settings or start TriHelix (./start.sh or .\\start.ps1).`;
      spTelemetry.textContent = "Error";
      setStreamingState(false);
      try { port.disconnect(); } catch {}
      if (activePort === port) activePort = null;
    }
  });

  port.postMessage({
    type: "TRANSLATE",
    reqId,
    text,
    targetLang: spLang.value,
    settingsOverride: { promptMode: spMode.value }
  });
}

btnTranslate.addEventListener("click", startTranslation);
spInput.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    startTranslation();
  }
});

btnStop.addEventListener("click", () => {
  if (activePort) {
    try { activePort.postMessage({ type: "ABORT" }); activePort.disconnect(); } catch {}
    activePort = null;
  }
  setStreamingState(false);
  spTelemetry.textContent = "Cancelled";
});

btnClear.addEventListener("click", () => {
  spInput.value = "";
  spOutput.textContent = "";
  spTelemetry.textContent = "Ready · Local NPU";
});

btnCopy.addEventListener("click", async () => {
  const txt = spOutput.textContent || "";
  if (!txt) return;
  await navigator.clipboard.writeText(txt);
  btnCopy.textContent = "Copied";
  setTimeout(() => { btnCopy.textContent = "Copy Output"; }, 1200);
});

spLang.addEventListener("change", async () => {
  currentSettings = await saveSettings({ targetLang: spLang.value });
});

spMode.addEventListener("change", async () => {
  currentSettings = await saveSettings({ promptMode: spMode.value });
});

glossaryForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const source = glSource.value.trim();
  const target = glTarget.value.trim();
  if (!source || !target) return;
  const next = [...(currentSettings.glossary || []), { source, target, enabled: true }];
  currentSettings = await saveSettings({ glossary: next });
  glSource.value = "";
  glTarget.value = "";
  renderGlossary();
});

settingsForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  currentSettings = await saveSettings({
    endpointUrl: setEndpoint.value.trim() || DEFAULT_SETTINGS.endpointUrl,
    model: setModel.value.trim() || DEFAULT_SETTINGS.model,
    apiKey: setApiKey.value,
    temperature: parseFloat(setTemp.value) || 0.0,
    maxTokens: parseInt(setMaxTokens.value, 10) || 1024,
    pageDisplayMode: setPageMode.value,
    customPrompt: setCustomPrompt.value,
    systemPrompt: setSystemPrompt.value,
    showSelectionPill: setShowPill.checked,
    autoWake: setAutoWake.checked,
    idleSleepMinutes: parseInt(setIdleSleep.value, 10) || 0
  });
  settingsStatus.textContent = "Saved!";
  updateHealthBadge(currentSettings.endpointUrl, currentSettings.apiKey);
});

document.getElementById("btnTestConn").addEventListener("click", () => {
  updateHealthBadge(setEndpoint.value.trim(), setApiKey.value);
});

document.getElementById("btnResetDefaults").addEventListener("click", async () => {
  currentSettings = await saveSettings({ ...DEFAULT_SETTINGS });
  hydrateUi(currentSettings);
  settingsStatus.textContent = "Reset to defaults.";
  updateHealthBadge(currentSettings.endpointUrl, currentSettings.apiKey);
});

// Consume pending text sent from right-click / selection popover
async function checkPendingText() {
  const { pendingSidePanelText } = await chrome.storage.local.get("pendingSidePanelText");
  if (pendingSidePanelText) {
    await chrome.storage.local.remove("pendingSidePanelText");
    spInput.value = pendingSidePanelText;
    startTranslation();
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.pendingSidePanelText?.newValue) {
    checkPendingText();
  }
});

(async () => {
  const settings = await loadSettings();
  hydrateUi(settings);
  updateHealthBadge(settings.endpointUrl, settings.apiKey);
  await checkPendingText();
})();
