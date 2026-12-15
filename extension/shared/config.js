// Shared configuration, supported Hy-MT3 languages, prompt presets, and terminology formatter.
// Fully open-source and directly editable without any build step.

export const LANGUAGES = [
  "English",
  "Finnish",
  "Chinese",
  "German",
  "Japanese",
  "Spanish",
  "French",
  "Swedish",
  "Korean",
  "Portuguese",
  "Italian",
  "Dutch",
  "Polish",
  "Russian",
  "Ukrainian",
  "Arabic",
  "Turkish",
  "Vietnamese",
  "Thai",
  "Indonesian",
  "Hindi",
  "Czech",
  "Greek",
  "Hebrew",
  "Hungarian",
  "Romanian",
  "Norwegian",
  "Danish",
  "Estonian",
  "Bulgarian",
  "Croatian",
  "Serbian",
  "Catalan",
  "Malay",
  "Tagalog",
  "Persian",
  "Bengali",
  "Tamil",
  "Telugu",
  "Urdu",
  "Cantonese",
  "Mongolian",
  "Tibetan",
  "Kazakh",
  "Khmer",
  "Burmese",
  "Gujarati",
  "Marathi",
  "Punjabi",
  "Afrikaans"
];

export const PROMPT_MODES = {
  standard: {
    label: "Standard (Hy-MT3)",
    template:
      "Translate the following text into {target_lang}. Note that you should only output the translated result without any additional explanation:\n\n{text}"
  },
  technical: {
    label: "Technical Docs (Keep code & APIs)",
    template:
      "Translate the following technical documentation into {target_lang}. Keep code identifiers, CLI commands, URLs, and variable names untranslated. Only output the translated result without any additional explanation:\n\n{text}"
  },
  concise: {
    label: "Concise / Natural",
    template:
      "Translate the following text into natural, concise {target_lang}. Only output the translated result without any additional explanation:\n\n{text}"
  },
  formal: {
    label: "Formal / Business",
    template:
      "Translate the following text into formal, professional {target_lang}. Only output the translated result without any additional explanation:\n\n{text}"
  },
  custom: {
    label: "Custom Prompt",
    template:
      "Translate the following text into {target_lang}. Only output the translated result without any additional explanation:\n\n{text}"
  }
};

export const DEFAULT_SETTINGS = {
  endpointUrl: "http://127.0.0.1:8082/v1",
  apiKey: "",
  model: "hy-mt3-1.8b",
  targetLang: "Finnish",
  promptMode: "standard",
  customPrompt: PROMPT_MODES.custom.template,
  systemPrompt: "",
  pageDisplayMode: "bilingual", // "bilingual" | "replace"
  showSelectionPill: true,
  autoWake: true,
  idleSleepMinutes: 5, // 0 = never auto-sleep; 2 / 5 / 15 = unload model after idle
  temperature: 0.0,
  maxTokens: 1024,
  glossary: [
    // Users can add/toggle domain terms anytime; Hy-MT3 natively obeys terminology intervention!
    { source: "TriHelix", target: "TriHelix", enabled: true }
  ]
};

/**
 * Normalize an OpenAI-compatible base URL (strips trailing slash).
 * @param {string} url
 * @returns {string}
 */
export function normalizeBaseUrl(url) {
  const trimmed = (url || DEFAULT_SETTINGS.endpointUrl).trim().replace(/\/+$/, "");
  return trimmed || DEFAULT_SETTINGS.endpointUrl;
}

/**
 * Derive the TriHelix `/health` URL from an OpenAI base URL (`.../v1` -> `.../health`).
 * @param {string} endpointUrl
 * @returns {string}
 */
export function healthUrlFromEndpoint(endpointUrl) {
  const base = normalizeBaseUrl(endpointUrl);
  if (base.endsWith("/v1")) return `${base.slice(0, -3)}/health`;
  return `${base}/health`;
}

/**
 * Returns true when the configured endpoint points to the default managed local
 * TriHelix Translate server (`127.0.0.1:8082` or `localhost:8082`).
 * External/custom servers (e.g. Qwen4 on :8080 or remote LAN) are never auto-stopped.
 * @param {string} endpointUrl
 * @returns {boolean}
 */
export function isManagedLocalEndpoint(endpointUrl) {
  try {
    const u = new URL(normalizeBaseUrl(endpointUrl));
    const isLocal = u.hostname === "127.0.0.1" || u.hostname === "localhost";
    const port = u.port || (u.protocol === "https:" ? "443" : "80");
    return isLocal && port === "8082";
  } catch {
    return false;
  }
}

/**
 * Build OpenAI `messages` array using Hy-MT3's official prompt and terminology-intervention format.
 * Only glossary entries whose source term appears in `text` (case-insensitive) are injected
 * to keep prompts lean and preserve prefix cache hits!
 *
 * @param {object} opts
 * @param {string} opts.text
 * @param {string} opts.targetLang
 * @param {object} opts.settings
 * @returns {Array<{role: string, content: string}>}
 */
export function buildTranslationMessages({ text, targetLang, settings }) {
  const cfg = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  const lang = targetLang || cfg.targetLang || "English";
  const modeKey = cfg.promptMode in PROMPT_MODES ? cfg.promptMode : "standard";
  const rawTemplate =
    modeKey === "custom" && cfg.customPrompt && cfg.customPrompt.trim()
      ? cfg.customPrompt
      : PROMPT_MODES[modeKey].template;

  // Match active glossary terms against source text so we only inject relevant pairs
  const lower = (text || "").toLowerCase();
  const activeTerms = (Array.isArray(cfg.glossary) ? cfg.glossary : []).filter((entry) => {
    if (!entry || !entry.enabled) return false;
    const src = (entry.source || "").trim();
    const tgt = (entry.target || "").trim();
    if (!src || !tgt) return false;
    return lower.includes(src.toLowerCase());
  });

  let userPrompt = rawTemplate
    .replaceAll("{target_lang}", lang)
    .replaceAll("{text}", text || "");

  if (activeTerms.length > 0) {
    const lines = activeTerms.map(
      (t) => `${t.source.trim()} translates to ${t.target.trim()}`
    );
    userPrompt = `Reference the following translations:\n${lines.join("\n")}\n\n${userPrompt}`;
  }

  const messages = [];
  if (cfg.systemPrompt && cfg.systemPrompt.trim()) {
    messages.push({ role: "system", content: cfg.systemPrompt.trim() });
  }
  messages.push({ role: "user", content: userPrompt });
  return messages;
}

/**
 * Load merged settings from chrome.storage.local.
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function loadSettings() {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return { ...DEFAULT_SETTINGS };
  }
  const stored = await chrome.storage.local.get("trihelixSettings");
  return {
    ...DEFAULT_SETTINGS,
    ...(stored.trihelixSettings || {})
  };
}

/**
 * Persist partial settings update to chrome.storage.local.
 * @param {Partial<typeof DEFAULT_SETTINGS>} patch
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function saveSettings(patch) {
  const next = { ...(await loadSettings()), ...(patch || {}) };
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.set({ trihelixSettings: next });
  }
  return next;
}
