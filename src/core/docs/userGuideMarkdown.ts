import type { ResolvedLocale } from "@/core/i18n";

export const USER_GUIDE_VIRTUAL_PATH = "folia://docs/user-guide.md";

export interface UserGuideDocument {
  title: string;
  content: string;
}

const GUIDE_ZH_CN = `# FoliaMD 使用说明

> [!TIP]
> **欢迎使用 FoliaMD！** 本文档本身就是一篇标准 Markdown 文档：你可以打开右侧 **目录大纲** 快速跳转任意章节，也可以按 \`Ctrl+E\` 切换到源码模式查看各种扩展语法的写法，或通过右上角菜单将其导出为 HTML / PDF / Word。

FoliaMD 是一款**轻量简洁、零隐藏数据库、跨平台**的本地 Markdown 笔记工作台。你写下的每一篇笔记都以纯文本 \`.md\` 文件直接保存在你的硬盘文件夹中，不生成 \`.obsidian/\` 或隐藏数据库文件，随时可以用任何编辑器、Git 或云盘自由同步。

---

## 一、快速上手与便携模式

### 1.1 挂载多笔记库与显示别名
1. 点击左侧边栏底部的 **「添加笔记库」**，选择任意本地文件夹即可挂载；支持同时挂载多个不同路径的笔记库。
2. **同名目录支持**：如果不同磁盘或路径下有同名文件夹（例如 \`D:\\Notes\` 与 \`E:\\Notes\`），FoliaMD 可以同时挂载并正常区分。
3. **自定义显示别名**：在左侧笔记库横条上 **右键 → 修改显示别名**，即可自定义在 FoliaMD 中显示的名称（仅影响软件界面，不会修改磁盘上的实际文件夹名）；右键菜单也支持一键复制该笔记库的真实路径。

### 1.2 便携模式 vs 安装模式（数据存放在哪？）

FoliaMD 通过检测 \`FoliaMD.exe\` 同级目录下是否存在 \`portable.txt\` 自动决定数据目录：

| 运行模式 | 触发条件 | 配置、主题与历史快照存放位置 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **便携模式** | \`FoliaMD.exe\` 同级目录存在 \`portable.txt\` | 程序同级目录 \`data/\`<br>（历史在 \`data/history/\`、模板在 \`data/templates/\`、WebView2 缓存在 \`data/webview/\`） | U 盘随身携带、网盘同步<br>绿色免安装、真正零系统残留 |
| **安装 / 单文件模式** | 同级目录无 \`portable.txt\` | Windows：\`%APPDATA%\\FoliaMD\`<br>macOS：\`~/Library/Application Support/FoliaMD\`<br>Linux：\`~/.config/FoliaMD\` | 固定主力机长期使用<br>单独下载 \`FoliaMD.exe\` 直接运行 |

> [!NOTE]
> 如果你是从 GitHub Release 下载的单文件或安装包，但希望改为便携模式，只需在 \`FoliaMD.exe\` 同级目录新建一个名为 \`portable.txt\` 的空文本文件后重启软件即可。

### 1.3 单实例运行与状态记忆
- FoliaMD 同一时刻仅运行一个主实例；再次双击图标启动时会自动唤醒并置顶已有窗口，避免多开导致配置冲突。
- 关闭软件时自动保存窗口尺寸与最大化状态、已打开标签页、固定状态、实时/源码视图、分栏方向与分栏比例，下次打开直接无缝继续。

---

## 二、文件管理、独立排序与全库搜索

### 2.1 文件与目录常用操作
- **新建与重命名**：在笔记库或目录上右键可新建笔记/文件夹；**重命名文件**时，输入框会自动聚焦并**仅选中不含后缀的主文件名**（与 Windows 资源管理器一致），直接打字即可覆盖改名，无需手动删后缀。
- **安全删除**：删除文件/文件夹默认移入**系统回收站**，误删可随时还原。
- **拖拽移动**：支持在文件树中拖动笔记或目录调整位置；从外部系统拖入图片也会按附件规则自动归档。
- **单库精准刷新**：文件树会自动监听磁盘变动并仅局部刷新受影响的笔记库（自动忽略 \`node_modules\`、\`target\`、\`build_dir\`、\`__pycache__\` 等编译缓存目录）；如需手动刷新，在笔记库横条上 **右键 → 刷新笔记库**。
- **打开外部文件与 100+ 语言源码高亮（\`Ctrl+O\`）**：无需挂载笔记库，可通过 \`Ctrl+O\`、侧边栏底部按钮、直接拖入窗口或命令行打开任意目录的 Markdown、文本及常见代码/配置文件（\`.c\`/\`.cpp\`、\`.py\`、\`.js\`/\`.ts\`/\`.vue\`、\`.yaml\`、\`.json\`、\`.rs\`、\`.go\`、\`.sh\`、\`Makefile\` 等），按文件名按需懒加载语法高亮，完整支持原址保存与版本历史，退出重启后自动清场不污染笔记库。
- **笔记模板与按目录默认绑定**：在「设置 → 文件与存储 → 笔记模板」中可新建并用主编辑器直接编辑模板（纯 \`.md\` 文件统一保存在 \`data/templates/\`，支持 \`{{title}}\`、\`{{date}}\`、\`{{time}}\`、\`{{datetime}}\`、\`{{folder}}\` 占位符）。在左侧文件树右键任意笔记库或子文件夹 → **「设置默认笔记模板…」** 即可绑定（支持向子目录继承），新建笔记弹窗会自动预选对应模板并可随时一键切回「空白笔记」。

### 2.2 分笔记库 / 分文件夹独立排序与手动自由排序
FoliaMD 支持为**每个笔记库**以及库内**任意子文件夹**单独指定排序方式，未单独设置的子目录自动逐级继承父级排序：

| 排序模式 | 说明 |
| :--- | :--- |
| **名称 A → Z / Z → A** | 按文件名自然排序（文件夹优先） |
| **修改时间 新 → 旧 / 旧 → 新** | 按文件最后修改时间排序，最近改动排在最前 |
| **手动自由排序** | 允许同级文件/文件夹**直接鼠标拖拽调序**，或右键选择「上移一项 / 下移一项」 |

- 手动排序顺序自动持久化记忆，重命名文件时会自动迁移其排序位置。

### 2.3 快速打开与全库多线程搜索
- **快速打开（\`Ctrl+P\`）**：弹出全局模糊匹配框，输入文件名关键词即可瞬间跳转。
- **文件名过滤与全库正文搜索（\`Ctrl+Shift+F\`）**：
  - 顶部搜索框默认过滤文件名，点击切换到「全文搜索」后启用 Rust 多线程并发检索引擎（自动跳过超大二进制文件，输入时实时取消旧任务）。
  - 支持筛选开关：\`Aa\` 区分大小写、\`\\b\` 全词匹配、\`.*\` 正则表达式，以及按单个笔记库限定检索范围。

### 2.4 图片粘贴策略、外部图片本地化与底部附件栏
- **本地图片保存路径与归类方式**：在编辑器中粘贴截图（\`Ctrl+V\`）或拖入图片时，FoliaMD 会按「设置 → 编辑设置」中的规则自动保存图片文件并插入相对路径链接（支持四种保存位置：当前笔记子文件夹、同级目录、笔记库根目录子文件夹或**自定义指定文件夹**，并可独立选择**「统一存放」**或**「按文章名分文件夹」**）。
- **外部网络图片一键本地化（支持分笔记库手动 / 自动与失败定位）**：点击文档顶部工具栏的 **「下载网络图片」** 图标，可将文档中的外部 \`http(s)\` 图片（含 Markdown 与 \`<img>\` 标签，自动跳过代码块）并发下载到本地并自动替换为相对路径（自动按内容哈希去重）。若有图片下载失败，编辑区顶部会自动弹出**失败定位横幅**，按行号列出失败链接与原因，点击行号即可一键跳转定位并支持「全部重试」或复制/打开链接。可在设置或左侧笔记库右键菜单中为**不同笔记库单独设置**「仅手动」或「自动（粘贴含图文本与保存时自动下载）」。
- **底部附件栏**：点击顶部工具栏回形针图标可展开**底部附件栏**，实时列出当前笔记目录下的图片与附件，支持一键插入到正文、复制相对路径或在资源管理器中定位。

---

## 三、编辑模式与高效写作技巧

### 3.1 三种视图模式与页面排版
- **实时预览（Live Preview）**：默认模式，所见即所得渲染标题、表格、折叠块、公式、图表与图片；当光标移动到某一行时，仅展开该行 Markdown 源码方便编辑，移开后自动恢复美观排版。
- **源码模式（Source）**：纯等宽代码视图，适合精细调整语法结构；超大文件会自动切换至源码模式以保证流畅。
- **源码分栏预览**：在源码模式下点击顶栏分栏预览按钮，可左右对照「源码编辑 + 实时渲染预览」并支持拖动中线调比例。
- **居中排版**：在「设置 → 编辑设置」中可切换「靠左显示」或「页面居中」，并自定义居中正文最大宽度（默认 \`820px\`）。

### 3.2 选中文本自动包裹 Markdown 语法
选中一段文字后，直接键入以下符号会自动包裹选中内容（且保留文字选中状态，可连续按键叠加样式）：

| 按键 | 包裹效果 | 典型用途 |
| :--- | :--- | :--- |
| \`*\` / 连续按两次 \`*\` | \`*文本*\` → \`**文本**\` | 斜体 / 加粗 |
| \`~\` / 连续按两次 \`~\` | \`~文本~\` → \`~~文本~~\` | 下标 / 删除线 |
| \`=\` 两次 / \`+\` 两次 | \`==文本==\` / \`++文本++\` | 高亮标记 / 下划线 |
| \`\\\`\` / \`$\` | \`\\\`代码\\\`\` / \`$公式$\` | 行内代码 / 行内数学公式 |
| \`[\` / 连续两次 \`[\` | \`[文本]\` → \`[[文本]]\` | 链接 / 双向链接 |
| \`(\` \`{\` \`"\` \`'\` | 自动配对闭合括号或引号 | 英文标点与代码编写 |

### 3.3 VS Code 风格列编辑与多光标编辑
在整理清单、批量加前缀或同时修改多处变量名时非常高效：
- **矩形列选**：按住 <kbd>Alt</kbd> + 鼠标左键拖拽，拉出矩形列选区直接同时输入或删除。
- **手动添加光标**：按住 <kbd>Alt</kbd> + 鼠标左键在多处点击，同时放置多个独立光标。
- **上下增光标**：按 <kbd>Ctrl+Alt+↑</kbd> 或 <kbd>Ctrl+Alt+↓</kbd> 在上方/下方行快速增加光标。
- **逐个选中相同词**：按 <kbd>Ctrl+D</kbd> 连续选中下一个相同词组，一键批量改名。
- **退出多光标**：按 <kbd>Esc</kbd> 回到单光标。

### 3.4 源码图片悬浮预览与灯箱放大
- 在源码模式下将鼠标悬停在图片链接上，会自动弹出悬浮卡片预览图片与分辨率。
- 在实时预览或分栏预览中点击任意图片，可打开全屏灯箱查看原图。

### 3.5 \`/\` 斜杠模板与 \`\\\` 公式命令补全
- **输入 \`/\` 插入常用模板**：在正文或空行输入 \`/\`（支持继续输入关键词过滤），可一键插入标题、待办、表格、提醒块、公式与 Mermaid 图表模板：
  - **数学公式模板**：\`/math\`（通用公式块）、\`/math-align\`（多行对齐 \`aligned\`）、\`/math-matrix\`（矩阵 \`pmatrix\`）、\`/math-cases\`（分段函数 \`cases\`）、\`/math-frac\`（积分与分式）。
  - **Mermaid 图表模板**：\`/mermaid\`（流程图）、\`/mermaid-seq\`（时序图）、\`/mermaid-gantt\`（甘特图）、\`/mermaid-class\`（类图）、\`/mermaid-er\`（ER 图）、\`/mermaid-state\`（状态图）、\`/mermaid-mindmap\`（思维导图）、\`/mermaid-pie\`（饼图）。
- **在公式内输入 \`\\\` 补全 LaTeX 命令**：光标位于 \`$...$\` 或 \`$$...$$\` 内时，输入 \`\\\` 自动弹出常用 KaTeX 命令（\`\\frac\`、\`\\sqrt\`、\`\\sum\`、\`\\int\`、\`\\begin{aligned}\`、希腊字母与关系符号等）；带 \`{}\` 的命令回车后光标会自动落入括号内（普通正文或路径中的 \`\\\` 不会触发，连续输入 \`\\\\\` 换行也不会干扰）。
- **在 Mermaid 代码块内自动补全关键字**：位于 \`\`\`\` \`\`\`mermaid \`\`\`\` 块内输入 \`flowchart\`、\`sequenceDiagram\`、\`participant\`、\`subgraph\`、\`loop\`、\`alt\` 等关键字时自动提示补全。
- **编辑态下方同步实时预览**：实时预览模式下，光标进入 \`$$...$$\` 公式块或 \`\`\`\` \`\`\`mermaid \`\`\`\` 图表块展开源码时，块下方会自动显示同步更新的渲染预览（Mermaid 输入期间保留上一帧有效图表并提示未完成语法，避免闪烁）。

---

## 四、Markdown 完整语法示例（实时效果展示）

### 4.1 行内样式与嵌套组合
- 支持 **加粗**、*斜体*、***粗斜体***、~~删除线~~、++下划线++、==高亮标记==、\`行内代码\`、H~2~O、X^2^ 以及按键 <kbd>Ctrl</kbd> + <kbd>S</kbd>。
- 支持复杂嵌套语法：例如 **增量编译，不要执行 \`make dirclean\`**、==高亮包含 **粗体** 和 \`代码\`==，不会残留外层星号。

### 4.2 GFM 表格（列对齐、自动换行与 \`<br>\` 手动换行）
支持左对齐（\`:---\`）、居中（\`:---:\`）、右对齐（\`---:\`）、单元格转义竖线 \`\\|\`、超宽自动折行，以及使用 \`<br>\`（兼容 \`<BR>\`、\`<br/>\`、\`<br />\`）手动换行：

| 特性项目 | 对齐与换行示例（居中） | 状态（右对齐） |
| :--- | :---: | ---: |
| 列对齐与转义 | 支持 \`a \\| b\` 竖线显示 | 已支持 |
| 单元格手动换行 | 第一行内容<br>第二行内容（由 \`<br>\` 换行）<br/>第三行（由 \`<br/>\` 换行） | 100% |
| 超宽自动换行 | 当单个单元格内文字非常长时，会自动在单元格边界内折行，不会把整张表格无限撑宽 | 自动适配 |

### 4.3 交互式折叠内容块（\`<details><summary>\`）
点击下方标题即可展开或折叠，内部支持完整 Markdown、列表与代码块：

<details>
<summary>点击展开查看折叠块示例（支持内嵌 Markdown 与代码高亮）</summary>

这里可以放置较长的日志、参考命令或补充说明，平时保持收起让正文更清爽：

\`\`\`bash
# 示例：检查当前 Git 分支状态
git status -sb
\`\`\`

- 支持列表、表格、引用与本地图片
- 默认折叠；若写为 \`<details open>\` 则默认展开

</details>

### 4.4 多级嵌套引用
支持任意层级的 \`>\` / \`>>\` / \`>>>\` 嵌套，每层以独立细竖线与递进柔和底色清晰区分：

> 第一层引用：记录核心观点或原文摘录
>> 第二层嵌套引用：常用于对话回复或进一步注释
>>> 第三层深度嵌套：层次分明，浅色与深色主题下同样清晰

### 4.5 Callout 提示卡片
支持 \`NOTE\`、\`TIP\`、\`IMPORTANT\`、\`WARNING\`、\`CAUTION\` 五种语义提示框：

> [!IMPORTANT]
> 使用 \`> [!NOTE]\`、\`> [!TIP]\`、\`> [!IMPORTANT]\`、\`> [!WARNING]\`、\`> [!CAUTION]\` 即可渲染彩色语义提示块，支持多行内容。

### 4.6 代码块语法高亮（120+ 语言）
内置 CodeMirror / Lezer 真实语言解析器，带行号、右上角语言标签与一键复制按钮；超过 20 行的代码块在预览时默认收起并预览前 6 行，点击底部栏即可展开全文：

\`\`\`typescript
interface NoteMeta {
  title: string;
  tags: string[];
  updatedAt: number;
}

export function formatSummary(meta: NoteMeta): string {
  return \`\${meta.title} (\${meta.tags.join(", ")})\`;
}
\`\`\`

### 4.7 数学公式（KaTeX）与 Mermaid 流程图
支持使用 \`/math\`、\`/mermaid\` 系列斜杠命令快速插入模板，在公式内输入 \`\\\` 补全 LaTeX 命令；在实时预览中点击公式或图表展开编辑时，下方会同步显示实时渲染结果。

行内公式示例：$E = mc^2$，以及块级公式：

$$
\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}
$$

Mermaid 流程图示例：

\`\`\`mermaid
flowchart LR
    A["撰写 Markdown 笔记"] --> B["实时预览 / 双链跳转"]
    B --> C["本地版本历史自动快照"]
    B --> D["一键导出 HTML / PDF / Word"]
\`\`\`

### 4.8 任务列表、脚注、缩略语与 Frontmatter
- [x] 支持交互式勾选任务列表（点击复选框直接同步修改源码 \`[ ]\` / \`[x]\`）
- [ ] 支持标准脚注 \`[^1]\` 与 \`Ctrl+点击\` 跳转
- 支持缩略语定义（\`*[HTML]: Hyper Text Markup Language\`）与悬停提示
- 支持文档顶部 \`---\` 包裹的 YAML Frontmatter 完整语法高亮

---

## 五、双向链接、目录大纲与标题锚点

1. **双向链接格式**：支持 \`[[目标笔记名]]\` 与标准相对路径 \`[显示名](路径.md)\`，可在「设置 → 编辑设置」中设定默认插入格式。按住 <kbd>Ctrl</kbd> 点击链接即可跳转。
2. **断链实时提示**：如果 \`[[双链]]\` 指向的笔记已被删除或尚不存在，实时预览会自动用暗红虚线标出并提示。
3. **重命名自动同步引用**：在侧边栏重命名笔记文件后，FoliaMD 会自动扫描笔记库中引用该文件的笔记，并弹窗让你确认是否一键同步更新所有 \`[[双链]]\` 与相对路径链接（自动跳过代码块内的文字）。
4. **目录大纲与锚点跳转**：
   - 点击顶栏大纲按钮（或 <kbd>Ctrl+Shift+O</kbd>）展开右侧目录大纲，点击标题平滑滚动定位。
   - 支持自定义锚点 \`### 章节标题 {#my-id}\`、\`[[#章节标题]]\`、\`[跳转](#my-id)\` 以及 \`<a id="anchor"></a>\` 文档内跳转。

---

## 六、多标签、智能分栏与内置持久化终端

### 6.1 标签页与多栏布局
- **标签管理**：支持右键固定标签页、拖拽调整顺序、拖拽标签到另一分栏；按住 <kbd>Ctrl</kbd> 点击多个标签后右键可一键将已选标签合并为 2 栏或 3 栏并排浏览。
- **左右 / 上下分栏**：点击顶栏分栏按钮或按 <kbd>Ctrl+\\</kbd> / <kbd>Ctrl+Shift+\\</kbd> 快速切换分栏；拖动中间分隔条自由调整各栏比例。
- **智能文档落点**：分栏模式下当前激活栏顶部有细强调线提示；如果你在其中一栏打开了内置终端，随后在左侧点击或新建文档会自动落入非终端文档栏（或空栏），不会意外盖住终端。

### 6.2 内置持久化终端
- 点击左侧任意笔记库横条上的 **终端图标**，即可直接在该笔记库目录中启动命令行终端（默认优先 Git Bash，可在「设置 → 命令终端」切换 PowerShell / CMD / Zsh / 自定义程序路径）。
- 支持 <kbd>Ctrl+Shift+C</kbd> 复制与 <kbd>Ctrl+Shift+V</kbd> 粘贴。
- **会话持久化**：切换或关闭同栏的其他文档标签，或者把终端标签拖到另一分栏时，终端进程与所有历史输入输出都会完整保留，不会重启清屏。

---

## 七、文件差异对比（Diff）与本地版本历史

### 7.1 文件行级差异对比
- 在左侧文件树右键任意文件选择「与当前标签 Diff 对比」，或右键标签页选择对比，即可打开双栏差异视图。
- 采用 **VS Code 风格高对比度高亮**：左侧删除/旧内容为淡红底色 + 深红词级高亮 + 红色行号竖条，右侧新增/新内容为淡绿底色 + 深绿词级高亮 + 绿色行号竖条，缺失行采用 45° 斜纹占位对齐。
- 弹窗顶栏显示差异总数徽章，点击 **↑ / ↓** 按钮可在每一处差异之间一键跳转。
- 当你在外部程序修改了正在编辑的文件时，FoliaMD 会自动拦截覆盖冲突并弹出 Diff 对比，让你自由选择「采用磁盘版本」或「保留当前编辑并写入」。

### 7.2 本地版本历史（绝不污染笔记库）
- 自动保存时默认每 **5 分钟**记录一条去重快照（间隔与单文件最大保留份数可在「设置 → 编辑设置」调整）；按 <kbd>Ctrl+S</kbd> 手动保存会立即打点。
- 所有快照仅存放在 FoliaMD 应用数据目录（便携版为 \`data/history/\`），绝不向你的笔记库写入任何隐藏文件。
- 点击编辑器顶栏的 **历史时钟图标**，即可按时间轴查看所有历史版本，支持与当前版本 Diff 对比、预览全文、复制旧版内容或一键恢复（恢复前会自动备份当前内容防止误操作）。

---

## 八、多格式导出（HTML / PDF / Word）

点击编辑器右上角的 **「导出」下拉菜单**，支持三种格式一键输出：
- **导出为 HTML**：生成单个可离线分享的独立网页，自动将本地图片转为 Base64 内嵌，并完整保留主题色、表格对齐、Callout、公式与 Mermaid 图表。
- **打印 / 导出为 PDF**：调用高精度打印排版样式（自动隐藏软件界面、优化分页与表格表头重复），可选择「另存为 PDF」或直接打印。
- **导出为 Word（\`.docx\`）**：按需懒加载生成原生 OOXML \`.docx\` 文档，支持 Microsoft Word、WPS Office、LibreOffice、GenOffice 与 Apple Pages 直接打开编辑，自动内嵌本地图片并保留表格合并、列对齐与 A4 页面边距。

---

## 九、主题外观、四语界面、手势与系统托盘

1. **主题、YAML 配色与本机字体选择器**：在「设置 → 界面主题与语言」中内置多套浅色/深色主题，可开启「单色渲染」获得极简墨色纸质阅读体验；支持「可视化微调」实时拾色与 **YAML 配色代码**直接编辑（提供「恢复默认颜色」一键还原当前主题配色）；「界面与正文」「源码与代码」「终端」字体均升级为可搜索、带实时预览的**本机系统字体下拉选择器**。
2. **四语言热切换**：支持简体中文、繁体中文、English、日本語，默认自动跟随系统语言，切换立即生效无需重启。
3. **右键鼠标手势**：在「设置 → 快捷键与鼠标手势」开启后，在编辑区按住鼠标右键拖动轨迹即可触发切标签、关闭标签、切换视图、分栏、滚动到顶部/底部等操作；支持按住按钮直接「拖动录制」自定义轨迹。
4. **自定义快捷键与系统托盘**：所有核心快捷键均可点击重新录制或恢复默认；在「设置 → 编辑设置」底部可开启最小化或点击关闭按钮时驻留到系统托盘（左键托盘图标恢复窗口，右键菜单彻底退出）。

---

## 十、完整快捷键速查表

> 所有快捷键均可在「设置 → 快捷键与鼠标手势」中自定义修改。

| 功能操作 | 默认快捷键 | 说明 |
| :--- | :---: | :--- |
| 保存当前文件 | \`Ctrl + S\` | 立即写入磁盘并记录一条手动历史快照 |
| 新建笔记 | \`Ctrl + N\` | 在当前笔记库新建 Markdown 文件 |
| 关闭当前标签页 | \`Ctrl + W\` | 已固定的标签页受保护不误关 |
| 快速打开文件 | \`Ctrl + P\` | 全局模糊匹配文件名快速切换 |
| 过滤文件 / 全库搜索 | \`Ctrl + Shift + F\` | 聚焦左侧搜索框 |
| 切换实时预览 / 源码模式 | \`Ctrl + E\` | 一键切换编辑视图 |
| 显示 / 隐藏左侧文件栏 | \`Ctrl + B\` | 专注写作模式 |
| 显示 / 隐藏目录大纲 | \`Ctrl + Shift + O\` | 右侧标题导航栏 |
| 显示 / 隐藏右侧缩略图 | \`Ctrl + Shift + M\` | 源码/长文档快速滚动定位 |
| 显示 / 隐藏底部附件栏 | \`Ctrl + Shift + A\` | 查看与管理当前目录图片附件 |
| 左右分栏 / 上下分栏 | \`Ctrl + \\\\\` / \`Ctrl + Shift + \\\\\` | 快速分屏对照阅读 |
| 矩形列选 / 添加多光标 | \`Alt + 拖拽\` / \`Alt + 点击\` | VS Code 风格列编辑 |
| 上下增加光标 / 选下一个相同词 | \`Ctrl + Alt + ↑/↓\` / \`Ctrl + D\` | 批量编辑神器，\`Esc\` 退出 |
| 打开设置中心 | \`Ctrl + ,\` | 主题、编辑、快捷键、终端与更新 |

---

## 十一、常见问题 FAQ

<details>
<summary>Q1：为什么我运行从 GitHub 下载的单文件 FoliaMD.exe 后，同级目录没有生成 data 文件夹？</summary>

FoliaMD 通过程序同级目录是否存在 \`portable.txt\` 判断运行模式：
- 下载 **Portable 便携版 ZIP** 解压后自带 \`portable.txt\`，会自动在同级生成 \`data/\` 文件夹；
- 若单独运行安装版或裸 \`FoliaMD.exe\`（无 \`portable.txt\`），数据会自动保存在系统应用数据目录（Windows 为 \`%APPDATA%\\FoliaMD\`）。只要在同级补建一个空的 \`portable.txt\` 文件即可切换为便携模式。

</details>

<details>
<summary>Q2：本地版本历史会不会在我的笔记库里生成隐藏文件或占用 Git 仓库？</summary>

**绝对不会。** 所有历史快照（及崩溃恢复草稿）均存放在 FoliaMD 独立的应用数据目录（便携版为 \`data/history/\`，安装版为 \`%APPDATA%\\FoliaMD\\history\\\`），你的笔记库文件夹始终保持 100% 干净。

</details>

`;

