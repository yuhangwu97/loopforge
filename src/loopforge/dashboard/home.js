// The project scope applies to pending reviews, task counts and history together.
let homeScope = 'current';
function projectForTask(task) {
  if (!task.target_path || task.web_kind === 'demo') return null;
  return homeProjects.find(p=>task.target_path === p.path ||
    task.target_path.startsWith(p.path+'/') || task.target_path.startsWith(p.path+'\\'));
}
function scopedTasks() {
  if (homeScope==='all' || !preferredProject()) return tasks;
  return tasks.filter(task=>projectForTask(task)?.id === homeProjectId);
}
function updateScope(reset=false) {
  const scope = byId('home-scope');
  scope.hidden = !preferredProject();
  scope.querySelector('a').onclick = e => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    deliveryDesk.project(homeScope==='current' ? homeProjectId : '');
  };
  for (const button of scope.querySelectorAll('button')) {
    button.setAttribute('aria-pressed',String(homeScope===button.dataset.scope));
    button.onclick = () => { homeScope = button.dataset.scope; updateScope(true); };
  }
  if (reset) {
    byId('strategy').value = byId('search').value = '';
    byId('status').value = 'all';
    page = 0;
  }
  const count = scopedTasks().length;
  byId('task-count').textContent = count;
  byId('task-count').hidden = !count;
  byId('no-results').firstChild.textContent = !count && homeScope==='current'
    ? t('当前项目暂无任务，切换到全部项目可查看其他记录。','No runs in this project. Switch to All projects to see other runs.')
    : t('没有符合条件的任务。','No tasks match your filters.');
  byId('clear').hidden = !count;
  showAttention();
  updateStrategies();
  renderTable();
}
let homeProjects = [];
let homeProjectId = '';
let homeRequest = 0;

function preferredProject() {
  return homeProjects.find(p => p.available && p.id === homeProjectId)?.path || '';
}

function rememberProject(id) {
  if (id !== homeProjectId) homeScope = 'current';
  homeProjectId = id;
  try { localStorage.setItem('loopforge.lastProject',id); } catch { /* ephemeral preference */ }
}

function taskProject(task) {
  if (task.web_kind === 'demo') return t('临时演示','Demo');
  const target = task.target_path || '';
  const project = projectForTask(task);
  return project?.name || target.split(/[\\/]/).filter(Boolean).pop() || '';
}

async function loadHome() {
  const token = ++homeRequest;
  try {
    const list = await api('projects', {signal:AbortSignal.timeout(30000)});
    if (token !== homeRequest) return;
    if (!homeProjectId) {
      try { homeProjectId = localStorage.getItem('loopforge.lastProject') || ''; } catch { /* ignore */ }
    }
    if (!list.some(p => p.available && p.id === homeProjectId)) homeProjectId = list.find(p => p.available)?.id || '';
    homeProjects = list.sort((a,b) => b.path.length - a.path.length);
    drawLauncher();
    updateScope();
  } catch (err) {
    if (token !== homeRequest) return;
    byId('launcher').innerHTML = `<div class="project-warning">${esc(err.message)}
      <button class="text-btn" onclick="loadHome()">${t('重试','Retry')}</button></div>`;
  }
}

