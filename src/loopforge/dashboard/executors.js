// The server owns model IDs and credentials. Only configuration status comes back.
window.executorsPage = (() => {
  const names = {
    codex: 'Codex CLI', 'claude-code': 'Claude Code CLI',
    anthropic: 'Anthropic', deepseek: 'DeepSeek', openai: 'OpenAI'
  };
  const keyStatus = {saved:'Saved locally', environment:'From environment', unset:'No key set'};
  const root = () => document.getElementById('view-executors');
  const owner = () => window.sessionRole === 'owner';
  let version = 0;
  let saving = false;

  async function update(path, method, data, message) {
    if (saving || !owner()) return;
    saving = true;
    ++version;
    const options = {method};
    if (data) {
      options.headers = {'Content-Type':'application/json'};
      options.body = JSON.stringify(data);
    }
    try {
      const info = await api('executors/' + path, options);
      render(info);
      window.dispatchEvent(new CustomEvent('executors-changed', {detail:info}));
      toast(message, 'success');
    } finally {
      saving = false;
    }
  }

  function edit(provider, replacing) {
    const key = Boolean(provider);
    const title = key ? (replacing ? 'Replace ' : 'Add ') + names[provider] + ' key' : 'Add model';
    const dialog = document.createElement('dialog');
    dialog.className = 'ex-dialog';
    dialog.setAttribute('aria-labelledby', 'ex-title');
    dialog.innerHTML = `<form autocomplete="off">
      <div class="dialog-header"><h2 id="ex-title">${esc(title)}</h2>
        <button type="button" class="icon-btn" aria-label="Close">${icon('close')}</button>
      </div>
      <div class="ex-form">
        <label>${key ? 'API key' : 'Model ID'}
          <input class="input" type="${key ? 'password' : 'text'}" maxlength="${key ? 4096 : 128}"
            autocomplete="off" autocapitalize="off" spellcheck="false" required autofocus
            placeholder="${key ? 'Paste your API key' : 'codex:gpt-5'}" aria-describedby="ex-hint">
        </label>
        <p id="ex-hint">${key
          ? 'The server stores this key in a private file. New API clients use it immediately. Existing connections may keep their previous key until the run ends.'
          : 'Enter an API model such as gpt-4o-mini, deepseek-reasoner or claude-…, or specify a CLI model with codex:… or claude-code:…. Saving a model does not call it.'}</p>
        <p class="ex-error" role="alert" hidden></p>
      </div>
      <div class="dialog-footer"><button type="button" class="btn btn-secondary">Cancel</button>
        <button class="btn btn-primary" type="submit">${key ? 'Save key' : 'Add model'}</button>
      </div></form>`;
    const input = dialog.querySelector('input');
    const error = dialog.querySelector('.ex-error');
    const form = dialog.querySelector('form');
    dialog.querySelectorAll('button[type=button]').forEach(b => b.onclick = () => dialog.close());
    dialog.oncancel = e => { if (saving) e.preventDefault(); };
    dialog.onclose = () => { form.reset(); dialog.remove(); };
    form.onsubmit = async event => {
      event.preventDefault();
      if (saving || !owner()) return;
      const value = input.value.trim();
      if (!value) {
        input.value = '';
        input.reportValidity();
        return;
      }
      if (key) input.value = '';
      error.hidden = true;
      const controls = form.querySelectorAll('input,button');
      controls.forEach(c => c.disabled = true);
      try {
        if (key) await update('keys/' + provider, 'PUT', {key:value}, names[provider] + ' key saved.');
        else await update('models', 'POST', {id:value}, 'Model added.');
        dialog.close();
      } catch (e) {
        error.textContent = e.message;
        error.hidden = false;
      } finally {
        controls.forEach(c => c.disabled = false);
        if (dialog.open) input.focus();
      }
    };
    root().append(dialog);
    dialog.showModal();
  }

  function modelRow(model, selected) {
    const cli = ['codex','claude-code'].includes(model.provider);
    const active = model.id === selected;
    const status = cli ? (model.available ? 'Detected' : 'Not installed') :
      (model.available ? 'Key set' : 'Key missing');
    return `<div class="ex-model" data-id="${esc(model.id)}">
      <span class="tile ${cli ? 'violet' : 'blue'}">${icon(cli ? 'terminal' : 'generate')}</span>
      <div class="ex-model-name"><strong>${esc(model.id)}</strong>
        <small>${esc(names[model.provider])} · <span class="${model.available ? 'ex-ready' : ''}">${status}</span></small></div>
      <div class="ex-actions">
        ${active ? '<span class="ex-default">Default</span>' : owner()
          ? '<button class="btn btn-secondary btn-sm" data-action="default">Set default</button>' : ''}
        ${owner() && model.custom && !active
          ? `<button class="icon-btn" data-action="remove" aria-label="Remove ${esc(model.id)}" title="Remove model">${icon('close')}</button>` : ''}
      </div></div>`;
  }

  function keyRow(provider, source) {
    const saved = source === 'saved';
    return `<div class="ex-key" data-provider="${provider}">
      <div><strong>${esc(names[provider])}</strong>
        <small>${esc(keyStatus[source])}</small></div>
      ${owner() ? `<div class="ex-actions">
        ${saved ? '<button class="btn btn-ghost btn-sm" data-action="clear">Clear</button>' : ''}
        <button class="btn btn-secondary btn-sm" data-action="key">${saved ? 'Replace' : 'Add key'}</button>
      </div>` : ''}</div>`;
  }

  function render(info) {
    const current = info.models.find(m => m.id === info.default_model);
    root().innerHTML = `<div class="heading">
      <div><h1>Executors</h1><p>Choose a model for new tasks and workflow steps.</p></div>
      ${owner() ? `<button class="btn btn-primary" data-action="add">${icon('plus')}Add model</button>` : ''}
    </div>
    <div class="ex-overview">
      <div><span class="eyebrow">Workspace default</span>
      <h2>${esc(info.default_model || 'Choose a model')}</h2>
      <p>${!current ? 'Check LOOPFORGE_MODEL or select a default below.'
        : !current.available ? current.provider in info.runners
          ? 'Install this CLI on the server or choose a different default.'
          : 'Add a ' + names[current.provider] + ' API key or choose another executor.'
        : 'Tasks and workflow steps with an explicit model keep their selection.'}</p></div>
      ${info.default_saved && owner() ? '<button class="btn btn-secondary btn-sm" data-action="reset">Use environment default</button>' : ''}
    </div>
    <div class="ex-columns">
      <section><h2>Models</h2>
        <div class="directory">${info.models.map(model => modelRow(model, info.default_model)).join('')}</div>
        <p class="note">Detection checks for a CLI or key only. Confirm login, model access and quota with the provider.</p>
      </section>
      <section><h2>API keys</h2>
        <div class="directory">
          ${Object.entries(info.keys).map(([name,status]) => keyRow(name,status)).join('')}
        </div>
        <p class="note">${owner()
          ? 'Saved keys stay on the server. Clearing a saved key restores any value from the environment.'
          : 'Only a workspace owner can change models and API keys.'}</p>
        <a href="#environment" class="text-btn">Check server environment ${icon('arrow')}</a>
      </section>
    </div>`;
    root().onclick = async event => {
      const button = event.target.closest('[data-action]');
      if (!button || saving || !owner()) return;
      const id = button.closest('[data-id]')?.dataset.id;
      const provider = button.closest('[data-provider]')?.dataset.provider;
      button.disabled = true;
      try {
        switch (button.dataset.action) {
          case 'add': edit(); break;
          case 'key': edit(provider, info.keys[provider] === 'saved'); break;
          case 'default':
            await update('default', 'PUT', {id}, 'Workspace default updated.');
            break;
          case 'reset':
            await update('default', 'DELETE', null, 'Environment default restored.');
            break;
          case 'remove':
            if (confirm('Remove this model from the list? Existing workflows keep their model ID.')) {
              await update('models?id=' + encodeURIComponent(id), 'DELETE', null, 'Model removed.');
            }
            break;
          case 'clear':
            if (confirm('Clear the saved ' + names[provider] + ' key? The environment key will be used if set.')) {
              await update('keys/' + provider, 'DELETE', null, 'Saved key cleared.');
            }
            break;
        }
      } catch (error) {
        toast(error.message, 'error');
      } finally {
        button.disabled = false;
      }
    };
  }

  async function load() {
    if (saving) return;
    const current = ++version;
    root().textContent = 'Loading executors…';
    try {
      const info = await api('executors');
      if (current === version) render(info);
    } catch (error) {
      if (current !== version) return;
      root().innerHTML = `<p role="alert">${esc(error.message)}</p><button class="text-btn">Retry</button>`;
      root().querySelector('button').onclick = load;
    }
  }

  return {load};
})();
