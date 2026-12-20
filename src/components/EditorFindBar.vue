<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { ChevronDown, ChevronRight, ChevronUp, Replace, ReplaceAll, X } from "lucide-vue-next";
import { useI18n } from "@/core/i18n";

const { t } = useI18n();

const props = defineProps<{
  open: boolean;
  showReplace: boolean;
  readOnly?: boolean;
  hasMinimap?: boolean;
  query: string;
  replaceText: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regexp: boolean;
  matchCount: number;
  currentMatchIndex: number; // 1-based, 0 when none
  invalidRegex?: boolean;
}>();

const emit = defineEmits<{
  (e: "update:query", val: string): void;
  (e: "update:replaceText", val: string): void;
  (e: "update:caseSensitive", val: boolean): void;
  (e: "update:wholeWord", val: boolean): void;
  (e: "update:regexp", val: boolean): void;
  (e: "update:showReplace", val: boolean): void;
  (e: "find-next"): void;
  (e: "find-prev"): void;
  (e: "replace-one"): void;
  (e: "replace-all"): void;
  (e: "close"): void;
}>();

const findInputRef = ref<HTMLInputElement | null>(null);
const replaceInputRef = ref<HTMLInputElement | null>(null);
const isComposingQuery = ref(false);

function onFindInput(e: Event) {
  if (isComposingQuery.value) return;
  emit("update:query", (e.target as HTMLInputElement).value);
}

function onFindCompositionEnd(e: CompositionEvent) {
  isComposingQuery.value = false;
  emit("update:query", (e.target as HTMLInputElement).value);
}

function focusFindInput(selectAll = true) {
  nextTick(() => {
    const el = findInputRef.value;
    if (!el) return;
    el.focus();
    if (selectAll) el.select();
  });
}

function focusReplaceInput() {
  nextTick(() => {
    const el = replaceInputRef.value;
    if (!el) return;
    el.focus();
    el.select();
  });
}

defineExpose({ focusFindInput, focusReplaceInput });

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) focusFindInput(true);
  }
);

function onFindKeydown(e: KeyboardEvent) {
  if (e.isComposing || isComposingQuery.value) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
    const k = e.key.toLowerCase();
    if (k === "f") {
      e.preventDefault();
      focusFindInput(true);
      return;
    }
    if (k === "h" && !props.readOnly) {
      e.preventDefault();
      emit("update:showReplace", true);
      focusReplaceInput();
      return;
    }
  }
  if (e.key === "Escape") {
    e.preventDefault();
    emit("close");
    return;
  }
  if (e.key === "Enter") {
    e.preventDefault();
    if (e.shiftKey) emit("find-prev");
    else emit("find-next");
  }
}

function onReplaceKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") {
    e.preventDefault();
    focusFindInput(true);
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    emit("close");
    return;
  }
  if (e.key === "Enter") {
    e.preventDefault();
    if ((e.ctrlKey || e.metaKey) && e.altKey) {
      emit("replace-all");
    } else {
      emit("replace-one");
    }
  }
}
</script>

