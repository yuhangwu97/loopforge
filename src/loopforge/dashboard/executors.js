// The server owns model IDs and credentials. Only configuration status comes back.
window.executorsPage = (() => {
  const names = {
    codex: 'Codex CLI', 'claude-code': 'Claude Code CLI',
    anthropic: 'Anthropic', deepseek: 'DeepSeek', openai: 'OpenAI'
  };
  const keyStatus = {
    saved:t('已保存在本机','Saved locally'),
    environment:t('来自环境变量','From environment'),
    unset:t('未配置密钥','No key set')
  };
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

  function edit(provider, source) {
    const key = Boolean(provider);
    const replacing = source === 'saved';
    const title = key
      ? t(`${replacing ? '替换' : '添加'} ${names[provider]} 密钥`,
          `${replacing ? 'Replace' : 'Add'} ${names[provider]} key`)
      : t('添加模型','Add model');
    const dialog = document.createElement('dialog');
    dialog.className = 'ex-dialog';
    dialog.setAttribute('aria-labelledby', 'ex-title');
    dialog.innerHTML = `<form autocomplete="off">
      <div class="dialog-header"><h2 id="ex-title">${esc(title)}</h2>
        <button type="button" class="icon-btn" aria-label="${t('关闭','Close')}">${icon('close')}</button>
      </div>
      <div class="ex-form">
        <label>${key ? t('API 密钥','API key') : t('模型 ID','Model ID')}
          <input class="input" type="${key ? 'password' : 'text'}" maxlength="${key ? 4096 : 128}"
            autocomplete="off" autocapitalize="off" spellcheck="false" required autofocus
            placeholder="${key ? t('粘贴 API 密钥','Paste your API key') : 'codex:gpt-5'}" aria-describedby="ex-hint">
        </label>
        <div id="ex-hint">${key ? `
          <p class="ex-disclosure">${t('密钥将以明文存入服务所在机器的私有文件 executors.json。请保护好该文件及其备份。',
            'The server saves this key in plain text in its private executors.json file. Protect the file and its backups.')}</p>
          ${source === 'environment' ? `<p>${t('保存后优先使用此密钥，现有环境变量不会改变。',
            'This key will take priority over the environment key without changing it.')}</p>` : ''}
          <p>${t('新连接将使用此密钥。正在运行的任务可能继续使用原密钥。',
            'New connections will use this key. Active runs may keep using the previous key.')}</p>`
          : `<p>${t('填写 API 模型 ID，例如 gpt-4o-mini 或 deepseek-reasoner。使用命令行时，可填写 codex:模型名 或 claude-code:模型名。添加模型不会发起调用。',
            'Enter a model ID such as gpt-4o-mini or deepseek-reasoner. For the CLI, use codex:model or claude-code:model. Adding a model does not call it.')}</p>`}</div>
        <p class="ex-error" role="alert" hidden></p>
      </div>
      <div class="dialog-footer"><button type="button" class="btn btn-secondary">${t('取消','Cancel')}</button>
        <button class="btn btn-primary" type="submit">${key ? t('保存密钥','Save key') : t('添加模型','Add model')}</button>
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
        if (key) await update('keys/' + provider, 'PUT', {key:value}, t(names[provider] + ' 密钥已保存。',names[provider] + ' key saved.'));
        else await update('models', 'POST', {id:value}, t('模型已添加。','Model added.'));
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
    const status = cli
      ? (model.available ? t('已检测到','Detected') : t('未检测到命令','CLI not found'))
      : (model.available ? t('已配置密钥','Key set') : t('未配置密钥','Key missing'));
    return `<div class="ex-model" data-id="${esc(model.id)}">
      <span class="tile ${cli ? 'violet' : 'blue'}">${icon(cli ? 'terminal' : 'generate')}</span>
      <div class="ex-model-name"><strong>${esc(model.id)}</strong>
        <small>${esc(names[model.provider])} · <span class="${model.available ? 'ex-ready' : 'ex-missing'}">${status}</span></small></div>
      <div class="ex-actions">
        ${active ? `<span class="ex-default">${t('默认','Default')}</span>` : owner()
          ? `<button class="btn btn-secondary btn-sm" data-action="default" aria-label="${esc(t(`将 ${model.id} 设为默认`,`Set ${model.id} as default`))}">${t('设为默认','Set default')}</button>` : ''}
        ${owner() && model.custom && !active
          ? `<button class="icon-btn" data-action="remove" aria-label="${t('移除','Remove')} ${esc(model.id)}" title="${t('移除模型','Remove model')}">${icon('close')}</button>` : ''}
      </div></div>`;
  }

  function keyRow(provider, source) {
    const saved = source === 'saved';
    return `<div class="ex-key" data-provider="${esc(provider)}">
      <div><strong>${esc(names[provider])}</strong>
        <small>${esc(keyStatus[source])}</small></div>
      ${owner() ? `<div class="ex-actions">
        ${saved ? `<button class="btn btn-ghost btn-sm" data-action="clear">${t('清除','Clear')}</button>` : ''}
        <button class="btn btn-secondary btn-sm" data-action="key">${saved ? t('替换','Replace') : t('添加密钥','Add key')}</button>
      </div>` : ''}</div>`;
  }

  function defaultHint(model, runners) {
    if (model?.available) {
      return t('已指定模型的任务和工作流步骤仍使用原来的选择。',
        'Tasks and workflow steps with an explicit model keep their selection.');
    }
    if (!owner()) {
      return t('默认模型尚未配置好，请联系工作区所有者。',
        'The default model needs setup. Contact the workspace owner.');
    }
    if (!model) {
      return t('请检查 LOOPFORGE_MODEL，或在下方选择一个默认模型。',
        'Check LOOPFORGE_MODEL or select a default model below.');
    }
    const name = names[model.provider];
    return model.provider in runners
      ? t(`服务端未检测到 ${name}。请安装该命令或选择其他默认模型。`,
          `${name} was not detected. Install it on the server or choose another default.`)
      : t(`尚未配置 ${name} 的 API 密钥。请添加密钥，或选择其他默认模型。`,
          `Add a ${name} API key or choose another default model.`);
  }

  function render(info) {
    const current = info.models.find(m => m.id === info.default_model);
    const needsKey = current && !current.available && current.provider in info.keys;
    root().innerHTML = `<div class="heading">
      <div><h1>${t('模型与执行器','Models and executors')}</h1>
        <p>${owner() ? t('选择新任务和工作流步骤的默认模型。','Choose a model for new tasks and workflow steps.')
          : t('查看工作区的默认模型和可用配置。','See the default model and workspace configuration.')}</p></div>
      ${owner() ? `<button class="btn btn-primary" data-action="add">${icon('plus')}${t('添加模型','Add model')}</button>` : ''}
    </div>
    <div class="ex-overview ${current?.available ? '' : 'ex-incomplete'}">
      <div><span class="eyebrow">${t('工作区默认模型','Workspace default')} · ${info.default_saved
        ? t('本机配置','Saved locally') : t('沿用环境默认值','Environment default')}</span>
      <h2>${esc(info.default_model || t('未选择模型','No model selected'))}</h2>
      <p>${esc(defaultHint(current,info.runners))}</p></div>
      ${owner() && (needsKey || info.default_saved) ? `<div class="ex-options">
        ${needsKey ? `<button class="btn btn-primary btn-sm" data-provider="${esc(current.provider)}" data-action="key">${t('添加密钥','Add key')}</button>` : ''}
        ${info.default_saved ? `<button class="btn btn-secondary btn-sm" data-action="reset">${t('恢复环境默认值','Use environment default')}</button>` : ''}
      </div>` : ''}
    </div>
    <div class="ex-columns">
      <section><h2>${t('模型列表','Models')}</h2>
        <div class="directory">${info.models.map(model => modelRow(model, info.default_model)).join('')}</div>
        <p class="note">${t('这里只检查命令或密钥是否存在。登录状态、模型权限和额度还需向服务商确认。',
          'Detection checks for a CLI or key only. Confirm login, model access and quota with the provider.')}</p>
      </section>
      <section><h2>${t('API 密钥','API keys')}</h2>
        <div class="directory">
          ${Object.entries(info.keys).map(([name,status]) => keyRow(name,status)).join('')}
        </div>
        <p class="note">${owner()
          ? t('本机保存的密钥优先于环境变量。清除本机密钥后，将恢复使用环境变量中已有的密钥。',
              'Saved keys take priority over environment keys. Clearing a saved key restores any value from the environment.')
          : t('只有工作区所有者可以更改模型和 API 密钥。','Only the workspace owner can change models and API keys.')}</p>
        <a href="#environment" class="text-btn">${t('检查运行环境','Check server environment')} ${icon('arrow')}</a>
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
          case 'key': edit(provider, info.keys[provider]); break;
          case 'default':
            await update('default', 'PUT', {id}, t('默认模型已更新。','Workspace default updated.'));
            break;
          case 'reset':
            await update('default', 'DELETE', null, t('已恢复环境默认模型。','Environment default restored.'));
            break;
          case 'remove':
            if (confirm(t(`从列表中移除 ${id}？已有工作流仍保留该模型 ID。`,`Remove ${id} from the list? Existing workflows keep their model ID.`))) {
              await update('models?id=' + encodeURIComponent(id), 'DELETE', null, t('已从列表中移除模型。','Model removed.'));
            }
            break;
          case 'clear':
            if (confirm(t(`清除保存在本机的 ${names[provider]} 密钥？如果环境变量中有密钥，系统将恢复使用它。`,`Clear the saved ${names[provider]} key? The environment key will be used if set.`))) {
              await update('keys/' + provider, 'DELETE', null, t('已清除本机保存的密钥。','Saved key cleared.'));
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
    root().textContent = t('正在读取模型与执行器…','Loading executors…');
    try {
      const info = await api('executors');
      if (current === version) render(info);
    } catch (error) {
      if (current !== version) return;
      root().innerHTML = `<p role="alert">${esc(error.message)}</p><button class="text-btn">${t('重试','Retry')}</button>`;
      root().querySelector('button').onclick = load;
    }
  }

  return {load};
})();
