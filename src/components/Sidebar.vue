<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import {
  FolderPlus,
  FilePlus,
  RefreshCw,
  Search,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  Plus,
  X,
  Trash2,
  Edit3,
  Copy,
  ExternalLink,
  GitCompare,
  Clock,
  Settings,
  PanelLeftClose,
  Pin,
  PinOff,
  Terminal,
  ChevronsDownUp,
  ChevronsUpDown,
  ArrowUp,
  ArrowDown,
  Check,
  ArrowDownAZ,
  ArrowDownZA,
  ClockArrowDown,
  ClockArrowUp,
  GripVertical,
  ImageDown,
  FolderTree,
  Folder,
  FolderOpen,
  FileUp,
  FileCode2,
  FileText,
  AlertTriangle,
  ImageOff,
  GitBranch,
} from "lucide-vue-next";
import FileTreeNode from "./FileTreeNode.vue";
import {
  ipc,
  isTauriRuntime,
  parseIpcError,
  type FileNode,
  type LineEnding,
  type NoteTemplateInfo,
  type SearchMatch,
  type UnusedImageItem,
} from "@/core/ipc/client";
import {
  NO_TEMPLATE_SENTINEL,
  folderNameFromDirPath,
  normalizeTemplateDirKey,
  renderNoteTemplate,
  resolveFolderTemplate,
} from "@/core/templates/noteTemplates";
import { rewriteLinksInMarkdown } from "@/core/markdown/wikilinks";
import {
  collectFolderJumpItems,
  getDefaultWorkspaceName,
  getParentPath,
  normalizePathKey,
  sortOrderLabel,
  useWorkspaceStore,
  type FolderJumpItem,
  type RemoteImageMode,
  type SortOrder,
  type WorkspaceEntry,
} from "@/stores/workspace";
import { useTabsStore } from "@/stores/tabs";
import { useSettingsStore } from "@/stores/settings";
import { useGitStore } from "@/stores/git";
import { useI18n } from "@/core/i18n";

const { t } = useI18n();

defineProps<{
  macosTrafficInset?: boolean;
}>();

const emit = defineEmits<{
  (e: "open-settings"): void;
  (e: "collapse-sidebar"): void;
  (e: "autohide-changed", enabled: boolean): void;
}>();

function toggleAutoHide(e: MouseEvent) {
  const next = !settings.state.sidebarAutoHide;
  settings.state.sidebarAutoHide = next;
  (e.currentTarget as HTMLElement | null)?.blur();
  emit("autohide-changed", next);
}

const wsStore = useWorkspaceStore();
const tabsStore = useTabsStore();
const settings = useSettingsStore();
const gitStore = useGitStore();

// Auto-probe Git status once per workspace when added/changed
watch(
  () => wsStore.workspaces.map((w) => `${w.id}:${w.rootPath}:${w.missing ? 1 : 0}`).join("|"),
  () => {
    const activeIds = new Set(wsStore.workspaces.map((w) => w.id));
    for (const id of Object.keys(gitStore.statuses)) {
      if (!activeIds.has(id)) gitStore.removeWorkspaceStatus(id);
    }
    for (const ws of wsStore.workspaces) {
      if (!ws.missing && !gitStore.getWorkspaceStatus(ws.id)) {
        gitStore.scheduleRefreshWorkspace(ws.id, ws.rootPath, 200);
      }
    }
  }
);

const showRecentView = ref(false);
const treeScrollRef = ref<HTMLDivElement | null>(null);

// Highlight the workspace associated with the active tab (note, HTML, image, or terminal)
const activeWorkspaceId = computed<string | null>(() => {
  const tab = tabsStore.activeTab;
  if (tab?.isExternal || tab?.isVirtual) return null;
  if (tab?.workspaceId) return tab.workspaceId;
  if (tab?.path) return wsStore.findWorkspaceForPath(tab.path)?.id ?? null;
  if (wsStore.selectedPath) return wsStore.findWorkspaceForPath(wsStore.selectedPath)?.id ?? null;
  return null;
});

function handleToggleCollapseAllTrees() {
  if (wsStore.hasAnyExpandedTree) {
    wsStore.collapseAllTrees();
  } else {
    wsStore.expandAllWorkspaces();
  }
}

// Pointer-based drag reorder for workspaces (reliable in Tauri WebView2)
const wsDragFromIdx = ref<number | null>(null);
const wsDragOverIdx = ref<number | null>(null);
const wsDragSide = ref<"before" | "after" | null>(null);
let pendingWsDrag: { idx: number; startY: number } | null = null;
let suppressNextWsClick = false;

function onWsHeaderMouseDown(idx: number, e: MouseEvent) {
  if (e.button !== 0 || wsStore.workspaces.length < 2) return;
  if ((e.target as HTMLElement | null)?.closest("button")) return;
  pendingWsDrag = { idx, startY: e.clientY };
  window.addEventListener("mousemove", onWsDragMove);
  window.addEventListener("mouseup", onWsDragEnd);
}

function onWsDragMove(e: MouseEvent) {
  if (!pendingWsDrag) return;
  if (wsDragFromIdx.value === null) {
    if (Math.abs(e.clientY - pendingWsDrag.startY) < 6) return;
    wsDragFromIdx.value = pendingWsDrag.idx;
    suppressNextWsClick = true;
    document.body.style.userSelect = "none";
  }

  const container = treeScrollRef.value;
  if (!container) return;
  const headers = Array.from(container.querySelectorAll<HTMLElement>("[data-ws-idx]"));
  wsDragOverIdx.value = null;
  wsDragSide.value = null;

  for (const el of headers) {
    const rect = el.getBoundingClientRect();
    if (e.clientY >= rect.top - 10 && e.clientY <= rect.bottom + 10) {
      const targetIdx = Number(el.dataset.wsIdx);
      wsDragOverIdx.value = targetIdx;
      wsDragSide.value = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
      break;
    }
  }
}

function onWsDragEnd() {
  window.removeEventListener("mousemove", onWsDragMove);
  window.removeEventListener("mouseup", onWsDragEnd);
  document.body.style.userSelect = "";

  const from = wsDragFromIdx.value;
  const over = wsDragOverIdx.value;
  const side = wsDragSide.value;
  pendingWsDrag = null;
  wsDragFromIdx.value = null;
  wsDragOverIdx.value = null;
  wsDragSide.value = null;

  if (from !== null && over !== null && side) {
    let target = side === "after" ? over + 1 : over;
    if (from < target) target -= 1;
    if (from !== target) {
      wsStore.moveWorkspace(from, target);
    }
  }
  setTimeout(() => {
    suppressNextWsClick = false;
  }, 40);
}

function handleWorkspaceHeaderClick(wsId: string) {
  if (suppressNextWsClick) {
    suppressNextWsClick = false;
    return;
  }
  wsStore.toggleWorkspaceCollapsed(wsId);
}

// Auto-follow active tab: scroll the revealed file row smoothly into view inside the sidebar
watch(
  () => wsStore.revealNonce,
  () => {
    const target = wsStore.selectedPath;
    if (!target || showRecentView.value) return;
    const key = wsStore.normalizeKey(target);
    void nextTick(() => {
      const container = treeScrollRef.value;
      if (!container) return;
      const rows = container.querySelectorAll<HTMLElement>("[data-node-path]");
      for (const row of rows) {
        if (row.dataset.nodePath === key) {
          row.scrollIntoView({ block: "nearest", behavior: "smooth" });
          break;
        }
      }
      scheduleStickyTreeUpdate();
    });
  }
);

// ===== 1) Sticky Parent Folders (Sticky Tree Scroll) =====
interface StickyTreeAncestor {
  kind: "workspace" | "folder";
  key: string;
  wsId?: string;
  path: string;
  name: string;
  depth: number;
}

const STICKY_ROW_H = 26;
const MAX_STICKY_ROWS = 4;
const stickyAncestors = ref<StickyTreeAncestor[]>([]);
let stickyRaf: number | null = null;

function computeStickyAncestors() {
  const container = treeScrollRef.value;
  if (!container || showRecentView.value || hasQuery.value) {
    if (stickyAncestors.value.length > 0) stickyAncestors.value = [];
    return;
  }

  const containerTop = container.getBoundingClientRect().top;
  const result: StickyTreeAncestor[] = [];

  const wsSections = container.querySelectorAll<HTMLElement>("[data-sticky-ws-id]");
  for (const sec of wsSections) {
    const secRect = sec.getBoundingClientRect();
    // Skip workspaces completely above or below the top region
    if (secRect.bottom <= containerTop + STICKY_ROW_H) continue;
    if (secRect.top > containerTop) break;

    const header = sec.querySelector<HTMLElement>(":scope > .workspace-header");
    if (!header) continue;
    const headerRect = header.getBoundingClientRect();
    if (headerRect.top >= containerTop - 2) continue;

    result.push({
      kind: "workspace",
      key: `ws::${sec.dataset.stickyWsId}`,
      wsId: sec.dataset.stickyWsId,
      path: sec.dataset.stickyWsPath || "",
      name: sec.dataset.stickyWsName || "",
      depth: 0,
    });

    // Only check currently expanded folders inside this workspace (O(expanded folders), never scans files!)
    const folderWrappers = sec.querySelectorAll<HTMLElement>("[data-sticky-folder-path]");
    for (const fw of folderWrappers) {
      const fwRect = fw.getBoundingClientRect();
      const offsetY = Math.min(result.length, MAX_STICKY_ROWS) * STICKY_ROW_H;
      if (fwRect.bottom <= containerTop + offsetY + STICKY_ROW_H * 0.65) continue;
      if (fwRect.top > containerTop + offsetY) continue;

      const row = fw.querySelector<HTMLElement>(":scope > .tree-row");
      if (!row) continue;
      const rowRect = row.getBoundingClientRect();
      if (rowRect.top < containerTop + offsetY - 2) {
        const path = fw.dataset.stickyFolderPath || "";
        result.push({
          kind: "folder",
          key: `dir::${path}`,
          path,
          name: fw.dataset.stickyFolderName || "",
          depth: Number(fw.dataset.stickyFolderDepth ?? 0) + 1,
        });
      }
    }
    break;
  }

  const capped =
    result.length > MAX_STICKY_ROWS
      ? [result[0], ...result.slice(result.length - (MAX_STICKY_ROWS - 1))]
      : result;

  const prev = stickyAncestors.value;
  if (
    prev.length !== capped.length ||
    prev.some((p, i) => p.key !== capped[i].key || p.name !== capped[i].name)
  ) {
    stickyAncestors.value = capped;
  }
}

function scheduleStickyTreeUpdate() {
  if (stickyRaf !== null) return;
  stickyRaf = requestAnimationFrame(() => {
    stickyRaf = null;
    computeStickyAncestors();
  });
}

function scrollTreeElementToTop(el: HTMLElement, topMargin = 6) {
  const container = treeScrollRef.value;
  if (!container) return;
  const cRect = container.getBoundingClientRect();
  const eRect = el.getBoundingClientRect();
  const targetTop = Math.max(0, container.scrollTop + (eRect.top - cRect.top) - topMargin);
  container.scrollTo({ top: targetTop, behavior: "smooth" });
}

function handleStickyAncestorClick(item: StickyTreeAncestor) {
  if (item.kind === "workspace" && item.wsId) {
    wsStore.toggleWorkspaceCollapsed(item.wsId);
    void nextTick(() => {
      computeStickyAncestors();
      const container = treeScrollRef.value;
      const sec = container?.querySelector<HTMLElement>(`[data-ws-header-id="${item.wsId}"]`);
      if (sec) scrollTreeElementToTop(sec, 4);
    });
    return;
  }

  // Folder click: collapse this giant folder immediately and scroll it cleanly into view so sibling folders appear right below!
  wsStore.toggleFolder(item.path);
  wsStore.selectedPath = item.path;
  const key = wsStore.normalizeKey(item.path);
  void nextTick(() => {
    computeStickyAncestors();
    const container = treeScrollRef.value;
    if (!container) return;
    const rows = container.querySelectorAll<HTMLElement>("[data-node-path]");
    for (const row of rows) {
      if (row.dataset.nodePath === key) {
        const margin = stickyAncestors.value.length * STICKY_ROW_H + 6;
        scrollTreeElementToTop(row, margin);
        break;
      }
    }
  });
}

watch(
  [() => wsStore.expandedFolders, () => wsStore.displayWorkspaces, showRecentView, () => wsStore.filterQuery],
  () => {
    void nextTick(() => scheduleStickyTreeUpdate());
  }
);

// ===== 2) Folder-Only Quick-Jump Popover =====
const folderJumpOpen = ref(false);
const folderJumpQuery = ref("");
const folderJumpActiveIdx = ref(0);
const collapseOthersOnJump = ref(true);
const folderJumpInputRef = ref<HTMLInputElement | null>(null);

const allJumpFolders = computed<FolderJumpItem[]>(() =>
  collectFolderJumpItems(wsStore.displayWorkspaces)
);

const filteredJumpFolders = computed<FolderJumpItem[]>(() => {
  const q = folderJumpQuery.value.trim().toLowerCase();
  if (!q) return allJumpFolders.value;
  return allJumpFolders.value.filter(
    (item) =>
      item.name.toLowerCase().includes(q) ||
      item.relPath.toLowerCase().includes(q) ||
      item.workspaceName.toLowerCase().includes(q)
  );
});

watch(filteredJumpFolders, (list) => {
  if (folderJumpActiveIdx.value >= list.length) {
    folderJumpActiveIdx.value = Math.max(0, list.length - 1);
  }
});

function openFolderJump() {
  if (wsStore.workspaces.length === 0) return;
  folderJumpOpen.value = true;
  folderJumpQuery.value = "";
  folderJumpActiveIdx.value = 0;
  void nextTick(() => {
    folderJumpInputRef.value?.focus();
  });
}

function toggleFolderJump() {
  if (folderJumpOpen.value) {
    closeFolderJump();
  } else {
    openFolderJump();
  }
}

function closeFolderJump() {
  folderJumpOpen.value = false;
}

function onFolderJumpKeydown(e: KeyboardEvent) {
  const list = filteredJumpFolders.value;
  if (e.key === "Escape") {
    e.preventDefault();
    closeFolderJump();
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    if (list.length > 0) folderJumpActiveIdx.value = (folderJumpActiveIdx.value + 1) % list.length;
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    if (list.length > 0) folderJumpActiveIdx.value = (folderJumpActiveIdx.value - 1 + list.length) % list.length;
  } else if (e.key === "Enter") {
    e.preventDefault();
    const target = list[folderJumpActiveIdx.value];
    if (target) handleSelectJumpFolder(target);
  }
}

