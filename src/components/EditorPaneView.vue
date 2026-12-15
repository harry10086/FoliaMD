<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  X,
  Eye,
  Code2,
  List,
  Map as MapIcon,
  Paperclip,
  Columns2,
  Rows2,
  Download,
  Printer,
  AlertTriangle,
  GitCompare,
  History as HistoryIcon,
  FolderOpen,
  FileText,
  Image as ImageIcon,
  PanelLeftOpen,
  PanelRight,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ExternalLink,
  Pin,
  PinOff,
  Check,
  Terminal as TerminalIcon,
  ImageDown,
  Copy,
  RotateCw,
  MoreHorizontal,
} from "lucide-vue-next";
import MarkdownEditor from "./MarkdownEditor.vue";
import MarkdownPreviewPane from "./MarkdownPreviewPane.vue";
import OutlinePanel from "./OutlinePanel.vue";
import AttachmentBar from "./AttachmentBar.vue";

const TerminalPane = defineAsyncComponent(() => import("./TerminalPane.vue"));
import { toAssetUrl, ipc, isTauriRuntime } from "@/core/ipc/client";
import type { HeadingItem } from "@/core/markdown/outline";
import { getLanguageDisplayNameForFilename } from "@/core/markdown/codeHighlighter";
import { listUniqueRemoteImageUrls } from "@/core/markdown/remoteImages";
import { tabDragState, resetTabDragState } from "@/core/ui/tabDrag";
import { useTabsStore, type EditorPane, type OpenTab } from "@/stores/tabs";
import { useSettingsStore } from "@/stores/settings";
import { useWorkspaceStore } from "@/stores/workspace";
import { useI18n } from "@/core/i18n";

const { t } = useI18n();

const props = defineProps<{
  pane: EditorPane;
  isActivePane: boolean;
  isMacos?: boolean;
  macosTrafficInset?: boolean;
  showExpandSidebarBtn?: boolean;
  windowControlsInset?: number;
}>();

const emit = defineEmits<{
  (e: "export-markdown", tabId: string): void;
  (e: "export-html", tabId: string): void;
  (e: "export-pdf", tabId: string): void;
  (e: "export-word", tabId: string): void;
  (e: "image-lightbox", payload: { src: string; alt: string }): void;
  (e: "expand-sidebar"): void;
}>();

const tabsStore = useTabsStore();
const settings = useSettingsStore();
const wsStore = useWorkspaceStore();

const editorRef = ref<InstanceType<typeof MarkdownEditor> | null>(null);
const tabBarRef = ref<HTMLDivElement | null>(null);
const tabStripRef = ref<HTMLDivElement | null>(null);
const editorSplitRef = ref<HTMLDivElement | null>(null);
const headings = ref<HeadingItem[]>([]);
const cursorInfo = ref({ line: 1, col: 1, words: 0, chars: 0 });
const editorScrollRatio = ref(0);

// Responsive tab-bar width tracking for graceful toolbar overflow
const tabBarWidth = ref(900);
const moreMenuOpen = ref(false);
const moreMenuPos = reactive({ top: 42, right: 12 });
let tabBarResizeObserver: ResizeObserver | null = null;

const effectiveBarWidth = computed(() => {
  const leftInset = (props.macosTrafficInset ? 78 : 0) + (props.showExpandSidebarBtn ? 30 : 0);
  const rightInset = props.windowControlsInset ?? 0;
  return Math.max(0, tabBarWidth.value - leftInset - rightInset);
});

const toolbarTier = computed<"wide" | "medium" | "narrow">(() => {
  const w = effectiveBarWidth.value;
  if (w >= 500) return "wide";
  if (w >= 330) return "medium";
  return "narrow";
});

watch(toolbarTier, (tier) => {
  if (tier === "wide") moreMenuOpen.value = false;
});

function toggleMoreMenu(e: MouseEvent) {
  if (moreMenuOpen.value) {
    moreMenuOpen.value = false;
    return;
  }
  tabListMenuOpen.value = false;
  exportMenuOpen.value = false;
  const btn = e.currentTarget as HTMLElement | null;
  if (btn) {
    const rect = btn.getBoundingClientRect();
    const menuWidth = 216;
    const rawRight = Math.max(8, window.innerWidth - rect.right);
    const maxRight = Math.max(8, window.innerWidth - menuWidth - 8);
    moreMenuPos.top = Math.min(window.innerHeight - 40, rect.bottom + 4);
    moreMenuPos.right = Math.min(rawRight, maxRight);
  }
  moreMenuOpen.value = true;
}

// Independent Source + Preview internal splitter ratio (percentage for left source editor)
const sourceSplitPct = ref(50);
let resizingSourceSplit = false;
const largeSourcePreviewTabs = reactive(new Set<string>());
const isSourcePreviewActive = computed(() => {
  const tab = activeTab.value;
  if (!tab || tab.kind !== "markdown" || tab.editMode !== "source") return false;
  return tab.isLarge ? largeSourcePreviewTabs.has(tab.id) : settings.state.showSourcePreview;
});
function toggleSourcePreview() {
  const tab = activeTab.value;
  if (!tab || tab.kind !== "markdown") return;
  if (tab.isLarge) {
    if (largeSourcePreviewTabs.has(tab.id)) largeSourcePreviewTabs.delete(tab.id);
    else largeSourcePreviewTabs.add(tab.id);
  } else {
    settings.state.showSourcePreview = !settings.state.showSourcePreview;
  }
}

// Tab strip overflow state
const canScrollLeft = ref(false);
const canScrollRight = ref(false);
const tabListMenuOpen = ref(false);
const exportMenuOpen = ref(false);
let stripResizeObserver: ResizeObserver | null = null;

// Pure pointer-based tab drag tracking (avoids Tauri WebView2 HTML5 DnD interception!)
let pendingDrag: {
  paneId: string;
  tabId: string;
  index: number;
  title: string;
  startX: number;
  startY: number;
} | null = null;
let suppressNextTabClick = false;

// Tab right-click context menu
const tabCtx = reactive<{
  visible: boolean;
  x: number;
  y: number;
  tab: OpenTab | null;
}>({
  visible: false,
  x: 0,
  y: 0,
  tab: null,
});

const activeTab = computed(() => {
  if (!props.pane.activeTabId) return null;
  return props.pane.tabs.find((t) => t.id === props.pane.activeTabId) ?? null;
});

const terminalTabs = computed(() => props.pane.tabs.filter((t) => t.kind === "terminal"));

const remoteImageCount = computed(() => {
  const tab = activeTab.value;
  if (!tab || tab.kind !== "markdown" || tab.isVirtual || !tab.content) return 0;
  return listUniqueRemoteImageUrls(tab.content).length;
});

const isDownloadingRemoteImages = computed(() =>
  activeTab.value ? tabsStore.downloadingImagesTabIds.has(activeTab.value.id) : false
);

const failedImgBannerExpanded = ref(true);

function handleDownloadRemoteImages() {
  if (!activeTab.value || isDownloadingRemoteImages.value) return;
  failedImgBannerExpanded.value = true;
  void tabsStore.localizeRemoteImagesInTab(activeTab.value.id, {
    forceRetry: true,
    saveAfter: false,
    silentIfNone: false,
  });
}

function jumpToFailedImageLine(line: number) {
  editorRef.value?.scrollToLine(line);
}

async function copyFailedImageUrl(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    tabsStore.showToast(t("editor.remoteImgCopied"), 1800);
  } catch {
    // ignore clipboard error
  }
}

function openFailedImageUrl(url: string) {
  void ipc.openExternalUrl(url).catch(() => window.open(url, "_blank"));
}

const isSplitSelectionInThisPane = computed(
  () =>
    tabsStore.selectedSplitPaneId === props.pane.id &&
    tabsStore.selectedSplitTabIds.length >= 2
);

const activeBodyDropZone = computed(() =>
  tabDragState.active && tabDragState.bodyPaneId === props.pane.id
    ? tabDragState.bodyZone
    : null
);

function getSplitSelectionOrder(tabId: string): number {
  if (tabsStore.selectedSplitPaneId !== props.pane.id) return 0;
  const idx = tabsStore.selectedSplitTabIds.indexOf(tabId);
  return idx >= 0 ? idx + 1 : 0;
}

function isTabDropBefore(idx: number): boolean {
  return (
    tabDragState.active &&
    tabDragState.hoverPaneId === props.pane.id &&
    tabDragState.hoverTabIndex === idx &&
    tabDragState.hoverSide === "before"
  );
}

function isTabDropAfter(idx: number): boolean {
  return (
    tabDragState.active &&
    tabDragState.hoverPaneId === props.pane.id &&
    tabDragState.hoverTabIndex === idx &&
    tabDragState.hoverSide === "after"
  );
}

const htmlSrcDoc = computed(() => {
  const tab = activeTab.value;
  if (!tab || tab.kind !== "html" || !tab.dirty) return undefined;
  const baseDirUrl = toAssetUrl(tab.path.replace(/[^\\/]+$/, ""));
  const baseTag = `<base href="${baseDirUrl.endsWith("/") ? baseDirUrl : `${baseDirUrl}/`}" />`;
  if (/<head[^>]*>/i.test(tab.content)) {
    return tab.content.replace(/<head[^>]*>/i, (m) => `${m}\n${baseTag}`);
  }
  return `${baseTag}\n${tab.content}`;
});

function updateTabOverflow() {
  const el = tabStripRef.value;
  if (!el) return;
  canScrollLeft.value = el.scrollLeft > 2;
  canScrollRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
}

