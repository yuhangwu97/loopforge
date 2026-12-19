<p align="center">
  <a href="https://yuhangwu97.github.io/loopforge/"><img src="docs/site/loopforge.svg" width="100%" alt="LoopForge · AI 写代码，你把关每次交付。"></a>
</p>

<p align="center">
  <strong>本地 AI 研发交付工作台</strong><br>
  <sub>Run coding agents on a copy of your repo. Review the diff. Verify what ships.</sub>
</p>

<p align="center">
  <a href="https://yuhangwu97.github.io/loopforge/"><strong>在线体验 · Live demo</strong></a>　·　
  <a href="#免-key-试跑">本机试跑</a>　·　
  <a href="docs/guide.zh-CN.md">使用手册</a>　·　
  <a href="examples">工作流示例</a>　·　
  <a href="docs/guide.zh-CN.md#mcp-server">MCP</a>　·　
  <a href="docs/guide.zh-CN.md#api">API</a>
</p>

**AI 修好了一个问题。你怎么知道它没顺手改掉老用户还在用的功能？**

LoopForge 把 Codex、Claude Code 和你已有的 Git 仓库接在一起。工作流先在副本里改代码，跑完你指定的检查，再把补丁交给你。你可以拒绝写回，也可以批准修改，按需求逐条核对结果。

- **动手前，找到旧约定。** 输入需求，对照仓库规范和架构决策，看到可能冲突的原句。
- **写回前，看清改了什么。** 在同一张交付单里查看方案、运行记录、检查结果和代码差异。
- **交付后，保留判断依据。** 每条验收条件都能关联证据。用 LoopForge 回滚关联改动后，原验收会提示复核。

## 免 Key 试跑

想先看看审批怎么用？[在网页里试一次批准或拒绝](https://yuhangwu97.github.io/loopforge/#demo)。这是模拟演示，不会改动你的文件。

要在本机看一次真实的文件修改，准备好 Git 和 Python 3.10+，在 macOS 或 Linux 终端执行以下命令。无需配置模型、Docker 或 Redis。

```bash
git clone https://github.com/yuhangwu97/loopforge.git
cd loopforge
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e .
loopforge demo
```

第一次检查会得到 `2 + 3 = -1`。LoopForge 会停下来等你审阅这行改动。

```diff
 def add(a, b):
-    return a - b
+    return a + b
```

输入 `y` 并回车，复查应得到 **`2 + 3 = 5`**。直接回车会拒绝修改。演示的模型回复是预设的，文件修改和检查都在临时目录真实执行，结束后清理临时文件。

**打开网页工作台**　在当前终端执行 `loopforge serve`，另开终端进入同一目录，执行 `.venv/bin/loopforge open`。macOS 也可以在安装后双击 [LoopForge.command](LoopForge.command)。[登录与权限说明](docs/guide.zh-CN.md#首次登录与成员权限)

## 一个旧渠道名，能直接删吗？

团队打算把发布渠道统一成 `draft`。新代码可以很快写好，但旧客户端还会上传 `preview-v1`。如果直接删掉别名，谁会受影响？

在 **项目知识 → 需求核对** 输入计划，LoopForge 会把需求和已确认的规则并排展示。下图来自本机演练项目 Harbor，三个可能的冲突分别涉及旧客户端、大小写和报表权限。

[![需求核对实拍。三处冲突均可查看对应的知识原文和版本](docs/knowledge-check-zh.png)](docs/knowledge-check-zh.png)

| 接下来要决定什么 | 在 LoopForge 里怎么做 |
| --- | --- |
| 旧客户端怎么办？ | [起草 ADR](docs/guide.zh-CN.md#ai-dlc-与-adr)，比较移除别名和保留映射的影响，记录采纳理由。跨阶段需求可选 AI-DLC 五步规划。 |
| 哪些结果才算通过？ | [新建交付单](docs/guide.zh-CN.md#按需求跟踪交付)，分别验证旧别名可用、输出统一小写、历史值不变。每一项都填入实际结果。 |
| 下一次谁还记得原因？ | [整理项目知识](docs/project-knowledge.zh-CN.md)，写清移除映射前要核对的客户端范围。下次修改时，仍能回查原始决策和引用版本。 |

<details>
<summary><strong>看更多实拍 · 模板中心、回滚复核、知识版本对照</strong></summary>

**从模板起草工作流**

![模板中心，包含 AI-DLC、ADR、项目体检和实施需求](docs/templates-zh.png)

**回滚关联改动后，交付单保留原始证据并提醒复核**

![交付单复核](docs/delivery-zh.png)

**查看哪些任务使用过旧版约定**

![知识引用历史和版本对比](docs/knowledge-zh.png)

</details>

## 连接 Git 项目

在工作台点 **接入项目**，选择本地 Git 根目录或公开 GitHub 仓库。先用[项目体检](docs/guide.zh-CN.md#python-快速检查)熟悉检查流程，或[配置模型](docs/guide.zh-CN.md#模型与执行器配置)，从一个小改动开始。也可以继续使用 [CLI](docs/guide.zh-CN.md#运行自己的项目)、[YAML](docs/guide.zh-CN.md#隔离工作流) 或 [MCP](docs/guide.zh-CN.md#mcp-server)。

> [!IMPORTANT]
> 工作流在副本中准备补丁。单任务可直接修改目标，`loopforge run` 默认自动写入，添加 `--review` 可逐轮审批。检查命令可能先于审批执行，请只用可信的命令和 YAML。需要隔离检查时使用 [Docker 沙箱](docs/guide.zh-CN.md#docker-检查沙箱)。

项目记录保存在本机。知识核对基于关键词和规则，可能漏报或误报。运行模型步骤会按配置发送目标、相关上下文和选中的知识，请先检查敏感信息。

### 工作流引用规则

禁止自动引用项目知识。工作流模板禁止保存项目知识引用。运行时最多勾选同一项目的三条有效知识。来源需要复核时，先核对最新证据，再保存新版本。详见[项目知识手册](docs/project-knowledge.zh-CN.md)。

## 关于项目

面向个人开发者和小团队，采用 Python、FastAPI 和 SQLite，提供中英文工作台。项目独立开发，与腾讯同名项目无隶属关系。参见[产品定位与设计取舍](docs/product-positioning.zh-CN.md)和[开发指南](docs/guide.zh-CN.md#开发验证)。

**MIT** · [反馈问题](https://github.com/yuhangwu97/loopforge/issues) · [常见问题](docs/guide.zh-CN.md#常见问题)
