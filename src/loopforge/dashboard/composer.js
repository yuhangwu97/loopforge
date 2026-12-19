// Only the exact configuration shown in the confirmation step can be started.
(() => {
  const pythonSyntax = `python -I -S -c "p='main.py'; compile(open(p,'rb').read(),p,'exec')"`;
  const examples = new Map([
    ['fix', 'python -m pytest -q -x'],
    ['generate', 'python -m pytest -q tests/test_parser.py'],
    ['optimize', 'python benchmark.py'],
    ['refactor', 'python complexity.py'],
    ['review', 'ruff check .'],
  ]);

  function template() {
    return `
    <form autocomplete="off">
      <header>
        <h2 id="dlg-title">${t('新建 AI 任务', 'New AI task')}</h2>
        <span id="dlg-step">1 / 2</span>
        <button class="icon-btn" type="button" aria-label="${t('关闭', 'Close')}" data-dismiss>${icon('close')}</button>
      </header>
      <div class="composer-body">
        <fieldset disabled>
          <div class="composer-row" id="dlg-location">
            <label hidden>${t('项目', 'Project')}<select class="select" id="dlg-project"></select></label>
            <label>${t('目标路径', 'Target path')}
              <input class="input" id="dlg-target" placeholder="/path/to/project" required pattern=".*\\S.*"
                aria-describedby="dlg-path-hint" spellcheck="false">
            </label>
            <button type="button" id="dlg-path" hidden>
              <code></code><span>${t('修改路径', 'Edit path')}</span>
            </button>
          </div>
          <p id="dlg-path-hint">${t('填写 LoopForge 主机上文件或目录的绝对路径。', 'Use the absolute path of a file or directory on the LoopForge host.')}</p>
          <label>${t('任务目标', 'Task goal')} <span>${t('选填，作为模型指令', 'Optional · instructions for the model')}</span>
            <textarea class="input" id="dlg-goal" rows="2" placeholder="${t('例如，修复空输入导致的崩溃，并保留现有接口', 'For example, handle empty input without changing the public API.')}" maxlength="8000"></textarea>
          </label>
          <div id="dlg-advice" hidden></div>
          <div class="composer-row">
            <label>${t('任务类型', 'Strategy')}<select class="select" id="dlg-strategy" aria-describedby="dlg-help" required></select></label>
            <label>${t('模型与执行器', 'Executor or model')}<select class="select" id="dlg-model" aria-describedby="dlg-model-note"></select></label>
          </div>
          <p id="dlg-help"></p>
          <label hidden>${t('模型 ID', 'Model ID')}
            <input class="input" id="dlg-custom" placeholder="${t('API 模型 ID 或 codex:model-id', 'API model ID or codex:model-id')}"
              maxlength="128" spellcheck="false" pattern=".*\\S.*" disabled required>
          </label>
          <div id="dlg-model-note" role="status" hidden>
            <span></span> <button type="button" class="text-btn" id="dlg-suggest"></button>
          </div>
          <div>
            <label>${t('检查命令', 'Check command')}
              <input class="input" id="dlg-eval" required pattern=".*\\S.*" spellcheck="false" aria-describedby="dlg-hint">
            </label>
            <div class="composer-examples">
              <span>${t('填入示例', 'Fill example')}</span>
              <button type="button" id="dlg-example"></button>
              <button type="button" id="dlg-python">${t('Python 语法', 'Python syntax')}</button>
              <button type="button" id="dlg-js">${t('JS 语法', 'JS syntax')}</button>
            </div>
            <p id="dlg-hint"></p>
          </div>
          <details>
            <summary>${t('更多设置', 'More settings')} <span id="dlg-limits"></span></summary>
            <label>${t('任务名称', 'Task name')} <span>${t('选填，仅用于显示', 'Optional · for display only')}</span>
              <input class="input" id="dlg-name" placeholder="${t('根据任务类型和路径自动生成', 'Defaults to the strategy and target name')}">
            </label>
            <div class="composer-row">
              <label>${t('最大轮数', 'Max rounds')}
                <input class="input" id="dlg-rounds" type="number" value="10" min="1" max="100" required>
              </label>
              <label>${t('目标分数', 'Score threshold')}
                <input class="input" id="dlg-threshold" type="number" value="0.9" min="0" max="1" step="any" required>
              </label>
            </div>
          </details>
          <div class="composer-options">
            <label><input type="checkbox" id="dlg-review" checked>${t('逐次审批后写入', 'Review each diff before writing')}</label>
            <label><input type="checkbox" id="dlg-sandbox">${t('在离线 Docker 中检查', 'Run checks in offline Docker')}</label>
            <p id="dlg-impact"></p>
          </div>
        </fieldset>
        <div id="dlg-result" tabindex="-1" role="status" aria-live="polite" hidden></div>
        <div id="dlg-summary" hidden></div>
      </div>
      <footer>
        <button class="btn btn-secondary" type="button" data-dismiss>${t('取消', 'Cancel')}</button>
        <button class="btn btn-secondary" type="button" id="dlg-back" hidden>${t('返回修改', 'Back to edit')}</button>
        <button class="btn btn-primary" type="submit" id="dlg-submit" disabled>${t('加载中…', 'Loading…')}</button>
      </footer>
    </form>`;
  }

  function fillModels(menu, {default_model, models, runners}) {
    menu.replaceChildren();
    for (const {id, provider, available} of models) {
      const label = id === 'codex' ? 'Codex CLI' : id === 'claude-code' ? 'Claude Code CLI' : id;
      const suffix = available ? '' : (provider in runners ? t(' · 未找到', ' · not found') : t(' · 缺少密钥', ' · no key'));
      menu.add(new Option(label + suffix, id));
    }
    menu.add(new Option(t('其他模型…', 'Other model…'), ''));
    menu.value = default_model;
  }

  function preflightMessage(message) {
    const translations = {
      'Enter an existing file or directory on the LoopForge host.': '请输入 LoopForge 主机上已有的文件或目录。',
      'Choose a regular file or a directory.': '请选择普通文件或目录。',
      'Give LoopForge read access to the target or choose another.': '无法读取目标，请检查权限或更换路径。',
      'The target directory may not allow edits.': '目标目录可能没有写入权限。',
      'Cannot access the target. Use a full path on the LoopForge host, without ~.': '无法访问目标。请使用 LoopForge 主机上的完整路径，避免使用 ~。',
      'Choose codex, claude-code, or a supported Anthropic, DeepSeek or OpenAI model.': '请选择 codex、claude-code 或支持的 Anthropic、DeepSeek、OpenAI 模型。',
      'Enter a task name.': '请填写任务名称。',
      'Select an installed strategy.': '请选择已安装的策略。',
      'Check that this plugin supports approvals and sandbox checks.': '请确认当前插件支持审批和沙箱检查。',
      'Enter a valid check command.': '请填写有效的检查命令。',
      'Install the Docker CLI on the LoopForge host to use the sandbox.': '请先在 LoopForge 主机上安装 Docker CLI。',
      'Confirm Docker is running and the sandbox image exists locally.': '请确认 Docker 正在运行，且主机已有沙箱镜像。',
    };
    if (Object.hasOwn(translations, message)) return t(translations[message], message);
    const model = message.match(/^Model calls need ([\w-]+)\./);
    if (model) {
      const name = model[1];
      const help = name.endsWith('_API_KEY')
        ? `请在「模型与执行器」中添加 ${name}，或选择已配置的模型。`
        : `未找到 ${name}，请将其加入 PATH 或设置 LOOPFORGE_${name.toUpperCase()}_BIN。`;
      return t(help + (message.includes('Fix can finish') ? '首次检查通过时，修复策略才可以不调用模型。' : ''), message);
    }
    const format = message.match(/^Use ([\w-]+) or [\w-]+:model-id\.$/);
    return format ? t(`请使用 ${format[1]} 或 ${format[1]}:model-id。`, message) : message;
  }

  window.openDialog = (strategyName, path='') => {
    if (window.sessionRole !== 'owner' || document.getElementById('task-composer')) return;
    strategyName ||= 'fix';
    const dialog = document.createElement('dialog');
    dialog.id = 'task-composer';
    dialog.setAttribute('aria-labelledby', 'dlg-title');
    dialog.innerHTML = template();
    const el = name => dialog.querySelector('#dlg-' + name);
    const form = dialog.querySelector('form');
    const fields = form.querySelector('fieldset');
    const submit = el('submit');
    const result = el('result');
    const summary = el('summary');
    const dismiss = dialog.querySelectorAll('[data-dismiss]');
    const checkLabel = t('检查配置', 'Check setup');
    let checkedBody = null;
    let starting = false;
    let catalog, strategies;
    let availableProjects = [];
    const advice = window.knowledgeAdvice.mount(el('advice'));
    function suggest() {
      const path = el('target').value.trim();
      const project = availableProjects.find(p => path===p.path || path.startsWith(p.path+'/') || path.startsWith(p.path+'\\'));
      advice.update(project?.id,el('goal').value);
    }

    dismiss.forEach(button => button.onclick = () => dialog.close());
    dialog.oncancel = event => { if (starting) event.preventDefault(); };
    dialog.onclose = () => dialog.remove();
    form.addEventListener('invalid', event => {
      const limits = event.target.closest('details');
      if (limits) limits.open = true;
    }, true);

    function updateLocation() {
      const input = el('target');
      const collapse = Boolean(el('project').value) && document.activeElement !== input;
      input.parentElement.hidden = el('path-hint').hidden = collapse;
      el('path').hidden = !collapse;
      el('path').title = input.value;
      el('path').querySelector('code').textContent = input.value.length > 30 ? '…/' + input.value.split(/[\\/]/).slice(-2).join('/') : input.value;
    }

    el('path').onclick = () => {
      el('path').hidden = true;
      el('target').parentElement.hidden = el('path-hint').hidden = false;
      el('target').focus();
    };

    function updateModel() {
      const choice = el('model').value;
      el('custom').parentElement.hidden = el('custom').disabled = Boolean(choice);
      const current = catalog.models.find(m => m.id === choice);
      const missing = current && !current.available;
      el('model-note').hidden = !missing;
      if (!missing) return;
      const alternative = catalog.models.find(m => m.available);
      const reason = current.provider in catalog.runners
        ? t('未找到此命令行工具。', 'CLI not found. ')
        : t('未配置此模型的密钥。', 'Missing API key. ');
      el('model-note').querySelector('span').textContent = reason + (alternative
        ? t('可改选已配置的执行器。', 'Another executor is configured.')
        : el('strategy').value === 'fix'
          ? t('仅首次检查通过时可跳过模型。', 'Fix needs a model if the first check fails.')
          : t('请前往「模型与执行器」完成配置。', 'Configure a model in Executors.'));
      el('suggest').hidden = !alternative;
      if (alternative) {
        el('suggest').textContent = t(`改用 ${alternative.id}`, `Use ${alternative.id}`);
        el('suggest').onclick = () => {
          el('model').value = alternative.id;
          update();
          el('model').focus();
        };
      }
    }

    function update() {
      checkedBody = null;
      result.hidden = summary.hidden = true;
      submit.textContent = checkLabel;
      updateModel();
      const strategy = el('strategy').value;
      el('help').textContent = strategyHelp(strategy) || strategies.find(s => s.name === strategy)?.description || '';
      const example = examples.get(strategy);
      el('example').hidden = !example;
      el('example').textContent = el('eval').placeholder = example || t('填写可信的检查命令', 'Enter a trusted check command');
      const metric = ['optimize','refactor'].includes(strategy);
      el('python').hidden = el('js').hidden = metric;
      el('hint').textContent = strategy === 'optimize' ? t('请输出单项指标，如 time: 120ms。', 'Report one metric such as time: 120ms.')
        : strategy === 'refactor' ? t('验证行为并输出评分，如 complexity: 15。', 'Verify behavior and report a score such as complexity: 15.')
        : t('命令在目标目录或文件所在目录运行。失败时应返回非零退出码。', 'Runs in the target directory or the file’s parent. Use a nonzero exit code for failure.');
      const rounds = el('rounds').value;
      const threshold = el('threshold').value;
      el('limits').textContent = t(`最多 ${rounds} 轮 · 目标 ${threshold}`, `${rounds} ${rounds === '1' ? 'round' : 'rounds'} · ${threshold} target`);
      const location = el('sandbox').checked
        ? t('仅检查命令在离线容器中运行。', 'Only checks run in offline Docker. ')
        : t('命令直接在主机上运行，请确认来源可信。', 'Only run trusted commands. Checks run directly on the host. ');
      const effect = el('review').checked
        ? t('检查在审批前执行，审批只控制模型写入。', 'Checks run before any review of model edits.')
        : t('模型将跳过审批，直接修改源文件。', 'Model edits change source files without approval.');
      el('impact').textContent = location + effect;
      el('impact').classList.toggle('composer-risk', !el('review').checked);
    }

    function fillExample(command, filename) {
      const input = el('eval');
      input.value = command;
      update();
      input.focus();
      if (filename) {
        const start = command.indexOf(filename);
        input.setSelectionRange(start, start + filename.length);
        el('hint').textContent = t('将选中的示例文件名换成项目里的相对路径。', 'Replace the selected filename with a relative path in your project.');
      }
    }
    el('example').onclick = () => fillExample(examples.get(el('strategy').value));
    el('python').onclick = () => fillExample(pythonSyntax, 'main.py');
    el('js').onclick = () => fillExample('node --check index.js', 'index.js');

    function payload() {
      const path = el('target').value;
      const strategy = el('strategy').value;
      const goal = el('goal').value.trim();
      return JSON.stringify({config: {
        name: el('name').value.trim() || strategyLabel(strategy) + ' · ' + (path.split(/[\\/]/).filter(Boolean).pop() || path),
        strategy,
        target: {path},
        llm_model: el('model').value || el('custom').value.trim(),
        ...(goal ? {metadata: {goal}} : {}),
        constraints: {
          evaluation: el('eval').value,
          max_rounds: el('rounds').valueAsNumber,
          threshold: el('threshold').valueAsNumber,
          require_approval: el('review').checked,
          sandbox: el('sandbox').checked,
        },
      }});
    }

    function report(kind, messages) {
      result.dataset.kind = kind;
      result.textContent = messages.join('\n');
      result.hidden = false;
      result.focus();
    }

    function confirmSetup(body, warnings) {
      const {config} = JSON.parse(body);
      const {constraints} = config;
      const rows = [
        [t('任务', 'Task'), config.name],
        [t('目标路径', 'Target path'), config.target.path],
        [t('类型与模型', 'Strategy & model'), strategyLabel(config.strategy) + ' · ' + config.llm_model],
        [t('任务目标', 'Goal'), config.metadata?.goal],
        [t('检查命令', 'Check command'), constraints.evaluation],
        [t('执行位置', 'Checks run on'), constraints.sandbox ? t('离线 Docker', 'Offline Docker') : t('主机', 'Host')],
        [t('运行限制', 'Run limits'), el('limits').textContent],
        [t('文件写入', 'File edits'), constraints.require_approval ? t('每次审批后写入', 'Review each diff first') : t('自动写入，无需审批', 'Automatic, without review')],
      ];
      summary.innerHTML = `<dl>${rows.filter(([, value]) => value).map(([label,value]) =>
        `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`).join('')}</dl>
        <p class="${constraints.require_approval ? '' : 'composer-risk'}">${esc(el('impact').textContent)}</p>
        <p>${t('模型可能收到源码和命令输出，调用可能产生费用。', 'Model calls may include source code and command output, and may incur charges.')}</p>`;
      if (config.strategy === 'fix' && config.metadata?.goal) {
        const notice = document.createElement('p');
        notice.className = 'goal-reminder';
        notice.textContent = t('当前选择「修复问题」。初检通过就会结束。如果希望模型主动实现目标，请返回选择「实现需求」。',
          'Fix stops if the first check passes. To implement the goal regardless, go back and choose Generate.');
        summary.insertBefore(notice,summary.querySelector('p'));
      }
      checkedBody = body;
      fields.hidden = true;
      summary.hidden = el('back').hidden = false;
      el('title').textContent = t('确认启动任务', 'Confirm task');
      el('step').textContent = '2 / 2';
      report(warnings.length ? 'warning' : 'ok', [
        t('已检查配置。尚未运行命令，也未验证模型登录或密钥。', 'Settings checked. No commands ran. Model access is unverified.'),
        ...warnings.map(preflightMessage)
      ]);
    }

    function editSetup() {
      fields.hidden = false;
      el('back').hidden = true;
      el('title').textContent = t('新建 AI 任务', 'New AI task');
      el('step').textContent = '1 / 2';
      update();
    }

    el('back').onclick = () => {
      editSetup();
      el('eval').focus();
    };

    async function load() {
      submit.disabled = true;
      submit.textContent = t('加载中…', 'Loading…');
      result.hidden = true;
      const [items, env, projects] = await Promise.all([
        api('strategies'), api('executors'), api('projects?brief=true')
      ]);
      if (!dialog.open) return;
      if (!items.some(item => item.name === strategyName)) {
        throw new Error(t('此任务类型不可用，请检查已安装的策略。', 'This strategy is unavailable. Check the installed strategies.'));
      }
      strategies = items;
      catalog = env;
      el('strategy').replaceChildren();
      for (const item of items) el('strategy').add(new Option(strategyLabel(item.name), item.name));
      el('strategy').value = strategyName;
      fillModels(el('model'), env);
      const available = projects.filter(project => project.available);
      availableProjects = available.sort((a,b)=>b.path.length-a.path.length);
      const preferred = typeof preferredProject === 'function' ? preferredProject() : '';
      el('target').value = path || available.find(p => p.path === preferred)?.path || (available.length === 1 ? available[0].path : '');
      el('project').parentElement.hidden = !projects.length;
      el('location').classList.toggle('no-projects', !projects.length);
      fillProjects(el('project'), el('target'), projects);
      updateLocation();
      update();
      submit.disabled = fields.disabled = false;
      (el('target').value ? el('goal') : projects.length ? el('project') : el('target')).focus({preventScroll:true});
    }

    function loadOptions() {
      load().catch(error => {
        if (!dialog.open) return;
        report('error', [t('无法加载任务选项。', 'Could not load task options.'), error.message]);
        submit.textContent = t('重试', 'Retry');
        submit.disabled = false;
      });
    }

    // A fast preflight must not turn a double click into permission to run.
    submit.onclick = event => { if (event.detail > 1) event.preventDefault(); };
    form.oninput = event => {
      if (event.target === el('target')) updateLocation();
      suggest();
      if (fields.hidden) editSetup();
      else update();
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled || window.sessionRole !== 'owner') return;
      if (fields.disabled) return loadOptions();
      const body = payload();
      if (fields.hidden && checkedBody !== body) return editSetup();
      starting = fields.hidden && checkedBody === body;
      submit.disabled = fields.disabled = el('back').disabled = true;
      dismiss.forEach(button => button.disabled = starting);
      submit.textContent = starting ? t('启动中…', 'Starting…') : t('检查中…', 'Checking…');
      const options = {method:'POST', headers:{'Content-Type':'application/json'}, body};
      try {
        if (starting) {
          const task = await api('loops', options);
          dialog.close();
          toast(t('任务已创建', 'Task created'), 'success');
          await openTask(task.id);
          return;
        }
        const {errors, warnings} = await api('loops/preflight', options);
        if (!dialog.open) return;
        if (errors.length) report('error', errors.map(preflightMessage));
        else confirmSetup(body, warnings);
      } catch (error) {
        checkedBody = null;
        if (dialog.open) {
          if (starting) editSetup();
          report('error', starting
            ? [error.message, t('服务器可能已经收到请求，请先查看任务列表再重试。', 'Check Tasks before retrying. The server may have received this request.')]
            : [error.message]);
        } else if (starting) toast(t('任务已创建，请刷新列表查看进度。', 'Task created. Refresh Tasks to see its progress.'), 'error');
      } finally {
        starting = false;
        dismiss.forEach(button => button.disabled = false);
        submit.disabled = fields.disabled = el('back').disabled = false;
        submit.textContent = checkedBody ? t('启动任务', 'Start task') : checkLabel;
      }
    };

    document.body.append(dialog);
    dialog.showModal();
    loadOptions();
  };
})();
