import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { FileNode } from "@/core/ipc/client";

export interface LinkCompletionContextProvider {
  getCurrentNotePath: () => string | null;
  getWorkspaceFiles: () => FileNode[];
  getLinkFormat: () => "markdown" | "wikilink";
}

const SLASH_SNIPPETS: Completion[] = [
  { label: "/h1", displayLabel: "/h1 一级标题", detail: "# 标题", apply: "# " },
  { label: "/h2", displayLabel: "/h2 二级标题", detail: "## 标题", apply: "## " },
  { label: "/h3", displayLabel: "/h3 三级标题", detail: "### 标题", apply: "### " },
  { label: "/todo", displayLabel: "/todo 待办事项", detail: "- [ ] 任务", apply: "- [ ] " },
  { label: "/list", displayLabel: "/list 无序列表", detail: "- 列表项", apply: "- " },
  { label: "/quote", displayLabel: "/quote 引用块", detail: "> 引用", apply: "> " },
  { label: "/code", displayLabel: "/code 代码块", detail: "```lang", apply: "```ts\n\n```" },
  {
    label: "/table",
    displayLabel: "/table 表格",
    detail: "2x2 表格",
    apply: "| 列 1 | 列 2 |\n| --- | --- |\n| 内容 | 内容 |\n",
  },
  {
    label: "/tip",
    displayLabel: "/tip 提示块 [!TIP]",
    detail: "GitHub Alert",
    apply: "> [!TIP] 提示\n> 在这里输入提示内容\n",
  },
  {
    label: "/warning",
    displayLabel: "/warning 警告块 [!WARNING]",
    detail: "GitHub Alert",
    apply: "> [!WARNING] 注意\n> 在这里输入警告内容\n",
  },
  {
    label: "/note",
    displayLabel: "/note 说明块 [!NOTE]",
    detail: "GitHub Alert",
    apply: "> [!NOTE] 说明\n> 在这里输入说明内容\n",
  },
  {
    label: "/math",
    displayLabel: "/math LaTeX 公式块",
    detail: "$$ ... $$",
    apply: "$$\nE = mc^2\n$$\n",
  },
  {
    label: "/math-align",
    displayLabel: "/math-align 多行对齐公式",
    detail: "aligned",
    apply: "$$\n\\begin{aligned}\ny &= ax + b \\\\\n  &= 2x + 1\n\\end{aligned}\n$$\n",
  },
  {
    label: "/math-matrix",
    displayLabel: "/math-matrix 矩阵",
    detail: "pmatrix",
    apply: "$$\n\\begin{pmatrix}\na & b \\\\\nc & d\n\\end{pmatrix}\n$$\n",
  },
  {
    label: "/math-cases",
    displayLabel: "/math-cases 分段函数",
    detail: "cases",
    apply: "$$\nf(x) = \\begin{cases}\nx^2, & x \\ge 0 \\\\\n-x, & x < 0\n\\end{cases}\n$$\n",
  },
  {
    label: "/math-frac",
    displayLabel: "/math-frac 积分与分式",
    detail: "int / frac",
    apply: "$$\n\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}\n$$\n",
  },
  {
    label: "/mermaid",
    displayLabel: "/mermaid Mermaid 流程图",
    detail: "flowchart TD",
    apply: "```mermaid\nflowchart TD\n  A[开始] --> B{判断}\n  B -->|是| C[处理]\n  B -->|否| D[结束]\n```\n",
  },
  {
    label: "/mermaid-seq",
    displayLabel: "/mermaid-seq Mermaid 时序图",
    detail: "sequenceDiagram",
    apply: "```mermaid\nsequenceDiagram\n  participant A as 客户端\n  participant B as 服务端\n  A->>B: 请求数据\n  B-->>A: 返回结果\n```\n",
  },
  {
    label: "/mermaid-gantt",
    displayLabel: "/mermaid-gantt Mermaid 甘特图",
    detail: "gantt",
    apply: "```mermaid\ngantt\n  title 项目计划\n  dateFormat YYYY-MM-DD\n  section 阶段一\n  需求设计 :a1, 2026-01-01, 5d\n  开发实现 :after a1, 10d\n```\n",
  },
  {
    label: "/mermaid-class",
    displayLabel: "/mermaid-class Mermaid 类图",
    detail: "classDiagram",
    apply: "```mermaid\nclassDiagram\n  class Note {\n    +string title\n    +string content\n    +save()\n  }\n  class Workspace {\n    +Note[] notes\n  }\n  Workspace \"1\" --> \"*\" Note\n```\n",
  },
  {
    label: "/mermaid-er",
    displayLabel: "/mermaid-er Mermaid ER 图",
    detail: "erDiagram",
    apply: "```mermaid\nerDiagram\n  USER ||--o{ NOTE : writes\n  NOTE {\n    int id PK\n    string title\n    string body\n  }\n```\n",
  },
  {
    label: "/mermaid-state",
    displayLabel: "/mermaid-state Mermaid 状态图",
    detail: "stateDiagram-v2",
    apply: "```mermaid\nstateDiagram-v2\n  [*] --> 草稿\n  草稿 --> 审核中 : 提交\n  审核中 --> 已发布 : 通过\n  已发布 --> [*]\n```\n",
  },
  {
    label: "/mermaid-mindmap",
    displayLabel: "/mermaid-mindmap Mermaid 思维导图",
    detail: "mindmap",
    apply: "```mermaid\nmindmap\n  root((核心主题))\n    分支一\n      要点 A\n      要点 B\n    分支二\n      要点 C\n```\n",
  },
  {
    label: "/mermaid-pie",
    displayLabel: "/mermaid-pie Mermaid 饼图",
    detail: "pie",
    apply: "```mermaid\npie showData\n  title 占比分布\n  \"分类 A\" : 45\n  \"分类 B\" : 35\n  \"分类 C\" : 20\n```\n",
  },
  { label: "/hr", displayLabel: "/hr 分割线", detail: "---", apply: "\n---\n" },
  {
    label: "/frontmatter",
    displayLabel: "/frontmatter YAML 元数据",
    detail: "---",
    apply: "---\ntitle: \ndescription: \n---\n",
  },
];

