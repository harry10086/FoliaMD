<script setup lang="ts">
import { computed } from "vue";
import {
  ChevronRight,
  ChevronDown,
  Folder,
  FolderOpen,
  FileText,
  FileCode,
  Image as ImageIcon,
  FileSpreadsheet,
  File as FileIcon,
  ArrowDownAZ,
  ArrowDownZA,
  ClockArrowDown,
  ClockArrowUp,
  GripVertical,
} from "lucide-vue-next";
import type { FileNode } from "@/core/ipc/client";
import { useWorkspaceStore, normalizePathKey, sortOrderLabel } from "@/stores/workspace";
import { useGitStore } from "@/stores/git";
import { useI18n } from "@/core/i18n";

const { t } = useI18n();

const props = defineProps<{
  node: FileNode;
  depth: number;
}>();

const emit = defineEmits<{
  (e: "open-file", node: FileNode): void;
  (e: "context-menu", payload: { event: MouseEvent; node: FileNode }): void;
  (e: "pointer-drag-start", payload: { event: MouseEvent; node: FileNode }): void;
}>();

const wsStore = useWorkspaceStore();
const gitStore = useGitStore();

const selfKey = computed(() => normalizePathKey(props.node.path));
const isDragging = computed(
  () =>
    wsStore.draggingNodePath !== null &&
    normalizePathKey(wsStore.draggingNodePath) === selfKey.value
);
const dropZone = computed<"before" | "inside" | "after" | null>(() =>
  wsStore.dropTargetPath === selfKey.value ? wsStore.dropTargetZone : null
);

const gitStatus = computed(() =>
  !isFolder.value ? gitStore.getFileStatus(props.node.path) : null
);
const folderHasGitChanges = computed(() =>
  isFolder.value && gitStore.hasDirtyChildren(props.node.path)
);

const isFolder = computed(() => props.node.kind === "folder");
const isExpanded = computed(() => isFolder.value && wsStore.isFolderExpanded(props.node.path));
const isSelected = computed(
  () =>
    wsStore.selectedPath !== null &&
    wsStore.selectedPath.toLowerCase() === props.node.path.toLowerCase()
);

const explicitSort = computed(() =>
  isFolder.value ? wsStore.getFolderExplicitSort(props.node.path) : undefined
);

function handleClick() {
  if (Date.now() - wsStore.lastNodeDragEndAt < 120) return;
  wsStore.selectedPath = props.node.path;
  if (isFolder.value) {
    wsStore.toggleFolder(props.node.path);
  } else {
    emit("open-file", props.node);
  }
}

function handleMouseDown(event: MouseEvent) {
  if (event.button !== 0) return;
  emit("pointer-drag-start", { event, node: props.node });
}

function handleContextMenu(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
  wsStore.selectedPath = props.node.path;
  emit("context-menu", { event, node: props.node });
}
</script>

