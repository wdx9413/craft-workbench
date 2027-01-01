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

## 只把问题交给 Craft

默认的 Desk 网页和桌面版共用同一个任务队列。自动分工只使用 Codex、Antigravity 和 Claude Code，**不需要安装 Craft**。要使用第四个、独立的 Agent，先在本机 Craft CLI 配好直连模型和凭据。工作台不会安装 Craft、读取它的密钥，或把问题交给转派型 Craft 配置。

以前登记过模型，先运行 `craft model list` 和 `craft auth status`。例如列表里有 `magpie  group/free`，确认要把工作台的问题发往这条路由后，运行 `craft model use magpie`，再用 `craft exec --probe` 检查。终端里的 `--model magpie` 只管那一次对话，不会改变工作台的默认模型。

1. 在输入框左下角点「Craft 只读」，或从「设置 → AI 工具 → 使用 Craft」进入。选一个工作目录，检查显示的模型。检测只核对配置和命令协议，不证明服务可达、额度充足或结果正确。
2. 输入问题并发送。工作台只把本轮文字交给本机 Craft，Craft 使用其配置的 API，可能发送所读取的项目内容。此入口不支持写入项目、附件、多目录、定时任务、引用、接力或自动改派。它不会带上工作台个人档案。要恢复自动分工，点「退出 Craft 只读」。
3. 在历史中查看结果、评价或继续提问。点「复制命令」，在原目录运行 `craft resume <sessionId>`。从终端接回工作，先在原目录用 `craft sessions` 查看编号，再在只读入口填入会话 ID 并提问。只接受 1 至 128 位 ASCII 字母、数字、`_` 或 `-`。CLI 会核对目录、模型和会话状态，不支持直接导入聊天正文。同一目录的同一会话只能关联一个工作台任务，不可重复导入。在终端续聊后，从原任务的最新一轮继续。已绑定、可接续的只读会话可以直接问“继续”，不用重述上轮选择。新任务要写明问题；任务已归档时请在终端核对。工作台重启后只恢复会话索引，正文请在原端核对。

如果探测后模型配置变化，CLI 明确回执本轮未发送时，恢复原配置后可在最新一轮手动继续。超时、回执损坏或没有明确的未发送标记时，先核对终端会话，工作台不会自动重发。先开工作台再初始化 CLI 也可以：`pilot-web`、`pilot-desktop` 和 `workbench.json` 由工作台管理，CLI 不读取台账。

工作台从 `PATH` 查找 `craft`（Windows 支持 `craft.exe` 和标准 npm 全局安装目录下的 JS 入口）。也可在启动工作台前将 `CRAFT_EXECUTABLE` 指向可信的绝对可执行文件或 `.js`、`.mjs`、`.cjs` 入口。不会运行 `.cmd` 或经 shell 拼接命令。桌面安装包包含适配器和 Node，不内置可用的模型或 Craft CLI。

派发前在相同目录重新运行 `craft exec --probe`，核对 `craft.exec.v1` 的就绪状态、模型和服务商配置指纹。缺少指纹时不发送问题。随后调用 `craft exec --json --read-only --expect-model <model> --expect-target <target> [--resume <sessionId>] -`，通过标准输入发送问题，设置 `CRAFT_WORKBENCH_TASK_ID` 要求直连。模型变化、配置缺失、旧版 CLI 不兼容、非零退出、中断或异常响应都不会标为成功。退出码 1 只接受 `blocked` 或 `failed` 的合法失败包，显示经过脱敏的原因，不读取标准错误作为回复。台账写入失败时本轮不计成功，请先检查存储和终端执行记录；原生授权保存失败仍可重试。工作台不会自动重放。

## 一件工作可以经过多个工具和会话

**任务** 表示一个目标。每次派发都是一次**轮次**，由某个工具在一个原生**会话**中执行。一次任务可以使用多个工具，每个工具可以创建多个会话，每个会话可以执行多轮。工具没启动时可能只有一次失败记录，没有会话。换工具、重新开会话和修正都沿用同一工作台任务号。

| 情况 | 工作台的默认行为 |
| --- | --- |
| 追问同一目标 | 能安全沿用原会话时继续。目录或执行范围变化、上下文负载过高时新开会话，带上目标、最近要求和必要摘录 |
| 需要换工具 | 可以在历史里点「交给 …」。新工具会收到目标、最新要求及上轮摘录。普通任务失败后，可明确选择另一工具只读核对，发送目标和核对要求，不重放写入、不转发失败输出。带附件、引用、待发追问、高风险操作、持续工作和 Craft 直连任务不提供失败转派。首页未发送的附件不会随历史追问传出 |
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

实验室的「全权限执行」**默认关闭**。执行时使用 Codex 的 `workspace-write`、Claude Code 的 `acceptEdits` 或 Antigravity 沙箱。旧配置中的 `fastExec` 布尔值继续有效，显式 `unrestrictedExec` 优先。已保存的开启偏好不会自动重置，请升级后核对开关。

开启后，Codex 写任务可以跳过审批和沙箱，Claude Code 与 Antigravity 写任务会跳过部分权限检查。切换开关不会撤销正在运行的操作。无论开关状态，工作台都不跳过 Codex Hook 信任检查，不修改信任记录；已信任的 Hook 仍可能产生副作用。Craft 入口始终只读。

