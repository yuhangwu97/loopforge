// Project paths are resolved on the LoopForge server, never by the browser.
window.projectsPage = (() => {
  const panel = () => document.getElementById('view-projects');
  const owner = () => window.sessionRole === 'owner';
  let generation = 0;
  const folder = '<svg class="i" aria-hidden="true" viewBox="0 0 24 24"><path d="M2.5 8V6a2 2 0 0 1 2-2h5l2.5 3h7.5a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2zM3 10h18"/></svg>';
  const branch = '<svg class="i" aria-hidden="true" viewBox="0 0 24 24"><circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M6 8v8m12-7c0 7-10 3-11 8"/></svg>';

  function projectCard(item) {
    const el = document.createElement('article');
    el.className = 'project-card';
    const status = !item.available ? 'Unavailable' : item.dirty ? 'Changes' : 'Clean';
    const parts = item.path.split(/[\\/]/);
    const location = parts.length > 3 ? '…/' + parts.slice(-2).join('/') : item.path;
    const tone = !item.available ? 'failed' : item.dirty ? 'paused' : 'done';
    el.innerHTML = `
      <header><span class="tile ${item.remote ? 'violet' : 'blue'}">${folder}</span>
        <div><h2>${esc(item.name)}</h2><span>${item.remote ? 'GitHub snapshot' : 'Local repository'}</span></div>
        <span class="badge ${tone}">${status}</span>
      </header>
      <code class="project-path" title="${esc(item.path)}">${esc(location)}</code>
      ${item.remote ? `<a class="text-btn" target="_blank" rel="noopener noreferrer" href="${esc(item.remote)}">${esc(item.remote.slice(19))} ${icon('link')}</a>` : ''}
      ${item.available ? `
        <div class="project-commit">
          <div>${branch}<strong>${esc(item.branch || 'HEAD')}</strong><code>${esc(item.commit)}</code></div>
          <p>${esc(item.summary || 'No commit message')}</p>
        </div>` : `<p class="project-warning">${esc(item.error)}</p>`}
      ${owner() || (item.available && window.sessionRole === 'operator') ? `
        <footer>
          ${owner() ? `<button class="btn btn-ghost btn-sm" data-action="rename">Rename</button>
            <button class="btn btn-ghost btn-sm" data-action="remove">Disconnect</button>` : ''}
          <span class="spacer"></span>
          ${item.available ? `<button class="btn btn-sm btn-secondary" data-action="workflow">${icon('workflows')}Workflow</button>
            ${owner() ? `<button class="btn btn-sm btn-primary" data-action="task">${icon('plus')}New task</button>` : ''}` : ''}
        </footer>` : ''}`;
    el.onclick = event => {
      const action = event.target.closest('button')?.dataset.action;
      if (action === 'task' && owner()) openDialog('fix', item.path);
      if (action === 'workflow' && ['owner','operator'].includes(window.sessionRole)) openWorkflowProject(item.path);
      if ((action === 'rename' || action === 'remove') && owner()) editProject(action,item);
    };
    return el;
  }

  async function load() {
    const token = ++generation;
    const section = panel();
    const subtitle = owner() ? 'Connect Git repositories to start tasks and workflows without retyping paths.'
      : window.sessionRole === 'operator' ? 'Start isolated workflows on connected Git repositories.'
        : 'Browse repositories connected to this workspace.';
    section.innerHTML = `<div class="heading"><div><h1>Projects</h1><p>${subtitle}</p></div>
      ${owner() ? `<button class="btn btn-primary" id="add-project">${icon('plus')}Add project</button>` : ''}
      </div><div id="project-list" role="status">Reading repositories…</div>`;
    const add = section.querySelector('#add-project');
    if (add) add.onclick = () => editProject('add');
    const list = section.querySelector('#project-list');
    try {
      const items = await api('projects');
      if (token !== generation || !list.isConnected) return;
      list.replaceChildren(...items.map(projectCard));
      if (!items.length) {
        list.innerHTML = `<div class="project-empty">
          <div class="tile violet">${folder}</div><h2>No repositories connected</h2>
          <p>${owner() ? 'Add a trusted local checkout or clone a public repository from GitHub.'
            : 'A workspace owner can add a local checkout or a public GitHub repository.'}</p></div>`;
      }
    } catch (error) {
      if (token !== generation) return;
      list.innerHTML = `<p class="project-warning">${esc(error.message)} <button class="text-btn">Try again</button></p>`;
      list.querySelector('button').onclick = load;
    }
  }

  function editProject(action, item = {}) {
    if (!owner() || document.getElementById('project-dialog')) return;
    const add = action === 'add', remove = action === 'remove';
    const dialog = document.createElement('dialog');
    dialog.id = 'project-dialog';
    dialog.setAttribute('aria-labelledby', 'project-title');
    dialog.innerHTML = `<form autocomplete="off">
      <div class="dialog-header">
        <h2 id="project-title">${add ? 'Add project' : remove ? 'Disconnect project?' : 'Rename project'}</h2>
        <button type="button" class="icon-btn" aria-label="Close" data-close>${icon('close')}</button>
      </div>
      <div class="project-fields">
        ${add ? `<div class="source-switch" role="group" aria-label="Repository source">
          <button type="button" aria-pressed="true" data-source="path">Local folder</button>
          <button type="button" aria-pressed="false" data-source="url">GitHub</button></div>
          <label>Repository path
            <input class="input" name="path" spellcheck="false" required maxlength="4096" placeholder="/path/to/project">
            <small>Use the absolute path to a Git root with at least one commit on the LoopForge server.</small>
          </label>
          <label hidden>Public repository URL
            <input class="input" type="url" name="url" spellcheck="false" required disabled maxlength="250" placeholder="https://github.com/owner/repository">
            <small>Clones the latest default branch once, without credentials. Up to 160 MiB and 20,000 files. Links and submodules are unsupported.</small>
          </label>` : ''}
        ${remove ? `<p>Disconnect <strong>${esc(item.name)}</strong> from the workspace? Existing task records and files on disk will remain.</p>
          <code class="project-path" title="${esc(item.path)}">${esc(item.path)}</code>`
          : `<label>Project name ${add ? '(optional)' : ''}<input class="input" name="title" value="${esc(item.name)}"
            maxlength="80" ${add ? 'placeholder="Use the repository name"' : 'required'}></label>`}
        ${add ? '<p class="project-note">Only connect repositories you trust. Operators can run isolated workflows on their tracked files.</p>' : ''}
        <p class="project-warning" role="alert" hidden></p>
      </div>
      <div class="dialog-footer">
        <button type="button" class="btn btn-secondary" data-close>Cancel</button>
        <button class="btn btn-primary" type="submit">${add ? 'Connect project' : remove ? 'Disconnect' : 'Save name'}</button>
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
      submit.textContent = source === 'path' ? 'Connect project' : 'Clone project';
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
      if (add) payload[source] = input(source).value.trim();
      const enabled = [...form.elements].filter(control => !control.disabled);
      const label = submit.textContent;
      enabled.forEach(control => control.disabled = true);
      warning.hidden = true;
      submit.textContent = source === 'url' ? 'Cloning…' : 'Saving…';
      try {
        await api(add ? 'projects' : 'projects/' + encodeURIComponent(item.id), {
          method:add ? 'POST' : remove ? 'DELETE' : 'PATCH',
          signal:AbortSignal.timeout(source === 'url' ? 130000 : 30000),
          headers:{'Content-Type':'application/json'},
          body:remove ? undefined : JSON.stringify(payload)
        });
        dialog.close();
        toast(add ? 'Project connected' : remove ? 'Project disconnected. Files kept on disk.' : 'Project renamed', 'success');
        await load();
      } catch (error) {
        warning.textContent = error.message;
        warning.hidden = false;
        enabled.forEach(control => control.disabled = false);
        submit.textContent = label;
      }
    };
    document.body.appendChild(dialog);
    dialog.showModal();
    if (!remove) input(add ? 'path' : 'title').focus();
  }

  return {load};
})();
