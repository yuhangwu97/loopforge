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

// LoopForge emits paired unified diff headers, including /dev/null for new files.
function changeSummary(diff) {
  const files = [], lines = diff.split('\n');
  let added = 0, removed = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('--- ') && lines[i+1]?.startsWith('+++ b/') && lines[i+2]?.startsWith('@@ ')) {
      files.push(lines[++i].slice(6));
    } else if (lines[i].startsWith('+')) added++;
    else if (lines[i].startsWith('-')) removed++;
  }
  if (!files.length) return '';
  return `<div class="change-summary">
    <strong>${t(`变更 ${files.length} 个文件`, `Files changed · ${files.length}`)}</strong>
    <span class="pass">+${added}</span><span class="fail">−${removed}</span>
    <code>${files.map(esc).join(' · ')}</code>
  </div>`;
}

function checkOutput(label, code, output) {
  if (code == null && !output) return '';
  const status = code == null ? '' : `<span class="${code === 0 ? 'pass' : 'fail'}">${t('退出码','Exit')} ${esc(code)}</span>`;
  return `<div class="check"><strong>${esc(label)}</strong>${status}<pre>${esc(output || t('无输出','No output'))}</pre></div>`;
}

function reportsOnly(loop) {
  const steps = loop.config.metadata.workflow?.steps;
  return loop.config.strategy === 'workflow' && steps?.length && steps.every(s=>s.output && s.prompt);
}

function checkEnvironment(loop) {
  if (reportsOnly(loop)) {
    return t('仅生成文档','Documents only');
  }
  return loop.config.constraints.sandbox ? t('离线 Docker','Docker · offline') : t('本机终端','Host shell');
}

