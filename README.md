<p align="center">
  <img src="desk/icon.svg" width="76" height="76" alt="Craft Workbench Logo" />
</p>

<h1 align="center">Craft Workbench</h1>

<p align="center">
  <strong>Local-First AI-Native Personal Command Center</strong><br/>
  一个输入框统筹多端 AI 智能体，把分散的 CLI、仓库、记忆与决策收束为可验证的自演进工作流。
</p>

---

## 下载桌面版 / Download

> 桌面端内置独立 Node 运行时与原生 Tauri 外壳，开箱即用；支持 **简体中文 / English / 日本語** 三语界面。

| 平台 / Platform | 架构 / Arch | 安装包直链 / Direct Download | 说明 |
| --- | --- | --- | --- |
| **macOS** | Apple Silicon (M1 / M2 / M3 / M4) | [**Craft-Workbench-macOS-AppleSilicon.dmg**](https://github.com/wdx9413/craft-workbench/releases/latest/download/Craft-Workbench-macOS-AppleSilicon.dmg) | 拖入「应用程序」后启动 |
| **Windows** | x64 (Windows 10 / 11) | [**Craft-Workbench-Windows-x64-setup.exe**](https://github.com/wdx9413/craft-workbench/releases/latest/download/Craft-Workbench-Windows-x64-setup.exe) | 标准用户直接安装，无需管理员权限 |
| **全部历史版本** | macOS & Windows | [**GitHub Releases**](https://github.com/wdx9413/craft-workbench/releases/latest) | 查看更新日志与全量构建产物 |

> **macOS 首次打开提示**：开源免费构建当前未经过 Apple Developer 商业公证；首次双击若提示“无法验证开发者”，右键应用选择「打开」或在终端执行 `xattr -cr "/Applications/Craft Workbench.app"` 后即可正常启动。

---

## 为什么构建 Craft Workbench？

今天的 AI 编程与协作工具已经足够强大（Codex、Antigravity、Claude 等各自擅长不同场景），但人与 AI 协作的瓶颈却转移到了**调度与上下文碎片化**：

- 每天在十几个终端、仓库目录、浏览器窗口之间切换，手动决定“该用哪个模型、切哪个目录、上次聊到哪了”；
- 上下文越滚越长、压缩多次后质量下滑，却缺乏自动交接与清晰任务边界；
- 所谓“AI 记忆”往往沦为黑盒提示词拼接，无法区分已验证经验与未验证猜测，更无法量化真实收益。

**Craft Workbench 的答案不是再造一个封闭的聊天套壳，而是做你的本地 AI-Native 指挥台**：以人为决策核心、以本机原生 CLI 为执行引擎、以可验证证据为进化燃料。

---

## 核心理念与四大支柱

### 1. Intent-First · 意图即入口，零配置心智
- **单一极简输入框**：首页不堆砌文件夹下拉、模型选择器或繁琐权限开关，直接说出你要推进的目标即可。
- **自动目录发现与跨仓协作**：工作台对照「档案（Craft Notes）」与本机工作区（支持 macOS 用户目录与 Windows 多盘符常见开发目录）自动识别目标项目与隐藏 Git 仓库，排除 Git worktree 并按仓库去重；首次确认新目录后自动沉淀，下次无感直达，并支持单任务关联多个仓库协同执行。
- **原地决策与静默续聊**：高度相关的追问自动接续原对话上下文与工作目录；需要你拍板时直接在首页卡片一键「按推荐方案继续」或原地输入决定，不再反复弹窗打断思路。

### 2. Multi-Host Orchestration · 多智能体编排与无感容灾
- **原生驱动三端 CLI**：统一编排 **Codex**、**Antigravity** 与 **Claude**，直接复用本机登录态与完整插件生态，无云端代理中转。
- **实时配额感知与自动顺延**：后台静默同步 5 小时 / 周额度与重置时间，按优先顺位自动调度；遇额度耗尽自动冷却并无缝顺延下一顺位，也可在设置里一键拖拽调整顺位、挑选具体模型与思考深度。
- **多工具接力与健康会话轮换**：支持在「任务分工」中配置 2–3 步接力流水线（例如 *Antigravity 起草方案 → Codex 评审并实施*）；同一任务在经历 3 次上下文压缩、高水位占用、分支变更或跨天后，自动轮换全新原生会话并携带结构化交接摘要，保持长程任务不失真。

### 3. Local-First & Transparent Boundaries · 本地优先与透明边界
- **隐私与数据完全留在你手里**：所有配置（`workbench.json`）、目录档案、配额缓存与任务台账全部存储在 `~/.craft_data`，零远端遥测上传。
- **正文不落库，按需只读回看**：工作台 SQLite 台账不持久化原始对话文本，历史对话按需只读回放原生 CLI 会话记录；应用关闭窗口仅隐藏至菜单栏/系统托盘，不中断任何后台在途任务。
- **安全边界清晰可控**：默认由 Craft Hook 与读写策略守护执行边界，也可在「实验室」按需切换沙箱模式；macOS 启动一次性引导系统权限，Windows 保持标准权限即可流畅运行。

### 4. Closed-Loop Self-Evolution · 可验证的 AI-Native 自循环
Craft Workbench 并非孤立应用，而是整套 **AI-Native 个人研发自循环体系** 的交互与编排中枢：

```mermaid
flowchart LR
    U["用户意图与关键决策"] --> WB["Craft Workbench\n统一入口 · 目录发现 · 多端编排 · 原地决策"]
    WB --> CLI["原生执行层\nCodex / Antigravity / Claude"]
    CLI --> CAP["Craft Capability 插件层\ncraft-context · craft-super-code · craft-usage"]
    CAP --> KIT["personal-agent-kit\n跨端复盘简报 · 首验率与成本统计"]
    CAP --> BRN["personal-brain\n个人知识库 · 待验证试验隔离与沉淀"]
    KIT --> WB
    BRN --> WB
```

- **显式目标关联（Goal-Linked Evidence）**：工作台为每次任务注入独立的 `CRAFT_WORKBENCH_TASK_ID`（与插件内部 `SC_TASK_ID` 解耦），将工具调用、文件交付核验、记忆采用与首验结果串成可追溯证据链。
- **经验必须经复验才能生效**：未验证的试验笔记自动从正式检索隔离，避免未经证实的假设反向污染后续执行；首验通过率、返工成本与任务时间线全部基于本地真实样本统计，推动分工与知识库持续迭代。

---

## 核心能力一览

- **极简首页与三语支持**：内置 **简体中文 / English / 日本語** 实时切换；空闲展示温暖时段问候与高频工作区快捷入口，运行中与待决定事项自动置顶。
- **单层左右分栏历史**：`⌘B` / `Ctrl+B` 打开历史大弹窗，左侧搜索/列表/一键归档，右侧完整 Markdown 渲染（支持表格、代码块、自动贴底）与直接追问。
- **Craft Notes 工作档案**：`⌘K` / `Ctrl+K` 管理文件夹、常用网页、AI 协作应用与设备；对话中提及常用入口自动沉淀，支持拖入/粘贴图片与本地文件路径。
- **统一设置与实验室**：`⌘,` / `Ctrl+,` 调整工具优先级、模型与思考深度、一键安装/OAuth 登录、任务分工接力规则与前沿开关；支持编辑 `~/.craft_data/workbench.json` 实时热加载。
- **终端领航员（Pilot CLI）**：同时提供轻量无 GUI 的本地 Web 模式与终端 `pilot.mjs` 命令，适配 iTerm2 / herdr 与本机复盘简报。

---

## 本地开发与构建

### 环境要求
- 官方 **Node.js 24+**（macOS 构建请使用官方安装包，避免依赖 Homebrew 动态库）
- **Rust** 工具链（桌面端 Tauri v2 构建）
- 至少安装并登录一个本机 AI CLI（`codex`、`agy` 或 `claude`，也可在应用「设置」内一键安装）

### 启动网页版 / 运行测试

```sh
# 启动本地工作台（无需打包桌面外壳）
node scripts/pilot.mjs desk /path/to/your-project

# 运行核心单测与桌面契约测试
npm run test:desk
node --experimental-strip-types --test tests/tauri-desktop-contract.test.ts
(cd desktop/src-tauri && cargo test --quiet)
```

### 本地打包桌面端

```sh
# 安装桌面端 Tauri CLI 依赖
npm --prefix desktop install --no-save --no-package-lock --ignore-scripts --registry=https://registry.npmjs.org @tauri-apps/cli@2.11.5

# 开发模式启动桌面端
npm run desktop:dev

# 正式打包（macOS 自动附带本地证书签名脚本；Windows 自动生成 NSIS 安装包）
npm run desktop:build
```

### 自动化跨平台构建与发版

[`.github/workflows/pilot-desktop.yml`](.github/workflows/pilot-desktop.yml) 自动在 GitHub Actions 的 **macOS (Apple Silicon)** 与 **Windows (x64)** Runner 上并行完成全量单测、架构校验、签名检查与安装包构建：

- 推送 `v*` 标签（如 `git tag v0.18.5 && git push origin v0.18.5`）或在 GitHub Actions 手动勾选 `publish_release` 运行工作流，即可自动发布 / 更新 **GitHub Release** 并刷新本页顶部下载直链。

---

## 终端领航员与扩展工具

### 终端 Pilot CLI（适配 iTerm2 / herdr）

```sh
"$PILOT"                         # 查看最需要关注的最多 3 个窗格
"$PILOT" next                    # 仅在唯一阻塞时切过去，不乱抢焦点
"$PILOT" go                      # 自动定位当前目录会话或按策略启动
"$PILOT" new --agent agy         # 在当前终端新开指定客户端交互会话
"$PILOT" resume ID --agent codex # 明确恢复指定会话
```

配合 `personal-agent-kit` 生成的本机简报（`CRAFT_PILOT_BRIEF=/path/to/brief-latest.json`），`pilot.mjs` 可基于近 7 天真实首验通过率与 Token 成本只读推荐最优客户端。

### macOS 本机固定版本管理

支持对本地已有 `Craft Workbench.app` 进行状态检查、固定路径安装（`~/Applications/Craft Workbench.app`）、升级与回滚，详见 [desktop/FIXED_VERSION_MANAGEMENT.md](desktop/FIXED_VERSION_MANAGEMENT.md)：

```sh
pnpm --dir desktop run version-manager -- status
pnpm --dir desktop run version-manager -- install "/path/to/Craft Workbench.app"
pnpm --dir desktop run version-manager -- upgrade "/path/to/Craft Workbench.app"
pnpm --dir desktop run version-manager -- rollback
```

### 评测面板与任务时间线

在仓库外私有目录执行 `craft-usage timeline 10 > timeline.json`，即可在评测面板的「任务时间线」中纯前端内存读取（不上传、不落盘），按任务与轮次审视插件调用、关键决策、记忆采用、用量与交付核验结果。更多交互设计原则与人机协同评估见 [docs/research/human-ai-collaboration.md](docs/research/human-ai-collaboration.md)。