function drawLauncher() {
  const current = homeProjects.find(p => p.id === homeProjectId);
  const owner = window.sessionRole === 'owner';
  const viewer = window.sessionRole === 'viewer';
  const region = byId('launcher');
  const primary = (action,label,glyph,kind='primary') =>
    `<button class="btn btn-${kind}" data-start="${action}">${icon(glyph)}${label}</button>`;
  const custom = owner ? primary('custom',t('新建 AI 任务','New AI task'),'plus',current ? 'primary':'secondary') : '';
  const manage = `<a class="text-btn" href="#projects">${t('查看项目','View projects')}${icon('arrow')}</a>`;
  const choices = homeProjects.filter(p => p.available);
  byId('home-add').hidden = !homeProjects.length;
  region.className = 'project-launcher';
  if (current) {
    const name = choices.length === 1 ? `<h2>${esc(current.name)}</h2>` :
      `<label class="project-switch"><span>${esc(current.name)}</span>${icon('right')}
        <select aria-label="${t('切换项目','Switch project')}" id="home-project">
        ${choices.map(p => `<option value="${esc(p.id)}" ${p === current ? 'selected' : ''}>${esc(p.name)} · ${esc(p.path.split(/[\\/]/).slice(-2).join('/'))}</option>`).join('')}
        </select></label>`;
    region.innerHTML = `<div class="launch-inner">
      <div class="launch-identity">${icon('projects')}${name}
        <span class="repo-state${current.dirty?' changed':''}">${current.dirty?t('有未提交修改','Uncommitted changes'):t('工作区干净','Clean')}</span>
      </div>
      <div class="launch-meta">${icon('branch')}<b>${esc(current.branch || 'HEAD')}</b>
        <code>${esc(current.commit)}</code><span title="${esc(current.path)}">${esc(current.path.split(/[\\/]/).slice(-2).join('/'))}</span>
      </div>
      <div class="launch-actions">${custom}
        ${owner ? primary('templates',t('AI 编排与模板','AI & templates'),'generate','secondary') : ''}
        ${viewer ? manage : primary('check', t('Python 快速检查','Python quick check'),'checkfile',owner?'secondary':'primary') +
        primary('workflow',t('编排工作流','Build workflow'),'workflows','ghost')}
      </div>
    </div>`;
    const select = byId('home-project');
    if (select) select.onchange = () => {
      rememberProject(select.value);
      drawLauncher();
      updateScope(true);
      byId('home-project')?.focus();
    };
  } else {
    const unavailable = homeProjects.length > 0;
    region.innerHTML = `<div class="launch-inner">
      <h2>${unavailable ? t('已接入的项目暂时不可用','Connected projects are unavailable')
        : owner ? t('从你的第一个项目开始','Start with your first project') : t('还没有接入项目','No connected projects')}</h2>
      <p>${unavailable ? t('在项目页核对仓库路径和访问权限。','Check repository paths and permissions on the Projects page.')
        : owner ? t('接入本地 Git 仓库或公开 GitHub 项目。也可以先用临时文件体验审批。','Connect a local Git repository or a public GitHub project, or try a demo first.')
        : t('请联系工作区所有者接入 Git 仓库。','Ask the workspace owner to connect a repository.')}</p>
      <div class="launch-actions">${owner && !unavailable ? primary('add',t('接入项目','Add project'),'plus') : manage}${custom}</div>
    </div>`;
  }
  region.onclick = e => {
    switch (e.target.closest('[data-start]')?.dataset.start) {
      case 'add': projectsPage.add(); break;
      case 'check': quickCheck(current); break;
      case 'custom': openDialog('fix',preferredProject()); break;
      case 'templates': switchView('templates'); break;
      case 'workflow': openWorkflowProject(preferredProject()); break;
    }
  };
}

