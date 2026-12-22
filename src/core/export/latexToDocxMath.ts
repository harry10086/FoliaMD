type DocxModule = typeof import("docx");
type MathComponent = any;

interface SimpleXmlNode {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: SimpleXmlNode[];
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, "&");
}

function parseXmlAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? "");
  }
  return attrs;
}

/**
 * Lightweight XML parser for KaTeX MathML output so OMML conversion works identically
 * in both WebView/browser and Node.js unit-test environments.
 */
function parseMathMl(xml: string): SimpleXmlNode | null {
  const startIdx = xml.indexOf("<math");
  const endIdx = xml.lastIndexOf("</math>");
  if (startIdx === -1 || endIdx === -1) return null;
  const slice = xml.slice(startIdx, endIdx + "</math>".length);

  const root: SimpleXmlNode = { tag: "root", attrs: {}, text: "", children: [] };
  const stack: SimpleXmlNode[] = [root];
  const tokenRe = /<(\/?)([a-zA-Z_][\w:.-]*)([^>]*?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(slice)) !== null) {
    const [, closing, tag, attrStr, selfClose, textChunk] = m;
    if (textChunk !== undefined) {
      const top = stack[stack.length - 1];
      if (top) top.text += decodeXmlEntities(textChunk);
      continue;
    }
    const lowerTag = tag.toLowerCase();
    if (closing) {
      if (stack.length > 1) stack.pop();
    } else {
      const node: SimpleXmlNode = {
        tag: lowerTag,
        attrs: parseXmlAttrs(attrStr || ""),
        text: "",
        children: [],
      };
      stack[stack.length - 1].children.push(node);
      if (!selfClose) stack.push(node);
    }
  }
  return root.children[0] ?? null;
}

function getTextRecursive(node: SimpleXmlNode): string {
  if (node.children.length === 0) return node.text;
  return node.children.map(getTextRecursive).join("");
}

function createOmmlMatrix(docx: DocxModule, tableNode: SimpleXmlNode): MathComponent {
  const rowNodes = tableNode.children.filter((c) => c.tag === "mtr" || c.tag === "mlabeledtr");
  const matrixXml = new docx.ImportedXmlComponent("m:m");
  for (const row of rowNodes) {
    const mr = new docx.ImportedXmlComponent("m:mr");
    const cellNodes = row.children.filter((c) => c.tag === "mtd");
    for (const cell of cellNodes) {
      const me = new docx.ImportedXmlComponent("m:e");
      const kids = convertChildrenToMath(docx, cell.children);
      for (const k of kids) me.push(k);
      mr.push(me);
    }
    matrixXml.push(mr);
  }
  return matrixXml;
}

function wrapBracket(
  docx: DocxModule,
  openChar: string,
  closeChar: string,
  inner: MathComponent[]
): MathComponent {
  const safeInner = inner.length > 0 ? inner : [new docx.MathRun("")];
  if (openChar === "(" && closeChar === ")") {
    return new docx.MathRoundBrackets({ children: safeInner });
  }
  if (openChar === "[" && closeChar === "]") {
    return new docx.MathSquareBrackets({ children: safeInner });
  }
  if (openChar === "{" && closeChar === "}") {
    return new docx.MathCurlyBrackets({ children: safeInner });
  }
  if ((openChar === "⟨" || openChar === "<") && (closeChar === "⟩" || closeChar === ">")) {
    return new docx.MathAngledBrackets({ children: safeInner });
  }
  // Generic delimiter (e.g. |x| or mismatched brackets)
  const d = new docx.ImportedXmlComponent("m:d");
  const dPr = new docx.ImportedXmlComponent("m:dPr");
  dPr.push(new docx.ImportedXmlComponent("m:begChr", { "m:val": openChar }));
  dPr.push(new docx.ImportedXmlComponent("m:endChr", { "m:val": closeChar }));
  d.push(dPr);
  const e = new docx.ImportedXmlComponent("m:e");
  for (const item of safeInner) e.push(item);
  d.push(e);
  return d;
}

