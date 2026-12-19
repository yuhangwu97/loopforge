// Project delivery records are persisted on the server. Run success never grants acceptance.
window.deliveryDesk = (() => {

  const root = byId('view-deliveries');
  const isOwner = () => window.sessionRole === 'owner';
  const path = id => 'deliveries/' + encodeURIComponent(id);
  const taskLink = id => '#tasks/' + encodeURIComponent(id);
  const fmt = iso => new Date(iso).toLocaleString(t('zh-CN','en'),{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const member = name => name === 'Local owner' ? t('本机所有者','Local owner') : name;
  const countTokens = d => d.runs.reduce((n,r)=>n+(r.total_tokens || 0),0).toLocaleString();
  const request = (url,body,method='POST')=>api(url, {method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const states = {
    open:[t('进行中','In progress'),'running'],
    ready:[t('待验收','Ready to verify'),'paused'],
    accepted:[t('已验收','Accepted'),'done'],
    needs_review:[t('需复核','Recheck'),'failed']
  };
  const reasons = {
    active_runs:t('还有任务正在执行或等待审批。','A run is active or waiting for approval.'),
    pending_decision:t('请先评审架构决策提案。','Review the proposed architecture decision first.'),
    rejected_decision:t('提案已拒绝，请提交新方案。','A decision was rejected. Propose a new option.'),
    invalid_decision:t('无法核实决策版本，请检查原始记录。','The decision version could not be verified.'),
    no_evidence:t('还没有可用于验收的执行结果。','No eligible execution evidence yet.')
  };
  const decision = {proposed:t('待评审','Proposed'),accepted:t('已接受','Accepted'),rejected:t('已拒绝','Rejected')};
  let items=[], projects=[], filter='', state='', search='', generation=0, timer;
  const stage = d => d.status==='open' && !d.blockers.length ? 'ready' : d.status;
  const pill = d => {
    const [label,tone] = states[stage(d)];
    return `<span class="badge ${tone}">${label}</span>`;
  };
  const btn = (action,label,glyph='',kind='secondary') =>
    `<button type="button" class="btn btn-${kind}" data-do="${action}">${glyph?icon(glyph):''}${label}</button>`;
  const link = (run,label,cls='text-btn') =>
    `<a class="${cls}" href="${taskLink(run.id)}">${esc(label)}${icon('arrow')}</a>`;
  const inProject = (target,base) => target && base &&
    (target===base || target.startsWith(base+'/') || target.startsWith(base+'\\'));
  const available = id => projects.some(p=>p.id===id && p.available);

  function project(id) {
    filter = id;
    state = search = '';
    if (id) rememberProject(id);
    switchView('deliveries');
  }

  async function load(id) {
    const key = ++generation;
    clearTimeout(timer);
    const url = id ? path(id) : 'deliveries';
    root.setAttribute('aria-busy','true');
    root.onclick = null;
    if (root.dataset.path !== url) root.innerHTML = `<p class="dl-muted">${t('正在读取交付记录…','Loading deliveries…')}</p>`;
    root.dataset.path = url;
    try {
      const [data, list] = await Promise.all([api(url), api('projects?brief=true')]);
      if (key!==generation || view!=='deliveries') return;
      projects = list;
      if (id) {
        showDetail(data);
        follow(data);
      } else {
        items = data;
        showList();
      }
    } catch (err) {
      if (key!==generation) return;
      root.innerHTML = `<a href="#deliveries" class="text-btn">${icon('back')}${t('交付单','Deliveries')}</a><p class="dl-warning" role="alert">${esc(err.message)}</p>`;
    } finally {
      if (key===generation) root.removeAttribute('aria-busy');
    }
  }

  // Refresh only while an associated execution is still live. Never replace an open form.
  function follow(d) {
    clearTimeout(timer);
    if (!d.blockers.includes('active_runs')) return;
    const key = generation;
    timer = setTimeout(async ()=>{
      if (view!=='deliveries' || key!==generation) return;
      if (document.hidden || byId('delivery-dialog')) return follow(d);
      try {
        const next = await api(path(d.id));
        if (key!==generation || view!=='deliveries') return;
        if (byId('delivery-dialog')) return follow(d);
        if (JSON.stringify(next)!==JSON.stringify(d)) showDetail(next);
        follow(next);
      } catch (e) { toast(e.message,'error'); }
    },3500);
  }

  function showList() {
    const options = new Map(projects.map(p=>[p.id,p.name]));
    for (const d of items) if (!options.has(d.project_id)) options.set(d.project_id,d.project_name+t(' · 已断开',' · disconnected'));
    if (filter && !options.has(filter)) filter='';
    const canCreate = isOwner() && projects.some(p=>p.available);
    root.innerHTML = `<div class="heading"><div><h1>${t('交付单','Deliveries')}</h1>
      <p>${t('一项需求可以关联多次运行。逐条核对证据后，再确认验收。','Group runs by goal and verify each requirement before accepting delivery.')}</p></div>
      ${canCreate?btn('create',t('新建交付单','New delivery'),'plus','primary'):''}</div>
      <div class="dl-filters">
        <select class="select" aria-label="${t('按项目筛选','Filter by project')}"><option value="">${t('全部项目','All projects')}</option>
          ${[...options].map(([id,name])=>`<option value="${esc(id)}">${esc(name)}</option>`).join('')}</select>
        <label class="search">${icon('search')}<input type="search" placeholder="${t('搜索目标、任务名或编号','Search goals, runs or IDs')}" aria-label="${t('搜索交付单','Search deliveries')}"></label>
      </div>
      <div class="dl-panel"><div class="dl-tabs" role="group" aria-label="${t('按交付状态筛选','Filter by status')}"></div>
      <div id="dl-records" aria-live="polite"></div></div>`;
    const select = root.querySelector('select'), input=root.querySelector('input');
    select.value=filter;
    input.value=search;
    select.onchange = () => {filter=select.value; renderRows();};
    input.oninput = () => {search=input.value; renderRows();};
    root.onclick = e=>{
      const b = e.target.closest('button');
      if (b?.dataset.do==='create') create();
      if (b?.dataset.state!==undefined) {
        state=b.dataset.state;
        renderRows();
        root.querySelector('[data-state="'+state+'"]').focus();
      }
      if (b?.dataset.do==='reset') { filter=state=search=''; showList(); }
    };
    renderRows();
  }

  function renderRows() {
    const term=search.trim().toLowerCase();
    const visible=items.filter(d=>(!filter || filter===d.project_id) &&
      (!term || [d.id,d.project_name,d.title,d.goal,...d.criteria,...d.runs.flatMap(r=>[r.name,r.id])].some(x=>x.toLowerCase().includes(term))));
    root.querySelector('.dl-tabs').innerHTML=['','open','ready','needs_review','accepted'].map(k=>{
      const total=visible.filter(d=>!k || stage(d)===k).length;
      return `<button data-state="${k}" aria-pressed="${state===k}">${k?states[k][0]:t('全部','All')} <span>${total}</span></button>`;
    }).join('');
    const rows=visible.filter(d=>!state || stage(d)===state);
    const body=byId('dl-records');
    if (!rows.length) {
      const empty=!items.length;
      const connected=projects.some(p=>p.available);
      body.innerHTML=`<div class="dl-empty"><span class="tile violet">${icon('deliveries')}</span>
        <h2>${empty?t('从一项能验收的需求开始','Start with a verifiable goal'):t('没有匹配的交付单','No matching deliveries')}</h2>
        <p>${empty?t('写下目标和验收条件，关联已有任务或发起新的检查。','Add acceptance criteria, then link existing runs or start a check.') : t('试试其他项目或交付状态。','Try another project or status.')}</p>
        ${!empty?btn('reset',t('清除筛选','Clear filters')): !isOwner()?'':connected?
          btn('create',t('新建交付单','New delivery'),'plus','primary'):
          `<a class="btn btn-secondary" href="#projects">${t('接入项目','Connect a project')}</a>`}
        </div>`;
      return;
    }
    body.innerHTML=rows.map(d=>`<a href="#${path(d.id)}" class="dl-row">
      <span class="tile violet">${icon('deliveries')}</span>
      <div class="dl-row-text"><strong>${esc(d.title)}</strong><small>${esc(d.project_name)} · ${esc(d.id)} · ${esc(timeAgo(d.created_at))}</small></div>
      <div class="dl-count">${d.criteria.length} ${t('项条件','criteria')} · ${d.runs.length} ${t('次运行','runs')}</div>
      ${pill(d)}${icon('right')}</a>`).join('');
  }


  function runRow(r,canEdit) {
    const label = r.decision_status ? 'ADR · '+(decision[r.decision_status]||t('需核对','Check version'))
      : r.rolled_back_to!=null ? t('已回滚','Rolled back')
      : r.invalidated ? t('需重新验证','Recheck required')
      : r.published ? t('已写入','Applied') : r.reports_only ? t('文档','Report')
      : r.eligible ? t('可作证据','Eligible') : '';
    const glyph = r.decision_status || r.reports_only ? 'book' : r.published ? 'diff' : 'checkfile';
    return `<div class="dl-run">
      <span class="tile ${glyph==='book'?'violet':'blue'}">${icon(glyph)}</span>
      <div class="dl-row-text"><a href="${taskLink(r.id)}">${esc(displayTaskName(r))}</a>
      <small><code>${esc(r.id)}</code> · ${esc(fmt(r.created_at))}
        ${r.source_id?` · <a href="${taskLink(r.source_id)}">ADR-${esc(r.source_id)}</a>`:''}
        ${r.retry_of?` · <a href="${taskLink(r.retry_of)}">${t('原任务','Original run')}</a>`:''}
      </small></div>
      <div class="dl-run-state">${label?`<small class="${r.rolled_back_to!=null?'stale':''}">${label}</small>`:''}${r.rolled_back_to!=null ? '' : badge(r.status)}</div>
      ${canEdit?`<button class="icon-btn" data-unlink="${esc(r.id)}" title="${t('解除关联','Unlink')}" aria-label="${esc(t('解除关联 ','Unlink ')+r.name)}">${icon('close')}</button>`:''}
    </div>`;
  }

  function nextStep(d,edit) {
    const approval=d.runs.find(r=>r.status==='awaiting_approval');
    const proposed=d.runs.find(r=>r.decision_status==='proposed');
    const active=d.runs.find(r=>r.active);
    const plan=d.runs.find(r=>r.decision_status==='accepted');
    const primary=(doWhat,label,glyph)=>edit?btn(doWhat,label,glyph,'primary'):'';
    const viewRun=(r,label)=>link(r,label,'btn btn-primary');
    if (d.status==='accepted') return [t('已完成人工验收','Acceptance recorded'),
      t('可以导出交付记录，供评审或归档。','Export a delivery record for review or archiving.'),btn('export',t('导出交付记录','Export record'),'book','primary')];
    if (d.status==='needs_review') return [t('证据已失效','Evidence needs review'),
      t('原验收证据已失效或关联改动已回滚，请重新打开并复核。','Reopen this delivery and replace evidence that was rolled back or invalidated.'),isOwner()?btn('reopen',t('重新打开','Reopen'),'refresh','primary'):''];
    if (approval) return [t('核对写入范围','Check the patch'),approval.name,viewRun(approval,t('查看差异','Review diff'))];
    if (proposed) return [t('评审架构提案','Review the proposal'),proposed.name,viewRun(proposed,t('查看决策','View decision'))];
    if (active) return [t('查看执行进度','Check progress'),active.name,viewRun(active,t('执行时间线','View timeline'))];
    if (d.blockers.includes('invalid_decision')) return [t('核对决策记录','Check decision record'),reasons.invalid_decision,''];
    if (d.blockers.includes('rejected_decision')) return [t('调整技术方案','Revise the proposal'),reasons.rejected_decision,primary('adr',t('重新拟定 ADR','New ADR'),'book')];
    if (stage(d)==='ready') return [t('核对验收条件','Verify the outcome'),
      t('请逐项选择任务并记录实际观察到的结果。','Choose a run and record what happened for each criterion.'),primary('accept',t('逐项验收','Verify criteria'),'done')];
    if (plan && !d.runs.some(r=>r.source_id===plan.id)) return [t('基于决策实施','Implement the decision'),
      t('已接受的 ADR 可以带入实施草稿。','Start an implementation draft from the accepted ADR.'),viewRun(plan,t('前往决策记录','View decision'))];
    if (d.runs[0]?.status==='failed') return [t('检查失败原因','Investigate failure'),d.runs[0].name,viewRun(d.runs[0],t('查看任务','Inspect run'))];
    return [t('开始执行','Start work'),t('直接实施，或先用 AI-DLC 组织方案。已有结果也可以直接关联。','Implement a change, draft a plan or link an existing run.'),primary('generate',t('编排实施','Plan implementation'),'generate')];
  }

  function evidenceView(d,record) {
    return d.criteria.map((criterion,i)=>{
      const e=record?.evidence[i];
      return `<li><span class="dl-number">AC-${String(i+1).padStart(2,'0')}</span>
        <div><strong>${esc(criterion)}</strong>${e?`<p>${esc(e.note)}</p>
          ${d.runs.some(r=>r.id===e.loop_id)?`<a class="text-btn" href="${taskLink(e.loop_id)}">${icon('link')}${esc(e.loop_id)}</a>`:`<code>${esc(e.loop_id)}</code>`}
          ${e.revision?`<code> · ${esc(e.revision.slice(0,10))}</code>`:''}`:''}</div></li>`;
    }).join('');
  }

  function showDetail(d) {
    const mutable=isOwner() && d.status==='open', edit=mutable && available(d.project_id);
    const [heading,note,cta] = nextStep(d,edit);
    const verified = d.status==='accepted';
    const hasResult = d.runs.some(r=>r.eligible);
    const needsReview = d.status==='needs_review';
    const steps = [
      [t('明确目标','Goal'),true],
      [t('执行任务','Execution'),hasResult && !needsReview],
      [t('证据就绪','Evidence ready'),verified || stage(d)==='ready'],
      [t('人工验收','Acceptance'),verified]
    ];
    const now=steps.findIndex(([,ok])=>!ok);
    const history=(d.history||[]).map(r=>`<details class="dl-previous"><summary>${esc(fmt(r.at))} · ${esc(member(r.reviewer))} · ${t('历史验收','Past acceptance')}</summary>
      <p>${t('重新打开','Reopened')} · ${esc(member(r.reopened_by))} · ${esc(fmt(r.reopened_at))} · ${esc(r.reason)}</p>
      <ol class="dl-criteria">${evidenceView(d,r)}</ol></details>`).join('');
    root.innerHTML = `<div class="dl-nav">
      <a class="text-btn" href="#deliveries">${icon('back')}${t('全部交付单','All deliveries')}</a>
      <div>${d.acceptance && isOwner() && !needsReview?btn('reopen',t('重新打开','Reopen'),'refresh','ghost'):''}
        ${!verified?btn('export',t('导出记录','Export record'),'book'):''}</div></div>
      <div class="dl-title"><h1>${esc(d.title)}</h1>${pill(d)}</div>
      <div class="dl-meta">${icon('projects')}${esc(d.project_name)} <code>${esc(d.id)}</code><span>${esc(member(d.created_by))} · ${esc(fmt(d.created_at))}</span></div>
      <ol class="dl-steps">${steps.map(([label,ok],i)=>`<li class="${ok?'complete':i===now?'current':''}"><span>${ok?icon('done'):i+1}</span>${label}</li>`).join('')}</ol>
      ${!available(d.project_id)?`<p class="dl-warning">${t('项目暂不可用，已保留历史交付记录。','Project unavailable. Records are still readable.')}</p>`:''}
      ${d.reopen_reason && !d.acceptance?`<p class="dl-warning">${t('重新打开原因','Reopened')} · ${esc(d.reopen_reason)}</p>`:''}
      <div class="dl-layout">
        <div class="dl-main">
          <section class="dl-panel dl-spec"><h2>${t('需求与验收','Goal and criteria')}</h2><p>${esc(d.goal)}</p>
            <ol class="dl-criteria">${evidenceView(d,d.acceptance)}</ol>
            ${d.acceptance?`<div class="dl-sign${needsReview?' stale':''}">${icon(needsReview?'clock':'done')}${needsReview?t('原验收','Previous acceptance'):t('验收人','Verified by')} · ${esc(member(d.acceptance.reviewer))} · ${esc(fmt(d.acceptance.at))}</div>`:''}
            ${history}
          </section>
          ${edit?'<div id="dl-advice" hidden></div>':''}
          <section class="dl-panel">
            <div class="dl-head"><h2>${t('关联任务','Linked runs')} <small>${d.runs.length}</small></h2>
            ${edit?btn('link',t('关联已有任务','Link existing run'),'link','ghost'):''}</div>
            ${d.runs.map(r=>runRow(r,mutable && !r.active)).join('') || `<p class="dl-nothing">${t('从这里发起的工作流会自动关联到这张交付单。','Workflows started here are linked automatically.')}</p>`}
          </section>
        </div>
        <aside class="dl-side">
          <section class="dl-panel dl-next ${verified?'verified':needsReview?'review':''}">
            <small>${verified?t('交付结果','Outcome'):t('下一步','Next step')}</small>
            <h2>${esc(heading)}</h2><p>${esc(note)}</p>${cta}
            ${verified && isOwner() && available(d.project_id) ? btn('knowledge',t('整理为项目知识','Save to knowledge'),'knowledge') : ''}
            ${verified && isOwner() && available(d.project_id) ? btn('retro',t('查看复盘草稿','Review retrospective'),'book') : ''}
            ${!isOwner() && !d.acceptance?`<small>${t('仅所有者可办理验收。','Only the owner can record acceptance.')}</small>`:''}
          </section>
          ${edit?`<section class="dl-panel dl-start"><h2>${t('发起工作流','Start a workflow')}</h2>
            ${[['aidlc',t('AI-DLC 交付规划','AI-DLC delivery plan'),'branch'],['adr',t('ADR 架构决策','Architecture decision'),'book'],
               ['generate',t('实施需求','Implement change'),'generate'],['health',t('Python 项目体检','Python health check'),'checkfile']].map(([kind,text,glyph])=>
             `<button data-do="${kind}">${icon(glyph)}${text}${icon('right')}</button>`).join('')}</section>`:''}
          <div class="dl-usage"><span>${t('已记录用量','Reported usage')}</span><b>${countTokens(d)} tokens</b></div>
          ${d.blockers.length && d.runs.length?`<p class="dl-muted">${d.blockers.map(k=>esc(reasons[k]||k)).join(' ')}</p>`:''}
        </aside>
      </div>`;
    const advice = byId('dl-advice');
    if (advice) window.knowledgeAdvice.mount(advice).update(d.project_id,[d.title,d.goal,...d.criteria].join('\n'));
    root.onclick = async e=>{
      const target=e.target.closest('button');
      if (!target) return;
      const action=target.dataset.do;
      try {
        if (action==='link') return await pickRun(d);
        if (action==='accept') return verify(d);
        if (action==='reopen') return reopen(d);
        if (action==='export') return await exportRecord(d.id,target);
        if (action==='knowledge') return window.knowledgeDesk.fromSource('delivery',d.id,d.project_path);
        if (action==='retro') return window.knowledgeDesk.fromRetro('delivery',d.id,d.project_path);
        if (target.dataset.unlink) return unlink(d,target.dataset.unlink);
        if (['generate','health','aidlc','adr'].includes(action) && edit) {
          rememberProject(d.project_id);
          await templateCenter.openDelivery(d,action);
        }
      } catch (err) {toast(err.message,'error');}
    };
  }


  function modal(title,content,confirm,save) {
    if (!isOwner() || byId('delivery-dialog')) return;
    const dialog=document.createElement('dialog');
    dialog.id='delivery-dialog';
    dialog.setAttribute('aria-labelledby','dl-dialog-title');
    dialog.innerHTML=`<form><div class="dialog-header"><h2 id="dl-dialog-title">${title}</h2>
      <button type="button" class="icon-btn" data-dismiss aria-label="${t('关闭','Close')}">${icon('close')}</button></div>
      <div class="dl-fields">${content}</div><div class="dl-error" role="alert" hidden></div>
      <footer class="dialog-footer"><button type="button" data-dismiss class="btn btn-ghost">${t('取消','Cancel')}</button>
      <button class="btn btn-primary" type="submit">${confirm}</button></footer></form>`;
    const form=dialog.querySelector('form'), error=dialog.querySelector('.dl-error');
    let busy=false;
    dialog.oncancel=e=>{if (busy) e.preventDefault();};
    dialog.onclose=()=>dialog.remove();
    dialog.querySelectorAll('[data-dismiss]').forEach(b=>b.onclick=()=>{if(!busy)dialog.close();});
    form.oninput=e=>e.target.setCustomValidity('');
    form.onsubmit=async e=>{
      e.preventDefault();
      if (busy) return;
      for (const field of form.querySelectorAll('[required]')) {
        if (!field.value.trim()) {
          field.setCustomValidity(t('请填写此项','Complete this field'));
          field.reportValidity();
          return;
        }
      }
      busy=true;
      error.hidden=true;
      const data=new FormData(form);
      form.inert=true;
      try {
        const updated=await save(data);
        dialog.close();
        if (updated) {
          if (view==='deliveries' && location.hash==='#'+path(updated.id)) {
            showDetail(updated);
            follow(updated);
          } else switchView(path(updated.id));
        }
      } catch (err) {
        error.hidden=false;
        error.textContent=err.message;
      } finally {busy=false;form.inert=false;}
    };
    document.body.append(dialog);
    dialog.showModal();
    form.querySelector('input,textarea,select')?.focus();
  }

  function create(seed) {
    const choices=projects.filter(p=>p.available && (!seed || inProject(seed.config.target.path,p.path)));
    const preferred=filter || homeProjectId;
    const id=choices.some(p=>p.id===preferred)?preferred:choices[0]?.id;
    if (!id) return toast(t('请先接入目标仓库。','Connect this repository first.'),'error');
    modal(t('新建交付单','New delivery'),`
      <label>${t('所属项目','Project')}<select class="select" name="project_id" required>
      ${choices.map(p=>`<option value="${esc(p.id)}" ${id===p.id?'selected':''}>${esc(p.name)}</option>`).join('')}</select></label>
      <label>${t('需求标题','Title')}<input class="input" name="title" required maxlength="100" value="${esc(seed?.config.name.slice(0,100))}" placeholder="${t('例如，统一发布渠道标签的大小写','Normalize release labels')}"></label>
      <label>${t('目标与边界','Goal and scope')}<textarea class="input" name="goal" required rows="3" maxlength="1200" placeholder="${t('用户需要什么？哪些行为必须保留？','What should change? What must stay the same?')}"></textarea></label>
      <label>${t('验收条件','Acceptance criteria')}<textarea class="input" rows="4" required name="criteria" placeholder="${t('新标签统一显示为小写&#10;历史标签仍可读取','New labels are lowercase&#10;Existing labels remain readable')}"></textarea>
        <small>${t('每行一项，最多 12 项，每项 240 字。建单后目标和条件固定。','One per line, up to 12 criteria of 240 characters each. Scope is fixed after creation.')}</small></label>
        <div id="dl-create-advice" hidden></div>
        ${seed?`<p class="dl-muted">${t('创建后关联任务','Link after creation')} · ${esc(seed.id)}</p>`:''}`,
      t('创建交付单','Create delivery'),async data=>{
        const criteria=data.get('criteria').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
        if (criteria.length>12 || criteria.some(x=>x.length>240) || new Set(criteria).size!==criteria.length)
          throw Error(t('请填写 1 至 12 项互不重复的条件，每项不超过 240 字。','Enter 1–12 distinct criteria, up to 240 characters each.'));
        const d=await request('deliveries',{...Object.fromEntries(data),criteria});
        rememberProject(d.project_id);
        state=search=''; filter=d.project_id;
        if (!seed) return d;
        try { return await request(path(d.id)+'/runs',{loop_id:seed.id}); }
        catch (e) {toast(t('交付单已创建，关联未完成。','Delivery created. Linking failed. ')+e.message,'error');return d;}
      });
    const container=byId('dl-create-advice');
    if (!container) return;
    const form=container.closest('form'), fields=form.elements;
    const advice=window.knowledgeAdvice.mount(container);
    const suggest=()=>advice.update(fields.project_id.value,
      ['title','goal','criteria'].map(name=>fields.namedItem(name).value).join('\n'));
    form.addEventListener('input',suggest);
    suggest();
  }

  async function attachTask(loop) {
    try {
      const [all,list] = await Promise.all([api('deliveries'), api('projects?brief=true')]);
      if (selectedId!==loop.id || !isOwner()) return;
      projects=list;
      const options=all.filter(d=>d.status==='open' && available(d.project_id) && inProject(loop.config.target.path,d.project_path));
      if (!options.length) return create(loop);
      modal(t('关联到交付单','Link to delivery'),`<p>${esc(loop.config.name)}</p>
        <label>${t('同项目进行中的交付单','Open deliveries in this project')}
        <select class="select" name="id" required>${options.map(d=>`<option value="${esc(d.id)}">${esc(d.title)} · ${esc(d.id)}</option>`).join('')}</select></label>`,
        t('关联并查看','Link and open'),data=>request(path(data.get('id'))+'/runs',{loop_id:loop.id}));
    } catch (err) { toast(err.message,'error'); }
  }

  async function pickRun(d) {
    const [runs,all]=await Promise.all([api('loops'),api('deliveries')]);
    if (location.hash!=='#'+path(d.id)) return;
    const used=new Set(all.flatMap(item=>item.runs.map(r=>r.id)));
    const options=runs.filter(r=>!used.has(r.id) && ['task','workflow'].includes(r.web_kind) && inProject(r.target_path,d.project_path));
    if (!options.length) return toast(t('本项目没有未关联的 Web 任务。可从交付单直接发起工作流。','No unlinked Web runs. Start a workflow from this delivery.'));
    modal(t('关联已有任务','Link existing run'),`<label>${esc(d.project_name)}
      <select class="select" name="loop_id" required>
      ${options.map(r=>`<option value="${esc(r.id)}">${esc(displayTaskName(r))} · ${esc(statusLabels[r.status]||r.status)} · ${esc(r.id)}</option>`).join('')}</select></label>
      <p class="dl-muted">${t('仅列出同项目下尚未关联的 Web 任务，关联不会重复执行。','Only unlinked Web runs from the same project are listed. Linking does not rerun them.')}</p>`,
      t('确认关联','Link run'),data=>request(path(d.id)+'/runs',{loop_id:data.get('loop_id')}));
  }

  function unlink(d,id) {
    const r=d.runs.find(item=>item.id===id);
    modal(t('解除任务关联？','Unlink this run?'),`<p>${esc(r.name)} · ${esc(id)}</p>
      <p class="dl-muted">${t('保留原任务和文件改动。此交付单将不再使用该任务作为证据。','The run and its changes are preserved. This delivery will no longer use it as evidence.')}</p>`,
      t('解除关联','Unlink'),()=>request(path(d.id)+'/runs/'+encodeURIComponent(id),undefined,'DELETE'));
  }

  function verify(d) {
    const eligible=d.runs.filter(r=>r.eligible);
    modal(t('逐项验收','Verify each criterion'),`<p class="dl-muted">${t('只列出已完成且未回滚的执行任务。请核对实际结果，文档和审批记录不能单独用于验收。','Only completed, non-reverted executions are listed. Verify observed results. Plans and decisions alone do not count.')}</p>
      ${d.criteria.map((criterion,i)=>`<fieldset><legend>AC-${String(i+1).padStart(2,'0')} · ${esc(criterion)}</legend>
      <label>${t('依据任务','Evidence run')}<select class="select" required name="run${i}">
        <option value="">${t('选择任务','Select run')}</option>
        ${eligible.map(r=>`<option value="${esc(r.id)}">${esc(displayTaskName(r))} · ${esc(r.id)}</option>`).join('')}</select></label>
        <a class="text-btn dl-inspect" hidden target="_blank" rel="noopener noreferrer">${icon('link')}${t('在新标签页核对结果','Inspect run in a new tab')}</a>
        <label>${t('实际结果','Observed result')}<textarea class="input" name="note${i}" maxlength="500" rows="2" required placeholder="${t('说明核对了什么，实际得到什么结果','What did you verify and observe?')}"></textarea></label></fieldset>`).join('')}`,
      t('确认验收通过','Accept delivery'),data=>request(path(d.id)+'/accept',{evidence:d.criteria.map((_,i)=>({loop_id:data.get('run'+i),note:data.get('note'+i).trim()}))}));
    byId('delivery-dialog')?.querySelectorAll('fieldset').forEach(box=>{
      const pick=box.querySelector('select'), inspect=box.querySelector('.dl-inspect');
      pick.onchange=()=>{ inspect.hidden=!pick.value; inspect.href=taskLink(pick.value); };
    });
  }

  function reopen(d) {
    modal(t('重新打开交付单','Reopen delivery'),`<p class="dl-muted">${t('历史验收记录将保留，重新验收时请核对最新证据。','The current acceptance will remain in the history. Verify fresh evidence before accepting again.')}</p>
      <label>${t('重新打开原因','Reason for reopening')}<textarea class="input" name="reason" rows="3" required maxlength="500"></textarea></label>`,
      t('重新打开','Reopen'),data=>request(path(d.id)+'/reopen',{reason:data.get('reason').trim()}));
  }


  // Export a fresh, human-readable receipt. Exclude repository paths, logs and model content.
  async function exportRecord(id,button) {
    button.disabled=true;
    try {
      const d=await api(path(id));
      const text=value=>String(value??'').replace(/[\\`*_[\]<>|#]/g,'\\$&').replace(/\r?\n/g,' ');
      const runLink=key=>`[${key}](${location.origin}/#tasks/${encodeURIComponent(key)})`;
      const lines=[
        '# '+text(d.title),'',
        `- ${t('交付单','Delivery')} · ${d.id} · ${text(d.project_name)}`,
        `- ${t('当前状态','Current status')} · ${states[stage(d)][0]}`,
        `- ${t('创建','Created')} · ${text(member(d.created_by))} · ${d.created_at}`,
        `- ${t('导出时间','Exported')} · ${new Date().toISOString()}`,
        `- ${t('任务报告用量','Reported usage')} · ${countTokens(d)} tokens`,
        '', '## '+t('需求与验收','Goal and criteria'),'',text(d.goal),''
      ];
      d.criteria.forEach((criterion,i)=>lines.push(`- [${d.status==='accepted'?'x':' '}] AC-${String(i+1).padStart(2,'0')} · ${text(criterion)}`));
      if (d.status==='needs_review') lines.push('',t('原验收需复核，关联证据失效或改动已回滚。','Recheck the previous acceptance. Evidence was invalidated or a change was rolled back.'));
      for (const k of d.blockers) lines.push('',reasons[k] || text(k));
      lines.push('', '## '+t('关联任务','Linked runs'), '');
      for (const r of d.runs) {
        const info=[statusLabels[r.status]||r.status];
        if (r.published) info.push(t('已写入','Applied'));
        if (r.rolled_back_to!=null) info.push(t('已回滚','Rolled back'));
        if (r.revision) info.push(t('基线','Base')+' '+text(r.revision));
        lines.push(`- ${runLink(r.id)} · ${text(r.name)} · ${info.join(' · ')} · ${r.total_tokens} tokens`);
        if (r.source_id) lines.push('  - '+t('来源决策','Source ADR')+' · '+runLink(r.source_id));
        if (r.decision_status==='invalid') {
          lines.push('  - '+reasons.invalid_decision);
        } else if (r.decision_status) {
          const review=await api('loops/'+r.id+'/decision');
          lines.push(`  - ${text(review.id)} · ${decision[review.status]} · ${text(member(review.reviewer))} ${text(review.decided_at)}`,
            '  - '+t('提案版本','Revision')+' · '+text(review.revision));
          if (review.reason) lines.push('  - '+text(review.reason));
        }
      }
      for (const record of [d.acceptance,...d.history].filter(Boolean)) {
        const live=record===d.acceptance && d.status==='accepted';
        lines.push('', '## '+(live?t('人工验收','Acceptance'):t('历史验收','Prior acceptance')),'',
          text(member(record.reviewer))+' · '+record.at,'');
        record.evidence.forEach((e,i)=>lines.push(`- AC-${String(i+1).padStart(2,'0')} · ${runLink(e.loop_id)} · ${text(e.note)}`));
        if (record.reason) lines.push('', t('重新打开','Reopened')+' · '+text(member(record.reopened_by))+' · '+record.reopened_at+' · '+text(record.reason));
      }
      lines.push('',t('任务链接指向原工作区，访问需登录。记录不含源代码和运行日志。','Run links require access to the original workspace. Source code and logs are excluded.'),'');
      const href=URL.createObjectURL(new Blob([lines.join('\n')],{type:'text/markdown;charset=utf-8'}));
      const a=document.createElement('a');
      a.href=href; a.download='LoopForge-'+id+'.md'; a.click();
      setTimeout(()=>URL.revokeObjectURL(href),1000);
    } finally {button.disabled=false;}
  }

  return {load,project,attachTask};
})();