function handleSelectJumpFolder(item: FolderJumpItem) {
  closeFolderJump();
  showRecentView.value = false;
  if (wsStore.filterQuery.trim()) {
    wsStore.filterQuery = "";
  }
  wsStore.jumpToFolder(item.workspaceId, item.path, {
    collapseOthers: collapseOthersOnJump.value,
  });

  const targetKey = wsStore.normalizeKey(item.path);
  void nextTick(() => {
    const container = treeScrollRef.value;
    if (!container) return;
    if (item.kind === "workspace") {
      const header = container.querySelector<HTMLElement>(`[data-ws-header-id="${item.workspaceId}"]`);
      if (header) scrollTreeElementToTop(header, 4);
    } else {
      const rows = container.querySelectorAll<HTMLElement>("[data-node-path]");
      for (const row of rows) {
        if (row.dataset.nodePath === targetKey) {
          scrollTreeElementToTop(row, 8);
          break;
        }
      }
    }
    setTimeout(() => scheduleStickyTreeUpdate(), 120);
  });
}

// Unified filter + full-text search options (driven directly by wsStore.filterQuery)
const searchCaseSensitive = ref(false);
const searchWholeWord = ref(false);
const searchUseRegex = ref(false);
const searchScope = ref<string>("all");
const searching = ref(false);
const searchResults = ref<SearchMatch[]>([]);
const searchMeta = ref({ scannedFiles: 0, truncated: false });
let searchDebounce: ReturnType<typeof setTimeout> | null = null;

const hasQuery = computed(() => wsStore.filterQuery.trim().length > 0);

const ctxMenu = reactive<{
  visible: boolean;
  x: number;
  y: number;
  node: FileNode | null;
  workspace: WorkspaceEntry | null;
}>({
  visible: false,
  x: 0,
  y: 0,
  node: null,
  workspace: null,
});

const promptModal = reactive<{
  open: boolean;
  mode: "newNote" | "newFolder" | "rename" | "renameWorkspace";
  title: string;
  hint: string;
  placeholder: string;
  value: string;
  targetPath: string;
  workspaceId: string;
  isFolder: boolean;
  selectedTemplate: string;
}>({
  open: false,
  mode: "newNote",
  title: "",
  hint: "",
  placeholder: "",
  value: "",
  targetPath: "",
  workspaceId: "",
  isFolder: false,
  selectedTemplate: "",
});

const availableTemplates = ref<NoteTemplateInfo[]>([]);

async function refreshAvailableTemplates() {
  if (!isTauriRuntime()) {
    availableTemplates.value = [];
    return;
  }
  try {
    availableTemplates.value = await ipc.listNoteTemplates();
  } catch {
    availableTemplates.value = [];
  }
}

const folderTemplateModal = reactive<{
  open: boolean;
  dirPath: string;
  dirLabel: string;
  value: string;
}>({
  open: false,
  dirPath: "",
  dirLabel: "",
  value: "",
});
const folderTplBackdropDown = ref(false);

function getExplicitFolderTemplate(dirPath: string): string {
  const targetKey = normalizeTemplateDirKey(dirPath);
  for (const [k, v] of Object.entries(settings.state.folderTemplates ?? {})) {
    if (normalizeTemplateDirKey(k) === targetKey) return v;
  }
  return "";
}

async function openFolderTemplateModal() {
  const dirPath = ctxMenu.node?.path ?? ctxMenu.workspace?.rootPath ?? "";
  const dirLabel = ctxMenu.node?.name ?? ctxMenu.workspace?.name ?? "";
  closeContextMenu();
  if (!dirPath) return;
  await refreshAvailableTemplates();
  folderTemplateModal.dirPath = dirPath;
  folderTemplateModal.dirLabel = dirLabel || folderNameFromDirPath(dirPath);
  folderTemplateModal.value = getExplicitFolderTemplate(dirPath);
  folderTemplateModal.open = true;
}

function saveFolderTemplateModal() {
  if (!folderTemplateModal.dirPath) return;
  const val = folderTemplateModal.value.trim();
  settings.setFolderTemplate(folderTemplateModal.dirPath, val ? val : null);
  folderTemplateModal.open = false;
  tabsStore.showToast(t("sidebar.folderTplSaved"));
}

interface PendingLinkUpdateEntry {
  notePath: string;
  noteName: string;
  count: number;
  updatedContent: string;
  encoding: string;
  hasBom: boolean;
  lineEnding: LineEnding;
  hash: string;
  openTabId: string | null;
}

const linkUpdateModal = reactive<{
  open: boolean;
  oldName: string;
  newName: string;
  workspaceId: string;
  totalCount: number;
  applying: boolean;
  entries: PendingLinkUpdateEntry[];
}>({
  open: false,
  oldName: "",
  newName: "",
  workspaceId: "",
  totalCount: 0,
  applying: false,
  entries: [],
});

const groupedSearchResults = computed(() => {
  const map = new Map<string, { fileName: string; path: string; workspaceId: string; items: SearchMatch[] }>();
  for (const m of searchResults.value) {
    let group = map.get(m.path);
    if (!group) {
      group = { fileName: m.fileName, path: m.path, workspaceId: m.workspaceId, items: [] };
      map.set(m.path, group);
    }
    group.items.push(m);
  }
  return Array.from(map.values());
});

const matchedFileCount = computed(() => {
  if (!hasQuery.value) return 0;
  let count = 0;
  const walk = (n: FileNode | null) => {
    if (!n) return;
    if (n.kind !== "folder") count++;
    if (n.children) n.children.forEach(walk);
  };
  for (const ws of wsStore.displayWorkspaces) walk(ws.tree);
  return count;
});

function focusGlobalSearch() {
  showRecentView.value = false;
  setTimeout(() => {
    const input = document.getElementById("folia-unified-search-input") as HTMLInputElement | null;
    input?.focus();
    input?.select();
  }, 30);
}

defineExpose({ focusGlobalSearch, openFolderJump });

watch(
  () => wsStore.filterQuery,
  () => {
    scheduleFullTextSearch();
  }
);

let searchReqSeq = 0;

function scheduleFullTextSearch() {
  if (searchDebounce) clearTimeout(searchDebounce);
  const q = wsStore.filterQuery.trim();
  if (!q) {
    searchReqSeq++;
    void ipc.cancelSearch().catch(() => {});
    searchResults.value = [];
    searchMeta.value = { scannedFiles: 0, truncated: false };
    searching.value = false;
    return;
  }
  searchDebounce = setTimeout(() => {
    void runFullTextSearch();
  }, 150);
}

async function runFullTextSearch() {
  const q = wsStore.filterQuery.trim();
  if (!q) return;
  const roots =
    searchScope.value === "all"
      ? wsStore.workspaces.map((w) => ({ workspaceId: w.id, rootPath: w.rootPath }))
      : wsStore.workspaces
          .filter((w) => w.id === searchScope.value)
          .map((w) => ({ workspaceId: w.id, rootPath: w.rootPath }));

  if (roots.length === 0) return;

  const seq = ++searchReqSeq;
  searching.value = true;
  try {
    const res = await ipc.searchFilesContent({
      roots,
      query: q,
      caseSensitive: searchCaseSensitive.value,
      wholeWord: searchWholeWord.value,
      useRegex: searchUseRegex.value,
      maxResults: 400,
    });
    if (seq === searchReqSeq && !res.cancelled) {
      searchResults.value = res.matches;
      searchMeta.value = { scannedFiles: res.scannedFiles, truncated: res.truncated };
    }
  } catch (err) {
    if (seq === searchReqSeq) {
      tabsStore.showToast(t("sidebar.searchFailed", { msg: parseIpcError(err).message }));
    }
  } finally {
    if (seq === searchReqSeq) {
      searching.value = false;
    }
  }
}

function clearSearch() {
  wsStore.filterQuery = "";
}

function cycleSortOrder() {
  const orders: SortOrder[] = ["name-asc", "name-desc", "mtime-desc", "mtime-asc"];
  const idx = orders.indexOf(wsStore.sortOrder);
  wsStore.sortOrder = orders[(idx + 1) % orders.length];
}

const sortLabel = computed(() => sortOrderLabel(wsStore.sortOrder));

const SORT_MENU_OPTIONS = computed<Array<{ value: SortOrder; label: string }>>(() => [
  { value: "name-asc", label: t("sort.nameAsc") },
  { value: "name-desc", label: t("sort.nameDesc") },
  { value: "mtime-desc", label: t("sort.mtimeDesc") },
  { value: "mtime-asc", label: t("sort.mtimeAsc") },
  { value: "manual", label: t("sort.manualHint") },
]);

const ctxIsWorkspaceRoot = computed(
  () =>
    Boolean(ctxMenu.workspace) &&
    (!ctxMenu.node ||
      wsStore.normalizeKey(ctxMenu.node.path) === wsStore.normalizeKey(ctxMenu.workspace!.rootPath))
);

const ctxIsFolder = computed(
  () => ctxIsWorkspaceRoot.value || ctxMenu.node?.kind === "folder"
);

const ctxExplicitSort = computed<SortOrder | null>(() => {
  if (!ctxIsFolder.value) return null;
  if (ctxIsWorkspaceRoot.value && ctxMenu.workspace) {
    const rawWs = wsStore.workspaces.find((w) => w.id === ctxMenu.workspace!.id);
    return rawWs?.sortOrder ?? null;
  }
  if (ctxMenu.node) {
    return wsStore.getFolderExplicitSort(ctxMenu.node.path) ?? null;
  }
  return null;
});

function handleSetContextSort(order: SortOrder | null) {
  if (ctxIsWorkspaceRoot.value && ctxMenu.workspace) {
    wsStore.setWorkspaceSortOrder(ctxMenu.workspace.id, order);
    tabsStore.showToast(
      order
        ? t("sort.wsSortChanged", { name: ctxMenu.workspace.name, label: sortOrderLabel(order) })
        : t("sort.wsSortReset", { name: ctxMenu.workspace.name })
    );
  } else if (ctxMenu.node && ctxMenu.node.kind === "folder") {
    wsStore.setFolderSortOrder(ctxMenu.node.path, order, ctxMenu.node.workspaceId);
    tabsStore.showToast(
      order
        ? t("sort.folderSortChanged", { name: ctxMenu.node.name, label: sortOrderLabel(order) })
        : t("sort.folderSortReset", { name: ctxMenu.node.name })
    );
  }
  closeContextMenu();
}

function handleNudgeContextNode(delta: -1 | 1) {
  const node = ctxMenu.node;
  closeContextMenu();
  if (!node) return;
  const moved = wsStore.nudgeNodeInParent(node.path, delta);
  if (!moved) {
    tabsStore.showToast(delta < 0 ? t("sidebar.alreadyAtTop") : t("sidebar.alreadyAtBottom"));
  }
}

function handleReorderSibling(payload: {
  srcPath: string;
  targetPath: string;
  position: "before" | "after";
}) {
  wsStore.reorderSiblingNode(payload.srcPath, payload.targetPath, payload.position);
}

function handleOpenFile(node: FileNode) {
  void tabsStore.openFile(node.path, { workspaceId: node.workspaceId });
}

const ctxMenuElRef = ref<HTMLDivElement | null>(null);
const wsSortPopoverRef = ref<HTMLDivElement | null>(null);
const wsSortPopover = reactive<{
  visible: boolean;
  x: number;
  y: number;
  workspace: WorkspaceEntry | null;
}>({
  visible: false,
  x: 0,
  y: 0,
  workspace: null,
});

function clampMenuToViewport(
  el: HTMLElement | null,
  rawX: number,
  rawY: number,
  target: { x: number; y: number }
) {
  if (!el) return;
  const margin = 8;
  const rect = el.getBoundingClientRect();
  const maxX = Math.max(margin, window.innerWidth - rect.width - margin);
  const maxY = Math.max(margin, window.innerHeight - rect.height - margin);
  target.x = Math.max(margin, Math.min(rawX, maxX));
  target.y = Math.max(margin, Math.min(rawY, maxY));
}

function openNodeContextMenu(payload: { event: MouseEvent; node: FileNode }) {
  wsSortPopover.visible = false;
  ctxMenu.visible = true;
  ctxMenu.x = Math.max(8, Math.min(payload.event.clientX, window.innerWidth - 244));
  ctxMenu.y = Math.max(8, payload.event.clientY);
  ctxMenu.node = payload.node;
  ctxMenu.workspace = wsStore.workspaces.find((w) => w.id === payload.node.workspaceId) ?? null;
  void nextTick(() => {
    clampMenuToViewport(ctxMenuElRef.value, payload.event.clientX, payload.event.clientY, ctxMenu);
  });
}

function openWorkspaceContextMenu(event: MouseEvent, ws: WorkspaceEntry) {
  event.preventDefault();
  wsSortPopover.visible = false;
  ctxMenu.visible = true;
  ctxMenu.x = Math.max(8, Math.min(event.clientX, window.innerWidth - 244));
  ctxMenu.y = Math.max(8, event.clientY);
  ctxMenu.node = ws.tree;
  ctxMenu.workspace = ws;
  void nextTick(() => {
    clampMenuToViewport(ctxMenuElRef.value, event.clientX, event.clientY, ctxMenu);
  });
}

function openWorkspaceSortPopover(event: MouseEvent, ws: WorkspaceEntry) {
  ctxMenu.visible = false;
  const btn = event.currentTarget as HTMLElement | null;
  const rect = btn?.getBoundingClientRect();
  const rawX = rect ? rect.left : event.clientX;
  const rawY = rect ? rect.bottom + 4 : event.clientY;
  wsSortPopover.workspace = ws;
  wsSortPopover.x = Math.max(8, rawX);
  wsSortPopover.y = Math.max(8, rawY);
  wsSortPopover.visible = true;
  void nextTick(() => {
    clampMenuToViewport(wsSortPopoverRef.value, rawX, rawY, wsSortPopover);
  });
}

function handleSetPopoverWorkspaceSort(order: SortOrder | null) {
  const ws = wsSortPopover.workspace;
  wsSortPopover.visible = false;
  if (!ws) return;
  wsStore.setWorkspaceSortOrder(ws.id, order);
  tabsStore.showToast(
    order
      ? t("sort.wsSortChanged", { name: ws.name, label: sortOrderLabel(order) })
      : t("sort.wsSortReset", { name: ws.name })
  );
}