function latexItem(label: string, detail: string, template?: string, cursorOffset?: number): Completion {
  if (!template) {
    return { label, detail, type: "keyword", apply: label };
  }
  return {
    label,
    detail,
    type: "keyword",
    apply(view: EditorView, _completion: Completion, from: number, to: number) {
      const insert = template;
      const anchor = from + (cursorOffset ?? insert.length);
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor },
        userEvent: "input.complete",
      });
    },
  };
}

const LATEX_COMPLETIONS: Completion[] = [
  // Structures & operators
  latexItem("\\frac", "分式 a/b", "\\frac{}{}", 6),
  latexItem("\\dfrac", "显示模式分式", "\\dfrac{}{}", 7),
  latexItem("\\sqrt", "平方根 √", "\\sqrt{}", 6),
  latexItem("\\sum", "求和 ∑", "\\sum_{i=1}^{n}", 6),
  latexItem("\\prod", "连乘 ∏", "\\prod_{i=1}^{n}", 7),
  latexItem("\\int", "积分 ∫", "\\int_{a}^{b}", 6),
  latexItem("\\iint", "二重积分 ∬", "\\iint_{D}", 7),
  latexItem("\\oint", "环路积分 ∮", "\\oint_{C}", 7),
  latexItem("\\lim", "极限 lim", "\\lim_{x \\to 0}", 6),
  latexItem("\\left", "自适应左括号", "\\left(  \\right)", 7),
  latexItem("\\right", "自适应右括号"),
  latexItem("\\overline", "上划线", "\\overline{}", 10),
  latexItem("\\underline", "下划线", "\\underline{}", 11),
  latexItem("\\overset", "上方标注", "\\overset{}{}", 9),
  latexItem("\\underset", "下方标注", "\\underset{}{}", 10),
  latexItem("\\hat", "尖帽", "\\hat{}", 5),
  latexItem("\\bar", "横线", "\\bar{}", 5),
  latexItem("\\vec", "向量箭头", "\\vec{}", 5),
  latexItem("\\dot", "一阶导点", "\\dot{}", 5),
  latexItem("\\ddot", "二阶导点", "\\ddot{}", 6),
  latexItem("\\tilde", "波浪号", "\\tilde{}", 7),
  latexItem("\\text", "正体文本", "\\text{}", 6),
  latexItem("\\mathbf", "粗体", "\\mathbf{}", 8),
  latexItem("\\mathrm", "正体", "\\mathrm{}", 8),
  latexItem("\\mathbb", "黑板粗体 (ℝ)", "\\mathbb{}", 8),
  latexItem("\\mathcal", "花体", "\\mathcal{}", 9),
  latexItem("\\binom", "二项式系数", "\\binom{n}{k}", 7),
  // Environments
  latexItem("\\begin{aligned}", "多行对齐", "\\begin{aligned}\n &= \n\\end{aligned}", 16),
  latexItem("\\begin{cases}", "分段函数", "\\begin{cases}\n, & \\\\\n, & \n\\end{cases}", 14),
  latexItem("\\begin{pmatrix}", "圆括号矩阵", "\\begin{pmatrix}\na & b \\\\\nc & d\n\\end{pmatrix}", 16),
  latexItem("\\begin{bmatrix}", "方括号矩阵", "\\begin{bmatrix}\na & b \\\\\nc & d\n\\end{bmatrix}", 16),
  latexItem("\\begin{vmatrix}", "行列式", "\\begin{vmatrix}\na & b \\\\\nc & d\n\\end{vmatrix}", 16),
  // Greek letters
  latexItem("\\alpha", "α"),
  latexItem("\\beta", "β"),
  latexItem("\\gamma", "γ"),
  latexItem("\\delta", "δ"),
  latexItem("\\epsilon", "ϵ"),
  latexItem("\\varepsilon", "ε"),
  latexItem("\\theta", "θ"),
  latexItem("\\lambda", "λ"),
  latexItem("\\mu", "μ"),
  latexItem("\\pi", "π"),
  latexItem("\\rho", "ρ"),
  latexItem("\\sigma", "σ"),
  latexItem("\\tau", "τ"),
  latexItem("\\phi", "ϕ"),
  latexItem("\\varphi", "φ"),
  latexItem("\\omega", "ω"),
  latexItem("\\Gamma", "Γ"),
  latexItem("\\Delta", "Δ"),
  latexItem("\\Theta", "Θ"),
  latexItem("\\Lambda", "Λ"),
  latexItem("\\Sigma", "Σ"),
  latexItem("\\Phi", "Φ"),
  latexItem("\\Omega", "Ω"),
  // Relations & symbols
  latexItem("\\le", "≤"),
  latexItem("\\ge", "≥"),
  latexItem("\\ne", "≠"),
  latexItem("\\approx", "≈"),
  latexItem("\\equiv", "≡"),
  latexItem("\\sim", "∼"),
  latexItem("\\propto", "∝"),
  latexItem("\\cdot", "·"),
  latexItem("\\times", "×"),
  latexItem("\\div", "÷"),
  latexItem("\\pm", "±"),
  latexItem("\\mp", "∓"),
  latexItem("\\infty", "∞"),
  latexItem("\\partial", "∂"),
  latexItem("\\nabla", "∇"),
  latexItem("\\in", "∈"),
  latexItem("\\notin", "∉"),
  latexItem("\\subset", "⊂"),
  latexItem("\\subseteq", "⊆"),
  latexItem("\\cup", "∪"),
  latexItem("\\cap", "∩"),
  latexItem("\\forall", "∀"),
  latexItem("\\exists", "∃"),
  latexItem("\\to", "→"),
  latexItem("\\rightarrow", "→"),
  latexItem("\\leftarrow", "←"),
  latexItem("\\Rightarrow", "⇒"),
  latexItem("\\Leftrightarrow", "⇔"),
  latexItem("\\ldots", "…"),
  latexItem("\\cdots", "⋯"),
  latexItem("\\vdots", "⋮"),
  latexItem("\\quad", "空格 (1em)"),
  latexItem("\\qquad", "双倍空格 (2em)"),
];

