import { describe, it, expect, vi } from "vitest";
import { computed } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { Decoration } from "@codemirror/view";
import { EditorState, EditorSelection } from "@codemirror/state";
import { extractOutline, slugifyHeading, findAnchorLine } from "@/core/markdown/outline";
import { buildAutoSurroundTransaction, markdownFormatKeymap, orderedListAutoRenumberExtension } from "@/core/markdown/formatCommands";
import { DEFAULT_SHORTCUTS, shouldBlockNativeBrowserShortcut } from "@/core/shortcuts/keymap";
import {
  assembleSafeDecorationSet,
  decorateInlinePatterns,
  resolveImageSrc,
  parseAbbreviationDef,
  parseTableAlignments,
  splitTableRowCells,
  parseDetailsBlock,
  renderSimpleInlineHtml,
  formatMissingImageLabel,
} from "@/core/markdown/livePreview";
import { buildDocxArrayBuffer } from "@/core/export/docxExport";
import { getUserGuideMarkdown } from "@/core/docs/userGuideMarkdown";
import { getPreviewMarkdownIt } from "@/core/markdown/markdownItInstance";
import { sanitizeMarkdownHtml } from "@/core/markdown/sanitize";
import { applyTableEditAction, computeTableCellSpans, parseMarkdownTable } from "@/core/markdown/tableUtils";
import { splitMarkdownIntoChunks } from "@/core/markdown/previewChunks";
import { selectBestReleaseAsset } from "@/core/update/updater";
import {
  parseSvgViewBoxDimensions,
  prepareMermaidSvgString,
} from "@/core/export/mermaidExport";
import {
  extractRemoteImageRefs,
  listUniqueRemoteImageUrls,
  mapRemoteImageUrlsToLines,
  replaceRemoteImageUrls,
} from "@/core/markdown/remoteImages";
import {
  computeMarkdownHeadingFoldRange,
  computeStickyHeadingChain,
} from "@/core/markdown/headingFolding";
import {
  NO_TEMPLATE_SENTINEL,
  renderNoteTemplate,
  resolveFolderTemplate,
} from "@/core/templates/noteTemplates";
import { Text } from "@codemirror/state";
import {
  getLanguageDisplayNameForFilename,
  highlightCodeBlock,
  resolveCodeLanguageByFilename,
  loadCodeLanguage,
  renderHighlightedLines,
  resolveCodeLanguageDescription,
} from "@/core/markdown/codeHighlighter";
import { compareSemver } from "@/core/update/updater";
import { LIGHT_THEMES, DARK_THEMES, findThemeById } from "@/core/theme/themes";
import { parseThemeYaml, serializeThemeToYaml } from "@/core/theme/themeYaml";
import { useTabsStore } from "@/stores/tabs";
import { ipc } from "@/core/ipc/client";
import { collectFolderJumpItems, useWorkspaceStore } from "@/stores/workspace";
import { setLocalePreference, t } from "@/core/i18n";
import {
  isWikilinkTargetValid,
  parseWikilinkTarget,
  rewriteLinksInMarkdown,
} from "@/core/markdown/wikilinks";

const SAMPLE_MARKDOWN = `---
category: 欢迎使用
---
# Folia 笔记示例
### 表格支持
| 功能 | 快捷键 |
| --- | --- |
| \`Ctrl+B\` | 加粗 |
\`\`\`rust
// # not a heading
fn main() {}
\`\`\`
### LaTeX 数学公式
使用 \`$\` 与 $E = mc^2$。
### Mermaid 图表示例
## 提示块语法
> [!TIP] 提示
## 链接语法
## 行内扩展语法
- 示例 \` :rocket: \` 与 :rocket:
`;

describe("Markdown Outline Extraction", () => {
  it("extracts headings from Markdown while ignoring frontmatter and fenced code", () => {
    const headings = extractOutline(SAMPLE_MARKDOWN);

    expect(headings.length).toBeGreaterThanOrEqual(7);
    expect(headings[0].level).toBe(1);
    expect(headings[0].text).toBe("Folia 笔记示例");
    expect(headings.some((h) => h.text === "表格支持")).toBe(true);
    expect(headings.some((h) => h.text === "LaTeX 数学公式")).toBe(true);
    expect(headings.some((h) => h.text === "Mermaid 图表示例")).toBe(true);
    expect(headings.some((h) => h.text === "提示块语法")).toBe(true);
    expect(headings.some((h) => h.text === "链接语法")).toBe(true);
  });

  it("slugifies Chinese and English headings consistently", () => {
    expect(slugifyHeading("表格支持")).toBe("表格支持");
    expect(slugifyHeading("LaTeX 数学公式")).toBe("latex-数学公式");
  });
});

describe("Relative Image Path Resolution", () => {
  it("resolves nested ../ relative Chinese image paths to folia-asset protocol", () => {
    const resolved = resolveImageSrc("../图片/esp32.png", "D:\\MyNotes\\私人文档\\项目A.md");
    expect(resolved).toContain("folia-asset");
    expect(resolved).toContain(encodeURIComponent("图片"));
    expect(resolved).toContain("esp32.png");
    expect(resolved).not.toContain("..");
  });

  it("keeps external https URLs unchanged", () => {
    const url = "https://example.com/images/sample.png";
    expect(resolveImageSrc(url, "D:\\MyNotes\\a.md")).toBe(url);
  });
});

describe("Folia Theme System", () => {
  it("includes 10 light and 10 dark presets with 5 swatches each", () => {
    expect(LIGHT_THEMES.length).toBe(10);
    expect(DARK_THEMES.length).toBe(10);
    for (const theme of [...LIGHT_THEMES, ...DARK_THEMES]) {
      expect(theme.swatches).toHaveLength(5);
    }
    const studio = findThemeById("studio-daylight", "light");
    expect(studio.name).toBe("Studio Daylight");
    expect(findThemeById("rose-pine", "dark").name).toBe("Rosé Pine");
    expect(findThemeById("oled-graphite", "dark").name).toBe("OLED Graphite");
  });
});

