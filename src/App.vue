<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RotateCcw, X, Sun, Moon, Minus, Square } from "lucide-vue-next";
import Sidebar from "@/components/Sidebar.vue";
import EditorPaneView from "@/components/EditorPaneView.vue";
import GlobalTooltip from "@/components/GlobalTooltip.vue";
import { tabDragState } from "@/core/ui/tabDrag";

const SettingsModal = defineAsyncComponent(() => import("@/components/SettingsModal.vue"));
const QuickOpenModal = defineAsyncComponent(() => import("@/components/QuickOpenModal.vue"));
const DiffModal = defineAsyncComponent(() => import("@/components/DiffModal.vue"));
const HistoryModal = defineAsyncComponent(() => import("@/components/HistoryModal.vue"));
const GitPanelModal = defineAsyncComponent(() => import("@/components/GitPanelModal.vue"));
import { ipc, isTauriRuntime, isWindowsPlatform, parseIpcError } from "@/core/ipc/client";
import {
  getEffectiveShortcuts,
  matchesCombo,
  shouldBlockNativeBrowserShortcut,
} from "@/core/shortcuts/keymap";
import { MouseGestureController } from "@/core/gestures/mouseGestures";
import { buildStandaloneHtmlDocument, printMarkdownToPdf } from "@/core/export/exporter";
import { buildDocxBase64 } from "@/core/export/docxExport";
import { checkGithubUpdate } from "@/core/update/updater";
import { useSettingsStore, registerConfigPersistHook } from "@/stores/settings";
import { useWorkspaceStore, isValidSortOrder, type SortOrder } from "@/stores/workspace";
import { useTabsStore, type SavedWorkspaceLayout } from "@/stores/tabs";
import { useGitStore } from "@/stores/git";
import { useI18n } from "@/core/i18n";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

const { t } = useI18n();
const isMacOs =
  typeof navigator !== "undefined" &&
  /mac|darwin/i.test(`${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`);
const isWindowFullscreen = ref(false);

const settings = useSettingsStore();
const wsStore = useWorkspaceStore();
const tabsStore = useTabsStore();
const gitStore = useGitStore();

const sidebarVisible = ref(true);
const sidebarHovered = ref(false);
const isPointerInsideSidebar = ref(false);
let sidebarHideTimer: ReturnType<typeof setTimeout> | null = null;
const settingsOpen = ref(false);
const quickOpenVisible = ref(false);
const lightbox = ref<{ src: string; alt: string } | null>(null);
const lightboxBackdropDown = ref(false);
const sidebarRef = ref<InstanceType<typeof Sidebar> | null>(null);
const paneRefs = ref<Record<string, InstanceType<typeof EditorPaneView> | null>>({});
const panesContainerRef = ref<HTMLElement | null>(null);

// Resizable split pane percentages (always sum to 100)
const paneSizes = ref<number[]>([100]);
const isResizingPanes = ref(false);
let resizePaneIdx = -1;
let resizeStartPos = 0;
let resizeStartA = 50;
let resizeStartB = 50;
let resizeContainerTotal = 1;

let isHydrating = false;
let configPersistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersistConfig() {
  if (isHydrating) return;
  if (configPersistTimer) clearTimeout(configPersistTimer);
  configPersistTimer = setTimeout(() => {
    void persistFullConfig();
  }, 300);
}

function resetPaneSizes() {
  const n = Math.max(1, tabsStore.panes.length);
  paneSizes.value = Array.from({ length: n }, () => 100 / n);
}

watch(
  () => [
    wsStore.workspaces
      .map((w) => `${w.id}:${w.name}:${w.rootPath}:${w.collapsed}:${w.sortOrder ?? ""}`)
      .join("|"),
    wsStore.sortOrder,
    JSON.stringify(wsStore.folderSortOrders),
    JSON.stringify(wsStore.manualOrders),
    tabsStore.splitDirection,
    tabsStore.activePaneId,
    paneSizes.value.map((n) => Math.round(n * 10)).join(","),
    tabsStore.panes
      .map(
        (p) =>
          `${p.id}:${p.activeTabId ?? ""}:${p.tabs
            .filter((t) => t.kind !== "terminal")
            .map((t) => `${t.path}@${t.pinned ? 1 : 0}@${t.editMode}`)
            .join(",")}`
      )
      .join("||"),
  ],
  () => {
    schedulePersistConfig();
  }
);

watch(
  () => [tabsStore.panes.length, tabsStore.splitDirection],
  () => {
    if (paneSizes.value.length !== Math.max(1, tabsStore.panes.length)) {
      resetPaneSizes();
    }
  },
  { immediate: true }
);

function startPaneResize(dividerIdx: number, e: MouseEvent) {
  e.preventDefault();
  const container = panesContainerRef.value;
  if (!container) return;
  const rect = container.getBoundingClientRect();
  const isHoriz = tabsStore.splitDirection === "horizontal";

  isResizingPanes.value = true;
  resizePaneIdx = dividerIdx;
  resizeStartPos = isHoriz ? e.clientY : e.clientX;
  resizeContainerTotal = Math.max(1, isHoriz ? rect.height : rect.width);
  resizeStartA = paneSizes.value[dividerIdx] ?? 100 / tabsStore.panes.length;
  resizeStartB = paneSizes.value[dividerIdx + 1] ?? 100 / tabsStore.panes.length;

  window.addEventListener("mousemove", onPaneResizeMove);
  window.addEventListener("mouseup", stopPaneResize);
}

const isDarkAppearance = computed(() => {
  if (settings.state.appearance === "dark") return true;
  if (settings.state.appearance === "light") return false;
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
});

function toggleLightDark() {
  settings.state.appearance = isDarkAppearance.value ? "light" : "dark";
}

const isWinOs = isWindowsPlatform();
const isWindowMaximized = ref(false);
const maxBtnRef = ref<HTMLButtonElement | null>(null);
const maxBtnOverlayState = ref<"normal" | "hover" | "active">("normal");
let unlistenMaxBtnState: UnlistenFn | null = null;
let maxBtnResizeObserver: ResizeObserver | null = null;