const GUIDE_ZH_TW = `# FoliaMD 使用說明

> [!TIP]
> **歡迎使用 FoliaMD！** 本文件本身就是一篇標準 Markdown 文件：你可以開啟右側 **目錄大綱** 快速跳轉任意章節，也可以按 \`Ctrl+E\` 切換至原始碼模式檢視各種擴充語法的寫法，或透過右上角選單將其匯出為 HTML / PDF / Word。

FoliaMD 是一款**輕量簡潔、零隱藏資料庫、跨平台**的本地 Markdown 筆記工作台。你寫下的每一篇筆記都以純文字 \`.md\` 檔案直接儲存在你的硬碟資料夾中，不產生 \`.obsidian/\` 或隱藏資料庫檔案，隨時可以用任何編輯器、Git 或雲端硬碟自由同步。

---

## 一、快速上手與可攜模式

### 1.1 掛載多筆記庫與顯示別名
1. 點擊左側欄底部的 **「新增筆記庫」**，選擇任意本地資料夾即可掛載；支援同時掛載多個不同路徑的筆記庫。
2. **同名目錄支援**：如果不同磁碟或路徑下有同名資料夾（例如 \`D:\\Notes\` 與 \`E:\\Notes\`），FoliaMD 可以同時掛載並正常區分。
3. **自訂顯示別名**：在左側筆記庫橫條上 **右鍵 → 修改顯示別名**，即可自訂在 FoliaMD 中顯示的名稱（僅影響軟體介面，不會修改磁碟上的實際資料夾名稱）；右鍵選單亦支援一鍵複製該筆記庫的真實路徑。

### 1.2 可攜模式 vs 安裝模式（資料存放在哪？）

FoliaMD 透過偵測 \`FoliaMD.exe\` 同層目錄下是否存在 \`portable.txt\` 自動決定資料目錄：

| 執行模式 | 觸發條件 | 設定、主題與歷史快照存放位置 | 適用情境 |
| :--- | :--- | :--- | :--- |
| **可攜模式** | \`FoliaMD.exe\` 同層目錄存在 \`portable.txt\` | 程式同層目錄 \`data/\`<br>（歷史在 \`data/history/\`、範本在 \`data/templates/\`、WebView2 快取在 \`data/webview/\`） | 隨身碟攜帶、雲端同步<br>綠色免安裝、真正零系統殘留 |
| **安裝 / 單檔模式** | 同層目錄無 \`portable.txt\` | Windows：\`%APPDATA%\\FoliaMD\`<br>macOS：\`~/Library/Application Support/FoliaMD\`<br>Linux：\`~/.config/FoliaMD\` | 固定主力機長期使用<br>單獨下載 \`FoliaMD.exe\` 直接執行 |

> [!NOTE]
> 如果你是從 GitHub Release 下載的單檔或安裝包，但希望改為可攜模式，只需在 \`FoliaMD.exe\` 同層目錄新增一個名為 \`portable.txt\` 的空文字檔後重新啟動軟體即可。

### 1.3 單一實例執行與狀態記憶
- FoliaMD 同一時刻僅執行一個主實例；再次雙擊圖示啟動時會自動喚醒並置頂既有視窗，避免多開導致設定衝突。
- 關閉軟體時自動儲存視窗尺寸與最大化狀態、已開啟分頁、釘選狀態、即時/原始碼檢視、分割方向與分割比例，下次開啟無縫延續。

---

## 二、檔案管理、獨立排序與全庫搜尋

### 2.1 檔案與目錄常用操作
- **新增與重新命名**：在筆記庫或目錄上右鍵可新增筆記/資料夾；**重新命名檔案**時，輸入框會自動聚焦並**僅選取不含副檔名的主檔名**（與 Windows 檔案總管一致），直接打字即可覆蓋改名，無須手動刪除副檔名。
- **安全刪除**：刪除檔案/資料夾預設移入**系統資源回收筒**，誤刪可隨時還原。
- **拖曳移動**：支援在檔案樹中拖曳筆記或目錄調整位置；從外部系統拖入圖片也會依附件規則自動歸檔。
- **單庫精準重新整理**：檔案樹會自動監聽磁碟變動並僅局部重新整理受影響的筆記庫（自動忽略 \`node_modules\`、\`target\`、\`build_dir\`、\`__pycache__\` 等編譯快取目錄）；如需手動整理，在筆記庫橫條上 **右鍵 → 重新整理筆記庫**。
- **開啟外部檔案與 100+ 語言原始碼高亮（\`Ctrl+O\`）**：無須掛載筆記庫，可透過 \`Ctrl+O\`、拖入視窗或命令列直接開啟任意目錄的 Markdown、純文字及常見程式碼/設定檔（\`.c\`、\`.py\`、\`.js\`/\`.ts\`、\`.yaml\`、\`.json\`、\`.rs\`、\`.sh\` 等），按檔名懶載入語法高亮，支援原址儲存且重啟自動清場。
- **筆記範本與目錄預設綁定**：在「設定 → 檔案與儲存 → 筆記範本」可新建並直接用主編輯器編輯範本（純 \`.md\` 存於 \`data/templates/\`，支援 \`{{title}}\`、\`{{date}}\`、\`{{time}}\`、\`{{datetime}}\`、\`{{folder}}\`）。右鍵任意目錄即可綁定預設範本（支援向下繼承），新增筆記時可隨時切回「空白筆記」。

### 2.2 分筆記庫 / 分資料夾獨立排序與手動自由排序
FoliaMD 支援為**每個筆記庫**以及庫內**任意子資料夾**單獨指定排序方式，未單獨設定的子目錄自動逐級繼承父層排序：

| 排序模式 | 說明 |
| :--- | :--- |
| **名稱 A → Z / Z → A** | 依檔名自然排序（資料夾優先） |
| **修改時間 新 → 舊 / 舊 → 新** | 依檔案最後修改時間排序，最近異動排在最前 |
| **手動自由排序** | 允許同層檔案/資料夾**直接滑鼠拖曳調序**，或右鍵選擇「上移一項 / 下移一項」 |

- 手動排序順序自動持久化記憶，重新命名檔案時會自動遷移其排序位置。

### 2.3 快速開啟與全庫多執行緒搜尋
- **快速開啟（\`Ctrl+P\`）**：彈出全域模糊比對框，輸入檔名關鍵字即可瞬間跳轉。
- **檔名篩選與全庫正文搜尋（\`Ctrl+Shift+F\`）**：
  - 頂部搜尋框預設篩選檔名，點擊切換至「全文搜尋」後啟用 Rust 多執行緒並發檢索引擎（自動略過超大二進位檔，輸入時即時取消舊任務）。
  - 支援篩選開關：\`Aa\` 區分大小寫、\`\\b\` 全詞比對、\`.*\` 正規表達式，以及按單一筆記庫限定檢索範圍。

### 2.4 圖片貼上策略、外部圖片本地化與底部附件欄
- **本地圖片儲存路徑與歸類方式**：在編輯器中貼上截圖（\`Ctrl+V\`）或拖入圖片時，FoliaMD 會依「設定 → 編輯設定」中的規則自動儲存圖片並插入相對路徑連結（支援四種位置，並可獨立選擇**「統一存放」**或**「依文章名分資料夾」**）。
- **外部網路圖片一鍵本地化（支援分筆記庫手動 / 自動與失敗定位）**：點擊文件頂部工具列的 **「下載網路圖片」** 圖示，可將文件中的外部 \`http(s)\` 圖片並發下載至本地並自動替換為相對路徑；若有下載失敗，頂部會自動彈出**失敗定位橫幅**，點擊行號即可一鍵跳轉並支援全部重試。支援全域設定與**依筆記庫單獨設定**「僅手動」或「自動」。
- **底部附件欄**：點擊頂部工具列迴紋針圖示可展開**底部附件欄**，即時列出目前筆記目錄下的圖片與附件，支援一鍵插入至正文、複製相對路徑或在檔案總管中顯示。

---

## 三、編輯模式與高效寫作技巧

### 3.1 三種檢視模式與頁面版面
- **即時預覽（Live Preview）**：預設模式，所見即所得渲染標題、表格、折疊區塊、公式、圖表與圖片；當游標移至某一行時，僅展開該行 Markdown 原始碼方便編輯，移開後自動恢復美觀排版。
- **原始碼模式（Source）**：純等寬程式碼檢視，適合精細調整語法結構；超大檔案會自動切換至原始碼模式以確保流暢。
- **原始碼分割預覽**：在原始碼模式下點擊頂欄分割預覽按鈕，可左右對照「原始碼編輯 + 即時渲染預覽」並支援拖曳中線調整比例。
- **頁面置中排版**：在「設定 → 編輯設定」中可切換「靠左顯示」或「頁面置中」，並自訂置中正文最大寬度（預設 \`820px\`）。

### 3.2 選取文字自動包裹 Markdown 語法
選取一段文字後，直接鍵入以下符號會自動包裹選取內容（且保留選取狀態，可連續按鍵疊加樣式）：

| 按鍵 | 包裹效果 | 典型用途 |
| :--- | :--- | :--- |
| \`*\` / 連續按兩次 \`*\` | \`*文字*\` → \`**文字**\` | 斜體 / 粗體 |
| \`~\` / 連續按兩次 \`~\` | \`~文字~\` → \`~~文字~~\` | 下標 / 刪除線 |
| \`=\` 兩次 / \`+\` 兩次 | \`==文字==\` / \`++文字++\` | 高亮標記 / 底線 |
| \`\\\`\` / \`$\` | \`\\\`程式碼\\\`\` / \`$公式$\` | 行內程式碼 / 行內數學公式 |
| \`[\` / 連續兩次 \`[\` | \`[文字]\` → \`[[文字]]\` | 連結 / 雙向連結 |
| \`(\` \`{\` \`"\` \`'\` | 自動配對閉合括號或引號 | 英文標點與程式撰寫 |

### 3.3 VS Code 風格列編輯與多游標編輯
在整理清單、批次加前綴或同時修改多處變數名稱時非常高效：
- **矩形列選**：按住 <kbd>Alt</kbd> + 滑鼠左鍵拖曳，拉出矩形列選區直接同時輸入或刪除。
- **手動新增游標**：按住 <kbd>Alt</kbd> + 滑鼠左鍵在多處點擊，同時放置多個獨立游標。
- **上下增游標**：按 <kbd>Ctrl+Alt+↑</kbd> 或 <kbd>Ctrl+Alt+↓</kbd> 在上方/下方行快速增加游標。
- **逐一選取相同詞**：按 <kbd>Ctrl+D</kbd> 連續選取下一個相同詞組，一鍵批次改名。
- **退出多游標**：按 <kbd>Esc</kbd> 回到單一游標。

### 3.4 原始碼圖片懸浮預覽與燈箱放大
- 在原始碼模式下將滑鼠懸停於圖片連結上，會自動彈出懸浮卡片預覽圖片與解析度。
- 在即時預覽或分割預覽中點擊任意圖片，可開啟全螢幕燈箱檢視原圖。

### 3.5 \`/\` 斜線範本與 \`\\\` 公式指令補全
- **輸入 \`/\` 插入常用範本**：在正文或空行輸入 \`/\`（可繼續輸入關鍵字篩選），即可一鍵插入標題、待辦、表格、提示區塊、公式與 Mermaid 圖表範本：
  - **數學公式範本**：\`/math\`（通用公式區塊）、\`/math-align\`（多行對齊 \`aligned\`）、\`/math-matrix\`（矩陣 \`pmatrix\`）、\`/math-cases\`（分段函數 \`cases\`）、\`/math-frac\`（積分與分式）。
  - **Mermaid 圖表範本**：\`/mermaid\`（流程圖）、\`/mermaid-seq\`（時序圖）、\`/mermaid-gantt\`（甘特圖）、\`/mermaid-class\`（類別圖）、\`/mermaid-er\`（ER 圖）、\`/mermaid-state\`（狀態圖）、\`/mermaid-mindmap\`（心智圖）、\`/mermaid-pie\`（圓餅圖）。
- **在公式內輸入 \`\\\` 補全 LaTeX 指令**：游標位於 \`$...$\` 或 \`$$...$$\` 內時，輸入 \`\\\` 會自動彈出常用 KaTeX 指令（\`\\frac\`、\`\\sqrt\`、\`\\sum\`、\`\\int\`、\`\\begin{aligned}\`、希臘字母與關係符號等）；含 \`{}\` 的指令確認後游標會自動移入括號內（一般正文或路徑中的 \`\\\` 不會觸發，連續輸入 \`\\\\\` 換行亦不受影響）。
- **在 Mermaid 程式碼區塊內自動補全關鍵字**：位於 \`\`\`\` \`\`\`mermaid \`\`\`\` 區塊內輸入 \`flowchart\`、\`sequenceDiagram\`、\`participant\`、\`subgraph\`、\`loop\`、\`alt\` 等關鍵字時會自動提示補全。
- **編輯態下方同步即時預覽**：即時預覽模式下，游標進入 \`$$...$$\` 公式區塊或 \`\`\`\` \`\`\`mermaid \`\`\`\` 圖表區塊展開原始碼時，區塊下方會同步顯示即時渲染結果（Mermaid 輸入期間會保留上一幀有效圖表並提示未完成語法，避免閃爍）。

---

## 四、Markdown 完整語法範例（即時效果展示）

### 4.1 行內樣式與巢狀組合
- 支援 **粗體**、*斜體*、***粗斜體***、~~刪除線~~、++底線++、==高亮標記==、\`行內程式碼\`、H~2~O、X^2^ 以及按鍵 <kbd>Ctrl</kbd> + <kbd>S</kbd>。
- 支援複雜巢狀語法：例如 **增量編譯，不要執行 \`make dirclean\`**、==高亮包含 **粗體** 和 \`程式碼\`==，不會殘留外層星號。

### 4.2 GFM 表格（欄對齊、自動換行與 \`<br>\` 手動換行）
支援靠左（\`:---\`）、置中（\`:---:\`）、靠右（\`---:\`）、儲存格轉義豎線 \`\\|\`、超寬自動折行，以及使用 \`<br>\`（相容 \`<BR>\`、\`<br/>\`、\`<br />\`）手動換行：

| 特性項目 | 對齊與換行範例（置中） | 狀態（靠右） |
| :--- | :---: | ---: |
| 欄對齊與轉義 | 支援 \`a \\| b\` 豎線顯示 | 已支援 |
| 儲存格手動換行 | 第一行內容<br>第二行內容（由 \`<br>\` 換行）<br/>第三行（由 \`<br/>\` 換行） | 100% |
| 超寬自動換行 | 當單一儲存格內文字非常長時，會自動在儲存格邊界內折行，不會把整張表格無限撐寬 | 自動適配 |

### 4.3 互動式折疊內容區塊（\`<details><summary>\`）
點擊下方標題即可展開或折疊，內部支援完整 Markdown、清單與程式碼區塊：

<details>
<summary>點擊展開檢視折疊區塊範例（支援內嵌 Markdown 與程式碼高亮）</summary>

這裡可以放置較長的日誌、參考指令或補充說明，平時保持收合讓正文更清爽：

\`\`\`bash
# 範例：檢查目前 Git 分支狀態
git status -sb
\`\`\`

- 支援清單、表格、引用與本地圖片
- 預設收合；若寫為 \`<details open>\` 則預設展開

</details>

### 4.4 多層巢狀引用
支援任意層級的 \`>\` / \`>>\` / \`>>>\` 巢狀，每層以獨立細豎線與遞進柔和底色清晰區分：

> 第一層引用：記錄核心觀點或原文摘錄
>> 第二層巢狀引用：常用於對話回覆或進一步註解
>>> 第三層深度巢狀：層次分明，淺色與深色主題下同樣清晰

### 4.5 Callout 提示卡片
支援 \`NOTE\`、\`TIP\`、\`IMPORTANT\`、\`WARNING\`、\`CAUTION\` 五種語意提示框：

> [!IMPORTANT]
> 使用 \`> [!NOTE]\`、\`> [!TIP]\`、\`> [!IMPORTANT]\`、\`> [!WARNING]\`、\`> [!CAUTION]\` 即可渲染彩色語意提示區塊，支援多行內容。

### 4.6 程式碼區塊語法高亮（120+ 語言）
內建 CodeMirror / Lezer 真實語言解析器，附行號、右上角語言標籤與一鍵複製按鈕；超過 20 行的程式碼區塊在預覽時預設收起並預覽前 6 行，點擊底部列即可展開全文：

\`\`\`typescript
interface NoteMeta {
  title: string;
  tags: string[];
  updatedAt: number;
}

export function formatSummary(meta: NoteMeta): string {
  return \`\${meta.title} (\${meta.tags.join(", ")})\`;
}
\`\`\`

### 4.7 數學公式（KaTeX）與 Mermaid 流程圖
支援使用 \`/math\`、\`/mermaid\` 系列斜線指令快速插入範本，在公式內輸入 \`\\\` 補全 LaTeX 指令；在即時預覽中點擊公式或圖表展開編輯時，下方會同步顯示即時渲染結果。

行內公式範例：$E = mc^2$，以及區塊級公式：

$$
\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}
$$

Mermaid 流程圖範例：

\`\`\`mermaid
flowchart LR
    A["撰寫 Markdown 筆記"] --> B["即時預覽 / 雙向連結跳轉"]
    B --> C["本地版本歷史自動快照"]
    B --> D["一鍵匯出 HTML / PDF / Word"]
\`\`\`

### 4.8 任務清單、註腳、縮寫與 Frontmatter
- [x] 支援互動式勾選任務清單（點擊核取方塊直接同步修改原始碼 \`[ ]\` / \`[x]\`）
- [ ] 支援標準註腳 \`[^1]\` 與 \`Ctrl+點擊\` 跳轉
- 支援縮寫定義（\`*[HTML]: Hyper Text Markup Language\`）與懸停提示
- 支援文件頂部 \`---\` 包裹的 YAML Frontmatter 完整語法高亮

---

## 五、雙向連結、目錄大綱與標題錨點

1. **雙向連結格式**：支援 \`[[目標筆記名]]\` 與標準相對路徑 \`[顯示名](路徑.md)\`，可在「設定 → 編輯設定」中設定預設插入格式。按住 <kbd>Ctrl</kbd> 點擊連結即可跳轉。
2. **斷鏈即時提示**：如果 \`[[雙鏈]]\` 指向的筆記已被刪除或尚不存在，即時預覽會自動以暗紅虛線標出並提示。
3. **重新命名自動同步引用**：在側邊欄重新命名筆記檔案後，FoliaMD 會自動掃描筆記庫中引用該檔案的筆記，並彈窗讓你確認是否一鍵同步更新所有 \`[[雙鏈]]\` 與相對路徑連結（自動略過程式碼區塊內的文字）。
4. **目錄大綱與錨點跳轉**：
   - 點擊頂欄大綱按鈕（或 <kbd>Ctrl+Shift+O</kbd>）展開右側目錄大綱，點擊標題平滑捲動定位。
   - 支援自訂錨點 \`### 章節標題 {#my-id}\`、\`[[#章節標題]]\`、\`[跳轉](#my-id)\` 以及 \`<a id="anchor"></a>\` 文件內跳轉。

---

## 六、多分頁、智慧分割欄與內建持久終端機

### 6.1 分頁與多欄版面
- **分頁管理**：支援右鍵釘選分頁、拖曳調整順序、拖曳分頁至另一分割欄；按住 <kbd>Ctrl</kbd> 點擊多個分頁後右鍵可一鍵將已選分頁合併為 2 欄或 3 欄並排檢視。
- **左右 / 上下分割**：點擊頂欄分割按鈕或按 <kbd>Ctrl+\\</kbd> / <kbd>Ctrl+Shift+\\</kbd> 快速切換分割；拖曳中間分隔條自由調整各欄比例。
- **智慧文件落點**：分割模式下目前啟用欄頂部有細強調線提示；若你在其中一欄開啟了內建終端機，隨後在左側點擊或新增文件會自動落入非終端機文件欄（或空欄），不會意外覆蓋終端機。

### 6.2 內建持久終端機
- 點擊左側任意筆記庫橫條上的 **終端機圖示**，即可直接在該筆記庫目錄中啟動命令列終端機（預設優先 Git Bash，可在「設定 → 命令終端機」切換 PowerShell / CMD / Zsh / 自訂程式路徑）。
- 支援 <kbd>Ctrl+Shift+C</kbd> 複製與 <kbd>Ctrl+Shift+V</kbd> 貼上。
- **工作階段持久化**：切換或關閉同欄的其他文件分頁，或把終端機分頁拖曳至另一分割欄時，終端機行程與所有歷史輸入輸出都會完整保留，不會重啟清屏。

---

## 七、檔案差異比對（Diff）與本地版本歷史

### 7.1 檔案行級差異比對（VS Code 風格）
- 在左側檔案樹右鍵任意檔案選擇「與目前分頁 Diff 比對」，或右鍵分頁選擇比對，即可開啟雙欄差異檢視。
- 採用 **VS Code 風格高對比高亮**：左側刪除/舊內容為淡紅底色 + 深紅詞級高亮 + 紅色行號豎條，右側新增/新內容為淡綠底色 + 深綠詞級高亮 + 綠色行號豎條，缺失行採用 45° 斜紋佔位對齊。
- 視窗頂欄顯示差異總數徽章，點擊 **↑ / ↓** 按鈕可在每一處差異之間一鍵跳轉。
- 當你在外部程式修改了正在編輯的檔案時，FoliaMD 會自動攔截覆蓋衝突並彈出 Diff 比對，讓你自由選擇「採用磁碟版本」或「保留目前編輯並寫入」。

### 7.2 本地版本歷史（絕不污染筆記庫）
- 自動儲存時預設每 **5 分鐘**記錄一條去重快照（間隔與單檔最大保留份數可在「設定 → 編輯設定」調整）；按 <kbd>Ctrl+S</kbd> 手動儲存會立即打點。
- 所有快照僅存放於 FoliaMD 應用程式資料目錄（可攜版為 \`data/history/\`），絕不向你的筆記庫寫入任何隱藏檔案。
- 點擊編輯器頂欄的 **歷史時鐘圖示**，即可按時間軸檢視所有歷史版本，支援與目前版本 Diff 比對、預覽全文、複製舊版內容或一鍵還原（還原前會自動備份目前內容防止誤操作）。

---

## 八、多格式匯出（HTML / PDF / Word）

點擊編輯器右上角的 **「匯出」下拉選單**，支援三種格式一鍵輸出：
- **匯出為 HTML**：產生單一可離線分享的獨立網頁，自動將本地圖片轉為 Base64 內嵌，並完整保留主題色、表格對齊、Callout、公式與 Mermaid 圖表。
- **列印 / 匯出為 PDF**：套用高精度列印排版樣式（自動隱藏軟體介面、最佳化分頁與表格表頭重複），可選擇「另存為 PDF」或直接列印。
- **匯出為 Word（\`.docx\`）**：按需懶載入產生原生 OOXML \`.docx\` 文件，支援 Microsoft Word、WPS Office、LibreOffice、GenOffice 與 Apple Pages 直接開啟編輯，自動內嵌本地圖片並保留表格合併、欄對齊與 A4 頁面邊距。

---

## 九、主題外觀、四語介面、手勢與系統匣

1. **主題、YAML 配色與本機字型選擇器**：在「設定 → 介面主題與語言」中內建多套淺色/深色主題，可開啟「單色渲染」；支援視覺化即時拾色與 **YAML 配色程式碼**編輯（內建「恢復預設顏色」按鈕），並提供可搜尋即時預覽的**本機系統字型選擇器**。
2. **四語言熱切換**：支援簡體中文、繁體中文、English、日本語，預設自動跟隨系統語言，切換立即生效無須重啟。
3. **右鍵滑鼠手勢**：在「設定 → 快捷鍵與滑鼠手勢」開啟後，在編輯區按住滑鼠右鍵拖曳軌跡即可觸發切分頁、關閉分頁、切換檢視、分割欄、捲動至頂部/底部等操作；支援按住按鈕直接「拖曳錄製」自訂軌跡。
4. **自訂快捷鍵與系統匣**：所有核心快捷鍵均可點擊重新錄製或恢復預設；在「設定 → 編輯設定」底部可開啟最小化或點擊關閉按鈕時駐留系統匣（左鍵系統匣圖示恢復視窗，右鍵選單徹底退出）。

---

## 十、完整快捷鍵速查表

> 所有快捷鍵均可在「設定 → 快捷鍵與滑鼠手勢」中自訂修改。

| 功能操作 | 預設快捷鍵 | 說明 |
| :--- | :---: | :--- |
| 儲存目前檔案 | \`Ctrl + S\` | 立即寫入磁碟並記錄一條手動歷史快照 |
| 新增筆記 | \`Ctrl + N\` | 在目前筆記庫新增 Markdown 檔案 |
| 關閉目前分頁 | \`Ctrl + W\` | 已釘選的分頁受保護不誤關 |
| 快速開啟檔案 | \`Ctrl + P\` | 全域模糊比對檔名快速切換 |
| 篩選檔案 / 全庫搜尋 | \`Ctrl + Shift + F\` | 聚焦左側搜尋框 |
| 切換即時預覽 / 原始碼模式 | \`Ctrl + E\` | 一鍵切換編輯檢視 |
| 顯示 / 隱藏左側檔案欄 | \`Ctrl + B\` | 專注寫作模式 |
| 顯示 / 隱藏目錄大綱 | \`Ctrl + Shift + O\` | 右側標題導覽欄 |
| 顯示 / 隱藏右側縮圖 | \`Ctrl + Shift + M\` | 原始碼/長文件快速捲動定位 |
| 顯示 / 隱藏底部附件欄 | \`Ctrl + Shift + A\` | 檢視與管理目前目錄圖片附件 |
| 左右分割 / 上下分割 | \`Ctrl + \\\\\` / \`Ctrl + Shift + \\\\\` | 快速分割對照閱讀 |
| 矩形列選 / 新增多游標 | \`Alt + 拖曳\` / \`Alt + 點擊\` | VS Code 風格列編輯 |
| 上下增加游標 / 選下一個相同詞 | \`Ctrl + Alt + ↑/↓\` / \`Ctrl + D\` | 批次編輯利器，\`Esc\` 退出 |
| 開啟設定中心 | \`Ctrl + ,\` | 主題、編輯、快捷鍵、終端機與更新 |

---

## 十一、常見問題 FAQ

<details>
<summary>Q1：為什麼我執行從 GitHub 下載的單檔 FoliaMD.exe 後，同層目錄沒有產生 data 資料夾？</summary>

FoliaMD 透過程式同層目錄是否存在 \`portable.txt\` 判斷執行模式：
- 下載 **Portable 可攜版 ZIP** 解壓後自帶 \`portable.txt\`，會自動在同層產生 \`data/\` 資料夾；
- 若單獨執行安裝版或裸 \`FoliaMD.exe\`（無 \`portable.txt\`），資料會自動儲存在系統應用程式資料目錄（Windows 為 \`%APPDATA%\\FoliaMD\`）。只要在同層補建一個空的 \`portable.txt\` 檔案即可切換為可攜模式。

</details>

<details>
<summary>Q2：本地版本歷史會不會在我的筆記庫裡產生隱藏檔案或佔用 Git 儲存庫？</summary>

**絕對不會。** 所有歷史快照（及當機復原草稿）均存放於 FoliaMD 獨立的應用程式資料目錄（可攜版為 \`data/history/\`，安裝版為 \`%APPDATA%\\FoliaMD\\history\\\`），你的筆記庫資料夾始終保持 100% 乾淨。

</details>
`;

