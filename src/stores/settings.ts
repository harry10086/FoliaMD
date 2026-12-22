import { acceptHMRUpdate, defineStore } from "pinia";
import { reactive, watch } from "vue";
import {
  applyThemeToDocument,
  type CustomThemeColors,
  type ThemeSettings,
} from "@/core/theme/applyTheme";
import type { ThemePalette } from "@/core/theme/themes";
import { ipc, isTauriRuntime } from "@/core/ipc/client";
import { DEFAULT_GESTURES, type GestureActionId, type GestureDefinition } from "@/core/gestures/mouseGestures";
import {
  isValidLocalePreference,
  setLocalePreference,
  type LocalePreference,
} from "@/core/i18n";

export interface AppSettings extends ThemeSettings {
  language: LocalePreference;
  defaultEditMode: "live" | "source";
  showSourcePreview: boolean;
  showLineNumbers: boolean;
  showOutline: boolean;
  showMinimap: boolean;
  showAttachmentsBar: boolean;
  wordWrap: boolean;
  tabSize: 2 | 4;
  autoSaveEnabled: boolean;
  autoSaveDelayMs: number;
  historyEnabled: boolean;
  historyIntervalMinutes: number;
  historyMaxSnapshots: number;
  imageSaveStrategy: "noteSubfolder" | "sameDir" | "workspaceSubfolder" | "customPath";
  imageSubfolderName: string;
  imageCustomAbsPath: string;
  imageGroupByNote: boolean;
  /** Map from normalized folder path -> template fileName (or "__none__" to explicitly disable inheritance) */
  folderTemplates: Record<string, string>;
  remoteImageDownloadMode: "manual" | "auto";
  linkInsertFormat: "markdown" | "wikilink";
  mouseGesturesEnabled: boolean;
  customShortcuts: Record<string, string>;
  customGestures: GestureDefinition[];
  showHiddenFiles: boolean;
  sidebarAutoHide: boolean;
  sidebarWidth: number;
  outlineWidth: number;
  autoCheckUpdates: boolean;
  terminalShell: "git-bash" | "powershell" | "cmd" | "zsh" | "custom";
  terminalCustomPath: string;
  terminalFont: string;
  terminalFontSize: number;
  terminalLineHeight: number;
  terminalCursorStyle: "bar" | "block" | "underline";
  minimizeToTray: boolean;
  closeToTray: boolean;
}

function cloneDefaultGestures(): GestureDefinition[] {
  return DEFAULT_GESTURES.map((g) => ({ ...g }));
}

export const DEFAULT_SETTINGS: AppSettings = {
  language: "auto",
  appearance: "light",
  lightThemeId: "studio-daylight",
  darkThemeId: "obsidian-night",
  renderColorMode: "colorful",
  borderRadius: "full",
  darkSidebarAlways: false,
  customColors: {},
  customThemes: [],
  uiFont: "",
  editorFont: "Consolas",
  editorFontSize: 15,
  editorLineHeight: 1.75,
  uiScale: 1.0,
  editorMaxWidth: 880,
  editorPageLayout: "left",
  defaultEditMode: "live",
  showSourcePreview: true,
  showLineNumbers: true,
  showOutline: true,
  showMinimap: true,
  showAttachmentsBar: false,
  wordWrap: true,
  tabSize: 2,
  autoSaveEnabled: true,
  autoSaveDelayMs: 1500,
  historyEnabled: true,
  historyIntervalMinutes: 5,
  historyMaxSnapshots: 50,
  imageSaveStrategy: "noteSubfolder",
  imageSubfolderName: "images",
  imageCustomAbsPath: "",
  imageGroupByNote: false,
  folderTemplates: {},
  remoteImageDownloadMode: "manual",
  linkInsertFormat: "markdown",
  mouseGesturesEnabled: true,
  customShortcuts: {},
  customGestures: cloneDefaultGestures(),
  showHiddenFiles: false,
  sidebarAutoHide: false,
  sidebarWidth: 256,
  outlineWidth: 220,
  autoCheckUpdates: true,
  terminalShell: "git-bash",
  terminalCustomPath: "",
  terminalFont: "Cascadia Mono, Consolas, JetBrains Mono, monospace",
  terminalFontSize: 13,
  terminalLineHeight: 1.35,
  terminalCursorStyle: "bar",
  minimizeToTray: false,
  closeToTray: false,
};

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let externalSaveHook: (() => void) | null = null;