describe("Live Preview Decoration Safety & Updater", () => {
  it("never throws on overlapping replace/mark/line decorations at identical positions", () => {
    const decoSet = assembleSafeDecorationSet([
      { from: 0, to: 0, kind: "line", deco: Decoration.line({ class: "cm-md-h cm-md-h1" }) },
      { from: 0, to: 2, kind: "replace", deco: Decoration.replace({}) },
      // Deliberate collision: mark and replace on identical span (like `:rocket:` inside inline code)
      { from: 8, to: 16, kind: "mark", deco: Decoration.mark({ class: "cm-md-inline-code" }) },
      { from: 8, to: 16, kind: "replace", deco: Decoration.replace({}) },
      // Overlapping partial replace
      { from: 12, to: 20, kind: "replace", deco: Decoration.replace({}) },
    ]);
    expect(decoSet.size).toBeGreaterThan(0);
  });

  it("compares semver versions accurately", () => {
    expect(compareSemver("v0.2.0", "0.1.0")).toBeGreaterThan(0);
    expect(compareSemver("v0.1.0", "0.1.0")).toBe(0);
    expect(compareSemver("0.1.0", "v0.1.1")).toBeLessThan(0);
  });

  it("cycles vertical and horizontal split 1 -> 2 -> 3 -> 1 cleanly", () => {
    setActivePinia(createPinia());
    const tabs = useTabsStore();
    for (const dir of ["vertical", "horizontal"] as const) {
      expect(tabs.panes.length).toBe(1);
      tabs.toggleSplit(dir);
      expect(tabs.panes.length).toBe(2);
      expect(tabs.splitDirection).toBe(dir);
      tabs.toggleSplit(dir);
      expect(tabs.panes.length).toBe(3);
      expect(tabs.splitDirection).toBe(dir);
      tabs.toggleSplit(dir);
      expect(tabs.panes.length).toBe(1);
      expect(tabs.splitDirection).toBe("none");
    }
  });

  it("serializes and parses custom theme YAML including minimal snippets", () => {
    const yaml = serializeThemeToYaml(LIGHT_THEMES[0]);
    const parsed = parseThemeYaml(yaml);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.theme.name).toBe(LIGHT_THEMES[0].name);
      expect(parsed.theme.accent).toBe(LIGHT_THEMES[0].accent);
      expect(parsed.theme.mode).toBe("light");
    }

    const minimal = parseThemeYaml(`
name: Sage Ink Dark
mode: dark # dark theme
colors:
  bgBase: #11261d
  accent: "#63b88c"
`);
    expect(minimal.ok).toBe(true);
    if (minimal.ok) {
      expect(minimal.theme.name).toBe("Sage Ink Dark");
      expect(minimal.theme.mode).toBe("dark");
      expect(minimal.theme.bgBase).toBe("#11261d");
      expect(minimal.theme.accent).toBe("#63b88c");
      expect(minimal.theme.textPrimary).toBe(DARK_THEMES[0].textPrimary);
    }
  });

  it("auto-surrounds selected text on Markdown triggers and supports double-press (** / ~~ / == / [[)", () => {
    let state = EditorState.create({
      doc: "hello 世界",
      selection: EditorSelection.range(6, 8), // "世界"
    });

    // Press * once -> *世界* with "世界" still selected
    const tr1 = buildAutoSurroundTransaction(state, "*");
    expect(tr1).not.toBeNull();
    state = state.update(tr1!).state;
    expect(state.doc.toString()).toBe("hello *世界*");
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe("世界");

    // Press * again -> **世界**
    const tr2 = buildAutoSurroundTransaction(state, "*");
    expect(tr2).not.toBeNull();
    state = state.update(tr2!).state;
    expect(state.doc.toString()).toBe("hello **世界**");
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe("世界");

    // Press [ twice -> **[[世界]]**
    state = state.update(buildAutoSurroundTransaction(state, "[")!).state;
    state = state.update(buildAutoSurroundTransaction(state, "[")!).state;
    expect(state.doc.toString()).toBe("hello **[[世界]]**");

    // Normal text typing does not trigger surround
    expect(buildAutoSurroundTransaction(state, "a")).toBeNull();
  });

  it("parses standard *[ABBR]: and non-URL [ABBR]: abbreviations without misclassifying link references", () => {
    const std = parseAbbreviationDef("*[HTML]: Hyper Text Markup Language");
    expect(std?.term).toBe("HTML");
    expect(std?.expansion).toBe("Hyper Text Markup Language");
    expect(std?.isStandard).toBe(true);

    const shorthand = parseAbbreviationDef("[HTML]: Hyper Text Markup Language");
    expect(shorthand?.term).toBe("HTML");
    expect(shorthand?.expansion).toBe("Hyper Text Markup Language");
    expect(shorthand?.isStandard).toBe(false);

    // Must NOT treat link reference definitions or footnotes as abbreviations
    expect(parseAbbreviationDef("[google]: https://google.com")).toBeNull();
    expect(parseAbbreviationDef("[guide]: ./README.md")).toBeNull();
    expect(parseAbbreviationDef("[^note]: footnote text")).toBeNull();
  });

  it("resolves {#custom-id}, auto slugs, duplicate heading suffixes, and HTML anchors", () => {
    const doc = [
      "# 一级标题",
      "### 三级标题 {#id33}",
      "## 重复标题",
      "## 重复标题",
      '<a id="legacy-anchor"></a>',
    ].join("\n");

    const outline = extractOutline(doc);
    expect(outline[1].text).toBe("三级标题");
    expect(outline[1].customId).toBe("id33");

    expect(findAnchorLine(doc, "#id33")).toBe(2);
    expect(findAnchorLine(doc, "#三级标题")).toBe(2);
    expect(findAnchorLine(doc, "#重复标题")).toBe(3);
    expect(findAnchorLine(doc, "#重复标题-1")).toBe(4);
    expect(findAnchorLine(doc, "#legacy-anchor")).toBe(5);
  });

  it("hides outer and inner delimiters cleanly for nested inline Markdown without losing styles", () => {
    const inspectHidden = (line: string) => {
      const items: Parameters<typeof decorateInlinePatterns>[3] = [];
      decorateInlinePatterns(0, line, true, items);
      const set = assembleSafeDecorationSet(items);
      const replaces: Array<[number, number]> = [];
      const marks: Array<{ from: number; to: number; cls: string }> = [];
      const iter = set.iter();
      while (iter.value) {
        const spec = iter.value.spec as { class?: string; widget?: unknown };
        if (spec.class) {
          marks.push({ from: iter.from, to: iter.to, cls: spec.class });
        } else {
          replaces.push([iter.from, iter.to]);
        }
        iter.next();
      }
      // Reconstruct visible text after replace({}) hides delimiters
      let visible = "";
      for (let i = 0; i < line.length; i++) {
        if (!replaces.some(([f, t]) => i >= f && i < t)) {
          visible += line[i];
        }
      }
      return { visible, replaces, marks };
    };

    // Exact user-reported case: bold wrapping inline code
    const case1 = inspectHidden("**增量编译，不要 `make dirclean`**");
    expect(case1.visible).toBe("增量编译，不要 make dirclean");
    expect(case1.marks.some((m) => m.cls.includes("cm-md-bold"))).toBe(true);
    expect(case1.marks.some((m) => m.cls.includes("cm-md-inline-code"))).toBe(true);

    // Bold + italic nesting in all forms
    expect(inspectHidden("***粗斜体***").visible).toBe("粗斜体");
    expect(inspectHidden("**加粗 *斜体***").visible).toBe("加粗 斜体");
    expect(inspectHidden("***斜体* 加粗**").visible).toBe("斜体 加粗");
    expect(inspectHidden("**加粗 *斜体* 文字**").visible).toBe("加粗 斜体 文字");

    // Highlight / strike / underline wrapping bold & code
    const case2 = inspectHidden("==高亮 **粗体** 和 `code`==");
    expect(case2.visible).toBe("高亮 粗体 和 code");
    expect(case2.marks.some((m) => m.cls.includes("cm-md-highlight"))).toBe(true);
    expect(case2.marks.some((m) => m.cls.includes("cm-md-bold"))).toBe(true);
    expect(case2.marks.some((m) => m.cls.includes("cm-md-inline-code"))).toBe(true);

    // Links nested inside bold AND bold/code nested inside link label (with `_`/`*` in URL protected)
    expect(inspectHidden("**查看 [文档](https://a.com/x_y*z*) 详情**").visible).toBe("查看 文档 详情");
    expect(inspectHidden("[**粗体链接** 与 `cmd`](https://a.com)").visible).toBe("粗体链接 与 cmd");

    // HTML + Markdown bidirectional nesting
    expect(inspectHidden("**粗体 <u>下划线</u>**").visible).toBe("粗体 下划线");
    expect(inspectHidden("<u>下划线 **粗体**</u>").visible).toBe("下划线 粗体");

    // Negative guards: inline code stays opaque, snake_case & spaced multiplication untouched
    expect(inspectHidden("`**not bold**`").visible).toBe("**not bold**");
    expect(inspectHidden("make_clean_all").visible).toBe("make_clean_all");
    expect(inspectHidden("2 * 3 * 4").visible).toBe("2 * 3 * 4");
  });

  it("highlights fenced code blocks with real language-specific Lezer parsers", async () => {
    expect(resolveCodeLanguageDescription("bash")?.name).toBe("Shell");
    expect(resolveCodeLanguageDescription("py")?.name).toBe("Python");
    expect(resolveCodeLanguageDescription("makefile")?.name).toBe("Makefile");
    expect(resolveCodeLanguageDescription("plaintext")).toBeNull();

    // Plaintext must NOT receive spurious JS/Rust keyword highlighting
    const plain = highlightCodeBlock("select from default where true", "text");
    expect(plain.pending).toBeUndefined();
    expect(plain.lines[0]).not.toContain("tok-keyword");

    // Makefile highlights synchronously (bundled StreamLanguage)
    const mk = highlightCodeBlock("# build rule\nTARGET := app\nall:\n\tmake -j8 $(TARGET)", "makefile");
    expect(mk.lines[0]).toContain("tok-comment");
    expect(mk.lines[1]).toContain("tok-var");
    expect(mk.lines[3]).toContain("tok-var");

    // Async Lezer languages: JSON & Shell
    const jsonLang = await loadCodeLanguage("json");
    expect(jsonLang).not.toBeNull();
    const jsonLines = renderHighlightedLines('{"select": "from", "count": 42, "ok": true}', jsonLang!);
    expect(jsonLines[0]).toContain("tok-attr");
    expect(jsonLines[0]).toContain("tok-number");
    expect(jsonLines[0]).toContain("tok-bool");
    expect(jsonLines[0]).not.toContain("tok-keyword");

    const bashLang = await loadCodeLanguage("bash");
    expect(bashLang).not.toBeNull();
    const bashLines = renderHighlightedLines('# build script\nif [ -f "$FILE" ]; then\n  echo "ok"\nfi', bashLang!);
    expect(bashLines[0]).toContain("tok-comment");
    expect(bashLines[1]).toContain("tok-keyword");
    expect(bashLines[2]).toContain("tok-string");
  });

  it("supports per-workspace, per-folder, and manual sibling sorting with rename migration", () => {
    setActivePinia(createPinia());
    const wsStore = useWorkspaceStore();
    wsStore.sortOrder = "name-asc";
    wsStore.workspaces = [
      {
        id: "ws-a",
        name: "VaultA",
        rootPath: "D:\\VaultA",
        collapsed: false,
        tree: {
          name: "VaultA",
          path: "D:\\VaultA",
          workspaceId: "ws-a",
          kind: "folder",
          extension: "",
          sizeBytes: 0,
          mtimeMs: 0,
          children: [
            {
              name: "Sub",
              path: "D:\\VaultA\\Sub",
              workspaceId: "ws-a",
              kind: "folder",
              extension: "",
              sizeBytes: 0,
              mtimeMs: 100,
              children: [
                { name: "a.md", path: "D:\\VaultA\\Sub\\a.md", workspaceId: "ws-a", kind: "markdown", extension: "md", sizeBytes: 10, mtimeMs: 100 },
                { name: "b.md", path: "D:\\VaultA\\Sub\\b.md", workspaceId: "ws-a", kind: "markdown", extension: "md", sizeBytes: 10, mtimeMs: 300 },
                { name: "c.md", path: "D:\\VaultA\\Sub\\c.md", workspaceId: "ws-a", kind: "markdown", extension: "md", sizeBytes: 10, mtimeMs: 200 },
              ],
            },
            { name: "alpha.md", path: "D:\\VaultA\\alpha.md", workspaceId: "ws-a", kind: "markdown", extension: "md", sizeBytes: 10, mtimeMs: 100 },
            { name: "zeta.md", path: "D:\\VaultA\\zeta.md", workspaceId: "ws-a", kind: "markdown", extension: "md", sizeBytes: 10, mtimeMs: 500 },
          ],
        },
      },
    ];

    // 1) Set workspace-level sort to mtime-desc
    wsStore.setWorkspaceSortOrder("ws-a", "mtime-desc");
    let rootChildren = wsStore.displayWorkspaces[0].tree!.children!;
    expect(rootChildren.map((c) => c.name)).toEqual(["Sub", "zeta.md", "alpha.md"]);
    // Sub inherits workspace mtime-desc -> b(300), c(200), a(100)
    expect(rootChildren[0].children!.map((c) => c.name)).toEqual(["b.md", "c.md", "a.md"]);

    // 2) Override Sub folder sort to name-desc independently
    wsStore.setFolderSortOrder("D:\\VaultA\\Sub", "name-desc", "ws-a");
    rootChildren = wsStore.displayWorkspaces[0].tree!.children!;
    expect(rootChildren[0].children!.map((c) => c.name)).toEqual(["c.md", "b.md", "a.md"]);

    // 3) Drag/reorder a.md before c.md -> automatically switches Sub to manual sort
    expect(wsStore.reorderSiblingNode("D:\\VaultA\\Sub\\a.md", "D:\\VaultA\\Sub\\c.md", "before")).toBe(true);
    expect(wsStore.getFolderExplicitSort("D:\\VaultA\\Sub")).toBe("manual");
    rootChildren = wsStore.displayWorkspaces[0].tree!.children!;
    expect(rootChildren[0].children!.map((c) => c.name)).toEqual(["a.md", "c.md", "b.md"]);

    // 4) Rename folder Sub -> Docs preserves folderSortOrders & manualOrders
    wsStore.handlePathRenamed("D:\\VaultA\\Sub", "D:\\VaultA\\Docs");
    expect(wsStore.getFolderExplicitSort("D:\\VaultA\\Docs")).toBe("manual");
    expect(wsStore.getFolderExplicitSort("D:\\VaultA\\Sub")).toBeUndefined();
  });

  it("validates wikilinks and safely rewrites wikilinks and relative links outside code blocks", () => {
    expect(parseWikilinkTarget("设计文档#接口|别名")).toEqual({
      raw: "设计文档#接口|别名",
      filePart: "设计文档",
      anchor: "接口",
      alias: "别名",
    });

    const files = [
      { name: "设计文档.md", path: "D:\\Vault\\设计文档.md" },
      { name: "子目录笔记.md", path: "D:\\Vault\\docs\\子目录笔记.md" },
    ];
    expect(isWikilinkTargetValid("设计文档", "", files)).toBe(true);
    expect(isWikilinkTargetValid("设计文档#章节|查看", "", files)).toBe(true);
    expect(isWikilinkTargetValid("docs/子目录笔记", "", files)).toBe(true);
    expect(isWikilinkTargetValid("已删除笔记", "", files)).toBe(false);
    expect(isWikilinkTargetValid("#本地标题", "## 本地标题\n正文", files)).toBe(true);
    expect(isWikilinkTargetValid("#不存在标题", "## 本地标题\n正文", files)).toBe(false);

    const sample = [
      "参见 [[旧笔记]] 和 [[旧笔记#安装|安装指南]]。",
      "标准链接：[打开](./旧笔记.md#sec) 与 `[[旧笔记]]`。",
      "```markdown",
      "[[旧笔记]]",
      "[示例](./旧笔记.md)",
      "```",
    ].join("\n");

    const res = rewriteLinksInMarkdown(sample, {
      notePath: "D:\\Vault\\索引.md",
      oldPath: "D:\\Vault\\旧笔记.md",
      newPath: "D:\\Vault\\新笔记.md",
    });

    expect(res.count).toBe(3);
    expect(res.updated).toContain("参见 [[新笔记]] 和 [[新笔记#安装|安装指南]]。");
    expect(res.updated).toContain("标准链接：[打开](./新笔记.md#sec) 与 `[[旧笔记]]`。");
    expect(res.updated).toContain("```markdown\n[[旧笔记]]\n[示例](./旧笔记.md)\n```");
  });

  it("supports same-named workspaces on different paths and custom display aliases without changing rootPath", async () => {
    setActivePinia(createPinia());
    const wsStore = useWorkspaceStore();

    const ws1 = await wsStore.addWorkspace("D:\\Notes");
    const ws2 = await wsStore.addWorkspace("E:\\Notes");
    const ws3 = await wsStore.addWorkspace("D:\\Work\\Notes");

    expect(wsStore.workspaces).toHaveLength(3);
    expect(ws1!.id).not.toBe(ws2!.id);
    expect(ws2!.id).not.toBe(ws3!.id);

    // Adding the exact same path again deduplicates cleanly
    const dup = await wsStore.addWorkspace("d:/notes/");
    expect(wsStore.workspaces).toHaveLength(3);
    expect(dup!.id).toBe(ws1!.id);

    // Custom display alias updates only `name`, preserving `rootPath`
    wsStore.renameWorkspaceAlias(ws1!.id, "个人笔记");
    wsStore.renameWorkspaceAlias(ws2!.id, "E盘备份");
    expect(wsStore.workspaces[0].name).toBe("个人笔记");
    expect(wsStore.workspaces[0].rootPath).toBe("D:\\Notes");
    expect(wsStore.workspaces[1].name).toBe("E盘备份");
    expect(wsStore.workspaces[1].rootPath).toBe("E:\\Notes");

    // Empty alias restores default folder name
    wsStore.renameWorkspaceAlias(ws1!.id, "   ");
    expect(wsStore.workspaces[0].name).toBe("Notes");
  });

  it("switches UI translations cleanly across zh-CN, zh-TW, en-US, and ja-JP", () => {
    setLocalePreference("zh-CN");
    expect(t("app.windowTitle")).toBe("FoliaMD");
    expect(t("app.tagline")).toBe("轻量简洁无数据库的 Markdown 笔记工作台");
    expect(t("sidebar.matchedFiles", { count: 5 })).toBe("匹配文件（5）");

    setLocalePreference("zh-TW");
    expect(t("app.windowTitle")).toBe("FoliaMD");
    expect(t("settings.brand")).toBe("設定中心");

    setLocalePreference("en-US");
    expect(t("app.windowTitle")).toBe("FoliaMD");
    expect(t("settings.brand")).toBe("Settings");
    expect(t("sidebar.matchedFiles", { count: 3 })).toBe("Matching Files (3)");

    setLocalePreference("ja-JP");
    expect(t("app.windowTitle")).toBe("FoliaMD");
    expect(t("settings.brand")).toBe("設定");
    expect(t("outline.title")).toBe("アウトライン");

    setLocalePreference("zh-CN");
  });

  it("routes documents away from terminal panes and keeps terminal tab IDs stable across pane moves", () => {
    setActivePinia(createPinia());
    const tabsStore = useTabsStore();

    // Start with empty pane-1 on left, open terminal -> creates pane-2 on right and focuses it
    const termTab = tabsStore.openTerminalForWorkspace("ws-a", "VaultA", "D:\\VaultA");
    expect(tabsStore.panes).toHaveLength(2);
    expect(tabsStore.activePaneId).toBe(tabsStore.panes[1].id);

    // Opening a document while terminal pane is focused should route to left pane-1, NOT overwrite terminal pane
    const targetForDoc = tabsStore.resolveTargetPaneForDocument();
    expect(targetForDoc.id).toBe(tabsStore.panes[0].id);

    // Put a mock doc tab in right pane and move terminal to left pane -> docs should route to right pane
    const rightPane = tabsStore.panes[1];
    const leftPane = tabsStore.panes[0];
    const stableTermId = termTab.id;
    rightPane.tabs.push({
      id: `${rightPane.id}::D:\\VaultA\\note.md`,
      paneId: rightPane.id,
      path: "D:\\VaultA\\note.md",
      workspaceId: "ws-a",
      name: "note.md",
      kind: "markdown",
      content: "# note",
      savedContent: "# note",
      encoding: "UTF-8",
      hasBom: false,
      lineEnding: "LF",
      hash: "h1",
      mtimeMs: 1,
      sizeBytes: 6,
      isLarge: false,
      editMode: "live",
      pinned: false,
      dirty: false,
      saving: false,
      externalConflict: null,
      jumpToLine: null,
      jumpNonce: 0,
    });
    rightPane.activeTabId = rightPane.tabs[rightPane.tabs.length - 1].id;

    tabsStore.moveTabToPane(rightPane.id, stableTermId, leftPane.id);
    // Terminal ID stays identical so live PTY & xterm scrollback are preserved across panes
    expect(leftPane.tabs[0].id).toBe(stableTermId);
    // Active pane is now leftPane (terminal), so next document routes to rightPane (document pane)
    expect(tabsStore.activePaneId).toBe(leftPane.id);
    expect(tabsStore.resolveTargetPaneForDocument().id).toBe(rightPane.id);
  });

  it("parses GFM table alignments, escaped pipes, <details> blocks, and exports native OOXML .docx", async () => {
    expect(parseTableAlignments("| :--- | :---: | ---: |")).toEqual(["left", "center", "right"]);
    expect(splitTableRowCells("| 转义竖线 \\| 测试 | *斜体内容* | 99,999 |")).toEqual([
      "转义竖线 | 测试",
      "*斜体内容*",
      "99,999",
    ]);

    // Table cell manual <br> variants should render as <br>, while inline code `<br>` stays escaped
    expect(
      renderSimpleInlineHtml("第一行<br>第二行<BR>第三行<br/>第四行<br />保留 `<br>` 代码")
    ).toBe("第一行<br>第二行<br>第三行<br>第四行<br>保留 <code>&lt;br&gt;</code> 代码");

    const parsedDetails = parseDetailsBlock(
      `<details>\n<summary>点击展开/折叠详细内容</summary>\n\n### 标题\n- 项 1\n</details>`
    );
    expect(parsedDetails.defaultOpen).toBe(false);
    expect(parsedDetails.summary).toBe("点击展开/折叠详细内容");
    expect(parsedDetails.bodyMarkdown).toContain("### 标题");

    const sampleMd = [
      "# 测试文档 {#custom-sec}",
      "",
      "普通段落含 **加粗**、`代码`、[外链](https://example.com)、[跳锚点](#custom-sec)、[相对链接](./other.md) 与脚注[^1]。",
      "",
      "行内公式：$E = mc^2$ 与 $\\frac{a+b}{c}$。",
      "",
      "$$",
      "\\sum_{i=1}^{n} i^2 = \\frac{n(n+1)(2n+1)}{6}",
      "$$",
      "",
      "> [!TIP] 小贴士",
      "> 这是提示内容",
      "",
      "> [!WARNING] 警告",
      "> 这是警告内容",
      "",
      "> 这是一段引用文本。",
      "> 可以跨越多行显示。",
      ">> 这是嵌套引用的文本。",
      ">> > 嵌套三层",
      "",
      "| 左 | 中 | 右 |",
      "| :--- | :---: | ---: |",
      "| A | B | 100 |",
      "| ^ | < | 200 |",
      "",
      '<table><tbody><tr><td rowspan="2"><p>CO₂-CH₄-N₂</p></td><td><p>μ <sub>v</sub></p></td></tr><tr><td><p>0.84</p></td></tr></tbody></table>',
      "",
      "[^1]: 这是第一条脚注内容。",
      "",
      "紧接公式无空行：",
      "$$",
      "E = mc^2",
      "$$",
      "紧接后续文本。",
      "",
      "<details>",
      "<summary>点击展开/折叠详细内容</summary>",
      "",
      "### 折叠区域内的标题",
      "这里可以包含任何标准的 Markdown 内容，例如：",
      "- 列表项 1",
      "- 列表项 2",
      "",
      "```bash",
      'echo "折叠块内的代码块"',
      "```",
      "</details>",
    ].join("\n");

    const buf = await buildDocxArrayBuffer("测试文档", sampleMd, null);
    const bytes = new Uint8Array(buf);
    // Genuine OOXML .docx is a ZIP archive starting with PK\x03\x04 (never fake HTML-as-.doc)
    expect(bytes.length).toBeGreaterThan(1500);
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);

    // Extract ZIP entries using Node built-in zlib to verify actual OOXML XML contents
    const zlib = await import("zlib");
    const entries = new Map<string, string>();
    const dv = new DataView(buf);
    let offset = 0;
    while (offset + 30 <= bytes.length && dv.getUint32(offset, true) === 0x04034b50) {
      const method = dv.getUint16(offset + 8, true);
      const compSize = dv.getUint32(offset + 18, true);
      const nameLen = dv.getUint16(offset + 26, true);
      const extraLen = dv.getUint16(offset + 28, true);
      const name = new TextDecoder("utf-8").decode(bytes.subarray(offset + 30, offset + 30 + nameLen));
      const dataStart = offset + 30 + nameLen + extraLen;
      const compData = bytes.subarray(dataStart, dataStart + compSize);
      if (name.endsWith(".xml") || name.endsWith(".rels")) {
        const raw = method === 8 ? zlib.inflateRawSync(compData) : compData;
        entries.set(name, new TextDecoder("utf-8").decode(raw));
      }
      offset = dataStart + compSize;
    }

    const docXml = entries.get("word/document.xml") ?? "";
    const fnXml = entries.get("word/footnotes.xml") ?? "";
    const relsXml = entries.get("word/_rels/document.xml.rels") ?? "";

    // 1) Alert icons & distinct colors
    expect(docXml).toContain("💡");
    expect(docXml).toContain("16A34A");
    expect(docXml).toContain("F0FDF4");
    expect(docXml).toContain("⚠");
    expect(docXml).toContain("D97706");
    expect(docXml).toContain("FFFBEB");

    // 2) Native editable OMML math equations
    expect(docXml).toContain("<m:oMath>");
    expect(docXml).toContain("<m:f>");
    expect(docXml).toContain("<m:sSup>");

    // 3) Native Word footnotes with automatic sequential numbering
    expect(docXml).toContain("<w:footnoteReference");
    expect(fnXml).toContain("这是第一条脚注内容");

    // 4) Nested blockquotes rendered seamlessly (nested <w:tbl> inside blockquote cell)
    expect(docXml).toContain("嵌套三层");
    expect(docXml).toContain("DBEAFE");

    // 5) In-page anchor bookmark + InternalHyperlink + relative file link
    expect(docXml).toContain("<w:bookmarkStart");
    expect(docXml).toMatch(/<w:hyperlink[^>]*w:anchor="folia_bm_\d+"/);
    expect(docXml).not.toContain("{#custom-sec}");
    expect(relsXml).toContain('Target="./other.md"');
    expect(relsXml).toContain('Target="https://example.com"');

    // 6) No leaked math placeholders anywhere (including tight $$ with no blank lines)
    expect(docXml).not.toContain("FOLIAEQBLOCK");
    expect(docXml).not.toContain("FOLIAEQINLINE");

    // 7) <details> rendered as clean expanded card (raw <details>/<summary> tags stripped)
    expect(docXml).toContain("点击展开/折叠详细内容");
    expect(docXml).toContain("折叠区域内的标题");
    expect(docXml).toContain("折叠块内的代码块");
    expect(docXml).not.toContain("&lt;details");
    expect(docXml).not.toContain("&lt;summary");

    // 8) Verify built-in Chinese User Guide exports cleanly with zero leaked placeholders
    const guideBuf = await buildDocxArrayBuffer("使用手册", getUserGuideMarkdown("zh-CN").content, null);
    const guideBytes = new Uint8Array(guideBuf);
    const guideDv = new DataView(guideBuf);
    let gOff = 0;
    let guideDocXml = "";
    while (gOff + 30 <= guideBytes.length && guideDv.getUint32(gOff, true) === 0x04034b50) {
      const method = guideDv.getUint16(gOff + 8, true);
      const compSize = guideDv.getUint32(gOff + 18, true);
      const nameLen = guideDv.getUint16(gOff + 26, true);
      const extraLen = guideDv.getUint16(gOff + 28, true);
      const name = new TextDecoder("utf-8").decode(guideBytes.subarray(gOff + 30, gOff + 30 + nameLen));
      const dataStart = gOff + 30 + nameLen + extraLen;
      const compData = guideBytes.subarray(dataStart, dataStart + compSize);
      if (name === "word/document.xml") {
        const raw = method === 8 ? zlib.inflateRawSync(compData) : compData;
        guideDocXml = new TextDecoder("utf-8").decode(raw);
      }
      gOff = dataStart + compSize;
    }
    expect(guideDocXml).toContain("<m:oMath>");
    expect(guideDocXml).not.toContain("FOLIAEQBLOCK");
    expect(guideDocXml).not.toContain("FOLIAEQINLINE");
    expect(guideDocXml).toContain("▾ Q1：");
    expect(guideDocXml).toContain("▾ Q2：");
    expect(guideDocXml).toContain("▾ 点击展开查看折叠块示例");
  });

  it("opens built-in virtual Markdown User Guide as a read-only tab without dirtying or duplicating", async () => {
    setActivePinia(createPinia());
    const tabsStore = useTabsStore();
    const first = tabsStore.openVirtualMarkdown("folia://docs/user-guide.md", "Folia 使用说明.md", "# 标题");
    expect(first.isVirtual).toBe(true);
    expect(first.readOnly).toBe(true);
    expect(first.dirty).toBe(false);

    // Virtual read-only tab ignores edits and disk saves
    tabsStore.updateTabContent(first.id, "# 被修改");
    expect(first.content).toBe("# 标题");
    expect(first.dirty).toBe(false);
    expect(await tabsStore.saveTab(first.id, true, true)).toBe(false);

    // Re-opening refreshes content/title in-place instead of opening duplicate tabs
    const second = tabsStore.openVirtualMarkdown("folia://docs/user-guide.md", "Folia User Guide.md", "# Updated");
    expect(second.id).toBe(first.id);
    expect(second.name).toBe("Folia User Guide.md");
    expect(second.content).toBe("# Updated");
    expect(tabsStore.allOpenTabs.length).toBe(1);
  });

  it("extracts and replaces external http(s) image URLs while skipping code blocks and inline code", () => {
    const md = [
      "# 标题",
      "![图1](https://example.com/a.png \"说明\")",
      "![括号](https://en.wikipedia.org/wiki/Foo_(bar).jpg)",
      'HTML图：<img alt="x" src="https://cdn.example.com/b.webp" width="300" />',
      "重复链接：![图1副本](https://example.com/a.png)",
      "本地图：![本地](./images/local.png)",
      "行内代码跳过：`![code](https://example.com/ignore1.png)`",
      "```markdown",
      "![代码块跳过](https://example.com/ignore2.png)",
      '<img src="https://example.com/ignore3.png" />',
      "```",
    ].join("\n");

    const refs = extractRemoteImageRefs(md);
    expect(refs).toHaveLength(4);
    expect(listUniqueRemoteImageUrls(md)).toEqual([
      "https://example.com/a.png",
      "https://en.wikipedia.org/wiki/Foo_(bar).jpg",
      "https://cdn.example.com/b.webp",
    ]);

    const map = new Map<string, string>([
      ["https://example.com/a.png", "images/a-12345678.png"],
      ["https://en.wikipedia.org/wiki/Foo_(bar).jpg", "images/my photo.jpg"],
      ["https://cdn.example.com/b.webp", "images/b-87654321.webp"],
    ]);
    const { content, replacedCount } = replaceRemoteImageUrls(md, map);
    expect(replacedCount).toBe(4);
    expect(content).toContain('![图1](images/a-12345678.png "说明")');
    expect(content).toContain("![括号](<images/my photo.jpg>)");
    expect(content).toContain('src="images/b-87654321.webp"');
    expect(content).toContain("![图1副本](images/a-12345678.png)");
    // Code spans & fenced blocks remain completely untouched
    expect(content).toContain("`![code](https://example.com/ignore1.png)`");
    expect(content).toContain("![代码块跳过](https://example.com/ignore2.png)");
    expect(content).toContain('<img src="https://example.com/ignore3.png" />');
  });

  it("resolves per-workspace remote image download mode with global fallback", () => {
    setActivePinia(createPinia());
    const wsStore = useWorkspaceStore();
    wsStore.workspaces = [
      { id: "ws-a", name: "A库", rootPath: "D:\\VaultA", collapsed: false, remoteImageMode: "auto", tree: null },
      { id: "ws-b", name: "B库", rootPath: "D:\\VaultB", collapsed: false, remoteImageMode: "manual", tree: null },
      { id: "ws-c", name: "C库", rootPath: "D:\\VaultC", collapsed: false, tree: null },
    ];

    expect(wsStore.getEffectiveRemoteImageMode("ws-a", "manual")).toBe("auto");
    expect(wsStore.getEffectiveRemoteImageMode("ws-b", "auto")).toBe("manual");
    expect(wsStore.getEffectiveRemoteImageMode("ws-c", "manual")).toBe("manual");
    expect(wsStore.getEffectiveRemoteImageMode("ws-c", "auto")).toBe("auto");

    wsStore.setWorkspaceRemoteImageMode("ws-a", null);
    expect(wsStore.getEffectiveRemoteImageMode("ws-a", "manual")).toBe("manual");
  });

  it("computes Markdown heading fold ranges (skipping fenced code) and Sticky Scroll ancestor chains", () => {
    const md = [
      "# 文档总标题",
      "导语段落",
      "",
      "## 第一章",
      "章节正文",
      "```bash",
      "# 这是代码块里的注释，不应中断折叠",
      "echo ok",
      "```",
      "### 1.1 子节",
      "子节内容 A",
      "子节内容 B",
      "",
      "## 第二章",
      "第二章内容",
    ].join("\n");

    const doc = Text.of(md.split("\n"));
    // H1 folds all the way to line 15 (EOF)
    const h1Range = computeMarkdownHeadingFoldRange(doc, 1);
    expect(h1Range).toEqual({ from: doc.line(1).to, to: doc.line(15).to });

    // H2 "## 第一章" (line 4) ignores `#` inside bash fence and stops cleanly before "## 第二章" (line 14), trimming blank line 13 -> line 12
    const ch1Range = computeMarkdownHeadingFoldRange(doc, 4);
    expect(ch1Range).toEqual({ from: doc.line(4).to, to: doc.line(12).to });

    // Line 7 (`# 这是代码块里的注释`) is inside a fence -> NOT foldable as heading
    expect(computeMarkdownHeadingFoldRange(doc, 7)).toBeNull();

    // Sticky Scroll ancestor chain updates dynamically as viewport scrolls down
    const headings = extractOutline(md);
    expect(computeStickyHeadingChain(headings, 1).map((h) => h.text)).toEqual([]);
    expect(computeStickyHeadingChain(headings, 3).map((h) => h.text)).toEqual(["文档总标题"]);
    expect(computeStickyHeadingChain(headings, 6).map((h) => h.text)).toEqual(["文档总标题", "第一章"]);
    expect(computeStickyHeadingChain(headings, 11).map((h) => h.text)).toEqual([
      "文档总标题",
      "第一章",
      "1.1 子节",
    ]);
    expect(computeStickyHeadingChain(headings, 15).map((h) => h.text)).toEqual([
      "文档总标题",
      "第二章",
    ]);
  });

  it("auto-renumbers ordered lists when deleting a middle or first item, while preserving nested lists and code blocks", () => {
    // 1) Deleting middle item `2. 第二项\n` renumbers 3->2, 4->3
    let state = EditorState.create({
      doc: "1. 第一项\n2. 第二项\n3. 第三项\n4. 第四项",
      extensions: [orderedListAutoRenumberExtension],
    });
    const line2 = state.doc.line(2);
    state = state.update({
      changes: { from: line2.from, to: line2.to + 1, insert: "" },
      userEvent: "delete.selection",
    }).state;
    expect(state.doc.toString()).toBe("1. 第一项\n2. 第三项\n3. 第四项");

    // 2) Deleting first item `1. 第一项\n` renumbers 2->1, 3->2
    const line1 = state.doc.line(1);
    state = state.update({
      changes: { from: line1.from, to: line1.to + 1, insert: "" },
      userEvent: "delete.backward",
    }).state;
    expect(state.doc.toString()).toBe("1. 第三项\n2. 第四项");

    // 3) Deleting a nested sub-item only renumbers that sub-list, leaving outer numbers intact
    let nested = EditorState.create({
      doc: "1. 外层一\n   1. 子一\n   2. 子二\n   3. 子三\n2. 外层二",
      extensions: [orderedListAutoRenumberExtension],
    });
    const sub2 = nested.doc.line(3);
    nested = nested.update({
      changes: { from: sub2.from, to: sub2.to + 1, insert: "" },
      userEvent: "delete.selection",
    }).state;
    expect(nested.doc.toString()).toBe("1. 外层一\n   1. 子一\n   2. 子三\n2. 外层二");

    // 4) Deleting normal text inside an item does NOT touch list numbers
    let textDel = EditorState.create({
      doc: "1. Alpha\n2. Beta\n3. Gamma",
      extensions: [orderedListAutoRenumberExtension],
    });
    const betaLine = textDel.doc.line(2);
    textDel = textDel.update({
      changes: { from: betaLine.to - 1, to: betaLine.to, insert: "" },
      userEvent: "delete.backward",
    }).state;
    expect(textDel.doc.toString()).toBe("1. Alpha\n2. Bet\n3. Gamma");
  });

  it("normalizes Mermaid SVG dimensions, namespaces, and background for PNG/SVG export", () => {
    expect(parseSvgViewBoxDimensions("-8 -8 416.4 220.2")).toEqual({ width: 416.4, height: 220.2 });
    expect(parseSvgViewBoxDimensions("0 0 0 100")).toBeNull();
    expect(parseSvgViewBoxDimensions(null)).toBeNull();

    const raw = `<svg id="m1" width="100%" viewBox="-8 -8 416.4 220.2"><g><text>流程图</text></g></svg>`;
    const prepared = prepareMermaidSvgString(raw, 800, 450, "#1e1f26");
    expect(prepared.width).toBe(417);
    expect(prepared.height).toBe(221);
    expect(prepared.svgString).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(prepared.svgString).toContain('xmlns:xlink="http://www.w3.org/1999/xlink"');
    expect(prepared.svgString).toContain('width="417" height="221"');
    expect(prepared.svgString).toContain('<rect x="-8" y="-8" width="100%" height="100%" fill="#1e1f26"/>');

    // Fallback dimensions when viewBox is absent
    const noVb = prepareMermaidSvgString(`<svg><circle r="10"/></svg>`, 320, 180, "#ffffff");
    expect(noVb.width).toBe(320);
    expect(noVb.height).toBe(180);
    expect(noVb.svgString).toContain('viewBox="0 0 320 180"');
    expect(noVb.svgString).toContain('fill="#ffffff"');
  });

  it("restores saved layout active tab reactively without showing the last tab's content", async () => {
    setActivePinia(createPinia());
    const tabsStore = useTabsStore();

    const files: Record<string, string> = {
      "D:\\Vault\\a.md": "# Doc A",
      "D:\\Vault\\b.md": "# Doc B",
      "D:\\Vault\\c.md": "# Doc C",
    };
    const readSpy = vi.spyOn(ipc, "readFile").mockImplementation(async (p: string) => ({
      path: p,
      content: files[p] ?? "",
      encoding: "UTF-8",
      hasBom: false,
      lineEnding: "LF",
      hash: `h-${p}`,
      mtimeMs: 1,
      sizeBytes: (files[p] ?? "").length,
      isLarge: false,
    }));

    try {
      // Mirror EditorPaneView.vue's computed activeTab watching pane.activeTabId
      const pane0ActiveTab = computed(() => {
        const pane = tabsStore.panes[0];
        if (!pane || !pane.activeTabId) return null;
        return pane.tabs.find((t) => t.id === pane.activeTabId) ?? null;
      });

      // Case 1: [a, b] with `a` active
      await tabsStore.restoreLayout({
        splitDirection: "none",
        activePaneIndex: 0,
        panes: [
          {
            activePath: "D:\\Vault\\a.md",
            tabs: [{ path: "D:\\Vault\\a.md" }, { path: "D:\\Vault\\b.md" }],
          },
        ],
      });
      expect(tabsStore.panes[0].tabs.map((t) => t.name)).toEqual(["a.md", "b.md"]);
      expect(pane0ActiveTab.value?.path).toBe("D:\\Vault\\a.md");
      expect(pane0ActiveTab.value?.content).toBe("# Doc A");

      // Case 2: [a, b, c] with `b` active
      await tabsStore.restoreLayout({
        splitDirection: "none",
        activePaneIndex: 0,
        panes: [
          {
            activePath: "D:\\Vault\\b.md",
            tabs: [
              { path: "D:\\Vault\\a.md" },
              { path: "D:\\Vault\\b.md" },
              { path: "D:\\Vault\\c.md" },
            ],
          },
        ],
      });
      expect(tabsStore.panes[0].tabs.map((t) => t.name)).toEqual(["a.md", "b.md", "c.md"]);
      expect(pane0ActiveTab.value?.path).toBe("D:\\Vault\\b.md");
      expect(pane0ActiveTab.value?.content).toBe("# Doc B");
    } finally {
      readSpy.mockRestore();
    }
  });

  it("collects folder-only jump items and jumps cleanly with optional collapseOthers", () => {
    setActivePinia(createPinia());
    const wsStore = useWorkspaceStore();
    wsStore.workspaces = [
      {
        id: "ws-1",
        name: "MyVault",
        rootPath: "D:\\MyVault",
        collapsed: false,
        tree: {
          name: "MyVault",
          path: "D:\\MyVault",
          workspaceId: "ws-1",
          kind: "folder",
          extension: "",
          sizeBytes: 0,
          mtimeMs: 0,
          children: [
            {
              name: "HugeArchive",
              path: "D:\\MyVault\\HugeArchive",
              workspaceId: "ws-1",
              kind: "folder",
              extension: "",
              sizeBytes: 0,
              mtimeMs: 0,
              children: [
                { name: "f1.md", path: "D:\\MyVault\\HugeArchive\\f1.md", workspaceId: "ws-1", kind: "markdown", extension: "md", sizeBytes: 10, mtimeMs: 1 },
                { name: "f2.md", path: "D:\\MyVault\\HugeArchive\\f2.md", workspaceId: "ws-1", kind: "markdown", extension: "md", sizeBytes: 10, mtimeMs: 1 },
              ],
            },
            {
              name: "Projects",
              path: "D:\\MyVault\\Projects",
              workspaceId: "ws-1",
              kind: "folder",
              extension: "",
              sizeBytes: 0,
              mtimeMs: 0,
              children: [
                {
                  name: "Folia",
                  path: "D:\\MyVault\\Projects\\Folia",
                  workspaceId: "ws-1",
                  kind: "folder",
                  extension: "",
                  sizeBytes: 0,
                  mtimeMs: 0,
                  children: [
                    { name: "plan.md", path: "D:\\MyVault\\Projects\\Folia\\plan.md", workspaceId: "ws-1", kind: "markdown", extension: "md", sizeBytes: 10, mtimeMs: 1 },
                  ],
                },
              ],
            },
            { name: "readme.md", path: "D:\\MyVault\\readme.md", workspaceId: "ws-1", kind: "markdown", extension: "md", sizeBytes: 10, mtimeMs: 1 },
          ],
        },
      },
    ];

    const folders = collectFolderJumpItems(wsStore.displayWorkspaces);
    // Only workspace + 3 folders, skipping all files
    expect(folders.map((f) => f.name)).toEqual(["MyVault", "HugeArchive", "Projects", "Folia"]);
    expect(folders[0].fileCount).toBe(1);
    expect(folders[1].fileCount).toBe(2);
    expect(folders[3].relPath).toBe("Projects/Folia");
    expect(folders[3].depth).toBe(2);

    // Open HugeArchive first, then jump to Projects/Folia with collapseOthers=true
    wsStore.toggleFolder("D:\\MyVault\\HugeArchive");
    expect(wsStore.isFolderExpanded("D:\\MyVault\\HugeArchive")).toBe(true);

    wsStore.jumpToFolder("ws-1", "D:\\MyVault\\Projects\\Folia", { collapseOthers: true });
    expect(wsStore.isFolderExpanded("D:\\MyVault\\HugeArchive")).toBe(false);
    expect(wsStore.isFolderExpanded("D:\\MyVault\\Projects")).toBe(true);
    expect(wsStore.isFolderExpanded("D:\\MyVault\\Projects\\Folia")).toBe(true);
    expect(wsStore.selectedPath).toBe("D:\\MyVault\\Projects\\Folia");
  });

  it("blocks leaked WebView2 browser shortcuts while keeping editor shortcuts and conflict-free defaults", () => {
    // 1) All non-empty default global shortcuts must be unique and not collide with Markdown format shortcuts
    const formatKeys = new Set(markdownFormatKeymap.map((k) => (k.key ?? "").toLowerCase().replace(/-/g, "+")));
    const seen = new Set<string>();
    for (const s of DEFAULT_SHORTCUTS) {
      if (!s.combo) continue;
      const norm = s.combo.toLowerCase();
      expect(seen.has(norm), `Duplicate default shortcut: ${s.combo}`).toBe(false);
      expect(formatKeys.has(norm), `Global shortcut collides with Markdown format key: ${s.combo}`).toBe(false);
      seen.add(norm);
    }
    expect(DEFAULT_SHORTCUTS.some((s) => s.id === "find" && s.combo === "Mod+F")).toBe(true);
    expect(DEFAULT_SHORTCUTS.some((s) => s.id === "replace" && s.combo === "Mod+H")).toBe(true);

    // 2) WebView2 leak shield blocks native Edge popups & accidental reloads
    const ev = (key: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => ({
      key,
      ctrlKey: Boolean(mods.ctrl),
      metaKey: false,
      shiftKey: Boolean(mods.shift),
      altKey: Boolean(mods.alt),
    });
    expect(shouldBlockNativeBrowserShortcut(ev("g", { ctrl: true }), true)).toBe(true);
    expect(shouldBlockNativeBrowserShortcut(ev("G", { ctrl: true, shift: true }), true)).toBe(true);
    expect(shouldBlockNativeBrowserShortcut(ev("F3"), true)).toBe(true);
    expect(shouldBlockNativeBrowserShortcut(ev("F7"), true)).toBe(true);
    expect(shouldBlockNativeBrowserShortcut(ev("F5"), true)).toBe(true);
    expect(shouldBlockNativeBrowserShortcut(ev("r", { ctrl: true }), true)).toBe(true);
    expect(shouldBlockNativeBrowserShortcut(ev("u", { ctrl: true }), true)).toBe(true);
    expect(shouldBlockNativeBrowserShortcut(ev("j", { ctrl: true }), true)).toBe(true);
    expect(shouldBlockNativeBrowserShortcut(ev("o", { ctrl: true }), true)).toBe(true);
    expect(shouldBlockNativeBrowserShortcut(ev("ArrowLeft", { alt: true }), true)).toBe(true);

    // 3) Never blocks standard editing or Markdown formatting shortcuts
    expect(shouldBlockNativeBrowserShortcut(ev("c", { ctrl: true }), true)).toBe(false);
    expect(shouldBlockNativeBrowserShortcut(ev("v", { ctrl: true }), true)).toBe(false);
    expect(shouldBlockNativeBrowserShortcut(ev("x", { ctrl: true }), true)).toBe(false);
    expect(shouldBlockNativeBrowserShortcut(ev("a", { ctrl: true }), true)).toBe(false);
    expect(shouldBlockNativeBrowserShortcut(ev("z", { ctrl: true }), true)).toBe(false);
    expect(shouldBlockNativeBrowserShortcut(ev("b", { ctrl: true }), true)).toBe(false);
    expect(shouldBlockNativeBrowserShortcut(ev("i", { ctrl: true }), true)).toBe(false);
    expect(shouldBlockNativeBrowserShortcut(ev("d", { ctrl: true }), true)).toBe(false);
    expect(shouldBlockNativeBrowserShortcut(ev("k", { ctrl: true }), true)).toBe(false);
  });

  it("opens standalone external files without polluting workspaces and syncs standalone asset roots", async () => {
    setActivePinia(createPinia());
    const wsStore = useWorkspaceStore();
    const tabsStore = useTabsStore();
    wsStore.workspaces = [
      {
        id: "ws-main",
        name: "Notes",
        rootPath: "D:\\Notes",
        collapsed: false,
        tree: null,
      },
    ];
    wsStore.selectedPath = "D:\\Notes\\inside.md";

    const readSpy = vi.spyOn(ipc, "readFile").mockImplementation(async (p: string) => ({
      path: p,
      content: `# ${p}`,
      encoding: "UTF-8",
      hasBom: false,
      lineEnding: "LF",
      hash: "h1",
      mtimeMs: 1,
      sizeBytes: 10,
      isLarge: false,
    }));
    const regSpy = vi.spyOn(ipc, "registerStandaloneFiles").mockResolvedValue([]);

    try {
      // Concurrent openFile calls (e.g. duplicate OS drop events) must produce strictly ONE tab
      const [extTab, dupTab] = await Promise.all([
        tabsStore.openFile("C:\\Users\\demo\\Desktop\\scratch.md"),
        tabsStore.openFile("C:\\Users\\demo\\Desktop\\scratch.md"),
      ]);
      expect(extTab).not.toBeNull();
      expect(dupTab?.id).toBe(extTab!.id);
      expect(tabsStore.panes[0].tabs).toHaveLength(1);
      expect(extTab!.isExternal).toBe(true);
      expect(extTab!.workspaceId).toBe("");
      // Must NOT hijack sidebar selection or add a workspace
      expect(wsStore.workspaces).toHaveLength(1);
      expect(wsStore.selectedPath).toBe("D:\\Notes\\inside.md");
      expect(regSpy).toHaveBeenLastCalledWith(["C:\\Users\\demo\\Desktop\\scratch.md"]);

      // Closing the external tab revokes its directory from standalone_roots
      await tabsStore.closeTab(extTab!.paneId, extTab!.id, true);
      expect(regSpy).toHaveBeenLastCalledWith([]);
    } finally {
      readSpy.mockRestore();
      regSpy.mockRestore();
    }
  });

  it("renders images, nested links inside bold, and <br> cleanly inside live-preview table cells", () => {
    const imgCell = renderSimpleInlineHtml(
      "![](941bee026a59ce7e2d5af05df5d0ac76.jpg)",
      "D:\\Tweets\\archive.md"
    );
    expect(imgCell).toContain("<img ");
    expect(imgCell).toContain("941bee026a59ce7e2d5af05df5d0ac76.jpg");

    const tweetCell = renderSimpleInlineHtml(
      "**harrygg([@harrygg](http://twitter.com/harrygg))**<br>小棉袄最近迷上了角色扮演<br>[03/13 00:40:34](http://twitter.com/harrygg/status/443788652737335296)  from twicca",
      "D:\\Tweets\\archive.md"
    );
    expect(tweetCell).toContain('<strong>harrygg(<a class="folia-table-link" href="http://twitter.com/harrygg"');
    expect(tweetCell).toContain(">@harrygg</a>)</strong><br>");
    expect(tweetCell).toContain('href="http://twitter.com/harrygg/status/443788652737335296"');
    expect(tweetCell).toContain(">03/13 00:40:34</a>");
  });

  it("resolves common source & config filenames to CodeMirror languages", () => {
    expect(resolveCodeLanguageByFilename("main.c")?.name).toBeTruthy();
    expect(resolveCodeLanguageByFilename("script.py")?.name).toMatch(/python/i);
    expect(resolveCodeLanguageByFilename("config.yaml")?.name).toMatch(/yaml/i);
    expect(resolveCodeLanguageByFilename("app.js")?.name).toMatch(/javascript/i);
    expect(resolveCodeLanguageByFilename("Makefile")?.name).toMatch(/makefile/i);
    expect(getLanguageDisplayNameForFilename("notes.txt")).toBe("TXT");
    expect(getLanguageDisplayNameForFilename("README")).toBe("TEXT");
  });

  it("maps remote image URLs to accurate 1-based line numbers for failed download lookup", () => {
    const md = [
      "# Demo",
      "Intro line",
      "![a](https://example.com/a.png)",
      "middle",
      '<img src="https://example.com/b.jpg" />',
      "repeat ![a2](https://example.com/a.png)",
    ].join("\n");
    const map = mapRemoteImageUrlsToLines(md);
    expect(map.get("https://example.com/a.png")).toEqual([3, 6]);
    expect(map.get("https://example.com/b.jpg")).toEqual([5]);
  });

  it("formats concise missing-image hints with filename and folder instead of raw folia-asset URLs", () => {
    const sub = formatMissingImageLabel(
      "images/我的笔记/pic01.png",
      "http://folia-asset.localhost/D%3A%2FNotes%2Fimages%2Fpic01.png"
    );
    expect(sub.text).toBe("缺失图片「pic01.png」（位置：images/我的笔记/）");

    const sameDir = formatMissingImageLabel("cover.jpg", "http://folia-asset.localhost/cover.jpg");
    expect(sameDir.text).toBe("缺失图片「cover.jpg」（位置：当前文档同级目录）");

    const remote = formatMissingImageLabel("https://cdn.example.com/img/hero.webp", "https://cdn.example.com/img/hero.webp");
    expect(remote.text).toBe("无法加载网络图片「hero.webp」（cdn.example.com）");
  });

  it("renders note template placeholders and resolves inherited/overridden folder templates", () => {
    const rendered = renderNoteTemplate(
      "# {{title}}\nDate: {{date}} {{time}}\nFull: {{ datetime }}\nDir: {{folder}}",
      { title: "周报", folder: "工作", now: new Date(2026, 11, 3, 9, 5) }
    );
    expect(rendered).toBe("# 周报\nDate: 2026-12-03 09:05\nFull: 2026-12-03 09:05\nDir: 工作");

    const bindings = {
      "D:\\Notes\\Work": "meeting.md",
      "D:\\Notes\\Work\\Scratch": NO_TEMPLATE_SENTINEL,
    };
    expect(resolveFolderTemplate("D:\\Notes\\Work\\2026\\Q4", bindings)).toBe("meeting.md");
    expect(resolveFolderTemplate("D:\\Notes\\Work\\Scratch", bindings)).toBeNull();
    expect(resolveFolderTemplate("D:\\Notes\\Work\\Scratch\\Sub", bindings)).toBeNull();
    expect(resolveFolderTemplate("D:\\Notes\\Personal", bindings)).toBeNull();
  });

  it("sanitizes XSS payloads while preserving legitimate Markdown/HTML features", () => {
    const maliciousMd = [
      "<script>window.__pwned = 1</script>",
      `<img src="x" onerror="alert(1)">`,
      `<a href="javascript:alert(2)">bad link</a>`,
      `<svg onload="alert(3)"></svg>`,
      `<iframe src="https://evil.example"></iframe>`,
      `==高亮== ++下划线++ <a id="ok-anchor"></a>`,
      `<details open><summary>Fold</summary>\n\n内部文本\n\n</details>`,
    ].join("\n\n");

    const rendered = getPreviewMarkdownIt().render(maliciousMd);
    const clean = sanitizeMarkdownHtml(rendered);

    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/onerror\s*=/i);
    expect(clean).not.toMatch(/onload\s*=/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/<iframe/i);
    expect(clean).not.toMatch(/<svg/i);
    expect(clean).toContain("<details");
    expect(clean).toContain("<summary>");
    expect(clean).toContain("<mark>高亮</mark>");
    expect(clean).toContain("<ins>下划线</ins>");
    expect(clean).toContain('id="ok-anchor"');
  });

  it("supports GFM table cell merge (< / ^), escaping (\\< / \\^), and right-click edit actions", () => {
    const md = [
      "| 分类 | 指标 A | < |",
      "| --- | :---: | ---: |",
      "| 前端 | Vue | CM6 |",
      "| ^ | < | 编辑器 |",
      "| 后端 | \\< | \\^ |",
    ].join("\n");

    const parsed = parseMarkdownTable(md)!;
    const headerSpans = computeTableCellSpans([parsed.headers])[0];
    expect(headerSpans[1].colspan).toBe(2);
    expect(headerSpans[2].hidden).toBe(true);

    const bodySpans = computeTableCellSpans(parsed.rows);
    // Row 0 col 0 has `^` below it -> rowspan 2; Row 1 col 1 is `<` after `^` so stays standalone unless rect matches
    expect(bodySpans[0][0].rowspan).toBe(2);
    expect(bodySpans[1][0].hidden).toBe(true);
    expect(bodySpans[2][1].displayText).toBe("<");
    expect(bodySpans[2][2].displayText).toBe("^");

    // 2x2 rectangular merge via markdown-it rendering
    const rectMd = [
      "| H1 | H2 | H3 |",
      "| --- | --- | --- |",
      "| A | < | C |",
      "| ^ | ^ | D |",
    ].join("\n");
    const html = sanitizeMarkdownHtml(getPreviewMarkdownIt().render(rectMd));
    expect(html).toContain('colspan="2"');
    expect(html).toContain('rowspan="2"');
    expect(html).toContain(">A</td>");
    expect(html).toContain(">C</td>");
    expect(html).toContain(">D</td>");

    // Right-click edit actions: merge right -> merge down -> unmerge -> insert/delete row & col
    const base = [
      "| A | B | C |",
      "| --- | --- | --- |",
      "| 1 | 2 | 3 |",
      "| 4 | 5 | 6 |",
    ].join("\n");

    const mergedRight = applyTableEditAction(base, "body", 0, 0, "mergeRight")!;
    expect(mergedRight).toContain("| 1 2 | < | 3 |");

    const merged2x2 = applyTableEditAction(mergedRight, "body", 0, 0, "mergeDown")!;
    expect(merged2x2).toContain("| 1 2 4 5 | < | 3 |");
    expect(merged2x2).toContain("| ^ | ^ | 6 |");

    const unmerged = applyTableEditAction(merged2x2, "body", 0, 0, "unmerge")!;
    expect(unmerged).toContain("| 1 2 4 5 |  | 3 |");
    expect(unmerged).toContain("|  |  | 6 |");

    const insertedRow = applyTableEditAction(base, "body", 0, 0, "insertRowBelow")!;
    expect(insertedRow.split("\n")).toHaveLength(5);

    const insertedCol = applyTableEditAction(base, "header", 0, 1, "insertColRight")!;
    expect(parseMarkdownTable(insertedCol)!.headers).toHaveLength(4);

    const deletedRow = applyTableEditAction(base, "body", 0, 0, "deleteRow")!;
    expect(parseMarkdownTable(deletedRow)!.rows).toHaveLength(1);

    const deletedCol = applyTableEditAction(base, "body", 0, 1, "deleteCol")!;
    expect(parseMarkdownTable(deletedCol)!.headers).toEqual(["A", "C"]);
  });

  it("splits large Markdown into chunks without breaking fenced code blocks, math, or tables", () => {
    const small = "# Small\n\nHello world";
    expect(splitMarkdownIntoChunks(small)).toHaveLength(1);

    const codeBlock = "```ts\n" + "const x = 1;\n".repeat(400) + "\nconst y = 2;\n```";
    const section = (n: number) => `## Section ${n}\n\n${"段落内容示例文本。".repeat(2000)}\n\n`;
    const largeDoc =
      section(1) +
      section(2) +
      codeBlock +
      "\n\n" +
      section(3) +
      section(4) +
      section(5) +
      section(6);
    expect(largeDoc.length).toBeGreaterThan(80 * 1024);

    const chunks = splitMarkdownIntoChunks(largeDoc, 16 * 1024);
    expect(chunks.length).toBeGreaterThan(2);
    // Rejoining chunks must preserve the exact document lines
    expect(chunks.map((c) => c.text).join("\n")).toBe(largeDoc);
    // Every chunk must have balanced ``` fence markers (no split inside code block)
    for (const chunk of chunks) {
      const fenceLines = chunk.text.split("\n").filter((l) => /^```/.test(l.trim())).length;
      expect(fenceLines % 2).toBe(0);
    }
  });

  it("selects the matching release asset for Windows portable, Windows installer, macOS, and Linux", () => {
    const assets = [
      { name: "FoliaMD_0.2.6_x64-setup.exe", downloadUrl: "https://example.com/setup.exe", size: 8_000_000 },
      { name: "FoliaMD_0.2.6_x64-portable.zip", downloadUrl: "https://example.com/portable.zip", size: 7_500_000 },
      { name: "FoliaMD_0.2.6_aarch64.dmg", downloadUrl: "https://example.com/arm.dmg", size: 9_000_000 },
      { name: "FoliaMD_0.2.6_x64.dmg", downloadUrl: "https://example.com/x64.dmg", size: 9_200_000 },
      { name: "FoliaMD_0.2.6_amd64.AppImage", downloadUrl: "https://example.com/app.AppImage", size: 10_000_000 },
    ];
    expect(selectBestReleaseAsset(assets, { os: "windows", arch: "x86_64", isPortable: true })?.name).toBe(
      "FoliaMD_0.2.6_x64-portable.zip"
    );
    expect(selectBestReleaseAsset(assets, { os: "windows", arch: "x86_64", isPortable: false })?.name).toBe(
      "FoliaMD_0.2.6_x64-setup.exe"
    );
    expect(selectBestReleaseAsset(assets, { os: "macos", arch: "aarch64", isPortable: false })?.name).toBe(
      "FoliaMD_0.2.6_aarch64.dmg"
    );
    expect(selectBestReleaseAsset(assets, { os: "macos", arch: "x86_64", isPortable: false })?.name).toBe(
      "FoliaMD_0.2.6_x64.dmg"
    );
    expect(selectBestReleaseAsset(assets, { os: "linux", arch: "x86_64", isPortable: false })?.name).toBe(
      "FoliaMD_0.2.6_amd64.AppImage"
    );
  });
});
