import { LANGUAGES, loadSettings, saveSettings } from "./shared/config.js";

const statusBadge = document.getElementById("statusBadge");
const targetLangEl = document.getElementById("targetLang");
const chkPill = document.getElementById("chkPill");
const endpointMeta = document.getElementById("endpointMeta");

for (const lang of LANGUAGES) {
  const opt = document.createElement("option");
  opt.value = lang;
  opt.textContent = lang;
  targetLangEl.appendChild(opt);
}

async function init() {
  const settings = await loadSettings();
  targetLangEl.value = settings.targetLang || "Finnish";
  chkPill.checked = settings.showSelectionPill !== false;
  endpointMeta.textContent = settings.endpointUrl;

  chrome.runtime.sendMessage({ type: "PROBE_ENDPOINT" }, (res) => {
    const st = res?.status;
    if (st?.online) {
      statusBadge.className = "badge badge-online";
      if (st.isTriHelix && st.npu) {
        statusBadge.textContent = "XDNA 2 NPU · 0% GPU";
      } else if (st.isTriHelix) {
        statusBadge.textContent = "TriHelix CPU";
      } else {
        statusBadge.textContent = "Online";
      }
    } else {
      statusBadge.className = "badge badge-offline";
      statusBadge.textContent = "Offline";
    }
  });
}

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
