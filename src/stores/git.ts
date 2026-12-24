import { defineStore } from "pinia";
import { computed, ref } from "vue";
import {
  ipc,
  isTauriRuntime,
  parseIpcError,
  type GitFileStatus,
  type GitStatusResult,
} from "@/core/ipc/client";
import { useWorkspaceStore, normalizePathKey } from "@/stores/workspace";
import { useTabsStore } from "@/stores/tabs";
import { t } from "@/core/i18n";

export const useGitStore = defineStore("git", () => {
  const statuses = ref<Record<string, GitStatusResult>>({});
  const busyByWs = ref<Record<string, string | null>>({});
  const lastErrorByWs = ref<Record<string, string | null>>({});
  const panelWorkspaceId = ref<string | null>(null);
  const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

  // Flattened lookup maps for O(1) FileTreeNode badges
  const fileStatusByPath = computed(() => {
    const map = new Map<string, GitFileStatus>();
    for (const st of Object.values(statuses.value)) {
      if (!st.isRepo) continue;
      for (const f of st.files) {
        map.set(normalizePathKey(f.absPath), f);
      }
    }
    return map;
  });

  const dirtyFolderKeys = computed(() => {
    const set = new Set<string>();
    for (const st of Object.values(statuses.value)) {
      if (!st.isRepo) continue;
      for (const f of st.files) {
        let key = normalizePathKey(f.absPath);
        while (true) {
          const slash = key.lastIndexOf("/");
          if (slash <= 0) break;
          key = key.slice(0, slash);
          if (set.has(key)) break;
          set.add(key);
        }
      }
    }
    return set;
  });

  function getWorkspaceStatus(wsId: string): GitStatusResult | null {
    return statuses.value[wsId] ?? null;
  }

  function isGitRepo(wsId: string): boolean {
    return Boolean(statuses.value[wsId]?.isRepo);
  }

  function getFileStatus(absPath: string): GitFileStatus | null {
    return fileStatusByPath.value.get(normalizePathKey(absPath)) ?? null;
  }

  function hasDirtyChildren(folderPath: string): boolean {
    return dirtyFolderKeys.value.has(normalizePathKey(folderPath));
  }

  function getBusyAction(wsId: string): string | null {
    return busyByWs.value[wsId] ?? null;
  }

  function getLastError(wsId: string): string | null {
    return lastErrorByWs.value[wsId] ?? null;
  }

  function clearError(wsId: string) {
    if (lastErrorByWs.value[wsId]) {
      lastErrorByWs.value = { ...lastErrorByWs.value, [wsId]: null };
    }
  }

  function openPanel(wsId: string) {
    panelWorkspaceId.value = wsId;
    clearError(wsId);
    const ws = useWorkspaceStore().workspaces.find((w) => w.id === wsId);
    if (ws) {
      void refreshWorkspace(ws.id, ws.rootPath);
    }
  }

  function closePanel() {
    panelWorkspaceId.value = null;
  }

  async function refreshWorkspace(wsId: string, rootPath: string): Promise<GitStatusResult | null> {
    if (!isTauriRuntime() || !rootPath) return null;
    try {
      const res = await ipc.gitGetStatus(rootPath);
      statuses.value = { ...statuses.value, [wsId]: res };
      return res;
    } catch (err) {
      console.warn("[git] status failed:", parseIpcError(err).message);
      return null;
    }
  }

  function scheduleRefreshWorkspace(wsId: string, rootPath: string, delayMs = 350) {
    if (!isTauriRuntime()) return;
    const prev = refreshTimers.get(wsId);
    if (prev) clearTimeout(prev);
    refreshTimers.set(
      wsId,
      setTimeout(() => {
        refreshTimers.delete(wsId);
        void refreshWorkspace(wsId, rootPath);
      }, delayMs)
    );
  }

  async function refreshAll() {
    if (!isTauriRuntime()) return;
    const wsStore = useWorkspaceStore();
    await Promise.all(
      wsStore.workspaces
        .filter((w) => !w.missing)
        .map((w) => refreshWorkspace(w.id, w.rootPath))
    );
  }

  function removeWorkspaceStatus(wsId: string) {
    const prev = refreshTimers.get(wsId);
    if (prev) {
      clearTimeout(prev);
      refreshTimers.delete(wsId);
    }
    if (wsId in statuses.value) {
      const next = { ...statuses.value };
      delete next[wsId];
      statuses.value = next;
    }
    if (panelWorkspaceId.value === wsId) {
      panelWorkspaceId.value = null;
    }
  }

  async function flushDirtyTabsInWorkspace(wsId: string): Promise<void> {
    const tabsStore = useTabsStore();
    const dirtyTabs = tabsStore.allOpenTabs.filter(
      (t) =>
        t.workspaceId === wsId &&
        t.dirty &&
        !t.isVirtual &&
        !t.externalConflict &&
        t.kind !== "terminal"
    );
    for (const tab of dirtyTabs) {
      await tabsStore.saveTab(tab.id, false);
    }
  }

  async function openFileDiff(wsId: string, rootPath: string, relPath: string): Promise<void> {
    const tabsStore = useTabsStore();
    try {
      const diff = await ipc.gitDiffFile(rootPath, relPath);
      tabsStore.diffState.open = true;
      tabsStore.diffState.titleLeft = diff.leftLabel;
      tabsStore.diffState.titleRight = diff.rightLabel;
      tabsStore.diffState.contentLeft = diff.contentLeft;
      tabsStore.diffState.contentRight = diff.contentRight;
      tabsStore.diffState.conflictTabId = undefined;
    } catch (err) {
      const msg = parseIpcError(err).message;
      lastErrorByWs.value = { ...lastErrorByWs.value, [wsId]: msg };
      tabsStore.showToast(msg, 4000);
    }
  }

  async function commitAll(wsId: string, rootPath: string, message: string): Promise<boolean> {
    const tabsStore = useTabsStore();
    busyByWs.value = { ...busyByWs.value, [wsId]: "commit" };
    clearError(wsId);
    try {
      await flushDirtyTabsInWorkspace(wsId);
      await ipc.gitCommitAll(rootPath, message);
      await refreshWorkspace(wsId, rootPath);
      tabsStore.showToast(t("git.commitSuccess"), 3200);
      return true;
    } catch (err) {
      const msg = parseIpcError(err).message;
      lastErrorByWs.value = { ...lastErrorByWs.value, [wsId]: msg };
      return false;
    } finally {
      busyByWs.value = { ...busyByWs.value, [wsId]: null };
    }
  }

  async function pull(wsId: string, rootPath: string): Promise<boolean> {
    const tabsStore = useTabsStore();
    const wsStore = useWorkspaceStore();
    busyByWs.value = { ...busyByWs.value, [wsId]: "pull" };
    clearError(wsId);
    try {
      await flushDirtyTabsInWorkspace(wsId);
      const out = await ipc.gitPull(rootPath);
      await wsStore.refreshWorkspace(wsId);
      // Reload clean open tabs belonging to this workspace so disk updates appear immediately
      const openTabs = tabsStore.allOpenTabs.filter(
        (t) => t.workspaceId === wsId && !t.dirty && !t.isVirtual && t.kind !== "terminal"
      );
      for (const tab of openTabs) {
        await tabsStore.reloadTabFromDisk(tab.id, true).catch(() => {});
      }
      await refreshWorkspace(wsId, rootPath);
      tabsStore.showToast(out.includes("Already up to date") ? t("git.pullUpToDate") : t("git.pullSuccess"), 3200);
      return true;
    } catch (err) {
      const msg = parseIpcError(err).message;
      lastErrorByWs.value = { ...lastErrorByWs.value, [wsId]: msg };
      await refreshWorkspace(wsId, rootPath);
      return false;
    } finally {
      busyByWs.value = { ...busyByWs.value, [wsId]: null };
    }
  }

  async function push(wsId: string, rootPath: string): Promise<boolean> {
    const tabsStore = useTabsStore();
    busyByWs.value = { ...busyByWs.value, [wsId]: "push" };
    clearError(wsId);
    try {
      await ipc.gitPush(rootPath);
      await refreshWorkspace(wsId, rootPath);
      tabsStore.showToast(t("git.pushSuccess"), 3200);
      return true;
    } catch (err) {
      const msg = parseIpcError(err).message;
      lastErrorByWs.value = { ...lastErrorByWs.value, [wsId]: msg };
      return false;
    } finally {
      busyByWs.value = { ...busyByWs.value, [wsId]: null };
    }
  }

  return {
    statuses,
    panelWorkspaceId,
    getWorkspaceStatus,
    isGitRepo,
    getFileStatus,
    hasDirtyChildren,
    getBusyAction,
    getLastError,
    clearError,
    openPanel,
    closePanel,
    refreshWorkspace,
    scheduleRefreshWorkspace,
    refreshAll,
    removeWorkspaceStatus,
    openFileDiff,
    commitAll,
    pull,
    push,
  };
});
