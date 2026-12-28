import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";

export type FileKind = "folder" | "markdown" | "html" | "image" | "pdf" | "terminal" | "other";
export type LineEnding = "LF" | "CRLF";

export interface FileNode {
  name: string;
  path: string;
  workspaceId: string;
  kind: FileKind;
  extension: string;
  sizeBytes: number;
  mtimeMs: number;
  children?: FileNode[];
}

export interface FileDocument {
  path: string;
  content: string;
  encoding: string;
  hasBom: boolean;
  lineEnding: LineEnding;
  hash: string;
  mtimeMs: number;
  sizeBytes: number;
  isLarge: boolean;
}

export interface SaveFileResult {
  path: string;
  hash: string;
  mtimeMs: number;
  sizeBytes: number;
}

export interface ConflictPayload {
  diskContent: string;
  diskHash: string;
  diskMtimeMs: number;
  encoding: string;
  hasBom: boolean;
  lineEnding: LineEnding;
}

export interface FoliaIpcError {
  code: string;
  message: string;
  conflict?: ConflictPayload;
}

export interface GithubReleaseFallback {
  tagName: string;
  releaseName?: string | null;
  releaseUrl: string;
  publishedAt?: string | null;
}

export interface UpdateRuntimeInfo {
  os: string;
  arch: string;
  isPortable: boolean;
}

export interface UpdateProgressEvent {
  stage: "downloading" | "extracting" | "installing" | "done" | "error";
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
}

export interface InstallUpdateResult {
  action: "restarting" | "installer-launched" | "downloaded";
  filePath: string;
}

export interface UnusedImageItem {
  name: string;
  path: string;
  relativePath: string;
  sizeBytes: number;
}

export interface NoteTemplateInfo {
  name: string;
  fileName: string;
  path: string;
}

export interface AttachmentItem {
  name: string;
  path: string;
  relativePath: string;
  kind: FileKind;
  extension: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface SaveAssetResult {
  absolutePath: string;
  relativePath: string;
}

export interface SearchScopeRoot {
  workspaceId: string;
  rootPath: string;
}

export interface SearchRequest {
  roots: SearchScopeRoot[];
  query: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
  maxResults?: number;
}

export interface SearchMatch {
  workspaceId: string;
  path: string;
  fileName: string;
  lineNumber: number;
  lineText: string;
  matchStart: number;
  matchEnd: number;
}

export interface SearchResponse {
  matches: SearchMatch[];
  truncated: boolean;
  scannedFiles: number;
  cancelled: boolean;
}

export interface RecoveryDraft {
  path: string;
  content: string;
  baseHash: string;
  updatedAtMs: number;
}

export interface ExternalFileEvent {
  path: string;
  kind: "modified" | "deleted";
  hash?: string;
  mtimeMs?: number;
}

export interface TreeChangedEvent {
  paths: string[];
}

export interface SpawnTerminalResult {
  id: string;
  shellLabel: string;
  program: string;
  cwd: string;
}

export interface TerminalDataEvent {
  id: string;
  data: string;
}

export interface TerminalExitEvent {
  id: string;
}

export interface DetectedShellInfo {
  id: string;
  label: string;
  available: boolean;
  path: string;
}

export interface HistoryEntryMeta {
  id: string;
  timestampMs: number;
  hash: string;
  reason: string;
  chars: number;
  lines: number;
  sizeBytes: number;
}

export interface HistoryStats {
  totalSnapshots: number;
  totalBytes: number;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function isWindowsPlatform(): boolean {
  return typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);
}

export function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent);
}

export function toAssetUrl(absPath: string, version?: number, notePath?: string | null): string {
  const params = new URLSearchParams();
  if (version) params.set("v", String(version));
  if (notePath) params.set("note", notePath);
  const query = params.toString() ? `?${params.toString()}` : "";

  if (isTauriRuntime()) {
    return `${convertFileSrc(absPath, "folia-asset")}${query}`;
  }

  const normalized = absPath.replace(/\\/g, "/");
  const segments = normalized.split("/").map((seg, idx) => {
    if (idx === 0 && /^[A-Za-z]:$/.test(seg)) return seg;
    return encodeURIComponent(seg);
  });
  const encodedPath = segments.join("/").replace(/^\/+/, "");
  if (isWindowsPlatform()) {
    return `http://folia-asset.localhost/${encodedPath}${query}`;
  }
  return `folia-asset://localhost/${encodedPath}${query}`;
}