async function handleRelocateWorkspace(ws: WorkspaceEntry) {
  const oldRootPath = ws.rootPath;
  const nextPath = await wsStore.relocateWorkspace(ws.id);
  if (nextPath) {
    tabsStore.handlePathRenamed(oldRootPath, nextPath);
    tabsStore.showToast(t("sidebar.wsRelocatedToast", { path: nextPath }));
  }
}

function closeContextMenu() {
  ctxMenu.visible = false;
}

function resolveTargetDir(): { dir: string; workspaceId: string } | null {
  if (ctxMenu.node) {
    const dir =
      ctxMenu.node.kind === "folder"
        ? ctxMenu.node.path
        : ctxMenu.node.path.replace(/[\\/][^\\/]+$/, "");
    return { dir, workspaceId: ctxMenu.node.workspaceId };
  }
  if (wsStore.selectedPath) {
    const ws = wsStore.findWorkspaceForPath(wsStore.selectedPath);
    if (ws) {
      const isDir = wsStore.allFiles.every(
        (f) => f.path.toLowerCase() !== wsStore.selectedPath!.toLowerCase()
      );
      const dir = isDir ? wsStore.selectedPath : wsStore.selectedPath.replace(/[\\/][^\\/]+$/, "");
      return { dir, workspaceId: ws.id };
    }
  }
  const first = wsStore.workspaces[0];
  return first ? { dir: first.rootPath, workspaceId: first.id } : null;
}

function workspaceHeaderTooltip(ws: WorkspaceEntry): string {
  const defaultName = getDefaultWorkspaceName(ws.rootPath);
  const aliasLine = ws.name !== defaultName ? `${t("sidebar.wsAliasPrefix", { name: ws.name })}\n` : "";
  return `${aliasLine}${t("sidebar.wsActualPathPrefix", { path: ws.rootPath })}\n${t("sidebar.wsHeaderHint")}`;
}

const promptInputRef = ref<HTMLInputElement | null>(null);
const promptBackdropDown = ref(false);
const linkBackdropDown = ref(false);

watch(
  () => promptModal.open,
  async (open) => {
    if (!open) return;
    await nextTick();
    const el = promptInputRef.value;
    if (!el) return;
    el.focus();
    const val = promptModal.value;
    if (!val) return;
    if (promptModal.mode === "rename" && !promptModal.isFolder) {
      const lastDot = val.lastIndexOf(".");
      if (lastDot > 0) {
        el.setSelectionRange(0, lastDot);
      } else {
        el.select();
      }
    } else {
      el.select();
    }
  }
);

function triggerRenameWorkspaceAlias() {
  const ws = ctxMenu.workspace;
  closeContextMenu();
  if (!ws) return;
  const defaultName = getDefaultWorkspaceName(ws.rootPath);
  promptModal.open = true;
  promptModal.mode = "renameWorkspace";
  promptModal.title = t("sidebar.promptAliasTitle");
  promptModal.hint = t("sidebar.promptAliasHint", { path: ws.rootPath, defaultName });
  promptModal.placeholder = defaultName;
  promptModal.value = ws.name;
  promptModal.targetPath = ws.rootPath;
  promptModal.workspaceId = ws.id;
  promptModal.isFolder = true;
}

async function handleCopyWorkspacePath() {
  const ws = ctxMenu.workspace;
  closeContextMenu();
  if (!ws) return;
  try {
    await navigator.clipboard.writeText(ws.rootPath);
    tabsStore.showToast(t("sidebar.copiedWsPath", { path: ws.rootPath }));
  } catch {
    tabsStore.showToast(t("sidebar.copyPathFailed"));
  }
}

function handleSetWorkspaceRemoteImgMode(mode: RemoteImageMode | null) {
  const ws = ctxMenu.workspace;
  closeContextMenu();
  if (!ws) return;
  wsStore.setWorkspaceRemoteImageMode(ws.id, mode);
  const modeLabel =
    mode === "auto"
      ? t("sidebar.ctxRemoteImgAuto")
      : mode === "manual"
        ? t("sidebar.ctxRemoteImgManual")
        : t("sidebar.ctxRemoteImgFollow");
  tabsStore.showToast(t("sidebar.wsRemoteImgUpdated", { name: ws.name, mode: modeLabel }));
}

function triggerNewNote(explicitDir?: string, explicitWsId?: string) {
  closeContextMenu();
  const target = explicitDir
    ? { dir: explicitDir, workspaceId: explicitWsId ?? "" }
    : resolveTargetDir();
  if (!target) {
    tabsStore.showToast(t("sidebar.needWorkspaceFirst"));
    return;
  }
  promptModal.open = true;
  promptModal.mode = "newNote";
  promptModal.title = t("sidebar.promptNewNoteTitle");
  promptModal.hint = "";
  promptModal.placeholder = t("sidebar.promptNewNotePlaceholder");
  promptModal.value = "";
  promptModal.targetPath = target.dir;
  promptModal.workspaceId = target.workspaceId;
  promptModal.isFolder = false;
  promptModal.selectedTemplate =
    resolveFolderTemplate(target.dir, settings.state.folderTemplates) ?? "";
  void refreshAvailableTemplates().then(() => {
    // If bound template was deleted from disk, fall back cleanly to blank
    if (
      promptModal.selectedTemplate &&
      !availableTemplates.value.some((tpl) => tpl.fileName === promptModal.selectedTemplate)
    ) {
      promptModal.selectedTemplate = "";
    }
  });
}

function triggerNewFolder(explicitDir?: string, explicitWsId?: string) {
  closeContextMenu();
  const target = explicitDir
    ? { dir: explicitDir, workspaceId: explicitWsId ?? "" }
    : resolveTargetDir();
  if (!target) {
    tabsStore.showToast(t("sidebar.needWorkspaceFirst"));
    return;
  }
  promptModal.open = true;
  promptModal.mode = "newFolder";
  promptModal.title = t("sidebar.promptNewFolderTitle");
  promptModal.hint = "";
  promptModal.placeholder = t("sidebar.promptNewFolderPlaceholder");
  promptModal.value = "";
  promptModal.targetPath = target.dir;
  promptModal.workspaceId = target.workspaceId;
  promptModal.isFolder = true;
}

function triggerRename() {
  const node = ctxMenu.node;
  closeContextMenu();
  if (!node) return;
  promptModal.open = true;
  promptModal.mode = "rename";
  promptModal.title = t("sidebar.promptRenameTitle");
  promptModal.hint = "";
  promptModal.placeholder = t("sidebar.promptRenamePlaceholder");
  promptModal.value = node.name;
  promptModal.targetPath = node.path;
  promptModal.workspaceId = node.workspaceId;
  promptModal.isFolder = node.kind === "folder";
}

async function checkReferencesAfterRename(oldPath: string, newPath: string, workspaceId: string) {
  const ws = wsStore.workspaces.find((w) => w.id === workspaceId) ?? wsStore.findWorkspaceForPath(newPath);
  if (!ws) return;

  const oldName = oldPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const newName = newPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  if (!oldName || !newName || oldName.toLowerCase() === newName.toLowerCase()) return;

  const oldStem = oldName.replace(/\.(md|markdown)$/i, "");
  if (!oldStem) return;

  const candidatePaths = new Map<string, string>();
  try {
    const res = await ipc.searchFilesContent({
      roots: [{ workspaceId: ws.id, rootPath: ws.rootPath }],
      query: oldStem,
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
      maxResults: 600,
    });
    for (const m of res.matches) {
      if (/\.(md|markdown)$/i.test(m.path)) {
        candidatePaths.set(wsStore.normalizeKey(m.path), m.path);
      }
    }
  } catch {
    // Fallback to checking open tabs only if search fails
  }

  for (const tab of tabsStore.allOpenTabs) {
    if (tab.kind === "markdown" && wsStore.findWorkspaceForPath(tab.path)?.id === ws.id) {
      candidatePaths.set(wsStore.normalizeKey(tab.path), tab.path);
    }
  }

  const entries: PendingLinkUpdateEntry[] = [];
  let totalCount = 0;

  for (const [normKey, notePath] of candidatePaths.entries()) {
    const openTab = tabsStore.allOpenTabs.find(
      (t) => t.kind === "markdown" && wsStore.normalizeKey(t.path) === normKey
    );
    try {
      let content: string;
      let encoding = "UTF-8";
      let hasBom = false;
      let lineEnding: LineEnding = "LF";
      let hash = "";

      if (openTab) {
        content = openTab.content;
        encoding = openTab.encoding;
        hasBom = openTab.hasBom;
        lineEnding = openTab.lineEnding;
        hash = openTab.hash;
      } else {
        const doc = await ipc.readFile(notePath);
        content = doc.content;
        encoding = doc.encoding;
        hasBom = doc.hasBom;
        lineEnding = doc.lineEnding;
        hash = doc.hash;
      }

      const rewritten = rewriteLinksInMarkdown(content, { notePath, oldPath, newPath });
      if (rewritten.count > 0) {
        totalCount += rewritten.count;
        entries.push({
          notePath,
          noteName: notePath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? notePath,
          count: rewritten.count,
          updatedContent: rewritten.updated,
          encoding,
          hasBom,
          lineEnding,
          hash,
          openTabId: openTab?.id ?? null,
        });
      }
    } catch {
      // Skip unreadable files
    }
  }

  if (entries.length > 0) {
    linkUpdateModal.oldName = oldName;
    linkUpdateModal.newName = newName;
    linkUpdateModal.workspaceId = ws.id;
    linkUpdateModal.totalCount = totalCount;
    linkUpdateModal.entries = entries;
    linkUpdateModal.applying = false;
    linkUpdateModal.open = true;
  }
}

async function confirmLinkUpdates() {
  if (linkUpdateModal.applying) return;
  linkUpdateModal.applying = true;
  let updatedFiles = 0;
  let updatedLinks = 0;

  try {
    for (const entry of linkUpdateModal.entries) {
      const openTab = entry.openTabId
        ? tabsStore.allOpenTabs.find((t) => t.id === entry.openTabId)
        : tabsStore.allOpenTabs.find(
            (t) => wsStore.normalizeKey(t.path) === wsStore.normalizeKey(entry.notePath)
          );
      if (openTab) {
        tabsStore.updateTabContent(openTab.id, entry.updatedContent);
        await tabsStore.saveTab(openTab.id, false, false);
        updatedFiles++;
        updatedLinks += entry.count;
      } else {
        await ipc.saveFile({
          path: entry.notePath,
          content: entry.updatedContent,
          encoding: entry.encoding,
          hasBom: entry.hasBom,
          lineEnding: entry.lineEnding,
          expectedHash: entry.hash,
          force: false,
        });
        updatedFiles++;
        updatedLinks += entry.count;
      }
    }
    if (linkUpdateModal.workspaceId) {
      await wsStore.refreshWorkspace(linkUpdateModal.workspaceId);
    }
    linkUpdateModal.open = false;
    tabsStore.showToast(t("sidebar.linkUpdateSuccess", { files: updatedFiles, links: updatedLinks }));
  } catch (err) {
    tabsStore.showToast(t("sidebar.linkUpdatePartialFail", { msg: parseIpcError(err).message }), 3500);
  } finally {
    linkUpdateModal.applying = false;
  }
}

async function submitPrompt() {
  const val = promptModal.value.trim();
  const { mode, targetPath, workspaceId, isFolder } = promptModal;
  if (mode === "renameWorkspace") {
    promptModal.open = false;
    wsStore.renameWorkspaceAlias(workspaceId, val);
    tabsStore.showToast(val ? t("sidebar.aliasSaved", { name: val }) : t("sidebar.aliasReset"));
    return;
  }
  if (!val) return;
  promptModal.open = false;

  try {
    if (mode === "newNote") {
      const noteTitle = val.replace(/\.md$/i, "");
      let initialContent = `# ${noteTitle}\n\n`;
      if (promptModal.selectedTemplate) {
        try {
          const rawTpl = await ipc.readNoteTemplate(promptModal.selectedTemplate);
          initialContent = renderNoteTemplate(rawTpl, {
            title: noteTitle,
            folder: folderNameFromDirPath(targetPath),
          });
        } catch (tplErr) {
          console.warn("[FoliaMD] failed to read note template:", tplErr);
        }
      }
      const created = await ipc.createFile(targetPath, val, initialContent);
      if (workspaceId) await wsStore.refreshWorkspace(workspaceId);
      await tabsStore.openFile(created, { workspaceId });
    } else if (mode === "newFolder") {
      await ipc.createFolder(targetPath, val);
      if (workspaceId) await wsStore.refreshWorkspace(workspaceId);
    } else if (mode === "rename") {
      const newPath = await ipc.renamePath(targetPath, val);
      wsStore.handlePathRenamed(targetPath, newPath);
      tabsStore.handlePathRenamed(targetPath, newPath);
      if (workspaceId) await wsStore.refreshWorkspace(workspaceId);
      tabsStore.showToast(t("sidebar.renameSuccess"));
      if (!isFolder) {
        void checkReferencesAfterRename(targetPath, newPath, workspaceId);
      }
    }
  } catch (err) {
    tabsStore.showToast(t("common.opFailed", { msg: parseIpcError(err).message }), 3500);
  }
}

async function handleCopyNode() {
  const node = ctxMenu.node;
  closeContextMenu();
  if (!node) return;
  const parentDir = node.path.replace(/[\\/][^\\/]+$/, "");
  try {
    await ipc.copyPath(node.path, parentDir);
    await wsStore.refreshWorkspace(node.workspaceId);
    tabsStore.showToast(t("sidebar.duplicated"));
  } catch (err) {
    tabsStore.showToast(t("sidebar.duplicateFailed", { msg: parseIpcError(err).message }));
  }
}

const imageCleanupBackdropDown = ref(false);
const imageCleanupModal = reactive<{
  open: boolean;
  mode: "delete-note" | "workspace-cleanup";
  workspaceId: string;
  workspaceName: string;
  noteNode: FileNode | null;
  items: UnusedImageItem[];
  selectedPaths: Set<string>;
  applying: boolean;
}>({
  open: false,
  mode: "workspace-cleanup",
  workspaceId: "",
  workspaceName: "",
  noteNode: null,
  items: [],
  selectedPaths: new Set<string>(),
  applying: false,
});

function formatImageSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

const cleanupSelectedCount = computed(() => imageCleanupModal.selectedPaths.size);
const cleanupSelectedBytes = computed(() =>
  imageCleanupModal.items.reduce(
    (sum, item) => (imageCleanupModal.selectedPaths.has(item.path) ? sum + item.sizeBytes : sum),
    0
  )
);

function toggleCleanupImage(path: string) {
  const next = new Set(imageCleanupModal.selectedPaths);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  imageCleanupModal.selectedPaths = next;
}

function toggleAllCleanupImages() {
  if (imageCleanupModal.selectedPaths.size === imageCleanupModal.items.length) {
    imageCleanupModal.selectedPaths = new Set();
  } else {
    imageCleanupModal.selectedPaths = new Set(imageCleanupModal.items.map((i) => i.path));
  }
}

async function handleCleanWorkspaceUnusedImages() {
  const ws = ctxMenu.workspace;
  closeContextMenu();
  if (!ws || !isTauriRuntime()) return;
  try {
    tabsStore.showToast(t("sidebar.scanningUnusedImages"), 1800);
    const items = await ipc.findWorkspaceUnusedImages(ws.rootPath);
    if (items.length === 0) {
      tabsStore.showToast(t("sidebar.noUnusedImages"), 2600);
      return;
    }
    imageCleanupModal.mode = "workspace-cleanup";
    imageCleanupModal.workspaceId = ws.id;
    imageCleanupModal.workspaceName = ws.name;
    imageCleanupModal.noteNode = null;
    imageCleanupModal.items = items;
    imageCleanupModal.selectedPaths = new Set(items.map((i) => i.path));
    imageCleanupModal.applying = false;
    imageCleanupModal.open = true;
  } catch (err) {
    tabsStore.showToast(t("sidebar.scanUnusedImagesFailed", { msg: parseIpcError(err).message }), 3500);
  }
}

async function confirmImageCleanup(includeImages: boolean) {
  if (imageCleanupModal.applying) return;
  imageCleanupModal.applying = true;
  try {
    const selected = includeImages ? Array.from(imageCleanupModal.selectedPaths) : [];
    if (imageCleanupModal.mode === "delete-note" && imageCleanupModal.noteNode) {
      const node = imageCleanupModal.noteNode;
      await ipc.deleteToTrash(node.path);
      tabsStore.handlePathDeleted(node.path);
      let imgCount = 0;
      if (selected.length > 0) {
        imgCount = await ipc.deletePathsToTrash(selected);
        for (const p of selected) tabsStore.handlePathDeleted(p);
      }
      await wsStore.refreshWorkspace(node.workspaceId);
      imageCleanupModal.open = false;
      tabsStore.showToast(
        imgCount > 0
          ? t("sidebar.movedToTrashWithImages", { name: node.name, count: imgCount })
          : t("sidebar.movedToTrash", { name: node.name }),
        3200
      );
    } else if (imageCleanupModal.mode === "workspace-cleanup") {
      if (selected.length === 0) {
        imageCleanupModal.open = false;
        return;
      }
      const deletedCount = await ipc.deletePathsToTrash(selected);
      for (const p of selected) tabsStore.handlePathDeleted(p);
      await wsStore.refreshWorkspace(imageCleanupModal.workspaceId);
      imageCleanupModal.open = false;
      tabsStore.showToast(t("sidebar.cleanedUnusedImages", { count: deletedCount }), 3200);
    }
  } catch (err) {
    tabsStore.showToast(t("sidebar.deleteFailed", { msg: parseIpcError(err).message }), 3500);
  } finally {
    imageCleanupModal.applying = false;
  }
}

async function handleDeleteNode() {
  const node = ctxMenu.node;
  const ws = ctxMenu.workspace;
  closeContextMenu();
  if (!node) return;

  // When deleting a Markdown note, check for exclusive (unshared) local images first
  if (node.kind === "markdown" && ws && isTauriRuntime()) {
    try {
      const exclusive = await ipc.findNoteExclusiveImages(node.path, ws.rootPath);
      if (exclusive.length > 0) {
        imageCleanupModal.mode = "delete-note";
        imageCleanupModal.workspaceId = ws.id;
        imageCleanupModal.workspaceName = ws.name;
        imageCleanupModal.noteNode = node;
        imageCleanupModal.items = exclusive;
        imageCleanupModal.selectedPaths = new Set(exclusive.map((i) => i.path));
        imageCleanupModal.applying = false;
        imageCleanupModal.open = true;
        return;
      }
    } catch {
      // Fallback to deleting only the note if scanning fails
    }
  }

  try {
    await ipc.deleteToTrash(node.path);
    tabsStore.handlePathDeleted(node.path);
    await wsStore.refreshWorkspace(node.workspaceId);
    tabsStore.showToast(t("sidebar.movedToTrash", { name: node.name }));
  } catch (err) {
    tabsStore.showToast(t("sidebar.deleteFailed", { msg: parseIpcError(err).message }));
  }
}

async function handleRevealInExplorer() {
  const targetPath = ctxMenu.node?.path ?? ctxMenu.workspace?.rootPath;
  closeContextMenu();
  if (!targetPath) return;
  try {
    await ipc.revealInFileManager(targetPath);
  } catch (err) {
    tabsStore.showToast(t("sidebar.openFailed", { msg: parseIpcError(err).message }));
  }
}

async function handleCompareWithActive() {
  const node = ctxMenu.node;
  closeContextMenu();
  if (!node || node.kind !== "markdown") return;
  const active = tabsStore.activeTab;
  if (!active || active.kind !== "markdown") {
    tabsStore.showToast(t("sidebar.needMarkdownForDiff"));
    return;
  }
  await tabsStore.openFilesDiff(active.path, node.path);
}

async function handleDropMove(payload: { srcPath: string; destDir: string }) {
  if (normalizePathKey(getParentPath(payload.srcPath)) === normalizePathKey(payload.destDir)) {
    return;
  }
  try {
    const newPath = await ipc.movePath(payload.srcPath, payload.destDir);
    wsStore.handlePathRenamed(payload.srcPath, newPath);
    tabsStore.handlePathRenamed(payload.srcPath, newPath);
    const destWs = wsStore.findWorkspaceForPath(payload.destDir);
    if (destWs && normalizePathKey(destWs.rootPath) !== normalizePathKey(payload.destDir)) {
      if (!wsStore.isFolderExpanded(payload.destDir)) {
        wsStore.toggleFolder(payload.destDir);
      }
    }
    await wsStore.refreshWorkspacesForPaths([payload.srcPath, payload.destDir]);
    tabsStore.showToast(t("sidebar.movedFile"));
  } catch (err) {
    tabsStore.showToast(t("sidebar.moveFailed", { msg: parseIpcError(err).message }), 3500);
  }
}

// ============================================================
// Pointer-based File/Folder Drag & Drop (bypasses HTML5 DnD conflicts
// with Tauri's onDragDropEvent on Windows WebView2 in both installed & portable builds)
// ============================================================
const nodeDragGhost = reactive<{
  active: boolean;
  x: number;
  y: number;
  name: string;
  isFolder: boolean;
  hint: string;
  invalid: boolean;
}>({
  active: false,
  x: 0,
  y: 0,
  name: "",
  isFolder: false,
  hint: "",
  invalid: false,
});
const nodeDropWsId = ref<string | null>(null);
const nodeDropStickyKey = ref<string | null>(null);

interface PendingNodeDrag {
  node: FileNode;
  startX: number;
  startY: number;
  started: boolean;
  action:
    | { kind: "move"; destDir: string }
    | { kind: "reorder"; targetPath: string; position: "before" | "after" }
    | null;
}
let pendingNodeDrag: PendingNodeDrag | null = null;
let autoExpandTimer: ReturnType<typeof setTimeout> | null = null;
let autoExpandTargetPath: string | null = null;
let autoScrollRaf: number | null = null;
let lastPointerX = 0;
let lastPointerY = 0;

function clearAutoExpandTimer() {
  if (autoExpandTimer !== null) {
    clearTimeout(autoExpandTimer);
    autoExpandTimer = null;
  }
  autoExpandTargetPath = null;
}

function stopAutoScroll() {
  if (autoScrollRaf !== null) {
    cancelAnimationFrame(autoScrollRaf);
    autoScrollRaf = null;
  }
}

function clearNodeDropHighlight() {
  wsStore.dropTargetPath = null;
  wsStore.dropTargetZone = null;
  nodeDropWsId.value = null;
  nodeDropStickyKey.value = null;
  nodeDragGhost.hint = "";
  nodeDragGhost.invalid = false;
  if (pendingNodeDrag) pendingNodeDrag.action = null;
}

function tickNodeDragAutoScroll() {
  if (!pendingNodeDrag?.started) {
    autoScrollRaf = null;
    return;
  }
  const container = treeScrollRef.value;
  if (container) {
    const rect = container.getBoundingClientRect();
    const edge = 34;
    let delta = 0;
    if (lastPointerY < rect.top + edge && lastPointerY >= rect.top - 16) {
      delta = -Math.ceil(((rect.top + edge - lastPointerY) / edge) * 9);
    } else if (lastPointerY > rect.bottom - edge && lastPointerY <= rect.bottom + 16) {
      delta = Math.ceil(((lastPointerY - (rect.bottom - edge)) / edge) * 9);
    }
    if (delta !== 0) {
      const prev = container.scrollTop;
      container.scrollTop += delta;
      if (container.scrollTop !== prev) {
        updateNodeDragTarget(lastPointerX, lastPointerY);
      }
    }
  }
  autoScrollRaf = requestAnimationFrame(tickNodeDragAutoScroll);
}

function scheduleAutoExpand(folderPath: string) {
  const key = normalizePathKey(folderPath);
  if (autoExpandTargetPath === key) return;
  clearAutoExpandTimer();
  if (wsStore.isFolderExpanded(folderPath)) return;
  autoExpandTargetPath = key;
  autoExpandTimer = setTimeout(() => {
    autoExpandTimer = null;
    if (!pendingNodeDrag?.started) return;
    if (!wsStore.isFolderExpanded(folderPath)) {
      wsStore.toggleFolder(folderPath);
    }
  }, 600);
}

function isInvalidMoveDest(srcPath: string, srcIsFolder: boolean, destDir: string): boolean {
  const srcKey = normalizePathKey(srcPath);
  const destKey = normalizePathKey(destDir);
  if (srcIsFolder && (destKey === srcKey || destKey.startsWith(`${srcKey}/`))) {
    return true;
  }
  return false;
}

function updateNodeDragTarget(clientX: number, clientY: number) {
  const drag = pendingNodeDrag;
  if (!drag || !drag.started) return;
  const srcPath = drag.node.path;
  const srcIsFolder = drag.node.kind === "folder";
  const srcKey = normalizePathKey(srcPath);
  const srcParentKey = normalizePathKey(getParentPath(srcPath));

  clearNodeDropHighlight();

  const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
  if (!el) {
    clearAutoExpandTimer();
    return;
  }

  // 1) Sticky ancestor row (workspace root or expanded parent folder)
  const stickyRow = el.closest(".tree-sticky-row[data-drop-dir]") as HTMLElement | null;
  if (stickyRow?.dataset.dropDir) {
    const destDir = stickyRow.dataset.dropDir;
    const destName = stickyRow.dataset.dropName || folderNameFromDirPath(destDir);
    if (isInvalidMoveDest(srcPath, srcIsFolder, destDir)) {
      nodeDragGhost.invalid = true;
      clearAutoExpandTimer();
      return;
    }
    if (normalizePathKey(destDir) === srcParentKey) {
      clearAutoExpandTimer();
      return;
    }
    nodeDropStickyKey.value = stickyRow.dataset.stickyKey ?? null;
    nodeDragGhost.hint = `→ ${destName}`;
    drag.action = { kind: "move", destDir };
    clearAutoExpandTimer();
    return;
  }

  // 2) Workspace root header (supports moving back to root & cross-workspace moves)
  const wsHeader = el.closest(".workspace-header[data-ws-header-id]") as HTMLElement | null;
  if (wsHeader?.dataset.wsHeaderId) {
    const ws = wsStore.workspaces.find((w) => w.id === wsHeader.dataset.wsHeaderId);
    if (!ws || ws.missing) {
      clearAutoExpandTimer();
      return;
    }
    if (isInvalidMoveDest(srcPath, srcIsFolder, ws.rootPath)) {
      nodeDragGhost.invalid = true;
      clearAutoExpandTimer();
      return;
    }
    if (normalizePathKey(ws.rootPath) === srcParentKey) {
      clearAutoExpandTimer();
      return;
    }
    nodeDropWsId.value = ws.id;
    nodeDragGhost.hint = `→ ${ws.name}`;
    drag.action = { kind: "move", destDir: ws.rootPath };
    clearAutoExpandTimer();
    return;
  }

  // 3) Tree node row (same-parent 3-zone reorder OR cross-folder/folder-inside move)
  const row = el.closest(".tree-row[data-raw-path]") as HTMLElement | null;
  if (!row?.dataset.rawPath) {
    clearAutoExpandTimer();
    return;
  }

  const targetPath = row.dataset.rawPath;
  const targetIsFolder = row.dataset.nodeKind === "folder";
  const targetKey = normalizePathKey(targetPath);

  if (targetKey === srcKey || (srcIsFolder && targetKey.startsWith(`${srcKey}/`))) {
    nodeDragGhost.invalid = true;
    clearAutoExpandTimer();
    return;
  }

  const targetParent = getParentPath(targetPath);
  const sameParent = normalizePathKey(targetParent) === srcParentKey;
  const rect = row.getBoundingClientRect();
  const relY = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5;

  if (sameParent) {
    if (targetIsFolder) {
      if (relY < 0.28) {
        wsStore.dropTargetPath = targetKey;
        wsStore.dropTargetZone = "before";
        drag.action = { kind: "reorder", targetPath, position: "before" };
        clearAutoExpandTimer();
        return;
      }
      if (relY > 0.72) {
        wsStore.dropTargetPath = targetKey;
        wsStore.dropTargetZone = "after";
        drag.action = { kind: "reorder", targetPath, position: "after" };
        clearAutoExpandTimer();
        return;
      }
      wsStore.dropTargetPath = targetKey;
      wsStore.dropTargetZone = "inside";
      nodeDragGhost.hint = `→ ${folderNameFromDirPath(targetPath)}`;
      drag.action = { kind: "move", destDir: targetPath };
      scheduleAutoExpand(targetPath);
      return;
    }

    const pos: "before" | "after" = relY < 0.5 ? "before" : "after";
    wsStore.dropTargetPath = targetKey;
    wsStore.dropTargetZone = pos;
    drag.action = { kind: "reorder", targetPath, position: pos };
    clearAutoExpandTimer();
    return;
  }

  // Different parent: drop on folder moves inside it; drop on file moves into its parent folder
  if (targetIsFolder) {
    wsStore.dropTargetPath = targetKey;
    wsStore.dropTargetZone = "inside";
    nodeDragGhost.hint = `→ ${folderNameFromDirPath(targetPath)}`;
    drag.action = { kind: "move", destDir: targetPath };
    scheduleAutoExpand(targetPath);
    return;
  }

  if (isInvalidMoveDest(srcPath, srcIsFolder, targetParent)) {
    nodeDragGhost.invalid = true;
    clearAutoExpandTimer();
    return;
  }
  const destKey = normalizePathKey(targetParent);
  const destWs = wsStore.workspaces.find(
    (w) => normalizePathKey(w.rootPath) === destKey
  );
  if (destWs) {
    nodeDropWsId.value = destWs.id;
    nodeDragGhost.hint = `→ ${destWs.name}`;
  } else {
    wsStore.dropTargetPath = destKey;
    wsStore.dropTargetZone = "inside";
    nodeDragGhost.hint = `→ ${folderNameFromDirPath(targetParent)}`;
  }
  drag.action = { kind: "move", destDir: targetParent };
  clearAutoExpandTimer();
}