function syncWinMaximizedState() {
  if (!isTauriRuntime()) return;
  void getCurrentWindow()
    .isMaximized()
    .then((m) => {
      isWindowMaximized.value = m;
    })
    .catch(() => {});
}

function syncSnapMaxButtonRect() {
  if (!isTauriRuntime() || !isWinOs) return;
  const el = maxBtnRef.value;
  const anyModalOpen =
    settingsOpen.value ||
    quickOpenVisible.value ||
    tabsStore.diffState.open ||
    Boolean(tabsStore.historyModalTabId) ||
    Boolean(gitStore.panelWorkspaceId) ||
    Boolean(lightbox.value);
  if (!el || anyModalOpen) {
    void ipc.setMaxButtonRect(0, 0, 0, 0, false).catch(() => {});
    return;
  }
  const rect = el.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  void ipc
    .setMaxButtonRect(
      rect.left * dpr,
      rect.top * dpr,
      rect.width * dpr,
      rect.height * dpr,
      rect.width > 0 && rect.height > 0
    )
    .catch(() => {});
}

function onWindowResizeForSnap() {
  syncWinMaximizedState();
  syncSnapMaxButtonRect();
}

watch(
  () => [
    settingsOpen.value,
    quickOpenVisible.value,
    tabsStore.diffState.open,
    tabsStore.historyModalTabId,
    Boolean(gitStore.panelWorkspaceId),
    Boolean(lightbox.value),
    settings.state.uiScale,
  ],
  () => {
    void nextTick(() => syncSnapMaxButtonRect());
  }
);

function winMinimize() {
  if (!isTauriRuntime()) return;
  const action = settings.state.minimizeToTray
    ? ipc.hideToTray()
    : getCurrentWindow().minimize();
  void action.catch((err) => {
    console.error("[winMinimize] failed:", err);
    tabsStore.showToast(String(err), 3000);
  });
}

function winToggleMaximize() {
  if (isTauriRuntime()) {
    void getCurrentWindow()
      .toggleMaximize()
      .finally(() => setTimeout(syncWinMaximizedState, 60));
  }
}

function winClose() {
  if (!isTauriRuntime()) return;
  if (settings.state.closeToTray) {
    void ipc.hideToTray();
  } else {
    void getCurrentWindow().close();
  }
}

// Width reserved on the top-right pane's tab-bar for the pinned global window controls bar
const globalWindowControlsWidth = computed(() => (isMacOs ? 46 : 156));

function onPaneResizeMove(e: MouseEvent) {
  if (!isResizingPanes.value || resizePaneIdx < 0) return;
  const isHoriz = tabsStore.splitDirection === "horizontal";
  const curPos = isHoriz ? e.clientY : e.clientX;
  const deltaPct = ((curPos - resizeStartPos) / resizeContainerTotal) * 100;

  const combined = resizeStartA + resizeStartB;
  const isLastB = resizePaneIdx + 1 === tabsStore.panes.length - 1;
  const leftHasTraffic =
    !isHoriz &&
    isMacOs &&
    !isWindowFullscreen.value &&
    (!sidebarVisible.value || settings.state.sidebarAutoHide) &&
    resizePaneIdx === 0;
  const minPxA = isHoriz ? 120 : leftHasTraffic ? 260 : 220;
  const minPxB = isHoriz ? 120 : isLastB ? (isMacOs ? 240 : 320) : 220;
  const minPctA = Math.min(combined * 0.45, Math.max(12, (minPxA / resizeContainerTotal) * 100));
  const minPctB = Math.min(combined * 0.45, Math.max(12, (minPxB / resizeContainerTotal) * 100));

  const nextA = Math.max(minPctA, Math.min(combined - minPctB, resizeStartA + deltaPct));
  const nextB = combined - nextA;

  const next = [...paneSizes.value];
  next[resizePaneIdx] = nextA;
  next[resizePaneIdx + 1] = nextB;
  paneSizes.value = next;
}

function stopPaneResize() {
  isResizingPanes.value = false;
  resizePaneIdx = -1;
  window.removeEventListener("mousemove", onPaneResizeMove);
  window.removeEventListener("mouseup", stopPaneResize);
}

function isSidebarInputFocused(): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active || !active.closest(".sidebar-slot")) return false;
  const tag = active.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || active.isContentEditable;
}

function openAutoHideSidebar() {
  if (sidebarHideTimer) {
    clearTimeout(sidebarHideTimer);
    sidebarHideTimer = null;
  }
  sidebarHovered.value = true;
}

function scheduleAutoHideSidebar() {
  if (!settings.state.sidebarAutoHide) return;
  if (sidebarHideTimer) clearTimeout(sidebarHideTimer);
  sidebarHideTimer = setTimeout(() => {
    // Only keep open if user is actively typing inside a sidebar input/select (not a clicked button)
    if (isSidebarInputFocused()) return;
    sidebarHovered.value = false;
  }, 180);
}

function handleSidebarEnter() {
  isPointerInsideSidebar.value = true;
  openAutoHideSidebar();
}

function handleSidebarLeave() {
  isPointerInsideSidebar.value = false;
  scheduleAutoHideSidebar();
}

function handleSidebarFocusOut() {
  if (!settings.state.sidebarAutoHide) return;
  setTimeout(() => {
    if (!isPointerInsideSidebar.value && !isSidebarInputFocused()) {
      scheduleAutoHideSidebar();
    }
  }, 0);
}

function handleAutoHideChanged(enabled: boolean) {
  if (sidebarHideTimer) {
    clearTimeout(sidebarHideTimer);
    sidebarHideTimer = null;
  }
  if (enabled) {
    // Keep drawer open while cursor is still inside; the moment mouse leaves, it hides immediately without any extra click
    sidebarHovered.value = true;
    isPointerInsideSidebar.value = true;
  } else {
    sidebarHovered.value = false;
  }
}