const GUIDE_EN_US = `# FoliaMD User Guide

> [!TIP]
> **Welcome to FoliaMD!** This guide is itself a standard Markdown document: open the **Outline** panel on the right to jump to any section, press \`Ctrl+E\` to switch to Source Mode and inspect the raw syntax, or use the top-right Export menu to export it as HTML / PDF / Word.

FoliaMD is a **lightweight, zero-hidden-database, cross-platform** local Markdown note workbench. Every note you write is stored directly as a plain-text \`.md\` file inside your local folders — never creating \`.obsidian/\` or hidden database files — so you can freely edit or sync with any tool, Git, or cloud drive.

---

## 1. Getting Started & Portable Mode

### 1.1 Multiple Vaults & Display Aliases
1. Click **Add Vault** at the bottom of the left sidebar to mount any local folder; you can mount multiple vaults across different paths at the same time.
2. **Same-Named Folders**: Even if two vaults share the same folder name on different drives or paths (e.g. \`D:\\Notes\` and \`E:\\Notes\`), FoliaMD mounts and distinguishes them cleanly.
3. **Custom Display Aliases**: Right-click any vault header → **Rename Display Alias** to customize how it appears in FoliaMD (UI-only; never renames the folder on disk). The context menu also lets you copy the vault's actual path in one click.

### 1.2 Portable Mode vs. Standard Mode (Where Is Data Stored?)

FoliaMD automatically selects its data directory based on whether \`portable.txt\` exists next to \`FoliaMD.exe\`:

| Mode | Trigger | Config, Themes & History Location | Best For |
| :--- | :--- | :--- | :--- |
| **Portable Mode** | \`portable.txt\` exists next to \`FoliaMD.exe\` | \`./data/\` next to the executable<br>(history in \`data/history/\`, templates in \`data/templates/\`, WebView2 cache in \`data/webview/\`) | USB drives, cloud-synced folders<br>Zero-install, zero AppData footprint |
| **Installer / Single-EXE Mode** | No \`portable.txt\` next to executable | Windows: \`%APPDATA%\\FoliaMD\`<br>macOS: \`~/Library/Application Support/FoliaMD\`<br>Linux: \`~/.config/FoliaMD\` | Dedicated primary workstation<br>Running a standalone \`FoliaMD.exe\` |

> [!NOTE]
> If you downloaded the standalone executable or installer from GitHub Releases and want Portable Mode, simply create an empty text file named \`portable.txt\` next to \`FoliaMD.exe\` and restart FoliaMD.

### 1.3 Single Instance & Session Restore
- Only one main FoliaMD instance runs at a time; launching again automatically focuses the existing window to prevent config conflicts.
- Closing FoliaMD saves window bounds/maximize state, open and pinned tabs, Live/Source mode, split direction, and split ratios for seamless resume on next launch.

---

## 2. File Management, Per-Folder Sorting & Search

### 2.1 Common File & Folder Operations
- **Create & Smart Rename**: Right-click any vault or folder to create notes or subfolders. When **renaming a file**, the dialog automatically focuses and selects **only the filename stem without its extension** (matching Windows Explorer) so you can type immediately.
- **Safe Delete**: Deleted files and folders are moved to the **OS Trash / Recycle Bin** so accidental deletions can always be restored.
- **Drag & Move**: Drag notes or folders inside the tree to reorganize; dropping external images into the editor automatically saves them according to your attachment rules.
- **Targeted Vault Refresh**: File watchers refresh only the affected vault automatically (ignoring build caches like \`node_modules\`, \`target\`, \`build_dir\`, \`__pycache__\`). To refresh manually, right-click the vault header → **Refresh Vault**.
- **Open External Files & 100+ Code Languages (\`Ctrl+O\`)**: Open standalone Markdown, text, or common source/config files (\`.c\`, \`.py\`, \`.js\`/\`.ts\`, \`.yaml\`, \`.json\`, \`.rs\`, \`.sh\`, \`Makefile\`, etc.) via \`Ctrl+O\`, drag-and-drop, or CLI without adding a vault — with lazy syntax highlighting, in-place save, and automatic cleanup on restart.
- **Note Templates & Per-Folder Binding**: Store plain \`.md\` templates in \`data/templates/\` (supporting \`{{title}}\`, \`{{date}}\`, \`{{time}}\`, \`{{datetime}}\`, \`{{folder}}\`), manage/edit them directly in **Settings → Storage → Note Templates**, and right-click any vault or folder to bind a default template (with subfolder inheritance and one-click switch to Blank Note when creating).

### 2.2 Per-Vault / Per-Folder Sorting & Manual Reordering
FoliaMD lets you configure sorting independently for **each vault** and **any subfolder**, with child folders automatically inheriting their parent's sort rule:

| Sort Mode | Description |
| :--- | :--- |
| **Name A → Z / Z → A** | Natural alphabetical sort (folders first) |
| **Modified Newest / Oldest** | Sort by last modified time so recent notes stay on top |
| **Manual Order** | Drag sibling files/folders directly to reorder, or right-click **Move Up / Move Down** |

- Manual ordering is persisted automatically and follows files when renamed.

### 2.3 Quick Open & Multi-Threaded Full-Text Search
- **Quick Open (\`Ctrl+P\`)**: Fuzzy-match filenames across all mounted vaults for instant switching.
- **Filename Filter & Full-Text Search (\`Ctrl+Shift+F\`)**:
  - The sidebar search box filters filenames by default; switch to **Full-Text Search** to run the multi-threaded Rust search engine (automatically skips oversized binary files and cancels stale queries live).
  - Supports **Match Case (\`Aa\`)**, **Whole Word (\`\\b\`)**, **Regex (\`.*\`)**, and per-vault scope filtering.

### 2.4 Image Paste Strategy, Web Image Localization & Attachments Bar
- **Image Save Location & Organization**: Pasting screenshots (\`Ctrl+V\`) or dropping images saves them automatically according to **Settings → Editor Settings** (note subfolder, same folder, vault root subfolder, or a **custom local folder**), with an independent **Image Organization** toggle (**Flat** vs. **By Note Name Folder**).
- **One-Click Web Image Localization (Per-Vault Manual / Auto & Failure Locator)**: Click the **Download Web Images** icon in the document toolbar to download external \`http(s)\` images locally via Rust and rewrite links to relative paths. If any image fails, a top banner lists every failed URL with clickable **line-number badges** to jump straight to it, plus **Retry All** and copy/open actions. Configure global or per-vault **Manual / Auto** modes in Settings or the vault context menu.
- **Attachments Bar**: Click the paperclip icon in the toolbar to open the bottom **Attachments Bar**, listing images and files next to the current note with one-click insert, copy relative path, and reveal in file manager.

---

## 3. Editing Modes & Productivity

### 3.1 Three Views & Page Layout
- **Live Preview**: Default WYSIWYG-like view that renders headings, tables, collapsible blocks, math, diagrams, and images cleanly while expanding raw Markdown only on the active cursor line.
- **Source Mode**: Clean monospace source view ideal for precise syntax editing; very large files switch to Source Mode automatically for speed.
- **Source Split Preview**: In Source Mode, toggle the split-preview button to edit raw Markdown side-by-side with a live rendered preview and draggable divider.
- **Centered Page Layout**: Switch between Align Left and Centered in **Settings → Editor Settings** with customizable max line width (default \`820px\`).

### 3.2 Auto-Wrap Selected Text
Select text and press any of the keys below to wrap it cleanly (keeping your selection intact so you can chain markers):

| Key | Wrapped Result | Typical Use |
| :--- | :--- | :--- |
| \`*\` / press \`*\` twice | \`*text*\` → \`**text**\` | Italic / Bold |
| \`~\` / press \`~\` twice | \`~text~\` → \`~~text~~\` | Subscript / Strikethrough |
| \`=\` twice / \`+\` twice | \`==text==\` / \`++text++\` | Highlight / Underline |
| \`\\\`\` / \`$\` | \`\\\`code\\\`\` / \`$math$\` | Inline code / Inline math |
| \`[\` / press \`[\` twice | \`[text]\` → \`[[text]]\` | Markdown link / Wikilink |
| \`(\` \`{\` \`"\` \`'\` | Auto-paired brackets or quotes | Punctuation & code |

### 3.3 VS Code-Style Column & Multi-Cursor Editing
- **Rectangular Column Selection**: Hold <kbd>Alt</kbd> + Left-drag to select a vertical column block and edit all rows at once.
- **Add Cursors**: Hold <kbd>Alt</kbd> + Left-click anywhere to place multiple independent cursors.
- **Add Cursor Above/Below**: Press <kbd>Ctrl+Alt+↑</kbd> or <kbd>Ctrl+Alt+↓</kbd>.
- **Select Next Occurrence**: Press <kbd>Ctrl+D</kbd> repeatedly to batch-rename matching words.
- **Exit Multi-Cursor**: Press <kbd>Esc</kbd> to return to a single cursor.

### 3.4 Image Hover Preview & Lightbox
- Hover over any image link in Source Mode to see a floating thumbnail preview card with image dimensions.
- Click any rendered image in Live Preview or Split Preview to open the full-screen Lightbox viewer.

### 3.5 \`/\` Slash Templates & \`\\\` LaTeX Command Completion
- **Type \`/\` to insert templates**: In prose or on an empty line, type \`/\` (and keep typing to filter) to insert headings, tasks, tables, callouts, math, and Mermaid templates:
  - **Math templates**: \`/math\` (basic block), \`/math-align\` (\`aligned\`), \`/math-matrix\` (\`pmatrix\`), \`/math-cases\` (\`cases\`), \`/math-frac\` (integral & fraction).
  - **Mermaid templates**: \`/mermaid\` (flowchart), \`/mermaid-seq\` (sequence), \`/mermaid-gantt\` (gantt), \`/mermaid-class\` (class diagram), \`/mermaid-er\` (ER diagram), \`/mermaid-state\` (state diagram), \`/mermaid-mindmap\` (mindmap), \`/mermaid-pie\` (pie chart).
- **Type \`\\\` inside math to complete LaTeX commands**: When the cursor is inside \`$...$\` or \`$$...$$\`, typing \`\\\` suggests common KaTeX commands (\`\\frac\`, \`\\sqrt\`, \`\\sum\`, \`\\int\`, \`\\begin{aligned}\`, Greek letters, relations, etc.). Commands with \`{}\` place the cursor inside the braces automatically (\`\\\` outside math or typing \`\\\\\` for line breaks will not interrupt you).
- **Mermaid keyword completion**: Inside \`\`\`\` \`\`\`mermaid \`\`\`\` blocks, keywords such as \`flowchart\`, \`sequenceDiagram\`, \`participant\`, \`subgraph\`, \`loop\`, and \`alt\` are auto-suggested.
- **Live preview while editing blocks**: In Live Preview mode, moving the cursor into a \`$$...$$\` math block or \`\`\`\` \`\`\`mermaid \`\`\`\` block keeps the source editable while displaying a live rendered preview directly underneath (Mermaid keeps the last valid SVG while you type to prevent flicker).

---

## 4. Complete Markdown Syntax Showcase

### 4.1 Inline Formatting & Nesting
- Supports **bold**, *italic*, ***bold italic***, ~~strikethrough~~, ++underline++, ==highlight==, \`inline code\`, H~2~O, X^2^, and keycaps <kbd>Ctrl</kbd> + <kbd>S</kbd>.
- Cleanly handles nested inline syntax such as **Incremental build — do not run \`make dirclean\`** or ==highlighted **bold** with \`code\`== without leaving stray delimiters.

### 4.2 GFM Tables (Alignment, Auto-Wrap & \`<br>\` Line Breaks)
Supports left (\`:---\`), center (\`:---:\`), and right (\`---:\`) alignment, escaped pipes \`\\|\`, automatic cell wrapping, and manual line breaks via \`<br>\` (including \`<BR>\`, \`<br/>\`, \`<br />\`):

| Feature | Alignment & Line Break Demo (Centered) | Status (Right) |
| :--- | :---: | ---: |
| Alignment & Pipes | Supports escaped \`a \\| b\` pipes | Supported |
| Manual Line Breaks | Line 1<br>Line 2 via \`<br>\`<br/>Line 3 via \`<br/>\` | 100% |
| Auto Cell Wrapping | Long text inside a table cell automatically wraps within column bounds instead of breaking the table layout | Automatic |

### 4.3 Interactive Collapsible Sections (\`<details><summary>\`)
Click the summary below to toggle; full Markdown, lists, and code blocks render inside:

<details>
<summary>Click to expand/collapse interactive Markdown details</summary>

Great for long logs, command references, or supplementary notes:

\`\`\`bash
# Example: inspect current Git branch status
git status -sb
\`\`\`

- Supports lists, tables, blockquotes, and local images
- Collapsed by default; use \`<details open>\` to expand by default

</details>

### 4.4 Multi-Level Nested Blockquotes
Supports arbitrary \`>\` / \`>>\` / \`>>>\` nesting with crisp vertical bars and layered subtle tinting:

> Level 1 quote: capture a core idea or excerpt
>> Level 2 nested quote: great for threaded replies or commentary
>>> Level 3 deep nested quote: clear hierarchy in both light and dark themes

### 4.5 Callout Cards
Supports \`NOTE\`, \`TIP\`, \`IMPORTANT\`, \`WARNING\`, and \`CAUTION\`:

> [!IMPORTANT]
> Use \`> [!NOTE]\`, \`> [!TIP]\`, \`> [!IMPORTANT]\`, \`> [!WARNING]\`, or \`> [!CAUTION]\` to render multi-line semantic callout boxes.

### 4.6 Syntax-Highlighted Code Blocks (120+ Languages)
Powered by real CodeMirror / Lezer parsers with line numbers, language badge, and one-click copy. Code blocks over 20 lines auto-collapse in preview to show the first 6 lines with a toggle bar to expand:

\`\`\`typescript
interface NoteMeta {
  title: string;
  tags: string[];
  updatedAt: number;
}

export function formatSummary(meta: NoteMeta): string {
  return \`\${meta.title} (\${meta.tags.join(", ")})\`;
}
\`\`\`

### 4.7 Math (KaTeX) & Mermaid Diagrams
Use \`/math\` and \`/mermaid\` slash templates to insert blocks quickly, type \`\\\` inside math for LaTeX command completion, and enjoy a synchronized live preview below the block while editing in Live Preview mode.

Inline math $E = mc^2$ and block math:

$$
\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}
$$

Mermaid flowchart example:

\`\`\`mermaid
flowchart LR
    A["Write Markdown Notes"] --> B["Live Preview & Wikilinks"]
    B --> C["Local Auto Snapshots"]
    B --> D["Export HTML / PDF / Word"]
\`\`\`

### 4.8 Task Lists, Footnotes, Abbreviations & Frontmatter
- [x] Interactive checkboxes (clicking toggles \`[ ]\` / \`[x]\` directly in the Markdown source)
- [ ] Standard footnotes \`[^1]\` with \`Ctrl+Click\` jump
- Abbreviation definitions (\`*[HTML]: Hyper Text Markup Language\`) with hover tooltips
- Full YAML Frontmatter syntax highlighting inside top \`---\` blocks

---

## 5. Backlinks, Outline & Heading Anchors

1. **Link Formats**: Supports \`[[Note Name]]\` wikilinks and standard relative \`[Label](path.md)\` links (default insert format configurable in **Settings → Editor Settings**). Hold <kbd>Ctrl</kbd> + Click to follow links.
2. **Broken-Link Detection**: Missing \`[[wikilink]]\` targets are highlighted in Live Preview with a dashed red warning underline.
3. **Auto Link Sync on Rename**: Renaming a note scans your vault for references and prompts to update all \`[[wikilinks]]\` and relative links in one click (skipping fenced code blocks).
4. **Outline & Anchors**:
   - Toggle the right-side Outline panel (<kbd>Ctrl+Shift+O</kbd>) to navigate headings smoothly.
   - Supports custom anchors \`### Heading {#my-id}\`, \`[[#Heading]]\`, \`[Jump](#my-id)\`, and \`<a id="anchor"></a>\`.

---

## 6. Multi-Tab, Smart Split Panes & Persistent Terminal

### 6.1 Tabs & Split Layouts
- **Tab Controls**: Pin tabs, drag to reorder or move across panes, or <kbd>Ctrl</kbd>+Click 2–3 tabs and right-click to merge them into side-by-side columns.
- **Vertical / Horizontal Splits**: Click the toolbar split icons or press <kbd>Ctrl+\\</kbd> / <kbd>Ctrl+Shift+\\</kbd>; drag the divider to resize panes.
- **Smart Document Routing**: The active split pane shows a subtle top accent line. Opening notes after launching a terminal routes documents to your document pane (or empty pane) instead of covering the terminal.

### 6.2 Embedded Persistent Terminal
- Click the **terminal icon** on any vault header to open a shell right in that vault directory (prefers Git Bash on Windows; switch to PowerShell / CMD / Zsh / custom executable in **Settings → Terminal**).
- Supports <kbd>Ctrl+Shift+C</kbd> copy and <kbd>Ctrl+Shift+V</kbd> paste.
- **Session Persistence**: Switching or closing sibling document tabs, or dragging a terminal tab to another pane, preserves the live shell process and full scrollback history without restarting.

---

## 7. File Diff & Local Version History

### 7.1 Side-by-Side File Diff (VS Code Style)
- Right-click any file in the sidebar or tab bar → **Diff with Active Tab** to compare two files side by side.
- **VS Code-Style High-Contrast Highlights**: Red line + word highlights and gutter bars on the left, green line + word highlights and gutter bars on the right, and diagonal-hatched alignment spacers.
- The header shows the total change count plus **↑ / ↓** buttons to jump directly between changes.
- External edits trigger automatic overwrite protection with a Conflict Diff modal (**Use Disk Version** vs. **Keep Mine & Save**).

### 7.2 Local Version History (Zero Vault Pollution)
- Auto-saves deduplicated snapshots every **5 minutes** by default (interval & max versions configurable in **Settings → Editor Settings**), plus immediate snapshots on <kbd>Ctrl+S</kbd>.
- Stored exclusively in FoliaMD's app data folder (\`data/history/\` in Portable Mode) — never writes hidden files into your vault.
- Click the **History clock icon** in the toolbar to browse the timeline, diff against current content, copy any version, or restore in one click (automatically backing up current content first).

---

## 8. Multi-Format Export (HTML / PDF / Word)

Open the top-right **Export** dropdown menu to export in three formats:
- **Export as HTML**: Single self-contained HTML page with Base64-embedded local images, theme colors, aligned tables, Callouts, math, and Mermaid diagrams.
- **Print / Export as PDF**: High-precision print stylesheet (hides app chrome, preserves pagination and repeating table headers) for **Save as PDF** or direct printing.
- **Export as Word (\`.docx\`)**: Lazy-loaded native OOXML \`.docx\` export opening cleanly in Microsoft Word, WPS Office, LibreOffice, GenOffice, and Apple Pages with embedded images, merged tables, A4 margins, and column alignment.

---

## 9. Themes, 4 Languages, Gestures & System Tray

1. **Themes, YAML Colors & System Font Picker**: Built-in light/dark themes, Monochrome reading mode, visual color picker, **YAML theme editor** (with one-click **Restore Default Colors**), and a searchable live-preview **system font picker** for UI, editor, and terminal fonts.
2. **4-Language Live Switching**: Simplified Chinese, Traditional Chinese, English, and Japanese — auto-detects system language and switches instantly without restarting.
3. **Right-Click Mouse Gestures**: Hold right mouse button and drag in the editor to switch tabs, close tabs, toggle views, split panes, or jump top/bottom; record custom trajectories in **Settings → Shortcuts & Gestures**.
4. **Custom Shortcuts & System Tray**: Rebind any global shortcut and optionally minimize or close FoliaMD to the system tray (left-click tray icon to restore, right-click to quit).

---

## 10. Complete Shortcuts Reference

> All shortcuts can be customized in **Settings → Shortcuts & Gestures**.

| Action | Default Shortcut | Notes |
| :--- | :---: | :--- |
| Save Current File | \`Ctrl + S\` | Saves immediately and records a manual snapshot |
| New Note | \`Ctrl + N\` | Creates a new Markdown note in the current vault |
| Close Active Tab | \`Ctrl + W\` | Pinned tabs are protected from accidental closing |
| Quick Open File | \`Ctrl + P\` | Global fuzzy filename switcher |
| Filter Files / Full-Text Search | \`Ctrl + Shift + F\` | Focuses sidebar search |
| Toggle Live Preview / Source | \`Ctrl + E\` | Instant view switch |
| Toggle Left Sidebar | \`Ctrl + B\` | Distraction-free writing |
| Toggle Outline Panel | \`Ctrl + Shift + O\` | Right-side heading navigator |
| Toggle Minimap | \`Ctrl + Shift + M\` | Fast scrolling on long notes |
| Toggle Attachments Bar | \`Ctrl + Shift + A\` | Browse & insert local note attachments |
| Split Vertical / Horizontal | \`Ctrl + \\\\\` / \`Ctrl + Shift + \\\\\` | Side-by-side or stacked panes |
| Column Select / Add Cursor | \`Alt + Drag\` / \`Alt + Click\` | VS Code-style column editing |
| Add Cursor Up/Down / Next Match | \`Ctrl + Alt + ↑/↓\` / \`Ctrl + D\` | Batch editing (\`Esc\` to exit) |
| Open Settings | \`Ctrl + ,\` | Themes, editor, shortcuts, terminal & updates |

---

## 11. FAQ

<details>
<summary>Q1: Why wasn't a data/ folder created next to FoliaMD.exe when I ran the standalone download?</summary>

FoliaMD determines its mode by checking for \`portable.txt\` next to the executable:
- The **Portable ZIP** includes \`portable.txt\` and automatically creates \`./data/\` next to \`FoliaMD.exe\`.
- The installer or standalone \`FoliaMD.exe\` without \`portable.txt\` stores data in your OS app-data folder (\`%APPDATA%\\FoliaMD\` on Windows). Simply create an empty \`portable.txt\` next to \`FoliaMD.exe\` to enable Portable Mode.

</details>

<details>
<summary>Q2: Does Local Version History create hidden files inside my note vault or Git repo?</summary>

**Never.** All snapshots and crash-recovery drafts live exclusively inside FoliaMD's own app-data directory (\`data/history/\` in Portable Mode or \`%APPDATA%\\FoliaMD\\history\\\` in Standard Mode), keeping your vault 100% clean.

</details>
`;

