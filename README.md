# Craft Workbench

## 一个输入框，多个项目

从项目目录用 Node 启动本机工作台。将 PILOT 指向本仓 scripts/pilot.mjs 的绝对路径。第二个项目可省略，未指定目录时使用当前目录。

```sh
node "$PILOT" desk "$PWD" /另一个已获准的项目
```

打开终端打印的本机链接。链接包含访问凭据，请勿转发。选择项目和任务类型，确认显示的客户端后发送。可以马上在同一个输入框写下另一个目标。只有发送才会启动模型，可能产生费用。每次发送只有一个接收方，工作台不会广播目标、拼接历史或自动重试。

- 同一 Git 工作树、同一目录或重叠工作目录按顺序排队。不同工作区最多同时运行两项。调度限于这个工作台进程，无法锁定其他终端或外部服务。不要让不同任务并发操作同一共享资源。
- Codex 用 read-only，Claude 限定 Read、Grep 和 Glob，agy 使用 plan 和 sandbox。适合调研、审查、起草。各客户端的实际权限、插件、网络和历史记录仍由本机配置决定。执行写入和复杂审批时回到下方交互入口或项目原有交付流程。
- 回答默认折叠，点击查看。选中不超过 800 字可引用追问，发送前可以编辑。草稿非空时不会覆盖。结果存于内存，最多显示前 32000 个字符。清除此项会移除工作台内的结果和标题，不代表验收通过，不会写知识库。
- 每个工作台最多接收 100 项，每项最多 6000 字，15 分钟超时请求停止。关闭页面不会结束后台任务，终端 Ctrl+C 关闭服务并请求停止。异常退出或停止后回原客户端核对。服务关闭后没有工作台历史恢复，不要盲目重新发送。
- 本机网页独立于 Craft 服务端，使用现有 CLI 选择策略和可选的本机简报。无需安装新的运行时包。运行 `npm run test:desk` 可用模拟进程检查队列、隔离与本机访问控制，不消耗模型额度。

## 日常入口

网页和桌面只保留领航员。旧的工作台和控制台首页链接回到领航员，任务详情链接仍打开原任务。任务详情、审批和证据仍由原运行时提供。刷新时优先显示阻塞和待验收项，保留展开的依据和阅读位置。网页对话继续使用 Craft，终端直接使用原生客户端。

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

独立的网页与 Tauri 桌面展示仓库。页面、组件、样式、图标、桌面桥接及安装包属于本仓库；会话协调、队列、权限、存储和评测服务属于 Craft。

依赖方向：`craft-workbench → craft → craft-eval`。核心不依赖页面仓库，浏览器页面通过本地服务通信，不直接访问数据库。

## 安装与使用

使用 Node >= 23、pnpm 11.19.0；桌面开发还需 Rust 与目标平台 Tauri 环境。

```sh
pnpm install --frozen-lockfile
pnpm build:runtime  # 检查已安装的 Craft 包及协议兼容性
pnpm serve         # 启动网页服务
pnpm start         # 启动并打开网页
pnpm test
pnpm desktop:dev
pnpm desktop:build
```

Workbench 通过 npm 版本依赖使用 Craft 运行时（以 package.json 与锁文件为准），不再读取同级 `../craft` 仓库。桌面 sidecar 会从已安装的 Runtime 生成到 `dist/runtime/app`，安装包内包含运行时及其依赖。独立工作区安装需要对应 Craft 包及其内部依赖已发布到可访问的包仓库。

## Runtime 来源

Workbench 只读取 npm 安装的 `craft` 包，不再支持指向同级源码仓库的覆盖变量。Runtime 必须声明支持的协议版本，否则启动前报错。

## 测试与发布边界

页面与桌面测试位于本仓库；核心集成测试通过公开的 `craft/runtime` 接口消费已安装包。真实双引擎、桌面窗口和各平台进程清理仍需独立验收。现有页面覆盖率命令不包括大型旧 `app.js`，不能当作整个 UI 的覆盖率结论。

`ci/desktop-release.yml.disabled` 属于历史材料。旧 Windows 启动器可从 Git 历史找回。桌面发布状态以实际验收为准。

### 在评测面板查看任务时间线

在仓库外私有目录执行 `craft-usage timeline 10 > timeline.json`，展开评测面板中的「任务时间线」，选择文件，再按任务和轮次查看插件调用、关键决策、记忆采用、用量及交付结果。浏览器仅在内存中读取所选 JSON，不上传或保存。单文件最多 32 MiB、1 万组，每组展示前 500 条。超出时缩短统计窗口。报告可信度由来源决定，不能替代独立验收。
