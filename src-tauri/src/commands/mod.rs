use crate::config::{self, RecoveryDraft};
use crate::error::{ConflictPayload, FoliaError};
use crate::fs::encoding::LineEnding;
use crate::fs::{
    self, canonicalize_clean, compute_disk_hash, compute_relative_posix, normalize_lexical,
    path_to_string, AttachmentItem, FileNode, SaveFileResult,
};
use crate::history::{self, HistoryEntryMeta, HistoryStats};
use crate::search::{SearchManager, SearchRequest, SearchResponse};
use crate::terminal::{detect_available_shells, DetectedShellInfo, SpawnTerminalResult, TerminalManager};
use crate::watcher::WatcherService;
use base64::Engine;
use parking_lot::RwLock;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Debug, Clone, Default)]
pub struct TrayBehavior {
    pub minimize_to_tray: bool,
    pub close_to_tray: bool,
}

pub struct AppRuntimeState {
    pub workspace_roots: Arc<RwLock<Vec<PathBuf>>>,
    pub standalone_roots: Arc<RwLock<Vec<PathBuf>>>,
    pub pending_open_files: Arc<RwLock<Vec<String>>>,
    pub watcher: WatcherService,
    pub search: SearchManager,
    pub terminal: TerminalManager,
    pub app_data_dir: PathBuf,
    pub tray_behavior: Arc<RwLock<TrayBehavior>>,
    pub was_maximized: Arc<AtomicBool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAssetResult {
    pub absolute_path: String,
    pub relative_path: String,
}

async fn run_blocking_io<T, F>(f: F) -> Result<T, FoliaError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, FoliaError> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| FoliaError::Io(std::io::Error::other(format!("后台 IO 线程异常: {e}"))))?
}

#[tauri::command]
pub fn register_workspaces(
    state: State<'_, AppRuntimeState>,
    roots: Vec<String>,
) -> Result<Vec<String>, FoliaError> {
    let mut normalized = Vec::new();
    let mut new_paths = Vec::new();

    for r in roots {
        let p = PathBuf::from(&r);
        if p.exists() && p.is_dir() {
            if let Ok(canon) = canonicalize_clean(&p) {
                normalized.push(path_to_string(&canon));
                new_paths.push(canon);
            }
        }
    }

    let old_paths: Vec<PathBuf> = {
        let mut guard = state.workspace_roots.write();
        let prev = guard.clone();
        *guard = new_paths.clone();
        prev
    };

    for old in &old_paths {
        if !new_paths.contains(old) {
            let _ = state.watcher.unwatch_root(old);
        }
    }
    for np in &new_paths {
        let _ = state.watcher.watch_root(np);
    }

    Ok(normalized)
}

/// Register directories of currently open standalone (external) files so `folia-asset://`
/// can securely load their local relative images/attachments without adding them as workspaces.
#[tauri::command]
pub fn register_standalone_files(
    state: State<'_, AppRuntimeState>,
    paths: Vec<String>,
) -> Vec<String> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut out: Vec<String> = Vec::new();

    for raw in paths {
        let p = PathBuf::from(&raw);
        let dir = if p.is_dir() {
            Some(p)
        } else {
            p.parent().map(Path::to_path_buf)
        };
        if let Some(d) = dir {
            if d.exists() && d.is_dir() {
                if let Ok(canon) = canonicalize_clean(&d) {
                    if !dirs.contains(&canon) {
                        out.push(path_to_string(&canon));
                        dirs.push(canon);
                    }
                }
            }
        }
    }

    *state.standalone_roots.write() = dirs;
    out
}

/// Drain any file paths passed via CLI / OS "Open with Folia" on cold startup.
#[tauri::command]
pub fn take_pending_open_files(state: State<'_, AppRuntimeState>) -> Vec<String> {
    let mut guard = state.pending_open_files.write();
    std::mem::take(&mut *guard)
}

#[tauri::command]
pub async fn scan_workspace(
    workspace_id: String,
    root_path: String,
    show_hidden: bool,
) -> Result<FileNode, FoliaError> {
    run_blocking_io(move || fs::scan_workspace_tree(Path::new(&root_path), &workspace_id, show_hidden)).await
}

#[tauri::command]
pub async fn read_file(path: String) -> Result<tauri::ipc::Response, FoliaError> {
    let frame = run_blocking_io(move || fs::read_document_ipc_frame(Path::new(&path))).await?;
    Ok(tauri::ipc::Response::new(frame))
}

#[allow(clippy::too_many_arguments)]
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveFileMeta {
    path: String,
    encoding: String,
    has_bom: bool,
    line_ending: String,
    #[serde(default)]
    expected_hash: Option<String>,
    #[serde(default)]
    force: bool,
}

#[tauri::command]
pub async fn save_file(
    state: State<'_, AppRuntimeState>,
    request: tauri::ipc::Request<'_>,
) -> Result<SaveFileResult, FoliaError> {
    // Parse binary IPC frame `[u32 LE metaLen][metaJson][rawUtf8]` to avoid JSON escaping of large docs
    let (meta, raw_bytes): (SaveFileMeta, Vec<u8>) = match request.body() {
        tauri::ipc::InvokeBody::Raw(buf) => {
            if buf.len() < 4 {
                return Err(FoliaError::InvalidPath("保存帧格式无效".into()));
            }
            let meta_len = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
            let meta_end = 4usize
                .checked_add(meta_len)
                .ok_or_else(|| FoliaError::InvalidPath("保存帧元数据长度溢出".into()))?;
            if buf.len() < meta_end {
                return Err(FoliaError::InvalidPath("保存帧元数据截断".into()));
            }
            let meta: SaveFileMeta = serde_json::from_slice(&buf[4..meta_end])
                .map_err(|e| FoliaError::Config(format!("解析保存元数据失败: {e}")))?;
            (meta, buf[meta_end..].to_vec())
        }
        tauri::ipc::InvokeBody::Json(_) => {
            return Err(FoliaError::Config("save_file 仅支持二进制 IPC 帧".into()));
        }
    };

    let guard = state.watcher.guard.clone();
    let app_data_dir = state.app_data_dir.clone();
    run_blocking_io(move || {
        let target = PathBuf::from(&meta.path);
        let canon = canonicalize_clean(&target).unwrap_or_else(|_| target.clone());
        let canon_str = path_to_string(&canon);

        if !meta.force && canon.exists() {
            if let Some(exp) = meta.expected_hash {
                if let Ok(disk_hash) = compute_disk_hash(&canon) {
                    if disk_hash != exp {
                        let disk_doc = fs::read_document(&canon)?;
                        return Err(FoliaError::Conflict(ConflictPayload {
                            disk_content: disk_doc.content,
                            disk_hash: disk_doc.hash,
                            disk_mtime_ms: disk_doc.mtime_ms,
                            encoding: disk_doc.encoding,
                            has_bom: disk_doc.has_bom,
                            line_ending: disk_doc.line_ending.as_str().to_string(),
                        }));
                    }
                }
            }
        }

        let le = LineEnding::from_label(&meta.line_ending);
        // Zero-copy fast path for standard UTF-8 LF without BOM (common case)
        let bytes: std::borrow::Cow<'_, [u8]> = if meta.encoding.eq_ignore_ascii_case("UTF-8")
            && !meta.has_bom
            && le == LineEnding::Lf
            && !raw_bytes.contains(&b'\r')
        {
            std::borrow::Cow::Borrowed(&raw_bytes)
        } else {
            let content = std::str::from_utf8(&raw_bytes)
                .map_err(|e| FoliaError::Config(format!("保存内容 UTF-8 编码无效: {e}")))?;
            std::borrow::Cow::Owned(fs::encoding::encode_text(
                content,
                &meta.encoding,
                meta.has_bom,
                le,
            ))
        };

        // Compute hash & encode ONCE instead of twice
        let new_hash = fs::encoding::hash_bytes(&bytes);
        guard.record_write(&canon_str, &new_hash);
        let file_meta = fs::write_atomic(&canon, &bytes)?;
        let _ = config::delete_draft(&app_data_dir, &canon_str);

        Ok(SaveFileResult {
            path: canon_str,
            hash: new_hash,
            mtime_ms: fs::metadata_mtime_ms(&file_meta),
            size_bytes: file_meta.len(),
        })
    })
    .await
}

#[tauri::command]
pub async fn create_file(
    parent_dir: String,
    name: String,
    initial_content: Option<String>,
) -> Result<String, FoliaError> {
    run_blocking_io(move || {
        let created = fs::create_note_file(
            Path::new(&parent_dir),
            &name,
            initial_content.as_deref().unwrap_or(""),
        )?;
        Ok(path_to_string(&created))
    })
    .await
}

#[tauri::command]
pub async fn create_folder(parent_dir: String, name: String) -> Result<String, FoliaError> {
    run_blocking_io(move || {
        let created = fs::create_folder(Path::new(&parent_dir), &name)?;
        Ok(path_to_string(&created))
    })
    .await
}

#[tauri::command]
pub async fn rename_path(old_path: String, new_name: String) -> Result<String, FoliaError> {
    run_blocking_io(move || {
        let renamed = fs::rename_entry(Path::new(&old_path), &new_name)?;
        Ok(path_to_string(&renamed))
    })
    .await
}

#[tauri::command]
pub async fn move_path(src_path: String, dest_dir: String) -> Result<String, FoliaError> {
    run_blocking_io(move || {
        let moved = fs::move_entry(Path::new(&src_path), Path::new(&dest_dir))?;
        Ok(path_to_string(&moved))
    })
    .await
}

#[tauri::command]
pub async fn copy_path(src_path: String, dest_dir: String) -> Result<String, FoliaError> {
    run_blocking_io(move || {
        let copied = fs::copy_entry(Path::new(&src_path), Path::new(&dest_dir))?;
        Ok(path_to_string(&copied))
    })
    .await
}

#[tauri::command]
pub async fn delete_to_trash(path: String) -> Result<(), FoliaError> {
    run_blocking_io(move || fs::delete_to_trash(Path::new(&path))).await
}

