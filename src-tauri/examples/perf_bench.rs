//! Standalone Rust backend performance benchmark for FoliaMD.
//!
//! Run in release mode (zero extra dependencies, real production code paths):
//!   cargo run --release --offline --example perf_bench -- --fixtures <path>
//!
//! Outputs a readable summary table plus JSON & Markdown reports in `perf-results/`.

use folia_lib::fs::encoding::LineEnding;
use folia_lib::fs::{encode_and_write, read_document, read_document_ipc_frame, scan_workspace_tree};
use folia_lib::search::{SearchManager, SearchRequest, SearchScopeRoot};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Instant;

fn parse_arg(args: &[String], flag: &str) -> Option<String> {
    args.iter()
        .position(|a| a == flag)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

fn count_tree_nodes(node: &folia_lib::fs::FileNode) -> (usize, usize) {
    let mut files = 0;
    let mut folders = 0;
    if node.kind == folia_lib::fs::FileKind::Folder {
        folders += 1;
        if let Some(ref kids) = node.children {
            for k in kids {
                let (f, d) = count_tree_nodes(k);
                files += f;
                folders += d;
            }
        }
    } else {
        files += 1;
    }
    (files, folders)
}

fn median(samples: &mut [f64]) -> f64 {
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = samples.len();
    if n == 0 {
        0.0
    } else if n % 2 == 1 {
        samples[n / 2]
    } else {
        (samples[n / 2 - 1] + samples[n / 2]) / 2.0
    }
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn bench_doc_io(label: &str, path: &Path, save_dir: &Path) -> Value {
    let size_kb = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0) as f64 / 1024.0;

    // First read (cold from this process perspective)
    let t0 = Instant::now();
    let doc = read_document(path).expect("read_document failed");
    let first_read_ms = t0.elapsed().as_secs_f64() * 1000.0;

    // Second+ reads (warm)
    let mut read_samples = Vec::with_capacity(5);
    let mut ipc_samples = Vec::with_capacity(5);
    for _ in 0..5 {
        let t = Instant::now();
        let _ = read_document(path).expect("read_document warm failed");
        read_samples.push(t.elapsed().as_secs_f64() * 1000.0);

        let ti = Instant::now();
        let _ = read_document_ipc_frame(path).expect("read_document_ipc_frame failed");
        ipc_samples.push(ti.elapsed().as_secs_f64() * 1000.0);
    }

    // Save duration (encode + hash + atomic write + rename)
    let save_target = save_dir.join(format!("save_{label}.md"));
    let mut save_samples = Vec::with_capacity(5);
    for _ in 0..5 {
        let ts = Instant::now();
        let _ = encode_and_write(
            &save_target,
            &doc.content,
            &doc.encoding,
            doc.has_bom,
            LineEnding::Lf,
        )
        .expect("encode_and_write failed");
        save_samples.push(ts.elapsed().as_secs_f64() * 1000.0);
    }

    let warm_read_ms = median(&mut read_samples);
    let ipc_frame_ms = median(&mut ipc_samples);
    let save_ms = median(&mut save_samples);

    println!(
        "  doc {:<6} ({:>7.1} KB) | first_read={:>6.2}ms | warm_read={:>6.2}ms | ipc_frame={:>6.2}ms | save={:>6.2}ms",
        label, size_kb, first_read_ms, warm_read_ms, ipc_frame_ms, save_ms
    );

    json!({
        "label": label,
        "sizeKB": round2(size_kb),
        "firstReadMs": round2(first_read_ms),
        "warmReadMedianMs": round2(warm_read_ms),
        "ipcFrameMedianMs": round2(ipc_frame_ms),
        "saveMedianMs": round2(save_ms)
    })
}

fn bench_tree(label: &str, dir: &Path) -> Option<Value> {
    if !dir.exists() {
        return None;
    }
    let t0 = Instant::now();
    let tree = scan_workspace_tree(dir, "bench", false).expect("scan_workspace_tree failed");
    let first_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let (files, folders) = count_tree_nodes(&tree);

    let mut samples = Vec::with_capacity(3);
    for _ in 0..3 {
        let t = Instant::now();
        let _ = scan_workspace_tree(dir, "bench", false).expect("scan_workspace_tree warm failed");
        samples.push(t.elapsed().as_secs_f64() * 1000.0);
    }
    let warm_ms = median(&mut samples);

    println!(
        "  tree {:<6} ({:>6} files, {:>4} dirs) | first={:>7.2}ms | warm={:>7.2}ms",
        label, files, folders, first_ms, warm_ms
    );

    Some(json!({
        "label": label,
        "files": files,
        "folders": folders,
        "firstScanMs": round2(first_ms),
        "warmScanMedianMs": round2(warm_ms)
    }))
}

fn bench_search(label: &str, dir: &Path, query: &str) -> Option<Value> {
    if !dir.exists() {
        return None;
    }
    let mgr = SearchManager::default();
    let req = SearchRequest {
        roots: vec![SearchScopeRoot {
            workspace_id: "bench".into(),
            root_path: dir.to_string_lossy().to_string(),
        }],
        query: query.into(),
        case_sensitive: false,
        whole_word: false,
        use_regex: false,
        max_results: 500,
    };

    let t0 = Instant::now();
    let res = mgr.search(req.clone()).expect("search failed");
    let first_ms = t0.elapsed().as_secs_f64() * 1000.0;

    let t1 = Instant::now();
    let _ = mgr.search(req).expect("search warm failed");
    let warm_ms = t1.elapsed().as_secs_f64() * 1000.0;

    println!(
        "  search {:<6} query={:<18} | scanned={:>6} matches={:>3}{} | first={:>7.2}ms | warm={:>7.2}ms",
        label,
        query,
        res.scanned_files,
        res.matches.len(),
        if res.truncated { "+" } else { "" },
        first_ms,
        warm_ms
    );

    Some(json!({
        "label": label,
        "query": query,
        "scannedFiles": res.scanned_files,
        "matches": res.matches.len(),
        "truncated": res.truncated,
        "firstMs": round2(first_ms),
        "warmMs": round2(warm_ms)
    }))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let default_fixtures = std::env::temp_dir().join("folia-perf-fixtures");
    let fixtures_root = parse_arg(&args, "--fixtures")
        .map(PathBuf::from)
        .unwrap_or(default_fixtures);

    if !fixtures_root.exists() {
        eprintln!(
            "Fixtures not found at {:?}. Run: node scripts/perf/generate-fixtures.mjs",
            fixtures_root
        );
        std::process::exit(1);
    }

    let save_dir = fixtures_root.join("_save_tmp");
    let _ = std::fs::create_dir_all(&save_dir);

    println!("=== FoliaMD Rust Backend Benchmark (v{}) ===", env!("CARGO_PKG_VERSION"));
    println!("Fixtures: {}\n", fixtures_root.display());

    println!("[1/3] Document Read / Binary IPC Frame / Save");
    let mut doc_results = Vec::new();
    for (label, file) in [
        ("100KB", "docs/100kb.md"),
        ("1MB", "docs/1mb.md"),
        ("2MB", "docs/2mb.md"),
        ("3MB", "docs/3mb.md"),
    ] {
        let p = fixtures_root.join(file);
        if p.exists() {
            doc_results.push(bench_doc_io(label, &p, &save_dir));
        }
    }

    println!("\n[2/3] File Tree Scan");
    let mut tree_results = Vec::new();
    for (label, rel) in [
        ("1000", "tree-1000"),
        ("5000", "tree-5000"),
        ("10000", "tree-10000"),
    ] {
        if let Some(v) = bench_tree(label, &fixtures_root.join(rel)) {
            tree_results.push(v);
        }
    }

    println!("\n[3/3] Full-Text Search");
    let mut search_results = Vec::new();
    for (label, rel) in [
        ("10k", "tree-10000"),
        ("50k", "search-50000"),
        ("100k", "search-100000"),
    ] {
        let dir = fixtures_root.join(rel);
        if let Some(v) = bench_search(label, &dir, "FOLIA_PERF_NEEDLE") {
            search_results.push(v);
        }
        if let Some(v) = bench_search(label, &dir, "关键词命中") {
            search_results.push(v);
        }
    }

    let _ = std::fs::remove_dir_all(&save_dir);

    let report = json!({
        "version": env!("CARGO_PKG_VERSION"),
        "timestamp": chrono::Utc::now().to_rfc3339(),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "docs": doc_results,
        "trees": tree_results,
        "search": search_results
    });

    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    let out_dir = parse_arg(&args, "--out-dir")
        .map(PathBuf::from)
        .unwrap_or_else(|| repo_root.join("perf-results"));
    let _ = std::fs::create_dir_all(&out_dir);

    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let json_path = out_dir.join(format!("backend-v{}-{}.json", env!("CARGO_PKG_VERSION"), stamp));
    std::fs::write(&json_path, serde_json::to_string_pretty(&report).unwrap()).expect("write json");

    let mut md = format!(
        "# FoliaMD 后端性能基线（v{}）\n\n- 时间：{}\n- 平台：{} / {}\n\n",
        env!("CARGO_PKG_VERSION"),
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S"),
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    md.push_str("## 文档读 / 二进制 IPC 帧 / 保存\n\n| 规模 | 实际大小 | 首次读取 | 热读取中位 | IPC帧中位 | 保存中位 |\n|---|---:|---:|---:|---:|---:|\n");
    for d in &doc_results {
        md.push_str(&format!(
            "| {} | {} KB | {} ms | {} ms | {} ms | {} ms |\n",
            d["label"].as_str().unwrap_or(""),
            d["sizeKB"],
            d["firstReadMs"],
            d["warmReadMedianMs"],
            d["ipcFrameMedianMs"],
            d["saveMedianMs"]
        ));
    }
    md.push_str("\n## 文件树扫描\n\n| 规模 | 文件数 | 目录数 | 首次扫描 | 热扫描中位 |\n|---|---:|---:|---:|---:|\n");
    for t in &tree_results {
        md.push_str(&format!(
            "| {} | {} | {} | {} ms | {} ms |\n",
            t["label"].as_str().unwrap_or(""),
            t["files"],
            t["folders"],
            t["firstScanMs"],
            t["warmScanMedianMs"]
        ));
    }
    md.push_str("\n## 全文搜索\n\n| 规模 | 查询词 | 扫描文件 | 命中数 | 首次耗时 | 热搜索耗时 |\n|---|---|---:|---:|---:|---:|\n");
    for s in &search_results {
        md.push_str(&format!(
            "| {} | `{}` | {} | {}{} | {} ms | {} ms |\n",
            s["label"].as_str().unwrap_or(""),
            s["query"].as_str().unwrap_or(""),
            s["scannedFiles"],
            s["matches"],
            if s["truncated"].as_bool().unwrap_or(false) { "+" } else { "" },
            s["firstMs"],
            s["warmMs"]
        ));
    }
    let md_path = out_dir.join(format!("backend-v{}-{}.md", env!("CARGO_PKG_VERSION"), stamp));
    std::fs::write(&md_path, md).expect("write md");

    println!("\nSaved JSON: {}", json_path.display());
    println!("Saved MD:   {}", md_path.display());
}