macOS 桌面版在启动、恢复焦点和切换开关时检查系统权限。若确认缺少完全磁盘访问权限，点首页「去开启」，给 Craft Workbench 开启后退出并重新打开。通知、辅助功能和屏幕录制按需开启。工具没有权限代替用户修改系统隐私设置。

## 在哪里核对结果

- 历史（⌘B / Ctrl+B）按任务展示轮次、工具、会话和复核过程。**待决定**需要你的取舍；**待验收**表示已返回结果，不是已经通过；文件核对只检查存在且非空。只有对最新完整结果点「接受结果」才记为**用户已接受**。也可以「退回调整」。失败和受阻会进入「需要处理」，可打开原因、在可用的原会话继续，或收起。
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

在「历史」中展开已结束轮次下方的「记录本轮人工用时」，按分钟填写，最多两位小数。只记这一次交代、决定、看结果和返工花的时间，不计等待。比如第一轮查错花了 2 分钟，第二轮核对修正又花了半分钟，就分别记 2 和 0.5。修改会替换旧值。没记清就留空或清除记录；只有确实没花时间才填 0。填不填都不影响执行、授权、分工或评价。

「设置 → 能力与验收」统计最近七个 UTC 自然日。执行轮次按创建日、已结束任务按最新一轮结束日、评价按反馈时间归属。人工用时按每轮结束日归属，失败和重试都计入。只有一部分轮次填了时间时，只显示已记录的轮数和小计。补记不会把以前的工作挪到今天。

- **人工决定次数**统计已答复的原生授权、已确认的高风险操作、对待决定问题发起的接续。**打断轮次**按轮去重，包括等待授权、待决定、已确认风险，以及没有自动接续的受阻、证据缺口或失败。一轮两次授权算两次决定、一次打断。文件缺失后由人补齐并重新核对，仍算打断过一次。旧版本台账中的授权按当时记录的请求数保留。
- **无介入返回**指没有中途打断、追问或人工交接，且最后一轮返回完整结果。用户事后退回也不抹掉返回记录。**无介入接受**只数其中明确点过接受的最新结果。自动恢复不等于用户认可，耗时 P90 不代表准确率。
- **反馈**按目标去重。期内有轮次创建、结束或收到评价的任务计入总数。只看最新一轮是否在期内得到评价；接受旧结果后再追问，新结果不会沿用那次接受。首次接受只以已评价的任务为分母，退回再接受同时计入退回过和最终接受。只对有输入和输出计数的轮次累计 Token，缺测不按零成本排序。独立验收、部署生效和经验复用收益另查证据。

做本机对照实验时，观察程序可以在现有的已认证请求中传 `{action:"effortReceipt",id:最新轮次编号}`，只读取这一个任务的用时。要求全部轮次在同一目录、同一原生客户端，有结束记录且未归档。返回 `craft.effort.v1`、宿主和按派发顺序排列的 `turns`，每项只有轮次摘要 `turn` 和自报毫秒数 `humanMs`（未填为 `null`）。不含问题、回复、路径、会话编号或评价，不自动上传。直连 Craft 不是原生客户端，不能混入这组三臂实验。对应的绑定和缺测检查见 `craft-eval` 的 `delivery-study observe`。

用 `CRAFT_WORKBENCH_TASK_ID` 关联工作台任务，研发插件自行管理 `SC_TASK_ID`。缺少关联回执时保留缺口。工作台本机台账不保存完整对话，回看依赖可用的原生会话记录。模型请求、附件及交接摘要仍可能由所选客户端发送给其服务方。

---

## 本地开发与构建

### 环境要求
- 官方 **Node.js 24+**（macOS 构建请使用官方安装包，避免依赖 Homebrew 动态库）
- **Rust** 工具链（桌面端 Tauri v2 构建）
- 自动分工需要至少一个可用的本机客户端（`codex`、`agy` 或 `claude`）；单独使用 Craft 只读入口只需要已配置直连模型、支持本页协议的 Craft CLI。

### 启动网页版 / 运行测试

```sh
# 启动本地工作台（无需打包桌面外壳）
node scripts/pilot.mjs desk /path/to/your-project

# 仅需旧版运行时网页时，显式使用兼容入口（需要旧版 craft 包）
npm run serve:craft

# 日常按 Git 增量选测。--list 只列清单，不执行
npm test -- --list
npm test

# 单独验证 Desk 或桌面契约
npm run test:desk
node --experimental-strip-types --test tests/tauri-desktop-contract.test.ts
(cd desktop/src-tauri && cargo test --quiet)
```

`npm test` 比较工作区与 `HEAD`，包含已暂存、未暂存和未跟踪文件。需要把分支提交算上，用 `npm test -- --base main`。Desk 改动会带上客户端和队列测试；桌面端改动会带上 Tauri 契约。找不到相应用例时会报错，不会转跑全部测试。完整回归用 `npm run test:full`。

日常测试输出 LCOV，交付时用 Super Code 按同一 Git 基线核对增量。低风险、常规、高风险、关键风险的行/分支下限依次是 85/75、90/85、95/90、100/100（%）。Node 报告不包含未执行的浏览器或 Rust 代码，这些部分需要单独验证。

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