#[tauri::command]
pub async fn list_attachments(note_path: String) -> Result<Vec<AttachmentItem>, FoliaError> {
    run_blocking_io(move || fs::list_attachments(Path::new(&note_path))).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn save_pasted_image(
    note_path: String,
    workspace_root: String,
    strategy: String,
    custom_dir: String,
    custom_abs_path: Option<String>,
    group_by_note: Option<bool>,
    suggested_name: Option<String>,
    ext: String,
    base64_data: String,
) -> Result<SaveAssetResult, FoliaError> {
    let clean_b64 = base64_data
        .split_once(",")
        .map(|(_, b)| b)
        .unwrap_or(&base64_data);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(clean_b64.trim())
        .map_err(|e| FoliaError::InvalidPath(format!("无效图片数据: {e}")))?;

    let (abs, rel) = fs::save_attachment_bytes_ext(
        Path::new(&note_path),
        Path::new(&workspace_root),
        &strategy,
        &custom_dir,
        custom_abs_path.as_deref(),
        suggested_name.as_deref(),
        &ext,
        &bytes,
        false,
        group_by_note.unwrap_or(false),
    )?;

    Ok(SaveAssetResult {
        absolute_path: path_to_string(&abs),
        relative_path: rel,
    })
}

fn detect_image_ext_from_bytes(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("jpg");
    }
    if bytes.len() >= 6 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return Some("gif");
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    if bytes.len() >= 2 && bytes.starts_with(b"BM") {
        return Some("bmp");
    }
    if bytes.len() >= 4 && bytes[0] == 0x00 && bytes[1] == 0x00 && bytes[2] == 0x01 && bytes[3] == 0x00 {
        return Some("ico");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if brand == b"avif" || brand == b"avis" {
            return Some("avif");
        }
    }
    // Check SVG text header
    let head_len = bytes.len().min(512);
    if let Ok(head) = std::str::from_utf8(&bytes[..head_len]) {
        let lower = head.trim_start_matches('\u{feff}').trim_start().to_ascii_lowercase();
        if lower.starts_with("<svg") || (lower.starts_with("<?xml") && lower.contains("<svg")) {
            return Some("svg");
        }
    }
    None
}

fn detect_image_ext_from_content_type(ct: &str) -> Option<&'static str> {
    let mime = ct.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    match mime.as_str() {
        "image/png" => Some("png"),
        "image/jpeg" | "image/jpg" => Some("jpg"),
        "image/gif" => Some("gif"),
        "image/webp" => Some("webp"),
        "image/svg+xml" => Some("svg"),
        "image/bmp" | "image/x-ms-bmp" => Some("bmp"),
        "image/avif" => Some("avif"),
        "image/x-icon" | "image/vnd.microsoft.icon" => Some("ico"),
        _ => None,
    }
}

fn extract_url_filename_and_ext(raw_url: &str) -> (Option<String>, Option<String>) {
    let without_frag = raw_url.split('#').next().unwrap_or(raw_url);
    let without_query = without_frag.split('?').next().unwrap_or(without_frag);
    let last_seg = without_query.rsplit('/').next().unwrap_or("");
    let decoded = percent_encoding::percent_decode_str(last_seg)
        .decode_utf8_lossy()
        .trim()
        .to_string();
    if decoded.is_empty() || decoded.contains("://") {
        return (None, None);
    }
    let ext = Path::new(&decoded)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .filter(|e| {
            matches!(
                e.as_str(),
                "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "avif" | "ico"
            )
        })
        .map(|e| if e == "jpeg" { "jpg".to_string() } else { e });
    (Some(decoded), ext)
}

fn origin_referer_for_url(raw_url: &str) -> Option<String> {
    let scheme_end = raw_url.find("://")?;
    let rest = &raw_url[scheme_end + 3..];
    let host_end = rest.find('/').unwrap_or(rest.len());
    let host = &rest[..host_end];
    if host.is_empty() {
        return None;
    }
    Some(format!("{}/", &raw_url[..scheme_end + 3 + host_end]))
}