function scrollTabsBy(delta: number) {
  tabStripRef.value?.scrollBy({ left: delta, behavior: "smooth" });
}

function onTabStripWheel(e: WheelEvent) {
  const el = tabStripRef.value;
  if (!el) return;
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    e.preventDefault();
    el.scrollLeft += e.deltaY;
    updateTabOverflow();
  }
}

function scrollActiveTabIntoView() {
  nextTick(() => {
    const el = tabStripRef.value;
    if (!el) return;
    const activeEl = el.querySelector(".tab-item.active") as HTMLElement | null;
    activeEl?.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" });
    updateTabOverflow();
  });
}

function handleTabClick(tab: OpenTab, e: MouseEvent) {
  if (suppressNextTabClick) {
    suppressNextTabClick = false;
    return;
  }
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    tabsStore.toggleSplitTabSelection(props.pane.id, tab.id);
    return;
  }
  if (tabsStore.selectedSplitTabIds.length > 0) {
    tabsStore.clearSplitSelection();
  }
  tabsStore.selectTab(props.pane.id, tab.id);
}

function openTabContextMenu(tab: OpenTab, e: MouseEvent) {
  e.preventDefault();
  e.stopPropagation();
  tabCtx.visible = true;
  tabCtx.x = Math.min(e.clientX, window.innerWidth - 210);
  tabCtx.y = Math.min(e.clientY, window.innerHeight - 240);
  tabCtx.tab = tab;
}

function closeTabContextMenu() {
  tabCtx.visible = false;
  tabCtx.tab = null;
}

// ===== Pure Pointer-Based Tab Reorder & Cross-Pane / Edge Split =====
function onTabMouseDown(tab: OpenTab, index: number, e: MouseEvent) {
  if (e.button !== 0 || e.ctrlKey || e.metaKey) return;
  // Don't start drag when clicking close or pin icon button
  const targetEl = e.target as HTMLElement | null;
  if (targetEl?.closest("button")) return;

  pendingDrag = {
    paneId: props.pane.id,
    tabId: tab.id,
    index,
    title: tabsStore.getDisplayTabTitle(tab),
    startX: e.clientX,
    startY: e.clientY,
  };

  window.addEventListener("mousemove", onWindowTabDragMove);
  window.addEventListener("mouseup", onWindowTabDragEnd);
  window.addEventListener("keydown", onWindowTabDragKey);
}

function updatePointerDropTarget(clientX: number, clientY: number) {
  tabDragState.clientX = clientX;
  tabDragState.clientY = clientY;
  tabDragState.hoverPaneId = null;
  tabDragState.hoverTabIndex = null;
  tabDragState.hoverSide = null;
  tabDragState.bodyPaneId = null;
  tabDragState.bodyZone = null;

  const els = document.elementsFromPoint(clientX, clientY) as HTMLElement[];

  // 1) Check if hovering over any tab strip (same pane or another pane)
  const stripEl = els.find((el) => el.dataset?.tabStripPane);
  if (stripEl) {
    const targetPaneId = stripEl.dataset.tabStripPane!;
    tabDragState.hoverPaneId = targetPaneId;
    const tabEls = Array.from(stripEl.querySelectorAll<HTMLElement>("[data-tab-index]"));
    if (tabEls.length === 0) {
      tabDragState.hoverTabIndex = 0;
      tabDragState.hoverSide = "before";
      return;
    }

    for (let i = 0; i < tabEls.length; i++) {
      const rect = tabEls[i].getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      if (clientX < midX) {
        tabDragState.hoverTabIndex = i;
        tabDragState.hoverSide = "before";
        return;
      }
    }
    tabDragState.hoverTabIndex = tabEls.length - 1;
    tabDragState.hoverSide = "after";
    return;
  }

  // 2) Otherwise check if hovering over any pane body (left/right edge split or cross-pane move)
  const bodyEl = els.find((el) => el.dataset?.paneBodyId);
  if (bodyEl) {
    const targetPaneId = bodyEl.dataset.paneBodyId!;
    const rect = bodyEl.getBoundingClientRect();
    const relX = (clientX - rect.left) / Math.max(1, rect.width);
    const canSplitMore = tabsStore.panes.length < 3;

    if (canSplitMore && relX >= 0.75) {
      tabDragState.bodyPaneId = targetPaneId;
      tabDragState.bodyZone = "right";
    } else if (canSplitMore && relX <= 0.25) {
      tabDragState.bodyPaneId = targetPaneId;
      tabDragState.bodyZone = "left";
    } else if (tabDragState.sourcePaneId !== targetPaneId) {
      tabDragState.bodyPaneId = targetPaneId;
      tabDragState.bodyZone = "center";
    }
  }
}

function onWindowTabDragMove(e: MouseEvent) {
  if (!pendingDrag) return;
  if (!tabDragState.active) {
    const dist = Math.hypot(e.clientX - pendingDrag.startX, e.clientY - pendingDrag.startY);
    if (dist < 5) return;
    tabDragState.active = true;
    tabDragState.sourcePaneId = pendingDrag.paneId;
    tabDragState.tabId = pendingDrag.tabId;
    tabDragState.sourceIndex = pendingDrag.index;
    tabDragState.title = pendingDrag.title;
    suppressNextTabClick = true;
    document.body.style.userSelect = "none";
  }
  updatePointerDropTarget(e.clientX, e.clientY);
}

function cleanupTabDragListeners() {
  window.removeEventListener("mousemove", onWindowTabDragMove);
  window.removeEventListener("mouseup", onWindowTabDragEnd);
  window.removeEventListener("keydown", onWindowTabDragKey);
  document.body.style.userSelect = "";
}

function onWindowTabDragKey(e: KeyboardEvent) {
  if (e.key === "Escape") {
    pendingDrag = null;
    resetTabDragState();
    cleanupTabDragListeners();
  }
}

function onWindowTabDragEnd() {
  cleanupTabDragListeners();
  const drag = pendingDrag;
  pendingDrag = null;

  if (!drag || !tabDragState.active) {
    resetTabDragState();
    return;
  }

  const srcPaneId = tabDragState.sourcePaneId;
  const tabId = tabDragState.tabId;
  const srcIndex = tabDragState.sourceIndex;

  if (srcPaneId && tabId) {
    if (tabDragState.hoverPaneId && tabDragState.hoverTabIndex !== null) {
      const targetPaneId = tabDragState.hoverPaneId;
      let insertIdx =
        tabDragState.hoverSide === "after"
          ? tabDragState.hoverTabIndex + 1
          : tabDragState.hoverTabIndex;

      if (targetPaneId === srcPaneId) {
        if (srcIndex < insertIdx) insertIdx -= 1;
        if (srcIndex !== insertIdx) {
          tabsStore.reorderTab(srcPaneId, srcIndex, insertIdx);
        }
      } else {
        tabsStore.moveTabToPane(srcPaneId, tabId, targetPaneId, insertIdx);
      }
    } else if (tabDragState.bodyPaneId && tabDragState.bodyZone) {
      if (tabDragState.bodyZone === "left" || tabDragState.bodyZone === "right") {
        tabsStore.splitTabToNewPane(srcPaneId, tabId, tabDragState.bodyZone);
      } else if (tabDragState.bodyPaneId !== srcPaneId) {
        tabsStore.moveTabToPane(srcPaneId, tabId, tabDragState.bodyPaneId);
      }
    }
  }

  resetTabDragState();
  setTimeout(() => {
    suppressNextTabClick = false;
  }, 50);
}

// ===== Resizable Divider for Independent Source + Preview Mode =====
function startSourceSplitResize(e: MouseEvent) {
  e.preventDefault();
  resizingSourceSplit = true;
  window.addEventListener("mousemove", onSourceSplitMove);
  window.addEventListener("mouseup", stopSourceSplitResize);
}
function onSourceSplitMove(e: MouseEvent) {
  if (!resizingSourceSplit || !editorSplitRef.value) return;
  const rect = editorSplitRef.value.getBoundingClientRect();
  const pct = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100;
  sourceSplitPct.value = Math.max(22, Math.min(78, pct));
}
function stopSourceSplitResize() {
  resizingSourceSplit = false;
  window.removeEventListener("mousemove", onSourceSplitMove);
  window.removeEventListener("mouseup", stopSourceSplitResize);
}

function selectTabFromDropdown(tabId: string) {
  tabsStore.selectTab(props.pane.id, tabId);
  tabListMenuOpen.value = false;
  scrollActiveTabIntoView();
}

function focusPane() {
  tabsStore.focusPaneAndReveal(props.pane.id);
}
function handleJumpLine(line: number) {
  editorRef.value?.scrollToLine(line);
}
function handleInsertMarkdown(snippet: string) {
  editorRef.value?.insertTextAtCursor(snippet);
}
function pageUp() {
  editorRef.value?.scrollPageUp();
}
function pageDown() {
  editorRef.value?.scrollPageDown();
}
function scrollTop() {
  editorRef.value?.scrollToTop();
}
function scrollBottom() {
  editorRef.value?.scrollToBottom();
}

function winToggleMaximize() {
  if (isTauriRuntime()) void getCurrentWindow().toggleMaximize();
}

watch(
  () => [props.pane.tabs.length, props.pane.activeTabId],
  () => {
    scrollActiveTabIntoView();
  }
);