function finishNodeDrag(cancelled: boolean) {
  window.removeEventListener("mousemove", onNodePointerDragMove);
  window.removeEventListener("mouseup", onNodePointerDragUp);
  window.removeEventListener("keydown", onNodePointerDragKeyDown);
  stopAutoScroll();
  clearAutoExpandTimer();

  const drag = pendingNodeDrag;
  pendingNodeDrag = null;
  const wasStarted = Boolean(drag?.started);
  const action = cancelled ? null : drag?.action ?? null;
  const srcPath = drag?.node.path ?? null;

  clearNodeDropHighlight();
  wsStore.draggingNodePath = null;
  nodeDragGhost.active = false;
  nodeDragGhost.name = "";
  nodeDragGhost.hint = "";
  nodeDragGhost.invalid = false;

  if (wasStarted) {
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    wsStore.lastNodeDragEndAt = Date.now();
  }

  if (srcPath && action) {
    if (action.kind === "reorder") {
      handleReorderSibling({
        srcPath,
        targetPath: action.targetPath,
        position: action.position,
      });
    } else if (action.kind === "move") {
      void handleDropMove({ srcPath, destDir: action.destDir });
    }
  }
}

function onNodePointerDragMove(e: MouseEvent) {
  const drag = pendingNodeDrag;
  if (!drag) return;
  lastPointerX = e.clientX;
  lastPointerY = e.clientY;
  if (!drag.started) {
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (dx * dx + dy * dy < 25) return; // 5px drag threshold
    drag.started = true;
    wsStore.draggingNodePath = drag.node.path;
    nodeDragGhost.active = true;
    nodeDragGhost.name = drag.node.name;
    nodeDragGhost.isFolder = drag.node.kind === "folder";
    document.body.style.userSelect = "none";
    document.body.style.cursor = "grabbing";
    if (autoScrollRaf === null) {
      autoScrollRaf = requestAnimationFrame(tickNodeDragAutoScroll);
    }
  }
  nodeDragGhost.x = e.clientX + 14;
  nodeDragGhost.y = e.clientY + 14;
  updateNodeDragTarget(e.clientX, e.clientY);
}

function onNodePointerDragUp() {
  finishNodeDrag(false);
}

function onNodePointerDragKeyDown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.preventDefault();
    finishNodeDrag(true);
  }
}

function onNodePointerDragStart(payload: { event: MouseEvent; node: FileNode }) {
  if (payload.event.button !== 0 || hasQuery.value) return;
  if (pendingNodeDrag) finishNodeDrag(true);
  pendingNodeDrag = {
    node: payload.node,
    startX: payload.event.clientX,
    startY: payload.event.clientY,
    started: false,
    action: null,
  };
  lastPointerX = payload.event.clientX;
  lastPointerY = payload.event.clientY;
  window.addEventListener("mousemove", onNodePointerDragMove);
  window.addEventListener("mouseup", onNodePointerDragUp);
  window.addEventListener("keydown", onNodePointerDragKeyDown);
}

onBeforeUnmount(() => {
  if (pendingNodeDrag) finishNodeDrag(true);
});
</script>