fn detect_system_proxy() -> Option<ureq::Proxy> {
    for key in ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                if let Ok(proxy) = ureq::Proxy::new(trimmed) {
                    return Some(proxy);
                }
            }
        }
    }
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(key) = hkcu.open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings") {
            let enabled: u32 = key.get_value("ProxyEnable").unwrap_or(0);
            if enabled == 1 {
                if let Ok(raw) = key.get_value::<String, _>("ProxyServer") {
                    let trimmed = raw.trim();
                    if !trimmed.is_empty() {
                        // Support both `127.0.0.1:7890` and `http=...;https=...` Windows formats
                        let chosen = if trimmed.contains('=') {
                            trimmed
                                .split(';')
                                .find_map(|part| {
                                    let p = part.trim();
                                    p.strip_prefix("https=")
                                        .or_else(|| p.strip_prefix("http="))
                                        .map(str::trim)
                                })
                                .unwrap_or("")
                        } else {
                            trimmed
                        };
                        if !chosen.is_empty() {
                            let with_scheme = if chosen.contains("://") {
                                chosen.to_string()
                            } else {
                                format!("http://{chosen}")
                            };
                            if let Ok(proxy) = ureq::Proxy::new(&with_scheme) {
                                return Some(proxy);
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

fn build_remote_image_agent() -> Result<ureq::Agent, FoliaError> {
    use std::time::Duration;

    let tls = native_tls::TlsConnector::new()
        .map_err(|e| FoliaError::InvalidPath(format!("初始化 TLS 失败: {e}")))?;

    let mut builder = ureq::AgentBuilder::new()
        .tls_connector(Arc::new(tls))
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(15))
        .timeout(Duration::from_secs(20))
        .redirects(10);

    if let Some(proxy) = detect_system_proxy() {
        builder = builder.proxy(proxy);
    }

    Ok(builder.build())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn download_remote_image(
    url: String,
    note_path: String,
    workspace_root: String,
    strategy: String,
    custom_dir: String,
    custom_abs_path: Option<String>,
    group_by_note: Option<bool>,
) -> Result<SaveAssetResult, FoliaError> {
    let trimmed_url = url.trim().to_string();
    if !(trimmed_url.starts_with("http://") || trimmed_url.starts_with("https://")) {
        return Err(FoliaError::InvalidPath("仅支持 http/https 网络图片地址".to_string()));
    }

    tokio::task::spawn_blocking(move || {
        use std::io::Read;

        const MAX_IMAGE_BYTES: usize = 25 * 1024 * 1024;
        const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

        let agent = build_remote_image_agent()?;

        let do_get = |referer: Option<&str>| {
            let mut req = agent
                .get(&trimmed_url)
                .set("User-Agent", UA)
                .set("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8");
            if let Some(r) = referer {
                req = req.set("Referer", r);
            }
            req.call()
        };

        let resp = match do_get(None) {
            Ok(r) => r,
            Err(ureq::Error::Status(403 | 401, _)) => {
                let ref_hdr = origin_referer_for_url(&trimmed_url);
                do_get(ref_hdr.as_deref())
                    .map_err(|e| FoliaError::InvalidPath(format!("下载图片失败: {e}")))?
            }
            Err(e) => return Err(FoliaError::InvalidPath(format!("下载图片失败: {e}"))),
        };

        let content_type = resp.header("Content-Type").unwrap_or("").to_string();
        let mut bytes = Vec::new();
        resp.into_reader()
            .take((MAX_IMAGE_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|e| FoliaError::InvalidPath(format!("读取图片数据失败: {e}")))?;

        if bytes.is_empty() {
            return Err(FoliaError::InvalidPath("远程图片返回为空".to_string()));
        }
        if bytes.len() > MAX_IMAGE_BYTES {
            return Err(FoliaError::InvalidPath("远程图片超过 25 MB 限制".to_string()));
        }

        let (url_name, url_ext) = extract_url_filename_and_ext(&trimmed_url);
        let magic_ext = detect_image_ext_from_bytes(&bytes);
        let ct_ext = detect_image_ext_from_content_type(&content_type);

        // Reject HTML/JSON error pages returned with HTTP 200 (common anti-hotlink responses)
        let ct_lower = content_type.to_ascii_lowercase();
        if magic_ext.is_none()
            && ct_ext.is_none()
            && (ct_lower.contains("text/html") || ct_lower.contains("application/json"))
        {
            return Err(FoliaError::InvalidPath("目标返回非图片内容（可能受防盗链保护）".to_string()));
        }

        let resolved_ext = magic_ext
            .map(str::to_string)
            .or_else(|| ct_ext.map(str::to_string))
            .or(url_ext)
            .ok_or_else(|| FoliaError::InvalidPath("无法识别远程资源为有效图片格式".to_string()))?;

        let (abs, rel) = fs::save_attachment_bytes_ext(
            Path::new(&note_path),
            Path::new(&workspace_root),
            &strategy,
            &custom_dir,
            custom_abs_path.as_deref(),
            url_name.as_deref().or(Some("img")),
            &resolved_ext,
            &bytes,
            true,
            group_by_note.unwrap_or(false),
        )?;

        Ok(SaveAssetResult {
            absolute_path: path_to_string(&abs),
            relative_path: rel,
        })
    })
    .await
    .map_err(|e| FoliaError::InvalidPath(format!("下载线程异常: {e}")))?
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn copy_dropped_asset(
    note_path: String,
    workspace_root: String,
    source_path: String,
    strategy: String,
    custom_dir: String,
    custom_abs_path: Option<String>,
    group_by_note: Option<bool>,
) -> Result<SaveAssetResult, FoliaError> {
    let src = canonicalize_clean(Path::new(&source_path))?;
    let note = canonicalize_clean(Path::new(&note_path))?;
    let ws = canonicalize_clean(Path::new(&workspace_root))?;

    if fs::is_path_within_roots(&src, std::slice::from_ref(&ws)) {
        let doc_dir = note
            .parent()
            .ok_or_else(|| FoliaError::InvalidPath(note_path.clone()))?;
        let rel = compute_relative_posix(doc_dir, &src);
        return Ok(SaveAssetResult {
            absolute_path: path_to_string(&src),
            relative_path: rel,
        });
    }

    let bytes = std::fs::read(&src)?;
    let ext = src
        .extension()
        .map(|e| e.to_string_lossy().to_string())
        .unwrap_or_else(|| "png".to_string());
    let name = src.file_name().map(|n| n.to_string_lossy().to_string());

    let (abs, rel) = fs::save_attachment_bytes_ext(
        &note,
        &ws,
        &strategy,
        &custom_dir,
        custom_abs_path.as_deref(),
        name.as_deref(),
        &ext,
        &bytes,
        false,
        group_by_note.unwrap_or(false),
    )?;

    Ok(SaveAssetResult {
        absolute_path: path_to_string(&abs),
        relative_path: rel,
    })
}

#[tauri::command]
pub fn compute_relative_link(from_note_path: String, target_path: String) -> Result<String, FoliaError> {
    let note = Path::new(&from_note_path);
    let doc_dir = note
        .parent()
        .ok_or_else(|| FoliaError::InvalidPath(from_note_path.clone()))?;
    Ok(compute_relative_posix(doc_dir, Path::new(&target_path)))
}

#[tauri::command]
pub fn resolve_relative_path(
    state: State<'_, AppRuntimeState>,
    from_note_path: String,
    relative_path: String,
) -> Result<String, FoliaError> {
    let trimmed = relative_path.trim();
    let cleaned = trimmed
        .strip_prefix("file:///")
        .or_else(|| trimmed.strip_prefix("file://"))
        .unwrap_or(trimmed);

    // Strip query / hash suffixes (e.g. `img.png?v=1#center`)
    let no_frag = cleaned
        .split_once('#')
        .map(|(p, _)| p)
        .unwrap_or(cleaned)
        .split_once('?')
        .map(|(p, _)| p)
        .unwrap_or(cleaned);

    let normalized_rel = no_frag.replace('/', std::path::MAIN_SEPARATOR_STR);
    let candidate_path = Path::new(&normalized_rel);

    let note = Path::new(&from_note_path);
    let doc_dir = note
        .parent()
        .ok_or_else(|| FoliaError::InvalidPath(from_note_path.clone()))?;

    // Handle absolute Windows/Unix paths directly, and strip leading slash for vault-relative paths (e.g. `/images/a.png`)
    let joined = if candidate_path.is_absolute() && !normalized_rel.starts_with(std::path::MAIN_SEPARATOR) {
        candidate_path.to_path_buf()
    } else if let Some(stripped) = no_frag.strip_prefix('/') {
        doc_dir.join(stripped.replace('/', std::path::MAIN_SEPARATOR_STR))
    } else {
        doc_dir.join(&normalized_rel)
    };

    if joined.is_file() {
        let resolved = canonicalize_clean(&joined).unwrap_or_else(|_| normalize_lexical(&joined));
        return Ok(path_to_string(&resolved));
    }

    // Fallback to the exact same Obsidian/Folia asset resolver used by `folia-asset://` protocol
    let mut roots = state.workspace_roots.read().clone();
    for s in state.standalone_roots.read().iter() {
        if !roots.contains(s) {
            roots.push(s.clone());
        }
    }
    if let Some(found) = crate::protocol::resolve_asset_path(&joined, Some(&from_note_path), &roots) {
        return Ok(path_to_string(&found));
    }

    let resolved = canonicalize_clean(&joined).unwrap_or_else(|_| normalize_lexical(&joined));
    Ok(path_to_string(&resolved))
}

#[tauri::command]
pub async fn search_files_content(
    state: State<'_, AppRuntimeState>,
    req: SearchRequest,
) -> Result<SearchResponse, FoliaError> {
    let mgr = state.search.clone();
    tokio::task::spawn_blocking(move || mgr.search(req))
        .await
        .map_err(|e| FoliaError::Search(format!("搜索线程异常: {e}")))?
}

#[tauri::command]
pub fn cancel_search(state: State<'_, AppRuntimeState>) {
    state.search.cancel_current();
}

#[tauri::command]
pub fn load_app_config(state: State<'_, AppRuntimeState>) -> Result<Option<serde_json::Value>, FoliaError> {
    config::load_config_json(&state.app_data_dir)
}

#[tauri::command]
pub fn save_app_config(
    state: State<'_, AppRuntimeState>,
    config_data: serde_json::Value,
) -> Result<(), FoliaError> {
    config::save_config_json(&state.app_data_dir, &config_data)
}

#[tauri::command]
pub fn save_recovery_draft(
    state: State<'_, AppRuntimeState>,
    draft: RecoveryDraft,
) -> Result<(), FoliaError> {
    config::save_draft(&state.app_data_dir, &draft)
}

#[tauri::command]
pub fn delete_recovery_draft(
    state: State<'_, AppRuntimeState>,
    path: String,
) -> Result<(), FoliaError> {
    config::delete_draft(&state.app_data_dir, &path)
}

#[tauri::command]
pub fn list_recovery_drafts(state: State<'_, AppRuntimeState>) -> Result<Vec<RecoveryDraft>, FoliaError> {
    config::list_drafts(&state.app_data_dir)
}

#[tauri::command]
pub async fn export_html_file(target_path: String, html: String) -> Result<(), FoliaError> {
    run_blocking_io(move || {
        fs::write_atomic(Path::new(&target_path), html.as_bytes())?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn save_binary_file(target_path: String, base64_data: String) -> Result<(), FoliaError> {
    run_blocking_io(move || {
        let clean_b64 = base64_data
            .split_once(",")
            .map(|(_, b)| b)
            .unwrap_or(&base64_data);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(clean_b64.trim())
            .map_err(|e| FoliaError::InvalidPath(format!("无效二进制数据: {e}")))?;
        fs::write_atomic(Path::new(&target_path), &bytes)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn read_binary_base64(path: String) -> Result<String, FoliaError> {
    run_blocking_io(move || {
        let canon = canonicalize_clean(Path::new(&path))?;
        let bytes = std::fs::read(&canon)?;
        let mime = mime_guess::from_path(&canon)
            .first_or_octet_stream()
            .essence_str()
            .to_string();
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        Ok(format!("data:{mime};base64,{encoded}"))
    })
    .await
}

#[tauri::command]
pub fn reveal_in_file_manager(path: String) -> Result<(), FoliaError> {
    let target = canonicalize_clean(Path::new(&path))?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // Pass `/select,"<path>"` verbatim so explorer.exe handles spaces, commas, and Unicode paths reliably
        Command::new("explorer")
            .raw_arg(format!("/select,\"{}\"", target.display()))
            .spawn()?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg("-R").arg(&target).spawn()?;
    }
    #[cfg(target_os = "linux")]
    {
        let dir = if target.is_dir() {
            target.as_path()
        } else {
            target.parent().unwrap_or(target.as_path())
        };
        Command::new("xdg-open").arg(dir).spawn()?;
    }
    Ok(())
}

#[tauri::command]
pub fn terminal_spawn(
    app: AppHandle,
    state: State<'_, AppRuntimeState>,
    cwd: String,
    shell_type: String,
    custom_path: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<SpawnTerminalResult, FoliaError> {
    state
        .terminal
        .spawn(app, cwd, shell_type, custom_path, cols, rows)
}

#[tauri::command]
pub fn terminal_write(
    state: State<'_, AppRuntimeState>,
    id: String,
    data: String,
) -> Result<(), FoliaError> {
    state.terminal.write(&id, &data)
}

#[tauri::command]
pub fn terminal_resize(
    state: State<'_, AppRuntimeState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), FoliaError> {
    state.terminal.resize(&id, cols, rows)
}

#[tauri::command]
pub fn terminal_kill(state: State<'_, AppRuntimeState>, id: String) {
    state.terminal.kill(&id);
}

#[tauri::command]
pub fn terminal_list_shells() -> Vec<DetectedShellInfo> {
    detect_available_shells()
}

#[tauri::command]
pub fn set_tray_behavior(
    state: State<'_, AppRuntimeState>,
    minimize_to_tray: bool,
    close_to_tray: bool,
) {
    let mut guard = state.tray_behavior.write();
    guard.minimize_to_tray = minimize_to_tray;
    guard.close_to_tray = close_to_tray;
}

#[tauri::command]
pub fn hide_to_tray(app: AppHandle, state: State<'_, AppRuntimeState>) {
    if let Some(window) = app.get_webview_window("main") {
        let is_max = window.is_maximized().unwrap_or(false);
        state.was_maximized.store(is_max, Ordering::SeqCst);
        config::save_window_state(&state.app_data_dir, &config::WindowState { maximized: is_max });
        crate::hide_window_to_tray(&window);
    }
}

#[tauri::command]
pub fn show_main_window(app: AppHandle, state: State<'_, AppRuntimeState>) {
    if let Some(window) = app.get_webview_window("main") {
        let should_max = state.was_maximized.load(Ordering::SeqCst);
        crate::show_main_window_ready(&window, should_max);
    }
}

#[tauri::command]
pub fn set_max_button_rect(
    app: AppHandle,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    visible: bool,
) -> Result<(), FoliaError> {
    if let Some(win) = app.get_webview_window("main") {
        let win_clone = win.clone();
        let _ = app.run_on_main_thread(move || {
            crate::snap_layout::sync_max_button_rect(&win_clone, x, y, w, h, visible);
        });
    }
    Ok(())
}

#[tauri::command]
pub fn quit_app(app: AppHandle, state: State<'_, AppRuntimeState>) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false) {
            let is_max = window.is_maximized().unwrap_or(false);
            state.was_maximized.store(is_max, Ordering::SeqCst);
        }
    }
    config::save_window_state(
        &state.app_data_dir,
        &config::WindowState {
            maximized: state.was_maximized.load(Ordering::SeqCst),
        },
    );
    if let Some(tray) = app.remove_tray_by_id("folia-tray") {
        drop(tray);
    }
    app.exit(0);
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn history_save_snapshot(
    state: State<'_, AppRuntimeState>,
    path: String,
    content: String,
    reason: String,
    min_interval_secs: u64,
    max_snapshots: usize,
    force: bool,
) -> Result<Option<HistoryEntryMeta>, FoliaError> {
    let app_data_dir = state.app_data_dir.clone();
    run_blocking_io(move || {
        history::save_snapshot(
            &app_data_dir,
            &path,
            &content,
            &reason,
            min_interval_secs,
            max_snapshots,
            force,
        )
    })
    .await
}

#[tauri::command]
pub async fn history_list(
    state: State<'_, AppRuntimeState>,
    path: String,
) -> Result<Vec<HistoryEntryMeta>, FoliaError> {
    let app_data_dir = state.app_data_dir.clone();
    run_blocking_io(move || history::list_snapshots(&app_data_dir, &path)).await
}

#[tauri::command]
pub async fn history_read(
    state: State<'_, AppRuntimeState>,
    path: String,
    id: String,
) -> Result<String, FoliaError> {
    let app_data_dir = state.app_data_dir.clone();
    run_blocking_io(move || history::read_snapshot(&app_data_dir, &path, &id)).await
}

#[tauri::command]
pub async fn history_delete_entry(
    state: State<'_, AppRuntimeState>,
    path: String,
    id: String,
) -> Result<(), FoliaError> {
    let app_data_dir = state.app_data_dir.clone();
    run_blocking_io(move || history::delete_snapshot(&app_data_dir, &path, &id)).await
}

#[tauri::command]
pub async fn history_stats(state: State<'_, AppRuntimeState>) -> Result<HistoryStats, FoliaError> {
    let app_data_dir = state.app_data_dir.clone();
    run_blocking_io(move || Ok(history::get_history_stats(&app_data_dir))).await
}

#[tauri::command]
pub async fn history_clear_all(state: State<'_, AppRuntimeState>) -> Result<usize, FoliaError> {
    let app_data_dir = state.app_data_dir.clone();
    run_blocking_io(move || history::clear_all_history(&app_data_dir)).await
}

fn clean_windows_font_family(raw_part: &str) -> Option<String> {
    let mut s = raw_part.trim().to_string();
    if s.is_empty() || s.starts_with('@') {
        return None;
    }
    // Strip trailing style/weight tokens iteratively while keeping at least one base word
    const STYLE_SUFFIXES: &[&str] = &[
        "regular",
        "bold",
        "italic",
        "oblique",
        "light",
        "semilight",
        "semibold",
        "demibold",
        "demi",
        "medium",
        "thin",
        "hairline",
        "extralight",
        "ultralight",
        "extrabold",
        "ultrabold",
        "heavy",
        "black",
        "book",
        "roman",
        "normal",
        "condensed",
        "semicondensed",
        "narrow",
        "extended",
        "expanded",
        "variable",
        "常规",
        "标准",
        "粗体",
        "斜体",
        "细体",
        "特粗",
    ];
    loop {
        let trimmed = s.trim_end_matches(|c: char| c.is_whitespace() || c == '-' || c == '_');
        if let Some((head, tail)) = trimmed.rsplit_once(' ') {
            let head_clean = head.trim();
            let tail_lower = tail.trim().to_ascii_lowercase();
            if !head_clean.is_empty() && STYLE_SUFFIXES.contains(&tail_lower.as_str()) {
                s = head_clean.to_string();
                continue;
            }
        }
        s = trimmed.to_string();
        break;
    }

    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

#[cfg(target_os = "windows")]
fn enumerate_installed_fonts() -> Vec<String> {
    use std::collections::BTreeMap;
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
    use winreg::RegKey;

    let mut families: BTreeMap<String, String> = BTreeMap::new();
    let subkey = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts";

    for hive in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        let root = RegKey::predef(hive);
        if let Ok(key) = root.open_subkey_with_flags(subkey, KEY_READ) {
            for item in key.enum_values().flatten() {
                let raw_name = item.0;
                // Skip legacy non-scalable bitmap fonts
                let lower = raw_name.to_ascii_lowercase();
                if lower.contains("(vga res)")
                    || lower.contains("(8514 res)")
                    || lower.contains("(ega res)")
                    || lower.contains("(all res)")
                {
                    continue;
                }
                // Strip trailing format tag like "(TrueType)" / "(OpenType)"
                let base = match raw_name.rfind('(') {
                    Some(idx) if raw_name.ends_with(')') => raw_name[..idx].trim(),
                    _ => raw_name.trim(),
                };
                for part in base.split('&') {
                    if let Some(clean) = clean_windows_font_family(part) {
                        let key_lower = clean.to_lowercase();
                        families.entry(key_lower).or_insert(clean);
                    }
                }
            }
        }
    }

    families.into_values().collect()
}

#[cfg(not(target_os = "windows"))]
fn enumerate_installed_fonts() -> Vec<String> {
    use std::collections::BTreeMap;
    use std::process::Command;

    let mut families: BTreeMap<String, String> = BTreeMap::new();

    if let Ok(output) = Command::new("fc-list").args([":", "family"]).output() {
        if output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for line in stdout.lines() {
                for part in line.split(',') {
                    let clean = part.trim();
                    if !clean.is_empty() && !clean.starts_with('.') {
                        families
                            .entry(clean.to_lowercase())
                            .or_insert_with(|| clean.to_string());
                    }
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        for preset in [
            "PingFang SC",
            "PingFang TC",
            "Hiragino Sans GB",
            "SF Pro",
            "SF Mono",
            "Menlo",
            "Monaco",
            "Helvetica Neue",
            "Avenir Next",
            "Songti SC",
            "Kaiti SC",
            "Heiti SC",
            "Georgia",
        ] {
            families
                .entry(preset.to_lowercase())
                .or_insert_with(|| preset.to_string());
        }
        let mut dirs_to_scan = vec![
            std::path::PathBuf::from("/System/Library/Fonts"),
            std::path::PathBuf::from("/Library/Fonts"),
        ];
        if let Some(home) = dirs::home_dir() {
            dirs_to_scan.push(home.join("Library/Fonts"));
        }
        for dir in dirs_to_scan {
            if let Ok(rd) = std::fs::read_dir(dir) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                        let ext_l = ext.to_ascii_lowercase();
                        if matches!(ext_l.as_str(), "ttf" | "otf" | "ttc" | "dfont") {
                            if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                                if !stem.starts_with('.') && !stem.starts_with("LastResort") {
                                    if let Some(clean) = clean_windows_font_family(stem) {
                                        families.entry(clean.to_lowercase()).or_insert(clean);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    families.into_values().collect()
}

#[tauri::command]
pub async fn list_system_fonts() -> Result<Vec<String>, FoliaError> {
    run_blocking_io(|| Ok(enumerate_installed_fonts())).await
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTemplateInfo {
    pub name: String,
    pub file_name: String,
    pub path: String,
}

fn ensure_templates_dir(state: &AppRuntimeState) -> Result<PathBuf, FoliaError> {
    let dir = state.app_data_dir.join("templates");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn sanitize_template_filename(raw: &str) -> Result<String, FoliaError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(FoliaError::InvalidPath("模板名称不能为空".to_string()));
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err(FoliaError::InvalidPath("模板名称包含非法路径字符".to_string()));
    }
    let clean: String = trimmed
        .chars()
        .map(|c| {
            if matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '-'
            } else {
                c
            }
        })
        .collect();
    let stem = clean.trim_end_matches(['.', ' ']);
    if stem.is_empty() {
        return Err(FoliaError::InvalidPath("模板名称无效".to_string()));
    }
    if stem.to_ascii_lowercase().ends_with(".md") {
        Ok(stem.to_string())
    } else {
        Ok(format!("{stem}.md"))
    }
}

#[tauri::command]
pub fn list_note_templates(state: State<'_, AppRuntimeState>) -> Result<Vec<NoteTemplateInfo>, FoliaError> {
    let dir = ensure_templates_dir(&state)?;
    let mut items = Vec::new();
    for entry in std::fs::read_dir(&dir)?.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext != "md" && ext != "markdown" && ext != "txt" {
            continue;
        }
        let file_name = entry.file_name().to_string_lossy().to_string();
        let name = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| file_name.clone());
        items.push(NoteTemplateInfo {
            name,
            file_name,
            path: path_to_string(&path),
        });
    }
    items.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(items)
}

#[tauri::command]
pub fn read_note_template(
    state: State<'_, AppRuntimeState>,
    file_name: String,
) -> Result<String, FoliaError> {
    let dir = ensure_templates_dir(&state)?;
    if file_name.contains('/') || file_name.contains('\\') || file_name.contains("..") {
        return Err(FoliaError::InvalidPath("非法模板文件名".to_string()));
    }
    let path = dir.join(&file_name);
    let doc = fs::read_document(&path)?;
    Ok(doc.content)
}

#[tauri::command]
pub fn create_note_template(
    state: State<'_, AppRuntimeState>,
    name: String,
    content: Option<String>,
) -> Result<NoteTemplateInfo, FoliaError> {
    let dir = ensure_templates_dir(&state)?;
    let file_name = sanitize_template_filename(&name)?;
    let path = dir.join(&file_name);
    if !path.exists() {
        let initial = content.unwrap_or_else(|| {
            "---\ntitle: {{title}}\ndate: {{datetime}}\n---\n\n# {{title}}\n\n".to_string()
        });
        std::fs::write(&path, initial.as_bytes())?;
    }
    let display_name = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| file_name.clone());
    Ok(NoteTemplateInfo {
        name: display_name,
        file_name,
        path: path_to_string(&path),
    })
}

#[tauri::command]
pub fn delete_note_template(
    state: State<'_, AppRuntimeState>,
    file_name: String,
) -> Result<(), FoliaError> {
    let dir = ensure_templates_dir(&state)?;
    if file_name.contains('/') || file_name.contains('\\') || file_name.contains("..") {
        return Err(FoliaError::InvalidPath("非法模板文件名".to_string()));
    }
    let path = dir.join(&file_name);
    if path.exists() {
        if trash::delete(&path).is_err() {
            std::fs::remove_file(&path)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn open_templates_dir(state: State<'_, AppRuntimeState>) -> Result<String, FoliaError> {
    let dir = ensure_templates_dir(&state)?;
    let dir_str = path_to_string(&dir);
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer").arg(&dir_str).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(&dir_str).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = std::process::Command::new("xdg-open").arg(&dir_str).spawn();
    }
    Ok(dir_str)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubReleaseFallback {
    pub tag_name: String,
    pub release_name: Option<String>,
    pub release_url: String,
    pub published_at: Option<String>,
}

fn extract_xml_tag_text(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let start_idx = xml.find(&open)?;
    let after_open = &xml[start_idx + open.len()..];
    let gt_idx = after_open.find('>')?;
    let content = &after_open[gt_idx + 1..];
    let end_idx = content.find(&close)?;
    let raw = content[..end_idx].trim();
    if raw.is_empty() {
        None
    } else {
        Some(
            raw.replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&quot;", "\"")
                .replace("&#39;", "'"),
        )
    }
}

fn parse_releases_atom_latest(atom: &str, owner: &str, repo: &str) -> Option<GithubReleaseFallback> {
    let entry_start = atom.find("<entry>")?;
    let entry_slice = &atom[entry_start..];
    let entry_end = entry_slice.find("</entry>").unwrap_or(entry_slice.len());
    let entry = &entry_slice[..entry_end];

    let marker = "/releases/tag/";
    let tag_pos = entry.find(marker)?;
    let after_marker = &entry[tag_pos + marker.len()..];
    let tag_end = after_marker
        .find(|c: char| matches!(c, '"' | '\'' | '<' | ' ' | '\r' | '\n'))
        .unwrap_or(after_marker.len());
    let raw_tag = after_marker[..tag_end].trim();
    if raw_tag.is_empty() {
        return None;
    }
    let decoded_tag = percent_encoding::percent_decode_str(raw_tag)
        .decode_utf8_lossy()
        .to_string();
    let release_url = format!("https://github.com/{owner}/{repo}/releases/tag/{raw_tag}");
    let release_name = extract_xml_tag_text(entry, "title");
    let published_at = extract_xml_tag_text(entry, "updated");

    Some(GithubReleaseFallback {
        tag_name: decoded_tag,
        release_name,
        release_url,
        published_at,
    })
}

#[tauri::command]
pub async fn fetch_latest_github_release_fallback(
    owner: String,
    repo: String,
) -> Result<GithubReleaseFallback, String> {
    let valid_ident = |s: &str| {
        !s.is_empty()
            && s.len() <= 100
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    if !valid_ident(&owner) || !valid_ident(&repo) {
        return Err("Invalid repository identifier".into());
    }

    tokio::task::spawn_blocking(move || {
        let agent = build_remote_image_agent().map_err(|e| e.to_string())?;
        let ua = "FoliaMD-Updater/1.0";

        // 1) Primary fallback: GitHub web releases Atom feed (not subject to 60 req/hr API rate limit)
        let atom_url = format!("https://github.com/{owner}/{repo}/releases.atom");
        if let Ok(resp) = agent
            .get(&atom_url)
            .set("User-Agent", ua)
            .set("Accept", "application/atom+xml, application/xml, text/xml")
            .call()
        {
            if let Ok(body) = resp.into_string() {
                if let Some(parsed) = parse_releases_atom_latest(&body, &owner, &repo) {
                    return Ok(parsed);
                }
            }
        }

        // 2) Secondary fallback: follow /releases/latest redirect to /releases/tag/<tag>
        let latest_url = format!("https://github.com/{owner}/{repo}/releases/latest");
        let resp = agent
            .get(&latest_url)
            .set("User-Agent", ua)
            .call()
            .map_err(|e| format!("Fallback request failed: {e}"))?;
        let final_url = resp.get_url().to_string();
        let marker = "/releases/tag/";
        if let Some(idx) = final_url.find(marker) {
            let raw_tag = final_url[idx + marker.len()..]
                .split(['?', '#'])
                .next()
                .unwrap_or("")
                .trim();
            if !raw_tag.is_empty() {
                let decoded_tag = percent_encoding::percent_decode_str(raw_tag)
                    .decode_utf8_lossy()
                    .to_string();
                return Ok(GithubReleaseFallback {
                    tag_name: decoded_tag.clone(),
                    release_name: Some(decoded_tag),
                    release_url: final_url,
                    published_at: None,
                });
            }
        }
        Err("No published release found via fallback".into())
    })
    .await
    .map_err(|e| format!("Fallback task failed: {e}"))?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRuntimeInfo {
    pub os: String,
    pub arch: String,
    pub is_portable: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallUpdateResult {
    /// `"restarting"` (Windows portable self-replace), `"installer-launched"` (Windows NSIS), or `"downloaded"` (macOS/Linux)
    pub action: String,
    pub file_path: String,
}

fn is_windows_portable_mode() -> bool {
    #[cfg(target_os = "windows")]
    {
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("portable.txt").exists()))
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

#[tauri::command]
pub fn get_update_runtime_info() -> UpdateRuntimeInfo {
    UpdateRuntimeInfo {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        is_portable: is_windows_portable_mode(),
    }
}

fn default_release_asset_for_platform(ver_no_v: &str, is_portable: bool) -> (String, String) {
    let tag = format!("v{ver_no_v}");
    let file_name = if cfg!(target_os = "windows") {
        if is_portable {
            format!("FoliaMD_{ver_no_v}_x64-portable.zip")
        } else {
            format!("FoliaMD_{ver_no_v}_x64-setup.exe")
        }
    } else if cfg!(target_os = "macos") {
        if std::env::consts::ARCH == "aarch64" {
            format!("FoliaMD_{ver_no_v}_aarch64.dmg")
        } else {
            format!("FoliaMD_{ver_no_v}_x64.dmg")
        }
    } else {
        format!("FoliaMD_{ver_no_v}_amd64.AppImage")
    };
    let url = format!(
        "https://github.com/harry10086/FoliaMD/releases/download/{tag}/{file_name}"
    );
    (url, file_name)
}

fn build_update_download_agent() -> Result<ureq::Agent, String> {
    let tls_connector = native_tls::TlsConnector::new()
        .map_err(|e| format!("初始化 TLS 失败: {e}"))?;
    Ok(ureq::AgentBuilder::new()
        .tls_connector(Arc::new(tls_connector))
        .timeout_connect(std::time::Duration::from_secs(15))
        .timeout_read(std::time::Duration::from_secs(60))
        .redirects(8)
        .build())
}

#[cfg(target_os = "windows")]
fn ps_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    version: String,
    download_url: Option<String>,
    file_name: Option<String>,
) -> Result<InstallUpdateResult, String> {
    let ver_no_v = version.trim().trim_start_matches(['v', 'V']).to_string();
    if ver_no_v.is_empty()
        || !ver_no_v
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return Err("无效的版本号".into());
    }

    let is_portable = is_windows_portable_mode();
    let (default_url, default_name) = default_release_asset_for_platform(&ver_no_v, is_portable);
    let url = download_url
        .map(|s| s.trim().to_string())
        .filter(|s| s.starts_with("https://"))
        .unwrap_or(default_url);
    let asset_name = file_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !s.contains(['/', '\\']))
        .unwrap_or(default_name);

    let app_for_task = app.clone();
    tokio::task::spawn_blocking(move || {
        use std::io::{Read, Write};

        let emit_progress = |stage: &str, downloaded: u64, total: u64| {
            let pct = if total > 0 {
                ((downloaded as f64 / total as f64) * 100.0).clamp(0.0, 100.0)
            } else {
                0.0
            };
            let _ = app_for_task.emit(
                "update:progress",
                UpdateProgressEvent {
                    stage: stage.to_string(),
                    downloaded_bytes: downloaded,
                    total_bytes: total,
                    percent: pct,
                },
            );
        };

        emit_progress("downloading", 0, 0);

        let work_dir = std::env::temp_dir().join(format!("foliamd-update-{ver_no_v}"));
        if work_dir.exists() {
            let _ = std::fs::remove_dir_all(&work_dir);
        }
        std::fs::create_dir_all(&work_dir).map_err(|e| format!("创建临时更新目录失败: {e}"))?;

        let part_path = work_dir.join(format!("{asset_name}.part"));
        let final_path = work_dir.join(&asset_name);

        let agent = build_update_download_agent()?;
        let resp = agent
            .get(&url)
            .set("User-Agent", "FoliaMD-Updater/1.0")
            .call()
            .map_err(|e| format!("下载更新包失败: {e}"))?;

        let total_bytes = resp
            .header("Content-Length")
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(0);

        let mut reader = resp.into_reader();
        let mut out_file =
            std::fs::File::create(&part_path).map_err(|e| format!("创建临时文件失败: {e}"))?;
        let mut buf = [0u8; 64 * 1024];
        let mut downloaded: u64 = 0;
        let mut last_emit = std::time::Instant::now();

        loop {
            let n = reader
                .read(&mut buf)
                .map_err(|e| format!("下载中断: {e}"))?;
            if n == 0 {
                break;
            }
            out_file
                .write_all(&buf[..n])
                .map_err(|e| format!("写入更新包失败: {e}"))?;
            downloaded += n as u64;
            if last_emit.elapsed() >= std::time::Duration::from_millis(120) {
                emit_progress("downloading", downloaded, total_bytes);
                last_emit = std::time::Instant::now();
            }
        }
        out_file.flush().map_err(|e| format!("刷新更新包失败: {e}"))?;
        drop(out_file);

        // Guard against HTML 404/error responses masquerading as a binary
        if downloaded < 512 * 1024 {
            let _ = std::fs::remove_file(&part_path);
            return Err("下载的安装包体积异常偏小，请稍后重试或前往 Releases 手动下载".into());
        }

        std::fs::rename(&part_path, &final_path).map_err(|e| format!("保存更新包失败: {e}"))?;
        emit_progress("downloading", downloaded, downloaded.max(total_bytes));

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;

            let lower_name = asset_name.to_ascii_lowercase();
            if is_portable && lower_name.ends_with(".zip") {
                emit_progress("extracting", downloaded, downloaded);

                let extract_dir = work_dir.join("extracted");
                std::fs::create_dir_all(&extract_dir)
                    .map_err(|e| format!("创建解压目录失败: {e}"))?;

                let expand_cmd = format!(
                    "Expand-Archive -LiteralPath {} -DestinationPath {} -Force",
                    ps_single_quote(&path_to_string(&final_path)),
                    ps_single_quote(&path_to_string(&extract_dir))
                );
                let status = Command::new("powershell")
                    .creation_flags(CREATE_NO_WINDOW)
                    .args(["-NoProfile", "-NonInteractive", "-Command", &expand_cmd])
                    .status()
                    .map_err(|e| format!("解压更新包失败: {e}"))?;
                if !status.success() {
                    return Err("解压便携版更新包失败，请前往 Releases 手动下载".into());
                }

                // Locate FoliaMD.exe inside extracted archive (either root or one nested folder)
                let new_exe = walkdir::WalkDir::new(&extract_dir)
                    .max_depth(3)
                    .into_iter()
                    .flatten()
                    .find(|e| {
                        e.file_type().is_file()
                            && e.file_name()
                                .to_string_lossy()
                                .eq_ignore_ascii_case("FoliaMD.exe")
                    })
                    .map(|e| e.into_path())
                    .ok_or_else(|| "更新包中未找到 FoliaMD.exe".to_string())?;

                let new_exe_meta = std::fs::metadata(&new_exe)
                    .map_err(|e| format!("读取新版本程序失败: {e}"))?;
                if new_exe_meta.len() < 512 * 1024 {
                    return Err("解压出的 FoliaMD.exe 体积异常，已中止替换".into());
                }

                let new_dll = new_exe.parent().map(|d| d.join("WebView2Loader.dll")).filter(|p| p.is_file());
                let cur_exe = std::env::current_exe().map_err(|e| format!("获取当前程序路径失败: {e}"))?;
                let cur_dir = cur_exe
                    .parent()
                    .ok_or_else(|| "获取当前程序目录失败".to_string())?;
                let cur_pid = std::process::id();

                emit_progress("installing", downloaded, downloaded);

                let dll_copy_line = if let Some(dll_src) = new_dll {
                    let dll_dst = cur_dir.join("WebView2Loader.dll");
                    format!(
                        "Copy-Item -LiteralPath {} -Destination {} -Force -ErrorAction SilentlyContinue",
                        ps_single_quote(&path_to_string(&dll_src)),
                        ps_single_quote(&path_to_string(&dll_dst))
                    )
                } else {
                    String::new()
                };

                let ps_script = format!(
                    "$ErrorActionPreference = 'Stop'\r\n\
                     $pidToWait = {cur_pid}\r\n\
                     for ($i = 0; $i -lt 60; $i++) {{\r\n\
                       if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) {{ break }}\r\n\
                       Start-Sleep -Milliseconds 250\r\n\
                     }}\r\n\
                     $copied = $false\r\n\
                     for ($i = 0; $i -lt 20; $i++) {{\r\n\
                       try {{\r\n\
                         Copy-Item -LiteralPath {src_exe} -Destination {dst_exe} -Force\r\n\
                         $copied = $true\r\n\
                         break\r\n\
                       }} catch {{\r\n\
                         Start-Sleep -Milliseconds 300\r\n\
                       }}\r\n\
                     }}\r\n\
                     {dll_copy_line}\r\n\
                     if ($copied) {{\r\n\
                       Start-Process -FilePath {dst_exe} -WorkingDirectory {cur_dir}\r\n\
                     }}\r\n\
                     Start-Sleep -Seconds 2\r\n\
                     Remove-Item -LiteralPath {work_dir} -Recurse -Force -ErrorAction SilentlyContinue\r\n",
                    src_exe = ps_single_quote(&path_to_string(&new_exe)),
                    dst_exe = ps_single_quote(&path_to_string(&cur_exe)),
                    cur_dir = ps_single_quote(&path_to_string(cur_dir)),
                    work_dir = ps_single_quote(&path_to_string(&work_dir)),
                );

                // Write UTF-8 with BOM so Windows PowerShell 5.1 parses Chinese paths cleanly
                let script_path = work_dir.join("apply_update.ps1");
                let mut script_bytes = vec![0xEF, 0xBB, 0xBF];
                script_bytes.extend_from_slice(ps_script.as_bytes());
                std::fs::write(&script_path, script_bytes)
                    .map_err(|e| format!("写入更新脚本失败: {e}"))?;

                Command::new("powershell")
                    .creation_flags(CREATE_NO_WINDOW)
                    .args([
                        "-NoProfile",
                        "-NonInteractive",
                        "-ExecutionPolicy",
                        "Bypass",
                        "-File",
                        &path_to_string(&script_path),
                    ])
                    .spawn()
                    .map_err(|e| format!("启动更新替换进程失败: {e}"))?;

                return Ok(InstallUpdateResult {
                    action: "restarting".into(),
                    file_path: path_to_string(&cur_exe),
                });
            }

            // Windows Installer (.exe / .msi): launch installer directly and let frontend exit cleanly
            emit_progress("installing", downloaded, downloaded);
            Command::new("cmd")
                .creation_flags(CREATE_NO_WINDOW)
                .args(["/C", "start", "", &path_to_string(&final_path)])
                .spawn()
                .map_err(|e| format!("启动安装程序失败: {e}"))?;

            return Ok(InstallUpdateResult {
                action: "installer-launched".into(),
                file_path: path_to_string(&final_path),
            });
        }

        #[cfg(not(target_os = "windows"))]
        {
            emit_progress("installing", downloaded, downloaded);
            let target_path = if let Some(dl_dir) = dirs::download_dir() {
                let dst = dl_dir.join(&asset_name);
                if std::fs::copy(&final_path, &dst).is_ok() {
                    let _ = std::fs::remove_dir_all(&work_dir);
                    dst
                } else {
                    final_path
                }
            } else {
                final_path
            };

            #[cfg(target_os = "macos")]
            {
                let _ = Command::new("open").arg(&target_path).spawn();
            }
            #[cfg(target_os = "linux")]
            {
                if let Some(parent) = target_path.parent() {
                    let _ = Command::new("xdg-open").arg(parent).spawn();
                }
            }

            Ok(InstallUpdateResult {
                action: "downloaded".into(),
                file_path: path_to_string(&target_path),
            })
        }
    })
    .await
    .map_err(|e| format!("更新任务异常: {e}"))?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnusedImageItem {
    pub name: String,
    pub path: String,
    pub relative_path: String,
    pub size_bytes: u64,
}

fn is_image_file_path(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    matches!(fs::classify_extension(ext), fs::FileKind::Image)
}

fn clean_raw_image_ref(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .trim_start_matches('<')
        .trim_end_matches('>')
        .trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("blob:")
        || lower.starts_with("mailto:")
    {
        return None;
    }
    let stripped = trimmed
        .strip_prefix("file:///")
        .or_else(|| trimmed.strip_prefix("file://"))
        .unwrap_or(trimmed);
    let no_frag = stripped
        .split_once('#')
        .map(|(p, _)| p)
        .unwrap_or(stripped);
    let no_query = no_frag
        .split_once('?')
        .map(|(p, _)| p)
        .unwrap_or(no_frag)
        .trim();
    if no_query.is_empty() {
        return None;
    }
    let decoded = percent_encoding::percent_decode_str(no_query)
        .decode_utf8()
        .map(|c| c.into_owned())
        .unwrap_or_else(|_| no_query.to_string());
    let unescaped = decoded.replace("&amp;", "&");
    if unescaped.is_empty() {
        None
    } else {
        Some(unescaped)
    }
}

/// Extract all local image references from Markdown content:
/// 1) `![alt](path)` and `![alt](<path with spaces> "title")`
/// 2) Obsidian wikilinks `![[target]]` / `![[target|alias]]`
/// 3) HTML `<img ... src="...">` / `<img ... src='...'>`
fn extract_local_image_refs(content: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = content.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    while i < len {
        // 1) Obsidian `![[...]]`
        if i + 2 < len && bytes[i] == b'!' && bytes[i + 1] == b'[' && bytes[i + 2] == b'[' {
            if let Some(end_rel) = content[i + 3..].find("]]") {
                let inner = &content[i + 3..i + 3 + end_rel];
                if !inner.contains('\n') {
                    let target = inner.split('|').next().unwrap_or("").trim();
                    if let Some(cleaned) = clean_raw_image_ref(target) {
                        out.push(cleaned);
                    }
                    i += 3 + end_rel + 2;
                    continue;
                }
            }
        }

        // 2) Standard Markdown `![alt](dest)`
        if i + 1 < len && bytes[i] == b'!' && bytes[i + 1] == b'[' {
            if let Some(alt_end_rel) = content[i + 2..].find(']') {
                let after_alt = i + 2 + alt_end_rel + 1;
                if after_alt < len && bytes[after_alt] == b'(' {
                    let rest = &content[after_alt + 1..];
                    let line_end = rest.find('\n').unwrap_or(rest.len());
                    let line_slice = &rest[..line_end];
                    // Handle `(<path with spaces>)` vs `(path "title")`
                    if let Some(stripped_angle) = line_slice.trim_start().strip_prefix('<') {
                        if let Some(angle_end) = stripped_angle.find('>') {
                            let dest = &stripped_angle[..angle_end];
                            if let Some(cleaned) = clean_raw_image_ref(dest) {
                                out.push(cleaned);
                            }
                            if let Some(paren_end) = line_slice.find(')') {
                                i = after_alt + 1 + paren_end + 1;
                                continue;
                            }
                        }
                    } else if let Some(paren_end) = line_slice.find(')') {
                        let raw_dest = line_slice[..paren_end].trim();
                        // Strip optional title `"..."` or `'...'`
                        let dest_only = if let Some(q_idx) = raw_dest.find(" \"") {
                            raw_dest[..q_idx].trim()
                        } else if let Some(q_idx) = raw_dest.find(" '") {
                            raw_dest[..q_idx].trim()
                        } else {
                            raw_dest
                        };
                        if let Some(cleaned) = clean_raw_image_ref(dest_only) {
                            out.push(cleaned);
                        }
                        i = after_alt + 1 + paren_end + 1;
                        continue;
                    }
                }
            }
        }

        // 3) HTML `<img ... src="...">`
        if i + 4 < len
            && bytes[i] == b'<'
            && bytes[i + 1].eq_ignore_ascii_case(&b'i')
            && bytes[i + 2].eq_ignore_ascii_case(&b'm')
            && bytes[i + 3].eq_ignore_ascii_case(&b'g')
            && (bytes[i + 4].is_ascii_whitespace() || bytes[i + 4] == b'/')
        {
            if let Some(tag_end_rel) = content[i..].find('>') {
                let tag = &content[i..i + tag_end_rel + 1];
                let lower_tag = tag.to_ascii_lowercase();
                if let Some(src_pos) = lower_tag.find("src=") {
                    let after_eq = tag[src_pos + 4..].trim_start();
                    let quote = after_eq.as_bytes().first().copied();
                    if quote == Some(b'"') || quote == Some(b'\'') {
                        let q_char = quote.unwrap() as char;
                        if let Some(val_end) = after_eq[1..].find(q_char) {
                            let raw_src = &after_eq[1..1 + val_end];
                            if let Some(cleaned) = clean_raw_image_ref(raw_src) {
                                out.push(cleaned);
                            }
                        }
                    }
                }
                i += tag_end_rel + 1;
                continue;
            }
        }

        i += 1;
    }

    out
}

fn resolve_note_image_to_disk(
    note_path: &Path,
    raw_ref: &str,
    roots: &[PathBuf],
) -> Option<PathBuf> {
    let normalized = raw_ref.replace('/', std::path::MAIN_SEPARATOR_STR);
    let candidate = Path::new(&normalized);
    let doc_dir = note_path.parent()?;
    let joined = if candidate.is_absolute() && !normalized.starts_with(std::path::MAIN_SEPARATOR) {
        candidate.to_path_buf()
    } else if let Some(stripped) = raw_ref.strip_prefix('/') {
        doc_dir.join(stripped.replace('/', std::path::MAIN_SEPARATOR_STR))
    } else {
        doc_dir.join(&normalized)
    };
    let note_str = path_to_string(note_path);
    let resolved = crate::protocol::resolve_asset_path(&joined, Some(&note_str), roots)?;
    if is_image_file_path(&resolved) {
        Some(resolved)
    } else {
        None
    }
}

fn normalize_path_key(path: &Path) -> String {
    let s = path_to_string(path);
    #[cfg(target_os = "windows")]
    {
        s.to_ascii_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        s
    }
}

fn has_image_syntax(content: &str) -> bool {
    if content.contains("![") {
        return true;
    }
    if !content.contains('<') {
        return false;
    }
    let bytes = content.as_bytes();
    let mut pos = 0;
    while let Some(rel) = content[pos..].find('<') {
        let idx = pos + rel;
        if idx + 4 < bytes.len()
            && bytes[idx + 1].eq_ignore_ascii_case(&b'i')
            && bytes[idx + 2].eq_ignore_ascii_case(&b'm')
            && bytes[idx + 3].eq_ignore_ascii_case(&b'g')
            && (bytes[idx + 4].is_ascii_whitespace() || bytes[idx + 4] == b'/')
        {
            return true;
        }
        pos = idx + 1;
    }
    false
}

fn ref_filename_lower(raw_ref: &str) -> Option<String> {
    let name = raw_ref
        .rsplit(['/', '\\'])
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    Some(name.to_lowercase())
}

fn should_descend_workspace_entry(entry: &walkdir::DirEntry) -> bool {
    if entry.depth() == 0 {
        return true;
    }
    let name = entry.file_name().to_string_lossy();
    // Skip hidden/system folders like .git, .obsidian, .trash, node_modules
    !name.starts_with('.')
        && !matches!(
            name.as_ref(),
            "node_modules" | "target" | ".git" | ".svn" | "__pycache__"
        )
}

fn collect_workspace_notes(workspace_root: &Path) -> Vec<PathBuf> {
    let mut notes = Vec::new();
    for entry in walkdir::WalkDir::new(workspace_root)
        .follow_links(false)
        .into_iter()
        .filter_entry(should_descend_workspace_entry)
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.into_path();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("");
        if ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown") {
            notes.push(path);
        }
    }
    notes
}

fn collect_workspace_notes_and_images(workspace_root: &Path) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let mut notes = Vec::new();
    let mut images = Vec::new();
    for entry in walkdir::WalkDir::new(workspace_root)
        .follow_links(false)
        .into_iter()
        .filter_entry(should_descend_workspace_entry)
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.into_path();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("");
        if ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown") {
            notes.push(path);
        } else if matches!(fs::classify_extension(ext), fs::FileKind::Image) {
            images.push(path);
        }
    }
    (notes, images)
}

fn resolve_direct_candidate(note_path: &Path, raw_ref: &str) -> Option<PathBuf> {
    let normalized = raw_ref.replace('/', std::path::MAIN_SEPARATOR_STR);
    let candidate = Path::new(&normalized);
    let doc_dir = note_path.parent()?;
    let joined = if candidate.is_absolute() && !normalized.starts_with(std::path::MAIN_SEPARATOR) {
        candidate.to_path_buf()
    } else if let Some(stripped) = raw_ref.strip_prefix('/') {
        doc_dir.join(stripped.replace('/', std::path::MAIN_SEPARATOR_STR))
    } else {
        doc_dir.join(&normalized)
    };
    Some(fs::normalize_lexical(&joined))
}

fn scan_exclusive_images_for_note(
    note_path: &Path,
    workspace_root: &Path,
    roots: &[PathBuf],
) -> Result<Vec<UnusedImageItem>, FoliaError> {
    let canon_note = canonicalize_clean(note_path)?;
    let canon_root = canonicalize_clean(workspace_root)?;
    let content = std::fs::read_to_string(&canon_note)?;
    if !has_image_syntax(&content) {
        return Ok(Vec::new());
    }
    let refs = extract_local_image_refs(&content);
    if refs.is_empty() {
        return Ok(Vec::new());
    }

    // Deduplicate raw refs before touching the filesystem
    let mut seen_refs: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut target_images: std::collections::HashMap<String, PathBuf> =
        std::collections::HashMap::new();
    let mut target_filenames: std::collections::HashSet<String> = std::collections::HashSet::new();
    for r in refs {
        if !seen_refs.insert(r.clone()) {
            continue;
        }
        if let Some(img_path) = resolve_note_image_to_disk(&canon_note, &r, roots) {
            if img_path.is_file() {
                if let Some(fname) = img_path.file_name().map(|n| n.to_string_lossy().to_lowercase()) {
                    target_filenames.insert(fname);
                }
                target_images.insert(normalize_path_key(&img_path), img_path);
            }
        }
    }
    if target_images.is_empty() {
        return Ok(Vec::new());
    }

    let note_key = normalize_path_key(&canon_note);
    // Only walk Markdown notes (no fs::metadata calls on images in the vault)
    let all_notes = collect_workspace_notes(&canon_root);
    let target_count = target_images.len();

    let worker_count = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(8)
        .min(all_notes.len().max(1));
    let chunk_size = (all_notes.len() + worker_count - 1) / worker_count;

    let shared_keys: std::collections::HashSet<String> = if all_notes.is_empty() {
        std::collections::HashSet::new()
    } else {
        let all_shared = std::sync::atomic::AtomicBool::new(false);
        let shared_lock = parking_lot::Mutex::new(std::collections::HashSet::<String>::new());

        std::thread::scope(|s| {
            for chunk in all_notes.chunks(chunk_size) {
                let target_images_ref = &target_images;
                let target_filenames_ref = &target_filenames;
                let note_key_ref = &note_key;
                let all_shared_ref = &all_shared;
                let shared_lock_ref = &shared_lock;

                s.spawn(move || {
                    let mut local_shared: std::collections::HashSet<String> =
                        std::collections::HashSet::new();
                    for other_note in chunk {
                        if all_shared_ref.load(std::sync::atomic::Ordering::Relaxed) {
                            break;
                        }
                        if normalize_path_key(other_note) == *note_key_ref {
                            continue;
                        }
                        let Ok(other_text) = std::fs::read_to_string(other_note) else {
                            continue;
                        };
                        if !has_image_syntax(&other_text) {
                            continue;
                        }
                        for r in extract_local_image_refs(&other_text) {
                            // Fast filename pre-filter: skip 99.9% of unrelated refs with 0 syscalls
                            let Some(fname) = ref_filename_lower(&r) else {
                                continue;
                            };
                            if !target_filenames_ref.contains(&fname) {
                                continue;
                            }
                            // Direct lexical hit check before full disk resolution
                            if let Some(direct) = resolve_direct_candidate(other_note, &r) {
                                let dk = normalize_path_key(&direct);
                                if target_images_ref.contains_key(&dk) {
                                    local_shared.insert(dk);
                                    continue;
                                }
                            }
                            if let Some(resolved) = resolve_note_image_to_disk(other_note, &r, roots) {
                                let k = normalize_path_key(&resolved);
                                if target_images_ref.contains_key(&k) {
                                    local_shared.insert(k);
                                }
                            }
                        }
                        if !local_shared.is_empty() {
                            let mut guard = shared_lock_ref.lock();
                            guard.extend(local_shared.drain());
                            if guard.len() >= target_count {
                                all_shared_ref.store(true, std::sync::atomic::Ordering::Relaxed);
                                break;
                            }
                        }
                    }
                    if !local_shared.is_empty() {
                        let mut guard = shared_lock_ref.lock();
                        guard.extend(local_shared);
                    }
                });
            }
        });

        shared_lock.into_inner()
    };

    let mut exclusive: Vec<UnusedImageItem> = target_images
        .into_iter()
        .filter(|(k, _)| !shared_keys.contains(k))
        .map(|(_, p)| {
            let size_bytes = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            let name = p
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            let relative_path = compute_relative_posix(&canon_root, &p);
            UnusedImageItem {
                name,
                path: path_to_string(&p),
                relative_path,
                size_bytes,
            }
        })
        .collect();
    exclusive.sort_by(|a, b| a.relative_path.to_lowercase().cmp(&b.relative_path.to_lowercase()));
    Ok(exclusive)
}

fn scan_unused_images_in_workspace(
    workspace_root: &Path,
    roots: &[PathBuf],
) -> Result<Vec<UnusedImageItem>, FoliaError> {
    let canon_root = canonicalize_clean(workspace_root)?;
    let (all_notes, all_images) = collect_workspace_notes_and_images(&canon_root);
    if all_images.is_empty() {
        return Ok(Vec::new());
    }

    // Build in-memory indexes of all workspace images once (avoiding per-ref disk probes)
    let mut all_image_keys: std::collections::HashSet<String> =
        std::collections::HashSet::with_capacity(all_images.len());
    let mut images_by_filename: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::with_capacity(all_images.len());
    let mut indexed_images: Vec<(String, PathBuf)> = Vec::with_capacity(all_images.len());

    for img_path in all_images {
        let key = normalize_path_key(&img_path);
        if let Some(fname) = img_path.file_name().map(|n| n.to_string_lossy().to_lowercase()) {
            images_by_filename
                .entry(fname)
                .or_default()
                .push(key.clone());
        }
        all_image_keys.insert(key.clone());
        indexed_images.push((key, img_path));
    }

    let worker_count = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(8)
        .min(all_notes.len().max(1));
    let chunk_size = (all_notes.len() + worker_count - 1) / worker_count;

    let referenced_keys: std::collections::HashSet<String> = if all_notes.is_empty() {
        std::collections::HashSet::new()
    } else {
        let ref_lock = parking_lot::Mutex::new(std::collections::HashSet::<String>::new());

        std::thread::scope(|s| {
            for chunk in all_notes.chunks(chunk_size) {
                let all_image_keys_ref = &all_image_keys;
                let images_by_filename_ref = &images_by_filename;
                let ref_lock_ref = &ref_lock;

                s.spawn(move || {
                    let mut local_refs: std::collections::HashSet<String> =
                        std::collections::HashSet::new();
                    for note in chunk {
                        let Ok(text) = std::fs::read_to_string(note) else {
                            continue;
                        };
                        if !has_image_syntax(&text) {
                            continue;
                        }
                        for r in extract_local_image_refs(&text) {
                            // Fast path 1: direct relative/absolute path matches a known workspace image
                            if let Some(direct) = resolve_direct_candidate(note, &r) {
                                let dk = normalize_path_key(&direct);
                                if all_image_keys_ref.contains(&dk) {
                                    local_refs.insert(dk);
                                    continue;
                                }
                            }
                            // Fast path 2: check filename index before hitting the filesystem
                            let Some(fname) = ref_filename_lower(&r) else {
                                continue;
                            };
                            let Some(candidates) = images_by_filename_ref.get(&fname) else {
                                continue;
                            };
                            if candidates.len() == 1 && !r.contains('/') && !r.contains('\\') {
                                local_refs.insert(candidates[0].clone());
                                continue;
                            }
                            if let Some(resolved) = resolve_note_image_to_disk(note, &r, roots) {
                                local_refs.insert(normalize_path_key(&resolved));
                            }
                        }
                    }
                    if !local_refs.is_empty() {
                        ref_lock_ref.lock().extend(local_refs);
                    }
                });
            }
        });

        ref_lock.into_inner()
    };

    let mut unused: Vec<UnusedImageItem> = indexed_images
        .into_iter()
        .filter_map(|(k, img_path)| {
            if referenced_keys.contains(&k) {
                return None;
            }
            let size_bytes = std::fs::metadata(&img_path).map(|m| m.len()).unwrap_or(0);
            let name = img_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            let relative_path = compute_relative_posix(&canon_root, &img_path);
            Some(UnusedImageItem {
                name,
                path: path_to_string(&img_path),
                relative_path,
                size_bytes,
            })
        })
        .collect();
    unused.sort_by(|a, b| a.relative_path.to_lowercase().cmp(&b.relative_path.to_lowercase()));
    Ok(unused)
}

#[tauri::command]
pub async fn find_note_exclusive_images(
    state: State<'_, AppRuntimeState>,
    note_path: String,
    workspace_root: String,
) -> Result<Vec<UnusedImageItem>, FoliaError> {
    let mut roots = state.workspace_roots.read().clone();
    let ws_root_pb = PathBuf::from(&workspace_root);
    if !roots.contains(&ws_root_pb) {
        roots.push(ws_root_pb.clone());
    }
    run_blocking_io(move || scan_exclusive_images_for_note(Path::new(&note_path), &ws_root_pb, &roots))
        .await
}

#[tauri::command]
pub async fn find_workspace_unused_images(
    state: State<'_, AppRuntimeState>,
    workspace_root: String,
) -> Result<Vec<UnusedImageItem>, FoliaError> {
    let mut roots = state.workspace_roots.read().clone();
    let ws_root_pb = PathBuf::from(&workspace_root);
    if !roots.contains(&ws_root_pb) {
        roots.push(ws_root_pb.clone());
    }
    run_blocking_io(move || scan_unused_images_in_workspace(&ws_root_pb, &roots)).await
}

#[tauri::command]
pub async fn delete_paths_to_trash(paths: Vec<String>) -> Result<usize, FoliaError> {
    run_blocking_io(move || {
        let existing: Vec<PathBuf> = paths
            .into_iter()
            .map(PathBuf::from)
            .filter(|pb| pb.exists())
            .collect();
        let count = existing.len();
        if count > 0 {
            fs::delete_all_to_trash(&existing)?;
        }
        Ok(count)
    })
    .await
}

#[tauri::command(async)]
pub async fn git_get_status(
    workspace_root: String,
) -> Result<crate::git::GitStatusResult, FoliaError> {
    run_blocking_io(move || crate::git::get_status(Path::new(&workspace_root))).await
}

#[tauri::command(async)]
pub async fn git_diff_file(
    workspace_root: String,
    rel_path: String,
) -> Result<crate::git::GitFileDiff, FoliaError> {
    run_blocking_io(move || crate::git::diff_file(Path::new(&workspace_root), &rel_path)).await
}

#[tauri::command(async)]
pub async fn git_commit_all(
    workspace_root: String,
    message: String,
) -> Result<String, FoliaError> {
    run_blocking_io(move || crate::git::commit_all(Path::new(&workspace_root), &message)).await
}

#[tauri::command(async)]
pub async fn git_pull(workspace_root: String) -> Result<String, FoliaError> {
    run_blocking_io(move || crate::git::pull(Path::new(&workspace_root))).await
}

#[tauri::command(async)]
pub async fn git_push(workspace_root: String) -> Result<String, FoliaError> {
    run_blocking_io(move || crate::git::push(Path::new(&workspace_root))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_remote_image_agent_and_magic_detection() {
        assert!(build_remote_image_agent().is_ok());
        assert_eq!(detect_image_ext_from_bytes(b"\x89PNG\r\n\x1a\n1234"), Some("png"));
        assert_eq!(detect_image_ext_from_bytes(b"RIFF\x00\x00\x00\x00WEBP"), Some("webp"));
        assert_eq!(detect_image_ext_from_bytes(b"<?xml version=\"1.0\"?><svg xmlns=\"...\"></svg>"), Some("svg"));
        assert_eq!(detect_image_ext_from_bytes(b"<html><body>403</body></html>"), None);
    }

    #[test]
    fn test_note_exclusive_and_workspace_unused_images() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        let assets = root.join("assets");
        std::fs::create_dir_all(&assets).unwrap();

        let img_exclusive = assets.join("only_a.png");
        let img_shared = assets.join("shared.jpg");
        let img_unused = assets.join("orphan.webp");
        let img_html = assets.join("in_html.png");
        std::fs::write(&img_exclusive, b"png").unwrap();
        std::fs::write(&img_shared, b"jpg").unwrap();
        std::fs::write(&img_unused, b"webp").unwrap();
        std::fs::write(&img_html, b"png").unwrap();

        let note_a = root.join("a.md");
        let note_b = root.join("b.md");
        std::fs::write(
            &note_a,
            "![e](assets/only_a.png)\n![[shared.jpg|s]]\n<img src=\"assets/in_html.png\" />\n![remote](https://example.com/a.png)\n",
        )
        .unwrap();
        std::fs::write(&note_b, "![s](assets/shared.jpg)\n").unwrap();

        let roots = vec![root.to_path_buf()];
        let exclusive = scan_exclusive_images_for_note(&note_a, root, &roots).unwrap();
        let ex_names: Vec<&str> = exclusive.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(ex_names, vec!["in_html.png", "only_a.png"]);

        let unused = scan_unused_images_in_workspace(root, &roots).unwrap();
        let unused_names: Vec<&str> = unused.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(unused_names, vec!["orphan.webp"]);
    }

    #[test]
    #[ignore]
    fn test_live_https_image_downloads() {
        let agent = build_remote_image_agent().expect("agent");
        for url in [
            "https://myoctocat.com/assets/images/base-octocat.svg",
            "https://github.mianao.info/https://raw.githubusercontent.com/harry10086/picx-images-hosting/master/palm/palm-pre.webp",
        ] {
            let resp = agent
                .get(url)
                .set("User-Agent", "Mozilla/5.0")
                .call()
                .unwrap_or_else(|e| panic!("failed {url}: {e}"));
            let ct = resp.header("Content-Type").unwrap_or("").to_string();
            let mut bytes = Vec::new();
            std::io::Read::read_to_end(&mut resp.into_reader(), &mut bytes).unwrap();
            let ext = detect_image_ext_from_bytes(&bytes)
                .or_else(|| detect_image_ext_from_content_type(&ct));
            println!("OK {url} -> {} bytes, ct={ct}, ext={ext:?}", bytes.len());
            assert!(!bytes.is_empty());
            assert!(ext.is_some());
        }
    }
}