onMounted(() => {
  updateTabOverflow();
  if (tabStripRef.value && typeof ResizeObserver !== "undefined") {
    stripResizeObserver = new ResizeObserver(() => updateTabOverflow());
    stripResizeObserver.observe(tabStripRef.value);
  }
  if (tabBarRef.value) {
    tabBarWidth.value = tabBarRef.value.clientWidth;
    if (typeof ResizeObserver !== "undefined") {
      tabBarResizeObserver = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect.width;
        if (typeof w === "number" && w > 0) {
          tabBarWidth.value = w;
        }
      });
      tabBarResizeObserver.observe(tabBarRef.value);
    }
  }
});

onBeforeUnmount(() => {
  stripResizeObserver?.disconnect();
  tabBarResizeObserver?.disconnect();
  cleanupTabDragListeners();
  stopSourceSplitResize();
});

function openFindBar(withReplace = false) {
  editorRef.value?.openFindBar(withReplace);
}

defineExpose({ pageUp, pageDown, scrollTop, scrollBottom, openFindBar });
</script>

<template>
  <section
    class="editor-pane"
    :class="{ 'is-active-pane': isActivePane, 'is-split-pane': tabsStore.panes.length > 1 }"
    @mousedown="focusPane"
  >
    <!-- Top Tab Bar (drag-region placed ONLY on empty spacer so tabs & tooltips work reliably) -->
    <div
      ref="tabBarRef"
      class="tab-bar"
      :class="{
        'macos-traffic-inset': macosTrafficInset,
        'is-narrow': toolbarTier === 'narrow',
      }"
      :style="windowControlsInset ? { paddingRight: `${windowControlsInset + 6}px` } : undefined"
      @dblclick.self="winToggleMaximize"
    >
      <button
        v-if="showExpandSidebarBtn"
        class="tb-btn expand-sidebar-btn"
        @click="emit('expand-sidebar')"
        data-tip="展开左侧文件栏 (Ctrl+Shift+B)"
      >
        <PanelLeftOpen :size="15" />
      </button>

      <!-- Left scroll arrow when tabs overflow -->
      <button
        v-if="canScrollLeft"
        class="tab-scroll-btn"
        @click="scrollTabsBy(-180)"
        data-tip="向左滚动标签栏"
      >
        <ChevronLeft :size="14" />
      </button>

      <div
        ref="tabStripRef"
        class="tab-strip"
        :data-tab-strip-pane="pane.id"
        @wheel="onTabStripWheel"
        @scroll="updateTabOverflow"
      >
        <div
          v-for="(tab, idx) in pane.tabs"
          :key="tab.id"
          class="tab-item"
          :data-tab-index="idx"
          :class="{
            active: pane.activeTabId === tab.id,
            pinned: tab.pinned,
            'split-selected': getSplitSelectionOrder(tab.id) > 0,
            'is-dragging': tabDragState.active && tabDragState.tabId === tab.id,
            'drop-before': isTabDropBefore(idx),
            'drop-after': isTabDropAfter(idx),
          }"
          @mousedown="onTabMouseDown(tab, idx, $event)"
          @click="handleTabClick(tab, $event)"
          @contextmenu="openTabContextMenu(tab, $event)"
          @mousedown.middle.prevent="tabsStore.closeTab(pane.id, tab.id)"
          :data-tip="
            tab.isExternal
              ? `${tab.path}\n${t('editor.externalTabTip')}`
              : `${tab.path}\n按住拖动排序或拖至编辑区边缘分栏 · Ctrl+点击多选合并分栏 · 右键固定`
          "
        >
          <span v-if="getSplitSelectionOrder(tab.id) > 0" class="split-order-badge">
            {{ getSplitSelectionOrder(tab.id) }}
          </span>
          <TerminalIcon v-if="tab.kind === 'terminal'" :size="13" class="tab-term-ico" />
          <ExternalLink v-else-if="tab.isExternal" :size="12" class="tab-external-ico" />
          <span v-if="tab.dirty" class="dirty-dot" />
          <span class="tab-title">{{ tabsStore.getDisplayTabTitle(tab) }}</span>

          <!-- Pinned tabs show Pin icon (click to unpin); normal tabs show larger crisp Close button -->
          <button
            v-if="tab.pinned"
            class="tab-pin-btn"
            @click.stop="tabsStore.togglePinTab(pane.id, tab.id)"
            data-tip="已固定（点击取消固定）"
          >
            <Pin :size="13" :stroke-width="2.2" />
          </button>
          <button
            v-else
            class="tab-close"
            @click.stop="tabsStore.closeTab(pane.id, tab.id)"
            data-tip="关闭标签 (Ctrl+W)"
          >
            <X :size="14" :stroke-width="2.2" />
          </button>

          <!-- Chrome-style smooth inverted concave bottom corners for the active tab -->
          <template v-if="pane.activeTabId === tab.id">
            <svg class="tab-curve tab-curve-left" width="9" height="9" viewBox="0 0 9 9" aria-hidden="true">
              <path d="M 0 9 L 0 8.5 A 7.5 7.5 0 0 0 7.5 1 L 7.5 0 L 9 0 L 9 9 Z" fill="var(--bg-surface)" />
              <path d="M 0 8.5 A 7.5 7.5 0 0 0 7.5 1 L 7.5 0" fill="none" stroke="var(--border-color)" stroke-width="1" />
            </svg>
            <svg class="tab-curve tab-curve-right" width="9" height="9" viewBox="0 0 9 9" aria-hidden="true">
              <path d="M 0 9 L 0 8.5 A 7.5 7.5 0 0 0 7.5 1 L 7.5 0 L 9 0 L 9 9 Z" fill="var(--bg-surface)" />
              <path d="M 0 8.5 A 7.5 7.5 0 0 0 7.5 1 L 7.5 0" fill="none" stroke="var(--border-color)" stroke-width="1" />
            </svg>
          </template>
        </div>

        <!-- Dedicated window drag spacer right after the tabs -->
        <div class="tab-drag-spacer" data-tauri-drag-region @dblclick="winToggleMaximize" />
      </div>

      <!-- Ctrl+Click Multi-Tab Split Action Pill (appears when 2 or 3 tabs are selected) -->
      <div v-if="isSplitSelectionInThisPane" class="split-merge-pill">
        <button
          class="split-merge-btn"
          @click="tabsStore.mergeSelectedTabsToColumns()"
          :data-tip="t('editor.mergeSplitTip', { count: tabsStore.selectedSplitTabIds.length })"
        >
          <Check :size="13" />
          <span>{{ t("editor.mergeSplitBtn", { count: tabsStore.selectedSplitTabIds.length }) }}</span>
        </button>
        <button
          v-if="tabsStore.selectedSplitTabIds.length === 2"
          class="split-merge-btn"
          @click="tabsStore.diffSelectedTabs()"
          :data-tip="t('editor.diffSelectedTip')"
        >
          <GitCompare :size="13" />
          <span>{{ t("editor.diffSelectedBtn") }}</span>
        </button>
        <button
          class="split-cancel-btn"
          @click="tabsStore.clearSplitSelection()"
          :data-tip="t('editor.cancelMultiSelect')"
        >
          <X :size="13" />
        </button>
      </div>

      <!-- Right scroll arrow + All Tabs dropdown -->
      <button
        v-if="canScrollRight"
        class="tab-scroll-btn"
        @click="scrollTabsBy(180)"
        :data-tip="t('editor.scrollTabsRight')"
      >
        <ChevronRight :size="14" />
      </button>

      <div v-if="pane.tabs.length > 0" class="tab-list-dropdown-wrap">
        <button
          class="tb-btn"
          :class="{ active: tabListMenuOpen }"
          @click.stop="tabListMenuOpen = !tabListMenuOpen"
          :data-tip="t('editor.allTabsTip', { count: pane.tabs.length })"
        >
          <ChevronDown :size="14" />
        </button>

        <div v-if="tabListMenuOpen" class="tab-dropdown-backdrop" @click="tabListMenuOpen = false" />
        <div v-if="tabListMenuOpen" class="tab-dropdown-menu" @click.stop>
          <div class="td-header">
            <span>{{ t("editor.openTabsHeader", { count: pane.tabs.length }) }}</span>
            <div class="td-header-actions">
              <button
                v-if="activeTab && pane.tabs.length > 1"
                class="td-mini-link"
                @click="tabsStore.closeOtherTabs(pane.id, activeTab.id); tabListMenuOpen = false"
              >
                {{ t("editor.closeOthers") }}
              </button>
              <button
                class="td-mini-link danger"
                @click="tabsStore.closeAllTabs(pane.id); tabListMenuOpen = false"
              >
                {{ t("editor.closeUnpinned") }}
              </button>
            </div>
          </div>
          <div class="td-list">
            <div
              v-for="tab in pane.tabs"
              :key="tab.id"
              class="td-item"
              :class="{ active: pane.activeTabId === tab.id }"
              @click="selectTabFromDropdown(tab.id)"
            >
              <Pin v-if="tab.pinned" :size="12" class="td-pin-ico" />
              <span v-if="tab.dirty" class="dirty-dot" />
              <span class="td-name">{{ tabsStore.getDisplayTabTitle(tab) }}</span>
              <button
                v-if="!tab.pinned"
                class="td-close"
                @click.stop="tabsStore.closeTab(pane.id, tab.id)"
                :data-tip="t('common.close')"
              >
                <X :size="14" :stroke-width="2.2" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Pane Toolbar: Responsive tiers (wide / medium / narrow) so tabs & buttons never clip -->
      <div class="pane-toolbar">
        <template v-if="activeTab && activeTab.kind === 'markdown'">
          <button
            class="tb-btn"
            :class="{ active: activeTab.editMode === 'live' }"
            @click="activeTab.editMode = activeTab.editMode === 'live' ? 'source' : 'live'"
            :data-tip="activeTab.editMode === 'live' ? t('editor.modeLiveTip') : t('editor.modeSourceTip')"
          >
            <Eye v-if="activeTab.editMode === 'live'" :size="15" />
            <Code2 v-else :size="15" />
          </button>
          <button
            v-if="toolbarTier === 'wide' && activeTab.editMode === 'source'"
            class="tb-btn"
            :class="{ active: isSourcePreviewActive }"
            @click="toggleSourcePreview"
            :data-tip="isSourcePreviewActive ? t('editor.hideSourcePreviewTip') : t('editor.showSourcePreviewTip')"
          >
            <PanelRight :size="15" />
          </button>
          <button
            v-if="toolbarTier !== 'narrow'"
            class="tb-btn"
            :class="{ active: settings.state.showOutline }"
            @click="settings.state.showOutline = !settings.state.showOutline"
            :data-tip="t('editor.outlineTip')"
          >
            <List :size="15" />
          </button>
          <button
            v-if="toolbarTier !== 'narrow'"
            class="tb-btn"
            :class="{ active: settings.state.showMinimap }"
            @click="settings.state.showMinimap = !settings.state.showMinimap"
            :data-tip="t('editor.minimapTip')"
          >
            <MapIcon :size="15" />
          </button>
          <template v-if="toolbarTier === 'wide'">
            <button
              v-if="!activeTab.isVirtual"
              class="tb-btn tb-remote-img-btn"
              :class="{ 'has-remote': remoteImageCount > 0, 'is-busy': isDownloadingRemoteImages }"
              :disabled="isDownloadingRemoteImages"
              @click="handleDownloadRemoteImages"
              :data-tip="
                isDownloadingRemoteImages
                  ? t('editor.downloadingImagesTip')
                  : remoteImageCount > 0
                    ? t('editor.downloadImagesCountTip', { count: remoteImageCount })
                    : t('editor.downloadImagesTip')
              "
            >
              <ImageDown :size="15" />
              <span v-if="remoteImageCount > 0 && !isDownloadingRemoteImages" class="tb-remote-dot" />
            </button>
            <button
              v-if="!activeTab.isVirtual"
              class="tb-btn"
              :class="{ active: settings.state.showAttachmentsBar }"
              @click="settings.state.showAttachmentsBar = !settings.state.showAttachmentsBar"
              :data-tip="t('editor.attachmentsTip')"
            >
              <Paperclip :size="15" />
            </button>
            <button
              v-if="!activeTab.isVirtual"
              class="tb-btn"
              @click="tabsStore.openHistoryModal(activeTab.id)"
              :data-tip="t('editor.historyTip')"
            >
              <HistoryIcon :size="15" />
            </button>
            <div class="export-dropdown-wrap">
              <button
                class="tb-btn"
                :class="{ active: exportMenuOpen }"
                @click.stop="exportMenuOpen = !exportMenuOpen; tabListMenuOpen = false; moreMenuOpen = false"
                :data-tip="t('editor.exportMenuTip')"
              >
                <Download :size="15" />
              </button>
              <div v-if="exportMenuOpen" class="tab-dropdown-backdrop" @click="exportMenuOpen = false" />
              <div v-if="exportMenuOpen" class="export-dropdown-menu" @click.stop>
                <button
                  class="export-menu-item"
                  @click="exportMenuOpen = false; emit('export-html', activeTab.id)"
                >
                  <Download :size="14" />
                  <span>{{ t("editor.exportHtmlItem") }}</span>
                </button>
                <button
                  class="export-menu-item"
                  @click="exportMenuOpen = false; emit('export-pdf', activeTab.id)"
                >
                  <Printer :size="14" />
                  <span>{{ t("editor.exportPdfItem") }}</span>
                </button>
                <button
                  class="export-menu-item"
                  @click="exportMenuOpen = false; emit('export-word', activeTab.id)"
                >
                  <FileText :size="14" />
                  <span>{{ t("editor.exportWordItem") }}</span>
                </button>
              </div>
            </div>
          </template>
        </template>

        <template v-else-if="activeTab && activeTab.kind === 'html'">
          <button
            class="tb-btn"
            :class="{ active: activeTab.editMode === 'live' }"
            @click="activeTab.editMode = activeTab.editMode === 'live' ? 'source' : 'live'"
            :data-tip="activeTab.editMode === 'live' ? t('editor.htmlLiveTip') : t('editor.htmlSourceTip')"
          >
            <Eye v-if="activeTab.editMode === 'live'" :size="15" />
            <Code2 v-else :size="15" />
          </button>
          <template v-if="toolbarTier === 'wide'">
            <button
              v-if="activeTab.editMode === 'source'"
              class="tb-btn"
              :class="{ active: settings.state.showMinimap }"
              @click="settings.state.showMinimap = !settings.state.showMinimap"
              :data-tip="t('editor.minimapTip')"
            >
              <MapIcon :size="15" />
            </button>
            <button
              class="tb-btn"
              @click="ipc.openSystemPath(activeTab.path)"
              :data-tip="t('editor.openInBrowserTip')"
            >
              <ExternalLink :size="14" />
            </button>
          </template>
        </template>

        <template v-else-if="activeTab && activeTab.kind === 'other'">
          <button
            v-if="toolbarTier !== 'narrow'"
            class="tb-btn"
            :class="{ active: settings.state.showMinimap }"
            @click="settings.state.showMinimap = !settings.state.showMinimap"
            :data-tip="t('editor.minimapTip')"
          >
            <MapIcon :size="15" />
          </button>
          <button
            v-if="toolbarTier === 'wide' && !activeTab.isVirtual"
            class="tb-btn"
            @click="tabsStore.openHistoryModal(activeTab.id)"
            :data-tip="t('editor.historyTip')"
          >
            <HistoryIcon :size="15" />
          </button>
        </template>

        <template v-if="toolbarTier === 'wide'">
          <div class="tb-sep" />
          <button
            class="tb-btn"
            :class="{ active: tabsStore.splitDirection === 'vertical' }"
            @click="tabsStore.toggleSplit('vertical')"
            :data-tip="
              tabsStore.panes.length === 1
                ? t('editor.splitVert1')
                : tabsStore.panes.length === 2 && tabsStore.splitDirection === 'vertical'
                  ? t('editor.splitVert2')
                  : t('editor.splitVertReset')
            "
          >
            <Columns2 :size="15" />
          </button>
          <button
            class="tb-btn"
            :class="{ active: tabsStore.splitDirection === 'horizontal' }"
            @click="tabsStore.toggleSplit('horizontal')"
            :data-tip="
              tabsStore.panes.length === 1
                ? t('editor.splitHoriz1')
                : tabsStore.panes.length === 2 && tabsStore.splitDirection === 'horizontal'
                  ? t('editor.splitHoriz2')
                  : tabsStore.splitDirection === 'horizontal'
                    ? t('editor.splitHorizReset')
                    : t('editor.splitHorizSwitch')
            "
          >
            <Rows2 :size="15" />
          </button>
        </template>

        <!-- Overflow "More Tools" button when pane is medium/narrow -->
        <button
          v-if="toolbarTier !== 'wide'"
          class="tb-btn tb-more-btn"
          :class="{ active: moreMenuOpen }"
          @click.stop="toggleMoreMenu($event)"
          :data-tip="t('editor.moreToolsTip')"
        >
          <MoreHorizontal :size="15" />
          <span
            v-if="activeTab?.kind === 'markdown' && !activeTab.isVirtual && remoteImageCount > 0 && !isDownloadingRemoteImages"
            class="tb-remote-dot"
          />
        </button>

        <button
          v-if="tabsStore.panes.length > 1"
          class="tb-btn"
          @click="tabsStore.closeSplitPane(pane.id)"
          :data-tip="t('editor.closePaneTip')"
        >
          <X :size="15" />
        </button>
      </div>
    </div>

    <!-- Teleported Overflow Tools Menu (never clipped by narrow pane overflow:hidden) -->
    <Teleport to="body">
      <div v-if="moreMenuOpen" class="tab-dropdown-backdrop" @click="moreMenuOpen = false" />
      <div
        v-if="moreMenuOpen"
        class="more-tools-menu"
        :style="{ top: `${moreMenuPos.top}px`, right: `${moreMenuPos.right}px` }"
        @click.stop
      >
        <template v-if="activeTab && activeTab.kind === 'markdown'">
          <button
            v-if="activeTab.editMode === 'source'"
            class="more-menu-item"
            :class="{ active: isSourcePreviewActive }"
            @click="toggleSourcePreview(); moreMenuOpen = false"
          >
            <PanelRight :size="14" />
            <span class="more-item-label">{{ t("editor.menuSourcePreview") }}</span>
            <Check v-if="isSourcePreviewActive" :size="13" class="more-item-check" />
          </button>
          <button
            v-if="toolbarTier === 'narrow'"
            class="more-menu-item"
            :class="{ active: settings.state.showOutline }"
            @click="settings.state.showOutline = !settings.state.showOutline; moreMenuOpen = false"
          >
            <List :size="14" />
            <span class="more-item-label">{{ t("editor.menuOutline") }}</span>
            <Check v-if="settings.state.showOutline" :size="13" class="more-item-check" />
          </button>
          <button
            v-if="toolbarTier === 'narrow'"
            class="more-menu-item"
            :class="{ active: settings.state.showMinimap }"
            @click="settings.state.showMinimap = !settings.state.showMinimap; moreMenuOpen = false"
          >
            <MapIcon :size="14" />
            <span class="more-item-label">{{ t("editor.menuMinimap") }}</span>
            <Check v-if="settings.state.showMinimap" :size="13" class="more-item-check" />
          </button>
          <button
            v-if="!activeTab.isVirtual"
            class="more-menu-item"
            :disabled="isDownloadingRemoteImages"
            @click="moreMenuOpen = false; handleDownloadRemoteImages()"
          >
            <ImageDown :size="14" />
            <span class="more-item-label">{{ t("editor.menuDownloadImages") }}</span>
            <span v-if="remoteImageCount > 0" class="more-item-badge">{{ remoteImageCount }}</span>
          </button>
          <button
            v-if="!activeTab.isVirtual"
            class="more-menu-item"
            :class="{ active: settings.state.showAttachmentsBar }"
            @click="settings.state.showAttachmentsBar = !settings.state.showAttachmentsBar; moreMenuOpen = false"
          >
            <Paperclip :size="14" />
            <span class="more-item-label">{{ t("editor.menuAttachments") }}</span>
            <Check v-if="settings.state.showAttachmentsBar" :size="13" class="more-item-check" />
          </button>
          <button
            v-if="!activeTab.isVirtual"
            class="more-menu-item"
            @click="moreMenuOpen = false; tabsStore.openHistoryModal(activeTab.id)"
          >
            <HistoryIcon :size="14" />
            <span class="more-item-label">{{ t("editor.menuHistory") }}</span>
          </button>
          <div class="more-menu-sep" />
          <button
            class="more-menu-item"
            @click="moreMenuOpen = false; emit('export-html', activeTab.id)"
          >
            <Download :size="14" />
            <span class="more-item-label">{{ t("editor.exportHtmlItem") }}</span>
          </button>
          <button
            class="more-menu-item"
            @click="moreMenuOpen = false; emit('export-pdf', activeTab.id)"
          >
            <Printer :size="14" />
            <span class="more-item-label">{{ t("editor.exportPdfItem") }}</span>
          </button>
          <button
            class="more-menu-item"
            @click="moreMenuOpen = false; emit('export-word', activeTab.id)"
          >
            <FileText :size="14" />
            <span class="more-item-label">{{ t("editor.exportWordItem") }}</span>
          </button>
          <div class="more-menu-sep" />
        </template>

        <template v-else-if="activeTab && activeTab.kind === 'html'">
          <button
            v-if="activeTab.editMode === 'source'"
            class="more-menu-item"
            :class="{ active: settings.state.showMinimap }"
            @click="settings.state.showMinimap = !settings.state.showMinimap; moreMenuOpen = false"
          >
            <MapIcon :size="14" />
            <span class="more-item-label">{{ t("editor.menuMinimap") }}</span>
            <Check v-if="settings.state.showMinimap" :size="13" class="more-item-check" />
          </button>
          <button
            class="more-menu-item"
            @click="moreMenuOpen = false; ipc.openSystemPath(activeTab.path)"
          >
            <ExternalLink :size="14" />
            <span class="more-item-label">{{ t("editor.openInBrowserTip") }}</span>
          </button>
          <div class="more-menu-sep" />
        </template>

        <template v-else-if="activeTab && activeTab.kind === 'other'">
          <button
            v-if="toolbarTier === 'narrow'"
            class="more-menu-item"
            :class="{ active: settings.state.showMinimap }"
            @click="settings.state.showMinimap = !settings.state.showMinimap; moreMenuOpen = false"
          >
            <MapIcon :size="14" />
            <span class="more-item-label">{{ t("editor.menuMinimap") }}</span>
            <Check v-if="settings.state.showMinimap" :size="13" class="more-item-check" />
          </button>
          <button
            v-if="!activeTab.isVirtual"
            class="more-menu-item"
            @click="moreMenuOpen = false; tabsStore.openHistoryModal(activeTab.id)"
          >
            <HistoryIcon :size="14" />
            <span class="more-item-label">{{ t("editor.menuHistory") }}</span>
          </button>
          <div class="more-menu-sep" />
        </template>

        <button
          class="more-menu-item"
          :class="{ active: tabsStore.splitDirection === 'vertical' }"
          @click="moreMenuOpen = false; tabsStore.toggleSplit('vertical')"
        >
          <Columns2 :size="14" />
          <span class="more-item-label">{{ t("editor.menuSplitVert") }}</span>
          <Check v-if="tabsStore.splitDirection === 'vertical'" :size="13" class="more-item-check" />
        </button>
        <button
          class="more-menu-item"
          :class="{ active: tabsStore.splitDirection === 'horizontal' }"
          @click="moreMenuOpen = false; tabsStore.toggleSplit('horizontal')"
        >
          <Rows2 :size="14" />
          <span class="more-item-label">{{ t("editor.menuSplitHoriz") }}</span>
          <Check v-if="tabsStore.splitDirection === 'horizontal'" :size="13" class="more-item-check" />
        </button>
      </div>
    </Teleport>

    <!-- External Modification / Deletion Conflict Banner -->
    <div v-if="activeTab?.externalConflict" class="conflict-banner">
      <div class="conflict-msg">
        <AlertTriangle :size="15" />
        <span v-if="activeTab.externalConflict.kind === 'modified'">
          {{ t("editor.conflictModified", { name: activeTab.name }) }}
        </span>
        <span v-else>
          {{ t("editor.conflictDeleted", { name: activeTab.name }) }}
        </span>
      </div>
      <div class="conflict-actions">
        <template v-if="activeTab.externalConflict.kind === 'modified'">
          <button class="c-btn" @click="tabsStore.openConflictDiff(activeTab.id)">
            <GitCompare :size="13" /> {{ t("editor.compareDiff") }}
          </button>
          <button class="c-btn" @click="tabsStore.reloadTabFromDisk(activeTab.id)">
            {{ t("editor.reloadFromDisk") }}
          </button>
          <button class="c-btn primary" @click="tabsStore.keepLocalAndOverwrite(activeTab.id)">
            {{ t("editor.keepLocalOverwrite") }}
          </button>
        </template>
        <template v-else>
          <button class="c-btn primary" @click="tabsStore.keepLocalAndOverwrite(activeTab.id)">
            {{ t("editor.rewriteToDisk") }}
          </button>
          <button class="c-btn" @click="tabsStore.closeTab(pane.id, activeTab.id, true)">
            {{ t("editor.closeTab") }}
          </button>
        </template>
      </div>
    </div>

    <!-- Failed Remote Image Downloads Banner (click any line badge to locate immediately) -->
    <div
      v-if="activeTab?.remoteImageFailures && activeTab.remoteImageFailures.length > 0"
      class="remote-img-fail-banner"
    >
      <div class="rif-header">
        <div class="rif-title">
          <AlertTriangle :size="14" />
          <span>{{ t("editor.remoteImgFailBannerTitle", { count: activeTab.remoteImageFailures.length }) }}</span>
        </div>
        <div class="rif-actions">
          <button
            class="c-btn primary"
            :disabled="isDownloadingRemoteImages"
            @click="handleDownloadRemoteImages"
          >
            <RotateCw :size="12" :class="{ spin: isDownloadingRemoteImages }" />
            {{ t("editor.remoteImgRetryAll") }}
          </button>
          <button class="c-btn" @click="failedImgBannerExpanded = !failedImgBannerExpanded">
            {{ failedImgBannerExpanded ? t("editor.remoteImgHideList") : t("editor.remoteImgShowList") }}
          </button>
          <button
            class="rif-close-btn"
            @click="tabsStore.dismissRemoteImageFailures(activeTab.id)"
            :title="t('common.close')"
          >
            <X :size="14" />
          </button>
        </div>
      </div>

      <div v-if="failedImgBannerExpanded" class="rif-list">
        <div
          v-for="(item, idx) in activeTab.remoteImageFailures"
          :key="`${item.url}-${idx}`"
          class="rif-row"
          @click="jumpToFailedImageLine(item.lines[0] ?? 1)"
        >
          <div class="rif-line-badges" @click.stop>
            <button
              v-for="ln in item.lines"
              :key="ln"
              class="rif-line-btn"
              @click="jumpToFailedImageLine(ln)"
            >
              {{ t("editor.remoteImgLineBadge", { line: ln }) }}
            </button>
          </div>
          <span class="rif-url" :title="item.url">{{ item.url }}</span>
          <span class="rif-reason" :title="item.reason">{{ item.reason }}</span>
          <div class="rif-row-ops" @click.stop>
            <button
              class="rif-icon-btn"
              @click="copyFailedImageUrl(item.url)"
              :data-tip="t('editor.remoteImgCopyUrlTip')"
            >
              <Copy :size="12" />
            </button>
            <button
              class="rif-icon-btn"
              @click="openFailedImageUrl(item.url)"
              :data-tip="t('editor.remoteImgOpenUrlTip')"
            >
              <ExternalLink :size="12" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Main Pane Workspace (also acts as pointer drag-to-split target) -->
    <div class="pane-content" :data-pane-body-id="pane.id">
      <!-- Visual drop overlay when dragging a tab onto left/right edge or across panes -->
      <div v-if="activeBodyDropZone" class="pane-drop-overlay" :class="`zone-${activeBodyDropZone}`">
        <span class="drop-label">
          {{
            activeBodyDropZone === "right"
              ? t("editor.dropSplitRight")
              : activeBodyDropZone === "left"
                ? t("editor.dropSplitLeft")
                : t("editor.dropMovePane")
          }}
        </span>
      </div>

      <template v-if="activeTab">
        <!-- Markdown / Plain Text Editor (+ Optional Independent Source+Preview Side-by-Side) -->
        <template v-if="activeTab.kind === 'markdown' || activeTab.kind === 'other'">
          <div class="editor-and-outline">
            <div ref="editorSplitRef" class="editor-and-source-preview">
              <div
                class="source-editor-slot"
                :style="
                  isSourcePreviewActive
                    ? { flex: `${sourceSplitPct} 1 0%` }
                    : { flex: '1 1 0%' }
                "
              >
                <KeepAlive :max="4">
                  <MarkdownEditor
                    v-if="!activeTab.isLarge"
                    :key="activeTab.id"
                    ref="editorRef"
                    :tab="activeTab"
                    @outline-change="(h) => (headings = h)"
                    @cursor-change="(c) => (cursorInfo = c)"
                    @scroll-ratio="(r) => (editorScrollRatio = r)"
                    @image-lightbox="(p) => emit('image-lightbox', p)"
                    @save-as-markdown="emit('export-markdown', activeTab.id)"
                  />
                </KeepAlive>
                <MarkdownEditor
                  v-if="activeTab.isLarge"
                  :key="activeTab.id"
                  ref="editorRef"
                  :tab="activeTab"
                  @outline-change="(h) => (headings = h)"
                  @cursor-change="(c) => (cursorInfo = c)"
                  @scroll-ratio="(r) => (editorScrollRatio = r)"
                  @image-lightbox="(p) => emit('image-lightbox', p)"
                  @save-as-markdown="emit('export-markdown', activeTab.id)"
                />
              </div>

              <template v-if="isSourcePreviewActive">
                <div
                  class="source-split-resizer"
                  :data-tip="t('editor.sourceSplitTip')"
                  @mousedown="startSourceSplitResize"
                  @dblclick="sourceSplitPct = 50"
                />
                <div
                  class="source-preview-slot"
                  :style="{ flex: `${100 - sourceSplitPct} 1 0%` }"
                >
                  <MarkdownPreviewPane
                    :content="activeTab.content"
                    :note-path="activeTab.path"
                    :scroll-ratio="editorScrollRatio"
                    @image-lightbox="(p) => emit('image-lightbox', p)"
                    @close="toggleSourcePreview"
                  />
                </div>
              </template>
            </div>

            <OutlinePanel
              v-if="settings.state.showOutline && activeTab.kind === 'markdown'"
              :headings="headings"
              :active-line="cursorInfo.line"
              @jump="handleJumpLine"
            />
          </div>
          <AttachmentBar
            v-if="settings.state.showAttachmentsBar && activeTab.kind === 'markdown' && !activeTab.isVirtual"
            :note-path="activeTab.path"
            @insert-markdown="handleInsertMarkdown"
            @preview-image="(p) => emit('image-lightbox', p)"
          />
        </template>

        <!-- HTML Browse & Source Edit -->
        <template v-else-if="activeTab.kind === 'html'">
          <div v-if="activeTab.editMode === 'live'" class="html-viewer">
            <iframe
              v-if="activeTab.dirty"
              :srcdoc="htmlSrcDoc"
              sandbox="allow-scripts allow-same-origin"
              class="html-frame"
            />
            <iframe
              v-else
              :key="`${activeTab.path}-${activeTab.mtimeMs}`"
              :src="toAssetUrl(activeTab.path, activeTab.mtimeMs, activeTab.path)"
              sandbox="allow-scripts allow-same-origin"
              class="html-frame"
            />
          </div>
          <div v-else class="editor-and-outline">
            <MarkdownEditor
              :key="activeTab.id"
              ref="editorRef"
              :tab="activeTab"
              @cursor-change="(c) => (cursorInfo = c)"
            />
          </div>
        </template>

        <!-- Image Viewer -->
        <div v-else-if="activeTab.kind === 'image'" class="asset-viewer">
          <div class="asset-preview-card">
            <img
              :src="toAssetUrl(activeTab.path, activeTab.mtimeMs)"
              :alt="activeTab.name"
              class="asset-image"
              @click="
                emit('image-lightbox', {
                  src: toAssetUrl(activeTab.path, activeTab.mtimeMs),
                  alt: activeTab.name,
                })
              "
            />
            <div class="asset-caption">
              <ImageIcon :size="14" />
              <span>{{ activeTab.path }}</span>
            </div>
          </div>
        </div>

        <!-- PDF Viewer -->
        <div v-else-if="activeTab.kind === 'pdf'" class="pdf-viewer">
          <iframe :src="toAssetUrl(activeTab.path, activeTab.mtimeMs)" class="pdf-frame" />
          <div class="pdf-fallback-bar">
            <span>{{ activeTab.name }}</span>
            <button class="c-btn" @click="ipc.openSystemPath(activeTab.path)">
              {{ t("editor.openPdfSystem") }}
            </button>
          </div>
        </div>
      </template>

      <!-- Keep all open TerminalPane instances mounted with v-show so switching/closing sibling tabs never restarts the terminal -->
      <TerminalPane
        v-for="termTab in terminalTabs"
        :key="termTab.id"
        v-show="activeTab?.id === termTab.id"
        :tab-id="termTab.id"
        :cwd="termTab.path"
        :workspace-name="termTab.name"
        :visible="activeTab?.id === termTab.id"
      />

      <div v-if="!activeTab" class="welcome-state">
        <div class="welcome-card">
          <div class="welcome-hero">
            <img src="/logo.svg" alt="FoliaMD" class="welcome-icon" />
            <div class="welcome-logo">FoliaMD</div>
          </div>
          <p class="welcome-sub">{{ t("app.tagline") }}</p>
          <div class="welcome-actions">
            <button class="welcome-btn primary" @click="wsStore.pickAndAddWorkspace()">
              <FolderOpen :size="16" /> {{ t("sidebar.openFolderBtn") }}
            </button>
            <button class="welcome-btn" @click="tabsStore.pickAndOpenExternalFiles(pane.id)">
              <FileText :size="16" /> {{ t("sidebar.openExternalFileBtn") }}
            </button>
          </div>
          <div v-if="tabsStore.recentFiles.length > 0" class="welcome-recent">
            <div class="wr-title">{{ t("sidebar.recentTitle") }}</div>
            <button
              v-for="r in tabsStore.recentFiles.slice(0, 5)"
              :key="r.path"
              class="wr-item"
              :title="r.path"
              @click="tabsStore.openFile(r.path, { paneId: pane.id, workspaceId: r.workspaceId })"
            >
              <FileText :size="14" class="wr-ico" />
              <span class="wr-name">{{ r.name }}</span>
              <span class="wr-path">{{ r.path }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="activeTab" class="pane-status">
      <div class="status-left">
        <span class="status-chip">
          <template v-if="activeTab.kind === 'html'">
            {{ activeTab.editMode === "live" ? t("editor.statusHtmlLive") : t("editor.statusHtmlSource") }}
          </template>
          <template v-else-if="activeTab.kind === 'markdown'">
            {{
              activeTab.editMode === "live"
                ? t("editor.statusLive")
                : activeTab.isLarge
                  ? t("editor.statusSourceLarge")
                  : t("editor.statusSourceSplit")
            }}
          </template>
          <template v-else-if="activeTab.kind === 'terminal'">{{ t("editor.statusTerminal") }}</template>
          <template v-else-if="activeTab.kind === 'other'">{{ getLanguageDisplayNameForFilename(activeTab.name) }}</template>
          <template v-else>{{ activeTab.kind.toUpperCase() }}</template>
        </span>
        <template v-if="activeTab.kind !== 'terminal'">
          <span v-if="activeTab.isExternal" class="status-external-chip" :title="activeTab.path">
            {{ t("editor.statusExternalBadge") }}
          </span>
          <span v-if="activeTab.dirty" class="status-dirty">{{ t("editor.statusUnsaved") }}</span>
          <span v-else class="status-saved">{{ t("editor.statusSaved") }}</span>
        </template>
      </div>
      <div class="status-right">
        <template v-if="activeTab.kind === 'markdown' || activeTab.kind === 'html' || activeTab.kind === 'other'">
          <span>{{ t("editor.statusLineCol", { line: cursorInfo.line, col: cursorInfo.col }) }}</span>
          <span v-if="activeTab.kind === 'markdown'">{{ t("editor.statusWords", { count: cursorInfo.words }) }}</span>
          <span>{{ activeTab.encoding }}{{ activeTab.hasBom ? " BOM" : "" }}</span>
          <span>{{ activeTab.lineEnding }}</span>
        </template>
      </div>
    </div>

    <!-- Tab Right-Click Context Menu -->
    <Teleport to="body">
      <div
        v-if="tabCtx.visible && tabCtx.tab"
        class="tab-ctx-backdrop"
        @click="closeTabContextMenu"
        @contextmenu.prevent="closeTabContextMenu"
      >
        <div
          class="tab-ctx-menu"
          :style="{ left: `${tabCtx.x}px`, top: `${tabCtx.y}px` }"
          @click.stop
        >
          <button
            class="tab-ctx-item"
            @click="tabsStore.togglePinTab(pane.id, tabCtx.tab.id); closeTabContextMenu()"
          >
            <PinOff v-if="tabCtx.tab.pinned" :size="14" />
            <Pin v-else :size="14" />
            <span>{{ tabCtx.tab.pinned ? t("editor.tabUnpin") : t("editor.tabPin") }}</span>
          </button>

          <button
            v-if="tabsStore.panes.length < 3"
            class="tab-ctx-item"
            @click="tabsStore.splitTabToNewPane(pane.id, tabCtx.tab.id, 'right'); closeTabContextMenu()"
          >
            <Columns2 :size="14" />
            <span>{{ t("editor.tabSplitRight") }}</span>
          </button>

          <button
            v-if="
              activeTab &&
              tabCtx.tab.id !== activeTab.id &&
              (activeTab.kind === 'markdown' || activeTab.kind === 'html' || activeTab.kind === 'other') &&
              (tabCtx.tab.kind === 'markdown' || tabCtx.tab.kind === 'html' || tabCtx.tab.kind === 'other')
            "
            class="tab-ctx-item"
            @click="tabsStore.openFilesDiff(activeTab.path, tabCtx.tab.path); closeTabContextMenu()"
          >
            <GitCompare :size="14" />
            <span>{{ t("editor.tabDiffActive") }}</span>
          </button>

          <button
            v-if="isSplitSelectionInThisPane"
            class="tab-ctx-item"
            @click="tabsStore.mergeSelectedTabsToColumns(); closeTabContextMenu()"
          >
            <Check :size="14" />
            <span>{{ t("editor.tabMergeSelected", { count: tabsStore.selectedSplitTabIds.length }) }}</span>
          </button>

          <button
            v-if="tabCtx.tab.kind === 'markdown'"
            class="tab-ctx-item"
            @click="emit('export-markdown', tabCtx.tab.id); closeTabContextMenu()"
          >
            <Download :size="14" />
            <span>{{ t("editor.exportMarkdownItem") }}</span>
          </button>

          <div class="tab-ctx-sep" />

          <button
            class="tab-ctx-item"
            @click="tabsStore.closeTab(pane.id, tabCtx.tab.id, true); closeTabContextMenu()"
          >
            <X :size="14" />
            <span>{{ t("editor.tabCloseCurrent") }}</span>
          </button>
          <button
            class="tab-ctx-item"
            @click="tabsStore.closeOtherTabs(pane.id, tabCtx.tab.id); closeTabContextMenu()"
          >
            <span>{{ t("editor.tabCloseOthers") }}</span>
          </button>
          <button
            class="tab-ctx-item danger"
            @click="tabsStore.closeAllTabs(pane.id); closeTabContextMenu()"
          >
            <span>{{ t("editor.tabCloseAll") }}</span>
          </button>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.editor-pane { flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; background: var(--bg-surface); overflow: hidden; position: relative; }
.tab-bar {
  height: 38px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  background: var(--bg-base);
  padding: 0 6px;
  gap: 4px;
  user-select: none;
  position: relative;
}
.tab-bar.macos-traffic-inset {
  padding-left: 78px;
}
.tab-bar.is-narrow {
  gap: 2px;
}
.tab-bar.is-narrow .tab-strip {
  padding: 0 4px;
}
.tab-bar.is-narrow .tab-item {
  min-width: 56px;
  max-width: 145px;
  padding: 0 4px 0 8px;
  gap: 4px;
}
.tab-bar.is-narrow .tab-drag-spacer {
  min-width: 4px;
}
/* Bottom hairline rendered as a layer under .tab-strip so the active Chrome tab seamlessly covers it */
.tab-bar::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1px;
  background: var(--border-color);
  z-index: 1;
  pointer-events: none;
}
.editor-pane.is-split-pane.is-active-pane .tab-bar::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--accent);
  z-index: 4;
  pointer-events: none;
}
.expand-sidebar-btn { flex-shrink: 0; }

