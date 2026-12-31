<p align="center">
  <img src="desk/icon.svg" width="76" height="76" alt="Craft Workbench Logo" />
</p>

<h1 align="center">Craft Workbench</h1>

<p align="center">
  <strong>Local-First AI-Native Personal Command Center</strong><br/>
  说出目标，工作台选择工具、执行和复核。只有需要你决定或无法继续时，才把问题交回来。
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

## 给出目标，继续做自己的事

以下说明对应当前源码。上方下载链接指向最近一次发布，安装包可能还没有这些改动。

例如输入“修复导出时偶尔少一列的问题，保持旧列顺序，补上空表回归”。项目明确后，工作台会选择可用的原生客户端执行。普通操作不用切换模式。若只想了解原因，直接说“只分析缺列原因，别改文件”。找不到目标、存在重名项目或需要新增目录时，先核对范围。

助手负责常规技术选择、执行和验证。假如空表应该保留表头还是完全空白会改变兼容性，且项目没有约定，助手再把这个问题和建议交给你。已有明确答案就直接推进。普通结果留在历史，评价完全可选。

## 一件工作可以经过多个工具和会话

**任务** 表示一个目标。每次派发都是一次**轮次**，由某个工具在一个原生**会话**中执行。一次任务可以使用多个工具，每个工具可以创建多个会话，每个会话可以执行多轮。工具没启动时可能只有一次失败记录，没有会话。换工具、重新开会话和修正都沿用同一工作台任务号。

| 情况 | 工作台的默认行为 |
| --- | --- |
| 追问同一目标 | 能安全沿用原会话时继续。目录或执行范围变化、上下文负载过高时新开会话，带上目标、最近要求和必要摘录 |
| 需要换工具 | 可配置分工接力，也能在历史里点「交给 …」。新工具会收到目标、最新要求及上轮摘录。首页未发送的附件不会随历史追问传出 |
| 工具启动失败 | 自动选择的首轮在客户端未启动、任务尚未发送，或只读查询遇到明确拒绝或连接失败时，最多换一个可用工具。已发出的写任务、已指定工具、有会话或附件、执行状态不明或高风险操作不自动重放 |
| 客户端连接停滞 | Claude 或 Antigravity 建立会话超过 30 秒仍未发送任务时停止等待，符合上项条件时换工具。Claude 已发出请求且尚未观察到工具动作或输出，连续重试 502、503、504 达三次时停止等待，不重放请求 |
| 代码交付 | 默认在新会话只读复核，使用项目指定的复核工具或当前工具。普通问答不另开复核。要求固定输出格式时保留原格式 |
| 文件缺失、为空，或复核给出可复现缺陷 | 同一缺陷只补做一次，出现不同缺陷最多共修正两次。复核沿用原交付清单。追加修正还受任务时长、轮次和可观测的输出用量约束 |
| 人工插入追问 | 追问依次处理，可逐条撤回。失败时保留队列，核对后可继续。明确说“停止”只停手，说“先别改，先只读检查”会等原进程退出再核对，之前排队的写入暂停。已经发生的操作不会自动撤销 |

模型复核用于发现问题。工具正常退出、文件存在、实际回归通过、独立产品验收和生产生效需要各自的证据。工作台不会代替用户点击接受，也不会将模型复核写作独立产品验收。

明确的排版、命名和测试顺序选择可由工作台在原范围内自动接续一次。混合问题和原生权限请求不走这条路径。工具已开始执行但写入超时时，工作台可另开只读会话查证，不重放写入。并发上限根据 CPU 和可用内存调整为一到三件工作，同一工作区串行。

## 持续工作

在首页直接输入“工作日早上9点检查导出测试结果”“每隔2小时检查构建状态”或“每次提交后检查回归”。绑定一个明确的项目，不附文件。巡检只核对，明确以“自动修复”等动词开头才可能进入执行模式。不得借巡检提交、发布或外发。首页展开「持续工作」可立即运行、暂停、恢复或移除。

桌面版在本人私有的本机数据库单独保存持续工作的原始指令、目录标识、时间和结果摘要哈希，请勿写入凭据。普通追问队列和临时限制只留在本次工作台进程中。工作台打开时约每 30 秒检查一次，使用本地时间，最短间隔 10 分钟。提交触发依据当前检出的 Git HEAD 变化，切换分支也可能触发。离线期间不逐次补跑，同一时段的变更合并检查。执行中异常退出会暂停待核对，目录被替换或定时写入失败也会暂停。无变化的只读结果自动归档。

## 哪些情况会打断你