<template>
  <div
    class="tree-item-wrapper"
    :data-sticky-folder-path="isFolder && isExpanded ? node.path : undefined"
    :data-sticky-folder-name="isFolder && isExpanded ? node.name : undefined"
    :data-sticky-folder-depth="isFolder && isExpanded ? depth : undefined"
  >
    <div
      class="tree-row"
      :class="{
        'is-selected': isSelected,
        'is-dragging': isDragging,
        'is-drag-over': dropZone === 'inside',
        'is-drop-before': dropZone === 'before',
        'is-drop-after': dropZone === 'after',
      }"
      :data-node-path="wsStore.normalizeKey(node.path)"
      :data-raw-path="node.path"
      :data-node-kind="node.kind"
      :style="{ paddingLeft: `${depth * 14 + 10}px` }"
      @mousedown="handleMouseDown"
      @click="handleClick"
      @contextmenu="handleContextMenu"
      :title="node.path"
    >
      <span class="tree-chevron">
        <template v-if="isFolder">
          <ChevronDown v-if="isExpanded" :size="14" />
          <ChevronRight v-else :size="14" />
        </template>
      </span>

      <span class="tree-icon" :class="`kind-${node.kind}`">
        <FolderOpen v-if="isFolder && isExpanded" :size="15" />
        <Folder v-else-if="isFolder" :size="15" />
        <FileText v-else-if="node.kind === 'markdown'" :size="15" />
        <FileCode v-else-if="node.kind === 'html'" :size="15" />
        <ImageIcon v-else-if="node.kind === 'image'" :size="15" />
        <FileSpreadsheet v-else-if="node.kind === 'pdf'" :size="15" />
        <FileIcon v-else :size="15" />
      </span>

      <span class="tree-label">{{ node.name }}</span>

      <span
        v-if="gitStatus"
        class="git-tree-badge"
        :class="`is-${gitStatus.statusCode === 'A' || gitStatus.statusCode === '?' ? 'added' : gitStatus.statusCode === 'D' ? 'deleted' : gitStatus.statusCode === 'C' ? 'conflict' : gitStatus.statusCode === 'R' ? 'renamed' : 'modified'}`"
      >
        {{ gitStatus.statusCode }}
      </span>
      <span v-else-if="folderHasGitChanges" class="git-folder-dot" />

      <span
        v-if="explicitSort"
        class="folder-sort-icon"
        :data-tip="t('sort.folderSortTip', { label: sortOrderLabel(explicitSort) })"
      >
        <ArrowDownAZ v-if="explicitSort === 'name-asc'" :size="13" />
        <ArrowDownZA v-else-if="explicitSort === 'name-desc'" :size="13" />
        <ClockArrowDown v-else-if="explicitSort === 'mtime-desc'" :size="13" />
        <ClockArrowUp v-else-if="explicitSort === 'mtime-asc'" :size="13" />
        <GripVertical v-else :size="13" />
      </span>
    </div>

    <div v-if="isFolder && isExpanded && node.children" class="tree-children">
      <FileTreeNode
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :depth="depth + 1"
        @open-file="(n) => emit('open-file', n)"
        @context-menu="(p) => emit('context-menu', p)"
        @pointer-drag-start="(p) => emit('pointer-drag-start', p)"
      />
    </div>
  </div>
</template>

<style scoped>
.tree-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 29px;
  padding-right: 10px;
  margin: 1px 6px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  user-select: none;
  color: var(--sidebar-text);
  font-size: 13px;
  transition: background 0.12s ease, opacity 0.12s ease;
}
.tree-row:hover { background: var(--sidebar-hover); }
.tree-row.is-selected { background: var(--sidebar-active); font-weight: 500; color: var(--sidebar-text); }
.tree-row.is-dragging { opacity: 0.42; }
.tree-row.is-drag-over { outline: 1.5px dashed var(--accent); background: var(--accent-soft); }
.tree-row.is-drop-before::before {
  content: "";
  position: absolute;
  left: 6px;
  right: 6px;
  top: -1px;
  height: 2px;
  border-radius: 2px;
  background: var(--accent);
  pointer-events: none;
  z-index: 2;
}
.tree-row.is-drop-after::after {
  content: "";
  position: absolute;
  left: 6px;
  right: 6px;
  bottom: -1px;
  height: 2px;
  border-radius: 2px;
  background: var(--accent);
  pointer-events: none;
  z-index: 2;
}
.tree-chevron { width: 14px; height: 14px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; color: var(--sidebar-text-muted); }
.tree-icon { display: inline-flex; align-items: center; flex-shrink: 0; color: var(--sidebar-text-muted); }
.tree-icon.kind-folder { color: var(--accent); opacity: 0.85; }
.tree-icon.kind-html { color: #ea580c; }
.tree-icon.kind-image { color: #10b981; }
.tree-icon.kind-pdf { color: #ef4444; }
.tree-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.folder-sort-icon {
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  color: var(--sidebar-text-muted);
  opacity: 0.72;
  transition: opacity 0.12s, color 0.12s, background 0.12s;
}
.tree-row:hover .folder-sort-icon {
  opacity: 1;
  color: var(--accent);
  background: var(--accent-soft);
}
.git-tree-badge {
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: 700;
  font-family: var(--font-code);
  line-height: 1;
  padding: 2px 4px;
  border-radius: 3px;
}
.git-tree-badge.is-modified { color: #d97706; }
.git-tree-badge.is-added { color: #10b981; }
.git-tree-badge.is-deleted { color: #ef4444; }
.git-tree-badge.is-renamed { color: #3b82f6; }
.git-tree-badge.is-conflict { color: #e11d48; }
.git-folder-dot {
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #d97706;
  opacity: 0.78;
  margin-right: 2px;
}
</style>