.tab-scroll-btn {
  width: 22px;
  height: 26px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border-color);
  background: var(--bg-surface);
  color: var(--text-secondary);
  border-radius: var(--radius-sm);
  cursor: pointer;
  position: relative;
  z-index: 2;
}
.tab-scroll-btn:hover { background: var(--bg-hover); color: var(--text-primary); }

.tab-strip {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  align-items: flex-end;
  gap: 2px;
  padding: 0 8px;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  position: relative;
  z-index: 2;
}
.tab-strip::-webkit-scrollbar { display: none; }

.tab-drag-spacer {
  flex: 1;
  min-width: 24px;
  height: 100%;
}

.tab-item {
  height: 28px;
  margin-bottom: 4px;
  max-width: 215px;
  min-width: 84px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 6px 0 11px;
  border-radius: var(--radius-md);
  font-size: 12.5px;
  color: var(--text-secondary);
  cursor: pointer;
  flex-shrink: 0;
  border: 1px solid transparent;
  background: transparent;
  position: relative;
  z-index: 1;
  transition: background 0.12s, color 0.12s, opacity 0.12s;
}
.tab-item:not(.active):hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
/* Chrome-style subtle short vertical divider between adjacent inactive tabs */
.tab-item:not(.active):not(:hover):not(.split-selected)
  + .tab-item:not(.active):not(:hover):not(.split-selected):not(.drop-before)::before {
  content: "";
  position: absolute;
  left: -2px;
  top: 50%;
  transform: translateY(-50%);
  width: 1px;
  height: 14px;
  background: var(--border-color);
  opacity: 0.9;
  pointer-events: none;
}
.tab-item.active {
  height: 32px;
  margin-bottom: 0;
  padding-bottom: 1px;
  background: var(--bg-surface);
  color: var(--text-primary);
  font-weight: 600;
  border: 1px solid var(--border-color);
  border-bottom: none;
  border-radius: var(--radius-md) var(--radius-md) 0 0;
  z-index: 3;
}
.tab-curve {
  position: absolute;
  bottom: 0;
  width: 9px;
  height: 9px;
  pointer-events: none;
  z-index: 3;
  display: block;
}
.tab-curve-left {
  left: -8px;
}
.tab-curve-right {
  right: -8px;
  transform: scaleX(-1);
}
.tab-item.pinned {
  min-width: 72px;
}
.tab-item.split-selected {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}
.tab-item.active.split-selected {
  height: 28px;
  margin-bottom: 4px;
  padding-bottom: 0;
  border-radius: var(--radius-md);
  border: 1px solid var(--accent);
}
.tab-item.active.split-selected .tab-curve {
  display: none;
}
.tab-item.is-dragging {
  opacity: 0.4;
}
.tab-item.drop-before::before {
  content: "";
  position: absolute;
  left: -3px;
  top: 4px;
  bottom: 4px;
  width: 2.5px;
  border-radius: 2px;
  background: var(--accent);
  z-index: 6;
}
.tab-item.drop-after::after {
  content: "";
  position: absolute;
  right: -3px;
  top: 4px;
  bottom: 4px;
  width: 2.5px;
  border-radius: 2px;
  background: var(--accent);
  z-index: 6;
}

