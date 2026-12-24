<script setup lang="ts">
import { computed, ref } from "vue";
import {
  GitBranch,
  ArrowDownToLine,
  ArrowUpFromLine,
  RefreshCw,
  Terminal,
  X,
  Check,
  AlertCircle,
  GitCommitHorizontal,
  FileDiff,
} from "lucide-vue-next";
import { useGitStore } from "@/stores/git";
import { useWorkspaceStore } from "@/stores/workspace";
import { useTabsStore } from "@/stores/tabs";
import { useI18n } from "@/core/i18n";

const { t } = useI18n();
const gitStore = useGitStore();
const wsStore = useWorkspaceStore();
const tabsStore = useTabsStore();

const commitMsg = ref("");
const backdropDown = ref(false);

const workspace = computed(() =>
  gitStore.panelWorkspaceId
    ? wsStore.workspaces.find((w) => w.id === gitStore.panelWorkspaceId) ?? null
    : null
);

const status = computed(() =>
  workspace.value ? gitStore.getWorkspaceStatus(workspace.value.id) : null
);

const busyAction = computed(() =>
  workspace.value ? gitStore.getBusyAction(workspace.value.id) : null
);

const errorMsg = computed(() =>
  workspace.value ? gitStore.getLastError(workspace.value.id) : null
);

const isBusy = computed(() => Boolean(busyAction.value));

async function handleRefresh() {
  if (!workspace.value || isBusy.value) return;
  gitStore.clearError(workspace.value.id);
  await gitStore.refreshWorkspace(workspace.value.id, workspace.value.rootPath);
}

async function handlePull() {
  if (!workspace.value || isBusy.value) return;
  await gitStore.pull(workspace.value.id, workspace.value.rootPath);
}

async function handlePush() {
  if (!workspace.value || isBusy.value) return;
  await gitStore.push(workspace.value.id, workspace.value.rootPath);
}

async function handleCommit() {
  if (!workspace.value || isBusy.value) return;
  const msg = commitMsg.value.trim();
  if (!msg) return;
  const ok = await gitStore.commitAll(workspace.value.id, workspace.value.rootPath, msg);
  if (ok) {
    commitMsg.value = "";
  }
}

function handleCommitKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    void handleCommit();
  }
}

function handleOpenDiff(relPath: string) {
  if (!workspace.value) return;
  void gitStore.openFileDiff(workspace.value.id, workspace.value.rootPath, relPath);
}

function handleOpenTerminal() {
  if (!workspace.value) return;
  tabsStore.openTerminalForWorkspace(
    workspace.value.id,
    workspace.value.name,
    workspace.value.rootPath
  );
  gitStore.closePanel();
}

function statusClass(code: string): string {
  switch (code) {
    case "A":
    case "?":
      return "is-added";
    case "D":
      return "is-deleted";
    case "C":
      return "is-conflict";
    case "R":
      return "is-renamed";
    default:
      return "is-modified";
  }
}

