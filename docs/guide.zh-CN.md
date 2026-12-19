# LoopForge 使用手册

[返回项目首页](../README.md) · [按场景选择运行方式](#先选运行方式) · [常见问题](#常见问题) · [接口速查](#接口速查)

第一次用 LoopForge，可以先[试跑一次审批流程](#免-key-试跑)。演示会在临时目录里修改文件、重新检查结果，无需模型密钥。准备好自己的 Git 仓库后，再[接入项目](#连接-git-项目)并选择合适的运行方式。

在已有 Git 仓库上使用 Codex 或 Claude Code 时，一项需求可能经历多次规划、改动和复查。LoopForge 用一张交付单把验收条件、架构决策、运行结果和补丁连起来。写回之前可以检查差异，写回之后可以追溯判断依据。通过 LoopForge 回滚关联改动时，原验收会标为需复核。

也可以继续使用 CLI、YAML 和工作流，按需创建交付单。项目记录保存在本机，调用模型时会按配置发送目标和相关上下文。详见[产品定位与竞品取舍](product-positioning.zh-CN.md)。

## 手册目录

| 使用场景 | 章节 |
| --- | --- |
| 首次使用 | [安装与试跑](#免-key-试跑) · [首次登录与权限](#首次登录与成员权限) · [连接 Git 项目](#连接-git-项目) · [配置执行器](#模型与执行器配置) |
| 需求和交付 | [交付单](#按需求跟踪交付) · [项目知识](#项目知识) · [工作流引用规则](#工作流引用规则) · [AI-DLC 与 ADR](#ai-dlc-与-adr) |
| 运行和复查 | [快速检查](#python-快速检查) · [AI 编排与模板](#ai-编排与模板) · [新建任务](#在网页上创建任务) · [执行时间线](#执行时间线) · [回滚](#变更对比与回滚) · [重试](#从失败步骤重试) |
| 编排工作流 | [示例索引](#示例索引) · [多 Agent 协作](#多-agent-协作) · [网页编辑器](#可视化工作流) · [DAG 画布](#dag-画布) · [YAML](#yaml-字段速查) · [分支并行](#条件分支和并行) |
| 终端与执行环境 | [运行自己的项目](#运行自己的项目) · [Codex 和 Claude Code](#codex-和-claude-code) · [隔离工作流](#隔离工作流) · [Docker](#docker-检查沙箱) · [工作区边界](#工作区边界) |
| 服务与集成 | [后台服务](#后台服务与运行记录) · [MCP Server](#mcp-server) · [API](#api) · [常见问题](#常见问题) |
| 开发与扩展 | [工作原理](#工作原理) · [架构](#架构) · [策略开发](#策略开发) · [项目结构](#项目结构) · [开发验证](#开发验证) |

## 先选运行方式

第一次使用，先[安装并试跑演示](#免-key-试跑)，再[登录工作台](#首次登录与成员权限)。[接入 Git 项目](#连接-git-项目)后可直接选中项目发起任务。

| 我想做什么 | 从这里开始 | 什么时候修改原项目 |
|---|---|---|
| 先体验一次失败、审批和复查 | 工作台 **体验审批流程** 或 `loopforge demo` | 只修改临时示例，结束后清理 |
| 跟踪一项需求的方案、执行和验收 | [交付单](#按需求跟踪交付) | 建单、关联和验收均不写仓库。实施工作流需另行运行和审批写回 |
| 新需求会不会破坏旧约定 | [项目知识](#项目知识) | 对照仓库规范、历史经验和已接受的 ADR，核对原文后再选取引用 |
| 查看 Python 版本、语法和文件数 | [Python 快速检查](#python-快速检查) | 在离线 Docker 副本中检查，无需模型，不写回 |
| 用一句话生成步骤，或者挑一个现成模板 | 工作台 [AI 编排与模板](#ai-编排与模板) | 先预览，再确认运行。有补丁时还要单独批准写回 |
| 让模型处理一个目标 | 工作台 [新建 AI 任务](#在网页上创建任务) | 默认逐次审批，批准后直接修改目标文件 |
| 组合多步检查、修复和评审 | 工作台 [编排工作流](#可视化工作流) 或 `loopforge workflow` | 在副本中运行，有差异时请求最终确认 |
| 在终端反复跑同一条检查命令 | [`loopforge run --review`](#运行自己的项目) | 每轮批准后直接写入，省略 `--review` 时自动写入 |
| 在 Codex 或 Claude Code 里运行工作流 | [本地 MCP Server](#mcp-server) | 涉及写回时在工作台人工确认 |
| 让本地工具提交任务、读取结果 | [REST API](#api) | 单任务按请求中的审批选项执行，工作流有差异时等待确认 |

> **运行前先核对命令。** 审批控制模型写入，检查命令可能在审批前就执行。使用本机终端时，命令具有执行服务或 Worker 所用账号的权限。只运行可信的命令和 YAML，需要隔离检查时先准备 [Docker 检查沙箱](#docker-检查沙箱)。

![中文工作台，选择项目、新建 AI 任务、快速检查和查看任务记录](workbench-zh.png)

## 免 Key 试跑

准备 Python 3.10+ 和 Git。以下示例使用 macOS 或 Linux 终端。安装依赖后，演示无需配置模型、Docker 或 Redis。

```bash
git clone https://github.com/yuhangwu97/loopforge.git
cd loopforge
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e .
loopforge demo
```

首次运行会创建 `loopforge.db`。演示中只有模型回复是预设的，检查、文件修改和复查都在临时目录里实际执行。

1. 初检显示 `2 + 3 = -1`，退出码为 `1`。
2. 查看差异，确认 `return a - b` 将改为 `return a + b`。输入 `y` 并回车批准。直接回车会拒绝修改，任务以 `cancelled` 结束。
3. 批准后应看到 `2 + 3 = 5` 和 `done · best 1.00 · 0 tokens`。临时目录会被清理，运行记录仍可查看。

也可以[登录工作台](#首次登录与成员权限)体验同一流程。所有者点击 **体验审批流程**，核对初检结果和补丁后，点 **批准并复查** 或 **拒绝并停止**。演示无需模型 API Key，网页登录仍需工作区授权。

> 后续命令默认从 LoopForge 仓库根目录执行。新开终端时重新激活虚拟环境。`examples/` 下的路径相对于启动目录，`--target` 指向要检查的项目，检查命令在目标目录或其副本内执行。

## 首次登录与成员权限

网页默认使用中文。登录页和工作台都可以点 **English** 切换为英文，点 **中文** 切回。切换会重新加载页面，请先保存编辑中的工作流。下方进阶章节部分按钮和截图沿用英文界面。

**macOS 快捷入口**　在项目根目录的 `.venv` 安装完成后，双击 [LoopForge.command](../LoopForge.command) 即可启动并登录。若本机默认端口已有 LoopForge 在运行，将直接打开工作台。请仅在自己的电脑上使用此入口。

在项目根目录激活虚拟环境后，运行 `loopforge serve`。保持服务运行，在同一台机器的另一个终端进入相同目录，激活同一环境并执行 `loopforge open`。浏览器会使用 60 秒内有效的一次性票据以所有者（Owner）身份登录。自定义端口时两个命令使用相同的 `--port`，并确保 `LOOPFORGE_DB` 和 `LOOPFORGE_HOME` 一致。

也可以打开 [登录页](http://127.0.0.1:8848)，点 **选择密钥文件**，选择首次启动时生成的 `~/.config/loopforge/owner.key`。成员使用自己的 `.key` 文件。浏览器会话有效期 12 小时。不要共享所有者的密钥文件或一次性链接。

| 角色 | 可执行的操作 |
|---|---|
| 所有者（Owner） | 管理项目、执行器与成员，生成草稿，发起单任务或工作流，运行可信宿主机命令，审批、控制、重试任务和回滚已记录的变更 |
| 操作员（Operator） | 在已登记且可用的项目根目录运行 Docker 工作流，仅限 Check，最多 20 步，每步超时最多 300 秒。禁止宿主机命令、额外文件、模型、返工、重试及写回 |
| 查看者（Viewer） | 查看项目和运行结果，可导入、校验工作流，不能发起运行、修改服务配置或审批 |

所有成员都能读取整个工作区的任务、差异、日志与产物。所有者在 [成员权限](http://127.0.0.1:8848/#access) 填写成员名称、选择角色并点 **发放密钥**，将下载的文件私下交给该成员。密钥只能下载一次。丢失后点 **撤销**，再重新发放。撤销会结束该成员的会话，已启动的任务仍会继续。

> 权限控制适用于 HTTP 服务及通过它执行的 MCP 工具。能直接运行本地 CLI 或读写项目和数据库的系统账号仍有本机权限。保持本机监听，只向可信成员开放含源码的工作空间。

## 连接 Git 项目

所有者在 [工作台](http://127.0.0.1:8848/#tasks) 或 [项目](http://127.0.0.1:8848/#projects) 页点 **接入项目**，可选两种来源。

- **本地目录**　填写服务所在机器上的 Git 根目录绝对路径，需包含独立的 `.git` 目录和至少一次提交。关联后沿用原目录，已有改动保留。
- **GitHub**　填写公开仓库地址，例如 `https://github.com/yuhangwu97/loopforge`。点 **克隆并接入** 后，服务会在专用目录浅克隆默认分支，无需凭据，后续不自动同步。下载和签出各限 160 MiB，最多 20,000 个文件，不接受符号链接和子模块。修改的是本地副本，不会自动推送。

接入后工作台自动选中新项目。项目卡片显示路径、分支、最新提交和工作区状态。**重命名** 只改显示名，**断开关联** 会保留磁盘文件和历史任务。项目不可用时先检查路径和 Git 权限。仓库已被替换时，核对目录后断开关联并重新接入。

### 按需求跟踪交付

在工作台选择 **当前项目**，待办、任务计数、搜索和分页会一起切换。**全部项目** 可找回演示或其他仓库的记录。通过项目卡片上的 **查看交付单** 进入对应项目，或打开侧栏的 [交付单](http://127.0.0.1:8848/#deliveries)。

1. **写下目标。** 所有者新建交付单，选择仓库，描述改动和必须保留的行为。每行一项验收条件，最多 12 项。目标和条件建单后固定，范围变化时新建交付单。
2. **选择起点。** 简单修改直接选「实施需求」，需要比较方案时选 ADR，跨阶段规划选 AI-DLC。也能发起 Python 项目体检或关联同仓库已有的 Web 任务。模型步骤在确认运行时才调用模型。
3. **跟踪每次尝试。** 工作流从交付单进入模板或画布后保留来源。通过已接受的 ADR 启动实施，会同时记录提案版本和原交付单。可从任务详情双向跳转。调整草稿的目标仓库时，先解除草稿关联。YAML 和保存的模板不携带交付关系。
4. **逐项验收。** 任务完成后，检查每项条件，选择对应的执行记录并填写实际结果。可在新标签页核对原记录。纯文档、失败、中断或已回滚的任务不能作为验收证据。工具校验任务状态和归属，业务结果由工作区所有者判断。工作区成员均可查看交付单。
5. **导出或复核。** Markdown 包含条件、相关任务、决策、已记录用量和人工结论。导出前请检查其中的项目资料。链接需要访问原工作区。重新打开会保留上次验收及重开原因。

下图展示演练仓库的一次真实回滚。即使此前已验收，通过 LoopForge 撤销同单关联写入后，交付单也会变为 **需复核**。手工修改文件、外部 Git 回退、远程合入和部署状态仍需单独核对。

![Harbor 演练项目回滚后，交付单保留原验收证据并提示复核](delivery-zh.png)

### 项目知识

旧客户端仍然使用 `preview-v1`。当下一个需求提出“移除旧客户端的 preview-v1 渠道别名”时，维护者应该能在动手之前找到当初保留它的原因。

1. 在[仓库文档](http://127.0.0.1:8848/#knowledge/documents)选择项目，扫描本地 Git 最新提交。展开原文，将适用的 AGENTS、README、PRD、ADR 或开发规范章节整理入库。只读取已提交的 Markdown，源章节变化后需复核。
2. 打开[需求核对](http://127.0.0.1:8848/#knowledge/check)，输入计划修改的行为。页面并排显示可能冲突的句子和原文，最多推荐三条有效知识。改好需求后可直接起草 ADR 或生成 AI-DLC 规划草稿。
3. 在交付单、单任务、模板和工作流中填写目标时也能收到提示。推荐和冲突核对在本机按关键词、相反操作和历史引用计算，无需模型。漏报和误报均有可能，请核对原文和适用范围。
4. 任务失败、重试成功、返工完成或交付验收后，进入[复盘草稿](http://127.0.0.1:8848/#knowledge/retrospectives)核对记录。补齐已验证的原因和做法，再决定保存或忽略。待审核草稿不会参与推荐。

![同一需求与三条已确认项目约定的逐项对照](knowledge-check-zh.png)

### 工作流引用规则

禁止自动引用项目知识。工作流模板禁止保存项目知识引用。运行时最多勾选同一项目的三条有效知识。来源需要复核时，先核对最新证据，再保存新版本。详见[项目知识手册](project-knowledge.zh-CN.md)。

### 整理和维护知识

1. **记录经验。** 打开 [项目知识](http://127.0.0.1:8848/#knowledge)，选择项目后新建条目。支持项目约束、架构决策、开发实践和经验教训。标题最多 100 字，正文最多 2,400 字，标签最多 6 个。写清适用条件、原因和例外，便于复用。
2. **保留来源。** 也可以从已接受的 ADR 或已验收的交付单点「整理为项目知识」。先查看人工评审理由或验收摘要，再提炼和保存。来源绑定对应的提案版本或验收时间。多次从同一来源整理时，可先查看已有条目。
3. **按需引用。** 在模板预览或工作流编辑器中展开「引用项目知识」，查看正文并勾选同项目的有效条目，每次最多 3 条。默认不勾选。确认运行后，工作流会将所选标题、版本和正文作为参考资料随模型步骤发送。纯命令检查、单任务和生成草稿阶段不使用这些引用。保存通用模板和导出 YAML 时不附加引用。
4. **核对历史。** 任务详情保留当次选择的版本和原文。在知识详情查看引用记录，可从旧任务跳到版本对照。归档会保留历史并停止新引用。重试失败任务时重新核对原版本，有变动时请打开编辑器重新选择并启动新任务。
5. **复核变化。** 交付单重开或因回滚需要复核时，相关知识显示「需复核」。原章节变更后可在「仓库文档」重新扫描。新来源准备好后，所有者核对并保存新版本才能恢复引用。手写约定仍由团队维护。

知识保存在本机工作区数据库中。工作区成员可以阅读各项目的知识与历史版本，所有者可维护和引用。项目筛选只改变显示范围。请勿录入密钥及敏感信息。可以按项目、状态、分类、标签和关键词筛选后导出 Markdown，分享前先检查内容，记录中的链接需要访问原工作区。

![在项目知识中查看引用任务，并对照当前版本和历史版本](knowledge-zh.png)

## Python 快速检查

1. 所有者或操作员在工作台选中项目，点 **Python 快速检查**，也可以从项目卡片进入。系统先探测 Docker 和本机沙箱镜像，此时不会启动容器。缺少镜像时按 [Docker 检查沙箱](#docker-检查沙箱) 准备，再点 **重新检查环境**。
2. 核对项目路径，展开 **查看 4 条检查命令**，点 **开始检查** 才会运行。第一步读取 Python 版本，第二、三步并行进行语法编译检查和 `.py` 文件计数，第四步汇总报告。
3. 在任务详情阅读 **检查报告**，也可从工作台的 **任务记录 → 查看结果** 重新打开。点 **下载报告** 保存 `summary.txt`。核对版本、语法结果和文件数。若显示 **未发现文件**，确认 Python 源文件是否已纳入 Git。

快速检查使用独立的固定命令，工作流编辑器中的改动不会影响它。它只在离线 Docker 副本里检查 Git 已跟踪的文件，不运行测试、不调用模型、不写回项目。四步完成仅表示命令成功，不能据此判断项目功能和整体质量。

## AI 编排与模板

从侧栏打开 [模板中心](http://127.0.0.1:8848/#templates)，或以所有者身份在工作台点 **AI 编排与模板**。可以直接选场景，也可以先让系统生成草稿。

![模板中心，输入目标生成工作流草稿，或选择场景模板](templates-zh.png)

### 用一句话编排工作流

1. 所有者在 **目标项目** 选中仓库，输入「检查 Python 语法，统计文件数量，汇总报告」。还没接入项目时也可以先生成草稿。
2. 选择 **本地规则**，点 **生成草稿**。这个例子按关键词组合检查步骤，生成和执行都不调用模型。要让模型根据目标选择步骤，可改选 **AI 编排** 和[已配置的执行器](#模型与执行器配置)。此时点 **生成草稿** 就会发出模型请求，可能计费。编排阶段只提供目标，不读取仓库。请勿在目标中填写凭据。
3. 预览项目路径、命令、模型、步骤依赖和写回方式。需要调整时点 **在画布中编辑**。草稿中的编辑步骤默认用 Python 语法检查验收，处理实际缺陷时请换成能复现问题的命令。
4. 准备好 [Docker 检查沙箱](#docker-检查沙箱)后，在预览中点 **确认运行**，或在编辑器核对后点 **运行工作流**。随后到[执行时间线](#执行时间线)查看进度。工作流在副本中运行，有变更时需要所有者另行 **批准并写入项目**。

**本地规则只保证生成草稿时不调用模型。** 运行修复、重构、实现需求、代码审查或性能分析步骤时，可能向模型发送相关源码或差异并产生费用。编排生成的性能分析只给出建议，要实际改代码、测耗时，请选下面的 **性能优化** 模板。

### 选择场景模板

| 模板 | 运行前核对 | 结果 |
|---|---|---|
| AI-DLC 交付规划 | 描述目标、约束、期望结果，核对模型和资料范围 | 五篇相互衔接的规划文档，含待评审的架构决策 |
| ADR 架构决策 | 描述需要选择的技术方案和取舍 | 一份独立的架构决策提案，可记录人工评审结果 |
| Python 项目体检 | Python 文件已纳入 Git | 汇总版本、语法和文件数，无需模型 |
| 项目文件盘点 | 仓库和目标路径 | 按扩展名统计文件数和字节数，无需模型 |
| 代码审查 | 模型与审查范围 | 输出只读审查报告，不修改文件 |
| Bug 修复 | 填入能复现故障的检查命令，失败时应返回非零退出码 | 初检失败才请求模型修复，随后复查 |
| 性能优化 | 提供输出正数耗时的基准命令，例如输出 `elapsed: 120ms` | 最多尝试 3 轮，目标为耗时减少 10%，最后再次测量 |
| 实现需求 | 描述预期行为，核对验收命令 | 在副本中生成修改并复查，批准后写回 |

所有者点交付与决策类卡片后先填写目标，其他模板点卡片可预览。操作员能对已接入的项目运行 **Python 项目体检** 和 **项目文件盘点**，查看者可预览或打开编辑器。要复用自己的配置，在工作流编辑器点 **保存**，再到 **模板中心 → 我的工作流** 按名称打开。配置只保存在当前浏览器，不保存项目路径或额外文件列表，复用时请重新核对。

### AI-DLC 与 ADR

在 **模板中心 → 交付与决策** 选择 **AI-DLC 交付规划**，试试「统一发布渠道标签的小写规则，兼容历史输入，给出验证和回退方案」。如果只需要比较技术方案，选 **ADR 架构决策** 即可。两种模板均按固定规则在本机生成草稿。也可以在画布导入 [AI-DLC 示例](../examples/aidlc.yaml)或 [ADR 示例](../examples/adr.yaml)，替换示例目标。

确认运行前展开 **查看指令与上下文**，核对所选执行器和项目资料。运行时每个报告步骤会请求模型，可能产生费用。默认使用 README、架构文档和常见项目清单的摘录，后续步骤还会收到上一份文档。请先排除敏感内容。如果没有匹配文件，可在画布调整每步的文件范围。纯报告任务不执行检查命令，不向仓库写文件。

LoopForge 参考 [AI-DLC 的五个阶段](https://awslabs.github.io/aidlc-workflows/)生成以下文档。这里实现的是规划与评审，未集成官方的全部阶段内流程。

| 阶段 | 文档 | 重点核对 |
|---|---|---|
| 初始化 | `01-context.md` | 现状、影响范围、假设和需向谁确认的问题 |
| 需求构思 | `02-intent.md` | 需求编号、验收条件、异常边界 |
| 立项与架构 | `03-adr.md` | 候选方案、维持现状的代价、推荐理由与风险 |
| 构建规划 | `04-construction.md` | 工作顺序、兼容性、迁移风险、验证方法 |
| 运营交付 | `05-operations.md` | 放行条件、观测指标、停止与回退条件、复核责任 |

1. 在工作台搜索 `ADR`，打开任务，默认先看 **架构决策**。完成 5 步表示文档已生成，实施计划和上线清单仍需人工核对。
2. 按 [ADR 评审流程](https://docs.aws.amazon.com/prescriptive-guidance/latest/architectural-decision-records/adr-process.html)，提案初始为 **待人工评审**。只有工作区所有者能填写理由并接受或拒绝。结论与提案内容版本绑定，记录评审人和时间。每份提案只能评审一次。重新决策时新建提案并引用此前的 ADR 编号。
3. **下载本篇** 或 **合并下载** 可导出 Markdown。文首附当前评审记录，后面保留模型原文。原文中的 `Proposed` 是提案生成时的状态。可删除的任务在删除时会一并清除评审记录，请先下载留档。已关联交付单或已有实施任务引用的决策受删除保护。
4. 接受后可点 **基于决策编排实施**，在画布检查项目、目标、模型和命令。默认只检查 Python 语法，应替换成符合实际需求的检查。需要另外确认运行和批准写回。接受提案本身不会修改仓库或部署。

## 模型与执行器配置

所有者打开 [模型与执行器](http://127.0.0.1:8848/#executors)，选择已登录的 Codex 或 Claude Code，或在 Anthropic、OpenAI、DeepSeek 下点 **添加密钥 → 保存密钥**。点 **添加模型** 可登记具体的模型 ID。**设为默认** 用于未指定模型的新任务和工作流步骤。显式指定的模型和角色配置继续生效。点 **恢复环境默认值** 可撤销默认模型设置。

网页保存的密钥优先于同名环境变量。**清除** 只移除已保存的密钥，若环境变量仍有效则继续使用。密钥以明文保存在私有目录的 `executors.json`，设置接口只返回来源和配置状态。保护该文件及备份。[运行环境](http://127.0.0.1:8848/#environment) 显示服务进程能找到的命令和已配置的密钥，`loopforge doctor` 检查当前终端环境。登录、模型权限、额度和异机 Worker 需另行核对。

## 在网页上创建任务

1. 所有者在 [工作台](http://127.0.0.1:8848/#tasks) 选中项目，点 **新建 AI 任务**。也可以从项目卡片或 [任务类型](http://127.0.0.1:8848/#strategies) 进入。核对目标，必要时点 **修改路径** 指定服务所在机器上的文件或目录。
2. 选择任务类型和模型。**修复问题**（`fix`）先运行检查，初检通过就结束，失败才需要模型。希望模型按目标生成代码时选 **实现需求**（`generate`）。**审查代码**（`review`）也可能提出文件修改。
3. 在 **任务目标** 中填写给模型的指令，对应 `config.metadata.goal`。**更多设置** 下的 **任务名称** 仅用于显示。填写可信的 **检查命令**，点示例只会填入命令，记得替换示例文件名。命令相对于目标目录或文件所在目录运行。
4. 默认勾选 **逐次审批后写入**。本机检查命令会在审批前运行。选择 **在离线 Docker 中检查** 仅隔离检查命令，批准模型修改后仍直接写入原文件。取消审批勾选将自动写入。若要先在副本中跑完所有步骤，再一次性确认写回，请用 [编排工作流](#可视化工作流)。
5. 点 **检查配置**，核对路径、模型、命令、运行位置、轮数和写入方式。预检不执行检查命令、不创建任务，也不验证模型登录和密钥。点 **返回修改** 后需重新预检。模型可能收到源码和命令输出，调用可能收费。确认后点 **启动任务**。

在 **任务记录** 按 `/` 搜索名称、项目、ID 或最近动作，按任务类型和状态筛选。点 **待审批 → 查看差异**，核对目标路径、改动和命令后选择 **批准并复查** 或 **拒绝并停止**。终端发起的审批请回原终端处理。切换工作台上的项目不会筛掉其他项目的历史记录。

![Codex 修复的审批页，核对检查结果和建议改动后再决定是否写入](codex-review.png)

## 执行时间线

在 **工作台 → 任务记录** 点开任务。**执行时间线** 自动刷新当前步骤、轮次、状态和耗时。展开一条记录可查看当时的命令、退出码或失败原因。记录较多时点 **展开早期记录**。旧任务没有逐项时间戳时，页面仅展示已保存的轮次信息。

遇到 **待审批** 时，先检查差异、目标路径和批准后的操作。工作流里的 **修改工作副本** 只影响副本，**写入原项目** 才会修改目标仓库。任务失败后先确认已保留的改动，再决定[重试](#从失败步骤重试)或回滚。

## 变更对比与回滚

适用于 Web 服务进程执行的内置单任务和已写回的工作流。任务结束后，即使最终失败或取消，也可以查看实际保留的写入记录。

1. 打开任务详情的 **变更对比**，逐项核对文件路径和差异。**对比版本** 默认选 **任务开始前**。单任务若保留了多轮写入，也能选择回到某一轮之后。工作流只在最后一次性写回，因此只能整体撤销。
2. 所有者点 **回滚变更**，检查目标目录、恢复和删除的文件数。确认无误再点 **确认回滚**。系统恢复所选版本的文件内容，删除该版本之后由任务新增的文件。每个任务只能成功回滚一次，包括只撤销后几轮的情况。
3. 若文件、路径或相关 Git 状态已变化，系统会阻止整批回滚。先保留后续修改，核对标记的文件，再点 **重新核对**。已回滚的任务会显示恢复版本和时间。

回滚不改 Git 暂存区和提交历史，不能撤销检查命令额外创建的文件、网络请求等副作用。演示、直接从 CLI 或 Celery 执行的任务、未保存快照的历史记录无法通过此入口恢复。恢复所需的写入前后文件版本保存在服务端私有目录 `LOOPFORGE_HOME` 下，按工作区数据库路径隔离。删除任务会同时删除恢复所需的记录。

## 示例索引

| 工作流 | 会执行什么 | 需要准备什么 |
|---|---|---|
| [dag.yaml](../examples/dag.yaml) | 并发检查语法、统计文件，汇合生成报告 | Python、Git 项目，无需模型或 Docker |
| [team.yaml](../examples/team.yaml) | 方案、修复、验证、独立评审和限次返工 | 两个已登录的 CLI、Docker 镜像、pytest 项目 |
| [artifacts.yaml](../examples/artifacts.yaml) | 两个离线检查容器之间传递版本报告 | Docker 镜像、Git 项目，无需模型 |
| [check.yaml](../examples/check.yaml) | 编译 LoopForge 源码、运行核心测试 | 本仓库及 `.[dev]`，无需模型 |
| [parallel.yaml](../examples/parallel.yaml) | 并行编译和测试，按目录选择测试命令，按需检查 TOML | Docker 镜像、可用 pytest 的 Python 项目，无需模型 |
| [codex-claude.yaml](../examples/codex-claude.yaml) | Codex 修复、完整 pytest、Claude Code 独立评审 | 两个已登录的 CLI 和本机项目依赖 |
| [repair.yaml](../examples/repair.yaml) | DeepSeek 修复、完整 pytest、OpenAI 评审 | 两个服务的 API Key 和本机项目依赖 |
| [parallel-repair.yaml](../examples/parallel-repair.yaml) | Codex 修复与编译并行，合并后跑 pytest，再交给 Claude Code | 两个已登录的 CLI、带项目依赖的 Docker 镜像 |

只想检查配置时可以直接运行 `loopforge workflow examples/parallel-repair.yaml --validate`。校验通过只表示 YAML 的字段、类型和步骤组合有效，实际运行仍需检查项目路径、工具、镜像和登录状态。

## 多 Agent 协作

[Agent team 示例](../examples/team.yaml) 将方案、实现、测试和评审拆为四步。角色配置和步骤一起写在 YAML 里，团队成员拿到文件后可以复用。模型负责生成方案和代码建议，检查命令负责验证结果，最后由人决定是否写回。

```bash
# 在本仓库根目录执行，先准备 Docker 检查镜像和已登录的两个 CLI
loopforge workflow examples/team.yaml --validate
loopforge workflow examples/team.yaml --target "$PROJECT"
```

| 步骤 | 执行方式 | 产物与后续用途 |
|---|---|---|
| Plan | Claude Code 读取代码和测试，输出简短修复计划 | `plan.md` 传给开发和评审 |
| Repair | Codex 读取计划，结合 pytest 的失败信息修改实现 | 补丁保留在隔离副本中 |
| Verify | Docker 在新副本中运行完整测试 | `tests.txt` 传给独立评审 |
| Review | Claude Code 查看累计差异、原始计划和测试报告 | 通过后等待人工确认。拒绝时带理由返回 Repair |

### 创建和复用角色

![Agents 角色管理页，配置执行器、职责和源码范围](agents.png)

1. 打开 [Agents](http://127.0.0.1:8848/#agents)。内置架构师、开发者、评审员、测试员、文档和性能优化六个模板。选中模板后点击 **Duplicate**，也可以从 **+ New role** 开始。
2. 设置 **Role ID**、执行器、职责和可选的源码范围。ID 使用英文字母开头，后续允许字母、数字、下划线或短横线，总长不超过 48 个字符。
3. 点击 **Save role** 保存到当前浏览器。回到 **Workflows**，在 **+ Agent**、**+ Report** 或 **+ Review** 的 **Agent role** 中选用。角色配置随工作流一起导出，可用 Git 管理。
4. 选用角色时复制一份配置到当前工作流。编辑当前工作流已引用的角色会更新该工作流的副本，其他已保存工作流保持原样。删除角色前先解除当前步骤的引用。

![Agent team 工作流中的角色、产物与返工上限](team.png)

```yaml
version: 1
name: Plan and fix
agents:
  planner:
    model: claude-code
    instructions: List the failing behavior and a minimal fix.
  developer:
    model: codex
    instructions: Preserve public APIs and do not weaken tests.
    files: [src, tests]
rework:
  target: Repair
  max_attempts: 2
steps:
  - name: Plan
    agent: planner
    prompt: Write a concise plan in Markdown.
    output: plan.md
  - name: Repair
    agent: developer
    strategy: fix
    inputs: [plan.md]
    evaluation: python -m pytest -q -x
  - name: Review
    review_model: claude-code
    inputs: [plan.md]
```

**控制源码上下文**　角色或单个 Agent、Report 步骤的 `files` 可以列相对路径、目录及文件模式，例如 `[src/parser.py, "tests/*.py"]`。上例适用于包含 `src` 或 `tests` 的仓库。步骤中非空的 `files` 优先于角色设置，显式范围没有匹配文件会报错。`files` 只控制源码摘录，检查输出、输入产物和写入权限另行处理。独立评审只接收差异及明确列出的产物。

**覆盖模型**　单个步骤可以用 `model` 覆盖所选角色的模型，评审步骤使用 `review_agent` 引用角色、`review_model` 覆盖模型。角色职责与步骤目标一起传给模型。没有使用角色的旧版工作流仍可运行。

### 节点产物

先用 Docker 运行一个无需模型的例子。第一步把 Python 版本写入 `runtime.txt`，第二步在新容器里读取并验证它。

```bash
loopforge workflow examples/artifacts.yaml --target "$PROJECT"
# 把首行打印的工作流 ID 填入下面的变量
RUN_ID="替换为工作流 ID"
loopforge artifacts "$RUN_ID"
loopforge artifacts "$RUN_ID" --name runtime.txt
```

- **生成**　Check 的 `outputs` 列出命令应生成的新文件。Report 的 `output` 是单个产物名，保存模型返回的文本。请用独立的产物路径，避免与项目文件重名。
- **传递**　下游步骤通过 `inputs` 显式选择。Check 和 Branch 在临时副本内按同名路径获得文件，Agent、Report 和 Review 把产物作为输入文本。其他未声明的临时文件会被丢弃。
- **并行**　通道各自读取起始产物。同组通道都成功后再合并，不能在两条通道生成同名输出。某一步失败时不保存它的部分输出，之前已完成的顶层步骤产物仍可用于续跑。
- **查看**　在 **Tasks** 详情展开 **Artifacts**，可查看文本、Markdown、JSON、差异和隔离的 HTML 预览，或点 **Download**。API 详情的 `config.metadata.artifacts` 保存正文、来源、字节数和 SHA-256。删除任务前先导出需要保留的报告。
- **限制**　仅支持 UTF-8 文本，单个产物上限 128 KiB，当前工作流合计 1 MiB。使用非隐藏相对路径，不允许路径穿越或符号链接。报告不会自动写回目标项目。请勿把密钥、完整环境或敏感日志作为产物传入模型。

### 评审打回与人工返工

在编辑器的 **Send rejected patches back to** 选择包含代码修改的顶层步骤，或在 YAML 顶层填写 `rework.target`。`max_attempts` 限制额外返工次数，可设 1 到 5，默认 2。独立评审与人工打回共用次数。未配置 `rework` 时，评审拒绝将结束工作流。

- **自动返工**　评审明确拒绝后，保留当前补丁，将拒绝理由传给指定步骤。即便测试已通过，`fix` 也会重新考虑反馈。目标步骤和后续步骤重新执行，相关旧产物失效。若退回并行组，整组重新执行。
- **人工返工**　最终确认时点击 **Request rework** 并填写意见，或在终端输入 `r`。批准输入 `y`，直接回车拒绝并结束。每次返工都会记录原因和返工前的差异，可在任务详情的 **Reworks** 查看。
- **停止条件**　没有生成修订补丁、返工次数耗尽或人工放弃时，不会写回。明确拒绝的旧补丁不能通过 `--resume` 反复送审。网络故障、命令失败等可恢复错误仍按[失败步骤重试](#从失败步骤重试)处理。

## 运行自己的项目

先在目标项目中手动跑通检查命令，确认它能稳定复现问题。下例使用已登录的 Codex，`PROJECT` 请换成实际路径。

```bash
PROJECT="/path/to/my-project"
loopforge run --strategy fix --target "$PROJECT" \
  --model codex --eval "python -m pytest -q -x" \
  --max-rounds 3 --review
```

| 参数 | 含义和默认行为 |
|---|---|
| `--strategy` | 必填。用 `loopforge strategies` 查看已发现的策略 |
| `--target` | 必填。目录允许修改目录内的文件，传入已有文件时只允许修改该文件。创建新文件时传目录 |
| `--eval` 或 `--eval-cmd` | 默认 `pytest`。宿主机检查的工作目录是目标目录或目标文件的父目录 |
| `--model` | 覆盖已保存的默认模型和 `LOOPFORGE_MODEL`。可以选 CLI 或模型 API |
| `--max-rounds` | 单任务默认 10 轮，工作流 Agent 步骤默认 5 轮 |
| `--threshold` | 默认 `0.9`，范围 0 到 1。内置策略还要求检查退出码为 0 |
| `--review` | 每次写入前展示初检结果和差异。拒绝会终止当前修改，已经保留的轮次仍然有效 |
| `--sandbox` | 让检查在离线 Docker 容器执行。单任务的补丁仍写入目标路径 |

单任务结束后用 `git diff` 和 `git status --short` 核对已修改和新增的文件。**单任务失败也可能留下部分改动**，例如初检和复查都失败且未触发回滚时。若希望全部检查通过后才写入，请使用[隔离工作流](#隔离工作流)。

### 五种内置策略

| 策略 | 适用问题 | 如何设计检查命令 |
|---|---|---|
| `fix` | 修复测试、类型检查或 lint 错误 | `python -m pytest -q -x`。失败时返回非零退出码，初检已通过时跳过模型 |
| `generate` | 按测试或规格补充实现，可新建文件 | 先准备能验证预期行为的测试，例如 `python -m pytest -q tests/test_parser.py` |
| `optimize` | 降低延迟或提高吞吐量 | 用固定输入运行基准脚本，输出 `time: 120ms` 或 `ops/sec: 2500`，每次只报告一个主指标 |
| `refactor` | 降低复杂度并验证行为 | 同一条命令运行测试和复杂度检查，例如 `python -m pytest -q && python complexity.py`。让脚本输出 `complexity: 15` |
| `review` | 结合静态检查结果提出并应用修复 | 检查工具应返回可靠的退出码。策略还会统计 `error`、`warning`、`issue` 等关键词 |

**如何读分数**　`fix` 和 `generate` 成功得 1，失败得 0。性能优化以首次有效指标为基准。若耗时从 100 ms 降到 80 ms，得分为 `0.5 + 0.5 × 20% = 0.6`。要把耗时降低 20% 作为目标，可设 `--threshold 0.6`。重构也会比较基线，建议显式输出复杂度数值，避免把普通日志行数当成指标。

**三种容易混淆的评审**

- `--review` 或网页 **逐次审批后写入** 让人逐轮批准单任务的修改。
- `strategy: review` 会让模型提出代码修改，适用于希望它修复检查问题的情况。
- `review_model` 是工作流末尾的独立评审。模型查看合并差异和显式输入产物，返回结论和理由。评审通过后仍需人确认写回。

## 可视化工作流

[登录工作台](#首次登录与成员权限)后选中项目，点 **编排工作流**，或从侧栏打开 [工作流](http://127.0.0.1:8848/#workflows)。所有者也可以输入服务所在机器可访问的 Git 根目录。操作员只能使用已接入项目和 Docker 检查。

### DAG 画布

首次打开编辑器默认载入 [Python 项目检查](../examples/dag.yaml)（Project health）。它用四个节点生成检查报告，不调用模型。这里可以修改命令或执行环境。要从单个节点开始，在 **加载工作流** 中选择 **新建工作流图**。

![Project health 画布，语法检查和文件统计并发执行，Summary 等待两个上游的结果](dag.png)

**第一次运行**　在 **Git 仓库根目录** 填写有提交记录的 Python 项目根目录。选择 **本机终端** 或已经[准备好镜像的 Docker 沙箱](#docker-检查沙箱)，点 **校验 → 运行工作流**。在任务详情查看 **检查报告**，核对 Python 版本、语法检查结果和文件数。报告保存在任务记录里，不写入项目目录。

同一个示例也能从命令行执行。下面的命令在 LoopForge 自己的仓库上运行。

```bash
loopforge workflow examples/dag.yaml --validate
loopforge workflow examples/dag.yaml --target "$PWD"
# 从终端输出中取得任务 ID，再读取报告
RUN_ID="替换为上一步的任务 ID"
loopforge artifacts "$RUN_ID" --name summary.txt
```

| 想做的操作 | 如何操作 |
|---|---|
| 增加节点 | 选中上游，点击 **+ Check** 等按钮，或将按钮拖到画布空白处。新节点默认接在选中节点之后。添加 **Review** 会连接所有当前终点 |
| 连线与汇合 | 从上游蓝色输出点拖到下游，或依次点输出点和目标节点。也可以在右侧 **Depends on** 选择上游。多个输入箭头表示等待全部上游成功 |
| 去掉依赖 | 单击连线，或点 **Depends on** 下的依赖标签。删除最后一条入边后，节点会成为可独立启动的起点 |
| 修改或删除 | 选中节点后编辑右侧字段。改名会同步更新连线和返工目标。**Remove node** 删除节点及其连线，不会自动接通前后节点 |
| 整理画布 | 拖动节点，拖空白处平移。用 **− / +** 缩放，点百分比回到 100%，**Fit** 显示全图，**Auto layout** 按依赖分层排列。展开按钮可放大编辑区，按 Esc 退出 |
| 撤销或重做 | 使用工具栏箭头，或在画布上按 Ctrl / ⌘ + Z，重做时再按 Shift。撤销记录只在当前编辑会话保留 |
| 看执行进度 | 从 **工作台 → 任务详情 → 在编辑器中打开** 打开 DAG，节点显示等待、执行、成功、失败或取消。点任务 ID 回到详情。修改配置后解除状态跟踪，已发起的任务不受影响 |

**画布与 YAML 如何对应**　下例可直接粘贴到 **YAML → Apply YAML**。即使把汇总放在 `steps` 第一行，也会先并发采集两份报告。连线控制执行先后，`inputs` 决定哪些产物实际传给节点。

```yaml
version: 1
name: Two checks
dag:
  concurrency: 2
  needs:
    Runtime: []
    Platform: []
    Summary: [Runtime, Platform]
steps:
  - name: Summary
    inputs: [runtime.txt, platform.txt]
    command: cat runtime.txt platform.txt > summary.txt
    outputs: [summary.txt]
  - name: Runtime
    command: python --version > runtime.txt
    outputs: [runtime.txt]
  - name: Platform
    command: python -c "import sys; print(sys.platform)" > platform.txt
    outputs: [platform.txt]
```

**执行规则**

- `dag.needs` 必须列出每个顶层步骤，空列表表示起点。最多 200 个节点。未知名称、重复依赖、自连接、环路、缺失的上游产物和跨节点同名输出都会阻止运行。
- `dag.concurrency` 控制同时运行的顶层节点数，默认 3，可设 1–8。上游全部成功且有空位就开始运行，无需等待无关节点。`Parallel` 内部的通道另有并发上限。
- 每个节点只看到原始快照和依赖链上的补丁，产物按名称显式传递。多个会改代码的节点要有先后关系。需要同时改不同文件时，使用带 `verify` 的 [Parallel 组](#条件分支和并行)。Branch 和 Parallel 在画布上各占一个节点，内部路径用列表编辑。
- 独立 Review 必须直接或间接依赖所有其他节点。返工按 `rework` 的次数上限重新执行指定节点及其下游，保留无关节点的结果。不要画反向连线表示返工。写回仍需人工批准。
- 失败会取消尚在运行的其他节点。重试复用已成功节点的检查点，重新调度未完成部分。拖动节点保存的 `dag.positions` 只影响显示，调整位置不影响重试。改依赖、命令、模型或项目内容后需新建任务。
- **List** 和 **Canvas** 共用同一份工作流。没有 `dag` 的旧 YAML 默认按列表顺序运行。切换到画布时显示顺序连线，编辑连线、位置或并发数后会保存显式 DAG。已有 DAG 在列表中通过 **Depends on** 修改依赖。

### 列表编辑器

![在工作流编辑器中使用 Codex 修复、pytest 复查和 Claude Code 评审](workflows.png)

1. 在 **Load workflow** 中选 **Local checks**，填写 **Git repository root**。目标应为已有提交的 Git 仓库根目录。可以在项目中运行 `git rev-parse --show-toplevel` 获取绝对路径。
2. 选中左侧步骤，在右侧修改命令。Local checks 模板执行 Python 编译和 pytest。新文件尚未纳入 Git 时，展开 **Include untracked files**，每行填一个仓库相对路径。
3. 选 **Host shell** 或 **Docker sandbox**，设置每条命令的超时。点 **Validate** 校验，再点 **Run workflow**。页面会跳转到 **Tasks** 并打开任务详情。
4. 展开 **本次执行记录**，选择对应记录查看退出码和输出。纯检查成功会显示 **无需写入项目**。有补丁时核对最终差异和评审理由，点 **批准并写入项目** 或 **拒绝并停止**。
5. 失败或中断时按[恢复说明](#从失败步骤重试)核对原配置。改命令、模型或目标文件后，点 **在编辑器中打开** 修改配置并发起新任务。执行中所有者可点 **停止工作流**。

### 编辑和分享

- **+ Agent** 添加一个迭代步骤，设置策略、目标、执行器和检查命令。**+ Check** 添加一条必须通过的命令。在顺序工作流中，拖拽步骤或用上下箭头调整顺序。
- **+ Branch** 进入 Then 或 Otherwise 路径。**+ Parallel** 在各通道的 **Edit steps** 内编排子步骤，点 **← Back** 返回父级。**+ Review** 只能放在最外层最后。
- **Save** 按名称保存到当前浏览器，本地模板不保存仓库路径和额外文件列表。**YAML → Download** 可导出给团队，导入使用 **YAML → Open file → Apply YAML**。共享前检查命令和提示词里是否包含凭据。
- 要复用仓库里的完整示例，直接导入对应的 YAML。内置模板 **Repair and review**、**Local checks**、**Parallel Python checks** 和 **Agent team** 也可以作为起点。

## Codex 和 Claude Code

在运行 LoopForge 的用户环境安装并登录 [Codex CLI](https://developers.openai.com/codex/noninteractive/) 或 [Claude Code](https://code.claude.com/docs/en/cli-reference)。可以只使用其中一个，也可以为不同步骤指定不同执行器。

```bash
# 只检查自己准备使用的工具
codex login status
claude auth status

# 查看当前终端能发现的工具
loopforge doctor
```

服务进程的发现结果见 [运行环境](http://127.0.0.1:8848/#environment)，也可按 [API 鉴权示例](#api) 读取 `GET /api/v1/workflows/runners`。接口中的 `true` 只表示找到了可执行文件。

| 网页 Executor | YAML 中的 `model` 或 `review_model` | LoopForge 的调用方式 |
|---|---|---|
| Codex CLI | `codex` 或 `codex:模型名` | `codex exec`，只读沙箱，解析 JSONL 中的最终消息 |
| Claude Code CLI | `claude-code` 或 `claude-code:sonnet` | `claude --print`，关闭内置工具及额外 MCP 服务，解析 JSON |
| Model API | 例如 `deepseek-chat`、`gpt-4o` | 使用对应 API 客户端和已保存或从环境读取的密钥 |

在工作流编辑器选择 CLI 时，**Model** 留空就使用该工具的默认模型。要指定模型，只填冒号后面的名称。

```bash
# 只用 Claude Code，逐轮确认修改
loopforge run --strategy fix --target "$PROJECT" --model claude-code \
  --eval "python -m pytest -q -x" --review

# 同时使用两个 CLI，在完成全部步骤后确认写回
loopforge workflow examples/codex-claude.yaml --target "$PROJECT"
```

CLI 在空临时目录中启动，通过标准输入接收提示、源码片段和检查结果。目录模式优先选取错误堆栈和目标描述中提及的文件，并尽量截取报错行附近的代码。目录源码摘录上限为 24,000 个字符，单文件目标上限为 8,000 个字符。大仓库优先让检查命令输出具体失败位置。每轮最多提出一个文件的修改，由 LoopForge 解析和写入。CLI 失败或超时不会自动切换到另一个模型。

> 测试本来就通过时，`fix` 跳过模型。最终没有差异时，独立评审也会跳过。一次 `done · 0 tokens` 的成功检查不足以验证两个 CLI 都已登录。

### 使用模型 API 和环境变量

LoopForge CLI 从**启动目录**读取 `.env`。已有进程环境变量优先于 `.env`，在 [模型与执行器](#模型与执行器配置) 中保存的默认模型和密钥优先于两者。下面的配置适用于 [repair.yaml](../examples/repair.yaml)，其中 DeepSeek 负责修复，OpenAI 负责评审。请替换占位值并将实际凭据留在 Git 之外。

```dotenv
LOOPFORGE_MODEL=deepseek-chat
DEEPSEEK_API_KEY=replace-with-your-key
OPENAI_API_KEY=replace-with-your-key
```

| 设置 | 默认值或用途 |
|---|---|
| `LOOPFORGE_MODEL` | 无已保存默认值时使用的环境默认模型。未设置时为 `claude-sonnet-5` |
| `ANTHROPIC_API_KEY` | `claude`、`anthropic` 前缀的 API 模型。`claude-code` 单独走 CLI |
| `OPENAI_API_KEY` | `gpt`、`o1`、`o3`、`openai` 前缀的 API 模型 |
| `DEEPSEEK_API_KEY` | `deepseek` 前缀的 API 模型 |
| `LOOPFORGE_CODEX_BIN` / `LOOPFORGE_CLAUDE_BIN` | 指定 CLI 可执行文件。未指定时先找当前 Python 环境的 `bin` 目录，再找 `PATH` |
| `LOOPFORGE_CLI_TIMEOUT` | 单次 CLI 推理超时，默认 300 秒，独立于 YAML 命令超时 |
| `LOOPFORGE_HOME` | 私有配置目录，默认 `~/.config/loopforge`，在项目外使用独立绝对路径。POSIX 下目录权限 0700，Owner 密钥与执行器文件权限 0600 |
| `LOOPFORGE_PROJECTS_DIR` | GitHub 浅克隆的专用目录，默认 `~/.local/share/loopforge/projects`，不要与私有配置目录重叠 |
| `LOOPFORGE_ACCESS_KEY_FILE` | MCP 必填。值为当前工作空间访问密钥文件的路径 |
| `LOOPFORGE_DB` | SQLite 文件，默认是启动目录的 `loopforge.db`。工作空间的成员和会话按数据库绝对路径区分，跨目录使用时建议设置绝对路径 |
| `LOOPFORGE_SANDBOX_IMAGE` | 本地检查镜像，默认 `loopforge-sandbox:local` |
| `LOOPFORGE_REDIS_URL` | 普通后台任务的 Redis 地址，默认 `redis://localhost:6379/0` |

修改环境变量后重新启动相关的服务和 worker。模型可能使用订阅额度或产生费用。务必确认源码、错误输出和差异允许发送给选定的模型服务。

## 隔离工作流

### 先跑免 Key 检查

从 LoopForge 仓库根目录运行。这个示例只需要 Git、Python 和开发依赖，适合确认隔离副本和命令执行正常。

```bash
python -m pip install -e '.[dev]'
loopforge workflow examples/check.yaml --validate
loopforge workflow examples/check.yaml --target .
```

你会看到 `Compile Python` 和 `Check core contracts` 两个步骤。测试通过后输出 `done · 0 tokens`。没有差异时不会弹出写回确认。

默认复制 Git 已跟踪文件的**当前内容**，包括尚未提交的修改。需要测试新写的文件时可以重复传 `--include`。路径相对于目标仓库根目录，不能传目录、通配符或被 Git 忽略的未跟踪文件。

```bash
loopforge workflow examples/codex-claude.yaml --target "$PROJECT" \
  --include src/parser.py --include tests/test_parser.py
```

### YAML 字段速查

下例是一个完整工作流。它先让 Codex 处理失败测试，再在全新副本里复查所有测试，最后由 Claude Code 查看累计差异。

```yaml
version: 1
name: Repair and review
timeout: 300
sandbox: false
steps:
  - name: Repair failing tests
    strategy: fix
    model: codex
    goal: Fix the implementation. Preserve public interfaces and do not weaken tests.
    evaluation: python -m pytest -q -x
    max_rounds: 5
    threshold: 0.9
  - name: Run regression suite
    command: python -m pytest -q
  - name: Review final patch
    review_model: claude-code
```

| 层级或步骤 | 必填字段 | 选填字段与约束 |
|---|---|---|
| 顶层 | `version: 1`、`name`、非空 `steps` | `timeout` 是单条检查命令的时限，默认 300 秒，至少 1 秒。`sandbox` 默认 `false` |
| DAG（可选） | `dag.needs` | [顶层节点依赖表](#dag-画布)，可设 `concurrency` 和按节点名保存的 `positions`（坐标 `x`、`y`） |
| Report | `name`、`prompt`、`output` | 用 `agent` 或 `model` 生成文本产物，可选 `inputs`、`files` |
| Agent | `name`、`strategy`、`evaluation` | `agent`、`inputs`、`files`、`goal`、`model`、`max_rounds`（默认 5）、`threshold`（默认 0.9） |
| Check | `name`、`command` | 可设 `inputs` 和 `outputs`，非零退出码终止本次执行 |
| Branch | `name`、`condition`、非空 `then` | `otherwise` 默认空数组。条件退出码决定唯一路径 |
| Parallel | `name`、`parallel` | 每条通道有 `name` 和非空 `steps`。`concurrency` 默认 2。含 Agent 时必须填写 `verify` |
| Review | `name`、`review_model` 或 `review_agent` | 必须为顶层最终步骤，DAG 中须依赖其他全部节点。支持 `inputs`，明确拒绝可按 `rework` 配置返工 |

每个步骤只填写一种类型的字段。同一序列内步骤名唯一，同组通道名唯一。重复 YAML 键、未知字段和空白字符串会被拒绝。命令如 `true`、`false`、`exit 1` 建议写成带引号的字符串，避免 YAML 自动转换类型。

### 条件分支和并行

![并行检查编辑界面，右侧可设置并发数、编辑通道和配置合并检查](parallel.png)

[parallel-repair.yaml](../examples/parallel-repair.yaml) 把修复与编译检查放在同一个并行组里。两条通道从相同版本开始，编译检查看到的是本轮修复前的版本，合并检查才会看到修复结果。

```mermaid
flowchart TD
    S[读取 Git 工作区快照] --> A[Codex 修复失败测试]
    S --> B{存在 tests 目录吗}
    B -->|退出码 0| C[编译 tests 目录]
    B -->|退出码 1| D[编译项目中的 Python 文件]
    A --> E[等待两条通道成功并合并补丁]
    C --> E
    D --> E
    E --> F[在合并副本中运行完整 pytest]
    F --> G{有文件差异吗}
    G -->|无| H[完成]
    G -->|有| I[Claude Code 评审差异]
    I -->|通过| J{人工确认}
    J -->|批准| K[重新核对原文件并写回]
    J -->|拒绝| L[放弃补丁]
    I -->|拒绝| L
```

下面的纯检查示例可以直接粘贴到 **YAML → Apply YAML**，无需模型。目标项目需要有 pytest 测试，并已在运行环境安装依赖。

```yaml
version: 1
name: Python checks
timeout: 120
steps:
  - name: Check project
    concurrency: 2
    parallel:
      - name: Syntax
        steps:
          - name: Compile sources
            command: python -m compileall -q .
      - name: Tests
        steps:
          - name: Select test suite
            condition: test -d tests
            then:
              - name: Run suite
                command: python -m pytest -q tests
            otherwise:
              - name: Discover tests
                command: python -m pytest -q
```

- **条件判断**　退出码 0 走 `then`，1 走 `otherwise`，其他退出码终止工作流。省略 `otherwise` 时，退出码 1 直接进入下一步。使用 `test -d tests` 等含义明确的命令，避免把测试失败误当成正常分支。
- **并行数量**　每组 2 至 8 条通道，`concurrency` 取 1 至 8。设为 1 时依次调度，但通道仍各用一份起始副本。需要上一步的改动时，把步骤放进同一通道并按顺序排列。
- **嵌套限制**　分支内可以使用并行组，通道内可以使用分支。通道内不能再开并行组。自顶层向下最多嵌套 6 层。
- **失败行为**　任一通道失败会取消同组其余任务。成功后按声明顺序合并补丁。两条通道修改同一文件时整组失败，即使修改位于不同行。
- **合并复查**　在并行组的 `parallel` 同级设置 `verify: python -m pytest -q`，网页对应 **Verify after merge**。只要任一通道包含 Agent，哪怕它位于条件分支中，该字段也必须填写。

### Docker 检查沙箱

先在运行 LoopForge 的机器上启动 Docker 引擎，从本仓库根目录构建镜像。默认镜像包含 Python 3.12、pytest 和 pytest-asyncio。若有同名且已准备好的镜像，可直接复用。

```bash
docker version
docker build -t loopforge-sandbox:local sandbox
docker image inspect loopforge-sandbox:local --format '{{.Id}}'
```

以下两条命令选一条运行。目标项目需要有可提交给检查环境的源码和 pytest 测试。默认镜像适合只依赖标准库和 pytest 的小项目，运行 LoopForge 自身的完整测试需额外安装项目依赖。

```bash
# 只做并行检查，无需模型
loopforge workflow examples/parallel.yaml --target "$PROJECT"

# Codex 修复、并行编译、合并测试和 Claude Code 评审
loopforge workflow examples/parallel-repair.yaml --target "$PROJECT"
```

| 入口 | 如何启用 Docker |
|---|---|
| 网页 | 工作流选 **Run checks in → Docker sandbox**，单任务勾选 **Run checks in Docker** |
| YAML | 顶层设置 `sandbox: true` |
| CLI | `loopforge workflow FILE --sandbox` 可强制开启，单任务使用 `loopforge run ... --sandbox` |
| API | 工作流设置 `workflow.sandbox`，单任务设置 `config.constraints.sandbox` |

**容器里运行什么**　分支条件、普通检查、内置策略初检与复查、合并验证各用一个新容器。源码通过标准输入传入，命令在 `/tmp/work` 运行。只有声明的文本产物可以传递到下游，其他文件改动随容器丢弃。缺少 Docker、镜像不存在或超时时会失败，不自动拉取镜像或降级到宿主机。

**宿主机上保留什么**　LoopForge 在宿主机调用模型、解析补丁、管理副本和写回文件。模型仍可能收到源码片段和检查输出。单任务指定文件时只归档该文件，指定目录时可能包含未跟踪文件。工作流归档当前步骤副本。归档跳过符号链接、`.git`、`.env*`、常见虚拟环境、`node_modules` 和默认运行数据库。请先检查是否还有其他敏感文件。

| 每个检查容器的限制 | 配置 |
|---|---|
| 网络和挂载 | 禁用外网，不挂载原项目、宿主机凭据目录或 Docker 套接字 |
| 身份和文件系统 | UID/GID 65534，只读根文件系统，`/tmp` 为 256 MiB 临时文件系统 |
| 资源 | 1 CPU、512 MiB 内存、128 个进程。多条通道同时执行时分别占用资源 |
| 输入输出 | 源文件总量上限 160 MiB，单次检查输出上限 2 MiB。超时或取消触发容器清理 |

**项目有额外依赖时**，在自己的项目中准备可信镜像，提前安装依赖。例如项目根目录有 `requirements.txt` 时，可将以下内容保存为 `Dockerfile.checks`。构建阶段需要能获取依赖，运行检查时仍保持离线。

```dockerfile
FROM loopforge-sandbox:local
USER root
COPY requirements.txt /opt/checks/requirements.txt
RUN python -m pip install --no-cache-dir -r /opt/checks/requirements.txt
USER 65534:65534
```

```bash
docker build -f "$PROJECT/Dockerfile.checks" -t my-project-checks:local "$PROJECT"
export LOOPFORGE_SANDBOX_IMAGE=my-project-checks:local
loopforge workflow examples/parallel.yaml --target "$PROJECT"
```

使用其他基础镜像时需提供 `/bin/sh`、`tar` 及项目所需工具，并支持非特权运行。切换镜像后重新启动服务或 worker。要恢复默认镜像，在启动进程前执行 `unset LOOPFORGE_SANDBOX_IMAGE`。

### 从失败步骤重试

在工作台的 **任务记录** 中点 **查看原因**，核对错误、命令输出和已产生的文件改动，确认上次命令已停止。所有者根据失败或中断的任务详情选择以下操作，复核目标路径和待执行内容，再点 **确认重试**。恢复最终审批时点 **确认恢复审批**。

| 操作 | 执行范围 |
|---|---|
| **重试任务** | 五种内置单任务策略使用原配置预检，基于当前文件从第 1 轮开始。已写入的改动保留，新修改强制逐次审批。缺少可靠绝对路径时需重新建任务 |
| **重启演示** | 创建新的临时示例并再次请求审批 |
| **重试失败步骤** / **继续工作流** | 重新核对仓库和配置，复用已完成的顶层步骤或 DAG 节点，重跑未完成部分 |
| **恢复审批** | 工作流全部步骤已通过，最终审批中断且原补丁完整、尚未写回时，重新核验并发起新审批，不重复执行检查 |

重试会创建新记录，原记录可点 **查看重试任务** 跳转。重复确认会返回同一个后续任务。重新执行命令可能产生外部副作用，模型调用可能再次计费。

终端中的工作流可沿用失败时提示的 `--resume`。

```bash
RUN_ID="替换为失败任务的 ID"
loopforge workflow examples/parallel-repair.yaml --target "$PROJECT" --resume "$RUN_ID"
```

- 使用原来的 YAML、数据库、项目路径和参数。若原来使用 `--include` 或 `--sandbox`，重试时也要保持一致。
- 续跑会创建一个新任务，重放已完成的顶层步骤补丁，从失败的顶层步骤开头执行。分支会重新判断，并行组会整组重跑，组内已成功的模型调用也可能再次计费。
- 例如并行组已经通过，最后的独立评审因连接超时失败，续跑只需重做评审。若失败发生在并行组的 `verify`，整个并行组都要重跑。
- 工作流、模型、Git HEAD、输入文件内容或权限、沙箱镜像配置变化时，重新创建工作流。人工取消、明确拒绝、无有效检查点或写回冲突不能直接续跑。

### 工作区边界

1. **读取输入**　目标必须是已有提交的 Git 仓库根目录。只支持普通文件，遇到符号链接、子模块、缺失的跟踪文件或未解决的合并冲突会停止。
2. **逐步执行**　每一步从新副本开始，重放已保留的模型补丁，按需加载输入产物。`.git`、未跟踪的依赖目录和上一步产生的缓存不会复制。宿主机检查直接修改受检文件会导致该步骤失败。依赖应安装在启动环境或 Docker 镜像中。
3. **核对差异**　修改已有文件时 `SEARCH` 必须唯一匹配。独立评审接收最终差异和所选输入产物。没有差异时跳过评审和写回。终端发起的任务在原终端确认，网页发起的任务在任务详情确认。
4. **写回**　批准后再次核对原项目。未跟踪的同名文件不会被覆盖。多文件写回中途失败时，尝试逐一撤销已写入的文件并报告回滚冲突。LoopForge 不会自动执行 Git 暂存、提交或推送。

宿主机模式下，临时副本只隔离工作文件。绝对路径、网络请求和对外部服务的操作仍然使用本机权限。审批和回滚无法撤销这些副作用。

## 工作原理

每轮内置策略按四个阶段执行。

| 阶段 | 做什么 | 在任务详情看什么 |
|---|---|---|
| Plan | 运行初检，读取源码片段，按需请求模型给出单文件替换方案 | 目标、初检退出码和输出 |
| Act | 验证目标范围与唯一匹配，按配置等待审批并写入 | 差异和审批结果 |
| Evaluate | 有修改时复查，计算得分并比较基线 | 修改后的输出、退出码和评分 |
| Decide | 达标后结束，未达标时继续、回滚或因耗尽轮数失败 | 本轮决策、累计 token 和错误记录 |

单任务执行中的自动回退只影响本轮修改的文件。检查由通过变成失败、复查异常、性能或复杂度退步、策略要求回滚时，恢复原始字节或移除本轮新文件。如果文件在此期间又被改动，会报告冲突。检查命令本身产生的其他文件或外部副作用不在回滚范围内。任务结束后主动撤销已保留的写入，请看[变更对比与回滚](#变更对比与回滚)。

## 架构

| 模块 | 负责的工作 | 代码入口 |
|---|---|---|
| CLI 和 Dashboard | 接收任务、展示结果、收集审批 | [main.py](../src/loopforge/main.py)、[dashboard/](../src/loopforge/dashboard/) |
| 工作流草稿 | 将用户目标拆成受支持的步骤，构建并校验工作流 | [planner.py](../src/loopforge/planner.py)、[workflow_api.py](../src/loopforge/workflow_api.py) |
| 时间线与变更记录 | 跟踪动作、核对文件版本并按需回滚 | [timeline.py](../src/loopforge/timeline.py)、[changes.py](../src/loopforge/changes.py) |
| WorkflowEngine | 校验步骤、选择分支、调度通道、合并和续跑 | [workflow.py](../src/loopforge/workflow.py) |
| Workspace | 复制 Git 文件、重放补丁、核对原始内容、写回 | [workspace.py](../src/loopforge/workspace.py) |
| LoopEngine 和策略 | 管理每轮检查、修改、得分和回滚 | [engine.py](../src/loopforge/engine.py)、[strategy/](../src/loopforge/strategy/) |
| 模型和执行环境 | 按模型名选择 API 或 CLI，按配置在宿主机或 Docker 执行检查 | [llm/](../src/loopforge/llm/)、[edit.py](../src/loopforge/strategy/edit.py)、[sandbox.py](../src/loopforge/sandbox.py) |
| 任务和存储 | 进程内调度、Celery 派发和 SQLite 记录 | [worker.py](../src/loopforge/worker.py)、[db.py](../src/loopforge/db.py) |

## 后台服务与运行记录

```bash
# 让终端任务和 Dashboard 使用同一份数据库
export LOOPFORGE_DB="$PWD/loopforge.db"
loopforge serve --host 127.0.0.1 --port 8848
```

在另一个终端激活相同环境，并设置同一个 `LOOPFORGE_DB` 绝对路径。服务启动后可打开 [Dashboard](http://127.0.0.1:8848)、[交互式 API 文档](http://127.0.0.1:8848/docs) 或 [健康检查](http://127.0.0.1:8848/health)。

- SQLite 持久化任务、执行时间线、每轮差异、检查输出片段、token 和失败续跑需要的补丁。内置检查结果通常只保留前 5,000 个字符。数据库可能含有源码和命令输出，请妥善保管。
- Web 任务写入前后的文件正文单独保存在私有目录 `LOOPFORGE_HOME`（默认 `~/.config/loopforge`）下的 `changes-*.sqlite`。记录按任务数据库的绝对路径区分。请保护这份含源码的文件和备份，恢复服务时保持相同的私有目录和任务数据库路径。
- 默认本机使用 asyncio。服务检测到可用 Redis 时，普通免审批后台任务会派发给 Celery。此时还需另开终端启动 `loopforge worker --concurrency 2`，并确保服务与 worker 访问同一个数据库、项目目录和运行环境。
- 网页工作流、演示和需要审批的任务在 API 进程中运行。工作流的 `concurrency` 控制组内并发，与 Celery worker 的并发数相互独立。
- 重启后可查看历史记录。POSIX 系统启动服务时会识别本机原服务进程已退出的未完成网页任务，标为 **运行中断**（`status=failed`、`interrupted=true`）。不自动执行命令或批准补丁。按[恢复说明](#从失败步骤重试)确认后再继续。仅凭状态不会判定 CLI 或 Celery 任务中断。

## MCP Server

**两种接入方向**　工作流中的 `model: codex` 或 `model: claude-code` 由 LoopForge 调用编程助手。这里的 `loopforge mcp` 则让外部助手通过 MCP 发起和观察工作流。两者可以单独使用。

### 启动并配置客户端

1. 安装或更新本项目 `python -m pip install -e .`，然后运行 `loopforge serve --host 127.0.0.1 --port 8848`。API 进程负责执行任务和人工审批，MCP 进程由客户端通过 stdio 启动。
2. 在另一个终端激活同一虚拟环境。从 LoopForge 仓库根目录准备一个只含可信 YAML 的目录。以下示例仅加载无需模型的 Docker 检查，需先[构建沙箱镜像](#docker-检查沙箱)。
3. 在 [成员权限](#首次登录与成员权限) 为下例发放操作员密钥，并在 [项目](#连接-git-项目) 接入目标仓库。**必须在 MCP 进程显式设置 `LOOPFORGE_ACCESS_KEY_FILE`**，指向保存在项目外的私有密钥文件。浏览器登录不会授权 MCP。将下例的仓库和密钥文件路径换成本机的实际绝对路径。

```bash
PROJECT="/path/to/my-project"
CATALOG="$HOME/.config/loopforge/checks"
export LOOPFORGE_ACCESS_KEY_FILE="/absolute/path/operator.key"
mkdir -p "$CATALOG"
cp -n examples/artifacts.yaml "$CATALOG/"
command -v loopforge
loopforge mcp --help
```

**Codex CLI** 可以使用以下命令注册。已有同名配置时先用 `codex mcp get loopforge` 核对。重新打开客户端后即可发现工具。

```bash
codex mcp add loopforge -- env LOOPFORGE_ACCESS_KEY_FILE="$LOOPFORGE_ACCESS_KEY_FILE" "$(command -v loopforge)" mcp \
  --target "$PROJECT" --workflows "$CATALOG" --port 8848 --sandbox
codex mcp get loopforge
```

**Claude Code** 可使用下方 MCP 配置。将各绝对路径替换为本机值并保存到 `loopforge-mcp.json`，通过 `claude --mcp-config /absolute/path/loopforge-mcp.json` 加载。

```json
{
  "mcpServers": {
    "loopforge": {
      "command": "/absolute/path/loopforge/.venv/bin/loopforge",
      "env": {"LOOPFORGE_ACCESS_KEY_FILE": "/absolute/path/operator.key"},
      "args": [
        "mcp", "--target", "/absolute/path/my-project",
        "--workflows", "/absolute/path/trusted-workflows",
        "--port", "8848", "--sandbox"
      ]
    }
  }
}
```

在客户端中可以直接提出下面的请求。

> 用 LoopForge 列出可用工作流，运行一次 artifacts.yaml，查询任务直到结束，再读取 runtime.txt，告诉我任务 ID 和 Python 版本。

预期能在 Dashboard 看到同一任务，状态为 `done`，报告显示容器中的 Python 版本。MCP 工具同时受密钥角色和目录范围限制。多 Agent、重试或取消需要 Owner 权限。仅在完全信任客户端和工具目录时授予此权限。更新 YAML 后重启 MCP 客户端以加载新快照。

### 工具和读取范围

| 工具 | 参数 | 用途 |
|---|---|---|
| `list_workflows` | 无 | 列出启动时加载的 YAML 文件名、步骤、依赖表 `needs` 和沙箱模式 |
| `run_workflow` | `workflow` | 按精确文件名启动，例如 `artifacts.yaml`，返回任务 ID |
| `get_run` | `run_id` | 查看状态、当前步骤、DAG 各节点状态 `nodes`、错误、可重试标记和写回结果 |
| `get_logs` | `run_id`、可选 `offset` | 从第几个已记录轮次开始读取，每页最多 5 轮 |
| `get_artifacts` | `run_id`、可选 `name`、`offset` | 省略名称列出产物，指定名称按字符读取正文 |
| `get_diff` | `run_id`、可选 `offset` | 查看最终差异或最近一次送审差异 |
| `retry_node` | `run_id`、`node` | 仅可重试 `retryable=true` 的失败顶层步骤，名称须与 `current_step` 完全一致，返回新任务 ID |
| `cancel_run` | `run_id`、`confirm: true` | 请求取消活动任务，之后用 `get_run` 确认最终状态 |

正文和差异每页最多 16,000 个字符，`offset` 从 0 开始，读取下一页使用返回值 `next`。支持只读资源模板 `loopforge://runs/{run_id}/artifacts` 和 `loopforge://runs/{run_id}/diff`。

**权限边界**　MCP 连接固定的 `127.0.0.1` 端口，只接受已加载的工作流名称。工具不能传入任意命令、替换项目根目录、增加未跟踪文件或批准写回。读取和控制以项目路径、工作流配置及服务端执行标记为范围，同配置的网页任务也在这个范围内。`--sandbox` 强制目录里的检查使用 Docker，模型调用仍在服务所在机器发起，可能消耗额度。

状态为 `awaiting_approval` 时，由 Owner 登录 [Dashboard](http://127.0.0.1:8848/#tasks) 核对差异并处理。能直接读取访问密钥的客户端还可按该角色调用 HTTP 接口，请按最小权限分配。

## API

网页使用同源的 HttpOnly 会话。脚本从私有 `.key` 文件读取凭据，在请求头传入 `Authorization: Bearer <访问密钥>`。不要把密钥正文写入 URL、命令行参数、代码或日志。未登录或密钥失效返回 401，权限不足或来源不匹配返回 403。浏览器可在登录后打开 [交互式文档](http://127.0.0.1:8848/docs)。

### 从 YAML 创建工作流并查看结果

先启动 `loopforge serve`。下例以 Owner 身份在本机运行 [dag.yaml](../examples/dag.yaml)，只检查语法、统计文件并汇总报告。请先核对命令。在另一个终端进入仓库根目录，激活相同虚拟环境。若使用自定义 `LOOPFORGE_HOME`，请在两个终端中保持一致。

```bash
python - <<'PY'
import os
import time
from pathlib import Path
import httpx

home = Path(os.getenv("LOOPFORGE_HOME") or "~/.config/loopforge").expanduser()
key = (home / "owner.key").read_text().strip()
with httpx.Client(
    base_url="http://127.0.0.1:8848/api/v1/",
    headers={"Authorization": "Bearer " + key},
    timeout=30,
    trust_env=False,
) as client:
    def post(path, data):
        return client.post(path, json=data).raise_for_status().json()

    source = Path("examples/dag.yaml").read_text(encoding="utf-8")
    workflow = post("workflows/import", {"yaml_text": source})
    run = post("workflows/run", {"workflow": workflow, "target": str(Path.cwd())})
    print("Run ID", run["id"])
    for _ in range(300):
        task = client.get("loops/" + run["id"]).raise_for_status().json()
        if task["status"] in {"done", "failed", "cancelled", "awaiting_approval"}:
            print(task["status"], task["config"]["metadata"]["completed"])
            break
        time.sleep(1)
    else:
        print("仍在执行，可凭 Run ID 到 Dashboard 查看")
PY
```

预期最后一行是 `done 4`，表示四个节点全部通过。HTTP 201 只表示任务已创建。查询详情时，`config.metadata.current_step` 表示当前或最后执行的步骤，`completed` 是已通过的顶层步骤数，`published` 表示补丁是否已写回。纯检查任务成功时 `published` 仍为 `false`。DAG 可能同时有多个节点执行，查看 `config.metadata.nodes` 可按名称获取每个节点的状态。

### 从目标生成工作流草稿

所有者向 `POST /api/v1/workflows/plan` 提交目标。以下请求只生成草稿，不创建任务。

```json
{
  "goal": "检查 Python 语法，统计文件数量，汇总报告",
  "mode": "local",
  "language": "zh"
}
```

- `goal` 必填，最多 2,000 个字符。`mode` 必选 `local` 或 `ai`。`language` 可选 `zh`（默认）或 `en`。可用 `model` 指定执行器目录中的模型 ID，省略时按需采用默认模型。
- 可选 `template` 为 `aidlc` 或 `adr`。目标提到 AI-DLC、ADR 或架构决策时也会匹配。响应包含实际 `template`、`mode=local` 和 `tokens=0`。运行阶段的模型用量另计。
- 响应含 `mode`、`model`、编排消耗的 `tokens`、`summary`、`warnings` 和可编辑的 `workflow`。无需模型时 `model` 可为 `null`。AI 请求最多等待 90 秒，超时返回 504，模型请求失败返回 502，目标或生成内容不符合要求时返回 422。失败不会自动切换到本地规则。
- 服务端用预设命令和产物路径组装步骤，默认 `sandbox=true`、`timeout=120`。请检查 `warnings` 和实际命令。修改后可将 `workflow` 对象直接提交到 `POST /api/v1/workflows/validate`。确认要执行后，再把它与 `target` 一起提交给 `POST /api/v1/workflows/run`。

### 评审架构决策

读取 `GET /api/v1/loops/{id}/decision` 获取编号、内容版本 `revision`、状态和已有结论。仅适用于已完成且可核验 `03-adr.md` 的 Web 报告。所有者在核对原文后向同一路径发出 `POST`，提交 `status`（`accepted` 或 `rejected`）、读取到的 `revision` 和 1 到 2,000 字符的非空 `reason`。版本过期或已有结论返回 409，非所有者提交返回 403。若未收到回执，先重新读取原记录。

### 创建单任务

沿用上例的 Owner 鉴权，向 `POST /api/v1/loops` 传入以下结构。换成实际项目的绝对路径，并确保服务进程能使用选定的 CLI。此例会在每轮实际写入前等待审批。

```json
{
  "config": {
    "name": "Fix parser tests",
    "metadata": {"goal": "处理空输入，并保留现有解析接口"},
    "strategy": "fix",
    "target": {"path": "/path/to/my-project"},
    "llm_model": "codex",
    "constraints": {
      "evaluation": "python -m pytest -q -x",
      "max_rounds": 3,
      "threshold": 0.9,
      "timeout_per_round": 120,
      "require_approval": true,
      "sandbox": false
    }
  }
}
```

### 审批接口

Owner 在任务列表找到 `status=awaiting_approval` 且 `review_available=true` 的记录，读取 `GET /api/v1/loops/{id}` 返回的 `pending_review`，核对 `goal`、`diff` 和检查结果。单任务确认本轮修改，工作流确认整份最终补丁。

**URL 中使用任务 ID，请求体中使用本次审批 ID**。向 `POST /api/v1/loops/{id}/review` 发送以下 JSON，将占位值替换为最新的 `pending_review.id`。

```json
{"id": "当前补丁的审批 ID", "approve": true}
```

拒绝时传布尔值 `false`。若 `pending_review.can_rework` 为 `true`，传 `{"id":"本次审批 ID","approve":false,"feedback":"补充空输入处理"}` 可以要求返工。意见最多 2,000 个字符。过期或重复提交返回 HTTP 409，此时重新获取任务详情。批准后继续查询任务状态，直到 `done`、`failed` 或 `cancelled`。批准某一轮后可能还会出现新一轮审批。

### 查询时间线与撤销写入

`GET /api/v1/loops/{id}` 的 `timeline` 是按开始顺序记录的动作数组，旧任务可能为空。每项包含 `kind`、`name`、`round_number`、`status`、`started_at`、`finished_at`、`command`、`detail` 和 `exit_code`。未结束时 `finished_at` 为空字符串，没有退出码时 `exit_code` 为 `null`。轮询详情即可获取进度。

1. 支持[变更对比与回滚](#变更对比与回滚)的任务结束后，工作区成员可以请求 `GET /api/v1/loops/{id}/changes?after_round=0`。`0` 表示回到任务开始前。要保留前几轮，从 `rounds` 选择可用轮次，替换 `after_round` 重新读取对应差异。
2. 核对 `root` 和 `files` 中各项的 `path`、`created`、`diff` 和 `conflict`。仅当 `status=available` 且所有者确认后，向 `POST /api/v1/loops/{id}/rollback` 提交同一次预览返回的 `revision` 和 `after_round`。以下示意回滚整个任务。

```json
{"revision": "替换为本次预览返回的 revision", "after_round": 0}
```

成功返回 `status=rolled_back`、恢复版本和 `rolled_at`。任务列表中 `rolled_back_to` 为 `null` 表示未回滚，`0` 表示已全部撤销，正整数表示保留到对应轮次。原任务执行结果不变。预览返回 `empty` 表示无保存记录，`unchanged` 表示与所选版本一致，`conflict` 表示后续改动阻止回滚。任务尚未结束、版本失效、存在冲突或重复回滚时可能返回 409。先重新读取变更和核对磁盘文件，再决定如何处理。

### 接口速查

| Method | Path | 说明 |
|--------|------|------|
| `GET` | `/`、`/health` | 登录页、健康检查，允许匿名访问 |
| `GET` | `/docs`、`/openapi.json` | 跳转至 `/api/v1/` 下的受保护文档和接口描述 |
| `POST` | `/api/v1/auth/login`、`/api/v1/auth/logout` | 同源网页登录和退出。登录时提交 `key`，支持密钥或一次性票据 |
| `GET` | `/api/v1/auth/me` | 当前成员与角色 |
| `GET` / `POST` | `/api/v1/auth/members` | Owner 列出成员或提交 `name`、`role` 发放成员密钥 |
| `DELETE` | `/api/v1/auth/members/{id}` | 撤销成员密钥与会话 |
| `GET` / `POST` | `/api/v1/projects` | 查看项目，`?brief=true` 跳过状态扫描。新增传 `path` 或 `url`，可附 `name` |
| `PATCH` / `DELETE` | `/api/v1/projects/{id}` | 提交 `name` 改名或断开关联 |
| `GET` / `POST` | `/api/v1/deliveries` | 所有成员可查看，Owner 创建时提交 `project_id`、`title`、`goal`、`criteria` 字符串数组 |
| `GET` | `/api/v1/deliveries/{id}` | 关联任务、阻塞事项、当前验收和历史记录，`eligible` 表示可选证据 |
| `POST` | `/api/v1/deliveries/{id}/runs` | Owner 提交 `loop_id` 关联同仓库 Web 任务 |
| `DELETE` | `/api/v1/deliveries/{id}/runs/{loop_id}` | 解除关联，保留任务与代码 |
| `POST` | `/api/v1/deliveries/{id}/accept` | Owner 按条件顺序提交 `evidence` 数组，每项包含 `loop_id` 与 `note` |
| `POST` | `/api/v1/deliveries/{id}/reopen` | Owner 提交 `reason` 重新打开，保留历史验收 |
| `GET` / `POST` | `/api/v1/knowledge` | 按可选参数 `project_id` 查询。Owner 新建传 `project_id`、`kind`（`rule`、`practice`、`lesson`、`decision`）、`title`、`content`、可选 `tags` 字符串数组和 `source` |
| `GET` | `/api/v1/knowledge/sources?project_id=…` | Owner 查询可用的交付单和 ADR。所有来源绑定时只传 `type`、`id` 和 `revision` 作为 `source` |
| `GET` | `/api/v1/knowledge/documents?project_id=…` | Owner 扫描 Git HEAD，返回提交号、跳过数量及候选章节。保存时使用章节的 `type=document` 和 `revision` |
| `GET` | `/api/v1/knowledge/retrospectives` | Owner 查询复盘草稿，可用 `project_id` 筛选。按 `type=retro` 关联对应工作区知识 |
| `POST` | `/api/v1/knowledge/retrospectives/{key}` | Owner 提交 `project_id`、`revision` 和布尔值 `ignored` 来忽略或恢复草稿 |
| `POST` | `/api/v1/knowledge/advice` | Owner 提交 `project_id` 和 1 至 8,000 字的 `goal`，返回核对数量、推荐、原文对照和冲突总数。不会创建任务 |
| `GET` / `POST` | `/api/v1/knowledge/{id}` | 详情含 `history`、`usages`。Owner 更新时提交原 `version`、`archived` 布尔值、分类、标题、正文、标签和原来源，省略 `project_id`。版本冲突返回 409 |
| `GET` | `/api/v1/loops/{id}/delivery` | 查询所属交付单、来源决策及后续任务 |
| `GET` | `/api/v1/executors` | 执行器、默认模型与密钥来源 |
| `POST` / `DELETE` | `/api/v1/executors/models` | 添加模型传 JSON 字段 `id`，移除时用查询参数 `id` |
| `PUT` / `DELETE` | `/api/v1/executors/default` | 提交 `id` 设为默认，或恢复环境默认值 |
| `PUT` / `DELETE` | `/api/v1/executors/keys/{provider}` | 提交 `key` 保存或移除本地模型密钥，支持 `anthropic`、`deepseek`、`openai` |
| `GET` | `/api/v1/environment` | 版本、默认模型、Git 和 Docker CLI 可见性、`runners` 与 `api_keys` 布尔状态，不返回密钥 |
| `POST` | `/api/v1/loops/preflight` | 请求体同创建任务。返回 `errors`、`warnings` 字符串数组，结构校验失败返回 422。直接调用创建接口不会自动执行预检 |
| `GET` | `/api/v1/workflows/runners` | 检查是否找到两个 CLI |
| `GET` | `/api/v1/workflows/sandbox` | 探测 Docker 和本机镜像，不拉取镜像、不启动容器。`status` 为 `ready`、`missing_cli`、`missing_image`、`invalid_image` 或 `unavailable` |
| `POST` | `/api/v1/workflows/plan` | Owner [从目标生成工作流草稿](#从目标生成工作流草稿)，不启动工作流 |
| `POST` | `/api/v1/workflows/import` | 解析并验证 `yaml_text` |
| `POST` | `/api/v1/workflows/validate` | 校验工作流 JSON 并输出 YAML |
| `POST` | `/api/v1/workflows/run` | 提交 `workflow`、`target` 和可选的 `include`、`resume`。Owner 可另传 `delivery_id`、`source_decision`（含 `loop_id`、`revision`）、`knowledge_refs`（最多 3 个含 `id`、`version` 的对象） |
| `POST` | `/api/v1/demo` | 创建免 Key 演示 |
| `POST` | `/api/v1/loops` | 创建任务 |
| `POST` | `/api/v1/loops/{id}/review` | 批准或拒绝当前补丁 |
| `GET` | `/api/v1/loops` | 任务列表，可传 `?status=failed` 过滤。摘要包含目标路径 `target_path`、沙箱开关 `sandbox`、网页任务类型 `web_kind`、工作流进度 `completed_steps` / `step_count`、重试任务 ID `retried_as` 和中断标记 `interrupted`。`review_available` 表示当前服务持有等待审批的补丁 |
| `GET` | `/api/v1/loops/{id}` | 任务详情，含每轮记录和执行时间线 `timeline` |
| `GET` / `POST` | `/api/v1/loops/{id}/decision` | [查看架构决策或由所有者提交评审结论](#评审架构决策) |
| `GET` | `/api/v1/loops/{id}/changes` | 用 `after_round` 选择恢复版本，[核对变更](#查询时间线与撤销写入) |
| `POST` | `/api/v1/loops/{id}/rollback` | Owner 提交对应预览的 `revision` 和 `after_round` 撤销写入 |
| `POST` | `/api/v1/loops/{id}/pause` | 请求在下一轮或下一顶层步骤前暂停 |
| `POST` | `/api/v1/loops/{id}/resume` | 继续当前服务已暂停的任务 |
| `POST` | `/api/v1/loops/{id}/retry` | Owner 核对后传 `{"confirm":true}`，返回后续任务 `id` 与是否复用 `reused`。详情含 `retry_of`、`retried_as` 关联 |
| `POST` | `/api/v1/loops/{id}/stop` | 停止 |
| `DELETE` | `/api/v1/loops/{id}` | 删除任务及其时间线、评审和变更记录，不撤销文件修改。已关联交付单或作为实施依据的任务返回 409 |
| `GET` | `/api/v1/loops/{id}/events` | Owner 订阅当前服务进程的 SSE 事件流 |
| `POST` | `/api/v1/webhook/github` | 仅供可信、已鉴权的调用方触发已在本地准备好目录的 PR 任务 |
| `GET` | `/api/v1/strategies` | 可用策略列表 |

暂停、恢复和停止面向本服务进程管理的任务。控制请求返回后再次查看任务状态。当前进程未管理该任务时返回 409。运行中的工作流建议轮询任务详情获取进度。

## 常见问题

| 现象 | 先检查什么 | 处理方式 |
|---|---|---|
| 网页或接口返回 401、403 | 核对角色、密钥文件、票据有效期、工作空间和请求来源 | 在服务目录执行 `loopforge open` 重新登录。Operator 需选已登记项目与纯 Docker Check 工作流 |
| MCP 连不上服务或找不到工作流 | 检查 MCP 进程的 `LOOPFORGE_ACCESS_KEY_FILE`、`--port`、项目路径、YAML 语法和服务状态 | `loopforge serve` 需保持运行。工具按文件名调用，更新目录后重启 MCP 进程 |
| `Missing input artifact` | 检查上游步骤的输出名和实际执行的分支 | 用 `loopforge artifacts` 核对已完成产物，确保消费步骤在产生步骤之后 |
| `loopforge: command not found` | 当前终端是否激活了安装时的虚拟环境 | 在仓库根目录执行 `source .venv/bin/activate`，再运行 `loopforge --help` |
| `Use the Git repository root` 或无法读取 HEAD | `git rev-parse --show-toplevel` 和 `git log -1` | 传仓库根目录，确保已有提交。非 Git 目录可使用单任务 |
| 本机测试通过，工作流却找不到文件或依赖 | `git ls-files` 是否列出了需要的文件，服务端是否使用了正确的 Python 环境 | 对未忽略的新文件传 `--include`，依赖安装到服务环境。Docker 依赖要预装在镜像中 |
| 进入 `otherwise` 或条件意外失败 | 展开条件步骤查看退出码 | `1` 表示条件不成立，其他非零退出码会中止。缺失命令、语法错误应先修复 |
| `Parallel agent edits require a merged verify command` | 任一通道或嵌套分支中是否有 Agent | 在并行组设置 `verify`，例如 `python -m pytest -q` |
| `Dependency cycle` 或 `Missing input artifact` | 检查报错列出的节点和依赖方向 | 去掉形成环路的边，确认产物生产者在消费节点的上游，并在 `inputs` 中填写准确路径 |
| `Parallel conflict on …` | 错误列出的文件名和两个通道名 | 将修改同一文件的步骤移入同一通道顺序执行，修改配置后重新运行 |
| `SEARCH must match exactly once` | 模型的搜索片段是否过短、重复或与文件版本不一致 | 缩小目标范围，在 `goal` 里写明要修复的函数和文件，重新生成补丁 |
| `Docker check failed` 或 `Docker CLI unavailable` | `docker version`、镜像标签、输出中的退出码 | 确认服务账号可访问引擎，检查镜像中是否有 `/bin/sh`、`tar`、测试工具和所需依赖 |
| CLI 显示 detected，但模型调用失败 | 运行服务的账号、实际二进制和登录状态 | 在相同环境执行登录状态检查，必要时设置对应的 `_BIN` 变量并重启服务 |
| 看不到终端任务或任务长时间停在 `idle` | CLI、服务和 worker 的 `LOOPFORGE_DB` 是否指向同一文件，Redis 是否可达 | 统一数据库绝对路径。启用了 Redis 的普通后台任务还需启动 Celery worker |
| 访问本地 API 返回 502 | 用 `curl --noproxy 127.0.0.1 http://127.0.0.1:8848/health` 检查直连 | 若直连成功，检查客户端代理配置。上面的 httpx 示例用 `trust_env=False` 直连本机 |
| 审批返回 409 | 任务是否仍在等待、是否混用了两个 ID | 重新获取最新 `pending_review`。服务中断后查看[恢复操作](#从失败步骤重试)，旧审批 ID 失效 |
| `Workflow, model, repository or tracked files changed` | 重试参数、Git HEAD、输入文件及镜像配置是否有变化 | 去掉 `--resume` 重新执行，避免在新版本上重放旧补丁 |

## 策略开发

自定义策略继承 `BaseStrategy`，实现以下四个异步方法。下面展示接口骨架，省略业务逻辑。

```python
from loopforge.strategy.base import BaseStrategy, ActionPlan, ActionResult, EvaluateResult
from loopforge.models import Decision

class MyStrategy(BaseStrategy):
    name = "my-strategy"
    description = "一句话描述"

    async def plan(self, state):
        # 分析现状，返回 ActionPlan（含 filepath/search/replace）
        ...

    async def act(self, plan, state):
        # 执行修改，返回 ActionResult
        ...

    async def evaluate(self, result, state):
        # 跑检查，返回 EvaluateResult（含 score 0-1）
        ...

    async def decide(self, score, history, constraints):
        return Decision.STOP if score >= constraints.threshold else Decision.CONTINUE
```

在插件包的 `pyproject.toml` 中注册入口点。

```toml
[project.entry-points."loopforge.strategies"]
my-strategy = "my_package.strategies:MyStrategy"
```

将插件安装到运行 LoopForge 的 Python 环境后，用 `loopforge strategies` 确认发现结果，再以 `loopforge run --strategy my-strategy` 调用并提供目标和检查命令。基础插件需自行管理执行和评估。当前 YAML 的 Agent 只接受五种内置策略，普通 `BaseStrategy` 插件不能直接使用内置差异审批和 Docker 检查。

## 项目结构

```
src/loopforge/
├── main.py              CLI 入口
├── server.py            FastAPI 服务 + Dashboard 路由
├── access.py            身份认证、成员与会话
├── projects.py          Git 项目登记与 GitHub 浅克隆
├── executors.py         模型目录和密钥配置接口
├── paths.py             私有配置目录与子进程环境
├── planner.py           AI 或本地规则生成工作流草稿
├── lifecycle.py         AI-DLC 和独立 ADR 规划模板
├── decisions.py         提案版本校验与人工评审
├── deliveries.py        项目交付单、决策来源和验收证据
├── knowledge.py         项目知识、来源状态与工作流引用
├── knowledge_advice.py  本地推荐与需求冲突提示
├── knowledge_docs.py    已提交 Markdown 的章节扫描与版本校验
├── retrospectives.py    任务及验收复盘草稿
├── timeline.py          记录执行中的步骤和轮次
├── changes.py           Web 任务写入记录、变更对比和回滚
├── recovery.py          失败与中断后的重试
├── readiness.py         运行环境检查和单任务预检
├── engine.py            核心循环引擎、审批与回滚
├── demo.py              离线示例
├── dag.py               依赖校验、拓扑排序与并发调度
├── workflow.py          条件分支、并行合并、独立评审和失败续跑
├── artifacts.py         节点产物校验、归档与传递
├── context.py           源码筛选和错误行定位
├── mcp_server.py        本地 MCP 工具及资源
├── sandbox.py           Docker 离线检查与容器清理
├── workflow_api.py      可视化编辑器和运行接口
├── workspace.py         Git 文件副本、补丁重放和确认写回
├── worker.py            后台任务管理（asyncio / Celery 双模式）
├── celery_app.py        Celery 应用定义
├── models.py            Pydantic 数据模型
├── db.py                SQLite 持久化层
├── dashboard/
│   ├── index.html       Web 管理界面
│   ├── i18n.js          界面语言与通用提示
│   ├── home.js          工作台项目选择和 Python 快速检查
│   ├── access.js        登录与成员授权
│   ├── projects.js      项目管理
│   ├── executors.js     模型和执行器配置
│   ├── dashboard.js     导航、任务筛选、环境与策略
│   ├── dashboard.css    工作台与任务详情样式
│   ├── composer.js      新建任务与运行前确认
│   ├── composer.css     任务表单样式
│   ├── templates.js     模板中心和工作流草稿预览
│   ├── timeline.js      执行时间线
│   ├── changes.js       变更对比与回滚确认
│   ├── detail.js        审批、差异、每轮记录和重试
│   ├── dag.js           节点布局、连线、缩放和平移
│   ├── dag.css          画布和节点样式
│   ├── workflows.js     可视化编辑器和工作流请求
│   └── workflows.css    工作流布局和样式
├── strategy/
│   ├── base.py          策略抽象基类
│   ├── edit.py          内置策略共用的检查命令与文件补丁
│   ├── registry.py      策略注册与发现
│   └── builtin/         内置策略
│       ├── fix.py
│       ├── optimize.py
│       ├── refactor.py
│       ├── generate.py
│       └── review.py
└── llm/
    ├── settings.py       执行器配置与模型解析
    ├── client.py         多 provider 统一接口
    ├── types.py          共享类型定义
    └── providers/
        ├── cli.py        Codex CLI 和 Claude Code
        ├── claude.py
        ├── openai.py
        ├── deepseek.py
        └── _openai_compatible.py  OpenAI 兼容基类
```

## 开发验证

```bash
python -m pip install -e '.[dev]'
python -m pytest -q
```

安装 Docker 并构建默认沙箱镜像后，测试套件会运行真实容器检查。未安装镜像时自动跳过该部分。CLI 提供商测试使用本地替身，不消耗真实模型额度。需要验证账号和模型返回时，使用允许发送给模型的测试项目运行 [codex-claude.yaml](../examples/codex-claude.yaml)，并核对修复和评审两步的实际记录。

## 设计参考

本项目独立开发。写入前审批、脚本复查和免 Key 演示的交互参考了 [Tencent/LoopForge 的工作流](https://github.com/Tencent/LoopForge/blob/main/README.zh-CN.md)，这里把它们放进每轮单文件修改，保留本地 Python CLI 和 SQLite 的运行方式。

## 下一步

- [ ] GitHub Bot PR 自动评论

## License

MIT