function createOmmlNary(
  docx: DocxModule,
  chr: string,
  sub: MathComponent[] | undefined,
  sup: MathComponent[] | undefined,
  body: MathComponent[]
): MathComponent {
  if (chr === "∑" || chr === "Σ") {
    return new docx.MathSum({
      children: body.length > 0 ? body : [new docx.MathRun("")],
      subScript: sub,
      superScript: sup,
    });
  }
  if (chr === "∫" || chr === "∬" || chr === "∭" || chr === "∮") {
    if (chr === "∫") {
      return new docx.MathIntegral({
        children: body.length > 0 ? body : [new docx.MathRun("")],
        subScript: sub,
        superScript: sup,
      });
    }
  }
  const nary = new docx.ImportedXmlComponent("m:nary");
  const naryPr = new docx.ImportedXmlComponent("m:naryPr");
  naryPr.push(new docx.ImportedXmlComponent("m:chr", { "m:val": chr }));
  naryPr.push(new docx.ImportedXmlComponent("m:limLoc", { "m:val": "undOvr" }));
  if (!sub || sub.length === 0) {
    naryPr.push(new docx.ImportedXmlComponent("m:subHide", { "m:val": "1" }));
  }
  if (!sup || sup.length === 0) {
    naryPr.push(new docx.ImportedXmlComponent("m:supHide", { "m:val": "1" }));
  }
  nary.push(naryPr);

  const subEl = new docx.ImportedXmlComponent("m:sub");
  if (sub) for (const k of sub) subEl.push(k);
  nary.push(subEl);

  const supEl = new docx.ImportedXmlComponent("m:sup");
  if (sup) for (const k of sup) supEl.push(k);
  nary.push(supEl);

  const eEl = new docx.ImportedXmlComponent("m:e");
  for (const k of body) eEl.push(k);
  nary.push(eEl);
  return nary;
}

const MATCHING_CLOSE: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
  "|": "|",
  "‖": "‖",
  "⟨": "⟩",
  "⌊": "⌋",
  "⌈": "⌉",
};

const NARY_OPS = new Set(["∑", "∏", "∐", "∫", "∬", "∭", "∮", "⋃", "⋂"]);

function isFenceOpen(node: SimpleXmlNode): string | null {
  if (node.tag !== "mo" || node.attrs.fence !== "true") return null;
  const ch = node.text.trim();
  return MATCHING_CLOSE[ch] ? ch : null;
}

function convertChildrenToMath(docx: DocxModule, nodes: SimpleXmlNode[]): MathComponent[] {
  const out: MathComponent[] = [];
  let i = 0;

  while (i < nodes.length) {
    const cur = nodes[i];

    // Group `<mo fence="true">(</mo> ... <mo fence="true">)</mo>` into native OMML delimiters
    const openFence = isFenceOpen(cur);
    if (openFence) {
      const expectedClose = MATCHING_CLOSE[openFence];
      let depth = 1;
      let j = i + 1;
      while (j < nodes.length && depth > 0) {
        const ch = nodes[j].tag === "mo" && nodes[j].attrs.fence === "true" ? nodes[j].text.trim() : "";
        if (ch === openFence && openFence !== expectedClose) depth++;
        else if (ch === expectedClose) depth--;
        if (depth === 0) break;
        j++;
      }
      if (depth === 0 && j < nodes.length) {
        const inner = convertChildrenToMath(docx, nodes.slice(i + 1, j));
        out.push(wrapBracket(docx, openFence, expectedClose, inner));
        i = j + 1;
        continue;
      }
    }

    // Bind n-ary operator (`∑`, `∫`, `∏`, ...) with its immediately following operand expression
    if (
      (cur.tag === "msubsup" || cur.tag === "munderover" || cur.tag === "msub" || cur.tag === "munder" || cur.tag === "msup" || cur.tag === "mover") &&
      cur.children[0] &&
      cur.children[0].tag === "mo" &&
      NARY_OPS.has(cur.children[0].text.trim())
    ) {
      const opChr = cur.children[0].text.trim();
      const hasSub = cur.tag === "msubsup" || cur.tag === "munderover" || cur.tag === "msub" || cur.tag === "munder";
      const hasSup = cur.tag === "msubsup" || cur.tag === "munderover" || cur.tag === "msup" || cur.tag === "mover";
      const sub = hasSub && cur.children[1] ? convertNodeToMath(docx, cur.children[1]) : undefined;
      const supIdx = hasSub ? 2 : 1;
      const sup = hasSup && cur.children[supIdx] ? convertNodeToMath(docx, cur.children[supIdx]) : undefined;
      // Attach the rest of the sibling group as the n-ary body so Word highlights the scope cleanly
      const bodyNodes = nodes.slice(i + 1);
      const body = bodyNodes.length > 0 ? convertChildrenToMath(docx, bodyNodes) : [new docx.MathRun("")];
      out.push(createOmmlNary(docx, opChr, sub, sup, body));
      break;
    }

    out.push(...convertNodeToMath(docx, cur));
    i++;
  }

  return out;
}