- **影响目标的决定**。先按现有规则完成可逆部分，把剩余取舍合并成一次提问。
- **高风险操作**。工作台对识别到的生产变更、共享分支推送、破坏性操作和外发显示具体请求，取消时保留草稿。该次确认不转给下一步。即使中间插入只读核对，模糊的“继续”也要重新确认。工作台不能穷举所有自然语言表达和运行中生成的命令，实际保护还依赖项目规则及客户端。
- **无法自行解除的阻塞**。例如客户端需要本人登录、所有候选工具不可用、目录被替换或验证仍有缺口。只处理受影响的工作。

实验室的「全权限执行」默认开启。Codex 执行时跳过审批和沙箱，Claude Code 与 Antigravity 使用各自的跳过权限检查选项。Codex 每次调用也会跳过已启用 Hook 的信任检查，包括只读复核。此选项不会修改持久信任记录。即使模型只读，Hook 也可能产生副作用。请只在可信项目和已核对 Hook 来源的环境使用。

关闭开关后，后续执行使用 Codex 的 `workspace-write`、Claude Code 的 `acceptEdits` 或 Antigravity 沙箱，并恢复 Hook 信任检查。旧设置 `fastExec: false` 继续有效，显式设置 `unrestrictedExec` 优先。切换开关不会撤销正在运行的操作。

macOS 桌面版在启动、恢复焦点和切换开关时检查系统权限。若确认缺少完全磁盘访问权限，点首页「去开启」，给 Craft Workbench 开启后退出并重新打开。通知、辅助功能和屏幕录制按需开启。工具没有权限代替用户修改系统隐私设置。

## 在哪里核对结果

- 历史（⌘B / Ctrl+B）按任务展示轮次、工具、会话和复核过程。可对最新完整结果选择「接受结果」或「退回调整」。
- 档案（⌘K / Ctrl+K）管理常用入口。偏好学习默认关闭。开启后可单独说“记住这个网页 https://example.org”。普通提及和重复提及不会自动入档。
- 设置 → 能力与验收按客户端列出插件和 Hook 的观测结果。配置为启用只能证明安装状态，实际使用需查相关回执。

## 插件与个人工作流如何配合

| 组件 | 职责 |
| --- | --- |
| craft-super-code | 组织研发、测试、代码评审与产品验收，跟踪交付证据 |
| craft-context | 记忆记录稳定约定，知识保存可查证事实，经验记录方法、适用条件与反例，档案保留决策依据与历史 |
| craft-codebase | 查找实现、依赖和影响范围 |
| craft-datasec | 辅助遮盖敏感信息，外发前仍需复查 |
| craft-slim | 压缩长输出，需要细节时回查原文 |
| craft-usage | 核对调用、费用估算和经验采用记录 |
| personal-agent-kit | 单独运行跨项目安排和复盘，核对返工、成本、证据缺口与误导反馈 |
| personal-brain | 存放本人确认的个人判断和方法，待验证试验隔离，公开另行确认 |
| craft-eval | 用隔离样例回放协作和研发流程，真实业务结果仍需在目标环境验收 |

项目规则和个人 `~/.agents` 提供协作约定。Workbench 通过本机原生 CLI 发起任务，是否调用插件取决于各端安装、信任和任务触发条件。后三项是独立工具，工作台不会自动运行它们。不要将公司资料写入公开个人库。

### 怎样判断流程有用

工作台按最近七个 UTC 自然日显示已启动轮次、跨工具交接、自动修正、人工决定、失败和已结束轮次的耗时分位数。任务维度另列已结束、无需中途介入即返回结果、恢复后返回结果和总耗时 P90。返回结果仅代表收到结构完整的报告，准确度仍需独立样本。只对有完整计数的轮次展示 Token 用量，缓存读取已包含在输入内。样本不完整时不按零成本排序。反馈按目标去重，区分首次接受、退回过和最终接受。同一任务在窗口内退回再接受会同时进入后两项。独立验收、部署生效和经验复用收益需分别查证。对照同类任务时，连同未评价数、返工轮次、成本和误导反例一起看，避免只统计成功案例。

用 `CRAFT_WORKBENCH_TASK_ID` 关联工作台任务，研发插件自行管理 `SC_TASK_ID`。缺少关联回执时保留缺口。工作台本机台账不保存完整对话，回看依赖可用的原生会话记录。模型请求、附件及交接摘要仍可能由所选客户端发送给其服务方。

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

### 单独查看任务时间线

需要复查插件调用时，在获准的私有目录执行 `craft-usage timeline 10 > timeline.json`。这会在本机写入文件，使用前先核对内容和分享范围。更多交互设计原则与人机协同评估见 [docs/research/human-ai-collaboration.md](docs/research/human-ai-collaboration.md)。