function statusTitle(code: string): string {
  switch (code) {
    case "A":
      return t("git.statusAdded");
    case "?":
      return t("git.statusUntracked");
    case "D":
      return t("git.statusDeleted");
    case "C":
      return t("git.statusConflict");
    case "R":
      return t("git.statusRenamed");
    default:
      return t("git.statusModified");
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="workspace"
      class="git-overlay"
      @mousedown="backdropDown = $event.target === $event.currentTarget"
      @mouseup="if (backdropDown && $event.target === $event.currentTarget) gitStore.closePanel(); backdropDown = false"
    >
      <div class="git-modal">
        <div class="git-header">
          <div class="git-title-group">
            <GitBranch :size="16" class="git-title-ico" />
            <span class="git-title">{{ workspace.name }}</span>
            <span v-if="status?.branch" class="git-branch-pill">{{ status.branch }}</span>
            <span v-if="status && status.ahead > 0" class="git-sync-pill is-ahead">↑{{ status.ahead }}</span>
            <span v-if="status && status.behind > 0" class="git-sync-pill is-behind">↓{{ status.behind }}</span>
          </div>
          <div class="git-header-actions">
            <button
              class="git-icon-btn"
              :disabled="isBusy"
              @click="handleRefresh"
              :title="t('git.refreshTip')"
            >
              <RefreshCw :size="14" :class="{ 'is-spinning': isBusy }" />
            </button>
            <button
              class="git-icon-btn"
              @click="handleOpenTerminal"
              :title="t('git.openTerminalTip')"
            >
              <Terminal :size="14" />
            </button>
            <button
              class="git-icon-btn"
              @click="gitStore.closePanel()"
              :title="t('common.close')"
            >
              <X :size="16" />
            </button>
          </div>
        </div>

        <div class="git-sync-bar">
          <button class="git-action-btn" :disabled="isBusy" @click="handlePull">
            <ArrowDownToLine :size="14" />
            <span>{{ busyAction === "pull" ? t("git.pulling") : t("git.pullBtn") }}</span>
          </button>
          <button class="git-action-btn" :disabled="isBusy" @click="handlePush">
            <ArrowUpFromLine :size="14" />
            <span>{{ busyAction === "push" ? t("git.pushing") : t("git.pushBtn") }}</span>
          </button>
          <span v-if="status" class="git-change-summary">
            {{
              status.files.length > 0
                ? t("git.changesCount", { count: status.files.length })
                : t("git.cleanState")
            }}
          </span>
        </div>

        <div v-if="errorMsg" class="git-error-banner">
          <AlertCircle :size="14" class="git-error-ico" />
          <span class="git-error-text">{{ errorMsg }}</span>
        </div>

        <div class="git-commit-box">
          <textarea
            v-model="commitMsg"
            class="git-commit-input"
            rows="2"
            :placeholder="t('git.commitPlaceholder')"
            :disabled="isBusy"
            @keydown="handleCommitKeydown"
          />
          <button
            class="git-commit-btn"
            :disabled="isBusy || !commitMsg.trim() || (status?.files.length ?? 0) === 0"
            @click="handleCommit"
          >
            <GitCommitHorizontal :size="14" />
            <span>{{ busyAction === "commit" ? t("git.committing") : t("git.commitBtn") }}</span>
          </button>
        </div>

        <div class="git-files-section">
          <div class="git-files-header">
            <span>{{ t("git.changedFilesTitle") }}</span>
          </div>
          <div v-if="!status || status.files.length === 0" class="git-empty">
            <Check :size="18" class="git-empty-ico" />
            <span>{{ t("git.cleanState") }}</span>
          </div>
          <div v-else class="git-files-list">
            <button
              v-for="file in status.files"
              :key="file.relPath"
              class="git-file-row"
              @click="handleOpenDiff(file.relPath)"
              :title="t('git.viewDiffTip')"
            >
              <span class="git-status-badge" :class="statusClass(file.statusCode)" :title="statusTitle(file.statusCode)">
                {{ file.statusCode }}
              </span>
              <span class="git-file-path">{{ file.relPath }}</span>
              <FileDiff :size="13" class="git-file-diff-ico" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.git-overlay {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.42);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 3300;
  padding: 20px;
}
.git-modal {
  width: min(560px, 92vw);
  max-height: min(640px, 84vh);
  background: var(--bg-elevated);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-md);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: var(--text-primary);
}
.git-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}
.git-title-group {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.git-title-ico {
  color: var(--accent);
  flex-shrink: 0;
}
.git-title {
  font-size: 14px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.git-branch-pill {
  font-size: 11.5px;
  font-family: var(--font-code);
  padding: 1px 8px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent);
  flex-shrink: 0;
}
.git-sync-pill {
  font-size: 11px;
  font-family: var(--font-code);
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  flex-shrink: 0;
}
.git-sync-pill.is-ahead {
  background: rgba(16, 185, 129, 0.14);
  color: #10b981;
}
.git-sync-pill.is-behind {
  background: rgba(245, 158, 11, 0.16);
  color: #d97706;
}
.git-header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.git-icon-btn {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.git-icon-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.git-icon-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.is-spinning {
  animation: git-spin 0.9s linear infinite;
}
@keyframes git-spin {
  to { transform: rotate(360deg); }
}
.git-sync-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-base);
  flex-shrink: 0;
}
.git-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12.5px;
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s;
}
.git-action-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--accent);
  color: var(--accent);
}
.git-action-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.git-change-summary {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-muted);
}
.git-error-banner {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin: 10px 14px 0;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.28);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.45;
  flex-shrink: 0;
}
.git-error-ico {
  flex-shrink: 0;
  margin-top: 2px;
}
.git-error-text {
  white-space: pre-wrap;
  word-break: break-word;
}
.git-commit-box {
  display: flex;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
  align-items: flex-end;
}
.git-commit-input {
  flex: 1;
  min-width: 0;
  resize: none;
  padding: 7px 10px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12.5px;
  font-family: inherit;
  line-height: 1.4;
}
.git-commit-input:focus {
  outline: none;
  border-color: var(--accent);
}
.git-commit-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 7px 13px;
  border: none;
  border-radius: var(--radius-sm);
  background: var(--accent);
  color: #fff;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  flex-shrink: 0;
  height: 36px;
}
.git-commit-btn:hover:not(:disabled) {
  filter: brightness(1.06);
}
.git-commit-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.git-files-section {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.git-files-header {
  padding: 8px 14px 4px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  flex-shrink: 0;
}
.git-empty {
  flex: 1;
  min-height: 120px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--text-muted);
  font-size: 13px;
}
.git-empty-ico {
  color: #10b981;
  opacity: 0.8;
}
.git-files-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.git-file-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.git-file-row:hover {
  background: var(--bg-hover);
}
.git-status-badge {
  width: 18px;
  height: 18px;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  font-family: var(--font-code);
  flex-shrink: 0;
}
.git-status-badge.is-modified {
  color: #d97706;
  background: rgba(245, 158, 11, 0.14);
}
.git-status-badge.is-added {
  color: #10b981;
  background: rgba(16, 185, 129, 0.14);
}
.git-status-badge.is-deleted {
  color: #ef4444;
  background: rgba(239, 68, 68, 0.14);
}
.git-status-badge.is-renamed {
  color: #3b82f6;
  background: rgba(59, 130, 246, 0.14);
}
.git-status-badge.is-conflict {
  color: #e11d48;
  background: rgba(225, 29, 72, 0.18);
}
.git-file-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-code);
  font-size: 12px;
}
.git-file-diff-ico {
  color: var(--text-muted);
  opacity: 0;
  flex-shrink: 0;
  transition: opacity 0.12s;
}
.git-file-row:hover .git-file-diff-ico {
  opacity: 1;
}
</style>
