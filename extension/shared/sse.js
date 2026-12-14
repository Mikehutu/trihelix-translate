// Pure OpenAI-compatible SSE streaming client + health/model prober.
// Zero dependencies — works in MV3 Service Workers, Side Panels, and Node.js tests.

import { normalizeBaseUrl, healthUrlFromEndpoint } from "./config.js";

/**
 * Parse a single SSE `data: ...` payload line from an OpenAI-compatible stream.
 * @param {string} line
 * @returns {{ done: boolean, delta: string, finishReason: string | null }}
 */
export function parseSseDataLine(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) {
    return { done: false, delta: "", finishReason: null };
  }
  const payload = trimmed.slice(5).trim();
  if (payload === "[DONE]") {
    return { done: true, delta: "", finishReason: "stop" };
  }
  try {
    const obj = JSON.parse(payload);
    const choice = obj?.choices?.[0];
    const delta = choice?.delta?.content ?? choice?.message?.content ?? "";
    const finishReason = choice?.finish_reason ?? null;
    return { done: false, delta, finishReason };
  } catch {
    return { done: false, delta: "", finishReason: null };
  }
}

/**
 * Stream chat completions from a local TriHelix or OpenAI-compatible endpoint.
 *
 * @param {object} params
 * @param {string} params.endpointUrl
 * @param {string} [params.apiKey]
 * @param {string} params.model
 * @param {Array<{role: string, content: string}>} params.messages
 * @param {number} [params.temperature=0]
 * @param {number} [params.maxTokens=1024]
 * @param {AbortSignal} [params.signal]
 * @param {(chunk: string, fullText: string) => void} [params.onDelta]
 * @returns {Promise<{ text: string, ttftMs: number, totalMs: number, approxTokens: number }>}
 */
export async function streamChatCompletion({
  endpointUrl,
  apiKey = "",
  model,
  messages,
  temperature = 0.0,
  maxTokens = 1024,
  signal,
  onDelta
}) {
  const url = `${normalizeBaseUrl(endpointUrl)}/chat/completions`;
  const headers = {
    "Content-Type": "application/json"
  };
  if (apiKey && apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  const t0 = performance.now();
  let ttftMs = 0;
  let fullText = "";
  let chunkCount = 0;

  const resp = await fetch(url, {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({
      model: model || "hy-mt3-1.8b",
      messages,
      temperature: Number(temperature) || 0.0,
      max_tokens: Math.max(16, Number(maxTokens) || 1024),
      stream: true
    })
  });

  if (!resp.ok) {
    const errBody = await resp.text().catch(() => "");
    throw new Error(`HTTP ${resp.status} from ${url}${errBody ? `: ${errBody.slice(0, 160)}` : ""}`);
  }

  const contentType = resp.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const data = await resp.json();
    const content = data?.choices?.[0]?.message?.content ?? "";
    const now = performance.now();
    ttftMs = now - t0;
    fullText = content;
    if (onDelta && content) onDelta(content, fullText);
    return {
      text: fullText,
      ttftMs,
      totalMs: now - t0,
      approxTokens: data?.usage?.completion_tokens ?? Math.max(1, Math.round(content.length / 4))
    };
  }

  if (!resp.body) {
    throw new Error("Empty response stream from server");
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let nlIdx;
      while ((nlIdx = buffer.indexOf("\n")) !== -1) {
        const rawLine = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 1);
        const parsed = parseSseDataLine(rawLine);
        if (parsed.delta) {
          if (ttftMs === 0) ttftMs = performance.now() - t0;
          chunkCount += 1;
          fullText += parsed.delta;
          if (onDelta) onDelta(parsed.delta, fullText);
        }
        if (parsed.done) {
          const totalMs = performance.now() - t0;
          return { text: fullText, ttftMs, totalMs, approxTokens: chunkCount };
        }
      }
    }
    // Flush any remaining partial line
    if (buffer.trim()) {
      const parsed = parseSseDataLine(buffer);
      if (parsed.delta) {
        if (ttftMs === 0) ttftMs = performance.now() - t0;
        chunkCount += 1;
        fullText += parsed.delta;
        if (onDelta) onDelta(parsed.delta, fullText);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const totalMs = performance.now() - t0;
  return { text: fullText, ttftMs: ttftMs || totalMs, totalMs, approxTokens: chunkCount };
}

/**
 * Probe a TriHelix / OpenAI server for liveness, NPU status, and available models.
 * @param {string} endpointUrl
 * @param {string} [apiKey]
 */
export async function probeEndpoint(endpointUrl, apiKey = "") {
  const base = normalizeBaseUrl(endpointUrl);
  const headers = {};
  if (apiKey && apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;

  const result = {
    online: false,
    isTriHelix: false,
    npu: false,
    b16: false,
    gpuUsedPct: null,
    version: null,
    models: [],
    error: null
  };

  // 1. Check TriHelix /health (optional for non-TriHelix OpenAI servers)
  try {
    const hResp = await fetch(healthUrlFromEndpoint(base), {
      headers,
      signal: AbortSignal.timeout(2500)
    });
    if (hResp.ok) {
      const h = await hResp.json();
      if (h?.engine === "trihelix") {
        result.online = true;
        result.isTriHelix = true;
        result.npu = Boolean(h.npu);
        result.b16 = Boolean(h.b16);
        result.gpuUsedPct = typeof h.gpu_used_pct === "number" ? h.gpu_used_pct : 0;
        result.version = h.version || null;
        if (h.model) result.models.push(h.model);
      }
    }
  } catch {
    // Non-TriHelix servers may not expose /health; fall through to /v1/models
  }

  // 2. Check OpenAI /v1/models
  try {
    const mResp = await fetch(`${base}/models`, {
      headers,
      signal: AbortSignal.timeout(3000)
    });
    if (mResp.ok) {
      const m = await mResp.json();
      result.online = true;
      const ids = (m?.data || []).map((item) => item.id).filter(Boolean);
      if (ids.length > 0) result.models = ids;
    } else if (!result.online) {
      result.error = `HTTP ${mResp.status} from ${base}/models`;
    }
  } catch (err) {
    if (!result.online) {
      result.error = err?.message || "Server unreachable";
    }
  }

  return result;
}
