# TriHelix Translate — Open-Source Local NPU Browser Extension

Translate webpages, highlighted text, and side-panel notes **100% offline** on your **AMD Ryzen AI XDNA 2 NPU** (powered by [**TriHelix**](https://github.com/Mikehutu/trihelix) + [**Tencent Hy-MT3-1.8B**](https://huggingface.co/tencent/Hy-MT3-1.8B)), or connect to **any local OpenAI-compatible server**.

No cloud API keys. No telemetry. No build step. Every file in [`extension/`](extension/) is plain, readable, MIT-licensed HTML, CSS, and JavaScript that you can inspect and modify directly.

---

## Features

- **Selection Translate Popover:** Highlight text on any webpage and click the floating **Translate** pill (or right-click → *Translate selection with TriHelix*). Streams token-by-token inside an isolated Shadow DOM card so page CSS never breaks it.
- **Full-Page Bilingual & Replace Translation (`Alt+T`):** Translates visible paragraphs first as you scroll (`IntersectionObserver`), skips `<code>`, `<pre>`, `<script>`, and inputs, and restores the original page in one click.
- **Side Panel Translator (`Alt+Shift+T`):** Paste or type text in **50+ languages** with live streaming, TTFT / tok/s telemetry, and mode presets (*Standard*, *Technical Docs*, *Concise*, *Formal*, *Custom*).
- **Custom Glossary (Terminology Intervention):** Add domain term pairs (for example, `Neural Processing Unit → neuroverkkosuoritin`). Matching pairs are injected automatically using Hy-MT3's native terminology intervention format.
- **On-Demand `0.55 s` Wake & Idle Auto-Sleep (Zero Idle Footprint):** Because `Hy-MT3-1.8B` cold-boots on the XDNA 2 NPU in `0.55 s`, you do not need to keep `1.45 GB` RAM or an NPU context parked 24/7. Register the included Native Messaging helper once to get a **Start / Stop** button right in the Brave/Chrome popup, automatic `0.55 s` wake when you translate, and automatic unload after `2 / 5 / 15` minutes idle.
- **100% Modifiable Backend:** Defaults to local TriHelix (`http://127.0.0.1:8082/v1`, `hy-mt3-1.8b`) with a live **`XDNA 2 NPU · 0% GPU`** badge. In **Side Panel → Settings**, you can point **API Base URL** and **Model ID** to any other OpenAI-compatible server (for example, your local `Qwen4-35B-A3B` on `:8080`, `MedGemma 2`, Ollama, llama.cpp, or vLLM) — external servers are never auto-stopped.

---

## Quick Start (3 Steps)

### 1. Start the Local `Hy-MT3-1.8B` Server

1. Clone this repository and run the start script:
   ```powershell
   .\start.ps1          # Windows 11 (XDNA 2 NPU + Zen 5)
   ./start.sh           # Native Linux x86_64 or WSL2
   ```
2. On the first run, the script automatically downloads:
   - [**TriHelix `v1.0.5`**](https://github.com/Mikehutu/trihelix/releases/tag/v1.0.5) (`trihelix-win-x64.zip` or `trihelix-linux-x64.tar.gz`) with the compiled XDNA 2 kernels.
   - Pre-quantized [`Hy-MT3-1.8B-v2.xdna`](https://huggingface.co/hutubros-lab/Hy-MT3-1.8B-XDNA2) (`1.45 GB`, Apache-2.0) — zero forging wait.
3. After the first download, the server boots in **`0.55 s`** and listens on `http://127.0.0.1:8082/v1`. Copy `recipe.conf.example` to `recipe.conf` only if you want custom paths or ports.

### 2. Load the Extension in Chrome / Edge / Brave

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the `extension/` folder inside this repository.
4. Click the **TriHelix Translate** toolbar icon — the badge turns green (**`XDNA 2 NPU · 0% GPU`**).

### 3. Enable Popup Start/Stop + `0.55 s` Auto-Wake & Auto-Sleep *(Recommended)*

1. Run the one-time Native Messaging registration script (no admin rights required; auto-detects your extension ID from Brave, Chrome, or Edge):
   ```powershell
   .\native-host\install-host.ps1    # Windows 11 (Brave / Chrome / Edge)
   ./native-host/install-host.sh     # Native Linux (Brave / Chrome / Chromium)
   ```
2. Click the reload icon on `brave://extensions` (or `chrome://extensions`).
3. Open the toolbar popup: you can now click **Start** / **Stop** directly, or leave the server **Asleep (`0 MB` RAM, `0` NPU contexts)** — translating any text wakes `Hy-MT3-1.8B` in `~0.55 s` and unloads it again after your chosen idle timer (`5 min` default).

### 4. Translate Anything Offline

- Highlight text on any page → click **Translate**.
- Press **`Alt+T`** to toggle full-page bilingual translation.
- Press **`Alt+Shift+T`** to open the Side Panel, edit your **Glossary**, or customize prompts and endpoints under **Settings**.

---

## How It Works (Plain English + Technicals)

Think of **TriHelix Translate** as two clean halves talking over local loopback (`127.0.0.1:8082`):

1. **The Local NPU Engine (`trihelix serve-hymt`):** Loads `Hy-MT3-1.8B-v2.xdna` (`1.45 GB`) via instant `mmap`. Attention (`QKV`, `O`) and `ffn_down` run at 8-bit `Dual8` precision (`cos = 0.999988`), `Gate+Up` uses orthonormal `WHT-128` MSE `IRON INT4`, and the 120,818-token vocabulary stays in lossless 8-bit `Planar Q8_BF16`. Because every page block shares the same translation instruction prefix, TriHelix's **prefix cache** skips re-computing the instruction and delivers **`~124 ms` time-to-first-token**.
2. **The Open-Source MV3 Extension (`extension/`):** Only requests `host_permissions` for `http://127.0.0.1/*` and `http://localhost/*`. The background service worker streams SSE responses directly from your local machine and aborts immediately if you close a popover or cancel a page translation. Zero `innerHTML` sinks are used anywhere in the UI.

---

## Verified Performance (AMD Ryzen AI 9 HX 370 · `0%` GPU)

| Mode | Cold Load | Prefill (`B16` NPU) | Repeat Prompt TTFT | Decode | GPU Used |
|---|---:|---:|---:|---:|---:|
| **Hybrid (`FAST_DECODE=1`, default)** | `0.55 s` | **`91.7–98.7 tok/s`** | **`124 ms`** | **`26.4 tok/s`** (Win) / **`33.0 tok/s`** (Linux) | **`0%`** |
| **Pure XDNA 2 NPU (`FAST_DECODE=0`)** | `0.55 s` | **`91.7–98.7 tok/s`** | **`124 ms`** | **`15.7 tok/s`** (lowest CPU & power) | **`0%`** |

---

## Modifying the Extension

No bundler or `npm install` is required:

- Edit default languages, prompt presets, or glossary format in [`extension/shared/config.js`](extension/shared/config.js).
- Edit SSE streaming or endpoint probing in [`extension/shared/sse.js`](extension/shared/sse.js).
- Edit selection popover or full-page DOM logic in [`extension/content.js`](extension/content.js).
- Edit Side Panel UI in [`extension/sidepanel.html`](extension/sidepanel.html), [`extension/sidepanel.css`](extension/sidepanel.css), and [`extension/sidepanel.js`](extension/sidepanel.js).
- Click the reload icon on `chrome://extensions` to test your changes immediately.

Run the automated test suite anytime:
```bash
node tests/test_extension.mjs
```

## License & Credits

- Extension and recipe scripts: **MIT** — see [LICENSE](LICENSE).
- Inference engine: [**TriHelix**](https://github.com/Mikehutu/trihelix) (MIT).
- Translation model: [**Tencent Hy-MT3-1.8B**](https://huggingface.co/tencent/Hy-MT3-1.8B) (Apache-2.0).
