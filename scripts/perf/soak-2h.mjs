#!/usr/bin/env node
/**
 * Continuous soak / memory-leak trend test for FoliaMD on Windows.
 *
 * Cycles through realistic editing workflows in an isolated portable temp directory:
 *   open tabs -> switch -> edit/paste/save -> open Mermaid -> close all tabs -> idle checkpoint
 *
 * Writes JSONL, CSV, and a Markdown leak-trend report into `perf-results/`.
 *
 * Usage:
 *   node scripts/perf/soak-2h.mjs                      # Full 120-minute soak test
 *   node scripts/perf/soak-2h.mjs --duration-min 1 --sample-sec 5 --tray-idle-sec 5  # Quick smoke test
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
    port: 9339,
    durationMin: 120,
    sampleSec: 15,
    trayIdleSec: 0, // 0 => auto (300s for >=30m runs, 10s for shorter smoke tests)
    tabsPerCycle: 10,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--exe" && argv[i + 1]) args.exe = path.resolve(argv[++i]);
    else if (a === "--fixtures" && argv[i + 1]) args.fixtures = path.resolve(argv[++i]);
    else if (a === "--out-dir" && argv[i + 1]) args.outDir = path.resolve(argv[++i]);
    else if (a === "--port" && argv[i + 1]) args.port = Number(argv[++i]);
    else if (a === "--duration-min" && argv[i + 1]) args.durationMin = Math.max(0.5, Number(argv[++i]));
    else if (a === "--sample-sec" && argv[i + 1]) args.sampleSec = Math.max(2, Number(argv[++i]));
    else if (a === "--tray-idle-sec" && argv[i + 1]) args.trayIdleSec = Math.max(0, Number(argv[++i]));
    else if (a === "--tabs" && argv[i + 1]) args.tabsPerCycle = Math.max(2, Math.min(50, Number(argv[++i])));
  }
  if (args.trayIdleSec === 0) {
    args.trayIdleSec = args.durationMin >= 30 ? 300 : 10;
  }
  return args;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function detectExe(explicitExe) {
  if (explicitExe) {
    if (!fs.existsSync(explicitExe)) throw new Error(`Executable not found: ${explicitExe}`);
    return explicitExe;
  }
  const candidates = [
    path.join(REPO_ROOT, "src-tauri", "target", "release", "FoliaMD.exe"),
    path.join(REPO_ROOT, "src-tauri", "target", "release", "folia.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "FoliaMD", "FoliaMD.exe"),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  throw new Error("No FoliaMD executable found. Pass --exe <path> or build release first.");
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
        "400",
        "-DurationSec",
        "2",
      ],
      { encoding: "utf8", timeout: 15000 }
    );
    if (out.status === 0 && out.stdout.trim()) {
      return JSON.parse(out.stdout.replace(/^\uFEFF/, "").trim());
    }
  } catch {}
  return null;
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
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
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
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || "CDP eval failed");
    return r.result?.value;
  }
  close() {
    try { this.ws?.close(); } catch {}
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

async function prepareRuntime(sourceExe) {
  const runtimeDir = path.join(os.tmpdir(), "folia-soak-runtime");
  await fsp.mkdir(runtimeDir, { recursive: true });
  const dstExe = path.join(runtimeDir, "FoliaMD.exe");
  await fsp.copyFile(sourceExe, dstExe);
  const loader = path.join(path.dirname(sourceExe), "WebView2Loader.dll");
  if (fs.existsSync(loader)) {
    await fsp.copyFile(loader, path.join(runtimeDir, "WebView2Loader.dll"));
  }
  await fsp.writeFile(path.join(runtimeDir, "portable.txt"), "soak\n", "utf8");
  const dataDir = path.join(runtimeDir, "data");
  if (fs.existsSync(dataDir)) await fsp.rm(dataDir, { recursive: true, force: true });
  return { runtimeDir, dstExe };
}

async function closeAllTabs(cdp) {
  for (let i = 0; i < 60; i++) {
    const count = await cdp.eval(`document.querySelectorAll(".tab-item").length`);
    if (!count || count === 0) break;
    await cdp.eval(`document.querySelector(".tab-item .tab-close")?.click()`);
    await sleep(50);
  }
}

async function waitForTab(cdp, name, timeoutMs = 15000) {
  const needle = JSON.stringify(name.toLowerCase());
  await cdp.eval(`
    new Promise((resolve) => {
      const deadline = performance.now() + ${timeoutMs};
      const tick = () => {
        const t = (document.querySelector(".tab-item.active .tab-title")?.textContent || "").toLowerCase();
        if (t.includes(${needle}) || performance.now() > deadline) {
          requestAnimationFrame(() => resolve(true));
          return;
        }
        setTimeout(tick, 30);
      };
      tick();
    })
  `);
}

function calcSlopePerHour(points) {
  if (points.length < 2) return 0;
  const n = points.length;
  const sumX = points.reduce((s, p) => s + p.hours, 0);
  const sumY = points.reduce((s, p) => s + p.privateMB, 0);
  const sumXY = points.reduce((s, p) => s + p.hours * p.privateMB, 0);
  const sumXX = points.reduce((s, p) => s + p.hours * p.hours, 0);
  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) < 1e-9) return 0;
  return Number(((n * sumXY - sumX * sumY) / denom).toFixed(2));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const manifestPath = path.join(args.fixtures, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing fixtures manifest: ${manifestPath}`);
  }
  const manifest = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
  const sourceExe = detectExe(args.exe);
  const pkg = JSON.parse(await fsp.readFile(path.join(REPO_ROOT, "package.json"), "utf8"));
  const { runtimeDir, dstExe } = await prepareRuntime(sourceExe);
  const scratchDir = path.join(runtimeDir, "scratch-soak");
  await fsp.mkdir(scratchDir, { recursive: true });
  const editFile = path.join(scratchDir, "soak-edit.md");
  await fsp.copyFile(manifest.docs["100kb"], editFile);

  await fsp.mkdir(args.outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const jsonlPath = path.join(args.outDir, `soak-v${pkg.version}-${stamp}.jsonl`);
  const csvPath = path.join(args.outDir, `soak-v${pkg.version}-${stamp}.csv`);
  const mdPath = path.join(args.outDir, `soak-v${pkg.version}-${stamp}.md`);

  await fsp.writeFile(
    csvPath,
    "timestamp,elapsedMin,cycle,phase,openTabs,workingSetMB,privateMB,jsHeapMB,cpuPct\n",
    "utf8"
  );

  console.log(`=== FoliaMD Soak Test (v${pkg.version}) ===`);
  console.log(`Duration: ${args.durationMin} min | Sample: ${args.sampleSec}s | Idle/cycle: ${args.trayIdleSec}s`);
  console.log(`EXE:      ${sourceExe}\n`);

  const child = spawn(dstExe, [], {
    cwd: runtimeDir,
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${args.port} --remote-allow-origins=*`,
    },
    stdio: "ignore",
  });

  let cdp = null;
  let stopped = false;
  const onStop = () => { stopped = true; };
  process.on("SIGINT", onStop);

  const startedAt = Date.now();
  const deadline = startedAt + args.durationMin * 60 * 1000;
  const checkpoints = [];
  const allRows = [];

  async function recordSample(cycle, phase) {
    const mem = sampleProcessOnce(child.pid);
    let jsHeapMB = 0;
    let openTabs = 0;
    try {
      const heap = await cdp.send("Runtime.getHeapUsage");
      jsHeapMB = Number(((heap.usedSize || 0) / (1024 * 1024)).toFixed(2));
      openTabs = Number(await cdp.eval(`document.querySelectorAll(".tab-item").length`)) || 0;
    } catch {}
    const elapsedMin = Number(((Date.now() - startedAt) / 60000).toFixed(2));
    const row = {
      timestamp: new Date().toISOString(),
      elapsedMin,
      cycle,
      phase,
      openTabs,
      workingSetMB: mem?.workingSetSteadyMB ?? 0,
      privateMB: mem?.privateSteadyMB ?? 0,
      jsHeapMB,
      cpuPct: mem?.cpuAvgPct ?? 0,
    };
    allRows.push(row);
    await fsp.appendFile(jsonlPath, JSON.stringify(row) + "\n", "utf8");
    await fsp.appendFile(
      csvPath,
      `${row.timestamp},${row.elapsedMin},${row.cycle},${row.phase},${row.openTabs},${row.workingSetMB},${row.privateMB},${row.jsHeapMB},${row.cpuPct}\n`,
      "utf8"
    );
    return row;
  }

  try {
    const wsUrl = await waitForCdpTarget(args.port);
    cdp = new CdpClient(wsUrl);
    await cdp.connect();
    await cdp.send("Runtime.enable");
    for (let i = 0; i < 80; i++) {
      try {
        if (await cdp.eval(`Boolean(window.__TAURI_INTERNALS__ && document.querySelector(".panes-container"))`)) {
          break;
        }
      } catch {}
      await sleep(100);
    }

    const baseRow = await recordSample(0, "baseline");
    console.log(`[baseline] ws=${baseRow.workingSetMB}MB priv=${baseRow.privateMB}MB heap=${baseRow.jsHeapMB}MB`);

    let cycle = 0;
    while (!stopped && Date.now() < deadline) {
      cycle++;
      // 1) Open tabs batch
      for (let i = 1; i <= args.tabsPerCycle && !stopped; i++) {
        const f = path.join(manifest.tabs50, `tab_${String(i).padStart(2, "0")}.md`);
        spawn(dstExe, [f], { cwd: runtimeDir, stdio: "ignore" });
        await waitForTab(cdp, path.basename(f), 10000);
      }
      await recordSample(cycle, "tabs-open");

      // 2) Switch across open tabs
      for (let i = 0; i < args.tabsPerCycle && !stopped; i++) {
        await cdp.eval(`document.querySelectorAll(".tab-item")[${i}]?.click()`);
        await sleep(80);
      }

      // 3) Edit, paste 10KB, and save
      spawn(dstExe, [editFile], { cwd: runtimeDir, stdio: "ignore" });
      await waitForTab(cdp, "soak-edit.md", 10000);
      await cdp.eval(`
        new Promise((resolve) => {
          const cm = document.querySelector(".cm-editor .cm-content");
          if (cm) {
            cm.focus();
            const dt = new DataTransfer();
            dt.setData("text/plain", "soak cycle ${cycle} payload\\n".repeat(40));
            cm.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
          }
          requestAnimationFrame(() => resolve(true));
        })
      `);
      await sleep(150);
      await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "s", code: "KeyS", windowsVirtualKeyCode: 83, modifiers: 2 });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "s", code: "KeyS", windowsVirtualKeyCode: 83, modifiers: 2 });
      await sleep(300);

      // 4) Open Mermaid 10-diagram doc briefly
      spawn(dstExe, [manifest.mermaid["10"]], { cwd: runtimeDir, stdio: "ignore" });
      await waitForTab(cdp, path.basename(manifest.mermaid["10"]), 10000);
      await sleep(600);
      await recordSample(cycle, "mermaid-active");

      // 5) Close all tabs & settle
      await closeAllTabs(cdp);
      const settleMs = Math.min(args.trayIdleSec * 1000, Math.max(0, deadline - Date.now()));
      const stepMs = args.sampleSec * 1000;
      const settleEnd = Date.now() + settleMs;
      while (!stopped && Date.now() < settleEnd) {
        await sleep(Math.min(stepMs, settleEnd - Date.now()));
        if (Date.now() < settleEnd) {
          await recordSample(cycle, "idle");
        }
      }

      const cp = await recordSample(cycle, "post-close-idle");
      checkpoints.push({ ...cp, hours: cp.elapsedMin / 60 });
      console.log(
        `[cycle ${cycle} @ ${cp.elapsedMin}m] post-close ws=${cp.workingSetMB}MB priv=${cp.privateMB}MB heap=${cp.jsHeapMB}MB cpu=${cp.cpuPct}%`
      );
    }
  } finally {
    process.off("SIGINT", onStop);
    cdp?.close();
    killProcessTree(child.pid);
    await sleep(300);
    await fsp.rm(path.join(runtimeDir, "data"), { recursive: true, force: true }).catch(() => {});
  }

  const slopeMBPerHour = calcSlopePerHour(checkpoints);
  const firstCp = checkpoints[0];
  const lastCp = checkpoints[checkpoints.length - 1];
  const growthPct =
    firstCp && firstCp.privateMB > 0 && lastCp
      ? Number((((lastCp.privateMB - firstCp.privateMB) / firstCp.privateMB) * 100).toFixed(2))
      : 0;
  const leakSuspected = checkpoints.length >= 3 && growthPct > 15 && slopeMBPerHour > 15;

  const md = [
    `# FoliaMD 长时间运行（Soak）稳定性报告（v${pkg.version}）`,
    "",
    `- 运行时长：\`${allRows[allRows.length - 1]?.elapsedMin ?? 0} 分钟\`（循环 ${checkpoints.length} 轮）`,
    `- 采样总数：\`${allRows.length}\`（CSV: \`${path.basename(csvPath)}\`）`,
    `- 关全标签静置期 Private 内存变化：\`${firstCp?.privateMB ?? 0} MB -> ${lastCp?.privateMB ?? 0} MB\`（\`${growthPct >= 0 ? "+" : ""}${growthPct}%\`）`,
    `- Private 线性斜率：\`${slopeMBPerHour} MB / 小时\``,
    `- 泄漏判定：${leakSuspected ? "**⚠️ 疑似内存持续增长（建议导出 CDP Heap Snapshot）**" : "✅ 未检测到明显持续增长"}`,
    "",
    "## 各轮静置检查点（关闭全部标签后）",
    "",
    "| 轮次 | 时间 (min) | WorkingSet (MB) | Private (MB) | JS Heap (MB) | CPU (%) |",
    "|---:|---:|---:|---:|---:|---:|",
    ...checkpoints.map(
      (c) => `| ${c.cycle} | ${c.elapsedMin} | ${c.workingSetMB} | ${c.privateMB} | ${c.jsHeapMB} | ${c.cpuPct} |`
    ),
    "",
  ].join("\n");
  await fsp.writeFile(mdPath, md, "utf8");

  console.log(`\nSaved JSONL: ${jsonlPath}`);
  console.log(`Saved CSV:   ${csvPath}`);
  console.log(`Saved MD:    ${mdPath}`);
  console.log(`Trend: slope=${slopeMBPerHour} MB/hr | growth=${growthPct}% | ${leakSuspected ? "LEAK_SUSPECTED" : "OK"}`);
}

main().catch((err) => {
  console.error("[soak] failed:", err);
  process.exit(1);
});
