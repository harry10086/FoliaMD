# FoliaMD 性能测试体系

零生产依赖、零正式包额外开销的三层基准测试工具，覆盖文档读写、文件树、全文搜索、桌面端交互延迟、Mermaid 渲染、多标签切换与 2 小时稳定性压测。

> 所有生成数据默认位于 `%TEMP%\folia-perf-fixtures`，运行配置位于独立便携目录 `%TEMP%\folia-perf-runtime` / `%TEMP%\folia-soak-runtime`，**不会修改或污染你的真实 `%APPDATA%\FoliaMD` 与笔记库**。报告输出到 `perf-results/`（已 `.gitignore`）。

## 1. 生成确定性测试夹具

```powershell
node scripts/perf/generate-fixtures.mjs
```

生成内容：`100KB / 1MB / 2MB / 3MB` Markdown 文档、`1 / 10 / 50` 个 Mermaid 图表文档、50 篇多标签文档、`1k / 5k / 10k` 文件树、`1w / 5w / 10w` 搜索库。

## 2. Rust 后端基准（文档 I/O、IPC 帧、文件树、全文搜索）

```powershell
cd src-tauri
cargo run --release --offline --example perf_bench
```

## 3. 桌面端真实 E2E 基准（CDP + 进程树采样）

先构建 release 可执行文件（带 `tauri/custom-protocol`）：

```powershell
npm run build
cd src-tauri
cargo build --release --offline --bin folia --features tauri/custom-protocol
cd ..
node scripts/perf/run-desktop-perf.mjs --cold-runs 3 --idle-sec 20
```

覆盖指标：冷启动、首/二次打开、`Ctrl+S` 保存、实时预览连续输入/删除/粘贴延迟（P50/P95/P99）、Mermaid 1/10/50 滚动渲染、10/20/50 标签切换、CPU 均/峰值、WorkingSet / Private 峰值与稳态内存。

## 4. 2 小时长时间运行压测（Soak Test）

```powershell
# 完整 2 小时测试
node scripts/perf/soak-2h.mjs

# 快速冒烟测试（1 分钟）
node scripts/perf/soak-2h.mjs --duration-min 1 --sample-sec 5 --tray-idle-sec 5
```

输出 JSONL、CSV 与 Markdown 趋势报告（自动计算关全标签静置期 `Private MB` 增长百分比与每小时线性斜率）。