export function parseIpcError(err: unknown): FoliaIpcError {
  if (typeof err === "object" && err !== null && "code" in err && "message" in err) {
    return err as FoliaIpcError;
  }
  if (typeof err === "string") {
    try {
      const parsed = JSON.parse(err);
      if (parsed && typeof parsed.code === "string") return parsed as FoliaIpcError;
    } catch {
      // plain string
    }
    return { code: "UNKNOWN", message: err };
  }
  return { code: "UNKNOWN", message: err instanceof Error ? err.message : String(err) };
}

const utf8Decoder = new TextDecoder("utf-8");
const utf8Encoder = new TextEncoder();

function encodeSaveFileFrame(params: {
  path: string;
  content: string;
  encoding: string;
  hasBom: boolean;
  lineEnding: LineEnding;
  expectedHash?: string | null;
  force?: boolean;
}): Uint8Array {
  const metaJson = JSON.stringify({
    path: params.path,
    encoding: params.encoding,
    hasBom: params.hasBom,
    lineEnding: params.lineEnding,
    expectedHash: params.expectedHash ?? null,
    force: params.force ?? false,
  });
  const metaBytes = utf8Encoder.encode(metaJson);
  const contentBytes = utf8Encoder.encode(params.content);
  const frame = new Uint8Array(4 + metaBytes.length + contentBytes.length);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  view.setUint32(0, metaBytes.length, true);
  frame.set(metaBytes, 4);
  frame.set(contentBytes, 4 + metaBytes.length);
  return frame;
}

function decodeFileDocumentFrame(raw: ArrayBuffer | Uint8Array | FileDocument): FileDocument {
  if (!(raw instanceof ArrayBuffer) && !(raw instanceof Uint8Array)) {
    return raw;
  }
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const metaLen = view.getUint32(0, true);
  const metaStart = 4;
  const metaEnd = metaStart + metaLen;
  const metaJson = utf8Decoder.decode(bytes.subarray(metaStart, metaEnd));
  const meta = JSON.parse(metaJson) as Omit<FileDocument, "content">;
  const content = utf8Decoder.decode(bytes.subarray(metaEnd));
  return { ...meta, content };
}

