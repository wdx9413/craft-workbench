# Craft Workbench

## 用一个输入框交代工作

第一次打开时，选一个信任的文件夹，直接写下目标。例如「整理这周的改动，告诉我最需要决定的事」。默认只分析和起草，切到「允许执行」后会再次确认文件夹。提交可能消耗模型额度。

- 用 ⌘ / Ctrl + Enter 发送。左侧按工作组织对话，同一件事可以连续追问。输入「另外，帮我准备周会」会提示作为新工作发送。识别依靠有限的开头词，发送前可以点输入框中的提示切换。原会话继续使用原文件夹和工具。
- 用 ⌘ / Ctrl + J 新建工作，⌘ / Ctrl + L 聚焦输入，⌘ / Ctrl + B 切换列表。桌面版会尝试注册 Ctrl + Shift + 空格唤起新工作，快捷键被其他应用占用时可能不可用。切换工作会在本窗口暂存草稿，刷新或退出后清空。切回时权限回到分析。
- 点「专注」收起侧栏。其他工作结束时不会跳转或弹窗。等待审批或中断核对时，顶部保留一个入口，点击查看。已确认符合预期和已停止的工作可在历史中查找。搜索范围为可见标题和文件夹名称。
- 设置里可以检查工具、插件和一周反馈。默认直接运行 `codex exec --json` 或 `claude -p`，正文从标准输入传入。手选 Antigravity 时按任务启动 `agy acp --sandbox`，保留逐项审批。当前 agy 打印模式即使选 plan 也报告 always-proceed。
- 连续发送不同目标即可并行。每次发送由一个原生会话处理，复杂目标可交给该会话拆解。每个工作台进程最多同时执行两项，同一工作树、父子目录顺序执行。不能约束另一个应用或终端，请避免并发操作同一共享资源。
- 在原工作下直接追问。保留原项目、客户端和会话，权限重新回到分析。新任务上下文独立，先核对当前工作目录。任务流式更新，点开查看正文，单次输入最多 6000 字，结果仅显示前 32000 字。15 分钟超时请求停止，不自动重发。停止进程不会回滚已发生的写入。
- 「分析与起草」分别使用 Codex 只读沙箱、Claude 读取工具限制、agy 的 plan 加 sandbox。各端限制能力不同，宿主配置、插件和网络权限仍生效。确认「允许执行」后，Codex 以工作区写入权限执行，不再逐项询问，也不申请提权，Claude 使用 manual，agy 使用 default 加 sandbox。原客户端可能在已授权范围内直接执行。需要决定的操作在原任务显示，批准只对本次原生请求有效。
- 「需要调整」记录一次纠正，并在有原会话时准备追问。「符合预期」登记结果。归档只隐藏任务和清除内存正文。近七天复盘按任务去重，展示纠正、审批请求和验收情况。通过率以已验收任务为分母。样本充足时参考历史选择客户端，缺测的用量不计为免费。任务编号传给 Craft 插件，经验仍需独立复验，工作台不会自动写知识库。
- 左下角设置里检查客户端和六个 Craft 插件。核对来源后可确认安装缺少的插件，已停用项保持原状。要求已有宿主和网络，agy 还要求 Git。按客户端提示重新打开会话并检查 Hook 信任。清单、信任和实际触发分别核对，agy 无可靠的静默登录检查时显示待核对。

工作台用本机私有目录保存任务编号、项目路径、会话关联、时间和反馈，默认在 `~/.craft_data` 的 `pilot-desktop` 或 `pilot-web` 下。工作台不保存对话正文，原客户端有各自的历史策略。重启后尚未启动的排队任务取消，执行中断的任务标为待确认，不会自动重放。先检查原客户端是否还在运行，确认停止后点「核对中断的工作」解除工作区锁。桌面会重新识别历史项目，网页只显示本次指定的项目。同一数据目录只打开一个工作台。

## 本机网页与终端

使用官方 Node 24，无需安装 Craft 内核。只在本机打开终端打印的私有链接，不转发。关闭页面不会停止执行，退出终端服务会请求停止。

```sh
node scripts/pilot.mjs desk /项目目录 /另一个项目
npm run test:desk
```

在 iTerm2 或 herdr 里，从项目目录调用本仓的 `scripts/pilot.mjs`。下面假设已将它的绝对路径赋给当前终端的 PILOT 变量。无需安装服务。

```sh
"$PILOT"                         # 看最需要关注的三个窗格
"$PILOT" next                    # 仅有一个阻塞时跳过去，否则不抢焦点
"$PILOT" go                      # 找当前目录的原会话，有多个就列出
"$PILOT" focus w1:p0             # 使用列表中的实际编号
"$PILOT" new --agent agy         # 在当前终端开交互会话
"$PILOT" resume ID --agent codex # 明确指定原客户端和会话编号
```