<template>
  <aside class="sidebar" @click="closeContextMenu">
    <!-- Native macOS traffic-light safe strip (window drag handle, hidden automatically in fullscreen) -->
    <div v-if="macosTrafficInset" class="macos-traffic-strip" data-tauri-drag-region />
    <!-- Obsidian-style compact top toolbar aligned with TabBar height (38px) -->
    <div class="sidebar-top-bar">
      <div class="toolbar-left">
        <button class="icon-btn" @click="triggerNewNote()" :data-tip="t('sidebar.newNoteTip')">
          <FilePlus :size="15" />
        </button>
        <button class="icon-btn" @click="triggerNewFolder()" :data-tip="t('sidebar.newFolderTip')">
          <FolderPlus :size="15" />
        </button>
        <button class="icon-btn" @click="cycleSortOrder" :data-tip="t('sort.globalTip', { label: sortLabel })">
          <ArrowDownAZ v-if="wsStore.sortOrder === 'name-asc'" :size="15" />
          <ArrowDownZA v-else-if="wsStore.sortOrder === 'name-desc'" :size="15" />
          <ClockArrowDown v-else-if="wsStore.sortOrder === 'mtime-desc'" :size="15" />
          <ClockArrowUp v-else-if="wsStore.sortOrder === 'mtime-asc'" :size="15" />
          <ArrowUpDown v-else :size="15" />
        </button>
        <button
          class="icon-btn"
          @click="handleToggleCollapseAllTrees"
          :data-tip="wsStore.hasAnyExpandedTree ? t('sidebar.collapseAllTip') : t('sidebar.expandAllTip')"
        >
          <ChevronsDownUp v-if="wsStore.hasAnyExpandedTree" :size="15" />
          <ChevronsUpDown v-else :size="15" />
        </button>
        <button
          v-if="wsStore.workspaces.length > 0"
          class="icon-btn"
          :class="{ active: folderJumpOpen }"
          @click.stop="toggleFolderJump"
          :data-tip="t('sidebar.folderJumpTip')"
        >
          <FolderTree :size="15" />
        </button>
        <button
          class="icon-btn"
          :class="{ active: showRecentView }"
          @click="showRecentView = !showRecentView; folderJumpOpen = false"
          :data-tip="t('sidebar.recentTip')"
        >
          <Clock :size="15" />
        </button>
      </div>
      <div class="sidebar-top-spacer" data-tauri-drag-region />
      <div class="toolbar-right">
        <button
          class="icon-btn"
          :class="{ active: settings.state.sidebarAutoHide }"
          @click="toggleAutoHide($event)"
          :data-tip="settings.state.sidebarAutoHide ? t('sidebar.autoHideOnTip') : t('sidebar.autoHideOffTip')"
        >
          <PinOff v-if="settings.state.sidebarAutoHide" :size="14" />
          <Pin v-else :size="14" />
        </button>
        <button class="icon-btn" @click="emit('collapse-sidebar')" :data-tip="t('sidebar.collapseSidebarTip')">
          <PanelLeftClose :size="15" />
        </button>
      </div>
    </div>

    <!-- Folder-Only Quick-Jump Popover -->
    <div v-if="folderJumpOpen" class="folder-jump-backdrop" @click="closeFolderJump" />
    <div v-if="folderJumpOpen" class="folder-jump-popover" @click.stop>
      <div class="fj-header">
        <span class="fj-title">
          <FolderTree :size="13" />
          <span>{{ t("sidebar.folderJumpTitle") }}</span>
          <span class="fj-total">{{ filteredJumpFolders.length }}</span>
        </span>
        <button class="icon-btn-xs" @click="closeFolderJump" :title="t('common.close')">
          <X :size="13" />
        </button>
      </div>
      <div class="fj-search-box">
        <Search :size="12" class="fj-search-ico" />
        <input
          ref="folderJumpInputRef"
          v-model="folderJumpQuery"
          type="text"
          class="fj-input"
          :placeholder="t('sidebar.folderJumpPlaceholder')"
          @keydown="onFolderJumpKeydown"
        />
        <button v-if="folderJumpQuery" class="icon-btn-xs" @click="folderJumpQuery = ''">
          <X :size="11" />
        </button>
      </div>
      <div class="fj-list">
        <div v-if="filteredJumpFolders.length === 0" class="fj-empty">
          {{ t("sidebar.folderJumpEmpty") }}
        </div>
        <div
          v-for="(item, idx) in filteredJumpFolders"
          :key="`${item.workspaceId}::${item.path}`"
          class="fj-item"
          :class="{
            'is-workspace': item.kind === 'workspace',
            'is-focused': idx === folderJumpActiveIdx,
            'is-current': wsStore.selectedPath && wsStore.normalizeKey(wsStore.selectedPath) === wsStore.normalizeKey(item.path),
          }"
          :style="
            folderJumpQuery.trim()
              ? undefined
              : { paddingLeft: `${Math.min(item.depth, 6) * 14 + 10}px` }
          "
          :title="item.path"
          @mouseenter="folderJumpActiveIdx = idx"
          @click="handleSelectJumpFolder(item)"
        >
          <FolderOpen v-if="item.kind === 'workspace'" :size="14" class="fj-ico is-ws" />
          <Folder v-else :size="14" class="fj-ico" />
          <div class="fj-name-wrap">
            <span class="fj-name">{{ item.name }}</span>
            <span v-if="folderJumpQuery.trim() && item.relPath" class="fj-subpath">
              {{ item.workspaceName }} / {{ item.relPath }}
            </span>
          </div>
          <span v-if="item.fileCount > 0" class="fj-count">{{ item.fileCount }}</span>
        </div>
      </div>
      <label class="fj-footer">
        <input v-model="collapseOthersOnJump" type="checkbox" />
        <span>{{ t("sidebar.folderJumpCollapseOthers") }}</span>
      </label>
    </div>

    <!-- Unified Filter + Full-Text Search Bar -->
    <div v-if="!showRecentView" class="unified-search-area">
      <div class="filter-box">
        <Search :size="13" class="filter-icon" />
        <input
          id="folia-unified-search-input"
          v-model="wsStore.filterQuery"
          type="text"
          :placeholder="t('sidebar.searchPlaceholder')"
          class="filter-input"
          @keydown.enter="runFullTextSearch"
          @keydown.esc="clearSearch"
        />
        <button v-if="hasQuery" class="icon-btn-xs" @click="clearSearch" :title="t('sidebar.clear')">
          <X :size="12" />
        </button>
      </div>

      <!-- Inline search options appear automatically when typing -->
      <div v-if="hasQuery" class="search-options">
        <button
          class="opt-chip"
          :class="{ active: searchCaseSensitive }"
          @click="searchCaseSensitive = !searchCaseSensitive; runFullTextSearch()"
          :data-tip="t('sidebar.caseSensitive')"
        >
          Aa
        </button>
        <button
          class="opt-chip"
          :class="{ active: searchWholeWord }"
          @click="searchWholeWord = !searchWholeWord; runFullTextSearch()"
          :data-tip="t('sidebar.wholeWord')"
        >
          \b
        </button>
        <button
          class="opt-chip"
          :class="{ active: searchUseRegex }"
          @click="searchUseRegex = !searchUseRegex; runFullTextSearch()"
          :data-tip="t('sidebar.regex')"
        >
          .*
        </button>
        <select v-model="searchScope" @change="runFullTextSearch" class="scope-select" :data-tip="t('sidebar.searchScopeTip')">
          <option value="all">{{ t("sidebar.allWorkspaces") }}</option>
          <option v-for="ws in wsStore.workspaces" :key="ws.id" :value="ws.id">
            {{ ws.name }}
          </option>
        </select>
      </div>
    </div>

    <!-- RECENT FILES VIEW (optional toggle via clock icon) -->
    <div v-if="showRecentView" class="tree-scroll recent-view">
      <div class="section-caption">
        <span>{{ t("sidebar.recentTitle") }}</span>
        <button class="link-mini" @click="showRecentView = false">{{ t("sidebar.backToTree") }}</button>
      </div>
      <div v-if="tabsStore.recentFiles.length === 0" class="empty-ws">
        <p>{{ t("sidebar.noRecent") }}</p>
      </div>
      <div
        v-for="item in tabsStore.recentFiles"
        :key="item.path"
        class="recent-row"
        @click="tabsStore.openFile(item.path, { workspaceId: item.workspaceId })"
        :title="item.path"
      >
        <div class="recent-name">{{ item.name }}</div>
        <div class="recent-path">{{ item.path }}</div>
      </div>
    </div>

    <!-- MAIN FILE TREE + UNIFIED SEARCH RESULTS -->
    <div v-else class="tree-scroll-container">
      <!-- Sticky Parent Folders Bar (click any sticky folder to immediately collapse it & reveal siblings) -->
      <div v-if="!hasQuery && stickyAncestors.length > 0" class="tree-sticky-bar">
        <div
          v-for="item in stickyAncestors"
          :key="item.key"
          class="tree-sticky-row"
          :class="{
            'is-ws': item.kind === 'workspace',
            'is-node-drop-target': nodeDropStickyKey === item.key,
          }"
          :data-sticky-key="item.key"
          :data-drop-dir="item.path"
          :data-drop-name="item.name"
          :style="{ paddingLeft: `${Math.min(item.depth, 4) * 12 + 8}px` }"
          :title="t('sidebar.stickyCollapseTip', { name: item.name })"
          @click="handleStickyAncestorClick(item)"
        >
          <ChevronDown :size="13" class="sticky-chevron" />
          <FolderOpen v-if="item.kind === 'folder'" :size="14" class="sticky-folder-ico" />
          <span class="sticky-name">{{ item.name }}</span>
          <span class="sticky-fold-pill">{{ t("sidebar.stickyCollapseBadge") }}</span>
        </div>
      </div>

      <div ref="treeScrollRef" class="tree-scroll" @scroll="scheduleStickyTreeUpdate">
        <div v-if="wsStore.workspaces.length === 0" class="empty-ws">
          <p>{{ t("sidebar.emptyWorkspaces") }}</p>
          <button class="primary-btn" @click="wsStore.pickAndAddWorkspace()">
            <Plus :size="15" /><span>{{ t("sidebar.openFolderBtn") }}</span>
          </button>
        </div>

        <template v-else>
          <!-- Filtered File Tree Section -->
          <div v-if="hasQuery" class="section-caption">
            <span>{{ t("sidebar.matchedFiles", { count: matchedFileCount }) }}</span>
          </div>

          <div
            v-for="(ws, wsIdx) in wsStore.displayWorkspaces"
            :key="ws.id"
            class="workspace-section"
            :data-sticky-ws-id="!ws.collapsed ? ws.id : undefined"
            :data-sticky-ws-name="!ws.collapsed ? ws.name : undefined"
            :data-sticky-ws-path="!ws.collapsed ? ws.rootPath : undefined"
          >
            <template v-if="!hasQuery || (ws.tree && ws.tree.children && ws.tree.children.length > 0)">
              <div
                class="workspace-header"
                :data-ws-idx="wsIdx"
                :data-ws-header-id="ws.id"
              :class="{
                'is-active-ws': activeWorkspaceId === ws.id,
                'ws-dragging': wsDragFromIdx === wsIdx,
                'ws-drop-before': wsDragOverIdx === wsIdx && wsDragSide === 'before',
                'ws-drop-after': wsDragOverIdx === wsIdx && wsDragSide === 'after',
                'is-node-drop-target': nodeDropWsId === ws.id,
              }"
              @mousedown="onWsHeaderMouseDown(wsIdx, $event)"
              @click="handleWorkspaceHeaderClick(ws.id)"
              @contextmenu="openWorkspaceContextMenu($event, ws)"
              :data-tip="workspaceHeaderTooltip(ws)"
            >
              <ChevronDown v-if="!ws.collapsed" :size="14" class="ws-chevron" />
              <ChevronRight v-else :size="14" class="ws-chevron" />
              <AlertTriangle v-if="ws.missing" :size="13" class="ws-missing-ico" />
              <span class="ws-name" :class="{ 'is-missing': ws.missing }">{{ ws.name }}</span>
              <button
                v-if="gitStore.isGitRepo(ws.id)"
                class="ws-git-pill"
                :class="{ 'is-dirty': (gitStore.getWorkspaceStatus(ws.id)?.files.length ?? 0) > 0 }"
                @click.stop="gitStore.openPanel(ws.id)"
                :data-tip="t('git.wsBadgeTip', { branch: gitStore.getWorkspaceStatus(ws.id)?.branch || 'HEAD', count: gitStore.getWorkspaceStatus(ws.id)?.files.length ?? 0 })"
              >
                <GitBranch :size="11" />
                <span>{{ (gitStore.getWorkspaceStatus(ws.id)?.files.length ?? 0) > 0 ? gitStore.getWorkspaceStatus(ws.id)?.files.length : (gitStore.getWorkspaceStatus(ws.id)?.branch || "git") }}</span>
              </button>
              <div class="ws-actions" @click.stop>
                <button
                  class="ws-action-btn"
                  @click="triggerNewNote(ws.rootPath, ws.id)"
                  :data-tip="t('sidebar.newNoteInWsTip')"
                >
                  <FilePlus :size="14" :stroke-width="2" />
                </button>
                <button
                  class="ws-action-btn"
                  @click="tabsStore.openTerminalForWorkspace(ws.id, ws.name, ws.rootPath)"
                  :data-tip="t('sidebar.openTerminalTip')"
                >
                  <Terminal :size="14" :stroke-width="2" />
                </button>
                <button
                  v-if="ws.sortOrder"
                  class="ws-action-btn is-sort-active"
                  @click="openWorkspaceSortPopover($event, ws)"
                  :data-tip="t('sort.wsSortTip', { label: sortOrderLabel(ws.sortOrder) })"
                >
                  <ArrowDownAZ v-if="ws.sortOrder === 'name-asc'" :size="14" :stroke-width="2" />
                  <ArrowDownZA v-else-if="ws.sortOrder === 'name-desc'" :size="14" :stroke-width="2" />
                  <ClockArrowDown v-else-if="ws.sortOrder === 'mtime-desc'" :size="14" :stroke-width="2" />
                  <ClockArrowUp v-else-if="ws.sortOrder === 'mtime-asc'" :size="14" :stroke-width="2" />
                  <GripVertical v-else :size="14" :stroke-width="2" />
                </button>
                <button
                  class="ws-action-btn danger"
                  @click="wsStore.removeWorkspace(ws.id)"
                  :data-tip="t('sidebar.removeWsTip')"
                >
                  <X :size="14" :stroke-width="2.1" />
                </button>
              </div>
            </div>

            <div v-if="!ws.collapsed && ws.missing" class="ws-missing-card">
              <div class="ws-missing-title">
                <AlertTriangle :size="13" />
                <span>{{ t("sidebar.wsMissingBanner") }}</span>
              </div>
              <div class="ws-missing-path" :title="ws.rootPath">{{ ws.rootPath }}</div>
              <div class="ws-missing-actions">
                <button class="ws-missing-btn primary" @click="handleRelocateWorkspace(ws)">
                  {{ t("sidebar.wsRelocateBtn") }}
                </button>
                <button class="ws-missing-btn" @click="wsStore.removeWorkspace(ws.id)">
                  {{ t("sidebar.wsRemoveBtn") }}
                </button>
              </div>
            </div>

            <div v-if="!ws.collapsed && ws.tree && ws.tree.children" class="workspace-tree">
              <FileTreeNode
                v-for="child in ws.tree.children"
                :key="child.path"
                :node="child"
                :depth="0"
                @open-file="handleOpenFile"
                @context-menu="openNodeContextMenu"
                @pointer-drag-start="onNodePointerDragStart"
              />
            </div>
          </template>
        </div>

        <!-- Inline Full-Text Search Matches (shown automatically when query is non-empty) -->
        <div v-if="hasQuery" class="content-matches-section">
          <div class="section-caption">
            <span v-if="searching">{{ t("sidebar.searchingText") }}</span>
            <span v-else>
              {{ t("sidebar.fullTextMatches", { count: searchResults.length, plus: searchMeta.truncated ? "+" : "" }) }}
            </span>
          </div>

          <div v-if="!searching && groupedSearchResults.length === 0" class="no-matches">
            {{ t("sidebar.noContentMatches") }}
          </div>

          <div
            v-for="group in groupedSearchResults"
            :key="group.path"
            class="search-file-group"
          >
            <div
              class="search-file-title"
              :title="group.path"
              @click="tabsStore.openFile(group.path, { workspaceId: group.workspaceId })"
            >
              <span class="search-file-name">{{ group.fileName }}</span>
              <span class="badge">{{ group.items.length }}</span>
            </div>
            <div
              v-for="(item, idx) in group.items"
              :key="idx"
              class="search-match-row"
              @click="tabsStore.openFile(item.path, { line: item.lineNumber, workspaceId: item.workspaceId })"
            >
              <span class="match-line-no">{{ item.lineNumber }}</span>
              <span class="match-snippet">{{ item.lineText }}</span>
            </div>
          </div>
        </div>
      </template>
      </div>
    </div>

    <!-- Bottom-left Obsidian-style Footer: Settings + Open External File + Add Folder -->
    <div class="sidebar-footer">
      <button class="footer-icon-btn" @click="emit('open-settings')" :data-tip="t('sidebar.settingsTip')">
        <Settings :size="16" />
      </button>
      <button
        class="footer-icon-btn"
        @click="tabsStore.pickAndOpenExternalFiles()"
        :data-tip="t('sidebar.openExternalFileTip')"
      >
        <FileUp :size="15" />
      </button>
      <button class="add-ws-btn" @click="wsStore.pickAndAddWorkspace()" :data-tip="t('sidebar.addWorkspaceTip')">
        <Plus :size="14" /><span>{{ t("sidebar.addWorkspaceBtn") }}</span>
      </button>
    </div>

    <Teleport to="body">
      <div
        v-if="nodeDragGhost.active"
        class="tree-drag-ghost"
        :class="{ 'is-invalid': nodeDragGhost.invalid }"
        :style="{ left: `${nodeDragGhost.x}px`, top: `${nodeDragGhost.y}px` }"
      >
        <Folder v-if="nodeDragGhost.isFolder" :size="14" class="ghost-ico is-folder" />
        <FileText v-else :size="14" class="ghost-ico" />
        <span class="ghost-name">{{ nodeDragGhost.name }}</span>
        <span v-if="nodeDragGhost.hint" class="ghost-hint">{{ nodeDragGhost.hint }}</span>
      </div>
    </Teleport>

    <!-- Context Menu & Prompt Dialog -->
    <Teleport to="body">
      <div v-if="ctxMenu.visible" class="ctx-backdrop" @click="closeContextMenu" @contextmenu.prevent="closeContextMenu">
        <div ref="ctxMenuElRef" class="ctx-menu" :style="{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }" @click.stop>
          <div
            v-if="ctxIsWorkspaceRoot && ctxMenu.workspace"
            class="ctx-path-box"
            @click="handleCopyWorkspacePath"
            :data-tip="t('sidebar.ctxActualPathTip')"
          >
            <div class="ctx-path-val">{{ ctxMenu.workspace.rootPath }}</div>
          </div>
          <button class="ctx-item" @click="triggerNewNote()"><FilePlus :size="14" /> {{ t("sidebar.ctxNewNote") }}</button>
          <button class="ctx-item" @click="triggerNewFolder()"><FolderPlus :size="14" /> {{ t("sidebar.ctxNewFolder") }}</button>
          <template v-if="ctxIsWorkspaceRoot && ctxMenu.workspace">
            <button class="ctx-item" @click="triggerRenameWorkspaceAlias()">
              <Edit3 :size="14" /> {{ t("sidebar.ctxSetAlias") }}
            </button>
            <button class="ctx-item" @click="handleCopyWorkspacePath()">
              <Copy :size="14" /> {{ t("sidebar.ctxCopyPath") }}
            </button>
            <button
              class="ctx-item"
              @click="tabsStore.openTerminalForWorkspace(ctxMenu.workspace.id, ctxMenu.workspace.name, ctxMenu.workspace.rootPath); closeContextMenu()"
            >
              <Terminal :size="14" /> {{ t("sidebar.ctxOpenTerminal") }}
            </button>
            <button
              class="ctx-item"
              @click="wsStore.refreshWorkspace(ctxMenu.workspace.id); if (gitStore.isGitRepo(ctxMenu.workspace.id)) gitStore.scheduleRefreshWorkspace(ctxMenu.workspace.id, ctxMenu.workspace.rootPath, 50); closeContextMenu()"
            >
              <RefreshCw :size="14" /> {{ t("sidebar.ctxRefreshWs") }}
            </button>
            <button
              v-if="gitStore.isGitRepo(ctxMenu.workspace.id)"
              class="ctx-item"
              @click="gitStore.openPanel(ctxMenu.workspace.id); closeContextMenu()"
            >
              <GitBranch :size="14" /> {{ t("git.ctxOpenPanel") }}
            </button>
            <div class="ctx-sep" />
            <div class="ctx-section-label">
              <ImageDown :size="12" />
              <span>{{ t("sidebar.ctxRemoteImgTitle") }}</span>
            </div>
            <button
              class="ctx-item ctx-sort-item"
              :class="{ 'is-checked': !ctxMenu.workspace.remoteImageMode }"
              @click="handleSetWorkspaceRemoteImgMode(null)"
            >
              <span class="ctx-check"><Check v-if="!ctxMenu.workspace.remoteImageMode" :size="13" /></span>
              <span>{{ t("sidebar.ctxRemoteImgFollow") }}</span>
            </button>
            <button
              class="ctx-item ctx-sort-item"
              :class="{ 'is-checked': ctxMenu.workspace.remoteImageMode === 'manual' }"
              @click="handleSetWorkspaceRemoteImgMode('manual')"
            >
              <span class="ctx-check"><Check v-if="ctxMenu.workspace.remoteImageMode === 'manual'" :size="13" /></span>
              <span>{{ t("sidebar.ctxRemoteImgManual") }}</span>
            </button>
            <button
              class="ctx-item ctx-sort-item"
              :class="{ 'is-checked': ctxMenu.workspace.remoteImageMode === 'auto' }"
              @click="handleSetWorkspaceRemoteImgMode('auto')"
            >
              <span class="ctx-check"><Check v-if="ctxMenu.workspace.remoteImageMode === 'auto'" :size="13" /></span>
              <span>{{ t("sidebar.ctxRemoteImgAuto") }}</span>
            </button>
          </template>
          <div class="ctx-sep" />
          <template v-if="ctxIsFolder">
            <button class="ctx-item" @click="openFolderTemplateModal()">
              <FileCode2 :size="14" /> {{ t("sidebar.ctxSetFolderTemplate") }}
            </button>
            <button v-if="ctxIsWorkspaceRoot" class="ctx-item" @click="handleCleanWorkspaceUnusedImages()">
              <ImageOff :size="14" /> {{ t("sidebar.ctxCleanUnusedImages") }}
            </button>
            <div class="ctx-sep" />
            <div class="ctx-section-label">
              <ArrowUpDown :size="12" />
              <span>{{ ctxIsWorkspaceRoot ? t("sort.wsSortTitle") : t("sort.folderSortTitle") }}</span>
            </div>
            <button
              class="ctx-item ctx-sort-item"
              :class="{ 'is-checked': ctxExplicitSort === null }"
              @click="handleSetContextSort(null)"
            >
              <span class="ctx-check"><Check v-if="ctxExplicitSort === null" :size="13" /></span>
              <span>{{ ctxIsWorkspaceRoot ? t("sort.followGlobal") : t("sort.followParent") }}</span>
            </button>
            <button
              v-for="opt in SORT_MENU_OPTIONS"
              :key="opt.value"
              class="ctx-item ctx-sort-item"
              :class="{ 'is-checked': ctxExplicitSort === opt.value }"
              @click="handleSetContextSort(opt.value)"
            >
              <span class="ctx-check"><Check v-if="ctxExplicitSort === opt.value" :size="13" /></span>
              <span>{{ opt.label }}</span>
            </button>
            <div class="ctx-sep" />
          </template>
          <template v-if="ctxMenu.node && !ctxIsWorkspaceRoot">
            <button class="ctx-item" @click="handleNudgeContextNode(-1)"><ArrowUp :size="14" /> {{ t("sidebar.ctxMoveUp") }}</button>
            <button class="ctx-item" @click="handleNudgeContextNode(1)"><ArrowDown :size="14" /> {{ t("sidebar.ctxMoveDown") }}</button>
            <div class="ctx-sep" />
            <button class="ctx-item" @click="triggerRename()"><Edit3 :size="14" /> {{ t("sidebar.ctxRename") }}</button>
            <button class="ctx-item" @click="handleCopyNode()"><Copy :size="14" /> {{ t("sidebar.ctxDuplicate") }}</button>
            <button v-if="ctxMenu.node.kind === 'markdown'" class="ctx-item" @click="handleCompareWithActive()"><GitCompare :size="14" /> {{ t("sidebar.ctxDiffActive") }}</button>
          </template>
          <button class="ctx-item" @click="handleRevealInExplorer()"><ExternalLink :size="14" /> {{ t("sidebar.ctxRevealExplorer") }}</button>
          <template v-if="ctxMenu.node && !ctxIsWorkspaceRoot">
            <div class="ctx-sep" />
            <button class="ctx-item danger" @click="handleDeleteNode()"><Trash2 :size="14" /> {{ t("sidebar.ctxDeleteTrash") }}</button>
          </template>
        </div>
      </div>

      <!-- Compact Workspace Independent Sort Popover -->
      <div
        v-if="wsSortPopover.visible && wsSortPopover.workspace"
        class="ctx-backdrop"
        @click="wsSortPopover.visible = false"
        @contextmenu.prevent="wsSortPopover.visible = false"
      >
        <div
          ref="wsSortPopoverRef"
          class="ctx-menu ws-sort-popover"
          :style="{ left: `${wsSortPopover.x}px`, top: `${wsSortPopover.y}px` }"
          @click.stop
        >
          <div class="ctx-section-label">
            <ArrowUpDown :size="12" />
            <span>{{ t("sort.wsSortTitle") }}</span>
          </div>
          <button
            class="ctx-item ctx-sort-item"
            :class="{ 'is-checked': !wsSortPopover.workspace.sortOrder }"
            @click="handleSetPopoverWorkspaceSort(null)"
          >
            <span class="ctx-check"><Check v-if="!wsSortPopover.workspace.sortOrder" :size="13" /></span>
            <span>{{ t("sort.followGlobal") }}</span>
          </button>
          <button
            v-for="opt in SORT_MENU_OPTIONS"
            :key="opt.value"
            class="ctx-item ctx-sort-item"
            :class="{ 'is-checked': wsSortPopover.workspace.sortOrder === opt.value }"
            @click="handleSetPopoverWorkspaceSort(opt.value)"
          >
            <span class="ctx-check"><Check v-if="wsSortPopover.workspace.sortOrder === opt.value" :size="13" /></span>
            <span>{{ opt.label }}</span>
          </button>
        </div>
      </div>

      <div
        v-if="promptModal.open"
        class="modal-backdrop"
        @mousedown="promptBackdropDown = $event.target === $event.currentTarget"
        @mouseup="if (promptBackdropDown && $event.target === $event.currentTarget) promptModal.open = false; promptBackdropDown = false"
      >
        <div class="prompt-dialog">
          <h3>{{ promptModal.title }}</h3>
          <p v-if="promptModal.hint" class="prompt-hint">{{ promptModal.hint }}</p>
          <input
            ref="promptInputRef"
            v-model="promptModal.value"
            :placeholder="promptModal.placeholder"
            autofocus
            @keydown.enter="submitPrompt"
            @keydown.esc="promptModal.open = false"
            class="prompt-input"
          />
          <div v-if="promptModal.mode === 'newNote'" class="prompt-tpl-row">
            <span class="prompt-tpl-label">{{ t("sidebar.newNoteTemplateLabel") }}</span>
            <select v-model="promptModal.selectedTemplate" class="prompt-select">
              <option value="">{{ t("sidebar.newNoteTemplateBlank") }}</option>
              <option v-for="tpl in availableTemplates" :key="tpl.fileName" :value="tpl.fileName">
                {{ tpl.name }}
              </option>
            </select>
          </div>
          <div class="prompt-actions">
            <button class="btn-ghost" @click="promptModal.open = false">{{ t("common.cancel") }}</button>
            <button class="primary-btn" @click="submitPrompt">{{ t("common.confirm") }}</button>
          </div>
        </div>
      </div>

      <!-- Folder Default Note Template Modal -->
      <div
        v-if="folderTemplateModal.open"
        class="modal-backdrop"
        @mousedown="folderTplBackdropDown = $event.target === $event.currentTarget"
        @mouseup="if (folderTplBackdropDown && $event.target === $event.currentTarget) folderTemplateModal.open = false; folderTplBackdropDown = false"
      >
        <div class="prompt-dialog">
          <h3>{{ t("sidebar.folderTplModalTitle") }}</h3>
          <p class="prompt-hint">{{ folderTemplateModal.dirLabel }} ({{ folderTemplateModal.dirPath }})</p>
          <select v-model="folderTemplateModal.value" class="prompt-select full-width">
            <option value="">{{ t("sidebar.folderTplInherit") }}</option>
            <option :value="NO_TEMPLATE_SENTINEL">{{ t("sidebar.folderTplDisable") }}</option>
            <option v-for="tpl in availableTemplates" :key="tpl.fileName" :value="tpl.fileName">
              {{ tpl.name }}
            </option>
          </select>
          <p v-if="availableTemplates.length === 0" class="prompt-hint" style="margin-top: 8px">
            {{ t("sidebar.folderTplEmptyHint") }}
          </p>
          <div class="prompt-actions">
            <button
              class="btn-ghost"
              style="margin-right: auto"
              @click="folderTemplateModal.open = false; emit('open-settings')"
            >
              {{ t("sidebar.manageTemplatesBtn") }}
            </button>
            <button class="btn-ghost" @click="folderTemplateModal.open = false">{{ t("common.cancel") }}</button>
            <button class="primary-btn" @click="saveFolderTemplateModal">{{ t("common.confirm") }}</button>
          </div>
        </div>
      </div>

      <div
        v-if="linkUpdateModal.open"
        class="modal-backdrop"
        @mousedown="linkBackdropDown = $event.target === $event.currentTarget"
        @mouseup="if (linkBackdropDown && $event.target === $event.currentTarget && !linkUpdateModal.applying) linkUpdateModal.open = false; linkBackdropDown = false"
      >
        <div class="prompt-dialog link-update-dialog">
          <h3>{{ t("sidebar.linkUpdateTitle") }}</h3>
          <p class="link-update-desc">
            {{
              t("sidebar.linkUpdateDesc", {
                files: linkUpdateModal.entries.length,
                links: linkUpdateModal.totalCount,
                oldName: linkUpdateModal.oldName,
                newName: linkUpdateModal.newName,
              })
            }}
          </p>
          <div class="link-update-list">
            <div v-for="item in linkUpdateModal.entries" :key="item.notePath" class="link-update-row" :title="item.notePath">
              <span class="link-update-name">{{ item.noteName }}</span>
              <span class="badge">{{ t("sidebar.linkUpdateCount", { count: item.count }) }}</span>
            </div>
          </div>
          <div class="prompt-actions">
            <button class="btn-ghost" :disabled="linkUpdateModal.applying" @click="linkUpdateModal.open = false">{{ t("sidebar.linkUpdateKeep") }}</button>
            <button class="primary-btn" :disabled="linkUpdateModal.applying" @click="confirmLinkUpdates">
              {{ linkUpdateModal.applying ? t("sidebar.linkUpdateApplying") : t("sidebar.linkUpdateConfirm", { count: linkUpdateModal.totalCount }) }}
            </button>
          </div>
        </div>
      </div>

      <div
        v-if="imageCleanupModal.open"
        class="modal-backdrop"
        @mousedown="imageCleanupBackdropDown = $event.target === $event.currentTarget"
        @mouseup="if (imageCleanupBackdropDown && $event.target === $event.currentTarget && !imageCleanupModal.applying) imageCleanupModal.open = false; imageCleanupBackdropDown = false"
      >
        <div class="prompt-dialog link-update-dialog">
          <h3>
            {{
              imageCleanupModal.mode === "delete-note"
                ? t("sidebar.deleteNoteImagesTitle")
                : t("sidebar.unusedImagesTitle", { name: imageCleanupModal.workspaceName })
            }}
          </h3>
          <p class="link-update-desc">
            {{
              imageCleanupModal.mode === "delete-note"
                ? t("sidebar.deleteNoteImagesDesc", {
                    name: imageCleanupModal.noteNode?.name ?? "",
                    count: imageCleanupModal.items.length,
                  })
                : t("sidebar.unusedImagesDesc", {
                    count: imageCleanupModal.items.length,
                    size: formatImageSize(cleanupSelectedBytes),
                  })
            }}
          </p>
          <div class="img-clean-toolbar">
            <label class="img-clean-select-all">
              <input
                type="checkbox"
                :checked="cleanupSelectedCount === imageCleanupModal.items.length && imageCleanupModal.items.length > 0"
                @change="toggleAllCleanupImages"
              />
              <span>{{ t("sidebar.unusedImagesSelectAll", { selected: cleanupSelectedCount, total: imageCleanupModal.items.length }) }}</span>
            </label>
            <span class="img-clean-total-size">{{ formatImageSize(cleanupSelectedBytes) }}</span>
          </div>
          <div class="link-update-list">
            <label
              v-for="item in imageCleanupModal.items"
              :key="item.path"
              class="link-update-row img-clean-row"
              :title="item.path"
            >
              <input
                type="checkbox"
                :checked="imageCleanupModal.selectedPaths.has(item.path)"
                @change="toggleCleanupImage(item.path)"
              />
              <span class="link-update-name">{{ item.relativePath }}</span>
              <span class="badge">{{ formatImageSize(item.sizeBytes) }}</span>
            </label>
          </div>
          <div class="prompt-actions">
            <button class="btn-ghost" :disabled="imageCleanupModal.applying" @click="imageCleanupModal.open = false">
              {{ t("common.cancel") }}
            </button>
            <button
              v-if="imageCleanupModal.mode === 'delete-note'"
              class="btn-ghost"
              :disabled="imageCleanupModal.applying"
              @click="confirmImageCleanup(false)"
            >
              {{ t("sidebar.deleteNoteOnlyBtn") }}
            </button>
            <button
              class="primary-btn danger-btn"
              :disabled="imageCleanupModal.applying || (imageCleanupModal.mode === 'workspace-cleanup' && cleanupSelectedCount === 0)"
              @click="confirmImageCleanup(true)"
            >
              {{
                imageCleanupModal.mode === "delete-note"
                  ? t("sidebar.deleteNoteAndImagesBtn", { count: cleanupSelectedCount })
                  : t("sidebar.cleanSelectedImagesBtn", { count: cleanupSelectedCount })
              }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </aside>
</template>

<style scoped>
.sidebar {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-sidebar);
  border-right: 1px solid var(--sidebar-border);
  color: var(--sidebar-text);
  overflow: hidden;
  user-select: none;
  position: relative;
}