export const ipc = {
  registerWorkspaces(roots: string[]): Promise<string[]> {
    return invoke<string[]>("register_workspaces", { roots });
  },

  scanWorkspace(workspaceId: string, rootPath: string, showHidden = false): Promise<FileNode> {
    return invoke<FileNode>("scan_workspace", { workspaceId, rootPath, showHidden });
  },

  async readFile(path: string): Promise<FileDocument> {
    const raw = await invoke<ArrayBuffer | Uint8Array | FileDocument>("read_file", { path });
    return decodeFileDocumentFrame(raw);
  },

  saveFile(params: {
    path: string;
    content: string;
    encoding: string;
    hasBom: boolean;
    lineEnding: LineEnding;
    expectedHash?: string | null;
    force?: boolean;
  }): Promise<SaveFileResult> {
    const frame = encodeSaveFileFrame(params);
    return invoke<SaveFileResult>("save_file", frame);
  },

  createFile(parentDir: string, name: string, initialContent = ""): Promise<string> {
    return invoke<string>("create_file", { parentDir, name, initialContent });
  },

  createFolder(parentDir: string, name: string): Promise<string> {
    return invoke<string>("create_folder", { parentDir, name });
  },

  renamePath(oldPath: string, newName: string): Promise<string> {
    return invoke<string>("rename_path", { oldPath, newName });
  },

  movePath(srcPath: string, destDir: string): Promise<string> {
    return invoke<string>("move_path", { srcPath, destDir });
  },

  copyPath(srcPath: string, destDir: string): Promise<string> {
    return invoke<string>("copy_path", { srcPath, destDir });
  },

  deleteToTrash(path: string): Promise<void> {
    return invoke<void>("delete_to_trash", { path });
  },

  listAttachments(notePath: string): Promise<AttachmentItem[]> {
    return invoke<AttachmentItem[]>("list_attachments", { notePath });
  },

  savePastedImage(params: {
    notePath: string;
    workspaceRoot: string;
    strategy: string;
    customDir: string;
    customAbsPath?: string | null;
    groupByNote?: boolean;
    suggestedName?: string | null;
    ext: string;
    base64Data: string;
  }): Promise<SaveAssetResult> {
    return invoke<SaveAssetResult>("save_pasted_image", {
      notePath: params.notePath,
      workspaceRoot: params.workspaceRoot,
      strategy: params.strategy,
      customDir: params.customDir,
      customAbsPath: params.customAbsPath ?? null,
      groupByNote: Boolean(params.groupByNote),
      suggestedName: params.suggestedName ?? null,
      ext: params.ext,
      base64Data: params.base64Data,
    });
  },

  downloadRemoteImage(params: {
    url: string;
    notePath: string;
    workspaceRoot: string;
    strategy: string;
    customDir: string;
    customAbsPath?: string | null;
    groupByNote?: boolean;
  }): Promise<SaveAssetResult> {
    return invoke<SaveAssetResult>("download_remote_image", {
      url: params.url,
      notePath: params.notePath,
      workspaceRoot: params.workspaceRoot,
      strategy: params.strategy,
      customDir: params.customDir,
      customAbsPath: params.customAbsPath ?? null,
      groupByNote: Boolean(params.groupByNote),
    });
  },

  copyDroppedAsset(params: {
    notePath: string;
    workspaceRoot: string;
    sourcePath: string;
    strategy: string;
    customDir: string;
    customAbsPath?: string | null;
  }): Promise<SaveAssetResult> {
    return invoke<SaveAssetResult>("copy_dropped_asset", {
      ...params,
      customAbsPath: params.customAbsPath ?? null,
    });
  },

  computeRelativeLink(fromNotePath: string, targetPath: string): Promise<string> {
    return invoke<string>("compute_relative_link", { fromNotePath, targetPath });
  },

  resolveRelativePath(fromNotePath: string, relativePath: string): Promise<string> {
    return invoke<string>("resolve_relative_path", { fromNotePath, relativePath });
  },

  searchFilesContent(req: SearchRequest): Promise<SearchResponse> {
    return invoke<SearchResponse>("search_files_content", { req });
  },

  cancelSearch(): Promise<void> {
    return invoke<void>("cancel_search");
  },

  loadAppConfig(): Promise<Record<string, unknown> | null> {
    return invoke<Record<string, unknown> | null>("load_app_config");
  },

  listSystemFonts(): Promise<string[]> {
    if (!isTauriRuntime()) return Promise.resolve([]);
    return invoke<string[]>("list_system_fonts");
  },

  saveAppConfig(configData: Record<string, unknown>): Promise<void> {
    return invoke<void>("save_app_config", { configData });
  },

  saveRecoveryDraft(draft: RecoveryDraft): Promise<void> {
    return invoke<void>("save_recovery_draft", { draft });
  },

  deleteRecoveryDraft(path: string): Promise<void> {
    return invoke<void>("delete_recovery_draft", { path });
  },

  listRecoveryDrafts(): Promise<RecoveryDraft[]> {
    return invoke<RecoveryDraft[]>("list_recovery_drafts");
  },

  exportHtmlFile(targetPath: string, html: string): Promise<void> {
    return invoke<void>("export_html_file", { targetPath, html });
  },

  saveBinaryFile(targetPath: string, base64Data: string): Promise<void> {
    return invoke<void>("save_binary_file", { targetPath, base64Data });
  },

  readBinaryBase64(path: string): Promise<string> {
    return invoke<string>("read_binary_base64", { path });
  },

  revealInFileManager(path: string): Promise<void> {
    return invoke<void>("reveal_in_file_manager", { path });
  },

  async pickFolderDialog(title = "选择笔记文件夹"): Promise<string | null> {
    const selected = await open({ directory: true, multiple: false, title });
    return typeof selected === "string" ? selected : null;
  },

  async pickOpenExternalFilesDialog(title = "打开外部文件"): Promise<string[]> {
    const selected = await open({
      directory: false,
      multiple: true,
      title,
      filters: [
        { name: "Markdown / 文本", extensions: ["md", "markdown", "mdown", "mkd", "txt"] },
        {
          name: "代码 / 配置文件",
          extensions: [
            "c", "h", "cpp", "cc", "cxx", "hpp",
            "py", "js", "mjs", "cjs", "ts", "tsx", "jsx", "vue",
            "json", "jsonc", "yaml", "yml", "toml", "xml", "ini", "conf", "env",
            "css", "scss", "less", "sql",
            "sh", "bash", "zsh", "ps1", "bat", "cmd",
            "rs", "go", "java", "kt", "swift", "rb", "php", "lua", "cs", "r", "log",
          ],
        },
        { name: "HTML / 图片 / PDF", extensions: ["html", "htm", "png", "jpg", "jpeg", "webp", "svg", "gif", "pdf"] },
        { name: "所有文件", extensions: ["*"] },
      ],
    });
    if (Array.isArray(selected)) return selected.filter((p): p is string => typeof p === "string");
    if (typeof selected === "string") return [selected];
    return [];
  },

  registerStandaloneFiles(paths: string[]): Promise<string[]> {
    if (!isTauriRuntime()) return Promise.resolve([]);
    return invoke<string[]>("register_standalone_files", { paths });
  },

  takePendingOpenFiles(): Promise<string[]> {
    if (!isTauriRuntime()) return Promise.resolve([]);
    return invoke<string[]>("take_pending_open_files");
  },

  onOpenExternalFiles(cb: (paths: string[]) => void): Promise<UnlistenFn> {
    return listen<string[]>("folia://open-files", (e) => {
      if (Array.isArray(e.payload)) cb(e.payload);
    });
  },

  async pickSaveMarkdownDialog(defaultName: string): Promise<string | null> {
    const selected = await save({
      title: "另存为 Markdown",
      defaultPath: defaultName,
      filters: [{ name: "Markdown 文档", extensions: ["md", "markdown"] }],
    });
    return selected ?? null;
  },

  async pickSaveHtmlDialog(defaultName: string): Promise<string | null> {
    const selected = await save({
      title: "导出为 HTML",
      defaultPath: defaultName,
      filters: [{ name: "HTML 文档", extensions: ["html", "htm"] }],
    });
    return selected ?? null;
  },

  async pickSaveWordDialog(defaultName: string): Promise<string | null> {
    const selected = await save({
      title: "导出为 Word 文档",
      defaultPath: defaultName,
      filters: [{ name: "Word 文档", extensions: ["docx"] }],
    });
    return selected ?? null;
  },

  async pickSaveImageDialog(defaultName: string, format: "png" | "svg"): Promise<string | null> {
    const selected = await save({
      title: format === "png" ? "保存 Mermaid 图表为 PNG" : "保存 Mermaid 图表为 SVG",
      defaultPath: defaultName,
      filters:
        format === "png"
          ? [{ name: "PNG 图片", extensions: ["png"] }]
          : [{ name: "SVG 矢量图", extensions: ["svg"] }],
    });
    return selected ?? null;
  },

  openExternalUrl(url: string): Promise<void> {
    return openUrl(url);
  },

  openSystemPath(path: string): Promise<void> {
    return openPath(path);
  },

  onExternalFileChanged(cb: (ev: ExternalFileEvent) => void): Promise<UnlistenFn> {
    return listen<ExternalFileEvent>("fs:file-changed", (e) => cb(e.payload));
  },

  onTreeChanged(cb: (ev: TreeChangedEvent) => void): Promise<UnlistenFn> {
    return listen<TreeChangedEvent>("fs:tree-changed", (e) => cb(e.payload));
  },

  terminalSpawn(params: {
    cwd: string;
    shellType: string;
    customPath?: string | null;
    cols: number;
    rows: number;
  }): Promise<SpawnTerminalResult> {
    return invoke<SpawnTerminalResult>("terminal_spawn", {
      cwd: params.cwd,
      shellType: params.shellType,
      customPath: params.customPath ?? null,
      cols: params.cols,
      rows: params.rows,
    });
  },

  terminalWrite(id: string, data: string): Promise<void> {
    return invoke<void>("terminal_write", { id, data });
  },

  terminalResize(id: string, cols: number, rows: number): Promise<void> {
    return invoke<void>("terminal_resize", { id, cols, rows });
  },

  terminalKill(id: string): Promise<void> {
    return invoke<void>("terminal_kill", { id });
  },

  terminalListShells(): Promise<DetectedShellInfo[]> {
    return invoke<DetectedShellInfo[]>("terminal_list_shells");
  },

  onTerminalData(cb: (ev: TerminalDataEvent) => void): Promise<UnlistenFn> {
    return listen<TerminalDataEvent>("terminal:data", (e) => cb(e.payload));
  },

  onTerminalExit(cb: (ev: TerminalExitEvent) => void): Promise<UnlistenFn> {
    return listen<TerminalExitEvent>("terminal:exit", (e) => cb(e.payload));
  },

  setTrayBehavior(minimizeToTray: boolean, closeToTray: boolean): Promise<void> {
    return invoke<void>("set_tray_behavior", { minimizeToTray, closeToTray });
  },

  hideToTray(): Promise<void> {
    return invoke<void>("hide_to_tray");
  },

  showMainWindow(): Promise<void> {
    return invoke<void>("show_main_window");
  },

  setMaxButtonRect(x: number, y: number, w: number, h: number, visible: boolean): Promise<void> {
    return invoke<void>("set_max_button_rect", {
      x: Math.round(x),
      y: Math.round(y),
      w: Math.round(w),
      h: Math.round(h),
      visible,
    });
  },

  quitApp(): Promise<void> {
    return invoke<void>("quit_app");
  },

  historySaveSnapshot(params: {
    path: string;
    content: string;
    reason: string;
    minIntervalSecs: number;
    maxSnapshots: number;
    force: boolean;
  }): Promise<HistoryEntryMeta | null> {
    return invoke<HistoryEntryMeta | null>("history_save_snapshot", params);
  },

  historyList(path: string): Promise<HistoryEntryMeta[]> {
    return invoke<HistoryEntryMeta[]>("history_list", { path });
  },

  historyRead(path: string, id: string): Promise<string> {
    return invoke<string>("history_read", { path, id });
  },

  historyDeleteEntry(path: string, id: string): Promise<void> {
    return invoke<void>("history_delete_entry", { path, id });
  },

  historyStats(): Promise<HistoryStats> {
    return invoke<HistoryStats>("history_stats");
  },

  historyClearAll(): Promise<number> {
    return invoke<number>("history_clear_all");
  },

  listNoteTemplates(): Promise<NoteTemplateInfo[]> {
    return invoke<NoteTemplateInfo[]>("list_note_templates");
  },

  readNoteTemplate(fileName: string): Promise<string> {
    return invoke<string>("read_note_template", { fileName });
  },

  createNoteTemplate(name: string, content?: string | null): Promise<NoteTemplateInfo> {
    return invoke<NoteTemplateInfo>("create_note_template", {
      name,
      content: content ?? null,
    });
  },

  deleteNoteTemplate(fileName: string): Promise<void> {
    return invoke<void>("delete_note_template", { fileName });
  },

  openTemplatesDir(): Promise<string> {
    return invoke<string>("open_templates_dir");
  },

  fetchLatestGithubReleaseFallback(owner: string, repo: string): Promise<GithubReleaseFallback> {
    return invoke<GithubReleaseFallback>("fetch_latest_github_release_fallback", { owner, repo });
  },

  getUpdateRuntimeInfo(): Promise<UpdateRuntimeInfo> {
    return invoke<UpdateRuntimeInfo>("get_update_runtime_info");
  },

  downloadAndInstallUpdate(
    version: string,
    downloadUrl?: string | null,
    fileName?: string | null
  ): Promise<InstallUpdateResult> {
    return invoke<InstallUpdateResult>("download_and_install_update", {
      version,
      downloadUrl: downloadUrl ?? null,
      fileName: fileName ?? null,
    });
  },

  onUpdateProgress(cb: (ev: UpdateProgressEvent) => void): Promise<UnlistenFn> {
    return listen<UpdateProgressEvent>("update:progress", (e) => {
      if (e.payload) cb(e.payload);
    });
  },

  findNoteExclusiveImages(notePath: string, workspaceRoot: string): Promise<UnusedImageItem[]> {
    return invoke<UnusedImageItem[]>("find_note_exclusive_images", { notePath, workspaceRoot });
  },

  findWorkspaceUnusedImages(workspaceRoot: string): Promise<UnusedImageItem[]> {
    return invoke<UnusedImageItem[]>("find_workspace_unused_images", { workspaceRoot });
  },

  deletePathsToTrash(paths: string[]): Promise<number> {
    return invoke<number>("delete_paths_to_trash", { paths });
  },

  gitGetStatus(workspaceRoot: string): Promise<GitStatusResult> {
    return invoke<GitStatusResult>("git_get_status", { workspaceRoot });
  },

  gitDiffFile(workspaceRoot: string, relPath: string): Promise<GitFileDiff> {
    return invoke<GitFileDiff>("git_diff_file", { workspaceRoot, relPath });
  },

  gitCommitAll(workspaceRoot: string, message: string): Promise<string> {
    return invoke<string>("git_commit_all", { workspaceRoot, message });
  },

  gitPull(workspaceRoot: string): Promise<string> {
    return invoke<string>("git_pull", { workspaceRoot });
  },

  gitPush(workspaceRoot: string): Promise<string> {
    return invoke<string>("git_push", { workspaceRoot });
  },
};

export interface GitFileStatus {
  relPath: string;
  absPath: string;
  statusCode: "M" | "A" | "D" | "R" | "?" | "C" | string;
  xy: string;
  staged: boolean;
  conflict: boolean;
}

export interface GitStatusResult {
  gitAvailable: boolean;
  isRepo: boolean;
  repoRoot: string | null;
  branch: string | null;
  ahead: number;
  behind: number;
  files: GitFileStatus[];
}

export interface GitFileDiff {
  relPath: string;
  absPath: string;
  leftLabel: string;
  rightLabel: string;
  contentLeft: string;
  contentRight: string;
}