let resizingSidebar = false;
let unlistenExternal: UnlistenFn | null = null;
let unlistenTree: UnlistenFn | null = null;
let unlistenOpenFiles: UnlistenFn | null = null;
let unlistenOpenSettings: UnlistenFn | null = null;
let unlistenDragDrop: UnlistenFn | null = null;
let unlistenWinResize: UnlistenFn | null = null;
let treeRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let gestureCtrl: MouseGestureController | null = null;
const externalDropHover = ref(false);

function setPaneRef(id: string, el: unknown) {
  paneRefs.value[id] = el as InstanceType<typeof EditorPaneView> | null;
}

async function persistFullConfig() {
  if (!isTauriRuntime() || isHydrating) return;
  try {
    const serializablePanes = tabsStore.panes
      .map((pane) => {
        const tabs = pane.tabs
          .filter((t) => t.kind !== "terminal" && !t.isVirtual && !t.isExternal)
          .map((t) => ({
            path: t.path,
            workspaceId: t.workspaceId,
            pinned: t.pinned,
            editMode: t.editMode,
          }));
        const activeTab = pane.tabs.find(
          (t) => t.id === pane.activeTabId && t.kind !== "terminal" && !t.isVirtual && !t.isExternal
        );
        return {
          activePath: activeTab?.path ?? tabs[tabs.length - 1]?.path ?? null,
          tabs,
        };
      })
      .filter((p) => p.tabs.length > 0);

    const activePaneIdx = Math.max(
      0,
      tabsStore.panes.findIndex((p) => p.id === tabsStore.activePaneId)
    );

    const workspaceLayout: SavedWorkspaceLayout = {
      splitDirection: serializablePanes.length > 1 ? tabsStore.splitDirection : "none",
      activePaneIndex: Math.min(activePaneIdx, Math.max(0, serializablePanes.length - 1)),
      paneSizes:
        serializablePanes.length === paneSizes.value.length ? [...paneSizes.value] : undefined,
      panes: serializablePanes,
    };

    await ipc.saveAppConfig({
      settings: {
        ...settings.state,
        customColors: { ...settings.state.customColors },
        customThemes: settings.state.customThemes.map((t) => ({
          ...t,
          swatches: [...t.swatches],
        })),
        customShortcuts: { ...settings.state.customShortcuts },
        customGestures: settings.state.customGestures.map((g) => ({ ...g })),
      },
      workspaces: wsStore.workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        rootPath: w.rootPath,
        collapsed: w.collapsed,
        ...(w.sortOrder ? { sortOrder: w.sortOrder } : {}),
        ...(w.remoteImageMode ? { remoteImageMode: w.remoteImageMode } : {}),
      })),
      sortOrder: wsStore.sortOrder,
      folderSortOrders: { ...wsStore.folderSortOrders },
      manualOrders: Object.fromEntries(
        Object.entries(wsStore.manualOrders).map(([k, v]) => [k, [...v]])
      ),
      recentFiles: tabsStore.recentFiles,
      workspaceLayout,
      openPaths: serializablePanes[0]?.tabs ?? [],
    });
  } catch (err) {
    console.warn("Config save skipped:", err);
  }
}

async function hydrateApp() {
  if (!isTauriRuntime()) return;
  isHydrating = true;
  try {
    const saved = await ipc.loadAppConfig();
    if (saved) {
      if (saved.settings && typeof saved.settings === "object") {
        settings.hydrate(saved.settings as Record<string, unknown>);
      }
      if (isValidSortOrder(saved.sortOrder)) {
        wsStore.sortOrder = saved.sortOrder as SortOrder;
      }
      wsStore.hydrateSortPreferences(
        saved.folderSortOrders as Record<string, unknown> | undefined,
        saved.manualOrders as Record<string, unknown> | undefined
      );
      if (Array.isArray(saved.recentFiles)) {
        tabsStore.recentFiles = saved.recentFiles as typeof tabsStore.recentFiles;
      }
      if (Array.isArray(saved.workspaces) && saved.workspaces.length > 0) {
        await wsStore.hydrateWorkspaces(
          saved.workspaces as Array<{
            id: string;
            name: string;
            rootPath: string;
            collapsed?: boolean;
            sortOrder?: unknown;
            remoteImageMode?: unknown;
          }>
        );
      }
      const savedLayout = saved.workspaceLayout as SavedWorkspaceLayout | undefined;
      if (savedLayout && Array.isArray(savedLayout.panes) && savedLayout.panes.length > 0) {
        await tabsStore.restoreLayout(savedLayout);
        if (
          Array.isArray(savedLayout.paneSizes) &&
          savedLayout.paneSizes.length === tabsStore.panes.length
        ) {
          paneSizes.value = [...savedLayout.paneSizes];
        } else {
          resetPaneSizes();
        }
      } else if (Array.isArray(saved.openPaths)) {
        for (const entry of saved.openPaths as Array<{
          path: string;
          workspaceId?: string;
          pinned?: boolean;
          editMode?: "live" | "source";
        }>) {
          if (entry?.path) {
            await tabsStore.openFile(entry.path, {
              workspaceId: entry.workspaceId,
              pinned: Boolean(entry.pinned),
              editMode: entry.editMode,
              silent: true,
            });
          }
        }
      }
    }
    await tabsStore.checkRecoveryDrafts();
    void gitStore.refreshAll();
  } catch (err) {
    console.error("Failed to hydrate config:", err);
  } finally {
    isHydrating = false;
  }
}

async function handleExportMarkdown(tabId?: string) {
  const tab = tabId ? tabsStore.allOpenTabs.find((t) => t.id === tabId) : tabsStore.activeTab;
  if (!tab || tab.kind !== "markdown") {
    tabsStore.showToast(t("app.needMarkdownDoc"));
    return;
  }
  const defaultName = tab.name.replace(/\.[^.]+$/, "") + ".md";
  const target = await ipc.pickSaveMarkdownDialog(defaultName);
  if (!target) return;
  try {
    await ipc.exportHtmlFile(target, tab.content);
    tabsStore.showToast(t("app.exportedHtml", { path: target }), 5200, "center");
  } catch (err) {
    tabsStore.showToast(t("app.exportHtmlFailed", { msg: parseIpcError(err).message }), 6000, "center");
  }
}