export function registerConfigPersistHook(fn: () => void) {
  externalSaveHook = fn;
}

export const useSettingsStore = defineStore("settings", () => {
  const state = reactive<AppSettings>({
    ...DEFAULT_SETTINGS,
    customColors: {},
    customThemes: [],
    customShortcuts: {},
    customGestures: cloneDefaultGestures(),
  });

  function applyTheme() {
    applyThemeToDocument(state);
  }

  function applyLanguage() {
    setLocalePreference(isValidLocalePreference(state.language) ? state.language : "auto");
  }

  function syncTrayBehavior() {
    if (isTauriRuntime()) {
      void ipc.setTrayBehavior(state.minimizeToTray, state.closeToTray).catch(() => {});
    }
  }

  function hydrate(partial: Partial<AppSettings> | undefined) {
    if (!partial) return;
    const sanitized = { ...(partial as Record<string, unknown>) };
    delete sanitized.elevationShadow;
    delete sanitized.minimalMode;

    Object.assign(state, {
      ...DEFAULT_SETTINGS,
      ...sanitized,
      tabSize: partial.tabSize === 4 ? 4 : 2,
      customColors: { ...(partial.customColors ?? {}) },
      folderTemplates: { ...(partial.folderTemplates ?? {}) },
      customThemes: Array.isArray(partial.customThemes)
        ? partial.customThemes.map((t) => ({ ...t, swatches: [...t.swatches] as ThemePalette["swatches"] }))
        : [],
      customShortcuts: { ...(partial.customShortcuts ?? {}) },
      customGestures:
        Array.isArray(partial.customGestures) && partial.customGestures.length > 0
          ? partial.customGestures.map((g) => ({
              sequence: String(g.sequence || "").toUpperCase(),
              action: g.action as GestureActionId,
            }))
          : cloneDefaultGestures(),
    });
    applyTheme();
    applyLanguage();
    syncTrayBehavior();
  }

  function setCustomColor(key: keyof CustomThemeColors, value: string) {
    const next = { ...state.customColors };
    if (!value) {
      delete next[key];
    } else {
      next[key] = value;
    }
    state.customColors = next;
  }

  function resetCustomColors() {
    state.customColors = {};
  }

  function saveCustomTheme(theme: ThemePalette) {
    const clone: ThemePalette = {
      ...theme,
      swatches: [...theme.swatches] as ThemePalette["swatches"],
    };
    const idx = state.customThemes.findIndex((t) => t.id === clone.id);
    if (idx >= 0) {
      const next = [...state.customThemes];
      next[idx] = clone;
      state.customThemes = next;
    } else {
      state.customThemes = [...state.customThemes, clone];
    }

    // Bake into active selection and clear transient overrides
    state.customColors = {};
    if (clone.mode === "dark") {
      state.darkThemeId = clone.id;
      if (state.appearance === "light") state.appearance = "dark";
    } else {
      state.lightThemeId = clone.id;
      if (state.appearance === "dark") state.appearance = "light";
    }
    applyTheme();
  }

  function renameCustomTheme(id: string, newName: string) {
    const clean = newName.trim();
    if (!clean) return;
    const idx = state.customThemes.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const next = [...state.customThemes];
    next[idx] = { ...next[idx], name: clean };
    state.customThemes = next;
  }

  function deleteCustomTheme(id: string) {
    state.customThemes = state.customThemes.filter((t) => t.id !== id);
    if (state.lightThemeId === id) state.lightThemeId = DEFAULT_SETTINGS.lightThemeId;
    if (state.darkThemeId === id) state.darkThemeId = DEFAULT_SETTINGS.darkThemeId;
    applyTheme();
  }

  function setShortcut(id: string, combo: string) {
    state.customShortcuts = { ...state.customShortcuts, [id]: combo };
  }

  function resetShortcut(id: string) {
    const next = { ...state.customShortcuts };
    delete next[id];
    state.customShortcuts = next;
  }

  function resetAllShortcuts() {
    state.customShortcuts = {};
  }

  function updateGesture(index: number, patch: Partial<GestureDefinition>) {
    if (index < 0 || index >= state.customGestures.length) return;
    const next = state.customGestures.map((g, i) =>
      i === index
        ? {
            sequence: (patch.sequence ?? g.sequence).toUpperCase().replace(/[^LRUD]/g, "").slice(0, 4),
            action: patch.action ?? g.action,
          }
        : g
    );
    state.customGestures = next;
  }

  function addGesture(sequence = "DL", action: GestureActionId = "toggleSidebar") {
    state.customGestures = [...state.customGestures, { sequence, action }];
  }

  function removeGesture(index: number) {
    state.customGestures = state.customGestures.filter((_, i) => i !== index);
  }

  function resetAllGestures() {
    state.customGestures = cloneDefaultGestures();
  }

  function setFolderTemplate(dirPath: string, templateFileName: string | null) {
    const next = { ...(state.folderTemplates ?? {}) };
    const cleanKey = dirPath.replace(/\\/g, "/").replace(/\/+$/, "");
    // Remove any existing key matching case-insensitively on Windows
    const normTarget = /^[a-zA-Z]:/.test(cleanKey) ? cleanKey.toLowerCase() : cleanKey;
    for (const k of Object.keys(next)) {
      const nk = /^[a-zA-Z]:/.test(k.replace(/\\/g, "/"))
        ? k.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
        : k.replace(/\\/g, "/").replace(/\/+$/, "");
      if (nk === normTarget) {
        delete next[k];
      }
    }
    if (templateFileName) {
      next[dirPath] = templateFileName;
    }
    state.folderTemplates = next;
  }

  function removeTemplateBindings(templateFileName: string) {
    const next = { ...(state.folderTemplates ?? {}) };
    let changed = false;
    for (const [k, v] of Object.entries(next)) {
      if (v === templateFileName) {
        delete next[k];
        changed = true;
      }
    }
    if (changed) state.folderTemplates = next;
  }

  function resetToDefaults() {
    Object.assign(state, {
      ...DEFAULT_SETTINGS,
      customColors: {},
      customThemes: [],
      customShortcuts: {},
      customGestures: cloneDefaultGestures(),
      folderTemplates: {},
    });
    applyTheme();
    applyLanguage();
  }

  watch(
    () => ({
      ...state,
      customColors: { ...state.customColors },
      customThemes: state.customThemes.map((t) => ({ ...t })),
      customShortcuts: { ...state.customShortcuts },
      customGestures: state.customGestures.map((g) => ({ ...g })),
      folderTemplates: { ...(state.folderTemplates ?? {}) },
    }),
    () => {
      applyTheme();
      applyLanguage();
      syncTrayBehavior();
      if (persistTimer) clearTimeout(persistTimer);
      persistTimer = setTimeout(() => {
        if (externalSaveHook) {
          externalSaveHook();
        } else if (!isTauriRuntime()) {
          localStorage.setItem("folia_settings", JSON.stringify(state));
        }
      }, 350);
    },
    { deep: true }
  );

  if (typeof window !== "undefined" && window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (state.appearance === "auto") applyTheme();
    });
  }

  applyTheme();
  applyLanguage();

  return {
    state,
    applyTheme,
    hydrate,
    setCustomColor,
    resetCustomColors,
    saveCustomTheme,
    renameCustomTheme,
    deleteCustomTheme,
    setShortcut,
    resetShortcut,
    resetAllShortcuts,
    updateGesture,
    addGesture,
    removeGesture,
    resetAllGestures,
    setFolderTemplate,
    removeTemplateBindings,
    resetToDefaults,
    ipc,
  };
});

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useSettingsStore, import.meta.hot));
}