.macos-traffic-strip {
  height: 30px;
  flex-shrink: 0;
  width: 100%;
  user-select: none;
}

.sidebar-top-bar {
  height: 38px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px;
  border-bottom: 1px solid var(--sidebar-border);
}

.toolbar-left,
.toolbar-right {
  display: flex;
  align-items: center;
  gap: 2px;
}
.sidebar-top-spacer {
  flex: 1;
  height: 100%;
  min-width: 8px;
}

.unified-search-area {
  padding: 8px 8px 6px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.filter-box {
  display: flex;
  align-items: center;
  gap: 6px;
  background: var(--bg-surface);
  border: 1px solid var(--sidebar-border);
  border-radius: var(--radius-sm);
  padding: 0 8px;
  height: 30px;
}
.filter-box:focus-within {
  border-color: var(--accent);
}
.filter-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}
.filter-input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  font-size: 12.5px;
  color: var(--text-primary);
  min-width: 0;
}

.search-options {
  display: flex;
  align-items: center;
  gap: 5px;
}
.opt-chip {
  height: 27px;
  min-width: 32px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border: 1px solid var(--sidebar-border);
  background: var(--bg-surface);
  border-radius: var(--radius-sm);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  color: var(--sidebar-text-muted);
  transition: background 0.12s, border-color 0.12s, color 0.12s;
}
.opt-chip:hover {
  background: var(--sidebar-hover);
  color: var(--sidebar-text);
}
.opt-chip.active {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}
.scope-select {
  flex: 1;
  height: 27px;
  font-size: 12.5px;
  background: var(--bg-surface);
  color: var(--text-primary);
  border: 1px solid var(--sidebar-border);
  border-radius: var(--radius-sm);
  padding: 0 7px;
  min-width: 0;
  cursor: pointer;
  outline: none;
  transition: border-color 0.12s;
}
.scope-select:focus {
  border-color: var(--accent);
}

.icon-btn,
.icon-btn-xs {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--sidebar-text-muted);
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}
.icon-btn {
  width: 28px;
  height: 26px;
}
.icon-btn.active {
  background: var(--sidebar-active);
  color: var(--accent);
}
.icon-btn-xs {
  width: 22px;
  height: 22px;
}
.icon-btn:hover,
.icon-btn-xs:hover {
  background: var(--sidebar-hover);
  color: var(--sidebar-text);
}

.spin {
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.tree-scroll-container {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
}
.tree-sticky-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 10;
  background: var(--bg-sidebar);
  border-bottom: 1px solid var(--sidebar-border);
  box-shadow: 0 4px 10px -4px rgba(0, 0, 0, 0.22);
  padding: 2px 0;
}
.tree-sticky-row {
  height: 26px;
  display: flex;
  align-items: center;
  gap: 5px;
  padding-right: 8px;
  cursor: pointer;
  font-size: 12.5px;
  color: var(--sidebar-text);
  transition: background 0.12s ease;
}
.tree-sticky-row.is-ws {
  font-size: 12px;
  font-weight: 700;
  color: var(--sidebar-text-muted);
}
.tree-sticky-row:hover {
  background: var(--sidebar-hover);
  color: var(--sidebar-text);
}
.sticky-chevron {
  color: var(--sidebar-text-muted);
  flex-shrink: 0;
}
.sticky-folder-ico {
  color: var(--accent);
  flex-shrink: 0;
  opacity: 0.9;
}
.sticky-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sticky-fold-pill {
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--sidebar-active);
  color: var(--sidebar-text-muted);
  opacity: 0;
  transition: opacity 0.12s ease, color 0.12s ease;
}
.tree-sticky-row:hover .sticky-fold-pill {
  opacity: 1;
  color: var(--accent);
}