async function handleExportHtml(tabId?: string) {
  const tab = tabId ? tabsStore.allOpenTabs.find((t) => t.id === tabId) : tabsStore.activeTab;
  if (!tab || tab.kind !== "markdown") {
    tabsStore.showToast(t("app.needMarkdownDoc"));
    return;
  }
  const defaultName = tab.name.replace(/\.[^.]+$/, "") + ".html";
  const target = await ipc.pickSaveHtmlDialog(defaultName);
  if (!target) return;
  try {
    const html = await buildStandaloneHtmlDocument(
      tab.name.replace(/\.[^.]+$/, ""),
      tab.content,
      tab.path,
      true
    );
    await ipc.exportHtmlFile(target, html);
    tabsStore.showToast(t("app.exportedHtml", { path: target }), 5200, "center");
  } catch (err) {
    tabsStore.showToast(t("app.exportHtmlFailed", { msg: parseIpcError(err).message }), 6000, "center");
  }
}

async function handleExportPdf(tabId?: string) {
  const tab = tabId ? tabsStore.allOpenTabs.find((t) => t.id === tabId) : tabsStore.activeTab;
  if (!tab || tab.kind !== "markdown") {
    tabsStore.showToast(t("app.needMarkdownDoc"));
    return;
  }
  try {
    await printMarkdownToPdf(tab.name.replace(/\.[^.]+$/, ""), tab.content, tab.path);
  } catch (err) {
    tabsStore.showToast(t("app.exportPdfFailed", { msg: parseIpcError(err).message }), 6000, "center");
  }
}

async function handleExportWord(tabId?: string) {
  const tab = tabId ? tabsStore.allOpenTabs.find((t) => t.id === tabId) : tabsStore.activeTab;
  if (!tab || tab.kind !== "markdown") {
    tabsStore.showToast(t("app.needMarkdownDoc"));
    return;
  }
  const defaultName = tab.name.replace(/\.[^.]+$/, "") + ".docx";
  const target = await ipc.pickSaveWordDialog(defaultName);
  if (!target) return;
  try {
    const base64Data = await buildDocxBase64(
      tab.name.replace(/\.[^.]+$/, ""),
      tab.content,
      tab.path
    );
    await ipc.saveBinaryFile(target, base64Data);
    tabsStore.showToast(t("app.exportedWord", { path: target }), 5200, "center");
  } catch (err) {
    tabsStore.showToast(t("app.exportWordFailed", { msg: parseIpcError(err).message }), 6000, "center");
  }
}

async function handleQuickNewNote() {
  const firstWs = wsStore.workspaces[0];
  if (!firstWs) {
    await wsStore.pickAndAddWorkspace();
    return;
  }
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const baseTitle = t("app.untitledNote");
  const name = `${baseTitle}-${stamp}.md`;
  try {
    const created = await ipc.createFile(firstWs.rootPath, name, `# ${baseTitle}\n\n`);
    await wsStore.refreshWorkspace(firstWs.id);
    await tabsStore.openFile(created, { workspaceId: firstWs.id });
  } catch (err) {
    tabsStore.showToast(t("app.newNoteFailed", { msg: parseIpcError(err).message }));
  }
}

