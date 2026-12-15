// Automated unit + optional live-NPU end-to-end tests for TriHelix Translate extension.
// Run: node tests/test_extension.mjs [--live http://127.0.0.1:18082/v1]

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_SETTINGS,
  LANGUAGES,
  PROMPT_MODES,
  normalizeBaseUrl,
  healthUrlFromEndpoint,
  isManagedLocalEndpoint,
  buildTranslationMessages
} from "../extension/shared/config.js";
import {
  parseSseDataLine,
  streamChatCompletion,
  probeEndpoint
} from "../extension/shared/sse.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(__dirname, "../extension");

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`  [PASS] ${name}`);
  passed += 1;
}

console.log("=== TriHelix Translate Extension Tests ===");

await test("manifest.json is valid MV3 with local-only host_permissions and existing icons", async () => {
  const m = JSON.parse(fs.readFileSync(path.join(extDir, "manifest.json"), "utf8"));
  assert.equal(m.manifest_version, 3);
  assert.ok(m.host_permissions.includes("http://127.0.0.1/*"));
  assert.ok(m.host_permissions.includes("http://localhost/*"));
  assert.equal(m.host_permissions.length, 2, "Must not request broad cloud host_permissions");
  assert.ok(m.permissions.includes("nativeMessaging"), "Needs nativeMessaging for popup Start/Stop");
  assert.ok(m.permissions.includes("alarms"), "Needs alarms for MV3 idle auto-sleep");
  for (const rel of Object.values(m.icons)) {
    const full = path.join(extDir, rel);
    assert.ok(fs.existsSync(full), `Missing icon: ${rel}`);
    assert.ok(fs.statSync(full).size > 50, `Icon too small: ${rel}`);
  }
});

await test("Zero dangerous DOM sinks (innerHTML / outerHTML / eval / document.write) across extension JS", async () => {
  const jsFiles = [
    "background.js",
    "content.js",
    "popup.js",
    "sidepanel.js",
    "shared/config.js",
    "shared/sse.js"
  ];
  const forbidden = /\.(innerHTML|outerHTML)\s*=|\b(document\.write|eval\s*\(|setHTMLUnsafe)\b/;
  for (const rel of jsFiles) {
    const src = fs.readFileSync(path.join(extDir, rel), "utf8");
    const match = src.match(forbidden);
    assert.equal(match, null, `Forbidden DOM sink "${match?.[0]}" in ${rel}`);
  }
});

await test("URL normalization, /health derivation, and managed-local endpoint guard", async () => {
  assert.equal(normalizeBaseUrl("http://127.0.0.1:8082/v1/"), "http://127.0.0.1:8082/v1");
  assert.equal(healthUrlFromEndpoint("http://127.0.0.1:8082/v1"), "http://127.0.0.1:8082/health");
  assert.equal(healthUrlFromEndpoint("http://localhost:8082/v1/"), "http://localhost:8082/health");
  assert.equal(isManagedLocalEndpoint("http://127.0.0.1:8082/v1"), true);
  assert.equal(isManagedLocalEndpoint("http://localhost:8082/v1"), true);
  assert.equal(isManagedLocalEndpoint("http://127.0.0.1:8080/v1"), false, "Must never auto-stop Qwen4 on :8080");
  assert.equal(isManagedLocalEndpoint("http://192.168.1.231:8888/v1"), false, "Must never auto-stop remote LAN server");
});

await test("buildTranslationMessages builds official Hy-MT3 prompt + selective glossary injection", async () => {
  assert.ok(LANGUAGES.includes("Finnish"));
  assert.ok(LANGUAGES.includes("English"));
  assert.ok("standard" in PROMPT_MODES);

  const msgs = buildTranslationMessages({
    text: "TriHelix runs offline on the Neural Processing Unit.",
    targetLang: "German",
    settings: {
      ...DEFAULT_SETTINGS,
      glossary: [
        { source: "TriHelix", target: "TriHelix", enabled: true },
        { source: "Neural Processing Unit", target: "NPU-Beschleuniger", enabled: true },
        { source: "UnusedTerm", target: "Unbenutzt", enabled: true },
        { source: "offline", target: "SHOULD_NOT_APPEAR", enabled: false }
      ]
    }
  });
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].role, "user");
  const p = msgs[0].content;
  assert.ok(p.includes("Reference the following translations:"));
  assert.ok(p.includes("TriHelix translates to TriHelix"));
  assert.ok(p.includes("Neural Processing Unit translates to NPU-Beschleuniger"));
  assert.ok(!p.includes("UnusedTerm"), "Must not inject unrelated glossary terms");
  assert.ok(!p.includes("SHOULD_NOT_APPEAR"), "Must not inject disabled glossary terms");
  assert.ok(p.includes("Translate the following text into German."));
});