function runInfo(loop, demo, workflow) {
  const {constraints, strategy, llm_model, target, metadata} = loop.config;
  const fields = [
    [t('任务类型','Strategy'), strategyLabel(strategy)],
    ...(!workflow ? [[t('模型','Model'), demo ? t('离线演示','Offline demo') : llm_model],
      [t('审批','Approval'), constraints.require_approval ? t('逐次审批','Each edit') : t('自动执行','Automatic')]]
      : [[t('审批','Approval'), metadata.workflow?.steps?.every(step=>step.command || step.output) ? t('只读，不写回','Read only') : t('写入前审批','Before publication')]]),
    [t('检查环境','Checks'), checkEnvironment(loop)],
    ...(workflow ? [
      [t('完成步骤','Completed steps'), `${metadata.completed}/${metadata.step_count}`],
      [t('输出文件','Artifacts'), Object.keys(metadata.artifacts || {}).length]
    ] : [[t('最高分','Best score'), loop.rounds.length ? loop.best_score.toFixed(2) : '—']]),
    [t('Token 用量','Tokens'), loop.total_tokens.toLocaleString()],
    [t('创建时间','Created'), new Date(loop.created_at).toLocaleString(t('zh-CN','en-US'))]
  ];
  if (loop.finished_at) {
    const seconds = (Date.parse(loop.finished_at) - Date.parse(loop.created_at)) / 1000;
    if (seconds >= 0) fields.push([t('历时','Elapsed'), seconds.toFixed(1) + t(' 秒',' s')]);
  }
  return `<aside class="run-info"><h2>${t('运行信息','Run details')}</h2>
    <dl>${fields.map(([key,value]) => `<div><dt>${key}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
    <div class="run-path">${t('目标路径','Target')}<code>${demo ? t('临时目录','Temporary directory') : esc(target.path)}</code>
    ${workflow ? t('步骤','Steps') : t('检查命令','Check command')}<code>${demo ? 'python -I -B addition.py' : esc(workflow && metadata.nodes
      ? Object.keys(metadata.nodes).join(' · ') : constraints.evaluation)}</code></div>
    ${demo ? `<p>${t('演示采用预设回答，本机执行检查，结束后删除临时文件。','The demo uses a scripted response. Checks run locally and temporary files are deleted afterwards.')}</p>` : ''}
  </aside>`;
}

function reviewPanel(loop, demo, workflow) {
  const review = loop.pending_review;
  const impact = workflow ? t('批准后，将已验证的补丁直接写入原项目。','Approval writes the verified patch directly to the original project.')
    : demo ? t('批准后，只修改演示临时文件并重新检查。','Approval edits only the temporary demo file and repeats the check.')
    : t('批准后，将直接修改目标文件，再运行下方检查命令。','Approval edits the target files directly and reruns the check below.');
  const target = demo ? t('演示临时目录','Temporary demo directory') : loop.config.target.path;
  return `<section class="review-box">
    <h2>${icon('diff')}${workflow ? t('全部步骤已通过，请核对最终变更','All steps passed. Review the final changes') : demo ? t('修正加法计算','Fix addition') : esc(review.goal)}</h2>
    ${workflow ? '' : checkOutput(t('修改前','Before'),review.baseline_exit_code,review.baseline_output)}
    ${changeSummary(review.diff)}
    ${formatDiff(review.diff)}
    <div class="review-impact">
      <strong>${t('写入位置','Write to')}</strong><code>${esc(target)}</code>
      <p>${impact}</p>
      ${workflow ? '' : `<strong>${checkEnvironment(loop)}</strong><code>${demo ? 'python -I -B addition.py' : esc(loop.config.constraints.evaluation)}</code>`}
    </div>
    ${window.sessionRole !== 'owner' ? `<p>${t('请联系工作区所有者审批这次变更。','Ask the workspace owner to review this change.')}</p></section>` : `
    <div class="review-controls">
      <button class="btn btn-secondary reject" data-decision="reject">${t('拒绝并停止','Reject &amp; stop')}</button>
      ${review.can_rework ? `<button class="btn btn-secondary" data-decision="rework">${t('要求返工','Request rework')}</button>` : ''}
      <button class="btn btn-primary" data-decision="approve">${workflow ? t('批准并写入项目','Apply to project') : t('批准并复查','Apply &amp; check')}</button>
    </div>
    ${review.can_rework ? `<form id="rework-form" hidden>
      <label>${t('请说明需要修改的内容，提交后将重新运行返工步骤及后续检查。','Describe the changes. Submitting repeats the rework step and downstream checks.')}<textarea class="input" required maxlength="2000" rows="3"></textarea></label>
      <button class="btn btn-secondary" type="button" data-decision="cancel">${t('取消','Cancel')}</button>
      <button class="btn btn-primary">${t('提交返工','Send feedback')}</button>
    </form>` : ''}
  </section>`}`;
}

function isProjectHealth(loop) {
  return loop.config.strategy === 'workflow' && ['Project health','Python 项目检查'].includes(loop.config.name);
}

function workflowReport(loop) {
  const lifecycle = window.lifecyclePanel(loop);
  if (lifecycle) return lifecycle;
  const meta = loop.config.metadata;
  const files = Object.entries(meta.artifacts || {});
  const health = isProjectHealth(loop);
  const lastReport = meta.workflow?.steps?.slice().reverse().find(step => step.output);
  const preferred = health ? 'summary.txt' : lastReport?.output;
  let index = files.findIndex(([name]) => name === preferred);
  if (index < 0) index = files.findIndex(([name]) => /(^|\/)(summary|report)\.(txt|md)$/i.test(name));
  const [name, item] = files[index] || [];
  if (!item) {
    const round = loop.rounds.at(-1);
    return round?.evaluation_output ? checkOutput(t('最后一步输出','Last step output'), round.exit_code, round.evaluation_output) : '';
  }
  let body = `<pre>${esc(item.content || t('文件为空','Empty file'))}</pre>`;
  // Recognize the bundled report by content as well as name. Custom reports stay intact.
  const match = health && name === 'summary.txt' && /^(Python [^\r\n]+)\r?\nSyntax OK\r?\n(\d+) Python files$/.exec(item.content.trim());
  if (match) {
    body = `<dl class="health-report">
      <div><dt>${t('运行环境','Runtime')}</dt><dd>${esc(match[1])}</dd></div>
      <div><dt>${t('语法检查','Syntax')}</dt><dd class="${match[2] === '0' ? '' : 'pass'}">${match[2] === '0' ? t('未发现文件','No files found') : t('通过','Passed')}</dd></div>
      <div><dt>${t('Python 文件','Python files')}</dt><dd>${match[2]}</dd></div>
    </dl>`;
  }
  return `<div class="report-heading"><strong>${t('检查报告','Report')}</strong><code>${esc(name)}</code>
    <button class="text-btn" data-report="${index}">${t('下载报告','Download report')}</button></div>${body}`;
}

function stepsPassed(meta) {
  return `${esc(meta.completed)}/${esc(meta.step_count)} ${t('步已通过','steps passed')}`;
}

function completionPanel(loop, demo, workflow) {
  const meta = loop.config.metadata;
  if (workflow) {
    const count = `${esc(meta.completed)}/${esc(meta.step_count)}`;
    const title = reportsOnly(loop) ? count + t(' 篇文档已生成',' documents generated') : stepsPassed(meta);
    const outcome = meta.published ? t('已将补丁写入项目','Patch applied to project') : t('无需写入项目','No patch to apply');
    return `<section class="workflow-summary outcome">
      <h2>${icon('done')}${title}<small>${outcome}</small></h2>
      ${meta.published && meta.final_diff ? changeSummary(meta.final_diff) : ''}
      ${workflowReport(loop)}
    </section>`;
  }
  const round = loop.rounds.at(-1);
  const writes = loop.rounds.filter(r => r.actions.some(a => a.tool === 'write_file' && !a.error) && r.decision !== 'backtrack');
  const checked = round?.exit_code === 0;
  const title = checked ? t('检查通过','Check passed') : t('任务已结束','Task finished');
  const outcome = demo ? t('演示结束，临时文件已清理','Demo finished. Temporary files removed.')
    : writes.length ? t(`已写入 ${writes.length} 次修改`, `Edits applied · ${writes.length}`)
    : t('无保留的文件修改记录','No retained file edits recorded');
  return `<section class="workflow-summary outcome">
    <h2>${icon('done')}${title}<small>${outcome}</small></h2>
    ${writes.length && writes.at(-1) === round && round.diff ? changeSummary(round.diff) : ''}
    ${round ? checkOutput(writes.at(-1) === round ? t('修改后复查','After edit') : t('最终检查','Final check'),round.exit_code,round.evaluation_output) : ''}
    ${demo && window.sessionRole === 'owner' ? `<button class="text-btn" onclick="openDialog('fix')">${t('修复自己的代码','Fix your own code')} ${icon('arrow')}</button>` : ''}
  </section>`;
}

function failurePanel(loop, workflow) {
  const meta = loop.config.metadata;
  const title = loop.interrupted ? t('运行中断','Run interrupted')
    : workflow && meta.completed === meta.step_count ? t('项目写入失败','Publication failed')
    : workflow && meta.current_step ? t('失败步骤','Failed step') + ' · ' + esc(meta.current_step)
    : t('任务失败','Task failed');
  const round = workflow ? loop.rounds.slice().reverse().find(r =>
    r.plan.startsWith(meta.current_step + ' · ') && r.exit_code && !r.score) : loop.rounds.at(-1);
  const errors = loop.errors;
  return `<section class="errors">
    <h2>${icon('failed')}${title}</h2>
    ${errors.length ? `<p>${esc(errors.at(-1).replace(/Check exited (-?\d+)$/,t('检查未通过，退出码 $1','Check exited $1')))}</p>` : ''}
    ${round?.exit_code ? checkOutput(t('检查输出','Check output'),round.exit_code,round.evaluation_output) : ''}
    ${errors.length > 1 ? `<details><summary>${t('之前的错误','Earlier errors')}</summary>
      ${errors.slice(0,-1).map(e => `<p>${esc(e)}</p>`).join('')}</details>` : ''}
    ${loop.interrupted ? `<p>${t('请先核对项目文件，确认上次命令已停止。','Check your project files and confirm that previous commands have stopped.')}</p>` : ''}
    ${!workflow && round?.decision === 'backtrack' ? `<p>${t('本轮触发回滚，请核对项目文件。','Rollback was requested in this round. Verify the project files.')}</p>` : ''}
  </section>`;
}

function workflowPanel(loop) {
  const meta = loop.config.metadata;
  const editing = meta.workflow ? `<button class="btn btn-secondary btn-sm" data-workflow="loadRun">${t('在编辑器中打开','Open in editor')}</button>` : '';
  const stopping = window.sessionRole === 'owner' && loop.managed && isRunning(loop.status)
    ? `<button class="btn btn-secondary btn-sm" data-workflow="stop">${t('停止工作流','Stop workflow')}</button>` : '';
  const labels = {...statusLabels, pending:t('等待中','Pending'), running:loop.interrupted ? t('已中断','Interrupted') : t('运行中','Running')};
  const evidence = workflowEditor.evidence(meta,loop.id);
  return `<section class="workflow-summary">
    <div class="workflow-actions">
      <strong>${loop.status === 'done' ? t('工作流详情','Workflow details') : stepsPassed(meta)}</strong>
      ${editing}${stopping}
    </div>
    ${meta.nodes ? '<div class="dag-progress">' + Object.entries(meta.nodes).map(([name,status]) =>
      `<span>${esc(name)} · <strong class="${status === 'done' ? 'pass' : status === 'failed' ? 'fail' : ''}">${esc(labels[status] || status)}</strong></span>`).join('') + '</div>' : ''}
    ${evidence ? `<details><summary>${meta.artifacts?.['03-adr.md'] ? t('原始产物与返工记录','Original documents and rework') : t('输出文件与返工记录','Artifacts and rework history')}</summary>${evidence}</details>` : ''}
    ${meta.final_diff && !loop.pending_review ? `<details><summary>${t('最终变更','Final diff')}</summary>${formatDiff(meta.final_diff)}</details>` : ''}
  </section>`;
}

function roundPanel(round, workflow) {
  const [title, ...plan] = round.plan.split('\n');
  const reviews = {approved:t('已批准','Approved'),rejected:t('已拒绝','Rejected'),cancelled:t('已取消','Cancelled')};
  const decisions = {stop:t('停止','Stop'),continue:t('继续','Continue'),backtrack:t('回滚','Backtrack'),change_strategy:t('更换策略','Change strategy')};
  const label = workflow ? t(`记录 ${round.round_number}`,`Record ${round.round_number}`) : t(`第 ${round.round_number} 轮`,`Round ${round.round_number}`);
  return `<details class="round">
    <summary><span>${label}</span> ${esc(title || t('没有计划记录','No plan recorded'))}</summary>
    <div class="round-body">
      <p class="result">${round.review ? esc(reviews[round.review] || round.review) + ' · ' : ''}${t('得分','Score')} ${round.score.toFixed(2)} · ${esc(decisions[round.decision] || round.decision)} · ${round.tokens_used} ${t('词元','tokens')}</p>
      ${plan.length ? `<p class="plan">${esc(plan.join('\n'))}</p>` : ''}
      ${checkOutput(t('修改前','Before'),round.baseline_exit_code,round.baseline_output)}
      ${round.diff ? formatDiff(round.diff) : ''}
      ${checkOutput(round.baseline_exit_code == null ? t('检查','Check') : t('修改后','After'),round.exit_code,round.evaluation_output)}
      ${round.actions.map(a => `<div class="action ${a.error ? 'fail' : ''}">${icon(a.error ? 'failed' : 'done')}
        <span>${esc(a.description)}${a.error ? ' · ' + esc(a.error) : ''}</span>
        <small>${a.duration_ms ? a.duration_ms + t(' 毫秒',' ms') : ''}</small></div>`).join('')}
    </div></details>`;
}

// Refresh links on navigation or explicit changes. Live progress rerenders reuse the same request.
let taskDelivery;
async function refreshTaskDelivery(id) {
  const entry = taskDelivery;
  if (!entry || entry.id !== id || selectedId !== id || entry.pending) return;
  entry.pending = true;
  try {
    entry.data = await api('loops/'+encodeURIComponent(id)+'/delivery');
  } catch (error) {
    entry.data = {error:error.message};
  } finally {
    entry.pending = false;
    drawTaskDelivery(entry);
  }
}

function drawTaskDelivery(entry) {
  const bar = byId('run-delivery');
  if (!bar || entry !== taskDelivery || entry.id !== selectedId || !entry.data) return;
  const {delivery_id:id,title,source_id:source,children,error} = entry.data;
  const taskLink = (taskId,caption) => `<a class="text-btn" href="#tasks/${encodeURIComponent(taskId)}">${esc(caption)} ${icon('arrow')}</a>`;
  if (error) {
    bar.innerHTML = `<span>${esc(error)}</span> <button class="text-btn">${t('重试','Retry')}</button>`;
    bar.querySelector('button').onclick = () => refreshTaskDelivery(entry.id);
    return;
  }
  const parts = [];
  if (id) {
    parts.push(`<a class="text-btn" href="#deliveries/${encodeURIComponent(id)}">${icon('tasks')}${t('交付单','Delivery')} · ${esc(title || id)}</a>`);
  } else if (window.sessionRole === 'owner') {
    parts.push(`<button class="text-btn">${icon('plus')}${t('关联到交付单','Link to delivery')}</button>`);
  }
  if (source) parts.push(taskLink(source,t('来源决策','Source decision')+' · ADR-'+source));
  for (const child of children || []) parts.push(taskLink(child,t('后续任务','Follow-up')+' · '+child));
  bar.innerHTML = parts.join('');
  const attach = bar.querySelector('button');
  if (attach) attach.onclick = () => window.deliveryDesk.attachTask(entry.loop);
}

function runKnowledge(loop) {
  const entries = loop.config.metadata.knowledge;
  if (loop.web_kind!=='workflow' || !entries?.length) return '';
  return `<details class="run-records run-knowledge"><summary>${t('本次引用的项目知识','Project references')} · ${entries.length}</summary>
    <p>${t('这里保留运行时的版本。打开知识条目可核对最新内容和来源。','These versions were selected at launch. Open an entry to check its current text and source.')}</p>
    ${entries.map(item=>`<article><a href="#knowledge/${encodeURIComponent(item.id)}">
      ${icon('knowledge')}${esc(item.title)} · v${esc(item.version)}${icon('arrow')}</a><p>${esc(item.content)}</p></article>`).join('')}
  </details>`;
}

function renderDetail(loop) {
  const demo = loop.web_kind === 'demo' || (!loop.web_kind && loop.config.llm_model === 'offline');
  const workflow = loop.config.strategy === 'workflow';
  const meta = loop.config.metadata;
  const review = loop.pending_review;
  const name = displayTaskName({name:loop.config.name,strategy:loop.config.strategy,web_kind:loop.web_kind});
  let html = `<a class="text-btn return" href="#tasks">${icon('back')}${t('全部任务','All tasks')}</a>
    <div class="heading"><h1>${esc(name)}</h1>${loop.interrupted ? `<span class="badge failed">${t('已中断','Interrupted')}</span>` : badge(loop.status)}</div>
    ${['workflow','task'].includes(loop.web_kind) ? '<div id="run-delivery"></div>' : ''}
    <div class="run-layout"><div class="run-body">`;
  if (!workflow && meta.goal) html += `<div class="task-goal"><strong>${t('任务目标','Goal')}</strong>${esc(meta.goal)}</div>`;
  if (review) html += reviewPanel(loop, demo, workflow);
  else if (loop.status === 'done') html += completionPanel(loop,demo,workflow);
  else if (loop.status === 'failed') html += failurePanel(loop,workflow);
  else if (loop.status === 'awaiting_approval') {
    const where = workflow && !meta.web ? t('请返回启动工作流的终端审批。','Approve in the terminal where this workflow started.')
      : t('当前页面无法审批，请联系启动任务的工作区所有者，在原服务中处理。','Ask the owner to review this task in the service that started it.');
    html += `<p class="notice">${icon('clock')}${where}</p>`;
  } else if (loop.status === 'cancelled') {
    html += `<p class="notice">${icon('clock')}${t('任务已停止。先前的修改或命令产生的影响可能仍然存在。','Task stopped. Previous edits or command side effects may remain.')}</p>`;
  } else if (isRunning(loop.status) || loop.status === 'idle') {
    html += `<p class="notice">${icon('running')} ${esc(statusLabels[loop.status])} · ${workflow && meta.current_step ? esc(meta.current_step) : t('等待下一次更新…','Waiting for the next update…')}</p>`;
  }
  if (loop.status !== 'failed' && loop.errors.length) {
    html += `<section class="errors"><strong>${t('错误记录','Errors')}</strong>${loop.errors.map(e => '<p>' + esc(e) + '</p>').join('')}</section>`;
  }
  html += runKnowledge(loop);
  html += window.changesPanel(loop);
  html += recoveryPanel(loop,demo,workflow);
  if (window.sessionRole==='owner' && ['task','workflow'].includes(loop.web_kind) &&
      (loop.status==='failed' || (loop.status==='done' && (loop.retry_of || workflow && meta.reworks?.length)))) {
    html += `<div><button class="text-btn" id="run-retro">${icon('knowledge')}${t('查看复盘草稿','Review retrospective')}${icon('arrow')}</button></div>`;
  }
  html += window.timelinePanel(loop);
  if (workflow) html += workflowPanel(loop);
  if (loop.rounds.length) {
    html += `<details class="run-records"><summary>${t('本次执行记录','Execution log')} · ${loop.rounds.length}</summary>
      ${loop.rounds.map(r => roundPanel(r,workflow)).join('')}</details>`;
  } else if (!review && !isRunning(loop.status) && loop.status !== 'idle') {
    html += `<p class="result">${t('本次没有新的执行记录。','No new execution records for this run.')}</p>`;
  }
  const panel = byId('detail');
  // Keep expanded log entries and output files open as later steps arrive.
  const logItems = '.run-records, .run-records details, .workflow-summary:not(.change-set) details';
  const opened = new Set(Array.from(panel.querySelectorAll(logItems))
    .filter(d => d.open).map(d => d.querySelector('summary')?.textContent.trim().replace(/ · \d+$/, '')));
  panel.innerHTML = html + '</div>' + runInfo(loop,demo,workflow) + '</div>';
  panel.dataset.review = review?.id || '';
  const retro = byId('run-retro');
  if (retro) retro.onclick = () => window.knowledgeDesk.fromRetro('run',loop.id,loop.config.target.path);
  for (const d of panel.querySelectorAll(logItems)) {
    if (opened.has(d.querySelector('summary')?.textContent.trim().replace(/ · \d+$/, ''))) d.open = true;
  }
  if (byId('run-delivery')) {
    if (taskDelivery?.id !== loop.id) taskDelivery = {id:loop.id};
    taskDelivery.loop = loop;
    if (taskDelivery.data) drawTaskDelivery(taskDelivery);
    else refreshTaskDelivery(loop.id);
  }
  window.bindLifecycle(loop);
  window.bindChanges(loop);
  window.bindTimeline(loop);
  const download = panel.querySelector('[data-report]');
  if (download) download.onclick = () => workflowEditor.download(loop.id,Number(download.dataset.report));
  panel.querySelectorAll('[data-workflow]').forEach(b => {
    b.onclick = async () => {
      if (b.dataset.workflow === 'stop' && !confirm(t('停止工作流？已执行的命令可能仍有影响。','Stop workflow? Command side effects may remain.'))) return;
      b.disabled = true;
      try { await workflowEditor[b.dataset.workflow](loop.id); }
      finally { b.disabled = false; }
    };
  });
  if (review && window.sessionRole === 'owner') bindReview(loop.id, review);
  bindRecovery(loop);
}

function bindReview(loopId, review) {
  const box = byId('detail').querySelector('.review-box');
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
      toast(feedback ? t('已提交返工','Rework requested') : approve ? t('已批准，正在写入…','Approved. Applying changes…') : t('已拒绝本次修改。','Edit rejected.'));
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
    const revision = t('中','en') + window.sessionRole + JSON.stringify(loop);
    if (revision === lastDetail) {
      if (panel.querySelector('[data-since]')) window.bindTimeline(loop);
      return;
    }
    if (loop.pending_review?.id && panel.dataset.review === loop.pending_review.id &&
        panel.querySelector('#rework-form:not([hidden])')) return;
    renderDetail(loop);
    lastDetail = revision;
  } catch (error) {
    if (version !== detailVersion || selectedId !== id) return;
    lastDetail = '';
    panel.innerHTML = `<a class="text-btn return" href="#tasks">${icon('back')}${t('全部任务','All tasks')}</a>
      <p>${t('无法加载任务。','Could not load task.')} ${esc(error.message)}</p><button class="text-btn" onclick="refresh(true)">${t('重试','Retry')}</button>`;
  }
}

// Include both branches and every lane. The result of a new condition is unknown.
function retryCommands(steps) {
  return steps.flatMap(step => [
    step.command, step.evaluation, step.condition,
    ...retryCommands(step.then || []), ...retryCommands(step.otherwise || []),
    ...(step.parallel || []).flatMap(lane => retryCommands(lane.steps)),
    step.verify
  ].filter(Boolean));
}

function recoveryPanel(loop, demo, workflow) {
  const meta = loop.config.metadata;
  const source = loop.retry_of || (workflow && meta.resumed_from);
  const runLink = (id, label) => `<a class="text-btn" href="#tasks/${encodeURIComponent(id)}">${label} ${esc(id)} ${icon('arrow')}</a>`;
  let html = source ? runLink(source, workflow ? t('已从原工作流恢复','Resumed from') : t('原任务','Original run')) : '';
  if (loop.retried_as) return html + runLink(loop.retried_as, t('查看重试任务','Open retry'));
  if (window.sessionRole !== 'owner') {
    if (loop.status === 'failed') html += `<p class="notice">${t('请联系工作区所有者处理失败的任务。','Ask the workspace owner to review this failed run.')}</p>`;
    return html;
  }
  if (!workflow && !demo && loop.managed && (isRunning(loop.status) || loop.status === 'paused')) {
    return html + `<div><button class="btn btn-secondary btn-sm" id="stop-task">${t('停止任务','Stop task')}</button></div>`;
  }
  if (loop.status !== 'failed') return html;

  let label, description, commands, pending, restored;
  if (workflow) {
    restored = loop.interrupted && meta.completed === meta.step_count && meta.final_diff && meta.patches?.length && !meta.published;
    if (meta.blocked || !meta.workflow || (!restored && meta.completed >= meta.step_count)) {
      return html + `<p class="notice">${meta.workflow ? t('当前记录无法继续。请核对项目文件，在编辑器中调整工作流后重新运行。','This run cannot resume. Verify the project files and use the editor to start a new workflow.')
        : t('此记录没有保存工作流，请新建工作流。','No workflow was saved for this run. Start a new workflow.')}</p>`;
    }
    label = restored ? t('恢复审批','Restore review') : loop.interrupted ? t('继续工作流','Resume workflow') : t('重试失败步骤','Retry failed step');
    description = restored
      ? t('对照原项目验证已保存的补丁，并重新请求审批。不会重新执行检查。','Verify the saved patch against the original project and ask for fresh approval. No checks will run again.')
      : t(`复用 ${meta.completed} 个已完成步骤。未完成的步骤和并行组将重新运行，写入前仍需审批。`, `Reuse ${meta.completed} completed steps. Unfinished steps and incomplete parallel groups will run again. Changes still require approval.`);
    if (!restored) {
      pending = meta.workflow.steps.filter((step,index) =>
        meta.nodes ? meta.nodes[step.name] !== 'done' : index >= meta.completed);
      commands = retryCommands(pending).join('\n');
    }
  } else if (demo) {
    if (loop.web_kind !== 'demo') return html;
    label = t('重启演示','Restart demo');
    description = t('在新的临时目录中重新演示并请求审批，不影响你的项目。','Use a fresh temporary directory and ask for approval again. Your project stays untouched.');
  } else {
    if (!['fix','optimize','review','refactor','generate'].includes(loop.config.strategy)) return html;
    label = t('重试任务','Retry task');
    description = t('基于当前文件从第一轮重新检查。已写入的改动不会自动撤销，每次新修改都需要审批。','Start at round one with the current files. Previous edits remain in place. Each new edit requires approval.');
    commands = loop.config.constraints.evaluation;
  }
  return html + `<section class="recovery">
    <div><strong>${t('保留原记录，新建任务','Retry in a new run')}</strong>
      <button class="btn btn-primary btn-sm" id="retry-open">${icon('refresh')}${label}</button></div>
    <p>${esc(description)}</p>
    ${pending?.length ? `<p>${t('待运行','To run')} · ${pending.map(step => esc(step.name)).join(' · ')}</p>` : ''}
    <div id="retry-confirm" hidden>
      ${!demo ? `<p>${t('目标路径','Target')} · <code>${esc(loop.config.target.path)}</code></p>` : ''}
      ${!demo && !restored ? `<p>${t('请确认上次命令已停止。再次执行可能产生副作用，调用模型可能收费。','Verify that previous commands have stopped. Commands may have side effects and model calls may incur charges.')}</p>` : ''}
      ${loop.web_kind==='workflow' && meta.knowledge?.length ? `<p>${t('重试沿用上方的知识版本，并重新核对有效性。若有变更，请在编辑器重新选择后开始新任务。','Retry rechecks the original knowledge versions. If they changed, select them again in a new workflow.')}</p>` : ''}
      ${commands ? `<p>${t('可能执行的命令','Commands that may run')} · ${checkEnvironment(loop)}</p>
        <pre>${esc(commands)}</pre>` : ''}
      ${pending ? `<details><summary>${t('查看待运行的步骤配置','Review pending step configuration')}</summary>
        <pre>${esc(JSON.stringify(pending,null,2))}</pre></details>` : ''}
      <p id="retry-error" role="alert"></p>
      ${workflow ? `<button type="button" class="text-btn" id="retry-fresh" data-workflow="loadRun" hidden>${t('打开编辑器核对配置','Open editor to check settings')}${icon('arrow')}</button>` : ''}
      <div><button class="btn btn-secondary btn-sm" id="retry-cancel">${t('取消','Cancel')}</button>
        <button class="btn btn-primary btn-sm" id="retry-submit">${restored ? t('确认恢复审批','Confirm restore') : t('确认重试','Confirm retry')}</button></div>
    </div>
  </section>`;
}

function bindRecovery(loop) {
  const stop = byId('stop-task');
  if (stop) stop.onclick = async () => {
    if (!confirm(t('停止任务？之前的修改和已执行的命令可能仍有影响。','Stop this task? Earlier edits and command side effects may remain.'))) return;
    stop.disabled = true;
    try {
      await api('loops/' + loop.id + '/stop', {method:'POST'});
      toast(t('已请求停止任务。','Stop requested.'));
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
    submit.hidden = false;
    errorBox.textContent = '';
    if (byId('retry-fresh')) byId('retry-fresh').hidden = true;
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
    const fresh = byId('retry-fresh');
    if (fresh) fresh.hidden = true;
    try {
      const run = await api('loops/' + loop.id + '/retry', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({confirm:true})
      });
      await openTask(run.id);
    } catch (error) {
      errorBox.textContent = error.message;
      if (fresh && /Start a new (run|workflow)\.$/.test(error.detail || '')) {
        fresh.hidden = false;
        submit.hidden = true;
        fresh.focus();
      }
    } finally {
      submit.disabled = cancel.disabled = false;
    }
  };
}
