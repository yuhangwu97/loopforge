// Project paths are resolved on the LoopForge server, never by the browser.
window.projectsPage = (() => {
  const panel = () => document.getElementById('view-projects');
  const owner = () => window.sessionRole === 'owner';
  const canRun = () => owner() || window.sessionRole === 'operator';
  const add = () => editProject('add');
  let generation = 0;

  function projectCard(item) {
    const el = document.createElement('article');
    el.className = 'project-card';
    const status = !item.available ? t('不可用','Unavailable')
      : item.dirty ? t('有未提交修改','Changes') : t('工作区干净','Clean');
    const parts = item.path.split(/[\\/]/);
    const location = parts.length > 3 ? '…/' + parts.slice(-2).join('/') : item.path;
    const tone = !item.available ? 'failed' : item.dirty ? 'paused' : 'done';
    el.innerHTML = `
      <header><span class="tile ${item.remote ? 'violet' : 'blue'}">${icon('projects')}</span>
        <div><h2>${esc(item.name)}</h2><span>${item.remote ? t('GitHub 快照','GitHub snapshot') : t('本地仓库','Local repository')}</span></div>
        <span class="badge ${tone}">${status}</span>
      </header>
      <div class="project-location">
        <code class="project-path" title="${esc(item.path)}">${esc(location)}</code>
        ${owner() ? `<div class="project-manage">
          <button class="btn btn-ghost btn-sm" data-action="rename">${t('重命名','Rename')}</button>
          <button class="btn btn-ghost btn-sm" data-action="remove">${t('断开关联','Disconnect')}</button>
        </div>` : ''}
      </div>
      ${item.remote ? `<a class="text-btn" target="_blank" rel="noopener noreferrer" href="${esc(item.remote)}">${esc(item.remote.slice(19))} ${icon('link')}</a>` : ''}
      ${item.available ? `
        <div class="project-commit">
          <div>${icon('branch')}<strong>${esc(item.branch || 'HEAD')}</strong><code>${esc(item.commit)}</code></div>
          <p>${esc(item.summary || t('暂无提交说明','No commit message'))}</p>
        </div>` : `<p class="project-warning">${esc(apiError(item.error))}</p>`}
      <button class="text-btn project-deliveries" data-action="deliveries">${icon('deliveries')}${t('查看交付单','View deliveries')}${icon('arrow')}</button>
      ${item.available && canRun() ? `
        <footer>
          ${owner() ? `<button class="btn btn-sm btn-primary" data-action="task">${icon('plus')}${t('新建 AI 任务','New AI task')}</button>` : ''}
          <button class="btn btn-sm ${owner() ? 'btn-secondary' : 'btn-primary'}" data-action="check">${icon('checkfile')}${t('Python 快速检查','Python quick check')}</button>
          <button class="btn btn-sm btn-secondary" data-action="workflow">${icon('workflows')}${t('编排工作流','Build workflow')}</button>
        </footer>` : ''}`;
    el.onclick = event => {
      const action = event.target.closest('button')?.dataset.action;
      if ((action === 'rename' || action === 'remove') && owner()) return editProject(action,item);
      if (action === 'deliveries') return window.deliveryDesk.project(item.id);
      if (!item.available || !canRun()) return;
      if (action === 'check') return quickCheck(item);
      if (action === 'task' && owner()) {
        rememberProject(item.id);
        openDialog('fix', item.path);
      } else if (action === 'workflow') {
        rememberProject(item.id);
        openWorkflowProject(item.path);
      }
    };
    return el;
  }

  async function load() {
    const token = ++generation;
    const section = panel();
    const subtitle = owner()
      ? t('用 AI 任务处理单个目标，用工作流串联多个步骤。Python 快速检查无需模型。','Use an AI task for one goal or a workflow for several steps. Python quick checks need no model.')
      : window.sessionRole === 'operator'
        ? t('可快速检查 Python 语法，也可以在工作流中组合多个 Docker 检查步骤。','Check Python syntax or combine Docker checks in a workflow.')
        : t('查看已接入仓库的分支、最新提交和工作区状态。','View branches, latest commits and working tree status.');
    section.innerHTML = `<div class="heading"><div><h1>${t('项目','Projects')}</h1><p>${subtitle}</p></div>
      ${owner() ? `<button class="btn btn-primary" id="add-project">${icon('plus')}${t('接入项目','Add project')}</button>` : ''}
      </div><div id="project-list" role="status">${t('正在读取仓库…','Reading repositories…')}</div>`;
    const button = section.querySelector('#add-project');
    if (button) button.onclick = add;
    const list = section.querySelector('#project-list');
    try {
      const items = await api('projects');
      if (token !== generation || !list.isConnected) return;
      list.replaceChildren(...items.map(projectCard));
      if (!items.length) {
        list.innerHTML = `<div class="project-empty">
          <div class="tile violet">${icon('projects')}</div><h2>${t('还没有接入项目','No connected projects')}</h2>
          <p>${owner() ? t('接入可信的本地 Git 仓库，或克隆一个公开的 GitHub 仓库。','Add a trusted local checkout or clone a public repository from GitHub.')
            : t('请联系工作区所有者接入本地 Git 仓库或公开 GitHub 仓库。','A workspace owner can add a local checkout or a public GitHub repository.')}</p></div>`;
      }
    } catch (error) {
      if (token !== generation) return;
      list.innerHTML = `<p class="project-warning">${esc(error.message)} <button class="text-btn">${t('重试','Try again')}</button></p>`;
      list.querySelector('button').onclick = load;
    }
  }

  function editProject(action, item = {}) {
    if (!owner() || document.getElementById('project-dialog')) return;
    const adding = action === 'add', remove = action === 'remove';
    const dialog = document.createElement('dialog');
    dialog.id = 'project-dialog';
    dialog.setAttribute('aria-labelledby', 'project-title');
    const title = adding ? t('接入项目','Add project') : remove ? t('断开项目关联？','Disconnect project?') : t('重命名项目','Rename project');
    const connect = t('接入项目','Connect project');
    dialog.innerHTML = `<form autocomplete="off">
      <div class="dialog-header">
        <h2 id="project-title">${title}</h2>
        <button type="button" class="icon-btn" aria-label="${t('关闭','Close')}" data-close>${icon('close')}</button>
      </div>
      <div class="project-fields">
        ${adding ? `<div class="source-switch" role="group" aria-label="${t('仓库来源','Repository source')}">
          <button type="button" aria-pressed="true" data-source="path">${t('本地目录','Local folder')}</button>
          <button type="button" aria-pressed="false" data-source="url">GitHub</button></div>
          <label>${t('仓库路径','Repository path')}
            <input class="input" name="path" spellcheck="false" required maxlength="4096" placeholder="/path/to/project">
            <small>${t('填写 LoopForge 主机上的 Git 仓库根目录绝对路径。仓库至少需要一次提交。','Use the absolute path to a Git root with at least one commit on the LoopForge server.')}</small>
          </label>
          <label hidden>${t('公开仓库地址','Public repository URL')}
            <input class="input" type="url" name="url" spellcheck="false" required disabled maxlength="250" placeholder="https://github.com/owner/repository">
            <small>${t('无需凭据，仅克隆一次默认分支的最新版本。上限 160 MiB 和 20,000 个文件，不支持符号链接和子模块。','Clones the latest default branch once, without credentials. Up to 160 MiB and 20,000 files. Links and submodules are unsupported.')}</small>
          </label>` : ''}
        ${remove ? `<p>${t('确认从工作区断开「','Disconnect ')}<strong>${esc(item.name)}</strong>${t('」？任务记录和磁盘上的源文件都会保留。',' from the workspace? Existing task records and files on disk will remain.')}</p>
          <code class="project-path" title="${esc(item.path)}">${esc(item.path)}</code>`
          : `<label>${t('项目名称','Project name')}${adding ? t('（选填）',' (optional)') : ''}<input class="input" name="title" value="${esc(item.name)}"
            maxlength="80" ${adding ? `placeholder="${t('默认使用仓库名称','Use the repository name')}"` : 'required'}></label>`}
        ${adding ? `<p class="project-note">${t('只接入你信任的仓库。操作员可以在 Docker 中检查 Git 已跟踪的文件。','Only connect repositories you trust. Operators can run Docker checks on their tracked files.')}</p>` : ''}
        <p class="project-warning" role="alert" hidden></p>
      </div>
      <div class="dialog-footer">
        <button type="button" class="btn btn-secondary" data-close>${t('取消','Cancel')}</button>
        <button class="btn btn-primary" type="submit">${adding ? connect : remove ? t('断开关联','Disconnect') : t('保存名称','Save name')}</button>
      </div></form>`;
    const form = dialog.querySelector('form');
    const submit = dialog.querySelector('[type=submit]');
    const warning = dialog.querySelector('[role=alert]');
    const input = key => form.elements.namedItem(key);
    let source = 'path';
    const choices = dialog.querySelectorAll('[data-source]');
    choices.forEach(choice => choice.onclick = () => {
      source = choice.dataset.source;
      choices.forEach(button => {
        const selected = source === button.dataset.source;
        button.setAttribute('aria-pressed', String(selected));
        const field = input(button.dataset.source);
        field.parentElement.hidden = field.disabled = !selected;
      });
      submit.textContent = source === 'path' ? connect : t('克隆并接入','Clone project');
      warning.hidden = true;
      input(source).focus();
    });
    dialog.querySelectorAll('[data-close]').forEach(b => b.onclick = () => dialog.close());
    dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };
    dialog.onclose = () => dialog.remove();
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled || !owner()) return;
      const payload = remove ? null : {name:input('title').value.trim()};
      if (adding) payload[source] = input(source).value.trim();
      const enabled = [...form.elements].filter(control => !control.disabled);
      const label = submit.textContent;
      enabled.forEach(control => control.disabled = true);
      warning.hidden = true;
      submit.textContent = source === 'url' ? t('正在克隆…','Cloning…') : remove ? t('正在断开…','Disconnecting…') : t('正在保存…','Saving…');
      try {
        const saved = await api(adding ? 'projects' : 'projects/' + encodeURIComponent(item.id), {
          method:adding ? 'POST' : remove ? 'DELETE' : 'PATCH',
          signal:AbortSignal.timeout(source === 'url' ? 130000 : 30000),
          headers:{'Content-Type':'application/json'},
          body:remove ? undefined : JSON.stringify(payload)
        });
        dialog.close();
        if (adding) rememberProject(saved.id);
        toast(adding ? t('项目已接入','Project connected')
          : remove ? t('已断开关联，源文件仍保留在磁盘上。','Project disconnected. Files kept on disk.')
          : t('项目已重命名','Project renamed'), 'success');
        if (view === 'tasks') await loadHome();
        else await load();
      } catch (error) {
        warning.textContent = error.message;
        warning.hidden = false;
        warning.scrollIntoView({block:'nearest'});
        enabled.forEach(control => control.disabled = false);
        submit.textContent = label;
      }
    };
    document.body.appendChild(dialog);
    dialog.showModal();
    if (!remove) input(adding ? 'path' : 'title').focus();
  }

  return {load, add};
})();
