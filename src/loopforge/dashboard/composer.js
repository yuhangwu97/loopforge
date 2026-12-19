// A task is started only after the user has seen the preflight for this exact configuration.
(() => {
  const template = `
    <form autocomplete="off">
      <header>
        <h2 id="dlg-title">New task</h2>
        <button class="btn btn-ghost" type="button" aria-label="Close" data-dismiss>
          <svg class="i" aria-hidden="true"><use href="/assets/icons.svg#close"/></svg>
        </button>
      </header>
      <div class="composer-body">
        <fieldset disabled>
          <label>Task name <span>(optional)</span>
            <input class="input" id="dlg-name" placeholder="Generated from strategy and path">
          </label>
          <label hidden>Saved project<select class="select" id="dlg-project"></select></label>
          <label>Target path
            <input class="input" id="dlg-target" placeholder="/path/to/project" required pattern=".*\\S.*"
              aria-describedby="dlg-path-hint" spellcheck="false">
          </label>
          <p id="dlg-path-hint">Use a file or directory on the machine running LoopForge.</p>
          <div class="composer-row">
            <label>Strategy<select class="select" id="dlg-strategy" required></select></label>
            <label>Executor or model<select class="select" id="dlg-model"></select></label>
          </div>
          <label hidden>Model ID
            <input class="input" id="dlg-custom" placeholder="API model ID or codex:model-id" spellcheck="false"
              pattern=".*\\S.*" disabled required>
          </label>
          <label>Check command
            <input class="input" id="dlg-eval" required pattern=".*\\S.*" spellcheck="false" aria-describedby="dlg-hint">
          </label>
          <p id="dlg-hint"></p>
          <details>
            <summary>Run limits <span id="dlg-limits"></span></summary>
            <div class="composer-row">
              <label>Max rounds
                <input class="input" id="dlg-rounds" type="number" value="10" min="1" max="100" required>
              </label>
              <label>Score threshold
                <input class="input" id="dlg-threshold" type="number" value="0.9" min="0" max="1" step="any" required>
              </label>
            </div>
          </details>
          <div class="composer-options">
            <label><input type="checkbox" id="dlg-review" checked> Review each diff before writing</label>
            <label><input type="checkbox" id="dlg-sandbox"> Run checks in Docker (offline)</label>
            <p id="dlg-impact"></p>
          </div>
        </fieldset>
        <div id="dlg-result" tabindex="-1" role="status" aria-live="polite" hidden></div>
      </div>
      <footer>
        <button class="btn btn-secondary" type="button" data-dismiss>Cancel</button>
        <button class="btn btn-primary" type="submit" id="dlg-submit" disabled>Loading…</button>
      </footer>
    </form>`;

  async function request(path, body) {
    const options = {signal: AbortSignal.timeout(15000)};
    if (body) Object.assign(options, {method: 'POST', headers: {'Content-Type': 'application/json'}, body});
    const response = await fetch(BASE + '/api/v1/' + path, options);
    const data = await response.json();
    if (!response.ok) {
      const detail = Array.isArray(data.detail)
        ? data.detail.map(e => e.loc.slice(2).join('.') + ' · ' + e.msg).join('\n')
        : data.detail;
      throw new Error(detail || response.statusText);
    }
    return data;
  }

  function fillModels(menu, {default_model, models, runners}) {
    for (const {id, provider, available} of models) {
      const label = id === 'codex' ? 'Codex CLI' : id === 'claude-code' ? 'Claude Code CLI' : id;
      const suffix = available ? '' : (provider in runners ? ' · not found' : ' · no key');
      menu.add(new Option(label + suffix, id));
    }
    menu.add(new Option('Other model…', ''));
    menu.value = default_model;
  }

  const examples = new Map([
    ['fix', 'python -m pytest -q -x'],
    ['generate', 'python -m pytest -q tests/test_parser.py'],
    ['optimize', 'python benchmark.py'],
    ['refactor', 'python complexity.py'],
    ['review', 'ruff check .'],
  ]);

  window.openDialog = (strategyName, path='') => {
    if (window.sessionRole !== 'owner') return;
    strategyName ||= 'fix';
    if (document.getElementById('task-composer')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'task-composer';
    dialog.setAttribute('aria-labelledby', 'dlg-title');
    dialog.innerHTML = template;
    const el = name => dialog.querySelector('#dlg-' + name);
    const form = dialog.querySelector('form');
    const fields = form.querySelector('fieldset');
    const submit = el('submit');
    const result = el('result');
    let checkedBody = null;
    let starting = false;

    const dismiss = dialog.querySelectorAll('[data-dismiss]');
    dismiss.forEach(button => button.onclick = () => dialog.close());
    dialog.oncancel = event => { if (starting) event.preventDefault(); };
    dialog.onclose = () => dialog.remove();
    form.addEventListener('invalid', event => {
      const limits = event.target.closest('details');
      if (limits) limits.open = true;
    }, true);

    function update() {
      checkedBody = null;
      result.hidden = true;
      submit.textContent = 'Check setup';
      el('custom').parentElement.hidden = el('custom').disabled = Boolean(el('model').value);
      const strategy = el('strategy').value;
      el('eval').placeholder = examples.get(strategy) || 'Enter a trusted command';
      el('hint').textContent = strategy === 'optimize' ? 'Report one metric, such as time: 120ms or ops/sec: 2500.'
        : strategy === 'refactor' ? 'Verify behavior and report a score, such as complexity: 15.'
        : 'Use a trusted command that exits with a nonzero code on failure.';
      const rounds = el('rounds').value;
      el('limits').textContent = `${rounds} ${rounds === '1' ? 'round' : 'rounds'} · ${el('threshold').value} target`;
      const location = el('sandbox').checked ? 'in Docker' : 'on the host';
      const effect = el('review').checked
        ? 'Approved edits change your files directly.'
        : 'Edits change your files automatically, without approval.';
      el('impact').textContent = `Checks run ${location} before any review. ${effect}`;
      el('impact').classList.toggle('composer-risk', !el('review').checked);
    }

    function payload() {
      const path = el('target').value;
      const strategy = el('strategy').value;
      return JSON.stringify({config: {
        name: el('name').value.trim() || strategy + ' · ' + (path.split(/[\\/]/).filter(Boolean).pop() || path),
        strategy,
        target: {path},
        llm_model: el('model').value || el('custom').value.trim(),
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

    async function load() {
      submit.disabled = true;
      submit.textContent = 'Loading…';
      result.hidden = true;
      const [strategies, env, projects] = await Promise.all([
        request('strategies'), request('executors'), request('projects?brief=true')
      ]);
      if (!dialog.open) return;
      if (!strategies.some(item => item.name === strategyName)) {
        throw new Error('This strategy is unavailable. Check the installed strategies.');
      }
      for (const item of strategies) el('strategy').add(new Option(item.name, item.name));
      el('strategy').value = strategyName;
      fillModels(el('model'), env);
      el('target').value = path;
      el('project').parentElement.hidden = !projects.length;
      fillProjects(el('project'), el('target'), projects);
      update();
      submit.disabled = fields.disabled = false;
      el('name').focus();
    }

    function loadOptions() {
      load().catch(error => {
        if (!dialog.open) return;
        report('error', ['Could not load task options.', error.message]);
        submit.textContent = 'Retry';
        submit.disabled = false;
      });
    }

    // A fast preflight must not turn a double click into permission to run.
    submit.onclick = event => { if (event.detail > 1) event.preventDefault(); };
    form.oninput = update;
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      if (fields.disabled) return loadOptions();
      const body = payload();
      starting = checkedBody === body;
      submit.disabled = fields.disabled = true;
      dismiss.forEach(button => button.disabled = starting);
      submit.textContent = starting ? 'Starting…' : 'Checking…';
      try {
        if (starting) {
          const task = await request('loops', body);
          dialog.close();
          toast('Task created', 'success');
          await openTask(task.id);
          return;
        }
        const {errors, warnings} = await request('loops/preflight', body);
        if (!dialog.open) return;
        checkedBody = errors.length ? null : body;
        if (errors.length) report('error', errors);
        else if (warnings.length) report('warning', ['Before you start', ...warnings]);
        else report('ok', ['Setup looks good. No commands have run yet.']);
      } catch (error) {
        checkedBody = null;
        if (dialog.open) report('error', starting
          ? [error.message, 'Check Tasks before retrying. The server may have received this request.']
          : [error.message]);
        else if (starting) toast('Task created. Refresh Tasks to see its progress.', 'error');
      } finally {
        starting = false;
        dismiss.forEach(button => button.disabled = false);
        submit.disabled = fields.disabled = false;
        submit.textContent = checkedBody ? 'Start task' : 'Check setup';
      }
    };

    document.body.append(dialog);
    dialog.showModal();
    loadOptions();
  };
})();