.split-order-badge {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--accent);
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.dirty-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); flex-shrink: 0; }
.tab-term-ico { color: var(--accent); flex-shrink: 0; }
.tab-external-ico { color: var(--text-muted); flex-shrink: 0; opacity: 0.85; }
.tab-item.active .tab-external-ico { color: var(--accent); opacity: 0.9; }
.status-external-chip {
  padding: 1px 7px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 10.5px;
  font-weight: 600;
}
.tab-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }

/* Larger, clearer tab close button & pin indicator */
.tab-close,
.tab-pin-btn {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0.55;
  transition: background 0.12s, color 0.12s, opacity 0.12s;
}
.tab-item.active .tab-close,
.tab-item.active .tab-pin-btn,
.tab-item:hover .tab-close,
.tab-item:hover .tab-pin-btn {
  opacity: 0.85;
}
.tab-pin-btn { color: var(--accent); opacity: 0.95; }
.tab-pin-btn:hover { background: var(--accent-soft); }
.tab-item.active .tab-close,
.tab-item:hover .tab-close { opacity: 1; }
.tab-close:hover {
  background: color-mix(in srgb, var(--danger) 18%, transparent);
  color: var(--danger);
}

/* Ctrl+Click multi-tab split merge pill */
.split-merge-pill {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
  flex-shrink: 0;
}
.split-merge-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 9px;
  border: none;
  border-radius: var(--radius-pill);
  background: var(--bg-surface);
  color: var(--accent);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.split-merge-btn:hover { background: var(--accent); color: #ffffff; }
.split-cancel-btn {
  width: 22px;
  height: 22px;
  border: none;
  background: transparent;
  color: var(--accent);
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.split-cancel-btn:hover { background: color-mix(in srgb, var(--accent) 16%, transparent); }

/* All-tabs overflow dropdown */
.tab-list-dropdown-wrap { position: relative; flex-shrink: 0; }
.tab-dropdown-backdrop { position: fixed; inset: 0; z-index: 2500; }
.tab-dropdown-menu { position: absolute; top: 34px; right: 0; width: 270px; max-height: 360px; background: var(--bg-elevated); border: 1px solid var(--border-color); border-radius: var(--radius-md); box-shadow: var(--shadow-md); z-index: 2600; display: flex; flex-direction: column; overflow: hidden; }
.td-header { display: flex; align-items: center; justify-content: space-between; padding: 8px 10px; border-bottom: 1px solid var(--border-color); font-size: 12px; font-weight: 600; color: var(--text-secondary); }
.td-header-actions { display: flex; gap: 8px; }
.td-mini-link { border: none; background: transparent; color: var(--accent); font-size: 11.5px; cursor: pointer; padding: 0; }
.td-mini-link.danger { color: var(--danger); }
.td-list { overflow-y: auto; padding: 4px; }
.td-item { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-radius: var(--radius-sm); font-size: 12.5px; cursor: pointer; color: var(--text-primary); }
.td-item:hover { background: var(--bg-hover); }
.td-item.active { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.td-pin-ico { color: var(--accent); flex-shrink: 0; }
.td-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.td-close { width: 22px; height: 22px; border: none; background: transparent; color: var(--text-secondary); border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
.td-close:hover { background: color-mix(in srgb, var(--danger) 16%, transparent); color: var(--danger); }

.tb-remote-img-btn { position: relative; }
.tb-remote-img-btn.has-remote { color: var(--accent); }
.tb-remote-img-btn.is-busy { opacity: 0.65; cursor: wait; animation: folia-pulse 1s ease-in-out infinite; }
.tb-remote-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  pointer-events: none;
}
@keyframes folia-pulse {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 1; }
}

.pane-toolbar { display: flex; align-items: center; gap: 2px; flex-shrink: 0; }
.export-dropdown-wrap { position: relative; display: inline-flex; }
.export-dropdown-menu {
  position: absolute;
  top: 34px;
  right: 0;
  min-width: 176px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  padding: 5px;
  z-index: 2600;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.export-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  text-align: left;
  white-space: nowrap;
}
.export-menu-item:hover { background: var(--bg-hover); color: var(--accent); }
.tb-btn { width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; border: none; background: transparent; color: var(--text-secondary); border-radius: var(--radius-sm); cursor: pointer; flex-shrink: 0; }
.tb-btn:hover { background: var(--bg-hover); color: var(--text-primary); }
.tb-btn.active { background: var(--accent-soft); color: var(--accent); }
.tb-more-btn { position: relative; }
.tb-sep { width: 1px; height: 16px; background: var(--border-color); margin: 0 4px; flex-shrink: 0; }

.more-tools-menu {
  position: fixed;
  min-width: 204px;
  max-height: calc(100vh - 64px);
  overflow-y: auto;
  background: var(--bg-elevated);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  padding: 5px;
  z-index: 2650;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.more-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  text-align: left;
  white-space: nowrap;
}
.more-menu-item:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--accent);
}
.more-menu-item.active {
  color: var(--accent);
  font-weight: 600;
}
.more-menu-item:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.more-item-label {
  flex: 1;
}
.more-item-check {
  color: var(--accent);
  flex-shrink: 0;
}
.more-item-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 0 6px;
  height: 18px;
  line-height: 18px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent);
}
.more-menu-sep {
  height: 1px;
  background: var(--border-color);
  margin: 3px 6px;
}