const MERMAID_COMPLETIONS: Completion[] = [
  { label: "flowchart", detail: "流程图", type: "keyword", apply: "flowchart TD" },
  { label: "graph", detail: "旧版流程图", type: "keyword", apply: "graph LR" },
  { label: "sequenceDiagram", detail: "时序图", type: "keyword" },
  { label: "classDiagram", detail: "类图", type: "keyword" },
  { label: "stateDiagram-v2", detail: "状态图", type: "keyword" },
  { label: "erDiagram", detail: "ER 图", type: "keyword" },
  { label: "gantt", detail: "甘特图", type: "keyword" },
  { label: "pie", detail: "饼图", type: "keyword" },
  { label: "mindmap", detail: "思维导图", type: "keyword" },
  { label: "subgraph", detail: "子图块", type: "keyword", apply: "subgraph 标题\n  \nend" },
  { label: "direction", detail: "方向 TD/LR", type: "keyword", apply: "direction LR" },
  { label: "participant", detail: "参与者", type: "keyword" },
  { label: "actor", detail: "角色", type: "keyword" },
  { label: "activate", detail: "激活生命线", type: "keyword" },
  { label: "deactivate", detail: "结束激活", type: "keyword" },
  { label: "loop", detail: "循环块", type: "keyword", apply: "loop 条件\n  \nend" },
  { label: "alt", detail: "分支块", type: "keyword", apply: "alt 情况一\n  \nelse 情况二\n  \nend" },
  { label: "opt", detail: "可选块", type: "keyword", apply: "opt 条件\n  \nend" },
  { label: "note", detail: "注释", type: "keyword", apply: "Note right of A: 说明" },
  { label: "classDef", detail: "样式类", type: "keyword" },
  { label: "style", detail: "节点样式", type: "keyword" },
  { label: "end", detail: "结束块", type: "keyword" },
];