function toggleLightDarkAppearance() {
  const isDark =
    settings.state.appearance === "dark" ||
    (settings.state.appearance === "auto" &&
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  settings.state.appearance = isDark ? "light" : "dark";
}

function triggerOpenFolderJump() {
  sidebarVisible.value = true;
  if (settings.state.sidebarAutoHide) {
    openAutoHideSidebar();
  }
  void nextTick(() => {
    sidebarRef.value?.openFolderJump();
  });
}

function triggerOpenActiveHistory() {
  const tab = tabsStore.activeTab;
  if (tab && !tab.isVirtual && tab.kind === "markdown") {
    tabsStore.openHistoryModal(tab.id);
  }
}

function triggerDownloadActiveRemoteImages() {
  const tab = tabsStore.activeTab;
  if (!tab || tab.kind !== "markdown" || tab.isVirtual) return;
  void tabsStore.localizeRemoteImagesInTab(tab.id, {
    forceRetry: true,
    saveAfter: false,
    silentIfNone: false,
  });
}

function triggerOpenActiveFindBar(withReplace: boolean) {
  const tab = tabsStore.activeTab;
  if (
    tab &&
    (tab.kind === "markdown" ||
      tab.kind === "other" ||
      (tab.kind === "html" && tab.editMode === "source"))
  ) {
    paneRefs.value[tabsStore.activePaneId]?.openFindBar(withReplace);
  }
}

function handleGlobalKeydown(e: KeyboardEvent) {
  const targetEl = e.target as HTMLElement | null;
  const inTerminal = Boolean(targetEl?.closest(".xterm"));

  // Pause global app shortcuts while SettingsModal is open (e.g., recording a new shortcut)
  if (!settingsOpen.value) {
    const activeBindings = getEffectiveShortcuts(settings.state.customShortcuts);
    for (const s of activeBindings) {
      if (!matchesCombo(e, s.combo)) continue;
      e.preventDefault();
      switch (s.id) {
        case "save":
          if (tabsStore.activeTab) void tabsStore.saveTab(tabsStore.activeTab.id, false, true);
          break;
        case "newNote":
          void handleQuickNewNote();
          break;
        case "openExternalFile":
          void tabsStore.pickAndOpenExternalFiles();
          break;
        case "closeTab":
          if (tabsStore.activeTab) void tabsStore.closeTab(tabsStore.activeTab.paneId, tabsStore.activeTab.id);
          break;
        case "find":
          triggerOpenActiveFindBar(false);
          break;
        case "replace":
          triggerOpenActiveFindBar(true);
          break;
        case "quickOpen":
          quickOpenVisible.value = true;
          break;
        case "globalSearch":
          sidebarVisible.value = true;
          if (settings.state.sidebarAutoHide) openAutoHideSidebar();
          sidebarRef.value?.focusGlobalSearch();
          break;
        case "toggleMode":
          tabsStore.toggleActiveTabMode();
          break;
        case "toggleSidebar":
          sidebarVisible.value = !sidebarVisible.value;
          break;
        case "toggleOutline":
          settings.state.showOutline = !settings.state.showOutline;
          break;
        case "toggleMinimap":
          settings.state.showMinimap = !settings.state.showMinimap;
          break;
        case "toggleAttachments":
          settings.state.showAttachmentsBar = !settings.state.showAttachmentsBar;
          break;
        case "splitRight":
          tabsStore.toggleSplit("vertical");
          break;
        case "splitDown":
          tabsStore.toggleSplit("horizontal");
          break;
        case "openSettings":
          settingsOpen.value = true;
          break;
        case "openFolderJump":
          triggerOpenFolderJump();
          break;
        case "openHistory":
          triggerOpenActiveHistory();
          break;
        case "downloadRemoteImages":
          triggerDownloadActiveRemoteImages();
          break;
        case "toggleTheme":
          toggleLightDarkAppearance();
          break;
        case "exportHtml":
          void handleExportHtml();
          break;
        case "exportPdf":
          void handleExportPdf();
          break;
        case "exportWord":
          void handleExportWord();
          break;
      }
      return;
    }
  }

  // Block leaked WebView2 / Chromium browser-native shortcuts (Ctrl+G, F3, F7, Ctrl+J, Ctrl+U, Ctrl+O, F5/Ctrl+R, etc.)
  // Skip when already handled by editor/recorder or when typing inside the embedded terminal.
  if (!e.defaultPrevented && !inTerminal && shouldBlockNativeBrowserShortcut(e, isTauriRuntime())) {
    e.preventDefault();
  }
}

function startSidebarResize() {
  resizingSidebar = true;
  window.addEventListener("mousemove", onSidebarResize);
  window.addEventListener("mouseup", stopSidebarResize);
}
function onSidebarResize(e: MouseEvent) {
  if (resizingSidebar) settings.state.sidebarWidth = Math.max(190, Math.min(460, e.clientX));
}
function stopSidebarResize() {
  resizingSidebar = false;
  window.removeEventListener("mousemove", onSidebarResize);
  window.removeEventListener("mouseup", stopSidebarResize);
}

function handleGlobalContextMenu(e: MouseEvent) {
  if (e.defaultPrevented) return;
  const target = e.target as HTMLElement | null;
  if (!target) {
    e.preventDefault();
    return;
  }
  // Keep native copy/cut/paste menu only inside editable text fields
  const isTextInput =
    target.tagName === "TEXTAREA" ||
    target.isContentEditable ||
    (target.tagName === "INPUT" &&
      /^(text|search|url|email|number|password|tel)$/i.test(
        (target as HTMLInputElement).type || "text"
      ));
  if (!isTextInput) {
    e.preventDefault();
  }
}

onMounted(async () => {
  registerConfigPersistHook(() => void persistFullConfig());
  window.addEventListener("keydown", handleGlobalKeydown);
  window.addEventListener("contextmenu", handleGlobalContextMenu);
  window.addEventListener("focus", handleWindowFocusCheck);
  window.addEventListener("resize", onWindowResizeForSnap);
  if (isTauriRuntime() && isWinOs) {
    syncWinMaximizedState();
    unlistenMaxBtnState = await listen<"normal" | "hover" | "active">(
      "folia://max-btn-state",
      (ev) => {
        maxBtnOverlayState.value = ev.payload ?? "normal";
      }
    );
    void nextTick(() => {
      syncSnapMaxButtonRect();
      if (maxBtnRef.value && typeof ResizeObserver !== "undefined") {
        maxBtnResizeObserver = new ResizeObserver(() => syncSnapMaxButtonRect());
        maxBtnResizeObserver.observe(maxBtnRef.value);
      }
    });
  }
  window.addEventListener("beforeunload", () => void persistFullConfig());

  gestureCtrl = new MouseGestureController({
    isEnabled: () => settings.state.mouseGesturesEnabled && !settingsOpen.value,
    getGestures: () => settings.state.customGestures,
    onAction: (action) => {
      const paneView = paneRefs.value[tabsStore.activePaneId];
      switch (action) {
        case "prevTab":
          tabsStore.cycleTab(-1);
          break;
        case "nextTab":
          tabsStore.cycleTab(1);
          break;
        case "closeTab":
          if (tabsStore.activeTab) void tabsStore.closeTab(tabsStore.activeTab.paneId, tabsStore.activeTab.id);
          break;
        case "pageUp":
          paneView?.pageUp();
          break;
        case "pageDown":
          paneView?.pageDown();
          break;
        case "scrollTop":
          paneView?.scrollTop();
          break;
        case "scrollBottom":
          paneView?.scrollBottom();
          break;
        case "toggleMode":
          tabsStore.toggleActiveTabMode();
          break;
        case "toggleSidebar":
          sidebarVisible.value = !sidebarVisible.value;
          break;
        case "toggleOutline":
          settings.state.showOutline = !settings.state.showOutline;
          break;
        case "toggleTheme":
          toggleLightDarkAppearance();
          break;
        case "openHistory":
          triggerOpenActiveHistory();
          break;
        case "openFolderJump":
          triggerOpenFolderJump();
          break;
        case "newNote":
          void handleQuickNewNote();
          break;
        case "quickOpen":
          quickOpenVisible.value = true;
          break;
      }
    },
  });
  gestureCtrl.mount();

  if (isTauriRuntime()) {
    if (isMacOs) {
      const win = getCurrentWindow();
      const syncFullscreen = () => {
        void win.isFullscreen().then((fs) => {
          isWindowFullscreen.value = fs;
        }).catch(() => {});
      };
      syncFullscreen();
      try {
        unlistenWinResize = await win.onResized(syncFullscreen);
      } catch {
        // ignore
      }
    }
    const pendingTreePaths = new Set<string>();
    unlistenExternal = await ipc.onExternalFileChanged((ev) => {
      void tabsStore.handleExternalFileEvent(ev);
      const ws = wsStore.findWorkspaceForPath(ev.path);
      if (ws && gitStore.isGitRepo(ws.id)) {
        gitStore.scheduleRefreshWorkspace(ws.id, ws.rootPath, 450);
      }
    });
    unlistenOpenFiles = await ipc.onOpenExternalFiles((paths) => {
      if (paths.length > 0) void tabsStore.openExternalPaths(paths);
    });
    unlistenOpenSettings = await listen("folia://open-settings", () => {
      settingsOpen.value = true;
    });
    try {
      let lastDropSig = "";
      let lastDropAt = 0;
      unlistenDragDrop = await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === "over") {
          externalDropHover.value = true;
        } else if (event.payload.type === "drop") {
          externalDropHover.value = false;
          const seen = new Set<string>();
          const uniquePaths: string[] = [];
          for (const raw of event.payload.paths ?? []) {
            const key = raw.replace(/\\/g, "/").toLowerCase();
            if (!seen.has(key)) {
              seen.add(key);
              uniquePaths.push(raw);
            }
          }
          const sig = uniquePaths.map((p) => p.replace(/\\/g, "/").toLowerCase()).join("|");
          const now = Date.now();
          if (uniquePaths.length > 0 && !(sig === lastDropSig && now - lastDropAt < 300)) {
            lastDropSig = sig;
            lastDropAt = now;
            void tabsStore.openExternalPaths(uniquePaths);
          }
        } else {
          externalDropHover.value = false;
        }
      });
    } catch {
      // ignore if drag-drop listener unsupported
    }
    unlistenTree = await ipc.onTreeChanged((ev) => {
      for (const p of ev.paths ?? []) pendingTreePaths.add(p);
      if (treeRefreshTimer) clearTimeout(treeRefreshTimer);
      treeRefreshTimer = setTimeout(() => {
        const batch = Array.from(pendingTreePaths);
        pendingTreePaths.clear();
        if (batch.length > 0) {
          void wsStore.refreshWorkspacesForPaths(batch);
        } else {
          void wsStore.refreshAll();
        }
      }, 350);
    });
  }

  await hydrateApp();
  const initialMissing = wsStore.workspaces.filter((w) => w.missing);
  if (initialMissing.length > 0) {
    tabsStore.showToast(t("sidebar.wsMissingToast", { name: initialMissing[0].name }), 6000);
  }
  if (isTauriRuntime()) {
    const cliFiles = await ipc.takePendingOpenFiles().catch(() => []);
    if (cliFiles.length > 0) {
      await tabsStore.openExternalPaths(cliFiles);
    }
  }
  await nextTick();
  if (isTauriRuntime()) {
    // Use a fast timer fallback alongside rAF because hidden Windows WebView2
    // windows may throttle requestAnimationFrame before first show().
    let shown = false;
    const revealWindow = () => {
      if (shown) return;
      shown = true;
      void ipc.showMainWindow().catch(() => {});
    };
    requestAnimationFrame(() => requestAnimationFrame(revealWindow));
    setTimeout(revealWindow, 50);
  }

  if (settings.state.autoCheckUpdates) {
    void checkGithubUpdate().then((res) => {
      if (res.status === "update-available" && res.latestVersion) {
        tabsStore.showToast(
          t("app.updateAvailableToast", { version: res.latestVersion }),
          5000
        );
      }
    });
  }
});