/* Folder-Only Quick-Jump Popover */
.folder-jump-backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
}
.folder-jump-popover {
  position: absolute;
  top: 42px;
  left: 6px;
  right: 6px;
  z-index: 45;
  background: var(--bg-base);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  color: var(--text-primary);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.fj-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 10px 6px;
  border-bottom: 1px solid var(--border-color);
}
.fj-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}
.fj-total {
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 6px;
  border-radius: var(--radius-pill);
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  color: var(--text-muted);
}
.fj-search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 7px 8px 6px;
  padding: 0 8px;
  height: 28px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
}
.fj-search-box:focus-within {
  border-color: var(--accent);
}
.fj-search-ico {
  color: var(--text-muted);
  flex-shrink: 0;
}
.fj-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  font-size: 12px;
  color: var(--text-primary);
}
.fj-list {
  max-height: min(360px, 56vh);
  overflow-y: auto;
  padding: 2px 4px 6px;
}
.fj-empty {
  padding: 18px 10px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}
.fj-item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 3px 8px 3px 10px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  font-size: 12.5px;
  color: var(--text-primary);
  transition: background 0.1s ease;
}
.fj-item.is-workspace {
  font-weight: 600;
  margin-top: 2px;
}
.fj-item.is-focused,
.fj-item:hover {
  background: var(--bg-hover);
}
.fj-item.is-current {
  background: var(--accent-soft);
  color: var(--accent);
}
.fj-ico {
  flex-shrink: 0;
  color: var(--text-muted);
}
.fj-ico.is-ws,
.fj-item.is-current .fj-ico {
  color: var(--accent);
}
.fj-name-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.fj-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fj-subpath {
  font-size: 10.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fj-count {
  flex-shrink: 0;
  font-size: 10.5px;
  color: var(--text-muted);
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-pill);
  padding: 0 6px;
  line-height: 1.5;
}
.fj-footer {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border-top: 1px solid var(--border-color);
  font-size: 11.5px;
  color: var(--text-secondary);
  cursor: pointer;
  background: var(--bg-surface);
}
.fj-footer input {
  accent-color: var(--accent);
  cursor: pointer;
}

.tree-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-bottom: 12px;
}

.section-caption {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--sidebar-text-muted);
  letter-spacing: 0.02em;
}
.link-mini {
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 11.5px;
  cursor: pointer;
  padding: 0;
}

.workspace-section {
  margin-bottom: 4px;
}
.workspace-header {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  padding: 4px 6px 4px 8px;
  margin: 0 4px;
  border-radius: var(--radius-sm);
  font-size: 12.5px;
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--sidebar-text-muted);
  cursor: pointer;
  position: relative;
  transition: background 0.12s, color 0.12s, opacity 0.12s;
}
.workspace-header:hover {
  background: var(--sidebar-hover);
  color: var(--sidebar-text);
}
.workspace-header.is-active-ws {
  background: var(--accent-soft);
  color: var(--accent);
}
.workspace-header.ws-dragging {
  opacity: 0.45;
}
.workspace-header.ws-drop-before::before {
  content: "";
  position: absolute;
  left: 4px;
  right: 4px;
  top: -2px;
  height: 2px;
  border-radius: 2px;
  background: var(--accent);
}
.workspace-header.ws-drop-after::after {
  content: "";
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: -2px;
  height: 2px;
  border-radius: 2px;
  background: var(--accent);
}
.workspace-header.is-node-drop-target,
.tree-sticky-row.is-node-drop-target {
  outline: 1.5px dashed var(--accent);
  outline-offset: -1px;
  background: var(--accent-soft) !important;
}
.tree-drag-ghost {
  position: fixed;
  z-index: 4000;
  pointer-events: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 260px;
  padding: 5px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--border-color));
  background: var(--bg-elevated);
  color: var(--text-primary);
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.18);
  font-size: 12.5px;
  font-family: var(--font-ui);
  white-space: nowrap;
}
.tree-drag-ghost.is-invalid {
  border-color: var(--danger);
  opacity: 0.72;
}
.tree-drag-ghost .ghost-ico {
  flex-shrink: 0;
  color: var(--text-muted);
}
.tree-drag-ghost .ghost-ico.is-folder {
  color: var(--accent);
}
.tree-drag-ghost .ghost-name {
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 500;
}
.tree-drag-ghost .ghost-hint {
  flex-shrink: 0;
  color: var(--accent);
  font-size: 11.5px;
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ws-chevron {
  flex-shrink: 0;
}
.ws-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ws-sort-icon {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  color: var(--accent);
  background: var(--accent-soft);
  opacity: 0.88;
  transition: opacity 0.12s;
}
.ws-sort-icon:hover {
  opacity: 1;
}
.ws-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0.6;
  transition: opacity 0.12s;
}
.workspace-header:hover .ws-actions,
.workspace-header.is-active-ws .ws-actions {
  opacity: 1;
}
.ws-move-btn {
  display: none;
}
.workspace-header:hover .ws-move-btn {
  display: inline-flex;
}
.ws-action-btn {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  background: transparent;
  color: var(--sidebar-text-muted);
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background 0.12s, color 0.12s, border-color 0.12s;
}
.workspace-header.is-active-ws .ws-action-btn {
  color: var(--accent);
}
.ws-git-pill {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--sidebar-border);
  border-radius: var(--radius-pill);
  background: var(--bg-surface);
  color: var(--sidebar-text-muted);
  font-size: 10.5px;
  font-family: var(--font-code);
  max-width: 72px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.12s, border-color 0.12s, background 0.12s;
}
.ws-git-pill span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.ws-git-pill.is-dirty {
  color: #d97706;
  border-color: rgba(245, 158, 11, 0.35);
  background: rgba(245, 158, 11, 0.1);
}
.ws-git-pill:hover {
  color: var(--accent);
  border-color: var(--accent);
  background: var(--accent-soft);
}
.ws-action-btn:hover {
  background: var(--bg-surface);
  border-color: var(--sidebar-border);
  color: var(--accent);
}
.ws-action-btn.is-sort-active {
  color: var(--accent);
}
.ws-action-btn.danger:hover {
  background: color-mix(in srgb, var(--danger) 14%, transparent);
  border-color: color-mix(in srgb, var(--danger) 35%, transparent);
  color: var(--danger);
}
.ws-missing-ico {
  color: #d97706;
  flex-shrink: 0;
}
.ws-name.is-missing {
  color: #d97706;
}
.ws-missing-card {
  margin: 4px 8px 6px 14px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid rgba(217, 119, 6, 0.35);
  background: rgba(217, 119, 6, 0.08);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.ws-missing-title {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 600;
  color: #d97706;
}
.ws-missing-path {
  font-size: 11px;
  font-family: var(--font-code);
  color: var(--sidebar-text-muted);
  word-break: break-all;
  line-height: 1.35;
}
.ws-missing-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
}
.ws-missing-btn {
  padding: 3px 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--sidebar-border);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 11.5px;
  cursor: pointer;
}
.ws-missing-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.ws-missing-btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}
.ws-missing-btn.primary:hover {
  opacity: 0.9;
  color: #ffffff;
}

.empty-ws {
  padding: 28px 16px;
  text-align: center;
  color: var(--sidebar-text-muted);
  font-size: 13px;
}

.content-matches-section {
  margin-top: 8px;
  padding: 4px 6px 8px;
  border-top: 1px solid var(--sidebar-border);
}
.no-matches {
  padding: 8px 10px;
  font-size: 12px;
  color: var(--sidebar-text-muted);
}
.search-file-group {
  margin-bottom: 8px;
}
.search-file-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  padding: 4px 6px;
  border-radius: var(--radius-sm);
  color: var(--sidebar-text);
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}
.search-file-title:hover {
  background: var(--sidebar-hover);
  color: var(--accent);
}
.search-file-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.badge {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--sidebar-hover);
  color: var(--sidebar-text-muted);
}
.search-match-row {
  display: flex;
  gap: 7px;
  padding: 4px 6px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  font-size: 12px;
}
.search-match-row:hover {
  background: var(--sidebar-hover);
}
.match-line-no {
  color: var(--sidebar-text-muted);
  min-width: 22px;
  text-align: right;
  font-family: var(--font-editor);
}
.match-snippet {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.recent-view {
  padding: 4px 6px;
}
.recent-row {
  padding: 7px 9px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  margin-bottom: 2px;
}
.recent-row:hover {
  background: var(--sidebar-hover);
}
.recent-name {
  font-size: 13px;
  font-weight: 500;
}
.recent-path {
  font-size: 11px;
  color: var(--sidebar-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Bottom-left Obsidian-like footer (aligned with right pane 32px status bar) */
.sidebar-footer {
  height: 32px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  border-top: 1px solid var(--sidebar-border);
}

.footer-icon-btn {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--sidebar-text-muted);
  border-radius: var(--radius-sm);
  cursor: pointer;
}
.footer-icon-btn:hover {
  background: var(--sidebar-hover);
  color: var(--sidebar-text);
}

.add-ws-btn {
  flex: 1;
  height: 23px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 1px dashed var(--sidebar-border);
  background: transparent;
  color: var(--sidebar-text-muted);
  border-radius: var(--radius-sm);
  font-size: 12px;
  cursor: pointer;
}
.add-ws-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}

/* Context Menu & Prompt */
.ctx-backdrop { position: fixed; inset: 0; z-index: 3000; }
.ctx-menu { position: fixed; width: 236px; max-height: calc(100vh - 16px); overflow-y: auto; background: var(--bg-elevated); border: 1px solid var(--border-color); border-radius: var(--radius-md); box-shadow: var(--shadow-md); padding: 5px; display: flex; flex-direction: column; gap: 1px; }
.ws-sort-popover { width: 204px; }
.ctx-path-box { padding: 6px 9px; margin-bottom: 3px; border-radius: var(--radius-sm); background: var(--bg-surface); border: 1px solid var(--border-color); cursor: pointer; transition: border-color 0.12s, background 0.12s; }
.ctx-path-box:hover { border-color: var(--accent); background: var(--accent-soft); }
.ctx-path-val { font-size: 11.5px; font-family: var(--font-code); color: var(--text-primary); word-break: break-all; line-height: 1.35; }
.ctx-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 10px; border: none; background: transparent; color: var(--text-primary); font-size: 12.5px; border-radius: var(--radius-sm); cursor: pointer; text-align: left; }
.ctx-item:hover { background: var(--bg-hover); }
.ctx-item.danger { color: var(--danger); }
.ctx-section-label { display: flex; align-items: center; gap: 6px; padding: 4px 10px 3px; font-size: 11px; font-weight: 600; color: var(--text-muted); }
.ctx-sort-item { padding: 5px 10px; font-size: 12px; }
.ctx-sort-item.is-checked { color: var(--accent); font-weight: 600; }
.ctx-check { width: 14px; height: 14px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
.ctx-sep { height: 1px; background: var(--border-color); margin: 4px 2px; }
.modal-backdrop { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.35); display: flex; align-items: center; justify-content: center; z-index: 3100; }
.prompt-dialog { width: 380px; background: var(--bg-elevated); border: 1px solid var(--border-color); border-radius: var(--radius-lg); box-shadow: var(--shadow-md); padding: 18px 20px; }
.prompt-dialog h3 { margin: 0 0 10px; font-size: 15px; }
.prompt-hint { margin: 0 0 10px; font-size: 12px; line-height: 1.5; color: var(--text-secondary); white-space: pre-line; word-break: break-all; }
.prompt-input { width: 100%; height: 36px; padding: 0 12px; border: 1px solid var(--border-color); border-radius: var(--radius-pill); background: var(--bg-surface); color: var(--text-primary); font-size: 13.5px; outline: none; }
.prompt-input:focus { border-color: var(--accent); }
.prompt-tpl-row { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
.prompt-tpl-label { font-size: 12.5px; color: var(--text-secondary); flex-shrink: 0; }
.prompt-select {
  flex: 1;
  height: 32px;
  padding: 0 28px 0 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-pill);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12.5px;
  outline: none;
  appearance: none;
  -webkit-appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='11' height='11' viewBox='0 0 24 24' fill='none' stroke='%238892a6' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 10px center;
  cursor: pointer;
}
.prompt-select.full-width { width: 100%; }
.prompt-select:focus { border-color: var(--accent); }
.prompt-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
.link-update-dialog { width: 440px; }
.link-update-desc { margin: 0 0 10px; font-size: 13px; line-height: 1.55; color: var(--text-secondary); }
.link-update-desc code { font-family: var(--font-code); font-size: 12px; padding: 1px 5px; border-radius: 4px; background: var(--bg-surface); color: var(--text-primary); }
.link-update-list { max-height: 190px; overflow-y: auto; border: 1px solid var(--border-color); border-radius: var(--radius-sm); background: var(--bg-surface); padding: 4px; display: flex; flex-direction: column; gap: 2px; }
.link-update-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 8px; border-radius: 4px; font-size: 12.5px; color: var(--text-primary); }
.link-update-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
.img-clean-toolbar { display: flex; align-items: center; justify-content: space-between; font-size: 12px; color: var(--text-secondary); margin-bottom: 6px; padding: 0 2px; }
.img-clean-select-all { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; }
.img-clean-total-size { font-family: var(--font-editor); font-size: 11.5px; color: var(--text-muted); }
.img-clean-row { cursor: pointer; }
.danger-btn { background: var(--danger) !important; border-color: var(--danger) !important; color: #ffffff !important; }
.primary-btn { display: inline-flex; align-items: center; gap: 5px; padding: 6px 14px; border: none; border-radius: var(--radius-pill); background: var(--accent); color: #ffffff; font-size: 13px; font-weight: 500; cursor: pointer; }
.btn-ghost { padding: 6px 14px; border: 1px solid var(--border-color); border-radius: var(--radius-pill); background: transparent; color: var(--text-secondary); font-size: 13px; cursor: pointer; }
</style>