export function analyzeBlockContextAt(
  state: EditorState,
  pos: number
): { fencedLang: string | null; inMathBlock: boolean } {
  const doc = state.doc;
  const targetLine = doc.lineAt(pos).number;
  let inCodeFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let fencedLang = "";
  let inMathBlock = false;

  for (let ln = 1; ln < targetLine; ln++) {
    const trimmed = doc.line(ln).text.trim();
    const fence = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fence && !inMathBlock) {
      if (!inCodeFence) {
        inCodeFence = true;
        fenceChar = fence[1][0];
        fenceLen = fence[1].length;
        fencedLang = fence[2].trim().toLowerCase();
      } else if (
        fence[1][0] === fenceChar &&
        fence[1].length >= fenceLen &&
        fence[2].trim() === ""
      ) {
        inCodeFence = false;
        fenceChar = "";
        fenceLen = 0;
        fencedLang = "";
      }
      continue;
    }
    if (!inCodeFence && trimmed === "$$") {
      inMathBlock = !inMathBlock;
    }
  }

  return {
    fencedLang: inCodeFence ? fencedLang : null,
    inMathBlock,
  };
}

export function isInsideMathContext(state: EditorState, pos: number): boolean {
  const ctx = analyzeBlockContextAt(state, pos);
  if (ctx.fencedLang !== null) return false;
  if (ctx.inMathBlock) return true;

  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  // Count unescaped $ outside backtick inline code spans
  let inCode = false;
  let singleDollars = 0;
  let doubleDollars = 0;
  for (let i = 0; i < before.length; i++) {
    const ch = before[i];
    if (ch === "\\" && i + 1 < before.length) {
      i++;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    if (ch === "$") {
      if (before[i + 1] === "$") {
        doubleDollars++;
        i++;
      } else {
        singleDollars++;
      }
    }
  }
  return doubleDollars % 2 === 1 || singleDollars % 2 === 1;
}

function computeRelativePosixJs(fromFile: string, toFile: string): string {
  const normFrom = fromFile.replace(/\\/g, "/");
  const normTo = toFile.replace(/\\/g, "/");
  const fromParts = normFrom.split("/");
  fromParts.pop();
  const toParts = normTo.split("/");

  if (
    fromParts[0] &&
    toParts[0] &&
    /^[A-Za-z]:$/.test(fromParts[0]) &&
    fromParts[0].toLowerCase() !== toParts[0].toLowerCase()
  ) {
    return normTo;
  }

  let common = 0;
  while (
    common < fromParts.length &&
    common < toParts.length &&
    fromParts[common].toLowerCase() === toParts[common].toLowerCase()
  ) {
    common++;
  }

  const up = Array(Math.max(0, fromParts.length - common)).fill("..");
  const down = toParts.slice(common);
  const rel = [...up, ...down].join("/");
  return rel.includes(" ") ? `<${rel}>` : rel;
}

export function createMarkdownCompletionSource(provider: LinkCompletionContextProvider) {
  return (context: CompletionContext): CompletionResult | null => {
    // 1) LaTeX \command completion inside $...$ or $$...$$
    const latexMatch = context.matchBefore(/\\[a-zA-Z{]*$/);
    if (latexMatch && isInsideMathContext(context.state, context.pos)) {
      const precededByBackslash =
        latexMatch.from > 0 &&
        context.state.sliceDoc(latexMatch.from - 1, latexMatch.from) === "\\";
      if (!precededByBackslash || latexMatch.text.length > 1) {
        return {
          from: latexMatch.from,
          options: LATEX_COMPLETIONS,
          validFor: /^\\[a-zA-Z{]*$/,
        };
      }
    }

    // 2) Mermaid keyword completion inside ```mermaid blocks
    const blockCtx = analyzeBlockContextAt(context.state, context.pos);
    if (blockCtx.fencedLang === "mermaid") {
      const kwMatch = context.matchBefore(/[a-zA-Z][a-zA-Z0-9_-]*$/);
      if (kwMatch && kwMatch.text.length >= 2) {
        return {
          from: kwMatch.from,
          options: MERMAID_COMPLETIONS,
          validFor: /^[a-zA-Z][a-zA-Z0-9_-]*$/,
        };
      }
      return null;
    }

    // Avoid triggering / or [[ snippets inside other fenced code blocks
    if (blockCtx.fencedLang !== null) return null;

    // 3) Slash snippets (/math, /mermaid, /mermaid-seq, ...)
    const slashMatch = context.matchBefore(/(?:^|\s)\/[a-zA-Z0-9-]*$/);
    if (slashMatch) {
      const slashIdx = slashMatch.text.lastIndexOf("/");
      const from = slashMatch.from + slashIdx;
      return {
        from,
        options: SLASH_SNIPPETS,
        validFor: /^\/[a-zA-Z0-9-]*$/,
      };
    }

    // 4) Wikilink / note link completion
    const wikiMatch = context.matchBefore(/\[\[[^\]]*$/);

    if (wikiMatch) {
      const from = wikiMatch.from;
      const query = wikiMatch.text.slice(2).trim().toLowerCase();

      const currentNote = provider.getCurrentNotePath();
      const linkFormat = provider.getLinkFormat();
      const files = provider
        .getWorkspaceFiles()
        .filter((f) => f.kind === "markdown" || f.kind === "image" || f.kind === "pdf");

      const options: Completion[] = files
        .filter(
          (f) =>
            !query ||
            f.name.toLowerCase().includes(query) ||
            f.path.toLowerCase().includes(query)
        )
        .slice(0, 40)
        .map((f) => {
          const stem = f.name.replace(/\.[^.]+$/, "");
          const rel = currentNote ? computeRelativePosixJs(currentNote, f.path) : f.name;
          const isImage = f.kind === "image";

          let insertText: string;
          if (isImage) {
            insertText = `![${stem}](${rel})`;
          } else if (linkFormat === "wikilink") {
            insertText = `[[${f.name}]]`;
          } else {
            insertText = `[${stem}](${rel})`;
          }

          return {
            label: f.name,
            detail: rel,
            type: f.kind === "markdown" ? "text" : "variable",
            apply: insertText,
          };
        });

      return {
        from,
        options,
        filter: false,
      };
    }

    return null;
  };
}
