// A task has its own route so reviews remain reachable across filters, reloads and retries.
let detailVersion = 0;
let lastDetail = '';

function formatDiff(diff) {
  const lines = String(diff).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return '<pre class="patch">' + lines.map(line => {
    const kind = /^(--- |\+\+\+ |@@|diff --git )/.test(line) ? 'meta'
      : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'remove' : '';
    return `<span class="${kind}">${esc(line)}</span>`;
  }).join('\n') + '</pre>';
}

function checkOutput(label, code, output) {
  if (code == null && !output) return '';
  const status = code == null ? '' : `<span class="${code === 0 ? 'pass' : 'fail'}">Exit ${code}</span>`;
  return `<div class="check"><strong>${label}</strong>${status}<pre>${esc(output || '(no output)')}</pre></div>`;
}

function runInfo(loop, demo, workflow) {
  const {constraints, strategy, llm_model, target} = loop.config;
  const fields = [
    ['Strategy', strategy],
    ...(!workflow ? [['Model', demo ? 'Offline demo' : llm_model],
      ['Approval', constraints.require_approval ? 'Each edit' : 'Automatic']] : [['Approval','Final patch']]),
    ['Checks', constraints.sandbox ? 'Docker · offline' : 'Host shell'],
    ['Tokens', loop.total_tokens.toLocaleString()],
    ['Best score', loop.rounds.length ? loop.best_score.toFixed(2) : '—'],
    ['Created', new Date(loop.created_at).toLocaleString()],
  ];
  return `<aside class="run-info"><h2>Run details</h2>
    <dl>${fields.map(([key,value]) => `<div><dt>${key}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
    <div class="run-path">Target<code>${demo ? 'Temporary directory' : esc(target.path)}</code>
    ${workflow ? 'Steps' : 'Check command'}<code>${demo ? 'python -I -B addition.py' : esc(constraints.evaluation)}</code></div>
    ${demo ? '<p>The model response is scripted. Checks run locally, and the temporary files are removed when the demo ends.</p>' : ''}
  </aside>`;
}

function reviewPanel(review, demo, workflow) {
  const impact = workflow ? 'Approval writes the final patch to your original project.'
    : demo ? 'This edit only affects the temporary demo.' : 'Approval writes this edit directly to your target and runs the check again.';
  return `<section class="review-box">
    <h2>${icon('diff')}${esc(review.goal)}</h2>
    ${workflow ? '' : checkOutput('Before',review.baseline_exit_code,review.baseline_output)}
    ${formatDiff(review.diff)}
    <p>${impact}</p>
    ${window.sessionRole !== 'owner' ? '<p>Only the workspace owner can decide on this change.</p></section>' : `
    <div class="review-controls">
      <button class="btn btn-secondary reject" data-decision="reject">Reject &amp; stop</button>
      ${review.can_rework ? '<button class="btn btn-secondary" data-decision="rework">Request rework</button>' : ''}
      <button class="btn btn-primary" data-decision="approve">${workflow ? 'Apply to project' : 'Apply &amp; check'}</button>
    </div>
    ${review.can_rework ? `<form id="rework-form" hidden>
      <label>What should the agent change?<textarea class="input" required maxlength="2000" rows="3"></textarea></label>
      <button class="btn btn-secondary" type="button" data-decision="cancel">Cancel</button>
      <button class="btn btn-primary">Send feedback</button>
    </form>` : ''}
  </section>`}`;
}

function workflowPanel(loop) {
  const meta = loop.config.metadata;
  const outcome = meta.published ? 'Applied to project' : loop.status === 'done' ? 'No changes needed'
    : loop.status === 'awaiting_approval' ? (meta.web ? 'Awaiting your approval' : 'Confirm in the terminal')
    : 'No changes applied';
  const owner = window.sessionRole === 'owner';
  return `<section class="workflow-summary">
    <strong>${esc(meta.completed)}/${esc(meta.step_count)} steps passed</strong> · ${outcome}
    ${meta.nodes ? '<div class="dag-progress">' + Object.entries(meta.nodes).map(([name,status]) =>
      `<span>${esc(name)} · <strong>${loop.interrupted && status === 'running' ? 'interrupted' : esc(status)}</strong></span>`).join('') + '</div>' : ''}
    <div class="workflow-actions">
      ${meta.workflow ? '<button class="btn btn-secondary btn-sm" data-workflow="loadRun">Open in editor</button>' : ''}
      ${owner && loop.managed && isRunning(loop.status) ? '<button class="btn btn-secondary btn-sm" data-workflow="stop">Stop workflow</button>' : ''}
    </div>
    ${workflowEditor.evidence(meta,loop.id)}
    ${meta.final_diff && !loop.pending_review ? '<details><summary>Final diff</summary>' + formatDiff(meta.final_diff) + '</details>' : ''}
  </section>`;
}

function roundPanel(round, open) {
  const [title, ...plan] = round.plan.split('\n');
  return `<details class="round"${open ? ' open' : ''}>
    <summary><span>Round ${round.round_number}</span> ${esc(title || 'No plan recorded')}</summary>
    <div class="round-body">
      <p class="result">${round.review ? esc(round.review) + ' · ' : ''}Score ${round.score.toFixed(2)} · ${esc(round.decision)} · ${round.tokens_used} tokens</p>
      ${plan.length ? `<p class="plan">${esc(plan.join('\n'))}</p>` : ''}
      ${checkOutput('Before',round.baseline_exit_code,round.baseline_output)}
      ${round.diff ? formatDiff(round.diff) : ''}
      ${checkOutput(round.baseline_exit_code == null ? 'Check' : 'After',round.exit_code,round.evaluation_output)}
      ${round.actions.map(a => `<div class="action ${a.error ? 'fail' : ''}">${icon(a.error ? 'failed' : 'done')}
        <span>${esc(a.description)}${a.error ? ' · ' + esc(a.error) : ''}</span>
        <small>${a.duration_ms ? a.duration_ms + ' ms' : ''}</small></div>`).join('')}
    </div></details>`;
}

function renderDetail(loop) {
  const demo = loop.web_kind === 'demo' || (!loop.web_kind && loop.config.llm_model === 'offline');
  const workflow = loop.config.strategy === 'workflow';
  const review = loop.pending_review;
  let html = `<a class="text-btn return" href="#tasks">${icon('back')}All tasks</a>
    <div class="heading"><h1>${esc(loop.config.name)}</h1>${loop.interrupted ? '<span class="badge failed">Interrupted</span>' : badge(loop.status)}</div>
    <div class="run-layout"><div class="run-body">`;
  html += recoveryPanel(loop, demo, workflow);
  if (loop.errors.length) {
    html += `<section class="errors"><strong>Errors</strong>${loop.errors.map(e => '<p>' + esc(e) + '</p>').join('')}</section>`;
  }
  if (workflow) html += workflowPanel(loop);
  if (review) html += reviewPanel(review, demo, workflow);
  else if (!workflow && loop.status === 'awaiting_approval') {
    html += '<p>Approval is unavailable here. Check the process that started this task.</p>';
  } else if (isRunning(loop.status) || loop.status === 'idle') {
    html += `<p class="notice">${icon('running')} ${esc(statusLabels[loop.status])} · Waiting for the next update…</p>`;
  } else if (demo && loop.status === 'done') {
    html += `<div class="notice pass">${icon('done')} The fix passed the check.
      ${window.sessionRole === 'owner' ? `<button class="text-btn" onclick="openDialog('fix')">Fix your own code ${icon('arrow')}</button>` : ''}</div>`;
  }
  if (loop.rounds.length) {
    html += loop.rounds.map((r,i) => roundPanel(r, !review && i === loop.rounds.length - 1)).join('');
  } else if (!review && !isRunning(loop.status) && loop.status !== 'idle') {
    html += '<p>No rounds recorded.</p>';
  }
  byId('detail').innerHTML = html + '</div>' + runInfo(loop,demo,workflow) + '</div>';
  document.querySelectorAll('[data-workflow]').forEach(b => {
    b.onclick = async () => {
      b.disabled = true;
      try { await workflowEditor[b.dataset.workflow](loop.id); }
      finally { b.disabled = false; }
    };
  });
  if (review && window.sessionRole === 'owner') bindReview(loop.id, review);
  bindRecovery(loop);
}

function bindReview(loopId, review) {
  const box = document.querySelector('.review-box');
  const form = byId('rework-form');
  const controls = box.querySelector('.review-controls');
  let pending = false;
  async function submit(approve, feedback) {
    if (pending) return;
    pending = true;
    box.querySelectorAll('button').forEach(b => b.disabled = true);
    try {
      await api('loops/' + loopId + '/review', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:review.id, approve, feedback})
      });
      toast(feedback ? 'Rework requested' : approve ? 'Approved. Applying changes…' : 'Edit rejected.');
    } catch (error) {
      toast(error.message,'error');
    } finally {
      await refresh(true);
      pending = false;
      box.querySelectorAll('button').forEach(b => b.disabled = false);
    }
  }
  box.querySelector('[data-decision=reject]').onclick = () => submit(false);
  box.querySelector('[data-decision=approve]').onclick = () => submit(true);
  if (!form) return;
  const field = form.querySelector('textarea');
  box.querySelector('[data-decision=rework]').onclick = () => {
    form.hidden = false;
    controls.hidden = true;
    field.focus();
  };
  box.querySelector('[data-decision=cancel]').onclick = () => {
    controls.hidden = false;
    form.hidden = true;
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (field.value.trim()) submit(false,field.value.trim());
    else field.focus();
  };
}

async function showDetail(id) {
  const version = ++detailVersion;
  const panel = byId('detail');
  if (panel.dataset.id !== id) {
    panel.dataset.id = id;
    lastDetail = '';
  }
  try {
    const loop = await api('loops/' + id);
    if (version !== detailVersion || selectedId !== id) return;
    const revision = JSON.stringify(loop);
    if (revision === lastDetail) return;
    renderDetail(loop);
    lastDetail = revision;
  } catch (error) {
    if (version !== detailVersion || selectedId !== id) return;
    lastDetail = '';
    panel.innerHTML = `<a class="text-btn return" href="#tasks">${icon('back')}All tasks</a>
      <p>Could not load task. ${esc(error.message)}</p><button class="text-btn" onclick="refresh(true)">Retry</button>`;
  }
}

function recoveryPanel(loop, demo, workflow) {
  const meta = loop.config.metadata;
  const source = loop.retry_of || (workflow && meta.resumed_from);
  const runLink = (id, label) => `<a class="text-btn" href="#tasks/${encodeURIComponent(id)}">${label} ${esc(id)} ${icon('arrow')}</a>`;
  let html = source ? runLink(source, 'Original run') : '';
  if (loop.retried_as) return html + runLink(loop.retried_as, 'Open retry');
  if (window.sessionRole !== 'owner') return html;
  if (!workflow && !demo && loop.managed && (isRunning(loop.status) || loop.status === 'paused')) {
    return html + '<div><button class="btn btn-secondary btn-sm" id="stop-task">Stop task</button></div>';
  }
  if (loop.status !== 'failed') return html;

  let label, description, commands;
  if (workflow) {
    const restored = loop.interrupted && meta.completed === meta.step_count && meta.final_diff && meta.patches?.length;
    if (meta.blocked || !meta.workflow || (!restored && meta.completed >= meta.step_count)) return html;
    label = restored ? 'Restore review' : loop.interrupted ? 'Resume workflow' : 'Retry failed step';
    description = restored
      ? 'Verify the saved patch against the original repository and request a new approval. No checks will run again.'
      : `Reuse ${meta.completed} completed steps. Unfinished steps and incomplete parallel groups will run again. Changes still require approval.`;
    if (!restored) {
      const pending = meta.workflow.steps.filter((step,index) =>
        meta.nodes ? meta.nodes[step.name] !== 'done' : index >= meta.completed);
      commands = JSON.stringify(pending, null, 2);
    }
  } else if (demo) {
    if (loop.web_kind !== 'demo') return html;
    label = 'Restart demo';
    description = 'Use a fresh temporary directory and ask for approval again. Your project stays untouched.';
  } else {
    if (!['fix','optimize','review','refactor','generate'].includes(loop.config.strategy)) return html;
    label = 'Retry task';
    description = 'Start at round one with the current files. Previous edits remain in place. Each new edit requires approval.';
    commands = loop.config.constraints.evaluation;
  }
  const where = loop.config.constraints.sandbox ? 'in Docker' : 'on the host';
  return html + `<section class="recovery">
    <div><strong>${loop.interrupted ? 'Run interrupted' : 'Retry in a new run'}</strong>
      <button class="btn btn-primary btn-sm" id="retry-open">${icon('refresh')}${label}</button></div>
    <p>${esc(description)}</p>
    <div id="retry-confirm" hidden>
      ${commands ? `<p>Review what will run ${where} for <code>${esc(loop.config.target.path)}</code>. Commands can have side effects, and model calls may incur charges. Verify that previous commands have stopped.</p>
        <pre>${esc(commands)}</pre>` : ''}
      <p id="retry-error" role="alert"></p>
      <div><button class="btn btn-secondary btn-sm" id="retry-cancel">Cancel</button>
        <button class="btn btn-primary btn-sm" id="retry-submit">Confirm retry</button></div>
    </div>
  </section>`;
}

function bindRecovery(loop) {
  const stop = byId('stop-task');
  if (stop) stop.onclick = async () => {
    if (!confirm('Stop this task? Earlier edits and command side effects may remain.')) return;
    stop.disabled = true;
    try {
      await api('loops/' + loop.id + '/stop', {method:'POST'});
      toast('Stop requested.');
      await refresh(true);
    } catch (error) { toast(error.message,'error'); }
    finally { stop.disabled = false; }
  };
  const open = byId('retry-open');
  if (!open) return;
  const panel = byId('retry-confirm'), submit = byId('retry-submit'), cancel = byId('retry-cancel');
  const errorBox = byId('retry-error');
  open.onclick = () => {
    open.hidden = true;
    panel.hidden = false;
    cancel.focus();
  };
  cancel.onclick = () => {
    panel.hidden = true;
    open.hidden = false;
    open.focus();
  };
  submit.onclick = async () => {
    submit.disabled = cancel.disabled = true;
    errorBox.textContent = '';
    try {
      const run = await api('loops/' + loop.id + '/retry', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({confirm:true})
      });
      await openTask(run.id);
    } catch (error) {
      errorBox.textContent = error.message;
    } finally {
      submit.disabled = cancel.disabled = false;
    }
  };
}
