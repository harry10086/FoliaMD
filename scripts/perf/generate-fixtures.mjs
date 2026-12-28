#!/usr/bin/env node
/**
 * Deterministic performance test fixture generator for FoliaMD.
 *
 * Writes all generated datasets outside the git repo (default: %TEMP%/folia-perf-fixtures).
 *
 * Usage:
 *   node scripts/perf/generate-fixtures.mjs
 *   node scripts/perf/generate-fixtures.mjs --out D:/perf-data
 *   node scripts/perf/generate-fixtures.mjs --skip-search-100k
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

function parseArgs(argv) {
  const args = {
    out: path.join(os.tmpdir(), "folia-perf-fixtures"),
    force: false,
    skipSearch100k: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out" && argv[i + 1]) {
      args.out = path.resolve(argv[++i]);
    } else if (a === "--force") {
      args.force = true;
    } else if (a === "--skip-search-100k") {
      args.skipSearch100k = true;
    }
  }
  return args;
}

// Deterministic Mulberry32 PRNG
function createRng(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const SAMPLE_PARAGRAPHS = [
  "FoliaMD 是一个轻量级、本地优先的跨平台 Markdown 笔记工作台，采用 Tauri 2、Vue 3 与 CodeMirror 6 构建。",
  "在日常知识管理中，大文档的打开速度、实时预览的输入延迟以及全库检索的响应时间直接影响写作体验。",
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.",
  "通过二进制 IPC 帧传输与零拷贝 UTF-8 解码，可以显著降低大文件跨前后端传递时的序列化开销。",
  "支持 **粗体**、*斜体*、~~删除线~~、`行内代码` 以及 [文档链接](https://example.com/docs) 等常用语法。",
  "When benchmarking desktop WebView apps, always measure both private memory and total working set across the entire process tree.",
];

const SAMPLE_CODE = [
  "```ts",
  "export function measureFrameLatency(start: number): Promise<number> {",
  "  return new Promise((resolve) => requestAnimationFrame(() => resolve(performance.now() - start)));",
  "}",
  "```",
].join("\n");

const SAMPLE_TABLE = [
  "| 模块 | 目标 | 备注 |",
  "| :--- | :---: | ---: |",
  "| 文件树 | < 150ms | 10k 文件 |",
  "| 全文搜索 | < 800ms | 50k 文件 |",
  "| 实时预览 | < 16ms | P95 输入延迟 |",
].join("\n");

const SAMPLE_MATH = "行内公式 $E = mc^2$ 与块级公式：\n\n$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$";

const MERMAID_SNIPPETS = [
  "```mermaid\nflowchart LR\n  A[Start] --> B{Ready?}\n  B -->|Yes| C[Open Note]\n  B -->|No| D[Wait]\n  C --> E[Save]\n```",
  "```mermaid\nsequenceDiagram\n  participant U as User\n  participant UI as WebView\n  participant R as Rust\n  U->>UI: Save Ctrl+S\n  UI->>R: save_file\n  R-->>UI: hash + mtime\n```",
  "```mermaid\nstateDiagram-v2\n  [*] --> Idle\n  Idle --> Editing: type\n  Editing --> Saving: debounce\n  Saving --> Idle: done\n```",
  "```mermaid\nclassDiagram\n  class Note {\n    +string path\n    +string content\n    +save()\n  }\n  class Workspace {\n    +string root\n    +scan()\n  }\n  Workspace o-- Note\n```",
];

function buildMarkdownOfSize(targetBytes, rng, title, includeMermaid = false) {
  const parts = [`# ${title}\n`];
  let size = Buffer.byteLength(parts[0], "utf8");
  let section = 1;

  while (size < targetBytes) {
    const heading = `\n## 第 ${section} 节：性能基准段落 ${section}\n\n`;
    parts.push(heading);
    size += Buffer.byteLength(heading, "utf8");

    for (let p = 0; p < 3 && size < targetBytes; p++) {
      const text = SAMPLE_PARAGRAPHS[Math.floor(rng() * SAMPLE_PARAGRAPHS.length)] + "\n\n";
      parts.push(text);
      size += Buffer.byteLength(text, "utf8");
    }

    const roll = section % 5;
    let extra = "";
    if (roll === 1) extra = `${SAMPLE_CODE}\n\n`;
    else if (roll === 2) extra = `${SAMPLE_TABLE}\n\n`;
    else if (roll === 3) extra = `${SAMPLE_MATH}\n\n`;
    else if (roll === 4 && includeMermaid) {
      extra = `${MERMAID_SNIPPETS[section % MERMAID_SNIPPETS.length]}\n\n`;
    } else {
      extra = `- 任务项 ${section}.1：检查冷启动时间\n- [x] 任务项 ${section}.2：校验保存哈希\n\n`;
    }
    parts.push(extra);
    size += Buffer.byteLength(extra, "utf8");
    section++;
  }

  let out = parts.join("");
  if (Buffer.byteLength(out, "utf8") > targetBytes) {
    const buf = Buffer.from(out, "utf8").subarray(0, targetBytes);
    // Avoid cutting a multi-byte UTF-8 sequence mid-character
    let end = buf.length;
    while (end > 0 && (buf[end - 1] & 0xc0) === 0x80) end--;
    if (end > 0 && (buf[end - 1] & 0x80) !== 0) end--;
    out = buf.subarray(0, end).toString("utf8");
  }
  return out;
}

function buildMermaidDoc(count) {
  const parts = [`# Mermaid 基准测试（${count} 个图表）\n\n`];
  for (let i = 1; i <= count; i++) {
    parts.push(`## 图表 ${i}\n\n`);
    parts.push(`${MERMAID_SNIPPETS[(i - 1) % MERMAID_SNIPPETS.length]}\n\n`);
  }
  return parts.join("");
}

async function ensureDir(dir) {
  await fsp.mkdir(dir, { recursive: true });
}

async function writeFilesBatched(dir, count, { folders, markerEvery, compact, label }) {
  const start = performance.now();
  await ensureDir(dir);
  const subDirs = [];
  for (let d = 0; d < folders; d++) {
    const group = `group_${String(Math.floor(d / 10)).padStart(2, "0")}`;
    const leaf = `folder_${String(d).padStart(3, "0")}`;
    const full = path.join(dir, group, leaf);
    await ensureDir(full);
    subDirs.push(full);
  }

  const batchSize = 256;
  const rng = createRng(1000 + count);
  let hits = 0;

  for (let i = 0; i < count; i += batchSize) {
    const end = Math.min(count, i + batchSize);
    const tasks = [];
    for (let j = i; j < end; j++) {
      const targetDir = subDirs[j % subDirs.length];
      const filePath = path.join(targetDir, `note_${String(j).padStart(6, "0")}.md`);
      const hasMarker = j % markerEvery === 0;
      if (hasMarker) hits++;
      const markerLine = hasMarker
        ? "\n关键词命中：FOLIA_PERF_NEEDLE 性能基准目标\n"
        : "\n常规笔记内容，不包含目标检索标记。\n";
      const content = compact
        ? `# Note ${j}\n${markerLine}body-${j} ${SAMPLE_PARAGRAPHS[j % SAMPLE_PARAGRAPHS.length]}\n`
        : `# 笔记 ${j}\n${markerLine}\n${SAMPLE_PARAGRAPHS[Math.floor(rng() * SAMPLE_PARAGRAPHS.length)]}\n\n${SAMPLE_PARAGRAPHS[Math.floor(rng() * SAMPLE_PARAGRAPHS.length)]}\n`;
      tasks.push(fsp.writeFile(filePath, content, "utf8"));
    }
    await Promise.all(tasks);
  }

  const elapsed = ((performance.now() - start) / 1000).toFixed(2);
  console.log(`  [ok] ${label}: ${count} files (${hits} marker hits) in ${elapsed}s`);
}

async function countFilesRecursive(dir) {
  let count = 0;
  if (!fs.existsSync(dir)) return 0;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    const entries = await fsp.readdir(cur, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory()) stack.push(path.join(cur, e.name));
      else if (e.isFile()) count++;
    }
  }
  return count;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const out = args.out;
  await ensureDir(out);
  console.log(`Generating FoliaMD perf fixtures in: ${out}`);

  const docsDir = path.join(out, "docs");
  const mermaidDir = path.join(out, "mermaid");
  const tabsDir = path.join(out, "tabs-50");
  await Promise.all([ensureDir(docsDir), ensureDir(mermaidDir), ensureDir(tabsDir)]);

  // 1) Markdown size suite
  const docSpecs = [
    ["100kb.md", 100 * 1024, "100KB Markdown 基准文档"],
    ["1mb.md", 1024 * 1024, "1MB Markdown 基准文档"],
    ["2mb.md", 2 * 1024 * 1024, "2MB Markdown 基准文档"],
    ["3mb.md", 3 * 1024 * 1024, "3MB Markdown 基准文档"],
  ];
  for (const [name, bytes, title] of docSpecs) {
    const p = path.join(docsDir, name);
    if (args.force || !fs.existsSync(p)) {
      const content = buildMarkdownOfSize(bytes, createRng(bytes), title, false);
      await fsp.writeFile(p, content, "utf8");
      console.log(`  [ok] docs/${name} (${(Buffer.byteLength(content, "utf8") / 1024).toFixed(1)} KB)`);
    } else {
      console.log(`  [skip] docs/${name} (exists)`);
    }
  }

  // 2) Mermaid suite
  for (const count of [1, 10, 50]) {
    const name = `${count}-diagrams.md`;
    const p = path.join(mermaidDir, name);
    if (args.force || !fs.existsSync(p)) {
      await fsp.writeFile(p, buildMermaidDoc(count), "utf8");
      console.log(`  [ok] mermaid/${name}`);
    } else {
      console.log(`  [skip] mermaid/${name} (exists)`);
    }
  }

  // 3) Multi-tab 50-file pack
  for (let i = 1; i <= 50; i++) {
    const p = path.join(tabsDir, `tab_${String(i).padStart(2, "0")}.md`);
    if (args.force || !fs.existsSync(p)) {
      const bytes = (20 + (i % 5) * 10) * 1024;
      await fsp.writeFile(p, buildMarkdownOfSize(bytes, createRng(5000 + i), `标签页基准 ${i}`, false), "utf8");
    }
  }
  console.log("  [ok] tabs-50 (50 notes)");

  // 4) File tree vaults
  const treeSpecs = [
    ["tree-1000", 1000, 20, 50, false],
    ["tree-5000", 5000, 50, 50, false],
    ["tree-10000", 10000, 100, 50, false],
  ];
  for (const [name, count, folders, markerEvery, compact] of treeSpecs) {
    const dir = path.join(out, name);
    if (!args.force && (await countFilesRecursive(dir)) === count) {
      console.log(`  [skip] ${name} (${count} files exist)`);
    } else {
      if (fs.existsSync(dir)) await fsp.rm(dir, { recursive: true, force: true });
      await writeFilesBatched(dir, count, { folders, markerEvery, compact, label: name });
    }
  }

  // 5) Search stress vaults (10k reuses tree-10000)
  const searchSpecs = [["search-50000", 50000, 200, 250, true]];
  if (!args.skipSearch100k) {
    searchSpecs.push(["search-100000", 100000, 300, 500, true]);
  }
  for (const [name, count, folders, markerEvery, compact] of searchSpecs) {
    const dir = path.join(out, name);
    if (!args.force && (await countFilesRecursive(dir)) === count) {
      console.log(`  [skip] ${name} (${count} files exist)`);
    } else {
      if (fs.existsSync(dir)) await fsp.rm(dir, { recursive: true, force: true });
      await writeFilesBatched(dir, count, { folders, markerEvery, compact, label: name });
    }
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    root: out,
    docs: {
      "100kb": path.join(docsDir, "100kb.md"),
      "1mb": path.join(docsDir, "1mb.md"),
      "2mb": path.join(docsDir, "2mb.md"),
      "3mb": path.join(docsDir, "3mb.md"),
    },
    mermaid: {
      "1": path.join(mermaidDir, "1-diagrams.md"),
      "10": path.join(mermaidDir, "10-diagrams.md"),
      "50": path.join(mermaidDir, "50-diagrams.md"),
    },
    tabs50: tabsDir,
    trees: {
      "1000": path.join(out, "tree-1000"),
      "5000": path.join(out, "tree-5000"),
      "10000": path.join(out, "tree-10000"),
    },
    search: {
      "10000": path.join(out, "tree-10000"),
      "50000": path.join(out, "search-50000"),
      ...(args.skipSearch100k ? {} : { "100000": path.join(out, "search-100000") }),
    },
    searchNeedle: "FOLIA_PERF_NEEDLE",
    searchNeedleZh: "关键词命中",
  };
  await fsp.writeFile(path.join(out, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  console.log(`Done. Manifest written to ${path.join(out, "manifest.json")}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