function convertNodeToMath(docx: DocxModule, node: SimpleXmlNode): MathComponent[] {
  switch (node.tag) {
    case "math":
    case "semantics": {
      const first = node.children.find((c) => c.tag !== "annotation" && c.tag !== "annotation-xml");
      return first ? convertNodeToMath(docx, first) : [];
    }
    case "annotation":
    case "annotation-xml":
      return [];
    case "mrow":
    case "mstyle":
    case "mpadded":
    case "merror":
      return convertChildrenToMath(docx, node.children);
    case "mi":
    case "mn":
    case "mo":
    case "mtext":
    case "ms": {
      const txt = getTextRecursive(node);
      return txt ? [new docx.MathRun(txt)] : [];
    }
    case "mspace":
      return [new docx.MathRun(" ")];
    case "mfrac": {
      const num = node.children[0] ? convertNodeToMath(docx, node.children[0]) : [new docx.MathRun("")];
      const den = node.children[1] ? convertNodeToMath(docx, node.children[1]) : [new docx.MathRun("")];
      return [new docx.MathFraction({ numerator: num, denominator: den })];
    }
    case "msqrt": {
      const body = convertChildrenToMath(docx, node.children);
      return [new docx.MathRadical({ children: body.length > 0 ? body : [new docx.MathRun("")] })];
    }
    case "mroot": {
      const body = node.children[0] ? convertNodeToMath(docx, node.children[0]) : [new docx.MathRun("")];
      const degree = node.children[1] ? convertNodeToMath(docx, node.children[1]) : undefined;
      return [new docx.MathRadical({ children: body, degree })];
    }
    case "msub": {
      const base = node.children[0] ? convertNodeToMath(docx, node.children[0]) : [new docx.MathRun("")];
      const sub = node.children[1] ? convertNodeToMath(docx, node.children[1]) : [new docx.MathRun("")];
      return [new docx.MathSubScript({ children: base, subScript: sub })];
    }
    case "msup": {
      const base = node.children[0] ? convertNodeToMath(docx, node.children[0]) : [new docx.MathRun("")];
      const sup = node.children[1] ? convertNodeToMath(docx, node.children[1]) : [new docx.MathRun("")];
      return [new docx.MathSuperScript({ children: base, superScript: sup })];
    }
    case "msubsup": {
      const base = node.children[0] ? convertNodeToMath(docx, node.children[0]) : [new docx.MathRun("")];
      const sub = node.children[1] ? convertNodeToMath(docx, node.children[1]) : [new docx.MathRun("")];
      const sup = node.children[2] ? convertNodeToMath(docx, node.children[2]) : [new docx.MathRun("")];
      return [new docx.MathSubSuperScript({ children: base, subScript: sub, superScript: sup })];
    }
    case "munder": {
      const base = node.children[0] ? convertNodeToMath(docx, node.children[0]) : [new docx.MathRun("")];
      const lim = node.children[1] ? convertNodeToMath(docx, node.children[1]) : [new docx.MathRun("")];
      return [new docx.MathLimitLower({ children: base, limit: lim })];
    }
    case "mover": {
      const base = node.children[0] ? convertNodeToMath(docx, node.children[0]) : [new docx.MathRun("")];
      const lim = node.children[1] ? convertNodeToMath(docx, node.children[1]) : [new docx.MathRun("")];
      return [new docx.MathLimitUpper({ children: base, limit: lim })];
    }
    case "munderover": {
      const base = node.children[0] ? convertNodeToMath(docx, node.children[0]) : [new docx.MathRun("")];
      const lower = node.children[1] ? convertNodeToMath(docx, node.children[1]) : [new docx.MathRun("")];
      const upper = node.children[2] ? convertNodeToMath(docx, node.children[2]) : [new docx.MathRun("")];
      return [
        new docx.MathLimitUpper({
          children: [new docx.MathLimitLower({ children: base, limit: lower })],
          limit: upper,
        }),
      ];
    }
    case "mfenced": {
      const open = node.attrs.open ?? "(";
      const close = node.attrs.close ?? ")";
      const inner = convertChildrenToMath(docx, node.children);
      return [wrapBracket(docx, open, close, inner)];
    }
    case "mtable":
      return [createOmmlMatrix(docx, node)];
    default: {
      if (node.children.length > 0) return convertChildrenToMath(docx, node.children);
      const t = node.text;
      return t ? [new docx.MathRun(t)] : [];
    }
  }
}

/**
 * Convert a LaTeX expression into a native, editable Word/GenOffice/WPS OOXML `docx.Math` object.
 * Uses KaTeX (lazy-loaded) to parse LaTeX into MathML, then maps the MathML AST to OMML components.
 */
export async function latexToDocxMath(
  docx: DocxModule,
  rawLatex: string
): Promise<InstanceType<DocxModule["Math"]>> {
  const trimmed = rawLatex.trim();
  if (!trimmed) {
    return new docx.Math({ children: [new docx.MathRun("")] });
  }
  try {
    const katex = (await import("katex")).default;
    const mathml = katex.renderToString(trimmed, {
      output: "mathml",
      throwOnError: false,
      strict: false,
    });
    const tree = parseMathMl(mathml);
    if (tree) {
      const children = convertNodeToMath(docx, tree);
      if (children.length > 0) {
        return new docx.Math({ children });
      }
    }
  } catch {
    // Fall back to plain MathRun inside a valid editable equation box
  }
  return new docx.Math({ children: [new docx.MathRun(trimmed)] });
}
