<script lang="ts">
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";

const diffHighlightStyle = HighlightStyle.define([
  { tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3], color: "var(--md-heading)", fontWeight: "700" },
  { tag: tags.strong, color: "var(--md-bold)", fontWeight: "700" },
  { tag: [tags.link, tags.url], color: "var(--md-link)" },
  { tag: tags.monospace, color: "var(--md-code)" },
  { tag: [tags.comment, tags.meta], color: "var(--text-muted)" },
]);
const diffSyntaxHighlightingExt = syntaxHighlighting(diffHighlightStyle);
</script>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { MergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { markdown } from "@codemirror/lang-markdown";
import { X, GitCompare, ChevronUp, ChevronDown } from "lucide-vue-next";
import { useTabsStore } from "@/stores/tabs";
import { useI18n } from "@/core/i18n";

const { t } = useI18n();

const tabsStore = useTabsStore();
const mergeHostRef = ref<HTMLDivElement | null>(null);
let mergeView: MergeView | null = null;
const chunkCount = ref(0);
const currentChunkIdx = ref(-1);

function mountMerge() {
  if (mergeView) { mergeView.destroy(); mergeView = null; }
  chunkCount.value = 0;
  currentChunkIdx.value = -1;
  if (!mergeHostRef.value || !tabsStore.diffState.open) return;

  const sharedExts = [
    lineNumbers(),
    EditorView.lineWrapping,
    EditorState.readOnly.of(true),
    markdown(),
    diffSyntaxHighlightingExt,
  ];

  mergeView = new MergeView({
    parent: mergeHostRef.value,
    a: { doc: tabsStore.diffState.contentLeft, extensions: sharedExts },
    b: { doc: tabsStore.diffState.contentRight, extensions: sharedExts },
    highlightChanges: true,
    gutter: true,
  });

  chunkCount.value = mergeView.chunks.length;
  if (chunkCount.value > 0) {
    currentChunkIdx.value = 0;
  }
}

function jumpToChunk(step: 1 | -1) {
  if (!mergeView || mergeView.chunks.length === 0) return;
  const total = mergeView.chunks.length;
  chunkCount.value = total;
  const nextIdx = currentChunkIdx.value < 0
    ? (step > 0 ? 0 : total - 1)
    : (currentChunkIdx.value + step + total) % total;
  currentChunkIdx.value = nextIdx;
  const chunk = mergeView.chunks[nextIdx];
  const view = chunk.toB > chunk.fromB ? mergeView.b : mergeView.a;
  const pos = chunk.toB > chunk.fromB ? chunk.fromB : chunk.fromA;
  const safePos = Math.min(Math.max(0, pos), view.state.doc.length);
  const block = view.lineBlockAt(safePos);
  const scroller = mergeView.dom;
  const contentOffset = view.contentDOM.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  const targetTop = Math.max(0, contentOffset + block.top - scroller.clientHeight * 0.22);
  scroller.scrollTo({ top: targetTop, behavior: "smooth" });
}

watch(
  () => [tabsStore.diffState.open, tabsStore.diffState.contentLeft, tabsStore.diffState.contentRight],
  async () => {
    await nextTick();
    setTimeout(() => mountMerge(), 20);
  }
);
onMounted(() => { if (tabsStore.diffState.open) mountMerge(); });
onBeforeUnmount(() => { mergeView?.destroy(); mergeView = null; });

async function useDiskVersion() {
  if (tabsStore.diffState.conflictTabId) await tabsStore.reloadTabFromDisk(tabsStore.diffState.conflictTabId);
  tabsStore.closeDiff();
}
const diffBackdropDown = ref(false);

async function keepCurrentVersion() {
  if (tabsStore.diffState.conflictTabId) await tabsStore.keepLocalAndOverwrite(tabsStore.diffState.conflictTabId);
  tabsStore.closeDiff();
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="tabsStore.diffState.open"
      class="diff-overlay"
      @mousedown="diffBackdropDown = $event.target === $event.currentTarget"
      @mouseup="if (diffBackdropDown && $event.target === $event.currentTarget) tabsStore.closeDiff(); diffBackdropDown = false"
    >
      <div class="diff-modal">
        <div class="diff-header">
          <div class="diff-title">
            <GitCompare :size="16" />
            <span>{{ t("diff.title") }}</span>
            <span class="diff-stat-pill" :class="{ 'is-empty': chunkCount === 0 }">
              {{
                chunkCount === 0
                  ? t("diff.noDiff")
                  : currentChunkIdx >= 0
                    ? t("diff.chunkCount", { current: currentChunkIdx + 1, total: chunkCount })
                    : t("diff.chunkTotal", { total: chunkCount })
              }}
            </span>
          </div>
          <div class="diff-actions">
            <div v-if="chunkCount > 0" class="diff-nav-group">
              <button class="diff-nav-btn" @click="jumpToChunk(-1)" :title="t('diff.prevChunk')">
                <ChevronUp :size="15" />
              </button>
              <button class="diff-nav-btn" @click="jumpToChunk(1)" :title="t('diff.nextChunk')">
                <ChevronDown :size="15" />
              </button>
            </div>
            <template v-if="tabsStore.diffState.conflictTabId">
              <button class="btn-secondary" @click="useDiskVersion">{{ t("diff.useDisk") }}</button>
              <button class="btn-primary" @click="keepCurrentVersion">{{ t("diff.keepCurrent") }}</button>
            </template>
            <button class="icon-close" @click="tabsStore.closeDiff()" :title="t('common.close')"><X :size="17" /></button>
          </div>
        </div>
        <div class="diff-subheaders">
          <div class="sub-pane is-removed">{{ tabsStore.diffState.titleLeft }}</div>
          <div class="sub-pane is-added">{{ tabsStore.diffState.titleRight }}</div>
        </div>
        <div ref="mergeHostRef" class="diff-body" />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.diff-overlay { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.48); display: flex; align-items: center; justify-content: center; z-index: 3500; padding: 24px; }
.diff-modal { width: min(1240px, 94vw); height: min(820px, 88vh); background: var(--bg-elevated); border: 1px solid var(--border-color); border-radius: var(--radius-lg); box-shadow: var(--shadow-md); display: flex; flex-direction: column; overflow: hidden; }
.diff-header { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; border-bottom: 1px solid var(--border-color); flex-shrink: 0; }
.diff-title { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; }
.diff-stat-pill { font-size: 11.5px; font-weight: 500; padding: 2px 9px; border-radius: var(--radius-pill); background: var(--accent-soft); color: var(--accent); }
.diff-stat-pill.is-empty { background: var(--bg-base); color: var(--text-muted); border: 1px solid var(--border-color); }
.diff-actions { display: flex; align-items: center; gap: 8px; }
.diff-nav-group { display: inline-flex; align-items: center; border: 1px solid var(--border-color); border-radius: var(--radius-pill); overflow: hidden; background: var(--bg-surface); }
.diff-nav-btn { display: inline-flex; align-items: center; justify-content: center; border: none; background: transparent; color: var(--text-secondary); padding: 4px 8px; cursor: pointer; }
.diff-nav-btn:hover { background: var(--bg-hover); color: var(--text-primary); }
.diff-nav-btn + .diff-nav-btn { border-left: 1px solid var(--border-color); }
.diff-subheaders { display: grid; grid-template-columns: 1fr 1fr; border-bottom: 1px solid var(--border-color); background: var(--bg-base); font-size: 12.5px; font-weight: 600; color: var(--text-secondary); flex-shrink: 0; }
.sub-pane { padding: 7px 14px; display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sub-pane:first-child { border-right: 1px solid var(--border-color); }
.sub-pane.is-removed::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: #ef4444; flex-shrink: 0; }
.sub-pane.is-added::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: #16a34a; flex-shrink: 0; }
.diff-body { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.btn-primary { padding: 6px 13px; border: none; border-radius: var(--radius-pill); background: var(--accent); color: #fff; font-size: 12.5px; cursor: pointer; }
.btn-secondary { padding: 6px 13px; border: 1px solid var(--border-color); border-radius: var(--radius-pill); background: var(--bg-surface); color: var(--text-primary); font-size: 12.5px; cursor: pointer; }
.icon-close { border: none; background: transparent; color: var(--text-muted); cursor: pointer; padding: 4px; border-radius: var(--radius-sm); }
.icon-close:hover { background: var(--bg-hover); color: var(--text-primary); }
</style>
