import { version as PKG_VERSION } from "../../../package.json";
import {
  ipc,
  isTauriRuntime,
  type InstallUpdateResult,
  type UpdateProgressEvent,
  type UpdateRuntimeInfo,
} from "@/core/ipc/client";

export const APP_VERSION = PKG_VERSION;
export const APP_AUTHOR = "harry";
export const APP_AUTHOR_URL = "https://mianao.info";
export const APP_LICENSE = "GPLv3";
export const GITHUB_REPO_OWNER = "harry10086";
export const GITHUB_REPO_NAME = "FoliaMD";
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`;
export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`;
export const GITHUB_LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`;

const UPDATE_CACHE_KEY = "folia_update_check_cache_v1";
const AUTO_CHECK_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const FETCH_TIMEOUT_MS = 10_000;

export interface ReleaseAsset {
  name: string;
  downloadUrl: string;
  size: number;
}

interface CachedUpdateEntry {
  checkedAt: number;
  etag?: string;
  latestVersion?: string;
  releaseName?: string;
  releaseUrl: string;
  publishedAt?: string;
  notes?: string;
  assets?: ReleaseAsset[];
  noRelease?: boolean;
}

export interface UpdateCheckResult {
  status: "update-available" | "up-to-date" | "no-release" | "error";
  currentVersion: string;
  latestVersion?: string;
  releaseName?: string;
  releaseUrl: string;
  publishedAt?: string;
  notes?: string;
  assets?: ReleaseAsset[];
  errorMessage?: string;
}

/**
 * Compare two semver strings (e.g. "v0.2.0" vs "0.1.0").
 * Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((n) => parseInt(n, 10) || 0);

  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da - db;
  }
  return 0;
}

function normalizeTag(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith("v") || trimmed.startsWith("V") ? `v${trimmed.slice(1)}` : `v${trimmed}`;
}

function readUpdateCache(): CachedUpdateEntry | null {
  try {
    const raw = localStorage.getItem(UPDATE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedUpdateEntry;
    if (typeof parsed?.checkedAt !== "number") return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeUpdateCache(entry: CachedUpdateEntry): void {
  try {
    localStorage.setItem(UPDATE_CACHE_KEY, JSON.stringify(entry));
  } catch {
    // ignore storage quota errors
  }
}

function buildResultFromCached(entry: CachedUpdateEntry): UpdateCheckResult {
  if (entry.noRelease || !entry.latestVersion) {
    return {
      status: "no-release",
      currentVersion: APP_VERSION,
      releaseUrl: entry.releaseUrl || GITHUB_RELEASES_URL,
    };
  }
  const cmp = compareSemver(entry.latestVersion, APP_VERSION);
  return {
    status: cmp > 0 ? "update-available" : "up-to-date",
    currentVersion: APP_VERSION,
    latestVersion: normalizeTag(entry.latestVersion),
    releaseName: entry.releaseName || entry.latestVersion,
    releaseUrl: entry.releaseUrl || GITHUB_RELEASES_URL,
    publishedAt: entry.publishedAt,
    notes: entry.notes,
    assets: entry.assets,
  };
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function tryRustFallback(prevCache: CachedUpdateEntry | null): Promise<UpdateCheckResult | null> {
  if (!isTauriRuntime()) return null;
  try {
    const fb = await ipc.fetchLatestGithubReleaseFallback(GITHUB_REPO_OWNER, GITHUB_REPO_NAME);
    const latestTag = fb.tagName?.trim();
    if (!latestTag) return null;
    const normalized = normalizeTag(latestTag);
    const entry: CachedUpdateEntry = {
      checkedAt: Date.now(),
      etag: prevCache?.etag,
      latestVersion: normalized,
      releaseName: fb.releaseName || normalized,
      releaseUrl: fb.releaseUrl || GITHUB_RELEASES_URL,
      publishedAt: fb.publishedAt || undefined,
      // Keep cached notes if the tag matches so release notes aren't lost on fallback
      notes: prevCache?.latestVersion === normalized ? prevCache.notes : undefined,
    };
    writeUpdateCache(entry);
    return buildResultFromCached(entry);
  } catch {
    return null;
  }
}

export async function checkGithubUpdate(options?: { force?: boolean }): Promise<UpdateCheckResult> {
  const force = Boolean(options?.force);
  const cached = readUpdateCache();

  // Layer 1: Reuse fresh 6h local cache on automatic startup checks (0 API requests)
  if (!force && cached && Date.now() - cached.checkedAt < AUTO_CHECK_CACHE_TTL_MS) {
    return buildResultFromCached(cached);
  }

  let rateLimited = false;
  let apiErrorMessage: string | null = null;

  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
    };
    if (cached?.etag) {
      headers["If-None-Match"] = cached.etag;
    }

    const resp = await fetchWithTimeout(GITHUB_LATEST_RELEASE_API, { headers });

    // 304 Not Modified does NOT count against GitHub's 60 req/hr rate limit
    if (resp.status === 304 && cached) {
      const refreshed: CachedUpdateEntry = { ...cached, checkedAt: Date.now() };
      writeUpdateCache(refreshed);
      return buildResultFromCached(refreshed);
    }

    if (resp.status === 404) {
      writeUpdateCache({
        checkedAt: Date.now(),
        releaseUrl: GITHUB_RELEASES_URL,
        noRelease: true,
      });
      return {
        status: "no-release",
        currentVersion: APP_VERSION,
        releaseUrl: GITHUB_RELEASES_URL,
      };
    }

    if (resp.status === 403 || resp.status === 429) {
      rateLimited = true;
      apiErrorMessage = `GitHub API 限流（HTTP ${resp.status}）`;
    } else if (!resp.ok) {
      apiErrorMessage = `GitHub API 返回状态 ${resp.status}`;
    } else {
      const data = (await resp.json()) as {
        tag_name?: string;
        name?: string;
        html_url?: string;
        published_at?: string;
        body?: string;
        assets?: Array<{
          name?: string;
          browser_download_url?: string;
          size?: number;
        }>;
      };
      const latestTag = (data.tag_name || data.name || "").trim();
      const releaseUrl = data.html_url || GITHUB_RELEASES_URL;
      const etag = resp.headers.get("etag") || undefined;
      const assets: ReleaseAsset[] = Array.isArray(data.assets)
        ? data.assets
            .filter((a) => typeof a?.name === "string" && typeof a?.browser_download_url === "string")
            .map((a) => ({
              name: a.name!,
              downloadUrl: a.browser_download_url!,
              size: typeof a.size === "number" ? a.size : 0,
            }))
        : [];

      if (!latestTag) {
        writeUpdateCache({ checkedAt: Date.now(), etag, releaseUrl, noRelease: true });
        return {
          status: "no-release",
          currentVersion: APP_VERSION,
          releaseUrl,
        };
      }

      const entry: CachedUpdateEntry = {
        checkedAt: Date.now(),
        etag,
        latestVersion: normalizeTag(latestTag),
        releaseName: data.name || latestTag,
        releaseUrl,
        publishedAt: data.published_at,
        notes: data.body?.trim(),
        assets,
      };
      writeUpdateCache(entry);
      return buildResultFromCached(entry);
    }
  } catch (err) {
    apiErrorMessage =
      err instanceof Error && err.name === "AbortError"
        ? "检查更新超时（请稍后重试或直接访问 Releases 页面）"
        : err instanceof Error
          ? err.message
          : "网络连接失败";
  }

  // Layer 2: Automatic rate-limit-free fallback via Rust (`releases.atom` -> `/releases/latest` redirect)
  const fallbackResult = await tryRustFallback(cached);
  if (fallbackResult) {
    return fallbackResult;
  }

  // Layer 3: Graceful error with clear hint + Releases URL
  return {
    status: "error",
    currentVersion: APP_VERSION,
    releaseUrl: GITHUB_RELEASES_URL,
    errorMessage: rateLimited
      ? `${apiErrorMessage}，且备用通道不可达，请稍后再试或点击下方直接访问 Releases 页面`
      : apiErrorMessage || "网络连接失败",
  };
}

export function selectBestReleaseAsset(
  assets: ReleaseAsset[] | undefined,
  runtime: UpdateRuntimeInfo
): ReleaseAsset | null {
  if (!assets || assets.length === 0) return null;
  const byLower = assets.map((a) => ({ asset: a, lower: a.name.toLowerCase() }));

  if (runtime.os === "windows") {
    if (runtime.isPortable) {
      return byLower.find((x) => x.lower.includes("portable") && x.lower.endsWith(".zip"))?.asset ?? null;
    }
    return (
      byLower.find((x) => x.lower.endsWith("-setup.exe") || x.lower.endsWith("_setup.exe"))?.asset ??
      byLower.find((x) => x.lower.endsWith(".exe"))?.asset ??
      byLower.find((x) => x.lower.endsWith(".msi"))?.asset ??
      null
    );
  }

  if (runtime.os === "macos") {
    const isArm = runtime.arch === "aarch64" || runtime.arch === "arm64";
    return (
      byLower.find((x) => x.lower.endsWith(".dmg") && (isArm ? x.lower.includes("aarch64") || x.lower.includes("arm64") : x.lower.includes("x64") || x.lower.includes("x86_64")))?.asset ??
      byLower.find((x) => x.lower.endsWith(".dmg"))?.asset ??
      null
    );
  }

  return (
    byLower.find((x) => x.lower.endsWith(".appimage"))?.asset ??
    byLower.find((x) => x.lower.endsWith(".deb"))?.asset ??
    null
  );
}

export async function downloadAndApplyUpdate(
  latestVersion: string,
  assets: ReleaseAsset[] | undefined,
  onProgress?: (ev: UpdateProgressEvent) => void
): Promise<InstallUpdateResult> {
  if (!isTauriRuntime()) {
    throw new Error("仅支持在桌面客户端内自动下载更新");
  }
  const runtime = await ipc.getUpdateRuntimeInfo();
  const matched = selectBestReleaseAsset(assets, runtime);

  let unlisten: (() => void) | null = null;
  if (onProgress) {
    unlisten = await ipc.onUpdateProgress(onProgress);
  }
  try {
    return await ipc.downloadAndInstallUpdate(
      latestVersion,
      matched?.downloadUrl ?? null,
      matched?.name ?? null
    );
  } finally {
    unlisten?.();
  }
}