await test("parseSseDataLine parses UTF-8 delta chunks and [DONE]", async () => {
  const c1 = parseSseDataLine(
    'data: {"choices":[{"delta":{"content":"Paikallinen kääntäjä"},"finish_reason":null}]}'
  );
  assert.equal(c1.done, false);
  assert.equal(c1.delta, "Paikallinen kääntäjä");

  const c2 = parseSseDataLine("data: [DONE]");
  assert.equal(c2.done, true);
  assert.equal(c2.delta, "");

  const c3 = parseSseDataLine(": keep-alive comment");
  assert.equal(c3.done, false);
  assert.equal(c3.delta, "");
});

// Optional live E2E test against real TriHelix serve-hymt NPU server
const liveIdx = process.argv.indexOf("--live");
if (liveIdx !== -1 && process.argv[liveIdx + 1]) {
  const liveUrl = process.argv[liveIdx + 1];
  console.log(`\n=== Live E2E Tests against ${liveUrl} ===`);

  await test("probeEndpoint detects live TriHelix XDNA 2 NPU & hy-mt3-1.8b model", async () => {
    const st = await probeEndpoint(liveUrl);
    assert.equal(st.online, true, `Endpoint offline: ${st.error}`);
    assert.equal(st.isTriHelix, true);
    assert.ok(st.models.includes("hy-mt3-1.8b"), `Unexpected models: ${st.models}`);
    console.log(`         (npu=${st.npu}, b16=${st.b16}, gpu=${st.gpuUsedPct}%, models=${st.models.join(",")})`);
  });

  await test("streamChatCompletion streams Finnish UTF-8 translation cleanly from live NPU", async () => {
    const messages = buildTranslationMessages({
      text: "Hello world! Local NPU translation is fast and private.",
      targetLang: "Finnish",
      settings: DEFAULT_SETTINGS
    });
    let deltas = 0;
    const res = await streamChatCompletion({
      endpointUrl: liveUrl,
      model: "hy-mt3-1.8b",
      messages,
      temperature: 0,
      maxTokens: 64,
      onDelta: () => { deltas += 1; }
    });
    assert.ok(deltas >= 3, `Expected streaming chunks, got ${deltas}`);
    assert.ok(res.text.length > 10, `Empty translation: ${res.text}`);
    assert.ok(!res.text.includes("\uFFFD"), `Invalid UTF-8 replacement char in: ${res.text}`);
    console.log(`         -> "${res.text.trim()}" (TTFT ${Math.round(res.ttftMs)} ms, ${deltas} SSE chunks)`);
  });

  await test("streamChatCompletion obeys custom terminology glossary (EN -> German)", async () => {
    const messages = buildTranslationMessages({
      text: "TriHelix runs offline translation on the Neural Processing Unit.",
      targetLang: "German",
      settings: {
        ...DEFAULT_SETTINGS,
        glossary: [
          { source: "TriHelix", target: "TriHelix", enabled: true },
          { source: "Neural Processing Unit", target: "NPU-Beschleuniger", enabled: true }
        ]
      }
    });
    const res = await streamChatCompletion({
      endpointUrl: liveUrl,
      model: "hy-mt3-1.8b",
      messages,
      temperature: 0,
      maxTokens: 64
    });
    assert.ok(res.text.includes("TriHelix"), `Missing glossary term TriHelix: ${res.text}`);
    assert.ok(res.text.includes("NPU-Beschleuniger"), `Missing glossary term NPU-Beschleuniger: ${res.text}`);
    console.log(`         -> "${res.text.trim()}" (TTFT ${Math.round(res.ttftMs)} ms)`);
  });
}

console.log(`\nALL ${passed} TESTS PASSED!`);