<template>
  <div
    v-if="open"
    class="folia-find-bar"
    :class="{ 'with-minimap': hasMinimap }"
    @mousedown.stop
  >
    <div class="find-row">
      <button
        v-if="!readOnly"
        class="fb-icon-btn fb-expand-btn"
        @click="emit('update:showReplace', !showReplace)"
        :title="t('editor.findToggleReplaceTip')"
      >
        <ChevronDown v-if="showReplace" :size="14" />
        <ChevronRight v-else :size="14" />
      </button>

      <div class="fb-input-wrap" :class="{ 'is-invalid': invalidRegex }">
        <input
          ref="findInputRef"
          :value="query"
          class="fb-input"
          :placeholder="t('editor.findPlaceholder')"
          spellcheck="false"
          @input="onFindInput"
          @compositionstart="isComposingQuery = true"
          @compositionend="onFindCompositionEnd"
          @keydown="onFindKeydown"
        />
        <div class="fb-flags">
          <button
            class="fb-flag-btn"
            :class="{ active: caseSensitive }"
            @click="emit('update:caseSensitive', !caseSensitive)"
            :title="t('editor.findCaseTip')"
          >
            Aa
          </button>
          <button
            class="fb-flag-btn"
            :class="{ active: wholeWord }"
            @click="emit('update:wholeWord', !wholeWord)"
            :title="t('editor.findWordTip')"
          >
            \b
          </button>
          <button
            class="fb-flag-btn"
            :class="{ active: regexp }"
            @click="emit('update:regexp', !regexp)"
            :title="t('editor.findRegexTip')"
          >
            .*
          </button>
        </div>
      </div>

      <span class="fb-count" :class="{ 'is-empty': query.length > 0 && matchCount === 0 }">
        <template v-if="!query"></template>
        <template v-else-if="matchCount === 0">{{ t("editor.findNoResults") }}</template>
        <template v-else>{{ currentMatchIndex || 1 }} / {{ matchCount >= 1000 ? "999+" : matchCount }}</template>
      </span>

      <div class="fb-nav">
        <button
          class="fb-icon-btn"
          :disabled="matchCount === 0"
          @click="emit('find-prev')"
          :title="t('editor.findPrevTip')"
        >
          <ChevronUp :size="15" />
        </button>
        <button
          class="fb-icon-btn"
          :disabled="matchCount === 0"
          @click="emit('find-next')"
          :title="t('editor.findNextTip')"
        >
          <ChevronDown :size="15" />
        </button>
        <button
          class="fb-icon-btn"
          @click="emit('close')"
          :title="t('editor.findCloseTip')"
        >
          <X :size="14" />
        </button>
      </div>
    </div>

    <div v-if="showReplace && !readOnly" class="find-row replace-row">
      <div class="fb-expand-spacer" />
      <div class="fb-input-wrap">
        <input
          ref="replaceInputRef"
          :value="replaceText"
          class="fb-input"
          :placeholder="t('editor.replacePlaceholder')"
          spellcheck="false"
          @input="emit('update:replaceText', ($event.target as HTMLInputElement).value)"
          @keydown="onReplaceKeydown"
        />
      </div>
      <div class="fb-replace-actions">
        <button
          class="fb-action-btn"
          :disabled="matchCount === 0"
          @click="emit('replace-one')"
          :title="t('editor.findReplaceTip')"
        >
          <Replace :size="13" />
          <span>{{ t("editor.findReplaceBtn") }}</span>
        </button>
        <button
          class="fb-action-btn"
          :disabled="matchCount === 0"
          @click="emit('replace-all')"
          :title="t('editor.findReplaceAllTip')"
        >
          <ReplaceAll :size="13" />
          <span>{{ t("editor.findReplaceAllBtn") }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.folia-find-bar {
  position: absolute;
  top: 10px;
  right: 18px;
  z-index: 45;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px 9px;
  background: var(--bg-base);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  max-width: calc(100% - 28px);
}
.folia-find-bar.with-minimap {
  right: 92px;
}
.find-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.fb-expand-spacer {
  width: 24px;
  flex-shrink: 0;
}
.fb-input-wrap {
  display: flex;
  align-items: center;
  height: 30px;
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  padding: 0 4px 0 9px;
  gap: 4px;
  transition: border-color 0.14s ease;
}
.fb-input-wrap:focus-within {
  border-color: var(--accent);
}
.fb-input-wrap.is-invalid {
  border-color: var(--danger);
}
.fb-input {
  width: 196px;
  min-width: 110px;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  font-family: var(--font-ui);
  outline: none;
}
.fb-input::placeholder {
  color: var(--text-muted);
}
.fb-flags {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.fb-flag-btn {
  height: 22px;
  min-width: 24px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  font-family: var(--font-code);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.fb-flag-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.fb-flag-btn.active {
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 40%, transparent);
  color: var(--accent);
}
.fb-count {
  min-width: 54px;
  text-align: center;
  font-size: 11.5px;
  font-family: var(--font-code);
  color: var(--text-secondary);
  white-space: nowrap;
  user-select: none;
}
.fb-count.is-empty {
  color: var(--danger);
}
.fb-nav {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.fb-icon-btn {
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
  flex-shrink: 0;
}
.fb-icon-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.fb-icon-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
.fb-replace-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.fb-action-btn {
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  white-space: nowrap;
}
.fb-action-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--accent);
  color: var(--accent);
}
.fb-action-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