let focusHealthTimer: ReturnType<typeof setTimeout> | null = null;
function handleWindowFocusCheck() {
  if (!isTauriRuntime() || isHydrating || wsStore.workspaces.length === 0) return;
  if (focusHealthTimer) clearTimeout(focusHealthTimer);
  focusHealthTimer = setTimeout(async () => {
    const newlyMissing = await wsStore.checkWorkspacesHealth();
    if (newlyMissing.length > 0) {
      tabsStore.showToast(t("sidebar.wsMissingToast", { name: newlyMissing[0].name }), 6000);
    }
  }, 450);
}

onBeforeUnmount(() => {
  window.removeEventListener("keydown", handleGlobalKeydown);
  window.removeEventListener("contextmenu", handleGlobalContextMenu);
  window.removeEventListener("focus", handleWindowFocusCheck);
  window.removeEventListener("resize", onWindowResizeForSnap);
  maxBtnResizeObserver?.disconnect();
  maxBtnResizeObserver = null;
  unlistenMaxBtnState?.();
  unlistenMaxBtnState = null;
  if (focusHealthTimer) clearTimeout(focusHealthTimer);
  gestureCtrl?.unmount();
  unlistenExternal?.();
  unlistenTree?.();
  unlistenOpenFiles?.();
  unlistenOpenSettings?.();
  unlistenOpenSettings = null;
  unlistenDragDrop?.();
  unlistenWinResize?.();
  if (tabsStore.allOpenTabs.some((t) => t.kind === "terminal")) {
    void import("@/core/terminal/terminalRegistry").then((m) => m.destroyAllTerminalInstances());
  }
  void persistFullConfig();
});
</script>

