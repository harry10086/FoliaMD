//! Lightweight Git integration powered by the system `git` CLI.
//!
//! Zero external crates, zero idle memory overhead, and automatically reuses the
//! user's own SSH keys, credential manager, GPG signing, `.gitconfig`, and proxy.

use crate::error::FoliaError;
use crate::fs::{canonicalize_clean, path_to_string, read_document};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileStatus {
    /// Path relative to the Git repository root, always using `/` separators.
    pub rel_path: String,
    /// Absolute path on disk (using FoliaMD's clean path format).
    pub abs_path: String,
    /// Compact badge code: "M" | "A" | "D" | "R" | "?" | "C".
    pub status_code: String,
    /// Raw 2-char porcelain XY code.
    pub xy: String,
    pub staged: bool,
    pub conflict: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusResult {
    pub git_available: bool,
    pub is_repo: bool,
    pub repo_root: Option<String>,
    pub branch: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<GitFileStatus>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileDiff {
    pub rel_path: String,
    pub abs_path: String,
    pub left_label: String,
    pub right_label: String,
    pub content_left: String,
    pub content_right: String,
}

fn new_git_command(cwd: Option<&Path>) -> Command {
    let mut cmd = Command::new("git");
    if let Some(dir) = cwd {
        cmd.arg("-C").arg(dir);
    }
    // Keep non-ASCII / Chinese file paths unescaped in `status` & `diff`
    cmd.arg("-c").arg("core.quotepath=false");
    // Never hang waiting for stdin credentials in background GUI commands
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.env("LC_ALL", "C.UTF-8");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn output_to_text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).trim().to_string()
}

fn run_git(cwd: Option<&Path>, args: &[&str]) -> Result<Output, FoliaError> {
    let mut cmd = new_git_command(cwd);
    cmd.args(args);
    cmd.output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            FoliaError::Git("系统未检测到 git 命令，请先安装 Git".into())
        } else {
            FoliaError::Io(e)
        }
    })
}

fn format_git_error(action: &str, out: &Output) -> FoliaError {
    let stderr = output_to_text(&out.stderr);
    let stdout = output_to_text(&out.stdout);
    let detail = if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        format!("exit code {:?}", out.status.code())
    };
    FoliaError::Git(format!("{action}失败: {detail}"))
}