.conflict-banner { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 8px 14px; background: rgba(217, 119, 6, 0.12); border-bottom: 1px solid rgba(217, 119, 6, 0.35); color: var(--text-primary); font-size: 12.5px; }
.conflict-msg { display: flex; align-items: center; gap: 7px; }
.conflict-actions { display: flex; gap: 6px; }
.c-btn { display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; border-radius: var(--radius-pill); border: 1px solid var(--border-color); background: var(--bg-surface); color: var(--text-primary); font-size: 12px; cursor: pointer; }
.c-btn.primary { background: var(--accent); border-color: var(--accent); color: #ffffff; }
.c-btn:disabled { opacity: 0.6; cursor: not-allowed; }

.remote-img-fail-banner {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px 12px;
  background: rgba(217, 119, 6, 0.09);
  border-bottom: 1px solid rgba(217, 119, 6, 0.3);
  color: var(--text-primary);
  font-size: 12px;
  flex-shrink: 0;
}
.rif-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.rif-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 500;
  color: var(--text-primary);
}
.rif-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.rif-close-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.rif-close-btn:hover { background: var(--bg-hover); color: var(--text-primary); }
.rif-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 156px;
  overflow-y: auto;
  padding-top: 2px;
}
.rif-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 6px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  cursor: pointer;
  min-width: 0;
}
.rif-row:hover { border-color: var(--accent); background: var(--bg-hover); }
.rif-line-badges {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.rif-line-btn {
  padding: 1px 7px;
  border-radius: var(--radius-pill);
  border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.rif-line-btn:hover { background: var(--accent); color: #ffffff; }
.rif-url {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-primary);
}
.rif-reason {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}
.rif-row-ops {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.rif-icon-btn {
  width: 22px;
  height: 22px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.rif-icon-btn:hover { background: var(--bg-surface); color: var(--accent); }

.pane-content { flex: 1; display: flex; flex-direction: column; min-height: 0; min-width: 0; overflow: hidden; position: relative; }
.editor-and-outline { flex: 1; display: flex; min-height: 0; min-width: 0; overflow: hidden; }
.editor-and-source-preview { flex: 1; display: flex; min-height: 0; min-width: 0; overflow: hidden; }
.source-editor-slot,
.source-preview-slot { display: flex; min-width: 0; min-height: 0; overflow: hidden; }
.source-split-resizer {
  width: 4px;
  flex-shrink: 0;
  cursor: col-resize;
  background: var(--border-color);
  transition: background 0.14s;
}
.source-split-resizer:hover { background: var(--accent); }

/* Drag-to-split visual indicator overlay */
.pane-drop-overlay {
  position: absolute;
  top: 8px;
  bottom: 8px;
  z-index: 500;
  border: 2px dashed var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  border-radius: var(--radius-md);
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}
.pane-drop-overlay.zone-right { right: 8px; width: 42%; }
.pane-drop-overlay.zone-left { left: 8px; width: 42%; }
.pane-drop-overlay.zone-center { left: 8px; right: 8px; }
.drop-label {
  padding: 6px 14px;
  border-radius: var(--radius-pill);
  background: var(--bg-elevated);
  border: 1px solid var(--accent);
  color: var(--accent);
  font-size: 12.5px;
  font-weight: 600;
  box-shadow: var(--shadow-md);
}

.html-viewer { flex: 1; display: flex; min-height: 0; background: #ffffff; }
.html-frame { flex: 1; width: 100%; height: 100%; border: none; background: #ffffff; }

.asset-viewer { flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px; overflow: auto; background: var(--bg-base); }
.asset-preview-card { display: flex; flex-direction: column; align-items: center; gap: 12px; max-width: 100%; }
.asset-image { max-width: 90%; max-height: 75vh; border-radius: var(--radius-md); border: 1px solid var(--border-color); cursor: zoom-in; }
.asset-caption { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-muted); }

.pdf-viewer { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.pdf-frame { flex: 1; border: none; width: 100%; background: #525659; }
.pdf-fallback-bar { display: flex; align-items: center; justify-content: space-between; padding: 6px 14px; border-top: 1px solid var(--border-color); background: var(--bg-base); font-size: 12px; }

.welcome-state { flex: 1; display: flex; align-items: center; justify-content: center; padding: 32px; }
.welcome-card { max-width: 520px; width: 100%; display: flex; flex-direction: column; align-items: center; text-align: center; }
.welcome-hero { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; margin-bottom: 10px; }
.welcome-icon { display: block; width: 58px; height: 58px; border-radius: 14px; }
.welcome-logo { font-size: 32px; font-weight: 800; letter-spacing: -0.03em; color: var(--md-heading); line-height: 1.15; text-align: center; }
.welcome-sub { font-size: 13.5px; color: var(--text-muted); margin: 0 0 22px; text-align: center; }
.welcome-actions { display: flex; justify-content: center; gap: 10px; }
.welcome-btn { display: inline-flex; align-items: center; gap: 7px; padding: 9px 18px; border-radius: var(--radius-pill); border: none; font-size: 13.5px; font-weight: 500; cursor: pointer; }
.welcome-btn.primary { background: var(--accent); color: #ffffff; }
.welcome-recent { width: 100%; margin-top: 28px; text-align: left; border-top: 1px solid var(--border-color); padding-top: 14px; }
.wr-title { font-size: 12px; font-weight: 600; color: var(--text-muted); margin-bottom: 8px; }
.wr-item { width: 100%; display: flex; align-items: center; gap: 8px; padding: 6px 8px; border: none; background: transparent; border-radius: var(--radius-sm); cursor: pointer; color: var(--text-primary); font-size: 13px; text-align: left; }
.wr-item:hover { background: var(--bg-hover); }
.wr-ico { flex-shrink: 0; color: var(--text-muted); }
.wr-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
.wr-path { flex-shrink: 0; font-size: 11px; color: var(--text-muted); max-width: 46%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: right; }

.pane-status { height: 32px; flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; padding: 0 12px; border-top: 1px solid var(--border-color); background: var(--bg-base); font-size: 11.5px; color: var(--text-muted); user-select: none; }
.status-left, .status-right { display: flex; align-items: center; gap: 12px; }
.status-chip { color: var(--text-secondary); font-weight: 500; }
.status-dirty { color: var(--accent); font-weight: 600; }
.status-saved { color: var(--text-muted); }

/* Tab right-click menu */
.tab-ctx-backdrop { position: fixed; inset: 0; z-index: 3200; }
.tab-ctx-menu {
  position: fixed;
  width: 205px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  padding: 5px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tab-ctx-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  text-align: left;
}
.tab-ctx-item:hover { background: var(--bg-hover); }
.tab-ctx-item.danger { color: var(--danger); }
.tab-ctx-sep { height: 1px; background: var(--border-color); margin: 4px 2px; }
</style>