添加 `--plan` 或 `--json` 只读预览。go 在确认当前目录无匹配后启动客户端，显式选择优先，其次读取环境变量 `CRAFT_PILOT_AGENT`，最后参考目录和忙碌窗格数。平局依次使用 codex、claude、agy。客户端选择不评判任务难度或模型能力。未识别的宿主状态不当成已完成。只读 herdr 元数据，不读屏、不发消息、不继承权限。启动失败不自动重试。缺少 herdr 时可用 new 或 resume。

### 让领航员参考本机简报

在 personal-agent-kit 里用 `python3 brief.py refresh` 生成本人私有快照。将 `CRAFT_PILOT_BRIEF` 指向 brief-latest.json 的真实绝对路径，或单次使用 `--brief`。status 先列阻塞窗格，再列决定、验收和可执行任务，合计最多三项。next 只切窗格。简报只用于查看和选择客户端，不向模型传递任务。过期两小时、权限过宽或演示数据不能使用，显式文件无效时报错，环境配置无效时提示后沿用原选择。

用 `"$PILOT" go --kind review --plan` 预览。kind 可选 code、review、research、writing。已有会话和显式偏好优先。可按当前实际额度临时设置 `CRAFT_PILOT_EXHAUSTED=agy,claude` 排除已用尽的客户端，额度恢复后清除。工具不查询账号余额。所有可选客户端各有至少三条同类有效验收时，先比较七天内已验收任务的首验通过比例，平局且计数完整时优先每项 Token 较少者，再看窗格负载。未验收的任务不进分母，不能推断总体成功率或费用。

## macOS 本机固定版本管理

对已经取得的 `Craft Workbench.app` 可查看版本状态、安装、升级或回滚。稳定应用路径固定为 `~/Applications/Craft Workbench.app`；`CRAFT_DATA_DIR` 只用于状态显示，未设置时显示 `~/.craft_data`。命令不会覆盖这些路径参数，也不改动数据根目录：

```sh
pnpm --dir desktop run version-manager -- status
pnpm --dir desktop run version-manager -- install "/path/to/Craft Workbench.app"
pnpm --dir desktop run version-manager -- upgrade "/path/to/Craft Workbench.app"
pnpm --dir desktop run version-manager -- rollback
```

此功能只管理本机已有的固定版本包，不负责签名、公证、下载或自动升级。完整边界见 [desktop/FIXED_VERSION_MANAGEMENT.md](desktop/FIXED_VERSION_MANAGEMENT.md)。

## 构建桌面应用

使用官方独立 Node 24、Rust 和目标系统 Tauri 工具链。由 GitHub Actions 在对应系统上构建安装包，桌面携带 Node 和原生会话脚本。本地仅开发与验证，推送源码和测试，不上传本地安装包。macOS 用 Homebrew 动态链接的 Node 时会拒绝打包。Windows 优先查找原生 exe，也支持 Codex 官方 npm 安装目录。可用 CRAFT_CODEX_EXECUTABLE、CRAFT_CLAUDE_EXECUTABLE、CRAFT_AGY_EXECUTABLE 指定原生可执行文件的绝对路径。

```sh
npm --prefix desktop install --no-save --no-package-lock --ignore-scripts --registry=https://registry.npmjs.org @tauri-apps/cli@2.11.5
npm run desktop:dev
```

[构建工作流](.github/workflows/pilot-desktop.yml)默认在 GitHub 的 Intel Mac 上交叉编译 Apple Silicon 应用，校验 Node 发布包摘要及两个可执行文件的架构。手动触发时可选原生 Apple Silicon 构建。工作流只产出临时测试包，不发布、不签发证书、不公证。手动更新时核对来源并保留旧安装包。

## 原有 Craft 服务

需要查旧任务、评测或详细证据时，可在具有锁定 Craft 包和内部依赖的环境执行 `pnpm install --frozen-lockfile`、`pnpm build:runtime`、`pnpm serve:craft`，打开原网页。该入口使用 Craft 自身的任务与执行策略。新领航员独立运行，不迁移原任务，不通过旧的 Craft-only API 转交原生任务。

### 在评测面板查看任务时间线

在仓库外私有目录执行 `craft-usage timeline 10 > timeline.json`，展开评测面板中的「任务时间线」，选择文件，再按任务和轮次查看插件调用、关键决策、记忆采用、用量及交付结果。浏览器仅在内存中读取所选 JSON，不上传或保存。单文件最多 32 MiB、1 万组，每组展示前 500 条。超出时缩短统计窗口。报告可信度由来源决定，不能替代独立验收。