const GUIDE_JA_JP = `# FoliaMD 使い方ガイド

> [!TIP]
> **FoliaMD へようこそ！** このガイド自体が標準的な Markdown ドキュメントです。右側の **アウトライン** から各章へ素早く移動でき、\`Ctrl+E\` でソースモードに切り替えて記法を確認したり、右上の書き出しメニューから HTML / PDF / Word へ出力したりできます。

FoliaMD は**軽量・ゼロデータベース・クロスプラットフォーム**なローカル Markdown ノートワークベンチです。すべてのノートは標準のプレーンテキスト \`.md\` ファイルとしてそのままフォルダに保存され、\`.obsidian/\` や隠しデータベースを一切作らないため、他のエディタ・Git・クラウド同期と自由に併用できます。

---

## 1. はじめに・ポータブルモード

### 1.1 複数ライブラリの登録と表示エイリアス
1. サイドバー下部の **「ライブラリ追加」** から任意のローカルフォルダをいくつでも登録できます。
2. **同名フォルダ対応**：別ドライブや別パスにある同名フォルダ（例：\`D:\\Notes\` と \`E:\\Notes\`）も同時に登録して正しく識別します。
3. **表示エイリアス**：ライブラリ行を **右クリック → 表示エイリアスを変更** すると、ディスク上のフォルダ名を変えずに FoliaMD 上の表示名だけを変更できます。実パスのワンクリックコピーにも対応しています。

### 1.2 ポータブルモード vs 通常モード（データ保存先）

FoliaMD は \`FoliaMD.exe\` と同じ階層に \`portable.txt\` が存在するかどうかで保存先を自動判定します：

| モード | 条件 | 設定・テーマ・履歴の保存先 | おすすめ用途 |
| :--- | :--- | :--- | :--- |
| **ポータブルモード** | \`FoliaMD.exe\` と同階層に \`portable.txt\` がある | 実行ファイル同階層の \`data/\`<br>（履歴は \`data/history/\`、テンプレートは \`data/templates/\`、WebView2 は \`data/webview/\`） | USB メモリ持ち運び・クラウド同期<br>インストール不要で AppData にも痕跡なし |
| **インストール / 単体版** | 同階層に \`portable.txt\` がない | Windows：\`%APPDATA%\\FoliaMD\`<br>macOS：\`~/Library/Application Support/FoliaMD\`<br>Linux：\`~/.config/FoliaMD\` | メイン PC での常設利用<br>単体 \`FoliaMD.exe\` を直接実行 |

> [!NOTE]
> GitHub Release のインストール版や単体実行ファイルでも、\`FoliaMD.exe\` と同じフォルダに空の \`portable.txt\` を作成して再起動すればポータブルモードへ切り替えられます。

### 1.3 単一インスタンス起動と状態復元
- 同時起動は常に 1 インスタンスに制御され、再起動時は既存ウィンドウを前面表示します。
- 終了時のウィンドウ位置・最大化状態・開いているタブ・固定状態・表示モード・分割レイアウト・フォルダ別並び順を自動復元します。

---

## 2. ファイル管理・独立ソート・全文検索

### 2.1 ファイル・フォルダの基本操作
- **新規作成＆スマートリネーム**：右クリックからノート／フォルダを作成可能。**ファイル名変更**時は拡張子を除いた本体名だけが自動選択され、そのまま入力して書き換えられます。
- **安全な削除**：削除したファイル／フォルダは **OS のゴミ箱** へ移動されるため復元できます。
- **ドラッグ移動＆局所更新**：ツリー内でドラッグ移動が可能。外部変更の監視は変更があったライブラリのみを局所更新し、\`node_modules\`・\`target\`・\`build_dir\`・\`__pycache__\` などのビルドキャッシュを自動除外します（手動更新はライブラリ行を **右クリック → 再読み込み**）。
- **外部ファイル＆100+ 言語コード表示（\`Ctrl+O\`）**：ライブラリに追加せず \`Ctrl+O\` やドラッグ＆ドロップで任意の Markdown・テキスト・ソース／設定ファイル（\`.c\`/\`.py\`/\`.js\`/\`.yaml\`/\`.json\`/\`.rs\` 等）を直接編集でき、ファイル名に応じた遅延シンタックスハイライトに対応します。
- **ノートテンプレート＆フォルダ別既定バインド**：\`data/templates/\` に通常の \`.md\` テンプレートを保存でき（\`{{title}}\`・\`{{date}}\`・\`{{time}}\`・\`{{datetime}}\`・\`{{folder}}\` 対応）、フォルダ右クリックで既定テンプレートを設定可能。新規作成時にいつでも「空白ノート」へ切り替えられます。

### 2.2 ライブラリ／フォルダ別の独立ソートと手動並び替え
**各ライブラリ**および任意の**サブフォルダ単位**で 5 種類の並び替えを設定でき、未設定の子フォルダは親の設定を自動継承します：

| ソートモード | 説明 |
| :--- | :--- |
| **名前 A → Z / Z → A** | フォルダ優先の自然順ソート |
| **更新日時 新しい順 / 古い順** | 最終更新日時で並び替え |
| **手動並び替え** | 同階層のファイル／フォルダを**ドラッグで自由に並び替え**、または右クリックで上下移動 |

- 手動順は自動保存され、リネーム時も順序が維持されます。

### 2.3 クイックオープンとマルチスレッド全文検索
- **クイックオープン（\`Ctrl+P\`）**：全ライブラリ横断のあいまい検索で瞬時にファイルを開きます。
- **ファイル絞り込み＆全文検索（\`Ctrl+Shift+F\`）**：
  - 検索バーでファイル名絞り込みと Rust マルチスレッド全文検索を切り替え可能（巨大バイナリ自動スキップ・入力中の自動キャンセル対応）。
  - \`Aa\`（大文字小文字区別）、\`\\b\`（単語単位）、\`.*\`（正規表現）、ライブラリ単位の絞り込みに対応。

### 2.4 画像貼り付け・外部画像ローカル保存・添付ファイル欄
- **画像保存パス＆整理方法**：スクリーンショット貼り付け（\`Ctrl+V\`）や画像ドロップ時は「設定 → エディタ設定」の保存先ルール（4 種類）に加え、**「まとめて保存」**または**「記事名フォルダで分類」**を独立して選択できます。
- **外部 Web 画像のワンクリックローカル保存（失敗行ジャンプ対応）**：ツールバーから外部 \`http(s)\` 画像を一括ローカル保存して相対パスへ置換できます。取得失敗時は上部バナーに行番号付きで一覧表示され、クリックで該当行へジャンプ・一括再試行が可能です。ライブラリ別に手動／自動を設定できます。
- **添付ファイル欄**：ツールバーのクリップアイコンから **添付ファイル欄** を開くと、現在フォルダの画像・添付ファイルを一覧表示し、挿入・相対パスコピー・エクスプローラー表示を行えます。

---

## 3. 編集モードと執筆テクニック

### 3.1 3 つのビューと本文レイアウト
- **ライブプレビュー**：見出し・テーブル・折りたたみ・数式・図表・画像をリアルタイム表示し、カーソル行のみ生 Markdown を展開します。
- **ソースモード**：等幅フォントのコード編集ビュー（大容量ファイルは自動でソースモードになります）。
- **ソース分割プレビュー**：ソースモード時に右側プレビューを並べて同時確認できます。
- **中央揃えレイアウト**：「設定 → エディタ設定」で左寄せ／中央揃えと最大幅（初期 \`820px\`）を切り替えられます。

### 3.2 選択テキストの自動囲み入力
テキストを選択した状態で記号を入力すると上書きせず自動で囲みます（選択を維持するため連続入力も可能）：

| キー | 変換結果 | 用途 |
| :--- | :--- | :--- |
| \`*\` / 2 回入力 | \`*文字*\` → \`**文字**\` | 斜体 / 太字 |
| \`~\` / 2 回入力 | \`~文字~\` → \`~~文字~~\` | 下付き / 取り消し線 |
| \`=\` 2 回 / \`+\` 2 回 | \`==文字==\` / \`++文字++\` | ハイライト / 下線 |
| \`\\\`\` / \`$\` | \`\\\`コード\\\`\` / \`$数式$\` | インラインコード / 数式 |
| \`[\` / 2 回入力 | \`[文字]\` → \`[[文字]]\` | リンク / 双方向リンク |
| \`(\` \`{\` \`"\` \`'\` | 括弧・引用符の自動ペア | 記号・コード入力 |

### 3.3 VS Code 風マルチカーソル＆矩形選択
- **矩形列選択**：<kbd>Alt</kbd> + 左ドラッグで縦方向に同時編集。
- **カーソル追加**：<kbd>Alt</kbd> + 左クリックで任意の位置にカーソル追加。
- **上下へカーソル追加**：<kbd>Ctrl+Alt+↑</kbd> / <kbd>Ctrl+Alt+↓</kbd>。
- **同一語句を順次選択**：<kbd>Ctrl+D</kbd> で一括置換（<kbd>Esc</kbd> で解除）。

### 3.4 ソース画像ホバープレビューとライトボックス
- ソースモードで画像リンクにカーソルを合わせるとサムネイルと解像度をポップアップ表示します。
- プレビュー上の画像をクリックすると全画面ライトボックスで拡大確認できます。

### 3.5 \`/\` スラッシュテンプレートと \`\\\` 数式コマンド補完
- **\`/\` を入力してテンプレート挿入**：本文または空行で \`/\` を入力すると、見出し・タスク・テーブル・コールアウト・数式・Mermaid 図表のテンプレートを素早く挿入できます：
  - **数式テンプレート**：\`/math\`（基本ブロック）、\`/math-align\`（複数行揃え \`aligned\`）、\`/math-matrix\`（行列 \`pmatrix\`）、\`/math-cases\`（場合分け \`cases\`）、\`/math-frac\`（積分・分数）。
  - **Mermaid テンプレート**：\`/mermaid\`（フローチャート）、\`/mermaid-seq\`（シーケンス図）、\`/mermaid-gantt\`（ガントチャート）、\`/mermaid-class\`（クラス図）、\`/mermaid-er\`（ER 図）、\`/mermaid-state\`（状態遷移図）、\`/mermaid-mindmap\`（マインドマップ）、\`/mermaid-pie\`（円グラフ）。
- **数式内で \`\\\` を入力して LaTeX 補完**：カーソルが \`$...$\` または \`$$...$$\` 内にあるとき、\`\\\` を入力すると代表的な KaTeX コマンド（\`\\frac\`・\`\\sqrt\`・\`\\sum\`・\`\\int\`・\`\\begin{aligned}\`・ギリシャ文字・関係記号など）を候補表示し、\`{}\` を含むコマンドは括弧内へ自動でカーソルを移動します（通常本文やパスの \`\\\`、改行の \`\\\\\` では邪魔しません）。
- **Mermaid ブロック内のキーワード補完**：\`\`\`\` \`\`\`mermaid \`\`\`\` ブロック内で \`flowchart\`・\`sequenceDiagram\`・\`participant\`・\`subgraph\`・\`loop\`・\`alt\` などのキーワードを補完します。
- **編集中ブロックの下部にリアルタイムプレビューを表示**：ライブプレビューモードで \`$$...$$\` 数式や \`\`\`\` \`\`\`mermaid \`\`\`\` 図表にカーソルを入れて編集すると、ソースの下に同期プレビューを表示します（Mermaid は入力中の構文未完成時も直前の有効な図を保持し、ちらつきを防ぎます）。

---

## 4. Markdown 記法サンプル（リアルタイム表示）

### 4.1 インライン装飾と入れ子記法
- **太字**・*斜体*・***太字斜体***・~~取り消し線~~・++下線++・==ハイライト==・\`インラインコード\`・H~2~O・X^2^・<kbd>Ctrl</kbd> + <kbd>S</kbd> に対応。
- **差分ビルド時は \`make dirclean\` を実行しないこと** や ==**太字** と \`コード\` を含むハイライト== のような入れ子記法も外側の記号が残らず美しく描画されます。

### 4.2 GFM テーブル（揃え・自動折り返し・\`<br>\` 手動改行）
左揃え（\`:---\`）・中央揃え（\`:---:\`）・右揃え（\`---:\`）、\`\\|\` エスケープ、自動折り返し、\`<br>\`（\`<BR>\`・\`<br/>\`・\`<br />\` 含む）手動改行に対応：

| 機能 | 中央揃え＆改行サンプル | 状態（右揃え） |
| :--- | :---: | ---: |
| 揃え＆パイプ文字 | エスケープ \`a \\| b\` をそのまま表示 | 対応済み |
| セル内手動改行 | 1 行目<br>2 行目（\`<br>\` で改行）<br/>3 行目（\`<br/>\` で改行） | 100% |
| 長文の自動折り返し | セル内の文章が長い場合でも幅に合わせて自動的に折り返され、テーブルが崩れません | 自動調整 |

### 4.3 インタラクティブ折りたたみブロック（\`<details><summary>\`）
下の見出しをクリックすると開閉でき、内部でもリストやコードハイライトが動作します：

<details>
<summary>折りたたみサンプルを開く（Markdown・コードハイライト対応）</summary>

長いログや補足コマンドを普段は隠して本文をすっきり保てます：

\`\`\`bash
# 例：現在の Git ブランチ状態を確認
git status -sb
\`\`\`

- リスト・テーブル・引用・ローカル画像に対応
- 初期状態は閉じ表示（\`<details open>\` で初期展開）

</details>

### 4.4 多段入れ子引用
\`>\` / \`>>\` / \`>>>\` の多段入れ子に対応し、階層ごとに細い縦線と段階的な背景色で識別できます：

> 1 段目の引用：要点や原文の引用
>> 2 段目の入れ子引用：会話の返信や補足コメント
>>> 3 段目の深い入れ子：ライト・ダーク両テーマで見やすく表示

### 4.5 Callout カード
\`NOTE\`・\`TIP\`・\`IMPORTANT\`・\`WARNING\`・\`CAUTION\` の 5 種類に対応：

> [!IMPORTANT]
> \`> [!NOTE]\`・\`> [!TIP]\`・\`> [!IMPORTANT]\`・\`> [!WARNING]\`・\`> [!CAUTION]\` で複数行対応のコールアウトカードを描画できます。

### 4.6 コードブロック構文ハイライト（120+ 言語）
CodeMirror / Lezer による高精度ハイライト、行番号、言語ラベル、ワンクリックコピー付き。20 行を超えるコードブロックはプレビュー時に自動で折りたたまれ、先頭 6 行を表示します：

\`\`\`typescript
interface NoteMeta {
  title: string;
  tags: string[];
  updatedAt: number;
}

export function formatSummary(meta: NoteMeta): string {
  return \`\${meta.title} (\${meta.tags.join(", ")})\`;
}
\`\`\`

### 4.7 数式（KaTeX）と Mermaid 図表
\`/math\`・\`/mermaid\` 系スラッシュテンプレートと数式内の \`\\\` コマンド補完に対応し、ライブプレビュー編集中はブロック直下に同期プレビューを表示します。

インライン数式 $E = mc^2$ およびブロック数式：

$$
\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}
$$

Mermaid フローチャート例：

\`\`\`mermaid
flowchart LR
    A["Markdown 執筆"] --> B["ライブプレビュー / 双方向リンク"]
    B --> C["ローカル履歴スナップショット"]
    B --> D["HTML / PDF / Word 書き出し"]
\`\`\`

### 4.8 タスクリスト・脚注・略語・Frontmatter
- [x] インタラクティブなチェックボックス（クリックで \`[ ]\` / \`[x]\` を直接更新）
- [ ] 標準脚注 \`[^1]\` と \`Ctrl+クリック\` ジャンプ
- 略語定義（\`*[HTML]: Hyper Text Markup Language\`）とホバー解説
- 文頭 \`---\` の YAML Frontmatter 構文ハイライト

---

## 5. 双方向リンク・アウトライン・見出しアンカー

1. **リンク形式**：\`[[ノート名]]\` と相対パス \`[表示名](path.md)\` に対応（「設定 → エディタ設定」で既定形式を選択可）。<kbd>Ctrl</kbd>+クリックで移動します。
2. **リンク切れ警告**：存在しない \`[[リンク]]\` はライブプレビュー上で赤破線により自動警告します。
3. **リネーム時のリンク一括更新**：ファイル名変更時に参照元ノートを自動検出し、コードブロックを除いた全リンクを一括更新できます。
4. **アウトライン＆アンカー**：<kbd>Ctrl+Shift+O</kbd> で右アウトラインを表示。カスタムアンカー \`### 見出し {#my-id}\`・\`[[#見出し]]\`・\`<a id="anchor"></a>\` による文書内ジャンプに対応します。

---

## 6. マルチタブ・スマート分割・内蔵常駐ターミナル

### 6.1 タブと分割レイアウト
- **タブ操作**：固定（ピン留め）、ドラッグ並び替え、別ペインへの移動、<kbd>Ctrl</kbd>+クリックで 2〜3 個のタブを選んで 2/3 分割へ一括統合可能。
- **左右／上下分割**：<kbd>Ctrl+\\</kbd> / <kbd>Ctrl+Shift+\\</kbd> で切り替え、中央の仕切りをドラッグして幅を調整できます。
- **スマート配置**：分割時はアクティブペイン上部に強調線を表示。ターミナル起動後にノートを開いてもターミナルを上書きせずドキュメントペインに開きます。

### 6.2 内蔵常駐ターミナル
- サイドバーのライブラリ行にある **ターミナルアイコン** からそのフォルダでシェルを起動（Windows は Git Bash 優先、「設定 → ターミナル」で PowerShell / CMD / Zsh / カスタムへ変更可）。
- <kbd>Ctrl+Shift+C</kbd> コピー・<kbd>Ctrl+Shift+V</kbd> 貼り付け対応。
- **セッション維持**：同ペインの他ドキュメントタブを切り替え・閉じたり、別ペインへ移動したりしてもプロセスと出力履歴を維持します。

---

## 7. Diff 差分比較とローカルバージョン履歴

### 7.1 ファイル行レベル Diff 比較（VS Code 風）
- サイドバーやタブを右クリック → **現在のタブと Diff 比較** で並列比較を開けます。
- **VS Code 風高コントラスト表示**：左側に削除（赤）、右側に追加（緑）の行・単語ハイライトと太めのガターバー、差分位置合わせの斜線スペーサーを表示。
- 上部の差分件数バッジと **↑ / ↓** ボタンで各差分へワンクリック移動できます。外部変更競合時も自動で比較ダイアログを表示します。

### 7.2 ローカルバージョン履歴（ノート庫を汚さない）
- 自動保存時は既定 **5 分ごと**に重複排除スナップショットを記録（<kbd>Ctrl+S</kbd> で即時記録）。
- すべてアプリデータフォルダ（ポータブル版は \`data/history/\`）に保存され、ノート庫へ隠しファイルを作りません。
- 上部の **履歴時計アイコン** からタイムライン閲覧・Diff 比較・コピー・ワンクリック復元（復元前に自動バックアップ）が行えます。

---

## 8. マルチフォーマット書き出し（HTML / PDF / Word）

右上の **「書き出し」ドロップダウンメニュー** から 3 形式へ出力できます：
- **HTML 書き出し**：ローカル画像を Base64 埋め込みした単一 HTML ファイルを生成。
- **PDF 印刷 / 書き出し**：印刷専用レイアウトで PDF 保存または直接印刷。
- **Word（\`.docx\`）書き出し**：必要時のみ読み込まれるネイティブ OOXML \`.docx\` 出力に対応し、Microsoft Word / WPS Office / LibreOffice / GenOffice / Apple Pages で画像埋め込み・表結合・列揃えを保ったまま開けます。

---

## 9. テーマ・4 言語・ジェスチャー・システムトレイ

1. **テーマ・YAML 配色・システムフォント選択**：ライト／ダークテーマ、モノクロ読書モード、カラーピッカー微調整、**YAML テーマ編集**（「デフォルト色に戻す」対応）、検索＆リアルタイムプレビュー付き**システムフォントピッカー**を搭載。
2. **4 言語リアルタイム切替**：簡体字中国語・繁体字中国語・English・日本語を即時切り替え。
3. **右ドラッグマウスジェスチャー**：右ボタンを押しながらドラッグしてタブ切替・閉じる・画面分割などを実行（「設定 → ショートカットとジェスチャー」でドラッグ記録可能）。
4. **ショートカット＆トレイ常駐**：全ショートカットのカスタマイズと、最小化／閉じるボタン時のシステムトレイ格納に対応。

---

## 10. ショートカット一覧

> すべてのショートカットは「設定 → ショートカットとジェスチャー」で変更できます。

| 操作 | 初期ショートカット | 説明 |
| :--- | :---: | :--- |
| 現在のファイルを保存 | \`Ctrl + S\` | 保存と同時に手動スナップショットを記録 |
| 新規ノート | \`Ctrl + N\` | 現在のライブラリに新規作成 |
| 現在のタブを閉じる | \`Ctrl + W\` | 固定済みタブは誤操作から保護 |
| クイックオープン | \`Ctrl + P\` | 全ライブラリ横断の高速ファイル切替 |
| ファイル絞り込み / 全文検索 | \`Ctrl + Shift + F\` | サイドバー検索にフォーカス |
| ライブプレビュー / ソース切替 | \`Ctrl + E\` | 表示モードの即時切替 |
| サイドバー表示切替 | \`Ctrl + B\` | 集中執筆モード |
| アウトライン表示切替 | \`Ctrl + Shift + O\` | 右側の見出しナビゲーション |
| ミニマップ表示切替 | \`Ctrl + Shift + M\` | 長文ノートの高速スクロール |
| 添付ファイル欄表示切替 | \`Ctrl + Shift + A\` | 画像・添付ファイルの管理 |
| 左右分割 / 上下分割 | \`Ctrl + \\\\\` / \`Ctrl + Shift + \\\\\` | 複数ノートの並列表示 |
| 矩形選択 / カーソル追加 | \`Alt + ドラッグ\` / \`Alt + クリック\` | VS Code 風の列編集 |
| 上下カーソル追加 / 同一語句選択 | \`Ctrl + Alt + ↑/↓\` / \`Ctrl + D\` | 一括編集（\`Esc\` で解除） |
| 設定を開く | \`Ctrl + ,\` | テーマ・エディタ・ショートカット・更新 |

---

## 11. よくある質問（FAQ）

<details>
<summary>Q1：GitHub からダウンロードした単体 FoliaMD.exe を起動しても data フォルダが作成されないのはなぜですか？</summary>

FoliaMD は実行ファイルと同階層に \`portable.txt\` があるかで動作モードを切り替えます：
- **ポータブル版 ZIP** には \`portable.txt\` が同梱されており、同階層に \`data/\` を自動生成します。
- \`portable.txt\` がない場合は OS のアプリデータフォルダ（Windows は \`%APPDATA%\\FoliaMD\`）に保存されます。同階層に空の \`portable.txt\` を置けばポータブルモードになります。

</details>

<details>
<summary>Q2：ローカルバージョン履歴はノート庫や Git リポジトリに隠しファイルを作りますか？</summary>

**一切作りません。** スナップショットや復旧用下書きはすべて FoliaMD 専用のアプリデータ領域（ポータブル版は \`data/history/\`）に保存され、ノート庫は常にクリーンな状態を保ちます。

</details>
`;

export function getUserGuideMarkdown(locale: ResolvedLocale): UserGuideDocument {
  switch (locale) {
    case "zh-TW":
      return { title: "FoliaMD 使用說明.md", content: GUIDE_ZH_TW };
    case "en-US":
      return { title: "FoliaMD User Guide.md", content: GUIDE_EN_US };
    case "ja-JP":
      return { title: "FoliaMD ユーザーガイド.md", content: GUIDE_JA_JP };
    default:
      return { title: "FoliaMD 使用说明.md", content: GUIDE_ZH_CN };
  }
}
