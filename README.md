<p align="center">
  <h1 align="center">LoopForge</h1>
  <p align="center"><strong>AI-powered Loop Engineering Tool</strong></p>
  <p align="center">
    <img src="https://img.shields.io/badge/version-0.1.0-blue" alt="Version">
    <img src="https://img.shields.io/badge/python-3.10+-green" alt="Python">
    <img src="https://img.shields.io/badge/license-MIT-brightgreen" alt="License">
  </p>
</p>

---

给 LoopForge 一个代码目录和一条检查命令，它会运行检查、提出修改、应用补丁并复查。加上 `--review`，就能在每次写文件之前看到检查结果和完整差异，决定是否继续。

**[免 Key 试跑](#免-key-试跑) · [运行自己的项目](#运行自己的项目) · [可视化工作流](#可视化工作流) · [Codex 和 Claude Code](#codex-和-claude-code) · [隔离工作流](#隔离工作流) · [审批接口](#审批接口)**

![LoopForge 实际运行记录，展示审批结果、代码差异和前后两次检查](docs/dashboard.png)

## 免 Key 试跑

需要 Python 3.10+。在 macOS 或 Linux 终端执行以下命令。

```bash
git clone https://github.com/yuhangwu97/loopforge.git
cd loopforge
python3 -m venv .venv && source .venv/bin/activate
pip install -e .
loopforge demo
```

1. 看第一次检查的结果。示例把加法写成减法，输出 `2 + 3 = -1`，退出码为 1。
2. 核对补丁。输入 `y` 批准把 `return a - b` 改成 `return a + b`。直接回车会拒绝并结束。
3. 批准后再次执行 Python，输出 `2 + 3 = 5`，退出码为 0。

演示只预设了模型回复，文件写入和两次检查都在临时目录中实际执行。结束后清理目录，记录保存在 SQLite。也可以运行 `loopforge serve`，打开 [Dashboard](http://127.0.0.1:8848) 点 **Try demo**。点 **Apply & check** 批准，或点 **Reject & stop** 拒绝。

## 运行自己的项目

在启动目录的 `.env` 配置模型。已有环境变量优先，命令行可用 `--model` 覆盖模型名。

```env
DEEPSEEK_API_KEY=your-key
LOOPFORGE_MODEL=deepseek-chat
```

使用 Claude 或 OpenAI 时，分别设置 `ANTHROPIC_API_KEY` 或 `OPENAI_API_KEY` 和相应模型名。

```bash
loopforge run --strategy fix --target ./my-project --eval "python -m pytest -q" --review
```

- `--target` 指向项目目录，或限定为某个已有文件。检查在该目录或文件所在的目录执行。要让 `generate` 创建新文件，请指定目录。
- `--review` 适用于五种内置策略。省略时自动应用。网页新建任务时可勾选 **Review each diff before writing**。拒绝只终止当前待写入的修改，保留之前已应用的轮次。
- `fix` 初检成功就结束，不调用模型。内置策略只有在检查命令退出码为 0 且达到评分阈值时才标记为完成。命令行成功返回 0，未达标、失败或取消返回 1。
- **运行边界**　检查命令默认在本机执行，可用 `--sandbox` 切换到 Docker。审批只控制模型补丁。首次检查发生在审批之前。仅在可信项目上运行可信命令，避免向模型发送敏感文件。服务没有登录鉴权，`serve` 默认监听 `127.0.0.1`。运行记录包含代码差异和命令输出，请妥善保管数据库。

## 可视化工作流

运行 `loopforge serve` 后打开 [Workflows](http://127.0.0.1:8848/#workflows)。编辑器支持顺序、条件分支和并行步骤，使用和命令行相同的 YAML 格式、隔离副本和检查逻辑。

![工作流编辑器中使用 Codex 修复、pytest 复查、Claude Code 评审](docs/workflows.png)

1. 在 **Load workflow** 选模板。**Repair and review** 包含修复、回归和独立评审。**Local checks** 只执行本地命令。**Parallel Python checks** 在 Docker 内并行检查语法和测试，首次使用前需构建下方镜像。填入运行服务的机器上的 Git 仓库根目录，按项目调整检查命令。
2. 左侧通过 **+ Agent**、**+ Check**、**+ Branch**、**+ Parallel** 和 **+ Review** 增加步骤。拖动或使用箭头调整顺序。独立评审只允许放在最后。右侧可以指定策略、目标、执行器、模型和轮数。
3. **Validate** 校验配置。**Save** 以工作流名称保存在当前浏览器，不保存仓库路径。**YAML** 可以打开文件、编辑、应用或下载配置。配置里请勿写密钥。
4. **Run workflow** 会执行工作流并展开任务记录。失败时用 **Retry failed step** 续跑，或用 **Open in editor** 调整配置后发起新任务。所有步骤通过且有差异时，在任务详情核对最终补丁和评审理由，点 **Apply to project** 写入或 **Reject & stop** 拒绝。停止执行中的工作流可点 **Stop workflow**。

## Codex 和 Claude Code

先在运行 LoopForge 的用户环境安装并登录 [Codex CLI](https://developers.openai.com/codex/noninteractive/) 和 [Claude Code](https://code.claude.com/docs/en/cli-reference)。可只使用其中一个。编辑器底部只检测是否找到命令，登录和服务可用性要通过实际调用确认。

```bash
codex login status
claude auth status
loopforge workflow examples/codex-claude.yaml --target /path/to/project
```

| Executor | YAML 的 `model` 或 `review_model` | 执行方式 |
|---|---|---|
| Codex CLI | `codex` 或 `codex:模型名` | `codex exec`，只读模式，解析 JSONL 最终消息 |
| Claude Code CLI | `claude-code` 或 `claude-code:sonnet` | `claude --print`，关闭内置工具和额外 MCP 服务，解析 JSON 结果 |
| Model API | 例如 `deepseek-chat` | 使用已有的 API 提供商和相应的环境变量 |

在网页选择 CLI 后，**Model** 留空使用该工具的默认模型，需要指定时只填模型名。单任务也支持 `loopforge run --strategy fix --target ./my-project --eval "python -m pytest -q" --model codex --review`。内置 `fix` 策略会先跑检查，通过时跳过模型调用。

CLI 在空临时目录运行，通过标准输入接收提示、源码片段与检查输出，评审只接收最终差异。LoopForge 解析模型给出的单文件替换方案，负责实际写入和复查。请确保项目内容允许提交给所选模型服务，调用可能使用订阅额度或产生费用。CLI 失败、超时或输出格式异常会中止步骤，不会自动切换到其他模型。

启动服务前可设置 `LOOPFORGE_CODEX_BIN` 和 `LOOPFORGE_CLAUDE_BIN` 指向可执行文件。默认依次查找当前 Python 环境的 `bin` 目录和 `PATH`。每次 CLI 调用默认限时 300 秒，可用 `LOOPFORGE_CLI_TIMEOUT` 调整，与 YAML 中的命令超时分开。

## 隔离工作流

如果你希望在完整测试和独立评审都通过后再决定是否写回项目，使用 `loopforge workflow`。它按 YAML 定义的路径执行，最后展示合并后的差异。直接回车拒绝写回。没有差异时跳过评审与写回。普通的 `loopforge run` 仍在目标路径直接操作。

### 先跑免 Key 检查

在本仓库根目录激活虚拟环境后执行。示例只在临时副本中编译 Python 和运行核心测试。

```bash
pip install -e '.[dev]'
loopforge workflow examples/check.yaml --validate
loopforge workflow examples/check.yaml --target .
```

`--validate` 只检查配置格式和步骤顺序，不执行命令、不连接模型。默认只复制已跟踪文件的当前内容，包括未提交的修改。新源码尚未被 Git 跟踪时，按仓库相对路径逐个添加 `--include`。文件已跟踪时可省略，Git 忽略的未跟踪文件、目录和通配符不予接受。

### 修复、复查和独立评审

[完整示例](examples/repair.yaml) 使用 DeepSeek 修复失败测试，再运行全量 pytest，最后由一个新的模型会话只读评审总差异。按实际项目调整命令和模型，并在启动目录配置相应的 API Key。

```yaml
version: 1
name: Python repair
timeout: 300
steps:
  - name: Repair failing tests
    strategy: fix
    evaluation: PYTHONPATH=src python -m pytest -q -x
    max_rounds: 5
    model: deepseek-chat
  - name: Test the full suite
    command: PYTHONPATH=src python -m pytest -q
  - name: Inspect final patch
    review_model: gpt-4o
```

```bash
loopforge workflow examples/repair.yaml --target /path/to/project
```

| 步骤 | 行为 |
|---|---|
| `strategy` 和 `evaluation` | 使用任一内置策略迭代，支持 `max_rounds`、`threshold` 和 `model`。达标后才进入下一步 |
| `command` | 运行一条 shell 命令，非零退出码将终止工作流。顶层 `timeout` 是每条检查命令的超时秒数 |
| `review_model` | 可选，必须排在最后。模型只能返回结论和理由。拒绝、格式错误、调用失败都会阻止写回 |

### 条件分支和并行

![工作流编辑器里的并行检查和 Docker 选项](docs/parallel.png)

在 **+ Branch** 中填写 `condition`，点击 **Then** 或 **Otherwise** 编辑对应路径。条件命令退出码为 0 时运行 `then`，为 1 时运行 `otherwise`，其他退出码会让工作流失败。可以留空或省略 `otherwise`，该路径会跳过分支。每条路径结束后继续下一步。

在 **+ Parallel** 中用 **Edit steps** 编辑每条通道，用 **← Back** 返回。每组允许 2 至 8 条通道，`concurrency` 默认 2，可设为 1 至 8。通道内按顺序执行，可以有条件分支。允许分支内并行，禁止在并行通道里再开并行组。独立评审仅允许在最外层末尾。

- 所有通道使用相同的起始版本和各自的临时副本。任一通道失败会取消其余任务。成功后按声明顺序合并补丁，两条通道编辑同一文件会终止整组，即使修改位于不同行。
- 只要通道中包含 Agent，就必须配置 **Verify after merge**（`verify`），在合并后的副本上复查。所有检查通过后，有差异的工作流仍需最终确认。
- [并行检查示例](examples/parallel.yaml) 无需模型。[并行修复示例](examples/parallel-repair.yaml) 同时运行 Codex 和编译检查，合并后跑 pytest，再由 Claude Code 评审。两个示例都面向有 pytest 测试的 Python 项目。

### Docker 检查沙箱

先在安装了 Docker CLI 且引擎已启动的机器上，从本仓库根目录构建一次本地镜像。

```bash
docker build -t loopforge-sandbox:local sandbox
loopforge workflow examples/parallel.yaml --target /path/to/python-project
loopforge workflow examples/parallel-repair.yaml --target /path/to/python-project
```

在网页将 **Run checks in** 设为 **Docker sandbox**，或在 YAML 顶层设 `sandbox: true`。命令行的 `workflow --sandbox` 可强制开启。单任务可勾选 **Run checks in Docker**，或使用 `loopforge run --sandbox`。旧配置默认继续使用宿主机。镜像缺失、Docker 不可用、检查超时都会失败，不自动拉取镜像或降级到本机。

每条条件、检查、内置策略的初检和复查、合并验证都使用新容器。容器无外网，以 UID 65534 运行，根文件系统只读，限制为 1 CPU、512 MiB 内存、128 个进程和 256 MiB 的临时目录。命令在 `/tmp/work` 执行，输入通过标准输入传入源码归档，不挂载宿主项目或 Docker 套接字。容器内文件变化会丢弃。源码上限 160 MiB，单次检查输出上限 2 MiB。超时和取消会触发清理。

工作流发送当前步骤副本。单任务指定文件时仅发送该文件，指定目录时会包含未跟踪的普通文件。归档跳过符号链接、`.git`、`.env*`、常见虚拟环境、`node_modules` 和默认运行数据库。请事先移除其他敏感文件。**沙箱只隔离检查命令**。模型 API、Codex、Claude Code 和补丁处理仍运行在宿主机，选用模型时仍需确认源码可以发给相应服务。

默认镜像提供 Python 3.12、pytest 和 pytest-asyncio。需要其他依赖时，提前构建包含依赖、`/bin/sh` 和 `tar` 的可信本地镜像，在启动 CLI、服务或 worker 前设置 `LOOPFORGE_SANDBOX_IMAGE`。镜像应支持非特权用户运行。

### 从失败步骤重试

失败时终端会打印任务 ID，将它填入下面的 `RUN_ID`。在相同启动目录、同一数据库下，给原命令追加 `--resume` 和任务 ID。

```bash
RUN_ID='替换为失败任务的 ID'
loopforge workflow examples/repair.yaml --target /path/to/project --resume "$RUN_ID"
```

新任务重放已完成步骤的补丁，从失败的顶层步骤开头重新执行。分支会重新判断，并行组会全部重跑，组内已经成功的模型调用也可能再次计费。保留原任务记录。工作流配置、模型、项目路径、Git HEAD、输入文件内容或权限变化时需重新运行。仅支持正常记录了步骤失败的任务，不能恢复进程崩溃、人工取消或写回冲突。使用相同数据库启动 `loopforge serve` 可查看进度、每轮检查结果、最终差异及写回状态。从终端发起的任务在原终端确认，从网页发起的任务在任务详情确认。

### 工作区边界

- 目标需为已有提交的 Git 仓库根目录。目前仅支持普通文件。遇到符号链接、子模块、缺失的跟踪文件或未解决的合并冲突会停止。
- 每一步使用新的临时副本，只重放此前保留的代码补丁。检查脚本生成的缓存和日志不会写回，宿主机检查直接改动受检源码会让该步骤失败。原仓库的 `.git` 和未跟踪的依赖目录不会复制。请在启动前激活依赖环境。
- 写回前重新核对原项目。已存在的未跟踪文件不会被新文件覆盖。多文件写回若中途失败，会尝试逐一撤销已写入的文件，并报告回滚冲突。整个流程不执行 Git 暂存、提交或推送。
- 使用宿主机检查时，临时副本只隔离工作文件。命令仍继承本机环境变量和系统权限，绝对路径、网络访问和外部服务操作不受限制。仅运行可信 YAML 和项目。运行数据库保存命令输出、差异以及失败续跑所需的替换片段。

## 它能做什么

### 自动修复

给定一个测试命令，LoopForge 反复运行测试、分析报错、定位并修改代码、再运行测试，直到全部通过。

适用场景：
- 修 bug：`pytest` 红了，让它自己改到绿
- 修 lint：`ruff check` 报了一堆，让它逐条清掉
- 修类型：`mypy` 报了类型错误，让它一个个改

### 性能优化

给定一个 benchmark 命令，LoopForge 先跑一次建立 baseline，然后每轮找瓶颈、改代码、再跑分。分数对比 baseline 计算提升幅度，提升不够就换方向。

适用场景：
- 某个函数慢了，写个 benchmark 脚本让它自己优化
- 数据库查询 N+1 问题，给个性能测试让它改

### 代码重构

给定质量检查命令（如复杂度分析 + 测试），LoopForge 分析代码结构、重构、跑测试确保行为不变。复杂度下降且测试全过才算有效。

适用场景：
- 老代码逻辑纠缠，让它拆成小函数
- 重复代码太多，让它提取公共逻辑

### 任务管理与可观测性

每个任务从创建到完成，每一轮的计划、动作、得分、决策都有完整记录。任务持久化在 SQLite 中，服务重启不丢失。

### 多种运行模式

| 模式 | 命令 | 说明 |
|------|------|------|
| 一次性 | `loopforge run` | 本地跑完出结果 |
| 隔离工作流 | `loopforge workflow` | YAML 多步检查、独立评审和最终写回确认 |
| 后台服务 | `loopforge serve` | API + Dashboard，长期运行 |
| 分布式 | `loopforge serve` + `loopforge worker` | Redis + Celery，多 worker 并行 |

### Web Dashboard

内置 Web 管理界面：创建任务、查看进度、展开每轮详情、实时状态更新。运行中的任务通过 SSE 推送状态变更。

### 多模型支持

Claude、OpenAI、DeepSeek 均已接入。设置环境变量即可切换，调用方无需关心底层 provider 差异。

## 工作原理

LoopForge 的核心是一个四阶段状态机，每轮走一遍：

```
                  ┌──────────┐
                  │   IDLE   │
                  └────┬─────┘
                       │
            ┌──────────▼──────────┐
            │       PLAN          │
            │  运行检查命令        │
            │  LLM 分析输出        │
            │  生成 SEARCH/REPLACE │
            └──────────┬──────────┘
                       │
            ┌──────────▼──────────┐
            │        ACT          │
            │  核对差异，可选审批   │
            │  执行代码修改        │
            └──────────┬──────────┘
                       │
            ┌──────────▼──────────┐
            │     EVALUATE        │
            │  重新运行检查命令     │
            │  计算得分（0-1）     │
            └──────────┬──────────┘
                       │
            ┌──────────▼──────────┐
            │      DECIDE         │
            │                      │
            │  score ≥ threshold → DONE
            │  改坏了 → BACKTRACK   │
            │  没达标 → CONTINUE    │
            └──────────────────────┘
```

关键设计：

- **精确修改**　已有文件必须唯一匹配 SEARCH。补丁超出目标范围、匹配不唯一、审批期间原文件内容变化时停止写入。
- **按文件回滚**　内置策略只保留本轮目标文件的原始字节。检查由通过变为失败、复查超时、性能或复杂度指标退步，或策略决定回滚时，恢复该文件或移除本轮新文件。如果文件又被改动，停止并报告冲突。命令自身产生的副作用不在回滚范围内。初检和复查都失败时，未触发回滚的部分修改可能保留。
- **运行记录**　每轮保存差异、审批结论、检查退出码和输出（前 5000 个字符），以及本轮消耗的 token。
- **一轮一次 LLM 调用**：Plan 阶段 LLM 直接在回复里带上 SEARCH/REPLACE 块，Act 阶段直接改文件，不需要二次调用
- **可暂停/恢复/取消**：运行中的任务支持运行时控制

## 架构

```
请求入口: CLI / REST API / Dashboard
                │
     ┌──────────┴──────────┐
     │    Loop Engine       │
     │  - 四阶段状态机       │
     │  - 快照与回滚         │
     │  - SSE 事件发射       │
     └──────────┬──────────┘
                │
   ┌────────────┼────────────┐
   │            │            │
   ▼            ▼            ▼
Strategy    LLM Client     Database
- fix       - Claude       - SQLite
- optimize  - OpenAI       - loops 表
- refactor  - DeepSeek     - rounds 表
- generate  (统一接口)      (WAL 模式)
- review
```

- **Strategy 插件系统**：每个策略实现 `plan()`、`act()`、`evaluate()`、`decide()` 四个方法。通过 `pyproject.toml` 的 entry point 注册，pip 安装即可用
- **LLM Client**：统一接口，根据 model 名自动路由。OpenAI 和 DeepSeek 共用基类，消除重复代码
- **Worker**：双模式后台执行。普通任务检测到 Redis 后使用 Celery。需要审批的任务始终在单个 API 进程中运行

## 审批接口

创建任务时设置 `config.constraints.require_approval` 为 `true`。状态变为 `awaiting_approval` 时，从任务详情读取 `pending_review`，核对 `diff`、`baseline_output` 和 `baseline_exit_code`。向 `POST /api/v1/loops/{id}/review` 提交以下 JSON，把 `id` 换成本轮的 `pending_review.id`。

```json
{"id": "当前补丁的审批 ID", "approve": true}
```

拒绝时传 `false`。过期或重复提交返回 HTTP 409。可以刷新网页后继续审批。等待中的审批仅在当前进程有效，服务重启后需重新发起任务。已结束的轮次可以在任务详情的 `rounds` 查看。

## API

| Method | Path | 说明 |
|--------|------|------|
| `GET` | `/` | Dashboard |
| `GET` | `/api/v1/workflows/runners` | 检查是否找到两个 CLI |
| `POST` | `/api/v1/workflows/import` | 解析并验证 `yaml_text` |
| `POST` | `/api/v1/workflows/validate` | 校验工作流 JSON 并输出 YAML |
| `POST` | `/api/v1/workflows/run` | 提交 `workflow`、`target` 和可选的 `include`、`resume` |
| `POST` | `/api/v1/demo` | 创建免 Key 演示 |
| `POST` | `/api/v1/loops` | 创建任务 |
| `POST` | `/api/v1/loops/{id}/review` | 批准或拒绝当前补丁 |
| `GET` | `/api/v1/loops` | 任务列表 |
| `GET` | `/api/v1/loops/{id}` | 任务详情（含每轮记录） |
| `POST` | `/api/v1/loops/{id}/pause` | 暂停 |
| `POST` | `/api/v1/loops/{id}/resume` | 恢复 |
| `POST` | `/api/v1/loops/{id}/stop` | 停止 |
| `DELETE` | `/api/v1/loops/{id}` | 删除 |
| `GET` | `/api/v1/loops/{id}/events` | SSE 实时事件流 |
| `GET` | `/api/v1/strategies` | 可用策略列表 |

创建任务示例：

```json
{
    "config": {
        "name": "fix-auth-bug",
        "strategy": "fix",
        "target": { "path": "./my-project", "language": "python" },
        "constraints": {
            "max_rounds": 10,
            "max_tokens_per_round": 50000,
            "evaluation": "pytest tests/ -v",
            "threshold": 0.9,
            "timeout_per_round": 300,
            "sandbox": false
        },
        "llm_model": "deepseek-chat"
    }
}
```

## 策略开发

自定义策略只需继承 `BaseStrategy`：

```python
from loopforge.strategy.base import BaseStrategy, ActionPlan, ActionResult, EvaluateResult
from loopforge.models import Decision, Constraints, RoundResult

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
        # 返回 Decision.CONTINUE / STOP / BACKTRACK / CHANGE_STRATEGY
        ...
```

在 `pyproject.toml` 中注册：

```toml
[project.entry-points."loopforge.strategies"]
my-strategy = "my_package.strategies:MyStrategy"
```

## 项目结构

```
src/loopforge/
├── main.py              CLI 入口
├── server.py            FastAPI 服务 + Dashboard 路由
├── engine.py            核心循环引擎、审批与回滚
├── demo.py              离线示例
├── workflow.py          条件分支、并行合并、独立评审和失败续跑
├── sandbox.py           Docker 离线检查与容器清理
├── workflow_api.py      可视化编辑器和运行接口
├── workspace.py         Git 文件副本、补丁重放和确认写回
├── worker.py            后台任务管理（asyncio / Celery 双模式）
├── celery_app.py        Celery 应用定义
├── models.py            Pydantic 数据模型
├── db.py                SQLite 持久化层
├── dashboard/
│   └── index.html       Web 管理界面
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
pip install -e '.[dev]'
python -m pytest -q
```

安装 Docker 并构建上述沙箱镜像后，测试套件也会运行真实容器检查。未安装镜像时自动跳过该部分。

## 设计参考

本项目独立开发。写入前审批、脚本复查和免 Key 演示的交互参考了 [Tencent/LoopForge 的工作流](https://github.com/Tencent/LoopForge/blob/main/README.zh-CN.md)，这里把它们放进每轮单文件修改，保留本地 Python CLI 和 SQLite 的运行方式。

## 下一步

- [ ] GitHub Bot PR 自动评论

## License

MIT
