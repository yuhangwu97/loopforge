// Translate only the static shell during bootstrap. Never rewrite repository or model content.
const inChinese = (() => {
  try { return localStorage.getItem('loopforge.language') !== 'en'; }
  catch { return true; }
})();
const t = (zh, en) => inChinese ? zh : en;
const roleName = role => ({owner:t('所有者','Owner'), operator:t('操作员','Operator'), viewer:t('查看者','Viewer')})[role] || role;
function strategyLabel(name) {
  const labels = {fix:'修复问题', generate:'实现需求', review:'审查代码', refactor:'重构代码', optimize:'性能优化', workflow:'工作流'};
  return inChinese && Object.hasOwn(labels,name) ? labels[name] : name;
}
function strategyHelp(name) {
  const info = {
    fix:t('先运行检查。通过就结束，失败时才请模型修复。','Run the check first. Only ask the model to fix failures.'),
    generate:t('按目标生成代码，用检查命令验证结果。','Implement the goal and verify the result with your command.'),
    review:t('查找代码问题，也可能提出文件修改，请保留写入前审批。','Find issues and propose edits. Keep approval enabled to review changes.'),
    refactor:t('保持行为不变，使用检查结果衡量重构效果。','Refactor while preserving behavior. Measure the result with your check.'),
    optimize:t('围绕可测量的指标改进性能。','Optimize against a measurable performance metric.')
  };
  return Object.hasOwn(info,name) ? info[name] : '';
}
const shellLabels = {
  'Sign in to your workspace':'登录工作区',
  'Choose your private key file or enter the access key provided by the workspace owner.':'选择本机密钥文件，或输入工作区所有者发给你的访问密钥。',
  'Choose a key file':'选择密钥文件', 'Access key':'访问密钥','Sign in':'登录',
  'On the server?':'在本机使用？','Run':'在项目目录执行',
  'from the same directory as the server to sign in once. Your local owner file defaults to':'即可登录。所有者密钥默认保存在',
  'Main navigation':'主导航','Workspace':'工作区','Tasks':'工作台','Projects':'项目','Templates':'模板中心','Workflows':'工作流',
  'Agents':'智能体角色','Strategies':'任务类型','Settings':'设置','Executors':'模型与执行器','Access':'成员权限',
  'Environment':'运行环境','Documentation':'使用文档','View server environment':'查看运行环境','Server':'本机服务',
  'Connecting…':'正在连接…','Close navigation':'关闭导航','Toggle navigation':'展开或收起导航',
  'Sign out':'退出','Refresh':'刷新','Can’t reach LoopForge. Showing the last update.':'暂时无法连接 LoopForge，页面保留了上次的结果。',
  'Try again':'重新连接','Workspace access':'成员权限','All members can read this workspace’s projects, run history, artifacts and diffs.':'所有成员都可以查看此工作区的项目、运行记录、输出文件和代码差异。',
  'Owner':'所有者','Operator':'操作员','Viewer':'查看者',
  'Manage settings and projects, run trusted host commands, approve changes and retry tasks.':'管理工作区和项目，执行可信的本机命令，审批修改并重试任务。',
  'Run Docker Check steps on connected projects. No model calls, host commands or write-back.':'仅能在已接入项目上运行 Docker 检查。不能调用模型、执行本机命令或写回项目。',
  'Inspect projects and results. Cannot run tasks, approve changes or manage the workspace.':'查看项目、运行结果和差异。不能启动任务、审批或更改工作区设置。',
  'Members':'工作区成员','Member name':'成员名称','Member role':'成员角色','Issue key':'发放密钥',
  'Each key downloads once. Share it privately. Revoking a key ends its sessions and blocks future requests.':'密钥文件仅下载一次，请私下交付给本人。撤销后，该成员的所有会话立即失效。',
  'Deliveries':'交付单','Project knowledge':'项目知识','Current project':'当前项目','All projects':'全部项目','Project scope':'项目范围',
  'Task dashboard':'任务工作台','Try demo':'体验审批流程','Add project':'接入项目','Loading projects…':'正在读取项目…',
  'Loading tasks…':'正在读取任务…','Task history':'任务记录','Search tasks, projects or IDs':'搜索任务、项目或 ID','Search tasks':'搜索任务',
  'Filter strategy':'筛选任务类型','Filter tasks by status':'按状态筛选任务','More statuses':'更多状态','Task':'任务','Status':'状态','Progress':'进度',
  'Check environment':'检查环境','Created':'创建时间','No tasks match your filters.':'没有符合条件的任务。','Clear filters':'清除筛选',
  'Previous':'上一页','Next':'下一页','Choose how a task plans changes and evaluates each round.':'选择任务类型，了解模型如何修改文件和验证结果。',
  'Tools and model settings on the LoopForge server.':'查看服务所在机器的命令与模型配置。','Check again':'重新检查',
  'Agent roles':'智能体角色','Back to workflow':'返回工作流','+ New role':'+ 新建角色','Available roles':'可用角色','Edit role':'编辑角色',
  'Role ID':'角色 ID','Executor or API model':'执行器或 API 模型','Role instructions':'角色指令','Source paths or patterns':'文件路径或匹配规则',
  'One path per line. Leave blank for automatic selection. Independent reviewers receive the patch and selected artifacts only.':'每行一个路径，留空时自动选择。独立评审仅能看到补丁和选中的输出文件。',
  'Save role':'保存角色','Duplicate':'复制','Remove':'移除',
  'Saved in this browser. Choosing a role copies its settings into the workflow. Editing a role used here updates this workflow only and preserves other saved workflows.':'角色保存在此浏览器。选用角色时会复制其配置，后续编辑只影响当前工作流，已保存的其他工作流保持不变。',
  'Workflow editor':'工作流编辑器','Load workflow':'加载工作流','Save':'保存','Validate':'校验','Run workflow':'运行工作流',
  'Operators can run Docker Check steps on registered projects only. Use up to 20 steps and 300 seconds per step.':'操作员仅可对已接入项目执行 Docker 检查，最多 20 步，每步最长 300 秒。',
  'Saved project':'已接入项目','Workflow name':'工作流名称','Git repository root':'Git 仓库根目录','Run checks in':'检查环境',
  'Host shell':'本机终端','Docker sandbox':'Docker 沙箱','Timeout (s)':'超时（秒）','Include untracked files':'包含未跟踪的文件',
  'One repository-relative path per line':'每行一个仓库相对路径','Send rejected patches back to':'退回补丁给','Max reworks':'最多返工次数',
  'Canvas':'画布','List':'列表','Undo':'撤销','Redo':'重做','Expand canvas':'展开画布','Auto layout':'自动布局',
  'Concurrency':'并发数','DAG concurrency':'工作流并发数','← Back':'← 返回','Execution order':'执行顺序','Workflow graph':'工作流图',
  'Zoom out':'缩小','Reset zoom':'还原缩放','Zoom in':'放大','Fit graph':'适配画布','Fit':'适配',
  '+ Agent':'+ 智能体','+ Report':'+ 报告','+ Check':'+ 检查','+ Branch':'+ 分支','+ Parallel':'+ 并行','+ Review':'+ 评审',
  'Approve final diff':'审批最终差异','When files change':'仅在有变更时','Remove node':'移除节点','Workflow YAML':'工作流 YAML',
  'Close YAML':'关闭 YAML','Open file':'打开文件','Download':'下载','Apply YAML':'应用 YAML'
};
function localizeShell() {
  document.documentElement.lang = t('zh-CN','en');
  if (inChinese) {
    function translated(value) {
      const key = value.trim();
      return Object.hasOwn(shellLabels,key) ? value.replace(key,shellLabels[key]) : value;
    }
    for (const el of document.querySelectorAll('#workspace, #workspace *, #signin, #signin *')) {
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) child.data = translated(child.data);
      }
      for (const attr of ['title','aria-label','placeholder']) {
        if (el.hasAttribute(attr)) el.setAttribute(attr,translated(el.getAttribute(attr)));
      }
    }
  }
  for (const button of document.querySelectorAll('[data-lang-switch]')) {
    button.textContent = t('English','中文');
    button.title = t('Switch to English','切换到中文');
    button.onclick = () => {
      if (window.sessionRole && workflowEditor.hasUnsavedChanges() &&
          !confirm(t('切换语言会重新载入页面，未保存的编辑将丢失。继续切换？','Reload and discard unsaved edits to change language?'))) return;
      try { localStorage.setItem('loopforge.language',t('en','zh')); }
      catch { alert(t('请允许浏览器保存语言偏好。','Enable local storage to change language.')); return; }
      location.reload();
    };
  }
}
localizeShell();

