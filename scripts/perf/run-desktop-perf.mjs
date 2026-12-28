#!/usr/bin/env node
/**
 * Automated desktop end-to-end performance runner for FoliaMD on Windows.
 *
 * Drives the real FoliaMD executable via WebView2 Chrome DevTools Protocol (CDP)
 * inside an isolated portable temp directory (never touches real %APPDATA%\FoliaMD).
 *
 * Zero extra npm dependencies (uses Node 22+ built-in fetch & WebSocket).
 *
 * Usage:
 *   node scripts/perf/run-desktop-perf.mjs
 *   node scripts/perf/run-desktop-perf.mjs --exe path/to/FoliaMD.exe --cold-runs 3
 *   node scripts/perf/run-desktop-perf.mjs --fixtures C:/tmp/folia-perf-fixtures --idle-sec 30
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const SAMPLER_PS1 = path.join(__dirname, "sample-process-tree.ps1");

function parseArgs(argv) {
  const args = {
    exe: "",
    fixtures: path.join(os.tmpdir(), "folia-perf-fixtures"),
    outDir: path.join(REPO_ROOT, "perf-results"),
    port: 9333,
    coldRuns: 3,
    idleSec: 20,
    skipTabs: false,
    skipMermaid: false,
    skipTyping: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--exe" && argv[i + 1]) args.exe = path.resolve(argv[++i]);
    else if (a === "--fixtures" && argv[i + 1]) args.fixtures = path.resolve(argv[++i]);
    else if (a === "--out-dir" && argv[i + 1]) args.outDir = path.resolve(argv[++i]);
    else if (a === "--port" && argv[i + 1]) args.port = Number(argv[++i]);
    else if (a === "--cold-runs" && argv[i + 1]) args.coldRuns = Math.max(1, Number(argv[++i]));
    else if (a === "--idle-sec" && argv[i + 1]) args.idleSec = Math.max(5, Number(argv[++i]));
    else if (a === "--skip-tabs") args.skipTabs = true;
    else if (a === "--skip-mermaid") args.skipMermaid = true;
    else if (a === "--skip-typing") args.skipTyping = true;
  }
  return args;
}

function detectExe(explicitExe) {
  if (explicitExe) {
    if (!fs.existsSync(explicitExe)) throw new Error(`Executable not found: ${explicitExe}`);
    return explicitExe;
  }
  const candidates = [
    path.join(REPO_ROOT, "src-tauri", "target", "release", "FoliaMD.exe"),
    path.join(REPO_ROOT, "src-tauri", "target", "release", "folia.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "FoliaMD", "FoliaMD.exe"),
    path.join(process.env.LOCALAPPDATA || "", "FoliaMD", "FoliaMD.exe"),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  throw new Error(
    "No FoliaMD executable found. Pass --exe <path> or build release first (npm run tauri build)."
  );
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function percentile(arr, p) {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function stats(arr) {
  if (arr.length === 0) return { p50: 0, p95: 0, p99: 0, max: 0, avg: 0 };
  const sum = arr.reduce((a, b) => a + b, 0);
  return {
    p50: percentile(arr, 50),
    p95: percentile(arr, 95),
    p99: percentile(arr, 99),
    max: Number(Math.max(...arr).toFixed(2)),
    avg: Number((sum / arr.length).toFixed(2)),
  };
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onErr = (err) => {
        cleanup();
        reject(err);
      };
      const cleanup = () => {
        this.ws.removeEventListener("open", onOpen);
        this.ws.removeEventListener("error", onErr);
      };
      this.ws.addEventListener("open", onOpen);
      this.ws.addEventListener("error", onErr);
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression, awaitPromise = true) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || "CDP eval exception");
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws?.close();
    } catch {}
  }
}

async function waitForCdpTarget(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {}
    await sleep(120);
  }
  throw new Error(`Timed out waiting for WebView2 CDP on port ${port}`);
}

function killProcessTree(pid) {
  if (!pid) return;
  try {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  } catch {}
}

function sampleProcessOnce(pid) {
  try {
    const out = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        SAMPLER_PS1,
        "-TargetPid",
        String(pid),
        "-IntervalMs",
        "500",
        "-DurationSec",
        "2",
      ],
      { encoding: "utf8", timeout: 15000 }
    );
    if (out.status === 0 && out.stdout.trim()) {
      return JSON.parse(out.stdout.trim());
    }
  } catch {}
  return null;
}

function startBackgroundSampler(pid, durationSec, intervalMs, outFile) {
  return spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      SAMPLER_PS1,
      "-TargetPid",
      String(pid),
      "-IntervalMs",
      String(intervalMs),
      "-DurationSec",
      String(durationSec),
      "-OutFile",
      outFile,
    ],
    { stdio: ["ignore", "pipe", "ignore"] }
  );
}

async function preparePortableRuntime(sourceExe) {
  const runtimeDir = path.join(os.tmpdir(), "folia-perf-runtime");
  await fsp.mkdir(runtimeDir, { recursive: true });
  const dstExe = path.join(runtimeDir, "FoliaMD.exe");
  await fsp.copyFile(sourceExe, dstExe);
  const loaderSrc = path.join(path.dirname(sourceExe), "WebView2Loader.dll");
  if (fs.existsSync(loaderSrc)) {
    await fsp.copyFile(loaderSrc, path.join(runtimeDir, "WebView2Loader.dll"));
  }
  await fsp.writeFile(path.join(runtimeDir, "portable.txt"), "perf\n", "utf8");
  return { runtimeDir, dstExe };
}

async function resetPortableData(runtimeDir) {
  const dataDir = path.join(runtimeDir, "data");
  if (fs.existsSync(dataDir)) {
    await fsp.rm(dataDir, { recursive: true, force: true });
  }
}

async function launchApp(exePath, port, extraArgs = []) {
  const tSpawn = performance.now();
  const child = spawn(exePath, extraArgs, {
    cwd: path.dirname(exePath),
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*`,
    },
    stdio: "ignore",
  });
  let cdp = null;
  try {
    const wsUrl = await waitForCdpTarget(port);
    cdp = new CdpClient(wsUrl);
    await cdp.connect();
    await cdp.send("Runtime.enable");
    await cdp.send("Page.enable");

    // Wait until initial navigation to tauri.localhost finishes, then DOM + Tauri IPC + first paint frame
    const readyDeadline = performance.now() + 20000;
    while (performance.now() < readyDeadline) {
      try {
        const ready = await cdp.eval(`
          new Promise((resolve) => {
            if (location.href.startsWith("about:") || !window.__TAURI_INTERNALS__ || !document.querySelector(".sidebar-footer, .global-window-controls, .panes-container")) {
              resolve(false);
              return;
            }
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
          });
        `);
        if (ready) break;
      } catch {
        // Ignore transient "Execution context was destroyed" during initial WebView2 navigation
      }
      await sleep(50);
    }
    const coldStartMs = Number((performance.now() - tSpawn).toFixed(2));
    return { child, cdp, coldStartMs };
  } catch (err) {
    cdp?.close();
    killProcessTree(child.pid);
    throw err;
  }
}

function sendSingleInstanceOpen(exePath, filePath) {
  spawn(exePath, [filePath], { cwd: path.dirname(exePath), stdio: "ignore" });
}

async function waitForActiveTab(cdp, expectedSubstr, timeoutMs = 20000) {
  const t0 = performance.now();
  const needle = JSON.stringify(expectedSubstr.toLowerCase());
  const ok = await cdp.eval(`
    new Promise((resolve) => {
      const deadline = performance.now() + ${timeoutMs};
      const tick = () => {
        const el = document.querySelector(".tab-item.active .tab-title");
        const txt = (el?.textContent || "").toLowerCase();
        if (txt.includes(${needle})) {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
          return;
        }
        if (performance.now() > deadline) {
          resolve(false);
          return;
        }
        setTimeout(tick, 20);
      };
      tick();
    });
  `);
  if (!ok) throw new Error(`Timed out waiting for tab matching: ${expectedSubstr}`);
  return Number((performance.now() - t0).toFixed(2));
}

async function closeActiveTab(cdp) {
  await cdp.eval(`
    (() => {
      const btn = document.querySelector(".tab-item.active .tab-close");
      if (btn) btn.click();
    })()
  `, false);
  await sleep(120);
}

async function closeAllTabs(cdp) {
  for (let i = 0; i < 80; i++) {
    const count = await cdp.eval(`document.querySelectorAll(".tab-item").length`, false);
    if (!count || count === 0) break;
    await cdp.eval(`
      (() => {
        const btn = document.querySelector(".tab-item .tab-close");
        if (btn) btn.click();
      })()
    `, false);
    await sleep(60);
  }
  await sleep(300);
}

async function focusEditor(cdp) {
  const pt = await cdp.eval(`
    (() => {
      const cm = document.querySelector(".cm-editor .cm-content") || document.querySelector(".cm-editor");
      if (!cm) return null;
      const r = cm.getBoundingClientRect();
      return { x: r.left + Math.min(120, Math.max(20, r.width * 0.3)), y: r.top + Math.min(80, Math.max(20, r.height * 0.3)) };
    })()
  `, false);
  if (!pt) throw new Error("CodeMirror editor not found");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
  await sleep(80);
}

async function waitNextPaint(cdp) {
  await cdp.eval(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
}

async function measureTypingAndPaste(cdp) {
  await focusEditor(cdp);

  // Continuous typing (80 chars)
  const typeLat = [];
  for (let i = 0; i < 80; i++) {
    const ch = i % 10 === 9 ? " " : "a";
    const t0 = performance.now();
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", text: ch, key: ch });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
    await waitNextPaint(cdp);
    typeLat.push(performance.now() - t0);
  }

  // Deleting (40 Backspaces)
  const delLat = [];
  for (let i = 0; i < 40; i++) {
    const t0 = performance.now();
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await waitNextPaint(cdp);
    delLat.push(performance.now() - t0);
  }

  // Real clipboard paste (10KB & 100KB) via ClipboardEvent('paste')
  // Avoids CDP Input.insertText, which pumps large text through Chromium's slow IME path.
  const paste10kMs = await cdp.eval(`
    new Promise((resolve) => {
      const cm = document.querySelector(".cm-editor .cm-content");
      cm.focus();
      const text = "性能基准粘贴段落 — FoliaMD Live Preview benchmark.\\n".repeat(300).slice(0, 10240);
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      const t0 = performance.now();
      cm.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(+(performance.now() - t0).toFixed(2))));
    })
  `);

  const paste100kMs = await cdp.eval(`
    new Promise((resolve) => {
      const cm = document.querySelector(".cm-editor .cm-content");
      cm.focus();
      const text = "大型文档粘贴测试行 — benchmark payload.\\n".repeat(3000).slice(0, 102400);
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      const t0 = performance.now();
      cm.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(+(performance.now() - t0).toFixed(2))));
    })
  `);

  return {
    typing: {
      ...stats(typeLat),
      over16ms: typeLat.filter((x) => x > 16.7).length,
      over50ms: typeLat.filter((x) => x > 50).length,
      samples: typeLat.length,
    },
    deleting: {
      ...stats(delLat),
      over16ms: delLat.filter((x) => x > 16.7).length,
      over50ms: delLat.filter((x) => x > 50).length,
      samples: delLat.length,
    },
    paste10kbMs: paste10kMs,
    paste100kbMs: paste100kMs,
  };
}

async function measureSaveLatency(cdp) {
  await focusEditor(cdp);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", text: " ", key: " " });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: " " });
  await sleep(80);
  const t0 = performance.now();
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "s", code: "KeyS", windowsVirtualKeyCode: 83, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "s", code: "KeyS", windowsVirtualKeyCode: 83, modifiers: 2 });
  await cdp.eval(`
    new Promise((resolve) => {
      const deadline = performance.now() + 8000;
      const tick = () => {
        const dirty = document.querySelector(".tab-item.active .dirty-dot");
        if (!dirty || performance.now() > deadline) {
          resolve(true);
          return;
        }
        setTimeout(tick, 10);
      };
      tick();
    })
  `);
  return Number((performance.now() - t0).toFixed(2));
}

async function measureMermaid(cdp, exePath, filePath, expectedCount, pid) {
  const name = path.basename(filePath);
  const t0 = performance.now();
  sendSingleInstanceOpen(exePath, filePath);
  await waitForActiveTab(cdp, name, 20000);
  const rendered = await cdp.eval(`
    new Promise((resolve) => {
      const scroller = document.querySelector(".cm-scroller");
      let viewportCount = 0;
      let maxSeen = 0;
      const step = () => {
        const cur = document.querySelectorAll(".folia-md-mermaid svg").length;
        if (cur > maxSeen) maxSeen = cur;
        if (viewportCount === 0 && cur > 0) viewportCount = cur;
      };
      const finish = () => {
        step();
        resolve({ viewportCount: viewportCount || maxSeen, maxSeen });
      };
      if (!scroller || ${expectedCount} <= 3) {
        const deadline = performance.now() + 20000;
        const tick = () => {
          step();
          if (maxSeen >= ${expectedCount} || performance.now() > deadline) {
            requestAnimationFrame(() => finish());
            return;
          }
          setTimeout(tick, 80);
        };
        tick();
        return;
      }
      let pos = 0;
      const scrollTick = () => {
        step();
        if (pos >= scroller.scrollHeight) {
          setTimeout(() => requestAnimationFrame(finish), 400);
          return;
        }
        pos += Math.max(400, scroller.clientHeight * 0.85);
        scroller.scrollTop = pos;
        setTimeout(scrollTick, 180);
      };
      setTimeout(scrollTick, 300);
    })
  `);
  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  const mem = sampleProcessOnce(pid);
  await closeActiveTab(cdp);
  return {
    expectedDiagrams: expectedCount,
    renderedDiagrams: rendered.maxSeen,
    viewportDiagrams: rendered.viewportCount,
    totalMs: elapsedMs,
    memoryMB: mem?.workingSetPeakMB ?? 0,
    privateMB: mem?.privatePeakMB ?? 0,
  };
}

async function measureMultiTabs(cdp, exePath, tabsDir, targetCount, pid) {
  const files = [];
  for (let i = 1; i <= targetCount; i++) {
    files.push(path.join(tabsDir, `tab_${String(i).padStart(2, "0")}.md`));
  }
  const tOpenStart = performance.now();
  for (const f of files) {
    sendSingleInstanceOpen(exePath, f);
    await waitForActiveTab(cdp, path.basename(f), 15000);
  }
  const openAllMs = Number((performance.now() - tOpenStart).toFixed(2));

  // Switch across all open tabs and measure paint time per switch
  const switchTimes = [];
  for (let i = 0; i < targetCount; i++) {
    const t0 = performance.now();
    await cdp.eval(`
      new Promise((resolve) => {
        const tabs = document.querySelectorAll(".tab-item");
        const target = tabs[${i}];
        if (target) target.click();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
      })
    `);
    switchTimes.push(performance.now() - t0);
  }
  const mem = sampleProcessOnce(pid);
  return {
    tabCount: targetCount,
    openAllMs,
    switch: stats(switchTimes),
    workingSetMB: mem?.workingSetPeakMB ?? 0,
    privateMB: mem?.privatePeakMB ?? 0,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const manifestPath = path.join(args.fixtures, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Fixtures manifest missing: ${manifestPath}. Run node scripts/perf/generate-fixtures.mjs first.`);
  }
  const manifest = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
  const sourceExe = detectExe(args.exe);
  const pkg = JSON.parse(await fsp.readFile(path.join(REPO_ROOT, "package.json"), "utf8"));
  const { runtimeDir, dstExe } = await preparePortableRuntime(sourceExe);

  console.log(`=== FoliaMD Desktop CDP Benchmark (v${pkg.version}) ===`);
  console.log(`Source EXE: ${sourceExe}`);
  console.log(`Fixtures:   ${args.fixtures}\n`);

  // 1) Cold start runs
  console.log(`[1/6] Cold Start (${args.coldRuns} runs)`);
  const coldSamples = [];
  let app = null;
  for (let i = 0; i < args.coldRuns; i++) {
    await resetPortableData(runtimeDir);
    const launched = await launchApp(dstExe, args.port);
    coldSamples.push(launched.coldStartMs);
    console.log(`  run ${i + 1}: ${launched.coldStartMs} ms`);
    if (i < args.coldRuns - 1) {
      launched.cdp.close();
      killProcessTree(launched.child.pid);
      await sleep(700);
    } else {
      app = launched;
    }
  }
  const rootPid = app.child.pid;
  const cdp = app.cdp;

  await fsp.mkdir(args.outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const sampleLog = path.join(args.outDir, `desktop-samples-${stamp}.jsonl`);
  const bgSampler = startBackgroundSampler(rootPid, 600, 1000, sampleLog);

  const report = {
    version: pkg.version,
    timestamp: new Date().toISOString(),
    exe: sourceExe,
    coldStart: { runsMs: coldSamples, ...stats(coldSamples) },
    docs: [],
    typing: null,
    mermaid: [],
    tabs: [],
    steadyState: null,
    processSummary: null,
  };

  try {
    // 2) First open / Second open / Save latency on scratch copies (never mutate fixtures)
    console.log("\n[2/6] Document First Open / Second Open / Save Latency");
    const scratchDocs = path.join(runtimeDir, "scratch-docs");
    await fsp.mkdir(scratchDocs, { recursive: true });
    for (const [label, srcPath] of Object.entries(manifest.docs)) {
      const dst = path.join(scratchDocs, path.basename(srcPath));
      await fsp.copyFile(srcPath, dst);
      const tFirst = performance.now();
      sendSingleInstanceOpen(dstExe, dst);
      await waitForActiveTab(cdp, path.basename(dst), 25000);
      const firstOpenMs = Number((performance.now() - tFirst).toFixed(2));
      await closeActiveTab(cdp);
      await sleep(250);

      const tSecond = performance.now();
      sendSingleInstanceOpen(dstExe, dst);
      await waitForActiveTab(cdp, path.basename(dst), 25000);
      const secondOpenMs = Number((performance.now() - tSecond).toFixed(2));

      const saveMs = await measureSaveLatency(cdp);
      const mem = sampleProcessOnce(rootPid);
      report.docs.push({
        label,
        firstOpenMs,
        secondOpenMs,
        saveMs,
        workingSetMB: mem?.workingSetPeakMB ?? 0,
        privateMB: mem?.privatePeakMB ?? 0,
      });
      console.log(`  doc ${label.padEnd(5)} | first=${firstOpenMs}ms | second=${secondOpenMs}ms | save=${saveMs}ms | ws=${mem?.workingSetPeakMB ?? 0}MB`);
      await closeActiveTab(cdp);
    }

    // 3) Live preview typing, deleting, pasting (on 100KB doc copy)
    if (!args.skipTyping) {
      console.log("\n[3/6] Live Preview Input Latency (100KB doc)");
      const typingFile = path.join(scratchDocs, "typing-100kb.md");
      await fsp.copyFile(manifest.docs["100kb"], typingFile);
      sendSingleInstanceOpen(dstExe, typingFile);
      await waitForActiveTab(cdp, "typing-100kb.md", 15000);
      await sleep(300);
      report.typing = await measureTypingAndPaste(cdp);
      console.log(
        `  typing P50=${report.typing.typing.p50}ms P95=${report.typing.typing.p95}ms P99=${report.typing.typing.p99}ms | delete P95=${report.typing.deleting.p95}ms | paste10KB=${report.typing.paste10kbMs}ms | paste100KB=${report.typing.paste100kbMs}ms`
      );
      await closeAllTabs(cdp);
    }

    // 4) Mermaid 1 / 10 / 50
    if (!args.skipMermaid) {
      console.log("\n[4/6] Mermaid Render Benchmarks");
      for (const count of [1, 10, 50]) {
        const res = await measureMermaid(cdp, dstExe, manifest.mermaid[String(count)], count, rootPid);
        report.mermaid.push(res);
        console.log(`  mermaid ${String(count).padEnd(2)} | rendered=${res.renderedDiagrams}/${res.expectedDiagrams} | time=${res.totalMs}ms | ws=${res.memoryMB}MB | priv=${res.privateMB}MB`);
      }
    }

    // 5) Multi-tab switching (10, 20, 50)
    if (!args.skipTabs) {
      console.log("\n[5/6] Multi-Tab Switching (10 / 20 / 50)");
      for (const count of [10, 20, 50]) {
        await closeAllTabs(cdp);
        const res = await measureMultiTabs(cdp, dstExe, manifest.tabs50, count, rootPid);
        report.tabs.push(res);
        console.log(`  tabs ${String(count).padEnd(2)} | openAll=${res.openAllMs}ms | switch P50=${res.switch.p50}ms P95=${res.switch.p95}ms | ws=${res.workingSetMB}MB | priv=${res.privateMB}MB`);
      }
      await closeAllTabs(cdp);
    }

    // 6) Steady-state memory after closing all tabs
    console.log(`\n[6/6] Steady-State Idle Memory (${args.idleSec}s after closing all tabs)`);
    await sleep(args.idleSec * 1000);
    report.steadyState = sampleProcessOnce(rootPid);
    console.log(
      `  steady | ws=${report.steadyState?.workingSetSteadyMB ?? 0}MB | priv=${report.steadyState?.privateSteadyMB ?? 0}MB`
    );
  } finally {
    cdp.close();
    killProcessTree(rootPid);
    try {
      bgSampler.kill();
    } catch {}
    await sleep(400);
    await resetPortableData(runtimeDir).catch(() => {});
  }

  // Summarize CPU & memory from JSONL samples
  if (fs.existsSync(sampleLog)) {
    const raw = (await fsp.readFile(sampleLog, "utf8")).replace(/^\uFEFF/, "");
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.replace(/^\uFEFF/, "").trim())
      .filter((l) => l.startsWith("{"));
    const rows = lines.map((l) => JSON.parse(l));
    if (rows.length > 1) {
      const cpuRows = rows.slice(1).map((r) => r.cpuPct);
      const wsRows = rows.map((r) => r.workingSetMB);
      const privRows = rows.map((r) => r.privateMB);
      report.processSummary = {
        samples: rows.length,
        cpuAvgPct: Number((cpuRows.reduce((a, b) => a + b, 0) / cpuRows.length).toFixed(2)),
        cpuPeakPct: Number(Math.max(...cpuRows).toFixed(2)),
        workingSetPeakMB: Number(Math.max(...wsRows).toFixed(2)),
        privatePeakMB: Number(Math.max(...privRows).toFixed(2)),
        sampleLog,
      };
    }
  }

  const jsonPath = path.join(args.outDir, `desktop-v${pkg.version}-${stamp}.json`);
  await fsp.writeFile(jsonPath, JSON.stringify(report, null, 2), "utf8");

  const mdLines = [
    `# FoliaMD 桌面端性能报告（v${pkg.version}）`,
    "",
    `- 时间：${report.timestamp}`,
    `- 可执行文件：\`${sourceExe}\``,
    `- 冷启动中位：\`${report.coldStart.p50} ms\`（runs: ${coldSamples.join(", ")}）`,
    "",
  ];
  if (report.processSummary) {
    mdLines.push(
      `## 进程树资源汇总`,
      `- CPU 平均 / 峰值：\`${report.processSummary.cpuAvgPct}%\` / \`${report.processSummary.cpuPeakPct}%\``,
      `- WorkingSet 峰值：\`${report.processSummary.workingSetPeakMB} MB\``,
      `- Private 峰值：\`${report.processSummary.privatePeakMB} MB\``,
      `- 稳态（关闭全部标签静置 ${args.idleSec}s）：WS \`${report.steadyState?.workingSetSteadyMB ?? 0} MB\` / Private \`${report.steadyState?.privateSteadyMB ?? 0} MB\``,
      ""
    );
  }
  if (report.docs.length > 0) {
    mdLines.push(
      "## 文档打开与保存",
      "",
      "| 规模 | 首次打开 | 二次打开 | 保存耗时 | WorkingSet | Private |",
      "|---|---:|---:|---:|---:|---:|",
      ...report.docs.map(
        (d) => `| ${d.label} | ${d.firstOpenMs} ms | ${d.secondOpenMs} ms | ${d.saveMs} ms | ${d.workingSetMB} MB | ${d.privateMB} MB |`
      ),
      ""
    );
  }
  if (report.typing) {
    mdLines.push(
      "## 实时预览输入延迟（100KB 文档）",
      "",
      "| 操作 | P50 | P95 | P99 | Max | >16.7ms 帧 | >50ms 帧 |",
      "|---|---:|---:|---:|---:|---:|---:|",
      `| 连续输入 (80) | ${report.typing.typing.p50} ms | ${report.typing.typing.p95} ms | ${report.typing.typing.p99} ms | ${report.typing.typing.max} ms | ${report.typing.typing.over16ms} | ${report.typing.typing.over50ms} |`,
      `| 连续删除 (40) | ${report.typing.deleting.p50} ms | ${report.typing.deleting.p95} ms | ${report.typing.deleting.p99} ms | ${report.typing.deleting.max} ms | ${report.typing.deleting.over16ms} | ${report.typing.deleting.over50ms} |`,
      `- 粘贴 10KB：\`${report.typing.paste10kbMs} ms\` | 粘贴 100KB：\`${report.typing.paste100kbMs} ms\``,
      ""
    );
  }
  if (report.mermaid.length > 0) {
    mdLines.push(
      "## Mermaid 图表渲染",
      "",
      "| 目标图表数 | 实际渲染 | 总耗时 | WorkingSet | Private |",
      "|---:|---:|---:|---:|---:|",
      ...report.mermaid.map(
        (m) => `| ${m.expectedDiagrams} | ${m.renderedDiagrams} | ${m.totalMs} ms | ${m.memoryMB} MB | ${m.privateMB} MB |`
      ),
      ""
    );
  }
  if (report.tabs.length > 0) {
    mdLines.push(
      "## 多标签切换",
      "",
      "| 标签数 | 全部打开 | 切换 P50 | 切换 P95 | WorkingSet | Private |",
      "|---:|---:|---:|---:|---:|---:|",
      ...report.tabs.map(
        (t) => `| ${t.tabCount} | ${t.openAllMs} ms | ${t.switch.p50} ms | ${t.switch.p95} ms | ${t.workingSetMB} MB | ${t.privateMB} MB |`
      ),
      ""
    );
  }
  const mdPath = path.join(args.outDir, `desktop-v${pkg.version}-${stamp}.md`);
  await fsp.writeFile(mdPath, mdLines.join("\n"), "utf8");
  console.log(`\nSaved JSON: ${jsonPath}`);
  console.log(`Saved MD:   ${mdPath}`);
}

main().catch((err) => {
  console.error("[perf] failed:", err);
  process.exit(1);
});
