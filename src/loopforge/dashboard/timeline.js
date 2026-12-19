// The live run and its saved history share one source. No competing SSE consumer.
(() => {
  const labels = {
    check:t('运行检查','Check'), branch:t('选择分支','Branch'), parallel:t('并行执行','Parallel'),
    agent:t('智能体','Agent'), review:t('独立评审','Review'), report:t('生成报告','Report'),
    plan:t('初检与分析','Check and plan'), approval:t('写入审批','Approval'),
    act:t('执行操作','Action'), unchanged:t('无需修改','No edit needed'),
    write:t('写入修改','Write edit'), verify:t('修改后复查','Recheck'),
    evaluate:t('评估结果','Evaluate'), backtrack:t('撤销本轮变更','Undo round edits'),
    publish:t('写入原项目','Apply to project'), rework:t('按反馈返工','Rework'),
    pause:t('暂停','Pause'), resume:t('复用上次结果','Reuse previous results'),
    queued:t('已创建任务','Task created'), record:t('执行记录','Execution record'),
    rollback:t('回滚变更','Rolled back changes'), end:t('任务结束','Run finished')
  };
  const states = {
    running:t('进行中','Running'), waiting:t('待审批','Waiting'), failed:t('失败','Failed'),
    done:t('已完成','Done'), rejected:t('已拒绝','Rejected'), rework:t('已退回','Sent back'),
    cancelled:t('已停止','Stopped'), interrupted:t('已中断','Interrupted'),
    saved:t('已记录','Recorded'), idle:t('等待中','Queued'), paused:t('已暂停','Paused')
  };
  const health = {Workspace:'读取 Python 版本', Syntax:'检查 Python 语法', Inventory:'统计 Python 文件', Summary:'汇总报告'};
  function elapsed(start, end) {
    const ms = Math.max(0,(end ? Date.parse(end) : Date.now()) - Date.parse(start));
    if (!Number.isFinite(ms)) return '—';
    if (ms < 1000) return ms + ' ms';
    if (ms < 60000) return (ms/1000).toFixed(1) + ' s';
    return Math.floor(ms/60000) + 'm ' + (Math.floor(ms/1000)%60) + 's';
  }

  function rowsFor(loop, finished) {
    const meta = loop.config.metadata;
    const rows = [];
    if (loop.retry_of && meta.workflow) {
      rows.push({kind:'resume', started_at:loop.created_at, status:'saved', detail:loop.retry_of});
    }
    if (loop.timeline?.length) rows.push(...loop.timeline);
    // Runs from older versions have round boundaries but no action timestamps.
    else for (const r of loop.rounds) {
      rows.push({kind:'record', started_at:r.started_at, finished_at:r.finished_at, status:'saved',
        round_number:r.round_number, exit_code:r.exit_code, detail:r.plan});
    }
    if (finished) {
      rows.push({kind:'end', started_at:loop.finished_at || loop.updated_at,
        status:loop.interrupted ? 'interrupted' : loop.status,
        detail:loop.status === 'failed' ? loop.errors.at(-1) : ''});
    } else if (!rows.length) {
      rows.push({kind:'queued', started_at:loop.created_at, status:loop.status === 'idle' ? 'idle' : 'running'});
    }
    return rows;
  }

  function describe(row, loop) {
    const {kind, name, status, detail} = row;
    let title = labels[kind] || kind;
    if (kind === 'plan' && status === 'running') {
      title = row.exit_code != null ? t('分析检查结果','Analyzing results') : t('运行初检','Checking baseline');
    }
    if (kind === 'write' && loop.config.strategy === 'workflow') title = t('修改工作副本','Edit working copy');
    if (kind === 'check' && isProjectHealth(loop) && inChinese && Object.hasOwn(health,name)) title = health[name];
    else if (name) title += ' · ' + name;
    if (row.round_number) title = t('第 '+row.round_number+' 轮','Round '+row.round_number) + ' · ' + title;
    let note = detail;
    if (kind === 'branch' && ['then','otherwise'].includes(detail)) {
      note = detail === 'then' ? t('条件成立，进入 then','Condition met · then') : t('条件不成立，进入 otherwise','Condition unmet · otherwise');
    }
    if (kind === 'approval' && status === 'waiting') note = t('等待所有者核对差异','Waiting for the owner to review the diff');
    if (kind === 'resume') note = t('原任务','Previous run') + ' · ' + detail;
    if (kind === 'end' && status === 'done' && loop.config.strategy === 'workflow' && loop.config.metadata.published) {
      note = t('变更已写回原项目','Changes published to the project');
    }
    const command = loop.web_kind === 'demo' && row.command ? 'python -I -B addition.py' : row.command;
    return {title, note, command};
  }

  function rowHtml(loop, row, index, opened, early) {
    const {kind,status,started_at:start,finished_at:end,exit_code:code} = row;
    const {title,note,command} = describe(row,loop);
    const label = kind === 'approval' && status === 'done' ? t('已批准','Approved') : states[status];
    const live = status === 'running' || status === 'waiting';
    const duration = end || live ? elapsed(start,end) : '';
    const evidence = [
      command && `<code>${esc(command)}</code>`,
      code != null && `<span>${t('退出码','Exit')} ${esc(code)}</span>`,
      note && `<span>${esc(note)}</span>`
    ].filter(Boolean);
    const hint = status === 'failed' || kind === 'plan' ? note || command : command || note;
    const glyph = status === 'done' ? 'done' : status === 'running' ? 'running'
      : ['failed','interrupted','rejected'].includes(status) ? 'failed' : 'clock';
    const clock = start ? new Date(start).toLocaleTimeString(t('zh-CN','en-GB'),{hour12:false}) : '';
    const content = `<time datetime="${esc(start)}" title="${esc(start)}">${esc(clock)}</time>
      <span class="trace-mark">${icon(glyph)}</span>
      <span class="trace-text"><strong>${esc(title)}</strong>${hint ? `<small>${esc(hint)}</small>` : ''}</span>
      <span class="trace-status">${esc(label)}</span>
      <span class="trace-time" ${live ? `data-since="${esc(start)}"` : ''}>${duration}</span>
      ${evidence.length ? icon('right') : '<span></span>'}`;
    const key = index+'-'+esc(kind);
    return `<li data-state="${esc(status)}" ${early && !live && !opened.has(key) ? 'data-earlier' : ''}>
      ${evidence.length ? `<details data-action="${key}" ${opened.has(key)?'open':''}>
        <summary>${content}</summary><div class="trace-facts">${evidence.join('')}</div></details>`
      : `<div class="trace-row">${content}</div>`}
    </li>`;
  }

  window.timelinePanel = loop => {
    const finished = ['done','cancelled','failed'].includes(loop.status);
    const previous = document.querySelector('#detail .run-timeline');
    const same = previous?.dataset.run === loop.id;
    const opened = new Set(same ? Array.from(previous.querySelectorAll('details[open]'),el=>el.dataset.action) : []);
    const expanded = same && previous.classList.contains('show-all');
    const rows = rowsFor(loop,finished);
    const workflow = loop.config.strategy === 'workflow';
    const {completed, step_count:total} = loop.config.metadata;
    const progress = workflow && total ? `${completed}/${total} ${t('步','steps')}`
      : loop.current_round ? t(`第 ${loop.current_round} 轮`,`Round ${loop.current_round}`) : '';
    const earlier = rows.length - 7;
    const end = finished ? loop.finished_at || loop.updated_at : '';
    return `<section class="run-timeline${expanded?' show-all':''}" data-run="${esc(loop.id)}">
      <header><h2>${t('执行时间线','Execution timeline')}</h2>
        ${!finished ? `<span class="trace-live" role="status">${esc(statusLabels[loop.status] || loop.status)}</span>` : ''}
        <span class="trace-count">${esc(progress)}</span>
        <span ${!finished ? `data-since="${esc(loop.created_at)}"` : ''}>${elapsed(loop.created_at,end)}</span>
      </header>
      ${workflow && total ? `<progress aria-label="${t('已完成步骤','Completed steps')}" value="${esc(completed)}" max="${esc(total)}"></progress>` : ''}
      ${earlier > 0 ? '<button class="text-btn" data-history></button>' : ''}
      <ol>${rows.map((r,i)=>rowHtml(loop,r,i,opened,i<earlier)).join('')}</ol>
    </section>`;
  };

  // A rollback is a separate action after the run. Keep the original end time.
  window.showRollback = (loop,when,target) => {
    const panel = document.querySelector('#detail .run-timeline');
    if (panel?.dataset.run !== loop.id || panel.querySelector('[data-rollback]')) return;
    const row = {
      kind:'rollback', started_at:when,
      status:'done', detail:target
    };
    panel.querySelector('ol').insertAdjacentHTML('beforeend',rowHtml(loop,row,'restore',new Set(),false));
    panel.querySelector('li:last-child').dataset.rollback = '';
  };

  let timer;
  window.bindTimeline = () => {
    clearInterval(timer);
    const panel = document.querySelector('#detail .run-timeline');
    if (!panel) return;
    const more = panel.querySelector('[data-history]');
    if (more) {
      const sync = () => {
        const all = panel.classList.contains('show-all');
        more.setAttribute('aria-expanded',String(all));
        more.textContent = all ? t('收起早期记录','Hide earlier actions') : t('展开早期记录','Show earlier actions');
      };
      more.onclick = () => { panel.classList.toggle('show-all'); sync(); };
      sync();
    }
    const clocks = panel.querySelectorAll('[data-since]');
    if (!clocks.length) return;
    const update = () => {
      if (!panel.isConnected || panel.closest('[hidden]')) return clearInterval(timer);
      for (const el of clocks) el.textContent = elapsed(el.dataset.since);
    };
    update();
    timer = setInterval(update,1000);
  };
})();