function apiError(detail,status) {
  if (typeof detail !== 'string') return t('请求失败','Request failed') + ' (' + status + ')';
  const messages = {
    'Invalid key or expired sign-in link.':'密钥无效或登录链接已过期，请重新选择密钥或再次执行 loopforge open。',
    'Invalid access key.':'访问密钥无效，请核对后重试。',
    'Sign in to LoopForge.':'请重新登录 LoopForge。',
    'This name is already in use.':'该名称已被使用，请换一个名称。',
    'This action requires the workspace owner.':'当前操作需要工作区所有者权限。',
    'The project has been disconnected.':'该项目已断开，已保留历史记录。',
    'The project directory changed.':'项目目录已变化，请核对项目身份。',
    'Delivery not found.':'交付单不存在，请返回列表。',
    'Knowledge entry not found.':'知识条目不存在，请刷新后核对。',
    'Select each knowledge entry once.':'请勿重复引用同一条知识。',
    'Refresh and select current knowledge from this project.':'所选知识已更新、失效或属于其他项目。请刷新知识列表后重新选择。',
    'The original source cannot be removed or replaced.':'请保留创建时关联的来源。',
    'Archive the original source version.':'归档时请保留原始来源版本。',
    'Reconnect the original project before editing knowledge.':'原项目已断开，暂时不能编辑知识。',
    'Verify the latest accepted source before saving.':'来源已变更或暂不可用，请刷新并核对最新记录后再保存。',
    'This source already has an entry. Review it instead.':'此来源已入库，请核对已有条目后再更新。',
    'This retrospective changed. Refresh before continuing.':'复盘来源已变更，请刷新后继续。',
    'This retrospective is already saved.':'这条复盘已入库。',
    'Project registration changed. Start a new task.':'项目登记已变更，请重新创建任务。',
    'Knowledge changed. Refresh before saving.':'条目已被修改，请刷新后核对新版本再保存。',
    'Project registration changed. Start a new workflow.':'项目接入记录已变化，请核对仓库并发起新工作流。',
    'Knowledge requires a workflow with model steps.':'只有包含模型步骤的工作流可以引用项目知识。',
    'Reopen the delivery before changing linked runs.':'如需调整关联任务，请先重新打开交付单。',
    'This decision and its implementations span multiple deliveries.':'该决策与实施任务的归属冲突，请核对相关交付单。',
    'Choose a Web task or workflow from the same project.':'只能关联同项目的 Web 任务或工作流。',
    'This run belongs to a different delivery.':'此任务已关联其他交付单。',
    'This decision or an implementation belongs to another delivery.':'此决策或其实施任务已关联其他交付单。',
    'A retry must retain its original delivery and decision.':'重试须保留原交付单和决策。',
    'Refresh and select the accepted version of this decision.':'请刷新，核对已接受的提案版本后重试。',
    'This decision belongs to a different project.':'来源决策与目标项目不符。',
    'Run not found.':'未找到任务，请刷新后重试。',
    'Choose an existing Web task or workflow.':'请从已有的 Web 任务或工作流中选择。',
    'Provide one run and note for each criterion, in order.':'请按顺序为每项条件选择任务并填写实际结果。',
    'Resolve delivery blockers before accepting.':'任务状态已变化，请刷新并核对未完成事项。',
    'Select completed evidence that has not been rolled back.':'请选择已完成且未回滚的任务作为证据。',
    'Only accepted deliveries can be reopened.':'只能重新打开已验收的交付单。',
    'This run is linked to a delivery or is the source of an implementation.':'此任务已关联交付单或作为后续实施的决策依据，无法直接删除。',
    'Enter a member name.':'请填写成员名称。',
    'Enter an absolute path on the LoopForge server.':'请输入服务所在机器上的绝对路径。',
    'Project directory is missing or inaccessible.':'找不到项目目录或没有权限访问，请核对路径。',
    'Choose a repository root with its own .git directory.':'请选择包含独立 .git 目录的仓库根目录。',
    'Choose a Git root with an existing commit.':'请选择至少有一次提交的 Git 仓库根目录。',
    'Use a public https://github.com/owner/repository URL.':'请填写公开 GitHub 仓库地址，例如 https://github.com/owner/repository。',
    'Invalid GitHub repository name.':'GitHub 仓库名称无效。',
    'This repository is already connected.':'该仓库已经接入，请从项目列表选择。',
    'This GitHub repository is already connected.':'此 GitHub 仓库已经接入。',
    'GitHub import does not support links or submodules.':'暂不支持导入带符号链接或子模块的 GitHub 仓库。',
    'Choose an available project registered by the workspace owner.':'请选择工作区所有者已接入的可用项目。',
    'Git timed out. Check the repository and retry.':'Git 操作超时，请检查仓库连接后重试。',
    'Clone failed. Check the public GitHub URL and server connection.':'克隆失败，请核对 GitHub 公开地址和服务器网络。',
    'This directory changed. Disconnect and reconnect the project.':'项目目录已被替换，请解除关联后重新接入。',
    'Project is no longer connected.':'项目已解除关联，请刷新列表。',
    'Enter a project name of 1–80 printable characters.':'项目名称需包含 1 至 80 个可显示字符。',
    'That model is already listed.':'模型已在列表中。',
    'Use an API model ID, codex:model or claude-code:model.':'请输入支持的 API 模型 ID、codex:model 或 claude-code:model。',
    'Enter a non-empty API key without spaces or line breaks.':'请输入有效的 API 密钥，不能包含空格或换行。',
    'This edit is no longer awaiting approval':'这次修改已处理或审批已失效，请刷新查看最新进度。',
    'Workflow, model, repository or tracked files changed. Start a new run.':'工作流、知识引用、模型配置或仓库内容与上次运行不一致。请在编辑器中核对后重新运行。',
    'Rejected or unchanged patch. Start a new workflow.':'补丁已被拒绝或没有变化，请在编辑器中核对工作流并重新运行。',
    'The recovered patch differs from the verified one. Start a new run.':'恢复的补丁与上次验证的内容不一致，不能直接审批。请重新运行工作流。',
    'No failed step to retry':'没有可重试的失败步骤。',
    'Loop not found':'找不到此任务，请返回工作台查看最新记录。'
  };
  return inChinese && Object.hasOwn(messages,detail) ? messages[detail] : detail;
}