<template>
  <div class="app-shell">
    <!-- Crash Recovery Startup Banner (only visible when drafts exist) -->
    <div v-if="tabsStore.recoveryDrafts.length > 0" class="recovery-bar">
      <div class="recovery-info">
        <RotateCcw :size="14" />
        <span>{{ t("app.recoveryBanner", { count: tabsStore.recoveryDrafts.length }) }}</span>
        <strong>{{ tabsStore.recoveryDrafts[0].path.split(/[\\/]/).pop() }}</strong>
      </div>
      <div class="recovery-actions">
        <button class="rec-btn primary" @click="tabsStore.restoreRecoveryDraft(tabsStore.recoveryDrafts[0])">{{ t("app.restoreDraft") }}</button>
        <button class="rec-btn" @click="tabsStore.discardRecoveryDraft(tabsStore.recoveryDrafts[0])">{{ t("app.discardDraft") }}</button>
      </div>
    </div>

    <!-- Clean Obsidian-style Full-Height Split Layout: Sidebar (pinned or auto-hide drawer) + Top TabBar Editor Panes -->
    <div class="app-body">
      <!-- Invisible 10px left-edge hot zone for Auto-Hide sidebar reveal -->
      <div
        v-if="sidebarVisible && settings.state.sidebarAutoHide && !sidebarHovered"
        class="sidebar-hotzone"
        @mouseenter="openAutoHideSidebar"
      />

      <div
        v-show="sidebarVisible"
        class="sidebar-slot"
        :class="{
          'is-autohide': settings.state.sidebarAutoHide,
          'is-revealed': sidebarHovered,
        }"
        :style="{ width: `${settings.state.sidebarWidth}px` }"
        @mouseenter="handleSidebarEnter"
        @mouseleave="handleSidebarLeave"
        @focusout="handleSidebarFocusOut"
      >
        <Sidebar
          ref="sidebarRef"
          :macos-traffic-inset="isMacOs && !isWindowFullscreen"
          @open-settings="settingsOpen = true"
          @collapse-sidebar="sidebarVisible = false; sidebarHovered = false"
          @autohide-changed="handleAutoHideChanged"
        />
      </div>

      <div
        v-show="sidebarVisible && !settings.state.sidebarAutoHide"
        class="resizer-v"
        @mousedown="startSidebarResize"
      />

      <main
        ref="panesContainerRef"
        class="panes-container"
        :class="{
          'split-vertical': tabsStore.splitDirection === 'vertical',
          'split-horizontal': tabsStore.splitDirection === 'horizontal',
          'is-resizing-panes': isResizingPanes,
        }"
      >
        <template v-for="(pane, idx) in tabsStore.panes" :key="pane.id">
          <div
            class="pane-slot"
            :style="{ flex: `${paneSizes[idx] ?? 100 / tabsStore.panes.length} 1 0%` }"
          >
            <EditorPaneView
              :ref="(el) => setPaneRef(pane.id, el)"
              :pane="pane"
              :is-active-pane="tabsStore.activePaneId === pane.id"
              :is-macos="isMacOs"
              :macos-traffic-inset="isMacOs && !isWindowFullscreen && (!sidebarVisible || settings.state.sidebarAutoHide) && idx === 0"
              :show-expand-sidebar-btn="(!sidebarVisible || settings.state.sidebarAutoHide) && idx === 0"
              :window-controls-inset="
                (tabsStore.splitDirection === 'horizontal'
                  ? idx === 0
                  : idx === tabsStore.panes.length - 1)
                  ? globalWindowControlsWidth
                  : 0
              "
              @expand-sidebar="
                sidebarVisible = true;
                if (settings.state.sidebarAutoHide) openAutoHideSidebar();
              "
              @export-markdown="handleExportMarkdown"
              @export-html="handleExportHtml"
              @export-pdf="handleExportPdf"
              @export-word="handleExportWord"
              @image-lightbox="(p) => (lightbox = p)"
            />
          </div>
          <div
            v-if="idx < tabsStore.panes.length - 1"
            class="pane-resizer"
            :class="tabsStore.splitDirection === 'horizontal' ? 'is-horizontal' : 'is-vertical'"
            :data-tip="t('app.paneResizeTip')"
            @mousedown="startPaneResize(idx, $event)"
            @dblclick="resetPaneSizes"
          />
        </template>

        <!-- Pinned Global Window Controls (Theme Toggle + Win/Linux Window Buttons): never pushed off-screen when resizing panes -->
        <div class="global-window-controls" :class="{ 'is-macos': isMacOs }">
          <div class="gwc-sep" />
          <button
            class="gwc-tb-btn"
            @click="toggleLightDark"
            :data-tip="isDarkAppearance ? t('editor.darkModeTip') : t('editor.lightModeTip')"
          >
            <Sun v-if="isDarkAppearance" :size="15" />
            <Moon v-else :size="15" />
          </button>
          <template v-if="!isMacOs">
            <div class="gwc-sep" />
            <div class="gwc-win-btns">
              <button
                class="gwc-win-btn"
                @click="winMinimize"
                :data-tip="t('editor.winMinTip')"
              >
                <Minus :size="14" />
              </button>
              <button
                ref="maxBtnRef"
                class="gwc-win-btn gwc-win-max"
                :class="{
                  'is-overlay-hover': maxBtnOverlayState === 'hover',
                  'is-overlay-active': maxBtnOverlayState === 'active',
                }"
                @click="winToggleMaximize"
                :data-tip="isWindowMaximized ? t('editor.winRestoreTip') : t('editor.winMaxTip')"
              >
                <Square :size="12" />
              </button>
              <button
                class="gwc-win-btn gwc-win-close"
                @click="winClose"
                :data-tip="t('editor.winCloseTip')"
              >
                <X :size="14" />
              </button>
            </div>
          </template>
        </div>

        <Transition name="toast-center">
          <div
            v-if="tabsStore.toastMessage && tabsStore.toastPlacement === 'center'"
            class="toast-pill is-doc-center"
          >
            {{ tabsStore.toastMessage }}
          </div>
        </Transition>
      </main>
    </div>

    <SettingsModal v-if="settingsOpen" :open="settingsOpen" @close="settingsOpen = false; persistFullConfig()" />
    <QuickOpenModal v-if="quickOpenVisible" :open="quickOpenVisible" @close="quickOpenVisible = false" />
    <DiffModal v-if="tabsStore.diffState.open" />
    <HistoryModal v-if="tabsStore.historyModalTabId" />
    <GitPanelModal v-if="gitStore.panelWorkspaceId" />
    <GlobalTooltip />

    <Teleport to="body">
      <div
        v-if="lightbox"
        class="lightbox-overlay"
        @mousedown="lightboxBackdropDown = $event.target === $event.currentTarget"
        @mouseup="if (lightboxBackdropDown && $event.target === $event.currentTarget) lightbox = null; lightboxBackdropDown = false"
      >
        <button class="lightbox-close" @click="lightbox = null"><X :size="20" /></button>
        <img :src="lightbox.src" :alt="lightbox.alt" class="lightbox-img" />
        <div v-if="lightbox.alt" class="lightbox-caption">{{ lightbox.alt }}</div>
      </div>

      <Transition name="toast">
        <div
          v-if="tabsStore.toastMessage && tabsStore.toastPlacement !== 'center'"
          class="toast-pill"
        >
          {{ tabsStore.toastMessage }}
        </div>
      </Transition>

      <!-- Floating Tab Drag Ghost (pure pointer drag, 100% immune to WebView2 DnD issues) -->
      <div
        v-if="tabDragState.active"
        class="tab-drag-ghost"
        :style="{ left: `${tabDragState.clientX + 12}px`, top: `${tabDragState.clientY + 10}px` }"
      >
        {{ tabDragState.title }}
      </div>

      <!-- Subtle OS File Drag-Drop Overlay -->
      <div v-if="externalDropHover" class="os-drop-overlay">
        <div class="os-drop-card">{{ t("app.dropExternalHint") }}</div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.app-shell {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-base);
}

