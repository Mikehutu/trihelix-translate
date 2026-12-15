import { LANGUAGES, loadSettings, saveSettings } from "./shared/config.js";

const statusBadge = document.getElementById("statusBadge");
const targetLangEl = document.getElementById("targetLang");
const chkPill = document.getElementById("chkPill");
const endpointMeta = document.getElementById("endpointMeta");

const powerTitle = document.getElementById("powerTitle");
const powerHint = document.getElementById("powerHint");
const btnPower = document.getElementById("btnPower");
const powerOptions = document.getElementById("powerOptions");
const chkAutoWake = document.getElementById("chkAutoWake");
const selIdleSleep = document.getElementById("selIdleSleep");

let serverOnline = false;
let nativeHostAvailable = false;
let managedLocal = true;
let powerBusy = false;

for (const lang of LANGUAGES) {
  const opt = document.createElement("option");
  opt.value = lang;
  opt.textContent = lang;
  targetLangEl.appendChild(opt);
}

function renderServerState(info) {
  const st = info?.status;
  serverOnline = Boolean(st?.online);
  managedLocal = info?.managedLocal !== false;
  nativeHostAvailable = Boolean(info?.nativeHostAvailable);

  if (serverOnline) {
    statusBadge.className = "badge badge-online";
    if (st.isTriHelix && st.npu) {
      statusBadge.textContent = "XDNA 2 NPU · 0% GPU";
    } else if (st.isTriHelix) {
      statusBadge.textContent = "TriHelix CPU";
    } else {
      statusBadge.textContent = "Online";
    }
  } else if (managedLocal && nativeHostAvailable) {
    statusBadge.className = "badge badge-asleep";
    statusBadge.textContent = "Asleep · 0 MB";
  } else {
    statusBadge.className = "badge badge-offline";
    statusBadge.textContent = "Offline";
  }

  if (!managedLocal) {
    powerTitle.textContent = "External OpenAI Server";
    powerHint.textContent = "Managed outside extension (Settings)";
    btnPower.hidden = true;
    powerOptions.hidden = true;
    return;
  }

  btnPower.hidden = false;
  if (!nativeHostAvailable) {
    powerTitle.textContent = serverOnline ? "NPU Server Running" : "NPU Server Stopped";
    powerHint.textContent = "Run native-host/install-host.ps1 for 1-click Start/Stop";
    btnPower.disabled = true;
    btnPower.className = "btn btn-power";
    btnPower.textContent = serverOnline ? "Running" : "Start";
    powerOptions.hidden = true;
    return;
  }

  powerOptions.hidden = false;
  btnPower.disabled = powerBusy;
  if (serverOnline) {
    powerTitle.textContent = "NPU Server Running";
    powerHint.textContent = st?.npu ? "1.45 GB RAM · XDNA 2 active · 0% GPU" : "1.45 GB RAM · CPU mode";
    btnPower.className = "btn btn-power btn-stop";
    btnPower.textContent = "Stop";
  } else {
    powerTitle.textContent = "NPU Server Asleep";
    powerHint.textContent = "0 MB RAM · 0 NPU contexts · 0.55s wake";
    btnPower.className = "btn btn-power btn-primary";
    btnPower.textContent = "Start";
  }
}

function refreshStatus() {
  chrome.runtime.sendMessage({ type: "SERVER_STATUS" }, (res) => {
    if (res?.ok) renderServerState(res);
  });
}

async function init() {
  const settings = await loadSettings();
  targetLangEl.value = settings.targetLang || "Finnish";
  chkPill.checked = settings.showSelectionPill !== false;
  chkAutoWake.checked = settings.autoWake !== false;
  selIdleSleep.value = String(settings.idleSleepMinutes ?? 5);
  endpointMeta.textContent = settings.endpointUrl;
  refreshStatus();
}

btnPower.addEventListener("click", () => {
  if (powerBusy || !nativeHostAvailable) return;
  powerBusy = true;
  btnPower.disabled = true;
  if (serverOnline) {
    btnPower.textContent = "Stopping…";
    powerHint.textContent = "Unloading model & freeing NPU…";
    chrome.runtime.sendMessage({ type: "SERVER_STOP" }, (res) => {
      powerBusy = false;
      renderServerState({
        managedLocal: true,
        nativeHostAvailable: true,
        status: res?.status
      });
    });
  } else {
    btnPower.textContent = "Waking…";
    powerHint.textContent = "Booting Hy-MT3-1.8B on XDNA 2 (~0.55 s)…";
    chrome.runtime.sendMessage({ type: "SERVER_START" }, (res) => {
      powerBusy = false;
      if (!res?.ok && res?.result?.error) {
        powerHint.textContent = res.result.error;
        btnPower.disabled = false;
        btnPower.textContent = "Start";
        return;
      }
      renderServerState({
        managedLocal: true,
        nativeHostAvailable: true,
        status: res?.status
      });
      if (res?.result?.startedMs) {
        powerHint.textContent = `Ready in ${(res.result.startedMs / 1000).toFixed(2)}s · 0% GPU`;
      }
    });
  }
});

chkAutoWake.addEventListener("change", async () => {
  await saveSettings({ autoWake: chkAutoWake.checked });
});

selIdleSleep.addEventListener("change", async () => {
  const mins = parseInt(selIdleSleep.value, 10) || 0;
  chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", patch: { idleSleepMinutes: mins } });
});

targetLangEl.addEventListener("change", async () => {
  await saveSettings({ targetLang: targetLangEl.value });
});

chkPill.addEventListener("change", async () => {
  await saveSettings({ showSelectionPill: chkPill.checked });
});

document.getElementById("btnBilingual").addEventListener("click", () => {
  chrome.runtime.sendMessage({
    type: "PAGE_ACTION",
    action: "START_PAGE_TRANSLATE",
    displayMode: "bilingual",
    targetLang: targetLangEl.value
  });
  window.close();
});

document.getElementById("btnReplace").addEventListener("click", () => {
  chrome.runtime.sendMessage({
    type: "PAGE_ACTION",
    action: "START_PAGE_TRANSLATE",
    displayMode: "replace",
    targetLang: targetLangEl.value
  });
  window.close();
});

document.getElementById("btnRestore").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "PAGE_ACTION", action: "RESTORE_PAGE" });
  window.close();
});

document.getElementById("btnSidePanel").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) {
    await chrome.sidePanel.open({ tabId: tab.id });
  }
  window.close();
});

init();