function quickCheck(project) {
  if (!project?.available || window.sessionRole === 'viewer' || byId('quick-check')) return;
  rememberProject(project.id);
  // The built-in template is independent of any unsaved workflow editor changes.
  const workflow = window.projectHealthSpec();
  workflow.sandbox = true;
  const dialog = document.createElement('dialog');
  dialog.id = 'quick-check';
  dialog.setAttribute('aria-labelledby','qc-title');
  const steps = [
    t('读取 Python 版本','Read the Python version'),
    t('编译 Python 文件，检查语法','Compile Python files to check syntax'),
    t('统计 Python 文件数','Count Python files'),
    t('汇总检查报告','Assemble the report')
  ];
  dialog.innerHTML = `<div class="dialog-header">
      <h2 id="qc-title">${t('Python 快速检查','Python quick check')}</h2>
      <button class="icon-btn" data-close aria-label="${t('关闭','Close')}">${icon('close')}</button></div>
    <div class="quick-body">
      <div class="quick-target">${icon('projects')}<div><strong>${esc(project.name)}</strong><code>${esc(project.path)}</code></div></div>
      <p>${t('在离线 Docker 副本中检查 Git 已跟踪的文件。不会调用模型、运行测试或写回原项目。','Checks tracked files in an offline Docker copy. No model calls, tests or writes to the original project.')}</p>
      <ol>${steps.map((name,i)=>`<li><span>${i+1}</span>${name}</li>`).join('')}</ol>
      <details><summary>${t('查看 4 条检查命令','View all four commands')}</summary>
        ${workflow.steps.map(step=>`<pre>${esc(step.command)}</pre>`).join('')}</details>
      <div role="status" id="qc-status"></div>
    </div>
    <div class="dialog-footer"><button class="btn btn-secondary" data-close>${t('取消','Cancel')}</button>
      <button id="qc-start" class="btn btn-primary" disabled>${t('开始检查','Start check')}</button></div>`;
  const closes = dialog.querySelectorAll('[data-close]');
  const submit = dialog.querySelector('#qc-start'), status = dialog.querySelector('#qc-status');
  let starting = false;
  dialog.oncancel = event => { if (starting) event.preventDefault(); };
  dialog.onclose = () => dialog.remove();
  closes.forEach(b=>b.onclick=()=>dialog.close());
  async function checkSetup() {
    submit.disabled = true;
    submit.textContent = t('开始检查','Start check');
    status.className = '';
    status.textContent = t('正在检查 Docker 和沙箱镜像…','Checking Docker and the sandbox image…');
    try {
      const setup = await api('workflows/sandbox');
      const message = {
        missing_cli:t('未找到 Docker 命令，请在服务所在机器安装 Docker。','Install the Docker CLI on the server.'),
        missing_image:t('缺少检查镜像，请在 LoopForge 目录执行 docker build -t loopforge-sandbox:local sandbox，或核对 LOOPFORGE_SANDBOX_IMAGE。','Build the image with docker build -t loopforge-sandbox:local sandbox or check LOOPFORGE_SANDBOX_IMAGE.'),
        invalid_image:t('请核对服务的 LOOPFORGE_SANDBOX_IMAGE 设置。','Check LOOPFORGE_SANDBOX_IMAGE on the server.'),
        unavailable:t('无法连接 Docker。请先启动 Docker，再检查环境。','Start Docker and check the environment again.')
      };
      if (setup.status !== 'ready') throw new Error(message[setup.status] || message.unavailable);
      status.className = 'pass';
      status.innerHTML = icon('done') + t('Docker 和镜像已就绪','Docker and image ready');
      submit.onclick = start;
    } catch (err) {
      status.className = 'fail';
      status.textContent = err.message;
      submit.textContent = t('重新检查环境','Check again');
      submit.onclick = checkSetup;
    }
    submit.disabled = false;
  }
  async function start() {
    if (starting || !dialog.open) return;
    starting = submit.disabled = true;
    closes.forEach(b=>b.disabled=true);
    submit.textContent = t('正在启动…','Starting…');
    try {
      const run = await api('workflows/run', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({target:project.path, workflow}), signal:AbortSignal.timeout(60000)
      });
      dialog.close();
      await openTask(run.id);
    } catch (err) {
      starting = false;
      closes.forEach(b=>b.disabled=false);
      status.className = 'fail';
      status.textContent = err.message + ' ' + t('请核对任务记录后再试。','Check history before retrying.');
      submit.textContent = t('查看任务记录','View history');
      submit.disabled = false;
      submit.onclick = () => {dialog.close(); switchView('tasks'); refresh(true);};
    }
  }
  document.body.append(dialog);
  dialog.showModal();
  checkSetup();
}