.recovery-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 14px;
  background: var(--bg-base);
  border-bottom: 1px solid var(--border-color);
  font-size: 12.5px;
}
.recovery-info {
  display: flex;
  align-items: center;
  gap: 7px;
}
.recovery-actions {
  display: flex;
  gap: 6px;
}
.rec-btn {
  padding: 4px 11px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border-color);
  background: var(--bg-surface);
  font-size: 12px;
  cursor: pointer;
}
.rec-btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.app-body {
  flex: 1;
  display: flex;
  min-height: 0;
  overflow: hidden;
  position: relative;
}
.sidebar-hotzone {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  width: 10px;
  z-index: 1200;
}
.sidebar-slot {
  flex-shrink: 0;
  height: 100%;
  overflow: hidden;
}
.sidebar-slot.is-autohide {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  z-index: 1300;
  transform: translateX(-100%);
  transition: transform 0.2s cubic-bezier(0.16, 1, 0.3, 1), box-shadow 0.2s ease;
  pointer-events: none;
}
.sidebar-slot.is-autohide.is-revealed {
  transform: translateX(0);
  box-shadow: 6px 0 24px rgba(15, 23, 42, 0.16);
  pointer-events: auto;
}
.resizer-v {
  width: 6px;
  margin-left: -3px;
  margin-right: -3px;
  position: relative;
  z-index: 20;
  cursor: col-resize;
  background: transparent;
  flex-shrink: 0;
}
.resizer-v::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 2px;
  width: 2px;
  background: transparent;
  transition: background 0.14s;
}
.resizer-v:hover::after {
  background: var(--accent);
}

.panes-container {
  flex: 1;
  display: flex;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  position: relative;
}
.global-window-controls {
  position: absolute;
  top: 0;
  right: 0;
  height: 38px;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 0 6px 0 4px;
  background: var(--bg-base);
  z-index: 40;
  user-select: none;
}
.global-window-controls.is-macos {
  padding: 0 8px 0 4px;
}
.global-window-controls::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1px;
  background: var(--border-color);
  pointer-events: none;
}
.gwc-sep {
  width: 1px;
  height: 16px;
  background: var(--border-color);
  margin: 0 4px;
  flex-shrink: 0;
}
.gwc-tb-btn {
  width: 26px;
  height: 26px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  border-radius: var(--radius-sm);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}
.gwc-tb-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.gwc-win-btns {
  display: flex;
  align-items: center;
  height: 100%;
  margin-right: -6px;
}
.gwc-win-btn {
  width: 34px;
  height: 38px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.gwc-win-btn:hover,
.gwc-win-btn.is-overlay-hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.gwc-win-btn.is-overlay-active {
  background: var(--bg-active);
  color: var(--text-primary);
}
.gwc-win-close:hover {
  background: #e11d48;
  color: #fff;
}
.panes-container.split-vertical {
  flex-direction: row;
}
.panes-container.split-horizontal {
  flex-direction: column;
}
.pane-slot {
  display: flex;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.panes-container.is-resizing-panes :deep(iframe) {
  pointer-events: none;
}
.pane-resizer {
  flex-shrink: 0;
  background: var(--border-color);
  position: relative;
  transition: background 0.14s;
  z-index: 20;
}
.pane-resizer.is-vertical {
  width: 4px;
  cursor: col-resize;
}
.pane-resizer.is-horizontal {
  height: 4px;
  cursor: row-resize;
}
.pane-resizer:hover,
.panes-container.is-resizing-panes .pane-resizer:active {
  background: var(--accent);
}
.tab-drag-ghost {
  position: fixed;
  z-index: 9500;
  pointer-events: none;
  padding: 5px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--accent);
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 600;
  box-shadow: var(--shadow-md);
  opacity: 0.94;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lightbox-overlay {
  position: fixed;
  inset: 0;
  background: rgba(10, 14, 24, 0.85);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  z-index: 4000;
  padding: 28px;
}
.lightbox-img {
  max-width: 92vw;
  max-height: 84vh;
  border-radius: 8px;
  object-fit: contain;
}
.lightbox-caption {
  color: #e2e8f0;
  font-size: 13px;
}
.lightbox-close {
  position: fixed;
  top: 18px;
  right: 22px;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: none;
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.toast-pill {
  position: fixed;
  bottom: 34px;
  left: 50%;
  transform: translateX(-50%);
  padding: 8px 18px;
  border-radius: var(--radius-pill);
  background: rgba(15, 23, 42, 0.9);
  color: #ffffff;
  font-size: 13px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.22);
  z-index: 4100;
  pointer-events: none;
}
.toast-pill.is-doc-center {
  position: absolute;
  top: 50%;
  bottom: auto;
  left: 50%;
  transform: translate(-50%, -50%);
  max-width: min(560px, 82%);
  padding: 12px 22px;
  border-radius: var(--radius-md);
  text-align: center;
  line-height: 1.5;
  word-break: break-word;
  font-size: 13.5px;
}
.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 8px);
}
.toast-center-enter-active,
.toast-center-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.toast-center-enter-from,
.toast-center-leave-to {
  opacity: 0;
  transform: translate(-50%, -50%) scale(0.96);
}
.os-drop-overlay {
  position: fixed;
  inset: 0;
  z-index: 9400;
  pointer-events: none;
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  border: 2px dashed var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
}
.os-drop-card {
  padding: 12px 22px;
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  border: 1px solid var(--accent);
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
  box-shadow: var(--shadow-md);
}
</style>