fn is_git_available() -> bool {
    new_git_command(None)
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn resolve_repo_root(workspace_root: &Path) -> Result<Option<PathBuf>, FoliaError> {
    if !workspace_root.exists() {
        return Ok(None);
    }
    let out = run_git(Some(workspace_root), &["rev-parse", "--show-toplevel"])?;
    if !out.status.success() {
        return Ok(None);
    }
    let raw = output_to_text(&out.stdout);
    if raw.is_empty() {
        return Ok(None);
    }
    let p = PathBuf::from(&raw);
    Ok(Some(canonicalize_clean(&p).unwrap_or(p)))
}

fn parse_branch_header(header: &str) -> (Option<String>, u32, u32) {
    let rest = header.strip_prefix("## ").unwrap_or(header).trim();
    if rest.starts_with("No commits yet on ") {
        let b = rest.trim_start_matches("No commits yet on ").trim();
        return (if b.is_empty() { None } else { Some(b.to_string()) }, 0, 0);
    }
    if rest.starts_with("Initial commit on ") {
        let b = rest.trim_start_matches("Initial commit on ").trim();
        return (if b.is_empty() { None } else { Some(b.to_string()) }, 0, 0);
    }
    if rest.starts_with("HEAD (no branch)") {
        return (Some("HEAD".to_string()), 0, 0);
    }

    let mut ahead = 0u32;
    let mut behind = 0u32;
    let branch_part = if let Some(bracket_start) = rest.find(" [") {
        let meta = rest[bracket_start + 2..].trim_end_matches(']');
        for item in meta.split(',') {
            let trimmed = item.trim();
            if let Some(n) = trimmed.strip_prefix("ahead ") {
                ahead = n.trim().parse().unwrap_or(0);
            } else if let Some(n) = trimmed.strip_prefix("behind ") {
                behind = n.trim().parse().unwrap_or(0);
            }
        }
        rest[..bracket_start].trim()
    } else {
        rest
    };

    let branch = branch_part
        .split("...")
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    (branch, ahead, behind)
}

fn classify_xy(x: char, y: char) -> (&'static str, bool, bool) {
    let conflict = matches!(
        (x, y),
        ('U', _) | (_, 'U') | ('A', 'A') | ('D', 'D')
    );
    if conflict {
        return ("C", false, true);
    }
    if x == '?' && y == '?' {
        return ("?", false, false);
    }
    let staged = x != ' ' && x != '?';
    let primary = if y != ' ' { y } else { x };
    let code = match primary {
        'A' => "A",
        'D' => "D",
        'R' | 'C' => "R",
        'M' | 'T' => "M",
        _ => "M",
    };
    (code, staged, false)
}

pub fn parse_porcelain_status(stdout: &str, repo_root: &Path) -> (Option<String>, u32, u32, Vec<GitFileStatus>) {
    let mut branch = None;
    let mut ahead = 0u32;
    let mut behind = 0u32;
    let mut files = Vec::new();

    for line in stdout.lines() {
        if line.starts_with("## ") {
            let (b, a, bh) = parse_branch_header(line);
            branch = b;
            ahead = a;
            behind = bh;
            continue;
        }
        if line.len() < 4 {
            continue;
        }
        let mut chars = line.chars();
        let x = chars.next().unwrap_or(' ');
        let y = chars.next().unwrap_or(' ');
        let xy = format!("{x}{y}");
        let raw_path = &line[3..];
        let rel_path = if matches!(x, 'R' | 'C') {
            raw_path
                .split(" -> ")
                .last()
                .unwrap_or(raw_path)
                .trim()
                .replace('\\', "/")
        } else {
            raw_path.trim().replace('\\', "/")
        };
        if rel_path.is_empty() {
            continue;
        }
        let (status_code, staged, conflict) = classify_xy(x, y);
        let joined = repo_root.join(rel_path.replace('/', std::path::MAIN_SEPARATOR_STR));
        let abs_path = canonicalize_clean(&joined)
            .map(|p| path_to_string(&p))
            .unwrap_or_else(|_| path_to_string(&joined));

        files.push(GitFileStatus {
            rel_path,
            abs_path,
            status_code: status_code.to_string(),
            xy,
            staged,
            conflict,
        });
    }

    (branch, ahead, behind, files)
}

pub fn get_status(workspace_root: &Path) -> Result<GitStatusResult, FoliaError> {
    if !is_git_available() {
        return Ok(GitStatusResult {
            git_available: false,
            is_repo: false,
            repo_root: None,
            branch: None,
            ahead: 0,
            behind: 0,
            files: Vec::new(),
        });
    }

    let Some(repo_root) = resolve_repo_root(workspace_root)? else {
        return Ok(GitStatusResult {
            git_available: true,
            is_repo: false,
            repo_root: None,
            branch: None,
            ahead: 0,
            behind: 0,
            files: Vec::new(),
        });
    };

    let out = run_git(
        Some(&repo_root),
        &["status", "--porcelain=v1", "-b", "-uall"],
    )?;
    if !out.status.success() {
        return Err(format_git_error("获取 Git 状态", &out));
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let (branch, ahead, behind, files) = parse_porcelain_status(&stdout, &repo_root);

    Ok(GitStatusResult {
        git_available: true,
        is_repo: true,
        repo_root: Some(path_to_string(&repo_root)),
        branch,
        ahead,
        behind,
        files,
    })
}

pub fn diff_file(workspace_root: &Path, rel_path: &str) -> Result<GitFileDiff, FoliaError> {
    let repo_root = resolve_repo_root(workspace_root)?
        .ok_or_else(|| FoliaError::Git("当前笔记库不是 Git 仓库".into()))?;
    let clean_rel = rel_path.trim().replace('\\', "/");
    if clean_rel.is_empty() || clean_rel.contains("..") {
        return Err(FoliaError::Git("无效的文件相对路径".into()));
    }

    let spec = format!("HEAD:{clean_rel}");
    let show_out = run_git(Some(&repo_root), &["show", &spec])?;
    let content_left = if show_out.status.success() {
        crate::fs::encoding::decode_bytes_owned(show_out.stdout).content
    } else {
        String::new()
    };

    let abs_path_buf = repo_root.join(clean_rel.replace('/', std::path::MAIN_SEPARATOR_STR));
    let content_right = if abs_path_buf.is_file() {
        read_document(&abs_path_buf)?.content
    } else {
        String::new()
    };
    let abs_path = canonicalize_clean(&abs_path_buf)
        .map(|p| path_to_string(&p))
        .unwrap_or_else(|_| path_to_string(&abs_path_buf));

    Ok(GitFileDiff {
        rel_path: clean_rel.clone(),
        abs_path,
        left_label: format!("HEAD ({clean_rel})"),
        right_label: clean_rel,
        content_left,
        content_right,
    })
}

pub fn commit_all(workspace_root: &Path, message: &str) -> Result<String, FoliaError> {
    let msg = message.trim();
    if msg.is_empty() {
        return Err(FoliaError::Git("请输入提交说明（Commit Message）".into()));
    }
    let repo_root = resolve_repo_root(workspace_root)?
        .ok_or_else(|| FoliaError::Git("当前笔记库不是 Git 仓库".into()))?;

    let add_out = run_git(Some(&repo_root), &["add", "-A"])?;
    if !add_out.status.success() {
        return Err(format_git_error("暂存变更", &add_out));
    }

    let commit_out = run_git(Some(&repo_root), &["commit", "-m", msg])?;
    if !commit_out.status.success() {
        return Err(format_git_error("提交", &commit_out));
    }
    let text = output_to_text(&commit_out.stdout);
    Ok(if text.is_empty() {
        "已提交变更".to_string()
    } else {
        text
    })
}

pub fn pull(workspace_root: &Path) -> Result<String, FoliaError> {
    let repo_root = resolve_repo_root(workspace_root)?
        .ok_or_else(|| FoliaError::Git("当前笔记库不是 Git 仓库".into()))?;
    let out = run_git(Some(&repo_root), &["pull", "--no-edit"])?;
    if !out.status.success() {
        return Err(format_git_error("拉取 (Pull)", &out));
    }
    let text = output_to_text(&out.stdout);
    Ok(if text.is_empty() {
        "拉取完成".to_string()
    } else {
        text
    })
}

pub fn push(workspace_root: &Path) -> Result<String, FoliaError> {
    let repo_root = resolve_repo_root(workspace_root)?
        .ok_or_else(|| FoliaError::Git("当前笔记库不是 Git 仓库".into()))?;
    let out = run_git(Some(&repo_root), &["push"])?;
    if !out.status.success() {
        return Err(format_git_error("推送 (Push)", &out));
    }
    let stdout = output_to_text(&out.stdout);
    let stderr = output_to_text(&out.stderr);
    let msg = if !stdout.is_empty() { stdout } else { stderr };
    Ok(if msg.is_empty() {
        "推送完成".to_string()
    } else {
        msg
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_branch_ahead_behind_and_files() {
        let sample = "\
## main...origin/main [ahead 2, behind 1]
 M notes/hello.md
?? notes/中文笔记.md
A  assets/a.png
D  old.md
R  a.md -> b.md
UU conflict.md
";
        let root = Path::new(if cfg!(windows) { r"D:\Vault" } else { "/tmp/vault" });
        let (branch, ahead, behind, files) = parse_porcelain_status(sample, root);
        assert_eq!(branch.as_deref(), Some("main"));
        assert_eq!(ahead, 2);
        assert_eq!(behind, 1);
        assert_eq!(files.len(), 6);
        assert_eq!(files[0].status_code, "M");
        assert_eq!(files[1].rel_path, "notes/中文笔记.md");
        assert_eq!(files[1].status_code, "?");
        assert_eq!(files[2].status_code, "A");
        assert!(files[2].staged);
        assert_eq!(files[3].status_code, "D");
        assert_eq!(files[4].rel_path, "b.md");
        assert_eq!(files[4].status_code, "R");
        assert!(files[5].conflict);
        assert_eq!(files[5].status_code, "C");
    }

    #[test]
    fn parses_initial_branch_header() {
        let (branch, ahead, behind) = parse_branch_header("## No commits yet on master");
        assert_eq!(branch.as_deref(), Some("master"));
        assert_eq!(ahead, 0);
        assert_eq!(behind, 0);
    }
}
